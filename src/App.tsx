import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, CloudUpload, X, XCircle } from 'lucide-react';
import { AppShell } from './components/AppShell';
import { DashboardView } from './components/DashboardView';
import { LaporanView } from './components/LaporanView';
import { LoginView } from './components/LoginView';
import { Modal } from './components/Modal';
import { PengajuanTuView } from './components/PengajuanTuView';
import { PengaturanView } from './components/PengaturanView';
import { RapbsView } from './components/RapbsView';
import { ReviewBidangView } from './components/ReviewBidangView';
import { ReviewKepsekView } from './components/ReviewKepsekView';
import { ReviewYayasanView } from './components/ReviewYayasanView';
import { RiwayatView } from './components/RiwayatView';
import { UserManagementView } from './components/UserManagementView';
import { UsulanView } from './components/UsulanView';
import { apiRequest } from './lib/api';
import { getGoogleAccessToken, googleSignIn } from './lib/googleAuth';
import { syncAllSiposeToSpreadsheet } from './lib/googleSheets';
import type {
  ConnectedDatabase,
  DashboardResponse,
  ExternalReferralItem,
  PengajuanItem,
  RapbsItem,
  UserPublic,
  UsulanItem,
  ViewKey,
} from './types/sipose';

interface ToastMessage {
  id: number;
  type: 'success' | 'error';
  text: string;
}

const AUTH_TOKEN_KEY = 'sipose_auth_token_v1';
const AUTH_USER_KEY = 'sipose_auth_user_v1';
const ACTIVE_VIEW_KEY = 'sipose_active_view_v1';

const VALID_VIEWS = new Set<ViewKey>([
  'dashboard',
  'riwayat',
  'usulan',
  'pengajuan',
  'review-kurikulum',
  'review-kesiswaan',
  'review-kepsek',
  'review-yayasan',
  'rapbs',
  'laporan',
  'users',
  'pengaturan',
]);

function readStoredView(): ViewKey {
  try {
    const raw = localStorage.getItem(ACTIVE_VIEW_KEY);
    if (raw && VALID_VIEWS.has(raw as ViewKey)) return raw as ViewKey;
  } catch {
    // ignore
  }
  return 'dashboard';
}

function writeStoredView(view: ViewKey) {
  try {
    localStorage.setItem(ACTIVE_VIEW_KEY, view);
  } catch {
    // ignore
  }
}

function readStoredSession(): { token: string; user: UserPublic | null } | null {
  try {
    const token = localStorage.getItem(AUTH_TOKEN_KEY)?.trim();
    if (!token) return null;
    const rawUser = localStorage.getItem(AUTH_USER_KEY);
    const user = rawUser ? (JSON.parse(rawUser) as UserPublic) : null;
    return { token, user };
  } catch {
    return null;
  }
}

function writeStoredSession(token: string, user: UserPublic) {
  try {
    localStorage.setItem(AUTH_TOKEN_KEY, token);
    localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
  } catch {
    // ignore
  }
}

function clearStoredSession() {
  try {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(AUTH_USER_KEY);
    localStorage.removeItem(ACTIVE_VIEW_KEY);
  } catch {
    // ignore
  }
}

