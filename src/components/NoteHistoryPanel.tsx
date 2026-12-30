import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Clock, MessageSquareText } from 'lucide-react';
import { apiRequest, formatDisplayDate, sortApprovalLogsDesc } from '../lib/api';
import type { ApprovalLogItem } from '../types/sipose';

interface NoteHistoryPanelProps {
  token: string;
  pengajuanId?: string;
  catatanTu?: string;
  catatanKurikulum?: string;
  catatanKesiswaan?: string;
  catatanKepsek?: string;
  catatanYayasan?: string;
  defaultOpen?: boolean;
}

type LevelKey = 'TU' | 'KURIKULUM' | 'KESISWAAN' | 'KEPALA SEKOLAH' | 'YAYASAN';

interface ChatBubbleStyle {
  label: string;
  short: string;
  alignClass: string;
  cardClass: string;
  badgeClass: string;
  avatarClass: string;
}

function getChatStyle(level: string): ChatBubbleStyle {
  const key = level.toUpperCase().trim() as LevelKey;
  if (key === 'TU') {
    return {
      label: 'Tata Usaha',
      short: 'TU',
      alignClass: 'mr-6 rounded-2xl rounded-tl-sm',
      cardClass: 'border-teal-200 bg-teal-50/90 text-teal-950',
      badgeClass: 'bg-teal-100 text-teal-800',
      avatarClass: 'bg-teal-700 text-white',
    };
  }
  if (key === 'KURIKULUM') {
    return {
      label: 'Kurikulum',
      short: 'KR',
      alignClass: 'ml-6 rounded-2xl rounded-tr-sm',
      cardClass: 'border-violet-200 bg-violet-50/90 text-violet-950',
      badgeClass: 'bg-violet-100 text-violet-800',
      avatarClass: 'bg-violet-600 text-white',
    };
  }
  if (key === 'KESISWAAN') {
    return {
      label: 'Kesiswaan',
      short: 'KS',
      alignClass: 'ml-6 rounded-2xl rounded-tr-sm',
      cardClass: 'border-teal-200 bg-teal-50/90 text-teal-950',
      badgeClass: 'bg-teal-100 text-teal-800',
      avatarClass: 'bg-teal-600 text-white',
    };
  }
  if (key === 'KEPALA SEKOLAH') {
    return {
      label: 'Kepala Sekolah',
      short: 'KP',
      alignClass: 'ml-6 rounded-2xl rounded-tr-sm',
      cardClass: 'border-amber-200 bg-amber-50/90 text-amber-950',
      badgeClass: 'bg-amber-100 text-amber-900',
      avatarClass: 'bg-amber-500 text-white',
    };
  }
  return {
    label: 'Yayasan',
    short: 'YY',
    alignClass: 'ml-6 rounded-2xl rounded-tr-sm',
    cardClass: 'border-indigo-200 bg-indigo-50/90 text-indigo-950',
    badgeClass: 'bg-indigo-100 text-indigo-800',
    avatarClass: 'bg-indigo-600 text-white',
  };
}

