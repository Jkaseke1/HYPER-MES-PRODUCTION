import { useEffect, useMemo, useState, useCallback } from 'react';
import { format } from 'date-fns';
import {
  Area, Bar, BarChart, Cell, Pie, PieChart, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Line, ComposedChart,
} from 'recharts';
import {
  AlertTriangle, RefreshCw, Activity, Gauge,
  Layers, Scale, Sparkles, Factory, Truck,
  Clock, ArrowRight, Package, ClipboardList, FlaskConical, ShieldCheck, BarChart3
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import type { ProductionOrder, RawMaterial, MonthlyTrendRow, InventoryForecastRow, DispatchOrder } from '../types/database';
import StatusBadge from '../components/ui/StatusBadge';
import PendingApprovalsWidget from '../components/dashboard/PendingApprovalsWidget';

interface DashboardStats {
  totalProduction: number;
  activeOrders: number;
  rawMaterialCount: number;
  formulationCount: number;
  pendingDispatches: number;
  efficiency: number;
  completedCount: number;
  inProgressCount: number;
  pendingCount: number;
  pendingFinanceCount: number;
}

import { Link } from 'react-router-dom';

export default function DashboardPage() {
  const [stats, setStats] = useState<DashboardStats>({
    totalProduction: 0, activeOrders: 0, rawMaterialCount: 0,
    formulationCount: 0, pendingDispatches: 0, efficiency: 0,
    completedCount: 0, inProgressCount: 0, pendingCount: 0, pendingFinanceCount: 0,
  });
  const [trendRange, setTrendRange] = useState<'6m' | '12m'>('6m');
  const [recentOrders, setRecentOrders] = useState<ProductionOrder[]>([]);
  const [lowStockItems, setLowStockItems] = useState<RawMaterial[]>([]);
  const [sageStockByMatId, setSageStockByMatId] = useState<Record<string, number>>({});
  const [sageStockMap, setSageStockMap] = useState<Record<string, number>>({});
  const [sageRmByMatId, setSageRmByMatId] = useState<Record<string, number>>({});
  const [sageRmByCode, setSageRmByCode] = useState<Record<string, number>>({});
  const [sagePdByMatId, setSagePdByMatId] = useState<Record<string, number>>({});
  const [sagePdByCode, setSagePdByCode] = useState<Record<string, number>>({});
  const [reorderTab, setReorderTab] = useState<'rm' | 'pd'>('rm');
  const [snapshotStockMap, setSnapshotStockMap] = useState<Record<string, number>>({});
  const [trends, setTrends] = useState<MonthlyTrendRow[]>([]);
  const [inventoryForecasts, setInventoryForecasts] = useState<InventoryForecastRow[]>([]);
  const [recentDispatches, setRecentDispatches] = useState<DispatchOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [varianceAlerts, setVarianceAlerts] = useState<{ raw_material_name: string; stock_variance: number }[]>([]);
  const [liveOrders, setLiveOrders] = useState<ProductionOrder[]>([]);
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());

  const fetchLiveOrders = useCallback(async () => {
    const { data } = await supabase
      .from('production_orders')
      .select('*, formulations(name, code)')
      .in('status', ['materials_issued', 'in_progress', 'pending'])
      .order('created_at', { ascending: false })
      .limit(8);
    setLiveOrders((data as ProductionOrder[]) || []);
    setLastUpdated(new Date());
  }, []);

  const fetchDashboardData = useCallback(async (isInitial = false) => {
    if (isInitial) setLoading(true);
    const todayStr = format(new Date(), 'yyyy-MM-dd');
    const [ordersRes, materialsRes, formulationsRes, dispatchRes, recentRes, stockRes, trendRes, forecastRes, varianceRes, sageStockRes, snapshotsRes, recentDispatchRes] =
      await Promise.all([
        supabase.from('production_orders').select('planned_qty, actual_qty, status'),
        supabase.from('raw_materials').select('id', { count: 'exact', head: true }),
        supabase.from('formulations').select('id', { count: 'exact', head: true }).eq('status', 'active'),
        supabase.from('dispatch_orders').select('id', { count: 'exact', head: true }).in('status', ['pending', 'loading']),
        supabase.from('production_orders').select('*, formulations(name, code)').order('created_at', { ascending: false }).limit(10),
        supabase.from('raw_materials').select('id, name, code, unit, current_stock, reorder_level, alert_threshold_pct, days_of_cover_target, is_active').order('name'),
        supabase.from('monthly_operations_trends').select('*'),
        supabase.from('inventory_depletion_forecasts').select('*'),
        supabase.from('rm_daily_snapshots').select('raw_material_name, stock_variance').eq('snapshot_date', todayStr).gt('stock_variance', 0.1).order('stock_variance', { ascending: false }).limit(5),
        supabase.from('sage_stock_balances').select('*'),
        supabase.from('rm_daily_snapshots').select('raw_material_name, physical_stock').order('snapshot_date', { ascending: false }).limit(100),
        supabase.from('dispatch_orders').select('*, branches(name)').order('created_at', { ascending: false }).limit(5),
      ]);

    const orders = ordersRes.data || [];
    const completed = orders.filter((o) => o.status === 'completed');
    const totalProd = completed.reduce((sum, o) => sum + (o.actual_qty || 0), 0);
    const activeCount = orders.filter((o) => ['pending', 'materials_issued', 'in_progress'].includes(o.status)).length;
    const totalPlanned = completed.reduce((sum, o) => sum + (o.planned_qty || 0), 0);
    const efficiency = totalPlanned > 0 ? Math.round((totalProd / totalPlanned) * 100) : 0;

    setStats({
      totalProduction: Math.round(totalProd * 10) / 10,
      activeOrders: activeCount,
      rawMaterialCount: materialsRes.count || 0,
      formulationCount: formulationsRes.count || 0,
      pendingDispatches: dispatchRes.count || 0,
      efficiency,
      completedCount: completed.length,
      inProgressCount: orders.filter((o) => o.status === 'in_progress' || o.status === 'materials_issued').length,
      pendingCount: orders.filter((o) => o.status === 'pending').length,
      pendingFinanceCount: orders.filter((o) => o.status === 'pending_finance').length,
    });
    setRecentOrders((recentRes.data as ProductionOrder[]) || []);
    setRecentDispatches((recentDispatchRes.data as DispatchOrder[]) || []);
    
    const allMaterials = (stockRes.data as RawMaterial[]) || [];
    setLowStockItems(allMaterials);
    setTrends((trendRes.data as MonthlyTrendRow[]) || []);
    setInventoryForecasts((forecastRes.data as InventoryForecastRow[]) || []);
    setVarianceAlerts((varianceRes.data as any[]) || []);

    // 1. Build Sage stock map strictly from Sage balance columns (split by RM vs PD)
    const sageMapByMatId: Record<string, number> = {};
    const sageMapByCode: Record<string, number> = {};
    const rmByMatId: Record<string, number> = {};
    const rmByCode: Record<string, number> = {};
    const pdByMatId: Record<string, number> = {};
    const pdByCode: Record<string, number> = {};

    if (sageStockRes?.data) {
      for (const row of sageStockRes.data as any[]) {
        const wh = String(row.warehouse_code || row.warehouse || '').toUpperCase().trim();
        const whId = Number(row.warehouse_id || 0);
        const isRm = whId === 18 || wh === 'RM';
        const isPd = whId === 19 || wh === 'PD';
        const qty = Number(
          row.quantity !== undefined && row.quantity !== null 
            ? row.quantity 
            : (row.quantity_on_hand !== undefined && row.quantity_on_hand !== null
                ? row.quantity_on_hand 
                : (row.balance || 0))
        );
        if (qty >= 2147483647) continue;

        if (row.raw_material_id) {
          sageMapByMatId[row.raw_material_id] = (sageMapByMatId[row.raw_material_id] || 0) + qty;
          if (isRm) rmByMatId[row.raw_material_id] = (rmByMatId[row.raw_material_id] || 0) + qty;
          if (isPd) pdByMatId[row.raw_material_id] = (pdByMatId[row.raw_material_id] || 0) + qty;
        }
        for (const rawCode of [row.sage_code, row.item_code, row.code]) {
          if (!rawCode) continue;
          const k = String(rawCode).toUpperCase().trim();
          sageMapByCode[k] = (sageMapByCode[k] || 0) + qty;
          if (isRm) rmByCode[k] = (rmByCode[k] || 0) + qty;
          if (isPd) pdByCode[k] = (pdByCode[k] || 0) + qty;
        }
      }
    }

    setSageStockByMatId(sageMapByMatId);
    setSageStockMap(sageMapByCode);
    setSageRmByMatId(rmByMatId);
    setSageRmByCode(rmByCode);
    setSagePdByMatId(pdByMatId);
    setSagePdByCode(pdByCode);

    // 2. Build snapshot stock map strictly using physical_stock (never system_stock)
    const snapMap: Record<string, number> = {};
    if (snapshotsRes?.data) {
      for (const s of snapshotsRes.data as any[]) {
        const nameKey = (s.raw_material_name || '').toUpperCase().trim();
        if (nameKey && snapMap[nameKey] === undefined && s.physical_stock !== null && s.physical_stock !== undefined) {
          snapMap[nameKey] = Number(s.physical_stock);
        }
      }
    }
    setSnapshotStockMap(snapMap);

    if (isInitial) setLoading(false);
    setLastUpdated(new Date());
  }, []);

  useEffect(() => {
    fetchLiveOrders();
    fetchDashboardData(true);

    const channel = supabase
      .channel('live-dashboard-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'production_orders' }, () => {
        fetchLiveOrders();
        fetchDashboardData(false);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sage_stock_balances' }, () => {
        fetchDashboardData(false);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'raw_materials' }, () => {
        fetchDashboardData(false);
      })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [fetchLiveOrders, fetchDashboardData]);

  const forecastMap = useMemo(() => {
    return inventoryForecasts.reduce<Record<string, InventoryForecastRow>>((acc, row) => {
      acc[row.raw_material_id] = row;
      return acc;
    }, {});
  }, [inventoryForecasts]);

  // Evaluates stock health across BOTH MES and Sage DB
  const getStockAlertInfo = useCallback((item: RawMaterial) => {
    const forecast = forecastMap[item.id];
    const reorderLevel = Number(item.reorder_level || 0);
    const codeKey = (item.code || '').toUpperCase().trim();
    const nameKey = (item.name || '').toUpperCase().trim();

    // Multi-tier Sage RM stock resolution (WH 18 only for RM reorder alerts)
    const sageByMatId = sageRmByMatId[item.id] ?? sageStockByMatId[item.id];
    const sageByCode = sageRmByCode[codeKey] ?? sageStockMap[codeKey];
    const sageBySnap = snapshotStockMap[nameKey];
    
    let sageStock: number | null = null;
    if (sageByMatId !== undefined) {
      sageStock = sageByMatId;
    } else if (sageByCode !== undefined) {
      sageStock = sageByCode;
    } else if (sageBySnap !== undefined) {
      sageStock = sageBySnap;
    }

    const mesStock = Number(item.current_stock || 0);
    const hasReorderLevel = reorderLevel > 0;
    const thresholdStock = hasReorderLevel ? reorderLevel * (1 + (item.alert_threshold_pct || 0.1)) : 0;

    const mesBelow = hasReorderLevel && mesStock <= thresholdStock;
    const sageBelow = sageStock !== null && hasReorderLevel && sageStock <= thresholdStock;

    const daysToDepletion = forecast?.days_to_depletion;
    const targetCover = item.days_of_cover_target || 7;
    const depletionBelow = typeof daysToDepletion === 'number' && daysToDepletion > 0 && daysToDepletion <= targetCover;

    let severity: 'critical' | 'warning' | 'healthy' = 'healthy';
    let alertReason: string[] = [];

    if (hasReorderLevel) {
      if (mesStock === 0 || (sageStock !== null && sageStock === 0)) {
        severity = 'critical';
        if (mesStock === 0) alertReason.push('MES Out of Stock');
        if (sageStock === 0) alertReason.push('Sage Out of Stock');
      } else if (mesBelow && sageBelow) {
        severity = 'critical';
        alertReason.push('MES & Sage Low');
      } else if (mesBelow) {
        severity = 'warning';
        alertReason.push('MES Low Stock');
      } else if (sageBelow) {
        severity = 'warning';
        alertReason.push('Sage DB Low Stock');
      } else if (depletionBelow) {
        severity = 'warning';
        alertReason.push('Depletion Warning');
      }
    } else if (mesStock > 0 && depletionBelow) {
      severity = 'warning';
      alertReason.push('Depletion Warning');
    }

    return {
      severity,
      alertReason: alertReason.join(' & '),
      mesStock,
      sageStock,
      reorderLevel,
      forecast,
    };
  }, [forecastMap, sageRmByMatId, sageRmByCode, sageStockByMatId, sageStockMap, snapshotStockMap]);

  const filteredLowStock = useMemo(() => {
    return lowStockItems
      .filter((item) => item.is_active !== false)
      .map((item) => ({ item, alertInfo: getStockAlertInfo(item) }))
      .filter(({ alertInfo }) => alertInfo.severity !== 'healthy');
  }, [lowStockItems, getStockAlertInfo]);

  const pdLowStock = useMemo(() => {
    return lowStockItems
      .filter((item) => item.is_active !== false && !/discount/i.test(item.name) && !/discount/i.test(item.code || ''))
      .map((item) => {
        const codeKey = (item.code || '').toUpperCase().trim();
        const pdStock = sagePdByMatId[item.id] ?? sagePdByCode[codeKey] ?? null;
        const rmStock = sageRmByMatId[item.id] ?? sageRmByCode[codeKey] ?? 0;
        const reorderLevel = Number(item.reorder_level || 0);
        const pdThreshold = reorderLevel > 0 ? Math.max(25, Math.round(reorderLevel * 0.25)) : 50;
        const isLow = pdStock !== null && pdStock <= pdThreshold && rmStock > 0;
        return { item, pdStock: pdStock ?? 0, rmStock, pdThreshold, isLow };
      })
      .filter((r) => r.isLow)
      .sort((a, b) => a.pdStock - b.pdStock);
  }, [lowStockItems, sagePdByMatId, sagePdByCode, sageRmByMatId, sageRmByCode]);

  const trendChartData = useMemo(() => {
    const mapped = trends.map((row) => ({
      month: format(new Date(row.month), 'MMM yyyy'),
      shortMonth: format(new Date(row.month), 'MMM yy'),
      production: Number(row.production_t || 0),
      consumption: Math.abs(Number(row.consumption_t || 0)),
      dispatch: Number(row.dispatch_t || 0),
    }));
    return trendRange === '6m' ? mapped.slice(-6) : mapped;
  }, [trends, trendRange]);

  const topStockComparison = useMemo(() => {
    return lowStockItems
      .filter((item) => item.is_active !== false && !/discount/i.test(item.name) && !/discount/i.test(item.code || ''))
      .map((item) => {
        const info = getStockAlertInfo(item);
        return {
          name: item.name.length > 14 ? `${item.name.slice(0, 13)}…` : item.name,
          fullName: item.name,
          mes: Math.round(info.mesStock),
          sage: Math.round(info.sageStock ?? 0),
        };
      })
      .filter((r) => r.sage > 0 || r.mes > 0)
      .sort((a, b) => b.sage - a.sage)
      .slice(0, 6);
  }, [lowStockItems, getStockAlertInfo]);

  const orderMixData = useMemo(() => [
    { name: 'Completed', value: stats.completedCount, color: '#0d9488' },
    { name: 'In Progress', value: stats.inProgressCount, color: '#0284c7' },
    { name: 'Pending', value: stats.pendingCount, color: '#f59e0b' },
    { name: 'Pending Finance', value: stats.pendingFinanceCount, color: '#8b5cf6' },
  ].filter((d) => d.value > 0), [stats]);

  const todayLabel = format(new Date(), 'EEEE, d MMMM yyyy');
  const latestTrend = trendChartData[trendChartData.length - 1];
  const productionTonnes = (stats.totalProduction / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 });

  const formatCompact = (v: number) => {
    if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
    if (Math.abs(v) >= 1_000) return `${(v / 1_000).toFixed(0)}k`;
    return String(v);
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center text-slate-500">
        <div className="flex h-12 w-12 items-center justify-center rounded-full border border-slate-200 bg-white shadow-sm">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-200 border-t-teal-600" />
        </div>
        <p className="mt-4 text-sm font-medium text-slate-700">Loading plant overview</p>
        <p className="mt-1 text-xs text-slate-400">MES and Sage balances</p>
      </div>
    );
  }

  const shortcuts = [
    { to: '/production-orders', label: 'Production orders', hint: 'Batches and runs', icon: ClipboardList, tint: 'bg-teal-500' },
    { to: '/formulations', label: 'Formulations', hint: 'Active recipes', icon: FlaskConical, tint: 'bg-sky-500' },
    { to: '/raw-materials', label: 'Raw materials', hint: 'Stock and reorder', icon: Package, tint: 'bg-amber-500' },
    { to: '/dispatch', label: 'Dispatch', hint: 'Loads leaving site', icon: Truck, tint: 'bg-violet-500' },
    { to: '/goods-received', label: 'Goods received', hint: 'Inbound deliveries', icon: Scale, tint: 'bg-emerald-600' },
    { to: '/production-control', label: 'Control centre', hint: 'Floor status', icon: Factory, tint: 'bg-slate-700' },
  ];

  return (
    <div className="-mx-4 -mt-4 bg-[#eef2f6] sm:-mx-6 sm:-mt-6">
      <section className="relative overflow-hidden bg-gradient-to-br from-[#07111f] via-[#0b1b30] to-[#0b2336] text-white shadow-lg">
        <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-teal-400/15 blur-3xl" />
        <div className="pointer-events-none absolute -left-12 bottom-0 h-40 w-40 rounded-full bg-[#f39200]/10 blur-3xl" />
        <div className="relative px-4 py-4 sm:px-6">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
            <div className="min-w-0 shrink-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="border border-teal-400/40 bg-teal-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.16em] text-teal-300">
                  Operations Command
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                  <ShieldCheck className="h-3 w-3" /> Sage Live
                </span>
              </div>
              <h1 className="mt-1.5 text-xl font-extrabold tracking-tight text-white">Operations floor</h1>
              <p className="text-xs text-slate-400">{todayLabel} · {stats.rawMaterialCount} raw materials · {stats.formulationCount} active formulas</p>
            </div>
            <div className="grid flex-1 grid-cols-2 gap-2.5 sm:grid-cols-4 xl:max-w-3xl">
              <Link to="/production-orders" className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 hover:bg-white/[0.1] transition-colors">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">Active runs</span>
                  <Activity className="h-3.5 w-3.5 shrink-0 text-teal-300" />
                </div>
                <p className="mt-1 text-2xl font-extrabold tabular-nums leading-none tracking-tight">{stats.activeOrders.toLocaleString()}</p>
                <p className="mt-1 truncate text-[11px] text-slate-400">{stats.activeOrders > 0 ? `${stats.inProgressCount} running · ${stats.pendingCount} queued` : 'No active runs'}</p>
              </Link>
              <Link to="/production-orders" className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 hover:bg-white/[0.1] transition-colors">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">Completed output</span>
                  <Scale className="h-3.5 w-3.5 shrink-0 text-teal-300" />
                </div>
                <p className="mt-1 text-2xl font-extrabold tabular-nums leading-none tracking-tight">{productionTonnes} <span className="text-xs font-semibold text-teal-300">t</span></p>
                <p className="mt-1 truncate text-[11px] text-slate-400">{stats.totalProduction.toLocaleString()} kg · {stats.completedCount} batches</p>
              </Link>
              <Link to="/dispatch" className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 hover:bg-white/[0.1] transition-colors">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">Dispatch queue</span>
                  <Truck className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                </div>
                <p className="mt-1 text-2xl font-extrabold tabular-nums leading-none tracking-tight">{stats.pendingDispatches.toLocaleString()}</p>
                <p className="mt-1 truncate text-[11px] text-slate-400">{stats.pendingDispatches > 0 ? 'Trips waiting' : 'All dispatched'}</p>
              </Link>
              <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">Yield efficiency</span>
                  <Gauge className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                </div>
                <p className="mt-1 text-2xl font-extrabold tabular-nums leading-none tracking-tight">{stats.efficiency}%</p>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                  <div className="h-full rounded-full bg-emerald-400" style={{ width: `${Math.min(100, stats.efficiency)}%` }} />
                </div>
              </div>
            </div>
            <button
              onClick={() => { fetchLiveOrders(); fetchDashboardData(false); }}
              className="inline-flex w-fit shrink-0 items-center gap-2 rounded-lg border border-white/15 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/15"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh · {format(lastUpdated, 'HH:mm')}
            </button>
          </div>

          {(filteredLowStock.length > 0 || pdLowStock.length > 0) && (
            <div className="mt-2.5 flex flex-col gap-2 rounded-lg border border-amber-300/25 bg-amber-400/10 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="flex items-center gap-2 text-xs text-amber-50">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                <span>
                  {filteredLowStock.length > 0 && (
                    <>
                      <span className="font-semibold">{filteredLowStock.length} RM material{filteredLowStock.length === 1 ? '' : 's'} below reorder.</span>{' '}
                    </>
                  )}
                  {pdLowStock.length > 0 && (
                    <span className="font-semibold">{pdLowStock.length} PD warehouse item{pdLowStock.length === 1 ? '' : 's'} low (transfer from RM).</span>
                  )}
                </span>
              </p>
              <div className="flex items-center gap-2">
                {pdLowStock.length > 0 && (
                  <Link to="/material-transfer" className="inline-flex shrink-0 items-center gap-1 rounded-full bg-teal-400/20 border border-teal-300/40 px-2.5 py-1 text-[11px] font-semibold text-teal-100">
                    Transfer to PD <ArrowRight className="h-3 w-3" />
                  </Link>
                )}
                <Link to="/raw-materials" className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-900">
                  Review materials <ArrowRight className="h-3 w-3" />
                </Link>
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="space-y-3 px-4 py-3 sm:px-5">
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
          {shortcuts.map(({ to, label, hint, icon: Icon, tint }) => (
            <Link key={to} to={to} className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-2.5 py-2 shadow-sm transition hover:border-slate-300">
              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white ${tint}`}>
                <Icon className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0">
                <span className="block text-[13px] font-semibold leading-tight text-slate-900">{label}</span>
                <span className="block text-[11px] leading-tight text-slate-400">{hint}</span>
              </span>
            </Link>
          ))}
        </div>

      {/* Hero Live Production Banner */}
      {(() => {
        const inProgressOrders = liveOrders.filter((o) => o.status === 'in_progress');
        const heroOrder = inProgressOrders[0] || liveOrders[0];

        if (!heroOrder) return null;

        const yieldPct = heroOrder.planned_qty > 0
          ? Math.round(((heroOrder.actual_qty || 0) / heroOrder.planned_qty) * 100)
          : 0;

        const actualStart = (heroOrder as any).actual_start || (heroOrder as any).start_time;
        const elapsedHours = actualStart
          ? Math.max(0.1, (Date.now() - new Date(actualStart).getTime()) / 3600000)
          : 1;
        const throughputVal = Math.round((((heroOrder.actual_qty || 0) / elapsedHours) * 100)) / 100;
        const unitStr = (heroOrder as any).unit || 'kg';

        const runningLines = liveOrders.filter((o) => o.status === 'in_progress').length;

        return (
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-col gap-2 border-b border-slate-100 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
                  <Factory className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-teal-700">
                      <span className="h-1.5 w-1.5 rounded-full bg-teal-500" />
                      Live batch
                    </span>
                  </div>
                  <p className="mt-0.5 text-base font-semibold tracking-tight text-slate-900">{heroOrder.batch_number}</p>
                  <p className="text-sm text-slate-500">{(heroOrder.formulations as any)?.name || 'Formulation pending'}</p>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 divide-slate-100 md:grid-cols-4 md:divide-x">
              {[
                { label: 'Throughput', value: `${throughputVal.toLocaleString()} ${unitStr}/hr` },
                { label: 'Yield', value: `${yieldPct}%` },
                { label: 'Progress', value: `${(heroOrder.actual_qty || 0).toLocaleString()} / ${heroOrder.planned_qty.toLocaleString()} kg` },
                { label: 'Lines running', value: String(runningLines) },
              ].map(({ label, value }) => (
                <div key={label} className="px-4 py-2">
                  <p className="text-[10px] font-medium uppercase tracking-[0.12em] text-slate-400">{label}</p>
                  <p className="mt-0.5 text-sm font-semibold tabular-nums tracking-tight text-slate-900">{value}</p>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-3">
        <div className="space-y-3 xl:col-span-2">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold tracking-tight text-slate-900">Production &amp; Consumption Movement</h2>
                  <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => setTrendRange('6m')}
                      className={`rounded-md px-2 py-0.5 ${trendRange === '6m' ? 'bg-slate-900 text-white' : 'text-slate-600'}`}
                    >
                      6M
                    </button>
                    <button
                      type="button"
                      onClick={() => setTrendRange('12m')}
                      className={`rounded-md px-2 py-0.5 ${trendRange === '12m' ? 'bg-slate-900 text-white' : 'text-slate-600'}`}
                    >
                      12M
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-slate-500">Monthly output, raw material consumption, and dispatch volume (kg)</p>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                {latestTrend && (
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">
                    {latestTrend.month}: {formatCompact(latestTrend.production)} prod · {formatCompact(latestTrend.consumption)} cons
                  </span>
                )}
                <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-teal-600" /> Production</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-sky-400" /> Consumption</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded-full bg-amber-500" /> Dispatch</span>
              </div>
            </div>
            <div className="-mx-1">
              <ResponsiveContainer width="100%" height={210}>
                <ComposedChart data={trendChartData} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                  <defs>
                    <linearGradient id="prodFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#0f766e" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="#0f766e" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="#eef2f6" vertical={false} />
                  <XAxis dataKey="shortMonth" stroke="#e2e8f0" tick={{ fill: '#64748b', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis stroke="#e2e8f0" tickFormatter={formatCompact} tick={{ fill: '#64748b', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip
                    formatter={(val: any) => Number(val || 0).toLocaleString()}
                    contentStyle={{ backgroundColor: '#0f172a', color: '#fff', border: 'none', borderRadius: '10px', fontSize: '12px', padding: '10px 12px' }}
                    cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                  />
                  <Area type="monotone" dataKey="production" stroke="#0f766e" fill="url(#prodFill)" strokeWidth={2.5} name="Production (kg)" />
                  <Bar dataKey="consumption" fill="#38bdf8" radius={[4, 4, 0, 0]} name="Consumption (kg)" barSize={16} />
                  <Line type="monotone" dataKey="dispatch" stroke="#f59e0b" strokeWidth={2} dot={{ r: 3, fill: '#f59e0b', strokeWidth: 0 }} name="Dispatch (kg)" />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Analytics Row: Top Raw Materials (MES vs Sage) & Order Mix */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-2 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-bold tracking-tight text-slate-900">Top Raw Materials: MES vs Sage</h2>
                  <p className="text-[11px] text-slate-500">Highest-volume stock balances (kg)</p>
                </div>
                <BarChart3 className="h-4 w-4 text-teal-600" />
              </div>
              {topStockComparison.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-400">No Sage stock balances synced yet</p>
              ) : (
                <ResponsiveContainer width="100%" height={180}>
                  <BarChart data={topStockComparison} margin={{ top: 6, right: 6, left: -12, bottom: 0 }}>
                    <CartesianGrid stroke="#eef2f6" vertical={false} />
                    <XAxis dataKey="name" tick={{ fill: '#64748b', fontSize: 10 }} axisLine={false} tickLine={false} />
                    <YAxis tickFormatter={formatCompact} tick={{ fill: '#64748b', fontSize: 10 }} axisLine={false} tickLine={false} />
                    <Tooltip
                      formatter={(val: any) => `${Number(val || 0).toLocaleString()} kg`}
                      contentStyle={{ backgroundColor: '#0f172a', color: '#fff', border: 'none', borderRadius: '8px', fontSize: '11px' }}
                    />
                    <Bar dataKey="mes" name="MES Stock" fill="#0d9488" radius={[4, 4, 0, 0]} barSize={12} />
                    <Bar dataKey="sage" name="Sage Stock" fill="#0f172a" radius={[4, 4, 0, 0]} barSize={12} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-2 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-bold tracking-tight text-slate-900">Production Order Mix</h2>
                  <p className="text-[11px] text-slate-500">All-time batch status breakdown</p>
                </div>
                <Factory className="h-4 w-4 text-teal-600" />
              </div>
              {orderMixData.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-400">No production orders yet</p>
              ) : (
                <div className="flex items-center gap-4">
                  <div className="h-[180px] w-[160px] shrink-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={orderMixData} dataKey="value" nameKey="name" innerRadius={44} outerRadius={68} paddingAngle={3}>
                          {orderMixData.map((entry) => (
                            <Cell key={entry.name} fill={entry.color} />
                          ))}
                        </Pie>
                        <Tooltip contentStyle={{ backgroundColor: '#0f172a', color: '#fff', border: 'none', borderRadius: '8px', fontSize: '11px' }} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="flex-1 space-y-2">
                    {orderMixData.map((d) => (
                      <div key={d.name} className="flex items-center justify-between text-xs">
                        <span className="inline-flex items-center gap-2 text-slate-700">
                          <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: d.color }} />
                          {d.name}
                        </span>
                        <span className="font-mono font-bold text-slate-900 tabular-nums">{d.value}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-sm">
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2.5">
              <div>
                <h2 className="text-sm font-semibold tracking-tight text-slate-900">Dispatch</h2>
                <p className="text-[11px] text-slate-500">Shipments, delivery notes, and Sage posting</p>
              </div>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">{stats.pendingDispatches} pending</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b border-slate-100 text-left">
                    <th className="px-4 py-2 text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">Reference</th>
                    <th className="px-4 py-2 text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">Destination</th>
                    <th className="px-4 py-2 text-right text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">Weight</th>
                    <th className="px-4 py-2 text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">Status</th>
                    <th className="px-4 py-2 text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">Sage</th>
                  </tr>
                </thead>
                <tbody>
                  {recentDispatches.length === 0 ? (
                    <tr><td colSpan={5} className="px-4 py-6 text-center text-sm text-slate-400">No recent dispatches</td></tr>
                  ) : recentDispatches.map((d) => (
                    <tr key={d.id} className="border-b border-slate-50 last:border-b-0 hover:bg-slate-50/70">
                      <td className="px-4 py-2">
                        <p className="font-medium tabular-nums text-slate-900">{d.dispatch_number}</p>
                        {d.physical_dnote_number && <p className="text-[11px] text-slate-400">D-note {d.physical_dnote_number}</p>}
                      </td>
                      <td className="px-4 py-2 text-slate-800">
                        {d.dispatch_type === 'customer_direct' ? (d.customer_name || 'Direct customer') : ((d.branches as any)?.name || 'Branch transfer')}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums text-slate-800">{d.total_weight.toLocaleString()} <span className="text-xs text-slate-400">kg</span></td>
                      <td className="px-4 py-2"><StatusBadge status={d.status} /></td>
                      <td className="px-4 py-2">
                        {d.accounts_posting_status === 'approved' ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-teal-700"><Sparkles className="h-3 w-3" /> Posted</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700"><Clock className="h-3 w-3" /> Pending</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-sm">
            <div className="flex flex-col gap-2 border-b border-slate-100 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-50 text-slate-600">
                  <Layers className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold tracking-tight text-slate-900">Recent production</h2>
                  <p className="mt-0.5 text-xs text-slate-500">Latest batches recorded in PlantControl</p>
                </div>
              </div>
              <span className="text-xs text-slate-400">{recentOrders.length} batches</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b border-slate-100 text-left">
                    <th className="px-5 py-3 text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">Batch</th>
                    <th className="px-5 py-3 text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">Formulation</th>
                    <th className="px-5 py-3 text-right text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">Planned</th>
                    <th className="px-5 py-3 text-right text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">Actual</th>
                    <th className="px-5 py-3 text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">Status</th>
                    <th className="px-5 py-3 text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">Date</th>
                  </tr>
                </thead>
                <tbody>
                  {recentOrders.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-5 py-8 text-center text-sm text-slate-400">No production orders yet</td>
                    </tr>
                  ) : (
                    recentOrders.map((order) => {
                      const yieldRate = order.planned_qty > 0 ? Math.round(((order.actual_qty || 0) / order.planned_qty) * 100) : 0;
                      const yieldColor = yieldRate >= 90 ? 'text-teal-700' : yieldRate >= 70 ? 'text-amber-700' : 'text-rose-700';
                      return (
                        <tr key={order.id} className="border-b border-slate-50 last:border-b-0 hover:bg-slate-50/70">
                          <td className="px-5 py-3.5 font-medium tabular-nums text-slate-900">{order.batch_number}</td>
                          <td className="px-5 py-3.5">
                            <p className="text-slate-800">{order.formulations?.name || '—'}</p>
                            {order.formulations?.code && (
                              <p className="mt-0.5 text-xs text-slate-400">{order.formulations.code}</p>
                            )}
                          </td>
                          <td className="px-5 py-3.5 text-right tabular-nums text-slate-700">
                            {order.planned_qty?.toLocaleString()} <span className="text-xs text-slate-400">kg</span>
                          </td>
                          <td className="px-5 py-3.5 text-right">
                            <p className="tabular-nums text-slate-900">{order.actual_qty?.toLocaleString()} <span className="text-xs text-slate-400">kg</span></p>
                            <p className={`mt-0.5 text-xs ${yieldColor}`}>{yieldRate}% yield</p>
                          </td>
                          <td className="px-5 py-3.5"><StatusBadge status={order.status} /></td>
                          <td className="px-5 py-3.5 text-slate-600">
                            {format(new Date(order.created_at), 'dd MMM yyyy')}
                            <span className="ml-2 text-xs text-slate-400">{format(new Date(order.created_at), 'HH:mm')}</span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          {varianceAlerts.length > 0 && (
            <div className="rounded-xl border border-rose-200 bg-white p-4 shadow-sm">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">Stock variance</h2>
                <span className="text-xs text-rose-700">{varianceAlerts.length}</span>
              </div>
              <div className="space-y-2">
                {varianceAlerts.map((v) => (
                  <div key={v.raw_material_name} className="flex items-center justify-between gap-3 text-sm">
                    <span className="truncate text-slate-700">{v.raw_material_name}</span>
                    <span className="shrink-0 tabular-nums text-rose-700">+{v.stock_variance.toFixed(3)} kg</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="overflow-hidden rounded-xl border border-amber-200/70 bg-white shadow-sm">
            <div className="flex items-center justify-between gap-2 border-b border-amber-100/80 bg-gradient-to-r from-amber-50 to-white px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700 ring-1 ring-amber-200/80">
                  <AlertTriangle className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[13px] font-bold uppercase tracking-[0.14em] text-slate-900">Reorder</h2>
                  <p className="truncate text-[11px] text-slate-500">{reorderTab === 'rm' ? 'RM stock below reorder' : 'PD warehouse low (transfer from RM)'}</p>
                </div>
              </div>
              <div className="inline-flex rounded-lg border border-amber-200 bg-white p-0.5 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setReorderTab('rm')}
                  className={`rounded-md px-2 py-0.5 ${reorderTab === 'rm' ? 'bg-slate-900 text-white' : 'text-slate-600'}`}
                >
                  RM ({filteredLowStock.length})
                </button>
                <button
                  type="button"
                  onClick={() => setReorderTab('pd')}
                  className={`rounded-md px-2 py-0.5 ${reorderTab === 'pd' ? 'bg-teal-600 text-white' : 'text-slate-600'}`}
                >
                  PD ({pdLowStock.length})
                </button>
              </div>
            </div>
            {reorderTab === 'rm' ? (
              filteredLowStock.length === 0 ? (
                <p className="px-3 py-3 text-xs text-slate-500">RM stock is within reorder limits</p>
              ) : (
                <table className="w-full text-[12px]">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-[0.12em] text-slate-400">
                      <th className="px-3 py-1.5 font-medium">Material</th>
                      <th className="px-2 py-1.5 text-right font-medium">MES</th>
                      <th className="px-3 py-1.5 text-right font-medium">Sage</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLowStock.map(({ item, alertInfo }) => (
                      <tr key={item.id} className="border-t border-slate-100">
                        <td className="max-w-[140px] px-3 py-1.5">
                          <p className="truncate font-medium text-slate-900">{item.name}</p>
                          <p className="truncate text-[10px] font-medium uppercase tracking-[0.08em] text-slate-400">Reorder {item.reorder_level.toLocaleString()} {item.unit}</p>
                        </td>
                        <td className={`px-2 py-1.5 text-right tabular-nums ${alertInfo.mesStock <= item.reorder_level ? 'font-medium text-amber-700' : 'text-slate-700'}`}>
                          {alertInfo.mesStock.toLocaleString()}
                        </td>
                        <td className={`px-3 py-1.5 text-right tabular-nums ${alertInfo.sageStock !== null && alertInfo.sageStock <= item.reorder_level ? 'font-medium text-rose-700' : 'text-slate-500'}`}>
                          {alertInfo.sageStock !== null ? alertInfo.sageStock.toLocaleString() : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : (
              pdLowStock.length === 0 ? (
                <p className="px-3 py-3 text-xs text-slate-500">PD warehouse stock is healthy</p>
              ) : (
                <table className="w-full text-[12px]">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-[0.12em] text-slate-400">
                      <th className="px-3 py-1.5 font-medium">Material (PD)</th>
                      <th className="px-2 py-1.5 text-right font-medium">PD</th>
                      <th className="px-3 py-1.5 text-right font-medium">RM Avail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pdLowStock.slice(0, 10).map(({ item, pdStock, rmStock, pdThreshold }) => (
                      <tr key={item.id} className="border-t border-slate-100">
                        <td className="max-w-[140px] px-3 py-1.5">
                          <p className="truncate font-medium text-slate-900">{item.name}</p>
                          <p className="truncate text-[10px] font-medium uppercase tracking-[0.08em] text-slate-400">Min {pdThreshold.toLocaleString()} {item.unit}</p>
                        </td>
                        <td className={`px-2 py-1.5 text-right tabular-nums font-semibold ${pdStock <= 0 ? 'text-rose-700' : 'text-amber-700'}`}>
                          {pdStock.toLocaleString()}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-teal-700 font-medium">
                          {rmStock.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            )}
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-sm">
            <PendingApprovalsWidget limit={5} compact />
          </div>
        </div>
      </div>

      </div>
    </div>
  );
}
