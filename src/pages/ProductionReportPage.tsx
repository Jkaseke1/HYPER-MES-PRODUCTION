import { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  Calendar,
  Download,
  RefreshCw,
  Package,
  Activity,
  BarChart3,
  Gauge,
  Clock,
  Printer,
  Search,
  ArrowUpDown,
  Factory,
  ExternalLink,
  Layers,
  CheckCircle2,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  AreaChart,
  Area,
} from 'recharts';
import { supabase } from '../lib/supabase';
import StatusBadge from '../components/ui/StatusBadge';
import { MONTH_NAMES } from '../types/reconciliation';

interface BatchRecord {
  id: string;
  batch_number: string;
  status: string;
  formulation_name: string;
  sage_code: string;
  machine_name: string;
  operator_name: string;
  unit_size: number;
  bags: number;
  planned_kg: number;
  actual_kg: number;
  rejected_kg: number;
  yield_pct: number;
  actual_hours: number;
  rate_t_per_hr: number;
  mfg_date: string;
  created_at: string;
  total_cost: number;
}

interface FormulationSummaryRow {
  formulation_name: string;
  sage_code: string;
  batches_count: number;
  bags_count: number;
  planned_kg: number;
  actual_kg: number;
  variance_kg: number;
  variance_pct: number;
  share_pct: number;
}

interface DailyPoint {
  day: string;
  label: string;
  tonnage: number;
  batches: number;
}

type SortMode = 'batch_asc' | 'batch_desc' | 'date_desc' | 'date_asc' | 'tonnage_desc';
type StatusFilter = 'completed' | 'all' | 'in_progress' | 'pending';
type ReportTab = 'batches' | 'formulations';

const fmtTonnes = (kg: number, decimals = 2) =>
  `${(Number(kg || 0) / 1000).toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })} t`;

