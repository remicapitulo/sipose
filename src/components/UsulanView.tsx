import { FormEvent, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Database,
  Filter,
  PauseCircle,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  XCircle,
} from 'lucide-react';
import {
  apiRequest,
  formatCurrencyInput,
  formatDisplayDate,
  formatDisplayDateParts,
  formatRupiah,
  sanitizeCurrencyDigits,
} from '../lib/api';
import { getGoogleAccessToken, googleSignIn } from '../lib/googleAuth';
import { readExternalReferralSheet } from '../lib/googleSheets';
import type {
  ConnectedDatabase,
  ExternalReferralItem,
  SchoolUnit,
  SumberDanaType,
  UserPublic,
  UsulanItem,
} from '../types/sipose';
import { Modal } from './Modal';
import { PageBanner } from './PageBanner';
import { StatusTag, SumberDanaTag } from './StatusTag';

interface UsulanViewProps {
  token: string;
  user: UserPublic;
  usulanList: UsulanItem[];
  externalReferrals: ExternalReferralItem[];
  connectedDatabases: ConnectedDatabase[];
  mainSpreadsheetId?: string;
  onNavigateSettings: () => void;
  onRefresh: () => Promise<void>;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

type UsulanTab = 'daftar' | 'rujukan';

const BULAN_FULL = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

function renderPortalStatusBadge(statusRaw: string | undefined) {
  const status = (statusRaw || 'Terkirim').trim();
  const lower = status.toLowerCase();
  if (lower.includes('terima') || lower.includes('setuju')) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
        <CheckCircle2 className="h-3.5 w-3.5" />
        <span>{status}</span>
      </span>
    );
  }
  if (lower.includes('tolak')) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700">
        <XCircle className="h-3.5 w-3.5" />
        <span>{status}</span>
      </span>
    );
  }
  if (lower.includes('pending')) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700">
        <PauseCircle className="h-3.5 w-3.5" />
        <span>{status}</span>
      </span>
    );
  }
  if (lower.includes('proses')) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700">
        <Clock className="h-3.5 w-3.5" />
        <span>{status}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-700">
      <Send className="h-3 w-3" />
      <span>{status}</span>
    </span>
  );
}

type TinjauDecision = 'Proses' | 'Diterima' | 'Ditolak' | 'Pending';

