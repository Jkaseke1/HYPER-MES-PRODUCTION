import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { differenceInDays, format } from 'date-fns';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Edit2,
  Fuel,
  Navigation,
  Play,
  ShieldAlert,
  ShieldCheck,
  Truck,
  User,
  Wrench,
} from 'lucide-react';
import type {
  FleetAllocation,
  FleetBreakdown,
  FleetMaintenanceRecord,
  FleetVehicle,
} from '../../types/database';
import type {
  FuelLogEntry,
  LiveDispatchSummary,
  LiveWeighbridgeSummary,
} from './HyperfeedsFleetIntelligence';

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
  onOpenAnalyticsTab: () => void;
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
  onOpenAnalyticsTab,
}: Props) {
  const [dossierTab, setDossierTab] = useState<'movements' | 'fuel_service' | 'compliance'>('movements');

  const activeAllocationByVehicle = useMemo(() => {
    const map = new Map<string, FleetAllocation>();
    allocations.forEach((a) => {
      if (['in_transit', 'allocated'].includes(a.status) && !map.has(a.vehicle_id)) {
        map.set(a.vehicle_id, a);
      }
    });
    return map;
  }, [allocations]);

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

  const selectedMovements = useMemo(() => {
    if (!selectedVehicle) return [];
    const normReg = selectedVehicle.registration_number.replace(/\s+/g, '').toUpperCase();
    const allocRows = allocations
      .filter((a) => a.vehicle_id === selectedVehicle.id)
      .slice(0, 6)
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
      .slice(0, 6)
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
      .slice(0, 6)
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
      .slice(0, 8);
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
      .slice(0, 5);
  }, [selectedVehicle, fuelLogs]);

  const selectedMaint = useMemo(() => {
    if (!selectedVehicle) return [];
    return maintenanceRecords.filter((m) => m.vehicle_id === selectedVehicle.id).slice(0, 5);
  }, [selectedVehicle, maintenanceRecords]);

  // Fleet Alerts Summary
  const fleetAlerts = useMemo(() => {
    const items: Array<{ id: string; severity: 'critical' | 'warning'; title: string; detail: string; vehicleId: string }> = [];
    breakdowns
      .filter((b) => b.status !== 'resolved')
      .forEach((b) => {
        const v = vehicles.find((x) => x.id === b.vehicle_id);
        items.push({
          id: `brk-${b.id}`,
          severity: 'critical',
          title: `${v?.registration_number || 'Truck'} Breakdown`,
          detail: b.location,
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
          title: `${v.registration_number} ZINARA ${lic.label}`,
          detail: v.make_model,
          vehicleId: v.id,
        });
      }
      if (ins.tone === 'expired' || ins.tone === 'warn') {
        items.push({
          id: `ins-${v.id}`,
          severity: ins.tone === 'expired' ? 'critical' : 'warning',
          title: `${v.registration_number} Insurance ${ins.label}`,
          detail: v.make_model,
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
                ? `${v.registration_number} Service Overdue`
                : `${v.registration_number} Service in ${remaining.toLocaleString()} km`,
            detail: `Odometer ${v.current_odometer_km.toLocaleString()} km`,
            vehicleId: v.id,
          });
        }
      }
    });

    return items.sort((a, b) => (a.severity === 'critical' ? -1 : 1) - (b.severity === 'critical' ? -1 : 1));
  }, [vehicles, breakdowns]);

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

  // Determine where the selected truck currently sits in the operational flow
  const currentFlowStep = !selectedVehicle
    ? 0
    : selectedVehicle.status === 'breakdown' || selectedVehicle.status === 'maintenance'
      ? 3
      : selectedVehicle.status === 'in_transit' || selectedVehicle.status === 'allocated'
        ? 1
        : 0;

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
      {/* LEFT: CLEAN LIVE FLEET ROSTER */}
      <section className="flex flex-col overflow-hidden rounded-xl border border-slate-300/85 bg-[#f4f8fc] shadow-sm xl:col-span-5">
        <div className="bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-white">Live Fleet Board</h2>
              <p className="text-[11px] text-slate-300/85">Click a truck to inspect or act on its next step</p>
            </div>
            <span className="rounded-full border border-teal-400/30 bg-teal-400/15 px-2.5 py-0.5 font-mono text-xs font-bold text-teal-200">
              {filteredVehicles.length} / {vehicles.length}
            </span>
          </div>

          <div className="mt-2.5 flex flex-wrap gap-1">
            {[
              { k: 'all', l: `All (${statusCounts.all})` },
              { k: 'on_road', l: `On Road (${statusCounts.on_road})` },
              { k: 'available', l: `Ready (${statusCounts.available})` },
              { k: 'maintenance', l: `Shop (${statusCounts.maintenance})` },
              { k: 'breakdown', l: `Brk (${statusCounts.breakdown})` },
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

        <div className="max-h-[590px] flex-1 divide-y divide-slate-200/80 overflow-y-auto">
          {filteredVehicles.length === 0 ? (
            <div className="px-4 py-12 text-center text-xs text-slate-500">
              No vehicles match this filter.
            </div>
          ) : (
            filteredVehicles.map((v) => {
              const badge = STATUS_BADGE[v.status] || STATUS_BADGE.available;
              const activeTrip = activeAllocationByVehicle.get(v.id);
              const activeDisp = activeDispatchByPlate.get(
                v.registration_number.replace(/\s+/g, '').toUpperCase()
              );
              const isSelected = selectedVehicle?.id === v.id;
              const odo = Number(v.current_odometer_km || 0);

              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => onSelectVehicle(v.id)}
                  className={`block w-full px-4 py-3 text-left transition ${
                    isSelected
                      ? 'border-l-4 border-l-teal-600 bg-[#e2edf8]'
                      : 'border-l-4 border-l-transparent bg-[#f8fbfe] hover:bg-[#ebf3fb]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${badge.dot}`} />
                      <span className="font-mono text-sm font-extrabold text-slate-900">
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
                    <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.pill}`}>
                      {badge.label}
                    </span>
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span className="truncate">
                      {v.make_model} · <strong className="font-semibold text-slate-700">{v.assigned_driver_name || 'Unassigned'}</strong>
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] text-slate-400">
                      {odo > 0 ? `${odo.toLocaleString()} km` : 'Odo unset'}
                    </span>
                  </div>

                  {(activeTrip || activeDisp) && (
                    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] text-sky-900">
                      <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold truncate">
                        <Navigation className="h-3 w-3 shrink-0 text-sky-600" />
                        <span className="truncate">
                          {activeTrip ? activeTrip.destination : `D-Note → ${activeDisp?.destination}`}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[10px] font-bold text-sky-700">
                        {activeTrip
                          ? `${activeTrip.planned_tonnage} t`
                          : `${(Number(activeDisp?.total_weight || 0) / 1000).toFixed(1)} t`}
                      </span>
                    </div>
                  )}
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* RIGHT: SPACIOUS SELECTED TRUCK WORKSPACE WITH STEP-BY-STEP FLOW */}
      <div className="flex flex-col gap-4 xl:col-span-7">
        {selectedVehicle && (
          <section className="flex flex-1 flex-col overflow-hidden rounded-xl border border-slate-300/85 bg-[#f8fbfe] shadow-sm">
            {/* Dark Executive Vehicle Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-5 py-3.5 text-white">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-teal-400/30 bg-teal-500/15 text-teal-300">
                  <Truck className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-mono text-base font-black tracking-tight text-white">
                      {selectedVehicle.registration_number}
                    </h3>
                    <span className="rounded-full border border-white/15 bg-white/10 px-2 py-0.5 text-[10px] font-bold uppercase text-teal-200">
                      {(STATUS_BADGE[selectedVehicle.status] || STATUS_BADGE.available).label}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300">
                    {selectedVehicle.make_model} · {selectedVehicle.capacity_tons} t ·{' '}
                    <span className="font-semibold text-white">
                      {selectedVehicle.assigned_driver_name || 'No driver assigned'}
                    </span>
                  </p>
                </div>
              </div>

              {/* Primary Next Step + Clean Secondary Actions */}
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedActiveTrip ? (
                  <button
                    type="button"
                    onClick={() => onCompleteTrip(selectedActiveTrip)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-400 px-3.5 py-2 text-xs font-extrabold text-slate-950 transition hover:bg-emerald-300"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Complete Trip
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onDispatchTruck(selectedVehicle)}
                    disabled={selectedVehicle.status === 'breakdown' || selectedVehicle.status === 'maintenance'}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-teal-400 px-3.5 py-2 text-xs font-extrabold text-slate-950 transition hover:bg-teal-300 disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5" /> Dispatch Truck
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onLogService(selectedVehicle)}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-2 text-xs font-semibold text-white hover:bg-white/20"
                >
                  <Wrench className="h-3.5 w-3.5 text-amber-300" /> Service
                </button>
                <button
                  type="button"
                  onClick={() => onReportBreakdown(selectedVehicle)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-400/30 bg-rose-500/15 px-2.5 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
                >
                  <AlertTriangle className="h-3.5 w-3.5" /> Breakdown
                </button>
                <button
                  type="button"
                  onClick={() => onEditVehicle(selectedVehicle)}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-2 text-xs font-semibold text-slate-200 hover:bg-white/20"
                >
                  <Edit2 className="h-3.5 w-3.5" /> Edit
                </button>
              </div>
            </div>

            {/* Guided Truck Lifecycle Strip (shows clean flow from Ready → On Road → Return & Fuel → Workshop) */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-[#eaf1f8] px-5 py-2.5 text-[11px]">
              <div className="flex flex-wrap items-center gap-2">
                {[
                  { step: 0, label: '1. Ready in Yard' },
                  { step: 1, label: '2. On Road / Trip' },
                  { step: 2, label: '3. Return & Fuel' },
                  { step: 3, label: '4. Service / Recovery' },
                ].map((s, idx) => (
                  <span key={s.step} className="inline-flex items-center gap-1.5">
                    <span
                      className={`rounded-full px-2.5 py-0.5 font-bold ${
                        currentFlowStep === s.step
                          ? 'bg-[#0d1f35] text-teal-300'
                          : 'bg-white text-slate-500 border border-slate-200'
                      }`}
                    >
                      {s.label}
                    </span>
                    {idx < 3 && <ArrowRight className="h-3 w-3 text-slate-400" />}
                  </span>
                ))}
              </div>
              <span className="font-mono text-[11px] font-bold text-slate-700">
                {Number(selectedVehicle.current_odometer_km || 0) > 0
                  ? `${Number(selectedVehicle.current_odometer_km).toLocaleString()} km`
                  : 'Odometer not set'}
              </span>
            </div>

            {/* Active Trip Callout (only when on road) */}
            {selectedActiveTrip && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-200 bg-sky-50 px-5 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-sky-950">
                  <span className="rounded-full bg-sky-600 px-2 py-0.5 text-[10px] font-bold uppercase text-white">
                    In Transit
                  </span>
                  <span className="font-mono font-bold">{selectedActiveTrip.allocation_number}</span>
                  <ArrowRight className="h-3.5 w-3.5 text-sky-500" />
                  <span className="font-bold">{selectedActiveTrip.destination}</span>
                  <span className="text-sky-700">
                    ({selectedActiveTrip.planned_tonnage} t · {formatFleetDateTime(selectedActiveTrip.dispatch_time || selectedActiveTrip.created_at)})
                  </span>
                </div>
                {selectedActiveTrip.fuel_issued_liters ? (
                  <span className="font-mono font-bold text-teal-800">
                    Fuel: {selectedActiveTrip.fuel_issued_liters} L (${selectedActiveTrip.fuel_cost_usd || 0})
                  </span>
                ) : null}
              </div>
            )}

            {/* Clean Sub-Tabs inside Dossier (eliminates clutter!) */}
            <div className="flex items-center justify-between border-b border-slate-200 bg-white px-5 pt-2">
              <div className="flex gap-1">
                {[
                  { k: 'movements' as const, l: `Movements (${selectedMovements.length})` },
                  { k: 'fuel_service' as const, l: `Fuel & Service (${selectedFuelLogs.length + selectedMaint.length})` },
                  { k: 'compliance' as const, l: 'Compliance & Specs' },
                ].map((t) => (
                  <button
                    key={t.k}
                    type="button"
                    onClick={() => setDossierTab(t.k)}
                    className={`border-b-2 px-3 py-2 text-xs font-bold transition ${
                      dossierTab === t.k
                        ? 'border-teal-600 text-teal-800'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {t.l}
                  </button>
                ))}
              </div>
              {dossierTab === 'fuel_service' && (
                <button
                  type="button"
                  onClick={onOpenFuelTab}
                  className="text-xs font-bold text-teal-700 hover:underline"
                >
                  Log Diesel →
                </button>
              )}
            </div>

            {/* Sub-Tab Body */}
            <div className="flex-1 p-5">
              {dossierTab === 'movements' && (
                selectedMovements.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white py-12 text-center">
                    <Navigation className="mb-2 h-6 w-6 text-slate-300" />
                    <p className="text-xs font-bold text-slate-600">No trips or weighbridge loads recorded for this truck yet</p>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Click <strong>Dispatch Truck</strong> above or assign this plate on Dispatch / Weighbridge.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {selectedMovements.map((m) => {
                      const pill =
                        m.kind === 'inbound'
                          ? 'bg-amber-100 text-amber-800'
                          : m.kind === 'outbound'
                            ? 'bg-teal-100 text-teal-800'
                            : 'bg-sky-100 text-sky-800';
                      const label = m.kind === 'inbound' ? 'IN WB' : m.kind === 'outbound' ? 'OUT D-NOTE' : 'TRIP';
                      const row = (
                        <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 text-xs transition hover:border-teal-400">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase ${pill}`}>
                                {label}
                              </span>
                              <p className="truncate font-bold text-slate-900">{m.title}</p>
                            </div>
                            <p className="mt-0.5 truncate text-[11px] text-slate-500">{m.sub}</p>
                          </div>
                          <div className="shrink-0 text-right">
                            <span className="block font-mono text-[11px] font-bold text-slate-700">{m.ref}</span>
                            <span className="text-[10.5px] text-slate-400">{m.date}</span>
                          </div>
                        </div>
                      );
                      return m.to ? (
                        <Link key={m.id} to={m.to} className="block">
                          {row}
                        </Link>
                      ) : (
                        <div key={m.id}>{row}</div>
                      );
                    })}
                  </div>
                )
              )}

              {dossierTab === 'fuel_service' && (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div>
                    <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">Diesel Logs</p>
                    {selectedFuelLogs.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-slate-300 bg-white py-8 text-center text-xs text-slate-400">
                        No diesel logs yet.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {selectedFuelLogs.map((f) => (
                          <div key={f.id} className="flex items-center justify-between rounded-xl border border-amber-200/80 bg-white px-3 py-2 text-xs">
                            <div className="flex items-center gap-2 min-w-0">
                              <Fuel className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                              <div className="min-w-0">
                                <p className="font-bold text-slate-900">
                                  {f.litres_issued} L · ${Number(f.total_cost_usd || 0).toFixed(2)}
                                </p>
                                <p className="truncate text-[10.5px] text-slate-500">
                                  {f.route_or_branch || 'Yard'}{f.actual_kml ? ` · ${f.actual_kml} km/L` : ''}
                                </p>
                              </div>
                            </div>
                            <span className="font-mono text-[10.5px] text-slate-400">{f.log_date}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div>
                    <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">Workshop History</p>
                    {selectedMaint.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-slate-300 bg-white py-8 text-center text-xs text-slate-400">
                        No workshop jobs yet.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {selectedMaint.map((m) => (
                          <div key={m.id} className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs">
                            <div className="flex items-center gap-2 min-w-0">
                              <Wrench className="h-3.5 w-3.5 shrink-0 text-slate-600" />
                              <div className="min-w-0">
                                <p className="truncate font-bold text-slate-900">{m.description}</p>
                                <p className="text-[10.5px] text-slate-500">
                                  ${Number(m.cost_usd || 0).toFixed(2)} · {m.status.replace('_', ' ')}
                                </p>
                              </div>
                            </div>
                            <span className="font-mono text-[10.5px] text-slate-400">{m.service_date}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {dossierTab === 'compliance' && (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">ZINARA / Road Disc</p>
                    <p className="mt-1 text-sm font-extrabold text-slate-900">
                      {getExpiryMeta(selectedVehicle.license_expiry_date).label}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Insurance Cover</p>
                    <p className="mt-1 text-sm font-extrabold text-slate-900">
                      {getExpiryMeta(selectedVehicle.insurance_expiry_date).label}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Next Service Due</p>
                    <p className="mt-1 font-mono text-sm font-extrabold text-slate-900">
                      {selectedVehicle.next_service_due_km
                        ? `${selectedVehicle.next_service_due_km.toLocaleString()} km`
                        : 'Not set'}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Tank &amp; Target</p>
                    <p className="mt-1 font-mono text-sm font-extrabold text-slate-900">
                      {selectedVehicle.fuel_tank_capacity_l ? `${selectedVehicle.fuel_tank_capacity_l} L` : '—'} ·{' '}
                      {selectedVehicle.avg_fuel_consumption_kml ? `${selectedVehicle.avg_fuel_consumption_kml} km/L` : '—'}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5 sm:col-span-2">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Assigned Driver</p>
                    <p className="mt-1 flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
                      <User className="h-4 w-4 text-teal-600" />
                      {selectedVehicle.assigned_driver_name || 'Unassigned'}
                      {selectedVehicle.driver_phone ? (
                        <span className="font-mono text-xs font-medium text-slate-500">· {selectedVehicle.driver_phone}</span>
                      ) : null}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {/* Bottom Clean Operational Strip: Alerts Summary + Jump to Full Analytics */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={onOpenComplianceTab}
            className="flex items-center justify-between gap-3 rounded-xl border border-slate-300/85 bg-[#f8fbfe] px-4 py-3 text-left shadow-xs transition hover:border-teal-400"
          >
            <div className="flex items-center gap-3">
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  fleetAlerts.length > 0 ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'
                }`}
              >
                {fleetAlerts.length > 0 ? <ShieldAlert className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
              </span>
              <div>
                <p className="text-xs font-extrabold text-slate-900">
                  {fleetAlerts.length > 0
                    ? `${fleetAlerts.length} Fleet Compliance / Service Alert${fleetAlerts.length === 1 ? '' : 's'}`
                    : 'All Trucks Compliant & Healthy'}
                </p>
                <p className="text-[11px] text-slate-500">ZINARA discs, insurance &amp; service intervals</p>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
          </button>

          <button
            type="button"
            onClick={onOpenAnalyticsTab}
            className="flex items-center justify-between gap-3 rounded-xl border border-slate-300/85 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-left text-white shadow-xs transition hover:border-teal-400"
          >
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-500/20 text-teal-300">
                <BarChart3 className="h-4 w-4" />
              </span>
              <div>
                <p className="text-xs font-extrabold text-white">Open Fleet Performance &amp; Analytics</p>
                <p className="text-[11px] text-slate-300">Tonnage charts, cost/tonne, routes &amp; fuel burn</p>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-teal-300" />
          </button>
        </div>
      </div>
    </div>
  );
}
