import { CheckCircle2, Clock, RotateCcw, Send, XCircle } from 'lucide-react';
import type { SumberDanaType } from '../types/sipose';

export function StatusTag({ status }: { status: string }) {
  const lower = status.toLowerCase();

  if (lower.includes('ditolak')) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700 whitespace-nowrap">
        <XCircle className="h-3.5 w-3.5 shrink-0" />
        {status}
      </span>
    );
  }
  if (lower.includes('revisi') || lower.includes('pending')) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 whitespace-nowrap">
        <RotateCcw className="h-3.5 w-3.5 shrink-0" />
        {status}
      </span>
    );
  }
  if (
    lower.includes('disetujui kepala sekolah') ||
    lower.includes('disetujui kurikulum') ||
    lower.includes('disetujui kesiswaan') ||
    lower.includes('menunggu tu')
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-teal-200 bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800 whitespace-nowrap">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        {status}
      </span>
    );
  }
  if (lower.includes('kurikulum')) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-violet-200 bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-800 whitespace-nowrap">
        <Clock className="h-3.5 w-3.5 shrink-0" />
        {status}
      </span>
    );
  }
  if (lower.includes('kesiswaan')) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-teal-200 bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800 whitespace-nowrap">
        <Clock className="h-3.5 w-3.5 shrink-0" />
        {status}
      </span>
    );
  }
  if (lower.includes('disetujui')) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        {status}
      </span>
    );
  }
  if (lower.includes('yayasan')) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-800 whitespace-nowrap">
        <Clock className="h-3.5 w-3.5 shrink-0" />
        {status}
      </span>
    );
  }
  if (lower.includes('dikirim') || lower.includes('diteruskan')) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-teal-200 bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-700 whitespace-nowrap">
        <Send className="h-3.5 w-3.5 shrink-0" />
        {status}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 whitespace-nowrap">
      <Clock className="h-3.5 w-3.5 shrink-0" />
      {status}
    </span>
  );
}

export function SumberDanaTag({ sumber }: { sumber: SumberDanaType | string }) {
  if (sumber === 'BOS') {
    return (
      <span className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
        Dana BOS
      </span>
    );
  }
  if (sumber === 'SHARING' || sumber === 'BOS + Kas') {
    return (
      <span className="inline-flex items-center rounded-md border border-violet-200 bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700 whitespace-nowrap">
        Sharing BOS + Kas
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700 whitespace-nowrap">
      Kas Sekolah
    </span>
  );
}
