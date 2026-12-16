import { useCallback, useEffect, useMemo, useState } from 'react';
import { eachDayOfInterval, format, parseISO, startOfMonth, subDays } from 'date-fns';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  BarChart3,
  Boxes,
  CalendarDays,
  Download,
  Factory,
  Layers,
  RefreshCw,
  Search,
  Truck,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import * as XLSX from 'xlsx';
import { supabase } from '../lib/supabase';
import StatusBadge from '../components/ui/StatusBadge';
import { useRealtimeRefresh } from '../hooks/useRealtimeRefresh';

type ViewMode = 'date' | 'batch';

interface ProdBatch {
  id: string;
  batch_number: string;
  status: string;
  planned_qty: number;
  actual_qty: number;
  actual_bags: number | null;
  unit_size: string | null;
  completed_at: string | null;
  planned_start: string | null;
  created_at: string;
  productName: string;
  productCode: string;
  lineName: string;
}

interface DispatchRow {
  id: string;
  dispatch_number: string;
  dispatch_date: string;
  dispatch_type: string;
  status: string;
  destination: string;
  vehicle: string;
  driver: string;
  total_weight: number;
  items: Array<{
    batch_number: string | null;
    quantity: number;
    quantity_bags: number;
    productName: string;
    productCode: string;
  }>;
}

interface GrnReceipt {
  id: string;
  date: string;
  qtyKg: number;
  truck: string;
}

const PIE_COLORS = ['#0d9488', '#f59e0b', '#0284c7', '#6366f1', '#10b981', '#ec4899', '#8b5cf6', '#64748b'];

function safeDay(v?: string | null): string {
  if (!v) return '';
  return String(v).slice(0, 10);
}

