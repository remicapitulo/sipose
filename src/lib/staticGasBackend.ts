import { scrypt } from '@noble/hashes/scrypt.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import type {
  AppSettings,
  ApprovalLogItem,
  ConnectedDatabase,
  DashboardResponse,
  ExternalReferralItem,
  LampiranFile,
  PengajuanItem,
  RapbsItem,
  SchoolUnit,
  SumberDanaType,
  UserPublic,
  UserRole,
  UsulanItem,
} from '../types/sipose';

const GAS_URL_STORAGE_KEY = 'sipose_gas_url';
const DB_CACHE_STORAGE_KEY = 'sipose_static_db_v1';
const SESSION_STORAGE_KEY = 'sipose_static_session_v1';
const DEFAULT_SPREADSHEET_ID = '1JI0NjVKcQzwlr5JDUgjGiQFz_3C-fTKJCFZqPhXFVY8';
const DEFAULT_DRIVE_FOLDER_ID = '13_Z4ML_0CQ6DRVkcmRHXf18PpwdqJa_i';
const DEFAULT_GAS_WEBAPP_URL =
  'https://script.google.com/macros/s/AKfycbwu0Oe1RQRvQe2-ITZvLTGtv4Y8Evq738JWmV1faG-pkuUntUqfBcgPqOO6hrtBdaiI/exec';
const RETIRED_SPREADSHEET_IDS = new Set(['1vxSU9QHdlQVuEFVV0q9LwqXyq-YSVmu8Dr44Qyr-csQ']);
const RETIRED_DRIVE_FOLDER_IDS = new Set(['1Rlur8ftvEa81gd0Gd6Fl5byajx5KigMH']);
const RETIRED_GAS_URLS = new Set([
  'https://script.google.com/macros/s/AKfycbya9TTbGVK35Qold91BCr9Xuem_eWr5Wf6O-CbyuePB9CyR7rIbq-slNnfHUAOPyGXt5w/exec',
]);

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

interface StaticDatabase {
  settings: Required<
    Pick<
      AppSettings,
      | 'nama_sekolah'
      | 'nama_yayasan'
      | 'tahun_ajaran'
      | 'spreadsheet_id'
      | 'drive_root_folder_id'
      | 'gas_webapp_url'
      | 'last_sheets_sync'
      | 'email_yayasan_default'
      | 'email_yayasan_cc'
      | 'drive_copy_folder_id'
      | 'auto_email_yayasan'
    >
  >;
  connected_databases: ConnectedDatabase[];
  external_referrals: ExternalReferralItem[];
  users: UserRecord[];
  rapbs: RapbsItem[];
  usulan: UsulanItem[];
  pengajuan: PengajuanItem[];
  approval_logs: ApprovalLogItem[];
  audit_logs: AuditLogItem[];
}

export function validateGasWebAppUrl(rawUrl: string): string {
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
    (parsed.hostname !== 'script.google.com' &&
      parsed.hostname !== 'script.googleusercontent.com')
  ) {
    throw new Error('URL GAS harus menggunakan HTTPS dan domain script.google.com.');
  }
  return parsed.toString();
}

export function getConfiguredGasUrl(): string {
  try {
    const stored = localStorage.getItem(GAS_URL_STORAGE_KEY)?.trim() || '';
    if (stored && !RETIRED_GAS_URLS.has(stored)) {
      return validateGasWebAppUrl(stored);
    }
    if (stored && RETIRED_GAS_URLS.has(stored)) {
      localStorage.removeItem(GAS_URL_STORAGE_KEY);
    }
  } catch {
    // ignore storage/validation errors
  }
  const envUrl = String(import.meta.env.VITE_SIPOSE_GAS_URL || '').trim();
  if (envUrl) {
    try {
      return validateGasWebAppUrl(envUrl);
    } catch {
      return DEFAULT_GAS_WEBAPP_URL;
    }
  }
  return DEFAULT_GAS_WEBAPP_URL;
}

export function setConfiguredGasUrl(rawUrl: string): string {
  const cleaned = validateGasWebAppUrl(rawUrl);
  try {
    if (cleaned) {
      localStorage.setItem(GAS_URL_STORAGE_KEY, cleaned);
    } else {
      localStorage.removeItem(GAS_URL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  const db = loadDb();
  db.settings.gas_webapp_url = cleaned;
  const main = db.connected_databases.find((d) => d.db_id === 'DB-UTAMA');
  if (main) main.gas_webapp_url = cleaned;
  saveDb(db);
  return cleaned;
}

export function isLikelyStaticHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return (
    host.endsWith('.netlify.app') ||
    host.endsWith('.vercel.app') ||
    host.endsWith('.pages.dev') ||
    host.endsWith('.github.io')
  );
}

export function hasDirectGasConfig(): boolean {
  return Boolean(getConfiguredGasUrl());
}

function randomHex(bytesLen: number): string {
  const arr = new Uint8Array(bytesLen);
  crypto.getRandomValues(arr);
  return bytesToHex(arr);
}

function genId(prefix: string): string {
  return `${prefix}-${randomHex(3).toUpperCase()}`;
}

function hashPasswordStatic(password: string): string {
  const salt = randomHex(16);
  const digest = sha256(utf8ToBytes(`${salt}:${password}`));
  return `sha256$${salt}$${bytesToHex(digest)}`;
}

function verifyPasswordStatic(password: string, storedHash: string): boolean {
  const s = String(storedHash || '').trim();
  if (!s) return false;

  // Format 1: Static SHA-256 salted hash
  if (s.startsWith('sha256$')) {
    const parts = s.split('$');
    if (parts.length !== 3) return false;
    const [, salt, expectedHex] = parts;
    const actualHex = bytesToHex(sha256(utf8ToBytes(`${salt}:${password}`)));
    return actualHex === expectedHex;
  }

  // Format 2: Legacy Node.js crypto.scryptSync(pw, salt, 64) -> "<salt>:<hex>"
  if (s.includes(':')) {
    const parts = s.split(':');
    if (parts.length !== 2) return false;
    const [salt, expectedHex] = parts;
    if (!salt || !expectedHex || expectedHex.length % 2 !== 0) return false;
    try {
      const expected = hexToBytes(expectedHex);
      const derived = scrypt(utf8ToBytes(password), utf8ToBytes(salt), {
        N: 16384,
        r: 8,
        p: 1,
        dkLen: expected.length,
      });
      if (derived.length !== expected.length) return false;
      let diff = 0;
      for (let i = 0; i < derived.length; i++) diff |= derived[i] ^ expected[i];
      return diff === 0;
    } catch {
      return false;
    }
  }

  // Format 3: Plaintext cell manually typed in Google Sheets MASTER_USER
  return s === password;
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
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  const hh = get('hour') === '24' ? '00' : get('hour');
  return `${get('day')}/${get('month')}/${get('year')} ${hh}:${get('minute')}`;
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
      const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
      const hh = get('hour') === '24' ? '00' : get('hour');
      const mm = get('minute');
      const ss = get('second');
      if (dateOnlyIfMidnight && hh === '00' && mm === '00' && ss === '00') {
        return `${get('year')}-${get('month')}-${get('day')}`;
      }
      return `${get('day')}/${get('month')}/${get('year')} ${hh}:${mm}`;
    }
  }
  return s;
}

function formatUsulanGuruTimestamp(raw: unknown): string {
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
      const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
      const hh = get('hour') === '24' ? '00' : get('hour');
      return `${get('year')}-${get('month')}-${get('day')} ${hh}:${get('minute')}:${get('second')}`;
    }
  }
  return s;
}

function appendNoteHistory(
  existing: string | undefined,
  ts: string,
  header: string,
  note: string
): string {
  const trimmed = note.trim();
  if (!trimmed) return existing || '';
  const entry = `[${ts}] ${header}:\n${trimmed}`;
  return existing && existing.trim() ? `${existing.trim()}\n\n${entry}` : entry;
}

