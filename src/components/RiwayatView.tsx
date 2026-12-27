import { useMemo, useState } from 'react';
import { Download, ExternalLink, Eye, History, Mail, Search } from 'lucide-react';
import { downloadProtectedFile, formatDisplayDate, formatRupiah } from '../lib/api';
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

export function RiwayatView({ token, pengajuanList, onNotify }: RiwayatViewProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('Semua');
  const [detail, setDetail] = useState<PengajuanItem | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return pengajuanList.filter((item) => {
      if (statusFilter !== 'Semua' && !item.status_pengajuan.toLowerCase().includes(statusFilter.toLowerCase())) {
        return false;
      }
      if (!q) return true;
      return (
        item.nomor_pengajuan.toLowerCase().includes(q) ||
        item.nama_program.toLowerCase().includes(q) ||
        item.unit.toLowerCase().includes(q)
      );
    });
  }, [pengajuanList, search, statusFilter]);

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

      {/* Filter Bar */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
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

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl">
          {['Semua', 'Menunggu', 'Pending', 'Disetujui', 'Revisi', 'Ditolak'].map((tab) => (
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
                <th className="py-3 px-4">Catatan Evaluasi</th>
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
                  const notes: string[] = [];
                  if (item.catatan_kepsek) notes.push(`Kepsek: ${item.catatan_kepsek}`);
                  if (item.catatan_yayasan) notes.push(`Yayasan: ${item.catatan_yayasan}`);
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
                      <td className="py-3 px-4 text-xs text-slate-600 max-w-xs truncate">
                        {notes.length > 0 ? notes.join(' · ') : '-'}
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
