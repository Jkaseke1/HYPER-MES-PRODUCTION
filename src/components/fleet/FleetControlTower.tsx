import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { differenceInDays, format } from 'date-fns';
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  Edit2,
  Fuel,
  Gauge,
  MapPin,
  Navigation,
  Phone,
  Play,
  ShieldAlert,
  ShieldCheck,
  Truck,
  User,
  Wrench,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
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
  selectedVehicleId: string | null;
  onSelectVehicle: (id: string) => void;
  statusFilter: string;
  onStatusFilterChange: (filter: string) => void;
  search: string;
  onDispatchTruck: (vehicle: FleetVehicle) => void;
  onCompleteTrip: (allocation: FleetAllocation) => void;
  onEditVehicle: (vehicle: FleetVehicle) => void;
  onLogService: (vehicle: FleetVehicle) => void;
  onReportBreakdown: (vehicle: FleetVehicle) => void;
  onOpenFuelTab: () => void;
  onOpenComplianceTab: () => void;
}

export function formatFleetDateTime(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return format(d, 'dd MMM yyyy · HH:mm');
}

export function formatFleetDate(value?: string | null): string {
  if (!value) return 'Not set';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return format(d, 'dd MMM yyyy');
}

export function getExpiryMeta(dateStr?: string | null): {
  label: string;
  tone: 'ok' | 'warn' | 'expired' | 'unset';
  days: number | null;
} {
  if (!dateStr) return { label: 'Not set', tone: 'unset', days: null };
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return { label: 'Not set', tone: 'unset', days: null };
  const days = differenceInDays(d, new Date());
  if (days < 0) return { label: `Expired ${Math.abs(days)}d ago`, tone: 'expired', days };
  if (days <= 30) return { label: `Due in ${days}d`, tone: 'warn', days };
  return { label: format(d, 'dd MMM yyyy'), tone: 'ok', days };
}

const STATUS_BADGE: Record<string, { label: string; dot: string; pill: string }> = {
  available: {
    label: 'Available',
    dot: 'bg-emerald-500',
    pill: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  },
  in_transit: {
    label: 'On Road',
    dot: 'bg-sky-500 animate-pulse',
    pill: 'border-sky-200 bg-sky-50 text-sky-800',
  },
  allocated: {
    label: 'Allocated',
    dot: 'bg-sky-500',
    pill: 'border-sky-200 bg-sky-50 text-sky-800',
  },
  maintenance: {
    label: 'Workshop',
    dot: 'bg-amber-500',
    pill: 'border-amber-200 bg-amber-50 text-amber-800',
  },
  breakdown: {
    label: 'Breakdown',
    dot: 'bg-rose-500 animate-pulse',
    pill: 'border-rose-200 bg-rose-50 text-rose-800',
  },
  decommissioned: {
    label: 'Retired',
    dot: 'bg-slate-400',
    pill: 'border-slate-200 bg-slate-100 text-slate-600',
  },
};

