import crypto from 'crypto';
import mysql, { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type {
  ApprovalLogItem,
  ConnectedDatabase,
  ExternalReferralItem,
  PengajuanItem,
  RapbsItem,
  UserPublic,
  UserRole,
  UsulanItem,
} from '../src/types/sipose.ts';

export interface TidbUserRecord extends UserPublic {
  password_hash: string;
}

export interface TidbAuditLogItem {
  audit_id: string;
  user_id: string;
  nama_user: string;
  role: UserRole;
  aktivitas: string;
  detail: string;
  timestamp: string;
}

export interface TidbSiposeDatabase {
  settings: {
    nama_sekolah: string;
    nama_yayasan: string;
    tahun_ajaran: string;
    spreadsheet_id: string;
    drive_root_folder_id: string;
    gas_webapp_url: string;
    last_sheets_sync: string;
    email_yayasan_default: string;
    email_yayasan_cc: string;
    drive_copy_folder_id: string;
    auto_email_yayasan: boolean;
  };
  connected_databases: ConnectedDatabase[];
  external_referrals: ExternalReferralItem[];
  users: TidbUserRecord[];
  rapbs: RapbsItem[];
  usulan: UsulanItem[];
  pengajuan: PengajuanItem[];
  approval_logs: ApprovalLogItem[];
  audit_logs: TidbAuditLogItem[];
}

export interface TidbStatusInfo {
  configured: boolean;
  connected: boolean;
  mode: 'tidb' | 'local-json';
  database: string;
  hostMasked: string;
  lastSyncAt: string;
  lastError: string;
  missingEnv: string[];
  tableCounts: {
    settings: number;
    connected_databases: number;
    users: number;
    rapbs: number;
    usulan: number;
    pengajuan: number;
    approval_logs: number;
    audit_logs: number;
  };
  excludedModules: string[];
}

const VALID_DB_NAME_RE = /^[a-zA-Z0-9_]{1,64}$/;
const MAX_AUDIT_LOGS_SYNC = 1000;

let pool: Pool | null = null;
let tidbConnected = false;
let lastSyncAt = '';
let lastError = '';
let activeDbName = 'sipose_db';

// Cached per-collection digests so unchanged tables consume zero TiDB Request Units.
const lastCollectionHashes: Record<string, string> = {};

// Serialized async write queue to keep TiDB updates strictly ordered.
let pendingSnapshot: TidbSiposeDatabase | null = null;
let flushPromise: Promise<void> | null = null;

function readTidbEnv() {
  const host = (process.env.TIDB_HOST || '').trim();
  const portRaw = (process.env.TIDB_PORT || '4000').trim();
  const port = Number.isFinite(Number(portRaw)) && Number(portRaw) > 0 ? Number(portRaw) : 4000;
  const user = (process.env.TIDB_USER || '').trim();
  const password = process.env.TIDB_PASSWORD || '';
  const databaseRaw = (process.env.TIDB_DATABASE || 'sipose_db').trim();
  const database = VALID_DB_NAME_RE.test(databaseRaw) ? databaseRaw : 'sipose_db';

  const missingEnv: string[] = [];
  if (!host) missingEnv.push('TIDB_HOST');
  if (!user) missingEnv.push('TIDB_USER');
  if (!password) missingEnv.push('TIDB_PASSWORD');

  return { host, port, user, password, database, missingEnv };
}

export function isTidbConfigured(): boolean {
  return readTidbEnv().missingEnv.length === 0;
}

function maskHost(host: string): string {
  if (!host) return '';
  const parts = host.split('.');
  if (parts.length <= 2) return '***';
  return `${parts[0].slice(0, 6)}...${parts.slice(-2).join('.')}`;
}

function hashPayload(value: unknown): string {
  return crypto.createHash('sha1').update(JSON.stringify(value)).digest('hex');
}

function parseJsonColumn<T>(raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object') return raw as T;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
  return null;
}

function buildSslConfig() {
  return {
    minVersion: 'TLSv1.2' as const,
    rejectUnauthorized: true,
  };
}

async function ensureSchema(conn: PoolConnection): Promise<void> {
  // Note: external_referrals (Rujukan Eksternal / USULAN_GURU) is intentionally NOT stored here;
  // it stays directly synced with Google Spreadsheet to preserve bidirectional IMPORTRANGE links.
  await conn.query(`
    CREATE TABLE IF NOT EXISTS sipose_settings (
      id VARCHAR(32) NOT NULL PRIMARY KEY,
      data JSON NOT NULL,
      updated_at VARCHAR(40) NOT NULL DEFAULT ''
    )
  `);

  await conn.query(`
    CREATE TABLE IF NOT EXISTS sipose_connected_databases (
      db_id VARCHAR(64) NOT NULL PRIMARY KEY,
      nama_sistem VARCHAR(160) NOT NULL DEFAULT '',
      peran VARCHAR(40) NOT NULL DEFAULT 'UTAMA',
      aktif TINYINT(1) NOT NULL DEFAULT 1,
      data JSON NOT NULL,
      updated_at VARCHAR(40) NOT NULL DEFAULT ''
    )
  `);

  await conn.query(`
    CREATE TABLE IF NOT EXISTS sipose_users (
      user_id VARCHAR(64) NOT NULL PRIMARY KEY,
      username VARCHAR(120) NOT NULL,
      email VARCHAR(190) NOT NULL DEFAULT '',
      role VARCHAR(40) NOT NULL DEFAULT '',
      unit VARCHAR(24) NOT NULL DEFAULT '',
      status_aktif VARCHAR(20) NOT NULL DEFAULT 'AKTIF',
      data JSON NOT NULL,
      updated_at VARCHAR(40) NOT NULL DEFAULT '',
      UNIQUE KEY idx_sipose_users_username (username)
    )
  `);

  await conn.query(`
    CREATE TABLE IF NOT EXISTS sipose_rapbs (
      rapbs_id VARCHAR(64) NOT NULL PRIMARY KEY,
      tahun_anggaran VARCHAR(24) NOT NULL DEFAULT '',
      unit VARCHAR(24) NOT NULL DEFAULT '',
      kode_anggaran VARCHAR(80) NOT NULL DEFAULT '',
      status_aktif VARCHAR(20) NOT NULL DEFAULT 'AKTIF',
      data JSON NOT NULL,
      updated_at VARCHAR(40) NOT NULL DEFAULT '',
      KEY idx_sipose_rapbs_unit (unit),
      KEY idx_sipose_rapbs_tahun (tahun_anggaran)
    )
  `);

  await conn.query(`
    CREATE TABLE IF NOT EXISTS sipose_usulan (
      usulan_id VARCHAR(64) NOT NULL PRIMARY KEY,
      unit VARCHAR(24) NOT NULL DEFAULT '',
      pengusul_id VARCHAR(64) NOT NULL DEFAULT '',
      status_usulan VARCHAR(80) NOT NULL DEFAULT '',
      data JSON NOT NULL,
      updated_at VARCHAR(40) NOT NULL DEFAULT '',
      KEY idx_sipose_usulan_unit (unit),
      KEY idx_sipose_usulan_status (status_usulan)
    )
  `);

  await conn.query(`
    CREATE TABLE IF NOT EXISTS sipose_pengajuan (
      pengajuan_id VARCHAR(64) NOT NULL PRIMARY KEY,
      nomor_pengajuan VARCHAR(80) NOT NULL DEFAULT '',
      unit VARCHAR(24) NOT NULL DEFAULT '',
      status_pengajuan VARCHAR(80) NOT NULL DEFAULT '',
      data JSON NOT NULL,
      updated_at VARCHAR(40) NOT NULL DEFAULT '',
      KEY idx_sipose_pengajuan_unit (unit),
      KEY idx_sipose_pengajuan_status (status_pengajuan)
    )
  `);

  await conn.query(`
    CREATE TABLE IF NOT EXISTS sipose_approval_logs (
      log_id VARCHAR(64) NOT NULL PRIMARY KEY,
      pengajuan_id VARCHAR(64) NOT NULL DEFAULT '',
      level_approval VARCHAR(40) NOT NULL DEFAULT '',
      timestamp_str VARCHAR(40) NOT NULL DEFAULT '',
      data JSON NOT NULL,
      KEY idx_sipose_approval_pengajuan (pengajuan_id)
    )
  `);

  await conn.query(`
    CREATE TABLE IF NOT EXISTS sipose_audit_logs (
      audit_id VARCHAR(64) NOT NULL PRIMARY KEY,
      user_id VARCHAR(64) NOT NULL DEFAULT '',
      aktivitas VARCHAR(80) NOT NULL DEFAULT '',
      timestamp_str VARCHAR(40) NOT NULL DEFAULT '',
      data JSON NOT NULL,
      KEY idx_sipose_audit_user (user_id)
    )
  `);
}

export async function initTidbPool(): Promise<boolean> {
  const env = readTidbEnv();
  activeDbName = env.database;

  if (env.missingEnv.length > 0) {
    tidbConnected = false;
    lastError = '';
    return false;
  }

  try {
    // Attempt creating the target database if the user has privilege.
    // If the user targets a pre-existing DB or lacks CREATE DATABASE rights, connect directly.
    let bootstrapConn: mysql.Connection | null = null;
    try {
      bootstrapConn = await mysql.createConnection({
        host: env.host,
        port: env.port,
        user: env.user,
        password: env.password,
        ssl: buildSslConfig(),
        connectTimeout: 10000,
      });
      await bootstrapConn.query(
        `CREATE DATABASE IF NOT EXISTS \`${env.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );
    } catch {
      // Ignore if database already exists and user only has database-level grants.
    } finally {
      if (bootstrapConn) {
        await bootstrapConn.end().catch(() => {});
      }
    }

    if (pool) {
      await pool.end().catch(() => {});
    }

    pool = mysql.createPool({
      host: env.host,
      port: env.port,
      user: env.user,
      password: env.password,
      database: env.database,
      ssl: buildSslConfig(),
      waitForConnections: true,
      connectionLimit: 5,
      maxIdle: 2,
      idleTimeout: 60000,
      queueLimit: 20,
      connectTimeout: 12000,
      enableKeepAlive: true,
    });

    const conn = await pool.getConnection();
    try {
      await conn.ping();
      await ensureSchema(conn);
    } finally {
      conn.release();
    }

    tidbConnected = true;
    lastError = '';
    return true;
  } catch (err) {
    tidbConnected = false;
    lastError = err instanceof Error ? err.message : 'Gagal terhubung ke TiDB Cloud.';
    return false;
  }
}

export function isTidbConnected(): boolean {
  return tidbConnected && pool !== null;
}

export async function loadCoreFromTidb(): Promise<{
  hasData: boolean;
  settings: TidbSiposeDatabase['settings'] | null;
  connected_databases: ConnectedDatabase[];
  users: TidbUserRecord[];
  rapbs: RapbsItem[];
  usulan: UsulanItem[];
  pengajuan: PengajuanItem[];
  approval_logs: ApprovalLogItem[];
  audit_logs: TidbAuditLogItem[];
}> {
  if (!pool || !tidbConnected) {
    return {
      hasData: false,
      settings: null,
      connected_databases: [],
      users: [],
      rapbs: [],
      usulan: [],
      pengajuan: [],
      approval_logs: [],
      audit_logs: [],
    };
  }

  const [
    settingsRows,
    dbRows,
    userRows,
    rapbsRows,
    usulanRows,
    pengajuanRows,
    approvalRows,
    auditRows,
  ] = await Promise.all([
    pool.query<RowDataPacket[]>('SELECT data FROM sipose_settings WHERE id = ? LIMIT 1', ['main']),
    pool.query<RowDataPacket[]>('SELECT data FROM sipose_connected_databases'),
    pool.query<RowDataPacket[]>('SELECT data FROM sipose_users'),
    pool.query<RowDataPacket[]>('SELECT data FROM sipose_rapbs'),
    pool.query<RowDataPacket[]>('SELECT data FROM sipose_usulan'),
    pool.query<RowDataPacket[]>('SELECT data FROM sipose_pengajuan'),
    pool.query<RowDataPacket[]>('SELECT data FROM sipose_approval_logs'),
    pool.query<RowDataPacket[]>('SELECT data FROM sipose_audit_logs'),
  ]);

  const settings =
    settingsRows[0].length > 0
      ? parseJsonColumn<TidbSiposeDatabase['settings']>(settingsRows[0][0].data)
      : null;

  const connected_databases = dbRows[0]
    .map((r) => parseJsonColumn<ConnectedDatabase>(r.data))
    .filter((x): x is ConnectedDatabase => x !== null);

  const users = userRows[0]
    .map((r) => parseJsonColumn<TidbUserRecord>(r.data))
    .filter((x): x is TidbUserRecord => x !== null);

  const rapbs = rapbsRows[0]
    .map((r) => parseJsonColumn<RapbsItem>(r.data))
    .filter((x): x is RapbsItem => x !== null);

  const usulan = usulanRows[0]
    .map((r) => parseJsonColumn<UsulanItem>(r.data))
    .filter((x): x is UsulanItem => x !== null);

  const pengajuan = pengajuanRows[0]
    .map((r) => parseJsonColumn<PengajuanItem>(r.data))
    .filter((x): x is PengajuanItem => x !== null);

  const approval_logs = approvalRows[0]
    .map((r) => parseJsonColumn<ApprovalLogItem>(r.data))
    .filter((x): x is ApprovalLogItem => x !== null);

  const audit_logs = auditRows[0]
    .map((r) => parseJsonColumn<TidbAuditLogItem>(r.data))
    .filter((x): x is TidbAuditLogItem => x !== null);

  const hasData =
    Boolean(settings) ||
    users.length > 0 ||
    rapbs.length > 0 ||
    usulan.length > 0 ||
    pengajuan.length > 0;

  // Prime digest cache so unchanged collections aren't written right back.
  if (settings) lastCollectionHashes.settings = hashPayload(settings);
  lastCollectionHashes.connected_databases = hashPayload(connected_databases);
  lastCollectionHashes.users = hashPayload(users);
  lastCollectionHashes.rapbs = hashPayload(rapbs);
  lastCollectionHashes.usulan = hashPayload(usulan);
  lastCollectionHashes.pengajuan = hashPayload(pengajuan);
  lastCollectionHashes.approval_logs = hashPayload(approval_logs);
  lastCollectionHashes.audit_logs = hashPayload(audit_logs.slice(-MAX_AUDIT_LOGS_SYNC));

  lastSyncAt = new Date().toISOString();

  return {
    hasData,
    settings,
    connected_databases,
    users,
    rapbs,
    usulan,
    pengajuan,
    approval_logs,
    audit_logs,
  };
}

async function deleteRemovedRows(
  conn: PoolConnection,
  table: string,
  pkColumn: string,
  keepIds: string[]
): Promise<void> {
  if (keepIds.length === 0) {
    await conn.query(`DELETE FROM \`${table}\``);
    return;
  }
  const placeholders = keepIds.map(() => '?').join(',');
  await conn.query(
    `DELETE FROM \`${table}\` WHERE \`${pkColumn}\` NOT IN (${placeholders})`,
    keepIds
  );
}

export async function syncSnapshotToTidb(
  db: TidbSiposeDatabase,
  forceAll = false
): Promise<{ synced: boolean; error?: string; writtenTables: string[] }> {
  if (!pool || !tidbConnected) {
    return { synced: false, error: 'TiDB Cloud belum terhubung.', writtenTables: [] };
  }

  const nowIso = new Date().toISOString();
  const trimmedAudit = db.audit_logs.slice(-MAX_AUDIT_LOGS_SYNC);

  const hashes = {
    settings: hashPayload(db.settings),
    connected_databases: hashPayload(db.connected_databases),
    users: hashPayload(db.users),
    rapbs: hashPayload(db.rapbs),
    usulan: hashPayload(db.usulan),
    pengajuan: hashPayload(db.pengajuan),
    approval_logs: hashPayload(db.approval_logs),
    audit_logs: hashPayload(trimmedAudit),
  };

  const writtenTables: string[] = [];
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    if (forceAll || hashes.settings !== lastCollectionHashes.settings) {
      await conn.execute(
        `INSERT INTO sipose_settings (id, data, updated_at)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE data = VALUES(data), updated_at = VALUES(updated_at)`,
        ['main', JSON.stringify(db.settings), nowIso]
      );
      writtenTables.push('sipose_settings');
    }

    if (forceAll || hashes.connected_databases !== lastCollectionHashes.connected_databases) {
      const keepIds: string[] = [];
      for (const item of db.connected_databases) {
        if (!item?.db_id) continue;
        keepIds.push(item.db_id);
        await conn.execute(
          `INSERT INTO sipose_connected_databases (db_id, nama_sistem, peran, aktif, data, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             nama_sistem = VALUES(nama_sistem),
             peran = VALUES(peran),
             aktif = VALUES(aktif),
             data = VALUES(data),
             updated_at = VALUES(updated_at)`,
          [
            item.db_id,
            item.nama_sistem || '',
            item.peran || 'UTAMA',
            item.aktif ? 1 : 0,
            JSON.stringify(item),
            nowIso,
          ]
        );
      }
      await deleteRemovedRows(conn, 'sipose_connected_databases', 'db_id', keepIds);
      writtenTables.push('sipose_connected_databases');
    }

    if (forceAll || hashes.users !== lastCollectionHashes.users) {
      const keepIds: string[] = [];
      for (const item of db.users) {
        if (!item?.user_id) continue;
        keepIds.push(item.user_id);
        await conn.execute(
          `INSERT INTO sipose_users (user_id, username, email, role, unit, status_aktif, data, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             username = VALUES(username),
             email = VALUES(email),
             role = VALUES(role),
             unit = VALUES(unit),
             status_aktif = VALUES(status_aktif),
             data = VALUES(data),
             updated_at = VALUES(updated_at)`,
          [
            item.user_id,
            item.username || item.user_id,
            item.email || '',
            item.role || '',
            item.unit || '',
            item.status_aktif || 'AKTIF',
            JSON.stringify(item),
            item.updated_at || nowIso,
          ]
        );
      }
      await deleteRemovedRows(conn, 'sipose_users', 'user_id', keepIds);
      writtenTables.push('sipose_users');
    }

    if (forceAll || hashes.rapbs !== lastCollectionHashes.rapbs) {
      const keepIds: string[] = [];
      for (const item of db.rapbs) {
        if (!item?.rapbs_id) continue;
        keepIds.push(item.rapbs_id);
        await conn.execute(
          `INSERT INTO sipose_rapbs (rapbs_id, tahun_anggaran, unit, kode_anggaran, status_aktif, data, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             tahun_anggaran = VALUES(tahun_anggaran),
             unit = VALUES(unit),
             kode_anggaran = VALUES(kode_anggaran),
             status_aktif = VALUES(status_aktif),
             data = VALUES(data),
             updated_at = VALUES(updated_at)`,
          [
            item.rapbs_id,
            item.tahun_anggaran || '',
            item.unit || '',
            item.kode_anggaran || '',
            item.status_aktif || 'AKTIF',
            JSON.stringify(item),
            item.updated_at || nowIso,
          ]
        );
      }
      await deleteRemovedRows(conn, 'sipose_rapbs', 'rapbs_id', keepIds);
      writtenTables.push('sipose_rapbs');
    }

    if (forceAll || hashes.usulan !== lastCollectionHashes.usulan) {
      const keepIds: string[] = [];
      for (const item of db.usulan) {
        if (!item?.usulan_id) continue;
        keepIds.push(item.usulan_id);
        await conn.execute(
          `INSERT INTO sipose_usulan (usulan_id, unit, pengusul_id, status_usulan, data, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             unit = VALUES(unit),
             pengusul_id = VALUES(pengusul_id),
             status_usulan = VALUES(status_usulan),
             data = VALUES(data),
             updated_at = VALUES(updated_at)`,
          [
            item.usulan_id,
            item.unit || '',
            item.pengusul_id || '',
            item.status_usulan || '',
            JSON.stringify(item),
            item.created_at || nowIso,
          ]
        );
      }
      await deleteRemovedRows(conn, 'sipose_usulan', 'usulan_id', keepIds);
      writtenTables.push('sipose_usulan');
    }

    if (forceAll || hashes.pengajuan !== lastCollectionHashes.pengajuan) {
      const keepIds: string[] = [];
      for (const item of db.pengajuan) {
        if (!item?.pengajuan_id) continue;
        keepIds.push(item.pengajuan_id);
        // Only store metadata references (e.g. Google Drive IDs/URLs) in lampiran, never binary blobs.
        await conn.execute(
          `INSERT INTO sipose_pengajuan (pengajuan_id, nomor_pengajuan, unit, status_pengajuan, data, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             nomor_pengajuan = VALUES(nomor_pengajuan),
             unit = VALUES(unit),
             status_pengajuan = VALUES(status_pengajuan),
             data = VALUES(data),
             updated_at = VALUES(updated_at)`,
          [
            item.pengajuan_id,
            item.nomor_pengajuan || '',
            item.unit || '',
            item.status_pengajuan || '',
            JSON.stringify(item),
            item.tanggal_pengajuan || nowIso,
          ]
        );
      }
      await deleteRemovedRows(conn, 'sipose_pengajuan', 'pengajuan_id', keepIds);
      writtenTables.push('sipose_pengajuan');
    }

    if (forceAll || hashes.approval_logs !== lastCollectionHashes.approval_logs) {
      const keepIds: string[] = [];
      for (const item of db.approval_logs) {
        if (!item?.log_id) continue;
        keepIds.push(item.log_id);
        await conn.execute(
          `INSERT INTO sipose_approval_logs (log_id, pengajuan_id, level_approval, timestamp_str, data)
           VALUES (?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             pengajuan_id = VALUES(pengajuan_id),
             level_approval = VALUES(level_approval),
             timestamp_str = VALUES(timestamp_str),
             data = VALUES(data)`,
          [
            item.log_id,
            item.pengajuan_id || '',
            item.level_approval || '',
            item.timestamp || '',
            JSON.stringify(item),
          ]
        );
      }
      await deleteRemovedRows(conn, 'sipose_approval_logs', 'log_id', keepIds);
      writtenTables.push('sipose_approval_logs');
    }

    if (forceAll || hashes.audit_logs !== lastCollectionHashes.audit_logs) {
      const keepIds: string[] = [];
      for (const item of trimmedAudit) {
        if (!item?.audit_id) continue;
        keepIds.push(item.audit_id);
        await conn.execute(
          `INSERT INTO sipose_audit_logs (audit_id, user_id, aktivitas, timestamp_str, data)
           VALUES (?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             user_id = VALUES(user_id),
             aktivitas = VALUES(aktivitas),
             timestamp_str = VALUES(timestamp_str),
             data = VALUES(data)`,
          [
            item.audit_id,
            item.user_id || '',
            item.aktivitas || '',
            item.timestamp || '',
            JSON.stringify(item),
          ]
        );
      }
      await deleteRemovedRows(conn, 'sipose_audit_logs', 'audit_id', keepIds);
      writtenTables.push('sipose_audit_logs');
    }

    await conn.commit();

    Object.assign(lastCollectionHashes, hashes);
    lastSyncAt = nowIso;
    lastError = '';
    return { synced: true, writtenTables };
  } catch (err) {
    await conn.rollback().catch(() => {});
    const msg = err instanceof Error ? err.message : 'Gagal menulis data ke TiDB Cloud.';
    lastError = msg;
    console.error('[TiDB Sync Error]', msg);
    return { synced: false, error: msg, writtenTables: [] };
  } finally {
    conn.release();
  }
}

export function enqueueTidbSync(db: TidbSiposeDatabase): void {
  if (!isTidbConnected()) return;
  pendingSnapshot = structuredClone(db);
  if (flushPromise) return;

  flushPromise = (async () => {
    while (pendingSnapshot) {
      const next = pendingSnapshot;
      pendingSnapshot = null;
      await syncSnapshotToTidb(next, false);
    }
  })()
    .catch((err) => {
      console.error('[TiDB Queue Error]', err instanceof Error ? err.message : err);
    })
    .finally(() => {
      flushPromise = null;
    });
}

export async function flushPendingTidbWrites(): Promise<void> {
  if (flushPromise) {
    await flushPromise;
  }
  while (pendingSnapshot && isTidbConnected()) {
    const next = pendingSnapshot;
    pendingSnapshot = null;
    await syncSnapshotToTidb(next, false);
  }
}

export async function getTidbStatus(db?: TidbSiposeDatabase): Promise<TidbStatusInfo> {
  const env = readTidbEnv();
  const baseCounts = {
    settings: db ? 1 : 0,
    connected_databases: db?.connected_databases.length ?? 0,
    users: db?.users.length ?? 0,
    rapbs: db?.rapbs.length ?? 0,
    usulan: db?.usulan.length ?? 0,
    pengajuan: db?.pengajuan.length ?? 0,
    approval_logs: db?.approval_logs.length ?? 0,
    audit_logs: db?.audit_logs.length ?? 0,
  };

  if (env.missingEnv.length > 0) {
    return {
      configured: false,
      connected: false,
      mode: 'local-json',
      database: activeDbName,
      hostMasked: '',
      lastSyncAt,
      lastError,
      missingEnv: env.missingEnv,
      tableCounts: baseCounts,
      excludedModules: [
        'Rujukan Eksternal / USULAN_GURU (Google Spreadsheet — IMPORTRANGE Portal Guru)',
        'Lampiran File (Google Drive)',
      ],
    };
  }

  let liveCounts = baseCounts;
  let connected = tidbConnected && pool !== null;
  if (connected && pool) {
    try {
      const [cSettings, cDb, cUsers, cRapbs, cUsulan, cPengajuan, cApproval, cAudit] =
        await Promise.all([
          pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM sipose_settings'),
          pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM sipose_connected_databases'),
          pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM sipose_users'),
          pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM sipose_rapbs'),
          pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM sipose_usulan'),
          pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM sipose_pengajuan'),
          pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM sipose_approval_logs'),
          pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM sipose_audit_logs'),
        ]);
      liveCounts = {
        settings: Number(cSettings[0][0]?.cnt || 0),
        connected_databases: Number(cDb[0][0]?.cnt || 0),
        users: Number(cUsers[0][0]?.cnt || 0),
        rapbs: Number(cRapbs[0][0]?.cnt || 0),
        usulan: Number(cUsulan[0][0]?.cnt || 0),
        pengajuan: Number(cPengajuan[0][0]?.cnt || 0),
        approval_logs: Number(cApproval[0][0]?.cnt || 0),
        audit_logs: Number(cAudit[0][0]?.cnt || 0),
      };
    } catch (err) {
      connected = false;
      lastError = err instanceof Error ? err.message : 'Koneksi TiDB Cloud terputus.';
    }
  }

  return {
    configured: true,
    connected,
    mode: connected ? 'tidb' : 'local-json',
    database: activeDbName,
    hostMasked: maskHost(env.host),
    lastSyncAt,
    lastError,
    missingEnv: [],
    tableCounts: liveCounts,
    excludedModules: [
      'Rujukan Eksternal / USULAN_GURU (Google Spreadsheet — IMPORTRANGE Portal Guru)',
      'Lampiran File (Google Drive)',
    ],
  };
}