export function NoteHistoryPanel({
  token,
  pengajuanId,
  catatanTu,
  catatanKurikulum,
  catatanKesiswaan,
  catatanKepsek,
  catatanYayasan,
  defaultOpen = false,
}: NoteHistoryPanelProps) {
  const [logs, setLogs] = useState<ApprovalLogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(defaultOpen);

  useEffect(() => {
    setOpen(defaultOpen);
  }, [pengajuanId, defaultOpen]);

  useEffect(() => {
    if (!pengajuanId) {
      setLogs([]);
      return;
    }
    let active = true;
    setLoading(true);
    apiRequest<{ success: boolean; data: ApprovalLogItem[] }>(
      `/api/pengajuan/${pengajuanId}/logs`,
      { token }
    )
      .then((res) => {
        if (active) setLogs(res.data || []);
      })
      .catch(() => {
        if (active) setLogs([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [pengajuanId, token]);

  const chatMessages = useMemo(() => {
    if (logs.length > 0) {
      return sortApprovalLogsDesc(logs).map((l) => ({
        id: l.log_id,
        level: l.level_approval,
        sender: l.approver_nama,
        aksi: l.aksi,
        catatan: l.catatan,
        timestamp: l.timestamp,
      }));
    }

    const fallback: Array<{
      id: string;
      level: LevelKey;
      sender: string;
      aksi: string;
      catatan: string;
      timestamp: string;
    }> = [];

    if (catatanTu?.trim()) {
      fallback.push({
        id: 'fb-tu',
        level: 'TU',
        sender: 'Tata Usaha',
        aksi: 'CATATAN',
        catatan: catatanTu.trim(),
        timestamp: '-',
      });
    }
    if (catatanKurikulum?.trim()) {
      fallback.push({
        id: 'fb-kur',
        level: 'KURIKULUM',
        sender: 'Waka Kurikulum',
        aksi: 'CATATAN',
        catatan: catatanKurikulum.trim(),
        timestamp: '-',
      });
    }
    if (catatanKesiswaan?.trim()) {
      fallback.push({
        id: 'fb-kes',
        level: 'KESISWAAN',
        sender: 'Waka Kesiswaan',
        aksi: 'CATATAN',
        catatan: catatanKesiswaan.trim(),
        timestamp: '-',
      });
    }
    if (catatanKepsek?.trim()) {
      fallback.push({
        id: 'fb-kp',
        level: 'KEPALA SEKOLAH',
        sender: 'Kepala Sekolah',
        aksi: 'CATATAN',
        catatan: catatanKepsek.trim(),
        timestamp: '-',
      });
    }
    if (catatanYayasan?.trim()) {
      fallback.push({
        id: 'fb-yy',
        level: 'YAYASAN',
        sender: 'Yayasan',
        aksi: 'CATATAN',
        catatan: catatanYayasan.trim(),
        timestamp: '-',
      });
    }
    return fallback;
  }, [logs, catatanTu, catatanKurikulum, catatanKesiswaan, catatanKepsek, catatanYayasan]);

  if (!pengajuanId && chatMessages.length === 0) {
    return null;
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="w-full px-3.5 py-2.5 bg-slate-50 hover:bg-slate-100/80 transition-colors flex items-center justify-between gap-2 text-left"
      >
        <span className="inline-flex items-center gap-2 text-xs font-bold text-slate-800">
          <MessageSquareText className="h-3.5 w-3.5 text-teal-700 shrink-0" />
          <span>Riwayat Persetujuan</span>
          <span className="font-mono tabular-nums text-[11px] font-semibold text-slate-600 bg-white border border-slate-200 rounded-md px-1.5 py-0.5">
            {loading ? '...' : `${chatMessages.length} catatan`}
          </span>
        </span>
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700">
          <span>{open ? 'Sembunyikan' : 'Tampilkan'}</span>
          {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </span>
      </button>

      {open && (
        <div className="p-3.5 border-t border-slate-200 bg-slate-50/40">
          {loading && chatMessages.length === 0 ? (
            <div className="text-xs text-slate-500 py-2">Memuat riwayat persetujuan...</div>
          ) : chatMessages.length === 0 ? (
            <div className="text-xs text-slate-500 py-2">Belum ada catatan persetujuan.</div>
          ) : (
            <div className="flex flex-col gap-2.5 max-h-60 overflow-y-auto pr-1">
              {chatMessages.map((msg) => {
                const style = getChatStyle(msg.level);
                return (
                  <div
                    key={msg.id}
                    className={`border px-3.5 py-2.5 text-xs shadow-2xs ${style.alignClass} ${style.cardClass}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`inline-flex h-5 w-5 items-center justify-center rounded-md text-[10px] font-bold shrink-0 ${style.avatarClass}`}
                        >
                          {style.short}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-bold ${style.badgeClass}`}
                        >
                          {style.label}
                        </span>
                        <span className="font-semibold">{msg.sender}</span>
                        <span className="opacity-40">·</span>
                        <span className="font-mono text-[10px] font-semibold opacity-80">
                          {msg.aksi}
                        </span>
                      </div>
                      {msg.timestamp !== '-' && (
                        <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[11px] opacity-75 shrink-0">
                          <Clock className="h-3 w-3" />
                          {formatDisplayDate(msg.timestamp)}
                        </span>
                      )}
                    </div>
                    <div className="whitespace-pre-line leading-relaxed pl-6">{msg.catatan}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
