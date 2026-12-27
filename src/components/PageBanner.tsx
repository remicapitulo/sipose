import { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export type BannerTone =
  | 'ocean'
  | 'amber'
  | 'emerald'
  | 'violet'
  | 'teal'
  | 'indigo'
  | 'royal'
  | 'rapbs'
  | 'plum'
  | 'sky'
  | 'cobalt';

const TONE_CLASSES: Record<BannerTone, { bg: string; glow1: string; glow2: string; eyebrow: string }> = {
  ocean: {
    bg: 'from-[#0E4D64] via-[#0284C7] to-[#06B6D4]',
    glow1: 'bg-cyan-300/20',
    glow2: 'bg-sky-400/20',
    eyebrow: 'text-cyan-100',
  },
  amber: {
    bg: 'from-[#78350F] via-[#B45309] to-[#D97706]',
    glow1: 'bg-amber-300/20',
    glow2: 'bg-orange-400/20',
    eyebrow: 'text-amber-200',
  },
  emerald: {
    bg: 'from-[#064E3B] via-[#059669] to-[#10B981]',
    glow1: 'bg-emerald-300/20',
    glow2: 'bg-teal-400/20',
    eyebrow: 'text-emerald-100',
  },
  violet: {
    bg: 'from-[#4C1D95] via-[#6D28D9] to-[#8B5CF6]',
    glow1: 'bg-violet-300/20',
    glow2: 'bg-fuchsia-400/20',
    eyebrow: 'text-violet-100',
  },
  teal: {
    bg: 'from-[#115E59] via-[#0D9488] to-[#14B8A6]',
    glow1: 'bg-teal-300/20',
    glow2: 'bg-emerald-400/20',
    eyebrow: 'text-teal-100',
  },
  indigo: {
    bg: 'from-[#1E1B4B] via-[#3730A3] to-[#4F46E5]',
    glow1: 'bg-indigo-300/20',
    glow2: 'bg-blue-400/20',
    eyebrow: 'text-indigo-200',
  },
  royal: {
    bg: 'from-[#0F172A] via-[#1E3A8A] to-[#2563EB]',
    glow1: 'bg-blue-400/20',
    glow2: 'bg-indigo-400/20',
    eyebrow: 'text-blue-200',
  },
  rapbs: {
    bg: 'from-[#065F46] via-[#0D9488] to-[#0891B2]',
    glow1: 'bg-emerald-300/20',
    glow2: 'bg-cyan-400/20',
    eyebrow: 'text-emerald-100',
  },
  plum: {
    bg: 'from-[#581C87] via-[#9333EA] to-[#DB2777]',
    glow1: 'bg-fuchsia-300/20',
    glow2: 'bg-pink-400/20',
    eyebrow: 'text-fuchsia-100',
  },
  sky: {
    bg: 'from-[#0C4A6E] via-[#0284C7] to-[#38BDF8]',
    glow1: 'bg-sky-300/25',
    glow2: 'bg-blue-400/20',
    eyebrow: 'text-sky-100',
  },
  cobalt: {
    bg: 'from-[#1E293B] via-[#1D4ED8] to-[#3B82F6]',
    glow1: 'bg-blue-400/20',
    glow2: 'bg-sky-400/20',
    eyebrow: 'text-blue-100',
  },
};

interface PageBannerProps {
  tone: BannerTone;
  eyebrow: string;
  title: string;
  description: ReactNode;
  icon: LucideIcon;
  actions?: ReactNode;
}

export function PageBanner({
  tone,
  eyebrow,
  title,
  description,
  icon: Icon,
  actions,
}: PageBannerProps) {
  const style = TONE_CLASSES[tone];
  return (
    <div
      className={`relative overflow-hidden rounded-3xl bg-gradient-to-r ${style.bg} px-6 py-6 sm:px-8 sm:py-7 text-white shadow-[0_14px_34px_-14px_rgba(15,23,42,0.35)]`}
    >
      <div
        className={`pointer-events-none absolute -top-16 -right-12 h-56 w-56 rounded-full blur-3xl ${style.glow1}`}
        aria-hidden="true"
      />
      <div
        className={`pointer-events-none absolute -bottom-20 left-1/3 h-48 w-48 rounded-full blur-3xl ${style.glow2}`}
        aria-hidden="true"
      />

      <div className="relative z-10 flex flex-col md:flex-row md:items-center md:justify-between gap-5">
        <div className="min-w-0">
          <div className={`inline-flex items-center gap-1.5 text-xs font-semibold ${style.eyebrow}`}>
            <Icon className="h-3.5 w-3.5 shrink-0" />
            <span>{eyebrow}</span>
          </div>
          <h1 className="mt-1.5 text-2xl sm:text-3xl font-extrabold tracking-tight text-white leading-tight">
            {title}
          </h1>
          <p className="mt-1.5 text-sm text-white/85 leading-relaxed max-w-2xl">{description}</p>
        </div>

        {actions && <div className="flex flex-wrap items-center gap-2.5 shrink-0">{actions}</div>}
      </div>
    </div>
  );
}
