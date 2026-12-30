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

// Cached per-collection digests and per-row digests so unchanged tables/rows consume zero TiDB Request Units.
const lastCollectionHashes: Record<string, string> = {};
const lastRowHashes: Record<string, Map<string, string>> = {};

function getRowHashMap(table: string): Map<string, string> {
  let map = lastRowHashes[table];
  if (!map) {
    map = new Map<string, string>();
    lastRowHashes[table] = map;
  }
  return map;
}

function seedRowHashes<T>(table: string, items: T[], getId: (item: T) => string | undefined): void {
  const map = new Map<string, string>();
  for (const item of items) {
    const id = getId(item);
    if (!id) continue;
    map.set(id, hashPayload(item));
  }
  lastRowHashes[table] = map;
}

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
  // Check existing tables in a single query instead of running 8 sequential DDL round-trips on every cold start.
  const [existingRows] = await conn.query<RowDataPacket[]>('SHOW TABLES');
  const existing = new Set(
    existingRows
      .map((r) => String(Object.values(r)[0] || '').toLowerCase())
      .filter(Boolean)
  );

  // Note: external_referrals (Rujukan Eksternal / USULAN_GURU) is intentionally NOT stored here;
  // it stays directly synced with Google Spreadsheet to preserve bidirectional IMPORTRANGE links.
  const ddlStatements: Array<[string, string]> = [
    [
      'sipose_settings',
      `CREATE TABLE IF NOT EXISTS sipose_settings (
        id VARCHAR(32) NOT NULL PRIMARY KEY,
        data JSON NOT NULL,
        updated_at VARCHAR(40) NOT NULL DEFAULT ''
      )`,
    ],
    [
      'sipose_connected_databases',
      `CREATE TABLE IF NOT EXISTS sipose_connected_databases (
        db_id VARCHAR(64) NOT NULL PRIMARY KEY,
        nama_sistem VARCHAR(160) NOT NULL DEFAULT '',
        peran VARCHAR(40) NOT NULL DEFAULT 'UTAMA',
        aktif TINYINT(1) NOT NULL DEFAULT 1,
        data JSON NOT NULL,
        updated_at VARCHAR(40) NOT NULL DEFAULT ''
      )`,
    ],
    [
      'sipose_users',
      `CREATE TABLE IF NOT EXISTS sipose_users (
        user_id VARCHAR(64) NOT NULL PRIMARY KEY,
        username VARCHAR(120) NOT NULL,
        email VARCHAR(190) NOT NULL DEFAULT '',
        role VARCHAR(40) NOT NULL DEFAULT '',
        unit VARCHAR(24) NOT NULL DEFAULT '',
        status_aktif VARCHAR(20) NOT NULL DEFAULT 'AKTIF',
        data JSON NOT NULL,
        updated_at VARCHAR(40) NOT NULL DEFAULT '',
        UNIQUE KEY idx_sipose_users_username (username)
      )`,
    ],
    [
      'sipose_rapbs',
      `CREATE TABLE IF NOT EXISTS sipose_rapbs (
        rapbs_id VARCHAR(64) NOT NULL PRIMARY KEY,
        tahun_anggaran VARCHAR(24) NOT NULL DEFAULT '',
        unit VARCHAR(24) NOT NULL DEFAULT '',
        kode_anggaran VARCHAR(80) NOT NULL DEFAULT '',
        status_aktif VARCHAR(20) NOT NULL DEFAULT 'AKTIF',
        data JSON NOT NULL,
        updated_at VARCHAR(40) NOT NULL DEFAULT '',
        KEY idx_sipose_rapbs_unit (unit),
        KEY idx_sipose_rapbs_tahun (tahun_anggaran)
      )`,
    ],
    [
      'sipose_usulan',
      `CREATE TABLE IF NOT EXISTS sipose_usulan (
        usulan_id VARCHAR(64) NOT NULL PRIMARY KEY,
        unit VARCHAR(24) NOT NULL DEFAULT '',
        pengusul_id VARCHAR(64) NOT NULL DEFAULT '',
        status_usulan VARCHAR(80) NOT NULL DEFAULT '',
        data JSON NOT NULL,
        updated_at VARCHAR(40) NOT NULL DEFAULT '',
        KEY idx_sipose_usulan_unit (unit),
        KEY idx_sipose_usulan_status (status_usulan)
      )`,
    ],
    [
      'sipose_pengajuan',
      `CREATE TABLE IF NOT EXISTS sipose_pengajuan (
        pengajuan_id VARCHAR(64) NOT NULL PRIMARY KEY,
        nomor_pengajuan VARCHAR(80) NOT NULL DEFAULT '',
        unit VARCHAR(24) NOT NULL DEFAULT '',
        status_pengajuan VARCHAR(80) NOT NULL DEFAULT '',
        data JSON NOT NULL,
        updated_at VARCHAR(40) NOT NULL DEFAULT '',
        KEY idx_sipose_pengajuan_unit (unit),
        KEY idx_sipose_pengajuan_status (status_pengajuan)
      )`,
    ],
    [
      'sipose_approval_logs',
      `CREATE TABLE IF NOT EXISTS sipose_approval_logs (
        log_id VARCHAR(64) NOT NULL PRIMARY KEY,
        pengajuan_id VARCHAR(64) NOT NULL DEFAULT '',
        level_approval VARCHAR(40) NOT NULL DEFAULT '',
        timestamp_str VARCHAR(40) NOT NULL DEFAULT '',
        data JSON NOT NULL,
        KEY idx_sipose_approval_pengajuan (pengajuan_id)
      )`,
    ],
    [
      'sipose_audit_logs',
      `CREATE TABLE IF NOT EXISTS sipose_audit_logs (
        audit_id VARCHAR(64) NOT NULL PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL DEFAULT '',
        aktivitas VARCHAR(80) NOT NULL DEFAULT '',
        timestamp_str VARCHAR(40) NOT NULL DEFAULT '',
        data JSON NOT NULL,
        KEY idx_sipose_audit_user (user_id)
      )`,
    ],
  ];

  for (const [tableName, sql] of ddlStatements) {
    if (!existing.has(tableName)) {
      await conn.query(sql);
    }
  }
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
    if (pool) {
      await pool.end().catch(() => {});
    }

    const createPool = () =>
      mysql.createPool({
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

    pool = createPool();

    let conn: PoolConnection;
    try {
      conn = await pool.getConnection();
    } catch (connectErr) {
      const code = (connectErr as { code?: string })?.code;
      if (code !== 'ER_BAD_DB_ERROR') {
        throw connectErr;
      }
      // Only create database on first-time setup when database doesn't exist yet.
      await pool.end().catch(() => {});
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
      } finally {
        if (bootstrapConn) {
          await bootstrapConn.end().catch(() => {});
        }
      }
      pool = createPool();
      conn = await pool.getConnection();
    }

    try {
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

  // Prime collection and row digest caches so unchanged data isn't written right back.
  if (settings) lastCollectionHashes.settings = hashPayload(settings);
  lastCollectionHashes.connected_databases = hashPayload(connected_databases);
  lastCollectionHashes.users = hashPayload(users);
  lastCollectionHashes.rapbs = hashPayload(rapbs);
  lastCollectionHashes.usulan = hashPayload(usulan);
  lastCollectionHashes.pengajuan = hashPayload(pengajuan);
  lastCollectionHashes.approval_logs = hashPayload(approval_logs);
  const trimmedAuditLoaded = audit_logs.slice(-MAX_AUDIT_LOGS_SYNC);
  lastCollectionHashes.audit_logs = hashPayload(trimmedAuditLoaded);

  seedRowHashes('sipose_connected_databases', connected_databases, (x) => x?.db_id);
  seedRowHashes('sipose_users', users, (x) => x?.user_id);
  seedRowHashes('sipose_rapbs', rapbs, (x) => x?.rapbs_id);
  seedRowHashes('sipose_usulan', usulan, (x) => x?.usulan_id);
  seedRowHashes('sipose_pengajuan', pengajuan, (x) => x?.pengajuan_id);
  seedRowHashes('sipose_approval_logs', approval_logs, (x) => x?.log_id);
  seedRowHashes('sipose_audit_logs', trimmedAuditLoaded, (x) => x?.audit_id);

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

async function syncCollectionBatched<T>(
  conn: PoolConnection,
  opts: {
    table: string;
    pkColumn: string;
    columns: string[];
    updateColumns: string[];
    items: T[];
    getId: (item: T) => string | undefined;
    toValues: (item: T) => unknown[];
    forceAll: boolean;
  }
): Promise<{ wrote: boolean; nextMap: Map<string, string> }> {
  const prevMap = getRowHashMap(opts.table);
  const nextMap = new Map<string, string>();
  const changedRows: unknown[][] = [];

  for (const item of opts.items) {
    const id = opts.getId(item);
    if (!id) continue;
    const rowHash = hashPayload(item);
    nextMap.set(id, rowHash);
    if (opts.forceAll || prevMap.get(id) !== rowHash) {
      changedRows.push(opts.toValues(item));
    }
  }

  const removedIds: string[] = [];
  if (prevMap.size > 0) {
    for (const oldId of prevMap.keys()) {
      if (!nextMap.has(oldId)) {
        removedIds.push(oldId);
      }
    }
  }

  let wrote = false;

  // Multi-row batched upsert only for changed/new rows (cuts N round-trips down to ~1)
  if (changedRows.length > 0) {
    const BATCH_SIZE = 50;
    const rowPlaceholder = `(${opts.columns.map(() => '?').join(', ')})`;
    const colList = opts.columns.map((c) => `\`${c}\``).join(', ');
    const updateList = opts.updateColumns.map((c) => `\`${c}\` = VALUES(\`${c}\`)`).join(', ');
    for (let i = 0; i < changedRows.length; i += BATCH_SIZE) {
      const slice = changedRows.slice(i, i + BATCH_SIZE);
      const placeholders = slice.map(() => rowPlaceholder).join(', ');
      const flatParams: unknown[] = [];
      for (const r of slice) flatParams.push(...r);
      await conn.query(
        `INSERT INTO \`${opts.table}\` (${colList}) VALUES ${placeholders} ON DUPLICATE KEY UPDATE ${updateList}`,
        flatParams
      );
    }
    wrote = true;
  }

  // Only execute DELETE when rows were actually removed (or forceAll full reconciliation)
  if (opts.forceAll) {
    await deleteRemovedRows(conn, opts.table, opts.pkColumn, Array.from(nextMap.keys()));
    wrote = true;
  } else if (removedIds.length > 0) {
    const placeholders = removedIds.map(() => '?').join(',');
    await conn.query(
      `DELETE FROM \`${opts.table}\` WHERE \`${opts.pkColumn}\` IN (${placeholders})`,
      removedIds
    );
    wrote = true;
  }

  return { wrote, nextMap };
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

  // Fast exit when nothing changed at all — skip acquiring a TiDB connection completely.
  if (
    !forceAll &&
    hashes.settings === lastCollectionHashes.settings &&
    hashes.connected_databases === lastCollectionHashes.connected_databases &&
    hashes.users === lastCollectionHashes.users &&
    hashes.rapbs === lastCollectionHashes.rapbs &&
    hashes.usulan === lastCollectionHashes.usulan &&
    hashes.pengajuan === lastCollectionHashes.pengajuan &&
    hashes.approval_logs === lastCollectionHashes.approval_logs &&
    hashes.audit_logs === lastCollectionHashes.audit_logs
  ) {
    return { synced: true, writtenTables: [] };
  }

  const writtenTables: string[] = [];
  const nextRowMaps: Array<[string, Map<string, string>]> = [];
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
      const res = await syncCollectionBatched(conn, {
        table: 'sipose_connected_databases',
        pkColumn: 'db_id',
        columns: ['db_id', 'nama_sistem', 'peran', 'aktif', 'data', 'updated_at'],
        updateColumns: ['nama_sistem', 'peran', 'aktif', 'data', 'updated_at'],
        items: db.connected_databases,
        getId: (item) => item?.db_id,
        toValues: (item) => [
          item.db_id,
          item.nama_sistem || '',
          item.peran || 'UTAMA',
          item.aktif ? 1 : 0,
          JSON.stringify(item),
          nowIso,
        ],
        forceAll,
      });
      nextRowMaps.push(['sipose_connected_databases', res.nextMap]);
      if (res.wrote) writtenTables.push('sipose_connected_databases');
    }

    if (forceAll || hashes.users !== lastCollectionHashes.users) {
      const res = await syncCollectionBatched(conn, {
        table: 'sipose_users',
        pkColumn: 'user_id',
        columns: ['user_id', 'username', 'email', 'role', 'unit', 'status_aktif', 'data', 'updated_at'],
        updateColumns: ['username', 'email', 'role', 'unit', 'status_aktif', 'data', 'updated_at'],
        items: db.users,
        getId: (item) => item?.user_id,
        toValues: (item) => [
          item.user_id,
          item.username || item.user_id,
          item.email || '',
          item.role || '',
          item.unit || '',
          item.status_aktif || 'AKTIF',
          JSON.stringify(item),
          item.updated_at || nowIso,
        ],
        forceAll,
      });
      nextRowMaps.push(['sipose_users', res.nextMap]);
      if (res.wrote) writtenTables.push('sipose_users');
    }

    if (forceAll || hashes.rapbs !== lastCollectionHashes.rapbs) {
      const res = await syncCollectionBatched(conn, {
        table: 'sipose_rapbs',
        pkColumn: 'rapbs_id',
        columns: ['rapbs_id', 'tahun_anggaran', 'unit', 'kode_anggaran', 'status_aktif', 'data', 'updated_at'],
        updateColumns: ['tahun_anggaran', 'unit', 'kode_anggaran', 'status_aktif', 'data', 'updated_at'],
        items: db.rapbs,
        getId: (item) => item?.rapbs_id,
        toValues: (item) => [
          item.rapbs_id,
          item.tahun_anggaran || '',
          item.unit || '',
          item.kode_anggaran || '',
          item.status_aktif || 'AKTIF',
          JSON.stringify(item),
          item.updated_at || nowIso,
        ],
        forceAll,
      });
      nextRowMaps.push(['sipose_rapbs', res.nextMap]);
      if (res.wrote) writtenTables.push('sipose_rapbs');
    }

    if (forceAll || hashes.usulan !== lastCollectionHashes.usulan) {
      const res = await syncCollectionBatched(conn, {
        table: 'sipose_usulan',
        pkColumn: 'usulan_id',
        columns: ['usulan_id', 'unit', 'pengusul_id', 'status_usulan', 'data', 'updated_at'],
        updateColumns: ['unit', 'pengusul_id', 'status_usulan', 'data', 'updated_at'],
        items: db.usulan,
        getId: (item) => item?.usulan_id,
        toValues: (item) => [
          item.usulan_id,
          item.unit || '',
          item.pengusul_id || '',
          item.status_usulan || '',
          JSON.stringify(item),
          item.created_at || nowIso,
        ],
        forceAll,
      });
      nextRowMaps.push(['sipose_usulan', res.nextMap]);
      if (res.wrote) writtenTables.push('sipose_usulan');
    }

    if (forceAll || hashes.pengajuan !== lastCollectionHashes.pengajuan) {
      const res = await syncCollectionBatched(conn, {
        table: 'sipose_pengajuan',
        pkColumn: 'pengajuan_id',
        columns: ['pengajuan_id', 'nomor_pengajuan', 'unit', 'status_pengajuan', 'data', 'updated_at'],
        updateColumns: ['nomor_pengajuan', 'unit', 'status_pengajuan', 'data', 'updated_at'],
        items: db.pengajuan,
        getId: (item) => item?.pengajuan_id,
        // Only store metadata references (e.g. Google Drive IDs/URLs) in lampiran, never binary blobs.
        toValues: (item) => [
          item.pengajuan_id,
          item.nomor_pengajuan || '',
          item.unit || '',
          item.status_pengajuan || '',
          JSON.stringify(item),
          item.tanggal_pengajuan || nowIso,
        ],
        forceAll,
      });
      nextRowMaps.push(['sipose_pengajuan', res.nextMap]);
      if (res.wrote) writtenTables.push('sipose_pengajuan');
    }

    if (forceAll || hashes.approval_logs !== lastCollectionHashes.approval_logs) {
      const res = await syncCollectionBatched(conn, {
        table: 'sipose_approval_logs',
        pkColumn: 'log_id',
        columns: ['log_id', 'pengajuan_id', 'level_approval', 'timestamp_str', 'data'],
        updateColumns: ['pengajuan_id', 'level_approval', 'timestamp_str', 'data'],
        items: db.approval_logs,
        getId: (item) => item?.log_id,
        toValues: (item) => [
          item.log_id,
          item.pengajuan_id || '',
          item.level_approval || '',
          item.timestamp || '',
          JSON.stringify(item),
        ],
        forceAll,
      });
      nextRowMaps.push(['sipose_approval_logs', res.nextMap]);
      if (res.wrote) writtenTables.push('sipose_approval_logs');
    }

    if (forceAll || hashes.audit_logs !== lastCollectionHashes.audit_logs) {
      const res = await syncCollectionBatched(conn, {
        table: 'sipose_audit_logs',
        pkColumn: 'audit_id',
        columns: ['audit_id', 'user_id', 'aktivitas', 'timestamp_str', 'data'],
        updateColumns: ['user_id', 'aktivitas', 'timestamp_str', 'data'],
        items: trimmedAudit,
        getId: (item) => item?.audit_id,
        toValues: (item) => [
          item.audit_id,
          item.user_id || '',
          item.aktivitas || '',
          item.timestamp || '',
          JSON.stringify(item),
        ],
        forceAll,
      });
      nextRowMaps.push(['sipose_audit_logs', res.nextMap]);
      if (res.wrote) writtenTables.push('sipose_audit_logs');
    }

    await conn.commit();

    Object.assign(lastCollectionHashes, hashes);
    for (const [table, map] of nextRowMaps) {
      lastRowHashes[table] = map;
    }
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
