import { useMemo, useState } from 'react';
import { Building2, CheckCheck, Download, ExternalLink, FileSignature, MessageSquareText, RefreshCw, RotateCcw, X } from 'lucide-react';
import {
  apiRequest,
  downloadProtectedFile,
  extractEmailReplies,
  formatCurrencyInput,
  formatDisplayDate,
  formatRupiah,
  getGmailThreadUrl,
  sanitizeCurrencyDigits,
} from '../lib/api';
import type { PengajuanItem } from '../types/sipose';
import { Modal } from './Modal';
import { NoteHistoryPanel } from './NoteHistoryPanel';
import { PageBanner } from './PageBanner';
import { SumberDanaTag } from './StatusTag';

interface ReviewYayasanViewProps {
  token: string;
  pengajuanList: PengajuanItem[];
  onRefresh: () => Promise<void>;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

function getShortKepsekNote(raw: string | undefined | null): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  const cleaned = text
    .replace(/\[[^\]]+\]\s*[^:\n]*:\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned;
}

export function ReviewYayasanView({
  token,
  pengajuanList,
  onRefresh,
  onNotify,
}: ReviewYayasanViewProps) {
  const [selected, setSelected] = useState<PengajuanItem | null>(null);
  const [nominalDisetujui, setNominalDisetujui] = useState('');
  const [catatan, setCatatan] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [syncingReplies, setSyncingReplies] = useState(false);
  const [replyDetailTarget, setReplyDetailTarget] = useState<PengajuanItem | null>(null);

  async function handleSyncEmailReplies() {
    setSyncingReplies(true);
    try {
      const res = await apiRequest<{ success: boolean; message: string }>(
        '/api/pengajuan/sync-email-replies',
        { method: 'POST', token }
      );
      onNotify('success', res.message);
      await onRefresh();
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Gagal memeriksa balasan email Yayasan.'
      );
    } finally {
      setSyncingReplies(false);
    }
  }

  const queue = useMemo(
    () => pengajuanList.filter((p) => p.status_pengajuan === 'Menunggu Review Yayasan'),
    [pengajuanList]
  );

  function openOtorisasi(item: PengajuanItem) {
    setSelected(item);
    setNominalDisetujui(String(item.nominal_pengajuan));
    setCatatan('');
  }

  async function submitDecision(aksi: 'SETUJU' | 'REVISI' | 'TOLAK') {
    if (!selected) return;
    if (!catatan.trim()) {
      onNotify('error', 'Harap isi catatan / klausul keputusan Yayasan.');
      return;
    }
    const nom = Number(nominalDisetujui) || 0;
    if (aksi === 'SETUJU' && nom <= 0) {
      onNotify('error', 'Nominal yang disetujui harus lebih dari Rp 0.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ success: boolean; message: string }>(
        `/api/pengajuan/${selected.pengajuan_id}/review-yayasan`,
        {
          method: 'POST',
          token,
          body: { aksi, nominal_disetujui: nom, catatan },
        }
      );
      onNotify('success', res.message);
      setSelected(null);
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan keputusan Yayasan.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageBanner
        tone="royal"
        icon={Building2}
        eyebrow="Otorisasi Dewan Direksi Yayasan"
        title="Panel Direksi Evaluasi Yayasan"
        description="Otorisasi penetapan anggaran final lintas unit sekolah yang telah disetujui Kepala Sekolah dan dinaikkan oleh Tata Usaha."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSyncEmailReplies}
              disabled={syncingReplies}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 hover:bg-white/25 border border-white/25 backdrop-blur-sm px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap transition-colors disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingReplies ? 'animate-spin' : ''}`} />
              <span>{syncingReplies ? 'Memeriksa...' : 'Cek Balasan Email'}</span>
            </button>
            <div className="rounded-xl bg-white/15 border border-white/25 backdrop-blur-sm px-4 py-2 text-xs font-semibold text-white font-mono tabular-nums">
              {queue.length} Menunggu Otorisasi
            </div>
          </div>
        }
      />

      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
                <th className="py-3 px-4 w-[180px] whitespace-nowrap">No. Pengajuan</th>
                <th className="py-3 px-4">Program Kerja</th>
                <th className="py-3 px-4 w-[160px] text-right whitespace-nowrap">Anggaran</th>
                <th className="py-3 px-4 w-[230px] whitespace-nowrap">Balasan Email</th>
                <th className="py-3 px-4 w-[124px] text-right whitespace-nowrap">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {queue.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-500 text-sm">
                    Semua dokumen dari unit telah selesai diproses Yayasan.
                  </td>
                </tr>
              ) : (
                queue.map((item) => {
                  const replies = extractEmailReplies(item.catatan_yayasan);
                  const latestReply = replies.length > 0 ? replies[replies.length - 1] : null;
                  const kepsekPreview = getShortKepsekNote(item.catatan_kepsek);
                  return (
                    <tr
                      key={item.pengajuan_id}
                      className="hover:bg-slate-50/80 transition-colors align-top"
                    >
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="font-mono text-xs font-semibold text-slate-800">
                          {item.nomor_pengajuan}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500">
                          <span className="font-semibold text-slate-700">{item.unit}</span>
                          <span className="text-slate-300">·</span>
                          <span className="font-mono text-slate-400">
                            {formatDisplayDate(item.tanggal_pengajuan, { includeTime: false })}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-slate-900 leading-snug">
                          {item.nama_program}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                          {item.nama_pos_anggaran || '-'}
                        </div>
                        {kepsekPreview && (
                          <div
                            title={item.catatan_kepsek}
                            className="mt-1 text-[11px] text-slate-500 line-clamp-1"
                          >
                            <span className="font-medium text-slate-600">Kepsek:</span>{' '}
                            {kepsekPreview}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="font-mono tabular-nums font-bold text-teal-700 text-sm">
                          {formatRupiah(item.nominal_pengajuan)}
                        </div>
                        <div className="mt-1.5 flex justify-end">
                          <SumberDanaTag sumber={item.sumber_dana} />
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        {latestReply ? (
                          <button
                            type="button"
                            onClick={() => setReplyDetailTarget(item)}
                            className="w-full text-left rounded-lg border border-indigo-200/80 bg-indigo-50/70 px-2.5 py-1.5 hover:bg-indigo-100/70 transition-colors"
                          >
                            <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700">
                              <MessageSquareText className="h-3 w-3 shrink-0" />
                              <span>{replies.length} balasan masuk</span>
                            </div>
                            <div className="text-[11px] text-slate-700 truncate mt-0.5">
                              {latestReply.body.replace(/\s+/g, ' ')}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500 mt-0.5 truncate">
                              {latestReply.sender.replace(/\s*<[^>]+>/, '')} ·{' '}
                              {formatDisplayDate(latestReply.timestamp, { includeTime: false })}
                            </div>
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400">Belum ada balasan</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openOtorisasi(item)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
                        >
                          <FileSignature className="h-3.5 w-3.5" />
                          Otorisasi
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

      {/* Modal Otorisasi Yayasan */}
      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title="Otorisasi & Penetapan Anggaran Yayasan"
        subtitle={selected ? `${selected.nomor_pengajuan} · Unit ${selected.unit}` : undefined}
      >
        {selected && (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2 text-sm">
              <div className="font-bold text-slate-900">{selected.nama_program}</div>
              <div className="text-xs text-slate-600">
                Pos: <span className="font-mono font-semibold">{selected.kode_anggaran}</span> ·{' '}
                {selected.nama_pos_anggaran}
              </div>
            </div>

            {selected.lampiran.length > 0 && (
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
            )}

            {(selected.copied_drive_files?.length || 0) > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-slate-700">
                  Salinan Lampiran Google Drive ({selected.copied_drive_files!.length})
                </div>
                <div className="flex flex-wrap gap-2">
                  {selected.copied_drive_files!.map((cf) => (
                    <a
                      key={cf.copy_file_id}
                      href={cf.copy_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span className="truncate max-w-[260px]">{cf.copy_name}</span>
                    </a>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Nominal Anggaran Disetujui (Rp)
              </label>
              <input
                type="text"
                inputMode="numeric"
                value={formatCurrencyInput(nominalDisetujui)}
                onChange={(e) => setNominalDisetujui(sanitizeCurrencyDigits(e.target.value))}
                placeholder="0"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-base font-bold font-mono tabular-nums text-teal-700 focus:border-teal-600 focus:outline-none"
              />
              <div className="mt-1 flex items-center justify-between text-xs text-slate-500 font-mono tabular-nums">
                <span>Diajukan: {formatRupiah(selected.nominal_pengajuan)}</span>
                <span>
                  Selisih:{' '}
                  {formatRupiah(selected.nominal_pengajuan - (Number(nominalDisetujui) || 0))}
                </span>
              </div>
            </div>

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
                Catatan / Klausul Keputusan Yayasan
              </label>
              <textarea
                rows={3}
                value={catatan}
                onChange={(e) => setCatatan(e.target.value)}
                placeholder="Tuliskan ketetapan pencairan, catatan revisi, atau alasan penolakan..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div className="pt-3 border-t border-slate-200 grid grid-cols-3 gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitDecision('SETUJU')}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                <CheckCheck className="h-4 w-4" />
                Setujui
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

      {/* Modal Detail Balasan Email Masuk Yayasan */}
      <Modal
        open={Boolean(replyDetailTarget)}
        onClose={() => setReplyDetailTarget(null)}
        title="Riwayat Balasan Email Yayasan"
        subtitle={
          replyDetailTarget
            ? `${replyDetailTarget.nomor_pengajuan} · ${replyDetailTarget.nama_program}`
            : undefined
        }
        maxWidthClass="max-w-lg"
      >
        {replyDetailTarget && (() => {
          const gmailUrl = getGmailThreadUrl(
            replyDetailTarget.gmail_thread_id,
            replyDetailTarget.nomor_pengajuan
          );
          return (
            <div className="space-y-3">
              {gmailUrl && (
                <a
                  href={gmailUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-indigo-200 bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 transition-colors"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Buka Percakapan Email di Gmail</span>
                </a>
              )}
              {extractEmailReplies(replyDetailTarget.catatan_yayasan).map((rep, idx) => (
                <div
                  key={`${rep.timestamp}-${idx}`}
                  className="rounded-xl border border-indigo-200/80 bg-indigo-50/50 p-3.5 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-indigo-900">{rep.sender}</span>
                    <span className="font-mono text-slate-500">
                      {formatDisplayDate(rep.timestamp)}
                    </span>
                  </div>
                  <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                    {rep.body}
                  </p>
                  {gmailUrl && (
                    <div className="pt-1 flex justify-end">
                      <a
                        href={gmailUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 hover:text-indigo-900 hover:underline"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span>Lihat rincian di Gmail</span>
                      </a>
                    </div>
                  )}
                </div>
              ))}
              <div className="pt-2 flex justify-end">
                <button
                  type="button"
                  onClick={() => setReplyDetailTarget(null)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Tutup
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>
    </div>
  );
}
