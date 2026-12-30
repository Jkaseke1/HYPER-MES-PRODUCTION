import { useCallback, useEffect, useMemo, useState } from 'react';
import { format, startOfMonth, endOfMonth, eachDayOfInterval } from 'date-fns';
import { supabase } from '../lib/supabase';
import {
  BarChart,
  Bar,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  ReferenceLine,
} from 'recharts';
import {
  Gauge,
  Clock,
  Factory,
  Calendar,
  TrendingUp,
  AlertTriangle,
  Activity,
  CheckCircle2,
  Sliders,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Layers,
  Trash2,
  X,
  ArrowUpDown,
  ShieldAlert,
  Zap,
  Award,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useRealtimeRefresh } from '../hooks/useRealtimeRefresh';
import { useAuth } from '../context/AuthContext';
import { Dialog, DialogContent } from '../components/ui/dialog';
import SearchableSelect from '../components/ui/SearchableSelect';

interface MachineRow {
  id: string;
  name: string;
  code: string;
  status: string;
  capacity_per_hour: number | null;
  capacity_unit: string | null;
  is_active: boolean;
}

interface RawOrderRow {
  id: string;
  batch_number: string;
  status: string;
  planned_qty: number | null;
  actual_qty: number | null;
  rejected_qty: number | null;
  wastage_qty: number | null;
  actual_hours: number | null;
  actual_start: string | null;
  actual_end: string | null;
  created_at: string;
  formulation_id: string | null;
  machine_id: string | null;
  formulations: {
    id: string;
    name: string;
    sage_code: string | null;
    nominal_speed: number | null;
  } | null;
  machines: {
    id: string;
    name: string;
    code: string;
    capacity_per_hour: number | null;
  } | null;
}

interface DowntimeRecord {
  id: string;
  production_order_id: string;
  downtime_hours: number;
  category: string;
  reason: string | null;
  created_at: string;
  batch_number?: string;
  plant_name?: string;
  product_name?: string;
}

interface ProductOeeRow {
  formulation_id: string;
  formulation_name: string;
  sage_code: string;
  plant: string;
  batches: number;
  planned_kg: number;
  actual_kg: number;
  accepted_kg: number;
  rejected_kg: number;
  operating_hours: number;
  raw_hours: number;
  outlier_batches: number;
  downtime_hours: number;
  target_speed_mthr: number;
  speed_source: 'formula' | 'plant' | 'benchmark';
  actual_throughput_mthr: number;
  availability_pct: number;
  performance_pct: number;
  raw_performance_pct: number;
  quality_pct: number;
  oee_pct: number;
  plan_attainment_pct: number;
}

interface PlantSummaryRow {
  id: string;
  name: string;
  code: string;
  status: string;
  rated_mthr: number;
  effective_target_mthr: number;
  speed_source: 'plant' | 'benchmark';
  completed_batches: number;
  active_batches: number;
  planned_t: number;
  actual_t: number;
  operating_hours: number;
  downtime_hours: number;
  throughput_mthr: number;
  availability_pct: number;
  performance_pct: number;
  quality_pct: number;
  oee_pct: number;
}

type ViewTab = 'overview' | 'plants' | 'products' | 'floor';
type SortField = 'actual_kg' | 'oee_pct' | 'performance_pct' | 'actual_throughput_mthr' | 'downtime_hours';

const DOWNTIME_CATEGORIES = [
  'Mechanical Breakdown',
  'Electrical / Controls',
  'Power / ZESA Outage',
  'Raw Material Shortage',
  'Formula Changeover',
  'Die / Pellet Mill Blockage',
  'Planned Maintenance',
  'Packaging / Bagging Delay',
  'Other',
];

const ANOMALY_HOURS_THRESHOLD = 24;