function createEmptyDb(): StaticDatabase {
  const gasUrl = getConfiguredGasUrl();
  return {
    settings: {
      nama_sekolah: 'SMPIT PONDOK DUTA',
      nama_yayasan: 'Yayasan Perguruan Islam Pondok Duta',
      tahun_ajaran: '2026/2027',
      spreadsheet_id: DEFAULT_SPREADSHEET_ID,
      drive_root_folder_id: DEFAULT_DRIVE_FOLDER_ID,
      gas_webapp_url: gasUrl,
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
        spreadsheet_id: DEFAULT_SPREADSHEET_ID,
        nama_sheet: 'PENGAJUAN',
        gas_webapp_url: gasUrl,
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

function loadDb(): StaticDatabase {
  try {
    const raw = localStorage.getItem(DB_CACHE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StaticDatabase>;
      const base = createEmptyDb();
      const configuredGas = getConfiguredGasUrl();
      const cachedSsId = String(parsed.settings?.spreadsheet_id || '').trim();
      const nextSsId =
        !cachedSsId || RETIRED_SPREADSHEET_IDS.has(cachedSsId)
          ? DEFAULT_SPREADSHEET_ID
          : cachedSsId;
      const rawCachedGas = String(parsed.settings?.gas_webapp_url || '').trim();
      const nextGasUrl =
        configuredGas || (rawCachedGas && !RETIRED_GAS_URLS.has(rawCachedGas) ? rawCachedGas : DEFAULT_GAS_WEBAPP_URL);
      const cachedDriveFolder = String(parsed.settings?.drive_root_folder_id || '').trim();
      const nextDriveFolder =
        !cachedDriveFolder || RETIRED_DRIVE_FOLDER_IDS.has(cachedDriveFolder)
          ? DEFAULT_DRIVE_FOLDER_ID
          : cachedDriveFolder;
      return {
        ...base,
        ...parsed,
        settings: {
          ...base.settings,
          ...(parsed.settings || {}),
          spreadsheet_id: nextSsId,
          drive_root_folder_id: nextDriveFolder,
          gas_webapp_url: nextGasUrl,
        },
        connected_databases: Array.isArray(parsed.connected_databases)
          ? parsed.connected_databases.map((d) =>
              d.db_id === 'DB-UTAMA'
                ? {
                    ...d,
                    spreadsheet_id:
                      !d.spreadsheet_id || RETIRED_SPREADSHEET_IDS.has(d.spreadsheet_id)
                        ? DEFAULT_SPREADSHEET_ID
                        : d.spreadsheet_id,
                    gas_webapp_url:
                      !d.gas_webapp_url || RETIRED_GAS_URLS.has(d.gas_webapp_url)
                        ? nextGasUrl
                        : d.gas_webapp_url,
                  }
                : d
            )
          : base.connected_databases,
        external_referrals: Array.isArray(parsed.external_referrals)
          ? parsed.external_referrals
          : [],
        users: Array.isArray(parsed.users) ? parsed.users : [],
        rapbs: Array.isArray(parsed.rapbs) ? parsed.rapbs : [],
        usulan: Array.isArray(parsed.usulan) ? parsed.usulan : [],
        pengajuan: Array.isArray(parsed.pengajuan) ? parsed.pengajuan : [],
        approval_logs: Array.isArray(parsed.approval_logs) ? parsed.approval_logs : [],
        audit_logs: Array.isArray(parsed.audit_logs) ? parsed.audit_logs : [],
      };
    }
  } catch {
    // ignore corrupt cache
  }
  return createEmptyDb();
}

function saveDb(db: StaticDatabase): void {
  try {
    localStorage.setItem(DB_CACHE_STORAGE_KEY, JSON.stringify(db));
  } catch {
    // ignore quota errors
  }
}

function toPublicUser(u: UserRecord): UserPublic {
  const { password_hash: _ph, ...pub } = u;
  return pub;
}

function appendAudit(db: StaticDatabase, user: UserPublic, aktivitas: string, detail: string) {
  db.audit_logs.unshift({
    audit_id: genId('AUD'),
    user_id: user.user_id,
    nama_user: user.nama,
    role: user.role,
    aktivitas,
    detail,
    timestamp: nowFormatted(),
  });
  db.audit_logs = db.audit_logs.slice(0, 300);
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
  AUDIT_LOG: [
    'audit_id',
    'user_id',
    'nama_user',
    'role',
    'aktivitas',
    'detail',
    'timestamp',
  ],
  SETTING_APP: ['key', 'value', 'keterangan'],
  LAPORAN_REKAP: [
    'rekap_id',
    'bulan',
    'tahun',
    'unit',
    'total_pengajuan',
    'total_nominal_diajukan',
    'total_nominal_disetujui',
    'sumber_dana',
    'created_at',
  ],
};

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
  if (upper.includes('BOS')) return 'BOS';
  if (kodeUpper.includes('KAS') && !kodeUpper.includes('BOS')) return 'Kas Sekolah';
  return 'BOS';
}

function recalculateRapbsBalances(db: StaticDatabase): void {
  const activeReserveStatuses = new Set([
    'Menunggu Review Kurikulum',
    'Menunggu Review Kesiswaan',
    'Menunggu Review Kepala Sekolah',
    'Disetujui Kurikulum (Menunggu TU)',
    'Disetujui Kesiswaan (Menunggu TU)',
    'Disetujui Kepala Sekolah (Menunggu TU)',
    'Pending Kurikulum (Kembali ke TU)',
    'Pending Kesiswaan (Kembali ke TU)',
    'Pending Kepala Sekolah (Kembali ke TU)',
    'Revisi Kurikulum',
    'Revisi Kesiswaan',
    'Revisi Kepala Sekolah',
    'Menunggu Review Yayasan',
    'Revisi Yayasan',
    'Disetujui Yayasan',
  ]);
  for (const r of db.rapbs) {
    let usedBos = 0;
    let usedKas = 0;
    for (const p of db.pengajuan) {
      if (p.rapbs_id !== r.rapbs_id) continue;
      if (!activeReserveStatuses.has(p.status_pengajuan)) continue;
      const ratio =
        p.status_pengajuan === 'Disetujui Yayasan' &&
        p.nominal_disetujui_yayasan > 0 &&
        p.nominal_pengajuan > 0
          ? p.nominal_disetujui_yayasan / p.nominal_pengajuan
          : 1;
      usedBos += Math.round((p.nominal_riil_bos || 0) * ratio);
      usedKas += Math.round((p.nominal_riil_kas || 0) * ratio);
    }
    r.terpakai_bos = usedBos;
    r.terpakai_kas = usedKas;
    r.anggaran_terpakai = usedBos + usedKas;
    r.total_anggaran = (r.alokasi_bos || 0) + (r.alokasi_kas || 0);
    r.sisa_anggaran = r.total_anggaran - r.anggaran_terpakai;
  }
}

function buildExportPayload(db: StaticDatabase): Record<string, unknown[][]> {
  const now = new Date();
  const bulan = now.getMonth() + 1;
  const tahun = now.getFullYear();
  const units = ['TK', 'SD', 'SMP', 'SMA'];
  const laporanRekap = units.map((unit) => {
    const unitPg = db.pengajuan.filter((p) => p.unit === unit);
    const totalNom = unitPg.reduce((a, p) => a + (p.nominal_pengajuan || 0), 0);
    const totalOk = unitPg
      .filter((p) => p.status_pengajuan === 'Disetujui Yayasan')
      .reduce((a, p) => a + (p.nominal_disetujui_yayasan || 0), 0);
    return [
      `RKP-${unit}-${tahun}-${String(bulan).padStart(2, '0')}`,
      bulan,
      tahun,
      unit,
      unitPg.length,
      totalNom,
      totalOk,
      'BOS + Kas',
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
      ['UNIT-SMP', db.settings.nama_sekolah, 'SMP', 'AKTIF'],
      ['UNIT-SMA', 'SMAIT Pondok Duta', 'SMA', 'AKTIF'],
      ['UNIT-YYS', db.settings.nama_yayasan, 'YAYASAN', 'AKTIF'],
    ],
    MASTER_SUMBER_DANA: [
      ['SD-BOS', 'Dana BOS', 'BOS', 'AKTIF'],
      ['SD-KAS', 'Kas Sekolah', 'Kas Sekolah', 'AKTIF'],
      ['SD-SHR', 'Sharing BOS + Kas', 'SHARING', 'AKTIF'],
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
        f.stored_name.startsWith('drive:')
          ? `https://drive.google.com/file/d/${f.stored_name.slice(6)}/view`
          : `/api/files/${f.stored_name}`,
        f.uploaded_by,
        f.uploaded_at,
        JSON.stringify({ mime_type: f.mime_type, size_bytes: f.size_bytes }),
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
      ['EMAIL_YAYASAN_DEFAULT', db.settings.email_yayasan_default, 'Alamat Email Tujuan Yayasan'],
      ['EMAIL_YAYASAN_CC', db.settings.email_yayasan_cc, 'CC Email Yayasan Default'],
      ['ID_FOLDER_SALINAN_DRIVE', db.settings.drive_copy_folder_id, 'Folder Salinan Lampiran Email Drive'],
      ['AUTO_EMAIL_YAYASAN', db.settings.auto_email_yayasan ? 'YA' : 'TIDAK', 'Otomatis kirim email ke Yayasan'],
    ],
    LAPORAN_REKAP: laporanRekap,
  };
}

function pickObjField(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== '') {
      return String(obj[k]).trim();
    }
  }
  return '';
}

function parseUsulanGuruRows(rows: unknown[], db: StaticDatabase): number {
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
    if (nama.toLowerCase() === 'nama' && isiUsulan.toLowerCase() === 'isi_usulan') continue;

    const tanggal = formatUsulanGuruTimestamp(tanggalRaw);
    const firstLine = isiUsulan.split(/\r?\n/)[0]?.trim() || 'Usulan Guru';
    const namaProgram = firstLine.length > 90 ? `${firstLine.slice(0, 87)}...` : firstLine;
    const kodeAsal = `UG-${String(idx + 1).padStart(3, '0')}`;
    const sig = `${nama || 'Guru'}|${tanggal}|${isiUsulan.slice(0, 50)}`;
    const prev = existingBySig.get(sig) || existingBySig.get(kodeAsal);
    const linkedUsulanId =
      prev?.status_sipose === 'SUDAH_DIAJUKAN' ? prev.linked_usulan_id : undefined;
    const sheetHasDecision = Boolean(statusAsal && statusAsal.toLowerCase() !== 'terkirim');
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

function applyImportedSheets(db: StaticDatabase, body: Record<string, unknown>): number {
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
      if (key === 'SPREADSHEET_ID') {
        db.settings.spreadsheet_id = RETIRED_SPREADSHEET_IDS.has(val) ? DEFAULT_SPREADSHEET_ID : val;
      }
      if (key === 'ID_FOLDER_ROOT_DRIVE') {
        db.settings.drive_root_folder_id = RETIRED_DRIVE_FOLDER_IDS.has(val)
          ? DEFAULT_DRIVE_FOLDER_ID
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
        if (sumberDana === 'Kas Sekolah') alokasiKas = totalCol;
        else if (sumberDana === 'BOS + Kas') {
          alokasiBos = Math.round(totalCol / 2);
          alokasiKas = totalCol - alokasiBos;
        } else alokasiBos = totalCol;
      }
      const total = alokasiBos + alokasiKas || totalCol;
      parsedRapbs.push({
        rapbs_id: String(row[0]).trim(),
        tahun_anggaran: String(row[1] || db.settings.tahun_ajaran).trim(),
        unit: (String(row[2] || 'SMP').trim() as SchoolUnit),
        kode_anggaran: kode,
        nama_pos_anggaran: String(row[4] || '').trim(),
        sumber_dana: sumberDana,
        alokasi_bos: alokasiBos,
        alokasi_kas: alokasiKas,
        total_anggaran: total,
        terpakai_bos: Math.max(0, Number(row[13]) || 0),
        terpakai_kas: Math.max(0, Number(row[14]) || 0),
        anggaran_terpakai: terpakaiCol,
        sisa_anggaran: total - terpakaiCol,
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
      const sumberRaw = String(row[13] || 'BOS').trim();
      const sumber: SumberDanaType =
        sumberRaw === 'Kas Sekolah'
          ? 'Kas Sekolah'
          : sumberRaw.toUpperCase().includes('SHARING')
          ? 'SHARING'
          : 'BOS';
      const prevU = db.usulan.find((x) => x.usulan_id === String(row[0]).trim());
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
        nominal_bos: prevU?.nominal_bos ?? (sumber === 'BOS' ? estimasi : sumber === 'SHARING' ? Math.round(estimasi / 2) : 0),
        nominal_kas: prevU?.nominal_kas ?? (sumber === 'Kas Sekolah' ? estimasi : sumber === 'SHARING' ? estimasi - Math.round(estimasi / 2) : 0),
        sumber_dana_usulan: sumber,
        status_usulan: String(row[14] || 'Dikirim ke TU'),
        rujukan_id: prevU?.rujukan_id,
        created_at: normalizeSheetDateString(row[15]) || nowFormatted(),
      });
    }
    db.usulan = parsedUsulan;
    importedCount += parsedUsulan.length;
  }

  if (Array.isArray(body.PENGAJUAN)) {
    const prevById = new Map(db.pengajuan.map((p) => [p.pengajuan_id, p]));
    const parsedPengajuan: PengajuanItem[] = [];
    for (const row of body.PENGAJUAN) {
      if (!Array.isArray(row) || !row[0]) continue;
      const id = String(row[0]).trim();
      const prev = prevById.get(id);
      const sumberRaw = String(row[8] || 'BOS').trim();
      const sumber: SumberDanaType =
        sumberRaw === 'Kas Sekolah'
          ? 'Kas Sekolah'
          : sumberRaw.toUpperCase().includes('SHARING')
          ? 'SHARING'
          : 'BOS';
      const nom = Math.max(0, Number(row[13]) || 0);
      let bosNom = Math.max(0, Number(row[27]) || 0);
      let kasNom = Math.max(0, Number(row[28]) || 0);
      if (bosNom === 0 && kasNom === 0 && nom > 0) {
        if (sumber === 'Kas Sekolah') kasNom = nom;
        else if (sumber === 'SHARING') {
          bosNom = Math.round(nom / 2);
          kasNom = nom - bosNom;
        } else bosNom = nom;
      }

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
          const pm = JSON.parse(rawMeta);
          if (pm && typeof pm === 'object') meta = pm;
        } catch {
          // ignore malformed meta
        }
      }
      const rawEmailStatus = String(row[32] || '').toUpperCase().trim();
      const emailStatus =
        rawEmailStatus === 'TERKIRIM' || rawEmailStatus === 'GAGAL' || rawEmailStatus === 'TIDAK_DIKIRIM'
          ? (rawEmailStatus as 'TERKIRIM' | 'GAGAL' | 'TIDAK_DIKIRIM')
          : prev?.email_yayasan_status;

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
        email_yayasan_to: String(row[31] || prev?.email_yayasan_to || '').trim(),
        email_yayasan_status: emailStatus,
        email_yayasan_sent_at: normalizeSheetDateString(row[33]) || prev?.email_yayasan_sent_at || '',
        gmail_thread_id: String(row[34] || prev?.gmail_thread_id || '').trim(),
        email_yayasan_cc: meta.cc ?? prev?.email_yayasan_cc ?? '',
        email_yayasan_subject: meta.subject ?? prev?.email_yayasan_subject ?? '',
        email_yayasan_error: meta.error ?? prev?.email_yayasan_error ?? '',
        gmail_message_ids: Array.isArray(meta.message_ids) ? meta.message_ids : prev?.gmail_message_ids || [],
        drive_links: Array.isArray(meta.drive_links) ? meta.drive_links : prev?.drive_links || [],
        copied_drive_files: Array.isArray(meta.copied_drive_files) ? meta.copied_drive_files : prev?.copied_drive_files || [],
      });
    }
    db.pengajuan = parsedPengajuan;
    importedCount += parsedPengajuan.length;
  }

  if (Array.isArray(body.PENGAJUAN_DOKUMEN)) {
    const byPengajuan = new Map<string, LampiranFile[]>();
    for (const row of body.PENGAJUAN_DOKUMEN) {
      if (!Array.isArray(row) || !row[0] || !row[1]) continue;
      const pid = String(row[1]).trim();
      let mime = 'application/octet-stream';
      let size = 0;
      const ket = String(row[8] || '').trim();
      if (ket.startsWith('{')) {
        try {
          const parsed = JSON.parse(ket);
          if (parsed.mime_type) mime = String(parsed.mime_type);
          if (parsed.size_bytes) size = Number(parsed.size_bytes) || 0;
        } catch {
          // ignore
        }
      }
      const list = byPengajuan.get(pid) || [];
      list.push({
        dokumen_id: String(row[0]).trim(),
        nama_file: String(row[3] || 'lampiran').trim(),
        stored_name: String(row[4] || '').trim(),
        mime_type: mime,
        size_bytes: size,
        uploaded_by: String(row[6] || '').trim(),
        uploaded_at: normalizeSheetDateString(row[7]) || '',
      });
      byPengajuan.set(pid, list);
    }
    for (const p of db.pengajuan) {
      const docs = byPengajuan.get(p.pengajuan_id);
      if (docs && docs.length > 0) p.lampiran = docs;
    }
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
  }

  if (Array.isArray(body.MASTER_USER) && body.MASTER_USER.length > 0) {
    const existingById = new Map(db.users.map((u) => [u.user_id, u]));
    const existingByUsername = new Map(db.users.map((u) => [u.username.toLowerCase(), u]));
    for (const row of body.MASTER_USER) {
      if (!Array.isArray(row) || !row[3]) continue;
      const uid = String(row[0] || '').trim();
      const uname = String(row[3]).trim().toLowerCase();
      const rawPwd = String(row[4] || '').trim();
      const storedHashCol = typeof row[11] === 'string' && row[11].trim() ? row[11].trim() : '';
      const existing = existingById.get(uid) || existingByUsername.get(uname);
      const roleVal = String(row[5] || 'Waka').trim() as UserRole;
      const unitVal = String(row[6] || 'SMP').trim() as SchoolUnit;
      const statusVal = String(row[8] || 'AKTIF').toUpperCase() === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF';

      const nextHash =
        rawPwd && rawPwd !== '********' && rawPwd.length >= 6
          ? hashPasswordStatic(rawPwd)
          : storedHashCol;

      if (existing) {
        existing.nama = String(row[1] || existing.nama).trim();
        existing.email = String(row[2] || existing.email).trim();
        existing.username = uname || existing.username;
        existing.role = roleVal;
        existing.unit = unitVal;
        existing.jabatan = String(row[7] || existing.jabatan).trim();
        existing.status_aktif = statusVal;
        if (nextHash) existing.password_hash = nextHash;
        existing.updated_at = nowFormatted();
      } else if (nextHash) {
        db.users.push({
          user_id: uid || genId('USR'),
          nama: String(row[1] || uname).trim(),
          email: String(row[2] || `${uname}@sekolah.sch.id`).trim(),
          username: uname,
          password_hash: nextHash,
          role: roleVal,
          unit: unitVal,
          jabatan: String(row[7] || roleVal).trim(),
          status_aktif: statusVal,
          created_at: normalizeSheetDateString(row[9]) || nowFormatted(),
          updated_at: nowFormatted(),
        });
      }
      importedCount += 1;
    }
  }

  if (Array.isArray(body.USULAN_GURU)) {
    importedCount += parseUsulanGuruRows(body.USULAN_GURU, db);
  }

  recalculateRapbsBalances(db);
  return importedCount;
}

