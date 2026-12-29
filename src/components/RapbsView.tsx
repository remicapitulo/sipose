import { FormEvent, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  apiRequest,
  formatCurrencyInput,
  formatRupiah,
  sanitizeCurrencyDigits,
} from '../lib/api';
import type { RapbsItem, SchoolUnit, UserPublic } from '../types/sipose';
import { Modal } from './Modal';
import { PageBanner } from './PageBanner';
import { SumberDanaTag } from './StatusTag';

interface RapbsViewProps {
  token: string;
  user: UserPublic;
  rapbsList: RapbsItem[];
  onRefresh: () => Promise<void>;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

type PageSizeOption = 10 | 20 | 30 | 40 | 50 | 'ALL';

const PAGE_SIZE_OPTIONS: { value: PageSizeOption; label: string }[] = [
  { value: 10, label: '10 Pos' },
  { value: 20, label: '20 Pos' },
  { value: 30, label: '30 Pos' },
  { value: 40, label: '40 Pos' },
  { value: 50, label: '50 Pos' },
  { value: 'ALL', label: 'Semua' },
];

export function RapbsView({ token, user, rapbsList, onRefresh, onNotify }: RapbsViewProps) {
  const canEdit = user.role === 'TU' || user.role === 'Super Admin' || user.role === 'Kepala Sekolah';
  const [search, setSearch] = useState('');
  const [unitFilter, setUnitFilter] = useState('Semua');
  const [pageSize, setPageSize] = useState<PageSizeOption>(10);
  const [currentPage, setCurrentPage] = useState(1);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<RapbsItem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [recalculating, setRecalculating] = useState(false);

  const [deleting, setDeleting] = useState<RapbsItem | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const [kode, setKode] = useState('');
  const [namaPos, setNamaPos] = useState('');
  const [unit, setUnit] = useState<SchoolUnit>(user.unit === 'YAYASAN' ? 'SMP' : user.unit);
  const [alokasiBos, setAlokasiBos] = useState('0');
  const [alokasiKas, setAlokasiKas] = useState('0');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rapbsList.filter((r) => {
      if (unitFilter !== 'Semua' && r.unit !== unitFilter) return false;
      if (!q) return true;
      return (
        r.kode_anggaran.toLowerCase().includes(q) ||
        r.nama_pos_anggaran.toLowerCase().includes(q) ||
        r.unit.toLowerCase().includes(q)
      );
    });
  }, [rapbsList, search, unitFilter]);

  const totalPages = useMemo(() => {
    if (pageSize === 'ALL') return 1;
    return Math.max(1, Math.ceil(filtered.length / pageSize));
  }, [filtered.length, pageSize]);

  const safePage = Math.min(currentPage, totalPages);

  const paginated = useMemo(() => {
    if (pageSize === 'ALL') return filtered;
    const start = (safePage - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, pageSize, safePage]);

  const startIndex = pageSize === 'ALL' ? 0 : (safePage - 1) * pageSize;

  const totals = useMemo(() => {
    const pagu = filtered.reduce((a, r) => a + (r.total_anggaran || 0), 0);
    const bosAlokasi = filtered.reduce((a, r) => a + (r.alokasi_bos || 0), 0);
    const kasAlokasi = filtered.reduce((a, r) => a + (r.alokasi_kas || 0), 0);
    const terpakaiBos = filtered.reduce((a, r) => a + (r.terpakai_bos || 0), 0);
    const terpakaiKas = filtered.reduce((a, r) => a + (r.terpakai_kas || 0), 0);
    const terpakaiTotal = terpakaiBos + terpakaiKas;
    const sisa = pagu - terpakaiTotal;
    return { pagu, bosAlokasi, kasAlokasi, terpakaiBos, terpakaiKas, terpakaiTotal, sisa };
  }, [filtered]);

  async function handleRecalculate() {
    setRecalculating(true);
    try {
      const res = await apiRequest<{ success: boolean; message: string }>(
        '/api/rapbs/recalculate',
        { method: 'POST', token }
      );
      onNotify('success', res.message);
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghitung ulang saldo RAPBS.');
    } finally {
      setRecalculating(false);
    }
  }

  function openAdd() {
    setEditing(null);
    setKode('');
    setNamaPos('');
    setUnit(user.unit === 'YAYASAN' ? 'SMP' : user.unit);
    setAlokasiBos('0');
    setAlokasiKas('0');
    setModalOpen(true);
  }

  function openEdit(item: RapbsItem) {
    setEditing(item);
    setKode(item.kode_anggaran);
    setNamaPos(item.nama_pos_anggaran);
    setUnit(item.unit);
    setAlokasiBos(String(item.alokasi_bos));
    setAlokasiKas(String(item.alokasi_kas));
    setModalOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const payload = {
        kode_anggaran: kode,
        nama_pos_anggaran: namaPos,
        unit,
        alokasi_bos: Number(alokasiBos) || 0,
        alokasi_kas: Number(alokasiKas) || 0,
      };
      const res = editing
        ? await apiRequest<{ success: boolean; message: string }>(
            `/api/rapbs/${editing.rapbs_id}`,
            { method: 'PUT', token, body: payload }
          )
        : await apiRequest<{ success: boolean; message: string }>('/api/rapbs', {
            method: 'POST',
            token,
            body: payload,
          });
      onNotify('success', res.message);
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan pos RAPBS.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleting) return;
    setDeletingBusy(true);
    try {
      const res = await apiRequest<{ success: boolean; message: string }>(
        `/api/rapbs/${deleting.rapbs_id}`,
        { method: 'DELETE', token }
      );
      onNotify('success', res.message);
      setDeleting(null);
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus pos RAPBS.');
    } finally {
      setDeletingBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageBanner
        tone="rapbs"
        icon={Wallet}
        eyebrow="Master Pagu & Alokasi Dana"
        title="Pagu Anggaran Master RAPBS"
        description="Pemantauan pos mata anggaran, pagu BOS & Kas Sekolah, serta sisa saldo tersedia."
        actions={
          canEdit ? (
            <>
              <button
                type="button"
                onClick={handleRecalculate}
                disabled={recalculating}
                className="inline-flex items-center gap-2 rounded-xl border border-white/25 bg-white/15 backdrop-blur-sm px-3.5 py-2.5 text-sm font-semibold text-white hover:bg-white/25 transition-colors whitespace-nowrap disabled:opacity-60"
              >
                <RefreshCw className={`h-4 w-4 ${recalculating ? 'animate-spin' : ''}`} />
                <span>{recalculating ? 'Menghitung...' : 'Hitung Ulang Saldo'}</span>
              </button>
              <button
                type="button"
                onClick={openAdd}
                className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-teal-800 shadow-sm hover:bg-teal-50 transition-colors whitespace-nowrap"
              >
                <Plus className="h-4 w-4" />
                <span>Tambah Pos RAPBS</span>
              </button>
            </>
          ) : undefined
        }
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-4">
          <div className="text-xs font-medium text-slate-500">Total Pagu ({filtered.length} pos)</div>
          <div className="mt-1.5 text-lg font-bold text-slate-900 font-mono tabular-nums">
            {formatRupiah(totals.pagu)}
          </div>
          <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-500 flex flex-col leading-tight">
            <span>BOS: {formatRupiah(totals.bosAlokasi)}</span>
            <span>Kas: {formatRupiah(totals.kasAlokasi)}</span>
          </div>
        </div>
        <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-4">
          <div className="text-xs font-medium text-slate-500">Terpakai Dana BOS</div>
          <div className="mt-1.5 text-lg font-bold text-rose-600 font-mono tabular-nums">
            {formatRupiah(totals.terpakaiBos)}
          </div>
          <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-500">
            Sisa BOS: {formatRupiah(totals.bosAlokasi - totals.terpakaiBos)}
          </div>
        </div>
        <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-4">
          <div className="text-xs font-medium text-slate-500">Terpakai Kas Sekolah</div>
          <div className="mt-1.5 text-lg font-bold text-amber-700 font-mono tabular-nums">
            {formatRupiah(totals.terpakaiKas)}
          </div>
          <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-500">
            Sisa Kas: {formatRupiah(totals.kasAlokasi - totals.terpakaiKas)}
          </div>
        </div>
        <div
          className={`border rounded-xl p-4 ${
            totals.sisa < 0
              ? 'bg-rose-50/70 border-rose-200'
              : 'bg-emerald-50/70 border-emerald-200'
          }`}
        >
          <div
            className={`text-xs font-medium ${
              totals.sisa < 0 ? 'text-rose-700' : 'text-emerald-700'
            }`}
          >
            Total Sisa Saldo
          </div>
          <div
            className={`mt-1.5 text-lg font-bold font-mono tabular-nums ${
              totals.sisa < 0 ? 'text-rose-700' : 'text-emerald-800'
            }`}
          >
            {formatRupiah(totals.sisa)}
          </div>
          <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-600">
            Terpakai: {formatRupiah(totals.terpakaiTotal)}
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setCurrentPage(1);
            }}
            placeholder="Cari kode atau nama pos anggaran..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm focus:bg-white focus:border-teal-600 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label htmlFor="rapbs-page-size" className="text-xs font-medium text-slate-500 whitespace-nowrap">
              Tampilkan:
            </label>
            <select
              id="rapbs-page-size"
              value={String(pageSize)}
              onChange={(e) => {
                const v = e.target.value;
                setPageSize(v === 'ALL' ? 'ALL' : (Number(v) as PageSizeOption));
                setCurrentPage(1);
              }}
              className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 focus:bg-white focus:border-teal-600 focus:outline-none"
            >
              {PAGE_SIZE_OPTIONS.map((opt) => (
                <option key={String(opt.value)} value={String(opt.value)}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl">
            {['Semua', 'TK', 'SD', 'SMP', 'SMA'].map((u) => (
              <button
                key={u}
                type="button"
                onClick={() => {
                  setUnitFilter(u);
                  setCurrentPage(1);
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                  unitFilter === u
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {u}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[960px]">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] xl:text-xs font-semibold text-slate-500">
                <th className="py-3 pl-4 pr-2">Kode</th>
                <th className="py-3 px-2">Unit</th>
                <th className="py-3 px-2">Mata Pos Anggaran</th>
                <th className="py-3 px-2">Sumber</th>
                <th className="py-3 px-2 text-right">Total Pagu</th>
                <th className="py-3 px-2 text-right">Terpakai BOS</th>
                <th className="py-3 px-2 text-right">Terpakai Kas</th>
                <th className="py-3 px-2 text-right">Sisa Saldo</th>
                {canEdit && <th className="py-3 pl-2 pr-4 text-right">Aksi</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs xl:text-[13px]">
              {paginated.length === 0 ? (
                <tr>
                  <td colSpan={canEdit ? 9 : 8} className="py-12 text-center text-slate-500 text-sm">
                    Tidak ada pos anggaran RAPBS yang cocok.
                  </td>
                </tr>
              ) : (
                paginated.map((r) => {
                  const rawPct =
                    r.total_anggaran > 0
                      ? Math.round((r.anggaran_terpakai / r.total_anggaran) * 100)
                      : r.anggaran_terpakai > 0
                      ? 100
                      : 0;
                  const barPct = Math.min(100, Math.max(0, rawPct));
                  const isOver = r.sisa_anggaran < 0;
                  return (
                    <tr key={r.rapbs_id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 pl-4 pr-2 font-mono text-[11px] xl:text-xs font-semibold text-teal-700 whitespace-nowrap">
                        {r.kode_anggaran}
                      </td>
                      <td className="py-3 px-2 text-[11px] xl:text-xs font-semibold text-slate-700 whitespace-nowrap">
                        {r.unit}
                      </td>
                      <td className="py-3 px-2 min-w-[160px]">
                        <div className="font-medium text-slate-900 leading-snug">
                          {r.nama_pos_anggaran}
                        </div>
                        <div className="mt-1.5 flex items-center gap-2">
                          <div className="h-1.5 w-20 rounded-full bg-slate-100 overflow-hidden shrink-0">
                            <div
                              className={`h-full rounded-full ${
                                rawPct > 85 || isOver ? 'bg-rose-500' : 'bg-emerald-500'
                              }`}
                              style={{ width: `${barPct}%` }}
                            />
                          </div>
                          <span
                            className={`text-[11px] font-mono tabular-nums whitespace-nowrap ${
                              isOver ? 'text-rose-600 font-semibold' : 'text-slate-500'
                            }`}
                          >
                            {rawPct}% terpakai
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-2">
                        <SumberDanaTag sumber={r.sumber_dana} />
                      </td>
                      <td className="py-3 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="font-semibold text-slate-900">
                          {formatRupiah(r.total_anggaran)}
                        </div>
                        {r.sumber_dana === 'BOS + Kas' && (
                          <div className="mt-0.5 flex flex-col text-[10px] leading-tight text-slate-500">
                            <span>BOS: {formatRupiah(r.alokasi_bos)}</span>
                            <span>Kas: {formatRupiah(r.alokasi_kas)}</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-2 text-right font-mono tabular-nums text-rose-600 whitespace-nowrap">
                        {formatRupiah(r.terpakai_bos)}
                      </td>
                      <td className="py-3 px-2 text-right font-mono tabular-nums text-amber-700 whitespace-nowrap">
                        {formatRupiah(r.terpakai_kas)}
                      </td>
                      <td className="py-3 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                        <div
                          className={`font-bold ${
                            isOver ? 'text-rose-600' : 'text-emerald-700'
                          }`}
                        >
                          {formatRupiah(r.sisa_anggaran)}
                        </div>
                        {isOver && (
                          <div className="text-[10px] font-medium text-rose-500">(Over pagu)</div>
                        )}
                      </td>
                      {canEdit && (
                        <td className="py-3 pl-2 pr-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => openEdit(r)}
                              title="Edit Pos RAPBS"
                              aria-label={`Edit ${r.kode_anggaran}`}
                              className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white p-1.5 text-slate-700 hover:bg-slate-50"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleting(r)}
                              title="Hapus Pos RAPBS"
                              aria-label={`Hapus ${r.kode_anggaran}`}
                              className="inline-flex items-center justify-center rounded-lg border border-rose-200 bg-white p-1.5 text-rose-600 hover:bg-rose-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        {filtered.length > 0 && (
          <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-slate-600">
            <div className="font-mono tabular-nums">
              Menampilkan <strong>{startIndex + 1}</strong>–
              <strong>{Math.min(startIndex + paginated.length, filtered.length)}</strong> dari{' '}
              <strong>{filtered.length}</strong> pos anggaran
            </div>

            {pageSize !== 'ALL' && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:pointer-events-none"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Sebelumnya</span>
                </button>

                <span className="px-2.5 font-mono tabular-nums text-slate-700">
                  Hal {safePage} / {totalPages}
                </span>

                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:pointer-events-none"
                >
                  <span>Selanjutnya</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal Tambah / Edit RAPBS */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `Edit Pos RAPBS (${editing.kode_anggaran})` : 'Tambah Pos Anggaran RAPBS'}
        subtitle="Atur batas pagu anggaran Dana BOS dan Kas Sekolah."
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Kode Anggaran
              </label>
              <input
                type="text"
                value={kode}
                onChange={(e) => setKode(e.target.value)}
                required
                placeholder="BOS-REG-04"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Unit Sekolah
              </label>
              <select
                value={unit}
                disabled={Boolean(editing) || user.role !== 'Super Admin'}
                onChange={(e) => setUnit(e.target.value as SchoolUnit)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none disabled:bg-slate-100"
              >
                <option value="TK">TK</option>
                <option value="SD">SD</option>
                <option value="SMP">SMP</option>
                <option value="SMA">SMA</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Nama Mata Pos Anggaran
              </label>
              <input
                type="text"
                value={namaPos}
                onChange={(e) => setNamaPos(e.target.value)}
                required
                placeholder="Contoh: Operasional Praktikum Sains & Lab"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Alokasi Dana BOS (Rp)
              </label>
              <input
                type="text"
                inputMode="numeric"
                value={formatCurrencyInput(alokasiBos)}
                onChange={(e) => setAlokasiBos(sanitizeCurrencyDigits(e.target.value))}
                placeholder="0"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Alokasi Kas Sekolah (Rp)
              </label>
              <input
                type="text"
                inputMode="numeric"
                value={formatCurrencyInput(alokasiKas)}
                onChange={(e) => setAlokasiKas(sanitizeCurrencyDigits(e.target.value))}
                placeholder="0"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-teal-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-600">Total Pagu Pos Anggaran</span>
            <span className="font-mono tabular-nums text-sm font-bold text-slate-900">
              {formatRupiah((Number(alokasiBos) || 0) + (Number(alokasiKas) || 0))}
            </span>
          </div>

          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {submitting ? 'Menyimpan...' : 'Simpan Pos RAPBS'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Konfirmasi Hapus Pos RAPBS */}
      <Modal
        open={Boolean(deleting)}
        onClose={() => !deletingBusy && setDeleting(null)}
        title="Konfirmasi Hapus Pos RAPBS"
        maxWidthClass="max-w-md"
      >
        {deleting && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4">
              <AlertTriangle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="text-xs text-rose-900 leading-relaxed">
                Anda akan menghapus pos anggaran{' '}
                <strong className="font-mono">{deleting.kode_anggaran}</strong> (
                <strong>{deleting.nama_pos_anggaran}</strong> — Unit {deleting.unit}). Pos yang
                masih terhubung dengan pengajuan tidak dapat dihapus.
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingBusy}
                onClick={() => setDeleting(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={deletingBusy}
                onClick={handleConfirmDelete}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                {deletingBusy ? 'Menghapus...' : 'Ya, Hapus Pos'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
