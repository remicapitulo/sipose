export type UserRole = 'Waka' | 'TU' | 'Kepala Sekolah' | 'Yayasan' | 'Super Admin';
export type SchoolUnit = 'TK' | 'SD' | 'SMP' | 'SMA' | 'YAYASAN';
export type SumberDanaType = 'BOS' | 'Kas Sekolah' | 'SHARING';

export interface UserPublic {
  user_id: string;
  nama: string;
  email: string;
  username: string;
  role: UserRole;
  unit: SchoolUnit;
  jabatan: string;
  status_aktif: 'AKTIF' | 'NONAKTIF';
  created_at: string;
  updated_at: string;
}

export interface RapbsItem {
  rapbs_id: string;
  tahun_anggaran: string;
  unit: SchoolUnit;
  kode_anggaran: string;
  nama_pos_anggaran: string;
  sumber_dana: 'BOS' | 'Kas Sekolah' | 'BOS + Kas';
  alokasi_bos: number;
  alokasi_kas: number;
  total_anggaran: number;
  terpakai_bos: number;
  terpakai_kas: number;
  anggaran_terpakai: number;
  sisa_anggaran: number;
  status_aktif: 'AKTIF' | 'NONAKTIF';
  updated_at: string;
}

export interface UsulanItem {
  usulan_id: string;
  tanggal_usulan: string;
  unit: SchoolUnit;
  pengusul_id: string;
  pengusul_nama: string;
  role_pengusul: UserRole;
  nama_program: string;
  latar_belakang: string;
  tujuan: string;
  sasaran: string;
  waktu_pelaksanaan: string;
  penanggung_jawab: string;
  estimasi_biaya: number;
  nominal_bos: number;
  nominal_kas: number;
  sumber_dana_usulan: SumberDanaType;
  status_usulan: string;
  rujukan_id?: string;
  created_at: string;
}

export interface LampiranFile {
  dokumen_id: string;
  nama_file: string;
  stored_name: string;
  mime_type: string;
  size_bytes: number;
  uploaded_by: string;
  uploaded_at: string;
}

export interface PengajuanItem {
  pengajuan_id: string;
  nomor_pengajuan: string;
  usulan_id: string;
  tanggal_pengajuan: string;
  unit: SchoolUnit;
  nama_program: string;
  pengusul_nama: string;
  dibuat_oleh_tu: string;
  sumber_dana: SumberDanaType;
  rapbs_id: string;
  kode_anggaran: string;
  nama_pos_anggaran: string;
  nominal_pengajuan: number;
  nominal_riil_bos: number;
  nominal_riil_kas: number;
  status_pengajuan: string;
  status_kepsek: string;
  status_yayasan: string;
  nominal_disetujui_yayasan: number;
  selisih_anggaran: number;
  catatan_tu: string;
  catatan_kurikulum?: string;
  catatan_kesiswaan?: string;
  catatan_kepsek: string;
  catatan_yayasan: string;
  tanggal_kirim_kepsek: string;
  tanggal_keputusan_kepsek: string;
  tanggal_kirim_yayasan: string;
  tanggal_keputusan_yayasan: string;
  lampiran: LampiranFile[];
  drive_links?: Array<{ label: string; url: string; file_id: string }>;
  email_yayasan_to?: string;
  email_yayasan_cc?: string;
  email_yayasan_subject?: string;
  email_yayasan_status?: 'TIDAK_DIKIRIM' | 'TERKIRIM' | 'GAGAL';
  email_yayasan_sent_at?: string;
  email_yayasan_error?: string;
  gmail_thread_id?: string;
  gmail_message_ids?: string[];
  copied_drive_files?: Array<{
    original_name: string;
    copy_name: string;
    copy_file_id: string;
    copy_url: string;
  }>;
}

export interface ApprovalLogItem {
  log_id: string;
  pengajuan_id: string;
  level_approval: 'TU' | 'KURIKULUM' | 'KESISWAAN' | 'KEPALA SEKOLAH' | 'YAYASAN';
  approver_id: string;
  approver_nama: string;
  role: UserRole;
  aksi: string;
  status_sebelum: string;
  status_sesudah: string;
  catatan: string;
  nominal_disetujui: number;
  timestamp: string;
}

export interface ConnectedDatabase {
  db_id: string;
  nama_sistem: string;
  peran: 'UTAMA' | 'RUJUKAN_USULAN' | 'REFERENSI_LAIN';
  spreadsheet_id: string;
  nama_sheet: string;
  gas_webapp_url: string;
  aktif: boolean;
  last_sync: string;
  total_rows: number;
}

export interface ExternalReferralItem {
  rujukan_id: string;
  db_id: string;
  nama_sistem: string;
  kode_asal: string;
  tanggal: string;
  unit: SchoolUnit;
  pengusul: string;
  nip?: string;
  mapel?: string;
  status_asal?: string;
  tanggapan_manajemen?: string;
  ditinjau_oleh?: string;
  ditinjau_at?: string;
  nama_program: string;
  deskripsi: string;
  tujuan: string;
  sasaran: string;
  waktu_pelaksanaan: string;
  estimasi_biaya: number;
  sumber_dana: SumberDanaType;
  status_sipose: 'BELUM_DIAJUKAN' | 'SUDAH_DIAJUKAN';
  linked_usulan_id?: string;
}

export interface AppSettings {
  nama_sekolah: string;
  nama_yayasan: string;
  tahun_ajaran: string;
  spreadsheet_id: string;
  drive_root_folder_id: string;
  gas_webapp_url: string;
  last_sheets_sync: string;
  email_yayasan_default?: string;
  email_yayasan_cc?: string;
  drive_copy_folder_id?: string;
  auto_email_yayasan?: boolean;
}

export interface DashboardResponse {
  summary: {
    total: number;
    kurikulum?: number;
    kesiswaan?: number;
    kepsek: number;
    yayasan: number;
    setuju: number;
    tolak: number;
    revisi: number;
    nominal: number;
    disetujuiNom: number;
  };
  sumberDana: {
    bos: { pagu: number; terpakai: number; sisa: number };
    kas: { pagu: number; terpakai: number; sisa: number };
  };
  unitSummary: Array<{
    unit: string;
    pagu: number;
    terpakai: number;
    pengajuanCount: number;
  }>;
  recentPengajuan: PengajuanItem[];
  settings: AppSettings;
}

export type ViewKey =
  | 'dashboard'
  | 'riwayat'
  | 'usulan'
  | 'pengajuan'
  | 'review-kurikulum'
  | 'review-kesiswaan'
  | 'review-kepsek'
  | 'review-yayasan'
  | 'rapbs'
  | 'laporan'
  | 'users'
  | 'pengaturan';
