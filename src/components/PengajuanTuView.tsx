import { ChangeEvent, FormEvent, useMemo, useState } from 'react';
import {
  Archive,
  ArrowUpRight,
  CheckCircle2,
  Download,
  ExternalLink,
  FileUp,
  Inbox,
  Link2,
  Mail,
  MessageSquareText,
  Paperclip,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Settings2,
  Trash2,
} from 'lucide-react';
import {
  apiRequest,
  downloadProtectedFile,
  extractEmailReplies,
  formatCurrencyInput,
  formatDisplayDate,
  formatFileSize,
  formatRupiah,
  getGmailThreadUrl,
  readFileAsBase64,
  sanitizeCurrencyDigits,
} from '../lib/api';
import type {
  AppSettings,
  ExternalReferralItem,
  LampiranFile,
  PengajuanItem,
  RapbsItem,
  SumberDanaType,
  UserPublic,
  UsulanItem,
} from '../types/sipose';
import { Modal } from './Modal';
import { NoteHistoryPanel } from './NoteHistoryPanel';
import { PageBanner } from './PageBanner';
import { StatusTag } from './StatusTag';

interface PengajuanTuViewProps {
  token: string;
  user: UserPublic;
  usulanList: UsulanItem[];
  pengajuanList: PengajuanItem[];
  rapbsList: RapbsItem[];
  externalReferrals?: ExternalReferralItem[];
  settings?: AppSettings | null;
  onRefresh: () => Promise<void>;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

interface InboxTarget {
  mode: 'new' | 'revisi';
  usulanId: string;
  pengajuanId?: string;
  nomorPengajuan?: string;
  namaProgram: string;
  unit: string;
  pengusul: string;
  sumberDefault: SumberDanaType;
  bosDefault: number;
  kasDefault: number;
  rapbsDefault: string;
  catatanDefault: string;
  catatanKurikulum?: string;
  catatanKesiswaan?: string;
  catatanKepsek?: string;
  catatanYayasan?: string;
  alasanRevisi?: string;
  existingLampiran?: LampiranFile[];
  defaultTujuan?: 'KEPALA SEKOLAH' | 'KURIKULUM' | 'KESISWAAN';
}

type TujuanReviewOption = 'KEPALA SEKOLAH' | 'KURIKULUM' | 'KESISWAAN';
type EscalateTujuanOption = 'YAYASAN' | 'KEPALA SEKOLAH' | 'KURIKULUM' | 'KESISWAAN';

function getShortReviewerNote(raw: string | undefined | null): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  const matches = [...text.matchAll(/\[[^\]]+\]\s*[^:\n]*:\s*/g)];
  if (matches.length > 0) {
    const last = matches[matches.length - 1];
    const start = (last.index ?? 0) + last[0].length;
    const latestBody = text.slice(start).replace(/\s+/g, ' ').trim();
    if (latestBody) return latestBody;
  }
  return text.replace(/\s+/g, ' ').trim();
}

