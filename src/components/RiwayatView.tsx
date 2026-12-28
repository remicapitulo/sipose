import { useMemo, useState } from 'react';
import { ArrowUpDown, Download, ExternalLink, Eye, History, Mail, Search } from 'lucide-react';
import {
  downloadProtectedFile,
  formatDisplayDate,
  formatRupiah,
  getGmailThreadUrl,
  getYayasanDuration,
  isPengajuanSelesai,
  parseValidSiposeDate,
} from '../lib/api';
import type { PengajuanItem } from '../types/sipose';
import { Modal } from './Modal';
import { NoteHistoryPanel } from './NoteHistoryPanel';
import { PageBanner } from './PageBanner';
import { StatusTag, SumberDanaTag } from './StatusTag';

interface RiwayatViewProps {
  token: string;
  pengajuanList: PengajuanItem[];
  onNotify: (type: 'success' | 'error', text: string) => void;
}

type SortOption =
  | 'terbaru'
  | 'lama_terlama'
  | 'lama_tercepat'
  | 'pengajuan_terlama';

export function RiwayatView({ token, pengajuanList, onNotify }: RiwayatViewProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('Semua');
  const [sortBy, setSortBy] = useState<SortOption>('terbaru');
  const [detail, setDetail] = useState<PengajuanItem | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = pengajuanList.filter((item) => {
      if (statusFilter === 'Belum Diputuskan') {
        if (isPengajuanSelesai(item)) return false;
      } else if (
        statusFilter !== 'Semua' &&
        !item.status_pengajuan.toLowerCase().includes(statusFilter.toLowerCase())
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.nomor_pengajuan.toLowerCase().includes(q) ||
        item.nama_program.toLowerCase().includes(q) ||
        item.unit.toLowerCase().includes(q)
      );
    });

    if (sortBy === 'terbaru') {
      return list;
    }

    return [...list].sort((a, b) => {
      if (sortBy === 'lama_terlama' || sortBy === 'lama_tercepat') {
        const aOpen = !isPengajuanSelesai(a);
        const bOpen = !isPengajuanSelesai(b);
        if (aOpen !== bOpen) return aOpen ? -1 : 1;

        const aDur = getYayasanDuration(a, { fallbackToPengajuanDate: aOpen });
        const bDur = getYayasanDuration(b, { fallbackToPengajuanDate: bOpen });
        if (!aDur && !bDur) return 0;
        if (!aDur) return 1;
        if (!bDur) return -1;

        if (sortBy === 'lama_terlama') {
          if (bDur.diffDays !== aDur.diffDays) return bDur.diffDays - aDur.diffDays;
          return aDur.startTsMs - bDur.startTsMs;
        }
        if (aDur.diffDays !== bDur.diffDays) return aDur.diffDays - bDur.diffDays;
        return bDur.startTsMs - aDur.startTsMs;
      }

      const aTs = parseValidSiposeDate(a.tanggal_pengajuan)?.tsMs ?? Number.MAX_SAFE_INTEGER;
      const bTs = parseValidSiposeDate(b.tanggal_pengajuan)?.tsMs ?? Number.MAX_SAFE_INTEGER;
      return aTs - bTs;
    });
  }, [pengajuanList, search, statusFilter, sortBy]);

  function toggleLamaSort() {
    setSortBy((prev) => (prev === 'lama_terlama' ? 'lama_tercepat' : 'lama_terlama'));
  }

  function openDetail(item: PengajuanItem) {
    setDetail(item);
  }

  async function handleDownload(storedName: string, namaFile: string) {
    try {
      await downloadProtectedFile(storedName, namaFile, token);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengunduh file.');
    }
  }

  return (
    <div className="space-y-6">
      <PageBanner
        tone="ocean"
        icon={History}
        eyebrow="Jejak Audit & Monitoring Real-Time"
        title="Monitoring & Riwayat Pengajuan"
        description="Lacak jejak status persetujuan, catatan evaluasi, dan berkas lampiran seluruh pengajuan unit sekolah."
        actions={
          <div className="rounded-xl bg-white/15 border border-white/25 backdrop-blur-sm px-4 py-2 text-xs font-semibold text-white font-mono tabular-nums">
            {filtered.length} Pengajuan Ditampilkan
          </div>
        }
      />

      {/* Filter & Sort Bar */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nomor pengajuan, program, atau unit..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm focus:bg-white focus:border-teal-600 focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <ArrowUpDown className="h-4 w-4 text-slate-400 shrink-0" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              aria-label="Urutkan pengajuan"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 focus:bg-white focus:border-teal-600 focus:outline-none"
            >
              <option value="terbaru">Urutkan: Default (Terbaru)</option>
              <option value="lama_terlama">Lama Proses: Terlama (Prioritas)</option>
              <option value="lama_tercepat">Lama Proses: Tercepat</option>
              <option value="pengajuan_terlama">Tanggal Pengajuan: Terlama</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl w-fit max-w-full">
          {[
            'Semua',
            'Belum Diputuskan',
            'Menunggu',
            'Pending',
            'Disetujui',
            'Revisi',
            'Ditolak',
          ].map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                statusFilter === tab
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
                <th className="py-3 px-4">No. Pengajuan</th>
                <th className="py-3 px-4">Unit</th>
                <th className="py-3 px-4">Nama Program</th>
                <th className="py-3 px-4 text-right">Nominal</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={toggleLamaSort}
                    className={`inline-flex items-center gap-1 hover:text-slate-900 transition-colors ${
                      sortBy === 'lama_terlama' || sortBy === 'lama_tercepat'
                        ? 'text-teal-700 font-bold'
                        : ''
                    }`}
                  >
                    <span>Lama Proses</span>
                    <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="py-3 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-500 text-sm">
                    Belum ada riwayat jejak pengajuan dana yang cocok.
                  </td>
                </tr>
              ) : (
                filtered.map((item) => {
                  const duration = getYayasanDuration(item);
                  return (
                    <tr key={item.pengajuan_id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono text-xs font-semibold text-slate-800">
                          {item.nomor_pengajuan}
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5 font-mono tabular-nums">
                          {formatDisplayDate(item.tanggal_pengajuan)}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs font-semibold text-slate-700">{item.unit}</td>
                      <td className="py-3 px-4 font-medium text-slate-900">{item.nama_program}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                        {formatRupiah(item.nominal_pengajuan)}
                      </td>
                      <td className="py-3 px-4">
                        <StatusTag status={item.status_pengajuan} />
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {duration ? (
                          <div title={duration.tooltip}>
                            <div className={`font-mono tabular-nums text-xs font-semibold ${duration.toneClass}`}>
                              {duration.label}
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {duration.sublabel}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">-</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => openDetail(item)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-teal-700 hover:bg-teal-50 whitespace-nowrap"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Detail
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

      {/* Modal Detail Riwayat */}
      <Modal
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        title="Detail Lengkap Pengajuan"
        subtitle={detail ? detail.nomor_pengajuan : undefined}
        maxWidthClass="max-w-3xl"
      >
        {detail && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
              <div>
                <div className="text-xs text-slate-500">Nama Program</div>
                <div className="text-lg font-bold text-slate-900 mt-0.5">{detail.nama_program}</div>
                <div className="text-xs text-slate-500 mt-1">
                  Unit {detail.unit} · Diajukan {formatDisplayDate(detail.tanggal_pengajuan)} · Pos{' '}
                  <span className="font-mono font-semibold">{detail.kode_anggaran}</span>
                </div>
                {(() => {
                  const d = getYayasanDuration(detail);
                  if (!d) return null;
                  return (
                    <div className={`text-xs mt-1 font-medium ${d.toneClass}`}>
                      Lama Proses Yayasan: <span className="font-mono font-semibold">{d.label}</span>{' '}
                      <span className="text-slate-400 font-normal">({d.sublabel})</span>
                    </div>
                  );
                })()}
              </div>
              <div className="flex flex-col items-end gap-2">
                <StatusTag status={detail.status_pengajuan} />
                <SumberDanaTag sumber={detail.sumber_dana} />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div>
                <div className="text-xs text-slate-500">Dana BOS</div>
                <div className="text-sm font-bold text-slate-900 font-mono tabular-nums mt-0.5">
                  {formatRupiah(detail.nominal_riil_bos)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Kas Sekolah</div>
                <div className="text-sm font-bold text-slate-900 font-mono tabular-nums mt-0.5">
                  {formatRupiah(detail.nominal_riil_kas)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Total Diajukan</div>
                <div className="text-sm font-bold text-teal-700 font-mono tabular-nums mt-0.5">
                  {formatRupiah(detail.nominal_pengajuan)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Disetujui Yayasan</div>
                <div className="text-sm font-bold text-emerald-700 font-mono tabular-nums mt-0.5">
                  {detail.nominal_disetujui_yayasan > 0
                    ? formatRupiah(detail.nominal_disetujui_yayasan)
                    : '-'}
                </div>
              </div>
            </div>

            <div>
              <div className="text-xs font-semibold text-slate-700 mb-2">
                Lampiran Berkas ({detail.lampiran.length})
              </div>
              {detail.lampiran.length === 0 ? (
                <div className="text-xs text-slate-500">Tidak ada berkas lampiran.</div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {detail.lampiran.map((f) => (
                    <button
                      key={f.dokumen_id}
                      type="button"
                      onClick={() => handleDownload(f.stored_name, f.nama_file)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-teal-700 hover:bg-teal-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {f.nama_file}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {(detail.email_yayasan_status || (detail.copied_drive_files?.length || 0) > 0) && (
              <div className="rounded-xl border border-blue-200/80 bg-blue-50/50 p-3.5 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-blue-900">
                    <Mail className="h-3.5 w-3.5" />
                    Status Email Yayasan:{' '}
                    {detail.email_yayasan_status === 'TERKIRIM'
                      ? 'Terkirim'
                      : detail.email_yayasan_status === 'GAGAL'
                      ? 'Gagal Kirim'
                      : 'Belum Dikirim'}
                  </span>
                  {detail.email_yayasan_sent_at && (
                    <span className="font-mono text-[11px] text-slate-500">
                      {formatDisplayDate(detail.email_yayasan_sent_at)}
                    </span>
                  )}
                </div>
                {detail.email_yayasan_to && (
                  <div className="text-slate-600">
                    Tujuan: <span className="font-medium text-slate-900">{detail.email_yayasan_to}</span>
                    {detail.email_yayasan_cc ? ` (CC: ${detail.email_yayasan_cc})` : ''}
                  </div>
                )}
                {(detail.gmail_thread_id || detail.email_yayasan_status === 'TERKIRIM') &&
                  (() => {
                    const gmailUrl = getGmailThreadUrl(
                      detail.gmail_thread_id,
                      detail.nomor_pengajuan
                    );
                    return gmailUrl ? (
                      <div className="pt-1">
                        <a
                          href={gmailUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
                        >
                          <ExternalLink className="h-3 w-3" />
                          <span>Buka Percakapan Email di Gmail</span>
                        </a>
                      </div>
                    ) : null;
                  })()}
                {(detail.copied_drive_files?.length || 0) > 0 && (
                  <div className="pt-1 flex flex-wrap gap-1.5">
                    {detail.copied_drive_files!.map((cf) => (
                      <a
                        key={cf.copy_file_id}
                        href={cf.copy_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-white px-2.5 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-50"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span className="truncate max-w-[240px]">{cf.copy_name}</span>
                      </a>
                    ))}
                  </div>
                )}
              </div>
            )}

            <NoteHistoryPanel
              token={token}
              pengajuanId={detail.pengajuan_id}
              catatanTu={detail.catatan_tu}
              catatanKurikulum={detail.catatan_kurikulum}
              catatanKesiswaan={detail.catatan_kesiswaan}
              catatanKepsek={detail.catatan_kepsek}
              catatanYayasan={detail.catatan_yayasan}
              defaultOpen={false}
            />
          </div>
        )}
      </Modal>
    </div>
  );
}
