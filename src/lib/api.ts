import type { PengajuanItem } from '../types/sipose';
import {
  downloadFileViaGas,
  isLikelyStaticHost,
  staticGasApiRequest,
} from './staticGasBackend';

const BULAN_SHORT_ID = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

export interface ParsedSiposeDate {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  hasTime: boolean;
  tsMs: number;
}

export function parseSiposeDate(raw: string | undefined | null): ParsedSiposeDate | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;

  // 1. ISO timestamp with timezone indicator (e.g. 2026-07-14T17:00:00.000Z or +07:00)
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const dt = new Date(s);
    if (!Number.isNaN(dt.getTime())) {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).formatToParts(dt);
      const get = (t: string) => Number(parts.find((p) => p.type === t)?.value || '0');
      const year = get('year');
      const month = get('month');
      const day = get('day');
      const hourRaw = get('hour');
      const hour = hourRaw === 24 ? 0 : hourRaw;
      const minute = get('minute');
      const second = get('second');
      const hasTime = !(hour === 0 && minute === 0 && second === 0);
      return { year, month, day, hour, minute, hasTime, tsMs: dt.getTime() };
    }
  }

  // 2. YYYY-MM-DD or YYYY-MM-DD HH:mm(:ss)
  const isoLocal = s.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/
  );
  if (isoLocal) {
    const year = Number(isoLocal[1]);
    const month = Number(isoLocal[2]);
    const day = Number(isoLocal[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const hasHourMin = isoLocal[4] !== undefined && isoLocal[5] !== undefined;
      const hour = Number(isoLocal[4] || 0);
      const minute = Number(isoLocal[5] || 0);
      const second = Number(isoLocal[6] || 0);
      const hasTime = hasHourMin && !(hour === 0 && minute === 0 && second === 0);
      const tsMs = new Date(year, month - 1, day, hour, minute, second).getTime();
      return { year, month, day, hour, minute, hasTime, tsMs };
    }
  }

  // 3. DD/MM/YYYY or DD/MM/YYYY HH:mm(:ss)
  const dmy = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[\s,]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/
  );
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const hasHourMin = dmy[4] !== undefined && dmy[5] !== undefined;
      const hour = Number(dmy[4] || 0);
      const minute = Number(dmy[5] || 0);
      const second = Number(dmy[6] || 0);
      const hasTime = hasHourMin && !(hour === 0 && minute === 0 && second === 0);
      const tsMs = new Date(year, month - 1, day, hour, minute, second).getTime();
      return { year, month, day, hour, minute, hasTime, tsMs };
    }
  }

  return null;
}

export function formatDisplayDate(
  raw: string | undefined | null,
  options: { includeTime?: boolean; showWib?: boolean; fallback?: string } = {}
): string {
  const { includeTime = true, showWib = true, fallback = '-' } = options;
  const s = String(raw ?? '').trim();
  if (!s) return fallback;
  const parsed = parseSiposeDate(s);
  if (!parsed) return s;

  const datePart = `${parsed.day} ${BULAN_SHORT_ID[parsed.month - 1] || parsed.month} ${parsed.year}`;
  if (!includeTime || !parsed.hasTime) return datePart;

  const timePart = `${String(parsed.hour).padStart(2, '0')}:${String(parsed.minute).padStart(2, '0')}`;
  return showWib ? `${datePart}, ${timePart} WIB` : `${datePart}, ${timePart}`;
}

export function formatDisplayDateParts(raw: string | undefined | null): {
  year: string;
  month: string;
  displayDate: string;
  displayTime: string;
  tsMs: number;
} {
  const s = String(raw ?? '').trim();
  const parsed = parseSiposeDate(s);
  if (!parsed) {
    return {
      year: '',
      month: '',
      displayDate: s || '-',
      displayTime: '',
      tsMs: 0,
    };
  }
  const datePart = `${parsed.day} ${BULAN_SHORT_ID[parsed.month - 1] || parsed.month} ${parsed.year}`;
  const timePart = parsed.hasTime
    ? `${String(parsed.hour).padStart(2, '0')}:${String(parsed.minute).padStart(2, '0')} WIB`
    : '';
  return {
    year: String(parsed.year),
    month: String(parsed.month),
    displayDate: datePart,
    displayTime: timePart,
    tsMs: parsed.tsMs,
  };
}

