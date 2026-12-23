import { useMemo, useState } from 'react';
import { format, startOfMonth, subMonths } from 'date-fns';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  DollarSign,
  Download,
  Fuel,
  Gauge,
  MapPin,
  TrendingUp,
  Truck,
  Wrench,
} from 'lucide-react';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  FleetAllocation,
  FleetBreakdown,
  FleetMaintenanceRecord,
  FleetVehicle,
} from '../../types/database';
import type { FuelLogEntry, LiveDispatchSummary, LiveWeighbridgeSummary } from './HyperfeedsFleetIntelligence';

interface Props {
  vehicles: FleetVehicle[];
  allocations: FleetAllocation[];
  maintenanceRecords: FleetMaintenanceRecord[];
  breakdowns: FleetBreakdown[];
  liveDispatches: LiveDispatchSummary[];
  liveWeighbridgeTickets: LiveWeighbridgeSummary[];
  fuelLogs: FuelLogEntry[];
  onExportExcel: () => void;
  onSelectVehicle: (vehicleId: string) => void;
}

export default function FleetAnalyticsPanel({
  vehicles,
  allocations,
  maintenanceRecords,
  breakdowns,
  liveDispatches,
  liveWeighbridgeTickets,
  fuelLogs,
  onExportExcel,
  onSelectVehicle,
}: Props) {
  const [rangeMonths, setRangeMonths] = useState<6 | 12>(6);

  /* ── 1. Executive Summary KPIs ── */
  const kpis = useMemo(() => {
    const ownedAllocTonnes = allocations.reduce((s, a) => s + Number(a.planned_tonnage || 0), 0);
    const ownedDispTonnes =
      liveDispatches
        .filter((d) => !d.is_hired_truck)
        .reduce((s, d) => s + Number(d.total_weight || 0), 0) / 1000;
    const hiredDispTonnes =
      liveDispatches
        .filter((d) => d.is_hired_truck)
        .reduce((s, d) => s + Number(d.total_weight || 0), 0) / 1000;
    const inboundFleetTonnes =
      liveWeighbridgeTickets
        .filter((w) => w.is_hyperfeeds_fleet)
        .reduce((s, w) => s + Number(w.nett_mass || 0), 0) / 1000;

    const totalTonnes = ownedAllocTonnes + ownedDispTonnes + hiredDispTonnes + inboundFleetTonnes;

    const fuelLogUsd = fuelLogs.reduce((s, f) => s + Number(f.total_cost_usd || 0), 0);
    const allocFuelUsd = allocations.reduce((s, a) => s + Number(a.fuel_cost_usd || 0), 0);
    const totalFuelUsd = fuelLogUsd > 0 ? fuelLogUsd : allocFuelUsd;

    const totalFuelLitres =
      fuelLogs.reduce((s, f) => s + Number(f.litres_issued || 0), 0) ||
      allocations.reduce((s, a) => s + Number(a.fuel_issued_liters || 0), 0);

    const totalMaintUsd = maintenanceRecords.reduce((s, m) => s + Number(m.cost_usd || 0), 0);
    const totalBreakdownUsd = breakdowns.reduce((s, b) => s + Number(b.repair_cost_usd || 0), 0);
    const totalDowntimeHours = breakdowns.reduce((s, b) => s + Number(b.downtime_hours || 0), 0);

    const totalOpSpend = totalFuelUsd + totalMaintUsd + totalBreakdownUsd;

    const fuelLogKm = fuelLogs.reduce((s, f) => s + Number(f.distance_km || 0), 0);
    const allocKm = allocations.reduce((s, a) => {
      if (a.end_odometer_km && a.start_odometer_km && a.end_odometer_km > a.start_odometer_km) {
        return s + (a.end_odometer_km - a.start_odometer_km);
      }
      return s;
    }, 0);
    const totalKm = Math.max(fuelLogKm, allocKm);
    const avgKml = totalKm > 0 && totalFuelLitres > 0 ? totalKm / totalFuelLitres : 0;
    const costPerKm = totalKm > 0 ? totalOpSpend / totalKm : 0;
    const costPerTonne = totalTonnes > 0 ? totalOpSpend / totalTonnes : 0;

    const totalCapacity = vehicles.reduce((s, v) => s + Number(v.capacity_tons || 0), 0);
    const activeReady = vehicles.filter((v) =>
      ['available', 'in_transit', 'allocated'].includes(v.status)
    ).length;
    const availabilityPct = vehicles.length > 0 ? Math.round((activeReady / vehicles.length) * 100) : 0;

    return {
      totalTonnes,
      ownedTonnes: ownedAllocTonnes + ownedDispTonnes,
      inboundFleetTonnes,
      hiredTonnes: hiredDispTonnes,
      totalFuelUsd,
      totalFuelLitres,
      totalMaintUsd,
      totalBreakdownUsd,
      totalOpSpend,
      totalDowntimeHours,
      totalKm,
      avgKml,
      costPerKm,
      costPerTonne,
      totalCapacity,
      availabilityPct,
      totalTrips:
        allocations.length +
        liveDispatches.length +
        liveWeighbridgeTickets.filter((w) => w.is_hyperfeeds_fleet).length,
    };
  }, [vehicles, allocations, maintenanceRecords, breakdowns, liveDispatches, liveWeighbridgeTickets, fuelLogs]);

  /* ── 2. Monthly Tonnage & Trips Trend (Owned vs Hired) ── */
  const monthlyTrend = useMemo(() => {
    const now = startOfMonth(new Date());
    const buckets: Array<{
      key: string;
      label: string;
      ownedTonnes: number;
      inboundTonnes: number;
      hiredTonnes: number;
      trips: number;
      spendUsd: number;
    }> = [];

    for (let i = rangeMonths - 1; i >= 0; i--) {
      const d = subMonths(now, i);
      buckets.push({
        key: format(d, 'yyyy-MM'),
        label: format(d, 'MMM yy'),
        ownedTonnes: 0,
        inboundTonnes: 0,
        hiredTonnes: 0,
        trips: 0,
        spendUsd: 0,
      });
    }
    const byKey = new Map(buckets.map((b) => [b.key, b]));

    allocations.forEach((a) => {
      const dt = new Date(a.dispatch_time || a.created_at);
      if (Number.isNaN(dt.getTime())) return;
      const b = byKey.get(format(dt, 'yyyy-MM'));
      if (!b) return;
      b.ownedTonnes += Number(a.planned_tonnage || 0);
      b.trips += 1;
      b.spendUsd += Number(a.fuel_cost_usd || 0);
    });

    liveDispatches.forEach((d) => {
      const dt = new Date(d.dispatch_date);
      if (Number.isNaN(dt.getTime())) return;
      const b = byKey.get(format(dt, 'yyyy-MM'));
      if (!b) return;
      const t = Number(d.total_weight || 0) / 1000;
      if (d.is_hired_truck) b.hiredTonnes += t;
      else b.ownedTonnes += t;
      b.trips += 1;
    });

    liveWeighbridgeTickets
      .filter((w) => w.is_hyperfeeds_fleet)
      .forEach((w) => {
        const dt = new Date(w.created_at);
        if (Number.isNaN(dt.getTime())) return;
        const b = byKey.get(format(dt, 'yyyy-MM'));
        if (!b) return;
        b.inboundTonnes += Number(w.nett_mass || 0) / 1000;
        b.trips += 1;
      });

    fuelLogs.forEach((f) => {
      const dt = new Date(f.log_date);
      if (Number.isNaN(dt.getTime())) return;
      const b = byKey.get(format(dt, 'yyyy-MM'));
      if (b) b.spendUsd += Number(f.total_cost_usd || 0);
    });

    maintenanceRecords.forEach((m) => {
      const dt = new Date(m.service_date || m.created_at);
      if (Number.isNaN(dt.getTime())) return;
      const b = byKey.get(format(dt, 'yyyy-MM'));
      if (b) b.spendUsd += Number(m.cost_usd || 0);
    });

    return buckets.map((b) => ({
      ...b,
      ownedTonnes: Math.round(b.ownedTonnes * 10) / 10,
      inboundTonnes: Math.round(b.inboundTonnes * 10) / 10,
      hiredTonnes: Math.round(b.hiredTonnes * 10) / 10,
      spendUsd: Math.round(b.spendUsd),
    }));
  }, [allocations, liveDispatches, liveWeighbridgeTickets, fuelLogs, maintenanceRecords, rangeMonths]);

  /* ── 3. Per-Truck Cost & Efficiency Breakdown ── */
  const truckCostRows = useMemo(() => {
    return vehicles
      .map((v) => {
        const normReg = v.registration_number.replace(/\s+/g, '').toUpperCase();
        const vFuelLogs = fuelLogs.filter(
          (f) =>
            f.vehicle_id === v.id ||
            String(f.registration_number || '').replace(/\s+/g, '').toUpperCase() === normReg
        );
        const vAllocs = allocations.filter((a) => a.vehicle_id === v.id);
        const vDisps = liveDispatches.filter(
          (d) => String(d.vehicle_number || '').replace(/\s+/g, '').toUpperCase() === normReg
        );
        const vWbs = liveWeighbridgeTickets.filter(
          (w) => String(w.vehicle_reg || '').replace(/\s+/g, '').toUpperCase() === normReg
        );

        const fuelUsd =
          vFuelLogs.reduce((s, f) => s + Number(f.total_cost_usd || 0), 0) ||
          vAllocs.reduce((s, a) => s + Number(a.fuel_cost_usd || 0), 0);
        const litres =
          vFuelLogs.reduce((s, f) => s + Number(f.litres_issued || 0), 0) ||
          vAllocs.reduce((s, a) => s + Number(a.fuel_issued_liters || 0), 0);
        const km =
          vFuelLogs.reduce((s, f) => s + Number(f.distance_km || 0), 0) ||
          vAllocs.reduce((s, a) => {
            if (a.end_odometer_km && a.start_odometer_km && a.end_odometer_km > a.start_odometer_km) {
              return s + (a.end_odometer_km - a.start_odometer_km);
            }
            return s;
          }, 0);

        const maintUsd = maintenanceRecords
          .filter((m) => m.vehicle_id === v.id)
          .reduce((s, m) => s + Number(m.cost_usd || 0), 0);
        const brkUsd = breakdowns
          .filter((b) => b.vehicle_id === v.id)
          .reduce((s, b) => s + Number(b.repair_cost_usd || 0), 0);

        const tonnes =
          vAllocs.reduce((s, a) => s + Number(a.planned_tonnage || 0), 0) +
          vDisps.reduce((s, d) => s + Number(d.total_weight || 0), 0) / 1000 +
          vWbs.reduce((s, w) => s + Number(w.nett_mass || 0), 0) / 1000;

        const actualKml = km > 0 && litres > 0 ? km / litres : null;
        const targetKml = Number(v.avg_fuel_consumption_kml || 0) || null;
        const burnVariancePct =
          actualKml && targetKml ? Math.round(((actualKml - targetKml) / targetKml) * 100) : null;

        return {
          id: v.id,
          reg: v.registration_number,
          model: v.make_model,
          driver: v.assigned_driver_name || 'Unassigned',
          fuelUsd: Math.round(fuelUsd),
          maintUsd: Math.round(maintUsd),
          brkUsd: Math.round(brkUsd),
          totalUsd: Math.round(fuelUsd + maintUsd + brkUsd),
          tonnes: Math.round(tonnes * 10) / 10,
          trips: vAllocs.length + vDisps.length + vWbs.length,
          litres: Math.round(litres * 10) / 10,
          km: Math.round(km),
          actualKml,
          targetKml,
          burnVariancePct,
          highBurn: burnVariancePct !== null && burnVariancePct <= -15,
        };
      })
      .sort((a, b) => b.totalUsd - a.totalUsd || b.tonnes - a.tonnes);
  }, [vehicles, fuelLogs, allocations, liveDispatches, liveWeighbridgeTickets, maintenanceRecords, breakdowns]);

  /* ── 4. Fleet Status Mix Donut ── */
  const statusMix = useMemo(
    () =>
      [
        { name: 'Available', value: vehicles.filter((v) => v.status === 'available').length, color: '#0d9488' },
        {
          name: 'On Road',
          value: vehicles.filter((v) => v.status === 'in_transit' || v.status === 'allocated').length,
          color: '#0284c7',
        },
        { name: 'Workshop', value: vehicles.filter((v) => v.status === 'maintenance').length, color: '#f59e0b' },
        { name: 'Breakdown', value: vehicles.filter((v) => v.status === 'breakdown').length, color: '#e11d48' },
      ].filter((s) => s.value > 0),
    [vehicles]
  );

  /* ── 5. Top Destinations / Routes by Tonnage ── */
  const topRoutes = useMemo(() => {
    const map = new Map<string, { route: string; tonnes: number; trips: number }>();
    const add = (dest: string, tonnes: number) => {
      const label = (dest || 'Unassigned Route').trim();
      const key = label.toUpperCase();
      const cur = map.get(key) || { route: label, tonnes: 0, trips: 0 };
      cur.tonnes += tonnes;
      cur.trips += 1;
      map.set(key, cur);
    };
    allocations.forEach((a) => add(a.destination, Number(a.planned_tonnage || 0)));
    liveDispatches.forEach((d) => add(d.destination, Number(d.total_weight || 0) / 1000));
    const list = Array.from(map.values())
      .sort((a, b) => b.tonnes - a.tonnes || b.trips - a.trips)
      .slice(0, 7);
    const maxTonnes = list.reduce((m, r) => Math.max(m, r.tonnes), 1);
    return list.map((r) => ({ ...r, tonnes: Math.round(r.tonnes * 10) / 10, pct: Math.round((r.tonnes / maxTonnes) * 100) }));
  }, [allocations, liveDispatches]);

  return (
    <div className="space-y-4">
      {/* 1. 6 Executive Logistics KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <div className="rounded-xl border border-slate-300/85 bg-gradient-to-b from-white to-[#f0f6fc] p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Total Hauled</span>
            <Truck className="h-4 w-4 text-teal-600" />
          </div>
          <p className="mt-1 font-mono text-2xl font-black text-slate-900">
            {kpis.totalTonnes.toLocaleString(undefined, { maximumFractionDigits: 1 })}{' '}
            <span className="text-xs font-bold text-teal-700">t</span>
          </p>
          <p className="mt-0.5 text-[10.5px] text-slate-500">
            Out {kpis.ownedTonnes.toFixed(1)}t · In WB {kpis.inboundFleetTonnes.toFixed(1)}t · Hired {kpis.hiredTonnes.toFixed(1)}t
          </p>
        </div>

        <div className="rounded-xl border border-slate-300/85 bg-gradient-to-b from-white to-[#f0f6fc] p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Operating Spend</span>
            <DollarSign className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-1 font-mono text-2xl font-black text-slate-900">
            ${kpis.totalOpSpend.toLocaleString(undefined, { maximumFractionDigits: 0 })}
          </p>
          <p className="mt-0.5 text-[10.5px] text-slate-500">
            Fuel ${Math.round(kpis.totalFuelUsd).toLocaleString()} · Maint ${Math.round(kpis.totalMaintUsd + kpis.totalBreakdownUsd).toLocaleString()}
          </p>
        </div>

        <div className="rounded-xl border border-slate-300/85 bg-gradient-to-b from-white to-[#f0f6fc] p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Cost / Tonne</span>
            <TrendingUp className="h-4 w-4 text-sky-600" />
          </div>
          <p className="mt-1 font-mono text-2xl font-black text-sky-900">
            {kpis.costPerTonne > 0 ? `$${kpis.costPerTonne.toFixed(2)}` : '—'}
          </p>
          <p className="mt-0.5 text-[10.5px] text-slate-500">
            {kpis.totalTrips} total trip{kpis.totalTrips === 1 ? '' : 's'}
          </p>
        </div>

        <div className="rounded-xl border border-slate-300/85 bg-gradient-to-b from-white to-[#f0f6fc] p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Fuel Economy</span>
            <Fuel className="h-4 w-4 text-teal-700" />
          </div>
          <p className="mt-1 font-mono text-2xl font-black text-teal-900">
            {kpis.avgKml > 0 ? `${kpis.avgKml.toFixed(2)}` : '—'}
            {kpis.avgKml > 0 && <span className="ml-1 text-xs font-bold text-teal-600">km/L</span>}
          </p>
          <p className="mt-0.5 text-[10.5px] text-slate-500">
            {kpis.totalFuelLitres.toLocaleString(undefined, { maximumFractionDigits: 0 })} L · {kpis.costPerKm > 0 ? `$${kpis.costPerKm.toFixed(2)}/km` : 'Log end odo'}
          </p>
        </div>

        <div className="rounded-xl border border-slate-300/85 bg-gradient-to-b from-white to-[#f0f6fc] p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Fleet Readiness</span>
            <Gauge className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-1 font-mono text-2xl font-black text-emerald-800">{kpis.availabilityPct}%</p>
          <p className="mt-0.5 text-[10.5px] text-slate-500">
            {kpis.totalCapacity} t fleet capacity
          </p>
        </div>

        <div className="rounded-xl border border-slate-300/85 bg-gradient-to-b from-white to-[#f0f6fc] p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Downtime Loss</span>
            <Wrench className="h-4 w-4 text-rose-600" />
          </div>
          <p className="mt-1 font-mono text-2xl font-black text-slate-900">
            {kpis.totalDowntimeHours} <span className="text-xs font-bold text-slate-500">hrs</span>
          </p>
          <p className="mt-0.5 text-[10.5px] text-slate-500">
            {breakdowns.length} breakdown{breakdowns.length === 1 ? '' : 's'} logged
          </p>
        </div>
      </div>

      {/* 2. Primary Charts Row: Monthly Tonnage Trend + Fleet Status Donut */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f4f8fc] shadow-sm xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-2.5 text-white">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-teal-300" />
              <div>
                <h2 className="text-sm font-bold text-white">Monthly Fleet Tonnage &amp; Trip Volume</h2>
                <p className="text-[11px] text-slate-300/85">Hyperfeeds owned fleet vs hired carriers (tonnes) + trip count</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg bg-white/10 p-0.5 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setRangeMonths(6)}
                  className={`rounded-md px-2.5 py-0.5 ${rangeMonths === 6 ? 'bg-teal-400 text-slate-950' : 'text-slate-200 hover:text-white'}`}
                >
                  6M
                </button>
                <button
                  type="button"
                  onClick={() => setRangeMonths(12)}
                  className={`rounded-md px-2.5 py-0.5 ${rangeMonths === 12 ? 'bg-teal-400 text-slate-950' : 'text-slate-200 hover:text-white'}`}
                >
                  12M
                </button>
              </div>
              <button
                type="button"
                onClick={onExportExcel}
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-white/20"
              >
                <Download className="h-3.5 w-3.5 text-amber-300" /> Export
              </button>
            </div>
          </div>

          <div className="p-4">
            <div className="h-64 rounded-xl border border-slate-300/75 bg-gradient-to-b from-[#e4edf6] via-[#edf3fa] to-[#f8fbfe] p-2">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={monthlyTrend} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke="#cbd5e1" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#475569' }} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="left" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} tickFormatter={(v) => `${v}t`} />
                  <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#0a192b', color: '#fff', border: 'none', borderRadius: 10, fontSize: 12 }}
                    formatter={(value: any, name: any) =>
                      name === 'Trips' ? [`${value} trips`, name] : [`${value} t`, name]
                    }
                  />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar yAxisId="left" dataKey="ownedTonnes" stackId="t" name="Fleet Outbound (t)" fill="#0d9488" barSize={26} />
                  <Bar yAxisId="left" dataKey="inboundTonnes" stackId="t" name="Fleet Inbound WB (t)" fill="#0284c7" barSize={26} />
                  <Bar yAxisId="left" dataKey="hiredTonnes" stackId="t" name="Hired Carriers (t)" fill="#7c3aed" radius={[4, 4, 0, 0]} barSize={26} />
                  <Line yAxisId="right" type="monotone" dataKey="trips" name="Trips" stroke="#f59e0b" strokeWidth={2.5} dot={{ r: 3.5, fill: '#f59e0b' }} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>
        </section>

        {/* Fleet Status Mix & Capacity Summary */}
        <section className="flex flex-col overflow-hidden rounded-xl border border-slate-300/85 bg-[#f4f8fc] shadow-sm xl:col-span-4">
          <div className="bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-2.5 text-white">
            <h2 className="text-sm font-bold text-white">Fleet Availability &amp; Mix</h2>
            <p className="text-[11px] text-slate-300/85">Live status distribution across {vehicles.length} registered trucks</p>
          </div>
          <div className="flex flex-1 flex-col justify-between gap-3 p-4">
            <div className="flex items-center gap-4 rounded-xl border border-slate-300/75 bg-white p-3">
              <div className="relative h-36 w-36 shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={statusMix} dataKey="value" nameKey="name" innerRadius={42} outerRadius={62} paddingAngle={3}>
                      {statusMix.map((s) => (
                        <Cell key={s.name} fill={s.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      formatter={(val: any, name: any) => [`${val} trucks`, name]}
                      contentStyle={{ backgroundColor: '#0a192b', color: '#fff', border: 'none', borderRadius: 8, fontSize: 11 }}
                    />
                  </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <span className="font-mono text-xl font-black text-slate-900">{vehicles.length}</span>
                  <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Trucks</span>
                </div>
              </div>
              <div className="flex-1 space-y-2">
                {statusMix.map((s) => {
                  const pct = vehicles.length > 0 ? Math.round((s.value / vehicles.length) * 100) : 0;
                  return (
                    <div key={s.name} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                          <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: s.color }} />
                          {s.name}
                        </span>
                        <span className="font-mono font-bold text-slate-900">
                          {s.value} <span className="text-[10px] font-normal text-slate-400">({pct}%)</span>
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: s.color }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Fleet Class Breakdown */}
            <div className="grid grid-cols-3 gap-2">
              {[
                {
                  label: 'Heavy (25t+)',
                  count: vehicles.filter((v) => Number(v.capacity_tons || 0) >= 25).length,
                  cap: vehicles.filter((v) => Number(v.capacity_tons || 0) >= 25).reduce((s, v) => s + Number(v.capacity_tons || 0), 0),
                },
                {
                  label: 'Medium (6–24t)',
                  count: vehicles.filter((v) => Number(v.capacity_tons || 0) >= 6 && Number(v.capacity_tons || 0) < 25).length,
                  cap: vehicles.filter((v) => Number(v.capacity_tons || 0) >= 6 && Number(v.capacity_tons || 0) < 25).reduce((s, v) => s + Number(v.capacity_tons || 0), 0),
                },
                {
                  label: 'Light (<6t)',
                  count: vehicles.filter((v) => Number(v.capacity_tons || 0) < 6).length,
                  cap: vehicles.filter((v) => Number(v.capacity_tons || 0) < 6).reduce((s, v) => s + Number(v.capacity_tons || 0), 0),
                },
              ].map((cls) => (
                <div key={cls.label} className="rounded-lg border border-slate-300/75 bg-white px-2.5 py-2 text-center">
                  <p className="text-[9.5px] font-bold uppercase text-slate-400">{cls.label}</p>
                  <p className="mt-0.5 font-mono text-base font-black text-slate-900">{cls.count}</p>
                  <p className="font-mono text-[10px] font-semibold text-teal-700">{cls.cap} t</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>

      {/* 3. Cost per Truck Stacked Chart + Top Routes & Destinations */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f4f8fc] shadow-sm xl:col-span-7">
          <div className="bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-2.5 text-white">
            <h2 className="text-sm font-bold text-white">Operating Cost Breakdown by Truck (USD)</h2>
            <p className="text-[11px] text-slate-300/85">Fuel vs workshop maintenance vs roadside recovery spend</p>
          </div>
          <div className="p-4">
            <div className="h-60 rounded-xl border border-slate-300/75 bg-gradient-to-b from-[#e4edf6] via-[#edf3fa] to-[#f8fbfe] p-2">
              {truckCostRows.every((r) => r.totalUsd === 0) ? (
                <div className="flex h-full items-center justify-center text-xs text-slate-400">
                  Log diesel issuances or workshop jobs to compare operating costs by truck.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={truckCostRows.slice(0, 10)} margin={{ top: 8, right: 10, left: -12, bottom: 16 }}>
                    <CartesianGrid stroke="#cbd5e1" strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="reg"
                      interval={0}
                      angle={-18}
                      textAnchor="end"
                      height={42}
                      tick={{ fontSize: 10, fill: '#475569', fontWeight: 600 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} tickFormatter={(v) => `$${v}`} />
                    <Tooltip
                      formatter={(val: any, name: any) => [`$${Number(val).toLocaleString()}`, name]}
                      contentStyle={{ backgroundColor: '#0a192b', color: '#fff', border: 'none', borderRadius: 8, fontSize: 11 }}
                    />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="fuelUsd" stackId="c" name="Fuel ($)" fill="#0284c7" barSize={22} />
                    <Bar dataKey="maintUsd" stackId="c" name="Service ($)" fill="#f59e0b" barSize={22} />
                    <Bar dataKey="brkUsd" stackId="c" name="Recovery ($)" fill="#e11d48" radius={[4, 4, 0, 0]} barSize={22} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>
        </section>

        {/* Top Routes & Branches by Tonnage */}
        <section className="flex flex-col overflow-hidden rounded-xl border border-slate-300/85 bg-[#f4f8fc] shadow-sm xl:col-span-5">
          <div className="flex items-center justify-between bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-2.5 text-white">
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 text-teal-300" />
              <div>
                <h2 className="text-sm font-bold text-white">Top Routes &amp; Destinations</h2>
                <p className="text-[11px] text-slate-300/85">Ranked by feed &amp; raw-material tonnage moved</p>
              </div>
            </div>
          </div>
          <div className="flex-1 space-y-2.5 p-4">
            {topRoutes.length === 0 ? (
              <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-slate-300 py-12 text-xs text-slate-400">
                No route volume recorded yet.
              </div>
            ) : (
              topRoutes.map((r, idx) => (
                <div key={r.route} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-bold text-slate-800">
                      <span className="mr-1.5 font-mono text-[10px] text-slate-400">#{idx + 1}</span>
                      {r.route}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] font-extrabold text-teal-900">
                      {r.tonnes} t <span className="font-normal text-slate-500">({r.trips} trip{r.trips === 1 ? '' : 's'})</span>
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200/90">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#0d9488] to-[#0284c7]"
                      style={{ width: `${Math.max(8, r.pct)}%` }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* 4. Fleet Efficiency & Fuel Burn Anomaly Table */}
      <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
          <div className="flex items-center gap-2">
            <Fuel className="h-4 w-4 text-amber-300" />
            <div>
              <h2 className="text-sm font-bold text-white">Per-Truck Performance &amp; Fuel Burn Watchlist</h2>
              <p className="text-[11px] text-slate-300/85">
                Flags any truck burning &gt;15% worse than its target km/L so fuel theft or injector faults are caught early
              </p>
            </div>
          </div>
          <span className="rounded-full bg-white/10 px-2.5 py-0.5 font-mono text-[11px] font-bold text-teal-200">
            {truckCostRows.filter((r) => r.highBurn).length} burn alert{truckCostRows.filter((r) => r.highBurn).length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-[#e6eef7] text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                <th className="px-4 py-2.5">Truck &amp; Driver</th>
                <th className="px-3 py-2.5 text-right">Trips</th>
                <th className="px-3 py-2.5 text-right">Hauled (t)</th>
                <th className="px-3 py-2.5 text-right">Distance</th>
                <th className="px-3 py-2.5 text-right">Diesel (L)</th>
                <th className="px-3 py-2.5 text-right">Actual vs Target</th>
                <th className="px-3 py-2.5 text-right">Total Spend</th>
                <th className="px-4 py-2.5">Fuel Control Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {truckCostRows.map((row) => (
                <tr
                  key={row.id}
                  onClick={() => onSelectVehicle(row.id)}
                  className="cursor-pointer odd:bg-[#f9fbfd] even:bg-[#eff5fb] transition hover:bg-teal-50/60"
                >
                  <td className="px-4 py-2.5">
                    <span className="font-mono font-extrabold text-slate-900">{row.reg}</span>
                    <span className="ml-1.5 text-[11px] text-slate-500">{row.model}</span>
                    <span className="block text-[10.5px] text-slate-500">{row.driver}</span>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-800">{row.trips}</td>
                  <td className="px-3 py-2.5 text-right font-mono font-bold text-teal-900">{row.tonnes} t</td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-700">
                    {row.km > 0 ? `${row.km.toLocaleString()} km` : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-700">
                    {row.litres > 0 ? `${row.litres} L` : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    {row.actualKml ? (
                      <span className="font-bold text-slate-900">
                        {row.actualKml.toFixed(2)}
                        {row.targetKml ? (
                          <span className="text-[10px] font-normal text-slate-400"> / {row.targetKml} km/L</span>
                        ) : (
                          ' km/L'
                        )}
                      </span>
                    ) : (
                      <span className="text-slate-400">
                        {row.targetKml ? `Target ${row.targetKml} km/L` : '—'}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900">
                    ${row.totalUsd.toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5">
                    {row.highBurn ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                        <AlertTriangle className="h-3 w-3" /> High Burn ({row.burnVariancePct}%)
                      </span>
                    ) : row.actualKml ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" /> On Target
                      </span>
                    ) : (
                      <span className="text-[10.5px] text-slate-400">Awaiting odo log</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