function fmtMt(kg: number): string {
  return (kg / 1000).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtNum(n: number, decimals = 0): string {
  return n.toLocaleString('en-GB', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function relObj<T>(v: T | T[] | null | undefined): T | null {
  if (!v) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

export default function LogisticsStockMovementPage() {
  const [viewMode, setViewMode] = useState<ViewMode>('date');
  const [startDate, setStartDate] = useState(() => format(startOfMonth(new Date()), 'yyyy-MM-dd'));
  const [endDate, setEndDate] = useState(() => format(new Date(), 'yyyy-MM-dd'));
  const [search, setSearch] = useState('');
  const [batches, setBatches] = useState<ProdBatch[]>([]);
  const [dispatches, setDispatches] = useState<DispatchRow[]>([]);
  const [inboundGrns, setInboundGrns] = useState<GrnReceipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [prodRes, dispRes, grnRes] = await Promise.all([
        supabase
          .from('production_orders')
          .select('id, batch_number, status, planned_qty, actual_qty, actual_bags, unit_size, completed_at, planned_start, created_at, formulations(name, code, sage_code), machines(name)')
          .neq('status', 'cancelled')
          .order('created_at', { ascending: false })
          .limit(600),
        supabase
          .from('dispatch_orders')
          .select('id, dispatch_number, dispatch_date, dispatch_type, status, customer_name, vehicle_number, driver_name, total_weight, branches(name), dispatch_items(batch_number, quantity, quantity_bags, formulations(name, code, sage_code))')
          .gte('dispatch_date', startDate)
          .lte('dispatch_date', `${endDate}T23:59:59`)
          .neq('status', 'cancelled')
          .order('dispatch_date', { ascending: false }),
        supabase
          .from('goods_received_notes')
          .select('id, received_date, wb_vehicle_reg, status, grn_items(received_qty)')
          .gte('received_date', startDate)
          .lte('received_date', `${endDate}T23:59:59`)
          .neq('status', 'cancelled'),
      ]);

      // Normalize production batches in selected date range
      const prodList: ProdBatch[] = [];
      for (const p of (prodRes.data as any[]) || []) {
        const refDay = safeDay(p.completed_at || p.planned_start || p.created_at);
        if (!refDay || refDay < startDate || refDay > endDate) continue;
        const form = relObj<any>(p.formulations);
        const mach = relObj<any>(p.machines);
        prodList.push({
          id: p.id,
          batch_number: p.batch_number || '—',
          status: p.status || 'pending',
          planned_qty: Number(p.planned_qty || 0),
          actual_qty: Number(p.actual_qty || p.planned_qty || 0),
          actual_bags: p.actual_bags != null ? Number(p.actual_bags) : null,
          unit_size: p.unit_size || null,
          completed_at: p.completed_at || null,
          planned_start: p.planned_start || null,
          created_at: p.created_at,
          productName: form?.name || 'Unknown Product',
          productCode: form?.sage_code || form?.code || '—',
          lineName: mach?.name || 'Main Plant',
        });
      }
      setBatches(prodList);

      // Normalize dispatch orders
      const dispList: DispatchRow[] = [];
      for (const d of (dispRes.data as any[]) || []) {
        const br = relObj<any>(d.branches);
        const rawItems = Array.isArray(d.dispatch_items) ? d.dispatch_items : [];
        const items = rawItems.map((it: any) => {
          const fm = relObj<any>(it.formulations);
          return {
            batch_number: it.batch_number ? String(it.batch_number).trim() : null,
            quantity: Number(it.quantity || 0),
            quantity_bags: Number(it.quantity_bags || 0),
            productName: fm?.name || 'Finished Feed',
            productCode: fm?.sage_code || fm?.code || '—',
          };
        });
        const itemsWeight = items.reduce((s: number, i: any) => s + i.quantity, 0);
        dispList.push({
          id: d.id,
          dispatch_number: d.dispatch_number || '—',
          dispatch_date: safeDay(d.dispatch_date),
          dispatch_type: d.dispatch_type || 'branch_transfer',
          status: d.status || 'pending',
          destination: br?.name || d.customer_name || 'Direct Customer',
          vehicle: d.vehicle_number || '—',
          driver: d.driver_name || '—',
          total_weight: Number(d.total_weight || itemsWeight || 0),
          items,
        });
      }
      setDispatches(dispList);

      // Normalize inbound GRN deliveries
      const grnList: GrnReceipt[] = [];
      for (const g of (grnRes.data as any[]) || []) {
        const gItems = Array.isArray(g.grn_items) ? g.grn_items : [];
        const qtyKg = gItems.reduce((s: number, it: any) => s + Number(it.received_qty || 0), 0);
        grnList.push({
          id: g.id,
          date: safeDay(g.received_date),
          qtyKg,
          truck: g.wb_vehicle_reg || '—',
        });
      }
      setInboundGrns(grnList);
      setLastRefreshed(new Date());
    } finally {
      if (!silent) setLoading(false);
    }
  }, [startDate, endDate]);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  useRealtimeRefresh(
    'logistics-stock-movement-live',
    ['production_orders', 'dispatch_orders', 'dispatch_items', 'goods_received_notes'],
    () => loadData(true)
  );

  const applyPreset = (preset: 'today' | 'last_7' | 'this_month' | 'last_30') => {
    const today = new Date();
    if (preset === 'today') {
      const d = format(today, 'yyyy-MM-dd');
      setStartDate(d);
      setEndDate(d);
    } else if (preset === 'last_7') {
      setStartDate(format(subDays(today, 6), 'yyyy-MM-dd'));
      setEndDate(format(today, 'yyyy-MM-dd'));
    } else if (preset === 'last_30') {
      setStartDate(format(subDays(today, 29), 'yyyy-MM-dd'));
      setEndDate(format(today, 'yyyy-MM-dd'));
    } else {
      setStartDate(format(startOfMonth(today), 'yyyy-MM-dd'));
      setEndDate(format(today, 'yyyy-MM-dd'));
    }
  };

  const q = search.trim().toLowerCase();

  // 1. BY DATE aggregation
  const dateRows = useMemo(() => {
    const map = new Map<
      string,
      {
        date: string;
        label: string;
        inboundKg: number;
        inboundTrucks: number;
        producedKg: number;
        batchCount: number;
        dispatchedKg: number;
        dispatchCount: number;
      }
    >();

    try {
      for (const d of eachDayOfInterval({ start: parseISO(startDate), end: parseISO(endDate) })) {
        const k = format(d, 'yyyy-MM-dd');
        map.set(k, {
          date: k,
          label: format(d, 'dd MMM'),
          inboundKg: 0,
          inboundTrucks: 0,
          producedKg: 0,
          batchCount: 0,
          dispatchedKg: 0,
          dispatchCount: 0,
        });
      }
    } catch {
      /* ignore invalid date range */
    }

    for (const g of inboundGrns) {
      if (!g.date) continue;
      const row = map.get(g.date);
      if (row) {
        row.inboundKg += g.qtyKg;
        row.inboundTrucks += 1;
      }
    }

    for (const b of batches) {
      if (q && !`${b.batch_number} ${b.productName} ${b.productCode} ${b.lineName}`.toLowerCase().includes(q)) {
        continue;
      }
      const dKey = safeDay(b.completed_at || b.planned_start || b.created_at);
      const row = map.get(dKey);
      if (row) {
        row.producedKg += b.actual_qty;
        row.batchCount += 1;
      }
    }

    for (const d of dispatches) {
      if (
        q &&
        !`${d.dispatch_number} ${d.destination} ${d.vehicle} ${d.driver} ${d.items.map((i) => `${i.batch_number || ''} ${i.productName}`).join(' ')}`
          .toLowerCase()
          .includes(q)
      ) {
        continue;
      }
      const row = map.get(d.dispatch_date);
      if (row) {
        row.dispatchedKg += d.total_weight;
        row.dispatchCount += 1;
      }
    }

    return Array.from(map.values()).map((r) => ({
      ...r,
      inboundMt: Math.round((r.inboundKg / 1000) * 100) / 100,
      producedMt: Math.round((r.producedKg / 1000) * 100) / 100,
      dispatchedMt: Math.round((r.dispatchedKg / 1000) * 100) / 100,
      netFgKg: r.producedKg - r.dispatchedKg,
    }));
  }, [startDate, endDate, inboundGrns, batches, dispatches, q]);

  // 2. BY BATCH aggregation (Production Batches cross-referenced with Dispatches)
  const batchRows = useMemo(() => {
    const dispatchByBatch = new Map<string, { kg: number; bags: number; dnotes: Set<string>; destinations: Set<string> }>();
    for (const d of dispatches) {
      for (const it of d.items) {
        const bn = (it.batch_number || '').trim().toUpperCase();
        if (!bn) continue;
        const entry = dispatchByBatch.get(bn) || {
          kg: 0,
          bags: 0,
          dnotes: new Set<string>(),
          destinations: new Set<string>(),
        };
        entry.kg += it.quantity;
        entry.bags += it.quantity_bags;
        entry.dnotes.add(d.dispatch_number);
        entry.destinations.add(d.destination);
        dispatchByBatch.set(bn, entry);
      }
    }

    return batches
      .filter((b) => !q || `${b.batch_number} ${b.productName} ${b.productCode} ${b.lineName}`.toLowerCase().includes(q))
      .map((b) => {
        const key = b.batch_number.trim().toUpperCase();
        const disp = dispatchByBatch.get(key);
        const dispatchedKg = disp?.kg || 0;
        const remainingKg = Math.max(0, b.actual_qty - dispatchedKg);
        const dateStr = safeDay(b.completed_at || b.planned_start || b.created_at);
        return {
          ...b,
          date: dateStr,
          producedMt: Math.round((b.actual_qty / 1000) * 100) / 100,
          dispatchedKg,
          dispatchedMt: Math.round((dispatchedKg / 1000) * 100) / 100,
          remainingKg,
          remainingMt: Math.round((remainingKg / 1000) * 100) / 100,
          dnotes: disp ? Array.from(disp.dnotes) : [],
          destinations: disp ? Array.from(disp.destinations) : [],
        };
      });
  }, [batches, dispatches, q]);

  // Top Dispatch Destinations (for visual pie/bar chart)
  const destinationBreakdown = useMemo(() => {
    const byDest = new Map<string, { name: string; kg: number; trips: number }>();
    for (const d of dispatches) {
      if (q && !`${d.dispatch_number} ${d.destination} ${d.vehicle}`.toLowerCase().includes(q)) continue;
      const cur = byDest.get(d.destination) || { name: d.destination, kg: 0, trips: 0 };
      cur.kg += d.total_weight;
      cur.trips += 1;
      byDest.set(d.destination, cur);
    }
    return Array.from(byDest.values())
      .map((r) => ({ ...r, mt: Math.round((r.kg / 1000) * 100) / 100 }))
      .sort((a, b) => b.kg - a.kg)
      .slice(0, 8);
  }, [dispatches, q]);

  const kpis = useMemo(() => {
    const totalInboundKg = dateRows.reduce((s, r) => s + r.inboundKg, 0);
    const totalProducedKg = dateRows.reduce((s, r) => s + r.producedKg, 0);
    const totalDispatchedKg = dateRows.reduce((s, r) => s + r.dispatchedKg, 0);
    const totalTrips = dateRows.reduce((s, r) => s + r.dispatchCount, 0);
    const totalBatches = dateRows.reduce((s, r) => s + r.batchCount, 0);
    const totalInboundTrucks = dateRows.reduce((s, r) => s + r.inboundTrucks, 0);
    return {
      totalInboundKg,
      totalProducedKg,
      totalDispatchedKg,
      totalTrips,
      totalBatches,
      totalInboundTrucks,
      netFgKg: totalProducedKg - totalDispatchedKg,
    };
  }, [dateRows]);

  const exportExcel = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        dateRows.map((r) => ({
          Date: r.date,
          'Inbound Trucks': r.inboundTrucks,
          'Inbound RM (MT)': r.inboundMt,
          'Batches Produced': r.batchCount,
          'Produced FG (MT)': r.producedMt,
          'Dispatches Out': r.dispatchCount,
          'Dispatched FG (MT)': r.dispatchedMt,
          'Net FG Movement (MT)': Math.round((r.netFgKg / 1000) * 100) / 100,
        }))
      ),
      'Movement by Date'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        batchRows.map((b) => ({
          Date: b.date,
          'Batch #': b.batch_number,
          Code: b.productCode,
          Product: b.productName,
          Line: b.lineName,
          'Produced (kg)': b.actual_qty,
          'Dispatched (kg)': b.dispatchedKg,
          'Remaining (kg)': b.remainingKg,
          'Linked D-Notes': b.dnotes.join(', '),
          Destinations: b.destinations.join(', '),
          Status: b.status,
        }))
      ),
      'Movement by Batch'
    );
    XLSX.writeFile(wb, `Logistics-Stock-Movement_${startDate}_to_${endDate}.xlsx`);
  };

  return (
    <div className="space-y-5 p-1 sm:p-4 lg:p-6 max-w-[1600px] mx-auto">
      {/* Executive Logistics Header */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0a1829] via-[#0d2137] to-[#0b2336] p-5 sm:p-6 text-white shadow-xl">
        <div className="pointer-events-none absolute -right-20 -top-20 h-60 w-60 rounded-full bg-amber-500/10 blur-3xl" />
        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-amber-400/35 bg-amber-500/15 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-amber-200">
              <Truck className="h-3.5 w-3.5" />
              Logistics &amp; Fleet Visibility
            </div>
            <h1 className="mt-2 text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
              Stock Movement Analytics
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-300">
              Live graphic visibility of inbound deliveries, production batches, and outbound dispatches — organized by <strong>Date</strong> and by <strong>Batch</strong>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs">
              <CalendarDays className="h-3.5 w-3.5 text-teal-300" />
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="bg-transparent text-white outline-none [color-scheme:dark]"
              />
              <span className="text-slate-400">to</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="bg-transparent text-white outline-none [color-scheme:dark]"
              />
            </div>

            <button
              type="button"
              onClick={() => void loadData(false)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-teal-400 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            <button
              type="button"
              onClick={exportExcel}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20 disabled:opacity-60"
            >
              <Download className="h-3.5 w-3.5 text-amber-300" />
              Export Excel
            </button>
          </div>
        </div>

        <div className="relative mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3 text-xs text-slate-300">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-400 mr-1">Range:</span>
            {[
              { id: 'today' as const, label: 'Today' },
              { id: 'last_7' as const, label: 'Last 7 Days' },
              { id: 'this_month' as const, label: 'Month-to-Date' },
              { id: 'last_30' as const, label: 'Last 30 Days' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p.id)}
                className="rounded-md border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:bg-white/15"
              >
                {p.label}
              </button>
            ))}
          </div>
          <span className="text-[11px] text-teal-200">
            {lastRefreshed ? `Live updated ${format(lastRefreshed, 'HH:mm:ss')}` : 'Syncing...'}
          </span>
        </div>
      </section>

      {/* KPI Strip */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-emerald-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Inbound RM Received</span>
            <ArrowDownToLine className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-900 tabular-nums">
            {fmtMt(kpis.totalInboundKg)} <span className="text-sm font-semibold text-slate-500">MT</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">{kpis.totalInboundTrucks} inbound GRV deliveries</p>
        </div>

        <div className="rounded-xl border border-teal-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Batches Produced</span>
            <Factory className="h-4 w-4 text-teal-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-900 tabular-nums">
            {fmtMt(kpis.totalProducedKg)} <span className="text-sm font-semibold text-slate-500">MT</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">{kpis.totalBatches} MFP production batches</p>
        </div>

        <div className="rounded-xl border border-amber-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700">Dispatched Out</span>
            <ArrowUpFromLine className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-900 tabular-nums">
            {fmtMt(kpis.totalDispatchedKg)} <span className="text-sm font-semibold text-slate-500">MT</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">{kpis.totalTrips} D-Notes / truck trips</p>
        </div>

        <div className="rounded-xl border border-sky-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-sky-700">Net FG Floor Buffer</span>
            <Boxes className="h-4 w-4 text-sky-600" />
          </div>
          <p className={`mt-2 text-2xl font-extrabold tabular-nums ${kpis.netFgKg >= 0 ? 'text-teal-700' : 'text-rose-700'}`}>
            {kpis.netFgKg >= 0 ? '+' : ''}
            {fmtMt(kpis.netFgKg)} <span className="text-sm font-semibold text-slate-500">MT</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">Produced minus Dispatched in period</p>
        </div>
      </section>

      {/* View Switcher (1. By Date | 2. By Batch) + Search */}
      <section className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setViewMode('date')}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-extrabold transition-colors ${
              viewMode === 'date' ? 'bg-[#0a1829] text-white shadow-xs' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <CalendarDays className={`h-4 w-4 ${viewMode === 'date' ? 'text-teal-300' : 'text-slate-500'}`} />
            1. By Date (Daily Movement)
          </button>
          <button
            type="button"
            onClick={() => setViewMode('batch')}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-extrabold transition-colors ${
              viewMode === 'batch' ? 'bg-[#0a1829] text-white shadow-xs' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Layers className={`h-4 w-4 ${viewMode === 'batch' ? 'text-amber-300' : 'text-slate-500'}`} />
            2. By Batch (MFP Traceability)
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter batch #, product, branch, truck..."
            className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs outline-none focus:border-teal-600 focus:bg-white"
          />
        </div>
      </section>

      {/* VIEW 1: BY DATE */}
      {viewMode === 'date' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
            {/* Main Daily Graphic Chart */}
            <section className="xl:col-span-8 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900">Daily Stock Movement Trend (MT)</h2>
                  <p className="text-xs text-slate-500">
                    Inbound Raw Materials vs Production Batches vs Outbound Dispatches ({startDate} to {endDate})
                  </p>
                </div>
                <BarChart3 className="h-4 w-4 text-teal-600" />
              </div>
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={dateRows} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="gradProd" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#0d9488" stopOpacity={0.35} />
                        <stop offset="95%" stopColor="#0d9488" stopOpacity={0.02} />
                      </linearGradient>
                      <linearGradient id="gradDisp" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.35} />
                        <stop offset="95%" stopColor="#f59e0b" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit="t" />
                    <Tooltip
                      formatter={(val: any) => [`${Number(val).toFixed(2)} MT`, '']}
                      contentStyle={{ borderRadius: 10, borderColor: '#cbd5e1', fontSize: 12 }}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Area type="monotone" dataKey="inboundMt" name="Inbound RM (GRV)" stroke="#10b981" fill="none" strokeWidth={2} strokeDasharray="4 3" />
                    <Area type="monotone" dataKey="producedMt" name="Produced FG (Batches)" stroke="#0d9488" fill="url(#gradProd)" strokeWidth={2.5} />
                    <Area type="monotone" dataKey="dispatchedMt" name="Dispatched Out (D-Notes)" stroke="#f59e0b" fill="url(#gradDisp)" strokeWidth={2.5} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </section>

            {/* Top Destinations Pie Chart */}
            <section className="xl:col-span-4 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
              <h2 className="text-sm font-extrabold text-slate-900">Dispatched Volume by Destination</h2>
              <p className="text-xs text-slate-500">Top branches &amp; direct customers (MT)</p>
              {destinationBreakdown.length === 0 ? (
                <div className="flex h-64 items-center justify-center text-xs text-slate-400">
                  No dispatches recorded in this date range.
                </div>
              ) : (
                <div className="mt-2 h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={destinationBreakdown}
                        dataKey="mt"
                        nameKey="name"
                        cx="50%"
                        cy="46%"
                        innerRadius={48}
                        outerRadius={78}
                        paddingAngle={2}
                      >
                        {destinationBreakdown.map((entry, idx) => (
                          <Cell key={entry.name} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip formatter={(val: any) => [`${Number(val).toFixed(2)} MT`, 'Dispatched']} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
            </section>
          </div>

          {/* Daily Breakdown Table */}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="border-b border-slate-200 px-4 py-3">
              <h2 className="text-sm font-extrabold text-slate-900">Daily Movement Summary Table</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 text-left">Date</th>
                    <th className="px-3 py-2.5 text-right text-emerald-700">Inbound Trucks</th>
                    <th className="px-3 py-2.5 text-right text-emerald-700">Inbound RM (MT)</th>
                    <th className="px-3 py-2.5 text-right text-teal-700">Batches</th>
                    <th className="px-3 py-2.5 text-right text-teal-700">Produced FG (MT)</th>
                    <th className="px-3 py-2.5 text-right text-amber-700">D-Notes Out</th>
                    <th className="px-3 py-2.5 text-right text-amber-700">Dispatched (MT)</th>
                    <th className="px-4 py-2.5 text-right">Net FG (MT)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {dateRows.map((r) => (
                    <tr key={r.date} className="hover:bg-slate-50">
                      <td className="px-4 py-2 font-mono font-semibold text-slate-800">{r.date}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-600">{r.inboundTrucks || '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums font-semibold text-emerald-700">
                        {r.inboundMt > 0 ? r.inboundMt.toFixed(2) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-600">{r.batchCount || '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums font-bold text-teal-700">
                        {r.producedMt > 0 ? r.producedMt.toFixed(2) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-600">{r.dispatchCount || '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums font-bold text-amber-700">
                        {r.dispatchedMt > 0 ? r.dispatchedMt.toFixed(2) : '—'}
                      </td>
                      <td className={`px-4 py-2 text-right tabular-nums font-bold ${r.netFgKg >= 0 ? 'text-slate-800' : 'text-rose-700'}`}>
                        {r.producedKg === 0 && r.dispatchedKg === 0 ? '—' : `${r.netFgKg >= 0 ? '+' : ''}${fmtMt(r.netFgKg)}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* VIEW 2: BY BATCH */}
      {viewMode === 'batch' && (
        <div className="space-y-5">
          {/* Batch Produced vs Dispatched Graphic Bar Chart */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-3">
              <h2 className="text-sm font-extrabold text-slate-900">Batch Movement: Produced vs Dispatched (Top 15 Batches in Period)</h2>
              <p className="text-xs text-slate-500">Compare metric tonnes produced per MFP batch against tonnage already dispatched on D-Notes</p>
            </div>
            {batchRows.length === 0 ? (
              <div className="flex h-56 items-center justify-center text-xs text-slate-400">
                No production batches recorded in this period.
              </div>
            ) : (
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={batchRows.slice(0, 15)} margin={{ top: 8, right: 16, left: 0, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="batch_number" tick={{ fontSize: 10, fill: '#475569' }} angle={-20} textAnchor="end" height={45} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit="t" />
                    <Tooltip
                      formatter={(val: any) => [`${Number(val).toFixed(2)} MT`, '']}
                      contentStyle={{ borderRadius: 10, borderColor: '#cbd5e1', fontSize: 12 }}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="producedMt" name="Produced (MT)" fill="#0d9488" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="dispatchedMt" name="Dispatched (MT)" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>

          {/* Batch Traceability Table */}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <h2 className="text-sm font-extrabold text-slate-900">Batch-by-Batch Stock Movement Register</h2>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-600">
                {batchRows.length} batch{batchRows.length === 1 ? '' : 'es'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th>
                    <th className="px-3 py-2.5 text-left">Batch #</th>
                    <th className="px-3 py-2.5 text-left">Product</th>
                    <th className="px-3 py-2.5 text-left">Line</th>
                    <th className="px-3 py-2.5 text-right text-teal-700">Produced (kg)</th>
                    <th className="px-3 py-2.5 text-right text-amber-700">Dispatched (kg)</th>
                    <th className="px-3 py-2.5 text-right">Remaining (kg)</th>
                    <th className="px-3 py-2.5 text-left">D-Notes / Destinations</th>
                    <th className="px-3 py-2.5 text-left">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {batchRows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-slate-400">
                        No batches match your filter.
                      </td>
                    </tr>
                  ) : (
                    batchRows.map((b) => (
                      <tr key={b.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono whitespace-nowrap">{b.date}</td>
                        <td className="px-3 py-2 font-mono font-bold text-slate-900 whitespace-nowrap">{b.batch_number}</td>
                        <td className="px-3 py-2">
                          <p className="font-semibold text-slate-900">{b.productName}</p>
                          <p className="font-mono text-[10px] text-slate-400">{b.productCode}</p>
                        </td>
                        <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{b.lineName}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-teal-700 tabular-nums">
                          {fmtNum(b.actual_qty)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-amber-700 tabular-nums">
                          {b.dispatchedKg > 0 ? fmtNum(b.dispatchedKg) : '—'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold text-slate-800 tabular-nums">
                          {fmtNum(b.remainingKg)}
                        </td>
                        <td className="px-3 py-2 text-[11px] text-slate-600 max-w-[220px]">
                          {b.dnotes.length > 0 ? (
                            <>
                              <span className="font-mono font-semibold text-slate-800">{b.dnotes.join(', ')}</span>
                              <span className="block text-[10px] text-slate-500 truncate">{b.destinations.join(', ')}</span>
                            </>
                          ) : (
                            <span className="text-slate-400">Ready on floor</span>
                          )}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <StatusBadge status={b.status} />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
