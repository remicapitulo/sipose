import { useState, FormEvent } from 'react';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  FileCheck2,
  Lock,
  Send,
  ShieldCheck,
  User,
  Wallet,
} from 'lucide-react';
import { AppFooter } from './AppFooter';
import { apiRequest } from '../lib/api';
import type { UserPublic } from '../types/sipose';

interface LoginViewProps {
  initialized: boolean;
  namaSekolah?: string;
  namaYayasan?: string;
  tahunAjaran?: string;
  onAuthenticated: (token: string, user: UserPublic) => void;
}

const WORKFLOW_STEPS = [
  {
    step: '01',
    title: 'Usulan Program Unit',
    desc: 'Waka dan koordinator menyusun program kerja serta estimasi anggaran BOS atau Kas.',
    icon: Send,
    tone: 'bg-teal-500/15 text-teal-300 border-teal-400/30',
  },
  {
    step: '02',
    title: 'Verifikasi Tata Usaha',
    desc: 'TU memetakan pos pagu RAPBS, nominal riil, dan mengunggah dokumen RAB/proposal.',
    icon: Wallet,
    tone: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30',
  },
  {
    step: '03',
    title: 'Review Berjenjang',
    desc: 'Kurikulum, Kesiswaan, dan Kepala Sekolah meninjau kelayakan sebelum dikembalikan ke TU.',
    icon: FileCheck2,
    tone: 'bg-amber-500/15 text-amber-300 border-amber-400/30',
  },
  {
    step: '04',
    title: 'Otorisasi Yayasan',
    desc: 'Dewan yayasan menetapkan nominal persetujuan final dan sinkronisasi saldo pagu.',
    icon: Building2,
    tone: 'bg-sky-500/15 text-sky-300 border-sky-400/30',
  },
];

