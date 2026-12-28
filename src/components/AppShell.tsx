import { ReactNode, useState } from 'react';
import {
  Award,
  BarChart3,
  BookOpenCheck,
  Building2,
  ChevronLeft,
  ChevronRight,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Send,
  Settings,
  ShieldCheck,
  UserCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type { UserPublic, ViewKey } from '../types/sipose';
import { AppFooter } from './AppFooter';

interface NavItemConfig {
  key: ViewKey;
  label: string;
  icon: typeof LayoutDashboard;
  iconColor: string;
  visibleFor?: (user: UserPublic) => boolean;
  badgeCount?: number;
}

interface AppShellProps {
  user: UserPublic;
  activeView: ViewKey;
  onSelectView: (view: ViewKey) => void;
  onLogout: () => void;
  tahunAjaran: string;
  namaSekolah: string;
  queueCounts: {
    tu: number;
    kurikulum: number;
    kesiswaan: number;
    kepsek: number;
    yayasan: number;
  };
  children: ReactNode;
}

export function AppShell({
  user,
  activeView,
  onSelectView,
  onLogout,
  tahunAjaran,
  namaSekolah,
  queueCounts,
  children,
}: AppShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [desktopOpen, setDesktopOpen] = useState(true);

  const roleLower = String(user.role || '').toLowerCase();
  const jabatanLower = String(user.jabatan || '').toLowerCase();

  const allNavItems: NavItemConfig[] = [
    { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, iconColor: 'text-sky-400' },
    {
      key: 'riwayat',
      label: 'Riwayat Pengajuan',
      icon: History,
      iconColor: 'text-cyan-400',
    },
    {
      key: 'usulan',
      label: 'Usulan Program',
      icon: Send,
      iconColor: 'text-amber-400',
    },
    {
      key: 'pengajuan',
      label: 'Pengajuan',
      icon: Paperclip,
      iconColor: 'text-emerald-400',
      visibleFor: (u) => u.role === 'Super Admin' || u.role === 'TU',
      badgeCount: queueCounts.tu,
    },
    {
      key: 'review-kurikulum',
      label: 'Review Kurikulum',
      icon: BookOpenCheck,
      iconColor: 'text-violet-400',
      visibleFor: (u) =>
        u.role === 'Super Admin' ||
        roleLower.includes('kurikulum') ||
        jabatanLower.includes('kurikulum'),
      badgeCount: queueCounts.kurikulum,
    },
    {
      key: 'review-kesiswaan',
      label: 'Review Kesiswaan',
      icon: Award,
      iconColor: 'text-teal-400',
      visibleFor: (u) =>
        u.role === 'Super Admin' ||
        roleLower.includes('kesiswaan') ||
        jabatanLower.includes('kesiswaan'),
      badgeCount: queueCounts.kesiswaan,
    },
    {
      key: 'review-kepsek',
      label: 'Review Kepsek',
      icon: UserCheck,
      iconColor: 'text-indigo-400',
      visibleFor: (u) =>
        u.role === 'Super Admin' ||
        u.role === 'Kepala Sekolah' ||
        jabatanLower.includes('kepala sekolah'),
      badgeCount: queueCounts.kepsek,
    },
    {
      key: 'review-yayasan',
      label: 'Review Yayasan',
      icon: Building2,
      iconColor: 'text-blue-400',
      visibleFor: (u) =>
        u.role === 'Super Admin' ||
        u.role === 'Yayasan' ||
        jabatanLower.includes('yayasan'),
      badgeCount: queueCounts.yayasan,
    },
    { key: 'rapbs', label: 'Master RAPBS', icon: Wallet, iconColor: 'text-emerald-400' },
    {
      key: 'laporan',
      label: 'Laporan Keuangan',
      icon: BarChart3,
      iconColor: 'text-pink-400',
      visibleFor: (u) => u.role === 'Super Admin',
    },
    {
      key: 'users',
      label: 'User Management',
      icon: Users,
      iconColor: 'text-sky-400',
      visibleFor: (u) => u.role === 'Super Admin',
    },
    {
      key: 'pengaturan',
      label: 'Pengaturan',
      icon: Settings,
      iconColor: 'text-slate-300',
      visibleFor: (u) => u.role === 'Super Admin' || u.role === 'Kepala Sekolah',
    },
  ];

  const visibleNav = allNavItems.filter(
    (item) => !item.visibleFor || item.visibleFor(user)
  );

  const activeItem = visibleNav.find((n) => n.key === activeView) || visibleNav[0];
  const initials = (user.nama || user.username || 'U')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join('');

  function handleSelect(key: ViewKey) {
    onSelectView(key);
    setMobileOpen(false);
  }

  return (
    <div className="min-h-screen bg-[#F5F7FB] flex">
      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[2px] lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Portal-Guru Style Stationary Dark Navy Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 h-screen w-64 bg-[#071124] border-r border-slate-800/80 text-slate-300 flex flex-col transition-all duration-200 lg:sticky lg:top-0 lg:h-screen lg:shrink-0 lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        } ${desktopOpen ? 'lg:w-64' : 'lg:w-[76px]'}`}
      >
        {/* Brand Header */}
        <div
          className={`h-16 border-b border-white/[0.08] flex items-center shrink-0 ${
            desktopOpen ? 'px-4 justify-between' : 'px-4 justify-between lg:px-0 lg:justify-center'
          }`}
        >
          <button
            type="button"
            onClick={() => handleSelect('dashboard')}
            className="flex items-center gap-3 text-left rounded-xl focus:outline-none min-w-0 cursor-pointer"
          >
            <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 text-white flex items-center justify-center shrink-0 shadow-md shadow-blue-950/60 ring-1 ring-white/20">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div className={`min-w-0 ${desktopOpen ? '' : 'lg:hidden'}`}>
              <div className="font-bold text-[15px] text-white tracking-tight leading-none">
                SIPOSE
              </div>
              <div className="text-[11px] text-slate-400 mt-1 truncate">{namaSekolah}</div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setDesktopOpen((prev) => !prev)}
            title={desktopOpen ? 'Perkecil menu sidebar' : 'Perluas menu sidebar'}
            aria-label={desktopOpen ? 'Perkecil menu sidebar' : 'Perluas menu sidebar'}
            className="hidden lg:inline-flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white transition-colors"
          >
            {desktopOpen ? (
              <ChevronLeft className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="lg:hidden rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white transition-colors"
            aria-label="Tutup navigasi"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 overflow-y-auto sidebar-scroll px-3 py-4 space-y-1">
          {desktopOpen && (
            <div className="px-3 pb-2 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
              Menu Utama
            </div>
          )}
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const isActive = item.key === activeView;
            return (
              <button
                key={item.key}
                type="button"
                title={item.label}
                aria-label={item.label}
                onClick={() => handleSelect(item.key)}
                className={`w-full relative flex items-center rounded-xl py-2.5 text-[13.5px] font-medium transition-all duration-150 whitespace-nowrap ${
                  desktopOpen
                    ? 'justify-between gap-2.5 px-3'
                    : 'justify-between gap-2.5 px-3 lg:justify-center lg:px-2'
                } ${
                  isActive
                    ? 'bg-gradient-to-r from-blue-600 to-blue-500 text-white shadow-lg shadow-blue-600/30 font-semibold'
                    : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon
                    className={`shrink-0 transition-colors ${
                      desktopOpen ? 'h-[17px] w-[17px]' : 'h-[17px] w-[17px] lg:h-5 lg:w-5'
                    } ${isActive ? 'text-white' : item.iconColor}`}
                  />
                  <span className={`truncate ${desktopOpen ? '' : 'lg:hidden'}`}>
                    {item.label}
                  </span>
                </span>
                {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                  <>
                    <span
                      className={`font-mono tabular-nums text-[11px] font-bold px-1.5 py-0.5 rounded-md ${
                        isActive
                          ? 'bg-white/20 text-white'
                          : 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/25'
                      } ${desktopOpen ? '' : 'lg:hidden'}`}
                    >
                      {item.badgeCount}
                    </span>
                    {!desktopOpen && (
                      <span
                        className="hidden lg:block absolute top-2 right-2 h-2 w-2 rounded-full bg-amber-400 ring-2 ring-[#071124]"
                        aria-hidden="true"
                      />
                    )}
                  </>
                )}
              </button>
            );
          })}
        </nav>

        {/* Pinned Bottom Logout */}
        <div className="border-t border-white/[0.08] p-3 shrink-0">
          <button
            type="button"
            onClick={onLogout}
            title="Keluar Akun"
            aria-label="Keluar Akun"
            className={`w-full inline-flex items-center rounded-xl px-3 py-2.5 text-[13px] font-semibold text-rose-400 hover:bg-rose-500/15 hover:text-rose-300 transition-colors whitespace-nowrap ${
              desktopOpen ? 'gap-3 justify-start' : 'gap-3 justify-start lg:justify-center'
            }`}
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span className={desktopOpen ? '' : 'lg:hidden'}>Keluar Akun</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Portal-Guru Style Clean White Sticky Header */}
        <header className="h-[68px] bg-white/95 backdrop-blur-md border-b border-slate-200/80 px-4 lg:px-7 flex items-center justify-between gap-4 sticky top-0 z-30">
          {/* Left Zone: Toggle + School Identity + Active View & TA */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-50"
              aria-label="Buka navigasi"
            >
              <Menu className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => setDesktopOpen((prev) => !prev)}
              className="hidden lg:inline-flex items-center justify-center rounded-xl border border-slate-200/90 bg-white p-2 text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors shrink-0"
              title={desktopOpen ? 'Perkecil menu sidebar' : 'Perluas menu sidebar'}
              aria-label={desktopOpen ? 'Perkecil menu sidebar' : 'Perluas menu sidebar'}
            >
              {desktopOpen ? (
                <PanelLeftClose className="h-4 w-4" />
              ) : (
                <PanelLeftOpen className="h-4 w-4" />
              )}
            </button>

            <div className="hidden sm:flex h-10 w-10 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white items-center justify-center shrink-0 shadow-sm shadow-blue-600/20">
              <ShieldCheck className="h-5 w-5" />
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-extrabold text-sm sm:text-[15px] text-slate-900 tracking-tight truncate">
                  {namaSekolah}
                </span>
                <span className="hidden sm:inline-flex items-center rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-blue-700 whitespace-nowrap">
                  SIPOSE
                </span>
              </div>
              <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-500">
                <span className="font-medium text-slate-600 truncate">
                  {activeItem?.label || 'Dashboard'}
                </span>
                <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 whitespace-nowrap">
                  TA {tahunAjaran}
                </span>
              </div>
            </div>
          </div>

          {/* Right Zone: User Profile Card */}
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="hidden sm:flex items-center gap-2.5 rounded-2xl border border-slate-200/90 bg-white pl-2 pr-2 py-1.5 shadow-2xs">
              <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white flex items-center justify-center text-xs font-bold shrink-0">
                {initials}
              </div>
              <div className="min-w-0 pr-1 max-w-[160px]">
                <div className="text-xs font-bold text-slate-900 truncate leading-tight">
                  {user.nama}
                </div>
                <div className="text-[11px] text-slate-500 truncate mt-0.5">
                  {user.role} · {user.unit}
                </div>
              </div>
              <button
                type="button"
                onClick={onLogout}
                title="Keluar Akun"
                aria-label="Keluar Akun"
                className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50 hover:text-rose-600 transition-colors"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>
        </header>

        <main
          className={`flex-1 p-4 lg:p-7 w-full mx-auto transition-all duration-200 ${
            desktopOpen ? 'max-w-[1440px]' : 'max-w-full'
          }`}
        >
          {children}
        </main>
        <AppFooter namaSekolah={namaSekolah} />
      </div>
    </div>
  );
}
