import { useMemo, useState } from 'react';
import { Check, Clock, Download, Gavel, RotateCcw, UserCheck, X } from 'lucide-react';
import { apiRequest, downloadProtectedFile, formatDisplayDate, formatRupiah } from '../lib/api';
import type { PengajuanItem } from '../types/sipose';
import { Modal } from './Modal';
import { NoteHistoryPanel } from './NoteHistoryPanel';
import { PageBanner } from './PageBanner';
import { SumberDanaTag } from './StatusTag';

interface ReviewKepsekViewProps {
  token: string;
  pengajuanList: PengajuanItem[];
  onRefresh: () => Promise<void>;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

export function ReviewKepsekView({
  token,
  pengajuanList,
  onRefresh,
  onNotify,
}: ReviewKepsekViewProps) {
  const [selected, setSelected] = useState<PengajuanItem | null>(null);
  const [catatan, setCatatan] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const queue = useMemo(
    () =>
      pengajuanList.filter(
        (p) => p.status_pengajuan === 'Menunggu Review Kepala Sekolah'
      ),
    [pengajuanList]
  );

  async function submitDecision(aksi: 'SETUJU' | 'PENDING' | 'REVISI' | 'TOLAK') {
    if (!selected) return;
    if (!catatan.trim()) {
      onNotify('error', 'Harap isi catatan rekomendasi Kepala Sekolah terlebih dahulu.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ success: boolean; message: string }>(
        `/api/pengajuan/${selected.pengajuan_id}/review-kepsek`,
        {
          method: 'POST',
          token,
          body: { aksi, catatan },
        }
      );
      onNotify('success', res.message);
      setSelected(null);
      setCatatan('');
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan keputusan.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageBanner
        tone="indigo"
        icon={UserCheck}
        eyebrow="Otoritas Pimpinan Unit Sekolah"
        title="Validasi Otoritas Kepala Sekolah"
        description="Tinjau pengajuan resmi dari Tata Usaha. Semua keputusan (Setuju, Pending, Revisi, atau Tolak) akan dikembalikan ke Tata Usaha terlebih dahulu sebelum diteruskan ke Yayasan."
        actions={
          <div className="rounded-xl bg-white/15 border border-white/25 backdrop-blur-sm px-4 py-2 text-xs font-semibold text-white font-mono tabular-nums">
            {queue.length} Menunggu Validasi
          </div>
        }
      />

      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
                <th className="py-3 px-4">No. Pengajuan</th>
                <th className="py-3 px-4">Unit</th>
                <th className="py-3 px-4">Nama Program</th>
                <th className="py-3 px-4">Pos RAPBS</th>
                <th className="py-3 px-4 text-right">Nominal</th>
                <th className="py-3 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {queue.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500 text-sm">
                    Tidak ada dokumen yang menanti review Kepala Sekolah saat ini.
                  </td>
                </tr>
              ) : (
                queue.map((item) => (
                  <tr key={item.pengajuan_id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-mono text-xs font-semibold text-slate-800">
                        {item.nomor_pengajuan}
                      </div>
                      <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                        {formatDisplayDate(item.tanggal_pengajuan)}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs font-semibold text-slate-700">{item.unit}</td>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900">{item.nama_program}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        TU: {item.dibuat_oleh_tu} · Pengusul: {item.pengusul_nama}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      <span className="font-mono font-semibold">{item.kode_anggaran}</span> ·{' '}
                      {item.nama_pos_anggaran}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                      {formatRupiah(item.nominal_pengajuan)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setSelected(item);
                          setCatatan('');
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 whitespace-nowrap"
                      >
                        <Gavel className="h-3.5 w-3.5" />
                        Tinjau
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal Keputusan Kepsek */}
      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title="Lembar Keputusan Kepala Sekolah"
        subtitle={selected ? `${selected.nomor_pengajuan} · Unit ${selected.unit}` : undefined}
      >
        {selected && (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5 text-sm">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-xs text-slate-500">Nama Program</div>
                  <div className="font-bold text-slate-900">{selected.nama_program}</div>
                </div>
                <SumberDanaTag sumber={selected.sumber_dana} />
              </div>
              <div className="grid grid-cols-3 gap-3 pt-2 border-t border-slate-200 text-xs">
                <div>
                  <div className="text-slate-500">Dana BOS</div>
                  <div className="font-mono tabular-nums font-semibold text-slate-900">
                    {formatRupiah(selected.nominal_riil_bos)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Kas Sekolah</div>
                  <div className="font-mono tabular-nums font-semibold text-slate-900">
                    {formatRupiah(selected.nominal_riil_kas)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Total Pengajuan</div>
                  <div className="font-mono tabular-nums font-bold text-teal-700">
                    {formatRupiah(selected.nominal_pengajuan)}
                  </div>
                </div>
              </div>
            </div>

            {selected.lampiran.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-slate-700 mb-1.5">
                  Lampiran Dokumen ({selected.lampiran.length})
                </div>
                <div className="flex flex-wrap gap-2">
                  {selected.lampiran.map((f) => (
                    <button
                      key={f.dokumen_id}
                      type="button"
                      onClick={() => downloadProtectedFile(f.stored_name, f.nama_file, token)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-teal-700 hover:bg-teal-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {f.nama_file}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <NoteHistoryPanel
              token={token}
              pengajuanId={selected.pengajuan_id}
              catatanTu={selected.catatan_tu}
              catatanKurikulum={selected.catatan_kurikulum}
              catatanKesiswaan={selected.catatan_kesiswaan}
              catatanKepsek={selected.catatan_kepsek}
              catatanYayasan={selected.catatan_yayasan}
            />

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Catatan / Rekomendasi Kepala Sekolah
              </label>
              <textarea
                rows={3}
                value={catatan}
                onChange={(e) => setCatatan(e.target.value)}
                placeholder="Tulis catatan persetujuan, alasan pending/revisi, atau alasan penolakan..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
              <p className="text-[11px] text-slate-500 mt-1.5">
                Seluruh hasil review akan dikirim kembali ke bagian Tata Usaha agar historinya
                tercatat sebelum TU meneruskan pengajuan yang disetujui ke Yayasan.
              </p>
            </div>

            <div className="pt-3 border-t border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitDecision('SETUJU')}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                <Check className="h-4 w-4" />
                Setuju
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitDecision('PENDING')}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-teal-700 px-3 py-2.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
              >
                <Clock className="h-4 w-4" />
                Pending
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitDecision('REVISI')}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3 py-2.5 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-60"
              >
                <RotateCcw className="h-4 w-4" />
                Revisi
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitDecision('TOLAK')}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-3 py-2.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                <X className="h-4 w-4" />
                Tolak
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