function oeeTone(pct: number) {
  if (pct >= 85) return { bg: 'bg-emerald-50 border-emerald-200 text-emerald-700', bar: '#10b981', label: 'World-Class' };
  if (pct >= 65) return { bg: 'bg-teal-50 border-teal-200 text-teal-700', bar: '#0d9488', label: 'Strong' };
  if (pct >= 45) return { bg: 'bg-amber-50 border-amber-200 text-amber-800', bar: '#f59e0b', label: 'Developing' };
  return { bg: 'bg-rose-50 border-rose-200 text-rose-700', bar: '#f43f5e', label: 'Needs Focus' };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

export default function ProductionEfficiencyDashboardPage() {
  const { profile, user } = useAuth();
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth() + 1);
  const [selectedPlant, setSelectedPlant] = useState<string>('all');
  const [activeTab, setActiveTab] = useState<ViewTab>('overview');
  const [excludeAnomalousHours, setExcludeAnomalousHours] = useState(true);
  const [productSearch, setProductSearch] = useState('');
  const [sortBy, setSortBy] = useState<SortField>('actual_kg');
  const [sortAsc, setSortAsc] = useState(false);

  const [machines, setMachines] = useState<MachineRow[]>([]);
  const [allMonthOrders, setAllMonthOrders] = useState<RawOrderRow[]>([]);
  const [activePipelineOrders, setActivePipelineOrders] = useState<RawOrderRow[]>([]);
  const [downtimeLogs, setDowntimeLogs] = useState<DowntimeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  // Modals: Log Downtime & Configure Plant Targets
  const [showDowntimeModal, setShowDowntimeModal] = useState(false);
  const [dtOrderId, setDtOrderId] = useState('');
  const [dtCategory, setDtCategory] = useState(DOWNTIME_CATEGORIES[0]);
  const [dtHours, setDtHours] = useState('0.5');
  const [dtReason, setDtReason] = useState('');
  const [savingDt, setSavingDt] = useState(false);

  const [showTargetsModal, setShowTargetsModal] = useState(false);
  const [targetDrafts, setTargetDrafts] = useState<Record<string, string>>({});
  const [savingTargets, setSavingTargets] = useState(false);

  const canConfigure = ['admin', 'administrator', 'production_manager', 'finance', 'accountant', 'supervisor'].includes(
    String(profile?.role || '').toLowerCase()
  );

  const monthStart = useMemo(() => startOfMonth(new Date(year, month - 1, 1)), [year, month]);
  const monthEnd = useMemo(() => endOfMonth(monthStart), [monthStart]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const startIso = monthStart.toISOString();
      const endIso = monthEnd.toISOString();

      const [machinesRes, completedRes, pipelineRes] = await Promise.all([
        supabase
          .from('machines')
          .select('id, name, code, status, capacity_per_hour, capacity_unit, is_active')
          .eq('is_active', true)
          .order('name'),
        supabase
          .from('production_orders')
          .select(
            'id, batch_number, status, planned_qty, actual_qty, rejected_qty, wastage_qty, actual_hours, actual_start, actual_end, created_at, formulation_id, machine_id, formulations(id, name, sage_code, nominal_speed), machines(id, name, code, capacity_per_hour)'
          )
          .eq('status', 'completed')
          .gte('actual_end', startIso)
          .lte('actual_end', endIso)
          .order('actual_end', { ascending: true }),
        supabase
          .from('production_orders')
          .select(
            'id, batch_number, status, planned_qty, actual_qty, rejected_qty, wastage_qty, actual_hours, actual_start, actual_end, created_at, formulation_id, machine_id, formulations(id, name, sage_code, nominal_speed), machines(id, name, code, capacity_per_hour)'
          )
          .in('status', ['in_progress', 'materials_issued', 'pending_finance', 'pending'])
          .order('created_at', { ascending: false }),
      ]);

      if (machinesRes.error) throw machinesRes.error;
      if (completedRes.error) throw completedRes.error;

      const machineList = (machinesRes.data || []) as MachineRow[];
      const completedList = (completedRes.data || []) as unknown as RawOrderRow[];
      const pipelineList = (pipelineRes.data || []) as unknown as RawOrderRow[];

      setMachines(machineList);
      setAllMonthOrders(completedList);
      setActivePipelineOrders(pipelineList);

      const allOrderIds = [...new Set([...completedList.map((o) => o.id), ...pipelineList.map((o) => o.id)])];
      const orderLookup = new Map<string, RawOrderRow>();
      [...completedList, ...pipelineList].forEach((o) => orderLookup.set(o.id, o));

      if (allOrderIds.length > 0) {
        const { data: dtRows } = await supabase
          .from('production_order_downtime')
          .select('id, production_order_id, downtime_hours, category, reason, created_at')
          .in('production_order_id', allOrderIds)
          .order('created_at', { ascending: false });

        const enrichedDt: DowntimeRecord[] = (dtRows || []).map((d: any) => {
          const ord = orderLookup.get(d.production_order_id);
          return {
            id: d.id,
            production_order_id: d.production_order_id,
            downtime_hours: Number(d.downtime_hours || 0),
            category: d.category || 'Other',
            reason: d.reason || null,
            created_at: d.created_at,
            batch_number: ord?.batch_number || '—',
            plant_name: ord?.machines?.name || 'Unknown Plant',
            product_name: ord?.formulations?.name || 'Unknown Product',
          };
        });
        setDowntimeLogs(enrichedDt);
      } else {
        setDowntimeLogs([]);
      }

      setLastUpdated(new Date());
    } catch (err) {
      console.error('Error loading Production Efficiency Dashboard:', err);
      toast.error('Could not load live production efficiency data.');
    } finally {
      setLoading(false);
    }
  }, [monthStart, monthEnd]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  useRealtimeRefresh(
    'production-efficiency-live',
    ['production_orders', 'production_order_downtime', 'machines', 'formulations'],
    fetchData
  );

  // Filter completed orders by selected plant
  const filteredCompletedOrders = useMemo(() => {
    if (selectedPlant === 'all') return allMonthOrders;
    return allMonthOrders.filter((o) => (o.machines?.name || 'Unknown Plant') === selectedPlant);
  }, [allMonthOrders, selectedPlant]);

  const filteredPipelineOrders = useMemo(() => {
    if (selectedPlant === 'all') return activePipelineOrders;
    return activePipelineOrders.filter((o) => (o.machines?.name || 'Unknown Plant') === selectedPlant);
  }, [activePipelineOrders, selectedPlant]);

  const completedOrderIdSet = useMemo(() => new Set(filteredCompletedOrders.map((o) => o.id)), [filteredCompletedOrders]);

  const filteredDowntimeLogs = useMemo(
    () =>
      downtimeLogs.filter((d) => {
        if (selectedPlant !== 'all' && d.plant_name !== selectedPlant) return false;
        return completedOrderIdSet.has(d.production_order_id) || filteredPipelineOrders.some((p) => p.id === d.production_order_id);
      }),
    [downtimeLogs, selectedPlant, completedOrderIdSet, filteredPipelineOrders]
  );

  // Detect anomalous run-hour entries (e.g. typing 500 bags into hours field)
  const anomalousOrders = useMemo(
    () =>
      filteredCompletedOrders.filter((o) => Number(o.actual_hours || 0) > ANOMALY_HOURS_THRESHOLD),
    [filteredCompletedOrders]
  );

  // Compute live benchmark P75 clean throughput (MT/hr) per plant as fallback when rated speeds are not yet configured
  const plantBenchmarks = useMemo(() => {
    const byPlant: Record<string, number[]> = {};
    allMonthOrders.forEach((o) => {
      const hrs = Number(o.actual_hours || 0);
      const mt = Number(o.actual_qty || 0) / 1000;
      if (hrs > 0 && hrs <= ANOMALY_HOURS_THRESHOLD && mt > 0) {
        const plantName = o.machines?.name || 'Unknown Plant';
        if (!byPlant[plantName]) byPlant[plantName] = [];
        byPlant[plantName].push(mt / hrs);
      }
    });
    const benchmarks: Record<string, number> = {};
    const allCleanRates = Object.values(byPlant).flat();
    const globalBenchmark = allCleanRates.length > 0 ? Math.max(1, percentile(allCleanRates, 0.75)) : 5;
    Object.entries(byPlant).forEach(([plant, rates]) => {
      benchmarks[plant] = Math.max(0.5, percentile(rates, 0.75));
    });
    return { byPlant: benchmarks, globalBenchmark };
  }, [allMonthOrders]);

  // Helper to resolve clean operating hours for an order
  const getOrderOperatingHours = useCallback(
    (o: RawOrderRow, plantDefaultThroughput: number) => {
      const rawHrs = Number(o.actual_hours || 0);
      if (rawHrs <= 0) return { hrs: 0, isOutlier: false };
      if (excludeAnomalousHours && rawHrs > ANOMALY_HOURS_THRESHOLD) {
        // Estimate normalized hours from plant's clean throughput so tonnage isn't discarded
        const mt = Number(o.actual_qty || 0) / 1000;
        const estHrs = plantDefaultThroughput > 0 ? mt / plantDefaultThroughput : 3;
        return { hrs: Math.max(0.5, estHrs), isOutlier: true };
      }
      return { hrs: rawHrs, isOutlier: rawHrs > ANOMALY_HOURS_THRESHOLD };
    },
    [excludeAnomalousHours]
  );

  // Downtime map by order
  const downtimeByOrderId = useMemo(() => {
    const map: Record<string, number> = {};
    downtimeLogs.forEach((d) => {
      map[d.production_order_id] = (map[d.production_order_id] || 0) + d.downtime_hours;
    });
    return map;
  }, [downtimeLogs]);

  // Aggregate Product OEE Rows
  const productRows = useMemo<ProductOeeRow[]>(() => {
    const map = new Map<string, ProductOeeRow>();
    const machineByName = new Map(machines.map((m) => [m.name, m]));

    filteredCompletedOrders.forEach((o) => {
      const f = o.formulations;
      const plantName = o.machines?.name || 'Unknown Plant';
      const machineRec = machineByName.get(plantName);
      const plantRatedMthr = Number(machineRec?.capacity_per_hour || 0) > 0
        ? Number(machineRec!.capacity_per_hour!) / 1000
        : 0;
      const formulaSpeedMthr = Number(f?.nominal_speed || 0);
      const benchmarkMthr = plantBenchmarks.byPlant[plantName] || plantBenchmarks.globalBenchmark;

      let targetSpeed = benchmarkMthr;
      let speedSource: 'formula' | 'plant' | 'benchmark' = 'benchmark';
      if (formulaSpeedMthr > 0) {
        targetSpeed = formulaSpeedMthr;
        speedSource = 'formula';
      } else if (plantRatedMthr > 0) {
        targetSpeed = plantRatedMthr;
        speedSource = 'plant';
      }

      const key = `${f?.id || o.id}__${plantName}`;
      const existing = map.get(key) || {
        formulation_id: key,
        formulation_name: f?.name || o.batch_number,
        sage_code: f?.sage_code || '',
        plant: plantName,
        batches: 0,
        planned_kg: 0,
        actual_kg: 0,
        accepted_kg: 0,
        rejected_kg: 0,
        operating_hours: 0,
        raw_hours: 0,
        outlier_batches: 0,
        downtime_hours: 0,
        target_speed_mthr: targetSpeed,
        speed_source: speedSource,
        actual_throughput_mthr: 0,
        availability_pct: 100,
        performance_pct: 0,
        raw_performance_pct: 0,
        quality_pct: 100,
        oee_pct: 0,
        plan_attainment_pct: 100,
      };

      const plannedKg = Number(o.planned_qty || 0);
      const actualKg = Number(o.actual_qty || 0);
      const rejKg = Number(o.rejected_qty || 0) + Number(o.wastage_qty || 0);
      const accKg = Math.max(0, actualKg - rejKg);
      const { hrs, isOutlier } = getOrderOperatingHours(o, benchmarkMthr);

      existing.batches += 1;
      existing.planned_kg += plannedKg;
      existing.actual_kg += actualKg;
      existing.rejected_kg += rejKg;
      existing.accepted_kg += accKg;
      existing.operating_hours += hrs;
      existing.raw_hours += Number(o.actual_hours || 0);
      if (isOutlier) existing.outlier_batches += 1;
      existing.downtime_hours += downtimeByOrderId[o.id] || 0;

      map.set(key, existing);
    });

    return Array.from(map.values()).map((r) => {
      const actualT = r.actual_kg / 1000;
      const plannedT = r.planned_kg / 1000;
      r.actual_throughput_mthr = r.operating_hours > 0 ? actualT / r.operating_hours : 0;
      r.availability_pct =
        r.operating_hours + r.downtime_hours > 0
          ? (r.operating_hours / (r.operating_hours + r.downtime_hours)) * 100
          : 100;
      const rawPerf = r.target_speed_mthr > 0 ? (r.actual_throughput_mthr / r.target_speed_mthr) * 100 : 0;
      r.raw_performance_pct = rawPerf;
      r.performance_pct = Math.min(100, Math.max(0, rawPerf));
      r.quality_pct = r.actual_kg > 0 ? (r.accepted_kg / r.actual_kg) * 100 : 100;
      r.oee_pct = (r.availability_pct / 100) * (r.performance_pct / 100) * (r.quality_pct / 100) * 100;
      r.plan_attainment_pct = plannedT > 0 ? (actualT / plannedT) * 100 : 100;
      return r;
    });
  }, [filteredCompletedOrders, machines, plantBenchmarks, getOrderOperatingHours, downtimeByOrderId]);

  // Plant-by-Plant Summary
  const plantSummaries = useMemo<PlantSummaryRow[]>(() => {
    return machines.map((m) => {
      const completed = allMonthOrders.filter((o) => (o.machines?.name || '') === m.name);
      const active = activePipelineOrders.filter((o) => (o.machines?.name || '') === m.name);
      const ratedMthr = Number(m.capacity_per_hour || 0) > 0 ? Number(m.capacity_per_hour) / 1000 : 0;
      const benchmarkMthr = plantBenchmarks.byPlant[m.name] || plantBenchmarks.globalBenchmark;
      const effectiveTarget = ratedMthr > 0 ? ratedMthr : benchmarkMthr;

      let plannedKg = 0;
      let actualKg = 0;
      let acceptedKg = 0;
      let opHours = 0;
      let dtHours = 0;

      completed.forEach((o) => {
        const act = Number(o.actual_qty || 0);
        const rej = Number(o.rejected_qty || 0) + Number(o.wastage_qty || 0);
        plannedKg += Number(o.planned_qty || 0);
        actualKg += act;
        acceptedKg += Math.max(0, act - rej);
        opHours += getOrderOperatingHours(o, benchmarkMthr).hrs;
        dtHours += downtimeByOrderId[o.id] || 0;
      });
      active.forEach((o) => {
        dtHours += downtimeByOrderId[o.id] || 0;
      });

      const actualT = actualKg / 1000;
      const throughput = opHours > 0 ? actualT / opHours : 0;
      const availability = opHours + dtHours > 0 ? (opHours / (opHours + dtHours)) * 100 : completed.length > 0 ? 100 : 0;
      const performance = opHours > 0 && effectiveTarget > 0 ? Math.min(100, (throughput / effectiveTarget) * 100) : 0;
      const quality = actualKg > 0 ? (acceptedKg / actualKg) * 100 : completed.length > 0 ? 100 : 0;
      const oee = completed.length > 0 ? (availability / 100) * (performance / 100) * (quality / 100) * 100 : 0;

      return {
        id: m.id,
        name: m.name,
        code: m.code,
        status: m.status || 'operational',
        rated_mthr: ratedMthr,
        effective_target_mthr: effectiveTarget,
        speed_source: ratedMthr > 0 ? 'plant' : 'benchmark',
        completed_batches: completed.length,
        active_batches: active.length,
        planned_t: plannedKg / 1000,
        actual_t: actualT,
        operating_hours: opHours,
        downtime_hours: dtHours,
        throughput_mthr: throughput,
        availability_pct: availability,
        performance_pct: performance,
        quality_pct: quality,
        oee_pct: oee,
      };
    });
  }, [machines, allMonthOrders, activePipelineOrders, plantBenchmarks, getOrderOperatingHours, downtimeByOrderId]);

  // Overall Hero Totals
  const totals = useMemo(() => {
    const planT = productRows.reduce((s, r) => s + r.planned_kg / 1000, 0);
    const actualT = productRows.reduce((s, r) => s + r.actual_kg / 1000, 0);
    const acceptedT = productRows.reduce((s, r) => s + r.accepted_kg / 1000, 0);
    const rejectedKg = productRows.reduce((s, r) => s + r.rejected_kg, 0);
    const opHours = productRows.reduce((s, r) => s + r.operating_hours, 0);
    const rawHours = productRows.reduce((s, r) => s + r.raw_hours, 0);
    const downtime = filteredDowntimeLogs.reduce((s, d) => s + d.downtime_hours, 0);
    const batches = filteredCompletedOrders.length;

    const availability = opHours + downtime > 0 ? (opHours / (opHours + downtime)) * 100 : batches > 0 ? 100 : 0;
    const performance =
      opHours > 0
        ? productRows.reduce((s, r) => s + r.performance_pct * r.operating_hours, 0) / opHours
        : 0;
    const quality = actualT > 0 ? (acceptedT / actualT) * 100 : batches > 0 ? 100 : 0;
    const oee = batches > 0 ? (availability / 100) * (performance / 100) * (quality / 100) * 100 : 0;
    const attainment = planT > 0 ? (actualT / planT) * 100 : 0;
    const avgThroughput = opHours > 0 ? actualT / opHours : 0;
    const avgBatchT = batches > 0 ? actualT / batches : 0;

    const pipelineT = filteredPipelineOrders.reduce((s, o) => s + Number(o.planned_qty || 0) / 1000, 0);
    const pendingFinanceCount = filteredPipelineOrders.filter((o) => o.status === 'pending_finance').length;
    const pendingFinanceT = filteredPipelineOrders
      .filter((o) => o.status === 'pending_finance')
      .reduce((s, o) => s + Number(o.actual_qty || o.planned_qty || 0) / 1000, 0);

    const anyRatedConfigured = machines.some((m) => Number(m.capacity_per_hour || 0) > 0);

    return {
      planT,
      actualT,
      acceptedT,
      rejectedKg,
      opHours,
      rawHours,
      downtime,
      batches,
      availability,
      performance,
      quality,
      oee,
      attainment,
      avgThroughput,
      avgBatchT,
      pipelineT,
      pendingFinanceCount,
      pendingFinanceT,
      anyRatedConfigured,
    };
  }, [productRows, filteredDowntimeLogs, filteredCompletedOrders, filteredPipelineOrders, machines]);

  // Daily Output & Throughput Trend Data
  const dailyTrendData = useMemo(() => {
    const days = eachDayOfInterval({ start: monthStart, end: monthEnd });
    const byDay: Record<string, { tonnage: number; hours: number; batches: number; downtime: number }> = {};

    filteredCompletedOrders.forEach((o) => {
      const dateStr = (o.actual_end || o.created_at).slice(0, 10);
      if (!byDay[dateStr]) byDay[dateStr] = { tonnage: 0, hours: 0, batches: 0, downtime: 0 };
      const plantName = o.machines?.name || 'Unknown Plant';
      const bench = plantBenchmarks.byPlant[plantName] || plantBenchmarks.globalBenchmark;
      byDay[dateStr].tonnage += Number(o.actual_qty || 0) / 1000;
      byDay[dateStr].hours += getOrderOperatingHours(o, bench).hrs;
      byDay[dateStr].batches += 1;
      byDay[dateStr].downtime += downtimeByOrderId[o.id] || 0;
    });

    return days
      .map((d) => {
        const key = format(d, 'yyyy-MM-dd');
        const entry = byDay[key] || { tonnage: 0, hours: 0, batches: 0, downtime: 0 };
        return {
          date: format(d, 'dd MMM'),
          tonnage: Number(entry.tonnage.toFixed(2)),
          throughput: entry.hours > 0 ? Number((entry.tonnage / entry.hours).toFixed(2)) : 0,
          batches: entry.batches,
          downtime: Number(entry.downtime.toFixed(2)),
        };
      })
      .filter((row, idx, arr) => {
        // Show active range up to today (if current month) or full month
        const isCurrentMonth = year === today.getFullYear() && month === today.getMonth() + 1;
        if (!isCurrentMonth) return true;
        return idx < today.getDate() || row.tonnage > 0 || idx === arr.length - 1;
      });
  }, [monthStart, monthEnd, filteredCompletedOrders, plantBenchmarks, getOrderOperatingHours, downtimeByOrderId, year, month]);

  // Downtime Pareto by Category
  const downtimeByCategory = useMemo(() => {
    const map: Record<string, { hours: number; count: number }> = {};
    filteredDowntimeLogs.forEach((d) => {
      if (!map[d.category]) map[d.category] = { hours: 0, count: 0 };
      map[d.category].hours += d.downtime_hours;
      map[d.category].count += 1;
    });
    return Object.entries(map)
      .map(([category, v]) => ({ category, hours: Number(v.hours.toFixed(2)), count: v.count }))
      .sort((a, b) => b.hours - a.hours);
  }, [filteredDowntimeLogs]);

  // Top 8 Products Chart
  const topProductsChart = useMemo(() => {
    return [...productRows]
      .sort((a, b) => b.actual_kg - a.actual_kg)
      .slice(0, 8)
      .map((r) => ({
        code: r.sage_code || r.formulation_name.slice(0, 12),
        name: r.formulation_name,
        tonnage: Number((r.actual_kg / 1000).toFixed(2)),
        oee: Number(r.oee_pct.toFixed(1)),
        throughput: Number(r.actual_throughput_mthr.toFixed(2)),
      }));
  }, [productRows]);

  // Filtered & Sorted Product Table
  const displayedProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    const filtered = q
      ? productRows.filter((r) => `${r.sage_code} ${r.formulation_name} ${r.plant}`.toLowerCase().includes(q))
      : productRows;
    return [...filtered].sort((a, b) => {
      const diff = Number(a[sortBy]) - Number(b[sortBy]);
      return sortAsc ? diff : -diff;
    });
  }, [productRows, productSearch, sortBy, sortAsc]);

  const toggleSort = (field: SortField) => {
    if (sortBy === field) {
      setSortAsc(!sortAsc);
    } else {
      setSortBy(field);
      setSortAsc(false);
    }
  };

  // Options for Log Downtime order selector
  const downtimeOrderOptions = useMemo(() => {
    const combined = [...activePipelineOrders, ...allMonthOrders];
    return combined.map((o) => ({
      value: o.id,
      label: `${o.batch_number} — ${o.formulations?.sage_code || ''} ${o.formulations?.name || 'Batch'}`.trim(),
      subtitle: `${o.machines?.name || 'Plant'} · ${o.status.replace(/_/g, ' ')} · ${(Number(o.actual_qty || o.planned_qty || 0) / 1000).toFixed(2)} t`,
    }));
  }, [activePipelineOrders, allMonthOrders]);

  const handleSaveDowntime = async (e: React.FormEvent) => {
    e.preventDefault();
    const hrs = Number(dtHours);
    if (!dtOrderId) {
      toast.error('Select a production batch to attach the downtime to.');
      return;
    }
    if (!Number.isFinite(hrs) || hrs <= 0 || hrs > 24) {
      toast.error('Enter downtime hours between 0.05 and 24.');
      return;
    }
    setSavingDt(true);
    try {
      const { error } = await supabase.from('production_order_downtime').insert({
        production_order_id: dtOrderId,
        downtime_hours: hrs,
        category: dtCategory,
        reason: dtReason.trim() || null,
        created_by: user?.id || null,
      });
      if (error) throw error;
      toast.success(`Logged ${hrs} hrs downtime (${dtCategory}). OEE updated live.`);
      setShowDowntimeModal(false);
      setDtReason('');
      setDtHours('0.5');
      await fetchData();
    } catch (err: any) {
      toast.error(err?.message || 'Could not log downtime.');
    } finally {
      setSavingDt(false);
    }
  };

  const handleDeleteDowntime = async (id: string) => {
    if (!canConfigure) return;
    if (!window.confirm('Remove this downtime log entry?')) return;
    try {
      const { error } = await supabase.from('production_order_downtime').delete().eq('id', id);
      if (error) throw error;
      toast.success('Downtime entry removed.');
      await fetchData();
    } catch (err: any) {
      toast.error(err?.message || 'Could not delete downtime entry.');
    }
  };

  const openTargetsModal = () => {
    const drafts: Record<string, string> = {};
    machines.forEach((m) => {
      const mthr = Number(m.capacity_per_hour || 0) / 1000;
      drafts[m.id] = mthr > 0 ? String(mthr) : '';
    });
    setTargetDrafts(drafts);
    setShowTargetsModal(true);
  };

  const handleSaveTargets = async () => {
    setSavingTargets(true);
    try {
      const updates = machines.map((m) => {
        const valMthr = Number(targetDrafts[m.id] || 0);
        const capKgHr = Number.isFinite(valMthr) && valMthr > 0 ? Math.round(valMthr * 1000) : 0;
        return supabase
          .from('machines')
          .update({ capacity_per_hour: capKgHr, capacity_unit: 'kg' })
          .eq('id', m.id);
      });
      const results = await Promise.all(updates);
      const err = results.find((r) => r.error)?.error;
      if (err) throw err;
      toast.success('Plant rated capacities saved — OEE & Performance recalculated live!');
      setShowTargetsModal(false);
      await fetchData();
    } catch (err: any) {
      toast.error(err?.message || 'Could not save plant capacities.');
    } finally {
      setSavingTargets(false);
    }
  };

  const months = Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: format(new Date(2024, i, 1), 'MMMM') }));
  const years = Array.from({ length: 5 }, (_, i) => today.getFullYear() - 2 + i);
  const overallTone = oeeTone(totals.oee);

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1600px] mx-auto">
      {/* Glossy Ocean-Teal Executive Hero Banner */}
      <section className="relative overflow-hidden rounded-3xl border border-teal-400/20 bg-gradient-to-br from-[#061423] via-[#0b2339] to-[#083b46] text-white shadow-xl">
        <div className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full bg-teal-400/15 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -left-24 h-64 w-64 rounded-full bg-emerald-400/10 blur-3xl" />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/40 to-transparent" />

        <div className="relative space-y-5 px-5 py-5 lg:px-7 lg:py-6">
          {/* Top Title & Controls Row */}
          <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-400/35 bg-teal-500/15 px-2.5 py-0.5 text-[10.5px] font-extrabold uppercase tracking-widest text-teal-200">
                  <Gauge className="h-3 w-3" /> Plant OEE & Analytics
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[10.5px] font-bold text-emerald-200">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Live Telemetry {lastUpdated ? `· ${format(lastUpdated, 'HH:mm:ss')}` : ''}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold ${
                    totals.anyRatedConfigured
                      ? 'border-cyan-400/30 bg-cyan-500/15 text-cyan-200'
                      : 'border-amber-400/35 bg-amber-500/15 text-amber-200'
                  }`}
                >
                  <Sparkles className="h-3 w-3" />
                  {totals.anyRatedConfigured ? 'ISO Rated Speed Active' : 'Live Benchmark Mode'}
                </span>
              </div>
              <h1 className="text-2xl sm:text-[26px] font-black tracking-tight text-white">
                Production Efficiency & OEE Command Centre
              </h1>
              <p className="text-xs sm:text-[13px] text-slate-200/85">
                Real-time Availability, Performance, Quality, throughput (MT/hr), multi-plant comparison, and downtime analytics.
              </p>
            </div>

            {/* Right Controls */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs font-bold text-white backdrop-blur-md">
                <Calendar className="h-3.5 w-3.5 text-cyan-300" />
                <select
                  value={month}
                  onChange={(e) => setMonth(Number(e.target.value))}
                  className="bg-transparent text-white outline-none cursor-pointer [&>option]:text-slate-900"
                  aria-label="Month"
                >
                  {months.map((m) => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
                <span className="text-white/30">/</span>
                <select
                  value={year}
                  onChange={(e) => setYear(Number(e.target.value))}
                  className="bg-transparent text-white outline-none cursor-pointer [&>option]:text-slate-900"
                  aria-label="Year"
                >
                  {years.map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>

              {canConfigure && (
                <button
                  type="button"
                  onClick={openTargetsModal}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-300/35 bg-cyan-400/15 px-3.5 py-2 text-xs font-bold text-cyan-100 backdrop-blur-md transition hover:bg-cyan-400/25"
                >
                  <Sliders className="h-3.5 w-3.5" /> Plant Targets (MT/hr)
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  if (downtimeOrderOptions.length > 0 && !dtOrderId) {
                    setDtOrderId(downtimeOrderOptions[0].value);
                  }
                  setShowDowntimeModal(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#f39200] to-[#ea580c] px-4 py-2 text-xs font-extrabold text-white shadow-lg shadow-amber-950/35 transition hover:from-[#fb923c] hover:to-[#f39200]"
              >
                <Plus className="h-3.5 w-3.5" /> Log Downtime
              </button>

              <button
                type="button"
                onClick={() => void fetchData()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs font-bold text-white backdrop-blur-md transition hover:bg-white/20"
                title="Refresh live telemetry"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* 6 Frosted-Glass Hero KPI Cards */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5">
            <div className="rounded-2xl border border-emerald-400/30 bg-emerald-500/[0.12] p-3.5 backdrop-blur-md">
              <div className="flex items-center justify-between">
                <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-200">Overall OEE</p>
                <span className="rounded-full bg-white/15 px-1.5 py-0.5 text-[9.5px] font-extrabold text-white">
                  {overallTone.label}
                </span>
              </div>
              <p className="mt-1 font-mono text-2xl font-black text-emerald-300">{totals.oee.toFixed(1)}%</p>
              <p className="mt-0.5 text-[10.5px] text-emerald-100/80">World-class target: 85%</p>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/85">Completed Output</p>
              <p className="mt-1 font-mono text-2xl font-black text-white">
                {totals.actualT.toFixed(1)} <span className="text-sm font-bold text-cyan-300">t</span>
              </p>
              <p className="mt-0.5 text-[10.5px] text-slate-300/85">
                {totals.batches} batches · {totals.avgBatchT.toFixed(1)} t avg
              </p>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/85">Plan Attainment</p>
              <p className="mt-1 font-mono text-2xl font-black text-cyan-300">{totals.attainment.toFixed(1)}%</p>
              <p className="mt-0.5 text-[10.5px] text-slate-300/85">
                Planned: {totals.planT.toFixed(1)} t
              </p>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/85">Avg Throughput</p>
              <p className="mt-1 font-mono text-2xl font-black text-white">
                {totals.avgThroughput.toFixed(2)} <span className="text-xs font-bold text-teal-300">t/hr</span>
              </p>
              <p className="mt-0.5 text-[10.5px] text-slate-300/85">
                {totals.opHours.toFixed(1)} clean run hrs
              </p>
            </div>

            <div className="rounded-2xl border border-amber-400/25 bg-amber-500/[0.10] p-3.5 backdrop-blur-md">
              <p className="text-[10px] font-bold uppercase tracking-wider text-amber-200">Active Pipeline</p>
              <p className="mt-1 font-mono text-2xl font-black text-amber-300">
                {totals.pipelineT.toFixed(1)} <span className="text-sm font-bold">t</span>
              </p>
              <p className="mt-0.5 text-[10.5px] text-amber-100/85">
                {filteredPipelineOrders.length} active · {totals.pendingFinanceCount} Finance review
              </p>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/85">Logged Downtime</p>
              <p className="mt-1 font-mono text-2xl font-black text-white">
                {totals.downtime.toFixed(1)} <span className="text-sm font-bold text-amber-300">hrs</span>
              </p>
              <p className="mt-0.5 text-[10.5px] text-slate-300/85">
                {filteredDowntimeLogs.length} incident{filteredDowntimeLogs.length === 1 ? '' : 's'} · {totals.availability.toFixed(1)}% avail
              </p>
            </div>
          </div>

          {/* Integrated Frosted-Glass View Tabs & Plant Filter Bar */}
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-white/12 bg-slate-950/35 p-1.5 backdrop-blur-md">
              {([
                ['overview', 'Executive OEE & Trends', Activity],
                ['plants', 'Plants & Lines', Factory],
                ['products', `Product OEE Matrix (${productRows.length})`, Layers],
                ['floor', `Live Floor & Downtime (${filteredPipelineOrders.length + filteredDowntimeLogs.length})`, Zap],
              ] as const).map(([key, label, Icon]) => {
                const active = activeTab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setActiveTab(key)}
                    className={`inline-flex shrink-0 items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-extrabold transition-all ${
                      active
                        ? 'bg-white text-[#061423] shadow-md'
                        : 'text-slate-200/90 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {/* Plant Quick Filter Pills */}
            <div className="flex flex-wrap items-center gap-1.5">
              {['all', ...machines.map((m) => m.name)].map((plantName) => {
                const active = selectedPlant === plantName;
                return (
                  <button
                    key={plantName}
                    type="button"
                    onClick={() => setSelectedPlant(plantName)}
                    className={`rounded-xl px-3 py-1.5 text-[11px] font-bold transition ${
                      active
                        ? 'bg-teal-400 text-[#061423] shadow-sm'
                        : 'border border-white/15 bg-white/10 text-slate-200 hover:bg-white/20'
                    }`}
                  >
                    {plantName === 'all' ? 'All Plants' : plantName}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Smart Data Quality & Speed Calibration Strip */}
      {(anomalousOrders.length > 0 || !totals.anyRatedConfigured) && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between rounded-2xl border border-amber-200/90 bg-amber-50/90 px-4 py-3 text-xs text-amber-950">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
            <div className="space-y-0.5">
              {anomalousOrders.length > 0 && (
                <p className="font-semibold">
                  Run-hour outlier detected: <span className="font-mono font-bold">{anomalousOrders.map((o) => `${o.batch_number} (${o.actual_hours}h)`).join(', ')}</span> — normalized so throughput &amp; OEE remain accurate.
                </p>
              )}
              {!totals.anyRatedConfigured && (
                <p className="text-amber-800">
                  Using live P75 plant throughput benchmarks until official Plant Rated Speeds (MT/hr) are saved in{' '}
                  <button type="button" onClick={openTargetsModal} className="font-bold underline hover:text-amber-950">
                    Plant Targets
                  </button>.
                </p>
              )}
            </div>
          </div>
          {anomalousOrders.length > 0 && (
            <button
              type="button"
              onClick={() => setExcludeAnomalousHours((v) => !v)}
              className="shrink-0 rounded-xl border border-amber-300 bg-white px-3 py-1.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
            >
              {excludeAnomalousHours ? 'Outliers Normalized (Click for Raw)' : 'Showing Raw Hours (Click to Normalize)'}
            </button>
          )}
        </div>
      )}

      {/* TAB 1: EXECUTIVE OEE & TRENDS */}
      {activeTab === 'overview' && (
        <div className="space-y-5">
          {/* OEE 3 Pillars + Composite Bar */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[
              {
                title: 'Availability',
                value: totals.availability,
                target: 90,
                color: 'from-emerald-500 to-teal-500',
                badgeColor: 'text-emerald-700 bg-emerald-50 border-emerald-200',
                formula: `${totals.opHours.toFixed(1)} run hrs ÷ (${totals.opHours.toFixed(1)} + ${totals.downtime.toFixed(1)} downtime hrs)`,
                icon: Clock,
              },
              {
                title: 'Performance',
                value: totals.performance,
                target: 95,
                color: 'from-cyan-500 to-blue-500',
                badgeColor: 'text-cyan-700 bg-cyan-50 border-cyan-200',
                formula: totals.anyRatedConfigured
                  ? `Actual ${totals.avgThroughput.toFixed(2)} t/hr vs. configured Plant Rated Speed`
                  : `Actual ${totals.avgThroughput.toFixed(2)} t/hr vs. live P75 Plant Benchmark`,
                icon: TrendingUp,
              },
              {
                title: 'Quality',
                value: totals.quality,
                target: 99,
                color: 'from-teal-500 to-emerald-600',
                badgeColor: 'text-teal-700 bg-teal-50 border-teal-200',
                formula: `${totals.acceptedT.toFixed(2)} t accepted ÷ ${totals.actualT.toFixed(2)} t produced (${totals.rejectedKg.toLocaleString()} kg waste/rej)`,
                icon: Award,
              },
            ].map((pillar) => {
              const Icon = pillar.icon;
              return (
                <div key={pillar.title} className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
                        <Icon className="h-4 w-4" />
                      </span>
                      <p className="text-xs font-extrabold uppercase tracking-wider text-slate-600">{pillar.title}</p>
                    </div>
                    <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-bold ${pillar.badgeColor}`}>
                      Target {pillar.target}%
                    </span>
                  </div>
                  <div className="mt-3 flex items-baseline justify-between">
                    <p className="font-mono text-3xl font-black text-slate-900">{pillar.value.toFixed(1)}%</p>
                    <p className="text-[11px] font-bold text-slate-400">
                      {pillar.value >= pillar.target ? 'On Target' : `${(pillar.target - pillar.value).toFixed(1)}% to target`}
                    </p>
                  </div>
                  <div className="relative mt-3 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className={`h-full rounded-full bg-gradient-to-r ${pillar.color} transition-all duration-500`}
                      style={{ width: `${Math.min(100, Math.max(0, pillar.value))}%` }}
                    />
                  </div>
                  <p className="mt-2.5 text-[11px] text-slate-500">{pillar.formula}</p>
                </div>
              );
            })}
          </div>

          {/* Main Charts Row: Daily Output & Throughput + Top Products */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {/* Daily Output & Throughput Trend */}
            <div className="xl:col-span-7 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">Daily Output (MT) &amp; Throughput Rate (MT/hr)</h3>
                  <p className="text-xs text-slate-500">Completed production tonnage vs. average hourly milling speed</p>
                </div>
                <div className="flex items-center gap-3 text-[11px] font-bold">
                  <span className="inline-flex items-center gap-1.5 text-teal-700">
                    <span className="h-2.5 w-2.5 rounded-sm bg-teal-600" /> Output (t)
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-amber-600">
                    <span className="h-2 w-2 rounded-full bg-amber-500" /> Speed (t/hr)
                  </span>
                </div>
              </div>

              {dailyTrendData.every((d) => d.tonnage === 0) ? (
                <div className="flex h-72 items-center justify-center text-xs text-slate-400">
                  No completed production orders recorded for {months[month - 1]?.label} {year}.
                </div>
              ) : (
                <div className="h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={dailyTrendData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="date" tick={{ fontSize: 10.5, fill: '#64748b' }} axisLine={false} tickLine={false} />
                      <YAxis yAxisId="left" tick={{ fontSize: 10.5, fill: '#64748b' }} axisLine={false} tickLine={false} unit="t" />
                      <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 10.5, fill: '#d97706' }} axisLine={false} tickLine={false} unit=" t/h" />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#061423',
                          border: '1px solid rgba(45,212,191,0.3)',
                          borderRadius: '12px',
                          color: '#fff',
                          fontSize: '12px',
                        }}
                        formatter={(value: any, name: any) => [
                          name === 'tonnage' ? `${Number(value).toFixed(2)} t` : `${Number(value).toFixed(2)} t/hr`,
                          name === 'tonnage' ? 'Output Tonnage' : 'Avg Throughput',
                        ]}
                      />
                      <Bar yAxisId="left" dataKey="tonnage" fill="#0d9488" radius={[6, 6, 0, 0]} maxBarSize={28} />
                      <Line yAxisId="right" type="monotone" dataKey="throughput" stroke="#f59e0b" strokeWidth={2.5} dot={{ r: 3, fill: '#f59e0b' }} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Top Products Output & OEE */}
            <div className="xl:col-span-5 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm">
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">Top Products by Output &amp; OEE</h3>
                  <p className="text-xs text-slate-500">Color-coded by OEE performance band</p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('products')}
                  className="text-xs font-bold text-teal-700 hover:underline"
                >
                  View all {productRows.length} →
                </button>
              </div>
              {topProductsChart.length === 0 ? (
                <div className="flex h-72 items-center justify-center text-xs text-slate-400">
                  No product output yet this month.
                </div>
              ) : (
                <div className="h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={topProductsChart} layout="vertical" margin={{ top: 4, right: 20, left: 6, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                      <XAxis type="number" tick={{ fontSize: 10.5, fill: '#64748b' }} axisLine={false} tickLine={false} unit="t" />
                      <YAxis dataKey="code" type="category" width={76} tick={{ fontSize: 11, fontWeight: 700, fill: '#0f172a' }} axisLine={false} tickLine={false} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#061423',
                          border: '1px solid rgba(45,212,191,0.3)',
                          borderRadius: '12px',
                          color: '#fff',
                          fontSize: '12px',
                        }}
                        formatter={(value: any, _name: any, item: any) => [
                          `${Number(value).toFixed(2)} t · OEE ${item?.payload?.oee}% · ${item?.payload?.throughput} t/hr`,
                          item?.payload?.name || 'Product',
                        ]}
                      />
                      <Bar dataKey="tonnage" radius={[0, 6, 6, 0]} maxBarSize={22}>
                        {topProductsChart.map((entry, idx) => (
                          <Cell key={idx} fill={oeeTone(entry.oee).bar} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>

          {/* Bottom Row: Downtime Pareto + Multi-Plant Snapshot */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {/* Downtime Pareto */}
            <div className="xl:col-span-5 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-500" />
                  <h3 className="text-sm font-extrabold text-slate-900">Downtime Breakdown by Category</h3>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (downtimeOrderOptions.length > 0 && !dtOrderId) setDtOrderId(downtimeOrderOptions[0].value);
                    setShowDowntimeModal(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800 hover:bg-amber-100"
                >
                  <Plus className="h-3 w-3" /> Log
                </button>
              </div>
              {downtimeByCategory.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 py-10 text-center px-4">
                  <CheckCircle2 className="h-8 w-8 text-emerald-500 mb-2" />
                  <p className="text-xs font-bold text-slate-700">Zero unplanned downtime logged this month</p>
                  <p className="mt-1 text-[11px] text-slate-500 max-w-xs">
                    Click <strong className="text-slate-700">+ Log Downtime</strong> whenever a mechanical, electrical, ZESA, or changeover stop occurs to track live Availability.
                  </p>
                </div>
              ) : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={downtimeByCategory} layout="vertical" margin={{ left: 10, right: 20, top: 4, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                      <XAxis type="number" tick={{ fontSize: 10.5, fill: '#64748b' }} unit="h" />
                      <YAxis dataKey="category" type="category" width={120} tick={{ fontSize: 10.5, fill: '#334155' }} />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#061423', borderRadius: '10px', color: '#fff', fontSize: '12px', border: 'none' }}
                        formatter={(val: any) => [`${Number(val).toFixed(2)} hrs`, 'Downtime']}
                      />
                      <Bar dataKey="hours" fill="#f59e0b" radius={[0, 6, 6, 0]} maxBarSize={22} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Multi-Plant Live Scorecards */}
            <div className="xl:col-span-7 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm">
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">Plant &amp; Milling Line Performance</h3>
                  <p className="text-xs text-slate-500">Live breakdown across all active Hyperfeeds manufacturing lines</p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('plants')}
                  className="text-xs font-bold text-teal-700 hover:underline"
                >
                  Compare Plants →
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {plantSummaries.map((p) => {
                  const tone = oeeTone(p.oee_pct);
                  return (
                    <div
                      key={p.id}
                      onClick={() => setSelectedPlant(selectedPlant === p.name ? 'all' : p.name)}
                      className={`cursor-pointer rounded-2xl border p-4 transition ${
                        selectedPlant === p.name
                          ? 'border-teal-500 bg-teal-50/40 ring-1 ring-teal-400'
                          : 'border-slate-200 bg-slate-50/50 hover:border-teal-300 hover:bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${p.completed_batches > 0 || p.active_batches > 0 ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                          <p className="truncate text-sm font-extrabold text-slate-900">{p.name}</p>
                        </div>
                        <span className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[11px] font-extrabold ${p.completed_batches > 0 ? tone.bg : 'bg-slate-100 border-slate-200 text-slate-500'}`}>
                          {p.completed_batches > 0 ? `${p.oee_pct.toFixed(1)}% OEE` : 'Idle'}
                        </span>
                      </div>

                      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                        <div className="rounded-xl bg-white border border-slate-200/80 py-2 px-1">
                          <p className="text-[10px] font-bold uppercase text-slate-400">Output</p>
                          <p className="font-mono text-sm font-black text-slate-900">{p.actual_t.toFixed(1)}t</p>
                        </div>
                        <div className="rounded-xl bg-white border border-slate-200/80 py-2 px-1">
                          <p className="text-[10px] font-bold uppercase text-slate-400">Speed</p>
                          <p className="font-mono text-sm font-black text-teal-700">{p.throughput_mthr.toFixed(2)}</p>
                        </div>
                        <div className="rounded-xl bg-white border border-slate-200/80 py-2 px-1">
                          <p className="text-[10px] font-bold uppercase text-slate-400">Batches</p>
                          <p className="font-mono text-sm font-black text-slate-900">
                            {p.completed_batches}
                            {p.active_batches > 0 && <span className="text-[10px] text-amber-600"> +{p.active_batches}</span>}
                          </p>
                        </div>
                      </div>

                      <div className="mt-2.5 flex items-center justify-between text-[10.5px] text-slate-500">
                        <span>Target: {p.effective_target_mthr.toFixed(2)} t/hr ({p.speed_source === 'plant' ? 'Rated' : 'Bench'})</span>
                        <span>DT: {p.downtime_hours.toFixed(1)}h</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PLANTS & LINES COMPARISON */}
      {activeTab === 'plants' && (
        <div className="space-y-5">
          <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">Plant-by-Plant OEE &amp; Output Comparison</h3>
                <p className="text-xs text-slate-500">Comparing Availability, Performance, Quality, and OEE across all manufacturing plants</p>
              </div>
              {canConfigure && (
                <button
                  type="button"
                  onClick={openTargetsModal}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-bold text-teal-800 hover:bg-teal-100"
                >
                  <Sliders className="h-3.5 w-3.5" /> Configure Plant Rated Speeds
                </button>
              )}
            </div>
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={plantSummaries} margin={{ top: 10, right: 20, left: -10, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fontWeight: 700, fill: '#0f172a' }} />
                  <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip contentStyle={{ backgroundColor: '#061423', borderRadius: '12px', border: 'none', color: '#fff', fontSize: '12px' }} />
                  <ReferenceLine y={85} stroke="#10b981" strokeDasharray="4 4" label={{ value: 'World-Class 85%', position: 'right', fill: '#059669', fontSize: 10 }} />
                  <Bar dataKey="availability_pct" name="Availability %" fill="#0d9488" radius={[4, 4, 0, 0]} maxBarSize={28} />
                  <Bar dataKey="performance_pct" name="Performance %" fill="#0284c7" radius={[4, 4, 0, 0]} maxBarSize={28} />
                  <Bar dataKey="quality_pct" name="Quality %" fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={28} />
                  <Bar dataKey="oee_pct" name="Overall OEE %" fill="#f59e0b" radius={[4, 4, 0, 0]} maxBarSize={28} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-slate-200 bg-slate-50">
                  <tr>
                    {['Plant / Line', 'Rated Target', 'Completed', 'Active', 'Output (t)', 'Run Hours', 'Throughput', 'Availability', 'Performance', 'Quality', 'OEE'].map((h) => (
                      <th key={h} className={`px-4 py-3 text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500 ${['Plant / Line', 'Rated Target'].includes(h) ? 'text-left' : 'text-right'}`}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {plantSummaries.map((p) => {
                    const tone = oeeTone(p.oee_pct);
                    return (
                      <tr key={p.id} className="hover:bg-teal-50/30">
                        <td className="px-4 py-3.5 font-extrabold text-slate-900">
                          {p.name} <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500">{p.code}</span>
                        </td>
                        <td className="px-4 py-3.5 text-xs font-semibold text-slate-600">
                          {p.effective_target_mthr.toFixed(2)} t/hr{' '}
                          <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${p.speed_source === 'plant' ? 'bg-teal-50 text-teal-700' : 'bg-amber-50 text-amber-700'}`}>
                            {p.speed_source === 'plant' ? 'Rated' : 'Benchmark'}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono font-bold text-slate-800">{p.completed_batches}</td>
                        <td className="px-4 py-3.5 text-right font-mono font-bold text-amber-600">{p.active_batches}</td>
                        <td className="px-4 py-3.5 text-right font-mono font-extrabold text-slate-900">{p.actual_t.toFixed(2)}</td>
                        <td className="px-4 py-3.5 text-right font-mono text-slate-600">{p.operating_hours.toFixed(1)}h</td>
                        <td className="px-4 py-3.5 text-right font-mono font-bold text-teal-700">{p.throughput_mthr.toFixed(2)} t/h</td>
                        <td className="px-4 py-3.5 text-right font-mono text-slate-700">{p.availability_pct.toFixed(1)}%</td>
                        <td className="px-4 py-3.5 text-right font-mono text-slate-700">{p.performance_pct.toFixed(1)}%</td>
                        <td className="px-4 py-3.5 text-right font-mono text-slate-700">{p.quality_pct.toFixed(1)}%</td>
                        <td className="px-4 py-3.5 text-right">
                          <span className={`inline-flex rounded-full border px-2.5 py-0.5 font-mono text-xs font-extrabold ${p.completed_batches > 0 ? tone.bg : 'bg-slate-100 border-slate-200 text-slate-400'}`}>
                            {p.completed_batches > 0 ? `${p.oee_pct.toFixed(1)}%` : '—'}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: PRODUCT OEE MATRIX */}
      {activeTab === 'products' && (
        <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
          <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-base font-extrabold text-slate-900">Product-Level OEE &amp; Throughput Matrix</h3>
              <p className="text-xs text-slate-500">Click column headers to sort by tonnage, throughput speed, performance, or OEE</p>
            </div>
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                placeholder="Search SKU, product or plant..."
                className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-xs font-medium outline-none focus:border-teal-600 focus:bg-white"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/90">
                <tr>
                  <th className="px-4 py-3 text-left text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">Product &amp; SKU</th>
                  <th className="px-3 py-3 text-left text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">Plant</th>
                  <th className="px-3 py-3 text-right text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">Batches</th>
                  <th className="px-3 py-3 text-right text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">
                    <button type="button" onClick={() => toggleSort('actual_kg')} className="inline-flex items-center gap-1 hover:text-slate-900">
                      Output (t) <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-3 py-3 text-right text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">
                    <button type="button" onClick={() => toggleSort('actual_throughput_mthr')} className="inline-flex items-center gap-1 hover:text-slate-900">
                      Speed (t/hr) <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-3 py-3 text-right text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">Availability</th>
                  <th className="px-3 py-3 text-right text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">
                    <button type="button" onClick={() => toggleSort('performance_pct')} className="inline-flex items-center gap-1 hover:text-slate-900">
                      Performance <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-3 py-3 text-right text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">Quality</th>
                  <th className="px-3 py-3 text-right text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">
                    <button type="button" onClick={() => toggleSort('oee_pct')} className="inline-flex items-center gap-1 hover:text-slate-900">
                      OEE <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-4 py-3 text-right text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">
                    <button type="button" onClick={() => toggleSort('downtime_hours')} className="inline-flex items-center gap-1 hover:text-slate-900">
                      Downtime <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr><td colSpan={10} className="py-12 text-center text-xs text-slate-400">Loading live production metrics...</td></tr>
                ) : displayedProducts.length === 0 ? (
                  <tr><td colSpan={10} className="py-12 text-center text-xs text-slate-400">No completed production orders match this filter.</td></tr>
                ) : (
                  displayedProducts.map((r) => {
                    const tone = oeeTone(r.oee_pct);
                    return (
                      <tr key={r.formulation_id} className="hover:bg-teal-50/35 transition-colors">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            {r.sage_code && (
                              <span className="rounded-md bg-[#061423] px-2 py-0.5 font-mono text-[10.5px] font-bold text-white">
                                {r.sage_code}
                              </span>
                            )}
                            <span className="font-bold text-slate-900 text-xs sm:text-sm">{r.formulation_name}</span>
                            {r.outlier_batches > 0 && (
                              <span title="Contains normalized run-hour outlier" className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                                Normalized
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-xs font-semibold text-slate-600">{r.plant}</td>
                        <td className="px-3 py-3 text-right font-mono text-xs font-bold text-slate-700">{r.batches}</td>
                        <td className="px-3 py-3 text-right font-mono text-xs font-extrabold text-slate-900">{(r.actual_kg / 1000).toFixed(2)}</td>
                        <td className="px-3 py-3 text-right font-mono text-xs font-bold text-teal-700">
                          {r.actual_throughput_mthr.toFixed(2)}
                          <span className="block text-[10px] font-normal text-slate-400">tgt {r.target_speed_mthr.toFixed(1)}</span>
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-xs text-slate-700">{r.availability_pct.toFixed(1)}%</td>
                        <td className="px-3 py-3 text-right font-mono text-xs text-slate-700">{r.performance_pct.toFixed(1)}%</td>
                        <td className="px-3 py-3 text-right font-mono text-xs text-slate-700">{r.quality_pct.toFixed(1)}%</td>
                        <td className="px-3 py-3 text-right">
                          <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-xs font-extrabold ${tone.bg}`}>
                            {r.oee_pct.toFixed(1)}%
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs font-semibold text-slate-600">
                          {r.downtime_hours > 0 ? <span className="text-amber-700 font-bold">{r.downtime_hours.toFixed(1)}h</span> : '0.0h'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: LIVE FLOOR PIPELINE & DOWNTIME LOG */}
      {activeTab === 'floor' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Active Floor & Finance Queue */}
          <div className="xl:col-span-7 overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">Active Production Pipeline</h3>
                <p className="text-xs text-slate-500">Live batches running, issued, scheduled, or awaiting Finance completion</p>
              </div>
              <span className="rounded-full bg-amber-50 border border-amber-200 px-2.5 py-1 font-mono text-xs font-extrabold text-amber-800">
                {totals.pipelineT.toFixed(2)} t · {filteredPipelineOrders.length} orders
              </span>
            </div>
            <div className="divide-y divide-slate-100">
              {filteredPipelineOrders.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-400">No active or pending batches on the floor.</p>
              ) : (
                filteredPipelineOrders.map((o) => {
                  const statusTone: Record<string, string> = {
                    in_progress: 'bg-emerald-50 text-emerald-700 border-emerald-200',
                    materials_issued: 'bg-cyan-50 text-cyan-700 border-cyan-200',
                    pending_finance: 'bg-amber-50 text-amber-800 border-amber-200',
                    pending: 'bg-slate-100 text-slate-700 border-slate-200',
                  };
                  return (
                    <div key={o.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 hover:bg-slate-50/70">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-extrabold text-[#061423]">{o.batch_number}</span>
                          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-extrabold uppercase ${statusTone[o.status] || statusTone.pending}`}>
                            {o.status.replace(/_/g, ' ')}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-xs font-bold text-slate-800">
                          {o.formulations?.sage_code ? `${o.formulations.sage_code} — ` : ''}{o.formulations?.name || 'Batch'}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          {o.machines?.name || 'Plant'} · Created {format(new Date(o.created_at), 'dd MMM, HH:mm')}
                        </p>
                      </div>
                      <div className="text-right font-mono">
                        <p className="text-sm font-black text-slate-900">{(Number(o.actual_qty || o.planned_qty || 0) / 1000).toFixed(2)} t</p>
                        <p className="text-[10.5px] text-slate-400">{Number(o.actual_hours || 0).toFixed(1)} hrs logged</p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Downtime Incident Log */}
          <div className="xl:col-span-5 overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">Logged Downtime Events</h3>
                <p className="text-xs text-slate-500">Feeds live Availability &amp; OEE calculations immediately</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (downtimeOrderOptions.length > 0 && !dtOrderId) setDtOrderId(downtimeOrderOptions[0].value);
                  setShowDowntimeModal(true);
                }}
                className="inline-flex items-center gap-1 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-extrabold text-white hover:bg-amber-600"
              >
                <Plus className="h-3.5 w-3.5" /> Log Event
              </button>
            </div>
            <div className="divide-y divide-slate-100">
              {filteredDowntimeLogs.length === 0 ? (
                <div className="py-12 px-5 text-center">
                  <CheckCircle2 className="mx-auto h-7 w-7 text-emerald-500 mb-2" />
                  <p className="text-xs font-bold text-slate-700">No downtime events logged</p>
                  <p className="mt-1 text-[11px] text-slate-400">Record stoppages to unlock real Availability tracking.</p>
                </div>
              ) : (
                filteredDowntimeLogs.map((d) => (
                  <div key={d.id} className="flex items-start justify-between gap-3 px-5 py-3.5 hover:bg-slate-50/70">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10.5px] font-extrabold text-amber-800">
                          {d.category}
                        </span>
                        <span className="font-mono text-[11px] font-bold text-slate-700">{d.batch_number}</span>
                      </div>
                      <p className="mt-1 text-xs font-semibold text-slate-800">{d.product_name} · {d.plant_name}</p>
                      {d.reason && <p className="mt-0.5 text-[11px] text-slate-500">{d.reason}</p>}
                      <p className="mt-0.5 text-[10px] text-slate-400">{format(new Date(d.created_at), 'dd MMM yyyy, HH:mm')}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-sm font-black text-amber-700">{d.downtime_hours.toFixed(2)}h</span>
                      {canConfigure && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteDowntime(d.id)}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          title="Delete downtime record"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 1: LOG PRODUCTION DOWNTIME */}
      <Dialog open={showDowntimeModal} onOpenChange={setShowDowntimeModal}>
        <DialogContent className="w-[94vw] max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white p-0 shadow-2xl">
          <div className="flex items-center justify-between border-b border-teal-400/25 bg-gradient-to-r from-[#061423] via-[#0b2339] to-[#083b46] px-5 py-4 text-white">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-400/35 bg-amber-500/20 text-amber-300">
                <AlertTriangle className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-base font-extrabold">Log Plant Downtime</h2>
                <p className="text-[11px] text-slate-300">Updates Availability, Pareto &amp; OEE immediately</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowDowntimeModal(false)}
              className="rounded-lg bg-white/10 p-1.5 text-slate-200 hover:bg-white/20"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <form onSubmit={handleSaveDowntime} className="space-y-4 p-5">
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-600">Production Batch *</label>
              <SearchableSelect
                value={dtOrderId}
                onChange={setDtOrderId}
                options={downtimeOrderOptions}
                title="Select Production Batch"
                placeholder="Search batch number, product or plant..."
                searchPlaceholder="Type batch # (e.g. MFP011148) or product..."
                emptyMessage="No production batches found for this month."
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-600">Downtime Category *</label>
                <SearchableSelect
                  value={dtCategory}
                  onChange={setDtCategory}
                  options={DOWNTIME_CATEGORIES.map((c) => ({ value: c, label: c }))}
                  title="Select Downtime Category"
                  placeholder="Select category..."
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-600">Duration (Hours) *</label>
                <input
                  type="number"
                  step="any"
                  min="0.05"
                  max="24"
                  value={dtHours}
                  onChange={(e) => setDtHours(e.target.value)}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm font-bold text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20"
                  placeholder="e.g. 0.5"
                  required
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-600">Root Cause / Notes</label>
              <textarea
                rows={3}
                value={dtReason}
                onChange={(e) => setDtReason(e.target.value)}
                placeholder="Describe what caused the stop and corrective action taken..."
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20"
              />
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setShowDowntimeModal(false)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingDt}
                className="rounded-xl bg-gradient-to-r from-[#f39200] to-[#ea580c] px-5 py-2 text-xs font-extrabold text-white shadow hover:opacity-95 disabled:opacity-50"
              >
                {savingDt ? 'Saving...' : 'Save Downtime'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* MODAL 2: CONFIGURE PLANT RATED SPEEDS (MT/HR) */}
      <Dialog open={showTargetsModal} onOpenChange={setShowTargetsModal}>
        <DialogContent className="w-[94vw] max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white p-0 shadow-2xl">
          <div className="flex items-center justify-between border-b border-teal-400/25 bg-gradient-to-r from-[#061423] via-[#0b2339] to-[#083b46] px-5 py-4 text-white">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-teal-400/35 bg-teal-500/20 text-teal-200">
                <Sliders className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-base font-extrabold">Plant Rated Speeds (MT / hr)</h2>
                <p className="text-[11px] text-slate-300">Sets official ISO OEE Performance denominator per plant</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowTargetsModal(false)}
              className="rounded-lg bg-white/10 p-1.5 text-slate-200 hover:bg-white/20"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-3 p-5">
            <p className="text-xs text-slate-500">
              Enter each plant&apos;s design output speed in <strong>Metric Tonnes per Hour (MT/hr)</strong>. Leave blank or 0 to continue using live P75 throughput benchmarks.
            </p>
            <div className="space-y-2.5">
              {machines.map((m) => (
                <div key={m.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                  <div>
                    <p className="text-sm font-extrabold text-slate-900">{m.name}</p>
                    <p className="font-mono text-[11px] text-slate-500">
                      Code: {m.code} · Live P75: {(plantBenchmarks.byPlant[m.name] || plantBenchmarks.globalBenchmark).toFixed(2)} t/hr
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={targetDrafts[m.id] ?? ''}
                      onChange={(e) => setTargetDrafts((prev) => ({ ...prev, [m.id]: e.target.value }))}
                      placeholder="MT/hr"
                      className="h-9 w-28 rounded-lg border border-slate-300 bg-white px-2.5 text-right font-mono text-sm font-bold text-slate-900 outline-none focus:border-teal-600"
                    />
                    <span className="text-xs font-bold text-slate-500">t/hr</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setShowTargetsModal(false)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSaveTargets()}
                disabled={savingTargets}
                className="rounded-xl bg-teal-700 px-5 py-2 text-xs font-extrabold text-white shadow hover:bg-teal-800 disabled:opacity-50"
              >
                {savingTargets ? 'Saving...' : 'Save Plant Speeds'}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
