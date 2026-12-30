import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type {
  ApprovalLogItem,
  ConnectedDatabase,
  ExternalReferralItem,
  LampiranFile,
  PengajuanItem,
  RapbsItem,
  SchoolUnit,
  SumberDanaType,
  UserPublic,
  UserRole,
  UsulanItem,
} from './src/types/sipose.ts';
import {
  enqueueTidbSync,
  flushPendingTidbWrites,
  getTidbStatus,
  initTidbPool,
  isTidbConnected,
  loadCoreFromTidb,
  syncSnapshotToTidb,
} from './server/tidbStore.ts';

dotenv.config();

const __dirname = (() => {
  try {
    if (typeof import.meta !== 'undefined' && typeof import.meta.url === 'string' && import.meta.url) {
      return path.dirname(fileURLToPath(import.meta.url));
    }
  } catch {
    // Fallback for CommonJS bundles (e.g. Netlify Functions esbuild output)
  }
  return process.cwd();
})();

const IS_SERVERLESS = Boolean(
  process.env.NETLIFY ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.SIPOSE_SERVERLESS === 'true'
);

const DATA_DIR = IS_SERVERLESS
  ? path.resolve('/tmp', 'sipose-data')
  : path.resolve(__dirname, 'data');
const UPLOADS_DIR = IS_SERVERLESS
  ? path.resolve('/tmp', 'sipose-uploads')
  : path.resolve(__dirname, 'uploads');
const DB_PATH = path.resolve(DATA_DIR, 'sipose-db.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 jam

interface UserRecord extends UserPublic {
  password_hash: string;
}

interface AuditLogItem {
  audit_id: string;
  user_id: string;
  nama_user: string;
  role: UserRole;
  aktivitas: string;
  detail: string;
  timestamp: string;
}

interface SiposeDatabase {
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
  users: UserRecord[];
  rapbs: RapbsItem[];
  usulan: UsulanItem[];
  pengajuan: PengajuanItem[];
  approval_logs: ApprovalLogItem[];
  audit_logs: AuditLogItem[];
}

function validateGasUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Format URL Web App GAS tidak valid.');
  }
  if (
    parsed.protocol !== 'https:' ||
    (parsed.hostname !== 'script.google.com' && parsed.hostname !== 'script.googleusercontent.com')
  ) {
    throw new Error('URL GAS harus menggunakan HTTPS dan domain script.google.com.');
  }
  return parsed.toString();
}

function nowFormatted(): string {
  const d = new Date();
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

function normalizeSheetDateString(raw: unknown, dateOnlyIfMidnight = false): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const dt = new Date(s);
    if (!Number.isNaN(dt.getTime())) {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Jakarta',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).formatToParts(dt);
      const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
      const hh = get('hour') === '24' ? '00' : get('hour');
      const mm = get('minute');
      const ss = get('second');
      if (dateOnlyIfMidnight && hh === '00' && mm === '00' && ss === '00') {
        return `${get('day')}/${get('month')}/${get('year')}`;
      }
      return `${get('day')}/${get('month')}/${get('year')} ${hh}:${mm}`;
    }
  }
  return s;
}

function appendNoteHistory(
  existing: string | undefined,
  timestamp: string,
  label: string,
  newNote: string
): string {
  const cleanNew = newNote.trim();
  const cleanExisting = (existing || '').trim();
  if (!cleanNew) return cleanExisting;
  const entry = `[${timestamp} · ${label}] ${cleanNew}`;
  if (!cleanExisting) return entry;
  return `${cleanExisting}\n${entry}`;
}

function canReviewKurikulum(user: UserPublic): boolean {
  const roleLower = String(user.role || '').toLowerCase();
  const jabLower = String(user.jabatan || '').toLowerCase();
  return user.role === 'Super Admin' || roleLower.includes('kurikulum') || jabLower.includes('kurikulum');
}

function canReviewKesiswaan(user: UserPublic): boolean {
  const roleLower = String(user.role || '').toLowerCase();
  const jabLower = String(user.jabatan || '').toLowerCase();
  return user.role === 'Super Admin' || roleLower.includes('kesiswaan') || jabLower.includes('kesiswaan');
}

function canReviewKepsek(user: UserPublic): boolean {
  const jabLower = String(user.jabatan || '').toLowerCase();
  return user.role === 'Super Admin' || user.role === 'Kepala Sekolah' || jabLower.includes('kepala sekolah');
}

