import { useEffect, useMemo, useState, useCallback } from 'react';
import { format } from 'date-fns';
import { Link } from 'react-router-dom';
import {
  Area,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  Clock,
  Factory,
  FlaskConical,
  Gauge,
  Layers,
  Package,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Truck,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import type {
  DispatchOrder,
  InventoryForecastRow,
  MonthlyTrendRow,
  ProductionOrder,
  RawMaterial,
} from '../types/database';
import StatusBadge from '../components/ui/StatusBadge';
import PendingApprovalsWidget from '../components/dashboard/PendingApprovalsWidget';
import DashboardInsights from '../components/dashboard/DashboardInsights';
import { useAuth } from '../context/AuthContext';
import { canAccessPath } from '../lib/roleAccess';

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

interface DispatchStageCounts {
  readyToDispatch: number;
  inTransit: number;
  awaitingBranchReceipt: number;
  awaitingSagePosting: number;
}

type TrendSeriesFocus = 'all' | 'production' | 'consumption' | 'dispatch';
type AttentionTab = 'approvals' | 'rm' | 'pd';
type BottomPanelTab = 'insights' | 'analytics' | 'dispatch' | 'production';

export default function DashboardPage() {
  const { profile } = useAuth();
  const [stats, setStats] = useState<DashboardStats>({
    totalProduction: 0,
    activeOrders: 0,
    rawMaterialCount: 0,
    formulationCount: 0,
    pendingDispatches: 0,
    efficiency: 0,
    completedCount: 0,
    inProgressCount: 0,
    pendingCount: 0,
    pendingFinanceCount: 0,
  });
  const [dispatchStages, setDispatchStages] = useState<DispatchStageCounts>({
    readyToDispatch: 0,
    inTransit: 0,
    awaitingBranchReceipt: 0,
    awaitingSagePosting: 0,
  });
  const [trendRange, setTrendRange] = useState<'6m' | '12m'>('6m');
  const [trendFocus, setTrendFocus] = useState<TrendSeriesFocus>('all');
  const [attentionTab, setAttentionTab] = useState<AttentionTab>('approvals');
  const [bottomTab, setBottomTab] = useState<BottomPanelTab>('insights');
  const [pendingApprovalCount, setPendingApprovalCount] = useState<number>(0);
  const [financeBomApprovalCount, setFinanceBomApprovalCount] = useState<number>(0);

  const [recentOrders, setRecentOrders] = useState<ProductionOrder[]>([]);
  const [orderSageSyncMap, setOrderSageSyncMap] = useState<
    Record<string, { status: string; message?: string | null; reference?: string | null }>
  >({});
  const [refreshNonce, setRefreshNonce] = useState<number>(0);
  const [lowStockItems, setLowStockItems] = useState<RawMaterial[]>([]);
  const [sageStockByMatId, setSageStockByMatId] = useState<Record<string, number>>({});
  const [sageStockMap, setSageStockMap] = useState<Record<string, number>>({});
  const [sageRmByMatId, setSageRmByMatId] = useState<Record<string, number>>({});
  const [sageRmByCode, setSageRmByCode] = useState<Record<string, number>>({});
  const [sagePdByMatId, setSagePdByMatId] = useState<Record<string, number>>({});
  const [sagePdByCode, setSagePdByCode] = useState<Record<string, number>>({});
  const [sageLastSyncedAt, setSageLastSyncedAt] = useState<string | null>(null);
  const [snapshotStockMap, setSnapshotStockMap] = useState<Record<string, number>>({});
  const [trends, setTrends] = useState<MonthlyTrendRow[]>([]);
  const [inventoryForecasts, setInventoryForecasts] = useState<InventoryForecastRow[]>([]);
  const [recentDispatches, setRecentDispatches] = useState<DispatchOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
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
    else setRefreshing(true);
    setLoadError(null);
    const todayStr = format(new Date(), 'yyyy-MM-dd');

    try {
      const [
        ordersRes,
        materialsRes,
        formulationsRes,
        dispatchAllRes,
        recentRes,
        stockRes,
        trendRes,
        forecastRes,
        varianceRes,
        sageStockRes,
        snapshotsRes,
        recentDispatchRes,
      ] = await Promise.all([
        supabase.from('production_orders').select('planned_qty, actual_qty, status'),
        supabase.from('raw_materials').select('id', { count: 'exact', head: true }),
        supabase.from('formulations').select('id', { count: 'exact', head: true }).eq('status', 'active'),
        supabase
          .from('dispatch_orders')
          .select('id, status, dispatch_type, accounts_posting_status')
          .order('created_at', { ascending: false })
          .limit(300),
        supabase
          .from('production_orders')
          .select('*, formulations(name, code)')
          .order('created_at', { ascending: false })
          .limit(8),
        supabase
          .from('raw_materials')
          .select('id, name, code, unit, current_stock, reorder_level, alert_threshold_pct, days_of_cover_target, is_active')
          .order('name'),
        supabase.from('monthly_operations_trends').select('*'),
        supabase.from('inventory_depletion_forecasts').select('*'),
        supabase
          .from('rm_daily_snapshots')
          .select('raw_material_name, stock_variance')
          .eq('snapshot_date', todayStr)
          .gt('stock_variance', 0.1)
          .order('stock_variance', { ascending: false })
          .limit(5),
        supabase.from('sage_stock_balances').select('*'),
        supabase
          .from('rm_daily_snapshots')
          .select('raw_material_name, physical_stock')
          .order('snapshot_date', { ascending: false })
          .limit(100),
        supabase
          .from('dispatch_orders')
          .select('*, branches(name)')
          .order('created_at', { ascending: false })
          .limit(6),
      ]);

      if (ordersRes.error) throw ordersRes.error;

      const orders = ordersRes.data || [];
      const completed = orders.filter((o) => o.status === 'completed');
      const totalProd = completed.reduce((sum, o) => sum + (o.actual_qty || 0), 0);
      const activeCount = orders.filter((o) => ['pending', 'materials_issued', 'in_progress'].includes(o.status)).length;
      const totalPlanned = completed.reduce((sum, o) => sum + (o.planned_qty || 0), 0);
      const efficiency = totalPlanned > 0 ? Math.round((totalProd / totalPlanned) * 100) : 0;

      const allDispatches = (dispatchAllRes.data || []) as Array<{
        id: string;
        status: string;
        dispatch_type?: string | null;
        accounts_posting_status?: string | null;
      }>;
      const readyToDispatch = allDispatches.filter((d) => ['pending', 'loading'].includes(d.status)).length;
      const inTransit = allDispatches.filter((d) => ['dispatched', 'in_transit'].includes(d.status)).length;
      const awaitingBranchReceipt = allDispatches.filter(
        (d) => ['dispatched', 'in_transit'].includes(d.status) && d.dispatch_type !== 'customer_direct'
      ).length;
      const awaitingSagePosting = allDispatches.filter(
        (d) => d.status !== 'cancelled' && d.accounts_posting_status !== 'approved'
      ).length;

      setDispatchStages({
        readyToDispatch,
        inTransit,
        awaitingBranchReceipt,
        awaitingSagePosting,
      });

      setStats({
        totalProduction: Math.round(totalProd * 10) / 10,
        activeOrders: activeCount,
        rawMaterialCount: materialsRes.count || 0,
        formulationCount: formulationsRes.count || 0,
        pendingDispatches: readyToDispatch,
        efficiency,
        completedCount: completed.length,
        inProgressCount: orders.filter((o) => o.status === 'in_progress' || o.status === 'materials_issued').length,
        pendingCount: orders.filter((o) => o.status === 'pending').length,
        pendingFinanceCount: orders.filter((o) => o.status === 'pending_finance').length,
      });
      const recentOrdersList = (recentRes.data as ProductionOrder[]) || [];
      setRecentOrders(recentOrdersList);

      // Fetch latest Sage posting status for recent production orders
      const recentOrderIds = recentOrdersList.map((o) => o.id).filter(Boolean);
      if (recentOrderIds.length > 0) {
        const { data: syncRows } = await supabase
          .from('sync_log')
          .select('reference_id, status, message, sage_response, updated_at')
          .in('reference_id', recentOrderIds)
          .order('updated_at', { ascending: false });
        const syncMap: Record<string, { status: string; message?: string | null; reference?: string | null }> = {};
        (syncRows || []).forEach((row: any) => {
          if (!row.reference_id || syncMap[row.reference_id]) return;
          const ref =
            row.sage_response?.materialIssue?.reference ||
            row.sage_response?.manufacturing?.reference ||
            row.sage_response?.reference ||
            null;
          syncMap[row.reference_id] = {
            status: String(row.status || 'pending').toLowerCase(),
            message: row.message || null,
            reference: ref,
          };
        });
        setOrderSageSyncMap(syncMap);
      } else {
        setOrderSageSyncMap({});
      }
      setRecentDispatches((recentDispatchRes.data as DispatchOrder[]) || []);
      setLowStockItems((stockRes.data as RawMaterial[]) || []);
      setTrends((trendRes.data as MonthlyTrendRow[]) || []);
      setInventoryForecasts((forecastRes.data as InventoryForecastRow[]) || []);
      setVarianceAlerts((varianceRes.data as any[]) || []);

      // 1. Build Sage stock map strictly from Sage balance columns (split by RM WH 18 vs PD WH 19)
      const sageMapByMatId: Record<string, number> = {};
      const sageMapByCode: Record<string, number> = {};
      const rmByMatId: Record<string, number> = {};
      const rmByCode: Record<string, number> = {};
      const pdByMatId: Record<string, number> = {};
      const pdByCode: Record<string, number> = {};
      let latestSageTs: string | null = null;

      if (sageStockRes?.data) {
        for (const row of sageStockRes.data as any[]) {
          if (row.last_synced_at && (!latestSageTs || row.last_synced_at > latestSageTs)) {
            latestSageTs = row.last_synced_at;
          }
          const wh = String(row.warehouse_code || row.warehouse || '').toUpperCase().trim();
          const whId = Number(row.warehouse_id || 0);
          const isRm = whId === 18 || wh === 'RM';
          const isPd = whId === 19 || wh === 'PD';
          const qty = Number(
            row.quantity !== undefined && row.quantity !== null
              ? row.quantity
              : row.quantity_on_hand !== undefined && row.quantity_on_hand !== null
                ? row.quantity_on_hand
                : row.balance || 0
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

      setSageLastSyncedAt(latestSageTs);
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
      setLastUpdated(new Date());
    } catch (err: any) {
      console.error('Dashboard load error:', err);
      setLoadError(err?.message || 'Unable to load latest operations metrics.');
    } finally {
      if (isInitial) setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchLiveOrders();
    void fetchDashboardData(true);

    const channel = supabase
      .channel('live-dashboard-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'production_orders' }, () => {
        void fetchLiveOrders();
        void fetchDashboardData(false);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sage_stock_balances' }, () => {
        void fetchDashboardData(false);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'raw_materials' }, () => {
        void fetchDashboardData(false);
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchLiveOrders, fetchDashboardData]);

  // Evaluate Sage feed freshness
  const sageSyncState = useMemo(() => {
    if (!sageLastSyncedAt) {
      return {
        tone: 'unavailable' as const,
        label: 'Sage Feed Unavailable',
        detail: 'No Sage balance sync timestamp',
      };
    }
    const syncDate = new Date(sageLastSyncedAt);
    if (Number.isNaN(syncDate.getTime())) {
      return {
        tone: 'unavailable' as const,
        label: 'Sage Feed Unavailable',
        detail: 'Invalid sync timestamp',
      };
    }
    const ageMins = Math.floor((Date.now() - syncDate.getTime()) / 60000);
    if (ageMins > 45) {
      return {
        tone: 'stale' as const,
        label: `Sage Stale · ${format(syncDate, 'dd MMM HH:mm')}`,
        detail: `Last synced ${ageMins < 120 ? `${ageMins}m` : `${Math.round(ageMins / 60)}h`} ago`,
      };
    }
    return {
      tone: 'live' as const,
      label: `Sage Live · ${format(syncDate, 'HH:mm')}`,
      detail: `Synced ${ageMins <= 1 ? 'just now' : `${ageMins}m ago`}`,
    };
  }, [sageLastSyncedAt]);

  const forecastMap = useMemo(() => {
    return inventoryForecasts.reduce<Record<string, InventoryForecastRow>>((acc, row) => {
      acc[row.raw_material_id] = row;
      return acc;
    }, {});
  }, [inventoryForecasts]);

  // Evaluates stock health across BOTH PlantControl (RM) and Sage (WH 18 RM)
  const getStockAlertInfo = useCallback(
    (item: RawMaterial) => {
      const forecast = forecastMap[item.id];
      const reorderLevel = Number(item.reorder_level || 0);
      const codeKey = (item.code || '').toUpperCase().trim();
      const nameKey = (item.name || '').toUpperCase().trim();

      const sageByMatId = sageRmByMatId[item.id] ?? sageStockByMatId[item.id];
      const sageByCode = sageRmByCode[codeKey] ?? sageStockMap[codeKey];
      const sageBySnap = snapshotStockMap[nameKey];

      let sageStock: number | null = null;
      let sageSource = 'Sage WH 18 (RM)';
      if (sageByMatId !== undefined) {
        sageStock = sageByMatId;
      } else if (sageByCode !== undefined) {
        sageStock = sageByCode;
      } else if (sageBySnap !== undefined) {
        sageStock = sageBySnap;
        sageSource = 'Physical Snapshot';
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
      let reasonLabel = '';

      if (hasReorderLevel) {
        if (mesStock === 0 || (sageStock !== null && sageStock === 0)) {
          severity = 'critical';
          reasonLabel = mesStock === 0 && sageStock === 0 ? 'Out of stock (PC & Sage)' : mesStock === 0 ? 'PC RM out of stock' : 'Sage WH 18 out of stock';
        } else if (mesBelow && sageBelow) {
          severity = 'critical';
          reasonLabel = 'Below reorder (PC & Sage)';
        } else if (mesBelow) {
          severity = 'warning';
          reasonLabel = 'PC RM below reorder';
        } else if (sageBelow) {
          severity = 'warning';
          reasonLabel = 'Sage WH 18 below reorder';
        } else if (depletionBelow) {
          severity = 'warning';
          reasonLabel = `Low cover (${Math.round(daysToDepletion!)}d left)`;
        }
      } else if (mesStock > 0 && depletionBelow) {
        // Positive stock with no reorder_level configured: flag explicitly as Depletion Warning, NOT "Below reorder"
        severity = 'warning';
        reasonLabel = `Depletion risk (${Math.round(daysToDepletion!)}d cover)`;
      }

      return {
        severity,
        reasonLabel,
        hasReorderLevel,
        mesStock,
        sageStock,
        sageSource,
        reorderLevel,
        daysToDepletion,
        forecast,
      };
    },
    [forecastMap, sageRmByMatId, sageRmByCode, sageStockByMatId, sageStockMap, snapshotStockMap]
  );

  const filteredLowStock = useMemo(() => {
    return lowStockItems
      .filter((item) => item.is_active !== false)
      .map((item) => ({ item, alertInfo: getStockAlertInfo(item) }))
      .filter(({ alertInfo }) => alertInfo.severity !== 'healthy')
      .sort((a, b) => {
        if (a.alertInfo.severity !== b.alertInfo.severity) return a.alertInfo.severity === 'critical' ? -1 : 1;
        return a.alertInfo.mesStock - b.alertInfo.mesStock;
      });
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
        return {
          item,
          pdStock: pdStock ?? 0,
          rmStock,
          pdThreshold,
          hasConfiguredThreshold: reorderLevel > 0,
          isLow,
        };
      })
      .filter((r) => r.isLow)
      .sort((a, b) => a.pdStock - b.pdStock);
  }, [lowStockItems, sagePdByMatId, sagePdByCode, sageRmByMatId, sageRmByCode]);

  const trendChartData = useMemo(() => {
    const mapped = trends.map((row) => ({
      month: format(new Date(row.month), 'MMM yyyy'),
      shortMonth: format(new Date(row.month), 'MMM yy'),
      production: Math.round((Number(row.production_t || 0) / 1000) * 100) / 100,
      consumption: Math.round((Math.abs(Number(row.consumption_t || 0)) / 1000) * 100) / 100,
      dispatch: Math.round((Number(row.dispatch_t || 0) / 1000) * 100) / 100,
    }));
    return trendRange === '6m' ? mapped.slice(-6) : mapped;
  }, [trends, trendRange]);

  const hasAnyTrendActivity = useMemo(
    () => trendChartData.some((d) => d.production > 0 || d.consumption > 0 || d.dispatch > 0),
    [trendChartData]
  );

  const trendWindowTotals = useMemo(
    () =>
      trendChartData.reduce(
        (acc, d) => ({
          production: acc.production + d.production,
          consumption: acc.consumption + d.consumption,
          dispatch: acc.dispatch + d.dispatch,
        }),
        { production: 0, consumption: 0, dispatch: 0 }
      ),
    [trendChartData]
  );

  const latestTrendPeriod = useMemo(
    () => (trendChartData.length > 0 ? trendChartData[trendChartData.length - 1] : null),
    [trendChartData]
  );

  // Ranked horizontal comparison: PlantControl RM vs Sage WH 18 (RM)
  const topStockComparison = useMemo(() => {
    const rows = lowStockItems
      .filter((item) => item.is_active !== false && !/discount/i.test(item.name) && !/discount/i.test(item.code || ''))
      .map((item) => {
        const info = getStockAlertInfo(item);
        const mes = Math.round(info.mesStock);
        const sage = Math.round(info.sageStock ?? 0);
        const diff = mes - sage;
        return {
          id: item.id,
          code: item.code,
          fullName: item.name,
          unit: item.unit || 'kg',
          mes,
          sage,
          diff,
          maxVal: Math.max(mes, sage, 1),
        };
      })
      .filter((r) => r.sage > 0 || r.mes > 0)
      .sort((a, b) => Math.max(b.sage, b.mes) - Math.max(a.sage, a.mes))
      .slice(0, 6);
    const globalMax = rows.reduce((m, r) => Math.max(m, r.maxVal), 1);
    return rows.map((r) => ({ ...r, globalMax }));
  }, [lowStockItems, getStockAlertInfo]);

  const orderMixData = useMemo(
    () =>
      [
        { name: 'Completed', value: stats.completedCount, color: '#0d9488' },
        { name: 'In Progress', value: stats.inProgressCount, color: '#0284c7' },
        { name: 'Pending', value: stats.pendingCount, color: '#f59e0b' },
        { name: 'Finance Review', value: stats.pendingFinanceCount, color: '#7c3aed' },
      ].filter((d) => d.value > 0),
    [stats]
  );

  const todayLabel = format(new Date(), 'EEEE, d MMMM yyyy');
  const productionTonnes = (stats.totalProduction / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 });
  const totalOrdersCount = stats.completedCount + stats.inProgressCount + stats.pendingCount + stats.pendingFinanceCount;
  const totalAttentionCount = pendingApprovalCount + filteredLowStock.length + pdLowStock.length + varianceAlerts.length;

  const formatTonnes = (kg: number, decimals = 1) =>
    `${(Number(kg || 0) / 1000).toLocaleString(undefined, {
      minimumFractionDigits: Math.abs(kg) > 0 && Math.abs(kg) < 100 ? 2 : 0,
      maximumFractionDigits: Math.abs(kg) > 0 && Math.abs(kg) < 100 ? 2 : decimals,
    })} t`;

  const formatSignedTonnes = (kg: number, decimals = 1) => {
    const t = Number(kg || 0) / 1000;
    const prefix = t > 0 ? '+' : '';
    return `${prefix}${t.toLocaleString(undefined, { maximumFractionDigits: decimals })} t`;
  };

  const formatQtyWithUnit = (qty: number, unit?: string | null, decimals = 1) => {
    const u = String(unit || 'kg').trim().toLowerCase();
    if (!u || u === 'kg' || u === 'kgs') return formatTonnes(qty, decimals);
    return `${Math.round(Number(qty || 0)).toLocaleString()} ${unit}`;
  };

  const formatChartAxisTonnes = (v: number) => {
    if (Math.abs(v) >= 1_000) return `${(v / 1_000).toFixed(1)}k t`;
    return `${v} t`;
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center text-slate-500">
        <div className="flex h-11 w-11 items-center justify-center rounded-full border border-slate-200 bg-white shadow-xs">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-200 border-t-teal-600" />
        </div>
        <p className="mt-3 text-sm font-semibold text-slate-700">Loading Operations Dashboard</p>
        <p className="mt-0.5 text-xs text-slate-400">Syncing PlantControl and Sage warehouse balances</p>
      </div>
    );
  }

  const shortcuts = [
    { to: '/production-orders', checkPath: '/production-orders', label: 'Production Orders', hint: 'Batches & runs', icon: ClipboardList, tint: 'bg-teal-600' },
    { to: '/formulations', checkPath: '/formulations', label: 'Formulations', hint: 'Active recipes', icon: FlaskConical, tint: 'bg-sky-600' },
    { to: '/warehouse', checkPath: '/warehouse', label: 'Raw Materials', hint: 'Stock & reorder', icon: Package, tint: 'bg-amber-500' },
    { to: '/dispatch', checkPath: '/dispatch', label: 'Dispatch', hint: 'Loads leaving site', icon: Truck, tint: 'bg-violet-600' },
    { to: '/goods-received', checkPath: '/goods-received', label: 'Goods Received', hint: 'Inbound deliveries', icon: Scale, tint: 'bg-emerald-600' },
    { to: '/production-control', checkPath: '/production-control', label: 'Control Centre', hint: 'Floor status', icon: Factory, tint: 'bg-slate-700' },
  ].filter((item) => canAccessPath(profile?.role, item.checkPath, profile));

  const inProgressOrders = liveOrders.filter((o) => o.status === 'in_progress');
  const heroOrder = inProgressOrders[0] || liveOrders[0];

  return (
    <div className="-mx-4 -mt-4 -mb-6 flex min-h-[calc(100vh-4rem)] flex-col bg-gradient-to-br from-[#c6d4e3] via-[#d2dfec] to-[#bfcfe0] pb-3 sm:-mx-6 sm:-mt-6 xl:h-[calc(100vh-4rem)] xl:overflow-hidden">
      {/* 1. Compact Dark Navy-to-Teal Command Header with Integrated Frosted KPI Tiles */}
      <header className="relative overflow-hidden bg-gradient-to-br from-[#07111f] via-[#0b1c31] to-[#0d2e3d] text-white shadow-md">
        <div className="pointer-events-none absolute -right-20 -top-20 h-52 w-52 rounded-full bg-teal-400/15 blur-3xl" />
        <div className="pointer-events-none absolute -left-16 bottom-0 h-36 w-36 rounded-full bg-[#f39200]/10 blur-3xl" />
        <div className="relative mx-auto max-w-[1600px] px-4 py-3 sm:px-6">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            {/* Title, Date & Sage Sync Pill */}
            <div className="min-w-0 shrink-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded border border-teal-400/35 bg-teal-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.16em] text-teal-300">
                  PlantControl
                </span>
                <span
                  title={sageSyncState.detail}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    sageSyncState.tone === 'live'
                      ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                      : sageSyncState.tone === 'stale'
                        ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                        : 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                  }`}
                >
                  {sageSyncState.tone === 'live' ? (
                    <ShieldCheck className="h-3 w-3 text-emerald-300" />
                  ) : (
                    <ShieldAlert className="h-3 w-3" />
                  )}
                  {sageSyncState.label}
                </span>
              </div>
              <h1 className="mt-1 text-lg font-extrabold tracking-tight text-white">
                Operations Dashboard
              </h1>
              <p className="text-[11px] text-slate-300/80">
                {todayLabel} · {stats.rawMaterialCount} RM · {stats.formulationCount} formulas
              </p>
            </div>

            {/* 4 Frosted-Glass Executive KPI Cards */}
            <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-4 xl:max-w-3xl">
              <Link
                to="/production-orders"
                className="flex flex-col justify-between rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2 backdrop-blur-xs transition hover:border-teal-400/40 hover:bg-white/[0.1] focus:outline-none focus:ring-2 focus:ring-teal-400/50"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-300">Active Runs</span>
                  <Activity className="h-3.5 w-3.5 shrink-0 text-teal-300" />
                </div>
                <p className="mt-0.5 text-xl font-extrabold tabular-nums leading-none tracking-tight text-white">
                  {stats.activeOrders.toLocaleString()}
                </p>
                <p className="mt-0.5 truncate text-[10.5px] text-slate-300/80">
                  {stats.activeOrders > 0 ? `${stats.inProgressCount} running · ${stats.pendingCount} queued` : 'No active runs'}
                </p>
              </Link>

              <Link
                to="/production-orders"
                className="flex flex-col justify-between rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2 backdrop-blur-xs transition hover:border-teal-400/40 hover:bg-white/[0.1] focus:outline-none focus:ring-2 focus:ring-teal-400/50"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-300">Completed Output</span>
                  <Scale className="h-3.5 w-3.5 shrink-0 text-teal-300" />
                </div>
                <p className="mt-0.5 text-xl font-extrabold tabular-nums leading-none tracking-tight text-white">
                  {productionTonnes} <span className="text-xs font-semibold text-teal-300">t</span>
                </p>
                <p className="mt-0.5 truncate text-[10.5px] text-slate-300/80">
                  {stats.completedCount} completed batches · All-time
                </p>
              </Link>

              <Link
                to="/dispatch"
                className="flex flex-col justify-between rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2 backdrop-blur-xs transition hover:border-amber-400/40 hover:bg-white/[0.1] focus:outline-none focus:ring-2 focus:ring-teal-400/50"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-300">Dispatch Queue</span>
                  <Truck className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                </div>
                <p className="mt-0.5 text-xl font-extrabold tabular-nums leading-none tracking-tight text-white">
                  {stats.pendingDispatches.toLocaleString()}
                </p>
                <p className="mt-0.5 truncate text-[10.5px] text-slate-300/80">
                  {dispatchStages.inTransit > 0
                    ? `${dispatchStages.inTransit} in transit`
                    : stats.pendingDispatches > 0
                      ? 'Ready / loading'
                      : 'All dispatched'}
                </p>
              </Link>

              <Link
                to="/production-efficiency"
                className="flex flex-col justify-between rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2 backdrop-blur-xs transition hover:border-emerald-400/40 hover:bg-white/[0.1] focus:outline-none focus:ring-2 focus:ring-teal-400/50"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-300">Yield Efficiency</span>
                  <Gauge className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                </div>
                <p className="mt-0.5 text-xl font-extrabold tabular-nums leading-none tracking-tight text-white">
                  {stats.efficiency}%
                </p>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                  <div
                    className={`h-full rounded-full ${
                      stats.efficiency >= 95 ? 'bg-emerald-400' : stats.efficiency >= 85 ? 'bg-amber-400' : 'bg-rose-400'
                    }`}
                    style={{ width: `${Math.min(100, stats.efficiency)}%` }}
                  />
                </div>
              </Link>
            </div>

            {/* Compact Refresh Control */}
            <button
              type="button"
              onClick={() => {
                setRefreshNonce((n) => n + 1);
                void fetchLiveOrders();
                void fetchDashboardData(false);
              }}
              disabled={refreshing}
              className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/15 focus:outline-none focus:ring-2 focus:ring-teal-400/50 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh · {format(lastUpdated, 'HH:mm')}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[1600px] flex-1 min-h-0 flex-col gap-3 px-4 pt-3 sm:px-6">
        {loadError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800"
          >
            <span className="flex items-center gap-2 font-semibold">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
              {loadError}
            </span>
            <button
              type="button"
              onClick={() => void fetchDashboardData(false)}
              className="rounded-lg bg-rose-600 px-3 py-1 font-bold text-white hover:bg-rose-700"
            >
              Retry
            </button>
          </div>
        )}

        {/* 2. Modern Elevated Quick Links Row (only functions assigned to this user) */}
        {shortcuts.length > 0 && (
          <nav aria-label="Quick module shortcuts" className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
            {shortcuts.map(({ to, label, hint, icon: Icon, tint }) => (
              <Link
                key={to}
                to={to}
                className="group flex items-center gap-2.5 rounded-xl border border-slate-300/85 bg-gradient-to-b from-[#fafcfe] to-[#ebf1f8] px-2.5 py-2 shadow-[0_6px_16px_-8px_rgba(10,25,43,0.22)] transition-all hover:-translate-y-0.5 hover:border-teal-500/70 hover:from-white hover:to-teal-50/60 hover:shadow-[0_12px_24px_-10px_rgba(10,25,43,0.28)] focus:outline-none focus:ring-2 focus:ring-teal-500/30"
              >
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white shadow-xs ${tint}`}>
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-xs font-bold leading-tight text-slate-900 group-hover:text-teal-800">{label}</span>
                  <span className="block truncate text-[10px] leading-tight text-slate-500">{hint}</span>
                </span>
              </Link>
            ))}
          </nav>
        )}

        {/* Live Floor Batch Strip (sleek dark-teal accent pill bar) */}
        {heroOrder && (() => {
          const yieldPct = heroOrder.planned_qty > 0 ? Math.round(((heroOrder.actual_qty || 0) / heroOrder.planned_qty) * 100) : 0;
          const runningLines = inProgressOrders.length;
          return (
            <Link
              to={`/production-orders?orderId=${encodeURIComponent(heroOrder.id)}`}
              className="group flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-500/30 bg-gradient-to-r from-[#0b1f33] via-[#0e2a3f] to-[#0d3b46] px-4 py-2 text-white shadow-[0_8px_20px_-10px_rgba(8,21,38,0.5)] transition hover:border-teal-400/60"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-200">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  Live Floor
                </span>
                <span className="font-mono text-xs font-extrabold text-white">{heroOrder.batch_number}</span>
                <span className="truncate text-xs text-slate-300">
                  {(heroOrder.formulations as any)?.name || 'Formulation'}
                </span>
                <span className="rounded-full border border-teal-400/30 bg-teal-400/15 px-2 py-0.5 text-[10px] font-bold uppercase text-teal-200">
                  {heroOrder.status.replace(/_/g, ' ')}
                </span>
              </div>
              <div className="flex items-center gap-4 text-xs">
                <span className="font-mono font-bold text-white">
                  {formatTonnes(heroOrder.actual_qty || 0, 2)} / {formatTonnes(heroOrder.planned_qty, 2)}
                </span>
                <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-300">
                  {yieldPct}% yield
                </span>
                <span className="text-[11px] text-slate-300">{runningLines} line{runningLines === 1 ? '' : 's'}</span>
                <ArrowRight className="h-3.5 w-3.5 text-teal-300 transition-transform group-hover:translate-x-0.5" />
              </div>
            </Link>
          );
        })()}

        {/* 3. Main 1-Screen Workspace Grid (fills full desktop viewport height) */}
        <div className="grid flex-1 min-h-0 grid-cols-1 items-stretch gap-3 xl:grid-cols-12">
          {/* NEEDS ATTENTION WORK QUEUE (order-1 on mobile, order-2 on desktop) */}
          <aside className="order-1 flex min-h-0 flex-col gap-3 xl:order-2 xl:col-span-4">
            <div className="flex flex-1 min-h-0 flex-col overflow-hidden rounded-xl border border-slate-300/85 bg-[#f2f6fb] shadow-[0_10px_26px_-12px_rgba(10,25,43,0.24)]">
              <div className="border-b-2 border-amber-400/90 bg-gradient-to-r from-[#0a192b] via-[#102238] to-[#1a2940] px-4 py-3 text-white">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`flex h-7 w-7 items-center justify-center rounded-lg border ${
                        totalAttentionCount > 0
                          ? 'border-amber-400/40 bg-amber-500/20 text-amber-300'
                          : 'border-teal-400/40 bg-teal-500/20 text-teal-300'
                      }`}
                    >
                      {totalAttentionCount > 0 ? (
                        <AlertTriangle className="h-4 w-4" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4" />
                      )}
                    </span>
                    <div>
                      <h2 className="text-sm font-bold text-white">Needs Attention</h2>
                      <p className="text-[11px] text-slate-300/85">Approvals and stock exceptions</p>
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-extrabold tabular-nums ${
                      totalAttentionCount > 0 ? 'bg-amber-400 text-slate-950' : 'bg-teal-400 text-slate-950'
                    }`}
                  >
                    {totalAttentionCount}
                  </span>
                </div>

                {/* Finance BOM Review Highlight Banner when pending */}
                {(stats.pendingFinanceCount > 0 || financeBomApprovalCount > 0) && (
                  <Link
                    to="/production-orders"
                    className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-amber-400/40 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-500/25"
                  >
                    <span>
                      {Math.max(stats.pendingFinanceCount, financeBomApprovalCount)} Finance BOM review
                      {Math.max(stats.pendingFinanceCount, financeBomApprovalCount) === 1 ? '' : 's'} awaiting approval
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                  </Link>
                )}

                {/* Quick link to Requests & Approvals Hub (Admin & Matthew Jonga only) */}
                {canAccessPath(profile?.role, '/requests', profile) && (
                  <div className="mt-2.5 flex items-center gap-1.5">
                    <Link
                      to="/requests"
                      className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-teal-400/35 bg-teal-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-teal-100 transition hover:bg-teal-500/25"
                    >
                      <span>Requests &amp; Approvals</span>
                      <ArrowRight className="h-3 w-3 text-teal-300" />
                    </Link>
                    <Link
                      to="/requests/new"
                      className="rounded-lg bg-[#00d4aa] px-2.5 py-1.5 text-[11px] font-bold text-[#0a192b] transition hover:bg-[#00be98]"
                    >
                      + New Request
                    </Link>
                  </div>
                )}

                {/* Segmented Queue Switcher */}
                <div className="mt-3 grid grid-cols-3 gap-1 rounded-lg bg-white/10 p-0.5 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setAttentionTab('approvals')}
                    className={`rounded-md py-1.5 transition ${
                      attentionTab === 'approvals' ? 'bg-amber-400 text-slate-950 shadow-xs' : 'text-slate-200 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    Approvals ({pendingApprovalCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAttentionTab('rm')}
                    className={`rounded-md py-1.5 transition ${
                      attentionTab === 'rm' ? 'bg-amber-400 text-slate-950 shadow-xs' : 'text-slate-200 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    RM ({filteredLowStock.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAttentionTab('pd')}
                    className={`rounded-md py-1.5 transition ${
                      attentionTab === 'pd' ? 'bg-teal-400 text-slate-950 shadow-xs' : 'text-slate-200 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    PD ({pdLowStock.length})
                  </button>
                </div>
              </div>

              {/* Tab Content: Approvals */}
              {attentionTab === 'approvals' && (
                <PendingApprovalsWidget
                  limit={12}
                  compact
                  embedded
                  refreshNonce={refreshNonce}
                  onCountChange={(total, bomCount) => {
                    setPendingApprovalCount(total);
                    setFinanceBomApprovalCount(bomCount);
                  }}
                />
              )}

              {/* Tab Content: RM Stock Exceptions (Explicit reasons + configured threshold) */}
              {attentionTab === 'rm' && (
                <div className="flex flex-1 min-h-0 flex-col bg-[#f2f6fb]">
                  <div className="flex items-center justify-between border-b border-slate-300/70 bg-[#e4edf6] px-4 py-2 text-[11px] font-medium text-slate-600">
                    <span>PlantControl RM vs Sage WH 18 (RM)</span>
                    <Link to="/raw-materials" className="font-bold text-teal-800 hover:underline">
                      Open RM →
                    </Link>
                  </div>
                  {filteredLowStock.length === 0 ? (
                    <div className="flex flex-1 flex-col items-center justify-center px-4 py-8 text-center text-xs text-slate-500">
                      <CheckCircle2 className="mx-auto mb-1.5 h-6 w-6 text-teal-500" />
                      All RM materials are within reorder and cover thresholds.
                    </div>
                  ) : (
                    <div className="flex-1 min-h-0 divide-y divide-slate-200/80 overflow-y-auto">
                      {filteredLowStock.slice(0, 12).map(({ item, alertInfo }) => (
                        <Link
                          key={item.id}
                          to={`/raw-materials?materialId=${encodeURIComponent(item.id)}&search=${encodeURIComponent(item.code || item.name)}`}
                          className="block bg-[#f7fafd] px-4 py-2.5 transition hover:bg-[#e8f1fa]"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-xs font-bold text-slate-900">{item.name}</p>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                    alertInfo.severity === 'critical'
                                      ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                      : 'bg-amber-50 text-amber-800 border border-amber-200'
                                  }`}
                                >
                                  {alertInfo.reasonLabel}
                                </span>
                                <span className="text-[10px] text-slate-400">
                                  {alertInfo.hasReorderLevel
                                    ? `Reorder: ${formatQtyWithUnit(alertInfo.reorderLevel, item.unit)}`
                                    : 'No reorder point set'}
                                </span>
                              </div>
                            </div>
                            <div className="shrink-0 text-right font-mono text-[11px]">
                              <p className="font-bold text-slate-900">
                                PC: {formatQtyWithUnit(alertInfo.mesStock, item.unit, 2)}
                              </p>
                              <p className="text-slate-500">
                                WH 18: {alertInfo.sageStock !== null ? formatQtyWithUnit(alertInfo.sageStock, item.unit, 2) : '—'}
                              </p>
                            </div>
                          </div>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Tab Content: PD Floor Low Stock */}
              {attentionTab === 'pd' && (
                <div className="flex flex-1 min-h-0 flex-col bg-[#f2f6fb]">
                  <div className="flex items-center justify-between border-b border-slate-300/70 bg-[#e4edf6] px-4 py-2 text-[11px] font-medium text-slate-600">
                    <span>Sage WH 19 (PD) vs WH 18 (RM Avail)</span>
                    <Link to="/material-transfer" className="font-bold text-teal-800 hover:underline">
                      Transfer from RM →
                    </Link>
                  </div>
                  {pdLowStock.length === 0 ? (
                    <div className="flex flex-1 flex-col items-center justify-center px-4 py-8 text-center text-xs text-slate-500">
                      <CheckCircle2 className="mx-auto mb-1.5 h-6 w-6 text-teal-500" />
                      Production Warehouse (WH 19) stock is healthy.
                    </div>
                  ) : (
                    <div className="flex-1 min-h-0 divide-y divide-slate-200/80 overflow-y-auto">
                      {pdLowStock.slice(0, 12).map(({ item, pdStock, rmStock, pdThreshold, hasConfiguredThreshold }) => (
                        <Link
                          key={item.id}
                          to={`/material-transfer?materialId=${encodeURIComponent(item.id)}&search=${encodeURIComponent(item.code || item.name)}`}
                          className="block bg-[#f7fafd] px-4 py-2.5 transition hover:bg-[#e8f1fa]"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-xs font-bold text-slate-900">{item.name}</p>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                    pdStock <= 0
                                      ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                      : 'bg-amber-50 text-amber-800 border border-amber-200'
                                  }`}
                                >
                                  {pdStock <= 0 ? 'PD Out of Stock' : 'PD Low — Transfer from RM'}
                                </span>
                                <span className="text-[10px] text-slate-400">
                                  {hasConfiguredThreshold ? `Floor min: ${formatQtyWithUnit(pdThreshold, item.unit, 2)}` : `Default min: ${formatQtyWithUnit(pdThreshold, item.unit, 2)}`}
                                </span>
                              </div>
                            </div>
                            <div className="shrink-0 text-right font-mono text-[11px]">
                              <p className={`font-bold ${pdStock <= 0 ? 'text-rose-700' : 'text-amber-700'}`}>
                                PD: {formatQtyWithUnit(pdStock, item.unit, 2)}
                              </p>
                              <p className="text-teal-700">
                                RM: {formatQtyWithUnit(rmStock, item.unit, 2)}
                              </p>
                            </div>
                          </div>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Today's Stock Variance Exceptions (if any) */}
            {varianceAlerts.length > 0 && (
              <div className="rounded-xl border border-rose-200 bg-white p-4 shadow-2xs">
                <div className="mb-2.5 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-rose-600" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900">
                      Today&apos;s Stock Variance
                    </h3>
                  </div>
                  <Link to="/reports/stock-movement-drs" className="text-[11px] font-semibold text-rose-700 hover:underline">
                    DRS Recon →
                  </Link>
                </div>
                <div className="space-y-1.5">
                  {varianceAlerts.map((v) => (
                    <div key={v.raw_material_name} className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate text-slate-700">{v.raw_material_name}</span>
                      <span className="shrink-0 font-mono font-bold text-rose-700">
                        +{formatTonnes(v.stock_variance, 2)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </aside>

          {/* MAIN ANALYTICS & TABBED OPERATIONAL PANEL (zero-scroll full-height viewport on desktop) */}
          <div className="order-2 flex min-h-0 flex-col gap-3 xl:order-1 xl:col-span-8">
            {/* Production, Consumption & Dispatch Chart (Executive Navy Header + Cool Slate Canvas) */}
            <section className="flex flex-1 min-h-[250px] flex-col overflow-hidden rounded-xl border border-slate-300/85 bg-[#f2f6fb] shadow-[0_10px_26px_-12px_rgba(10,25,43,0.24)]">
              <div className="flex flex-col gap-2 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-2.5 text-white sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-sm font-bold text-white">Production, Consumption &amp; Dispatch</h2>
                  <p className="text-[11px] text-slate-300/85">
                    Monthly movement (tonnes) · switch focus when consumption scale dwarfs output
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="inline-flex rounded-lg bg-white/10 p-0.5 text-[11px] font-bold" role="group" aria-label="Chart series focus">
                    {(
                      [
                        { k: 'all', l: 'All', activeCls: 'bg-white text-slate-950 shadow-sm' },
                        { k: 'production', l: 'Production', activeCls: 'bg-teal-400 text-slate-950 shadow-sm' },
                        { k: 'consumption', l: 'Consumption', activeCls: 'bg-sky-400 text-slate-950 shadow-sm' },
                        { k: 'dispatch', l: 'Dispatch', activeCls: 'bg-amber-400 text-slate-950 shadow-sm' },
                      ] as const
                    ).map((s) => (
                      <button
                        key={s.k}
                        type="button"
                        aria-pressed={trendFocus === s.k}
                        onClick={() => setTrendFocus(s.k)}
                        className={`rounded-md px-2.5 py-0.5 transition ${
                          trendFocus === s.k ? s.activeCls : 'text-slate-200 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        {s.l}
                      </button>
                    ))}
                  </div>

                  <div className="inline-flex rounded-lg bg-white/10 p-0.5 text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => setTrendRange('6m')}
                      className={`rounded-md px-2 py-0.5 transition ${trendRange === '6m' ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-200 hover:text-white'}`}
                    >
                      6M
                    </button>
                    <button
                      type="button"
                      onClick={() => setTrendRange('12m')}
                      className={`rounded-md px-2 py-0.5 transition ${trendRange === '12m' ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-200 hover:text-white'}`}
                    >
                      12M
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-1 min-h-0 flex-col gap-2 px-4 py-2.5">
              {trendChartData.length === 0 ? (
                <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-[#e8f0f8] py-8 text-center text-xs text-slate-500">
                  No monthly operational history available yet for this period.
                </div>
              ) : (
                <>
                  {/* Interactive Window Summary Strip (doubles as live legend & series filter) */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {[
                      {
                        key: 'production' as const,
                        label: `Production (${trendRange.toUpperCase()})`,
                        value: `${trendWindowTotals.production.toLocaleString(undefined, { maximumFractionDigits: 1 })} t`,
                        dot: 'bg-teal-600',
                        allStyle: 'border-teal-300 bg-gradient-to-r from-teal-50 to-white hover:border-teal-500 ring-1 ring-teal-500/15',
                        focusedStyle: 'border-teal-700 bg-teal-600 text-white shadow-md ring-2 ring-teal-500/35',
                        focusedBadge: 'bg-white/20 text-white',
                        allBadge: 'bg-teal-100 text-teal-800',
                        valueTone: 'text-teal-900',
                        focusedValueTone: 'text-white',
                      },
                      {
                        key: 'consumption' as const,
                        label: `RM Consumption (${trendRange.toUpperCase()})`,
                        value: `${trendWindowTotals.consumption.toLocaleString(undefined, { maximumFractionDigits: 1 })} t`,
                        dot: 'bg-sky-500',
                        allStyle: 'border-sky-300 bg-gradient-to-r from-sky-50 to-white hover:border-sky-500 ring-1 ring-sky-500/15',
                        focusedStyle: 'border-sky-700 bg-sky-600 text-white shadow-md ring-2 ring-sky-500/35',
                        focusedBadge: 'bg-white/20 text-white',
                        allBadge: 'bg-sky-100 text-sky-800',
                        valueTone: 'text-sky-900',
                        focusedValueTone: 'text-white',
                      },
                      {
                        key: 'dispatch' as const,
                        label: `Dispatched (${trendRange.toUpperCase()})`,
                        value: `${trendWindowTotals.dispatch.toLocaleString(undefined, { maximumFractionDigits: 1 })} t`,
                        dot: 'bg-amber-500',
                        allStyle: 'border-amber-300 bg-gradient-to-r from-amber-50 to-white hover:border-amber-500 ring-1 ring-amber-500/15',
                        focusedStyle: 'border-amber-600 bg-amber-400 text-slate-950 shadow-md ring-2 ring-amber-400/45',
                        focusedBadge: 'bg-slate-950/15 text-slate-950',
                        allBadge: 'bg-amber-100 text-amber-800',
                        valueTone: 'text-amber-900',
                        focusedValueTone: 'text-slate-950',
                      },
                    ].map((metric) => {
                      const isFocused = trendFocus === metric.key;
                      const isAll = trendFocus === 'all';
                      const isMuted = !isAll && !isFocused;
                      return (
                        <button
                          key={metric.key}
                          type="button"
                          aria-pressed={isFocused || isAll}
                          title={isFocused ? 'Selected — click to show all series' : `Click to focus on ${metric.label}`}
                          onClick={() => setTrendFocus(isFocused ? 'all' : metric.key)}
                          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-all ${
                            isFocused
                              ? metric.focusedStyle
                              : isMuted
                                ? 'border-slate-300 bg-white shadow-2xs hover:border-slate-400 hover:bg-slate-50'
                                : metric.allStyle
                          }`}
                        >
                          <span className="flex min-w-0 flex-col gap-0.5">
                            <span className={`inline-flex min-w-0 items-center gap-1.5 text-[10.5px] font-bold ${
                              isFocused
                                ? metric.key === 'dispatch' ? 'text-slate-950' : 'text-white'
                                : 'text-slate-800'
                            }`}>
                              {isFocused ? (
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                              ) : (
                                <span className={`h-2 w-2 shrink-0 rounded-full ${metric.dot}`} />
                              )}
                              <span className="truncate">{metric.label}</span>
                            </span>
                            <span className={`inline-flex w-fit items-center rounded px-1.5 py-0.25 text-[9.5px] font-bold uppercase tracking-wide ${
                              isFocused
                                ? metric.focusedBadge
                                : isMuted
                                  ? 'border border-slate-200 bg-slate-100 text-slate-600'
                                  : metric.allBadge
                            }`}>
                              {isFocused ? 'Selected' : isMuted ? 'Click to view' : 'Active'}
                            </span>
                          </span>
                          <span className={`shrink-0 font-mono text-xs font-extrabold tabular-nums ${
                            isFocused ? metric.focusedValueTone : isMuted ? 'text-slate-800' : metric.valueTone
                          }`}>
                            {metric.value}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {latestTrendPeriod && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-300/75 bg-[#e6eef7] px-3 py-1 text-[11px]">
                      <span className="font-bold text-slate-800">
                        Latest Period ({latestTrendPeriod.month}):
                      </span>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                        <span className={`rounded px-1.5 py-0.5 font-bold transition ${
                          trendFocus === 'production'
                            ? 'bg-teal-600 text-white'
                            : trendFocus === 'all'
                              ? 'text-teal-800'
                              : 'text-slate-700'
                        }`}>
                          Prod: {latestTrendPeriod.production.toLocaleString(undefined, { maximumFractionDigits: 1 })} t
                        </span>
                        <span className={`rounded px-1.5 py-0.5 font-bold transition ${
                          trendFocus === 'consumption'
                            ? 'bg-sky-600 text-white'
                            : trendFocus === 'all'
                              ? 'text-sky-800'
                              : 'text-slate-700'
                        }`}>
                          Cons: {latestTrendPeriod.consumption.toLocaleString(undefined, { maximumFractionDigits: 1 })} t
                        </span>
                        <span className={`rounded px-1.5 py-0.5 font-bold transition ${
                          trendFocus === 'dispatch'
                            ? 'bg-amber-400 text-slate-950'
                            : trendFocus === 'all'
                              ? 'text-amber-800'
                              : 'text-slate-700'
                        }`}>
                          Disp: {latestTrendPeriod.dispatch.toLocaleString(undefined, { maximumFractionDigits: 1 })} t
                        </span>
                      </div>
                    </div>
                  )}
                  {!hasAnyTrendActivity && (
                    <p className="text-[11px] font-medium text-amber-700">
                      All months in the selected {trendRange.toUpperCase()} window show 0 t recorded activity.
                    </p>
                  )}
                  <div className="flex-1 min-h-[175px] rounded-xl border border-slate-300/75 bg-gradient-to-b from-[#e4edf6] via-[#edf3fa] to-[#f7fafd] px-2 pt-2 pb-1">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={trendChartData} margin={{ top: 6, right: 10, left: -12, bottom: 0 }}>
                        <defs>
                          <linearGradient id="prodFill" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#0d9488" stopOpacity={0.34} />
                            <stop offset="100%" stopColor="#0d9488" stopOpacity={0.03} />
                          </linearGradient>
                          <linearGradient id="consFill" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#0284c7" stopOpacity={0.95} />
                            <stop offset="100%" stopColor="#38bdf8" stopOpacity={0.7} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid stroke="#cbd5e1" strokeDasharray="3 3" vertical={false} />
                        <XAxis
                          dataKey="shortMonth"
                          stroke="#cbd5e1"
                          tick={{ fill: '#64748b', fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          stroke="#cbd5e1"
                          tickFormatter={formatChartAxisTonnes}
                          tick={{ fill: '#64748b', fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <Tooltip
                          labelFormatter={(label, payload) => payload?.[0]?.payload?.month || label}
                          formatter={(val: any, name: any) => [
                            `${Number(val || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })} t`,
                            name,
                          ]}
                          contentStyle={{
                            backgroundColor: '#0f172a',
                            color: '#fff',
                            border: 'none',
                            borderRadius: '10px',
                            fontSize: '12px',
                            padding: '10px 12px',
                          }}
                          cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }}
                        />
                        {(trendFocus === 'all' || trendFocus === 'consumption') && (
                          <Bar
                            dataKey="consumption"
                            fill="url(#consFill)"
                            radius={[5, 5, 0, 0]}
                            name="Consumption"
                            barSize={trendFocus === 'consumption' ? 34 : 24}
                          />
                        )}
                        {(trendFocus === 'all' || trendFocus === 'production') && (
                          <Area
                            type="monotone"
                            dataKey="production"
                            stroke="#0d9488"
                            fill="url(#prodFill)"
                            strokeWidth={2.5}
                            name="Production"
                          />
                        )}
                        {(trendFocus === 'all' || trendFocus === 'dispatch') && (
                          <Line
                            type="monotone"
                            dataKey="dispatch"
                            stroke="#d97706"
                            strokeWidth={2.2}
                            dot={{ r: 3.5, fill: '#d97706', strokeWidth: 0 }}
                            name="Dispatch"
                          />
                        )}
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                </>
              )}
              </div>
            </section>

            {/* Compact Tabbed Bottom Workspace with Executive Navy Bar */}
            <section className="flex flex-1 min-h-[260px] flex-col overflow-hidden rounded-xl border border-slate-300/85 bg-[#f2f6fb] shadow-[0_10px_26px_-12px_rgba(10,25,43,0.24)]">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-2 text-white">
                <div className="inline-flex flex-wrap rounded-lg bg-white/10 p-0.5 text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => setBottomTab('insights')}
                    className={`rounded-md px-3 py-1 transition ${
                      bottomTab === 'insights' ? 'bg-teal-500 text-slate-950 shadow-xs' : 'text-slate-200 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    Performance Insights
                  </button>
                  <button
                    type="button"
                    onClick={() => setBottomTab('analytics')}
                    className={`rounded-md px-3 py-1 transition ${
                      bottomTab === 'analytics' ? 'bg-teal-500 text-slate-950 shadow-xs' : 'text-slate-200 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    Materials &amp; Order Mix
                  </button>
                  <button
                    type="button"
                    onClick={() => setBottomTab('dispatch')}
                    className={`rounded-md px-3 py-1 transition ${
                      bottomTab === 'dispatch' ? 'bg-teal-500 text-slate-950 shadow-xs' : 'text-slate-200 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    Dispatch ({dispatchStages.readyToDispatch + dispatchStages.inTransit})
                  </button>
                  <button
                    type="button"
                    onClick={() => setBottomTab('production')}
                    className={`rounded-md px-3 py-1 transition ${
                      bottomTab === 'production' ? 'bg-teal-500 text-slate-950 shadow-xs' : 'text-slate-200 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    Recent Batches ({recentOrders.length})
                  </button>
                </div>

                <Link
                  to={
                    bottomTab === 'dispatch'
                      ? '/dispatch'
                      : bottomTab === 'production'
                        ? '/production-orders'
                        : bottomTab === 'insights'
                          ? '/production-report'
                          : '/reports/stock-movement-drs'
                  }
                  className="text-xs font-semibold text-teal-300 hover:text-teal-200 hover:underline"
                >
                  {bottomTab === 'dispatch'
                    ? 'Open Dispatch Hub →'
                    : bottomTab === 'production'
                      ? 'All Production Orders →'
                      : bottomTab === 'insights'
                        ? 'Production Report →'
                        : 'Full Stock DRS →'}
                </Link>
              </div>

              {bottomTab === 'insights' && (
                <DashboardInsights
                  showProduction={canAccessPath(profile?.role, '/production-orders', profile)}
                  showIntake={canAccessPath(profile?.role, '/weigh-bridge', profile)}
                  refreshKey={refreshNonce}
                />
              )}

              {bottomTab === 'analytics' && (
                <div className="grid flex-1 min-h-0 grid-cols-1 divide-y divide-slate-200/90 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
                  <div className="flex min-h-0 flex-col bg-[#f7fafd] p-3 lg:col-span-7">
                    <div className="mb-1.5 flex shrink-0 items-center justify-between border-b border-slate-200/80 pb-1.5">
                      <span className="text-xs font-bold text-slate-900">Top Raw Materials: PC RM vs Sage WH 18 (tonnes)</span>
                      <div className="flex items-center gap-2.5 text-[10px] font-semibold text-slate-500">
                        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-xs bg-teal-600" /> PC</span>
                        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-xs bg-slate-800" /> Sage</span>
                      </div>
                    </div>
                    {topStockComparison.length === 0 ? (
                      <p className="my-auto py-6 text-center text-xs text-slate-400">No Sage WH 18 stock balances synced yet.</p>
                    ) : (
                      <div className="flex flex-1 min-h-0 flex-col justify-between divide-y divide-slate-100 overflow-y-auto pr-0.5">
                        {topStockComparison.slice(0, 6).map((row) => {
                          const mesPct = Math.min(100, Math.round((row.mes / row.globalMax) * 100));
                          const sagePct = Math.min(100, Math.round((row.sage / row.globalMax) * 100));
                          const diffAbs = Math.abs(row.diff);
                          const diffTone =
                            diffAbs <= 5
                              ? 'text-teal-700 bg-teal-50'
                              : diffAbs > 5000
                                ? 'text-rose-700 bg-rose-50'
                                : 'text-amber-800 bg-amber-50';
                          return (
                            <Link
                              key={row.id}
                              to={`/raw-materials?materialId=${encodeURIComponent(row.id)}&search=${encodeURIComponent(row.code || row.fullName)}`}
                              className="block rounded-md py-1 first:pt-0 last:pb-0 transition hover:bg-slate-100/80"
                            >
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="font-bold text-slate-900 truncate">{row.fullName}</span>
                                <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums">
                                  <span className="text-teal-800 font-semibold">{formatQtyWithUnit(row.mes, row.unit)}</span>
                                  <span className="text-slate-300">/</span>
                                  <span className="text-slate-800 font-semibold">{formatQtyWithUnit(row.sage, row.unit)}</span>
                                  <span className={`rounded px-1 py-0.2 font-bold ${diffTone}`}>
                                    {String(row.unit || 'kg').toLowerCase() === 'kg'
                                      ? formatSignedTonnes(row.diff)
                                      : `${row.diff > 0 ? '+' : ''}${Math.round(row.diff).toLocaleString()}`}
                                  </span>
                                </div>
                              </div>
                              <div className="mt-1 space-y-0.5">
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
                                  <div className="h-full rounded-full bg-teal-600" style={{ width: `${mesPct}%` }} />
                                </div>
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
                                  <div className="h-full rounded-full bg-slate-800" style={{ width: `${sagePct}%` }} />
                                </div>
                              </div>
                            </Link>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col justify-between gap-2.5 bg-[#e7eff7] p-3 lg:col-span-5">
                    <div className="flex items-center justify-between border-b border-slate-300/70 pb-1.5">
                      <span className="text-xs font-bold text-slate-900">Production Order Mix</span>
                      <span className="rounded-full bg-[#0e2339] px-2 py-0.5 font-mono text-[10px] font-bold text-teal-300">
                        {totalOrdersCount} total
                      </span>
                    </div>
                    {orderMixData.length === 0 ? (
                      <p className="my-auto py-6 text-center text-xs text-slate-400">No production orders yet.</p>
                    ) : orderMixData.length === 1 ? (
                      <div className="flex flex-1 flex-col justify-between gap-2.5">
                        <div className="rounded-xl border border-teal-200/80 bg-gradient-to-r from-teal-50 via-white to-slate-50 px-3.5 py-2.5 shadow-2xs">
                          <div className="flex items-center justify-between">
                            <div>
                              <span className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900">
                                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: orderMixData[0].color }} />
                                {orderMixData[0].name}
                              </span>
                              <p className="mt-0.5 text-[11px] text-slate-500">100% of recorded production orders</p>
                            </div>
                            <span className="font-mono text-2xl font-black text-slate-900 tabular-nums">
                              {orderMixData[0].value}
                            </span>
                          </div>
                          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-teal-100">
                            <div className="h-full w-full rounded-full bg-gradient-to-r from-teal-600 to-emerald-500" />
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-2 shadow-2xs">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Output</p>
                            <p className="mt-0.5 font-mono text-sm font-extrabold text-slate-900 tabular-nums">{productionTonnes} t</p>
                          </div>
                          <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-2 shadow-2xs">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Yield</p>
                            <p className="mt-0.5 font-mono text-sm font-extrabold text-teal-700 tabular-nums">{stats.efficiency}%</p>
                          </div>
                          <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-2 shadow-2xs">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Formulas</p>
                            <p className="mt-0.5 font-mono text-sm font-extrabold text-slate-900 tabular-nums">{stats.formulationCount}</p>
                          </div>
                        </div>

                        {recentOrders[0] && (
                          <Link
                            to={`/production-orders?orderId=${encodeURIComponent(recentOrders[0].id)}`}
                            className="group flex items-center justify-between gap-2 rounded-xl border border-teal-500/30 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-3 py-2 text-white shadow-sm transition hover:border-teal-400/70"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-teal-300">Latest Batch</span>
                                <span className="font-mono text-xs font-extrabold text-white">
                                  {recentOrders[0].batch_number}
                                </span>
                              </div>
                              <p className="truncate text-[11px] text-slate-300">
                                {recentOrders[0].formulations?.name || 'Formulation'} · {formatTonnes(Number(recentOrders[0].actual_qty || recentOrders[0].planned_qty || 0), 2)}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span className="text-[10px] font-medium text-slate-300">
                                {format(new Date(recentOrders[0].created_at), 'dd MMM')}
                              </span>
                              <ArrowRight className="h-3.5 w-3.5 text-teal-300 transition-transform group-hover:translate-x-0.5" />
                            </div>
                          </Link>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-1 flex-col justify-between gap-2.5">
                        <div className="flex items-center gap-3 rounded-xl border border-slate-300/80 bg-[#f8fbfe] px-3 py-2 shadow-2xs">
                          <div className="relative h-[126px] w-[126px] shrink-0">
                            <ResponsiveContainer width="100%" height="100%">
                              <PieChart>
                                <Pie
                                  data={orderMixData}
                                  dataKey="value"
                                  nameKey="name"
                                  innerRadius={36}
                                  outerRadius={54}
                                  paddingAngle={3}
                                >
                                  {orderMixData.map((entry) => (
                                    <Cell key={entry.name} fill={entry.color} />
                                  ))}
                                </Pie>
                                <Tooltip
                                  formatter={(val: any, name: any) => [`${val} batches`, name]}
                                  contentStyle={{
                                    backgroundColor: '#0f172a',
                                    color: '#fff',
                                    border: 'none',
                                    borderRadius: '8px',
                                    fontSize: '11px',
                                  }}
                                />
                              </PieChart>
                            </ResponsiveContainer>
                            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                              <span className="font-mono text-lg font-black leading-none text-slate-900 tabular-nums">
                                {totalOrdersCount}
                              </span>
                              <span className="mt-0.5 text-[9px] font-bold uppercase tracking-wider text-slate-400">
                                Orders
                              </span>
                            </div>
                          </div>
                          <div className="flex-1 space-y-2">
                            {orderMixData.map((d) => {
                              const pct = totalOrdersCount > 0 ? Math.round((d.value / totalOrdersCount) * 100) : 0;
                              return (
                                <div key={d.name} className="space-y-1">
                                  <div className="flex items-center justify-between text-xs">
                                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                                      <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: d.color }} />
                                      {d.name}
                                    </span>
                                    <span className="font-mono font-bold text-slate-900 tabular-nums">
                                      {d.value} <span className="text-[10px] font-medium text-slate-400">({pct}%)</span>
                                    </span>
                                  </div>
                                  <div className="h-1 w-full overflow-hidden rounded-full bg-slate-100">
                                    <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: d.color }} />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>

                        {recentOrders[0] && (
                          <Link
                            to={`/production-orders?orderId=${encodeURIComponent(recentOrders[0].id)}`}
                            className="group flex items-center justify-between gap-2 rounded-xl border border-teal-500/30 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-3 py-2 text-white shadow-sm transition hover:border-teal-400/70"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-teal-300">Latest Batch</span>
                                <span className="font-mono text-xs font-extrabold text-white">
                                  {recentOrders[0].batch_number}
                                </span>
                              </div>
                              <p className="truncate text-[11px] text-slate-300">
                                {recentOrders[0].formulations?.name || 'Formulation'} · {formatTonnes(Number(recentOrders[0].actual_qty || recentOrders[0].planned_qty || 0), 2)}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span className="text-[10px] font-medium text-slate-300">
                                {format(new Date(recentOrders[0].created_at), 'dd MMM')}
                              </span>
                              <ArrowRight className="h-3.5 w-3.5 text-teal-300 transition-transform group-hover:translate-x-0.5" />
                            </div>
                          </Link>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {bottomTab === 'dispatch' && (
                <div className="flex flex-1 min-h-0 flex-col">
                  <div className="grid grid-cols-2 gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2 sm:grid-cols-4">
                    {[
                      { label: 'Ready to Dispatch', value: dispatchStages.readyToDispatch, tone: dispatchStages.readyToDispatch > 0 ? 'text-amber-700' : 'text-slate-800' },
                      { label: 'In Transit', value: dispatchStages.inTransit, tone: dispatchStages.inTransit > 0 ? 'text-teal-700' : 'text-slate-800' },
                      { label: 'Awaiting Branch Receipt', value: dispatchStages.awaitingBranchReceipt, tone: dispatchStages.awaitingBranchReceipt > 0 ? 'text-sky-700' : 'text-slate-800' },
                      { label: 'Awaiting Sage Posting', value: dispatchStages.awaitingSagePosting, tone: dispatchStages.awaitingSagePosting > 0 ? 'text-amber-700' : 'text-teal-700' },
                    ].map((stage) => (
                      <Link
                        key={stage.label}
                        to="/dispatch"
                        className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 transition hover:border-teal-300"
                      >
                        <p className="truncate text-[10px] font-bold uppercase tracking-wider text-slate-400">{stage.label}</p>
                        <p className={`font-mono text-base font-extrabold tabular-nums ${stage.tone}`}>{stage.value}</p>
                      </Link>
                    ))}
                  </div>
                  <div className="flex-1 min-h-0 overflow-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-100 text-left text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          <th className="px-4 py-2">Reference</th>
                          <th className="px-4 py-2">Destination</th>
                          <th className="px-4 py-2 text-right">Weight</th>
                          <th className="px-4 py-2">Delivery</th>
                          <th className="px-4 py-2">Sage</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {recentDispatches.length === 0 ? (
                          <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">No recent dispatches.</td></tr>
                        ) : (
                          recentDispatches.map((d) => (
                            <tr key={d.id} className="odd:bg-white even:bg-slate-50/60 hover:bg-teal-50/40">
                              <td className="px-4 py-2 font-mono font-bold text-slate-900">
                                <Link to={`/dispatch?dispatchId=${encodeURIComponent(d.id)}`} className="hover:text-teal-700 hover:underline">{d.dispatch_number}</Link>
                              </td>
                              <td className="px-4 py-2 text-slate-700">
                                {d.dispatch_type === 'customer_direct' ? d.customer_name || 'Direct customer' : (d.branches as any)?.name || 'Branch'}
                              </td>
                              <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-800">
                                {formatTonnes(Number(d.total_weight || 0), 2)}
                              </td>
                              <td className="px-4 py-2"><StatusBadge status={d.status} /></td>
                              <td className="px-4 py-2">
                                {d.accounts_posting_status === 'approved' ? (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700"><Sparkles className="h-3 w-3" /> Posted</span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800"><Clock className="h-3 w-3" /> Awaiting</span>
                                )}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {bottomTab === 'production' && (
                <div className="flex-1 min-h-0 overflow-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-[#e7eff7] text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="px-4 py-2">Batch</th>
                        <th className="px-4 py-2">Formulation</th>
                        <th className="px-4 py-2 text-right">Planned</th>
                        <th className="px-4 py-2 text-right">Actual</th>
                        <th className="px-4 py-2">Workflow</th>
                        <th className="px-4 py-2">Sage</th>
                        <th className="px-4 py-2">Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/70">
                      {recentOrders.length === 0 ? (
                        <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-400">No production orders yet.</td></tr>
                      ) : (
                        recentOrders.map((order) => {
                          const yieldRate = order.planned_qty > 0 ? Math.round(((order.actual_qty || 0) / order.planned_qty) * 100) : 0;
                          const yieldColor = yieldRate >= 95 ? 'text-teal-700' : yieldRate >= 80 ? 'text-amber-700' : 'text-rose-700';
                          const sageLog = orderSageSyncMap[order.id];
                          const sageStatus = sageLog?.status;
                          return (
                            <tr key={order.id} className="odd:bg-[#f8fbfe] even:bg-[#eef4fa] hover:bg-teal-50/60">
                              <td className="px-4 py-2 font-mono font-bold text-slate-900">
                                <Link to={`/production-orders?orderId=${encodeURIComponent(order.id)}`} className="hover:text-teal-700 hover:underline">
                                  {order.batch_number}
                                </Link>
                              </td>
                              <td className="px-4 py-2 text-slate-800 truncate max-w-[190px]">{order.formulations?.name || '—'}</td>
                              <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-600">{formatTonnes(order.planned_qty || 0, 2)}</td>
                              <td className="px-4 py-2 text-right font-mono tabular-nums">
                                <span className="font-semibold text-slate-900">{formatTonnes(order.actual_qty || 0, 2)}</span>{' '}
                                <span className={`text-[10px] font-bold ${yieldColor}`}>({yieldRate}%)</span>
                              </td>
                              <td className="px-4 py-2"><StatusBadge status={order.status} /></td>
                              <td className="px-4 py-2 whitespace-nowrap">
                                {sageStatus === 'success' || sageStatus === 'posted' ? (
                                  <span
                                    title={sageLog?.reference ? `Sage ref: ${sageLog.reference}` : 'Posted to Sage'}
                                    className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-bold text-teal-800"
                                  >
                                    <Sparkles className="h-2.5 w-2.5" /> Posted
                                  </span>
                                ) : sageStatus === 'failed' || sageStatus === 'error' ? (
                                  <span
                                    title={sageLog?.message || 'Sage posting failed'}
                                    className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700"
                                  >
                                    <AlertTriangle className="h-2.5 w-2.5" /> Failed
                                  </span>
                                ) : sageStatus === 'processing' || sageStatus === 'pending' || sageStatus === 'retry' ? (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                                    <Clock className="h-2.5 w-2.5" /> {sageStatus === 'processing' ? 'Posting' : 'Queued'}
                                  </span>
                                ) : (
                                  <span className="text-[10px] font-medium text-slate-400">Not posted</span>
                                )}
                              </td>
                              <td className="px-4 py-2 whitespace-nowrap text-slate-500">{format(new Date(order.created_at), 'dd MMM HH:mm')}</td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
