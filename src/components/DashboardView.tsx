import { useState } from 'react';
import {
  BarChart3,
  Building2,
  CheckCircle2,
  Clock,
  Coins,
  FileText,
  History,
  Landmark,
  Paperclip,
  Plus,
  Sparkles,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { formatRupiah, getYayasanDuration, isPengajuanSelesai } from '../lib/api';
import type { DashboardResponse, PengajuanItem, UserPublic, ViewKey } from '../types/sipose';
import { StatusTag, SumberDanaTag } from './StatusTag';

interface DashboardViewProps {
  user: UserPublic;
  data: DashboardResponse | null;
  pengajuanList?: PengajuanItem[];
  loading: boolean;
  onNavigate: (view: ViewKey) => void;
}

const CARD_SURFACE =
  'bg-white border border-slate-200/80 rounded-2xl shadow-[0_2px_10px_-3px_rgba(15,23,42,0.06)]';

export function DashboardView({
  user,
  data,
  pengajuanList = [],
  loading,
  onNavigate,
}: DashboardViewProps) {
  const [hoveredBar, setHoveredBar] = useState<'bos' | 'kas' | null>(null);

  if (loading && !data) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-56 rounded-3xl bg-slate-200/80" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-2xl bg-white border border-slate-200/80" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="h-48 rounded-2xl bg-white border border-slate-200/80" />
          <div className="h-48 rounded-2xl bg-white border border-slate-200/80" />
        </div>
      </div>
    );
  }

  const summary = data?.summary || {
    total: 0,
    kepsek: 0,
    yayasan: 0,
    setuju: 0,
    tolak: 0,
    revisi: 0,
    nominal: 0,
    disetujuiNom: 0,
  };

  const bos = data?.sumberDana.bos || { pagu: 0, terpakai: 0, sisa: 0 };
  const kas = data?.sumberDana.kas || { pagu: 0, terpakai: 0, sisa: 0 };
  const bosPct = bos.pagu > 0 ? Math.min(100, Math.round((bos.terpakai / bos.pagu) * 100)) : 0;
  const kasPct = kas.pagu > 0 ? Math.min(100, Math.round((kas.terpakai / kas.pagu) * 100)) : 0;

  const totalPagu = bos.pagu + kas.pagu;
  const totalTerpakai = bos.terpakai + kas.terpakai;
  const totalSisa = bos.sisa + kas.sisa;
  const totalSerapanPct =
    totalPagu > 0 ? Math.min(100, Math.round((totalTerpakai / totalPagu) * 100)) : 0;

  const maxChartVal = Math.max(bos.pagu, kas.pagu, bos.terpakai, kas.terpakai, 1);

  const initials = (user.nama || user.username || 'U')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join('');

  const kpis = [
    {
      label: 'Total Pengajuan',
      value: summary.total,
      sub: `${formatRupiah(summary.nominal)} diajukan`,
      icon: FileText,
      iconTone: 'bg-blue-50 text-blue-600 border-blue-100',
      valueTone: 'text-blue-700',
      subTone: 'text-blue-600/90',
    },
    {
      label: 'Review Kepala Sekolah',
      value: summary.kepsek,
      sub: summary.revisi > 0 ? `${summary.revisi} kembali/proses di TU` : 'Menunggu validasi unit',
      icon: UserCheck,
      iconTone: 'bg-amber-50 text-amber-600 border-amber-100',
      valueTone: 'text-amber-600',
      subTone: 'text-amber-700/90',
    },
    {
      label: 'Review Yayasan',
      value: summary.yayasan,
      sub: 'Menunggu otorisasi direksi',
      icon: Building2,
      iconTone: 'bg-violet-50 text-violet-600 border-violet-100',
      valueTone: 'text-violet-700',
      subTone: 'text-violet-600/90',
    },
    {
      label: 'Disetujui Yayasan',
      value: summary.setuju,
      sub: `${formatRupiah(summary.disetujuiNom)} disetujui`,
      icon: CheckCircle2,
      iconTone: 'bg-emerald-50 text-emerald-600 border-emerald-100',
      valueTone: 'text-emerald-600',
      subTone: 'text-emerald-700/90',
    },
  ];

  const canSeeTu = user.role === 'Super Admin' || user.role === 'TU';
  const canSeeLaporan = user.role === 'Super Admin';

  const sourceList = pengajuanList.length > 0 ? pengajuanList : data?.recentPengajuan || [];
  const ongoingTimeline = sourceList
    .filter((item) => !isPengajuanSelesai(item))
    .map((item) => ({
      item,
      duration: getYayasanDuration(item, { fallbackToPengajuanDate: true }),
    }))
    .sort((a, b) => {
      const tsA = a.duration?.startTsMs ?? Number.MAX_SAFE_INTEGER;
      const tsB = b.duration?.startTsMs ?? Number.MAX_SAFE_INTEGER;
      return tsA - tsB;
    })
    .slice(0, 8);

  return (
    <div className="space-y-6">
      {/* Portal-Guru Style Hero Welcome Banner */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#0F2F76] via-[#173F96] to-[#1D4ED8] p-6 sm:p-8 text-white shadow-[0_18px_40px_-16px_rgba(23,63,150,0.55)]">
        <div
          className="pointer-events-none absolute -top-24 -right-20 h-72 w-72 rounded-full bg-cyan-400/20 blur-3xl"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -bottom-24 left-1/4 h-64 w-64 rounded-full bg-blue-300/15 blur-3xl"
          aria-hidden="true"
        />

        <div className="relative z-10 flex flex-col xl:flex-row xl:items-center justify-between gap-6">
          {/* Left Hero Copy & Quick Shortcuts */}
          <div className="min-w-0 flex-1">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-white/15 border border-white/20 px-3 py-1 text-xs font-semibold text-blue-50">
              <Sparkles className="h-3.5 w-3.5 text-amber-300" />
              <span>Sistem Pengajuan &amp; Anggaran Sekolah</span>
            </div>

            <div className="mt-4 text-xs font-bold uppercase tracking-[0.14em] text-blue-200">
              SELAMAT DATANG,
            </div>
            <h1 className="mt-1 text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-white">
              {user.nama}
            </h1>

            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-blue-50">
              <span className="inline-flex items-center rounded-lg bg-white/10 border border-white/15 px-2.5 py-1 font-medium">
                {user.role}
              </span>
              <span className="inline-flex items-center rounded-lg bg-white/10 border border-white/15 px-2.5 py-1 font-medium">
                Unit {user.unit}
              </span>
              <span className="inline-flex items-center rounded-lg bg-white/10 border border-white/15 px-2.5 py-1 font-medium">
                {user.jabatan}
              </span>
            </div>

            <p className="mt-3.5 text-sm text-blue-100/90 max-w-2xl leading-relaxed">
              Pusat kendali pengajuan program kerja, pemantauan pagu RAPBS Dana BOS &amp; Kas
              Sekolah, serta persetujuan berjenjang TA{' '}
              {data?.settings.tahun_ajaran || '2026/2027'} secara transparan dan akuntabel.
            </p>

            {/* Quick Action Buttons inside Hero */}
            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => onNavigate('usulan')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-blue-800 shadow-sm hover:bg-blue-50 transition-colors whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Ajukan Program</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('riwayat')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/12 border border-white/20 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 transition-colors whitespace-nowrap"
              >
                <History className="h-3.5 w-3.5 text-cyan-300" />
                <span>Riwayat</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('rapbs')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/12 border border-white/20 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 transition-colors whitespace-nowrap"
              >
                <Wallet className="h-3.5 w-3.5 text-emerald-300" />
                <span>Master RAPBS</span>
              </button>
              {canSeeTu && (
                <button
                  type="button"
                  onClick={() => onNavigate('pengajuan')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white/12 border border-white/20 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 transition-colors whitespace-nowrap"
                >
                  <Paperclip className="h-3.5 w-3.5 text-amber-300" />
                  <span>Pengajuan</span>
                </button>
              )}
              {canSeeLaporan && (
                <button
                  type="button"
                  onClick={() => onNavigate('laporan')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white/12 border border-white/20 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 transition-colors whitespace-nowrap"
                >
                  <BarChart3 className="h-3.5 w-3.5 text-pink-300" />
                  <span>Laporan</span>
                </button>
              )}
            </div>
          </div>

          {/* Right Translucent Status Card inside Hero */}
          <div className="xl:w-80 shrink-0 rounded-2xl bg-white/10 border border-white/20 backdrop-blur-md p-5">
            <div className="flex items-center gap-3 mb-4">
              <div className="h-10 w-10 rounded-xl bg-blue-500/80 border border-white/25 text-white flex items-center justify-center font-bold text-sm shrink-0">
                {initials}
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-blue-200">
                  STATUS ANGGARAN RAPBS
                </div>
                <div className="text-sm font-bold text-white truncate">{user.nama}</div>
                <div className="text-[11px] text-blue-100/80 truncate">
                  {user.role} · Unit {user.unit}
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-blue-100">Serapan Total Anggaran</span>
                <span className="font-mono tabular-nums font-bold text-cyan-200">
                  {totalSerapanPct}%
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-white/15 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all duration-300"
                  style={{ width: `${totalSerapanPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] text-blue-100/90 font-mono tabular-nums pt-0.5">
                <span>{formatRupiah(totalTerpakai)} terpakai</span>
                <span className="text-emerald-300 font-semibold">
                  {totalSisa >= 0 ? 'Pagu Aman' : 'Over Pagu'}
                </span>
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-white/15 flex items-center justify-between text-[11px] text-blue-100">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
                Sisa: <strong className="font-mono text-white">{formatRupiah(totalSisa)}</strong>
              </span>
              <span className="font-mono tabular-nums text-blue-200">
                {summary.total} Dokumen
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 4 Bright Colorful KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <div
              key={kpi.label}
              className={`${CARD_SURFACE} p-5 flex items-center gap-4 transition-all duration-200 hover:border-blue-200 hover:shadow-md`}
            >
              <div
                className={`h-12 w-12 rounded-2xl border flex items-center justify-center shrink-0 ${kpi.iconTone}`}
              >
                <Icon className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-500">{kpi.label}</div>
                <div
                  className={`mt-1 text-2xl sm:text-3xl font-extrabold font-mono tabular-nums tracking-tight ${kpi.valueTone}`}
                >
                  {kpi.value}
                </div>
                <div className={`mt-0.5 text-[11.5px] font-medium truncate ${kpi.subTone}`}>
                  {kpi.sub}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Dana BOS & Kas Sekolah Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* BOS Card */}
        <div className={`${CARD_SURFACE} p-6`}>
          <div className="flex items-center justify-between gap-3 mb-5">
            <div className="flex items-center gap-3.5">
              <div className="h-11 w-11 rounded-2xl bg-emerald-50 border border-emerald-200/80 text-emerald-600 flex items-center justify-center shrink-0">
                <Coins className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">Alokasi Dana BOS</h2>
                <p className="text-xs text-slate-500">Bantuan Operasional Sekolah</p>
              </div>
            </div>
            <span className="font-mono tabular-nums text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1">
              Serapan {bosPct}%
            </span>
          </div>

          <div className="grid grid-cols-3 gap-4 py-4 border-y border-slate-100">
            <div>
              <div className="text-xs text-slate-500 mb-1">Total Pagu</div>
              <div className="text-sm sm:text-base font-bold text-slate-900 font-mono tabular-nums">
                {formatRupiah(bos.pagu)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 mb-1">Terpakai</div>
              <div className="text-sm sm:text-base font-bold text-rose-600 font-mono tabular-nums">
                {formatRupiah(bos.terpakai)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 mb-1">Sisa Saldo</div>
              <div className="text-sm sm:text-base font-bold text-emerald-600 font-mono tabular-nums">
                {formatRupiah(bos.sisa)}
              </div>
            </div>
          </div>

          <div className="mt-4">
            <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all duration-300"
                style={{ width: `${bosPct}%` }}
              />
            </div>
          </div>
        </div>

        {/* Kas Internal Card */}
        <div className={`${CARD_SURFACE} p-6`}>
          <div className="flex items-center justify-between gap-3 mb-5">
            <div className="flex items-center gap-3.5">
              <div className="h-11 w-11 rounded-2xl bg-blue-50 border border-blue-200/80 text-blue-600 flex items-center justify-center shrink-0">
                <Landmark className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">Kas Internal Sekolah</h2>
                <p className="text-xs text-slate-500">Dana Operasional Mandiri &amp; SPP</p>
              </div>
            </div>
            <span className="font-mono tabular-nums text-xs font-bold text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-2.5 py-1">
              Serapan {kasPct}%
            </span>
          </div>

          <div className="grid grid-cols-3 gap-4 py-4 border-y border-slate-100">
            <div>
              <div className="text-xs text-slate-500 mb-1">Total Pagu</div>
              <div className="text-sm sm:text-base font-bold text-slate-900 font-mono tabular-nums">
                {formatRupiah(kas.pagu)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 mb-1">Terpakai</div>
              <div className="text-sm sm:text-base font-bold text-rose-600 font-mono tabular-nums">
                {formatRupiah(kas.terpakai)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 mb-1">Sisa Saldo</div>
              <div className="text-sm sm:text-base font-bold text-blue-600 font-mono tabular-nums">
                {formatRupiah(kas.sisa)}
              </div>
            </div>
          </div>

          <div className="mt-4">
            <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 transition-all duration-300"
                style={{ width: `${kasPct}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Chart + Unit Breakdown Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Interactive Comparison Chart */}
        <div className={`lg:col-span-7 ${CARD_SURFACE} p-6`}>
          <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Rasio Serapan Anggaran Program
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Perbandingan Pagu Total terhadap Anggaran Terpakai
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-blue-600" />
                Pagu Total
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" />
                Terpakai
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-6 pt-2">
            {[
              { key: 'bos' as const, label: 'Dana BOS', pagu: bos.pagu, pakai: bos.terpakai },
              { key: 'kas' as const, label: 'Kas Sekolah', pagu: kas.pagu, pakai: kas.terpakai },
            ].map((group) => {
              const paguH = Math.max(8, Math.round((group.pagu / maxChartVal) * 180));
              const pakaiH = Math.max(6, Math.round((group.pakai / maxChartVal) * 180));
              const isHover = hoveredBar === group.key;
              return (
                <div
                  key={group.key}
                  onMouseEnter={() => setHoveredBar(group.key)}
                  onMouseLeave={() => setHoveredBar(null)}
                  className={`flex flex-col items-center rounded-2xl border p-4 transition-all ${
                    isHover
                      ? 'border-blue-200 bg-blue-50/40'
                      : 'border-slate-100 bg-slate-50/60 hover:bg-slate-50'
                  }`}
                >
                  <div className="h-48 w-full flex items-end justify-center gap-5 border-b border-slate-200/80 pb-2">
                    <div className="flex flex-col items-center gap-1.5">
                      <span className="text-[11px] font-mono tabular-nums text-slate-600 font-medium">
                        {Math.round(group.pagu / 1_000_000)} jt
                      </span>
                      <div
                        className="w-12 rounded-t-xl bg-gradient-to-t from-blue-700 to-cyan-500 transition-all duration-300 shadow-sm"
                        style={{ height: `${paguH}px` }}
                      />
                    </div>
                    <div className="flex flex-col items-center gap-1.5">
                      <span className="text-[11px] font-mono tabular-nums text-amber-700 font-semibold">
                        {Math.round(group.pakai / 1_000_000)} jt
                      </span>
                      <div
                        className="w-12 rounded-t-xl bg-gradient-to-t from-amber-600 to-orange-400 transition-all duration-300 shadow-sm"
                        style={{ height: `${pakaiH}px` }}
                      />
                    </div>
                  </div>
                  <div className="mt-3 text-sm font-bold text-slate-900">{group.label}</div>
                  <div className="text-xs font-mono tabular-nums text-slate-500 mt-0.5">
                    {isHover
                      ? `Sisa: ${formatRupiah(group.pagu - group.pakai)}`
                      : `Terpakai ${group.pagu > 0 ? Math.round((group.pakai / group.pagu) * 100) : 0}%`}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Unit Summary */}
        <div className={`lg:col-span-5 ${CARD_SURFACE} p-6 flex flex-col justify-between`}>
          <div>
            <h2 className="text-base font-bold text-slate-900">Serapan Anggaran Per Unit</h2>
            <p className="text-xs text-slate-500 mt-0.5 mb-5">
              Distribusi pagu dan jumlah pengajuan lintas jenjang
            </p>
            <div className="space-y-4">
              {(data?.unitSummary || []).map((u) => {
                const pct = u.pagu > 0 ? Math.min(100, Math.round((u.terpakai / u.pagu) * 100)) : 0;
                return (
                  <div key={u.unit} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-800">
                        Unit {u.unit} · {u.pengajuanCount} pengajuan
                      </span>
                      <span className="font-mono tabular-nums text-slate-600">
                        {formatRupiah(u.terpakai)} / {formatRupiah(u.pagu)}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 transition-all duration-300"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('rapbs')}
            className="mt-6 w-full rounded-xl border border-blue-200 bg-blue-50/70 py-2.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 transition-colors"
          >
            Kelola Pagu Master RAPBS
          </button>
        </div>
      </div>

      {/* Oldest Ongoing Submissions Timeline */}
      <div className={`${CARD_SURFACE} overflow-hidden`}>
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-xl bg-amber-50 border border-amber-200/80 text-amber-600 flex items-center justify-center shrink-0">
              <Clock className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-slate-900">
                  Lini Masa Pengajuan Berjalan
                </h2>
                <span className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-mono font-semibold text-slate-600 tabular-nums">
                  {ongoingTimeline.length} aktif
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Diurutkan dari pengajuan terlama yang belum diputuskan Yayasan
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('riwayat')}
            className="text-xs font-semibold text-blue-600 hover:text-blue-700 whitespace-nowrap"
          >
            Buka Monitoring Riwayat
          </button>
        </div>

        {ongoingTimeline.length === 0 ? (
          <div className="px-6 py-12 text-center text-slate-500 text-sm">
            Semua pengajuan telah selesai diputuskan. Tidak ada antrean yang sedang berjalan.
          </div>
        ) : (
          <div className="px-5 sm:px-6 py-5">
            <div className="relative pl-6 sm:pl-7 space-y-4">
              <div
                className="pointer-events-none absolute left-[7px] sm:left-[9px] top-2 bottom-2 w-px bg-slate-200"
                aria-hidden="true"
              />
              {ongoingTimeline.map(({ item, duration }) => (
                <div key={item.pengajuan_id} className="relative">
                  <span
                    className={`absolute -left-6 sm:-left-7 top-4 h-3.5 w-3.5 rounded-full ring-4 ring-white shadow-xs ${
                      duration?.dotClass || 'bg-slate-400'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="rounded-xl border border-slate-200/80 bg-slate-50/50 hover:bg-slate-50 hover:border-blue-200/80 p-3.5 sm:p-4 transition-colors">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-bold text-slate-800">
                            {item.nomor_pengajuan}
                          </span>
                          <span className="text-[11px] font-semibold text-slate-500">
                            · Unit {item.unit}
                          </span>
                          <SumberDanaTag sumber={item.sumber_dana} />
                        </div>
                        <div className="text-sm font-semibold text-slate-900 leading-snug">
                          {item.nama_program}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                          <StatusTag status={item.status_pengajuan} />
                          <span className="font-mono tabular-nums text-xs font-semibold text-slate-700">
                            {formatRupiah(item.nominal_pengajuan)}
                          </span>
                        </div>
                      </div>

                      {duration && (
                        <div
                          title={duration.tooltip}
                          className="sm:text-right shrink-0 flex sm:flex-col items-center sm:items-end gap-2 sm:gap-1"
                        >
                          <span
                            className={`inline-flex items-center rounded-lg border px-2.5 py-1 font-mono tabular-nums text-xs font-bold ${duration.badgeClass}`}
                          >
                            {duration.label}
                          </span>
                          <span className="text-[11px] text-slate-500 whitespace-nowrap">
                            {duration.sublabel}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
