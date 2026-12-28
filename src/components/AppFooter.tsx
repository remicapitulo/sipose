import { useEffect, useState } from 'react';
import { ExternalLink, Mail, MessageCircle, X } from 'lucide-react';

interface AppFooterProps {
  namaSekolah?: string;
  compact?: boolean;
}

const APP_NAME = 'SIPOSE — Sistem Pengajuan Online Sekolah';
const APP_RELEASE_YEAR = '2026';
const APP_VERSION = 'v1.0.0';
const DEVELOPER_NAME = 'Abu Haripin';
const DEVELOPER_WHATSAPP_DISPLAY = '0853-1099-9527';
const DEVELOPER_WHATSAPP_URL = 'https://wa.me/6285310999527';
const DEVELOPER_EMAIL = 'abuharipin@gmail.com';

export function AppFooter({ namaSekolah = 'SMPIT PONDOK DUTA', compact = false }: AppFooterProps) {
  const [contactOpen, setContactOpen] = useState(false);

  useEffect(() => {
    if (!contactOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setContactOpen(false);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [contactOpen]);

  return (
    <>
      <footer
        className={
          compact
            ? 'mt-5 w-full max-w-5xl px-2 text-center text-[11px] text-slate-500'
            : 'mt-auto border-t border-slate-200/80 bg-white/80 backdrop-blur-xs px-4 lg:px-7 py-4'
        }
      >
        <div
          className={
            compact
              ? 'flex flex-col sm:flex-row items-center justify-center gap-x-2.5 gap-y-1 flex-wrap'
              : 'max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500'
          }
        >
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-x-2 gap-y-1">
            <span className="font-medium text-slate-600">
              &copy; {APP_RELEASE_YEAR} {namaSekolah}
            </span>
            <span className="hidden sm:inline text-slate-300">|</span>
            <span>{APP_NAME}</span>
            <span className="text-slate-300">·</span>
            <span className="font-mono text-[11px] text-slate-500">{APP_VERSION}</span>
          </div>

          <div className="flex items-center gap-1.5">
            <span>Dibuat Oleh:</span>
            <button
              type="button"
              onClick={() => setContactOpen(true)}
              className="font-semibold text-blue-600 hover:text-blue-700 hover:underline underline-offset-2 transition-colors cursor-pointer"
            >
              {DEVELOPER_NAME}
            </button>
          </div>
        </div>
      </footer>

      {contactOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/65 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="hubungi-pengembang-title"
          onClick={() => setContactOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-700/80 bg-[#0B172A] p-6 text-slate-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="hubungi-pengembang-title"
                  className="text-lg font-bold text-white tracking-tight"
                >
                  Hubungi Pengembang
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  {DEVELOPER_NAME} · Jasa Pembuatan Aplikasi Web &amp; PWA
                </p>
              </div>
              <button
                type="button"
                onClick={() => setContactOpen(false)}
                aria-label="Tutup popup pengembang"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-4 text-sm leading-relaxed text-slate-300">
              Tertarik memesan aplikasi web, sistem SPMB sekolah, atau sistem manajemen lainnya?
              Silakan pilih saluran komunikasi berikut:
            </p>

            <div className="mt-5 space-y-3">
              <a
                href={DEVELOPER_WHATSAPP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-3.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3.5 hover:bg-emerald-500/20 hover:border-emerald-400/60 transition-colors"
              >
                <div className="h-10 w-10 rounded-xl bg-emerald-500 text-white flex items-center justify-center shrink-0">
                  <MessageCircle className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-emerald-400">Chat via WhatsApp</div>
                  <div className="text-xs font-mono text-white mt-0.5">
                    {DEVELOPER_WHATSAPP_DISPLAY}
                  </div>
                </div>
                <ExternalLink className="h-4 w-4 text-emerald-400 shrink-0" />
              </a>

              <a
                href={`mailto:${DEVELOPER_EMAIL}`}
                className="flex items-center gap-3.5 rounded-xl border border-sky-500/50 bg-sky-500/10 px-4 py-3.5 hover:bg-sky-500/20 hover:border-sky-400/70 transition-colors"
              >
                <div className="h-10 w-10 rounded-xl bg-sky-500 text-white flex items-center justify-center shrink-0">
                  <Mail className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-sky-400">Kirim Email</div>
                  <div className="text-xs text-white mt-0.5 truncate">{DEVELOPER_EMAIL}</div>
                </div>
                <ExternalLink className="h-4 w-4 text-sky-400 shrink-0" />
              </a>
            </div>

            <div className="mt-6 flex justify-center">
              <button
                type="button"
                onClick={() => setContactOpen(false)}
                className="rounded-lg px-5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 hover:text-white transition-colors"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