export function PengajuanTuView({
  token,
  user,
  usulanList,
  pengajuanList,
  rapbsList,
  externalReferrals = [],
  settings = null,
  onRefresh,
  onNotify,
}: PengajuanTuViewProps) {
  const [selected, setSelected] = useState<InboxTarget | null>(null);
  const [nomorPengajuanInput, setNomorPengajuanInput] = useState('');
  const [rapbsId, setRapbsId] = useState('');
  const [sumberDana, setSumberDana] = useState<SumberDanaType>('BOS');
  const [nominalBos, setNominalBos] = useState('0');
  const [nominalKas, setNominalKas] = useState('0');
  const [tujuanReview, setTujuanReview] = useState<TujuanReviewOption>('KEPALA SEKOLAH');
  const [catatanTu, setCatatanTu] = useState('');
  const [files, setFiles] = useState<Array<{ name: string; size: number; base64: string }>>([]);
  const [submitting, setSubmitting] = useState(false);

  const [escalateTarget, setEscalateTarget] = useState<PengajuanItem | null>(null);
  const [escalateTargetTujuan, setEscalateTargetTujuan] = useState<EscalateTujuanOption>('YAYASAN');
  const [catatanYayasanTu, setCatatanYayasanTu] = useState('');
  const [escalateFiles, setEscalateFiles] = useState<Array<{ name: string; size: number; base64: string }>>([]);
  const [kirimEmailYayasan, setKirimEmailYayasan] = useState(true);
  const [emailToYayasan, setEmailToYayasan] = useState('');
  const [emailCcYayasan, setEmailCcYayasan] = useState('');
  const [driveLinksInput, setDriveLinksInput] = useState<Array<{ label: string; url: string }>>([]);
  const [escalateBusy, setEscalateBusy] = useState(false);

  const [syncingReplies, setSyncingReplies] = useState(false);
  const [replyDetailTarget, setReplyDetailTarget] = useState<PengajuanItem | null>(null);
  const [resendTarget, setResendTarget] = useState<PengajuanItem | null>(null);
  const [resendTo, setResendTo] = useState('');
  const [resendCc, setResendCc] = useState('');
  const [resendDriveLinks, setResendDriveLinks] = useState<Array<{ label: string; url: string }>>([]);
  const [resendNote, setResendNote] = useState('');
  const [resendBusy, setResendBusy] = useState(false);

  const [rejectTarget, setRejectTarget] = useState<PengajuanItem | null>(null);
  const [catatanPenutupanTu, setCatatanPenutupanTu] = useState('');
  const [rejectBusy, setRejectBusy] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<
    { kind: 'pengajuan'; item: PengajuanItem } | { kind: 'usulan'; item: UsulanItem } | null
  >(null);
  const [deleteLinkedUsulan, setDeleteLinkedUsulan] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const isFromExternalReferral = (usulanId?: string): boolean => {
    if (!usulanId) return false;
    if (externalReferrals.some((r) => r.linked_usulan_id === usulanId)) return true;
    const matchedUsulan = usulanList.find((u) => u.usulan_id === usulanId);
    return Boolean(matchedUsulan?.rujukan_id);
  };

  function openDeletePengajuanModal(p: PengajuanItem) {
    setDeleteLinkedUsulan(isFromExternalReferral(p.usulan_id));
    setDeleteTarget({ kind: 'pengajuan', item: p });
  }

  const inboxUsulan = useMemo(
    () => usulanList.filter((u) => u.status_usulan === 'Dikirim ke TU'),
    [usulanList]
  );

  const inboxHasilKepsek = useMemo(
    () =>
      pengajuanList.filter(
        (p) =>
          p.status_pengajuan === 'Disetujui Kepala Sekolah (Menunggu TU)' ||
          p.status_pengajuan === 'Disetujui Kurikulum (Menunggu TU)' ||
          p.status_pengajuan === 'Disetujui Kesiswaan (Menunggu TU)' ||
          p.status_pengajuan === 'Pending Kepala Sekolah (Kembali ke TU)' ||
          p.status_pengajuan === 'Pending Kurikulum (Kembali ke TU)' ||
          p.status_pengajuan === 'Pending Kesiswaan (Kembali ke TU)' ||
          p.status_pengajuan === 'Ditolak Kepala Sekolah (Kembali ke TU)' ||
          p.status_pengajuan === 'Ditolak Kurikulum (Kembali ke TU)' ||
          p.status_pengajuan === 'Ditolak Kesiswaan (Kembali ke TU)'
      ),
    [pengajuanList]
  );

  const inboxRevisi = useMemo(
    () =>
      pengajuanList.filter(
        (p) =>
          p.status_pengajuan === 'Revisi Kepala Sekolah' ||
          p.status_pengajuan === 'Revisi Kurikulum' ||
          p.status_pengajuan === 'Revisi Kesiswaan' ||
          p.status_pengajuan === 'Revisi Yayasan'
      ),
    [pengajuanList]
  );

  const sentToYayasanList = useMemo(
    () =>
      pengajuanList.filter(
        (p) =>
          p.status_pengajuan === 'Menunggu Review Yayasan' ||
          p.email_yayasan_status === 'TERKIRIM' ||
          p.email_yayasan_status === 'GAGAL'
      ),
    [pengajuanList]
  );

  const unitRapbsOptions = useMemo(() => {
    if (!selected) return [];
    return rapbsList.filter(
      (r) => r.unit === selected.unit || user.role === 'Super Admin'
    );
  }, [rapbsList, selected, user.role]);

  const selectedRapbs = rapbsList.find((r) => r.rapbs_id === rapbsId);

  const totalNominal =
    (sumberDana === 'Kas Sekolah' ? 0 : Number(nominalBos) || 0) +
    (sumberDana === 'BOS' ? 0 : Number(nominalKas) || 0);

  function openNewProcess(u: UsulanItem) {
    setSelected({
      mode: 'new',
      usulanId: u.usulan_id,
      namaProgram: u.nama_program,
      unit: u.unit,
      pengusul: u.pengusul_nama,
      sumberDefault: u.sumber_dana_usulan,
      bosDefault: u.nominal_bos || (u.sumber_dana_usulan === 'BOS' ? u.estimasi_biaya : 0),
      kasDefault: u.nominal_kas || (u.sumber_dana_usulan === 'Kas Sekolah' ? u.estimasi_biaya : 0),
      rapbsDefault: '',
      catatanDefault: '',
      defaultTujuan: 'KEPALA SEKOLAH',
    });
    setNomorPengajuanInput('');
    setRapbsId('');
    setSumberDana(u.sumber_dana_usulan);
    setNominalBos(
      String(u.nominal_bos || (u.sumber_dana_usulan === 'BOS' ? u.estimasi_biaya : 0))
    );
    setNominalKas(
      String(u.nominal_kas || (u.sumber_dana_usulan === 'Kas Sekolah' ? u.estimasi_biaya : 0))
    );
    setTujuanReview('KEPALA SEKOLAH');
    setCatatanTu('');
    setFiles([]);
  }

  function openRevisiProcess(p: PengajuanItem) {
    const inferredTujuan: TujuanReviewOption = p.status_pengajuan.includes('Kurikulum')
      ? 'KURIKULUM'
      : p.status_pengajuan.includes('Kesiswaan')
      ? 'KESISWAAN'
      : 'KEPALA SEKOLAH';
    setSelected({
      mode: 'revisi',
      usulanId: p.usulan_id,
      pengajuanId: p.pengajuan_id,
      nomorPengajuan: p.nomor_pengajuan,
      namaProgram: p.nama_program,
      unit: p.unit,
      pengusul: p.pengusul_nama,
      sumberDefault: p.sumber_dana,
      bosDefault: p.nominal_riil_bos,
      kasDefault: p.nominal_riil_kas,
      rapbsDefault: p.rapbs_id,
      catatanDefault: p.catatan_tu,
      catatanKurikulum: p.catatan_kurikulum,
      catatanKesiswaan: p.catatan_kesiswaan,
      catatanKepsek: p.catatan_kepsek,
      catatanYayasan: p.catatan_yayasan,
      alasanRevisi:
        p.catatan_yayasan || p.catatan_kepsek || p.catatan_kurikulum || p.catatan_kesiswaan,
      existingLampiran: p.lampiran || [],
      defaultTujuan: inferredTujuan,
    });
    setNomorPengajuanInput(p.nomor_pengajuan || '');
    setRapbsId(p.rapbs_id);
    setSumberDana(p.sumber_dana);
    setNominalBos(String(p.nominal_riil_bos));
    setNominalKas(String(p.nominal_riil_kas));
    setTujuanReview(inferredTujuan);
    setCatatanTu('');
    setFiles([]);
  }

  async function handleFileSelect(e: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files || []);
    if (!picked.length) return;
    const remainingSlots = 5 - files.length;
    const slice = picked.slice(0, remainingSlots);
    try {
      const converted = await Promise.all(
        slice.map(async (f) => {
          const encoded = await readFileAsBase64(f);
          return { name: f.name, size: f.size, base64: encoded.base64 };
        })
      );
      setFiles((prev) => [...prev, ...converted]);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membaca lampiran.');
    }
    e.target.value = '';
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selected) return;
    const trimmedNomor = nomorPengajuanInput.trim();
    if (!trimmedNomor) {
      onNotify('error', 'Nomor Pengajuan wajib diisi secara manual.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ success: boolean; message: string }>(
        '/api/pengajuan/proses-tu',
        {
          method: 'POST',
          token,
          body: {
            usulan_id: selected.usulanId,
            pengajuan_id: selected.pengajuanId,
            nomor_pengajuan: trimmedNomor,
            rapbs_id: rapbsId,
            jenis_sumber_dana: sumberDana,
            nominal_riil_bos: sumberDana === 'Kas Sekolah' ? 0 : Number(nominalBos) || 0,
            nominal_riil_kas: sumberDana === 'BOS' ? 0 : Number(nominalKas) || 0,
            tujuan_review: tujuanReview,
            catatan_tu: catatanTu,
            files: files.map((f) => ({ name: f.name, base64: f.base64 })),
          },
        }
      );
      onNotify('success', res.message);
      setSelected(null);
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memproses transaksi TU.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleEscalateFileSelect(e: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files || []);
    if (!picked.length) return;
    const remainingSlots = 5 - escalateFiles.length;
    const slice = picked.slice(0, remainingSlots);
    try {
      const converted = await Promise.all(
        slice.map(async (f) => {
          const encoded = await readFileAsBase64(f);
          return { name: f.name, size: f.size, base64: encoded.base64 };
        })
      );
      setEscalateFiles((prev) => [...prev, ...converted]);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membaca lampiran.');
    }
    e.target.value = '';
  }

  async function handleEscalateSubmit(e: FormEvent) {
    e.preventDefault();
    if (!escalateTarget) return;
    if (escalateTargetTujuan === 'YAYASAN' && kirimEmailYayasan && !emailToYayasan.trim()) {
      onNotify('error', 'Harap isi alamat Email Tujuan Yayasan atau matikan centang kirim email.');
      return;
    }
    setEscalateBusy(true);
    try {
      const cleanedLinks = driveLinksInput
        .map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
        .filter((l) => Boolean(l.url));
      const res = await apiRequest<{
        success: boolean;
        message: string;
        emailSent?: boolean;
        emailError?: string;
      }>(`/api/pengajuan/${escalateTarget.pengajuan_id}/teruskan-review`, {
        method: 'POST',
        token,
        body: {
          target: escalateTargetTujuan,
          catatan_tu: catatanYayasanTu,
          files: escalateFiles.map((f) => ({ name: f.name, base64: f.base64 })),
          kirim_email: escalateTargetTujuan === 'YAYASAN' ? kirimEmailYayasan : false,
          email_to: escalateTargetTujuan === 'YAYASAN' ? emailToYayasan.trim() : '',
          email_cc: escalateTargetTujuan === 'YAYASAN' ? emailCcYayasan.trim() : '',
          drive_links: escalateTargetTujuan === 'YAYASAN' ? cleanedLinks : [],
        },
      });
      if (res.emailSent === false) {
        onNotify('error', res.message);
      } else {
        onNotify('success', res.message);
      }
      setEscalateTarget(null);
      setCatatanYayasanTu('');
      setEscalateFiles([]);
      setDriveLinksInput([]);
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal meneruskan pengajuan.');
    } finally {
      setEscalateBusy(false);
    }
  }

  async function handleSyncEmailReplies() {
    setSyncingReplies(true);
    try {
      const res = await apiRequest<{
        success: boolean;
        message: string;
        newRepliesCount: number;
      }>('/api/pengajuan/sync-email-replies', {
        method: 'POST',
        token,
      });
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

  function openResendModal(p: PengajuanItem) {
    setResendTarget(p);
    setResendTo(p.email_yayasan_to || settings?.email_yayasan_default || '');
    setResendCc(p.email_yayasan_cc || settings?.email_yayasan_cc || '');
    setResendDriveLinks(
      (p.drive_links || []).map((l) => ({ label: l.label || '', url: l.url || '' }))
    );
    setResendNote('');
  }

  async function handleResendEmailSubmit(e: FormEvent) {
    e.preventDefault();
    if (!resendTarget) return;
    if (!resendTo.trim()) {
      onNotify('error', 'Harap isi alamat Email Tujuan Yayasan.');
      return;
    }
    setResendBusy(true);
    try {
      const cleanedLinks = resendDriveLinks
        .map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
        .filter((l) => Boolean(l.url));
      const res = await apiRequest<{ success: boolean; message: string }>(
        `/api/pengajuan/${resendTarget.pengajuan_id}/kirim-email-yayasan`,
        {
          method: 'POST',
          token,
          body: {
            email_to: resendTo.trim(),
            email_cc: resendCc.trim(),
            drive_links: cleanedLinks,
            catatan_tu: resendNote.trim(),
          },
        }
      );
      onNotify('success', res.message);
      setResendTarget(null);
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengirim email Yayasan.');
    } finally {
      setResendBusy(false);
    }
  }

  async function handleAcknowledgeRejection(e: FormEvent) {
    e.preventDefault();
    if (!rejectTarget) return;
    setRejectBusy(true);
    try {
      const res = await apiRequest<{ success: boolean; message: string }>(
        `/api/pengajuan/${rejectTarget.pengajuan_id}/selesai-penolakan-tu`,
        {
          method: 'POST',
          token,
          body: { catatan_tu: catatanPenutupanTu },
        }
      );
      onNotify('success', res.message);
      setRejectTarget(null);
      setCatatanPenutupanTu('');
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mencatat penolakan.');
    } finally {
      setRejectBusy(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      if (deleteTarget.kind === 'usulan') {
        const res = await apiRequest<{ success: boolean; message: string }>(
          `/api/usulan/${encodeURIComponent(deleteTarget.item.usulan_id)}`,
          {
            method: 'DELETE',
            token,
          }
        );
        onNotify('success', res.message);
      } else {
        const res = await apiRequest<{ success: boolean; message: string }>(
          `/api/pengajuan/${encodeURIComponent(deleteTarget.item.pengajuan_id)}`,
          {
            method: 'DELETE',
            token,
            body: { delete_usulan: deleteLinkedUsulan },
          }
        );
        onNotify('success', res.message);
      }
      setDeleteTarget(null);
      setDeleteLinkedUsulan(false);
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus data.');
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageBanner
        tone="emerald"
        icon={Paperclip}
        eyebrow="Verifikasi & Administrasi Anggaran"
        title="Manajemen Pengajuan"
        description="Verifikasi usulan masuk, terima seluruh hasil review Kepala Sekolah (Setuju, Pending, Revisi, atau Tolak), dan naikkan pengajuan yang disetujui ke Direksi Yayasan."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSyncEmailReplies}
              disabled={syncingReplies}
              className="inline-flex items-center gap-2 rounded-xl bg-white/15 hover:bg-white/25 border border-white/25 backdrop-blur-sm px-3.5 py-2.5 text-xs font-semibold text-white whitespace-nowrap transition-colors disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingReplies ? 'animate-spin' : ''}`} />
              <span>{syncingReplies ? 'Memeriksa...' : 'Cek Balasan Email'}</span>
            </button>
            <div className="inline-flex items-center gap-2 rounded-xl bg-white/15 border border-white/25 backdrop-blur-sm px-4 py-2.5 text-sm font-semibold text-white whitespace-nowrap">
              <Inbox className="h-4 w-4 text-emerald-100" />
              <span className="font-mono tabular-nums">
                {inboxUsulan.length + inboxHasilKepsek.length} Antrean TU
              </span>
            </div>
          </div>
        }
      />

      {/* Hasil Review Kepala Sekolah (Kembali ke TU) */}
      {inboxHasilKepsek.length > 0 && (
        <div className="bg-white border border-emerald-200/90 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
          <div className="px-5 py-4 border-b border-emerald-200/80 bg-emerald-50/70">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
              <h2 className="text-sm font-bold text-emerald-950">
                Hasil Review — Menunggu Tindak Lanjut TU ({inboxHasilKepsek.length})
              </h2>
            </div>
            <p className="text-xs text-emerald-800/90 mt-1">
              Teruskan hasil review Kepsek, Kurikulum, atau Kesiswaan ke tahap berikutnya maupun Yayasan.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="py-3 px-5 w-[210px]">No. Pengajuan</th>
                  <th className="py-3 px-4 min-w-[260px]">Program &amp; Status</th>
                  <th className="py-3 px-4 w-[140px] text-right">Nominal</th>
                  <th className="py-3 px-5 w-[195px] text-right">Aksi TU</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {inboxHasilKepsek.map((p) => {
                  const isApprovedReview =
                    p.status_pengajuan === 'Disetujui Kepala Sekolah (Menunggu TU)' ||
                    p.status_pengajuan === 'Disetujui Kurikulum (Menunggu TU)' ||
                    p.status_pengajuan === 'Disetujui Kesiswaan (Menunggu TU)';
                  const isRejectedReview =
                    p.status_pengajuan === 'Ditolak Kepala Sekolah (Kembali ke TU)' ||
                    p.status_pengajuan === 'Ditolak Kurikulum (Kembali ke TU)' ||
                    p.status_pengajuan === 'Ditolak Kesiswaan (Kembali ke TU)';
                  const defaultForwardTarget: EscalateTujuanOption =
                    p.status_pengajuan === 'Disetujui Kepala Sekolah (Menunggu TU)'
                      ? 'YAYASAN'
                      : 'KEPALA SEKOLAH';
                  const rawLastNote =
                    p.catatan_kepsek || p.catatan_kurikulum || p.catatan_kesiswaan || '';
                  const shortNote = getShortReviewerNote(rawLastNote);
                  return (
                    <tr key={p.pengajuan_id} className="hover:bg-sky-50/30 transition-colors">
                      <td className="py-4 px-5 align-top">
                        <div className="font-mono text-xs font-semibold text-slate-800 whitespace-nowrap">
                          {p.nomor_pengajuan}
                        </div>
                        <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                          <span className="inline-flex items-center rounded-md bg-slate-100 border border-slate-200/80 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-700 whitespace-nowrap">
                            {p.unit}
                          </span>
                          <span className="text-[11px] text-slate-500 font-mono whitespace-nowrap">
                            {formatDisplayDate(p.tanggal_keputusan_kepsek || p.tanggal_pengajuan)}
                          </span>
                        </div>
                      </td>
                      <td className="py-4 px-4 align-top">
                        <div className="font-semibold text-slate-900 leading-snug">
                          {p.nama_program}
                        </div>
                        {shortNote && (
                          <div
                            className="text-xs text-slate-500 mt-1 line-clamp-1 max-w-[420px]"
                            title={rawLastNote}
                          >
                            Catatan: {shortNote}
                          </div>
                        )}
                        <div className="mt-2 flex items-center gap-2 flex-wrap">
                          <StatusTag status={p.status_pengajuan} />
                          {p.lampiran.length > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-teal-50 border border-teal-200/80 px-2 py-0.5 text-[11px] font-medium text-teal-700 whitespace-nowrap shrink-0">
                              <Paperclip className="h-3 w-3 shrink-0" />
                              {p.lampiran.length} lampiran
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-4 px-4 align-top text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                        {formatRupiah(p.nominal_pengajuan)}
                      </td>
                      <td className="py-4 px-5 align-top text-right">
                        <div className="inline-flex flex-col items-stretch gap-1.5 w-[168px]">
                          {isApprovedReview && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setEscalateTarget(p);
                                  setEscalateTargetTujuan(defaultForwardTarget);
                                  setCatatanYayasanTu('');
                                  setEscalateFiles([]);
                                  setKirimEmailYayasan(settings?.auto_email_yayasan ?? true);
                                  setEmailToYayasan(
                                    p.email_yayasan_to || settings?.email_yayasan_default || ''
                                  );
                                  setEmailCcYayasan(
                                    p.email_yayasan_cc || settings?.email_yayasan_cc || ''
                                  );
                                  setDriveLinksInput(
                                    (p.drive_links || []).map((l) => ({
                                      label: l.label || '',
                                      url: l.url || '',
                                    }))
                                  );
                                }}
                                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
                              >
                                <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                                {defaultForwardTarget === 'YAYASAN'
                                  ? 'Naikkan ke Yayasan'
                                  : 'Teruskan Review'}
                              </button>
                              <div className="grid grid-cols-2 gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openRevisiProcess(p)}
                                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                >
                                  <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                                  Revisi
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openDeletePengajuanModal(p)}
                                  title="Hapus pengajuan"
                                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 whitespace-nowrap"
                                >
                                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                  Hapus
                                </button>
                              </div>
                            </>
                          )}
                          {isRejectedReview && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setRejectTarget(p);
                                  setCatatanPenutupanTu('');
                                }}
                                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 whitespace-nowrap"
                              >
                                <Archive className="h-3.5 w-3.5 shrink-0" />
                                Catat &amp; Tutup
                              </button>
                              <div className="grid grid-cols-2 gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openRevisiProcess(p)}
                                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                >
                                  <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                                  Ulang
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openDeletePengajuanModal(p)}
                                  title="Hapus pengajuan"
                                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 whitespace-nowrap"
                                >
                                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                  Hapus
                                </button>
                              </div>
                            </>
                          )}
                          {!isApprovedReview && !isRejectedReview && (
                            <>
                              <button
                                type="button"
                                onClick={() => openRevisiProcess(p)}
                                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 whitespace-nowrap"
                              >
                                <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                                Tindak Lanjuti
                              </button>
                              <button
                                type="button"
                                onClick={() => openDeletePengajuanModal(p)}
                                title="Hapus pengajuan"
                                className="inline-flex items-center justify-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 whitespace-nowrap"
                              >
                                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                Hapus
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Status Email Yayasan (Integrasi GAS 2-Arah) */}
      {sentToYayasanList.length > 0 && (
        <div className="bg-white border border-blue-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
          <div className="px-5 py-4 border-b border-blue-200/70 bg-blue-50/60 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-blue-600 shrink-0" />
              <h2 className="text-sm font-bold text-blue-950">
                Pengiriman &amp; Balasan Email Yayasan ({sentToYayasanList.length})
              </h2>
            </div>
            <button
              type="button"
              onClick={handleSyncEmailReplies}
              disabled={syncingReplies}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 self-start whitespace-nowrap disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingReplies ? 'animate-spin' : ''}`} />
              <span>{syncingReplies ? 'Sinkronisasi...' : 'Sinkron Balasan Masuk'}</span>
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="py-3 px-5 w-[195px]">No. Pengajuan</th>
                  <th className="py-3 px-4 min-w-[210px]">Program &amp; Penerima</th>
                  <th className="py-3 px-4 w-[135px]">Status Email</th>
                  <th className="py-3 px-4 min-w-[210px]">Balasan Masuk</th>
                  <th className="py-3 px-5 w-[135px] text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {sentToYayasanList.map((p) => {
                  const status = p.email_yayasan_status || 'TIDAK_DIKIRIM';
                  const copyCount = p.copied_drive_files?.length || 0;
                  const replies = extractEmailReplies(p.catatan_yayasan);
                  const latestReply = replies.length > 0 ? replies[replies.length - 1] : null;
                  return (
                    <tr key={p.pengajuan_id} className="hover:bg-blue-50/20">
                      <td className="py-4 px-5 align-top whitespace-nowrap">
                        <div className="font-mono font-semibold text-slate-800">
                          {p.nomor_pengajuan}
                        </div>
                        <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                          <span className="inline-flex items-center rounded-md bg-slate-100 border border-slate-200/80 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-700">
                            {p.unit}
                          </span>
                          <span className="text-[11px] font-mono text-slate-400">
                            {formatDisplayDate(p.email_yayasan_sent_at || p.tanggal_kirim_yayasan)}
                          </span>
                        </div>
                      </td>
                      <td className="py-4 px-4 align-top">
                        <div className="text-sm font-semibold text-slate-900 leading-snug">
                          {p.nama_program}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-1 truncate max-w-[280px]">
                          {p.email_yayasan_to || settings?.email_yayasan_default || 'Belum diisi'}
                        </div>
                        {(p.lampiran.length > 0 || copyCount > 0) && (
                          <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                            {p.lampiran.length > 0 && (
                              <span className="inline-flex items-center gap-1 rounded-md bg-teal-50 border border-teal-200/80 px-1.5 py-0.5 text-[10.5px] font-medium text-teal-700 whitespace-nowrap">
                                <Paperclip className="h-3 w-3 shrink-0" />
                                {p.lampiran.length} lampiran
                              </span>
                            )}
                            {copyCount > 0 && (
                              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 whitespace-nowrap">
                                <Link2 className="h-3 w-3 shrink-0" />
                                {copyCount} salinan
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-4 px-4 align-top whitespace-nowrap">
                        {status === 'TERKIRIM' ? (
                          <span className="inline-flex items-center rounded-md bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                            Terkirim
                          </span>
                        ) : status === 'GAGAL' ? (
                          <div>
                            <span className="inline-flex items-center rounded-md bg-rose-50 border border-rose-200 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                              Gagal Kirim
                            </span>
                            {p.email_yayasan_error && (
                              <div
                                className="text-[10.5px] text-rose-600 mt-1 max-w-[140px] truncate"
                                title={p.email_yayasan_error}
                              >
                                {p.email_yayasan_error}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="inline-flex items-center rounded-md bg-slate-100 border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                            Belum Dikirim
                          </span>
                        )}
                      </td>
                      <td className="py-4 px-4 align-top">
                        {latestReply ? (
                          <button
                            type="button"
                            onClick={() => setReplyDetailTarget(p)}
                            className="w-full text-left max-w-[260px] rounded-lg border border-indigo-200/80 bg-indigo-50/70 px-2.5 py-1.5 hover:bg-indigo-100/70 transition-colors"
                          >
                            <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 whitespace-nowrap">
                              <MessageSquareText className="h-3 w-3 shrink-0" />
                              <span>{replies.length} balasan masuk</span>
                            </div>
                            <div className="text-[11px] text-slate-700 truncate mt-0.5">
                              {latestReply.body.replace(/\s+/g, ' ')}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500 mt-0.5 truncate">
                              {latestReply.sender} · {formatDisplayDate(latestReply.timestamp)}
                            </div>
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400">Belum ada balasan</span>
                        )}
                      </td>
                      <td className="py-4 px-5 align-top text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openResendModal(p)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 whitespace-nowrap"
                        >
                          <Mail className="h-3.5 w-3.5 shrink-0" />
                          <span>{status === 'TERKIRIM' ? 'Kirim Ulang' : 'Kirim Email'}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Revisi Inbox (if any) */}
      {inboxRevisi.length > 0 && (
        <div className="bg-white border border-amber-200 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
          <div className="px-5 py-4 border-b border-amber-200 bg-amber-50/70 flex items-center gap-2">
            <RotateCcw className="h-4 w-4 text-amber-700 shrink-0" />
            <h2 className="text-sm font-bold text-amber-900">
              Dokumen Perlu Revisi ({inboxRevisi.length})
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="py-3 px-5 w-[210px]">No. Pengajuan</th>
                  <th className="py-3 px-4 min-w-[260px]">Program &amp; Catatan Revisi</th>
                  <th className="py-3 px-4 w-[140px] text-right">Nominal</th>
                  <th className="py-3 px-5 w-[180px] text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {inboxRevisi.map((p) => {
                  const rawRevisi =
                    p.catatan_yayasan ||
                    p.catatan_kepsek ||
                    p.catatan_kurikulum ||
                    p.catatan_kesiswaan ||
                    '';
                  const shortRevisi = getShortReviewerNote(rawRevisi);
                  return (
                    <tr key={p.pengajuan_id} className="hover:bg-amber-50/30 transition-colors">
                      <td className="py-4 px-5 align-top whitespace-nowrap">
                        <div className="font-mono text-xs font-semibold text-slate-800">
                          {p.nomor_pengajuan}
                        </div>
                        <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                          <span className="inline-flex items-center rounded-md bg-slate-100 border border-slate-200/80 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-700">
                            {p.unit}
                          </span>
                          <span className="text-[11px] text-slate-500 font-mono">
                            {formatDisplayDate(p.tanggal_pengajuan)}
                          </span>
                        </div>
                      </td>
                      <td className="py-4 px-4 align-top">
                        <div className="font-semibold text-slate-900 leading-snug">
                          {p.nama_program}
                        </div>
                        {shortRevisi && (
                          <div
                            className="text-xs text-amber-800 mt-1 line-clamp-1 max-w-[420px]"
                            title={rawRevisi}
                          >
                            Alasan: {shortRevisi}
                          </div>
                        )}
                        <div className="mt-2 flex items-center gap-2 flex-wrap">
                          <StatusTag status={p.status_pengajuan} />
                          {p.lampiran.length > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-teal-50 border border-teal-200/80 px-2 py-0.5 text-[11px] font-medium text-teal-700 whitespace-nowrap shrink-0">
                              <Paperclip className="h-3 w-3 shrink-0" />
                              {p.lampiran.length} lampiran
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-4 px-4 align-top text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                        {formatRupiah(p.nominal_pengajuan)}
                      </td>
                      <td className="py-4 px-5 align-top text-right">
                        <div className="inline-flex flex-col items-stretch gap-1.5 w-[150px]">
                          <button
                            type="button"
                            onClick={() => openRevisiProcess(p)}
                            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 whitespace-nowrap"
                          >
                            <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                            Perbaiki Data
                          </button>
                          <button
                            type="button"
                            onClick={() => openDeletePengajuanModal(p)}
                            title="Hapus pengajuan"
                            className="inline-flex items-center justify-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5 shrink-0" />
                            <span>Hapus</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Kotak Masuk Usulan Baru */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Inbox className="h-4 w-4 text-emerald-600 shrink-0" />
            <h2 className="text-sm font-bold text-slate-900">
              Kotak Masuk Usulan Program ({inboxUsulan.length})
            </h2>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <th className="py-3 px-5 w-[195px]">ID Usulan</th>
                <th className="py-3 px-4 min-w-[260px]">Program Kerja &amp; Pengusul</th>
                <th className="py-3 px-4 w-[145px] text-right">Estimasi Awal</th>
                <th className="py-3 px-5 w-[205px] text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {inboxUsulan.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-slate-500 text-sm">
                    Kotak masuk usulan baru sedang kosong. Semua usulan telah diproses.
                  </td>
                </tr>
              ) : (
                inboxUsulan.map((item) => (
                  <tr key={item.usulan_id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-4 px-5 align-top whitespace-nowrap">
                      <div className="font-mono text-xs font-semibold text-slate-700">
                        {item.usulan_id}
                      </div>
                      <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                        <span className="inline-flex items-center rounded-md bg-slate-100 border border-slate-200/80 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-700">
                          {item.unit}
                        </span>
                        <span className="text-[11px] text-slate-400 font-mono">
                          {formatDisplayDate(item.tanggal_usulan)}
                        </span>
                      </div>
                    </td>
                    <td className="py-4 px-4 align-top">
                      <div className="font-semibold text-slate-900 leading-snug">
                        {item.nama_program}
                      </div>
                      <div className="text-xs text-slate-500 mt-1">
                        Pengusul: {item.pengusul_nama} · {item.sumber_dana_usulan} ·{' '}
                        {formatDisplayDate(item.waktu_pelaksanaan, { includeTime: false })}
                      </div>
                    </td>
                    <td className="py-4 px-4 align-top text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                      {formatRupiah(item.estimasi_biaya)}
                    </td>
                    <td className="py-4 px-5 align-top text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => openNewProcess(item)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
                        >
                          <Settings2 className="h-3.5 w-3.5 shrink-0" />
                          Proses Transaksi
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteLinkedUsulan(false);
                            setDeleteTarget({ kind: 'usulan', item });
                          }}
                          title="Hapus usulan program"
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 whitespace-nowrap"
                        >
                          <Trash2 className="h-3.5 w-3.5 shrink-0" />
                          <span>Hapus</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal Eskalasi TU */}
      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={
          selected?.mode === 'revisi'
            ? `Perbaikan Revisi (${selected.nomorPengajuan})`
            : 'Eskalasi Dokumen Pengajuan Resmi'
        }
        subtitle="Tetapkan pos anggaran RAPBS, sumber dana riil, dan lampiran pendukung."
      >
        {selected && (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Program Kerja (Unit {selected.unit})
              </label>
              <input
                type="text"
                readOnly
                value={selected.namaProgram}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-800"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nomor Pengajuan <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                value={nomorPengajuanInput}
                onChange={(e) => setNomorPengajuanInput(e.target.value)}
                placeholder={`Contoh: SIPOSE/${selected.unit}/${new Date().getFullYear()}/0001`}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Diisi manual oleh TU (harus unik). Nomor ini digunakan untuk pelacakan &amp;
                pencocokan balasan email Yayasan.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Pos Anggaran RAPBS
              </label>
              <select
                value={rapbsId}
                onChange={(e) => setRapbsId(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              >
                <option value="">-- Pilih Rekening Pagu RAPBS --</option>
                {unitRapbsOptions.map((r) => (
                  <option key={r.rapbs_id} value={r.rapbs_id}>
                    [{r.unit}] {r.kode_anggaran} - {r.nama_pos_anggaran} ({r.sumber_dana})
                  </option>
                ))}
              </select>
              {selectedRapbs && (
                <div className="mt-1.5 text-xs font-medium text-emerald-700 font-mono tabular-nums">
                  Sisa Saldo Pos Terkini: {formatRupiah(selectedRapbs.sisa_anggaran)}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Sumber Dana Pengajuan
              </label>
              <div className="grid grid-cols-3 gap-2 p-1 bg-slate-100 rounded-xl">
                {(['BOS', 'Kas Sekolah', 'SHARING'] as SumberDanaType[]).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setSumberDana(opt)}
                    className={`rounded-lg py-2 px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                      sumberDana === opt
                        ? 'bg-white text-teal-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt === 'SHARING' ? 'Sharing (BOS+Kas)' : opt}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {sumberDana !== 'Kas Sekolah' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Nominal Riil Dana BOS (Rp)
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
                )}
                {sumberDana !== 'BOS' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Nominal Riil Kas Sekolah (Rp)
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
                )}
              </div>
              <div className="pt-2 border-t border-slate-200 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-600">Total Pengajuan Riil</span>
                <span className="text-base font-bold text-teal-700 font-mono tabular-nums">
                  {formatRupiah(totalNominal)}
                </span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Tujuan Review Pertama
              </label>
              <div className="grid grid-cols-3 gap-2 p-1 bg-slate-100 rounded-xl">
                {(
                  [
                    { key: 'KURIKULUM', label: 'Waka Kurikulum' },
                    { key: 'KESISWAAN', label: 'Waka Kesiswaan' },
                    { key: 'KEPALA SEKOLAH', label: 'Kepala Sekolah' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setTujuanReview(opt.key)}
                    className={`rounded-lg py-2 px-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                      tujuanReview === opt.key
                        ? 'bg-white text-teal-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {selected.mode === 'revisi' && (selected.existingLampiran?.length || 0) > 0 && (
              <div className="rounded-xl border border-teal-200/80 bg-teal-50/50 p-3 space-y-2">
                <div className="text-xs font-semibold text-teal-900 inline-flex items-center gap-1.5">
                  <Paperclip className="h-3.5 w-3.5" />
                  <span>Lampiran Sebelumnya ({selected.existingLampiran!.length} berkas · tetap terbawa)</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selected.existingLampiran!.map((f) => (
                    <button
                      key={f.dokumen_id}
                      type="button"
                      onClick={() => downloadProtectedFile(f.stored_name, f.nama_file, token)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-teal-700 hover:bg-teal-50"
                    >
                      <Download className="h-3 w-3" />
                      <span className="truncate max-w-[200px]">{f.nama_file}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                {selected.mode === 'revisi'
                  ? 'Unggah Lampiran Tambahan (Opsional, @5MB)'
                  : 'Unggah Lampiran Proposal / RAB (Maks. 5 file, @5MB)'}
              </label>
              <label className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-4 text-xs font-medium text-slate-600 hover:border-teal-500 hover:bg-teal-50/40 cursor-pointer transition-colors">
                <FileUp className="h-4 w-4 text-teal-700" />
                <span>Pilih berkas PDF, Word, Excel, PowerPoint, atau Gambar</span>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,image/*"
                  onChange={handleFileSelect}
                  className="hidden"
                />
              </label>
              {files.length > 0 && (
                <div className="mt-2 space-y-1.5">
                  {files.map((f, idx) => (
                    <div
                      key={`${f.name}-${idx}`}
                      className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs"
                    >
                      <span className="truncate text-slate-700 font-medium">
                        {f.name} ({formatFileSize(f.size)})
                      </span>
                      <button
                        type="button"
                        onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-rose-600 hover:text-rose-700 p-1"
                        aria-label="Hapus file"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {selected.mode === 'revisi' && selected.pengajuanId && (
              <NoteHistoryPanel
                token={token}
                pengajuanId={selected.pengajuanId}
                catatanTu={selected.catatanDefault}
                catatanKurikulum={selected.catatanKurikulum}
                catatanKesiswaan={selected.catatanKesiswaan}
                catatanKepsek={selected.catatanKepsek}
                catatanYayasan={selected.catatanYayasan}
              />
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {selected.mode === 'revisi'
                  ? 'Catatan Baru TU (Ditambahkan ke Riwayat)'
                  : 'Catatan Pengantar TU'}
              </label>
              <textarea
                rows={2}
                value={catatanTu}
                onChange={(e) => setCatatanTu(e.target.value)}
                placeholder={
                  selected.mode === 'revisi'
                    ? 'Tulis catatan perbaikan terbaru (catatan lama tetap tersimpan dengan tanggal & jam)...'
                    : 'Ringkasan kelengkapan dokumen RAB / catatan tambahan...'
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
              >
                <Send className="h-4 w-4" />
                <span>
                  {submitting
                    ? 'Memproses...'
                    : tujuanReview === 'KURIKULUM'
                    ? 'Teruskan ke Waka Kurikulum'
                    : tujuanReview === 'KESISWAAN'
                    ? 'Teruskan ke Waka Kesiswaan'
                    : 'Teruskan ke Kepala Sekolah'}
                </span>
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal TU Teruskan / Naikkan Pengajuan */}
      <Modal
        open={Boolean(escalateTarget)}
        onClose={() => setEscalateTarget(null)}
        title="Teruskan Pengajuan ke Tahap Berikutnya"
        subtitle={
          escalateTarget
            ? `${escalateTarget.nomor_pengajuan} · Unit ${escalateTarget.unit}`
            : undefined
        }
      >
        {escalateTarget && (
          <form onSubmit={handleEscalateSubmit} className="space-y-4">
            <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-4 space-y-2 text-xs">
              <div className="text-sm font-bold text-slate-900">{escalateTarget.nama_program}</div>
              <div className="text-slate-600">
                Pos RAPBS:{' '}
                <span className="font-mono font-semibold">{escalateTarget.kode_anggaran}</span> ·{' '}
                {escalateTarget.nama_pos_anggaran}
              </div>
              <div className="text-slate-600">
                Total Nominal:{' '}
                <span className="font-mono tabular-nums font-bold text-teal-700">
                  {formatRupiah(escalateTarget.nominal_pengajuan)}
                </span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Tujuan Pengiriman Berikutnya
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-1 bg-slate-100 rounded-xl">
                {(
                  [
                    { key: 'KURIKULUM', label: 'Kurikulum' },
                    { key: 'KESISWAAN', label: 'Kesiswaan' },
                    { key: 'KEPALA SEKOLAH', label: 'Kepala Sekolah' },
                    { key: 'YAYASAN', label: 'Yayasan' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setEscalateTargetTujuan(opt.key)}
                    className={`rounded-lg py-2 px-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                      escalateTargetTujuan === opt.key
                        ? 'bg-white text-teal-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {escalateTarget.lampiran.length > 0 && (
              <div className="rounded-xl border border-teal-200/80 bg-teal-50/50 p-3 space-y-2">
                <div className="text-xs font-semibold text-teal-900 inline-flex items-center gap-1.5">
                  <Paperclip className="h-3.5 w-3.5" />
                  <span>
                    Lampiran Pengajuan ({escalateTarget.lampiran.length} berkas · selalu terbawa)
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {escalateTarget.lampiran.map((f) => (
                    <button
                      key={f.dokumen_id}
                      type="button"
                      onClick={() => downloadProtectedFile(f.stored_name, f.nama_file, token)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-teal-700 hover:bg-teal-50"
                    >
                      <Download className="h-3 w-3" />
                      <span className="truncate max-w-[200px]">{f.nama_file}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Lampiran Tambahan (Opsional)
              </label>
              <label className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-xs font-medium text-slate-600 hover:border-teal-500 hover:bg-teal-50/40 cursor-pointer transition-colors">
                <FileUp className="h-4 w-4 text-teal-700" />
                <span>Tambah dokumen pendukung (PDF, Word, Excel, Gambar)</span>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,image/*"
                  onChange={handleEscalateFileSelect}
                  className="hidden"
                />
              </label>
              {escalateFiles.length > 0 && (
                <div className="mt-2 space-y-1.5">
                  {escalateFiles.map((f, idx) => (
                    <div
                      key={`${f.name}-${idx}`}
                      className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs"
                    >
                      <span className="truncate text-slate-700 font-medium">
                        {f.name} ({formatFileSize(f.size)})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setEscalateFiles((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="text-rose-600 hover:text-rose-700 p-1"
                        aria-label="Hapus file"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <NoteHistoryPanel
              token={token}
              pengajuanId={escalateTarget.pengajuan_id}
              catatanTu={escalateTarget.catatan_tu}
              catatanKurikulum={escalateTarget.catatan_kurikulum}
              catatanKesiswaan={escalateTarget.catatan_kesiswaan}
              catatanKepsek={escalateTarget.catatan_kepsek}
              catatanYayasan={escalateTarget.catatan_yayasan}
            />

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Catatan Pengantar TU (Opsional)
              </label>
              <textarea
                rows={3}
                value={catatanYayasanTu}
                onChange={(e) => setCatatanYayasanTu(e.target.value)}
                placeholder="Tulis catatan pengantar TU untuk peninjau tahap berikutnya..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            {escalateTargetTujuan === 'YAYASAN' && (
              <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 space-y-3">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={kirimEmailYayasan}
                    onChange={(e) => setKirimEmailYayasan(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span className="text-xs text-slate-800 leading-relaxed">
                    <strong className="inline-flex items-center gap-1 text-blue-900">
                      <Mail className="h-3.5 w-3.5" />
                      Kirim otomatis juga ke Email Yayasan (via GAS)
                    </strong>
                    <span className="block text-[11px] text-slate-600 mt-0.5">
                      Seluruh berkas lampiran (dan salinan file Google Drive di bawah) akan dikirim sebagai lampiran nyata, bukan sekadar link.
                    </span>
                  </span>
                </label>

                {kirimEmailYayasan && (
                  <div className="space-y-3 pt-1">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Email Tujuan Yayasan
                        </label>
                        <input
                          type="text"
                          value={emailToYayasan}
                          onChange={(e) => setEmailToYayasan(e.target.value)}
                          placeholder="yayasan@sekolah.sch.id"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          CC Email (Opsional)
                        </label>
                        <input
                          type="text"
                          value={emailCcYayasan}
                          onChange={(e) => setEmailCcYayasan(e.target.value)}
                          placeholder="bendahara@sekolah.sch.id"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1">
                          <Link2 className="h-3.5 w-3.5 text-blue-600" />
                          Link Berkas Google Drive (akan disalin &amp; dilampirkan)
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setDriveLinksInput((prev) => [...prev, { label: '', url: '' }])
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-white px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50"
                        >
                          <Plus className="h-3 w-3" />
                          Tambah Link Drive
                        </button>
                      </div>

                      {driveLinksInput.map((row, idx) => (
                        <div key={idx} className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                          <input
                            type="text"
                            value={row.label}
                            onChange={(e) =>
                              setDriveLinksInput((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, label: e.target.value } : item
                                )
                              )
                            }
                            placeholder="Nama berkas (opsional)"
                            className="sm:w-40 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
                          />
                          <input
                            type="text"
                            value={row.url}
                            onChange={(e) =>
                              setDriveLinksInput((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, url: e.target.value } : item
                                )
                              )
                            }
                            placeholder="https://drive.google.com/file/d/..."
                            className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono focus:border-blue-600 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setDriveLinksInput((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="text-rose-600 hover:text-rose-700 p-1 self-end sm:self-auto"
                            aria-label="Hapus link Drive"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}

                      <div className="text-[11px] text-slate-600">
                        Total lampiran yang akan dikirim langsung sebagai <strong>file email</strong> (bukan link Drive):{' '}
                        <strong>{escalateTarget.lampiran.length + escalateFiles.length} berkas</strong>.
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEscalateTarget(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={escalateBusy}
                className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
              >
                <ArrowUpRight className="h-4 w-4" />
                <span>
                  {escalateBusy
                    ? 'Mengirim...'
                    : escalateTargetTujuan === 'YAYASAN'
                    ? kirimEmailYayasan
                      ? 'Kirim ke Yayasan & Email'
                      : 'Ya, Naikkan ke Yayasan'
                    : escalateTargetTujuan === 'KEPALA SEKOLAH'
                    ? 'Teruskan ke Kepala Sekolah'
                    : escalateTargetTujuan === 'KURIKULUM'
                    ? 'Teruskan ke Waka Kurikulum'
                    : 'Teruskan ke Waka Kesiswaan'}
                </span>
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal Kirim / Kirim Ulang Email Yayasan */}
      <Modal
        open={Boolean(resendTarget)}
        onClose={() => {
          if (!resendBusy) setResendTarget(null);
        }}
        title="Kirim Email Pengajuan ke Yayasan"
        subtitle={
          resendTarget ? `${resendTarget.nomor_pengajuan} · ${resendTarget.nama_program}` : undefined
        }
      >
        {resendTarget && (
          <form onSubmit={handleResendEmailSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Email Tujuan Yayasan
                </label>
                <input
                  type="text"
                  required
                  value={resendTo}
                  onChange={(e) => setResendTo(e.target.value)}
                  placeholder="yayasan@sekolah.sch.id"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  CC Email (Opsional)
                </label>
                <input
                  type="text"
                  value={resendCc}
                  onChange={(e) => setResendCc(e.target.value)}
                  placeholder="bendahara@sekolah.sch.id"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>

            {resendTarget.lampiran.length > 0 && (
              <div className="rounded-xl border border-teal-200/80 bg-teal-50/50 p-3 space-y-2">
                <div className="text-xs font-semibold text-teal-900 inline-flex items-center gap-1.5">
                  <Paperclip className="h-3.5 w-3.5" />
                  <span>
                    Lampiran File Email ({resendTarget.lampiran.length} berkas · dilampirkan langsung sebagai file)
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {resendTarget.lampiran.map((f) => (
                    <button
                      key={f.dokumen_id}
                      type="button"
                      onClick={() => downloadProtectedFile(f.stored_name, f.nama_file, token)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-teal-700 hover:bg-teal-50"
                    >
                      <Download className="h-3 w-3" />
                      <span className="truncate max-w-[200px]">{f.nama_file}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700">
                  Link Google Drive Tambahan (opsional, ikut dilampirkan sebagai file)
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setResendDriveLinks((prev) => [...prev, { label: '', url: '' }])
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-white px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50"
                >
                  <Plus className="h-3 w-3" />
                  Tambah Link
                </button>
              </div>
              {resendDriveLinks.length === 0 && (
                <div className="text-[11px] text-slate-500">
                  {resendTarget.lampiran.length} berkas lampiran pengajuan akan dikirim langsung sebagai file email (bukan link Drive).
                </div>
              )}
              {resendDriveLinks.map((row, idx) => (
                <div key={idx} className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                  <input
                    type="text"
                    value={row.label}
                    onChange={(e) =>
                      setResendDriveLinks((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, label: e.target.value } : item
                        )
                      )
                    }
                    placeholder="Nama berkas (opsional)"
                    className="sm:w-36 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={row.url}
                    onChange={(e) =>
                      setResendDriveLinks((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, url: e.target.value } : item
                        )
                      )
                    }
                    placeholder="https://drive.google.com/file/d/..."
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono focus:border-blue-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setResendDriveLinks((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="text-rose-600 hover:text-rose-700 p-1 self-end sm:self-auto"
                    aria-label="Hapus link"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>

            {(resendTarget.copied_drive_files?.length || 0) > 0 && (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-slate-600">
                  Salinan Drive Sebelumnya:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {resendTarget.copied_drive_files!.map((cf) => (
                    <a
                      key={cf.copy_file_id}
                      href={cf.copy_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span className="truncate max-w-[200px]">{cf.copy_name}</span>
                    </a>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Catatan Tambahan Email (Opsional)
              </label>
              <textarea
                rows={2}
                value={resendNote}
                onChange={(e) => setResendNote(e.target.value)}
                placeholder="Tulis pengantar singkat untuk pengiriman email ini..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={resendBusy}
                onClick={() => setResendTarget(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={resendBusy}
                className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
              >
                <Mail className="h-4 w-4" />
                <span>{resendBusy ? 'Mengirim Email...' : 'Kirim Email Sekarang'}</span>
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal Konfirmasi & Catat Penolakan oleh TU */}
      <Modal
        open={Boolean(rejectTarget)}
        onClose={() => setRejectTarget(null)}
        title="Catat & Arsipkan Penolakan Pengajuan"
        subtitle={
          rejectTarget ? `${rejectTarget.nomor_pengajuan} · Unit ${rejectTarget.unit}` : undefined
        }
      >
        {rejectTarget && (
          <form onSubmit={handleAcknowledgeRejection} className="space-y-4">
            <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-4 space-y-2 text-xs">
              <div className="text-sm font-bold text-slate-900">{rejectTarget.nama_program}</div>
              <div className="text-rose-900">
                <span className="font-semibold">Alasan Penolakan:</span>{' '}
                {rejectTarget.catatan_kepsek ||
                  rejectTarget.catatan_kurikulum ||
                  rejectTarget.catatan_kesiswaan ||
                  '-'}
              </div>
              <div className="text-slate-600">
                Saldo pos RAPBS sebesar{' '}
                <span className="font-mono font-semibold">
                  {formatRupiah(rejectTarget.nominal_pengajuan)}
                </span>{' '}
                telah dikembalikan ke sisa pagu unit.
              </div>
            </div>

            {rejectTarget.lampiran.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5">
                  <Paperclip className="h-3.5 w-3.5" />
                  <span>Lampiran Dokumen ({rejectTarget.lampiran.length} berkas · tetap tersimpan)</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {rejectTarget.lampiran.map((f) => (
                    <button
                      key={f.dokumen_id}
                      type="button"
                      onClick={() => downloadProtectedFile(f.stored_name, f.nama_file, token)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-teal-700 hover:bg-teal-50"
                    >
                      <Download className="h-3 w-3" />
                      <span className="truncate max-w-[200px]">{f.nama_file}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <NoteHistoryPanel
              token={token}
              pengajuanId={rejectTarget.pengajuan_id}
              catatanTu={rejectTarget.catatan_tu}
              catatanKurikulum={rejectTarget.catatan_kurikulum}
              catatanKesiswaan={rejectTarget.catatan_kesiswaan}
              catatanKepsek={rejectTarget.catatan_kepsek}
              catatanYayasan={rejectTarget.catatan_yayasan}
            />

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Catatan Arsip TU (Opsional)
              </label>
              <textarea
                rows={2}
                value={catatanPenutupanTu}
                onChange={(e) => setCatatanPenutupanTu(e.target.value)}
                placeholder="Contoh: Penolakan telah diinformasikan ke pengusul dan diarsipkan TU..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={rejectBusy}
                className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                <Archive className="h-4 w-4" />
                <span>{rejectBusy ? 'Menyimpan...' : 'Catat & Tutup Pengajuan'}</span>
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal Konfirmasi Hapus Pengajuan / Usulan TU */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleteBusy) {
            setDeleteTarget(null);
            setDeleteLinkedUsulan(false);
          }
        }}
        title={
          deleteTarget?.kind === 'pengajuan'
            ? 'Hapus Data Pengajuan Resmi'
            : 'Hapus Usulan Program Masuk'
        }
        subtitle="Tindakan ini akan menghapus data dari SIPOSE dan menyinkronkan ulang ke Google Sheets."
        maxWidthClass="max-w-md"
      >
        {deleteTarget && (
          <div className="space-y-4">
            <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-4 space-y-1.5 text-xs">
              <div className="font-mono font-semibold text-rose-800">
                {deleteTarget.kind === 'pengajuan'
                  ? deleteTarget.item.nomor_pengajuan
                  : deleteTarget.item.usulan_id}{' '}
                · Unit {deleteTarget.item.unit}
              </div>
              <div className="text-sm font-bold text-slate-900">
                {deleteTarget.item.nama_program}
              </div>
              <div className="text-slate-700">
                Nominal:{' '}
                <span className="font-mono font-semibold">
                  {formatRupiah(
                    deleteTarget.kind === 'pengajuan'
                      ? deleteTarget.item.nominal_pengajuan
                      : deleteTarget.item.estimasi_biaya
                  )}
                </span>
              </div>
            </div>

            {deleteTarget.kind === 'pengajuan' ? (
              <div className="space-y-2.5 text-xs text-slate-600">
                <p>
                  Saldo pos RAPBS terkait akan otomatis dihitung ulang setelah pengajuan dihapus.
                </p>
                {deleteTarget.item.usulan_id && (
                  <label className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={deleteLinkedUsulan}
                      onChange={(e) => setDeleteLinkedUsulan(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                    />
                    <span className="text-slate-700">
                      {isFromExternalReferral(deleteTarget.item.usulan_id)
                        ? 'Sekaligus hapus Usulan Program asalnya dan kembalikan status rujukan eksternal (Portal Guru) menjadi "Terkirim".'
                        : 'Sekaligus hapus Usulan Program asalnya (jika tidak dicentang, usulan kembali ke Kotak Masuk TU).'}
                    </span>
                  </label>
                )}
              </div>
            ) : (
              <div className="space-y-2 text-xs text-slate-600">
                <p>Usulan program ini akan dihapus permanen dari Kotak Masuk Tata Usaha.</p>
                {isFromExternalReferral(deleteTarget.item.usulan_id) && (
                  <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
                    Karena usulan ini berasal dari rujukan eksternal (Portal Guru), status pada{' '}
                    <span className="font-mono font-semibold">USULAN_GURU</span> akan otomatis
                    dikembalikan ke status awal <span className="font-semibold">Terkirim</span>.
                  </p>
                )}
              </div>
            )}

            <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteLinkedUsulan(false);
                }}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={handleConfirmDelete}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                <Trash2 className="h-4 w-4" />
                <span>{deleteBusy ? 'Menghapus...' : 'Ya, Hapus'}</span>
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
