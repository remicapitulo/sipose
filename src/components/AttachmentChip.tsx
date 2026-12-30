import { Download, ExternalLink } from 'lucide-react';
import { downloadProtectedFile, getAttachmentDriveUrl } from '../lib/api';
import type { LampiranFile } from '../types/sipose';

interface AttachmentChipProps {
  file: LampiranFile;
  driveLinks?: Array<{ label: string; url: string; file_id: string }>;
  token: string;
  onNotify: (type: 'success' | 'error', text: string) => void;
  size?: 'sm' | 'xs';
}

export function AttachmentChip({
  file,
  driveLinks,
  token,
  onNotify,
  size = 'sm',
}: AttachmentChipProps) {
  const driveUrl = getAttachmentDriveUrl(file, driveLinks);
  const isXs = size === 'xs';
  const className = isXs
    ? 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-teal-700 hover:bg-teal-50 transition-colors'
    : 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-teal-700 hover:bg-teal-50 transition-colors';
  const iconClass = isXs ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 shrink-0';

  if (driveUrl) {
    return (
      <a
        href={driveUrl}
        target="_blank"
        rel="noopener noreferrer"
        title="Buka di Google Drive"
        className={className}
      >
        <ExternalLink className={iconClass} />
        <span className={isXs ? 'truncate max-w-[200px]' : 'truncate max-w-[260px]'}>
          {file.nama_file}
        </span>
      </a>
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        void downloadProtectedFile(file.stored_name, file.nama_file, token).catch((err) =>
          onNotify(
            'error',
            err instanceof Error
              ? err.message
              : 'Berkas lama tidak memiliki tautan Google Drive. Silakan unggah ulang melalui menu Tata Usaha.'
          )
        );
      }}
      title="Berkas lama belum memiliki tautan Google Drive"
      className={className}
    >
      <Download className={iconClass} />
      <span className={isXs ? 'truncate max-w-[200px]' : 'truncate max-w-[260px]'}>
        {file.nama_file}
      </span>
    </button>
  );
}
