import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Fuel,
  Navigation,
  Play,
  Printer,
  Scale,
  Truck,
} from 'lucide-react';
import type { FleetAllocation, FleetVehicle } from '../../types/database';
import type { LiveDispatchSummary, LiveWeighbridgeSummary } from './HyperfeedsFleetIntelligence';
import { formatFleetDate, formatFleetDateTime } from './FleetControlTower';

interface Props {
  allocations: FleetAllocation[];
  vehicles: FleetVehicle[];
  liveDispatches: LiveDispatchSummary[];
  liveWeighbridgeTickets: LiveWeighbridgeSummary[];
  search: string;
  onNewAllocation: () => void;
  onCompleteTrip: (allocation: FleetAllocation) => void;
}

const ALLOC_TYPE_LABEL: Record<string, string> = {
  dispatch_delivery: 'Feed Delivery',
  material_transfer: 'RM Haulage',
  branch_transfer: 'Branch Transfer',
  raw_material_collection: 'RM Collection',
  local_delivery: 'Local Run',
};

export default function FleetTripsPanel({
  allocations,
  vehicles,
  liveDispatches,
  liveWeighbridgeTickets,
  search,
  onNewAllocation,
  onCompleteTrip,
}: Props) {
  const [movementView, setMovementView] = useState<'allocations' | 'outbound' | 'inbound'>('allocations');
  const [tripStatusFilter, setTripStatusFilter] = useState<'all' | 'active' | 'returned'>('all');
  const [wbFilter, setWbFilter] = useState<'fleet' | 'all'>('all');

  const vehicleMap = useMemo(() => new Map(vehicles.map((v) => [v.id, v])), [vehicles]);

  const filteredAllocations = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allocations.filter((a) => {
      if (tripStatusFilter === 'active' && !['in_transit', 'allocated'].includes(a.status)) return false;
      if (tripStatusFilter === 'returned' && a.status !== 'returned' && a.status !== 'delivered') return false;
      if (!q) return true;
      const veh = a.vehicles || vehicleMap.get(a.vehicle_id);
      return (
        a.allocation_number.toLowerCase().includes(q) ||
        a.destination.toLowerCase().includes(q) ||
        (a.driver_name || '').toLowerCase().includes(q) ||
        (veh?.registration_number || '').toLowerCase().includes(q) ||
        (a.reference_order_number || '').toLowerCase().includes(q)
      );
    });
  }, [allocations, tripStatusFilter, search, vehicleMap]);

  const filteredDispatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return liveDispatches;
    return liveDispatches.filter(
      (d) =>
        d.dispatch_number.toLowerCase().includes(q) ||
        d.vehicle_number.toLowerCase().includes(q) ||
        d.driver_name.toLowerCase().includes(q) ||
        d.destination.toLowerCase().includes(q)
    );
  }, [liveDispatches, search]);

  const filteredWeighbridge = useMemo(() => {
    const q = search.trim().toLowerCase();
    return liveWeighbridgeTickets.filter((w) => {
      if (wbFilter === 'fleet' && !w.is_hyperfeeds_fleet) return false;
      if (!q) return true;
      return (
        w.ticket_no.toLowerCase().includes(q) ||
        w.vehicle_reg.toLowerCase().includes(q) ||
        w.driver_name.toLowerCase().includes(q) ||
        w.product_name.toLowerCase().includes(q) ||
        w.supplier_name.toLowerCase().includes(q)
      );
    });
  }, [liveWeighbridgeTickets, wbFilter, search]);

  const printTripSheet = (alloc: FleetAllocation) => {
    const veh = alloc.vehicles || vehicleMap.get(alloc.vehicle_id);
    const distance =
      alloc.end_odometer_km && alloc.start_odometer_km && alloc.end_odometer_km > alloc.start_odometer_km
        ? `${(alloc.end_odometer_km - alloc.start_odometer_km).toLocaleString()} km`
        : 'Pending return';
    const w = window.open('', '_blank', 'width=820,height=640');
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html><head><title>Trip Authority ${alloc.allocation_number}</title><style>
      body{font-family:system-ui,-apple-system,sans-serif;padding:28px;color:#0f172a}
      .hdr{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #0a192b;padding-bottom:14px;margin-bottom:20px}
      .brand{font-size:20px;font-weight:900;color:#0a192b;letter-spacing:.04em}
      .sub{font-size:11px;color:#475569;margin-top:2px}
      .ref{font-family:monospace;font-size:15px;font-weight:800;background:#e6eef7;padding:6px 12px;border-radius:6px}
      .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:20px}
      .box{border:1px solid #cbd5e1;border-radius:8px;padding:12px}
      .lbl{font-size:10px;font-weight:700;text-transform:uppercase;color:#64748b;letter-spacing:.08em}
      .val{font-size:14px;font-weight:700;margin-top:4px}
      .sigs{display:grid;grid-template-columns:1fr 1fr 1fr;gap:20px;margin-top:44px}
      .sig{border-top:1px solid #475569;padding-top:6px;font-size:11px;color:#475569}
    </style></head><body>
      <div class="hdr"><div><div class="brand">HYPERFEEDS ANIMAL FEEDS</div><div class="sub">FLEET DISPATCH &amp; FUEL TRIP AUTHORITY</div></div><div class="ref">${alloc.allocation_number}</div></div>
      <div class="grid">
        <div class="box"><div class="lbl">Vehicle</div><div class="val">${veh?.registration_number || '—'} · ${veh?.make_model || ''}</div></div>
        <div class="box"><div class="lbl">Driver</div><div class="val">${alloc.driver_name}${alloc.driver_phone ? ' · ' + alloc.driver_phone : ''}</div></div>
        <div class="box"><div class="lbl">Destination / Route</div><div class="val">${alloc.destination}</div></div>
        <div class="box"><div class="lbl">Trip Type &amp; Ref</div><div class="val">${ALLOC_TYPE_LABEL[alloc.allocation_type] || alloc.allocation_type}${alloc.reference_order_number ? ' · ' + alloc.reference_order_number : ''}</div></div>
        <div class="box"><div class="lbl">Load Tonnage</div><div class="val">${alloc.planned_tonnage || 0} t</div></div>
        <div class="box"><div class="lbl">Fuel Issued</div><div class="val">${alloc.fuel_issued_liters || 0} L ($${Number(alloc.fuel_cost_usd || 0).toFixed(2)})</div></div>
        <div class="box"><div class="lbl">Dispatch Time</div><div class="val">${formatFleetDateTime(alloc.dispatch_time || alloc.created_at)}</div></div>
        <div class="box"><div class="lbl">Odometer (Start / End / Dist)</div><div class="val">${Number(alloc.start_odometer_km || 0).toLocaleString()} / ${alloc.end_odometer_km ? Number(alloc.end_odometer_km).toLocaleString() : '—'} km (${distance})</div></div>
      </div>
      ${alloc.notes ? `<div class="box"><div class="lbl">Trip Instructions / Notes</div><div class="val" style="font-weight:500;font-size:12px">${alloc.notes}</div></div>` : ''}
      <div class="sigs"><div class="sig">Driver Signature</div><div class="sig">Fleet / Dispatch Officer</div><div class="sig">Security Gate Out / In</div></div>
      <script>window.onload=function(){window.print()}</script>
    </body></html>`);
    w.document.close();
  };

  return (
    <div className="space-y-4">
      {/* Clean Movement Stream Switcher (no endless stacked tables) */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-300/85 bg-[#f8fbfe] px-4 py-2.5 shadow-xs">
        <div className="inline-flex flex-wrap gap-1 rounded-lg bg-[#e6eef7] p-1 text-xs font-bold">
          <button
            type="button"
            onClick={() => setMovementView('allocations')}
            className={`rounded-md px-3 py-1.5 transition ${
              movementView === 'allocations' ? 'bg-[#0d1f35] text-teal-300 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            1. Fleet Trips ({allocations.length})
          </button>
          <button
            type="button"
            onClick={() => setMovementView('outbound')}
            className={`rounded-md px-3 py-1.5 transition ${
              movementView === 'outbound' ? 'bg-[#0d1f35] text-teal-300 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            2. Outbound D-Notes ({liveDispatches.length})
          </button>
          <button
            type="button"
            onClick={() => setMovementView('inbound')}
            className={`rounded-md px-3 py-1.5 transition ${
              movementView === 'inbound' ? 'bg-[#0d1f35] text-amber-300 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            3. Inbound Weighbridge ({liveWeighbridgeTickets.length})
          </button>
        </div>

        <button
          type="button"
          onClick={onNewAllocation}
          className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-teal-700"
        >
          <Play className="h-3.5 w-3.5" /> Dispatch New Trip
        </button>
      </div>

      {/* 1. Fleet Trip Allocations */}
      {movementView === 'allocations' && (
      <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-[0_10px_26px_-12px_rgba(10,25,43,0.22)]">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
          <div className="flex items-center gap-2.5">
            <Navigation className="h-4 w-4 text-teal-300" />
            <div>
              <h2 className="text-sm font-bold text-white">Fleet Trip Allocations &amp; Movements</h2>
              <p className="text-[11px] text-slate-300/85">
                Dispatch trucks, track fuel issued, record return odometer, and print trip authority sheets
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg bg-white/10 p-0.5 text-[11px] font-bold">
              {(
                [
                  { k: 'all', l: `All (${allocations.length})` },
                  { k: 'active', l: `On Road (${allocations.filter((a) => ['in_transit', 'allocated'].includes(a.status)).length})` },
                  { k: 'returned', l: `Completed (${allocations.filter((a) => ['returned', 'delivered'].includes(a.status)).length})` },
                ] as const
              ).map((t) => (
                <button
                  key={t.k}
                  type="button"
                  onClick={() => setTripStatusFilter(t.k)}
                  className={`rounded-md px-2.5 py-1 transition ${
                    tripStatusFilter === t.k ? 'bg-teal-400 text-slate-950' : 'text-slate-200 hover:text-white'
                  }`}
                >
                  {t.l}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={onNewAllocation}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-400 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-teal-300"
            >
              <Play className="h-3.5 w-3.5" /> New Trip
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-[#e6eef7] text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                <th className="px-4 py-2.5">Trip Ref</th>
                <th className="px-4 py-2.5">Truck &amp; Driver</th>
                <th className="px-4 py-2.5">Route / Destination</th>
                <th className="px-4 py-2.5 text-right">Load</th>
                <th className="px-4 py-2.5 text-right">Distance</th>
                <th className="px-4 py-2.5 text-right">Fuel Issued</th>
                <th className="px-4 py-2.5">Dispatched</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {filteredAllocations.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-400">
                    No fleet trips match this filter. Click <strong>New Trip</strong> to dispatch a truck.
                  </td>
                </tr>
              ) : (
                filteredAllocations.map((alloc) => {
                  const veh = alloc.vehicles || vehicleMap.get(alloc.vehicle_id);
                  const isActive = ['in_transit', 'allocated'].includes(alloc.status);
                  const distanceKm =
                    alloc.end_odometer_km &&
                    alloc.start_odometer_km &&
                    alloc.end_odometer_km > alloc.start_odometer_km
                      ? alloc.end_odometer_km - alloc.start_odometer_km
                      : null;
                  return (
                    <tr
                      key={alloc.id}
                      className="odd:bg-[#f9fbfd] even:bg-[#eff5fb] transition hover:bg-teal-50/50"
                    >
                      <td className="px-4 py-2.5">
                        <span className="block font-mono font-bold text-slate-900">
                          {alloc.allocation_number}
                        </span>
                        <span className="text-[10px] text-slate-500">
                          {ALLOC_TYPE_LABEL[alloc.allocation_type] || alloc.allocation_type}
                          {alloc.reference_order_number ? ` · ${alloc.reference_order_number}` : ''}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="block font-mono font-extrabold text-slate-900">
                          {veh?.registration_number || '—'}
                        </span>
                        <span className="text-[11px] text-slate-600">{alloc.driver_name}</span>
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-slate-800">
                        {alloc.destination}
                        {alloc.notes && (
                          <span className="block max-w-[220px] truncate text-[10px] font-normal text-slate-500">
                            {alloc.notes}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900">
                        {alloc.planned_tonnage || 0} t
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-slate-700">
                        {distanceKm ? `${distanceKm.toLocaleString()} km` : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono">
                        {alloc.fuel_issued_liters ? (
                          <span className="font-bold text-teal-800">
                            {alloc.fuel_issued_liters} L{' '}
                            <span className="text-[10px] font-medium text-slate-500">
                              (${Number(alloc.fuel_cost_usd || 0).toFixed(0)})
                            </span>
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap text-slate-600">
                        <span className="block">{formatFleetDateTime(alloc.dispatch_time || alloc.created_at)}</span>
                        {alloc.actual_return_time && (
                          <span className="text-[10px] text-emerald-700">
                            Returned: {formatFleetDateTime(alloc.actual_return_time)}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                            isActive
                              ? 'border-sky-200 bg-sky-50 text-sky-800'
                              : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          }`}
                        >
                          {isActive ? 'On Road' : 'Completed'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center justify-end gap-1.5">
                          {isActive && (
                            <button
                              type="button"
                              onClick={() => onCompleteTrip(alloc)}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-800 transition hover:bg-emerald-100"
                            >
                              <CheckCircle2 className="h-3 w-3" /> Complete
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => printTripSheet(alloc)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-100"
                            title="Print Trip Authority"
                          >
                            <Printer className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {/* 2. Live Outbound Dispatch Orders (Synced from Dispatch Hub) */}
      {movementView === 'outbound' && (
      <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-[0_10px_26px_-12px_rgba(10,25,43,0.22)]">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-2.5 text-white">
          <div className="flex items-center gap-2">
            <Truck className="h-4 w-4 text-teal-300" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-white">
              Live Outbound Dispatch Notes (Synced from Dispatch Hub)
            </h3>
          </div>
          <div className="flex items-center gap-3">
            <span className="rounded-full bg-white/10 px-2.5 py-0.5 font-mono text-[11px] font-bold text-teal-200">
              {filteredDispatches.length} D-Notes
            </span>
            <Link
              to="/dispatch"
              className="inline-flex items-center gap-1 text-xs font-semibold text-teal-300 hover:underline"
            >
              Open Dispatch Hub <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-[#e6eef7] text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                <th className="px-4 py-2.5">Dispatch #</th>
                <th className="px-4 py-2.5">Date</th>
                <th className="px-4 py-2.5">Truck &amp; Driver</th>
                <th className="px-4 py-2.5">Branch / Customer</th>
                <th className="px-4 py-2.5">Fleet Type</th>
                <th className="px-4 py-2.5 text-right">Load (t)</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Open</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {filteredDispatches.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                    No outbound dispatch orders recorded yet.
                  </td>
                </tr>
              ) : (
                filteredDispatches.slice(0, 25).map((d) => (
                  <tr key={d.id} className="odd:bg-[#f9fbfd] even:bg-[#eff5fb] hover:bg-teal-50/50">
                    <td className="px-4 py-2 font-mono font-bold text-slate-900">
                      <Link
                        to={`/dispatch?dispatchId=${encodeURIComponent(d.id)}`}
                        className="hover:text-teal-700 hover:underline"
                      >
                        {d.dispatch_number}
                      </Link>
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap text-slate-600">
                      {formatFleetDate(d.dispatch_date)}
                    </td>
                    <td className="px-4 py-2">
                      <span className="font-mono font-bold text-slate-900">{d.vehicle_number}</span>
                      <span className="ml-1.5 text-slate-500">{d.driver_name}</span>
                    </td>
                    <td className="px-4 py-2 font-semibold text-slate-800">{d.destination}</td>
                    <td className="px-4 py-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          d.is_hired_truck
                            ? 'bg-violet-100 text-violet-800'
                            : 'bg-teal-100 text-teal-800'
                        }`}
                      >
                        {d.is_hired_truck ? 'Hired Carrier' : 'Hyperfeeds Fleet'}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right font-mono font-bold text-slate-900">
                      {(Number(d.total_weight || 0) / 1000).toFixed(2)} t
                    </td>
                    <td className="px-4 py-2">
                      <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                        {d.status.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right">
                      <Link
                        to={`/dispatch?dispatchId=${encodeURIComponent(d.id)}`}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-teal-700 hover:underline"
                      >
                        View <ExternalLink className="h-3 w-3" />
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {/* 3. Inbound Raw-Material Haulage (Synced from Weighbridge) */}
      {movementView === 'inbound' && (
      <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-[0_10px_26px_-12px_rgba(10,25,43,0.22)]">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-[#0a192b] via-[#10243b] to-[#1a2e44] px-4 py-2.5 text-white border-b-2 border-amber-400/80">
          <div className="flex items-center gap-2">
            <Scale className="h-4 w-4 text-amber-300" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-white">
              Inbound Raw-Material Haulage (Synced from Weighbridge)
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg bg-white/10 p-0.5 text-[10.5px] font-bold">
              <button
                type="button"
                onClick={() => setWbFilter('all')}
                className={`rounded-md px-2 py-0.5 ${wbFilter === 'all' ? 'bg-amber-400 text-slate-950' : 'text-slate-200 hover:text-white'}`}
              >
                All Inbound ({liveWeighbridgeTickets.length})
              </button>
              <button
                type="button"
                onClick={() => setWbFilter('fleet')}
                className={`rounded-md px-2 py-0.5 ${wbFilter === 'fleet' ? 'bg-teal-400 text-slate-950' : 'text-slate-200 hover:text-white'}`}
              >
                Hyperfeeds Fleet ({liveWeighbridgeTickets.filter((w) => w.is_hyperfeeds_fleet).length})
              </button>
            </div>
            <Link
              to="/weigh-bridge"
              className="inline-flex items-center gap-1 text-xs font-semibold text-amber-300 hover:underline"
            >
              Open Weighbridge <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-[#e6eef7] text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                <th className="px-4 py-2.5">Ticket #</th>
                <th className="px-4 py-2.5">Date</th>
                <th className="px-4 py-2.5">Truck &amp; Driver</th>
                <th className="px-4 py-2.5">Material &amp; Supplier</th>
                <th className="px-4 py-2.5">Fleet Type</th>
                <th className="px-4 py-2.5 text-right">Net Mass (t)</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Open</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {filteredWeighbridge.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                    No weighbridge inbound movements match this filter.
                  </td>
                </tr>
              ) : (
                filteredWeighbridge.slice(0, 25).map((w) => (
                  <tr key={w.id} className="odd:bg-[#f9fbfd] even:bg-[#eff5fb] hover:bg-amber-50/40">
                    <td className="px-4 py-2 font-mono font-bold text-slate-900">
                      <Link
                        to={`/weigh-bridge?ticketId=${encodeURIComponent(w.id)}`}
                        className="hover:text-teal-700 hover:underline"
                      >
                        {w.ticket_no}
                      </Link>
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap text-slate-600">
                      {formatFleetDateTime(w.created_at)}
                    </td>
                    <td className="px-4 py-2">
                      <span className="font-mono font-bold text-slate-900">{w.vehicle_reg}</span>
                      <span className="ml-1.5 text-slate-500">{w.driver_name}</span>
                    </td>
                    <td className="px-4 py-2">
                      <span className="block font-semibold text-slate-800">{w.product_name}</span>
                      <span className="text-[10.5px] text-slate-500">{w.supplier_name}</span>
                    </td>
                    <td className="px-4 py-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          w.is_hyperfeeds_fleet
                            ? 'bg-teal-100 text-teal-800'
                            : w.transport_mode === 'company_hired'
                              ? 'bg-violet-100 text-violet-800'
                              : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {w.is_hyperfeeds_fleet
                          ? 'Hyperfeeds Fleet'
                          : w.transport_mode === 'company_hired'
                            ? 'Hired Carrier'
                            : 'Supplier Truck'}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right font-mono font-bold text-slate-900">
                      {(Number(w.nett_mass || 0) / 1000).toFixed(2)} t
                    </td>
                    <td className="px-4 py-2">
                      <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                        {w.status.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right">
                      <Link
                        to={`/weigh-bridge?ticketId=${encodeURIComponent(w.id)}`}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-teal-700 hover:underline"
                      >
                        View <ExternalLink className="h-3 w-3" />
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
      )}
    </div>
  );
}