export default function ProductionReportPage() {
  const now = new Date();
  const [selectedMonth, setSelectedMonth] = useState(now.getMonth() + 1);
  const [selectedYear, setSelectedYear] = useState(now.getFullYear());
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('completed');
  const [sortMode, setSortMode] = useState<SortMode>('batch_asc');
  const [activeTab, setActiveTab] = useState<ReportTab>('batches');
  const [search, setSearch] = useState('');

  const [allMonthBatches, setAllMonthBatches] = useState<BatchRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastRefresh, setLastRefresh] = useState(new Date());

  async function fetchData() {
    setLoading(true);
    try {
      const startStr = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-01`;
      const daysInMonth = new Date(selectedYear, selectedMonth, 0).getDate();
      const endStr = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

      const { data, error } = await supabase
        .from('production_orders')
        .select(
          'id, batch_number, status, planned_qty, actual_qty, actual_bags, planned_bags, rejected_qty, unit_size, actual_hours, average_throughput, raw_material_cost, labour_cost, machine_cost, overhead_cost, planned_start, created_at, formulations(id, name, code, sage_code), machines(name, code), operator:profiles!operator_id(full_name)'
        )
        .order('created_at', { ascending: true });

      if (error) throw error;

      const filtered = (data || [])
        .filter((order: any) => {
          const mfgDay = String(order.planned_start || order.created_at || '').slice(0, 10);
          return mfgDay >= startStr && mfgDay <= endStr;
        })
        .map((order: any): BatchRecord => {
          const f = Array.isArray(order.formulations) ? order.formulations[0] : order.formulations;
          const m = Array.isArray(order.machines) ? order.machines[0] : order.machines;
          const op = Array.isArray(order.operator) ? order.operator[0] : order.operator;

          const plannedKg = Number(order.planned_qty || 0);
          const rejectedKg = Number(order.rejected_qty || 0);
          const rawActual = Number(order.actual_qty || 0);
          const actualKg = Math.max(0, rawActual - rejectedKg);
          const unitSize = Number(order.unit_size) || 50;
          const bags =
            Number(order.actual_bags) > 0
              ? Number(order.actual_bags)
              : Number(order.planned_bags) > 0 && order.status !== 'completed'
                ? Number(order.planned_bags)
                : unitSize > 0
                  ? Math.round((actualKg > 0 ? actualKg : plannedKg) / unitSize)
                  : 0;
          const yieldPct = plannedKg > 0 && actualKg > 0 ? (actualKg / plannedKg) * 100 : 0;
          const actualHours = Number(order.actual_hours || 0);
          const avgRate =
            Number(order.average_throughput || 0) > 0
              ? Number(order.average_throughput)
              : actualHours > 0 && actualKg > 0
                ? actualKg / 1000 / actualHours
                : 0;
          const totalCost =
            Number(order.raw_material_cost || 0) +
            Number(order.labour_cost || 0) +
            Number(order.machine_cost || 0) +
            Number(order.overhead_cost || 0);

          return {
            id: order.id,
            batch_number: String(order.batch_number || '—'),
            status: String(order.status || 'pending'),
            formulation_name: f?.name || 'Unknown Formulation',
            sage_code: f?.sage_code || f?.code || '—',
            machine_name: m?.name || 'Main Plant',
            operator_name: op?.full_name || '—',
            unit_size: unitSize,
            bags,
            planned_kg: plannedKg,
            actual_kg: actualKg,
            rejected_kg: rejectedKg,
            yield_pct: yieldPct,
            actual_hours: actualHours,
            rate_t_per_hr: avgRate,
            mfg_date: String(order.planned_start || order.created_at || ''),
            created_at: String(order.created_at || ''),
            total_cost: totalCost,
          };
        });

      setAllMonthBatches(filtered);
    } catch (err) {
      console.error('Error fetching production report:', err);
      setAllMonthBatches([]);
    } finally {
      setLoading(false);
      setLastRefresh(new Date());
    }
  }

  useEffect(() => {
    void fetchData();
  }, [selectedMonth, selectedYear]);

  // Status + search filtered batches
  const visibleBatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = allMonthBatches.filter((b) => {
      if (statusFilter === 'completed' && b.status !== 'completed') return false;
      if (statusFilter === 'in_progress' && !['in_progress', 'materials_issued'].includes(b.status)) return false;
      if (statusFilter === 'pending' && !['pending', 'pending_finance'].includes(b.status)) return false;
      if (q) {
        return (
          b.batch_number.toLowerCase().includes(q) ||
          b.formulation_name.toLowerCase().includes(q) ||
          b.sage_code.toLowerCase().includes(q) ||
          b.machine_name.toLowerCase().includes(q) ||
          b.operator_name.toLowerCase().includes(q)
        );
      }
      return true;
    });

    return [...list].sort((a, b) => {
      switch (sortMode) {
        case 'batch_asc':
          return a.batch_number.localeCompare(b.batch_number, undefined, { numeric: true });
        case 'batch_desc':
          return b.batch_number.localeCompare(a.batch_number, undefined, { numeric: true });
        case 'date_asc':
          return new Date(a.mfg_date || a.created_at).getTime() - new Date(b.mfg_date || b.created_at).getTime();
        case 'date_desc':
          return new Date(b.mfg_date || b.created_at).getTime() - new Date(a.mfg_date || a.created_at).getTime();
        case 'tonnage_desc':
          return b.actual_kg - a.actual_kg;
      }
    });
  }, [allMonthBatches, statusFilter, search, sortMode]);

  // KPI metrics (from visible batches, plus month-wide status counts)
  const kpis = useMemo(() => {
    const completedAll = allMonthBatches.filter((b) => b.status === 'completed');
    const inProgressAll = allMonthBatches.filter((b) => ['in_progress', 'materials_issued'].includes(b.status));
    const pendingAll = allMonthBatches.filter((b) => ['pending', 'pending_finance'].includes(b.status));

    const totalBatches = visibleBatches.length;
    const totalBags = visibleBatches.reduce((s, b) => s + b.bags, 0);
    const totalPlannedKg = visibleBatches.reduce((s, b) => s + b.planned_kg, 0);
    const totalActualKg = visibleBatches.reduce((s, b) => s + b.actual_kg, 0);
    const totalHours = visibleBatches.reduce((s, b) => s + b.actual_hours, 0);
    const avgBatchKg = totalBatches > 0 ? totalActualKg / totalBatches : 0;
    const attainmentPct = totalPlannedKg > 0 ? (totalActualKg / totalPlannedKg) * 100 : 0;
    const avgRate = totalHours > 0 ? totalActualKg / 1000 / totalHours : 0;

    return {
      totalBatches,
      completedCount: completedAll.length,
      inProgressCount: inProgressAll.length,
      pendingCount: pendingAll.length,
      totalBags,
      totalPlannedKg,
      totalActualKg,
      avgBatchKg,
      attainmentPct,
      totalHours,
      avgRate,
    };
  }, [allMonthBatches, visibleBatches]);

  // Formulation summary aggregation
  const formulationRows = useMemo<FormulationSummaryRow[]>(() => {
    const map = new Map<string, FormulationSummaryRow>();
    visibleBatches.forEach((b) => {
      const key = b.sage_code !== '—' ? b.sage_code : b.formulation_name;
      const existing = map.get(key) || {
        formulation_name: b.formulation_name,
        sage_code: b.sage_code,
        batches_count: 0,
        bags_count: 0,
        planned_kg: 0,
        actual_kg: 0,
        variance_kg: 0,
        variance_pct: 0,
        share_pct: 0,
      };
      existing.batches_count += 1;
      existing.bags_count += b.bags;
      existing.planned_kg += b.planned_kg;
      existing.actual_kg += b.actual_kg;
      map.set(key, existing);
    });

    const totalActual = Array.from(map.values()).reduce((s, r) => s + r.actual_kg, 0);
    return Array.from(map.values())
      .map((r) => {
        const variance_kg = r.actual_kg - r.planned_kg;
        const variance_pct = r.planned_kg > 0 ? (variance_kg / r.planned_kg) * 100 : 0;
        const share_pct = totalActual > 0 ? (r.actual_kg / totalActual) * 100 : 0;
        return { ...r, variance_kg, variance_pct, share_pct };
      })
      .sort((a, b) => b.actual_kg - a.actual_kg);
  }, [visibleBatches]);

  // Daily production trend (tonnes & batch count)
  const dailyData = useMemo<DailyPoint[]>(() => {
    const daysInMonth = new Date(selectedYear, selectedMonth, 0).getDate();
    const dayMap = new Map<string, { kg: number; batches: number }>();
    visibleBatches.forEach((b) => {
      const dayKey = (b.mfg_date || b.created_at).slice(0, 10);
      const cur = dayMap.get(dayKey) || { kg: 0, batches: 0 };
      cur.kg += b.actual_kg;
      cur.batches += 1;
      dayMap.set(dayKey, cur);
    });

    const shortMonth = MONTH_NAMES[selectedMonth - 1].slice(0, 3);
    const out: DailyPoint[] = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const val = dayMap.get(key);
      out.push({
        day: String(d),
        label: `${String(d).padStart(2, '0')} ${shortMonth}`,
        tonnage: val ? +(val.kg / 1000).toFixed(2) : 0,
        batches: val ? val.batches : 0,
      });
    }
    return out;
  }, [visibleBatches, selectedMonth, selectedYear]);

  const topFormulationsChart = useMemo(
    () =>
      formulationRows.slice(0, 8).map((r) => ({
        name: r.sage_code !== '—' ? r.sage_code : r.formulation_name.slice(0, 14),
        fullName: r.formulation_name,
        tonnage: +(r.actual_kg / 1000).toFixed(2),
        batches: r.batches_count,
      })),
    [formulationRows]
  );

  const exportCSV = () => {
    if (activeTab === 'batches') {
      const headers = [
        'Seq',
        'Batch Number',
        'Date',
        'Formulation',
        'Sage Code',
        'Line',
        'Bags',
        'Unit Size (kg)',
        'Planned (t)',
        'Actual (t)',
        'Yield %',
        'Hours',
        'Rate (t/hr)',
        'Status',
      ];
      const rowsCsv = visibleBatches.map((b, i) => [
        i + 1,
        b.batch_number,
        (b.mfg_date || b.created_at).slice(0, 10),
        `"${b.formulation_name.replace(/"/g, '""')}"`,
        b.sage_code,
        `"${b.machine_name}"`,
        b.bags,
        b.unit_size,
        (b.planned_kg / 1000).toFixed(3),
        (b.actual_kg / 1000).toFixed(3),
        b.yield_pct.toFixed(1) + '%',
        b.actual_hours > 0 ? b.actual_hours.toFixed(2) : '',
        b.rate_t_per_hr > 0 ? b.rate_t_per_hr.toFixed(2) : '',
        b.status,
      ]);
      const csv = [headers, ...rowsCsv].map((r) => r.join(',')).join('\n');
      downloadCsv(csv, `production-batches-${MONTH_NAMES[selectedMonth - 1]}-${selectedYear}.csv`);
    } else {
      const headers = [
        'Formulation Name',
        'Sage Code',
        'Batches',
        'Bags',
        'Planned (t)',
        'Actual (t)',
        'Variance (t)',
        'Variance %',
        'Share %',
      ];
      const rowsCsv = formulationRows.map((r) => [
        `"${r.formulation_name.replace(/"/g, '""')}"`,
        r.sage_code,
        r.batches_count,
        r.bags_count,
        (r.planned_kg / 1000).toFixed(3),
        (r.actual_kg / 1000).toFixed(3),
        (r.variance_kg / 1000).toFixed(3),
        r.variance_pct.toFixed(2) + '%',
        r.share_pct.toFixed(1) + '%',
      ]);
      const csv = [headers, ...rowsCsv].map((r) => r.join(',')).join('\n');
      downloadCsv(csv, `production-by-formulation-${MONTH_NAMES[selectedMonth - 1]}-${selectedYear}.csv`);
    }
  };

  function downloadCsv(csv: string, filename: string) {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  const formatDateCell = (iso: string) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  return (
    <div className="-mx-4 -mt-4 -mb-6 min-h-[calc(100vh-4rem)] bg-gradient-to-br from-[#dfe7f0] via-[#e6edf5] to-[#dde6ef] pb-8 sm:-mx-6 sm:-mt-6">
      {/* 1. Executive Dark Navy-to-Teal Command Header */}
      <header className="relative overflow-hidden bg-gradient-to-br from-[#07111f] via-[#0b1c31] to-[#0d2e3d] text-white shadow-md">
        <div className="pointer-events-none absolute -right-24 -top-24 h-60 w-60 rounded-full bg-teal-400/15 blur-3xl" />
        <div className="pointer-events-none absolute -left-20 bottom-0 h-44 w-44 rounded-full bg-[#f39200]/10 blur-3xl" />

        <div className="relative mx-auto max-w-[1600px] px-4 py-4 sm:px-6 space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded border border-teal-400/35 bg-teal-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.16em] text-teal-300">
                  <Factory className="h-3 w-3" /> Manufacturing Intelligence
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                  <CheckCircle2 className="h-3 w-3 text-emerald-300" />
                  {MONTH_NAMES[selectedMonth - 1]} {selectedYear}
                </span>
                <span className="text-[11px] text-slate-400">
                  Updated {lastRefresh.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              <h1 className="mt-1 text-xl font-extrabold tracking-tight text-white sm:text-2xl">
                Production &amp; Manufacturing Report
              </h1>
              <p className="text-xs text-slate-300/80">
                Ordered batch execution ledger, formulation tonnage breakdown, yield attainment, and daily plant output
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 print:hidden">
              <button
                type="button"
                onClick={() => void fetchData()}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold text-white transition hover:bg-white/15 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold text-white transition hover:bg-white/15"
              >
                <Printer className="h-3.5 w-3.5 text-amber-300" />
                Print / PDF
              </button>
              <button
                type="button"
                onClick={exportCSV}
                disabled={visibleBatches.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-extrabold text-slate-950 shadow-xs transition hover:bg-teal-400 disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
            </div>
          </div>

          {/* 5 Frosted-Glass Executive KPI Tiles */}
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-5">
            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Total Output</span>
                <Activity className="h-3.5 w-3.5 text-teal-300" />
              </div>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-white">
                {(kpis.totalActualKg / 1000).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{' '}
                <span className="text-xs font-semibold text-teal-300">t</span>
              </p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">
                Planned {fmtTonnes(kpis.totalPlannedKg, 2)} · {kpis.totalBags.toLocaleString()} bags
              </p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Batches Logged</span>
                <Package className="h-3.5 w-3.5 text-sky-300" />
              </div>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-white">{kpis.totalBatches}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">
                {kpis.completedCount} done · {kpis.inProgressCount} running · {kpis.pendingCount} queued
              </p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Avg Batch Size</span>
                <BarChart3 className="h-3.5 w-3.5 text-amber-300" />
              </div>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-white">
                {(kpis.avgBatchKg / 1000).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{' '}
                <span className="text-xs font-semibold text-amber-300">t</span>
              </p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">
                Across {formulationRows.length} unique formulation{formulationRows.length === 1 ? '' : 's'}
              </p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Plan Attainment</span>
                <Gauge className="h-3.5 w-3.5 text-emerald-300" />
              </div>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-white">{kpis.attainmentPct.toFixed(1)}%</p>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                <div
                  className={`h-full rounded-full ${
                    kpis.attainmentPct >= 95 ? 'bg-emerald-400' : kpis.attainmentPct >= 80 ? 'bg-amber-400' : 'bg-rose-400'
                  }`}
                  style={{ width: `${Math.min(100, kpis.attainmentPct)}%` }}
                />
              </div>
            </div>

            <div className="col-span-2 md:col-span-1 rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Plant Throughput</span>
                <Clock className="h-3.5 w-3.5 text-cyan-300" />
              </div>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-white">
                {kpis.avgRate > 0 ? (
                  <>
                    {kpis.avgRate.toFixed(2)} <span className="text-xs font-semibold text-cyan-300">t/hr</span>
                  </>
                ) : (
                  '—'
                )}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">
                {kpis.totalHours > 0 ? `${kpis.totalHours.toFixed(1)} mfg hrs recorded` : 'No runtime hours logged'}
              </p>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] space-y-4 px-4 pt-4 sm:px-6">
        {/* 2. Elevated Filter & Controls Toolbar */}
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/90 bg-white px-4 py-3 shadow-[0_8px_24px_-12px_rgba(15,23,42,0.14)] print:hidden">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <Calendar className="h-3.5 w-3.5 text-teal-700" />
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(parseInt(e.target.value, 10))}
                className="bg-transparent text-xs font-bold text-slate-800 focus:outline-none"
                aria-label="Select month"
              >
                {MONTH_NAMES.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </select>
              <span className="text-slate-300">/</span>
              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(parseInt(e.target.value, 10))}
                className="bg-transparent text-xs font-bold text-slate-800 focus:outline-none"
                aria-label="Select year"
              >
                {[2024, 2025, 2026, 2027].map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>

            {/* Status Filter Pills */}
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 text-xs font-bold">
              {(
                [
                  { k: 'completed', l: `Completed (${kpis.completedCount})` },
                  { k: 'all', l: `All (${allMonthBatches.length})` },
                  { k: 'in_progress', l: `In Progress (${kpis.inProgressCount})` },
                  { k: 'pending', l: `Pending (${kpis.pendingCount})` },
                ] as const
              ).map((st) => (
                <button
                  key={st.k}
                  type="button"
                  onClick={() => setStatusFilter(st.k)}
                  className={`rounded-md px-2.5 py-1 transition ${
                    statusFilter === st.k ? 'bg-slate-900 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st.l}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Search */}
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search MFP#, formula, code..."
                className="w-56 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:border-teal-500 focus:bg-white focus:outline-none"
              />
            </div>

            {/* Sort Order */}
            {activeTab === 'batches' && (
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
                <ArrowUpDown className="h-3.5 w-3.5 text-slate-500" />
                <select
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as SortMode)}
                  className="bg-transparent text-xs font-semibold text-slate-700 focus:outline-none"
                  aria-label="Sort batches"
                >
                  <option value="batch_asc">Batch # (Ascending)</option>
                  <option value="batch_desc">Batch # (Descending)</option>
                  <option value="date_asc">Date (Oldest First)</option>
                  <option value="date_desc">Date (Newest First)</option>
                  <option value="tonnage_desc">Largest Tonnage</option>
                </select>
              </div>
            )}
          </div>
        </section>

        {/* 3. Main Tabbed Register (Batch Register In Order | Production by Formulation) */}
        <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-[0_8px_24px_-12px_rgba(15,23,42,0.16)]">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-2.5 text-white">
            <div className="inline-flex rounded-lg bg-white/10 p-0.5 text-xs font-bold">
              <button
                type="button"
                onClick={() => setActiveTab('batches')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
                  activeTab === 'batches' ? 'bg-teal-500 text-slate-950 shadow-xs' : 'text-slate-200 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                Batch Register ({visibleBatches.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('formulations')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
                  activeTab === 'formulations' ? 'bg-teal-500 text-slate-950 shadow-xs' : 'text-slate-200 hover:bg-white/10 hover:text-white'
                }`}
              >
                <BarChart3 className="h-3.5 w-3.5" />
                By Formulation ({formulationRows.length})
              </button>
            </div>

            <span className="text-[11px] font-medium text-teal-200/90">
              {activeTab === 'batches'
                ? 'Click any batch number to open its Batch Workspace'
                : 'Aggregated output & tonnage share per formulation'}
            </span>
          </div>

          {activeTab === 'batches' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="border-b border-slate-200 bg-slate-50/90 text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-3 text-center w-10">#</th>
                    <th className="px-3 py-3 text-left">Batch #</th>
                    <th className="px-3 py-3 text-left">Mfg Date</th>
                    <th className="px-3 py-3 text-left">Formulation &amp; Code</th>
                    <th className="px-3 py-3 text-left">Line</th>
                    <th className="px-3 py-3 text-right">Bags</th>
                    <th className="px-3 py-3 text-right">Planned (t)</th>
                    <th className="px-3 py-3 text-right">Actual (t)</th>
                    <th className="px-3 py-3 text-right">Yield %</th>
                    <th className="px-3 py-3 text-right">Hours / Rate</th>
                    <th className="px-3 py-3 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan={11} className="py-16 text-center">
                        <RefreshCw className="mx-auto h-6 w-6 animate-spin text-teal-600" />
                        <p className="mt-2 text-xs text-slate-500">Loading production batches...</p>
                      </td>
                    </tr>
                  ) : visibleBatches.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="py-16 text-center text-slate-500">
                        <Package className="mx-auto mb-2 h-10 w-10 opacity-30" />
                        <p className="text-sm font-semibold text-slate-700">No production batches match this filter</p>
                        <p className="mt-0.5 text-xs text-slate-400">
                          Try switching status to <strong>All</strong> or choosing another month.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    visibleBatches.map((b, idx) => (
                      <tr key={b.id} className="odd:bg-white even:bg-slate-50/50 transition hover:bg-teal-50/40">
                        <td className="px-3 py-2.5 text-center font-mono text-[11px] font-semibold text-slate-400">
                          {idx + 1}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <Link
                            to={`/production-orders?orderId=${encodeURIComponent(b.id)}`}
                            className="inline-flex items-center gap-1 font-mono text-xs font-extrabold text-[#0a1829] hover:text-teal-700 hover:underline"
                          >
                            {b.batch_number}
                            <ExternalLink className="h-3 w-3 text-slate-400 print:hidden" />
                          </Link>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap font-mono text-[11px] text-slate-600">
                          {formatDateCell(b.mfg_date || b.created_at)}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-900">{b.formulation_name}</span>
                            <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                              {b.sage_code}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-slate-600">{b.machine_name}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          <span className="font-bold">{b.bags.toLocaleString()}</span>
                          <span className="ml-1 text-[10px] text-slate-400">×{b.unit_size}kg</span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {fmtTonnes(b.planned_kg, 2)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-extrabold text-slate-900 whitespace-nowrap">
                          {fmtTonnes(b.actual_kg, 2)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                          {b.actual_kg > 0 ? (
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold ${
                                b.yield_pct >= 98
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : b.yield_pct >= 90
                                    ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                              }`}
                            >
                              {b.yield_pct.toFixed(1)}%
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-[11px] text-slate-600 whitespace-nowrap">
                          {b.actual_hours > 0 ? (
                            <span>
                              {b.actual_hours.toFixed(1)}h ·{' '}
                              <strong className="text-teal-700">{b.rate_t_per_hr.toFixed(2)} t/h</strong>
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-center whitespace-nowrap">
                          <StatusBadge status={b.status} />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                {visibleBatches.length > 0 && (
                  <tfoot>
                    <tr className="border-t-2 border-slate-300 bg-slate-100 font-bold text-slate-900">
                      <td className="px-3 py-3" colSpan={5}>
                        GRAND TOTALS ({visibleBatches.length} batch{visibleBatches.length === 1 ? '' : 'es'})
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums">{kpis.totalBags.toLocaleString()}</td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums">{fmtTonnes(kpis.totalPlannedKg, 2)}</td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums text-teal-800">
                        {fmtTonnes(kpis.totalActualKg, 2)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums">{kpis.attainmentPct.toFixed(1)}%</td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums">
                        {kpis.totalHours > 0 ? `${kpis.totalHours.toFixed(1)}h · ${kpis.avgRate.toFixed(2)} t/h` : '—'}
                      </td>
                      <td className="px-3 py-3" />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="border-b border-slate-200 bg-slate-50/90 text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-left">Formulation Name</th>
                    <th className="px-4 py-3 text-left">Sage Code</th>
                    <th className="px-4 py-3 text-right">Batches</th>
                    <th className="px-4 py-3 text-right">Bags</th>
                    <th className="px-4 py-3 text-right">Planned (t)</th>
                    <th className="px-4 py-3 text-right">Actual (t)</th>
                    <th className="px-4 py-3 text-right">Variance (t)</th>
                    <th className="px-4 py-3 text-left w-44">Share of Output</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {formulationRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-16 text-center text-slate-400">
                        No formulation output recorded for this filter.
                      </td>
                    </tr>
                  ) : (
                    formulationRows.map((row) => (
                      <tr key={row.sage_code + row.formulation_name} className="odd:bg-white even:bg-slate-50/50 hover:bg-teal-50/40">
                        <td className="px-4 py-3 font-bold text-slate-900">{row.formulation_name}</td>
                        <td className="px-4 py-3">
                          <span className="rounded border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-bold text-slate-700">
                            {row.sage_code}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-700">
                          {row.batches_count}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-700">
                          {row.bags_count.toLocaleString()}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                          {fmtTonnes(row.planned_kg, 2)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-extrabold tabular-nums text-slate-900">
                          {fmtTonnes(row.actual_kg, 2)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">
                          <span className={`font-bold ${row.variance_kg >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                            {row.variance_kg >= 0 ? '+' : ''}
                            {fmtTonnes(row.variance_kg, 2)}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-teal-600 to-emerald-500"
                                style={{ width: `${Math.min(100, row.share_pct)}%` }}
                              />
                            </div>
                            <span className="w-11 text-right font-mono text-[11px] font-bold text-slate-700 tabular-nums">
                              {row.share_pct.toFixed(1)}%
                            </span>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                {formulationRows.length > 0 && (
                  <tfoot>
                    <tr className="border-t-2 border-slate-300 bg-slate-100 font-bold text-slate-900">
                      <td className="px-4 py-3" colSpan={2}>
                        TOTALS
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{kpis.totalBatches}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{kpis.totalBags.toLocaleString()}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{fmtTonnes(kpis.totalPlannedKg, 2)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-teal-800">
                        {fmtTonnes(kpis.totalActualKg, 2)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        <span className={kpis.totalActualKg - kpis.totalPlannedKg >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                          {kpis.totalActualKg - kpis.totalPlannedKg >= 0 ? '+' : ''}
                          {fmtTonnes(kpis.totalActualKg - kpis.totalPlannedKg, 2)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">100.0%</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
        </section>

        {/* 4. Executive Visual Analytics Row */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Top Formulations by Tonnage */}
          <section className="overflow-hidden rounded-xl border border-slate-200/90 border-t-2 border-t-teal-600 bg-white shadow-[0_8px_24px_-12px_rgba(15,23,42,0.16)]">
            <div className="border-b border-slate-100 bg-gradient-to-r from-slate-50 via-teal-50/30 to-white px-5 py-3">
              <h3 className="text-sm font-bold text-slate-900">Top Formulations by Tonnage</h3>
              <p className="text-[11px] text-slate-500">Highest volume feed products manufactured in {MONTH_NAMES[selectedMonth - 1]}</p>
            </div>
            <div className="p-4">
              {topFormulationsChart.length > 0 ? (
                <ResponsiveContainer width="100%" height={260}>
                  <BarChart data={topFormulationsChart} layout="vertical" margin={{ left: 8, right: 20, top: 4, bottom: 4 }}>
                    <defs>
                      <linearGradient id="prodReportBar" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stopColor="#0f766e" />
                        <stop offset="100%" stopColor="#14b8a6" />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                    <XAxis type="number" tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v) => `${v} t`} axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="name" width={78} tick={{ fontSize: 11, fill: '#334155', fontWeight: 600 }} axisLine={false} tickLine={false} />
                    <Tooltip
                      formatter={(v: any, _name: any, item: any) => [
                        `${Number(v).toFixed(2)} t (${item?.payload?.batches || 0} batch${item?.payload?.batches === 1 ? '' : 'es'})`,
                        item?.payload?.fullName || 'Output',
                      ]}
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        color: '#fff',
                        border: 'none',
                        borderRadius: '10px',
                        fontSize: '12px',
                      }}
                    />
                    <Bar dataKey="tonnage" fill="url(#prodReportBar)" radius={[0, 6, 6, 0]} barSize={20} />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex h-60 items-center justify-center text-xs text-slate-400">
                  {loading ? <RefreshCw className="h-5 w-5 animate-spin text-teal-600" /> : 'No production data for this period'}
                </div>
              )}
            </div>
          </section>

          {/* Daily Production Trend */}
          <section className="overflow-hidden rounded-xl border border-slate-200/90 border-t-2 border-t-sky-600 bg-white shadow-[0_8px_24px_-12px_rgba(15,23,42,0.16)]">
            <div className="border-b border-slate-100 bg-gradient-to-r from-slate-50 via-sky-50/30 to-white px-5 py-3">
              <h3 className="text-sm font-bold text-slate-900">Daily Production Output (Tonnes)</h3>
              <p className="text-[11px] text-slate-500">Day-by-day manufacturing volume across {MONTH_NAMES[selectedMonth - 1]} {selectedYear}</p>
            </div>
            <div className="p-4">
              {dailyData.some((d) => d.tonnage > 0) ? (
                <ResponsiveContainer width="100%" height={260}>
                  <AreaChart data={dailyData} margin={{ left: -8, right: 10, top: 8, bottom: 4 }}>
                    <defs>
                      <linearGradient id="dailyProdFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#0284c7" stopOpacity={0.35} />
                        <stop offset="100%" stopColor="#0284c7" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v) => `${v} t`} axisLine={false} tickLine={false} />
                    <Tooltip
                      labelFormatter={(_l, payload) => payload?.[0]?.payload?.label || _l}
                      formatter={(v: any, _n: any, item: any) => [
                        `${Number(v).toFixed(2)} t (${item?.payload?.batches || 0} batch${item?.payload?.batches === 1 ? '' : 'es'})`,
                        'Output',
                      ]}
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        color: '#fff',
                        border: 'none',
                        borderRadius: '10px',
                        fontSize: '12px',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="tonnage"
                      stroke="#0284c7"
                      strokeWidth={2.5}
                      fill="url(#dailyProdFill)"
                      activeDot={{ r: 4.5, fill: '#0284c7', stroke: '#fff', strokeWidth: 2 }}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex h-60 items-center justify-center text-xs text-slate-400">
                  {loading ? <RefreshCw className="h-5 w-5 animate-spin text-sky-600" /> : 'No daily output recorded for this period'}
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