export function extractSiposeYearMonth(raw: string | undefined | null): {
  year: string;
  month: string;
} {
  const parsed = parseSiposeDate(raw);
  if (!parsed) return { year: '', month: '' };
  return {
    year: String(parsed.year),
    month: String(parsed.month).padStart(2, '0'),
  };
}

export function formatRupiah(amount: number | string | undefined | null): string {
  const num = typeof amount === 'number' ? amount : parseFloat(String(amount ?? 0));
  if (!Number.isFinite(num)) return 'Rp 0';
  return `Rp ${Math.round(num).toLocaleString('id-ID')}`;
}

export function formatCurrencyInput(raw: string | number | undefined | null): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  const cleaned = digits.replace(/^0+(?=\d)/, '');
  return cleaned.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function sanitizeCurrencyDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  return digits.replace(/^0+(?=\d)/, '');
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface YayasanDurationInfo {
  diffDays: number;
  label: string;
  sublabel: string;
  toneClass: string;
  badgeClass: string;
  dotClass: string;
  tooltip: string;
  startTsMs: number;
  isFromYayasan: boolean;
}

const MS_PER_DAY = 1000 * 60 * 60 * 24;

const TERMINAL_PENGAJUAN_STATUSES = new Set([
  'Disetujui Yayasan',
  'Ditolak Yayasan',
  'Ditolak Kepala Sekolah',
  'Ditolak Kurikulum',
  'Ditolak Kesiswaan',
]);

export function parseValidSiposeDate(raw: string | undefined | null): ParsedSiposeDate | null {
  const parsed = parseSiposeDate(raw);
  if (!parsed || parsed.year < 2020 || parsed.year > 2100) return null;
  return parsed;
}

export function isPengajuanSelesai(item: PengajuanItem): boolean {
  if (TERMINAL_PENGAJUAN_STATUSES.has(item.status_pengajuan)) return true;
  if (item.status_yayasan === 'SETUJU' || item.status_yayasan === 'TOLAK') return true;
  return false;
}

