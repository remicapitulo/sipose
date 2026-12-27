export interface SiposeSheetSchema {
  name: string;
  description: string;
  headers: string[];
}

export const SIPOSE_SHEET_SCHEMAS: SiposeSheetSchema[] = [
  {
    name: 'MASTER_USER',
    description: 'Data akun pengguna, role, unit, dan status aktif',
    headers: [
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
  },
  {
    name: 'MASTER_UNIT',
    description: 'Daftar unit jenjang pendidikan',
    headers: ['unit_id', 'nama_unit', 'jenjang', 'status_aktif'],
  },
  {
    name: 'MASTER_SUMBER_DANA',
    description: 'Referensi jenis sumber pendanaan',
    headers: ['sumber_dana_id', 'nama_sumber_dana', 'kategori', 'status_aktif'],
  },
  {
    name: 'MASTER_RAPBS',
    description: 'Pagu anggaran dan realisasi BOS / Kas per unit',
    headers: [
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
  },
  {
    name: 'SUMBER_DANA',
    description: 'Ringkasan pagu dan serapan dana BOS & Kas Sekolah',
    headers: ['sumber_dana_id', 'tahun', 'jenis_dana', 'pagu', 'terpakai', 'sisa'],
  },
  {
    name: 'USULAN_PROGRAM',
    description: 'Daftar usulan program kerja dari unit',
    headers: [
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
  },
  {
    name: 'PENGAJUAN',
    description: 'Transaksi pengajuan resmi Tata Usaha hingga Yayasan',
    headers: [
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
  },
  {
    name: 'PENGAJUAN_DOKUMEN',
    description: 'Indeks berkas lampiran proposal & RAB',
    headers: [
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
  },
  {
    name: 'APPROVAL_LOG',
    description: 'Riwayat keputusan berjenjang Kepsek & Yayasan',
    headers: [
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
  },
  {
    name: 'NOTIFIKASI',
    description: 'Log notifikasi status sistem',
    headers: ['notif_id', 'user_id', 'judul', 'pesan', 'link_tujuan', 'status_baca', 'created_at'],
  },
  {
    name: 'AUDIT_LOG',
    description: 'Jejak aktivitas pengguna aplikasi',
    headers: ['audit_id', 'user_id', 'nama_user', 'role', 'aktivitas', 'detail', 'timestamp'],
  },
  {
    name: 'SETTING_APP',
    description: 'Konfigurasi identitas sekolah dan database',
    headers: ['key', 'value', 'keterangan'],
  },
  {
    name: 'LAPORAN_REKAP',
    description: 'Rekapitulasi realisasi anggaran per unit',
    headers: [
      'rekap_id',
      'bulan',
      'tahun',
      'unit',
      'total_program',
      'total_pengajuan',
      'total_disetujui',
      'updated_at',
    ],
  },
];

export interface SpreadsheetMetadata {
  spreadsheetId: string;
  title: string;
  spreadsheetUrl: string;
  sheets: Array<{ sheetId: number; title: string; rowCount: number }>;
}

function validateSpreadsheetId(id: string): string {
  const clean = id.trim();
  if (!/^[a-zA-Z0-9-_]{15,120}$/.test(clean)) {
    throw new Error('ID Google Spreadsheet tidak valid.');
  }
  return clean;
}

export async function fetchSpreadsheetMetadata(
  spreadsheetId: string,
  accessToken: string
): Promise<SpreadsheetMetadata> {
  const cleanId = validateSpreadsheetId(spreadsheetId);
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets.properties(sheetId,title,gridProperties.rowCount)`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json?.error?.message || 'Gagal mengakses Google Spreadsheet.');
  }
  return {
    spreadsheetId: json.spreadsheetId,
    title: json.properties?.title || 'DatabaseSipose',
    spreadsheetUrl: json.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${cleanId}`,
    sheets: (json.sheets || []).map(
      (s: { properties?: { sheetId?: number; title?: string; gridProperties?: { rowCount?: number } } }) => ({
        sheetId: s.properties?.sheetId ?? 0,
        title: s.properties?.title ?? '',
        rowCount: s.properties?.gridProperties?.rowCount ?? 0,
      })
    ),
  };
}

export async function readSheetRows(
  spreadsheetId: string,
  sheetName: string,
  accessToken: string
): Promise<string[][]> {
  const cleanId = validateSpreadsheetId(spreadsheetId);
  const range = encodeURIComponent(`${sheetName}!A1:AE5000`);
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}/values/${range}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json?.error?.message || `Gagal membaca sheet ${sheetName}`);
  }
  const values = (json.values || []) as string[][];
  // Return data rows without header row
  return values.length > 1 ? values.slice(1) : [];
}

export async function createMissingSheets(
  spreadsheetId: string,
  missingSchemas: SiposeSheetSchema[],
  accessToken: string
): Promise<void> {
  if (missingSchemas.length === 0) return;
  const cleanId = validateSpreadsheetId(spreadsheetId);

  // 1. Add missing tabs via batchUpdate
  const batchRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requests: missingSchemas.map((s) => ({
          addSheet: {
            properties: { title: s.name },
          },
        })),
      }),
    }
  );
  const batchJson = await batchRes.json();
  if (!batchRes.ok) {
    throw new Error(batchJson?.error?.message || 'Gagal membuat tab sheet baru.');
  }

  // 2. Write header rows for each newly created sheet
  const data = missingSchemas.map((s) => ({
    range: `${s.name}!A1`,
    values: [s.headers],
  }));

  const updateRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}/values:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data,
      }),
    }
  );
  const updateJson = await updateRes.json();
  if (!updateRes.ok) {
    throw new Error(updateJson?.error?.message || 'Gagal mengisi header sheet baru.');
  }
}

