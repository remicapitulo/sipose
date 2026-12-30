import { FormEvent, useMemo, useState } from 'react';
import { CloudUpload, Edit3, Plus, Search, Trash2, UserCheck, UserX, Users } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { SchoolUnit, UserPublic, UserRole } from '../types/sipose';
import { Modal } from './Modal';
import { PageBanner } from './PageBanner';

interface UserManagementViewProps {
  token: string;
  currentUser: UserPublic;
  users: UserPublic[];
  hasAutoGasSync?: boolean;
  onRefresh: () => Promise<void>;
  onRequestSheetsSync?: () => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

const ROLES: UserRole[] = ['Waka', 'TU', 'Kepala Sekolah', 'Yayasan', 'Super Admin'];
const UNITS: SchoolUnit[] = ['TK', 'SD', 'SMP', 'SMA', 'YAYASAN'];

export function UserManagementView({
  token,
  currentUser,
  users,
  hasAutoGasSync = false,
  onRefresh,
  onRequestSheetsSync,
  onNotify,
}: UserManagementViewProps) {
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<UserPublic | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<UserPublic | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [nama, setNama] = useState('');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('Waka');
  const [unit, setUnit] = useState<SchoolUnit>('SMP');
  const [jabatan, setJabatan] = useState('');
  const [statusAktif, setStatusAktif] = useState<'AKTIF' | 'NONAKTIF'>('AKTIF');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.nama.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q) ||
        u.unit.toLowerCase().includes(q)
    );
  }, [users, search]);

  function openAdd() {
    setEditing(null);
    setNama('');
    setEmail('');
    setUsername('');
    setPassword('');
    setRole('Waka');
    setUnit('SMP');
    setJabatan('');
    setStatusAktif('AKTIF');
    setModalOpen(true);
  }

  function openEdit(u: UserPublic) {
    setEditing(u);
    setNama(u.nama);
    setEmail(u.email);
    setUsername(u.username);
    setPassword('');
    setRole(u.role);
    setUnit(u.unit);
    setJabatan(u.jabatan);
    setStatusAktif(u.status_aktif);
    setModalOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = editing
        ? await apiRequest<{ success: boolean; message: string }>(
            `/api/users/${editing.user_id}`,
            {
              method: 'PUT',
              token,
              body: { nama, email, role, unit, jabatan, status_aktif: statusAktif, password },
            }
          )
        : await apiRequest<{ success: boolean; message: string }>('/api/users', {
            method: 'POST',
            token,
            body: { nama, email, username, password, role, unit, jabatan, status_aktif: statusAktif },
          });
      onNotify(
        'success',
        hasAutoGasSync
          ? res.message
          : `${res.message} Gunakan tombol "Kirim ke Sheets" jika ingin memperbarui Google Spreadsheet sekarang.`
      );
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan data user.');
    } finally {
      setSubmitting(false);
    }
  }

  async function toggleStatus(u: UserPublic) {
    const nextStatus = u.status_aktif === 'AKTIF' ? 'NONAKTIF' : 'AKTIF';
    try {
      const res = await apiRequest<{ success: boolean; message: string }>(
        `/api/users/${u.user_id}`,
        {
          method: 'PUT',
          token,
          body: { status_aktif: nextStatus },
        }
      );
      onNotify(
        'success',
        hasAutoGasSync
          ? res.message
          : `${res.message} Gunakan tombol "Kirim ke Sheets" jika ingin memperbarui Google Spreadsheet sekarang.`
      );
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengubah status user.');
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await apiRequest<{ success: boolean; message: string }>(
        `/api/users/${encodeURIComponent(deleteTarget.user_id)}`,
        {
          method: 'DELETE',
          token,
        }
      );
      onNotify(
        'success',
        hasAutoGasSync
          ? res.message
          : `${res.message} Gunakan tombol "Kirim ke Sheets" jika ingin memperbarui Google Spreadsheet sekarang.`
      );
      setDeleteTarget(null);
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus user.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageBanner
        tone="sky"
        icon={Users}
        eyebrow="Otoritas Akun & Hak Akses"
        title="Manajemen User & Hak Akses"
        description="Kelola akun Waka, Tata Usaha, Kepala Sekolah, Direksi Yayasan, dan Super Admin."
        actions={
          <>
            {onRequestSheetsSync && (
              <button
                type="button"
                onClick={onRequestSheetsSync}
                className="inline-flex items-center gap-2 rounded-xl border border-white/25 bg-white/15 backdrop-blur-sm px-3.5 py-2.5 text-sm font-semibold text-white hover:bg-white/25 transition-colors whitespace-nowrap"
              >
                <CloudUpload className="h-4 w-4" />
                <span>Kirim ke Sheets</span>
              </button>
            )}
            <button
              type="button"
              onClick={openAdd}
              className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-sky-800 shadow-sm hover:bg-sky-50 transition-colors whitespace-nowrap"
            >
              <Plus className="h-4 w-4" />
              <span>Tambah User Baru</span>
            </button>
          </>
        }
      />

      {/* Search */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nama, username, role, atau unit..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm focus:bg-white focus:border-teal-600 focus:outline-none"
          />
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums">
          {filtered.length} akun terdaftar
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
                <th className="py-3 px-4">Nama &amp; Email</th>
                <th className="py-3 px-4">Username</th>
                <th className="py-3 px-4">Role &amp; Jabatan</th>
                <th className="py-3 px-4">Unit</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((u) => (
                <tr key={u.user_id} className="hover:bg-slate-50/80 transition-colors">
                  <td className="py-3 px-4">
                    <div className="font-semibold text-slate-900">{u.nama}</div>
                    <div className="text-xs text-slate-500">{u.email}</div>
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-slate-700">{u.username}</td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-800">{u.role}</div>
                    <div className="text-xs text-slate-500">{u.jabatan}</div>
                  </td>
                  <td className="py-3 px-4 text-xs font-semibold text-slate-700">{u.unit}</td>
                  <td className="py-3 px-4">
                    {u.status_aktif === 'AKTIF' ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                        <UserCheck className="h-3.5 w-3.5" />
                        Aktif
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700">
                        <UserX className="h-3.5 w-3.5" />
                        Nonaktif
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => openEdit(u)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit
                    </button>
                    {u.user_id !== currentUser.user_id && (
                      <>
                        <button
                          type="button"
                          onClick={() => toggleStatus(u)}
                          className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          {u.status_aktif === 'AKTIF' ? 'Nonaktifkan' : 'Aktifkan'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(u)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Hapus
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal Add / Edit User */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `Edit User (${editing.username})` : 'Tambah User Baru'}
        subtitle="Password disimpan dalam bentuk hash terenkripsi di server."
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Nama Lengkap
              </label>
              <input
                type="text"
                value={nama}
                onChange={(e) => setNama(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Username</label>
              <input
                type="text"
                value={username}
                disabled={Boolean(editing)}
                onChange={(e) => setUsername(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-teal-600 focus:outline-none disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                {editing ? 'Password Baru (opsional)' : 'Password (min. 6 karakter)'}
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required={!editing}
                minLength={editing && !password ? undefined : 6}
                placeholder={editing ? 'Kosongkan jika tidak diubah' : '••••••••'}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Role</label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as UserRole)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Unit</label>
              <select
                value={unit}
                onChange={(e) => setUnit(e.target.value as SchoolUnit)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              >
                {UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Jabatan</label>
              <input
                type="text"
                value={jabatan}
                onChange={(e) => setJabatan(e.target.value)}
                placeholder="Contoh: Waka Kurikulum"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Status</label>
              <select
                value={statusAktif}
                onChange={(e) => setStatusAktif(e.target.value as 'AKTIF' | 'NONAKTIF')}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
              >
                <option value="AKTIF">AKTIF</option>
                <option value="NONAKTIF">NONAKTIF</option>
              </select>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {submitting ? 'Menyimpan...' : 'Simpan User'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Konfirmasi Hapus User */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        title="Hapus Akun User"
        subtitle={
          deleteTarget
            ? `${deleteTarget.nama} (@${deleteTarget.username})`
            : undefined
        }
      >
        {deleteTarget && (
          <div className="space-y-4">
            <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-4 text-sm text-rose-900 space-y-1.5">
              <p className="font-semibold">
                Yakin ingin menghapus akun{' '}
                <span className="font-mono">{deleteTarget.username}</span>?
              </p>
              <p className="text-xs text-rose-800/90 leading-relaxed">
                Akun ini ({deleteTarget.role} · Unit {deleteTarget.unit}) akan langsung kehilangan
                akses masuk ke SIPOSE dan dihapus permanen dari daftar pengguna. Riwayat pengajuan
                dan persetujuan lama tetap tersimpan.
              </p>
            </div>
            <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                <Trash2 className="h-4 w-4" />
                <span>{deleting ? 'Menghapus...' : 'Ya, Hapus User'}</span>
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