export default function App() {
  const [authInitialized, setAuthInitialized] = useState<boolean | null>(null);
  const [brandSettings, setBrandSettings] = useState<{
    nama_sekolah?: string;
    nama_yayasan?: string;
    tahun_ajaran?: string;
  }>({});
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserPublic | null>(null);
  const [activeView, setActiveView] = useState<ViewKey>(() => readStoredView());

  const [loadingData, setLoadingData] = useState(false);
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [usulanList, setUsulanList] = useState<UsulanItem[]>([]);
  const [pengajuanList, setPengajuanList] = useState<PengajuanItem[]>([]);
  const [rapbsList, setRapbsList] = useState<RapbsItem[]>([]);
  const [usersList, setUsersList] = useState<UserPublic[]>([]);
  const [connectedDatabases, setConnectedDatabases] = useState<ConnectedDatabase[]>([]);
  const [externalReferrals, setExternalReferrals] = useState<ExternalReferralItem[]>([]);
  const [pendingSheetSync, setPendingSheetSync] = useState(false);
  const [confirmSheetsSyncOpen, setConfirmSheetsSyncOpen] = useState(false);
  const [quickSyncBusy, setQuickSyncBusy] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const notify = useCallback((type: 'success' | 'error', text: string) => {
    const id = Date.now();
    setToasts((prev) => [...prev, { id, type, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const selectView = useCallback((view: ViewKey) => {
    setActiveView(view);
    writeStoredView(view);
  }, []);

  const refreshRujukanInBackground = useCallback((activeToken: string) => {
    void apiRequest<{ success: boolean; data: ExternalReferralItem[] }>('/api/rujukan', {
      token: activeToken,
    })
      .then((res) => {
        if (Array.isArray(res.data)) {
          setExternalReferrals(res.data);
        }
      })
      .catch(() => {
        // Silent background refresh — keep cached rujukan if Spreadsheet is temporarily slow
      });
  }, []);

  const applyBootstrapPayload = useCallback(
    (payload: {
      user?: UserPublic;
      brandSettings?: { nama_sekolah?: string; nama_yayasan?: string; tahun_ajaran?: string };
      dashboard: DashboardResponse;
      usulan: UsulanItem[];
      pengajuan: PengajuanItem[];
      rapbs: RapbsItem[];
      databases: ConnectedDatabase[];
      rujukan?: ExternalReferralItem[];
      users?: UserPublic[];
    }) => {
      if (payload.brandSettings) {
        setBrandSettings(payload.brandSettings);
      }
      setDashboard(payload.dashboard);
      if (payload.dashboard.settings.gas_webapp_url) {
        setPendingSheetSync(false);
      }
      setUsulanList(payload.usulan);
      setPengajuanList(payload.pengajuan);
      setRapbsList(payload.rapbs);
      setConnectedDatabases(payload.databases);
      if (Array.isArray(payload.rujukan)) {
        setExternalReferrals(payload.rujukan);
      }
      setUsersList(Array.isArray(payload.users) ? payload.users : []);
    },
    []
  );

  const loadAllData = useCallback(
    async (activeToken: string, activeUser: UserPublic) => {
      setLoadingData(true);
      try {
        // Single-request bootstrap avoids spinning up 7 parallel serverless containers & TLS handshakes.
        const bootRes = await apiRequest<{
          success: boolean;
          data: {
            user: UserPublic;
            brandSettings: { nama_sekolah?: string; nama_yayasan?: string; tahun_ajaran?: string };
            dashboard: DashboardResponse;
            usulan: UsulanItem[];
            pengajuan: PengajuanItem[];
            rapbs: RapbsItem[];
            databases: ConnectedDatabase[];
            rujukan: ExternalReferralItem[];
            users: UserPublic[];
          };
        }>('/api/bootstrap', { token: activeToken });

        applyBootstrapPayload(bootRes.data);
        setLoadingData(false);

        // Refresh Rujukan Eksternal (Google Spreadsheet USULAN_GURU) asynchronously without blocking UI.
        refreshRujukanInBackground(activeToken);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (/sesi login telah berakhir|sesi tidak ditemukan|sesi tidak valid|token sesi/i.test(msg)) {
          clearStoredSession();
          setToken(null);
          setUser(null);
          setLoadingData(false);
          notify('error', msg);
          return;
        }
        // Fallback to parallel endpoints if running against an older backend without /api/bootstrap.
        try {
          const requests = [
            apiRequest<{ success: boolean; data: DashboardResponse }>('/api/dashboard', {
              token: activeToken,
            }),
            apiRequest<{ success: boolean; data: UsulanItem[] }>('/api/usulan', {
              token: activeToken,
            }),
            apiRequest<{ success: boolean; data: PengajuanItem[] }>('/api/pengajuan', {
              token: activeToken,
            }),
            apiRequest<{ success: boolean; data: RapbsItem[] }>('/api/rapbs', {
              token: activeToken,
            }),
            apiRequest<{ success: boolean; data: ConnectedDatabase[] }>('/api/databases', {
              token: activeToken,
            }),
            activeUser.role === 'Super Admin'
              ? apiRequest<{ success: boolean; data: UserPublic[] }>('/api/users', {
                  token: activeToken,
                })
              : Promise.resolve({ success: true, data: [] as UserPublic[] }),
          ] as const;

          const [dashRes, uslRes, pgRes, rapbsRes, dbRes, usrRes] = await Promise.all(requests);
          applyBootstrapPayload({
            dashboard: dashRes.data,
            usulan: uslRes.data,
            pengajuan: pgRes.data,
            rapbs: rapbsRes.data,
            databases: dbRes.data,
            users: usrRes.data,
          });
          setLoadingData(false);
          refreshRujukanInBackground(activeToken);
        } catch (fallbackErr) {
          const fbMsg = fallbackErr instanceof Error ? fallbackErr.message : 'Gagal memuat data SIPOSE.';
          if (/sesi login telah berakhir|sesi tidak ditemukan|sesi tidak valid|token sesi/i.test(fbMsg)) {
            clearStoredSession();
            setToken(null);
            setUser(null);
          }
          notify('error', fbMsg);
          setLoadingData(false);
        }
      }
    },
    [applyBootstrapPayload, refreshRujukanInBackground, notify]
  );

  useEffect(() => {
    let active = true;
    async function bootstrapSession() {
      const saved = readStoredSession();

      // Fast path for returning users: verify session + load ALL core TiDB data in ONE single request.
      if (saved?.token) {
        setLoadingData(true);
        try {
          const bootRes = await apiRequest<{
            success: boolean;
            data: {
              user: UserPublic;
              brandSettings: { nama_sekolah?: string; nama_yayasan?: string; tahun_ajaran?: string };
              dashboard: DashboardResponse;
              usulan: UsulanItem[];
              pengajuan: PengajuanItem[];
              rapbs: RapbsItem[];
              databases: ConnectedDatabase[];
              rujukan: ExternalReferralItem[];
              users: UserPublic[];
            };
          }>('/api/bootstrap', { token: saved.token });
          if (!active) return;

          const restoredView = readStoredView();
          setToken(saved.token);
          setUser(bootRes.data.user);
          writeStoredSession(saved.token, bootRes.data.user);
          setActiveView(restoredView);
          applyBootstrapPayload(bootRes.data);
          setAuthInitialized(true);
          setLoadingData(false);

          // Non-blocking refresh of Google Spreadsheet USULAN_GURU
          refreshRujukanInBackground(saved.token);
          return;
        } catch {
          clearStoredSession();
          if (active) setLoadingData(false);
        }
      }

      try {
        const statusRes = await apiRequest<{
          initialized: boolean;
          nama_sekolah?: string;
          nama_yayasan?: string;
          tahun_ajaran?: string;
        }>('/api/auth/status');
        if (!active) return;
        setBrandSettings({
          nama_sekolah: statusRes.nama_sekolah,
          nama_yayasan: statusRes.nama_yayasan,
          tahun_ajaran: statusRes.tahun_ajaran,
        });
        setAuthInitialized(statusRes.initialized);
      } catch {
        if (!active) return;
        setAuthInitialized(true);
      }
    }
    bootstrapSession();
    return () => {
      active = false;
    };
  }, [applyBootstrapPayload, refreshRujukanInBackground]);

  function handleAuthenticated(newToken: string, newUser: UserPublic) {
    writeStoredSession(newToken, newUser);
    writeStoredView('dashboard');
    setToken(newToken);
    setUser(newUser);
    setAuthInitialized(true);
    setActiveView('dashboard');
    loadAllData(newToken, newUser);
    notify('success', `Selamat datang, ${newUser.nama}.`);
  }

  function handleLogout() {
    const prevToken = token;
    clearStoredSession();
    if (prevToken) {
      apiRequest('/api/auth/logout', { method: 'POST', token: prevToken }).catch(() => {});
    }
    setToken(null);
    setUser(null);
    setActiveView('dashboard');
    setDashboard(null);
    setUsulanList([]);
    setPengajuanList([]);
    setRapbsList([]);
    setUsersList([]);
    setConnectedDatabases([]);
    setExternalReferrals([]);
    setPendingSheetSync(false);
    setConfirmSheetsSyncOpen(false);
  }

  const refreshData = useCallback(async () => {
    if (!token || !user) return;
    await loadAllData(token, user);
  }, [token, user, loadAllData]);

  const refreshAfterMutation = useCallback(async () => {
    await refreshData();
    if (!dashboard?.settings.gas_webapp_url) {
      setPendingSheetSync(true);
    }
  }, [refreshData, dashboard?.settings.gas_webapp_url]);

  const canSyncToSheets = Boolean(
    user && ['Super Admin', 'TU', 'Kepala Sekolah', 'Yayasan'].includes(user.role)
  );

  async function handleRequestSheetsSync() {
    if (!dashboard?.settings.spreadsheet_id) {
      notify('error', 'ID Google Spreadsheet utama belum dikonfigurasi di Pengaturan.');
      return;
    }
    try {
      let activeGoogleToken = getGoogleAccessToken();
      if (!activeGoogleToken) {
        const res = await googleSignIn();
        activeGoogleToken = res.accessToken;
      }
      setConfirmSheetsSyncOpen(true);
    } catch (err) {
      notify(
        'error',
        err instanceof Error ? err.message : 'Gagal menghubungkan akun Google.'
      );
    }
  }

  async function executeQuickSheetsSync() {
    const spreadsheetId = dashboard?.settings.spreadsheet_id;
    const googleToken = getGoogleAccessToken();
    if (!token || !spreadsheetId || !googleToken) {
      setConfirmSheetsSyncOpen(false);
      notify('error', 'Koneksi Google Sheets belum aktif. Silakan hubungkan akun Google Anda.');
      return;
    }

    setConfirmSheetsSyncOpen(false);
    setQuickSyncBusy(true);
    try {
      await syncAllSiposeToSpreadsheet(token, spreadsheetId, googleToken);
      setPendingSheetSync(false);
      await refreshData();
      notify('success', 'Seluruh perubahan terbaru berhasil disinkronkan ke Google Spreadsheet.');
    } catch (err) {
      notify(
        'error',
        err instanceof Error ? err.message : 'Gagal mengirim data ke Google Sheets.'
      );
    } finally {
      setQuickSyncBusy(false);
    }
  }

  const queueCounts = {
    tu:
      usulanList.filter((u) => u.status_usulan === 'Dikirim ke TU').length +
      pengajuanList.filter(
        (p) =>
          p.status_pengajuan.includes('Menunggu TU') ||
          p.status_pengajuan.includes('Kembali ke TU') ||
          p.status_pengajuan.includes('Revisi')
      ).length,
    kurikulum: pengajuanList.filter(
      (p) => p.status_pengajuan === 'Menunggu Review Kurikulum'
    ).length,
    kesiswaan: pengajuanList.filter(
      (p) => p.status_pengajuan === 'Menunggu Review Kesiswaan'
    ).length,
    kepsek: pengajuanList.filter(
      (p) => p.status_pengajuan === 'Menunggu Review Kepala Sekolah'
    ).length,
    yayasan: pengajuanList.filter(
      (p) => p.status_pengajuan === 'Menunggu Review Yayasan'
    ).length,
  };

  if (authInitialized === null) {
    return (
      <div className="min-h-screen bg-[#F6F8FB] flex items-center justify-center text-sm text-slate-500">
        Memuat sistem SIPOSE...
      </div>
    );
  }

  return (
    <>
      {!token || !user ? (
        <LoginView
          initialized={authInitialized}
          namaSekolah={brandSettings.nama_sekolah}
          namaYayasan={brandSettings.nama_yayasan}
          tahunAjaran={brandSettings.tahun_ajaran}
          onAuthenticated={handleAuthenticated}
        />
      ) : (
        <AppShell
          user={user}
          activeView={activeView}
          onSelectView={selectView}
          onLogout={handleLogout}
          tahunAjaran={dashboard?.settings.tahun_ajaran || '2026/2027'}
          namaSekolah={dashboard?.settings.nama_sekolah || 'SMPIT PONDOK DUTA'}
          queueCounts={queueCounts}
        >
          {pendingSheetSync && canSyncToSheets && activeView !== 'pengaturan' && (
            <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="text-xs text-amber-900">
                <strong>Perubahan tersimpan di server aplikasi.</strong> Sinkronkan ke Google
                Spreadsheet (<span className="font-mono">DatabaseSipose</span>) agar file Sheets ikut
                terbarui.
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={quickSyncBusy}
                  onClick={handleRequestSheetsSync}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                >
                  <CloudUpload className="h-3.5 w-3.5" />
                  <span>{quickSyncBusy ? 'Menyinkronkan...' : 'Kirim ke Sheets'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPendingSheetSync(false)}
                  className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100/60"
                >
                  Nanti
                </button>
              </div>
            </div>
          )}

          {activeView === 'dashboard' && (
            <DashboardView
              user={user}
              data={dashboard}
              pengajuanList={pengajuanList}
              loading={loadingData}
              onNavigate={selectView}
            />
          )}
          {activeView === 'riwayat' && (
            <RiwayatView token={token} pengajuanList={pengajuanList} onNotify={notify} />
          )}
          {activeView === 'usulan' && (
            <UsulanView
              token={token}
              user={user}
              usulanList={usulanList}
              externalReferrals={externalReferrals}
              connectedDatabases={connectedDatabases}
              mainSpreadsheetId={dashboard?.settings.spreadsheet_id}
              onNavigateSettings={() => selectView('pengaturan')}
              onRefresh={refreshAfterMutation}
              onNotify={notify}
            />
          )}
          {activeView === 'pengajuan' && (
            <PengajuanTuView
              token={token}
              user={user}
              usulanList={usulanList}
              pengajuanList={pengajuanList}
              rapbsList={rapbsList}
              externalReferrals={externalReferrals}
              settings={dashboard?.settings || null}
              onRefresh={refreshAfterMutation}
              onNotify={notify}
            />
          )}
          {activeView === 'review-kurikulum' && (
            <ReviewBidangView
              bidang="kurikulum"
              token={token}
              pengajuanList={pengajuanList}
              onRefresh={refreshAfterMutation}
              onNotify={notify}
            />
          )}
          {activeView === 'review-kesiswaan' && (
            <ReviewBidangView
              bidang="kesiswaan"
              token={token}
              pengajuanList={pengajuanList}
              onRefresh={refreshAfterMutation}
              onNotify={notify}
            />
          )}
          {activeView === 'review-kepsek' && (
            <ReviewKepsekView
              token={token}
              pengajuanList={pengajuanList}
              onRefresh={refreshAfterMutation}
              onNotify={notify}
            />
          )}
          {activeView === 'review-yayasan' && (
            <ReviewYayasanView
              token={token}
              pengajuanList={pengajuanList}
              onRefresh={refreshAfterMutation}
              onNotify={notify}
            />
          )}
          {activeView === 'rapbs' && (
            <RapbsView
              token={token}
              user={user}
              rapbsList={rapbsList}
              onRefresh={refreshAfterMutation}
              onNotify={notify}
            />
          )}
          {activeView === 'laporan' && <LaporanView pengajuanList={pengajuanList} />}
          {activeView === 'users' && (
            <UserManagementView
              token={token}
              currentUser={user}
              users={usersList}
              hasAutoGasSync={Boolean(dashboard?.settings.gas_webapp_url)}
              onRefresh={refreshAfterMutation}
              onRequestSheetsSync={handleRequestSheetsSync}
              onNotify={notify}
            />
          )}
          {activeView === 'pengaturan' &&
            (user.role === 'Super Admin' || user.role === 'Kepala Sekolah') && (
              <PengaturanView
                token={token}
                user={user}
                settings={dashboard?.settings || null}
                connectedDatabases={connectedDatabases}
                onRefresh={refreshData}
                onSyncedToSheets={() => setPendingSheetSync(false)}
                onNotify={notify}
              />
            )}
        </AppShell>
      )}

      {/* Confirmation Modal for Quick Sync to Google Sheets */}
      <Modal
        open={confirmSheetsSyncOpen}
        onClose={() => setConfirmSheetsSyncOpen(false)}
        title="Konfirmasi Kirim Data ke Google Sheets"
        maxWidthClass="max-w-lg"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
            <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900 leading-relaxed">
              Operasi ini akan memperbarui seluruh <strong>13 sheet</strong> di Google Spreadsheet{' '}
              <span className="font-mono font-semibold">
                {dashboard?.settings.spreadsheet_id || 'DatabaseSipose'}
              </span>{' '}
              agar sesuai dengan data terbaru yang baru saja disimpan di SIPOSE (password akun pada
              sheet <span className="font-mono">MASTER_USER</span> tetap disamarkan).
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmSheetsSyncOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={executeQuickSheetsSync}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
            >
              Ya, Kirim ke Sheets
            </button>
          </div>
        </div>
      </Modal>

      {/* Toast Stack */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 max-w-sm w-full pointer-events-none">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm shadow-lg ${
                t.type === 'success'
                  ? 'border-emerald-200 bg-white text-slate-900'
                  : 'border-rose-200 bg-rose-50 text-rose-900'
              }`}
            >
              {t.type === 'success' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
              )}
              <span className="flex-1 text-xs font-medium leading-relaxed">{t.text}</span>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
                className="text-slate-400 hover:text-slate-700"
                aria-label="Tutup notifikasi"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