export async function pushAllSheetsData(
  spreadsheetId: string,
  payload: Record<string, Array<Array<string | number>>>,
  existingSheetNames: string[],
  accessToken: string
): Promise<string[]> {
  const cleanId = validateSpreadsheetId(spreadsheetId);
  const existingSet = new Set(existingSheetNames);

  const missingSchemas = SIPOSE_SHEET_SCHEMAS.filter((s) => !existingSet.has(s.name));
  if (missingSchemas.length > 0) {
    await createMissingSheets(cleanId, missingSchemas, accessToken);
  }

  const clearRanges: string[] = [];
  const valueUpdates: Array<{ range: string; values: Array<Array<string | number>> }> = [];

  for (const schema of SIPOSE_SHEET_SCHEMAS) {
    const rows = payload[schema.name] || [];
    clearRanges.push(`${schema.name}!A2:AE5000`);
    valueUpdates.push({
      range: `${schema.name}!A1`,
      values: [schema.headers, ...rows],
    });
  }

  // Clear old data rows first
  const clearRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}/values:batchClear`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ranges: clearRanges }),
    }
  );
  if (!clearRes.ok) {
    const errJson = await clearRes.json().catch(() => ({}));
    throw new Error(errJson?.error?.message || 'Gagal membersihkan data lama di Google Sheets.');
  }

  // Write headers + fresh rows
  const writeRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}/values:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: valueUpdates,
      }),
    }
  );
  if (!writeRes.ok) {
    const errJson = await writeRes.json().catch(() => ({}));
    throw new Error(errJson?.error?.message || 'Gagal menulis data ke Google Sheets.');
  }

  return SIPOSE_SHEET_SCHEMAS.map((s) => s.name);
}

export interface ParsedReferralRow {
  kode_asal: string;
  tanggal: string;
  unit: string;
  pengusul: string;
  nip?: string;
  mapel?: string;
  status_asal?: string;
  tanggapan_manajemen?: string;
  nama_program: string;
  deskripsi: string;
  tujuan: string;
  sasaran: string;
  waktu_pelaksanaan: string;
  estimasi_biaya: number;
  sumber_dana: string;
}

export async function readExternalReferralSheet(
  spreadsheetId: string,
  sheetName: string,
  accessToken: string
): Promise<ParsedReferralRow[]> {
  const cleanId = validateSpreadsheetId(spreadsheetId);
  const range = encodeURIComponent(`${sheetName}!A1:Z2000`);
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}/values/${range}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json?.error?.message || `Gagal membaca sheet ${sheetName}`);
  }

  const values = (json.values || []) as string[][];
  if (values.length <= 1) return [];

  const headers = values[0].map((h) => String(h || '').trim().toLowerCase());
  const findCol = (candidates: string[], fallbackIdx: number): number => {
    for (const c of candidates) {
      const idx = headers.findIndex((h) => h === c || h.includes(c));
      if (idx !== -1) return idx;
    }
    return fallbackIdx;
  };

  // Detect USULAN_GURU format: Nama, NIP, Mapel, Tanggal_Usulan, Isi_Usulan, Status, [Tanggapan]
  const isUsulanGuru =
    headers.includes('isi_usulan') ||
    (headers.includes('nama') && headers.includes('mapel') && headers.includes('tanggal_usulan'));

  if (isUsulanGuru) {
    const idxNama = findCol(['nama', 'pengusul'], 0);
    const idxNip = findCol(['nip', 'nik'], 1);
    const idxMapel = findCol(['mapel', 'mata_pelajaran', 'bidang'], 2);
    const idxTanggal = findCol(['tanggal_usulan', 'tanggal', 'created'], 3);
    const idxIsi = findCol(['isi_usulan', 'isi', 'usulan', 'aspirasi'], 4);
    const idxStatus = findCol(['status'], 5);
    const idxTanggapan = findCol(['tanggapan', 'tanggapan_manajemen'], 6);

    return values
      .slice(1)
      .map((row, i) => {
        const nama = String(row[idxNama] || '').trim();
        const nip = String(row[idxNip] || '').trim();
        const mapel = String(row[idxMapel] || '').trim();
        const tanggal = String(row[idxTanggal] || '').trim();
        const isi = String(row[idxIsi] || '').trim();
        const statusAsal = String(row[idxStatus] || 'Terkirim').trim();
        const tanggapan = String(row[idxTanggapan] || '').trim();
        const firstLine = isi.split(/\r?\n/)[0]?.trim() || '';
        const namaProgram =
          firstLine.length > 90 ? `${firstLine.slice(0, 87)}...` : firstLine;

        return {
          kode_asal: `UG-${String(i + 1).padStart(3, '0')}`,
          tanggal,
          unit: 'SMP',
          pengusul: nama || 'Guru',
          nip,
          mapel,
          status_asal: statusAsal || 'Terkirim',
          tanggapan_manajemen: tanggapan,
          nama_program: namaProgram,
          deskripsi: isi,
          tujuan: mapel ? `Aspirasi / Kebutuhan ${mapel}` : 'Aspirasi Guru',
          sasaran: mapel || 'Unit Sekolah',
          waktu_pelaksanaan: 'Semester Berjalan',
          estimasi_biaya: 0,
          sumber_dana: 'BOS',
        };
      })
      .filter((r) => r.deskripsi.length > 0 || r.nama_program.length > 0);
  }

  const idxKode = findCol(['kode', 'usulan_id', 'id_usulan', 'id'], 0);
  const idxTanggal = findCol(['tanggal', 'created', 'waktu_input'], 1);
  const idxUnit = findCol(['unit', 'jenjang'], 2);
  const idxPengusul = findCol(['pengusul', 'nama_guru', 'guru', 'nama'], 3);
  const idxProgram = findCol(['nama_program', 'program', 'judul', 'kegiatan', 'usulan'], 4);
  const idxDeskripsi = findCol(['latar_belakang', 'deskripsi', 'keterangan', 'uraian'], 5);
  const idxTujuan = findCol(['tujuan'], 6);
  const idxSasaran = findCol(['sasaran', 'target'], 7);
  const idxWaktu = findCol(['waktu_pelaksanaan', 'pelaksanaan', 'jadwal'], 8);
  const idxBiaya = findCol(['estimasi_biaya', 'estimasi', 'nominal', 'biaya', 'anggaran'], 9);
  const idxDana = findCol(['sumber_dana', 'dana'], 10);

  return values
    .slice(1)
    .map((row, i) => {
      const rawBiaya = String(row[idxBiaya] || '0').replace(/[^0-9.,-]/g, '').replace(',', '.');
      return {
        kode_asal: String(row[idxKode] || `EXT-${i + 1}`).trim(),
        tanggal: String(row[idxTanggal] || '').trim(),
        unit: String(row[idxUnit] || 'SMP').trim(),
        pengusul: String(row[idxPengusul] || 'Guru Unit').trim(),
        nama_program: String(row[idxProgram] || '').trim(),
        deskripsi: String(row[idxDeskripsi] || '').trim(),
        tujuan: String(row[idxTujuan] || '').trim(),
        sasaran: String(row[idxSasaran] || '').trim(),
        waktu_pelaksanaan: String(row[idxWaktu] || '').trim(),
        estimasi_biaya: parseFloat(rawBiaya) || 0,
        sumber_dana: String(row[idxDana] || 'BOS').trim(),
      };
    })
    .filter((r) => r.nama_program.length > 0);
}

export async function syncAllSiposeToSpreadsheet(
  appToken: string,
  spreadsheetId: string,
  accessToken: string
): Promise<string[]> {
  const { apiRequest } = await import('./api');
  const meta = await fetchSpreadsheetMetadata(spreadsheetId, accessToken);
  const existingTitles = meta.sheets.map((s) => s.title);

  const exportRes = await apiRequest<{
    success: boolean;
    data: Record<string, Array<Array<string | number>>>;
  }>('/api/sheets/export-payload', { token: appToken });

  const syncedTabs = await pushAllSheetsData(
    spreadsheetId,
    exportRes.data,
    existingTitles,
    accessToken
  );
  await apiRequest('/api/sheets/mark-synced', { method: 'POST', token: appToken });
  return syncedTabs;
}