export function UsulanView({
  token,
  user,
  usulanList,
  externalReferrals,
  connectedDatabases,
  mainSpreadsheetId,
  onNavigateSettings,
  onRefresh,
  onNotify,
}: UsulanViewProps) {
  const [activeTab, setActiveTab] = useState<UsulanTab>('daftar');
  const [search, setSearch] = useState('');
  const [filterBulan, setFilterBulan] = useState('ALL');
  const [filterTahun, setFilterTahun] = useState('ALL');
  const [filterStatus, setFilterStatus] = useState('ALL');
  const [modalOpen, setModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [syncingUsulanGuru, setSyncingUsulanGuru] = useState(false);

  // Modal Tinjau Rujukan
  const [tinjauTarget, setTinjauTarget] = useState<ExternalReferralItem | null>(null);
  const [tinjauStatus, setTinjauStatus] = useState<TinjauDecision>('Proses');
  const [tinjauTanggapan, setTinjauTanggapan] = useState('');
  const [savingTinjau, setSavingTinjau] = useState(false);

  const [selectedRujukan, setSelectedRujukan] = useState<ExternalReferralItem | null>(null);
  const [namaProgram, setNamaProgram] = useState('');
  const [sumberDana, setSumberDana] = useState<SumberDanaType>('BOS');
  const [estimasiBiaya, setEstimasiBiaya] = useState('');
  const [nominalBos, setNominalBos] = useState('0');
  const [nominalKas, setNominalKas] = useState('0');
  const [unit, setUnit] = useState<SchoolUnit>(user.unit === 'YAYASAN' ? 'SMP' : user.unit);
  const [penanggungJawab, setPenanggungJawab] = useState('');
  const [latarBelakang, setLatarBelakang] = useState('');
  const [tujuan, setTujuan] = useState('');
  const [sasaran, setSasaran] = useState('');
  const [waktu, setWaktu] = useState('');

  const totalSharing = (Number(nominalBos) || 0) + (Number(nominalKas) || 0);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return usulanList;
    return usulanList.filter(
      (u) =>
        u.nama_program.toLowerCase().includes(q) ||
        u.usulan_id.toLowerCase().includes(q) ||
        u.pengusul_nama.toLowerCase().includes(q)
    );
  }, [usulanList, search]);

  const referralStats = useMemo(() => {
    let diterima = 0;
    let proses = 0;
    let pending = 0;
    let ditolak = 0;
    const yearsSet = new Set<string>();
    const statusesSet = new Set<string>(['Proses', 'Diterima', 'Pending', 'Ditolak']);

    for (const r of externalReferrals) {
      const st = (r.status_asal || 'Terkirim').trim();
      statusesSet.add(st);
      const lower = st.toLowerCase();
      if (lower.includes('terima') || lower.includes('setuju')) diterima += 1;
      else if (lower.includes('pending')) pending += 1;
      else if (lower.includes('proses')) proses += 1;
      else if (lower.includes('tolak')) ditolak += 1;

      const { year } = formatDisplayDateParts(r.tanggal);
      if (year) yearsSet.add(year);
    }

    return {
      diterima,
      proses,
      pending,
      ditolak,
      years: Array.from(yearsSet).sort((a, b) => Number(b) - Number(a)),
      statuses: Array.from(statusesSet),
    };
  }, [externalReferrals]);

  const filteredReferrals = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...externalReferrals]
      .sort((a, b) => formatDisplayDateParts(b.tanggal).tsMs - formatDisplayDateParts(a.tanggal).tsMs)
      .filter((r) => {
        const { year, month } = formatDisplayDateParts(r.tanggal);
        if (filterBulan !== 'ALL' && month !== filterBulan) return false;
        if (filterTahun !== 'ALL' && year !== filterTahun) return false;
        if (filterStatus !== 'ALL') {
          const st = (r.status_asal || 'Terkirim').trim();
          if (st.toLowerCase() !== filterStatus.toLowerCase()) return false;
        }
        if (!q) return true;
        return (
          r.pengusul.toLowerCase().includes(q) ||
          (r.nip || '').toLowerCase().includes(q) ||
          (r.mapel || '').toLowerCase().includes(q) ||
          r.deskripsi.toLowerCase().includes(q) ||
          r.nama_program.toLowerCase().includes(q)
        );
      });
  }, [externalReferrals, search, filterBulan, filterTahun, filterStatus]);

  function openNewModal() {
    setSelectedRujukan(null);
    setNamaProgram('');
    setSumberDana('BOS');
    setEstimasiBiaya('');
    setNominalBos('0');
    setNominalKas('0');
    setUnit(user.unit === 'YAYASAN' ? 'SMP' : user.unit);
    setPenanggungJawab('');
    setLatarBelakang('');
    setTujuan('');
    setSasaran('');
    setWaktu('');
    setModalOpen(true);
  }

  function openFromReferral(ref: ExternalReferralItem) {
    setSelectedRujukan(ref);
    setNamaProgram(ref.nama_program);
    setSumberDana(ref.sumber_dana || 'BOS');
    setEstimasiBiaya(ref.estimasi_biaya > 0 ? String(ref.estimasi_biaya) : '');
    setNominalBos('0');
    setNominalKas('0');
    setUnit(user.unit === 'YAYASAN' ? 'SMP' : user.unit);
    setPenanggungJawab(ref.pengusul);
    setLatarBelakang(ref.deskripsi);
    setTujuan(
      ref.mapel
        ? `Menindaklanjuti aspirasi guru (${ref.mapel})`
        : ref.tujuan || 'Mendukung pelaksanaan kegiatan sekolah'
    );
    setSasaran(ref.mapel ? `Mapel ${ref.mapel}` : ref.sasaran || `Unit ${user.unit}`);
    setWaktu(ref.waktu_pelaksanaan || 'Semester Berjalan');
    setModalOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const finalEstimasi = sumberDana === 'SHARING' ? totalSharing : Number(estimasiBiaya) || 0;
    if (finalEstimasi <= 0) {
      onNotify('error', 'Estimasi biaya harus lebih dari 0.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ success: boolean; message: string }>('/api/usulan', {
        method: 'POST',
        token,
        body: {
          nama_program: namaProgram,
          sumber_dana_usulan: sumberDana,
          estimasi_biaya: sumberDana === 'SHARING' ? totalSharing : Number(estimasiBiaya),
          nominal_bos: Number(nominalBos) || 0,
          nominal_kas: Number(nominalKas) || 0,
          unit,
          penanggung_jawab: penanggungJawab,
          latar_belakang: latarBelakang,
          tujuan,
          sasaran,
          waktu_pelaksanaan: waktu,
          rujukan_id: selectedRujukan?.rujukan_id,
        },
      });
      onNotify('success', res.message);
      setModalOpen(false);
      setSelectedRujukan(null);
      setActiveTab('daftar');
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengirim usulan.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSyncUsulanGuru() {
    setSyncingUsulanGuru(true);
    try {
      const res = await apiRequest<{ success: boolean; message: string }>(
        '/api/rujukan/sync-usulan-guru',
        {
          method: 'POST',
          token,
        }
      );
      onNotify('success', res.message);
      await onRefresh();
    } catch (err) {
      // Fallback to direct Google Sheets API via OAuth if GAS is not set
      const targetSpreadsheetId =
        mainSpreadsheetId ||
        connectedDatabases.find((d) => d.db_id === 'DB-UTAMA')?.spreadsheet_id ||
        '';
      if (!targetSpreadsheetId) {
        onNotify(
          'error',
          err instanceof Error ? err.message : 'Gagal memuat sheet USULAN_GURU.'
        );
        setSyncingUsulanGuru(false);
        return;
      }

      try {
        let accessToken = getGoogleAccessToken();
        if (!accessToken) {
          const signInRes = await googleSignIn();
          accessToken = signInRes.accessToken;
        }
        const rows = await readExternalReferralSheet(
          targetSpreadsheetId,
          'USULAN_GURU',
          accessToken
        );
        const importRes = await apiRequest<{ success: boolean; message: string }>(
          '/api/rujukan/import',
          {
            method: 'POST',
            token,
            body: {
              db_id: 'DB-UTAMA',
              rows,
            },
          }
        );
        onNotify('success', importRes.message);
        await onRefresh();
      } catch (oauthErr) {
        onNotify(
          'error',
          oauthErr instanceof Error
            ? oauthErr.message
            : 'Gagal menarik data sheet USULAN_GURU dari DatabaseSipose.'
        );
      }
    } finally {
      setSyncingUsulanGuru(false);
    }
  }

  function openTinjauModal(ref: ExternalReferralItem) {
    const current = (ref.status_asal || 'Proses').trim();
    const initialStatus: TinjauDecision =
      current === 'Diterima' || current === 'Ditolak' || current === 'Pending' || current === 'Proses'
        ? (current as TinjauDecision)
        : 'Proses';
    setTinjauTarget(ref);
    setTinjauStatus(initialStatus);
    setTinjauTanggapan(ref.tanggapan_manajemen || '');
  }

  async function handleSubmitTinjau(e: FormEvent) {
    e.preventDefault();
    if (!tinjauTarget) return;
    if ((tinjauStatus === 'Ditolak' || tinjauStatus === 'Pending') && !tinjauTanggapan.trim()) {
      onNotify('error', `Mohon isi tanggapan untuk status ${tinjauStatus}.`);
      return;
    }

    setSavingTinjau(true);
    try {
      const res = await apiRequest<{
        success: boolean;
        message: string;
        data: ExternalReferralItem;
      }>(`/api/rujukan/${encodeURIComponent(tinjauTarget.rujukan_id)}/tinjau`, {
        method: 'PUT',
        token,
        body: {
          status: tinjauStatus,
          tanggapan: tinjauTanggapan.trim(),
        },
      });
      const updatedItem = res.data;
      const chosenStatus = tinjauStatus;
      setTinjauTarget(null);
      await onRefresh();
      onNotify('success', res.message);

      if (chosenStatus === 'Diterima') {
        openFromReferral(updatedItem);
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Gagal menyimpan hasil tinjauan.'
      );
    } finally {
      setSavingTinjau(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageBanner
        tone="amber"
        icon={Send}
        eyebrow="Perencanaan & Aspirasi Program"
        title="Usulan Program Internal"
        description="Ajukan rencana program kerja unit, pantau daftar usulan yang masuk, serta tinjau rujukan eksternal sebelum diteruskan ke tahap pengajuan."
        actions={
          <button
            type="button"
            onClick={openNewModal}
            className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-amber-800 shadow-sm hover:bg-amber-50 transition-colors whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>Ajukan Usulan Baru</span>
          </button>
        }
      />

      {/* Tab Switcher */}
      <div className="border-b border-slate-200 flex flex-wrap gap-1">
        <button
          type="button"
          onClick={() => setActiveTab('daftar')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'daftar'
              ? 'border-amber-600 text-amber-700'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <span>Daftar Usulan</span>
          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs font-mono tabular-nums text-slate-700">
            {usulanList.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('rujukan')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'rujukan'
              ? 'border-amber-600 text-amber-700'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Database className="h-4 w-4" />
          <span>Rujukan Eksternal</span>
          <span className="rounded-md bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-xs font-mono tabular-nums text-amber-700">
            {externalReferrals.length}
          </span>
        </button>
      </div>

      {/* TAB 1: DAFTAR USULAN SIPOSE */}
      {activeTab === 'daftar' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari kode usulan, nama program, atau pengusul..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm text-slate-900 focus:bg-white focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div className="text-xs text-slate-500 font-mono tabular-nums">
              Menampilkan {filtered.length} dari {usulanList.length} usulan
            </div>
          </div>

          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
                    <th className="py-3 px-4">ID Usulan</th>
                    <th className="py-3 px-4">Unit</th>
                    <th className="py-3 px-4">Nama Program &amp; PJ</th>
                    <th className="py-3 px-4 text-right">Estimasi Biaya</th>
                    <th className="py-3 px-4">Sumber Dana</th>
                    <th className="py-3 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filtered.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center">
                        <div className="text-slate-500 text-sm mb-3">
                          Belum ada usulan program yang sesuai.
                        </div>
                        <button
                          type="button"
                          onClick={openNewModal}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Buat Usulan Pertama
                        </button>
                      </td>
                    </tr>
                  ) : (
                    filtered.map((item) => (
                      <tr key={item.usulan_id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-700 whitespace-nowrap">
                          {item.usulan_id}
                        </td>
                        <td className="py-3 px-4 text-xs font-semibold text-slate-700">
                          {item.unit}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{item.nama_program}</div>
                          <div className="text-xs text-slate-500 mt-0.5">
                            Pengusul: {item.pengusul_nama} · PJ: {item.penanggung_jawab} · Pelaksanaan:{' '}
                            {formatDisplayDate(item.waktu_pelaksanaan, { includeTime: false })}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                          {formatRupiah(item.estimasi_biaya)}
                        </td>
                        <td className="py-3 px-4">
                          <SumberDanaTag sumber={item.sumber_dana_usulan} />
                        </td>
                        <td className="py-3 px-4">
                          <StatusTag status={item.status_usulan} />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: RUJUKAN EKSTERNAL (PORTAL GURU — SHEET USULAN_GURU) */}
      {activeTab === 'rujukan' && (
        <div className="space-y-4">
          {/* Header Card matching Portal Guru Suara Guru & Aspirasi */}
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  Daftar Usulan &amp; Tanggapan Manajemen (Portal Guru)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Total {externalReferrals.length} usulan tercatat dari sheet{' '}
                  <span className="font-mono font-semibold text-slate-700">USULAN_GURU</span>{' '}
                  (diurutkan dari terbaru ke terlama) — sebagai referensi untuk diajukan secara
                  manual oleh TU.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <span className="inline-flex items-center rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 font-mono tabular-nums">
                  {referralStats.diterima} Diterima
                </span>
                <span className="inline-flex items-center rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-700 font-mono tabular-nums">
                  {referralStats.proses} Proses
                </span>
                {referralStats.pending > 0 && (
                  <span className="inline-flex items-center rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 font-mono tabular-nums">
                    {referralStats.pending} Pending
                  </span>
                )}
                {referralStats.ditolak > 0 && (
                  <span className="inline-flex items-center rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 font-mono tabular-nums">
                    {referralStats.ditolak} Ditolak
                  </span>
                )}
                <button
                  type="button"
                  disabled={syncingUsulanGuru}
                  onClick={handleSyncUsulanGuru}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-60 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncingUsulanGuru ? 'animate-spin' : ''}`} />
                  <span>{syncingUsulanGuru ? 'Memuat...' : 'Muat Ulang USULAN_GURU'}</span>
                </button>
              </div>
            </div>

            {/* Filter Bar matching Portal Guru */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 mr-1">
                  <Filter className="h-3.5 w-3.5 text-amber-500" />
                  <span>Filter:</span>
                </div>

                <select
                  value={filterBulan}
                  onChange={(e) => setFilterBulan(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-teal-600 focus:outline-none"
                >
                  <option value="ALL">Semua Bulan</option>
                  {BULAN_FULL.map((b, i) => (
                    <option key={b} value={String(i + 1)}>
                      {b}
                    </option>
                  ))}
                </select>

                <select
                  value={filterTahun}
                  onChange={(e) => setFilterTahun(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-teal-600 focus:outline-none"
                >
                  <option value="ALL">Semua Tahun</option>
                  {referralStats.years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>

                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-teal-600 focus:outline-none"
                >
                  <option value="ALL">Semua Status</option>
                  {referralStats.statuses.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>

              <div className="relative flex-1 max-w-sm">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari nama guru, mapel, NIP, atau isi usulan..."
                  className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>
            </div>

            {/* Table matching Portal Guru */}
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      <th className="py-3 px-4 w-14">NO</th>
                      <th className="py-3 px-4 w-36">TANGGAL</th>
                      <th className="py-3 px-4 w-56">PENGUSUL</th>
                      <th className="py-3 px-4">ASPIRASI &amp; TANGGAPAN MANAJEMEN</th>
                      <th className="py-3 px-4 w-32">STATUS</th>
                      <th className="py-3 px-4 w-36 text-right">AKSI</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filteredReferrals.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-12 text-center px-4">
                          <div className="text-slate-600 text-sm font-medium mb-1">
                            {externalReferrals.length === 0
                              ? 'Belum ada data dari sheet USULAN_GURU.'
                              : 'Tidak ada data usulan guru yang cocok dengan filter.'}
                          </div>
                          <p className="text-xs text-slate-500 mb-4 max-w-md mx-auto">
                            {externalReferrals.length === 0
                              ? 'Pastikan sheet USULAN_GURU sudah tersedia di DatabaseSipose, lalu klik Muat Ulang USULAN_GURU.'
                              : 'Coba ubah filter bulan, tahun, status, atau kata kunci pencarian.'}
                          </p>
                          <div className="flex items-center justify-center gap-2">
                            <button
                              type="button"
                              disabled={syncingUsulanGuru}
                              onClick={handleSyncUsulanGuru}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                            >
                              <RefreshCw
                                className={`h-3.5 w-3.5 ${syncingUsulanGuru ? 'animate-spin' : ''}`}
                              />
                              <span>Muat Ulang USULAN_GURU</span>
                            </button>
                            {(user.role === 'Super Admin' || user.role === 'Kepala Sekolah') && (
                              <button
                                type="button"
                                onClick={onNavigateSettings}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                <Settings2 className="h-3.5 w-3.5" />
                                <span>Pengaturan Database</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ) : (
                      filteredReferrals.map((ref, idx) => {
                        const dateInfo = formatDisplayDateParts(ref.tanggal);
                        return (
                          <tr
                            key={ref.rujukan_id || `ref-${idx}`}
                            className="hover:bg-slate-50/70 transition-colors align-top"
                          >
                            <td className="py-3.5 px-4 text-xs font-mono font-semibold text-slate-500">
                              {idx + 1}
                            </td>
                            <td className="py-3.5 px-4 whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
                                <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                                <span>{dateInfo.displayDate}</span>
                              </div>
                              {dateInfo.displayTime && (
                                <div className="text-[11px] text-slate-400 font-mono pl-5 mt-0.5">
                                  {dateInfo.displayTime}
                                </div>
                              )}
                            </td>
                            <td className="py-3.5 px-4">
                              <div className="font-bold text-slate-900 text-sm">{ref.pengusul}</div>
                              {ref.mapel && (
                                <div className="text-xs text-slate-500 mt-0.5">{ref.mapel}</div>
                              )}
                              {ref.nip && (
                                <div className="font-mono text-[11px] text-slate-400 mt-0.5">
                                  NIP: {ref.nip}
                                </div>
                              )}
                            </td>
                            <td className="py-3.5 px-4 space-y-2">
                              <div className="text-sm text-slate-800 whitespace-pre-line leading-relaxed">
                                {ref.deskripsi || ref.nama_program}
                              </div>
                              {(ref.tanggapan_manajemen ||
                                ['Proses', 'Diterima', 'Ditolak', 'Pending'].includes(
                                  (ref.status_asal || '').trim()
                                )) && (
                                <div
                                  className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${
                                    (ref.status_asal || '').toLowerCase().includes('tolak')
                                      ? 'border-rose-200 bg-rose-50/70 text-rose-800'
                                      : (ref.status_asal || '').toLowerCase().includes('pending')
                                      ? 'border-indigo-200 bg-indigo-50/70 text-indigo-800'
                                      : (ref.status_asal || '').toLowerCase().includes('terima')
                                      ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
                                      : 'border-amber-200 bg-amber-50/70 text-amber-800'
                                  }`}
                                >
                                  <span className="font-semibold">
                                    {(ref.status_asal || '').toLowerCase().includes('tolak')
                                      ? 'Tanggapan Ditolak: '
                                      : (ref.status_asal || '').toLowerCase().includes('pending')
                                      ? 'Tanggapan Pending: '
                                      : (ref.status_asal || '').toLowerCase().includes('terima')
                                      ? 'Tanggapan Diterima: '
                                      : 'Status Tinjauan: '}
                                  </span>
                                  <span>
                                    {ref.tanggapan_manajemen ||
                                      ((ref.status_asal || '').toLowerCase().includes('proses')
                                        ? 'Dalam tinjauan manajemen'
                                        : (ref.status_asal || '').toLowerCase().includes('terima')
                                        ? 'Usulan diterima dan dilanjutkan ke pengajuan program baru'
                                        : '-')}
                                  </span>
                                  {ref.ditinjau_oleh && (
                                    <span className="block text-[11px] opacity-75 mt-0.5">
                                      Oleh: {ref.ditinjau_oleh}
                                      {ref.ditinjau_at
                                        ? ` · ${formatDisplayDate(ref.ditinjau_at)}`
                                        : ''}
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="py-3.5 px-4 whitespace-nowrap">
                              {renderPortalStatusBadge(ref.status_asal)}
                            </td>
                            <td className="py-3.5 px-4 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => openTinjauModal(ref)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-700 hover:bg-teal-100 transition-colors"
                              >
                                <ClipboardCheck className="h-3.5 w-3.5" />
                                <span>Tinjau</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Tambah Usulan */}
      <Modal
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
          setSelectedRujukan(null);
        }}
        title="Ajukan Usulan Program Baru"
        subtitle="Usulan akan masuk ke kotak masuk Tata Usaha untuk dipetakan ke pos pagu RAPBS."
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {selectedRujukan && (
            <div className="rounded-xl border border-teal-200 bg-teal-50 px-3.5 py-2.5 text-xs text-teal-950">
              Merujuk aspirasi dari <strong>{selectedRujukan.pengusul}</strong>
              {selectedRujukan.mapel ? ` (${selectedRujukan.mapel})` : ''}. Lengkapi estimasi biaya
              dan detail program sebelum mengirim ke TU.
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Nama Program Kerja
              </label>
              <input
                type="text"
                value={namaProgram}
                onChange={(e) => setNamaProgram(e.target.value)}
                required
                placeholder="Contoh: Pengadaan Alat Peraga Olahraga / Modul Praktikum"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            {user.role === 'Super Admin' && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Unit Sekolah
                </label>
                <select
                  value={unit}
                  onChange={(e) => setUnit(e.target.value as SchoolUnit)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
                >
                  <option value="TK">TK</option>
                  <option value="SD">SD</option>
                  <option value="SMP">SMP</option>
                  <option value="SMA">SMA</option>
                </select>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Target Sumber Dana
              </label>
              <select
                value={sumberDana}
                onChange={(e) => setSumberDana(e.target.value as SumberDanaType)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              >
                <option value="BOS">BOS (Bantuan Operasional Sekolah)</option>
                <option value="Kas Sekolah">Kas Internal Sekolah</option>
                <option value="SHARING">Kas + BOS (Sharing Dana)</option>
              </select>
            </div>

            {sumberDana !== 'SHARING' ? (
              <div className={user.role === 'Super Admin' ? 'sm:col-span-2' : ''}>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Estimasi Biaya (Rp)
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={formatCurrencyInput(estimasiBiaya)}
                  onChange={(e) => setEstimasiBiaya(sanitizeCurrencyDigits(e.target.value))}
                  required
                  placeholder="0"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-teal-600 focus:outline-none"
                />
              </div>
            ) : (
              <div className="sm:col-span-2 rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 space-y-3">
                <div className="flex items-center justify-between text-xs font-semibold text-indigo-800">
                  <span>Rincian Sharing Dana</span>
                  <span className="font-mono tabular-nums">
                    Total: {formatRupiah(totalSharing)}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">
                      Nominal dari BOS (Rp)
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={formatCurrencyInput(nominalBos)}
                      onChange={(e) => setNominalBos(sanitizeCurrencyDigits(e.target.value))}
                      placeholder="0"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono tabular-nums focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">
                      Nominal dari Kas (Rp)
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={formatCurrencyInput(nominalKas)}
                      onChange={(e) => setNominalKas(sanitizeCurrencyDigits(e.target.value))}
                      placeholder="0"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono tabular-nums focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Penanggung Jawab Koordinator
              </label>
              <input
                type="text"
                value={penanggungJawab}
                onChange={(e) => setPenanggungJawab(e.target.value)}
                required
                placeholder="Nama / Jabatan PJ"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Waktu Pelaksanaan
              </label>
              <input
                type="text"
                value={waktu}
                onChange={(e) => setWaktu(e.target.value)}
                required
                placeholder="Contoh: Februari Semester Genap"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Tujuan</label>
              <input
                type="text"
                value={tujuan}
                onChange={(e) => setTujuan(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Sasaran</label>
              <input
                type="text"
                value={sasaran}
                onChange={(e) => setSasaran(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Latar Belakang &amp; Rincian Kebutuhan
              </label>
              <textarea
                rows={4}
                value={latarBelakang}
                onChange={(e) => setLatarBelakang(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setModalOpen(false);
                setSelectedRujukan(null);
              }}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
            >
              <Send className="h-4 w-4" />
              <span>{submitting ? 'Mengirim...' : 'Kirim ke Unit TU'}</span>
            </button>
          </div>
        </form>
      </Modal>
      {/* Modal Tinjau Usulan Guru */}
      <Modal
        open={Boolean(tinjauTarget)}
        onClose={() => setTinjauTarget(null)}
        title="Tinjau Aspirasi & Usulan Guru"
        subtitle="Tentukan hasil tinjauan manajemen. Jika diterima, pengajuan program baru akan langsung terbuka."
        maxWidthClass="max-w-xl"
      >
        {tinjauTarget && (
          <form onSubmit={handleSubmitTinjau} className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                <span className="font-semibold text-slate-800">
                  {tinjauTarget.pengusul}
                  {tinjauTarget.mapel ? ` · ${tinjauTarget.mapel}` : ''}
                </span>
                <span className="font-mono">
                  {formatDisplayDate(tinjauTarget.tanggal)}
                </span>
              </div>
              <div className="text-sm text-slate-800 whitespace-pre-line leading-relaxed">
                {tinjauTarget.deskripsi || tinjauTarget.nama_program}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-2">
                Keputusan Tinjauan Manajemen
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {[
                  {
                    value: 'Proses' as TinjauDecision,
                    label: 'Proses',
                    desc: 'Dalam tinjauan manajemen',
                    activeClass: 'border-amber-400 bg-amber-50 text-amber-900',
                  },
                  {
                    value: 'Diterima' as TinjauDecision,
                    label: 'Diterima',
                    desc: 'Lanjut ke Ajukan Usulan Program Baru',
                    activeClass: 'border-emerald-400 bg-emerald-50 text-emerald-900',
                  },
                  {
                    value: 'Pending' as TinjauDecision,
                    label: 'Pending',
                    desc: 'Tahan sementara & beri tanggapan pending',
                    activeClass: 'border-indigo-400 bg-indigo-50 text-indigo-900',
                  },
                  {
                    value: 'Ditolak' as TinjauDecision,
                    label: 'Ditolak',
                    desc: 'Tolak usulan & beri tanggapan penolakan',
                    activeClass: 'border-rose-400 bg-rose-50 text-rose-900',
                  },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      const prevTrim = tinjauTanggapan.trim();
                      if (
                        prevTrim === 'Dalam tinjauan manajemen' ||
                        prevTrim === 'Usulan diterima dan dilanjutkan ke pengajuan program baru'
                      ) {
                        setTinjauTanggapan('');
                      }
                      setTinjauStatus(opt.value);
                    }}
                    className={`text-left rounded-xl border p-3 transition-colors ${
                      tinjauStatus === opt.value
                        ? opt.activeClass
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-sm font-bold">{opt.label}</div>
                    <div className="text-[11px] opacity-80 mt-0.5">{opt.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                {tinjauStatus === 'Ditolak'
                  ? 'Tanggapan Ditolak (Wajib)'
                  : tinjauStatus === 'Pending'
                  ? 'Tanggapan Pending (Wajib)'
                  : tinjauStatus === 'Diterima'
                  ? 'Tanggapan Diterima (Opsional)'
                  : 'Tanggapan Proses (Opsional)'}
              </label>
              <textarea
                rows={3}
                value={tinjauTanggapan}
                onChange={(e) => setTinjauTanggapan(e.target.value)}
                required={tinjauStatus === 'Ditolak' || tinjauStatus === 'Pending'}
                placeholder={
                  tinjauStatus === 'Ditolak'
                    ? 'Tuliskan alasan mengapa usulan ditolak...'
                    : tinjauStatus === 'Pending'
                    ? 'Tuliskan alasan mengapa usulan dipending...'
                    : tinjauStatus === 'Diterima'
                    ? 'Opsional (default: Usulan diterima dan dilanjutkan ke pengajuan program baru)'
                    : 'Opsional (default: Dalam tinjauan manajemen)'
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setTinjauTarget(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={savingTinjau}
                className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 ${
                  tinjauStatus === 'Diterima'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : tinjauStatus === 'Ditolak'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : tinjauStatus === 'Pending'
                    ? 'bg-indigo-600 hover:bg-indigo-700'
                    : 'bg-teal-700 hover:bg-teal-800'
                }`}
              >
                <ClipboardCheck className="h-4 w-4" />
                <span>
                  {savingTinjau
                    ? 'Menyimpan...'
                    : tinjauStatus === 'Diterima'
                    ? 'Terima & Ajukan Program Baru'
                    : `Simpan Status ${tinjauStatus}`}
                </span>
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