function resolveTujuanReviewStatus(tujuan: unknown): {
  status: string;
  label: string;
} {
  const key = String(tujuan || 'KEPALA SEKOLAH').toUpperCase().trim();
  if (key === 'KURIKULUM') {
    return { status: 'Menunggu Review Kurikulum', label: 'Waka Kurikulum' };
  }
  if (key === 'KESISWAAN') {
    return { status: 'Menunggu Review Kesiswaan', label: 'Waka Kesiswaan' };
  }
  return { status: 'Menunggu Review Kepala Sekolah', label: 'Kepala Sekolah' };
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

function safeCompareText(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

interface SessionPayload {
  userId: string;
  role: UserRole;
  unit: SchoolUnit;
  exp: number;
}

function signToken(payload: SessionPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  if (!safeCompareText(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function createInitialDb(): SiposeDatabase {
  return {
    settings: {
      nama_sekolah: 'SMPIT PONDOK DUTA',
      nama_yayasan: 'Yayasan Perguruan Islam Pondok Duta',
      tahun_ajaran: '2026/2027',
      spreadsheet_id: '1JI0NjVKcQzwlr5JDUgjGiQFz_3C-fTKJCFZqPhXFVY8',
      drive_root_folder_id: '13_Z4ML_0CQ6DRVkcmRHXf18PpwdqJa_i',
      gas_webapp_url:
        'https://script.google.com/macros/s/AKfycbwu0Oe1RQRvQe2-ITZvLTGtv4Y8Evq738JWmV1faG-pkuUntUqfBcgPqOO6hrtBdaiI/exec',
      last_sheets_sync: '',
      email_yayasan_default: '',
      email_yayasan_cc: '',
      drive_copy_folder_id: '',
      auto_email_yayasan: true,
    },
    connected_databases: [
      {
        db_id: 'DB-UTAMA',
        nama_sistem: 'DatabaseSipose (Utama)',
        peran: 'UTAMA',
        spreadsheet_id: '1JI0NjVKcQzwlr5JDUgjGiQFz_3C-fTKJCFZqPhXFVY8',
        nama_sheet: 'PENGAJUAN',
        gas_webapp_url:
          'https://script.google.com/macros/s/AKfycbwu0Oe1RQRvQe2-ITZvLTGtv4Y8Evq738JWmV1faG-pkuUntUqfBcgPqOO6hrtBdaiI/exec',
        aktif: true,
        last_sync: '',
        total_rows: 0,
      },
    ],
    external_referrals: [],
    users: [],
    rapbs: [],
    usulan: [],
    pengajuan: [],
    approval_logs: [],
    audit_logs: [],
  };
}

function getEnvGasUrl(): string {
  const raw = process.env.SIPOSE_GAS_URL?.trim() || '';
  if (!raw) return '';
  try {
    return validateGasUrl(raw);
  } catch {
    return '';
  }
}

function getEnvGasSecret(): string {
  return (process.env.SIPOSE_GAS_SECRET || '').trim();
}

let lastGasPullAt = 0;
let lastRujukanPullAt = 0;
let lastTidbRefreshAt = 0;
const GAS_PULL_COOLDOWN_MS = 30_000;
const TIDB_REFRESH_COOLDOWN_MS = 30_000;
let memoryDbCache: SiposeDatabase | null = null;
let storageInitialized = false;
let storageInitPromise: Promise<void> | null = null;
let activeTidbRefreshPromise: Promise<boolean> | null = null;

function readLocalDbFile(): SiposeDatabase {
  const envGasUrl = getEnvGasUrl();
  if (!fs.existsSync(DB_PATH)) {
    const initial = createInitialDb();
    if (envGasUrl) {
      initial.settings.gas_webapp_url = envGasUrl;
      const mainConn = initial.connected_databases.find((d) => d.db_id === 'DB-UTAMA');
      if (mainConn) mainConn.gas_webapp_url = envGasUrl;
    }
    fs.writeFileSync(DB_PATH, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
  const raw = fs.readFileSync(DB_PATH, 'utf8');
  const parsed = JSON.parse(raw) as SiposeDatabase;
  if (!parsed.settings.spreadsheet_id) {
    parsed.settings.spreadsheet_id = '1JI0NjVKcQzwlr5JDUgjGiQFz_3C-fTKJCFZqPhXFVY8';
  }
  if (
    !parsed.settings.drive_root_folder_id ||
    parsed.settings.drive_root_folder_id === '1Rlur8ftvEa81gd0Gd6Fl5byajx5KigMH'
  ) {
    parsed.settings.drive_root_folder_id = '13_Z4ML_0CQ6DRVkcmRHXf18PpwdqJa_i';
  }
  if (parsed.settings.gas_webapp_url === undefined || (!parsed.settings.gas_webapp_url && envGasUrl)) {
    parsed.settings.gas_webapp_url = envGasUrl;
  }
  if (parsed.settings.last_sheets_sync === undefined) {
    parsed.settings.last_sheets_sync = '';
  }
  if (parsed.settings.email_yayasan_default === undefined) {
    parsed.settings.email_yayasan_default = '';
  }
  if (parsed.settings.email_yayasan_cc === undefined) {
    parsed.settings.email_yayasan_cc = '';
  }
  if (parsed.settings.drive_copy_folder_id === undefined) {
    parsed.settings.drive_copy_folder_id = '';
  }
  if (parsed.settings.auto_email_yayasan === undefined) {
    parsed.settings.auto_email_yayasan = true;
  }
  if (!Array.isArray(parsed.connected_databases)) {
    parsed.connected_databases = [
      {
        db_id: 'DB-UTAMA',
        nama_sistem: 'DatabaseSipose (Utama)',
        peran: 'UTAMA',
        spreadsheet_id: parsed.settings.spreadsheet_id,
        nama_sheet: 'PENGAJUAN',
        gas_webapp_url: parsed.settings.gas_webapp_url || '',
        aktif: true,
        last_sync: parsed.settings.last_sheets_sync || '',
        total_rows: 0,
      },
    ];
  }
  if (!Array.isArray(parsed.external_referrals)) {
    parsed.external_referrals = [];
  }
  return parsed;
}

function loadDb(): SiposeDatabase {
  if (isTidbConnected() && memoryDbCache) {
    return memoryDbCache;
  }
  const local = readLocalDbFile();
  if (isTidbConnected()) {
    memoryDbCache = local;
  }
  return local;
}

function saveDb(db: SiposeDatabase): void {
  if (isTidbConnected()) {
    memoryDbCache = db;
  }
  // Keep local JSON mirror for fast boot fallback and to preserve external_referrals (USULAN_GURU)
  // which are intentionally NOT stored in TiDB Cloud.
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), 'utf8');
  if (isTidbConnected()) {
    enqueueTidbSync(db);
  }
}

const SIPOSE_HEADERS_MAP: Record<string, string[]> = {
  MASTER_USER: [
    'user_id',
    'nama',
    'email',
    'username',
    'password',
    'role',
    'unit',
    'jabatan',
    'status_aktif',
    'created_at',
    'updated_at',
    'password_hash',
  ],
  MASTER_UNIT: ['unit_id', 'nama_unit', 'jenjang', 'status_aktif'],
  MASTER_SUMBER_DANA: ['sumber_dana_id', 'nama_sumber_dana', 'kategori', 'status_aktif'],
  MASTER_RAPBS: [
    'rapbs_id',
    'tahun_anggaran',
    'unit',
    'kode_anggaran',
    'nama_pos_anggaran',
    'sumber_dana',
    'total_anggaran',
    'anggaran_terpakai',
    'sisa_anggaran',
    'status_aktif',
    'updated_at',
    'alokasi_bos',
    'alokasi_kas',
    'terpakai_bos',
    'terpakai_kas',
  ],
  SUMBER_DANA: ['sumber_dana_id', 'tahun', 'jenis_dana', 'pagu', 'terpakai', 'sisa'],
  USULAN_PROGRAM: [
    'usulan_id',
    'tanggal_usulan',
    'unit',
    'pengusul_id',
    'pengusul_nama',
    'role_pengusul',
    'nama_program',
    'latar_belakang',
    'tujuan',
    'sasaran',
    'waktu_pelaksanaan',
    'penanggung_jawab',
    'estimasi_biaya',
    'sumber_dana_usulan',
    'status_usulan',
    'created_at',
  ],
  PENGAJUAN: [
    'pengajuan_id',
    'nomor_pengajuan',
    'usulan_id',
    'tanggal_pengajuan',
    'unit',
    'nama_program',
    'pengusul_nama',
    'dibuat_oleh_tu',
    'sumber_dana',
    'kategori_sumber_dana',
    'rapbs_id',
    'kode_anggaran',
    'nama_pos_anggaran',
    'nominal_pengajuan',
    'status_pengajuan',
    'status_kepsek',
    'status_yayasan',
    'nominal_disetujui_yayasan',
    'selisih_anggaran',
    'catatan_tu',
    'catatan_kepsek',
    'catatan_yayasan',
    'tanggal_kirim_kepsek',
    'tanggal_keputusan_kepsek',
    'tanggal_kirim_yayasan',
    'tanggal_keputusan_yayasan',
    'created_at',
    'nominal_riil_bos',
    'nominal_riil_kas',
    'catatan_kurikulum',
    'catatan_kesiswaan',
    'email_yayasan_to',
    'email_yayasan_status',
    'email_yayasan_sent_at',
    'gmail_thread_id',
    'email_meta_json',
  ],
  PENGAJUAN_DOKUMEN: [
    'dokumen_id',
    'pengajuan_id',
    'jenis_dokumen',
    'nama_file',
    'file_id_drive',
    'file_url',
    'uploaded_by',
    'uploaded_at',
    'keterangan',
  ],
  APPROVAL_LOG: [
    'log_id',
    'pengajuan_id',
    'level_approval',
    'approver_id',
    'approver_nama',
    'role',
    'aksi',
    'status_sebelum',
    'status_sesudah',
    'catatan',
    'nominal_disetujui',
    'timestamp',
  ],
  NOTIFIKASI: ['notif_id', 'user_id', 'judul', 'pesan', 'link_tujuan', 'status_baca', 'created_at'],
  AUDIT_LOG: ['audit_id', 'user_id', 'nama_user', 'role', 'aktivitas', 'detail', 'timestamp'],
  SETTING_APP: ['key', 'value', 'keterangan'],
  LAPORAN_REKAP: [
    'rekap_id',
    'bulan',
    'tahun',
    'unit',
    'total_program',
    'total_pengajuan',
    'total_disetujui',
    'updated_at',
  ],
};

function buildExportPayload(db: SiposeDatabase): Record<string, Array<Array<string | number>>> {
  const bosPagu = db.rapbs.reduce((a, r) => a + (r.alokasi_bos || 0), 0);
  const bosPakai = db.rapbs.reduce((a, r) => a + (r.terpakai_bos || 0), 0);
  const kasPagu = db.rapbs.reduce((a, r) => a + (r.alokasi_kas || 0), 0);
  const kasPakai = db.rapbs.reduce((a, r) => a + (r.terpakai_kas || 0), 0);

  const units: SchoolUnit[] = ['TK', 'SD', 'SMP', 'SMA'];
  const laporanRekap = units.map((u) => {
    const list = db.pengajuan.filter((p) => p.unit === u);
    const total = list.reduce((a, p) => a + (p.nominal_pengajuan || 0), 0);
    const disetujui = list
      .filter((p) => p.status_pengajuan === 'Disetujui Yayasan')
      .reduce((a, p) => a + (p.nominal_disetujui_yayasan || 0), 0);
    return [
      `REK-${u}-2026`,
      'Semua',
      '2026',
      u,
      list.length,
      total,
      disetujui,
      nowFormatted(),
    ];
  });

  return {
    MASTER_USER: db.users.map((u) => [
      u.user_id,
      u.nama,
      u.email,
      u.username,
      '********',
      u.role,
      u.unit,
      u.jabatan,
      u.status_aktif,
      u.created_at,
      u.updated_at,
      u.password_hash,
    ]),
    MASTER_UNIT: [
      ['UNIT-TK', 'TKIT Pondok Duta', 'TK', 'AKTIF'],
      ['UNIT-SD', 'SDIT Pondok Duta', 'SD', 'AKTIF'],
      ['UNIT-SMP', 'SMPIT Pondok Duta', 'SMP', 'AKTIF'],
      ['UNIT-SMA', 'SMAIT Pondok Duta', 'SMA', 'AKTIF'],
      ['UNIT-YYS', db.settings.nama_yayasan, 'YAYASAN', 'AKTIF'],
    ],
    MASTER_SUMBER_DANA: [
      ['SD-BOS', 'Dana BOS Reguler', 'PEMERINTAH', 'AKTIF'],
      ['SD-KAS', 'Kas Internal Sekolah', 'INTERNAL', 'AKTIF'],
      ['SD-SHR', 'Sharing Dana (BOS + Kas)', 'KOMBINASI', 'AKTIF'],
    ],
    MASTER_RAPBS: db.rapbs.map((r) => [
      r.rapbs_id,
      r.tahun_anggaran,
      r.unit,
      r.kode_anggaran,
      r.nama_pos_anggaran,
      r.sumber_dana,
      r.total_anggaran,
      r.anggaran_terpakai,
      r.sisa_anggaran,
      r.status_aktif,
      r.updated_at,
      r.alokasi_bos,
      r.alokasi_kas,
      r.terpakai_bos,
      r.terpakai_kas,
    ]),
    SUMBER_DANA: [
      ['SUM-BOS-2026', '2026', 'BOS', bosPagu, bosPakai, bosPagu - bosPakai],
      ['SUM-KAS-2026', '2026', 'KAS SEKOLAH', kasPagu, kasPakai, kasPagu - kasPakai],
    ],
    USULAN_PROGRAM: db.usulan.map((u) => [
      u.usulan_id,
      u.tanggal_usulan,
      u.unit,
      u.pengusul_id,
      u.pengusul_nama,
      u.role_pengusul,
      u.nama_program,
      u.latar_belakang,
      u.tujuan,
      u.sasaran,
      u.waktu_pelaksanaan,
      u.penanggung_jawab,
      u.estimasi_biaya,
      u.sumber_dana_usulan,
      u.status_usulan,
      u.created_at,
    ]),
    PENGAJUAN: db.pengajuan.map((p) => [
      p.pengajuan_id,
      p.nomor_pengajuan,
      p.usulan_id,
      p.tanggal_pengajuan,
      p.unit,
      p.nama_program,
      p.pengusul_nama,
      p.dibuat_oleh_tu,
      p.sumber_dana,
      p.sumber_dana,
      p.rapbs_id,
      p.kode_anggaran,
      p.nama_pos_anggaran,
      p.nominal_pengajuan,
      p.status_pengajuan,
      p.status_kepsek,
      p.status_yayasan,
      p.nominal_disetujui_yayasan,
      p.selisih_anggaran,
      p.catatan_tu,
      p.catatan_kepsek,
      p.catatan_yayasan,
      p.tanggal_kirim_kepsek,
      p.tanggal_keputusan_kepsek,
      p.tanggal_kirim_yayasan,
      p.tanggal_keputusan_yayasan,
      p.tanggal_pengajuan,
      p.nominal_riil_bos,
      p.nominal_riil_kas,
      p.catatan_kurikulum || '',
      p.catatan_kesiswaan || '',
      p.email_yayasan_to || '',
      p.email_yayasan_status || '',
      p.email_yayasan_sent_at || '',
      p.gmail_thread_id || '',
      JSON.stringify({
        cc: p.email_yayasan_cc || '',
        subject: p.email_yayasan_subject || '',
        error: p.email_yayasan_error || '',
        message_ids: p.gmail_message_ids || [],
        drive_links: p.drive_links || [],
        copied_drive_files: p.copied_drive_files || [],
      }),
    ]),
    PENGAJUAN_DOKUMEN: db.pengajuan.flatMap((p) =>
      p.lampiran.map((f) => [
        f.dokumen_id,
        p.pengajuan_id,
        'PROPOSAL_RAB',
        f.nama_file,
        f.stored_name,
        `/api/files/${f.stored_name}`,
        f.uploaded_by,
        f.uploaded_at,
        'Lampiran pengajuan',
      ])
    ),
    APPROVAL_LOG: db.approval_logs.map((l) => [
      l.log_id,
      l.pengajuan_id,
      l.level_approval,
      l.approver_id,
      l.approver_nama,
      l.role,
      l.aksi,
      l.status_sebelum,
      l.status_sesudah,
      l.catatan,
      l.nominal_disetujui,
      l.timestamp,
    ]),
    NOTIFIKASI: [
      [
        'NTF-SYNC',
        'SYSTEM',
        'Sinkronisasi SIPOSE',
        `Sinkronisasi database terakhir pada ${nowFormatted()}`,
        '#',
        'TERBACA',
        nowFormatted(),
      ],
    ],
    AUDIT_LOG: db.audit_logs.map((a) => [
      a.audit_id,
      a.user_id,
      a.nama_user,
      a.role,
      a.aktivitas,
      a.detail,
      a.timestamp,
    ]),
    SETTING_APP: [
      ['NAMA_SEKOLAH', db.settings.nama_sekolah, 'Nama Sekolah Aktif'],
      ['NAMA_YAYASAN', db.settings.nama_yayasan, 'Nama Yayasan Pengelola'],
      ['TAHUN_AJARAN_AKTIF', db.settings.tahun_ajaran, 'Tahun Buku Anggaran Berjalan'],
      ['SPREADSHEET_ID', db.settings.spreadsheet_id, 'ID Database Google Sheets'],
      ['ID_FOLDER_ROOT_DRIVE', db.settings.drive_root_folder_id, 'Folder Utama Lampiran Drive'],
      ['EMAIL_YAYASAN_DEFAULT', db.settings.email_yayasan_default || '', 'Alamat Email Tujuan Yayasan'],
      ['EMAIL_YAYASAN_CC', db.settings.email_yayasan_cc || '', 'CC Email Yayasan Default'],
      ['ID_FOLDER_SALINAN_DRIVE', db.settings.drive_copy_folder_id || '', 'Folder Salinan Lampiran Email Drive'],
      ['AUTO_EMAIL_YAYASAN', db.settings.auto_email_yayasan ? 'YA' : 'TIDAK', 'Otomatis kirim email saat TU eskalasi ke Yayasan'],
    ],
    LAPORAN_REKAP: laporanRekap,
  };
}

function applyImportedSheets(db: SiposeDatabase, body: Record<string, unknown>): number {
  let importedCount = 0;

  if (Array.isArray(body.SETTING_APP)) {
    for (const row of body.SETTING_APP) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const key = String(row[0] || '').trim().toUpperCase();
      const val = String(row[1] || '').trim();
      if (!val) continue;
      if (key === 'NAMA_SEKOLAH') db.settings.nama_sekolah = val;
      if (key === 'NAMA_YAYASAN') db.settings.nama_yayasan = val;
      if (key === 'TAHUN_AJARAN_AKTIF') db.settings.tahun_ajaran = val;
      if (key === 'ID_FOLDER_ROOT_DRIVE') {
        db.settings.drive_root_folder_id =
          val === '1Rlur8ftvEa81gd0Gd6Fl5byajx5KigMH'
            ? '13_Z4ML_0CQ6DRVkcmRHXf18PpwdqJa_i'
            : val;
      }
      if (key === 'EMAIL_YAYASAN_DEFAULT') db.settings.email_yayasan_default = val;
      if (key === 'EMAIL_YAYASAN_CC') db.settings.email_yayasan_cc = val;
      if (key === 'ID_FOLDER_SALINAN_DRIVE') db.settings.drive_copy_folder_id = val;
      if (key === 'AUTO_EMAIL_YAYASAN') {
        db.settings.auto_email_yayasan = ['YA', 'TRUE', '1', 'YES'].includes(val.toUpperCase());
      }
    }
  }

  if (Array.isArray(body.MASTER_RAPBS)) {
    const parsedRapbs: RapbsItem[] = [];
    for (const row of body.MASTER_RAPBS) {
      if (!Array.isArray(row) || !row[0]) continue;
      const kode = String(row[3] || '').trim();
      const totalCol = Math.max(0, Number(row[6]) || 0);
      const terpakaiCol = Math.max(0, Number(row[7]) || 0);
      const sumberRaw = String(row[5] || 'BOS');

      let alokasiBos = Math.max(0, Number(row[11]) || 0);
      let alokasiKas = Math.max(0, Number(row[12]) || 0);
      const sumberDana = resolveRapbsSumberDana(sumberRaw, kode, alokasiBos, alokasiKas);

      if (alokasiBos === 0 && alokasiKas === 0 && totalCol > 0) {
        if (sumberDana === 'Kas Sekolah') {
          alokasiKas = totalCol;
        } else if (sumberDana === 'BOS + Kas') {
          alokasiBos = Math.round(totalCol / 2);
          alokasiKas = totalCol - alokasiBos;
        } else {
          alokasiBos = totalCol;
        }
      }

      const resolvedTotal = alokasiBos + alokasiKas > 0 ? alokasiBos + alokasiKas : totalCol;
      let terpakaiBos = Math.max(0, Number(row[13]) || 0);
      let terpakaiKas = Math.max(0, Number(row[14]) || 0);
      if (terpakaiBos === 0 && terpakaiKas === 0 && terpakaiCol > 0) {
        if (sumberDana === 'Kas Sekolah') {
          terpakaiKas = terpakaiCol;
        } else if (sumberDana === 'BOS + Kas') {
          terpakaiBos = Math.round(terpakaiCol / 2);
          terpakaiKas = terpakaiCol - terpakaiBos;
        } else {
          terpakaiBos = terpakaiCol;
        }
      }
      const resolvedTerpakai = terpakaiBos + terpakaiKas;

      parsedRapbs.push({
        rapbs_id: String(row[0]).trim(),
        tahun_anggaran: String(row[1] || '2026').trim(),
        unit: (String(row[2] || 'SMP').trim() as SchoolUnit),
        kode_anggaran: kode,
        nama_pos_anggaran: String(row[4] || '').trim(),
        sumber_dana: sumberDana,
        alokasi_bos: alokasiBos,
        alokasi_kas: alokasiKas,
        total_anggaran: resolvedTotal,
        terpakai_bos: terpakaiBos,
        terpakai_kas: terpakaiKas,
        anggaran_terpakai: resolvedTerpakai,
        sisa_anggaran: resolvedTotal - resolvedTerpakai,
        status_aktif: String(row[9] || 'AKTIF').toUpperCase() === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF',
        updated_at: normalizeSheetDateString(row[10]) || nowFormatted(),
      });
    }
    db.rapbs = parsedRapbs;
    importedCount += parsedRapbs.length;
  }

  if (Array.isArray(body.USULAN_PROGRAM)) {
    const parsedUsulan: UsulanItem[] = [];
    for (const row of body.USULAN_PROGRAM) {
      if (!Array.isArray(row) || !row[0]) continue;
      const estimasi = Math.max(0, Number(row[12]) || 0);
      const sumberRaw = String(row[13] || 'BOS');
      const sumber: SumberDanaType = sumberRaw.toUpperCase().includes('SHARING') || sumberRaw.includes('+')
        ? 'SHARING'
        : sumberRaw.toLowerCase().includes('kas')
        ? 'Kas Sekolah'
        : 'BOS';
      const bosVal = sumber === 'BOS' ? estimasi : sumber === 'SHARING' ? Math.round(estimasi / 2) : 0;
      const kasVal = sumber === 'Kas Sekolah' ? estimasi : sumber === 'SHARING' ? estimasi - bosVal : 0;
      parsedUsulan.push({
        usulan_id: String(row[0]).trim(),
        tanggal_usulan: normalizeSheetDateString(row[1]) || nowFormatted(),
        unit: (String(row[2] || 'SMP').trim() as SchoolUnit),
        pengusul_id: String(row[3] || ''),
        pengusul_nama: String(row[4] || ''),
        role_pengusul: (String(row[5] || 'Waka') as UserRole),
        nama_program: String(row[6] || ''),
        latar_belakang: String(row[7] || ''),
        tujuan: String(row[8] || ''),
        sasaran: String(row[9] || ''),
        waktu_pelaksanaan: normalizeSheetDateString(row[10], true),
        penanggung_jawab: String(row[11] || ''),
        estimasi_biaya: estimasi,
        nominal_bos: bosVal,
        nominal_kas: kasVal,
        sumber_dana_usulan: sumber,
        status_usulan: String(row[14] || 'Dikirim ke TU'),
        created_at: normalizeSheetDateString(row[15]) || nowFormatted(),
      });
    }
    db.usulan = parsedUsulan;
    importedCount += parsedUsulan.length;
  }

  if (Array.isArray(body.PENGAJUAN)) {
    const existingById = new Map(db.pengajuan.map((p) => [p.pengajuan_id, p]));
    const parsedPengajuan: PengajuanItem[] = [];
    for (const row of body.PENGAJUAN) {
      if (!Array.isArray(row) || !row[0]) continue;
      const id = String(row[0]).trim();
      const prev = existingById.get(id);
      const nom = Math.max(0, Number(row[13]) || 0);
      const sumberRaw = String(row[8] || 'BOS');
      const sumber: SumberDanaType = sumberRaw.toUpperCase().includes('SHARING') || sumberRaw.includes('+')
        ? 'SHARING'
        : sumberRaw.toLowerCase().includes('kas')
        ? 'Kas Sekolah'
        : 'BOS';
      let bosNom = row[27] !== undefined && row[27] !== '' ? Math.max(0, Number(row[27]) || 0) : 0;
      let kasNom = row[28] !== undefined && row[28] !== '' ? Math.max(0, Number(row[28]) || 0) : 0;
      if (bosNom === 0 && kasNom === 0 && nom > 0) {
        if (sumber === 'Kas Sekolah') {
          kasNom = nom;
        } else if (sumber === 'SHARING') {
          bosNom = Math.round(nom / 2);
          kasNom = nom - bosNom;
        } else {
          bosNom = nom;
        }
      }

      parsedPengajuan.push({
        pengajuan_id: id,
        nomor_pengajuan: String(row[1] || ''),
        usulan_id: String(row[2] || ''),
        tanggal_pengajuan: normalizeSheetDateString(row[3]) || nowFormatted(),
        unit: (String(row[4] || 'SMP').trim() as SchoolUnit),
        nama_program: String(row[5] || ''),
        pengusul_nama: String(row[6] || ''),
        dibuat_oleh_tu: String(row[7] || ''),
        sumber_dana: sumber,
        rapbs_id: String(row[10] || ''),
        kode_anggaran: String(row[11] || ''),
        nama_pos_anggaran: String(row[12] || ''),
        nominal_pengajuan: nom,
        nominal_riil_bos: bosNom,
        nominal_riil_kas: kasNom,
        status_pengajuan: String(row[14] || 'Menunggu Review Kepala Sekolah'),
        status_kepsek: String(row[15] || 'PENDING'),
        status_yayasan: String(row[16] || 'PENDING'),
        nominal_disetujui_yayasan: Math.max(0, Number(row[17]) || 0),
        selisih_anggaran: Math.max(0, Number(row[18]) || 0),
        catatan_tu: String(row[19] || ''),
        catatan_kurikulum: String(row[29] || prev?.catatan_kurikulum || ''),
        catatan_kesiswaan: String(row[30] || prev?.catatan_kesiswaan || ''),
        catatan_kepsek: String(row[20] || ''),
        catatan_yayasan: String(row[21] || ''),
        tanggal_kirim_kepsek: normalizeSheetDateString(row[22]),
        tanggal_keputusan_kepsek: normalizeSheetDateString(row[23]),
        tanggal_kirim_yayasan: normalizeSheetDateString(row[24]),
        tanggal_keputusan_yayasan: normalizeSheetDateString(row[25]),
        lampiran: prev?.lampiran || [],
        ...(() => {
          let meta: {
            cc?: string;
            subject?: string;
            error?: string;
            message_ids?: string[];
            drive_links?: Array<{ label: string; url: string; file_id: string }>;
            copied_drive_files?: Array<{
              original_name: string;
              copy_name: string;
              copy_file_id: string;
              copy_url: string;
            }>;
          } = {};
          const rawMeta = typeof row[35] === 'string' ? row[35].trim() : '';
          if (rawMeta) {
            try {
              const parsedMeta = JSON.parse(rawMeta);
              if (parsedMeta && typeof parsedMeta === 'object') meta = parsedMeta;
            } catch {
              // ignore malformed meta json
            }
          }
          const rawEmailStatus = String(row[32] || '').toUpperCase().trim();
          const emailStatus =
            rawEmailStatus === 'TERKIRIM' || rawEmailStatus === 'GAGAL' || rawEmailStatus === 'TIDAK_DIKIRIM'
              ? (rawEmailStatus as 'TERKIRIM' | 'GAGAL' | 'TIDAK_DIKIRIM')
              : prev?.email_yayasan_status;
          return {
            email_yayasan_to: String(row[31] || prev?.email_yayasan_to || '').trim(),
            email_yayasan_status: emailStatus,
            email_yayasan_sent_at: normalizeSheetDateString(row[33]) || prev?.email_yayasan_sent_at || '',
            gmail_thread_id: String(row[34] || prev?.gmail_thread_id || '').trim(),
            email_yayasan_cc: meta.cc ?? prev?.email_yayasan_cc ?? '',
            email_yayasan_subject: meta.subject ?? prev?.email_yayasan_subject ?? '',
            email_yayasan_error: meta.error ?? prev?.email_yayasan_error ?? '',
            gmail_message_ids: Array.isArray(meta.message_ids)
              ? meta.message_ids.filter((m): m is string => typeof m === 'string' && m.length > 0)
              : prev?.gmail_message_ids || [],
            drive_links: Array.isArray(meta.drive_links) ? meta.drive_links : prev?.drive_links || [],
            copied_drive_files: Array.isArray(meta.copied_drive_files)
              ? meta.copied_drive_files
              : prev?.copied_drive_files || [],
          };
        })(),
      });
    }
    db.pengajuan = parsedPengajuan;
    importedCount += parsedPengajuan.length;
  }

  if (Array.isArray(body.APPROVAL_LOG)) {
    const validIds = new Set(db.pengajuan.map((p) => p.pengajuan_id));
    const parsedLogs: ApprovalLogItem[] = [];
    for (const row of body.APPROVAL_LOG) {
      if (!Array.isArray(row) || !row[0] || !row[1]) continue;
      const pid = String(row[1]).trim();
      if (!validIds.has(pid)) continue;
      const levelRaw = String(row[2] || 'TU').toUpperCase().trim();
      const level: ApprovalLogItem['level_approval'] =
        levelRaw === 'KURIKULUM' ||
        levelRaw === 'KESISWAAN' ||
        levelRaw === 'KEPALA SEKOLAH' ||
        levelRaw === 'YAYASAN'
          ? (levelRaw as ApprovalLogItem['level_approval'])
          : 'TU';
      parsedLogs.push({
        log_id: String(row[0]).trim(),
        pengajuan_id: pid,
        level_approval: level,
        approver_id: String(row[3] || ''),
        approver_nama: String(row[4] || ''),
        role: (String(row[5] || 'TU') as UserRole),
        aksi: String(row[6] || ''),
        status_sebelum: String(row[7] || ''),
        status_sesudah: String(row[8] || ''),
        catatan: String(row[9] || ''),
        nominal_disetujui: Number(row[10]) || 0,
        timestamp: normalizeSheetDateString(row[11]),
      });
    }
    db.approval_logs = parsedLogs;
    importedCount += parsedLogs.length;
  } else if (Array.isArray(body.PENGAJUAN)) {
    const validIds = new Set(db.pengajuan.map((p) => p.pengajuan_id));
    db.approval_logs = db.approval_logs.filter((l) => validIds.has(l.pengajuan_id));
  }

  if (Array.isArray(body.MASTER_USER) && body.MASTER_USER.length > 0) {
    const existingById = new Map(db.users.map((u) => [u.user_id, u]));
    const existingByUsername = new Map(db.users.map((u) => [u.username.toLowerCase(), u]));
    for (const row of body.MASTER_USER) {
      if (!Array.isArray(row) || !row[3]) continue;
      const uid = String(row[0] || '').trim();
      const uname = String(row[3]).trim().toLowerCase();
      const rawPwd = String(row[4] || '').trim();
      const storedHashCol = typeof row[11] === 'string' && row[11].includes(':') ? row[11].trim() : '';
      const existing = existingById.get(uid) || existingByUsername.get(uname);
      const roleVal = String(row[5] || 'Waka').trim() as UserRole;
      const unitVal = String(row[6] || 'SMP').trim() as SchoolUnit;
      const statusVal = String(row[8] || 'AKTIF').toUpperCase() === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF';

      if (existing) {
        existing.nama = String(row[1] || existing.nama).trim();
        existing.email = String(row[2] || existing.email).trim();
        existing.username = uname || existing.username;
        existing.role = roleVal;
        existing.unit = unitVal;
        existing.jabatan = String(row[7] || existing.jabatan).trim();
        existing.status_aktif = statusVal;
        if (rawPwd && rawPwd !== '********' && rawPwd.length >= 6) {
          existing.password_hash = hashPassword(rawPwd);
        } else if (storedHashCol) {
          existing.password_hash = storedHashCol;
        }
        existing.updated_at = nowFormatted();
        importedCount += 1;
      } else {
        const resolvedHash =
          rawPwd && rawPwd !== '********' && rawPwd.length >= 6
            ? hashPassword(rawPwd)
            : storedHashCol;
        if (resolvedHash) {
          db.users.push({
            user_id: uid || `USR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
            nama: String(row[1] || uname).trim(),
            email: String(row[2] || `${uname}@sekolah.sch.id`).trim(),
            username: uname,
            password_hash: resolvedHash,
            role: roleVal,
            unit: unitVal,
            jabatan: String(row[7] || roleVal).trim(),
            status_aktif: statusVal,
            created_at: normalizeSheetDateString(row[9]) || nowFormatted(),
            updated_at: nowFormatted(),
          });
          importedCount += 1;
        }
      }
    }
  }

  if (Array.isArray(body.USULAN_GURU)) {
    importedCount += parseUsulanGuruRows(body.USULAN_GURU, db);
  }

  recalculateAllRapbs(db);
  return importedCount;
}

function formatUsulanGuruTimestamp(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return nowFormatted();
  // Handle ISO timestamp serialized by Google Apps Script Date cells (e.g. 2026-07-26T12:47:23.000Z)
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const dt = new Date(s);
    if (!Number.isNaN(dt.getTime())) {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).formatToParts(dt);
      const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
      return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
    }
  }
  return s;
}

function parseReferralTimestampMs(raw: string): number {
  const s = String(raw || '').trim();
  if (!s) return 0;
  // YYYY-MM-DD HH:mm:ss or YYYY-MM-DD
  const isoLike = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (isoLike) {
    const [, y, m, d, hh = '0', mm = '0', ss = '0'] = isoLike;
    return new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)).getTime();
  }
  // DD/MM/YYYY HH:mm
  const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{1,2}))?/);
  if (dmy) {
    const [, d, m, y, hh = '0', mm = '0'] = dmy;
    return new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm)).getTime();
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? 0 : t;
}

function pickObjField(obj: Record<string, unknown>, candidates: string[]): string {
  const entries = Object.entries(obj);
  for (const c of candidates) {
    const lower = c.toLowerCase();
    const match = entries.find(([k]) => k.trim().toLowerCase() === lower);
    if (match && match[1] !== undefined && match[1] !== null) {
      return String(match[1]).trim();
    }
  }
  return '';
}

const USULAN_GURU_HEADERS = [
  'Nama',
  'NIP',
  'Mapel',
  'Tanggal_Usulan',
  'Isi_Usulan',
  'Status',
  'Tanggapan',
];

function parseUsulanGuruRows(rows: unknown[], db: SiposeDatabase): number {
  const existingBySig = new Map<string, ExternalReferralItem>();
  for (const r of db.external_referrals) {
    const sig = `${r.pengusul}|${r.tanggal}|${r.deskripsi.slice(0, 50)}`;
    existingBySig.set(sig, r);
    existingBySig.set(r.kode_asal, r);
  }

  const parsed: ExternalReferralItem[] = [];
  for (let idx = 0; idx < rows.length; idx++) {
    const rawRow = rows[idx];
    let nama = '';
    let nip = '';
    let mapel = '';
    let tanggalRaw: unknown = '';
    let isiUsulan = '';
    let statusAsal = '';
    let tanggapanSheet = '';

    if (Array.isArray(rawRow)) {
      nama = String(rawRow[0] || '').trim();
      nip = String(rawRow[1] || '').trim();
      mapel = String(rawRow[2] || '').trim();
      tanggalRaw = rawRow[3];
      isiUsulan = String(rawRow[4] || '').trim();
      statusAsal = String(rawRow[5] || '').trim();
      tanggapanSheet = String(rawRow[6] || '').trim();
    } else if (rawRow && typeof rawRow === 'object') {
      const obj = rawRow as Record<string, unknown>;
      nama = pickObjField(obj, ['Nama', 'nama', 'Pengusul', 'pengusul']);
      nip = pickObjField(obj, ['NIP', 'nip', 'NIK', 'nik']);
      mapel = pickObjField(obj, ['Mapel', 'mapel', 'Bidang']);
      tanggalRaw = pickObjField(obj, ['Tanggal_Usulan', 'tanggal_usulan', 'Tanggal', 'tanggal']);
      isiUsulan = pickObjField(obj, ['Isi_Usulan', 'isi_usulan', 'Isi', 'Usulan', 'Aspirasi']);
      statusAsal = pickObjField(obj, ['Status', 'status']);
      tanggapanSheet = pickObjField(obj, ['Tanggapan', 'tanggapan', 'Tanggapan_Manajemen']);
    }

    if (!isiUsulan && !nama) continue;
    // Skip accidental header row if present
    if (nama.toLowerCase() === 'nama' && isiUsulan.toLowerCase() === 'isi_usulan') continue;

    const tanggal = formatUsulanGuruTimestamp(tanggalRaw);
    const firstLine = isiUsulan.split(/\r?\n/)[0]?.trim() || 'Usulan Guru';
    const namaProgram = firstLine.length > 90 ? `${firstLine.slice(0, 87)}...` : firstLine;
    const kodeAsal = `UG-${String(idx + 1).padStart(3, '0')}`;
    const sig = `${nama || 'Guru'}|${tanggal}|${isiUsulan.slice(0, 50)}`;
    const prev = existingBySig.get(sig) || existingBySig.get(kodeAsal);
    const linkedUsulanId =
      prev?.status_sipose === 'SUDAH_DIAJUKAN' ? prev.linked_usulan_id : undefined;
    const sheetHasDecision = Boolean(
      statusAsal && statusAsal.toLowerCase() !== 'terkirim'
    );
    const resolvedStatus = sheetHasDecision
      ? statusAsal
      : prev?.ditinjau_at
      ? prev.status_asal || 'Terkirim'
      : statusAsal || 'Terkirim';
    const resolvedTanggapan = tanggapanSheet || prev?.tanggapan_manajemen || '';

    parsed.push({
      rujukan_id: `UG-${idx}-${kodeAsal}`,
      db_id: 'DB-UTAMA',
      nama_sistem: 'Portal Guru (USULAN_GURU)',
      kode_asal: kodeAsal,
      tanggal,
      unit: 'SMP',
      pengusul: nama || 'Guru',
      nip,
      mapel,
      status_asal: resolvedStatus,
      tanggapan_manajemen: resolvedTanggapan,
      ditinjau_oleh: prev?.ditinjau_oleh || '',
      ditinjau_at: prev?.ditinjau_at || '',
      nama_program: namaProgram,
      deskripsi: isiUsulan,
      tujuan: mapel ? `Aspirasi & Kebutuhan ${mapel}` : 'Aspirasi Guru',
      sasaran: mapel || 'Unit Sekolah',
      waktu_pelaksanaan: 'Semester Berjalan',
      estimasi_biaya: 0,
      sumber_dana: 'BOS',
      status_sipose: linkedUsulanId ? 'SUDAH_DIAJUKAN' : 'BELUM_DIAJUKAN',
      linked_usulan_id: linkedUsulanId,
    });
  }

  db.external_referrals = parsed;
  const mainDb = db.connected_databases.find((d) => d.db_id === 'DB-UTAMA');
  if (mainDb) {
    mainDb.total_rows = parsed.length;
    mainDb.last_sync = nowFormatted();
  }
  return parsed.length;
}

async function pushUsulanGuruToGasBridge(
  db: SiposeDatabase
): Promise<{ pushed: boolean; error?: string }> {
  const rawUrl = getEffectiveGasUrl(db);
  if (!rawUrl) {
    return { pushed: false, error: 'URL Web App GAS belum dikonfigurasi.' };
  }

  try {
    const validated = validateGasUrl(rawUrl);
    const rows = db.external_referrals.map((r) => [
      r.pengusul,
      r.nip || '',
      r.mapel || '',
      r.tanggal,
      r.deskripsi || r.nama_program,
      r.status_asal || 'Terkirim',
      r.tanggapan_manajemen || '',
    ]);

    const res = await fetch(validated, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: getEnvGasSecret(),
        headers: { USULAN_GURU: USULAN_GURU_HEADERS },
        sheets: { USULAN_GURU: rows },
      }),
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json: { success?: boolean; message?: string };
    try {
      json = JSON.parse(text);
    } catch {
      return {
        pushed: false,
        error: 'Endpoint GAS mengembalikan non-JSON saat menulis sheet USULAN_GURU.',
      };
    }
    if (!json.success) {
      return {
        pushed: false,
        error: json.message || 'GAS menolak pembaruan sheet USULAN_GURU.',
      };
    }
    const ts = nowFormatted();
    db.settings.last_sheets_sync = ts;
    const mainDb = db.connected_databases.find((d) => d.db_id === 'DB-UTAMA');
    if (mainDb) {
      mainDb.last_sync = ts;
      mainDb.total_rows = rows.length;
    }
    saveDb(db);
    return { pushed: true };
  } catch (err) {
    return {
      pushed: false,
      error: err instanceof Error ? err.message : 'Gagal mengirim perubahan USULAN_GURU ke GAS.',
    };
  }
}

function getEffectiveGasUrl(db: SiposeDatabase): string {
  return db.settings.gas_webapp_url || getEnvGasUrl();
}

async function fetchUsulanGuruViaGas(rawUrl: string): Promise<unknown[] | null> {
  try {
    const validated = validateGasUrl(rawUrl);
    const sep = validated.includes('?') ? '&' : '?';
    const secret = getEnvGasSecret();
    const url = `${validated}${sep}sheet=USULAN_GURU${secret ? `&secret=${encodeURIComponent(secret)}` : ''}`;
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });
    const text = await res.text();
    const json = JSON.parse(text) as { success?: boolean; rows?: unknown[] };
    if (json.success && Array.isArray(json.rows)) {
      return json.rows;
    }
    return null;
  } catch {
    return null;
  }
}

async function refreshUsulanGuruFromSpreadsheet(force = false): Promise<number> {
  const db = loadDb();
  const rawUrl = getEffectiveGasUrl(db);
  if (!rawUrl) return 0;
  if (!force && db.external_referrals.length > 0 && Date.now() - lastRujukanPullAt < GAS_PULL_COOLDOWN_MS) {
    return 0;
  }
  const rows = await fetchUsulanGuruViaGas(rawUrl);
  if (!rows) return 0;
  const count = parseUsulanGuruRows(rows, db);
  lastRujukanPullAt = Date.now();
  // Save locally without triggering a TiDB write since external_referrals stay on Google Spreadsheet.
  if (isTidbConnected()) {
    memoryDbCache = db;
  }
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), 'utf8');
  return count;
}

async function pullFromGasBridge(force = false): Promise<{ pulled: boolean; importedCount: number; error?: string }> {
  const db = loadDb();
  const rawUrl = getEffectiveGasUrl(db);
  if (!rawUrl) return { pulled: false, importedCount: 0 };

  // When TiDB Cloud is active, automatic background pulls only refresh USULAN_GURU (Rujukan Eksternal)
  // from Google Spreadsheet so TiDB stays the single source of truth for core SIPOSE data.
  if (isTidbConnected() && !force) {
    const ugCount = await refreshUsulanGuruFromSpreadsheet(false);
    return { pulled: ugCount > 0, importedCount: ugCount };
  }

  if (!force && db.users.length > 0 && Date.now() - lastGasPullAt < GAS_PULL_COOLDOWN_MS) {
    return { pulled: false, importedCount: 0 };
  }

  try {
    const validated = validateGasUrl(rawUrl);
    const sep = validated.includes('?') ? '&' : '?';
    const secret = getEnvGasSecret();
    const fetchUrl = secret ? `${validated}${sep}secret=${encodeURIComponent(secret)}` : validated;

    const res = await fetch(fetchUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });
    const text = await res.text();
    let json: { success?: boolean; message?: string; sheets?: Record<string, unknown> };
    try {
      json = JSON.parse(text);
    } catch {
      return {
        pulled: false,
        importedCount: 0,
        error: 'Endpoint GAS mengembalikan non-JSON (pastikan Deploy Web App diset "Who has access: Anyone").',
      };
    }
    if (!json.success || !json.sheets) {
      return {
        pulled: false,
        importedCount: 0,
        error: json.message || 'Gagal membaca data dari GAS Web App.',
      };
    }

    let importedCount = applyImportedSheets(db, json.sheets);
    if (!Array.isArray(json.sheets.USULAN_GURU)) {
      const ugRows = await fetchUsulanGuruViaGas(rawUrl);
      if (ugRows) {
        importedCount += parseUsulanGuruRows(ugRows, db);
      }
    }
    db.settings.last_sheets_sync = nowFormatted();
    lastGasPullAt = Date.now();
    saveDb(db);
    return { pulled: true, importedCount };
  } catch (err) {
    return {
      pulled: false,
      importedCount: 0,
      error: err instanceof Error ? err.message : 'Gagal menghubungi endpoint GAS.',
    };
  }
}

async function pushToGasBridge(
  db: SiposeDatabase,
  options: { force?: boolean } = {}
): Promise<{ pushed: boolean; error?: string }> {
  // When TiDB Cloud is active, core SIPOSE data is stored exclusively in TiDB Cloud.
  // Skip automatic full 13-sheet GAS pushes on every save so writes are fast and never double-written.
  // Manual backup pushes pass { force: true }, and Rujukan Eksternal (USULAN_GURU) uses pushUsulanGuruToGasBridge().
  if (isTidbConnected() && !options.force) {
    return { pushed: false };
  }

  const rawUrl = getEffectiveGasUrl(db);
  if (!rawUrl) return { pushed: false };

  try {
    const validated = validateGasUrl(rawUrl);
    const res = await fetch(validated, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: getEnvGasSecret(),
        headers: SIPOSE_HEADERS_MAP,
        sheets: buildExportPayload(db),
      }),
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json: { success?: boolean; message?: string };
    try {
      json = JSON.parse(text);
    } catch {
      return {
        pushed: false,
        error: 'Endpoint GAS mengembalikan non-JSON saat menulis data (cek izin Deploy Web App).',
      };
    }
    if (!json.success) {
      return { pushed: false, error: json.message || 'GAS menolak sinkronisasi data.' };
    }
    db.settings.last_sheets_sync = nowFormatted();
    saveDb(db);
    return { pushed: true };
  } catch (err) {
    return {
      pushed: false,
      error: err instanceof Error ? err.message : 'Gagal mengirim data ke endpoint GAS.',
    };
  }
}

function isValidEmailAddress(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(raw.trim());
}

function parseEmailList(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const parts = raw
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const valid = new Set<string>();
  for (const p of parts) {
    if (isValidEmailAddress(p)) valid.add(p);
  }
  return Array.from(valid);
}

function extractGoogleDriveFileId(rawInput: string): string {
  const s = rawInput.trim();
  if (!s) return '';
  const patterns = [
    /\/file\/d\/([a-zA-Z0-9_-]{15,120})/,
    /\/document\/d\/([a-zA-Z0-9_-]{15,120})/,
    /\/spreadsheets\/d\/([a-zA-Z0-9_-]{15,120})/,
    /\/presentation\/d\/([a-zA-Z0-9_-]{15,120})/,
    /[?&]id=([a-zA-Z0-9_-]{15,120})/,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m && m[1]) return m[1];
  }
  if (/^[a-zA-Z0-9_-]{18,120}$/.test(s)) return s;
  return '';
}

function normalizeDriveLinksInput(
  raw: unknown
): Array<{ label: string; url: string; file_id: string }> {
  if (!Array.isArray(raw)) return [];
  const result: Array<{ label: string; url: string; file_id: string }> = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const urlStr =
      typeof entry === 'string'
        ? entry.trim()
        : entry && typeof entry === 'object' && typeof (entry as { url?: unknown }).url === 'string'
        ? (entry as { url: string }).url.trim()
        : '';
    if (!urlStr) continue;
    const fileId = extractGoogleDriveFileId(urlStr);
    if (!fileId || seen.has(fileId)) continue;
    seen.add(fileId);
    const labelStr =
      entry && typeof entry === 'object' && typeof (entry as { label?: unknown }).label === 'string'
        ? (entry as { label: string }).label.trim()
        : '';
    const canonicalUrl = urlStr.startsWith('http://') || urlStr.startsWith('https://')
      ? urlStr
      : `https://drive.google.com/file/d/${fileId}/view`;
    result.push({
      label: labelStr || `Lampiran Drive (${fileId.slice(0, 8)}...)`,
      url: canonicalUrl,
      file_id: fileId,
    });
  }
  return result.slice(0, 10);
}

interface GasEmailSendResult {
  sent: boolean;
  threadId?: string;
  messageId?: string;
  sentAt?: string;
  copiedFiles: Array<{
    original_name: string;
    copy_name: string;
    copy_file_id: string;
    copy_url: string;
  }>;
  failedDriveFiles: string[];
  error?: string;
}

async function sendYayasanEmailViaGas(
  db: SiposeDatabase,
  item: PengajuanItem,
  options: {
    to: string[];
    cc?: string[];
    driveLinks?: Array<{ label: string; url: string; file_id: string }>;
    catatanPengantar?: string;
  }
): Promise<GasEmailSendResult> {
  const rawUrl = getEffectiveGasUrl(db);
  if (!rawUrl) {
    return {
      sent: false,
      copiedFiles: [],
      failedDriveFiles: [],
      error: 'URL Web App GAS belum dikonfigurasi di menu Pengaturan.',
    };
  }
  if (options.to.length === 0) {
    return {
      sent: false,
      copiedFiles: [],
      failedDriveFiles: [],
      error: 'Alamat email tujuan Yayasan belum diisi atau tidak valid.',
    };
  }

  // Read locally stored uploaded files as base64 (limit ~12MB total raw to respect Gmail attachment ceiling)
  const localFiles: Array<{ name: string; mime_type: string; base64: string }> = [];
  const attachmentDriveFiles: Array<{ name: string; file_id: string; mime_type?: string }> = [];
  const seenDriveIds = new Set<string>();
  let totalRawBytes = 0;
  const maxTotalRawBytes = 12 * 1024 * 1024;
  for (const f of item.lampiran || []) {
    if (!f.stored_name) continue;
    if (f.stored_name.startsWith('drive:')) {
      const fid = f.stored_name.slice(6).trim();
      if (fid && !seenDriveIds.has(fid)) {
        seenDriveIds.add(fid);
        attachmentDriveFiles.push({
          name: f.nama_file || 'lampiran',
          file_id: fid,
          mime_type: f.mime_type || 'application/octet-stream',
        });
      }
      continue;
    }
    const safeName = path.basename(f.stored_name);
    const fullPath = path.resolve(UPLOADS_DIR, safeName);
    if (!fullPath.startsWith(UPLOADS_DIR) || !fs.existsSync(fullPath)) continue;
    try {
      const buf = fs.readFileSync(fullPath);
      if (totalRawBytes + buf.length > maxTotalRawBytes) continue;
      totalRawBytes += buf.length;
      localFiles.push({
        name: f.nama_file || safeName,
        mime_type: f.mime_type || 'application/octet-stream',
        base64: buf.toString('base64'),
      });
    } catch {
      // skip unreadable local file
    }
  }

  const subject = `[${item.nomor_pengajuan}] Pengajuan Anggaran: ${item.nama_program}`;
  const driveFolderId = extractGoogleDriveFileId(
    db.settings.drive_copy_folder_id || db.settings.drive_root_folder_id || ''
  );

  try {
    const validated = validateGasUrl(rawUrl);
    const res = await fetch(validated, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: getEnvGasSecret(),
        action: 'send_yayasan_email',
        payload: {
          pengajuan_id: item.pengajuan_id,
          nomor_pengajuan: item.nomor_pengajuan,
          unit: item.unit,
          nama_sekolah: db.settings.nama_sekolah,
          nama_yayasan: db.settings.nama_yayasan,
          nama_program: item.nama_program,
          pengusul_nama: item.pengusul_nama,
          dibuat_oleh_tu: item.dibuat_oleh_tu,
          kode_anggaran: item.kode_anggaran,
          nama_pos_anggaran: item.nama_pos_anggaran,
          sumber_dana: item.sumber_dana,
          nominal_pengajuan: item.nominal_pengajuan,
          nominal_riil_bos: item.nominal_riil_bos,
          nominal_riil_kas: item.nominal_riil_kas,
          catatan_kurikulum: item.catatan_kurikulum || '',
          catatan_kesiswaan: item.catatan_kesiswaan || '',
          catatan_kepsek: item.catatan_kepsek || '',
          catatan_tu: options.catatanPengantar || item.catatan_tu || '',
          to: options.to.join(', '),
          cc: (options.cc || []).join(', '),
          subject,
          drive_folder_id: driveFolderId,
          attachment_drive_files: attachmentDriveFiles,
          drive_links: (options.driveLinks || item.drive_links || []).filter(
            (d) => d.file_id && !seenDriveIds.has(d.file_id)
          ),
          local_files: localFiles,
          attach_files_only: true,
        },
      }),
      redirect: 'follow',
      signal: AbortSignal.timeout(30000),
    });

    const text = await res.text();
    let json: {
      success?: boolean;
      message?: string;
      threadId?: string;
      messageId?: string;
      sentAt?: string;
      copiedFiles?: Array<{
        original_name: string;
        copy_name: string;
        copy_file_id: string;
        copy_url: string;
      }>;
      failedDriveFiles?: string[];
    };
    try {
      json = JSON.parse(text);
    } catch {
      return {
        sent: false,
        copiedFiles: [],
        failedDriveFiles: [],
        error:
          'Endpoint GAS belum mendukung fitur email/Drive atau mengembalikan non-JSON. Perbarui script GAS 2-Arah di Pengaturan lalu deploy New Version.',
      };
    }

    if (!json.success) {
      return {
        sent: false,
        copiedFiles: Array.isArray(json.copiedFiles) ? json.copiedFiles : [],
        failedDriveFiles: Array.isArray(json.failedDriveFiles) ? json.failedDriveFiles : [],
        error: json.message || 'GAS gagal mengirim email ke Yayasan.',
      };
    }

    return {
      sent: true,
      threadId: json.threadId || '',
      messageId: json.messageId || '',
      sentAt: json.sentAt || nowFormatted(),
      copiedFiles: Array.isArray(json.copiedFiles) ? json.copiedFiles : [],
      failedDriveFiles: Array.isArray(json.failedDriveFiles) ? json.failedDriveFiles : [],
    };
  } catch (err) {
    return {
      sent: false,
      copiedFiles: [],
      failedDriveFiles: [],
      error: err instanceof Error ? err.message : 'Gagal menghubungi GAS untuk mengirim email.',
    };
  }
}

function toPublicUser(u: UserRecord): UserPublic {
  const { password_hash: _ph, ...pub } = u;
  return pub;
}

function generateNomorPengajuan(db: SiposeDatabase, unit: SchoolUnit): string {
  const tahun = new Date().getFullYear().toString();
  const count = db.pengajuan.filter((p) => p.unit === unit).length;
  const nextNum = String(count + 1).padStart(4, '0');
  return `SIPOSE/${unit}/${tahun}/${nextNum}`;
}

function resolveRapbsSumberDana(
  rawSumber: string,
  kodeAnggaran: string,
  alokasiBos: number,
  alokasiKas: number
): RapbsItem['sumber_dana'] {
  if (alokasiBos > 0 && alokasiKas > 0) return 'BOS + Kas';
  const upper = rawSumber.toUpperCase();
  const kodeUpper = kodeAnggaran.toUpperCase();
  if (upper.includes('+') || upper.includes('SHARING') || upper.includes('KOMBINASI')) {
    return 'BOS + Kas';
  }
  if (upper.includes('KAS')) return 'Kas Sekolah';
  if (alokasiBos === 0 && alokasiKas === 0) {
    if (kodeUpper.startsWith('SHARING')) return 'BOS + Kas';
    if (kodeUpper.startsWith('KAS')) return 'Kas Sekolah';
  }
  return 'BOS';
}

function recalculateAllRapbs(db: SiposeDatabase): void {
  const validIds = new Set(db.pengajuan.map((p) => p.pengajuan_id));
  db.approval_logs = db.approval_logs.filter((l) => validIds.has(l.pengajuan_id));

  for (const r of db.rapbs) {
    const sumber = resolveRapbsSumberDana(r.sumber_dana, r.kode_anggaran, r.alokasi_bos, r.alokasi_kas);
    r.sumber_dana = sumber;
    if ((r.alokasi_bos || 0) === 0 && (r.alokasi_kas || 0) === 0 && (r.total_anggaran || 0) > 0) {
      if (sumber === 'Kas Sekolah') {
        r.alokasi_bos = 0;
        r.alokasi_kas = r.total_anggaran;
      } else if (sumber === 'BOS + Kas') {
        r.alokasi_bos = Math.round(r.total_anggaran / 2);
        r.alokasi_kas = r.total_anggaran - r.alokasi_bos;
      } else {
        r.alokasi_bos = r.total_anggaran;
        r.alokasi_kas = 0;
      }
    }
    r.total_anggaran = (r.alokasi_bos || 0) + (r.alokasi_kas || 0);
    r.terpakai_bos = 0;
    r.terpakai_kas = 0;
  }

  for (const p of db.pengajuan) {
    const statusLower = (p.status_pengajuan || '').toLowerCase();
    if (statusLower.includes('ditolak') || statusLower.includes('ditutup')) {
      p.nominal_disetujui_yayasan = 0;
      p.selisih_anggaran = 0;
      continue;
    }

    const target =
      db.rapbs.find((r) => r.rapbs_id === p.rapbs_id) ||
      db.rapbs.find((r) => r.kode_anggaran === p.kode_anggaran && r.unit === p.unit);
    if (!target) continue;

    const effectiveTotal =
      p.status_pengajuan === 'Disetujui Yayasan' && (p.nominal_disetujui_yayasan || 0) > 0
        ? p.nominal_disetujui_yayasan
        : Math.max(0, p.nominal_pengajuan || 0);

    if (effectiveTotal <= 0) continue;

    const rawBos = Math.max(0, p.nominal_riil_bos || 0);
    const rawKas = Math.max(0, p.nominal_riil_kas || 0);
    const rawSum = rawBos + rawKas;

    let bosPart = 0;
    let kasPart = 0;
    if (rawSum > 0) {
      if (rawSum === effectiveTotal) {
        bosPart = rawBos;
        kasPart = rawKas;
      } else if (p.sumber_dana === 'SHARING' && rawKas === 0 && rawBos < effectiveTotal && p.status_pengajuan !== 'Disetujui Yayasan') {
        bosPart = rawBos;
        kasPart = effectiveTotal - bosPart;
        p.nominal_riil_kas = kasPart;
      } else {
        bosPart = Math.round((rawBos / rawSum) * effectiveTotal);
        kasPart = effectiveTotal - bosPart;
      }
    } else if (p.sumber_dana === 'Kas Sekolah') {
      kasPart = effectiveTotal;
      p.nominal_riil_kas = kasPart;
    } else if (p.sumber_dana === 'SHARING') {
      bosPart = Math.round(effectiveTotal / 2);
      kasPart = effectiveTotal - bosPart;
      p.nominal_riil_bos = bosPart;
      p.nominal_riil_kas = kasPart;
    } else {
      bosPart = effectiveTotal;
      p.nominal_riil_bos = bosPart;
    }

    target.terpakai_bos += bosPart;
    target.terpakai_kas += kasPart;
  }

  for (const r of db.rapbs) {
    r.anggaran_terpakai = r.terpakai_bos + r.terpakai_kas;
    r.sisa_anggaran = r.total_anggaran - r.anggaran_terpakai;
  }
}

function adjustRapbsUsage(db: SiposeDatabase, rapbsId: string, deltaBos: number, deltaKas: number): void {
  const target = db.rapbs.find((r) => r.rapbs_id === rapbsId);
  if (!target) return;
  target.terpakai_bos = Math.max(0, (target.terpakai_bos || 0) + deltaBos);
  target.terpakai_kas = Math.max(0, (target.terpakai_kas || 0) + deltaKas);
  target.anggaran_terpakai = target.terpakai_bos + target.terpakai_kas;
  target.sisa_anggaran = target.total_anggaran - target.anggaran_terpakai;
  target.updated_at = nowFormatted();
}

function appendAudit(db: SiposeDatabase, user: UserPublic, aktivitas: string, detail: string): void {
  db.audit_logs.unshift({
    audit_id: `AUD-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    user_id: user.user_id,
    nama_user: user.nama,
    role: user.role,
    aktivitas,
    detail,
    timestamp: nowFormatted(),
  });
  if (db.audit_logs.length > 200) db.audit_logs = db.audit_logs.slice(0, 200);
}

interface AuthedRequest extends Request {
  authUser?: UserPublic;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ success: false, message: 'Sesi tidak valid. Silakan masuk kembali.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({ success: false, message: 'Token sesi kedaluwarsa atau tidak valid.' });
    return;
  }
  const db = loadDb();
  const found = db.users.find((u) => u.user_id === payload.userId);
  if (!found || found.status_aktif !== 'AKTIF') {
    res.status(401).json({ success: false, message: 'Akun tidak ditemukan atau dinonaktifkan.' });
    return;
  }
  req.authUser = toPublicUser(found);
  next();
}

function requireRoles(...roles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser || !roles.includes(req.authUser.role)) {
      res.status(403).json({ success: false, message: 'Anda tidak memiliki hak akses untuk tindakan ini.' });
      return;
    }
    next();
  };
}

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.png', '.jpg', '.jpeg', '.webp']);

function extractDriveFolderIdServer(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const folderMatch = s.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  if (folderMatch) return folderMatch[1];
  const idMatch = s.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (idMatch) return idMatch[1];
  return s;
}

function appendDriveLinksFromAttachments(
  existingLinks: Array<{ label: string; url: string; file_id: string }> | undefined,
  attachments: LampiranFile[]
): Array<{ label: string; url: string; file_id: string }> {
  const result = Array.isArray(existingLinks) ? [...existingLinks] : [];
  const seenIds = new Set(result.map((d) => d.file_id).filter(Boolean));
  for (const f of attachments) {
    if (!f.stored_name || !f.stored_name.startsWith('drive:')) continue;
    const fileId = f.stored_name.slice(6).trim();
    if (!fileId || seenIds.has(fileId)) continue;
    seenIds.add(fileId);
    result.push({
      label: f.nama_file || 'Lampiran',
      url: `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`,
      file_id: fileId,
    });
  }
  return result.slice(0, 20);
}

async function saveBase64Attachments(
  db: SiposeDatabase,
  filesInput: unknown,
  uploaderName: string,
  unit?: string
): Promise<LampiranFile[]> {
  if (!Array.isArray(filesInput) || filesInput.length === 0) return [];
  const maxFiles = Math.min(filesInput.length, 5);
  const validatedFiles: Array<{
    name: string;
    base64: string;
    ext: string;
    mimeType: string;
    buffer: Buffer;
  }> = [];

  for (let i = 0; i < maxFiles; i++) {
    const item = filesInput[i] as { name?: unknown; base64?: unknown };
    if (!item || typeof item.name !== 'string' || typeof item.base64 !== 'string') continue;

    const rawName = path.basename(item.name).replace(/[^\w.\- ()]/g, '_');
    const ext = path.extname(rawName).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      throw new Error(`Tipe file tidak diizinkan: ${ext || 'tidak dikenal'}`);
    }

    const commaIdx = item.base64.indexOf(',');
    if (commaIdx === -1) continue;
    const header = item.base64.slice(0, commaIdx);
    const dataPart = item.base64.slice(commaIdx + 1);
    const mimeMatch = header.match(/^data:([^;]+);base64$/i);
    const mimeType = mimeMatch ? mimeMatch[1] : 'application/octet-stream';

    const buffer = Buffer.from(dataPart, 'base64');
    if (buffer.length > 5 * 1024 * 1024) {
      throw new Error(`Ukuran file ${rawName} melebihi batas 5 MB.`);
    }

    validatedFiles.push({ name: rawName, base64: item.base64, ext, mimeType, buffer });
  }

  if (validatedFiles.length === 0) return [];

  const normalizedUnit = String(unit || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9 _-]/g, '')
    .replace(/\s+/g, ' ');

  // Primary storage: upload directly to Google Drive via GAS Web App so files stay out of TiDB
  // and remain permanently downloadable across serverless containers.
  const rawGasUrl = getEffectiveGasUrl(db);
  if (rawGasUrl) {
    try {
      const validatedGasUrl = validateGasUrl(rawGasUrl);
      const res = await fetch(validatedGasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: getEnvGasSecret(),
          action: 'upload_files',
          payload: {
            folder_id: extractDriveFolderIdServer(db.settings.drive_root_folder_id || ''),
            unit: normalizedUnit,
            uploaded_by: uploaderName,
            files: validatedFiles.map((f) => ({ name: f.name, base64: f.base64 })),
          },
        }),
        redirect: 'follow',
        signal: AbortSignal.timeout(25000),
      });
      const text = await res.text();
      let json: { success?: boolean; files?: LampiranFile[]; message?: string };
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(
          'Endpoint GAS mengembalikan respons non-JSON saat mengunggah file ke Google Drive.'
        );
      }
      if (!json.success || !Array.isArray(json.files)) {
        throw new Error(
          json.message || 'Gagal mengunggah berkas ke Google Drive melalui GAS Web App.'
        );
      }
      return json.files;
    } catch (err) {
      if (IS_SERVERLESS) {
        throw new Error(
          err instanceof Error
            ? `Upload ke Google Drive gagal: ${err.message}`
            : 'Upload ke Google Drive gagal melalui GAS Web App.'
        );
      }
      console.warn(
        '[Drive Upload Fallback to Local]',
        err instanceof Error ? err.message : err
      );
    }
  } else if (IS_SERVERLESS) {
    throw new Error(
      'URL Web App GAS belum dikonfigurasi sehingga berkas tidak dapat diunggah ke Google Drive.'
    );
  }

  // Local dev fallback only when running outside serverless and GAS upload isn't available.
  const results: LampiranFile[] = [];
  for (const f of validatedFiles) {
    const storedName = `${crypto.randomUUID()}${f.ext}`;
    const destPath = path.resolve(UPLOADS_DIR, storedName);
    if (!destPath.startsWith(UPLOADS_DIR + path.sep)) {
      throw new Error('Path file tidak valid.');
    }
    fs.writeFileSync(destPath, f.buffer);

    results.push({
      dokumen_id: `DOC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      nama_file: f.name,
      stored_name: storedName,
      mime_type: f.mimeType,
      size_bytes: f.buffer.length,
      uploaded_by: uploaderName,
      uploaded_at: nowFormatted(),
    });
  }
  return results;
}

async function hydrateCoreFromTidb(): Promise<boolean> {
  if (!isTidbConnected()) return false;
  if (activeTidbRefreshPromise) {
    return activeTidbRefreshPromise;
  }

  activeTidbRefreshPromise = (async () => {
    const localSeed = readLocalDbFile();
    const core = await loadCoreFromTidb();
    if (!core.hasData) return false;
    memoryDbCache = {
      settings: {
        ...localSeed.settings,
        ...(core.settings || {}),
      },
      connected_databases:
        core.connected_databases.length > 0
          ? core.connected_databases
          : localSeed.connected_databases,
      // Rujukan Eksternal stays exclusively linked to Google Spreadsheet (USULAN_GURU)
      external_referrals: memoryDbCache?.external_referrals?.length
        ? memoryDbCache.external_referrals
        : localSeed.external_referrals,
      users: core.users,
      rapbs: core.rapbs,
      usulan: core.usulan,
      pengajuan: core.pengajuan,
      approval_logs: core.approval_logs,
      audit_logs: core.audit_logs,
    };
    recalculateAllRapbs(memoryDbCache);
    try {
      fs.writeFileSync(DB_PATH, JSON.stringify(memoryDbCache, null, 2), 'utf8');
    } catch {
      // Ignore ephemeral cache write failures
    }
    lastTidbRefreshAt = Date.now();
    return true;
  })().finally(() => {
    activeTidbRefreshPromise = null;
  });

  return activeTidbRefreshPromise;
}

async function ensureStorageInitialized(): Promise<void> {
  if (storageInitialized) return;
  if (storageInitPromise) {
    await storageInitPromise;
    return;
  }

  storageInitPromise = (async () => {
    const tidbReady = await initTidbPool();
    if (tidbReady) {
      const hydrated = await hydrateCoreFromTidb();
      if (hydrated) {
        // Non-blocking background refresh so cold start never stalls waiting on Google Spreadsheet.
        if (!IS_SERVERLESS) {
          void refreshUsulanGuruFromSpreadsheet(true).catch(() => {});
        }
        console.log(
          'SIPOSE storage mode: TiDB Cloud (core) + Google Spreadsheet (USULAN_GURU) + Google Drive (files)'
        );
      } else {
        const localSeed = readLocalDbFile();
        memoryDbCache = localSeed;
        const bootPull = await pullFromGasBridge(true);
        const bootDb = bootPull.pulled ? loadDb() : localSeed;
        recalculateAllRapbs(bootDb);
        memoryDbCache = bootDb;
        fs.writeFileSync(DB_PATH, JSON.stringify(bootDb, null, 2), 'utf8');
        const seeded = await syncSnapshotToTidb(bootDb, true);
        if (seeded.synced) {
          console.log(
            'SIPOSE initial migration to TiDB Cloud complete:',
            seeded.writtenTables.join(', ')
          );
        } else {
          console.warn('SIPOSE initial migration to TiDB Cloud warning:', seeded.error);
        }
        lastTidbRefreshAt = Date.now();
      }
    } else {
      const bootPull = await pullFromGasBridge(true);
      if (!bootPull.pulled) {
        const bootDb = readLocalDbFile();
        recalculateAllRapbs(bootDb);
        fs.writeFileSync(DB_PATH, JSON.stringify(bootDb, null, 2), 'utf8');
      }
      console.log(
        'SIPOSE storage mode: local-json fallback (configure TIDB_* secrets to enable TiDB Cloud)'
      );
    }
    storageInitialized = true;
  })().finally(() => {
    storageInitPromise = null;
  });

  await storageInitPromise;
}

export { flushPendingTidbWrites };

export async function createSiposeApiApp(
  options: { mountFrontend?: boolean } = {}
): Promise<express.Express> {
  const { mountFrontend = false } = options;
  await ensureStorageInitialized();

  const app = express();
  app.use(express.json({ limit: '30mb' }));

  // On serverless (Netlify Functions), refresh latest core snapshot from TiDB Cloud
  // before mutating requests or when cache is stale so multiple containers stay in sync.
  if (IS_SERVERLESS) {
    app.use('/api', async (req, _res, next) => {
      if (req.path === '/health') {
        next();
        return;
      }
      try {
        await ensureStorageInitialized();
        if (isTidbConnected()) {
          const isMutation =
            req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE';
          const isStale = Date.now() - lastTidbRefreshAt > TIDB_REFRESH_COOLDOWN_MS;
          if (isMutation || isStale) {
            await flushPendingTidbWrites();
            await hydrateCoreFromTidb();
          }
        }
      } catch (err) {
        console.warn('[TiDB Serverless Refresh]', err instanceof Error ? err.message : err);
      }
      next();
    });
  }

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // --- AUTH ROUTES ---
  app.get('/api/auth/status', async (_req, res) => {
    if (!isTidbConnected()) {
      await pullFromGasBridge(false);
    }
    const db = loadDb();
    res.json({
      initialized: db.users.length > 0,
      hasEnvPasscode: Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0),
      nama_sekolah: db.settings.nama_sekolah,
      nama_yayasan: db.settings.nama_yayasan,
      tahun_ajaran: db.settings.tahun_ajaran,
    });
  });

  app.post('/api/auth/bootstrap', async (req, res) => {
    const db = loadDb();
    if (db.users.length > 0) {
      res.status(409).json({ success: false, message: 'Sistem sudah diaktivasi. Silakan login menggunakan akun yang terdaftar.' });
      return;
    }

    const { nama, username, email, password } = req.body || {};
    if (typeof password !== 'string' || password.length < 6) {
      res.status(400).json({ success: false, message: 'Password minimal 6 karakter.' });
      return;
    }
    const cleanUsername = typeof username === 'string' && username.trim() ? username.trim().toLowerCase() : 'admin';
    const cleanNama = typeof nama === 'string' && nama.trim() ? nama.trim() : 'Super Admin Yayasan';
    const cleanEmail = typeof email === 'string' && email.trim() ? email.trim() : 'admin@sekolah.sch.id';
    const ts = nowFormatted();
    const hashed = hashPassword(password);

    const adminUser: UserRecord = {
      user_id: 'USR-ADMIN',
      nama: cleanNama,
      email: cleanEmail,
      username: cleanUsername,
      password_hash: hashed,
      role: 'Super Admin',
      unit: 'YAYASAN',
      jabatan: 'IT & Keuangan Pusat',
      status_aktif: 'AKTIF',
      created_at: ts,
      updated_at: ts,
    };

    db.users.push(adminUser);

    const pubUser = toPublicUser(adminUser);
    appendAudit(db, pubUser, 'BOOTSTRAP', 'Aktivasi awal sistem SIPOSE selesai.');
    saveDb(db);

    const token = signToken({
      userId: pubUser.user_id,
      role: pubUser.role,
      unit: pubUser.unit,
      exp: Date.now() + SESSION_TTL_MS,
    });

    res.json({ success: true, token, user: pubUser });
  });

  app.post('/api/auth/login', async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      res.status(400).json({ success: false, message: 'Username dan password wajib diisi.' });
      return;
    }

    if (!isTidbConnected()) {
      await pullFromGasBridge(false);
    }
    const db = loadDb();
    const cleanUser = username.trim().toLowerCase();
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();

    if (envPasscode && cleanUser === 'admin' && safeCompareText(password, envPasscode)) {
      let adminUser = db.users.find((u) => u.username.toLowerCase() === 'admin' || u.role === 'Super Admin');
      if (!adminUser) {
        const ts = nowFormatted();
        adminUser = {
          user_id: 'USR-ADMIN',
          nama: 'Super Admin Yayasan',
          email: 'admin@sekolah.sch.id',
          username: 'admin',
          password_hash: hashPassword(envPasscode),
          role: 'Super Admin',
          unit: 'YAYASAN',
          jabatan: 'IT & Keuangan Pusat',
          status_aktif: 'AKTIF',
          created_at: ts,
          updated_at: ts,
        };
        db.users.push(adminUser);
      }
      const pub = toPublicUser(adminUser);
      appendAudit(db, pub, 'LOGIN', 'Login Super Admin melalui environment passcode.');
      saveDb(db);
      const token = signToken({ userId: pub.user_id, role: pub.role, unit: pub.unit, exp: Date.now() + SESSION_TTL_MS });
      res.json({ success: true, token, user: pub });
      return;
    }

    const user = db.users.find((u) => u.username.toLowerCase() === cleanUser);
    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ success: false, message: 'Username atau password salah.' });
      return;
    }

    if (user.status_aktif !== 'AKTIF') {
      res.status(403).json({ success: false, message: 'Akun Anda dinonaktifkan. Hubungi Super Admin.' });
      return;
    }

    const pub = toPublicUser(user);
    appendAudit(db, pub, 'LOGIN', 'User berhasil masuk ke sistem SIPOSE.');
    saveDb(db);

    const token = signToken({ userId: pub.user_id, role: pub.role, unit: pub.unit, exp: Date.now() + SESSION_TTL_MS });
    res.json({ success: true, token, user: pub });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ success: true, user: req.authUser });
  });

  function buildDashboardPayload(db: SiposeDatabase, user: UserPublic) {
    const isGlobal = user.role === 'Yayasan' || user.role === 'Super Admin';
    const scopedPengajuan = isGlobal
      ? db.pengajuan
      : db.pengajuan.filter((p) => p.unit === user.unit);

    const summary = {
      total: scopedPengajuan.length,
      kepsek: scopedPengajuan.filter((p) => p.status_pengajuan === 'Menunggu Review Kepala Sekolah').length,
      yayasan: scopedPengajuan.filter((p) => p.status_pengajuan === 'Menunggu Review Yayasan').length,
      setuju: scopedPengajuan.filter((p) => p.status_pengajuan === 'Disetujui Yayasan').length,
      tolak: scopedPengajuan.filter((p) => p.status_pengajuan.includes('Ditolak')).length,
      revisi: scopedPengajuan.filter(
        (p) =>
          p.status_pengajuan.includes('Revisi') ||
          p.status_pengajuan.includes('Menunggu TU') ||
          p.status_pengajuan.includes('Kembali ke TU')
      ).length,
      nominal: scopedPengajuan.reduce((acc, p) => acc + (p.nominal_pengajuan || 0), 0),
      disetujuiNom: scopedPengajuan.reduce(
        (acc, p) => acc + (p.status_pengajuan === 'Disetujui Yayasan' ? p.nominal_disetujui_yayasan || 0 : 0),
        0
      ),
    };

    const scopedRapbs = isGlobal
      ? db.rapbs
      : db.rapbs.filter((r) => r.unit === user.unit);

    const bosPagu = scopedRapbs.reduce((acc, r) => acc + (r.alokasi_bos || 0), 0);
    const bosTerpakai = scopedRapbs.reduce((acc, r) => acc + (r.terpakai_bos || 0), 0);
    const kasPagu = scopedRapbs.reduce((acc, r) => acc + (r.alokasi_kas || 0), 0);
    const kasTerpakai = scopedRapbs.reduce((acc, r) => acc + (r.terpakai_kas || 0), 0);

    const units: SchoolUnit[] = ['TK', 'SD', 'SMP', 'SMA'];
    const unitSummary = units.map((u) => {
      const unitRapbs = db.rapbs.filter((r) => r.unit === u);
      const unitPg = db.pengajuan.filter((p) => p.unit === u);
      return {
        unit: u,
        pagu: unitRapbs.reduce((a, r) => a + r.total_anggaran, 0),
        terpakai: unitRapbs.reduce((a, r) => a + r.anggaran_terpakai, 0),
        pengajuanCount: unitPg.length,
      };
    });

    return {
      summary,
      sumberDana: {
        bos: { pagu: bosPagu, terpakai: bosTerpakai, sisa: bosPagu - bosTerpakai },
        kas: { pagu: kasPagu, terpakai: kasTerpakai, sisa: kasPagu - kasTerpakai },
      },
      unitSummary,
      recentPengajuan: [...scopedPengajuan].reverse().slice(0, 6),
      settings: db.settings,
    };
  }

  // --- SINGLE-REQUEST BOOTSTRAP (cuts 7 parallel Netlify cold starts down to 1) ---
  app.get('/api/bootstrap', requireAuth, (req: AuthedRequest, res) => {
    const db = loadDb();
    const user = req.authUser!;
    const isGlobal = user.role === 'Yayasan' || user.role === 'Super Admin';
    const usulan = isGlobal ? db.usulan : db.usulan.filter((u) => u.unit === user.unit);
    const pengajuan = isGlobal ? db.pengajuan : db.pengajuan.filter((p) => p.unit === user.unit);
    const rapbs = isGlobal ? db.rapbs : db.rapbs.filter((r) => r.unit === user.unit);
    const rujukanRaw = isGlobal
      ? db.external_referrals
      : db.external_referrals.filter((r) => r.db_id === 'DB-UTAMA' || r.unit === user.unit);
    const rujukan = [...rujukanRaw].sort(
      (a, b) => parseReferralTimestampMs(b.tanggal) - parseReferralTimestampMs(a.tanggal)
    );

    res.json({
      success: true,
      data: {
        user,
        brandSettings: {
          nama_sekolah: db.settings.nama_sekolah,
          nama_yayasan: db.settings.nama_yayasan,
          tahun_ajaran: db.settings.tahun_ajaran,
        },
        dashboard: buildDashboardPayload(db, user),
        usulan: [...usulan].reverse(),
        pengajuan: [...pengajuan].reverse(),
        rapbs,
        databases: db.connected_databases,
        rujukan,
        users: user.role === 'Super Admin' ? db.users.map(toPublicUser) : [],
      },
    });
  });

  // --- DASHBOARD ---
  app.get('/api/dashboard', requireAuth, (req: AuthedRequest, res) => {
    const db = loadDb();
    const user = req.authUser!;
    res.json({
      success: true,
      data: buildDashboardPayload(db, user),
    });
  });

  // --- USULAN PROGRAM ---
  app.get('/api/usulan', requireAuth, (req: AuthedRequest, res) => {
    const db = loadDb();
    const user = req.authUser!;
    const isGlobal = user.role === 'Yayasan' || user.role === 'Super Admin';
    const list = isGlobal ? db.usulan : db.usulan.filter((u) => u.unit === user.unit);
    res.json({ success: true, data: [...list].reverse() });
  });

  app.post('/api/usulan', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = req.body || {};

    const namaProgram = typeof body.nama_program === 'string' ? body.nama_program.trim() : '';
    const sumberDana = body.sumber_dana_usulan as SumberDanaType;
    const penanggungJawab = typeof body.penanggung_jawab === 'string' ? body.penanggung_jawab.trim() : '';
    const latarBelakang = typeof body.latar_belakang === 'string' ? body.latar_belakang.trim() : '';
    const tujuan = typeof body.tujuan === 'string' ? body.tujuan.trim() : '';
    const sasaran = typeof body.sasaran === 'string' ? body.sasaran.trim() : '';
    const waktu = typeof body.waktu_pelaksanaan === 'string' ? body.waktu_pelaksanaan.trim() : '';

    if (!namaProgram || !penanggungJawab || !latarBelakang || !tujuan || !sasaran || !waktu) {
      res.status(400).json({ success: false, message: 'Semua kolom wajib usulan harus diisi.' });
      return;
    }

    const nominalBos = sumberDana === 'SHARING' ? Math.max(0, Number(body.nominal_bos) || 0) : sumberDana === 'BOS' ? Math.max(0, Number(body.estimasi_biaya) || 0) : 0;
    const nominalKas = sumberDana === 'SHARING' ? Math.max(0, Number(body.nominal_kas) || 0) : sumberDana === 'Kas Sekolah' ? Math.max(0, Number(body.estimasi_biaya) || 0) : 0;
    const estimasi = sumberDana === 'SHARING' ? nominalBos + nominalKas : Math.max(0, Number(body.estimasi_biaya) || 0);

    if (estimasi <= 0) {
      res.status(400).json({ success: false, message: 'Estimasi biaya harus lebih besar dari 0.' });
      return;
    }

    const targetUnit: SchoolUnit =
      user.role === 'Super Admin' && ['TK', 'SD', 'SMP', 'SMA'].includes(body.unit)
        ? (body.unit as SchoolUnit)
        : user.unit === 'YAYASAN'
        ? 'SMP'
        : user.unit;

    const rujukanId = typeof body.rujukan_id === 'string' ? body.rujukan_id.trim() : '';
    const db = loadDb();
    const ts = nowFormatted();
    const newUsulan: UsulanItem = {
      usulan_id: `USL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      tanggal_usulan: ts,
      unit: targetUnit,
      pengusul_id: user.user_id,
      pengusul_nama: user.nama,
      role_pengusul: user.role,
      nama_program: namaProgram,
      latar_belakang: latarBelakang,
      tujuan,
      sasaran,
      waktu_pelaksanaan: waktu,
      penanggung_jawab: penanggungJawab,
      estimasi_biaya: estimasi,
      nominal_bos: nominalBos,
      nominal_kas: nominalKas,
      sumber_dana_usulan: sumberDana || 'BOS',
      status_usulan: 'Dikirim ke TU',
      ...(rujukanId ? { rujukan_id: rujukanId } : {}),
      created_at: ts,
    };

    db.usulan.push(newUsulan);
    if (rujukanId) {
      const refItem = db.external_referrals.find((r) => r.rujukan_id === rujukanId);
      if (refItem) {
        refItem.status_sipose = 'SUDAH_DIAJUKAN';
        refItem.linked_usulan_id = newUsulan.usulan_id;
      }
    }
    appendAudit(db, user, 'TAMBAH_USULAN', `Membuat usulan program: ${namaProgram}`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);

    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: gasSync.pushed
        ? 'Usulan program berhasil dikirim ke Tata Usaha & otomatis tersinkron ke DatabaseSipose.'
        : 'Usulan program berhasil dikirim ke Tata Usaha.',
      data: newUsulan,
    });
  });

  async function revertLinkedExternalReferrals(
    db: SiposeDatabase,
    targets: Array<{ usulan_id: string; rujukan_id?: string }>
  ): Promise<{ revertedCount: number; usulanGuruSynced: boolean }> {
    const matched = db.external_referrals.filter((ref) =>
      targets.some(
        (u) =>
          ref.linked_usulan_id === u.usulan_id ||
          (u.rujukan_id && ref.rujukan_id === u.rujukan_id)
      )
    );
    if (matched.length === 0) {
      return { revertedCount: 0, usulanGuruSynced: false };
    }

    const targetIds = new Set(matched.map((r) => r.rujukan_id));
    const targetSigs = new Set(
      matched.map((r) => `${r.pengusul}|${r.tanggal}|${r.deskripsi.slice(0, 50)}`)
    );

    const resetRef = (ref: ExternalReferralItem) => {
      ref.status_sipose = 'BELUM_DIAJUKAN';
      ref.status_asal = 'Terkirim';
      ref.tanggapan_manajemen = '';
      ref.ditinjau_oleh = '';
      ref.ditinjau_at = '';
      delete ref.linked_usulan_id;
    };

    for (const ref of matched) {
      resetRef(ref);
    }
    saveDb(db);

    let usulanGuruSynced = false;
    const rawUrl = getEffectiveGasUrl(db);
    if (rawUrl) {
      const freshRows = await fetchUsulanGuruViaGas(rawUrl);
      if (freshRows && freshRows.length > 0) {
        parseUsulanGuruRows(freshRows, db);
        for (const ref of db.external_referrals) {
          const sig = `${ref.pengusul}|${ref.tanggal}|${ref.deskripsi.slice(0, 50)}`;
          if (targetIds.has(ref.rujukan_id) || targetSigs.has(sig)) {
            resetRef(ref);
          }
        }
        saveDb(db);
      }
      const ugSync = await pushUsulanGuruToGasBridge(db);
      usulanGuruSynced = ugSync.pushed;
    }

    return { revertedCount: matched.length, usulanGuruSynced };
  }

  app.delete('/api/usulan/:id', requireAuth, requireRoles('TU', 'Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const db = loadDb();
    const idx = db.usulan.findIndex((u) => u.usulan_id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ success: false, message: 'Usulan program tidak ditemukan.' });
      return;
    }
    const item = db.usulan[idx];
    if (user.role === 'TU' && item.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Anda tidak berwenang menghapus usulan unit sekolah lain.' });
      return;
    }

    const linkedPengajuan = db.pengajuan.find((p) => p.usulan_id === item.usulan_id);
    if (linkedPengajuan) {
      res.status(400).json({
        success: false,
        message: `Usulan ini sudah terkait pengajuan ${linkedPengajuan.nomor_pengajuan}. Hapus data pengajuan tersebut terlebih dahulu.`,
      });
      return;
    }

    db.usulan.splice(idx, 1);
    appendAudit(db, user, 'HAPUS_USULAN', `TU menghapus usulan ${item.usulan_id} (${item.nama_program})`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);
    const revertResult = await revertLinkedExternalReferrals(db, [
      { usulan_id: item.usulan_id, rujukan_id: item.rujukan_id },
    ]);

    res.json({
      success: true,
      autoSynced: gasSync.pushed || revertResult.usulanGuruSynced,
      message:
        revertResult.revertedCount > 0
          ? `Usulan ${item.usulan_id} (${item.nama_program}) berhasil dihapus dan status rujukan eksternal dikembalikan menjadi Terkirim.`
          : `Usulan ${item.usulan_id} (${item.nama_program}) berhasil dihapus.`,
    });
  });

  app.delete('/api/pengajuan/:id', requireAuth, requireRoles('TU', 'Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const db = loadDb();
    const idx = db.pengajuan.findIndex((p) => p.pengajuan_id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ success: false, message: 'Data pengajuan tidak ditemukan.' });
      return;
    }
    const item = db.pengajuan[idx];
    if (user.role === 'TU' && item.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Anda tidak berwenang menghapus pengajuan unit sekolah lain.' });
      return;
    }

    const deleteUsulan =
      req.query.deleteUsulan === 'true' || Boolean(req.body && req.body.delete_usulan === true);

    db.pengajuan.splice(idx, 1);
    db.approval_logs = db.approval_logs.filter((l) => l.pengajuan_id !== item.pengajuan_id);

    // Clean up orphaned attachment files on disk
    const referencedFiles = new Set(
      db.pengajuan.flatMap((p) => p.lampiran.map((f) => f.stored_name))
    );
    for (const f of item.lampiran || []) {
      if (f.stored_name && !referencedFiles.has(f.stored_name)) {
        const filePath = path.resolve(UPLOADS_DIR, path.basename(f.stored_name));
        if (filePath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(filePath)) {
          try {
            fs.unlinkSync(filePath);
          } catch {
            // ignore unlink errors
          }
        }
      }
    }

    let removedUsulanRef: { usulan_id: string; rujukan_id?: string } | null = null;
    if (item.usulan_id) {
      const usulanIdx = db.usulan.findIndex((u) => u.usulan_id === item.usulan_id);
      if (usulanIdx !== -1) {
        if (deleteUsulan) {
          const removed = db.usulan[usulanIdx];
          removedUsulanRef = { usulan_id: removed.usulan_id, rujukan_id: removed.rujukan_id };
          db.usulan.splice(usulanIdx, 1);
        } else {
          db.usulan[usulanIdx].status_usulan = 'Dikirim ke TU';
        }
      } else if (deleteUsulan) {
        removedUsulanRef = { usulan_id: item.usulan_id };
      }
    }

    recalculateAllRapbs(db);
    appendAudit(
      db,
      user,
      'HAPUS_PENGAJUAN',
      `TU menghapus pengajuan ${item.nomor_pengajuan} (${item.nama_program})`
    );
    saveDb(db);
    const gasSync = await pushToGasBridge(db);
    const revertResult = removedUsulanRef
      ? await revertLinkedExternalReferrals(db, [removedUsulanRef])
      : { revertedCount: 0, usulanGuruSynced: false };

    res.json({
      success: true,
      autoSynced: gasSync.pushed || revertResult.usulanGuruSynced,
      message:
        revertResult.revertedCount > 0
          ? `Pengajuan ${item.nomor_pengajuan} beserta usulan asalnya dihapus dan status rujukan eksternal dikembalikan menjadi Terkirim.`
          : deleteUsulan
          ? `Pengajuan ${item.nomor_pengajuan} beserta usulan asalnya berhasil dihapus.`
          : `Pengajuan ${item.nomor_pengajuan} berhasil dihapus dan saldo RAPBS diperbarui.`,
    });
  });

  // --- PENGAJUAN & RIWAYAT ---
  app.get('/api/pengajuan', requireAuth, (req: AuthedRequest, res) => {
    const db = loadDb();
    const user = req.authUser!;
    const isGlobal = user.role === 'Yayasan' || user.role === 'Super Admin';
    const list = isGlobal ? db.pengajuan : db.pengajuan.filter((p) => p.unit === user.unit);
    res.json({ success: true, data: [...list].reverse() });
  });

  app.get('/api/pengajuan/:id/logs', requireAuth, (req: AuthedRequest, res) => {
    const db = loadDb();
    const user = req.authUser!;
    const item = db.pengajuan.find((p) => p.pengajuan_id === req.params.id);
    const isGlobal = user.role === 'Yayasan' || user.role === 'Super Admin';
    if (item && !isGlobal && item.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Anda tidak berwenang melihat riwayat unit lain.' });
      return;
    }
    const toTsMs = (raw: string | undefined): number => {
      const s = String(raw || '').trim();
      const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
      if (iso) {
        return new Date(
          Number(iso[1]),
          Number(iso[2]) - 1,
          Number(iso[3]),
          Number(iso[4] || 0),
          Number(iso[5] || 0),
          Number(iso[6] || 0)
        ).getTime();
      }
      const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[\s,]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
      if (dmy) {
        return new Date(
          Number(dmy[3]),
          Number(dmy[2]) - 1,
          Number(dmy[1]),
          Number(dmy[4] || 0),
          Number(dmy[5] || 0),
          Number(dmy[6] || 0)
        ).getTime();
      }
      const parsed = Date.parse(s);
      return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
    };
    const logs = db.approval_logs
      .filter((l) => l.pengajuan_id === req.params.id)
      .sort((a, b) => toTsMs(b.timestamp) - toTsMs(a.timestamp));
    res.json({ success: true, data: logs });
  });

  app.post('/api/pengajuan/proses-tu', requireAuth, requireRoles('TU', 'Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = req.body || {};
    const db = loadDb();

    const rapbsId = typeof body.rapbs_id === 'string' ? body.rapbs_id.trim() : '';
    const rapbs = db.rapbs.find((r) => r.rapbs_id === rapbsId);
    if (!rapbs) {
      res.status(400).json({ success: false, message: 'Pos anggaran RAPBS wajib dipilih.' });
      return;
    }

    const jenisSumberDana = body.jenis_sumber_dana as SumberDanaType;
    const nominalBos = jenisSumberDana === 'Kas Sekolah' ? 0 : Math.max(0, Number(body.nominal_riil_bos) || 0);
    const nominalKas = jenisSumberDana === 'BOS' ? 0 : Math.max(0, Number(body.nominal_riil_kas) || 0);
    const totalNominal = nominalBos + nominalKas;

    if (totalNominal <= 0) {
      res.status(400).json({ success: false, message: 'Total nominal pengajuan harus lebih dari Rp 0.' });
      return;
    }

    let uploadedLampiran: LampiranFile[] = [];
    try {
      uploadedLampiran = await saveBase64Attachments(db, body.files, user.nama, rapbs.unit);
    } catch (err) {
      res.status(400).json({ success: false, message: err instanceof Error ? err.message : 'Gagal memproses lampiran.' });
      return;
    }

    const ts = nowFormatted();

    // Check if revising existing Pengajuan
    const existingPengajuanId = typeof body.pengajuan_id === 'string' ? body.pengajuan_id.trim() : '';
    if (existingPengajuanId) {
      const existing = db.pengajuan.find((p) => p.pengajuan_id === existingPengajuanId);
      if (!existing) {
        res.status(404).json({ success: false, message: 'Data pengajuan revisi tidak ditemukan.' });
        return;
      }
      if (user.role === 'TU' && existing.unit !== user.unit) {
        res.status(403).json({ success: false, message: 'Anda tidak berwenang memproses unit lain.' });
        return;
      }

      // Refund old RAPBS usage if previous status wasn't already refunded
      if (!existing.status_pengajuan.includes('Ditolak')) {
        adjustRapbsUsage(db, existing.rapbs_id, -existing.nominal_riil_bos, -existing.nominal_riil_kas);
      }

      if (rapbs.sisa_anggaran < totalNominal) {
        // Restore old usage before failing
        if (!existing.status_pengajuan.includes('Ditolak')) {
          adjustRapbsUsage(db, existing.rapbs_id, existing.nominal_riil_bos, existing.nominal_riil_kas);
        }
        res.status(400).json({
          success: false,
          message: `Sisa saldo pos ${rapbs.kode_anggaran} tidak mencukupi (tersedia Rp ${rapbs.sisa_anggaran.toLocaleString('id-ID')}).`,
        });
        return;
      }

      const prevStatus = existing.status_pengajuan;
      const newCatatanTu = typeof body.catatan_tu === 'string' ? body.catatan_tu.trim() : '';
      const manualNomorRev =
        typeof body.nomor_pengajuan === 'string' ? body.nomor_pengajuan.trim() : '';
      if (
        manualNomorRev &&
        manualNomorRev.toLowerCase() !== existing.nomor_pengajuan.trim().toLowerCase()
      ) {
        const duplicateRev = db.pengajuan.find(
          (p) =>
            p.pengajuan_id !== existing.pengajuan_id &&
            p.nomor_pengajuan.trim().toLowerCase() === manualNomorRev.toLowerCase()
        );
        if (duplicateRev) {
          if (!existing.status_pengajuan.includes('Ditolak')) {
            adjustRapbsUsage(
              db,
              existing.rapbs_id,
              existing.nominal_riil_bos,
              existing.nominal_riil_kas
            );
          }
          res.status(400).json({
            success: false,
            message: `Nomor pengajuan "${manualNomorRev}" sudah digunakan.`,
          });
          return;
        }
        existing.nomor_pengajuan = manualNomorRev;
      }
      const targetReview = resolveTujuanReviewStatus(body.tujuan_review);
      existing.sumber_dana = jenisSumberDana;
      existing.rapbs_id = rapbs.rapbs_id;
      existing.kode_anggaran = rapbs.kode_anggaran;
      existing.nama_pos_anggaran = rapbs.nama_pos_anggaran;
      existing.nominal_riil_bos = nominalBos;
      existing.nominal_riil_kas = nominalKas;
      existing.nominal_pengajuan = totalNominal;
      existing.catatan_tu = appendNoteHistory(
        existing.catatan_tu,
        ts,
        `Revisi TU · ${user.nama}`,
        newCatatanTu
      );
      existing.status_pengajuan = targetReview.status;
      if (targetReview.status === 'Menunggu Review Kepala Sekolah') {
        existing.status_kepsek = 'PENDING';
        existing.tanggal_kirim_kepsek = ts;
      }
      existing.status_yayasan = 'PENDING';
      if (uploadedLampiran.length > 0) {
        const seen = new Set(existing.lampiran.map((f) => f.dokumen_id || `${f.stored_name}:${f.nama_file}`));
        for (const f of uploadedLampiran) {
          const key = f.dokumen_id || `${f.stored_name}:${f.nama_file}`;
          if (!seen.has(key)) {
            seen.add(key);
            existing.lampiran.push(f);
          }
        }
        existing.drive_links = appendDriveLinksFromAttachments(
          existing.drive_links,
          uploadedLampiran
        );
      }

      adjustRapbsUsage(db, rapbs.rapbs_id, nominalBos, nominalKas);

      db.approval_logs.push({
        log_id: `LOG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        pengajuan_id: existing.pengajuan_id,
        level_approval: 'TU',
        approver_id: user.user_id,
        approver_nama: user.nama,
        role: user.role,
        aksi: 'PERBAIKAN_REVISI',
        status_sebelum: prevStatus,
        status_sesudah: targetReview.status,
        catatan: newCatatanTu || `Dokumen telah diperbaiki oleh TU dan dikirim ke ${targetReview.label}.`,
        nominal_disetujui: totalNominal,
        timestamp: ts,
      });

      appendAudit(db, user, 'REVISI_PENGAJUAN', `Memperbaiki pengajuan ${existing.nomor_pengajuan} ke ${targetReview.label}`);
      saveDb(db);
      const gasSync = await pushToGasBridge(db);
      res.json({
        success: true,
        autoSynced: gasSync.pushed,
        message: `Revisi ${existing.nomor_pengajuan} berhasil dikirim ke ${targetReview.label}.`,
        data: existing,
      });
      return;
    }

    // Creating new Pengajuan from Usulan
    const usulanId = typeof body.usulan_id === 'string' ? body.usulan_id.trim() : '';
    const usulan = db.usulan.find((u) => u.usulan_id === usulanId);
    if (!usulan) {
      res.status(404).json({ success: false, message: 'Usulan program tidak ditemukan.' });
      return;
    }
    if (user.role === 'TU' && usulan.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Anda tidak berwenang memproses usulan unit lain.' });
      return;
    }
    if (rapbs.sisa_anggaran < totalNominal) {
      res.status(400).json({
        success: false,
        message: `Sisa saldo pos ${rapbs.kode_anggaran} tidak mencukupi (tersedia Rp ${rapbs.sisa_anggaran.toLocaleString('id-ID')}).`,
      });
      return;
    }

    const nomorPengajuan =
      typeof body.nomor_pengajuan === 'string' ? body.nomor_pengajuan.trim() : '';
    if (!nomorPengajuan) {
      res.status(400).json({
        success: false,
        message: 'Nomor pengajuan wajib diisi secara manual.',
      });
      return;
    }
    const duplicate = db.pengajuan.find(
      (p) => p.nomor_pengajuan.trim().toLowerCase() === nomorPengajuan.toLowerCase()
    );
    if (duplicate) {
      res.status(400).json({
        success: false,
        message: `Nomor pengajuan "${nomorPengajuan}" sudah digunakan. Silakan gunakan nomor lain.`,
      });
      return;
    }
    const pengajuanId = `PGJ-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const rawCatatanAwal = typeof body.catatan_tu === 'string' ? body.catatan_tu.trim() : '';
    const targetReviewNew = resolveTujuanReviewStatus(body.tujuan_review);
    const newPengajuan: PengajuanItem = {
      pengajuan_id: pengajuanId,
      nomor_pengajuan: nomorPengajuan,
      usulan_id: usulan.usulan_id,
      tanggal_pengajuan: ts,
      unit: usulan.unit,
      nama_program: usulan.nama_program,
      pengusul_nama: usulan.pengusul_nama,
      dibuat_oleh_tu: user.nama,
      sumber_dana: jenisSumberDana,
      rapbs_id: rapbs.rapbs_id,
      kode_anggaran: rapbs.kode_anggaran,
      nama_pos_anggaran: rapbs.nama_pos_anggaran,
      nominal_pengajuan: totalNominal,
      nominal_riil_bos: nominalBos,
      nominal_riil_kas: nominalKas,
      status_pengajuan: targetReviewNew.status,
      status_kepsek: 'PENDING',
      status_yayasan: 'PENDING',
      nominal_disetujui_yayasan: 0,
      selisih_anggaran: 0,
      catatan_tu: appendNoteHistory('', ts, `Pengantar TU · ${user.nama}`, rawCatatanAwal),
      catatan_kurikulum: '',
      catatan_kesiswaan: '',
      catatan_kepsek: '',
      catatan_yayasan: '',
      tanggal_kirim_kepsek: targetReviewNew.status === 'Menunggu Review Kepala Sekolah' ? ts : '',
      tanggal_keputusan_kepsek: '',
      tanggal_kirim_yayasan: '',
      tanggal_keputusan_yayasan: '',
      lampiran: uploadedLampiran,
      drive_links: appendDriveLinksFromAttachments([], uploadedLampiran),
    };

    db.pengajuan.push(newPengajuan);
    usulan.status_usulan = `Diteruskan ke ${targetReviewNew.label}`;
    adjustRapbsUsage(db, rapbs.rapbs_id, nominalBos, nominalKas);

    db.approval_logs.push({
      log_id: `LOG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      pengajuan_id: pengajuanId,
      level_approval: 'TU',
      approver_id: user.user_id,
      approver_nama: user.nama,
      role: user.role,
      aksi: 'ESKALASI_TU',
      status_sebelum: 'Dikirim ke TU',
      status_sesudah: targetReviewNew.status,
      catatan: rawCatatanAwal || `Dokumen pengajuan diteruskan ke ${targetReviewNew.label}.`,
      nominal_disetujui: totalNominal,
      timestamp: ts,
    });

    appendAudit(db, user, 'INPUT_PENGAJUAN', `Mengajukan nomor ${nomorPengajuan}`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);

    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: `Pengajuan resmi berhasil disimpan: ${nomorPengajuan}`,
      data: newPengajuan,
    });
  });

  // --- REVIEW KURIKULUM & REVIEW KESISWAAN (Semua keputusan kembali ke TU terlebih dahulu) ---
  app.post('/api/pengajuan/:id/review-kurikulum', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (!canReviewKurikulum(user)) {
      res.status(403).json({ success: false, message: 'Akses ditolak. Khusus jabatan Waka Kurikulum atau Super Admin.' });
      return;
    }
    const { aksi, catatan } = req.body || {};
    if (!['SETUJU', 'PENDING', 'REVISI', 'TOLAK'].includes(aksi)) {
      res.status(400).json({ success: false, message: 'Aksi tidak valid.' });
      return;
    }
    if (typeof catatan !== 'string' || !catatan.trim()) {
      res.status(400).json({ success: false, message: 'Catatan evaluasi Kurikulum wajib diisi.' });
      return;
    }
    const db = loadDb();
    const item = db.pengajuan.find((p) => p.pengajuan_id === req.params.id);
    if (!item) {
      res.status(404).json({ success: false, message: 'Pengajuan tidak ditemukan.' });
      return;
    }
    if (user.role !== 'Super Admin' && user.role !== 'Yayasan' && item.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Anda tidak berwenang meninjau unit sekolah lain.' });
      return;
    }
    if (item.status_pengajuan !== 'Menunggu Review Kurikulum') {
      res.status(400).json({ success: false, message: 'Pengajuan ini tidak berada pada tahap Review Kurikulum.' });
      return;
    }

    const ts = nowFormatted();
    const prevStatus = item.status_pengajuan;
    const nextStatus =
      aksi === 'SETUJU'
        ? 'Disetujui Kurikulum (Menunggu TU)'
        : aksi === 'PENDING'
        ? 'Pending Kurikulum (Kembali ke TU)'
        : aksi === 'REVISI'
        ? 'Revisi Kurikulum'
        : 'Ditolak Kurikulum (Kembali ke TU)';

    item.status_pengajuan = nextStatus;
    item.catatan_kurikulum = appendNoteHistory(
      item.catatan_kurikulum,
      ts,
      `${aksi} · ${user.nama}`,
      catatan
    );
    if (aksi === 'TOLAK') {
      adjustRapbsUsage(db, item.rapbs_id, -item.nominal_riil_bos, -item.nominal_riil_kas);
    }

    db.approval_logs.push({
      log_id: `LOG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      pengajuan_id: item.pengajuan_id,
      level_approval: 'KURIKULUM',
      approver_id: user.user_id,
      approver_nama: user.nama,
      role: user.role,
      aksi,
      status_sebelum: prevStatus,
      status_sesudah: nextStatus,
      catatan: catatan.trim(),
      nominal_disetujui: aksi === 'SETUJU' ? item.nominal_pengajuan : 0,
      timestamp: ts,
    });

    appendAudit(db, user, 'APPROVAL_KURIKULUM', `Keputusan Kurikulum ${aksi} untuk ${item.nomor_pengajuan} (kembali ke TU)`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);

    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: `Keputusan Waka Kurikulum (${aksi}) disimpan dan dikembalikan ke Tata Usaha.`,
      data: item,
    });
  });

  app.post('/api/pengajuan/:id/review-kesiswaan', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (!canReviewKesiswaan(user)) {
      res.status(403).json({ success: false, message: 'Akses ditolak. Khusus jabatan Waka Kesiswaan atau Super Admin.' });
      return;
    }
    const { aksi, catatan } = req.body || {};
    if (!['SETUJU', 'PENDING', 'REVISI', 'TOLAK'].includes(aksi)) {
      res.status(400).json({ success: false, message: 'Aksi tidak valid.' });
      return;
    }
    if (typeof catatan !== 'string' || !catatan.trim()) {
      res.status(400).json({ success: false, message: 'Catatan evaluasi Kesiswaan wajib diisi.' });
      return;
    }
    const db = loadDb();
    const item = db.pengajuan.find((p) => p.pengajuan_id === req.params.id);
    if (!item) {
      res.status(404).json({ success: false, message: 'Pengajuan tidak ditemukan.' });
      return;
    }
    if (user.role !== 'Super Admin' && user.role !== 'Yayasan' && item.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Anda tidak berwenang meninjau unit sekolah lain.' });
      return;
    }
    if (item.status_pengajuan !== 'Menunggu Review Kesiswaan') {
      res.status(400).json({ success: false, message: 'Pengajuan ini tidak berada pada tahap Review Kesiswaan.' });
      return;
    }

    const ts = nowFormatted();
    const prevStatus = item.status_pengajuan;
    const nextStatus =
      aksi === 'SETUJU'
        ? 'Disetujui Kesiswaan (Menunggu TU)'
        : aksi === 'PENDING'
        ? 'Pending Kesiswaan (Kembali ke TU)'
        : aksi === 'REVISI'
        ? 'Revisi Kesiswaan'
        : 'Ditolak Kesiswaan (Kembali ke TU)';

    item.status_pengajuan = nextStatus;
    item.catatan_kesiswaan = appendNoteHistory(
      item.catatan_kesiswaan,
      ts,
      `${aksi} · ${user.nama}`,
      catatan
    );
    if (aksi === 'TOLAK') {
      adjustRapbsUsage(db, item.rapbs_id, -item.nominal_riil_bos, -item.nominal_riil_kas);
    }

    db.approval_logs.push({
      log_id: `LOG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      pengajuan_id: item.pengajuan_id,
      level_approval: 'KESISWAAN',
      approver_id: user.user_id,
      approver_nama: user.nama,
      role: user.role,
      aksi,
      status_sebelum: prevStatus,
      status_sesudah: nextStatus,
      catatan: catatan.trim(),
      nominal_disetujui: aksi === 'SETUJU' ? item.nominal_pengajuan : 0,
      timestamp: ts,
    });

    appendAudit(db, user, 'APPROVAL_KESISWAAN', `Keputusan Kesiswaan ${aksi} untuk ${item.nomor_pengajuan} (kembali ke TU)`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);

    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: `Keputusan Waka Kesiswaan (${aksi}) disimpan dan dikembalikan ke Tata Usaha.`,
      data: item,
    });
  });

  // --- REVIEW KEPALA SEKOLAH (Semua keputusan kembali ke TU terlebih dahulu) ---
  app.post('/api/pengajuan/:id/review-kepsek', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (!canReviewKepsek(user)) {
      res.status(403).json({ success: false, message: 'Akses ditolak. Khusus Kepala Sekolah atau Super Admin.' });
      return;
    }
    const { aksi, catatan } = req.body || {};
    if (!['SETUJU', 'PENDING', 'REVISI', 'TOLAK'].includes(aksi)) {
      res.status(400).json({ success: false, message: 'Aksi tidak valid.' });
      return;
    }
    if (typeof catatan !== 'string' || !catatan.trim()) {
      res.status(400).json({ success: false, message: 'Catatan evaluasi wajib diisi.' });
      return;
    }

    const db = loadDb();
    const item = db.pengajuan.find((p) => p.pengajuan_id === req.params.id);
    if (!item) {
      res.status(404).json({ success: false, message: 'Pengajuan tidak ditemukan.' });
      return;
    }
    if (user.role !== 'Super Admin' && user.role !== 'Yayasan' && item.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Anda tidak berwenang meninjau unit sekolah lain.' });
      return;
    }
    if (item.status_pengajuan !== 'Menunggu Review Kepala Sekolah') {
      res.status(400).json({ success: false, message: 'Pengajuan ini tidak berada pada tahap Review Kepala Sekolah.' });
      return;
    }

    const ts = nowFormatted();
    const prevStatus = item.status_pengajuan;
    const nextStatus =
      aksi === 'SETUJU'
        ? 'Disetujui Kepala Sekolah (Menunggu TU)'
        : aksi === 'PENDING'
        ? 'Pending Kepala Sekolah (Kembali ke TU)'
        : aksi === 'REVISI'
        ? 'Revisi Kepala Sekolah'
        : 'Ditolak Kepala Sekolah (Kembali ke TU)';

    item.status_pengajuan = nextStatus;
    item.status_kepsek = aksi;
    item.catatan_kepsek = appendNoteHistory(
      item.catatan_kepsek,
      ts,
      `${aksi} · ${user.nama}`,
      catatan
    );
    item.tanggal_keputusan_kepsek = ts;
    if (aksi === 'TOLAK') {
      adjustRapbsUsage(db, item.rapbs_id, -item.nominal_riil_bos, -item.nominal_riil_kas);
    }

    db.approval_logs.push({
      log_id: `LOG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      pengajuan_id: item.pengajuan_id,
      level_approval: 'KEPALA SEKOLAH',
      approver_id: user.user_id,
      approver_nama: user.nama,
      role: user.role,
      aksi,
      status_sebelum: prevStatus,
      status_sesudah: nextStatus,
      catatan: catatan.trim(),
      nominal_disetujui: aksi === 'SETUJU' ? item.nominal_pengajuan : 0,
      timestamp: ts,
    });

    appendAudit(db, user, 'APPROVAL_KEPSEK', `Keputusan Kepsek ${aksi} untuk ${item.nomor_pengajuan} (dikembalikan ke TU)`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);

    const outcomeMsg =
      aksi === 'SETUJU'
        ? 'Persetujuan Kepala Sekolah disimpan dan dikembalikan ke Tata Usaha untuk dinaikkan ke Yayasan.'
        : aksi === 'PENDING'
        ? 'Status Pending Kepala Sekolah disimpan dan dikembalikan ke Tata Usaha.'
        : aksi === 'REVISI'
        ? 'Arahan Revisi Kepala Sekolah disimpan dan dikembalikan ke Tata Usaha.'
        : 'Penolakan Kepala Sekolah dicatat dan dikembalikan ke Tata Usaha agar historinya tersimpan.';

    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: outcomeMsg,
      data: item,
    });
  });

  // --- TU JEMBATAN TERUSKAN KE REVIEW BERIKUTNYA (Kurikulum / Kesiswaan / Kepsek / Yayasan) ---
  app.post('/api/pengajuan/:id/teruskan-review', requireAuth, requireRoles('TU', 'Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = req.body || {};
    const db = loadDb();
    const item = db.pengajuan.find((p) => p.pengajuan_id === req.params.id);
    if (!item) {
      res.status(404).json({ success: false, message: 'Pengajuan tidak ditemukan.' });
      return;
    }
    if (user.role === 'TU' && item.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Anda tidak berwenang memproses unit sekolah lain.' });
      return;
    }
    const allowedFromStatuses = [
      'Disetujui Kepala Sekolah (Menunggu TU)',
      'Disetujui Kurikulum (Menunggu TU)',
      'Disetujui Kesiswaan (Menunggu TU)',
    ];
    if (!allowedFromStatuses.includes(item.status_pengajuan)) {
      res.status(400).json({
        success: false,
        message: 'Pengajuan ini belum memiliki persetujuan review yang siap diteruskan oleh TU.',
      });
      return;
    }

    const target = String(body.target || 'YAYASAN').toUpperCase().trim();
    if (!['KURIKULUM', 'KESISWAAN', 'KEPALA SEKOLAH', 'KEPSEK', 'YAYASAN'].includes(target)) {
      res.status(400).json({ success: false, message: 'Tujuan eskalasi tidak valid.' });
      return;
    }

    let uploadedLampiran: LampiranFile[] = [];
    if (Array.isArray(body.files) && body.files.length > 0) {
      try {
        uploadedLampiran = await saveBase64Attachments(db, body.files, user.nama, item.unit);
      } catch (err) {
        res.status(400).json({ success: false, message: err instanceof Error ? err.message : 'Gagal memproses lampiran.' });
        return;
      }
    }

    const ts = nowFormatted();
    const prevStatus = item.status_pengajuan;
    const catatanTambahan = typeof body.catatan_tu === 'string' ? body.catatan_tu.trim() : '';

    let nextStatus = 'Menunggu Review Yayasan';
    let targetLabel = 'Direksi Yayasan';
    let aksiLog = 'ESKALASI_YAYASAN';
    if (target === 'KURIKULUM') {
      nextStatus = 'Menunggu Review Kurikulum';
      targetLabel = 'Waka Kurikulum';
      aksiLog = 'ESKALASI_KURIKULUM';
    } else if (target === 'KESISWAAN') {
      nextStatus = 'Menunggu Review Kesiswaan';
      targetLabel = 'Waka Kesiswaan';
      aksiLog = 'ESKALASI_KESISWAAN';
    } else if (target === 'KEPSEK' || target === 'KEPALA SEKOLAH') {
      nextStatus = 'Menunggu Review Kepala Sekolah';
      targetLabel = 'Kepala Sekolah';
      aksiLog = 'ESKALASI_KEPSEK';
      item.status_kepsek = 'PENDING';
      item.tanggal_kirim_kepsek = ts;
    } else if (target === 'YAYASAN') {
      item.status_yayasan = 'PENDING';
      item.tanggal_kirim_yayasan = ts;
    }

    if (catatanTambahan) {
      item.catatan_tu = appendNoteHistory(
        item.catatan_tu,
        ts,
        `Teruskan ke ${targetLabel} · ${user.nama}`,
        catatanTambahan
      );
    }
    if (uploadedLampiran.length > 0) {
      const seen = new Set(item.lampiran.map((f) => f.dokumen_id || `${f.stored_name}:${f.nama_file}`));
      for (const f of uploadedLampiran) {
        const key = f.dokumen_id || `${f.stored_name}:${f.nama_file}`;
        if (!seen.has(key)) {
          seen.add(key);
          item.lampiran.push(f);
        }
      }
      item.drive_links = appendDriveLinksFromAttachments(item.drive_links, uploadedLampiran);
    }

    if (Array.isArray(body.drive_links)) {
      const normalizedLinks = normalizeDriveLinksInput(body.drive_links);
      if (normalizedLinks.length > 0) {
        const merged = [...(item.drive_links || [])];
        const seenIds = new Set(merged.map((d) => d.file_id || d.url));
        for (const nl of normalizedLinks) {
          const key = nl.file_id || nl.url;
          if (!seenIds.has(key)) {
            seenIds.add(key);
            merged.push(nl);
          }
        }
        item.drive_links = merged.slice(0, 20);
      }
    }

    item.status_pengajuan = nextStatus;

    db.approval_logs.push({
      log_id: `LOG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      pengajuan_id: item.pengajuan_id,
      level_approval: 'TU',
      approver_id: user.user_id,
      approver_nama: user.nama,
      role: user.role,
      aksi: aksiLog,
      status_sebelum: prevStatus,
      status_sesudah: nextStatus,
      catatan: catatanTambahan || `Tata Usaha meneruskan dokumen ke ${targetLabel}.`,
      nominal_disetujui: item.nominal_pengajuan,
      timestamp: ts,
    });

    appendAudit(db, user, aksiLog, `TU meneruskan ${item.nomor_pengajuan} ke ${targetLabel}`);
    saveDb(db);

    let emailResult: GasEmailSendResult | null = null;
    if (target === 'YAYASAN') {
      const rawTo =
        typeof body.email_to === 'string' && body.email_to.trim()
          ? body.email_to.trim()
          : db.settings.email_yayasan_default || '';
      const rawCc =
        typeof body.email_cc === 'string'
          ? body.email_cc.trim()
          : db.settings.email_yayasan_cc || '';
      const shouldSendEmail =
        typeof body.kirim_email === 'boolean'
          ? body.kirim_email
          : Boolean(db.settings.auto_email_yayasan && rawTo);

      if (shouldSendEmail) {
        const toList = parseEmailList(rawTo);
        const ccList = parseEmailList(rawCc);
        item.email_yayasan_to = toList.join(', ');
        item.email_yayasan_cc = ccList.join(', ');
        item.email_yayasan_subject = `[${item.nomor_pengajuan}] Pengajuan Anggaran: ${item.nama_program}`;

        emailResult = await sendYayasanEmailViaGas(db, item, {
          to: toList,
          cc: ccList,
          driveLinks: item.drive_links || [],
          catatanPengantar: catatanTambahan,
        });

        if (emailResult.sent) {
          item.email_yayasan_status = 'TERKIRIM';
          item.email_yayasan_sent_at = emailResult.sentAt || nowFormatted();
          item.email_yayasan_error = '';
          if (emailResult.threadId) item.gmail_thread_id = emailResult.threadId;
          if (emailResult.messageId) {
            const existingIds = new Set(item.gmail_message_ids || []);
            existingIds.add(emailResult.messageId);
            item.gmail_message_ids = Array.from(existingIds);
          }
          if (emailResult.copiedFiles.length > 0) {
            item.copied_drive_files = emailResult.copiedFiles;
          }
          db.approval_logs.push({
            log_id: `LOG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
            pengajuan_id: item.pengajuan_id,
            level_approval: 'TU',
            approver_id: user.user_id,
            approver_nama: user.nama,
            role: user.role,
            aksi: 'EMAIL_YAYASAN_TERKIRIM',
            status_sebelum: nextStatus,
            status_sesudah: nextStatus,
            catatan: `Email otomatis terkirim ke ${item.email_yayasan_to}${
              emailResult.copiedFiles.length > 0
                ? ` beserta ${emailResult.copiedFiles.length} salinan berkas Drive.`
                : '.'
            }`,
            nominal_disetujui: item.nominal_pengajuan,
            timestamp: nowFormatted(),
          });
          appendAudit(db, user, 'EMAIL_YAYASAN_TERKIRIM', `Email ${item.nomor_pengajuan} terkirim ke ${item.email_yayasan_to}`);
        } else {
          item.email_yayasan_status = 'GAGAL';
          item.email_yayasan_error = emailResult.error || 'Gagal mengirim email Yayasan.';
          if (emailResult.copiedFiles.length > 0) {
            item.copied_drive_files = emailResult.copiedFiles;
          }
          appendAudit(db, user, 'EMAIL_YAYASAN_GAGAL', `Email ${item.nomor_pengajuan} gagal: ${item.email_yayasan_error}`);
        }
        saveDb(db);
      } else {
        item.email_yayasan_status = 'TIDAK_DIKIRIM';
        saveDb(db);
      }
    }

    const gasSync = await pushToGasBridge(db);

    let responseMessage = `Pengajuan ${item.nomor_pengajuan} berhasil diteruskan ke ${targetLabel}.`;
    if (emailResult) {
      if (emailResult.sent) {
        const copyNote =
          emailResult.copiedFiles.length > 0
            ? ` (${emailResult.copiedFiles.length} lampiran Drive disalin & dilampirkan)`
            : '';
        const warnNote =
          emailResult.failedDriveFiles.length > 0
            ? ` Namun ${emailResult.failedDriveFiles.length} link Drive gagal disalin.`
            : '';
        responseMessage = `Pengajuan ${item.nomor_pengajuan} dikirim ke akun Yayasan & email ${item.email_yayasan_to}${copyNote}.${warnNote}`;
      } else {
        responseMessage = `Pengajuan ${item.nomor_pengajuan} masuk ke akun Yayasan, tetapi pengiriman email gagal: ${emailResult.error}`;
      }
    }

    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      emailSent: emailResult ? emailResult.sent : undefined,
      emailError: emailResult && !emailResult.sent ? emailResult.error : undefined,
      message: responseMessage,
      data: item,
    });
  });

  // --- TU NAIKKAN KE YAYASAN (Backward-compatible wrapper) ---
  app.post('/api/pengajuan/:id/teruskan-yayasan', requireAuth, requireRoles('TU', 'Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = req.body || {};
    const db = loadDb();
    const item = db.pengajuan.find((p) => p.pengajuan_id === req.params.id);
    if (!item) {
      res.status(404).json({ success: false, message: 'Pengajuan tidak ditemukan.' });
      return;
    }
    if (user.role === 'TU' && item.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Anda tidak berwenang memproses unit sekolah lain.' });
      return;
    }
    const allowed = [
      'Disetujui Kepala Sekolah (Menunggu TU)',
      'Disetujui Kurikulum (Menunggu TU)',
      'Disetujui Kesiswaan (Menunggu TU)',
    ];
    if (!allowed.includes(item.status_pengajuan)) {
      res.status(400).json({
        success: false,
        message: 'Hanya pengajuan yang telah disetujui peninjau yang dapat dinaikkan ke Yayasan oleh TU.',
      });
      return;
    }

    let uploadedLampiran: LampiranFile[] = [];
    if (Array.isArray(body.files) && body.files.length > 0) {
      try {
        uploadedLampiran = await saveBase64Attachments(db, body.files, user.nama, item.unit);
      } catch (err) {
        res.status(400).json({ success: false, message: err instanceof Error ? err.message : 'Gagal memproses lampiran.' });
        return;
      }
    }

    const ts = nowFormatted();
    const prevStatus = item.status_pengajuan;
    const catatanTambahan = typeof body.catatan_tu_yayasan === 'string' ? body.catatan_tu_yayasan.trim() : '';

    if (catatanTambahan) {
      item.catatan_tu = appendNoteHistory(
        item.catatan_tu,
        ts,
        `Eskalasi Yayasan · ${user.nama}`,
        catatanTambahan
      );
    }
    if (uploadedLampiran.length > 0) {
      const seen = new Set(item.lampiran.map((f) => f.dokumen_id || `${f.stored_name}:${f.nama_file}`));
      for (const f of uploadedLampiran) {
        const key = f.dokumen_id || `${f.stored_name}:${f.nama_file}`;
        if (!seen.has(key)) {
          seen.add(key);
          item.lampiran.push(f);
        }
      }
      item.drive_links = appendDriveLinksFromAttachments(item.drive_links, uploadedLampiran);
    }
    if (Array.isArray(body.drive_links)) {
      const normalizedLinks = normalizeDriveLinksInput(body.drive_links);
      if (normalizedLinks.length > 0) {
        const merged = [...(item.drive_links || [])];
        const seenIds = new Set(merged.map((d) => d.file_id || d.url));
        for (const nl of normalizedLinks) {
          const key = nl.file_id || nl.url;
          if (!seenIds.has(key)) {
            seenIds.add(key);
            merged.push(nl);
          }
        }
        item.drive_links = merged.slice(0, 20);
      }
    }

    item.status_pengajuan = 'Menunggu Review Yayasan';
    item.status_yayasan = 'PENDING';
    item.tanggal_kirim_yayasan = ts;

    db.approval_logs.push({
      log_id: `LOG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      pengajuan_id: item.pengajuan_id,
      level_approval: 'TU',
      approver_id: user.user_id,
      approver_nama: user.nama,
      role: user.role,
      aksi: 'ESKALASI_YAYASAN',
      status_sebelum: prevStatus,
      status_sesudah: 'Menunggu Review Yayasan',
      catatan: catatanTambahan || 'Tata Usaha menaikkan pengajuan yang telah disetujui ke Direksi Yayasan.',
      nominal_disetujui: item.nominal_pengajuan,
      timestamp: ts,
    });

    appendAudit(db, user, 'ESKALASI_YAYASAN', `TU menaikkan ${item.nomor_pengajuan} ke Yayasan`);
    saveDb(db);

    let emailResult: GasEmailSendResult | null = null;
    const rawTo =
      typeof body.email_to === 'string' && body.email_to.trim()
        ? body.email_to.trim()
        : db.settings.email_yayasan_default || '';
    const rawCc =
      typeof body.email_cc === 'string'
        ? body.email_cc.trim()
        : db.settings.email_yayasan_cc || '';
    const shouldSendEmail =
      typeof body.kirim_email === 'boolean'
        ? body.kirim_email
        : Boolean(db.settings.auto_email_yayasan && rawTo);

    if (shouldSendEmail) {
      const toList = parseEmailList(rawTo);
      const ccList = parseEmailList(rawCc);
      item.email_yayasan_to = toList.join(', ');
      item.email_yayasan_cc = ccList.join(', ');
      item.email_yayasan_subject = `[${item.nomor_pengajuan}] Pengajuan Anggaran: ${item.nama_program}`;
      emailResult = await sendYayasanEmailViaGas(db, item, {
        to: toList,
        cc: ccList,
        driveLinks: item.drive_links || [],
        catatanPengantar: catatanTambahan,
      });
      if (emailResult.sent) {
        item.email_yayasan_status = 'TERKIRIM';
        item.email_yayasan_sent_at = emailResult.sentAt || nowFormatted();
        item.email_yayasan_error = '';
        if (emailResult.threadId) item.gmail_thread_id = emailResult.threadId;
        if (emailResult.messageId) {
          const existingIds = new Set(item.gmail_message_ids || []);
          existingIds.add(emailResult.messageId);
          item.gmail_message_ids = Array.from(existingIds);
        }
        if (emailResult.copiedFiles.length > 0) item.copied_drive_files = emailResult.copiedFiles;
      } else {
        item.email_yayasan_status = 'GAGAL';
        item.email_yayasan_error = emailResult.error || 'Gagal mengirim email Yayasan.';
      }
      saveDb(db);
    }

    const gasSync = await pushToGasBridge(db);

    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      emailSent: emailResult ? emailResult.sent : undefined,
      emailError: emailResult && !emailResult.sent ? emailResult.error : undefined,
      message: emailResult
        ? emailResult.sent
          ? `Pengajuan ${item.nomor_pengajuan} dinaikkan ke Yayasan & dikirim ke email ${item.email_yayasan_to}.`
          : `Pengajuan ${item.nomor_pengajuan} masuk ke akun Yayasan, tetapi email gagal: ${emailResult.error}`
        : `Pengajuan ${item.nomor_pengajuan} berhasil dinaikkan ke Direksi Yayasan.`,
      data: item,
    });
  });

  // --- TU KIRIM / KIRIM ULANG EMAIL YAYASAN (dengan salinan lampiran Drive) ---
  app.post('/api/pengajuan/:id/kirim-email-yayasan', requireAuth, requireRoles('TU', 'Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = req.body || {};
    const db = loadDb();
    const item = db.pengajuan.find((p) => p.pengajuan_id === req.params.id);
    if (!item) {
      res.status(404).json({ success: false, message: 'Pengajuan tidak ditemukan.' });
      return;
    }
    if (user.role === 'TU' && item.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Anda tidak berwenang memproses unit sekolah lain.' });
      return;
    }

    const rawTo =
      typeof body.email_to === 'string' && body.email_to.trim()
        ? body.email_to.trim()
        : item.email_yayasan_to || db.settings.email_yayasan_default || '';
    const rawCc =
      typeof body.email_cc === 'string'
        ? body.email_cc.trim()
        : item.email_yayasan_cc || db.settings.email_yayasan_cc || '';
    const toList = parseEmailList(rawTo);
    const ccList = parseEmailList(rawCc);

    if (toList.length === 0) {
      res.status(400).json({
        success: false,
        message: 'Alamat email tujuan Yayasan belum valid. Isi terlebih dahulu di formulir atau menu Pengaturan.',
      });
      return;
    }

    if (Array.isArray(body.drive_links)) {
      item.drive_links = normalizeDriveLinksInput(body.drive_links);
    }

    item.email_yayasan_to = toList.join(', ');
    item.email_yayasan_cc = ccList.join(', ');
    item.email_yayasan_subject = `[${item.nomor_pengajuan}] Pengajuan Anggaran: ${item.nama_program}`;

    const emailResult = await sendYayasanEmailViaGas(db, item, {
      to: toList,
      cc: ccList,
      driveLinks: item.drive_links || [],
      catatanPengantar: typeof body.catatan_tu === 'string' ? body.catatan_tu.trim() : '',
    });

    const ts = nowFormatted();
    if (emailResult.sent) {
      item.email_yayasan_status = 'TERKIRIM';
      item.email_yayasan_sent_at = emailResult.sentAt || ts;
      item.email_yayasan_error = '';
      if (emailResult.threadId) item.gmail_thread_id = emailResult.threadId;
      if (emailResult.messageId) {
        const existingIds = new Set(item.gmail_message_ids || []);
        existingIds.add(emailResult.messageId);
        item.gmail_message_ids = Array.from(existingIds);
      }
      if (emailResult.copiedFiles.length > 0) {
        item.copied_drive_files = emailResult.copiedFiles;
      }
      db.approval_logs.push({
        log_id: `LOG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        pengajuan_id: item.pengajuan_id,
        level_approval: 'TU',
        approver_id: user.user_id,
        approver_nama: user.nama,
        role: user.role,
        aksi: 'EMAIL_YAYASAN_TERKIRIM',
        status_sebelum: item.status_pengajuan,
        status_sesudah: item.status_pengajuan,
        catatan: `Email dikirim ke ${item.email_yayasan_to}${
          emailResult.copiedFiles.length > 0
            ? ` beserta ${emailResult.copiedFiles.length} salinan berkas Drive.`
            : '.'
        }`,
        nominal_disetujui: item.nominal_pengajuan,
        timestamp: ts,
      });
      appendAudit(db, user, 'EMAIL_YAYASAN_TERKIRIM', `Email ${item.nomor_pengajuan} dikirim ke ${item.email_yayasan_to}`);
      saveDb(db);
      await pushToGasBridge(db);

      const copyNote =
        emailResult.copiedFiles.length > 0
          ? ` (${emailResult.copiedFiles.length} berkas Drive berhasil disalin & dilampirkan)`
          : '';
      const warnNote =
        emailResult.failedDriveFiles.length > 0
          ? ` Peringatan: ${emailResult.failedDriveFiles.length} link Drive gagal disalin.`
          : '';
      res.json({
        success: true,
        message: `Email pengajuan ${item.nomor_pengajuan} berhasil dikirim ke ${item.email_yayasan_to}${copyNote}.${warnNote}`,
        data: item,
      });
      return;
    }

    item.email_yayasan_status = 'GAGAL';
    item.email_yayasan_error = emailResult.error || 'Gagal mengirim email Yayasan.';
    appendAudit(db, user, 'EMAIL_YAYASAN_GAGAL', `Gagal kirim email ${item.nomor_pengajuan}: ${item.email_yayasan_error}`);
    saveDb(db);
    await pushToGasBridge(db);

    res.status(502).json({
      success: false,
      message: item.email_yayasan_error,
      data: item,
    });
  });

  // --- SINKRONISASI MASUK MANUAL BALASAN EMAIL GMAIL VIA GAS ---
  app.post('/api/pengajuan/sync-email-replies', requireAuth, requireRoles('TU', 'Super Admin', 'Yayasan', 'Kepala Sekolah'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const db = loadDb();
    const rawUrl = getEffectiveGasUrl(db);
    if (!rawUrl) {
      res.status(400).json({
        success: false,
        message: 'URL Web App GAS belum dikonfigurasi di menu Pengaturan.',
      });
      return;
    }

    const candidates = db.pengajuan.filter((p) => {
      if (user.role === 'TU' && p.unit !== user.unit) return false;
      return Boolean(p.gmail_thread_id) || p.email_yayasan_status === 'TERKIRIM';
    });

    if (candidates.length === 0) {
      res.json({
        success: true,
        checkedCount: 0,
        newRepliesCount: 0,
        message: 'Belum ada pengajuan yang memiliki riwayat pengiriman email Yayasan untuk diperiksa.',
      });
      return;
    }

    try {
      const validated = validateGasUrl(rawUrl);
      const payloadItems = candidates.map((p) => ({
        pengajuan_id: p.pengajuan_id,
        nomor_pengajuan: p.nomor_pengajuan,
        thread_id: p.gmail_thread_id || '',
        known_message_ids: p.gmail_message_ids || [],
      }));

      const gasRes = await fetch(validated, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: getEnvGasSecret(),
          action: 'sync_email_replies',
          payload: { items: payloadItems },
        }),
        redirect: 'follow',
        signal: AbortSignal.timeout(25000),
      });

      const text = await gasRes.text();
      let json: {
        success?: boolean;
        message?: string;
        checkedCount?: number;
        replies?: Array<{
          pengajuan_id: string;
          thread_id?: string;
          message_id: string;
          from?: string;
          date?: string;
          body?: string;
          attachment_names?: string[];
        }>;
      };
      try {
        json = JSON.parse(text);
      } catch {
        res.status(502).json({
          success: false,
          message:
            'Endpoint GAS belum mendukung sinkronisasi balasan email. Perbarui script GAS 2-Arah di Pengaturan lalu deploy New Version.',
        });
        return;
      }

      if (!json.success) {
        res.status(502).json({
          success: false,
          message: json.message || 'GAS gagal membaca balasan email dari Gmail.',
        });
        return;
      }

      const replies = Array.isArray(json.replies) ? json.replies : [];
      let newRepliesCount = 0;
      const updatedIds = new Set<string>();

      for (const rep of replies) {
        if (!rep || !rep.pengajuan_id || !rep.message_id) continue;
        const targetItem = db.pengajuan.find((p) => p.pengajuan_id === rep.pengajuan_id);
        if (!targetItem) continue;

        const knownSet = new Set(targetItem.gmail_message_ids || []);
        if (knownSet.has(rep.message_id)) continue;

        knownSet.add(rep.message_id);
        targetItem.gmail_message_ids = Array.from(knownSet);
        if (rep.thread_id && !targetItem.gmail_thread_id) {
          targetItem.gmail_thread_id = rep.thread_id;
        }

        const senderLabel = (rep.from || 'Email Yayasan').trim();
        const replyTime = normalizeSheetDateString(rep.date) || nowFormatted();
        const cleanBody = String(rep.body || '(Balasan email tanpa teks)').trim().slice(0, 2000);
        const attSuffix =
          Array.isArray(rep.attachment_names) && rep.attachment_names.length > 0
            ? `\n[Lampiran balasan: ${rep.attachment_names.join(', ')}]`
            : '';

        targetItem.catatan_yayasan = appendNoteHistory(
          targetItem.catatan_yayasan,
          replyTime,
          `Balasan Email · ${senderLabel}`,
          `${cleanBody}${attSuffix}`
        );

        db.approval_logs.push({
          log_id: `LOG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          pengajuan_id: targetItem.pengajuan_id,
          level_approval: 'YAYASAN',
          approver_id: 'GMAIL_SYNC',
          approver_nama: senderLabel,
          role: 'Yayasan',
          aksi: 'BALASAN_EMAIL_MASUK',
          status_sebelum: targetItem.status_pengajuan,
          status_sesudah: targetItem.status_pengajuan,
          catatan: `${cleanBody}${attSuffix}`,
          nominal_disetujui: targetItem.nominal_disetujui_yayasan || 0,
          timestamp: replyTime,
        });

        newRepliesCount += 1;
        updatedIds.add(targetItem.pengajuan_id);
      }

      if (newRepliesCount > 0) {
        appendAudit(
          db,
          user,
          'SYNC_EMAIL_REPLIES',
          `Menarik ${newRepliesCount} balasan email baru pada ${updatedIds.size} pengajuan.`
        );
        saveDb(db);
        await pushToGasBridge(db);
      }

      res.json({
        success: true,
        checkedCount: json.checkedCount ?? candidates.length,
        newRepliesCount,
        syncedPengajuanIds: Array.from(updatedIds),
        message:
          newRepliesCount > 0
            ? `Ditemukan ${newRepliesCount} balasan email baru pada ${updatedIds.size} pengajuan dan ditambahkan ke catatan.`
            : `Sudah diperiksa ${candidates.length} utas email Yayasan. Tidak ada balasan baru.`,
      });
    } catch (err) {
      res.status(502).json({
        success: false,
        message: err instanceof Error ? err.message : 'Gagal menghubungi GAS untuk mengecek balasan email.',
      });
    }
  });

  // --- TU KONFIRMASI & ARSIPKAN PENOLAKAN DARI PENINJAU ---
  app.post('/api/pengajuan/:id/selesai-penolakan-tu', requireAuth, requireRoles('TU', 'Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = req.body || {};
    const db = loadDb();
    const item = db.pengajuan.find((p) => p.pengajuan_id === req.params.id);
    if (!item) {
      res.status(404).json({ success: false, message: 'Pengajuan tidak ditemukan.' });
      return;
    }
    if (user.role === 'TU' && item.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Anda tidak berwenang memproses unit sekolah lain.' });
      return;
    }
    const rejectStatuses: Record<string, string> = {
      'Ditolak Kepala Sekolah (Kembali ke TU)': 'Ditolak Kepala Sekolah',
      'Ditolak Kurikulum (Kembali ke TU)': 'Ditolak Kurikulum',
      'Ditolak Kesiswaan (Kembali ke TU)': 'Ditolak Kesiswaan',
    };
    const finalStatus = rejectStatuses[item.status_pengajuan];
    if (!finalStatus) {
      res.status(400).json({
        success: false,
        message: 'Pengajuan ini tidak berada pada status penolakan yang menunggu konfirmasi TU.',
      });
      return;
    }

    const ts = nowFormatted();
    const prevStatus = item.status_pengajuan;
    const catatanTu = typeof body.catatan_tu === 'string' ? body.catatan_tu.trim() : '';
    if (catatanTu) {
      item.catatan_tu = appendNoteHistory(
        item.catatan_tu,
        ts,
        `Arsip Penolakan · ${user.nama}`,
        catatanTu
      );
    }
    item.status_pengajuan = finalStatus;

    db.approval_logs.push({
      log_id: `LOG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      pengajuan_id: item.pengajuan_id,
      level_approval: 'TU',
      approver_id: user.user_id,
      approver_nama: user.nama,
      role: user.role,
      aksi: 'KONFIRMASI_PENOLAKAN_TU',
      status_sebelum: prevStatus,
      status_sesudah: finalStatus,
      catatan: catatanTu || 'Tata Usaha menerima dan mengarsipkan hasil penolakan.',
      nominal_disetujui: 0,
      timestamp: ts,
    });

    appendAudit(db, user, 'KONFIRMASI_PENOLAKAN_TU', `TU mencatat penolakan ${item.nomor_pengajuan} (${finalStatus})`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);

    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: `Penolakan ${item.nomor_pengajuan} telah dicatat TU ke riwayat selesai.`,
      data: item,
    });
  });

  // --- REVIEW YAYASAN ---
  app.post('/api/pengajuan/:id/review-yayasan', requireAuth, requireRoles('Yayasan', 'Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const { aksi, nominal_disetujui, catatan } = req.body || {};
    if (!['SETUJU', 'REVISI', 'TOLAK'].includes(aksi)) {
      res.status(400).json({ success: false, message: 'Aksi tidak valid.' });
      return;
    }
    if (typeof catatan !== 'string' || !catatan.trim()) {
      res.status(400).json({ success: false, message: 'Catatan / klausul keputusan wajib diisi.' });
      return;
    }

    const db = loadDb();
    const item = db.pengajuan.find((p) => p.pengajuan_id === req.params.id);
    if (!item) {
      res.status(404).json({ success: false, message: 'Pengajuan tidak ditemukan.' });
      return;
    }
    if (item.status_pengajuan !== 'Menunggu Review Yayasan') {
      res.status(400).json({ success: false, message: 'Pengajuan ini tidak berada pada tahap Review Yayasan.' });
      return;
    }

    const ts = nowFormatted();
    const prevStatus = item.status_pengajuan;
    const nomApproved = aksi === 'SETUJU' ? Math.max(0, Number(nominal_disetujui) || 0) : 0;
    if (aksi === 'SETUJU' && nomApproved <= 0) {
      res.status(400).json({ success: false, message: 'Nominal disetujui harus lebih dari Rp 0.' });
      return;
    }

    const selisih = item.nominal_pengajuan - nomApproved;
    const nextStatus =
      aksi === 'SETUJU'
        ? 'Disetujui Yayasan'
        : aksi === 'REVISI'
        ? 'Revisi Yayasan'
        : 'Ditolak Yayasan';

    item.status_pengajuan = nextStatus;
    item.status_yayasan = aksi;
    item.nominal_disetujui_yayasan = nomApproved;
    item.selisih_anggaran = aksi === 'SETUJU' ? selisih : 0;
    item.catatan_yayasan = appendNoteHistory(
      item.catatan_yayasan,
      ts,
      `${aksi} · ${user.nama}`,
      catatan
    );
    item.tanggal_keputusan_yayasan = ts;

    if (aksi === 'TOLAK') {
      adjustRapbsUsage(db, item.rapbs_id, -item.nominal_riil_bos, -item.nominal_riil_kas);
    } else if (aksi === 'SETUJU' && selisih > 0 && item.nominal_pengajuan > 0) {
      const ratioBos = item.nominal_riil_bos / item.nominal_pengajuan;
      const ratioKas = item.nominal_riil_kas / item.nominal_pengajuan;
      adjustRapbsUsage(db, item.rapbs_id, -Math.round(selisih * ratioBos), -Math.round(selisih * ratioKas));
    }

    db.approval_logs.push({
      log_id: `LOG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      pengajuan_id: item.pengajuan_id,
      level_approval: 'YAYASAN',
      approver_id: user.user_id,
      approver_nama: user.nama,
      role: user.role,
      aksi,
      status_sebelum: prevStatus,
      status_sesudah: nextStatus,
      catatan: catatan.trim(),
      nominal_disetujui: nomApproved,
      timestamp: ts,
    });

    appendAudit(db, user, 'APPROVAL_YAYASAN', `Keputusan Yayasan ${aksi} untuk ${item.nomor_pengajuan}`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);

    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: `Keputusan Yayasan (${aksi}) berhasil disimpan.`,
      data: item,
    });
  });

  // --- MASTER RAPBS ---
  app.get('/api/rapbs', requireAuth, (req: AuthedRequest, res) => {
    const db = loadDb();
    const user = req.authUser!;
    const isGlobal = user.role === 'Yayasan' || user.role === 'Super Admin';
    const list = isGlobal ? db.rapbs : db.rapbs.filter((r) => r.unit === user.unit);
    res.json({ success: true, data: list });
  });

  app.post('/api/rapbs/recalculate', requireAuth, requireRoles('TU', 'Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const db = loadDb();
    recalculateAllRapbs(db);
    for (const r of db.rapbs) {
      r.updated_at = nowFormatted();
    }
    appendAudit(db, user, 'HITUNG_ULANG_RAPBS', 'Menghitung ulang seluruh saldo Master RAPBS berdasarkan transaksi pengajuan aktif.');
    saveDb(db);
    const gasSync = await pushToGasBridge(db);
    const isGlobal = user.role === 'Yayasan' || user.role === 'Super Admin';
    const list = isGlobal ? db.rapbs : db.rapbs.filter((r) => r.unit === user.unit);
    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: gasSync.pushed
        ? 'Saldo Master RAPBS berhasil dihitung ulang dari database & disinkronkan ke Google Sheets.'
        : 'Saldo Master RAPBS berhasil dihitung ulang berdasarkan data pengajuan aktif.',
      data: list,
    });
  });

  app.post('/api/rapbs', requireAuth, requireRoles('TU', 'Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = req.body || {};
    const kode = typeof body.kode_anggaran === 'string' ? body.kode_anggaran.trim().toUpperCase() : '';
    const namaPos = typeof body.nama_pos_anggaran === 'string' ? body.nama_pos_anggaran.trim() : '';
    const unit = (user.role === 'Super Admin' ? body.unit : user.unit) as SchoolUnit;
    const alokasiBos = Math.max(0, Number(body.alokasi_bos) || 0);
    const alokasiKas = Math.max(0, Number(body.alokasi_kas) || 0);
    const total = alokasiBos + alokasiKas;

    if (!kode || !namaPos || !['TK', 'SD', 'SMP', 'SMA'].includes(unit) || total <= 0) {
      res.status(400).json({ success: false, message: 'Kode, nama pos, unit sekolah, dan nominal alokasi wajib valid.' });
      return;
    }

    const db = loadDb();
    const ts = nowFormatted();
    const sumberDana: RapbsItem['sumber_dana'] =
      alokasiBos > 0 && alokasiKas > 0 ? 'BOS + Kas' : alokasiBos > 0 ? 'BOS' : 'Kas Sekolah';

    const newItem: RapbsItem = {
      rapbs_id: `RAPBS-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      tahun_anggaran: typeof body.tahun_anggaran === 'string' && body.tahun_anggaran.trim() ? body.tahun_anggaran.trim() : '2026',
      unit,
      kode_anggaran: kode,
      nama_pos_anggaran: namaPos,
      sumber_dana: sumberDana,
      alokasi_bos: alokasiBos,
      alokasi_kas: alokasiKas,
      total_anggaran: total,
      terpakai_bos: 0,
      terpakai_kas: 0,
      anggaran_terpakai: 0,
      sisa_anggaran: total,
      status_aktif: 'AKTIF',
      updated_at: ts,
    };

    db.rapbs.push(newItem);
    appendAudit(db, user, 'TAMBAH_RAPBS', `Menambah pos anggaran ${kode} (${unit})`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);
    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: 'Pos anggaran RAPBS berhasil ditambahkan.',
      data: newItem,
    });
  });

  app.put('/api/rapbs/:id', requireAuth, requireRoles('TU', 'Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = req.body || {};
    const db = loadDb();
    const item = db.rapbs.find((r) => r.rapbs_id === req.params.id);
    if (!item) {
      res.status(404).json({ success: false, message: 'Pos RAPBS tidak ditemukan.' });
      return;
    }
    if (user.role === 'TU' && item.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Tidak diizinkan mengubah pos unit lain.' });
      return;
    }

    const alokasiBos = Math.max(
      0,
      body.alokasi_bos !== undefined ? Number(body.alokasi_bos) || 0 : item.alokasi_bos
    );
    const alokasiKas = Math.max(
      0,
      body.alokasi_kas !== undefined ? Number(body.alokasi_kas) || 0 : item.alokasi_kas
    );
    const total = alokasiBos + alokasiKas;
    if (total < item.anggaran_terpakai) {
      res.status(400).json({ success: false, message: 'Total pagu tidak boleh lebih kecil dari dana yang sudah terpakai.' });
      return;
    }

    if (typeof body.nama_pos_anggaran === 'string' && body.nama_pos_anggaran.trim()) {
      item.nama_pos_anggaran = body.nama_pos_anggaran.trim();
    }
    if (typeof body.kode_anggaran === 'string' && body.kode_anggaran.trim()) {
      item.kode_anggaran = body.kode_anggaran.trim().toUpperCase();
    }
    item.alokasi_bos = alokasiBos;
    item.alokasi_kas = alokasiKas;
    item.total_anggaran = total;
    item.sumber_dana = alokasiBos > 0 && alokasiKas > 0 ? 'BOS + Kas' : alokasiBos > 0 ? 'BOS' : 'Kas Sekolah';
    item.anggaran_terpakai = (item.terpakai_bos || 0) + (item.terpakai_kas || 0);
    item.sisa_anggaran = total - item.anggaran_terpakai;
    item.updated_at = nowFormatted();

    appendAudit(db, user, 'EDIT_RAPBS', `Memperbarui pos anggaran ${item.kode_anggaran}`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);
    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: 'Pos RAPBS berhasil diperbarui.',
      data: item,
    });
  });

  app.delete('/api/rapbs/:id', requireAuth, requireRoles('TU', 'Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const db = loadDb();
    const idx = db.rapbs.findIndex((r) => r.rapbs_id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ success: false, message: 'Pos RAPBS tidak ditemukan.' });
      return;
    }
    const item = db.rapbs[idx];
    if (user.role === 'TU' && item.unit !== user.unit) {
      res.status(403).json({ success: false, message: 'Tidak diizinkan menghapus pos unit lain.' });
      return;
    }

    const usedCount = db.pengajuan.filter(
      (p) => p.rapbs_id === item.rapbs_id || (p.kode_anggaran === item.kode_anggaran && p.unit === item.unit)
    ).length;
    if (usedCount > 0) {
      res.status(400).json({
        success: false,
        message: `Pos ${item.kode_anggaran} masih terkait dengan ${usedCount} data pengajuan sehingga tidak dapat dihapus.`,
      });
      return;
    }

    db.rapbs.splice(idx, 1);
    appendAudit(db, user, 'HAPUS_RAPBS', `Menghapus pos anggaran ${item.kode_anggaran} (${item.nama_pos_anggaran})`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);
    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: `Pos anggaran ${item.kode_anggaran} berhasil dihapus.`,
    });
  });

  // --- USER MANAGEMENT ---
  app.get('/api/users', requireAuth, requireRoles('Super Admin'), (_req, res) => {
    const db = loadDb();
    res.json({ success: true, data: db.users.map(toPublicUser) });
  });

  app.post('/api/users', requireAuth, requireRoles('Super Admin'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = req.body || {};
    const nama = typeof body.nama === 'string' ? body.nama.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const role = body.role as UserRole;
    const unit = body.unit as SchoolUnit;
    const jabatan = typeof body.jabatan === 'string' ? body.jabatan.trim() : '';

    if (!nama || !email || !username || password.length < 6 || !role || !unit) {
      res.status(400).json({ success: false, message: 'Data user belum lengkap (password minimal 6 karakter).' });
      return;
    }

    const db = loadDb();
    if (db.users.some((u) => u.username.toLowerCase() === username)) {
      res.status(409).json({ success: false, message: 'Username sudah digunakan.' });
      return;
    }

    const ts = nowFormatted();
    const newUser: UserRecord = {
      user_id: `USR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      nama,
      email,
      username,
      password_hash: hashPassword(password),
      role,
      unit,
      jabatan: jabatan || role,
      status_aktif: body.status_aktif === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF',
      created_at: ts,
      updated_at: ts,
    };

    db.users.push(newUser);
    appendAudit(db, user, 'TAMBAH_USER', `Menambahkan user ${username} (${role})`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);
    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: gasSync.pushed
        ? 'User baru berhasil ditambahkan & disinkronkan otomatis ke DatabaseSipose.'
        : 'User baru berhasil ditambahkan.',
      data: toPublicUser(newUser),
    });
  });

  app.put('/api/users/:id', requireAuth, requireRoles('Super Admin'), async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const body = req.body || {};
    const db = loadDb();
    const target = db.users.find((u) => u.user_id === req.params.id);
    if (!target) {
      res.status(404).json({ success: false, message: 'User tidak ditemukan.' });
      return;
    }

    if (typeof body.nama === 'string' && body.nama.trim()) target.nama = body.nama.trim();
    if (typeof body.email === 'string' && body.email.trim()) target.email = body.email.trim();
    if (typeof body.jabatan === 'string' && body.jabatan.trim()) target.jabatan = body.jabatan.trim();
    if (body.role) target.role = body.role as UserRole;
    if (body.unit) target.unit = body.unit as SchoolUnit;
    if (body.status_aktif === 'AKTIF' || body.status_aktif === 'NONAKTIF') {
      if (target.user_id === actor.user_id && body.status_aktif === 'NONAKTIF') {
        res.status(400).json({ success: false, message: 'Tidak dapat menonaktifkan akun yang sedang Anda gunakan.' });
        return;
      }
      target.status_aktif = body.status_aktif;
    }
    if (typeof body.password === 'string' && body.password.length > 0) {
      if (body.password.length < 6) {
        res.status(400).json({ success: false, message: 'Password baru minimal 6 karakter.' });
        return;
      }
      target.password_hash = hashPassword(body.password);
    }
    target.updated_at = nowFormatted();

    appendAudit(db, actor, 'EDIT_USER', `Memperbarui profil user ${target.username}`);
    saveDb(db);
    const gasSync = await pushToGasBridge(db);
    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: gasSync.pushed
        ? 'Data user berhasil diperbarui & otomatis tersinkron ke DatabaseSipose.'
        : 'Data user berhasil diperbarui.',
      data: toPublicUser(target),
    });
  });

  app.delete('/api/users/:id', requireAuth, requireRoles('Super Admin'), async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const targetId = String(req.params.id || '').trim();
    const db = loadDb();
    const targetIndex = db.users.findIndex((u) => u.user_id === targetId);
    if (targetIndex === -1) {
      res.status(404).json({ success: false, message: 'User tidak ditemukan.' });
      return;
    }

    const target = db.users[targetIndex];
    if (target.user_id === actor.user_id) {
      res.status(400).json({ success: false, message: 'Tidak dapat menghapus akun yang sedang Anda gunakan.' });
      return;
    }

    const activeSuperAdmins = db.users.filter(
      (u) => u.role === 'Super Admin' && u.status_aktif === 'AKTIF'
    );
    if (
      target.role === 'Super Admin' &&
      target.status_aktif === 'AKTIF' &&
      activeSuperAdmins.length <= 1
    ) {
      res.status(400).json({
        success: false,
        message: 'Minimal harus tersisa satu akun Super Admin aktif.',
      });
      return;
    }

    db.users.splice(targetIndex, 1);
    appendAudit(
      db,
      actor,
      'HAPUS_USER',
      `Menghapus akun user ${target.username} (${target.role} · ${target.unit})`
    );
    saveDb(db);
    const gasSync = await pushToGasBridge(db);
    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: gasSync.pushed
        ? `User ${target.username} berhasil dihapus & otomatis tersinkron ke DatabaseSipose.`
        : `User ${target.username} berhasil dihapus.`,
    });
  });

  // --- PENGATURAN & GOOGLE SHEETS SYNC ---
  app.get('/api/settings', requireAuth, requireRoles('Super Admin', 'Kepala Sekolah'), (_req, res) => {
    const db = loadDb();
    res.json({ success: true, data: db.settings });
  });

  app.put('/api/settings', requireAuth, requireRoles('Super Admin', 'Kepala Sekolah'), (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const body = req.body || {};
    const db = loadDb();

    if (typeof body.nama_sekolah === 'string' && body.nama_sekolah.trim()) {
      db.settings.nama_sekolah = body.nama_sekolah.trim();
    }
    if (typeof body.nama_yayasan === 'string' && body.nama_yayasan.trim()) {
      db.settings.nama_yayasan = body.nama_yayasan.trim();
    }
    if (typeof body.tahun_ajaran === 'string' && body.tahun_ajaran.trim()) {
      db.settings.tahun_ajaran = body.tahun_ajaran.trim();
    }
    if (typeof body.spreadsheet_id === 'string') {
      const cleanedId = body.spreadsheet_id.trim();
      if (cleanedId && !/^[a-zA-Z0-9-_]{15,120}$/.test(cleanedId)) {
        res.status(400).json({ success: false, message: 'Format ID Google Spreadsheet tidak valid.' });
        return;
      }
      db.settings.spreadsheet_id = cleanedId;
    }
    if (typeof body.drive_root_folder_id === 'string') {
      db.settings.drive_root_folder_id = body.drive_root_folder_id.trim();
    }
    if (typeof body.drive_copy_folder_id === 'string') {
      db.settings.drive_copy_folder_id = body.drive_copy_folder_id.trim();
    }
    if (typeof body.email_yayasan_default === 'string') {
      const cleaned = parseEmailList(body.email_yayasan_default).join(', ');
      if (body.email_yayasan_default.trim() && !cleaned) {
        res.status(400).json({ success: false, message: 'Format alamat Email Tujuan Yayasan tidak valid.' });
        return;
      }
      db.settings.email_yayasan_default = cleaned;
    }
    if (typeof body.email_yayasan_cc === 'string') {
      const cleanedCc = parseEmailList(body.email_yayasan_cc).join(', ');
      if (body.email_yayasan_cc.trim() && !cleanedCc) {
        res.status(400).json({ success: false, message: 'Format alamat CC Email Yayasan tidak valid.' });
        return;
      }
      db.settings.email_yayasan_cc = cleanedCc;
    }
    if (typeof body.auto_email_yayasan === 'boolean') {
      db.settings.auto_email_yayasan = body.auto_email_yayasan;
    }
    if (typeof body.gas_webapp_url === 'string') {
      try {
        db.settings.gas_webapp_url = validateGasUrl(body.gas_webapp_url);
      } catch (err) {
        res.status(400).json({ success: false, message: err instanceof Error ? err.message : 'URL GAS tidak valid.' });
        return;
      }
    }

    const mainDb = db.connected_databases.find((d) => d.db_id === 'DB-UTAMA');
    if (mainDb) {
      mainDb.spreadsheet_id = db.settings.spreadsheet_id;
      mainDb.gas_webapp_url = db.settings.gas_webapp_url;
    }

    appendAudit(db, actor, 'UPDATE_PENGATURAN', 'Memperbarui pengaturan aplikasi & database Google Sheets.');
    saveDb(db);
    res.json({
      success: true,
      message: 'Pengaturan aplikasi & URL GAS berhasil disimpan.',
      data: db.settings,
    });
  });

  // --- MULTI-DATABASE REGISTRY & RUJUKAN EKSTERNAL (mis. Portal Guru) ---
  app.get('/api/databases', requireAuth, (_req, res) => {
    const db = loadDb();
    res.json({ success: true, data: db.connected_databases });
  });

  app.post('/api/databases', requireAuth, requireRoles('Super Admin', 'Kepala Sekolah'), (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const body = req.body || {};
    const namaSistem = typeof body.nama_sistem === 'string' ? body.nama_sistem.trim() : '';
    const spreadsheetId = typeof body.spreadsheet_id === 'string' ? body.spreadsheet_id.trim() : '';
    const namaSheet = typeof body.nama_sheet === 'string' ? body.nama_sheet.trim() : '';
    const peran = body.peran === 'REFERENSI_LAIN' ? 'REFERENSI_LAIN' : 'RUJUKAN_USULAN';

    if (!namaSistem || !/^[a-zA-Z0-9-_]{15,120}$/.test(spreadsheetId) || !namaSheet) {
      res.status(400).json({
        success: false,
        message: 'Nama sistem, ID Google Spreadsheet yang valid, dan nama sheet sumber wajib diisi.',
      });
      return;
    }

    let gasUrl = '';
    if (typeof body.gas_webapp_url === 'string' && body.gas_webapp_url.trim()) {
      try {
        gasUrl = validateGasUrl(body.gas_webapp_url);
      } catch (err) {
        res.status(400).json({ success: false, message: err instanceof Error ? err.message : 'URL GAS tidak valid.' });
        return;
      }
    }

    const db = loadDb();
    const newConn: ConnectedDatabase = {
      db_id: `DB-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      nama_sistem: namaSistem,
      peran,
      spreadsheet_id: spreadsheetId,
      nama_sheet: namaSheet,
      gas_webapp_url: gasUrl,
      aktif: true,
      last_sync: '',
      total_rows: 0,
    };

    db.connected_databases.push(newConn);
    appendAudit(db, actor, 'TAMBAH_DATABASE', `Menghubungkan database eksternal: ${namaSistem}`);
    saveDb(db);
    res.json({ success: true, message: 'Koneksi database eksternal berhasil ditambahkan.', data: newConn });
  });

  app.put('/api/databases/:id', requireAuth, requireRoles('Super Admin', 'Kepala Sekolah'), (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const body = req.body || {};
    const db = loadDb();
    const target = db.connected_databases.find((d) => d.db_id === req.params.id);
    if (!target) {
      res.status(404).json({ success: false, message: 'Koneksi database tidak ditemukan.' });
      return;
    }

    if (typeof body.nama_sistem === 'string' && body.nama_sistem.trim()) {
      target.nama_sistem = body.nama_sistem.trim();
    }
    if (typeof body.spreadsheet_id === 'string') {
      const cleanId = body.spreadsheet_id.trim();
      if (cleanId && !/^[a-zA-Z0-9-_]{15,120}$/.test(cleanId)) {
        res.status(400).json({ success: false, message: 'Format ID Google Spreadsheet tidak valid.' });
        return;
      }
      target.spreadsheet_id = cleanId;
    }
    if (typeof body.nama_sheet === 'string' && body.nama_sheet.trim()) {
      target.nama_sheet = body.nama_sheet.trim();
    }
    if (typeof body.gas_webapp_url === 'string') {
      try {
        target.gas_webapp_url = body.gas_webapp_url.trim() ? validateGasUrl(body.gas_webapp_url) : '';
      } catch (err) {
        res.status(400).json({ success: false, message: err instanceof Error ? err.message : 'URL GAS tidak valid.' });
        return;
      }
    }
    if (body.peran === 'RUJUKAN_USULAN' || body.peran === 'REFERENSI_LAIN') {
      target.peran = body.peran;
    }

    appendAudit(db, actor, 'EDIT_DATABASE', `Memperbarui koneksi database eksternal: ${target.nama_sistem}`);
    saveDb(db);
    res.json({ success: true, message: 'Koneksi database eksternal berhasil diperbarui.', data: target });
  });

  app.delete('/api/databases/:id', requireAuth, requireRoles('Super Admin', 'Kepala Sekolah'), (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (req.params.id === 'DB-UTAMA') {
      res.status(400).json({ success: false, message: 'Database utama SIPOSE tidak dapat dihapus.' });
      return;
    }
    const db = loadDb();
    const before = db.connected_databases.length;
    db.connected_databases = db.connected_databases.filter((d) => d.db_id !== req.params.id);
    if (db.connected_databases.length === before) {
      res.status(404).json({ success: false, message: 'Koneksi database tidak ditemukan.' });
      return;
    }
    db.external_referrals = db.external_referrals.filter((r) => r.db_id !== req.params.id);
    appendAudit(db, actor, 'HAPUS_DATABASE', `Menghapus koneksi database ${req.params.id}`);
    saveDb(db);
    res.json({ success: true, message: 'Koneksi database eksternal berhasil dihapus.' });
  });

  app.get('/api/rujukan', requireAuth, async (req: AuthedRequest, res) => {
    // Always keep Rujukan Eksternal synced with Google Spreadsheet (IMPORTRANGE Portal Guru)
    await refreshUsulanGuruFromSpreadsheet(false).catch(() => {});
    const db = loadDb();
    const user = req.authUser!;
    const isGlobal = user.role === 'Yayasan' || user.role === 'Super Admin';
    const list = isGlobal
      ? db.external_referrals
      : db.external_referrals.filter((r) => r.db_id === 'DB-UTAMA' || r.unit === user.unit);
    const sorted = [...list].sort(
      (a, b) => parseReferralTimestampMs(b.tanggal) - parseReferralTimestampMs(a.tanggal)
    );
    res.json({ success: true, data: sorted });
  });

  app.post('/api/rujukan/sync-usulan-guru', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const db = loadDb();
    const rawUrl = getEffectiveGasUrl(db);
    if (!rawUrl) {
      res.status(400).json({
        success: false,
        needGoogleAuth: true,
        message: 'GAS Web App belum dikonfigurasi. Gunakan Sign in with Google untuk membaca sheet USULAN_GURU.',
      });
      return;
    }

    const rows = await fetchUsulanGuruViaGas(rawUrl);
    if (!rows) {
      res.status(502).json({
        success: false,
        message: 'Sheet USULAN_GURU tidak ditemukan atau gagal diakses melalui GAS Web App.',
      });
      return;
    }

    const count = parseUsulanGuruRows(rows, db);
    appendAudit(db, actor, 'TARIK_USULAN_GURU', `Menarik ${count} data dari sheet USULAN_GURU via GAS Bridge.`);
    saveDb(db);

    const sorted = [...db.external_referrals].sort(
      (a, b) => parseReferralTimestampMs(b.tanggal) - parseReferralTimestampMs(a.tanggal)
    );
    res.json({
      success: true,
      message: `${count} data Usulan Guru berhasil dimuat dari sheet USULAN_GURU.`,
      data: sorted,
    });
  });

  app.put('/api/rujukan/:id/tinjau', requireAuth, requireRoles('Super Admin', 'TU', 'Waka', 'Kepala Sekolah', 'Yayasan'), async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const body = req.body || {};
    const statusRaw = typeof body.status === 'string' ? body.status.trim() : '';
    const allowedStatuses = ['Proses', 'Diterima', 'Ditolak', 'Pending'];
    if (!allowedStatuses.includes(statusRaw)) {
      res.status(400).json({
        success: false,
        message: 'Status tinjauan harus salah satu dari: Proses, Diterima, Ditolak, atau Pending.',
      });
      return;
    }

    const tanggapan = typeof body.tanggapan === 'string' ? body.tanggapan.trim() : '';
    if ((statusRaw === 'Ditolak' || statusRaw === 'Pending') && !tanggapan) {
      res.status(400).json({
        success: false,
        message: `Tanggapan wajib diisi saat memilih status ${statusRaw}.`,
      });
      return;
    }

    const db = loadDb();
    const target = db.external_referrals.find((r) => r.rujukan_id === req.params.id);
    if (!target) {
      res.status(404).json({ success: false, message: 'Data rujukan usulan guru tidak ditemukan.' });
      return;
    }

    const defaultTanggapan =
      statusRaw === 'Proses'
        ? 'Dalam tinjauan manajemen'
        : statusRaw === 'Diterima'
        ? 'Usulan diterima dan dilanjutkan ke pengajuan program baru'
        : '';

    const finalTanggapan = tanggapan || defaultTanggapan;
    const reviewedAt = nowFormatted();
    const targetSig = `${target.pengusul}|${target.tanggal}|${target.deskripsi.slice(0, 50)}`;

    target.status_asal = statusRaw;
    target.tanggapan_manajemen = finalTanggapan;
    target.ditinjau_oleh = actor.nama;
    target.ditinjau_at = reviewedAt;

    // Pull latest rows from USULAN_GURU first so we don't drop any newly submitted teacher aspiration
    const rawUrl = getEffectiveGasUrl(db);
    if (rawUrl) {
      const freshRows = await fetchUsulanGuruViaGas(rawUrl);
      if (freshRows && freshRows.length > 0) {
        parseUsulanGuruRows(freshRows, db);
        const reMatched = db.external_referrals.find(
          (r) =>
            r.rujukan_id === req.params.id ||
            `${r.pengusul}|${r.tanggal}|${r.deskripsi.slice(0, 50)}` === targetSig
        );
        if (reMatched) {
          reMatched.status_asal = statusRaw;
          reMatched.tanggapan_manajemen = finalTanggapan;
          reMatched.ditinjau_oleh = actor.nama;
          reMatched.ditinjau_at = reviewedAt;
        }
      }
    }

    const updatedTarget =
      db.external_referrals.find(
        (r) =>
          r.rujukan_id === req.params.id ||
          `${r.pengusul}|${r.tanggal}|${r.deskripsi.slice(0, 50)}` === targetSig
      ) || target;

    appendAudit(
      db,
      actor,
      'TINJAU_USULAN_GURU',
      `Meninjau usulan ${updatedTarget.pengusul} (${updatedTarget.kode_asal}) -> ${statusRaw}`
    );
    saveDb(db);

    const gasSync = await pushUsulanGuruToGasBridge(db);

    res.json({
      success: true,
      autoSynced: gasSync.pushed,
      message: gasSync.pushed
        ? `Tinjauan disimpan (${statusRaw}) & sheet USULAN_GURU di DatabaseSipose telah diperbarui.`
        : `Tinjauan disimpan lokal (${statusRaw}), namun sheet USULAN_GURU belum tersinkron: ${gasSync.error || 'cek URL GAS'}`,
      data: updatedTarget,
    });
  });

  app.post('/api/rujukan/import', requireAuth, requireRoles('Super Admin', 'TU', 'Waka', 'Kepala Sekolah'), (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const body = req.body || {};
    const dbId = typeof body.db_id === 'string' && body.db_id.trim() ? body.db_id.trim() : 'DB-UTAMA';
    const rows = Array.isArray(body.rows) ? body.rows : [];

    const db = loadDb();
    const targetConn = db.connected_databases.find((d) => d.db_id === dbId);
    const sistemName =
      dbId === 'DB-UTAMA' ? 'Portal Guru (USULAN_GURU)' : targetConn?.nama_sistem || 'USULAN_GURU';

    const existingByKode = new Map(db.external_referrals.map((r) => [r.kode_asal, r]));

    const parsed: ExternalReferralItem[] = [];
    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx] as Record<string, unknown>;
      const deskripsi = String(r.deskripsi || '').trim();
      const namaProgram = String(r.nama_program || '').trim() || deskripsi.split(/\r?\n/)[0]?.trim() || '';
      if (!namaProgram && !deskripsi) continue;

      const kodeAsal = String(r.kode_asal || `UG-${String(idx + 1).padStart(3, '0')}`).trim();
      const rawUnit = String(r.unit || 'SMP').trim().toUpperCase();
      const unit: SchoolUnit = ['TK', 'SD', 'SMP', 'SMA'].includes(rawUnit)
        ? (rawUnit as SchoolUnit)
        : 'SMP';
      const sumberRaw = String(r.sumber_dana || 'BOS').toUpperCase();
      const sumberDana: SumberDanaType = sumberRaw.includes('SHARING')
        ? 'SHARING'
        : sumberRaw.includes('KAS')
        ? 'Kas Sekolah'
        : 'BOS';

      const prev = existingByKode.get(kodeAsal);
      const linkedUsulanId =
        prev?.status_sipose === 'SUDAH_DIAJUKAN' ? prev.linked_usulan_id : undefined;
      const incomingStatus =
        typeof r.status_asal === 'string' && r.status_asal.trim() ? r.status_asal.trim() : '';
      const sheetHasDecision = Boolean(
        incomingStatus && incomingStatus.toLowerCase() !== 'terkirim'
      );
      const resolvedStatus = sheetHasDecision
        ? incomingStatus
        : prev?.ditinjau_at
        ? prev.status_asal || 'Terkirim'
        : incomingStatus || 'Terkirim';
      const resolvedTanggapan =
        (typeof r.tanggapan_manajemen === 'string' && r.tanggapan_manajemen.trim()) ||
        prev?.tanggapan_manajemen ||
        '';

      parsed.push({
        rujukan_id: `${dbId}-${idx}-${kodeAsal.replace(/[^\w-]/g, '_')}`,
        db_id: dbId,
        nama_sistem: sistemName,
        kode_asal: kodeAsal,
        tanggal: formatUsulanGuruTimestamp(r.tanggal || nowFormatted()),
        unit,
        pengusul: String(r.pengusul || 'Guru Unit').trim(),
        nip: typeof r.nip === 'string' ? r.nip.trim() : '',
        mapel: typeof r.mapel === 'string' ? r.mapel.trim() : '',
        status_asal: resolvedStatus,
        tanggapan_manajemen: resolvedTanggapan,
        ditinjau_oleh: prev?.ditinjau_oleh || '',
        ditinjau_at: prev?.ditinjau_at || '',
        nama_program: namaProgram,
        deskripsi: deskripsi || `Rujukan usulan dari ${sistemName}`,
        tujuan: String(r.tujuan || 'Mendukung pelaksanaan kegiatan pembelajaran').trim(),
        sasaran: String(r.sasaran || `Unit ${unit}`).trim(),
        waktu_pelaksanaan: String(r.waktu_pelaksanaan || 'Semester Berjalan').trim(),
        estimasi_biaya: Math.max(0, Number(r.estimasi_biaya) || 0),
        sumber_dana: sumberDana,
        status_sipose: linkedUsulanId ? 'SUDAH_DIAJUKAN' : 'BELUM_DIAJUKAN',
        linked_usulan_id: linkedUsulanId,
      });
    }

    db.external_referrals = parsed;
    if (targetConn) {
      targetConn.last_sync = nowFormatted();
      targetConn.total_rows = parsed.length;
    }

    appendAudit(db, actor, 'TARIK_RUJUKAN', `Menarik ${parsed.length} data rujukan dari ${sistemName}.`);
    saveDb(db);

    res.json({
      success: true,
      message: `${parsed.length} data dari sheet USULAN_GURU berhasil disinkronkan.`,
      data: parsed,
    });
  });

  app.get('/api/sheets/export-payload', requireAuth, requireRoles('Super Admin', 'TU', 'Kepala Sekolah', 'Yayasan'), (_req, res) => {
    const db = loadDb();
    res.json({ success: true, data: buildExportPayload(db) });
  });

  app.post('/api/sheets/mark-synced', requireAuth, requireRoles('Super Admin', 'TU', 'Kepala Sekolah', 'Yayasan'), (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const db = loadDb();
    db.settings.last_sheets_sync = nowFormatted();
    appendAudit(db, actor, 'SYNC_SHEETS_PUSH', `Menyinkronkan data SIPOSE ke Google Sheets (${db.settings.spreadsheet_id}).`);
    saveDb(db);
    res.json({ success: true, data: db.settings });
  });

  app.post('/api/sheets/sync-gas', requireAuth, requireRoles('Super Admin', 'Kepala Sekolah'), async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const direction = req.body?.direction === 'push' ? 'push' : 'pull';
    const db = loadDb();
    if (!getEffectiveGasUrl(db)) {
      res.status(400).json({
        success: false,
        message: 'URL Web App GAS belum diatur. Isi URL GAS terlebih dahulu lalu simpan.',
      });
      return;
    }

    if (direction === 'pull') {
      const pullRes = await pullFromGasBridge(true);
      if (pullRes.error) {
        res.status(502).json({ success: false, message: pullRes.error });
        return;
      }
      const updatedDb = loadDb();
      appendAudit(updatedDb, actor, 'SYNC_GAS_PULL', `Menarik ${pullRes.importedCount} entri via GAS Web App.`);
      saveDb(updatedDb);
      res.json({
        success: true,
        message: `Berhasil menarik ${pullRes.importedCount} baris data dari DatabaseSipose melalui GAS Bridge.`,
        data: updatedDb.settings,
      });
      return;
    }

    const pushRes = await pushToGasBridge(db, { force: true });
    if (!pushRes.pushed) {
      res.status(502).json({ success: false, message: pushRes.error || 'Gagal mengirim data ke GAS.' });
      return;
    }
    appendAudit(db, actor, 'SYNC_GAS_PUSH', 'Mengirim seluruh data SIPOSE via GAS Web App.');
    saveDb(db);
    res.json({
      success: true,
      message: 'Seluruh data SIPOSE berhasil dikirim ke DatabaseSipose melalui GAS Bridge.',
      data: db.settings,
    });
  });

  app.post('/api/sheets/import', requireAuth, requireRoles('Super Admin', 'Kepala Sekolah'), (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const body = (req.body || {}) as Record<string, unknown>;
    const db = loadDb();
    const importedCount = applyImportedSheets(db, body);

    db.settings.last_sheets_sync = nowFormatted();
    appendAudit(db, actor, 'SYNC_SHEETS_PULL', `Mengimpor ${importedCount} baris data dari Google Sheets.`);
    saveDb(db);

    res.json({
      success: true,
      message: `Sinkronisasi dari Google Sheets selesai (${importedCount} entri diproses).`,
      data: db.settings,
    });
  });

  // --- HYBRID STORAGE: TiDB Cloud STATUS & MANUAL MIGRATION ---
  app.get('/api/tidb/status', requireAuth, requireRoles('Super Admin', 'Kepala Sekolah'), async (_req, res) => {
    const db = loadDb();
    const status = await getTidbStatus(db);
    res.json({ success: true, data: status });
  });

  app.post('/api/tidb/migrate', requireAuth, requireRoles('Super Admin'), async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!isTidbConnected()) {
      const reconnected = await initTidbPool();
      if (!reconnected) {
        const status = await getTidbStatus(loadDb());
        res.status(400).json({
          success: false,
          message:
            status.missingEnv.length > 0
              ? `Environment variable TiDB belum lengkap: ${status.missingEnv.join(', ')}`
              : status.lastError || 'Gagal terhubung ke TiDB Cloud.',
          data: status,
        });
        return;
      }
    }

    const db = loadDb();
    appendAudit(
      db,
      actor,
      'MIGRATE_TIDB',
      'Menyinkronkan 8 tabel inti SIPOSE ke TiDB Cloud (Rujukan Eksternal tetap di Google Spreadsheet & file di Google Drive).'
    );
    const syncRes = await syncSnapshotToTidb(db, true);
    if (!syncRes.synced) {
      res.status(502).json({
        success: false,
        message: syncRes.error || 'Gagal menyinkronkan data ke TiDB Cloud.',
      });
      return;
    }
    memoryDbCache = db;
    fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), 'utf8');
    const status = await getTidbStatus(db);
    res.json({
      success: true,
      message: `Migrasi ke TiDB Cloud berhasil (${syncRes.writtenTables.length} tabel inti tersinkron). Rujukan Eksternal tetap di Google Spreadsheet & file di Google Drive.`,
      data: status,
    });
  });

  // --- SECURE FILE DOWNLOAD (Google Drive via GAS + safe local fallback) ---
  app.get('/api/files/:storedName', requireAuth, async (req, res) => {
    const rawStored = String(req.params.storedName || '').trim();
    const db = loadDb();

    const serveFromDriveId = async (fileId: string, fallbackName: string): Promise<boolean> => {
      const cleanId = fileId.trim();
      if (!/^[a-zA-Z0-9_-]{10,}$/.test(cleanId)) return false;
      const rawGasUrl = getEffectiveGasUrl(db);
      if (!rawGasUrl) return false;
      try {
        const validated = validateGasUrl(rawGasUrl);
        const gasRes = await fetch(validated, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            secret: getEnvGasSecret(),
            action: 'download_file',
            payload: { file_id: cleanId },
          }),
          redirect: 'follow',
          signal: AbortSignal.timeout(25000),
        });
        const text = await gasRes.text();
        const json = JSON.parse(text) as {
          success?: boolean;
          base64?: string;
          mime_type?: string;
          name?: string;
        };
        if (json.success && json.base64) {
          const buffer = Buffer.from(json.base64, 'base64');
          const safeName = path.basename(json.name || fallbackName || 'lampiran').replace(/[^\w.\- ()]/g, '_');
          res.setHeader('Content-Type', json.mime_type || 'application/octet-stream');
          res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
          res.send(buffer);
          return true;
        }
      } catch (err) {
        console.warn('[Drive Download Error]', err instanceof Error ? err.message : err);
      }
      return false;
    };

    if (rawStored.startsWith('drive:')) {
      const fileId = rawStored.slice(6);
      const ok = await serveFromDriveId(fileId, 'lampiran');
      if (ok) return;
      res.status(404).json({
        success: false,
        message: 'Berkas Google Drive tidak dapat diunduh. Pastikan izin akses Google Drive & GAS aktif.',
      });
      return;
    }

    const storedName = path.basename(rawStored);
    const resolved = path.resolve(UPLOADS_DIR, storedName);
    if (resolved.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolved)) {
      res.download(resolved);
      return;
    }

    // Legacy fallback: check if matching attachment has a Drive link recorded
    for (const p of db.pengajuan) {
      const meta = (p.lampiran || []).find((f) => f.stored_name === storedName);
      if (meta && Array.isArray(p.drive_links)) {
        const linked = p.drive_links.find(
          (d) => d.file_id && d.label.toLowerCase() === meta.nama_file.toLowerCase()
        );
        if (linked?.file_id) {
          const ok = await serveFromDriveId(linked.file_id, meta.nama_file);
          if (ok) return;
        }
      }
    }

    res.status(404).json({
      success: false,
      message:
        'Berkas lampiran tidak ditemukan di server (file lama ini diunggah sebelum penyimpanan Google Drive aktif). Silakan unggah ulang berkas melalui Tata Usaha.',
    });
  });

  // --- VITE / STATIC ---
  if (mountFrontend) {
    if (process.env.NODE_ENV !== 'production') {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(__dirname, 'dist');
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.resolve(distDir, 'index.html'));
      });
    }
  }

  return app;
}

async function startServer(): Promise<void> {
  const app = await createSiposeApiApp({ mountFrontend: true });
  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SIPOSE server listening on http://0.0.0.0:${PORT}`);
  });
}

if (!IS_SERVERLESS) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