// --- CORS-safe GAS Fetch Helpers ---
async function gasGetJson(gasUrl: string, query?: Record<string, string>) {
  const validated = validateGasWebAppUrl(gasUrl);
  const url = new URL(validated);
  if (query) {
    Object.entries(query).forEach(([k, v]) => url.searchParams.set(k, v));
  }
  const res = await fetch(url.toString(), {
    method: 'GET',
    redirect: 'follow',
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      'Endpoint GAS tidak mengembalikan JSON. Pastikan Deploy Web App diset "Execute as: Me" dan "Who has access: Anyone".'
    );
  }
}

// CRITICAL: Use text/plain to avoid CORS OPTIONS preflight failure on Google Apps Script!
async function gasPostJson(gasUrl: string, payload: Record<string, unknown>) {
  const validated = validateGasWebAppUrl(gasUrl);
  const res = await fetch(validated, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    redirect: 'follow',
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      'Endpoint GAS belum mendukung aksi ini atau mengembalikan non-JSON. Perbarui script GAS 2-Arah lalu deploy New Version.'
    );
  }
}

async function pullFromGas(force = false): Promise<{ pulled: boolean; importedCount: number; error?: string }> {
  const gasUrl = getConfiguredGasUrl();
  if (!gasUrl) return { pulled: false, importedCount: 0, error: 'URL Web App GAS belum diisi.' };
  const db = loadDb();
  if (!force && db.users.length > 0 && db.settings.last_sheets_sync) {
    return { pulled: false, importedCount: 0 };
  }
  try {
    const json = (await gasGetJson(gasUrl)) as {
      success?: boolean;
      message?: string;
      sheets?: Record<string, unknown>;
    };
    if (!json.success || !json.sheets) {
      return { pulled: false, importedCount: 0, error: json.message || 'Gagal membaca data dari GAS.' };
    }
    const importedCount = applyImportedSheets(db, json.sheets);
    if (!Array.isArray(json.sheets.USULAN_GURU)) {
      try {
        const ug = (await gasGetJson(gasUrl, { sheet: 'USULAN_GURU' })) as {
          success?: boolean;
          rows?: unknown[];
        };
        if (ug.success && Array.isArray(ug.rows)) {
          parseUsulanGuruRows(ug.rows, db);
        }
      } catch {
        // optional sheet
      }
    }
    db.settings.gas_webapp_url = gasUrl;
    db.settings.last_sheets_sync = nowFormatted();
    saveDb(db);
    return { pulled: true, importedCount };
  } catch (err) {
    return {
      pulled: false,
      importedCount: 0,
      error: err instanceof Error ? err.message : 'Gagal menghubungi GAS.',
    };
  }
}

async function pushToGas(db: StaticDatabase): Promise<{ pushed: boolean; error?: string }> {
  const gasUrl = getConfiguredGasUrl() || db.settings.gas_webapp_url;
  if (!gasUrl) return { pushed: false };
  try {
    const json = (await gasPostJson(gasUrl, {
      headers: SIPOSE_HEADERS_MAP,
      sheets: buildExportPayload(db),
    })) as { success?: boolean; message?: string };
    if (!json.success) return { pushed: false, error: json.message || 'GAS menolak simpan data.' };
    db.settings.last_sheets_sync = nowFormatted();
    saveDb(db);
    return { pushed: true };
  } catch (err) {
    return { pushed: false, error: err instanceof Error ? err.message : 'Gagal menulis data ke GAS.' };
  }
}

async function pushUsulanGuruToGas(db: StaticDatabase): Promise<{ pushed: boolean; error?: string }> {
  const gasUrl = getConfiguredGasUrl() || db.settings.gas_webapp_url;
  if (!gasUrl) return { pushed: false };
  try {
    const rows = db.external_referrals.map((r) => [
      r.pengusul,
      r.nip || '',
      r.mapel || '',
      r.tanggal,
      r.deskripsi,
      r.status_asal || 'Terkirim',
      r.tanggapan_manajemen || '',
    ]);
    const json = (await gasPostJson(gasUrl, {
      headers: { USULAN_GURU: USULAN_GURU_HEADERS },
      sheets: { USULAN_GURU: rows },
    })) as { success?: boolean; message?: string };
    return json.success ? { pushed: true } : { pushed: false, error: json.message };
  } catch (err) {
    return { pushed: false, error: err instanceof Error ? err.message : 'Gagal memperbarui USULAN_GURU.' };
  }
}

function getSessionUser(db: StaticDatabase, token?: string | null): UserPublic {
  if (!token) throw new Error('Sesi tidak ditemukan. Silakan login kembali.');
  try {
    const raw =
      localStorage.getItem(SESSION_STORAGE_KEY) || sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (raw) {
      const sess = JSON.parse(raw) as { token: string; user_id: string };
      if (sess.token === token) {
        const found = db.users.find((u) => u.user_id === sess.user_id && u.status_aktif === 'AKTIF');
        if (found) return toPublicUser(found);
      }
    }
  } catch {
    // ignore
  }
  throw new Error('Sesi login telah berakhir. Silakan masuk kembali.');
}

function saveSession(token: string, userId: string): void {
  const payload = JSON.stringify({ token, user_id: userId });
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, payload);
  } catch {
    // ignore
  }
  try {
    sessionStorage.setItem(SESSION_STORAGE_KEY, payload);
  } catch {
    // ignore
  }
}

function clearSession(): void {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // ignore
  }
  try {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // ignore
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
  return Array.from(new Set(parts.filter(isValidEmailAddress)));
}

function extractDriveId(rawInput: string): string {
  const s = rawInput.trim();
  if (!s) return '';
  const m =
    s.match(/\/(?:file|document|spreadsheets|presentation)\/d\/([a-zA-Z0-9_-]{15,120})/) ||
    s.match(/[?&]id=([a-zA-Z0-9_-]{15,120})/);
  if (m && m[1]) return m[1];
  return /^[a-zA-Z0-9_-]{18,120}$/.test(s) ? s : '';
}

function normalizeDriveLinks(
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
    const fileId = extractDriveId(urlStr);
    if (!fileId || seen.has(fileId)) continue;
    seen.add(fileId);
    const labelStr =
      entry && typeof entry === 'object' && typeof (entry as { label?: unknown }).label === 'string'
        ? (entry as { label: string }).label.trim()
        : '';
    result.push({
      label: labelStr || `Lampiran Drive (${fileId.slice(0, 8)}...)`,
      url: urlStr.startsWith('http') ? urlStr : `https://drive.google.com/file/d/${fileId}/view`,
      file_id: fileId,
    });
  }
  return result.slice(0, 10);
}