export function getYayasanDuration(
  item: PengajuanItem,
  options: { fallbackToPengajuanDate?: boolean } = {}
): YayasanDurationInfo | null {
  const { fallbackToPengajuanDate = false } = options;
  const yayasanStartRaw = item.tanggal_kirim_yayasan || item.email_yayasan_sent_at;
  const yayasanStart = parseValidSiposeDate(yayasanStartRaw);
  const startRaw = yayasanStart
    ? yayasanStartRaw
    : fallbackToPengajuanDate
    ? item.tanggal_pengajuan
    : '';
  const start = yayasanStart || (fallbackToPengajuanDate ? parseValidSiposeDate(item.tanggal_pengajuan) : null);
  if (!start) return null;

  const isDecided =
    item.status_pengajuan === 'Disetujui Yayasan' ||
    item.status_pengajuan === 'Ditolak Yayasan' ||
    item.status_yayasan === 'SETUJU' ||
    item.status_yayasan === 'TOLAK';

  const endParsed = isDecided ? parseValidSiposeDate(item.tanggal_keputusan_yayasan) : null;
  const startDayMs = new Date(start.year, start.month - 1, start.day).getTime();
  const now = new Date();
  const endDayMs = endParsed
    ? new Date(endParsed.year, endParsed.month - 1, endParsed.day).getTime()
    : new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

  const diffDays = Math.max(0, Math.floor((endDayMs - startDayMs) / MS_PER_DAY));
  const label = diffDays === 0 ? 'Hari ini' : `${diffDays} hari`;

  if (endParsed) {
    return {
      diffDays,
      label,
      sublabel: 'Selesai',
      toneClass: 'text-slate-700',
      badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
      dotClass: 'bg-slate-400',
      tooltip: `Dikirim ${formatDisplayDate(startRaw, { includeTime: false })} · Diputuskan ${formatDisplayDate(item.tanggal_keputusan_yayasan, { includeTime: false })}`,
      startTsMs: start.tsMs,
      isFromYayasan: Boolean(yayasanStart),
    };
  }

  const toneClass =
    diffDays > 7 ? 'text-rose-700' : diffDays >= 4 ? 'text-amber-700' : 'text-emerald-700';
  const badgeClass =
    diffDays > 7
      ? 'bg-rose-50 text-rose-700 border-rose-200'
      : diffDays >= 4
      ? 'bg-amber-50 text-amber-800 border-amber-200'
      : 'bg-emerald-50 text-emerald-700 border-emerald-200';
  const dotClass =
    diffDays > 7 ? 'bg-rose-500' : diffDays >= 4 ? 'bg-amber-500' : 'bg-emerald-500';
  const dateLabel = formatDisplayDate(startRaw, { includeTime: false });

  return {
    diffDays,
    label,
    sublabel: yayasanStart ? `Kirim Yayasan · ${dateLabel}` : `Diajukan · ${dateLabel}`,
    toneClass,
    badgeClass,
    dotClass,
    tooltip: yayasanStart
      ? `Berjalan sejak dikirim ke Yayasan (${dateLabel})`
      : `Berjalan sejak diajukan (${dateLabel})`,
    startTsMs: start.tsMs,
    isFromYayasan: Boolean(yayasanStart),
  };
}

export interface ParsedEmailReply {
  timestamp: string;
  sender: string;
  body: string;
}

export function extractEmailReplies(rawCatatan: string | undefined | null): ParsedEmailReply[] {
  const text = String(rawCatatan || '').trim();
  if (!text) return [];
  const results: ParsedEmailReply[] = [];
  const regex =
    /\[([^\]]+)\]\s*Balasan Email\s*[·-]\s*([^:\n]+):\s*\n([\s\S]*?)(?=\n{2,}\[[^\]]+\]|$)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    results.push({
      timestamp: match[1].trim(),
      sender: match[2].trim(),
      body: match[3].trim(),
    });
  }
  return results;
}

export function getGmailThreadUrl(
  threadId?: string | null,
  nomorPengajuan?: string | null
): string | null {
  const tid = String(threadId || '').trim();
  if (tid) {
    return `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(tid)}`;
  }
  const kode = String(nomorPengajuan || '').trim();
  if (kode) {
    return `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(kode)}`;
  }
  return null;
}

export async function apiRequest<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    token?: string | null;
    body?: unknown;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return staticGasApiRequest<T>(url, options);
  }

  const data = await res
    .json()
    .catch(() => ({ success: false, message: 'Respons server tidak valid.' }));
  if (!res.ok) {
    throw new Error(data.message || `Permintaan gagal (${res.status})`);
  }
  return data as T;
}

export async function downloadProtectedFile(
  storedName: string,
  originalName: string,
  token: string
): Promise<void> {
  if (storedName.startsWith('drive:') || isLikelyStaticHost()) {
    await downloadFileViaGas(storedName, originalName);
    return;
  }

  const res = await fetch(`/api/files/${encodeURIComponent(storedName)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error('Gagal mengunduh berkas lampiran.');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = originalName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function readFileAsBase64(file: File): Promise<{ name: string; base64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve({
        name: file.name,
        base64: String(reader.result || ''),
      });
    };
    reader.onerror = () => reject(new Error(`Gagal membaca file ${file.name}`));
    reader.readAsDataURL(file);
  });
}