export default function FleetControlTower({
  vehicles,
  allocations,
  maintenanceRecords,
  breakdowns,
  liveDispatches,
  liveWeighbridgeTickets,
  fuelLogs,
  selectedVehicleId,
  onSelectVehicle,
  statusFilter,
  onStatusFilterChange,
  search,
  onDispatchTruck,
  onCompleteTrip,
  onEditVehicle,
  onLogService,
  onReportBreakdown,
  onOpenFuelTab,
  onOpenComplianceTab,
}: Props) {
  const activeAllocationByVehicle = useMemo(() => {
    const map = new Map<string, FleetAllocation>();
    allocations.forEach((a) => {
      if (['in_transit', 'allocated'].includes(a.status) && !map.has(a.vehicle_id)) {
        map.set(a.vehicle_id, a);
      }
    });
    return map;
  }, [allocations]);

  const filteredVehicles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return vehicles.filter((v) => {
      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'on_road'
          ? v.status === 'in_transit' || v.status === 'allocated'
          : v.status === statusFilter);
      if (!matchesStatus) return false;
      if (!q) return true;
      const activeTrip = activeAllocationByVehicle.get(v.id);
      return (
        v.registration_number.toLowerCase().includes(q) ||
        v.make_model.toLowerCase().includes(q) ||
        (v.assigned_driver_name || '').toLowerCase().includes(q) ||
        (activeTrip?.destination || '').toLowerCase().includes(q)
      );
    });
  }, [vehicles, statusFilter, search, activeAllocationByVehicle]);

  const selectedVehicle = useMemo(() => {
    return (
      vehicles.find((v) => v.id === selectedVehicleId) ||
      filteredVehicles[0] ||
      vehicles[0] ||
      null
    );
  }, [vehicles, filteredVehicles, selectedVehicleId]);

  const selectedActiveTrip = selectedVehicle
    ? activeAllocationByVehicle.get(selectedVehicle.id)
    : undefined;

  const activeDispatchByPlate = useMemo(() => {
    const map = new Map<string, LiveDispatchSummary>();
    liveDispatches.forEach((d) => {
      if (['dispatched', 'in_transit', 'loading'].includes(d.status)) {
        const norm = String(d.vehicle_number || '').replace(/\s+/g, '').toUpperCase();
        if (norm && !map.has(norm)) map.set(norm, d);
      }
    });
    return map;
  }, [liveDispatches]);

  const selectedTrips = useMemo(() => {
    if (!selectedVehicle) return [];
    const normReg = selectedVehicle.registration_number.replace(/\s+/g, '').toUpperCase();
    const allocRows = allocations
      .filter((a) => a.vehicle_id === selectedVehicle.id)
      .slice(0, 5)
      .map((a) => ({
        id: `alloc-${a.id}`,
        kind: 'trip' as const,
        to: null as string | null,
        ref: a.allocation_number,
        title: a.destination,
        sub: `${a.driver_name} · ${a.planned_tonnage || 0} t${a.fuel_issued_liters ? ` · ${a.fuel_issued_liters} L` : ''}`,
        date: formatFleetDateTime(a.dispatch_time || a.created_at),
        sortTs: new Date(a.dispatch_time || a.created_at).getTime() || 0,
      }));
    const dispatchRows = liveDispatches
      .filter((d) => String(d.vehicle_number || '').replace(/\s+/g, '').toUpperCase() === normReg)
      .slice(0, 5)
      .map((d) => ({
        id: `disp-${d.id}`,
        kind: 'outbound' as const,
        to: `/dispatch?dispatchId=${encodeURIComponent(d.id)}`,
        ref: d.dispatch_number,
        title: d.destination,
        sub: `${d.driver_name} · ${(Number(d.total_weight || 0) / 1000).toFixed(1)} t`,
        date: formatFleetDate(d.dispatch_date),
        sortTs: new Date(d.dispatch_date).getTime() || 0,
      }));
    const wbRows = liveWeighbridgeTickets
      .filter((w) => String(w.vehicle_reg || '').replace(/\s+/g, '').toUpperCase() === normReg)
      .slice(0, 5)
      .map((w) => ({
        id: `wb-${w.id}`,
        kind: 'inbound' as const,
        to: `/weigh-bridge?ticketId=${encodeURIComponent(w.id)}`,
        ref: w.ticket_no,
        title: `${w.product_name} (${w.supplier_name})`,
        sub: `${w.driver_name} · ${(Number(w.nett_mass || 0) / 1000).toFixed(2)} t net`,
        date: formatFleetDateTime(w.created_at),
        sortTs: new Date(w.created_at).getTime() || 0,
      }));
    return [...allocRows, ...dispatchRows, ...wbRows]
      .sort((a, b) => b.sortTs - a.sortTs)
      .slice(0, 6);
  }, [selectedVehicle, allocations, liveDispatches, liveWeighbridgeTickets]);

  const selectedFuelLogs = useMemo(() => {
    if (!selectedVehicle) return [];
    const normReg = selectedVehicle.registration_number.replace(/\s+/g, '').toUpperCase();
    return fuelLogs
      .filter(
        (f) =>
          f.vehicle_id === selectedVehicle.id ||
          String(f.registration_number || '').replace(/\s+/g, '').toUpperCase() === normReg
      )
      .slice(0, 4);
  }, [selectedVehicle, fuelLogs]);

  const selectedMaint = useMemo(() => {
    if (!selectedVehicle) return [];
    return maintenanceRecords.filter((m) => m.vehicle_id === selectedVehicle.id).slice(0, 3);
  }, [selectedVehicle, maintenanceRecords]);

  // Fleet Alerts (Expiring ZINARA / Insurance, Service Due Soon, Active Breakdowns)
  const fleetAlerts = useMemo(() => {
    const items: Array<{ id: string; severity: 'critical' | 'warning'; title: string; detail: string; vehicleId: string }> = [];
    breakdowns
      .filter((b) => b.status !== 'resolved')
      .forEach((b) => {
        const v = vehicles.find((x) => x.id === b.vehicle_id);
        items.push({
          id: `brk-${b.id}`,
          severity: 'critical',
          title: `${v?.registration_number || 'Truck'} Breakdown — ${b.nature_of_breakdown.replace(/_/g, ' ')}`,
          detail: `${b.location} · Cargo: ${b.cargo_status}`,
          vehicleId: b.vehicle_id,
        });
      });

    vehicles.forEach((v) => {
      const lic = getExpiryMeta(v.license_expiry_date);
      const ins = getExpiryMeta(v.insurance_expiry_date);
      if (lic.tone === 'expired' || lic.tone === 'warn') {
        items.push({
          id: `lic-${v.id}`,
          severity: lic.tone === 'expired' ? 'critical' : 'warning',
          title: `${v.registration_number} ZINARA / License ${lic.label}`,
          detail: `${v.make_model} · Driver: ${v.assigned_driver_name || 'Unassigned'}`,
          vehicleId: v.id,
        });
      }
      if (ins.tone === 'expired' || ins.tone === 'warn') {
        items.push({
          id: `ins-${v.id}`,
          severity: ins.tone === 'expired' ? 'critical' : 'warning',
          title: `${v.registration_number} Insurance ${ins.label}`,
          detail: `${v.make_model} · Update renewal date`,
          vehicleId: v.id,
        });
      }
      if (v.next_service_due_km && v.current_odometer_km > 0) {
        const remaining = v.next_service_due_km - v.current_odometer_km;
        if (remaining <= 2000) {
          items.push({
            id: `svc-${v.id}`,
            severity: remaining <= 0 ? 'critical' : 'warning',
            title:
              remaining <= 0
                ? `${v.registration_number} Service Overdue (${Math.abs(remaining).toLocaleString()} km)`
                : `${v.registration_number} Service Due in ${remaining.toLocaleString()} km`,
            detail: `Odometer ${v.current_odometer_km.toLocaleString()} km / Due ${v.next_service_due_km.toLocaleString()} km`,
            vehicleId: v.id,
          });
        }
      }
    });

    return items.sort((a, b) => (a.severity === 'critical' ? -1 : 1) - (b.severity === 'critical' ? -1 : 1));
  }, [vehicles, breakdowns]);

  // Utilisation chart per truck (Tonnes moved across allocations + dispatch orders)
  const utilisationData = useMemo(() => {
    return vehicles.slice(0, 10).map((v) => {
      const normReg = v.registration_number.replace(/\s+/g, '').toUpperCase();
      const allocTonnes = allocations
        .filter((a) => a.vehicle_id === v.id)
        .reduce((s, a) => s + Number(a.planned_tonnage || 0), 0);
      const dispTonnes =
        liveDispatches
          .filter((d) => String(d.vehicle_number || '').replace(/\s+/g, '').toUpperCase() === normReg)
          .reduce((s, d) => s + Number(d.total_weight || 0), 0) / 1000;
      const wbTonnes =
        liveWeighbridgeTickets
          .filter((w) => String(w.vehicle_reg || '').replace(/\s+/g, '').toUpperCase() === normReg)
          .reduce((s, w) => s + Number(w.nett_mass || 0), 0) / 1000;
      const fuelCost = fuelLogs
        .filter(
          (f) =>
            f.vehicle_id === v.id ||
            String(f.registration_number || '').replace(/\s+/g, '').toUpperCase() === normReg
        )
        .reduce((s, f) => s + Number(f.total_cost_usd || 0), 0);
      return {
        reg: v.registration_number,
        tonnes: Math.round((allocTonnes + dispTonnes + wbTonnes) * 10) / 10,
        fuelUsd: Math.round(fuelCost),
      };
    });
  }, [vehicles, allocations, liveDispatches, liveWeighbridgeTickets, fuelLogs]);

  const statusCounts = useMemo(
    () => ({
      all: vehicles.length,
      on_road: vehicles.filter((v) => v.status === 'in_transit' || v.status === 'allocated').length,
      available: vehicles.filter((v) => v.status === 'available').length,
      maintenance: vehicles.filter((v) => v.status === 'maintenance').length,
      breakdown: vehicles.filter((v) => v.status === 'breakdown').length,
    }),
    [vehicles]
  );

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
      {/* LEFT PANE: LIVE FLEET ROSTER (Fleetx-inspired interactive list) */}
      <section className="flex flex-col overflow-hidden rounded-xl border border-slate-300/85 bg-[#f2f6fb] shadow-[0_10px_26px_-12px_rgba(10,25,43,0.22)] xl:col-span-5">
        <div className="bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-white">Live Fleet Board</h2>
              <p className="text-[11px] text-slate-300/85">Select any truck to inspect trips, fuel &amp; service</p>
            </div>
            <span className="rounded-full bg-teal-400/20 px-2.5 py-0.5 font-mono text-xs font-bold text-teal-200 border border-teal-400/30">
              {filteredVehicles.length} / {vehicles.length}
            </span>
          </div>

          {/* Compact Filter Pills */}
          <div className="mt-2.5 flex flex-wrap gap-1">
            {[
              { k: 'all', l: `All (${statusCounts.all})` },
              { k: 'on_road', l: `On Road (${statusCounts.on_road})` },
              { k: 'available', l: `Available (${statusCounts.available})` },
              { k: 'maintenance', l: `Workshop (${statusCounts.maintenance})` },
              { k: 'breakdown', l: `Breakdown (${statusCounts.breakdown})` },
            ].map((pill) => (
              <button
                key={pill.k}
                type="button"
                onClick={() => onStatusFilterChange(pill.k)}
                className={`rounded-md px-2 py-1 text-[10.5px] font-bold transition ${
                  statusFilter === pill.k
                    ? 'bg-teal-400 text-slate-950 shadow-xs'
                    : 'bg-white/10 text-slate-200 hover:bg-white/15 hover:text-white'
                }`}
              >
                {pill.l}
              </button>
            ))}
          </div>
        </div>

        <div className="max-h-[640px] flex-1 divide-y divide-slate-200/85 overflow-y-auto">
          {filteredVehicles.length === 0 ? (
            <div className="px-4 py-12 text-center text-xs text-slate-500">
              No vehicles match this filter.
            </div>
          ) : (
            filteredVehicles.map((v) => {
              const badge = STATUS_BADGE[v.status] || STATUS_BADGE.available;
              const activeTrip = activeAllocationByVehicle.get(v.id);
              const isSelected = selectedVehicle?.id === v.id;
              const lic = getExpiryMeta(v.license_expiry_date);
              const ins = getExpiryMeta(v.insurance_expiry_date);
              const hasComplianceWarn =
                lic.tone === 'expired' ||
                lic.tone === 'warn' ||
                ins.tone === 'expired' ||
                ins.tone === 'warn';

              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => onSelectVehicle(v.id)}
                  className={`block w-full px-4 py-3 text-left transition ${
                    isSelected
                      ? 'border-l-4 border-l-teal-600 bg-[#e2edf8]'
                      : 'border-l-4 border-l-transparent bg-[#f7fafd] hover:bg-[#eaf2fa]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${badge.dot}`} />
                        <span className="font-mono text-sm font-extrabold tracking-tight text-slate-900">
                          {v.registration_number}
                        </span>
                        <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                          {v.capacity_tons} t
                        </span>
                        {v.ownership === 'hired' && (
                          <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold text-violet-700">
                            Hired
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-xs font-medium text-slate-600">
                        {v.make_model}
                      </p>
                    </div>
                    <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.pill}`}>
                      {badge.label}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                      <User className="h-3 w-3 text-slate-400" />
                      {v.assigned_driver_name || 'Unassigned'}
                    </span>
                    <div className="flex items-center gap-2.5 font-mono text-[10.5px]">
                      <span>{Number(v.current_odometer_km || 0).toLocaleString()} km</span>
                      {hasComplianceWarn && (
                        <span className="inline-flex items-center gap-0.5 font-sans font-bold text-amber-700">
                          <ShieldAlert className="h-3 w-3" /> Docs
                        </span>
                      )}
                    </div>
                  </div>

                  {activeTrip ? (
                    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50/90 px-2.5 py-1.5 text-[11px] text-sky-900">
                      <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold truncate">
                        <Navigation className="h-3 w-3 shrink-0 text-sky-600" />
                        <span className="truncate">{activeTrip.destination}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[10px] font-bold text-sky-700">
                        {activeTrip.planned_tonnage} t
                      </span>
                    </div>
                  ) : (() => {
                    const activeDisp = activeDispatchByPlate.get(
                      v.registration_number.replace(/\s+/g, '').toUpperCase()
                    );
                    if (!activeDisp) return null;
                    return (
                      <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50/90 px-2.5 py-1.5 text-[11px] text-teal-900">
                        <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold truncate">
                          <Navigation className="h-3 w-3 shrink-0 text-teal-600" />
                          <span className="truncate">D-Note → {activeDisp.destination}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[10px] font-bold text-teal-800">
                          {(Number(activeDisp.total_weight || 0) / 1000).toFixed(1)} t
                        </span>
                      </div>
                    );
                  })()}
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* RIGHT PANE: LIVE VEHICLE DOSSIER + UTILISATION & ATTENTION QUEUE */}
      <div className="flex flex-col gap-4 xl:col-span-7">
        {/* Selected Vehicle Inspector */}
        {selectedVehicle ? (
          <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-[0_10px_26px_-12px_rgba(10,25,43,0.22)]">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-teal-400/30 bg-teal-500/15 text-teal-300">
                  <Truck className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-mono text-base font-black tracking-tight text-white">
                      {selectedVehicle.registration_number}
                    </h3>
                    <span className="rounded-full border border-white/15 bg-white/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-teal-200">
                      {(STATUS_BADGE[selectedVehicle.status] || STATUS_BADGE.available).label}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300">
                    {selectedVehicle.make_model} · Driver:{' '}
                    <span className="font-semibold text-white">
                      {selectedVehicle.assigned_driver_name || 'Unassigned'}
                    </span>
                    {selectedVehicle.driver_phone ? ` (${selectedVehicle.driver_phone})` : ''}
                  </p>
                </div>
              </div>

              {/* Clean Vehicle Contextual Actions */}
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedActiveTrip ? (
                  <button
                    type="button"
                    onClick={() => onCompleteTrip(selectedActiveTrip)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Complete Trip
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onDispatchTruck(selectedVehicle)}
                    disabled={selectedVehicle.status === 'breakdown' || selectedVehicle.status === 'maintenance'}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-teal-400 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-teal-300 disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5" /> Dispatch Truck
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onLogService(selectedVehicle)}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-white/20"
                >
                  <Wrench className="h-3.5 w-3.5 text-amber-300" /> Service
                </button>
                <button
                  type="button"
                  onClick={() => onReportBreakdown(selectedVehicle)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-400/30 bg-rose-500/15 px-2.5 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25"
                >
                  <AlertTriangle className="h-3.5 w-3.5" /> Breakdown
                </button>
                <button
                  type="button"
                  onClick={() => onEditVehicle(selectedVehicle)}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-white/20"
                  title="Edit truck details"
                >
                  <Edit2 className="h-3.5 w-3.5" /> Edit
                </button>
              </div>
            </div>

            {/* Active Trip Banner if on road */}
            {selectedActiveTrip && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-200 bg-sky-50 px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-sky-950">
                  <span className="inline-flex items-center gap-1 rounded-full bg-sky-600 px-2 py-0.5 text-[10px] font-bold uppercase text-white">
                    Active Trip
                  </span>
                  <span className="font-mono font-bold">{selectedActiveTrip.allocation_number}</span>
                  <ArrowRight className="h-3.5 w-3.5 text-sky-500" />
                  <span className="font-bold">{selectedActiveTrip.destination}</span>
                  <span className="text-sky-700">
                    ({selectedActiveTrip.planned_tonnage} t · Dispatched{' '}
                    {formatFleetDateTime(selectedActiveTrip.dispatch_time || selectedActiveTrip.created_at)})
                  </span>
                </div>
                {selectedActiveTrip.fuel_issued_liters ? (
                  <span className="font-mono font-bold text-teal-800">
                    Fuel: {selectedActiveTrip.fuel_issued_liters} L (${selectedActiveTrip.fuel_cost_usd || 0})
                  </span>
                ) : null}
              </div>
            )}

            {/* 4 Key Vehicle Telemetry Tiles */}
            <div className="grid grid-cols-2 gap-2.5 p-4 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-200/90 bg-white px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Payload &amp; Tank</p>
                <p className="mt-0.5 font-mono text-base font-extrabold text-slate-900">
                  {selectedVehicle.capacity_tons} t
                </p>
                <p className="text-[10.5px] text-slate-500">
                  {selectedVehicle.fuel_tank_capacity_l ? `${selectedVehicle.fuel_tank_capacity_l} L tank` : 'Tank not set'} ·{' '}
                  {selectedVehicle.avg_fuel_consumption_kml ? `${selectedVehicle.avg_fuel_consumption_kml} km/L` : '—'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200/90 bg-white px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Odometer</p>
                <p className="mt-0.5 font-mono text-base font-extrabold text-slate-900">
                  {Number(selectedVehicle.current_odometer_km || 0).toLocaleString()} <span className="text-xs font-semibold text-slate-400">km</span>
                </p>
                <p className="text-[10.5px] text-slate-500">
                  {selectedVehicle.next_service_due_km
                    ? `Service @ ${selectedVehicle.next_service_due_km.toLocaleString()} km`
                    : 'Set service interval'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200/90 bg-white px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">ZINARA / License</p>
                {(() => {
                  const lic = getExpiryMeta(selectedVehicle.license_expiry_date);
                  return (
                    <>
                      <p
                        className={`mt-0.5 text-xs font-extrabold ${
                          lic.tone === 'expired'
                            ? 'text-rose-700'
                            : lic.tone === 'warn'
                              ? 'text-amber-700'
                              : lic.tone === 'ok'
                                ? 'text-emerald-700'
                                : 'text-slate-400'
                        }`}
                      >
                        {lic.label}
                      </p>
                      <p className="mt-0.5 text-[10.5px] text-slate-500">
                        {lic.tone === 'unset' ? 'Click Edit to set' : 'Road disc validity'}
                      </p>
                    </>
                  );
                })()}
              </div>
              <div className="rounded-lg border border-slate-200/90 bg-white px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Insurance</p>
                {(() => {
                  const ins = getExpiryMeta(selectedVehicle.insurance_expiry_date);
                  return (
                    <>
                      <p
                        className={`mt-0.5 text-xs font-extrabold ${
                          ins.tone === 'expired'
                            ? 'text-rose-700'
                            : ins.tone === 'warn'
                              ? 'text-amber-700'
                              : ins.tone === 'ok'
                                ? 'text-emerald-700'
                                : 'text-slate-400'
                        }`}
                      >
                        {ins.label}
                      </p>
                      <p className="mt-0.5 text-[10.5px] text-slate-500">
                        {ins.tone === 'unset' ? 'Click Edit to set' : 'Comprehensive / 3rd party'}
                      </p>
                    </>
                  );
                })()}
              </div>
            </div>

            {/* Selected Vehicle Recent Trips + Fuel/Service Snapshot */}
            <div className="grid grid-cols-1 gap-3 border-t border-slate-200/80 bg-[#eef4fa] p-4 md:grid-cols-2">
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    Recent Trips &amp; Dispatches
                  </span>
                  <span className="font-mono text-[10px] font-bold text-slate-400">{selectedTrips.length}</span>
                </div>
                {selectedTrips.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-300 bg-white/70 px-3 py-4 text-center text-xs text-slate-400">
                    No trips recorded for this vehicle yet.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {selectedTrips.slice(0, 4).map((t) => {
                      const pill =
                        t.kind === 'inbound'
                          ? 'bg-amber-100 text-amber-800'
                          : t.kind === 'outbound'
                            ? 'bg-teal-100 text-teal-800'
                            : 'bg-sky-100 text-sky-800';
                      const label = t.kind === 'inbound' ? 'IN WB' : t.kind === 'outbound' ? 'OUT D-NOTE' : 'TRIP';
                      const content = (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-xs transition hover:border-teal-400">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className={`shrink-0 rounded px-1.5 py-0.2 text-[9px] font-extrabold uppercase ${pill}`}>
                                {label}
                              </span>
                              <p className="truncate font-bold text-slate-800">{t.title}</p>
                            </div>
                            <p className="truncate text-[10.5px] text-slate-500">{t.sub}</p>
                          </div>
                          <div className="shrink-0 text-right">
                            <span className="block font-mono text-[10px] font-bold text-slate-600">{t.ref}</span>
                            <span className="text-[10px] text-slate-400">{t.date}</span>
                          </div>
                        </div>
                      );
                      return t.to ? (
                        <Link key={t.id} to={t.to} className="block">
                          {content}
                        </Link>
                      ) : (
                        <div key={t.id}>{content}</div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    Recent Fuel &amp; Workshop
                  </span>
                  <button
                    type="button"
                    onClick={onOpenFuelTab}
                    className="text-[11px] font-bold text-teal-700 hover:underline"
                  >
                    Log Diesel →
                  </button>
                </div>
                {selectedFuelLogs.length === 0 && selectedMaint.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-300 bg-white/70 px-3 py-4 text-center text-xs text-slate-400">
                    No diesel logs or service entries yet.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {selectedFuelLogs.slice(0, 2).map((f) => (
                      <div
                        key={f.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-amber-200/70 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Fuel className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                          <div className="min-w-0">
                            <p className="truncate font-bold text-slate-800">
                              {f.litres_issued} L · ${Number(f.total_cost_usd || 0).toFixed(2)}
                            </p>
                            <p className="truncate text-[10.5px] text-slate-500">
                              {f.route_or_branch || 'Yard'} {f.actual_kml ? `· ${f.actual_kml} km/L` : ''}
                            </p>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-slate-400">{f.log_date}</span>
                      </div>
                    ))}
                    {selectedMaint.slice(0, 2).map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Wrench className="h-3.5 w-3.5 shrink-0 text-slate-600" />
                          <div className="min-w-0">
                            <p className="truncate font-bold text-slate-800">{m.description}</p>
                            <p className="truncate text-[10.5px] text-slate-500">
                              ${Number(m.cost_usd || 0).toFixed(2)} · {m.status.replace('_', ' ')}
                            </p>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-slate-400">{m.service_date}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>
        ) : null}

        {/* Bottom Row: Fleet Utilisation Chart + Attention & Compliance Queue */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-xs lg:col-span-7">
            <div className="flex items-center justify-between border-b border-slate-200 bg-[#e6eef7] px-4 py-2.5">
              <div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                  Fleet Tonnage Utilisation (t)
                </h3>
                <p className="text-[10.5px] text-slate-500">Allocated trips + outbound D-Notes per truck</p>
              </div>
              <Gauge className="h-4 w-4 text-teal-700" />
            </div>
            <div className="h-48 p-3">
              {utilisationData.every((d) => d.tonnes === 0) ? (
                <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-slate-300 text-xs text-slate-400">
                  Dispatch trucks to populate fleet tonnage utilisation.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={utilisationData} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
                    <CartesianGrid stroke="#cbd5e1" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="reg" tick={{ fontSize: 10, fill: '#475569' }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                    <Tooltip
                      formatter={(v: any) => [`${v} t`, 'Hauled']}
                      contentStyle={{ backgroundColor: '#0a192b', color: '#fff', border: 'none', borderRadius: 8, fontSize: 11 }}
                    />
                    <Bar dataKey="tonnes" fill="#0d9488" radius={[5, 5, 0, 0]} barSize={22} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </section>

          <section className="flex flex-col overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-xs lg:col-span-5">
            <div className="flex items-center justify-between border-b border-slate-200 bg-[#e6eef7] px-4 py-2.5">
              <div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                  Fleet Alerts &amp; Compliance
                </h3>
                <p className="text-[10.5px] text-slate-500">Breakdowns, ZINARA, insurance &amp; service</p>
              </div>
              <button
                type="button"
                onClick={onOpenComplianceTab}
                className="text-[11px] font-bold text-teal-800 hover:underline"
              >
                Review →
              </button>
            </div>
            <div className="max-h-48 flex-1 divide-y divide-slate-200/70 overflow-y-auto p-2">
              {fleetAlerts.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center py-6 text-center text-xs text-emerald-700">
                  <ShieldCheck className="mb-1 h-5 w-5 text-emerald-600" />
                  <span className="font-bold">All trucks compliant &amp; healthy</span>
                  <span className="text-[10.5px] text-slate-500">No expired docs or overdue services</span>
                </div>
              ) : (
                fleetAlerts.slice(0, 6).map((alert) => (
                  <button
                    key={alert.id}
                    type="button"
                    onClick={() => onSelectVehicle(alert.vehicleId)}
                    className="flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left transition hover:bg-slate-100"
                  >
                    <AlertTriangle
                      className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                        alert.severity === 'critical' ? 'text-rose-600' : 'text-amber-600'
                      }`}
                    />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-slate-900">{alert.title}</p>
                      <p className="truncate text-[10.5px] text-slate-500">{alert.detail}</p>
                    </div>
                  </button>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