async function uploadAttachmentsViaGas(
  db: StaticDatabase,
  filesInput: unknown,
  uploaderName: string,
  unit?: string
): Promise<LampiranFile[]> {
  if (!Array.isArray(filesInput) || filesInput.length === 0) return [];
  const rawList = filesInput
    .slice(0, 5)
    .filter((f): f is { name: string; base64: string } => Boolean(f && typeof f === 'object' && (f as { base64?: unknown }).base64));
  if (rawList.length === 0) return [];

  const normalizedUnit = String(unit || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9 _-]/g, '')
    .replace(/\s+/g, ' ');

  const gasUrl = getConfiguredGasUrl() || db.settings.gas_webapp_url;
  if (gasUrl) {
    try {
      const json = (await gasPostJson(gasUrl, {
        action: 'upload_files',
        payload: {
          folder_id: extractDriveId(db.settings.drive_root_folder_id || ''),
          unit: normalizedUnit,
          uploaded_by: uploaderName,
          files: rawList,
        },
      })) as { success?: boolean; files?: LampiranFile[] };
      if (json.success && Array.isArray(json.files)) {
        return json.files;
      }
    } catch {
      // Fallback below if user hasn't updated GAS script with upload_files yet
    }
  }

  return rawList.map((f) => {
    const match = String(f.base64).match(/^data:([^;]+);base64,(.+)$/);
    const mime = match ? match[1] : 'application/octet-stream';
    const b64 = match ? match[2] : String(f.base64);
    return {
      dokumen_id: genId('DOC'),
      nama_file: f.name || 'lampiran',
      stored_name: `inline:${f.name || 'lampiran'}`,
      mime_type: mime,
      size_bytes: Math.round((b64.length * 3) / 4),
      uploaded_by: uploaderName,
      uploaded_at: nowFormatted(),
    };
  });
}

