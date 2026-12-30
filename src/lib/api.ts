import type { LampiranFile, PengajuanItem } from '../types/sipose';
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

export function sortApprovalLogsDesc<
  T extends {
    log_id: string;
    timestamp: string;
    aksi?: string;
    status_sebelum?: string;
    status_sesudah?: string;
  }
>(logs: T[]): T[] {
  if (logs.length <= 1) return [...logs];

  // 1. Group logs by parsed timestamp (ms). Entries without a valid date go last.
  const enriched = logs.map((item, idx) => ({
    item,
    idx,
    tsMs: parseSiposeDate(item.timestamp)?.tsMs ?? Number.NEGATIVE_INFINITY,
  }));

  const groups = new Map<number, typeof enriched>();
  for (const entry of enriched) {
    const bucket = groups.get(entry.tsMs);
    if (bucket) {
      bucket.push(entry);
    } else {
      groups.set(entry.tsMs, [entry]);
    }
  }

  const actionTieWeight = (aksi: string | undefined): number => {
    const a = String(aksi || '').toUpperCase();
    if (a.includes('EMAIL_YAYASAN_')) return 3;
    if (a === 'BALASAN_EMAIL_MASUK') return 4;
    if (a === 'ESKALASI_YAYASAN') return 2;
    return 1;
  };

  // Order each same-timestamp bucket oldest -> newest via status_sebelum/status_sesudah chain,
  // then reverse so newest is first.
  const orderBucketDesc = (bucket: typeof enriched): typeof enriched => {
    if (bucket.length <= 1) return bucket;

    const remaining = [...bucket];
    const chain: typeof enriched = [];

    // Prefer starting from an item whose status_sebelum isn't produced by another item in the bucket
    const producedStatuses = new Set<string>();
    for (const e of remaining) {
      const sBefore = String(e.item.status_sebelum || '').trim();
      const sAfter = String(e.item.status_sesudah || '').trim();
      if (sAfter && sAfter !== sBefore) producedStatuses.add(sAfter);
    }

    // Separate self-loop side effects (like EMAIL_YAYASAN_TERKIRIM where status doesn't change)
    const transitions = remaining.filter((e) => {
      const sBefore = String(e.item.status_sebelum || '').trim();
      const sAfter = String(e.item.status_sesudah || '').trim();
      return !sAfter || sBefore !== sAfter;
    });
    const sideEffects = remaining.filter((e) => {
      const sBefore = String(e.item.status_sebelum || '').trim();
      const sAfter = String(e.item.status_sesudah || '').trim();
      return Boolean(sAfter && sBefore === sAfter);
    });

    const pool = [...transitions];
    let guard = 0;
    while (pool.length > 0 && guard < 100) {
      guard += 1;
      const lastStatus =
        chain.length > 0 ? String(chain[chain.length - 1].item.status_sesudah || '').trim() : '';

      let nextIdx = -1;
      if (lastStatus) {
        nextIdx = pool.findIndex(
          (e) => String(e.item.status_sebelum || '').trim() === lastStatus
        );
      }
      if (nextIdx === -1) {
        nextIdx = pool.findIndex(
          (e) => !producedStatuses.has(String(e.item.status_sebelum || '').trim())
        );
      }
      if (nextIdx === -1) nextIdx = 0;

      const [picked] = pool.splice(nextIdx, 1);
      chain.push(picked);

      // Attach any self-loop side effects (e.g. EMAIL_YAYASAN_TERKIRIM) immediately after the step that entered that status
      const enteredStatus = String(picked.item.status_sesudah || '').trim();
      if (enteredStatus) {
        for (let i = sideEffects.length - 1; i >= 0; i--) {
          if (String(sideEffects[i].item.status_sebelum || '').trim() === enteredStatus) {
            const [se] = sideEffects.splice(i, 1);
            chain.push(se);
          }
        }
      }
    }

    // Append any unmatched side effects
    if (sideEffects.length > 0) {
      sideEffects.sort(
        (a, b) =>
          actionTieWeight(a.item.aksi) - actionTieWeight(b.item.aksi) || a.idx - b.idx
      );
      chain.push(...sideEffects);
    }

    return chain.reverse();
  };

  const sortedTimestamps = Array.from(groups.keys()).sort((a, b) => b - a);
  const result: T[] = [];
  for (const ts of sortedTimestamps) {
    const orderedBucket = orderBucketDesc(groups.get(ts)!);
    for (const entry of orderedBucket) {
      result.push(entry.item);
    }
  }
  return result;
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

  // Supports both:
  // 1) New format (server.ts): [2026-12-29 23:05:46 · Balasan Email · Pengirim] Isi pesan...
  // 2) Legacy format:          [2026-12-28 21:59:21] Balasan Email · Pengirim:\nIsi pesan...
  const headerRegex =
    /^\[(\d{2,4}[-/]\d{2}[-/]\d{2,4}[^·\]]*\s*·\s*[^\]]+)\][ \t]*|^\[(\d{2,4}[-/]\d{2}[-/]\d{2,4}[^\]]*)\][ \t]*([^\n:]+):[ \t]*/gm;
  const matches = [...text.matchAll(headerRegex)];

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    let timestamp = '';
    let header = '';

    if (match[1]) {
      const bracketContent = match[1].trim();
      const sepIdx = bracketContent.indexOf('·');
      if (sepIdx === -1) continue;
      timestamp = bracketContent.slice(0, sepIdx).trim();
      header = bracketContent.slice(sepIdx + 1).trim();
    } else {
      timestamp = (match[2] || '').trim();
      header = (match[3] || '').trim();
    }

    const emailMatch = header.match(/^Balasan Email\s*[·-]\s*(.+)$/i);
    if (!emailMatch) continue;

    const bodyStart = (match.index ?? 0) + match[0].length;
    const bodyEnd = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
    const body = text.slice(bodyStart, bodyEnd).trim();

    results.push({
      timestamp,
      sender: emailMatch[1].trim(),
      body,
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

export function getAttachmentDriveUrl(
  file: Pick<LampiranFile, 'stored_name' | 'nama_file'>,
  driveLinks?: Array<{ label: string; url: string; file_id: string }>
): string | null {
  const stored = String(file.stored_name || '').trim();
  const driveIdRegex = /^[a-zA-Z0-9_-]{10,}$/;
  const safeDriveUrlRegex = /^https:\/\/(drive|docs)\.google\.com\//i;

  if (stored.startsWith('drive:')) {
    const fileId = stored.slice('drive:'.length).trim();
    if (driveIdRegex.test(fileId)) {
      return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;
    }
  }

  if (Array.isArray(driveLinks) && driveLinks.length > 0) {
    const targetName = String(file.nama_file || '').trim().toLowerCase();
    const matched = driveLinks.find((link) => {
      const label = String(link?.label || '').trim().toLowerCase();
      const fileId = String(link?.file_id || '').trim();
      if (stored.startsWith('drive:') && fileId && fileId === stored.slice('drive:'.length).trim()) {
        return true;
      }
      return Boolean(targetName && label && label === targetName);
    });

    if (matched) {
      const rawUrl = String(matched.url || '').trim();
      if (safeDriveUrlRegex.test(rawUrl)) {
        return rawUrl;
      }
      const fallbackId = String(matched.file_id || '').trim();
      if (driveIdRegex.test(fallbackId)) {
        return `https://drive.google.com/file/d/${encodeURIComponent(fallbackId)}/view`;
      }
    }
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
  try {
    const res = await fetch(`/api/files/${encodeURIComponent(storedName)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const contentType = res.headers.get('content-type') || '';

    if (res.ok && !contentType.includes('text/html')) {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = originalName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      return;
    }

    if (contentType.includes('application/json')) {
      const errData = (await res.json().catch(() => null)) as { message?: string } | null;
      if (storedName.startsWith('drive:') && res.status >= 500) {
        await downloadFileViaGas(storedName, originalName);
        return;
      }
      throw new Error(errData?.message || 'Gagal mengunduh berkas lampiran.');
    }

    if (storedName.startsWith('drive:') || isLikelyStaticHost()) {
      await downloadFileViaGas(storedName, originalName);
      return;
    }

    throw new Error('Gagal mengunduh berkas lampiran.');
  } catch (err) {
    if (storedName.startsWith('drive:') && err instanceof TypeError) {
      await downloadFileViaGas(storedName, originalName);
      return;
    }
    throw err instanceof Error ? err : new Error('Gagal mengunduh berkas lampiran.');
  }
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
