import { useMemo, useState } from 'react';
import { BarChart3, FileSpreadsheet, Printer } from 'lucide-react';
import { extractSiposeYearMonth, formatDisplayDate, formatRupiah } from '../lib/api';
import type { PengajuanItem } from '../types/sipose';
import { PageBanner } from './PageBanner';
import { StatusTag, SumberDanaTag } from './StatusTag';

interface LaporanViewProps {
  pengajuanList: PengajuanItem[];
}

export function LaporanView({ pengajuanList }: LaporanViewProps) {
  const [bulan, setBulan] = useState('Semua');
  const [tahun, setTahun] = useState('Semua');
  const [unit, setUnit] = useState('Semua');
  const [dana, setDana] = useState('Semua');

  const availableYears = useMemo(() => {
    const years = new Set<string>();
    pengajuanList.forEach((item) => {
      const { year } = extractSiposeYearMonth(item.tanggal_pengajuan || '');
      if (year) years.add(year);
    });
    if (years.size === 0) {
      years.add(String(new Date().getFullYear()));
    }
    return Array.from(years).sort((a, b) => b.localeCompare(a));
  }, [pengajuanList]);

  const filtered = useMemo(() => {
    return pengajuanList.filter((item) => {
      const { year, month } = extractSiposeYearMonth(item.tanggal_pengajuan || '');
      if (tahun !== 'Semua' && year !== tahun) return false;
      if (bulan !== 'Semua' && month !== bulan) return false;

      if (unit !== 'Semua' && item.unit !== unit) return false;

      if (dana !== 'Semua') {
        if (dana === 'BOS' && item.sumber_dana !== 'BOS') return false;
        if (dana === 'Kas Sekolah' && item.sumber_dana !== 'Kas Sekolah') return false;
        if (dana === 'Sharing' && item.sumber_dana !== 'SHARING') return false;
      }

      return true;
    });
  }, [pengajuanList, bulan, tahun, unit, dana]);

  const metrics = useMemo(() => {
    let totalNom = 0;
    let disetujui = 0;
    let ditolak = 0;
    let pending = 0;

    const byDana: Record<string, { prog: number; total: number; setuju: number }> = {
      BOS: { prog: 0, total: 0, setuju: 0 },
      'Kas Sekolah': { prog: 0, total: 0, setuju: 0 },
      'Sharing Dana': { prog: 0, total: 0, setuju: 0 },
    };

    const byUnit: Record<string, { prog: number; total: number; setuju: number }> = {
      TK: { prog: 0, total: 0, setuju: 0 },
      SD: { prog: 0, total: 0, setuju: 0 },
      SMP: { prog: 0, total: 0, setuju: 0 },
      SMA: { prog: 0, total: 0, setuju: 0 },
    };

    filtered.forEach((item) => {
      const nom = item.nominal_pengajuan || 0;
      totalNom += nom;
      const isApproved = item.status_pengajuan === 'Disetujui Yayasan';
      const approvedNom = isApproved
        ? item.nominal_disetujui_yayasan > 0
          ? item.nominal_disetujui_yayasan
          : nom
        : 0;

      if (isApproved) {
        disetujui += approvedNom;
      } else if (item.status_pengajuan.includes('Ditolak')) {
        ditolak += nom;
      } else {
        pending += nom;
      }

      const keyDana =
        item.sumber_dana === 'BOS'
          ? 'BOS'
          : item.sumber_dana === 'Kas Sekolah'
          ? 'Kas Sekolah'
          : 'Sharing Dana';
      byDana[keyDana].prog += 1;
      byDana[keyDana].total += nom;
      if (isApproved) byDana[keyDana].setuju += approvedNom;

      if (byUnit[item.unit]) {
        byUnit[item.unit].prog += 1;
        byUnit[item.unit].total += nom;
        if (isApproved) byUnit[item.unit].setuju += approvedNom;
      }
    });

    return { totalNom, disetujui, ditolak, pending, byDana, byUnit };
  }, [filtered]);

  function exportCsv() {
    const header = [
      'No. Pengajuan',
      'Tanggal',
      'Program Kerja',
      'Unit',
      'Sumber Dana',
      'Nominal Pengajuan',
      'Nominal Disetujui',
      'Status',
    ];
    const rows = filtered.map((item) => [
      item.nomor_pengajuan,
      `"${formatDisplayDate(item.tanggal_pengajuan)}"`,
      `"${item.nama_program.replace(/"/g, '""')}"`,
      item.unit,
      item.sumber_dana,
      item.nominal_pengajuan,
      item.nominal_disetujui_yayasan,
      `"${item.status_pengajuan}"`,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Laporan_SIPOSE_${bulan}_${tahun}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <div className="no-print">
        <PageBanner
          tone="plum"
          icon={BarChart3}
          eyebrow="Rekapitulasi & Pelaporan Eksekutif"
          title="Laporan Realisasi & Pengajuan Anggaran"
          description="Rekapitulasi pengajuan anggaran berdasarkan periode, unit sekolah, dan sumber dana."
          actions={
            <>
              <button
                type="button"
                onClick={exportCsv}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 border border-white/25 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/25 transition-colors whitespace-nowrap"
              >
                <FileSpreadsheet className="h-4 w-4" />
                Export Excel (CSV)
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-purple-900 shadow-sm hover:bg-purple-50 transition-colors whitespace-nowrap"
              >
                <Printer className="h-4 w-4" />
                Cetak / PDF
              </button>
            </>
          }
        />
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-4 no-print">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Bulan</label>
            <select
              value={bulan}
              onChange={(e) => setBulan(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
            >
              <option value="Semua">Semua Bulan</option>
              <option value="01">Januari</option>
              <option value="02">Februari</option>
              <option value="03">Maret</option>
              <option value="04">April</option>
              <option value="05">Mei</option>
              <option value="06">Juni</option>
              <option value="07">Juli</option>
              <option value="08">Agustus</option>
              <option value="09">September</option>
              <option value="10">Oktober</option>
              <option value="11">November</option>
              <option value="12">Desember</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Tahun</label>
            <select
              value={tahun}
              onChange={(e) => setTahun(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
            >
              <option value="Semua">Semua Tahun</option>
              {availableYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Unit Sekolah</label>
            <select
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
            >
              <option value="Semua">Semua Unit</option>
              <option value="TK">TK</option>
              <option value="SD">SD</option>
              <option value="SMP">SMP</option>
              <option value="SMA">SMA</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Sumber Dana</label>
            <select
              value={dana}
              onChange={(e) => setDana(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-600 focus:outline-none"
            >
              <option value="Semua">Semua Dana</option>
              <option value="BOS">BOS</option>
              <option value="Kas Sekolah">Kas Sekolah</option>
              <option value="Sharing">Sharing (BOS + Kas)</option>
            </select>
          </div>
        </div>
      </div>

      {/* 5 Summary Boxes */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-4">
          <div className="text-xs font-medium text-slate-500">Total Program</div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {filtered.length}
          </div>
        </div>
        <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-4">
          <div className="text-xs font-medium text-slate-500">Total Pengajuan</div>
          <div className="mt-1.5 text-lg font-bold text-slate-900 font-mono tabular-nums">
            {formatRupiah(metrics.totalNom)}
          </div>
        </div>
        <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4">
          <div className="text-xs font-medium text-emerald-700">Disetujui</div>
          <div className="mt-1.5 text-lg font-bold text-emerald-800 font-mono tabular-nums">
            {formatRupiah(metrics.disetujui)}
          </div>
        </div>
        <div className="bg-rose-50/70 border border-rose-200 rounded-xl p-4">
          <div className="text-xs font-medium text-rose-700">Ditolak</div>
          <div className="mt-1.5 text-lg font-bold text-rose-800 font-mono tabular-nums">
            {formatRupiah(metrics.ditolak)}
          </div>
        </div>
        <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 col-span-2 lg:col-span-1">
          <div className="text-xs font-medium text-amber-800">Dalam Proses</div>
          <div className="mt-1.5 text-lg font-bold text-amber-900 font-mono tabular-nums">
            {formatRupiah(metrics.pending)}
          </div>
        </div>
      </div>

      {/* Ringkasan Sumber Dana & Unit */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 font-bold text-sm text-slate-900">
            Ringkasan Per Sumber Dana
          </div>
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
                <th className="py-2.5 px-4">Sumber Dana</th>
                <th className="py-2.5 px-4 text-center">Program</th>
                <th className="py-2.5 px-4 text-right">Pengajuan</th>
                <th className="py-2.5 px-4 text-right">Disetujui</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {Object.entries(metrics.byDana).map(([key, row]) => (
                <tr key={key}>
                  <td className="py-2.5 px-4 font-semibold text-slate-800">{key}</td>
                  <td className="py-2.5 px-4 text-center font-mono tabular-nums text-slate-600">
                    {row.prog}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-800">
                    {formatRupiah(row.total)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700">
                    {formatRupiah(row.setuju)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 font-bold text-sm text-slate-900">
            Rekapitulasi Per Unit
          </div>
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
                <th className="py-2.5 px-4">Unit</th>
                <th className="py-2.5 px-4 text-center">Program</th>
                <th className="py-2.5 px-4 text-right">Total</th>
                <th className="py-2.5 px-4 text-right">Disetujui</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {Object.entries(metrics.byUnit).map(([key, row]) => (
                <tr key={key}>
                  <td className="py-2.5 px-4 font-semibold text-slate-800">{key}</td>
                  <td className="py-2.5 px-4 text-center font-mono tabular-nums text-slate-600">
                    {row.prog}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-800">
                    {formatRupiah(row.total)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700">
                    {formatRupiah(row.setuju)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Detail Table */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 font-bold text-sm text-slate-900">
          Laporan Detail Per Program Pengajuan
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
                <th className="py-3 px-4">No. Pengajuan</th>
                <th className="py-3 px-4">Program</th>
                <th className="py-3 px-4">Unit</th>
                <th className="py-3 px-4">Sumber Dana</th>
                <th className="py-3 px-4 text-right">Total</th>
                <th className="py-3 px-4">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500">
                    Tidak ditemukan data pengajuan pada filter terpilih.
                  </td>
                </tr>
              ) : (
                filtered.map((item) => (
                  <tr key={item.pengajuan_id}>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-mono text-xs font-semibold text-slate-800">
                        {item.nomor_pengajuan}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                        {formatDisplayDate(item.tanggal_pengajuan)}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-900">{item.nama_program}</td>
                    <td className="py-3 px-4 text-xs font-semibold text-slate-700">{item.unit}</td>
                    <td className="py-3 px-4">
                      <SumberDanaTag sumber={item.sumber_dana} />
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                      {formatRupiah(item.nominal_pengajuan)}
                    </td>
                    <td className="py-3 px-4">
                      <StatusTag status={item.status_pengajuan} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