function mergeLampiran(existing: LampiranFile[] = [], incoming: LampiranFile[] = []): LampiranFile[] {
  const seen = new Set<string>();
  const merged: LampiranFile[] = [];
  for (const f of [...existing, ...incoming]) {
    const key = f.dokumen_id || `${f.stored_name}:${f.nama_file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(f);
  }
  return merged;
}

async function sendYayasanEmail(
  db: StaticDatabase,
  item: PengajuanItem,
  options: {
    to: string[];
    cc: string[];
    driveLinks: Array<{ label: string; url: string; file_id: string }>;
    catatanPengantar?: string;
    localFiles?: Array<{ name: string; base64: string }>;
  }
) {
  const gasUrl = getConfiguredGasUrl() || db.settings.gas_webapp_url;
  if (!gasUrl) {
    return { sent: false, copiedFiles: [], failedDriveFiles: [], error: 'URL Web App GAS belum diatur.' };
  }
  if (options.to.length === 0) {
    return { sent: false, copiedFiles: [], failedDriveFiles: [], error: 'Alamat email Yayasan tidak valid.' };
  }

  // Always attach ALL existing proposal Drive files as REAL email attachments (not Drive links)
  const attachmentDriveFiles: Array<{ name: string; file_id: string; mime_type?: string }> = [];
  const seenIds = new Set<string>();
  for (const att of item.lampiran || []) {
    if (att.stored_name && att.stored_name.startsWith('drive:')) {
      const fid = att.stored_name.slice(6).trim();
      if (fid && !seenIds.has(fid)) {
        seenIds.add(fid);
        attachmentDriveFiles.push({
          name: att.nama_file || 'lampiran',
          file_id: fid,
          mime_type: att.mime_type || 'application/octet-stream',
        });
      }
    }
  }

  // Optional extra Drive links added by TU are also fetched and attached as real files
  const extraDriveLinks = (options.driveLinks || []).filter((d) => d.file_id && !seenIds.has(d.file_id));

  const localFiles = (options.localFiles || []).map((f) => {
    const match = String(f.base64).match(/^data:([^;]+);base64,(.+)$/);
    return {
      name: f.name,
      mime_type: match ? match[1] : 'application/octet-stream',
      base64: match ? match[2] : String(f.base64),
    };
  });

  const subject = `[${item.nomor_pengajuan}] Pengajuan Anggaran: ${item.nama_program}`;
  try {
    const json = (await gasPostJson(gasUrl, {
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
        cc: options.cc.join(', '),
        subject,
        drive_folder_id: extractDriveId(db.settings.drive_copy_folder_id || db.settings.drive_root_folder_id || ''),
        attachment_drive_files: attachmentDriveFiles,
        drive_links: extraDriveLinks,
        local_files: localFiles,
        attach_files_only: true,
      },
    })) as {
      success?: boolean;
      message?: string;
      threadId?: string;
      messageId?: string;
      sentAt?: string;
      copiedFiles?: Array<{ original_name: string; copy_name: string; copy_file_id: string; copy_url: string }>;
      failedDriveFiles?: string[];
    };

    if (!json.success) {
      return {
        sent: false,
        copiedFiles: json.copiedFiles || [],
        failedDriveFiles: json.failedDriveFiles || [],
        error: json.message || 'GAS gagal mengirim email Yayasan.',
      };
    }
    return {
      sent: true,
      threadId: json.threadId || '',
      messageId: json.messageId || '',
      sentAt: json.sentAt || nowFormatted(),
      copiedFiles: json.copiedFiles || [],
      failedDriveFiles: json.failedDriveFiles || [],
    };
  } catch (err) {
    return {
      sent: false,
      copiedFiles: [],
      failedDriveFiles: [],
      error: err instanceof Error ? err.message : 'Gagal menghubungi GAS untuk kirim email.',
    };
  }
}

function revertLinkedExternalReferral(db: StaticDatabase, usulanId: string): boolean {
  if (!usulanId) return false;
  const linked = db.external_referrals.filter((r) => r.linked_usulan_id === usulanId);
  if (linked.length === 0) return false;
  for (const ref of linked) {
    ref.status_sipose = 'BELUM_DIAJUKAN';
    ref.status_asal = 'Terkirim';
    ref.tanggapan_manajemen = '';
    ref.ditinjau_oleh = '';
    ref.ditinjau_at = '';
    delete ref.linked_usulan_id;
  }
  return true;
}

function generateNomorPengajuan(db: StaticDatabase, unit: SchoolUnit): string {
  const tahun = new Date().getFullYear().toString();
  const count = db.pengajuan.filter((p) => p.unit === unit).length;
  return `SIPOSE/${unit}/${tahun}/${String(count + 1).padStart(4, '0')}`;
}

export async function staticGasApiRequest<T>(
  rawUrl: string,
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; token?: string | null; body?: unknown } = {}
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const body = (options.body && typeof options.body === 'object' ? options.body : {}) as Record<string, unknown>;
  const path = rawUrl.split('?')[0];

  // --- AUTH STATUS ---
  if (path === '/api/auth/status' && method === 'GET') {
    const gasUrl = getConfiguredGasUrl();
    if (gasUrl) {
      await pullFromGas(false);
    }
    const db = loadDb();
    return {
      initialized: gasUrl ? db.users.length > 0 : true,
      gas_configured: Boolean(gasUrl),
      nama_sekolah: db.settings.nama_sekolah,
      nama_yayasan: db.settings.nama_yayasan,
      tahun_ajaran: db.settings.tahun_ajaran,
    } as T;
  }

  // --- AUTH BOOTSTRAP ---
  if (path === '/api/auth/bootstrap' && method === 'POST') {
    const db = loadDb();
    if (db.users.length > 0) {
      throw new Error('Sistem sudah diaktivasi. Silakan login menggunakan akun yang tersedia.');
    }
    const nama = String(body.nama || 'Super Admin').trim();
    const username = String(body.username || 'admin').trim().toLowerCase();
    const email = String(body.email || 'admin@sekolah.sch.id').trim();
    const password = String(body.password || '');
    if (password.length < 6) throw new Error('Password minimal 6 karakter.');

    const newUser: UserRecord = {
      user_id: genId('USR'),
      nama,
      username,
      email,
      password_hash: hashPasswordStatic(password),
      role: 'Super Admin',
      unit: 'YAYASAN',
      jabatan: 'Super Admin',
      status_aktif: 'AKTIF',
      created_at: nowFormatted(),
      updated_at: nowFormatted(),
    };
    db.users.push(newUser);
    saveDb(db);
    await pushToGas(db);
    const token = randomHex(24);
    saveSession(token, newUser.user_id);
    return { success: true, token, user: toPublicUser(newUser) } as T;
  }

  // --- AUTH LOGIN ---
  if (path === '/api/auth/login' && method === 'POST') {
    const gasUrl = getConfiguredGasUrl();
    if (!gasUrl) {
      throw new Error('URL Web App GAS belum dikonfigurasi. Klik "Atur Koneksi Database (GAS)" di bawah formulir login.');
    }
    const pullRes = await pullFromGas(true);
    const db = loadDb();
    if (!pullRes.pulled && db.users.length === 0) {
      throw new Error(pullRes.error || 'Gagal terhubung ke database Google Sheets melalui GAS.');
    }
    const username = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '');
    const matched = db.users.find((u) => u.username.toLowerCase() === username);
    if (!matched || matched.status_aktif !== 'AKTIF') {
      throw new Error('Username atau password salah, atau akun tidak aktif.');
    }
    if (!verifyPasswordStatic(password, matched.password_hash)) {
      throw new Error('Username atau password salah.');
    }
    const token = randomHex(24);
    saveSession(token, matched.user_id);
    return { success: true, token, user: toPublicUser(matched) } as T;
  }

  // --- AUTH LOGOUT ---
  if (path === '/api/auth/logout' && method === 'POST') {
    clearSession();
    return { success: true } as T;
  }

  // Authenticated routes
  const db = loadDb();
  const user = getSessionUser(db, options.token);

  // --- AUTH ME ---
  if (path === '/api/auth/me' && method === 'GET') {
    return { success: true, user } as T;
  }

  // --- DASHBOARD ---
  if (path === '/api/dashboard' && method === 'GET') {
    recalculateRapbsBalances(db);
    const scoped =
      user.role === 'Super Admin' || user.role === 'Yayasan'
        ? db.pengajuan
        : db.pengajuan.filter((p) => p.unit === user.unit);
    const bosRapbs = db.rapbs.filter((r) => r.status_aktif === 'AKTIF' && (user.role === 'Super Admin' || user.role === 'Yayasan' || r.unit === user.unit));
    const bosPagu = bosRapbs.reduce((a, r) => a + (r.alokasi_bos || 0), 0);
    const bosUsed = bosRapbs.reduce((a, r) => a + (r.terpakai_bos || 0), 0);
    const kasPagu = bosRapbs.reduce((a, r) => a + (r.alokasi_kas || 0), 0);
    const kasUsed = bosRapbs.reduce((a, r) => a + (r.terpakai_kas || 0), 0);

    const units = ['TK', 'SD', 'SMP', 'SMA'];
    const unitSummary = units.map((u) => {
      const uRapbs = db.rapbs.filter((r) => r.unit === u && r.status_aktif === 'AKTIF');
      const uPg = db.pengajuan.filter((p) => p.unit === u);
      return {
        unit: u,
        pagu: uRapbs.reduce((a, r) => a + r.total_anggaran, 0),
        terpakai: uRapbs.reduce((a, r) => a + r.anggaran_terpakai, 0),
        pengajuanCount: uPg.length,
      };
    });

    const data: DashboardResponse = {
      summary: {
        total: scoped.length,
        kurikulum: scoped.filter((p) => p.status_pengajuan === 'Menunggu Review Kurikulum').length,
        kesiswaan: scoped.filter((p) => p.status_pengajuan === 'Menunggu Review Kesiswaan').length,
        kepsek: scoped.filter((p) => p.status_pengajuan === 'Menunggu Review Kepala Sekolah').length,
        yayasan: scoped.filter((p) => p.status_pengajuan === 'Menunggu Review Yayasan').length,
        setuju: scoped.filter((p) => p.status_pengajuan === 'Disetujui Yayasan').length,
        tolak: scoped.filter((p) => p.status_pengajuan.toLowerCase().includes('ditolak')).length,
        revisi: scoped.filter((p) => p.status_pengajuan.toLowerCase().includes('revisi')).length,
        nominal: scoped.reduce((a, p) => a + (p.nominal_pengajuan || 0), 0),
        disetujuiNom: scoped
          .filter((p) => p.status_pengajuan === 'Disetujui Yayasan')
          .reduce((a, p) => a + (p.nominal_disetujui_yayasan || 0), 0),
      },
      sumberDana: {
        bos: { pagu: bosPagu, terpakai: bosUsed, sisa: bosPagu - bosUsed },
        kas: { pagu: kasPagu, terpakai: kasUsed, sisa: kasPagu - kasUsed },
      },
      unitSummary,
      recentPengajuan: [...scoped].reverse().slice(0, 8),
      settings: db.settings,
    };
    return { success: true, data } as T;
  }

  // --- USULAN ---
  if (path === '/api/usulan' && method === 'GET') {
    const data =
      user.role === 'Super Admin' || user.role === 'Yayasan'
        ? db.usulan
        : db.usulan.filter((u) => u.unit === user.unit);
    return { success: true, data } as T;
  }

  if (path === '/api/usulan' && method === 'POST') {
    const estimasi = Math.max(0, Number(body.estimasi_biaya) || 0);
    const sumber = (String(body.sumber_dana_usulan || 'BOS') as SumberDanaType);
    const nomBos = Number(body.nominal_bos) || (sumber === 'BOS' ? estimasi : 0);
    const nomKas = Number(body.nominal_kas) || (sumber === 'Kas Sekolah' ? estimasi : 0);
    const rujukanId = typeof body.rujukan_id === 'string' ? body.rujukan_id.trim() : '';

    const newItem: UsulanItem = {
      usulan_id: genId('USL'),
      tanggal_usulan: nowFormatted(),
      unit: (String(body.unit || user.unit) as SchoolUnit),
      pengusul_id: user.user_id,
      pengusul_nama: user.nama,
      role_pengusul: user.role,
      nama_program: String(body.nama_program || '').trim(),
      latar_belakang: String(body.latar_belakang || '').trim(),
      tujuan: String(body.tujuan || '').trim(),
      sasaran: String(body.sasaran || '').trim(),
      waktu_pelaksanaan: String(body.waktu_pelaksanaan || '').trim(),
      penanggung_jawab: String(body.penanggung_jawab || user.nama).trim(),
      estimasi_biaya: nomBos + nomKas || estimasi,
      nominal_bos: nomBos,
      nominal_kas: nomKas,
      sumber_dana_usulan: sumber,
      status_usulan: 'Dikirim ke TU',
      rujukan_id: rujukanId || undefined,
      created_at: nowFormatted(),
    };
    db.usulan.unshift(newItem);

    if (rujukanId) {
      const ref = db.external_referrals.find((r) => r.rujukan_id === rujukanId);
      if (ref) {
        ref.status_sipose = 'SUDAH_DIAJUKAN';
        ref.linked_usulan_id = newItem.usulan_id;
        ref.status_asal = 'Diterima';
        await pushUsulanGuruToGas(db);
      }
    }
    appendAudit(db, user, 'BUAT_USULAN', `Membuat usulan ${newItem.nama_program}`);
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: `Usulan "${newItem.nama_program}" berhasil dikirim ke Tata Usaha.`, data: newItem } as T;
  }

  const delUsulanMatch = path.match(/^\/api\/usulan\/([^/]+)$/);
  if (delUsulanMatch && method === 'DELETE') {
    const id = decodeURIComponent(delUsulanMatch[1]);
    const idx = db.usulan.findIndex((u) => u.usulan_id === id);
    if (idx === -1) throw new Error('Usulan tidak ditemukan.');
    db.usulan.splice(idx, 1);
    const reverted = revertLinkedExternalReferral(db, id);
    saveDb(db);
    if (reverted) await pushUsulanGuruToGas(db);
    await pushToGas(db);
    return { success: true, message: reverted ? 'Usulan dihapus dan status rujukan dikembalikan ke Terkirim.' : 'Usulan berhasil dihapus.' } as T;
  }

  // --- PENGAJUAN ---
  if (path === '/api/pengajuan' && method === 'GET') {
    const data =
      user.role === 'Super Admin' || user.role === 'Yayasan'
        ? db.pengajuan
        : db.pengajuan.filter((p) => p.unit === user.unit);
    return { success: true, data } as T;
  }

  const logsMatch = path.match(/^\/api\/pengajuan\/([^/]+)\/logs$/);
  if (logsMatch && method === 'GET') {
    const pid = decodeURIComponent(logsMatch[1]);
    return { success: true, data: db.approval_logs.filter((l) => l.pengajuan_id === pid) } as T;
  }

  if (path === '/api/pengajuan/proses-tu' && method === 'POST') {
    const usulanId = String(body.usulan_id || '');
    const pengajuanId = typeof body.pengajuan_id === 'string' ? body.pengajuan_id : '';
    const rapbs = db.rapbs.find((r) => r.rapbs_id === body.rapbs_id);
    if (!rapbs) throw new Error('Pos anggaran RAPBS tidak ditemukan.');
    const sumber = (String(body.sumber_dana || 'BOS') as SumberDanaType);
    const nomBos = sumber === 'Kas Sekolah' ? 0 : Math.max(0, Number(body.nominal_riil_bos) || 0);
    const nomKas = sumber === 'BOS' ? 0 : Math.max(0, Number(body.nominal_riil_kas) || 0);
    const total = nomBos + nomKas;
    if (total <= 0) throw new Error('Total nominal pengajuan harus lebih dari Rp 0.');

    const targetRaw = String(body.tujuan_review || 'KEPALA SEKOLAH').toUpperCase();
    const targetStatus =
      targetRaw === 'KURIKULUM'
        ? 'Menunggu Review Kurikulum'
        : targetRaw === 'KESISWAAN'
        ? 'Menunggu Review Kesiswaan'
        : 'Menunggu Review Kepala Sekolah';
    const targetLabel =
      targetRaw === 'KURIKULUM'
        ? 'Waka Kurikulum'
        : targetRaw === 'KESISWAAN'
        ? 'Waka Kesiswaan'
        : 'Kepala Sekolah';

    const targetUnit = pengajuanId
      ? db.pengajuan.find((p) => p.pengajuan_id === pengajuanId)?.unit
      : db.usulan.find((u) => u.usulan_id === usulanId)?.unit;
    const uploaded = await uploadAttachmentsViaGas(db, body.files, user.nama, targetUnit);
    const ts = nowFormatted();
    const catatanTu = String(body.catatan_tu || '').trim();
    const manualNomor = String(body.nomor_pengajuan || '').trim();

    if (pengajuanId) {
      const existing = db.pengajuan.find((p) => p.pengajuan_id === pengajuanId);
      if (!existing) throw new Error('Data pengajuan revisi tidak ditemukan.');
      if (manualNomor && manualNomor.toLowerCase() !== existing.nomor_pengajuan.trim().toLowerCase()) {
        const duplicate = db.pengajuan.find(
          (p) =>
            p.pengajuan_id !== existing.pengajuan_id &&
            p.nomor_pengajuan.trim().toLowerCase() === manualNomor.toLowerCase()
        );
        if (duplicate) {
          throw new Error(`Nomor pengajuan "${manualNomor}" sudah digunakan.`);
        }
        existing.nomor_pengajuan = manualNomor;
      }
      existing.rapbs_id = rapbs.rapbs_id;
      existing.kode_anggaran = rapbs.kode_anggaran;
      existing.nama_pos_anggaran = rapbs.nama_pos_anggaran;
      existing.sumber_dana = sumber;
      existing.nominal_riil_bos = nomBos;
      existing.nominal_riil_kas = nomKas;
      existing.nominal_pengajuan = total;
      existing.status_pengajuan = targetStatus;
      if (catatanTu) existing.catatan_tu = appendNoteHistory(existing.catatan_tu, ts, `Revisi TU · ${user.nama}`, catatanTu);
      if (uploaded.length > 0) existing.lampiran = mergeLampiran(existing.lampiran, uploaded);
      db.approval_logs.push({
        log_id: genId('LOG'),
        pengajuan_id: existing.pengajuan_id,
        level_approval: 'TU',
        approver_id: user.user_id,
        approver_nama: user.nama,
        role: user.role,
        aksi: 'KIRIM_REVISI_TU',
        status_sebelum: 'Revisi',
        status_sesudah: targetStatus,
        catatan: catatanTu || `Dokumen revisi dikirim kembali ke ${targetLabel}.`,
        nominal_disetujui: total,
        timestamp: ts,
      });
      recalculateRapbsBalances(db);
      saveDb(db);
      await pushToGas(db);
      return { success: true, message: `Revisi ${existing.nomor_pengajuan} berhasil dikirim ke ${targetLabel}.`, data: existing } as T;
    }

    const usulan = db.usulan.find((u) => u.usulan_id === usulanId);
    if (!usulan) throw new Error('Usulan program tidak ditemukan.');
    if (!manualNomor) {
      throw new Error('Nomor pengajuan wajib diisi secara manual.');
    }
    const duplicate = db.pengajuan.find(
      (p) => p.nomor_pengajuan.trim().toLowerCase() === manualNomor.toLowerCase()
    );
    if (duplicate) {
      throw new Error(`Nomor pengajuan "${manualNomor}" sudah digunakan. Silakan gunakan nomor lain.`);
    }
    const item: PengajuanItem = {
      pengajuan_id: genId('PGJ'),
      nomor_pengajuan: manualNomor,
      usulan_id: usulan.usulan_id,
      tanggal_pengajuan: ts,
      unit: usulan.unit,
      nama_program: usulan.nama_program,
      pengusul_nama: usulan.pengusul_nama,
      dibuat_oleh_tu: user.nama,
      sumber_dana: sumber,
      rapbs_id: rapbs.rapbs_id,
      kode_anggaran: rapbs.kode_anggaran,
      nama_pos_anggaran: rapbs.nama_pos_anggaran,
      nominal_pengajuan: total,
      nominal_riil_bos: nomBos,
      nominal_riil_kas: nomKas,
      status_pengajuan: targetStatus,
      status_kepsek: 'PENDING',
      status_yayasan: 'PENDING',
      nominal_disetujui_yayasan: 0,
      selisih_anggaran: 0,
      catatan_tu: catatanTu ? appendNoteHistory('', ts, `Pengajuan TU · ${user.nama}`, catatanTu) : '',
      catatan_kepsek: '',
      catatan_yayasan: '',
      tanggal_kirim_kepsek: targetRaw === 'KEPALA SEKOLAH' ? ts : '',
      tanggal_keputusan_kepsek: '',
      tanggal_kirim_yayasan: '',
      tanggal_keputusan_yayasan: '',
      lampiran: uploaded,
    };
    usulan.status_usulan = `Diteruskan ke ${targetLabel}`;
    db.pengajuan.unshift(item);
    db.approval_logs.push({
      log_id: genId('LOG'),
      pengajuan_id: item.pengajuan_id,
      level_approval: 'TU',
      approver_id: user.user_id,
      approver_nama: user.nama,
      role: user.role,
      aksi: 'AJUKAN_TU',
      status_sebelum: 'Usulan Baru',
      status_sesudah: targetStatus,
      catatan: catatanTu || `Dokumen pengajuan diteruskan ke ${targetLabel}.`,
      nominal_disetujui: total,
      timestamp: ts,
    });
    recalculateRapbsBalances(db);
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: `Pengajuan ${item.nomor_pengajuan} berhasil dikirim ke ${targetLabel}.`, data: item } as T;
  }

  // --- DELETE PENGAJUAN ---
  const delPgMatch = path.match(/^\/api\/pengajuan\/([^/]+)$/);
  if (delPgMatch && method === 'DELETE') {
    const pid = decodeURIComponent(delPgMatch[1]);
    const idx = db.pengajuan.findIndex((p) => p.pengajuan_id === pid);
    if (idx === -1) throw new Error('Pengajuan tidak ditemukan.');
    const item = db.pengajuan[idx];
    db.pengajuan.splice(idx, 1);
    db.approval_logs = db.approval_logs.filter((l) => l.pengajuan_id !== pid);
    let reverted = false;
    if (body.delete_usulan && item.usulan_id) {
      db.usulan = db.usulan.filter((u) => u.usulan_id !== item.usulan_id);
      reverted = revertLinkedExternalReferral(db, item.usulan_id);
    }
    recalculateRapbsBalances(db);
    saveDb(db);
    if (reverted) await pushUsulanGuruToGas(db);
    await pushToGas(db);
    return {
      success: true,
      message: reverted
        ? `Pengajuan ${item.nomor_pengajuan} dihapus dan status USULAN_GURU dikembalikan ke Terkirim.`
        : `Pengajuan ${item.nomor_pengajuan} berhasil dihapus.`,
    } as T;
  }

  // --- REVIEW BIDANG / KEPSEK ---
  const reviewMatch = path.match(/^\/api\/pengajuan\/([^/]+)\/(review-kurikulum|review-kesiswaan|review-kepsek)$/);
  if (reviewMatch && method === 'POST') {
    const pid = decodeURIComponent(reviewMatch[1]);
    const kind = reviewMatch[2];
    const item = db.pengajuan.find((p) => p.pengajuan_id === pid);
    if (!item) throw new Error('Pengajuan tidak ditemukan.');
    const aksi = String(body.aksi || '').toUpperCase();
    const catatan = String(body.catatan || '').trim();
    const ts = nowFormatted();
    const prev = item.status_pengajuan;
    const label = kind === 'review-kurikulum' ? 'Kurikulum' : kind === 'review-kesiswaan' ? 'Kesiswaan' : 'Kepala Sekolah';
    const next =
      aksi === 'SETUJU'
        ? `Disetujui ${label} (Menunggu TU)`
        : aksi === 'PENDING'
        ? `Pending ${label} (Kembali ke TU)`
        : aksi === 'REVISI'
        ? `Revisi ${label}`
        : `Ditolak ${label} (Kembali ke TU)`;

    item.status_pengajuan = next;
    if (kind === 'review-kurikulum') {
      item.catatan_kurikulum = appendNoteHistory(item.catatan_kurikulum, ts, `Kurikulum · ${user.nama} (${aksi})`, catatan);
    } else if (kind === 'review-kesiswaan') {
      item.catatan_kesiswaan = appendNoteHistory(item.catatan_kesiswaan, ts, `Kesiswaan · ${user.nama} (${aksi})`, catatan);
    } else {
      item.status_kepsek = aksi;
      item.tanggal_keputusan_kepsek = ts;
      item.catatan_kepsek = appendNoteHistory(item.catatan_kepsek, ts, `Kepsek · ${user.nama} (${aksi})`, catatan);
    }
    db.approval_logs.push({
      log_id: genId('LOG'),
      pengajuan_id: item.pengajuan_id,
      level_approval: kind === 'review-kurikulum' ? 'KURIKULUM' : kind === 'review-kesiswaan' ? 'KESISWAAN' : 'KEPALA SEKOLAH',
      approver_id: user.user_id,
      approver_nama: user.nama,
      role: user.role,
      aksi,
      status_sebelum: prev,
      status_sesudah: next,
      catatan,
      nominal_disetujui: item.nominal_pengajuan,
      timestamp: ts,
    });
    recalculateRapbsBalances(db);
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: `Keputusan ${label} berhasil disimpan dan dikembalikan ke TU.`, data: item } as T;
  }

  // --- REVIEW YAYASAN ---
  const yayasanMatch = path.match(/^\/api\/pengajuan\/([^/]+)\/review-yayasan$/);
  if (yayasanMatch && method === 'POST') {
    const item = db.pengajuan.find((p) => p.pengajuan_id === decodeURIComponent(yayasanMatch[1]));
    if (!item) throw new Error('Pengajuan tidak ditemukan.');
    const aksi = String(body.aksi || '').toUpperCase();
    const nom = aksi === 'SETUJU' ? Math.max(0, Number(body.nominal_disetujui) || 0) : 0;
    const catatan = String(body.catatan || '').trim();
    const ts = nowFormatted();
    const prev = item.status_pengajuan;
    item.status_yayasan = aksi;
    item.nominal_disetujui_yayasan = nom;
    item.selisih_anggaran = aksi === 'SETUJU' ? Math.max(0, item.nominal_pengajuan - nom) : 0;
    item.tanggal_keputusan_yayasan = ts;
    item.catatan_yayasan = appendNoteHistory(item.catatan_yayasan, ts, `Yayasan · ${user.nama} (${aksi})`, catatan);
    item.status_pengajuan =
      aksi === 'SETUJU' ? 'Disetujui Yayasan' : aksi === 'REVISI' ? 'Revisi Yayasan' : 'Ditolak Yayasan';
    db.approval_logs.push({
      log_id: genId('LOG'),
      pengajuan_id: item.pengajuan_id,
      level_approval: 'YAYASAN',
      approver_id: user.user_id,
      approver_nama: user.nama,
      role: user.role,
      aksi,
      status_sebelum: prev,
      status_sesudah: item.status_pengajuan,
      catatan,
      nominal_disetujui: nom,
      timestamp: ts,
    });
    recalculateRapbsBalances(db);
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: `Keputusan Yayasan untuk ${item.nomor_pengajuan} berhasil disimpan.`, data: item } as T;
  }

  // --- TERUSKAN KE REVIEW / YAYASAN (dengan auto-email + salinan Drive) ---
  const teruskanMatch = path.match(/^\/api\/pengajuan\/([^/]+)\/(teruskan-review|teruskan-yayasan)$/);
  if (teruskanMatch && method === 'POST') {
    const item = db.pengajuan.find((p) => p.pengajuan_id === decodeURIComponent(teruskanMatch[1]));
    if (!item) throw new Error('Pengajuan tidak ditemukan.');
    const target = teruskanMatch[2] === 'teruskan-yayasan' ? 'YAYASAN' : String(body.target || 'YAYASAN').toUpperCase();
    const ts = nowFormatted();
    const prev = item.status_pengajuan;
    const catatan = String(body.catatan_tu || body.catatan_tu_yayasan || '').trim();
    const rawFiles = Array.isArray(body.files) ? (body.files as Array<{ name: string; base64: string }>) : [];
    const uploaded = await uploadAttachmentsViaGas(db, rawFiles, user.nama, item.unit);
    if (uploaded.length > 0) item.lampiran = mergeLampiran(item.lampiran, uploaded);
    if (Array.isArray(body.drive_links)) {
      const normalized = normalizeDriveLinks(body.drive_links);
      if (normalized.length > 0) item.drive_links = normalized;
    }
    const targetLabel =
      target === 'KURIKULUM' ? 'Waka Kurikulum' : target === 'KESISWAAN' ? 'Waka Kesiswaan' : target === 'KEPALA SEKOLAH' || target === 'KEPSEK' ? 'Kepala Sekolah' : 'Direksi Yayasan';
    item.status_pengajuan = `Menunggu Review ${target === 'KURIKULUM' ? 'Kurikulum' : target === 'KESISWAAN' ? 'Kesiswaan' : target === 'KEPALA SEKOLAH' || target === 'KEPSEK' ? 'Kepala Sekolah' : 'Yayasan'}`;
    if (target === 'YAYASAN') {
      item.status_yayasan = 'PENDING';
      item.tanggal_kirim_yayasan = ts;
    }
    if (catatan) item.catatan_tu = appendNoteHistory(item.catatan_tu, ts, `Teruskan ke ${targetLabel} · ${user.nama}`, catatan);
    db.approval_logs.push({
      log_id: genId('LOG'),
      pengajuan_id: item.pengajuan_id,
      level_approval: 'TU',
      approver_id: user.user_id,
      approver_nama: user.nama,
      role: user.role,
      aksi: `ESKALASI_${target}`,
      status_sebelum: prev,
      status_sesudah: item.status_pengajuan,
      catatan: catatan || `Diteruskan ke ${targetLabel}.`,
      nominal_disetujui: item.nominal_pengajuan,
      timestamp: ts,
    });

    let emailRes: Awaited<ReturnType<typeof sendYayasanEmail>> | null = null;
    if (target === 'YAYASAN') {
      const rawTo = String(body.email_to || db.settings.email_yayasan_default || '').trim();
      const rawCc = String(body.email_cc ?? db.settings.email_yayasan_cc ?? '').trim();
      const shouldSend = typeof body.kirim_email === 'boolean' ? body.kirim_email : Boolean(db.settings.auto_email_yayasan && rawTo);
      if (shouldSend) {
        const toList = parseEmailList(rawTo);
        const ccList = parseEmailList(rawCc);
        item.email_yayasan_to = toList.join(', ');
        item.email_yayasan_cc = ccList.join(', ');
        const localOnlyRawFiles = rawFiles.filter((rf) => {
          const matchedUploaded = uploaded.find(
            (u) => u.nama_file === rf.name && u.stored_name.startsWith('drive:')
          );
          return !matchedUploaded;
        });
        emailRes = await sendYayasanEmail(db, item, {
          to: toList,
          cc: ccList,
          driveLinks: item.drive_links || [],
          catatanPengantar: catatan,
          localFiles: localOnlyRawFiles,
        });
        if (emailRes.sent) {
          item.email_yayasan_status = 'TERKIRIM';
          item.email_yayasan_sent_at = emailRes.sentAt || ts;
          item.email_yayasan_error = '';
          if (emailRes.threadId) item.gmail_thread_id = emailRes.threadId;
          if (emailRes.messageId) item.gmail_message_ids = Array.from(new Set([...(item.gmail_message_ids || []), emailRes.messageId]));
          if (emailRes.copiedFiles.length > 0) item.copied_drive_files = emailRes.copiedFiles;
        } else {
          item.email_yayasan_status = 'GAGAL';
          item.email_yayasan_error = emailRes.error || 'Gagal mengirim email Yayasan.';
        }
      } else {
        item.email_yayasan_status = 'TIDAK_DIKIRIM';
      }
    }
    saveDb(db);
    await pushToGas(db);
    const failedAttNote =
      emailRes?.sent && emailRes.failedDriveFiles.length > 0
        ? ` (Peringatan: ${emailRes.failedDriveFiles.length} lampiran gagal dibaca: ${emailRes.failedDriveFiles.join(', ')})`
        : '';
    return {
      success: true,
      emailSent: emailRes ? emailRes.sent : undefined,
      message: emailRes
        ? emailRes.sent
          ? `Pengajuan ${item.nomor_pengajuan} dikirim ke akun Yayasan & email ${item.email_yayasan_to}${failedAttNote}.`
          : `Masuk ke akun Yayasan, tetapi email gagal: ${emailRes.error}`
        : `Pengajuan ${item.nomor_pengajuan} berhasil diteruskan ke ${targetLabel}.`,
      data: item,
    } as T;
  }

  // --- KIRIM ULANG EMAIL YAYASAN ---
  const resendMatch = path.match(/^\/api\/pengajuan\/([^/]+)\/kirim-email-yayasan$/);
  if (resendMatch && method === 'POST') {
    const item = db.pengajuan.find((p) => p.pengajuan_id === decodeURIComponent(resendMatch[1]));
    if (!item) throw new Error('Pengajuan tidak ditemukan.');
    const toList = parseEmailList(String(body.email_to || item.email_yayasan_to || db.settings.email_yayasan_default || ''));
    const ccList = parseEmailList(String(body.email_cc ?? item.email_yayasan_cc ?? db.settings.email_yayasan_cc ?? ''));
    if (toList.length === 0) throw new Error('Alamat email tujuan Yayasan belum valid.');
    if (Array.isArray(body.drive_links)) item.drive_links = normalizeDriveLinks(body.drive_links);
    item.email_yayasan_to = toList.join(', ');
    item.email_yayasan_cc = ccList.join(', ');
    const emailRes = await sendYayasanEmail(db, item, {
      to: toList,
      cc: ccList,
      driveLinks: item.drive_links || [],
      catatanPengantar: String(body.catatan_tu || '').trim(),
    });
    if (!emailRes.sent) {
      item.email_yayasan_status = 'GAGAL';
      item.email_yayasan_error = emailRes.error;
      saveDb(db);
      await pushToGas(db);
      throw new Error(emailRes.error || 'Gagal mengirim email Yayasan.');
    }
    item.email_yayasan_status = 'TERKIRIM';
    item.email_yayasan_sent_at = emailRes.sentAt || nowFormatted();
    item.email_yayasan_error = '';
    if (emailRes.threadId) item.gmail_thread_id = emailRes.threadId;
    if (emailRes.messageId) item.gmail_message_ids = Array.from(new Set([...(item.gmail_message_ids || []), emailRes.messageId]));
    if (emailRes.copiedFiles.length > 0) item.copied_drive_files = emailRes.copiedFiles;
    saveDb(db);
    await pushToGas(db);
    const failedAttNote =
      emailRes.failedDriveFiles.length > 0
        ? ` (Peringatan: ${emailRes.failedDriveFiles.length} lampiran gagal dibaca dari Drive: ${emailRes.failedDriveFiles.join(', ')})`
        : '';
    return {
      success: true,
      message: `Email pengajuan ${item.nomor_pengajuan} berhasil dikirim ke ${item.email_yayasan_to}${failedAttNote}.`,
      data: item,
    } as T;
  }

  // --- SYNC EMAIL REPLIES (MANUAL INBOUND) ---
  if (path === '/api/pengajuan/sync-email-replies' && method === 'POST') {
    const gasUrl = getConfiguredGasUrl() || db.settings.gas_webapp_url;
    if (!gasUrl) throw new Error('URL Web App GAS belum diatur.');
    const candidates = db.pengajuan.filter(
      (p) =>
        Boolean(p.gmail_thread_id) ||
        p.email_yayasan_status === 'TERKIRIM' ||
        p.status_pengajuan === 'Menunggu Review Yayasan'
    );
    if (candidates.length === 0) {
      return { success: true, checkedCount: 0, newRepliesCount: 0, message: 'Belum ada email Yayasan yang perlu diperiksa.' } as T;
    }
    const json = (await gasPostJson(gasUrl, {
      action: 'sync_email_replies',
      payload: {
        items: candidates.map((p) => ({
          pengajuan_id: p.pengajuan_id,
          nomor_pengajuan: p.nomor_pengajuan,
          thread_id: p.gmail_thread_id || '',
          known_message_ids: p.gmail_message_ids || [],
        })),
      },
    })) as {
      success?: boolean;
      message?: string;
      replies?: Array<{ pengajuan_id: string; thread_id?: string; message_id: string; from?: string; date?: string; body?: string; attachment_names?: string[] }>;
    };
    if (!json.success) throw new Error(json.message || 'GAS gagal membaca balasan Gmail.');
    let newRepliesCount = 0;
    for (const rep of json.replies || []) {
      const target = db.pengajuan.find((p) => p.pengajuan_id === rep.pengajuan_id);
      if (!target) continue;
      const known = new Set(target.gmail_message_ids || []);
      if (known.has(rep.message_id)) continue;
      known.add(rep.message_id);
      target.gmail_message_ids = Array.from(known);
      if (rep.thread_id && !target.gmail_thread_id) target.gmail_thread_id = rep.thread_id;
      const ts = normalizeSheetDateString(rep.date) || nowFormatted();
      const attNote = rep.attachment_names?.length ? `\n[Lampiran: ${rep.attachment_names.join(', ')}]` : '';
      target.catatan_yayasan = appendNoteHistory(target.catatan_yayasan, ts, `Balasan Email · ${rep.from || 'Yayasan'}`, `${rep.body || ''}${attNote}`);
      db.approval_logs.push({
        log_id: genId('LOG'),
        pengajuan_id: target.pengajuan_id,
        level_approval: 'YAYASAN',
        approver_id: 'GMAIL_SYNC',
        approver_nama: rep.from || 'Email Yayasan',
        role: 'Yayasan',
        aksi: 'BALASAN_EMAIL_MASUK',
        status_sebelum: target.status_pengajuan,
        status_sesudah: target.status_pengajuan,
        catatan: `${rep.body || ''}${attNote}`,
        nominal_disetujui: target.nominal_disetujui_yayasan || 0,
        timestamp: ts,
      });
      newRepliesCount += 1;
    }
    if (newRepliesCount > 0) {
      saveDb(db);
      await pushToGas(db);
    }
    return {
      success: true,
      checkedCount: candidates.length,
      newRepliesCount,
      message:
        newRepliesCount > 0
          ? `Ditemukan ${newRepliesCount} balasan email baru dan ditambahkan ke catatan pengajuan.`
          : `Sudah diperiksa ${candidates.length} utas email. Tidak ada balasan baru.`,
    } as T;
  }

  // --- TU ARSIP PENOLAKAN ---
  const rejectTuMatch = path.match(/^\/api\/pengajuan\/([^/]+)\/selesai-penolakan-tu$/);
  if (rejectTuMatch && method === 'POST') {
    const item = db.pengajuan.find((p) => p.pengajuan_id === decodeURIComponent(rejectTuMatch[1]));
    if (!item) throw new Error('Pengajuan tidak ditemukan.');
    const ts = nowFormatted();
    const map: Record<string, string> = {
      'Ditolak Kepala Sekolah (Kembali ke TU)': 'Ditolak Kepala Sekolah',
      'Ditolak Kurikulum (Kembali ke TU)': 'Ditolak Kurikulum',
      'Ditolak Kesiswaan (Kembali ke TU)': 'Ditolak Kesiswaan',
    };
    item.status_pengajuan = map[item.status_pengajuan] || 'Ditolak Kepala Sekolah';
    if (body.catatan_tu) {
      item.catatan_tu = appendNoteHistory(item.catatan_tu, ts, `Arsip Penolakan · ${user.nama}`, String(body.catatan_tu));
    }
    recalculateRapbsBalances(db);
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: `Penolakan ${item.nomor_pengajuan} telah diarsipkan.`, data: item } as T;
  }

  // --- RAPBS ---
  if (path === '/api/rapbs' && method === 'GET') {
    return { success: true, data: db.rapbs } as T;
  }
  if (path === '/api/rapbs/recalculate' && method === 'POST') {
    recalculateRapbsBalances(db);
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: 'Saldo RAPBS berhasil dihitung ulang.' } as T;
  }
  if (path === '/api/rapbs' && method === 'POST') {
    const alokasiBos = Math.max(0, Number(body.alokasi_bos) || 0);
    const alokasiKas = Math.max(0, Number(body.alokasi_kas) || 0);
    const item: RapbsItem = {
      rapbs_id: genId('RPB'),
      tahun_anggaran: String(body.tahun_anggaran || db.settings.tahun_ajaran),
      unit: (String(body.unit || 'SMP') as SchoolUnit),
      kode_anggaran: String(body.kode_anggaran || '').trim(),
      nama_pos_anggaran: String(body.nama_pos_anggaran || '').trim(),
      sumber_dana: alokasiBos > 0 && alokasiKas > 0 ? 'BOS + Kas' : alokasiKas > 0 ? 'Kas Sekolah' : 'BOS',
      alokasi_bos: alokasiBos,
      alokasi_kas: alokasiKas,
      total_anggaran: alokasiBos + alokasiKas,
      terpakai_bos: 0,
      terpakai_kas: 0,
      anggaran_terpakai: 0,
      sisa_anggaran: alokasiBos + alokasiKas,
      status_aktif: body.status_aktif === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF',
      updated_at: nowFormatted(),
    };
    db.rapbs.push(item);
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: `Pos RAPBS ${item.kode_anggaran} berhasil ditambahkan.`, data: item } as T;
  }
  const rapbsIdMatch = path.match(/^\/api\/rapbs\/([^/]+)$/);
  if (rapbsIdMatch && method === 'PUT') {
    const item = db.rapbs.find((r) => r.rapbs_id === decodeURIComponent(rapbsIdMatch[1]));
    if (!item) throw new Error('Pos RAPBS tidak ditemukan.');
    if (body.kode_anggaran !== undefined) item.kode_anggaran = String(body.kode_anggaran).trim();
    if (body.nama_pos_anggaran !== undefined) item.nama_pos_anggaran = String(body.nama_pos_anggaran).trim();
    if (body.unit !== undefined) item.unit = String(body.unit) as SchoolUnit;
    if (body.alokasi_bos !== undefined) item.alokasi_bos = Math.max(0, Number(body.alokasi_bos) || 0);
    if (body.alokasi_kas !== undefined) item.alokasi_kas = Math.max(0, Number(body.alokasi_kas) || 0);
    if (body.status_aktif !== undefined) item.status_aktif = body.status_aktif === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF';
    item.sumber_dana = item.alokasi_bos > 0 && item.alokasi_kas > 0 ? 'BOS + Kas' : item.alokasi_kas > 0 ? 'Kas Sekolah' : 'BOS';
    item.updated_at = nowFormatted();
    recalculateRapbsBalances(db);
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: `Pos RAPBS ${item.kode_anggaran} berhasil diperbarui.`, data: item } as T;
  }
  if (rapbsIdMatch && method === 'DELETE') {
    db.rapbs = db.rapbs.filter((r) => r.rapbs_id !== decodeURIComponent(rapbsIdMatch[1]));
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: 'Pos RAPBS berhasil dihapus.' } as T;
  }

  // --- USERS ---
  if (path === '/api/users' && method === 'GET') {
    return { success: true, data: db.users.map(toPublicUser) } as T;
  }
  if (path === '/api/users' && method === 'POST') {
    const uname = String(body.username || '').trim().toLowerCase();
    const pwd = String(body.password || '');
    if (!uname || pwd.length < 6) throw new Error('Username wajib diisi dan password minimal 6 karakter.');
    if (db.users.some((u) => u.username.toLowerCase() === uname)) throw new Error('Username sudah terdaftar.');
    const newUser: UserRecord = {
      user_id: genId('USR'),
      nama: String(body.nama || uname).trim(),
      email: String(body.email || '').trim(),
      username: uname,
      password_hash: hashPasswordStatic(pwd),
      role: (String(body.role || 'Waka') as UserRole),
      unit: (String(body.unit || 'SMP') as SchoolUnit),
      jabatan: String(body.jabatan || body.role || '').trim(),
      status_aktif: body.status_aktif === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF',
      created_at: nowFormatted(),
      updated_at: nowFormatted(),
    };
    db.users.push(newUser);
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: `Akun ${newUser.username} berhasil dibuat.`, data: toPublicUser(newUser) } as T;
  }
  const userMatch = path.match(/^\/api\/users\/([^/]+)$/);
  if (userMatch && method === 'PUT') {
    const target = db.users.find((u) => u.user_id === decodeURIComponent(userMatch[1]));
    if (!target) throw new Error('Akun pengguna tidak ditemukan.');
    if (typeof body.nama === 'string' && body.nama.trim()) target.nama = body.nama.trim();
    if (typeof body.email === 'string' && body.email.trim()) target.email = body.email.trim();
    if (typeof body.role === 'string') target.role = body.role as UserRole;
    if (typeof body.unit === 'string') target.unit = body.unit as SchoolUnit;
    if (typeof body.jabatan === 'string') target.jabatan = body.jabatan.trim();
    if (body.status_aktif === 'AKTIF' || body.status_aktif === 'NONAKTIF') target.status_aktif = body.status_aktif;
    if (typeof body.password === 'string' && body.password.length >= 6) target.password_hash = hashPasswordStatic(body.password);
    target.updated_at = nowFormatted();
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: `Akun ${target.username} berhasil diperbarui.`, data: toPublicUser(target) } as T;
  }
  if (userMatch && method === 'DELETE') {
    const id = decodeURIComponent(userMatch[1]);
    if (user.role !== 'Super Admin') throw new Error('Hanya Super Admin yang dapat menghapus akun.');
    const target = db.users.find((u) => u.user_id === id);
    if (!target) throw new Error('Akun pengguna tidak ditemukan.');
    if (target.user_id === user.user_id) throw new Error('Tidak dapat menghapus akun sendiri.');
    const activeSuperAdmins = db.users.filter(
      (u) => u.role === 'Super Admin' && u.status_aktif === 'AKTIF'
    );
    if (
      target.role === 'Super Admin' &&
      target.status_aktif === 'AKTIF' &&
      activeSuperAdmins.length <= 1
    ) {
      throw new Error('Minimal harus tersisa satu akun Super Admin aktif.');
    }
    db.users = db.users.filter((u) => u.user_id !== id);
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: `User ${target.username} berhasil dihapus.` } as T;
  }

  // --- SETTINGS ---
  if (path === '/api/settings' && method === 'GET') {
    return { success: true, data: db.settings } as T;
  }
  if (path === '/api/settings' && method === 'PUT') {
    if (typeof body.nama_sekolah === 'string' && body.nama_sekolah.trim()) db.settings.nama_sekolah = body.nama_sekolah.trim();
    if (typeof body.nama_yayasan === 'string' && body.nama_yayasan.trim()) db.settings.nama_yayasan = body.nama_yayasan.trim();
    if (typeof body.tahun_ajaran === 'string' && body.tahun_ajaran.trim()) db.settings.tahun_ajaran = body.tahun_ajaran.trim();
    if (typeof body.spreadsheet_id === 'string') db.settings.spreadsheet_id = body.spreadsheet_id.trim();
    if (typeof body.drive_root_folder_id === 'string') db.settings.drive_root_folder_id = body.drive_root_folder_id.trim();
    if (typeof body.drive_copy_folder_id === 'string') db.settings.drive_copy_folder_id = body.drive_copy_folder_id.trim();
    if (typeof body.email_yayasan_default === 'string') db.settings.email_yayasan_default = parseEmailList(body.email_yayasan_default).join(', ');
    if (typeof body.email_yayasan_cc === 'string') db.settings.email_yayasan_cc = parseEmailList(body.email_yayasan_cc).join(', ');
    if (typeof body.auto_email_yayasan === 'boolean') db.settings.auto_email_yayasan = body.auto_email_yayasan;
    if (typeof body.gas_webapp_url === 'string') {
      db.settings.gas_webapp_url = setConfiguredGasUrl(body.gas_webapp_url);
    }
    saveDb(db);
    await pushToGas(db);
    return { success: true, message: 'Pengaturan aplikasi & koneksi GAS berhasil disimpan.', data: db.settings } as T;
  }

  // --- DATABASES & RUJUKAN ---
  if (path === '/api/databases' && method === 'GET') {
    return { success: true, data: db.connected_databases } as T;
  }
  if (path === '/api/rujukan' && method === 'GET') {
    return { success: true, data: db.external_referrals } as T;
  }
  if (path === '/api/rujukan/sync-usulan-guru' && method === 'POST') {
    const gasUrl = getConfiguredGasUrl() || db.settings.gas_webapp_url;
    if (!gasUrl) throw new Error('URL Web App GAS belum diatur.');
    const json = (await gasGetJson(gasUrl, { sheet: 'USULAN_GURU' })) as { success?: boolean; rows?: unknown[]; message?: string };
    if (!json.success || !Array.isArray(json.rows)) throw new Error(json.message || 'Sheet USULAN_GURU tidak ditemukan.');
    const count = parseUsulanGuruRows(json.rows, db);
    saveDb(db);
    return { success: true, message: `Berhasil menarik ${count} baris data dari sheet USULAN_GURU.` } as T;
  }
  if (path === '/api/rujukan/import' && method === 'POST') {
    const count = Array.isArray(body.rows) ? parseUsulanGuruRows(body.rows, db) : 0;
    saveDb(db);
    return { success: true, message: `Berhasil mengimpor ${count} baris rujukan USULAN_GURU.` } as T;
  }
  const tinjauMatch = path.match(/^\/api\/rujukan\/([^/]+)\/tinjau$/);
  if (tinjauMatch && (method === 'PUT' || method === 'POST')) {
    const rujukanId = decodeURIComponent(tinjauMatch[1]);
    const statusRaw = String(body.status || body.keputusan || '').trim();
    const allowedStatuses = ['Proses', 'Diterima', 'Ditolak', 'Pending'];
    if (!allowedStatuses.includes(statusRaw)) {
      throw new Error('Status tinjauan harus salah satu dari: Proses, Diterima, Ditolak, atau Pending.');
    }
    const tanggapan = String(body.tanggapan || '').trim();
    if ((statusRaw === 'Ditolak' || statusRaw === 'Pending') && !tanggapan) {
      throw new Error(`Tanggapan wajib diisi saat memilih status ${statusRaw}.`);
    }

    const ref = db.external_referrals.find((r) => r.rujukan_id === rujukanId);
    if (!ref) throw new Error('Data rujukan usulan guru tidak ditemukan.');

    const defaultTanggapan =
      statusRaw === 'Proses'
        ? 'Dalam tinjauan manajemen'
        : statusRaw === 'Diterima'
        ? 'Usulan diterima dan dilanjutkan ke pengajuan program baru'
        : '';
    const finalTanggapan = tanggapan || defaultTanggapan;
    const reviewedAt = nowFormatted();
    const targetSig = `${ref.pengusul}|${ref.tanggal}|${ref.deskripsi.slice(0, 50)}`;

    ref.status_asal = statusRaw;
    ref.tanggapan_manajemen = finalTanggapan;
    ref.ditinjau_oleh = user.nama;
    ref.ditinjau_at = reviewedAt;

    // Pull latest USULAN_GURU rows first so we never drop newly submitted teacher aspirations
    const gasUrl = getConfiguredGasUrl() || db.settings.gas_webapp_url;
    if (gasUrl) {
      try {
        const json = (await gasGetJson(gasUrl, { sheet: 'USULAN_GURU' })) as {
          success?: boolean;
          rows?: unknown[];
        };
        if (json.success && Array.isArray(json.rows) && json.rows.length > 0) {
          parseUsulanGuruRows(json.rows, db);
          const reMatched = db.external_referrals.find(
            (r) =>
              r.rujukan_id === rujukanId ||
              `${r.pengusul}|${r.tanggal}|${r.deskripsi.slice(0, 50)}` === targetSig
          );
          if (reMatched) {
            reMatched.status_asal = statusRaw;
            reMatched.tanggapan_manajemen = finalTanggapan;
            reMatched.ditinjau_oleh = user.nama;
            reMatched.ditinjau_at = reviewedAt;
          }
        }
      } catch {
        // continue with local state if fresh fetch fails
      }
    }

    const updatedTarget =
      db.external_referrals.find(
        (r) =>
          r.rujukan_id === rujukanId ||
          `${r.pengusul}|${r.tanggal}|${r.deskripsi.slice(0, 50)}` === targetSig
      ) || ref;

    saveDb(db);
    await pushUsulanGuruToGas(db);
    return {
      success: true,
      message: `Status rujukan diperbarui menjadi "${statusRaw}" & dikirim ke sheet USULAN_GURU.`,
      data: updatedTarget,
    } as T;
  }

  // --- SHEETS SYNC ---
  if (path === '/api/sheets/sync-gas' && method === 'POST') {
    const mode = String(body.direction || body.mode || 'pull');
    if (mode === 'push') {
      const res = await pushToGas(db);
      if (!res.pushed) throw new Error(res.error || 'Gagal mengirim data ke GAS.');
      return { success: true, message: 'Seluruh data berhasil dikirim ke Google Sheets via GAS.' } as T;
    }
    const res = await pullFromGas(true);
    if (!res.pulled) throw new Error(res.error || 'Gagal menarik data dari GAS.');
    return { success: true, message: `Sinkronisasi berhasil (${res.importedCount} baris diperbarui dari Google Sheets).` } as T;
  }
  if (path === '/api/sheets/export-payload' && method === 'GET') {
    const exported = buildExportPayload(db);
    return { success: true, headers: SIPOSE_HEADERS_MAP, sheets: exported, data: exported } as T;
  }
  if (path === '/api/sheets/mark-synced' && method === 'POST') {
    db.settings.last_sheets_sync = nowFormatted();
    saveDb(db);
    return { success: true } as T;
  }
  if (path === '/api/sheets/import' && method === 'POST') {
    const count = applyImportedSheets(db, body);
    db.settings.last_sheets_sync = nowFormatted();
    saveDb(db);
    return { success: true, message: `Berhasil mengimpor ${count} baris dari Google Sheets.` } as T;
  }

  throw new Error(`Endpoint belum didukung di mode statis Netlify: ${method} ${path}`);
}

export async function downloadFileViaGas(storedName: string, originalName: string): Promise<void> {
  if (storedName.startsWith('drive:')) {
    const fileId = storedName.slice(6);
    const gasUrl = getConfiguredGasUrl();
    if (gasUrl) {
      const json = (await gasPostJson(gasUrl, {
        action: 'download_file',
        payload: { file_id: fileId },
      })) as { success?: boolean; base64?: string; mime_type?: string; name?: string; message?: string };
      if (json.success && json.base64) {
        const binary = atob(json.base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: json.mime_type || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = originalName || json.name || 'lampiran';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        return;
      }
    }
    const a = document.createElement('a');
    a.href = `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  throw new Error('Berkas ini tidak tersimpan di Google Drive. Perbarui script GAS untuk menyimpan lampiran ke Drive.');
}