export function LoginView({
  initialized,
  namaSekolah = 'SMPIT PONDOK DUTA',
  namaYayasan = 'Yayasan Perguruan Islam Pondok Duta',
  tahunAjaran = '2026/2027',
  onAuthenticated,
}: LoginViewProps) {
  const [isSetupMode, setIsSetupMode] = useState(!initialized);
  const [username, setUsername] = useState(initialized ? '' : 'admin');
  const [nama, setNama] = useState('Super Admin Yayasan');
  const [email, setEmail] = useState('admin@sekolah.sch.id');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMsg('');
    setLoading(true);
    try {
      if (isSetupMode) {
        const res = await apiRequest<{ success: boolean; token: string; user: UserPublic }>(
          '/api/auth/bootstrap',
          {
            method: 'POST',
            body: { nama, username, email, password },
          }
        );
        onAuthenticated(res.token, res.user);
      } else {
        const res = await apiRequest<{ success: boolean; token: string; user: UserPublic }>(
          '/api/auth/login',
          {
            method: 'POST',
            body: { username, password },
          }
        );
        onAuthenticated(res.token, res.user);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Terjadi kesalahan saat masuk.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F3F7FD] bg-[radial-gradient(ellipse_at_top,_rgba(37,99,235,0.10),transparent_60%)] flex flex-col items-center justify-center p-4 lg:p-8">
      <div className="w-full max-w-6xl bg-white border border-slate-200/80 rounded-3xl shadow-[0_24px_60px_-15px_rgba(15,23,42,0.14)] overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        {/* Left Dark Executive Editorial Panel */}
        <div className="lg:col-span-7 relative bg-gradient-to-br from-[#071124] via-[#0B1C3D] to-[#112A5A] text-slate-200 p-8 lg:p-12 flex flex-col justify-between overflow-hidden">
          <div
            className="pointer-events-none absolute -top-24 -left-24 h-80 w-80 rounded-full bg-blue-500/20 blur-3xl"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute -bottom-24 -right-24 h-80 w-80 rounded-full bg-cyan-500/15 blur-3xl"
            aria-hidden="true"
          />

          <div className="relative z-10">
            <div className="flex items-center gap-3.5 mb-8">
              <div className="h-11 w-11 rounded-xl bg-gradient-to-br from-blue-500 to-cyan-500 text-white flex items-center justify-center shadow-lg shadow-blue-950/50 ring-1 ring-white/20">
                <ShieldCheck className="h-6 w-6" />
              </div>
              <div>
                <div className="font-bold text-lg tracking-tight text-white">SIPOSE</div>
                <div className="text-xs text-slate-400">
                  {namaSekolah}
                  {namaYayasan ? ` · ${namaYayasan}` : ''}
                </div>
              </div>
            </div>

            <h1 className="text-3xl lg:text-4xl font-bold tracking-tight text-white text-balance leading-tight mb-4">
              Pengajuan Anggaran Sekolah yang Transparan &amp; Terintegrasi
            </h1>
            <p className="text-slate-300 text-[15px] leading-relaxed max-w-xl mb-10">
              Kelola usulan program kerja, kendali pagu RAPBS dana BOS &amp; Kas Sekolah, serta
              persetujuan berjenjang mulai dari Tata Usaha hingga Yayasan dalam satu ruang kerja
              yang rapi.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {WORKFLOW_STEPS.map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.step}
                    className="bg-white/[0.04] border border-white/[0.09] backdrop-blur-sm rounded-2xl p-4 transition-colors hover:bg-white/[0.06]"
                  >
                    <div className="flex items-center justify-between mb-2.5">
                      <span
                        className={`inline-flex items-center justify-center h-8 w-8 rounded-lg border ${item.tone}`}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      <span className="font-mono text-xs font-semibold text-slate-500 tabular-nums">
                        {item.step}
                      </span>
                    </div>
                    <h3 className="text-sm font-semibold text-white mb-1">{item.title}</h3>
                    <p className="text-xs text-slate-400 leading-relaxed">{item.desc}</p>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="relative z-10 mt-10 pt-6 border-t border-white/[0.1] flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-400">
            <span>Tahun Anggaran {tahunAjaran}</span>
            <span aria-hidden="true">·</span>
            <span>Unit TK, SD, SMP &amp; SMA</span>
            <span aria-hidden="true">·</span>
            <span>Audit Log &amp; Lampiran Terpadu</span>
          </div>
        </div>

        {/* Right Crisp White Form Panel */}
        <div className="lg:col-span-5 p-8 lg:p-12 flex flex-col justify-center bg-white">
          <div className="mb-7">
            <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-blue-600 mb-1.5">
              Portal Akses Terpadu
            </div>
            <h2 className="text-2xl font-bold text-slate-900 tracking-tight mb-1.5">
              {isSetupMode ? 'Aktivasi Awal Sistem' : 'Masuk ke SIPOSE'}
            </h2>
            <p className="text-sm text-slate-500">
              {isSetupMode
                ? 'Buat kata sandi Super Admin untuk mengamankan akses aplikasi sebelum digunakan.'
                : 'Gunakan akun unit sekolah atau direksi yayasan yang telah terdaftar.'}
            </p>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700"
            >
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {isSetupMode && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Nama Lengkap Admin
                  </label>
                  <input
                    type="text"
                    value={nama}
                    onChange={(e) => setNama(e.target.value)}
                    required
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Email Administrator
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Username</label>
              <div className="relative">
                <User className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Masukkan username Anda"
                  required
                  className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                {isSetupMode ? 'Buat Password Awal (min. 6 karakter)' : 'Password'}
              </label>
              <div className="relative">
                <Lock className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  minLength={isSetupMode ? 6 : 1}
                  required
                  className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-blue-500 px-4 py-3 text-sm font-semibold text-white shadow-md shadow-blue-600/20 hover:from-blue-700 hover:to-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 transition-all disabled:opacity-60 whitespace-nowrap"
            >
              {loading ? (
                <span>Memproses...</span>
              ) : isSetupMode ? (
                <>
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Aktifkan &amp; Masuk Sistem</span>
                </>
              ) : (
                <>
                  <span>Masuk ke Sistem</span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </form>

          {initialized && isSetupMode && (
            <button
              type="button"
              onClick={() => setIsSetupMode(false)}
              className="mt-4 text-xs font-medium text-teal-700 hover:text-teal-800 text-left"
            >
              Sudah memiliki akun? Kembali ke halaman login
            </button>
          )}
        </div>
      </div>
      <AppFooter namaSekolah={namaSekolah} compact />
    </div>
  );
}
