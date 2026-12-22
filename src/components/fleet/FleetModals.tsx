import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Fuel,
  Loader2,
  Play,
  Truck,
  Wrench,
  X,
} from 'lucide-react';
import type { FleetAllocation, FleetBreakdown, FleetVehicle } from '../../types/database';

/* ── Shared Modal Shell with Executive Navy Header ── */
function FleetModalShell({
  open,
  onClose,
  title,
  subtitle,
  icon,
  tone = 'navy',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  tone?: 'navy' | 'rose';
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-2xl flex flex-col">
        <div
          className={`flex items-center justify-between gap-3 px-5 py-4 text-white ${
            tone === 'rose'
              ? 'bg-gradient-to-r from-[#3b0a14] via-[#5c1120] to-[#7f1d1d]'
              : 'bg-gradient-to-r from-[#07111f] via-[#0c2036] to-[#0f3443]'
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/15 text-teal-300">
              {icon}
            </div>
            <div>
              <h2 className="text-base font-extrabold tracking-tight text-white">{title}</h2>
              <p className="text-xs text-slate-300">{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/15 bg-white/10 p-1.5 text-slate-200 transition hover:bg-white/20"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}

/* ── 1. Register / Edit Vehicle Modal ── */
export function VehicleModal({
  open,
  editingVehicle,
  onClose,
  onSave,
  saving,
}: {
  open: boolean;
  editingVehicle: FleetVehicle | null;
  onClose: () => void;
  onSave: (payload: any, editingId: string | null) => Promise<void>;
  saving: boolean;
}) {
  const [form, setForm] = useState({
    registration_number: '',
    make_model: '',
    vehicle_type: 'horse_trailer',
    ownership: 'owned',
    capacity_tons: '30',
    current_odometer_km: '0',
    status: 'available',
    assigned_driver_name: '',
    driver_phone: '',
    fuel_tank_capacity_l: '600',
    avg_fuel_consumption_kml: '2.4',
    service_interval_km: '15000',
    next_service_due_km: '',
    license_expiry_date: '',
    insurance_expiry_date: '',
    transporter_vendor_name: '',
    hire_rate_per_ton: '',
  });

  useEffect(() => {
    if (!open) return;
    if (editingVehicle) {
      setForm({
        registration_number: editingVehicle.registration_number || '',
        make_model: editingVehicle.make_model || '',
        vehicle_type: editingVehicle.vehicle_type || 'horse_trailer',
        ownership: editingVehicle.ownership || 'owned',
        capacity_tons: String(editingVehicle.capacity_tons ?? 30),
        current_odometer_km: String(editingVehicle.current_odometer_km ?? 0),
        status: editingVehicle.status || 'available',
        assigned_driver_name: editingVehicle.assigned_driver_name || '',
        driver_phone: editingVehicle.driver_phone || '',
        fuel_tank_capacity_l: String(editingVehicle.fuel_tank_capacity_l ?? ''),
        avg_fuel_consumption_kml: String(editingVehicle.avg_fuel_consumption_kml ?? ''),
        service_interval_km: String(editingVehicle.service_interval_km ?? 15000),
        next_service_due_km: String(editingVehicle.next_service_due_km ?? ''),
        license_expiry_date: editingVehicle.license_expiry_date || '',
        insurance_expiry_date: editingVehicle.insurance_expiry_date || '',
        transporter_vendor_name: editingVehicle.transporter_vendor_name || '',
        hire_rate_per_ton: String(editingVehicle.hire_rate_per_ton ?? ''),
      });
    } else {
      setForm({
        registration_number: '',
        make_model: '',
        vehicle_type: 'horse_trailer',
        ownership: 'owned',
        capacity_tons: '30',
        current_odometer_km: '0',
        status: 'available',
        assigned_driver_name: '',
        driver_phone: '',
        fuel_tank_capacity_l: '600',
        avg_fuel_consumption_kml: '2.4',
        service_interval_km: '15000',
        next_service_due_km: '',
        license_expiry_date: '',
        insurance_expiry_date: '',
        transporter_vendor_name: '',
        hire_rate_per_ton: '',
      });
    }
  }, [open, editingVehicle]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSave(
      {
        registration_number: form.registration_number.trim().toUpperCase(),
        make_model: form.make_model.trim(),
        vehicle_type: form.vehicle_type,
        ownership: form.ownership,
        capacity_tons: Number(form.capacity_tons || 0),
        current_odometer_km: Number(form.current_odometer_km || 0),
        status: form.status,
        assigned_driver_name: form.assigned_driver_name.trim() || null,
        driver_phone: form.driver_phone.trim() || null,
        fuel_tank_capacity_l: form.fuel_tank_capacity_l ? Number(form.fuel_tank_capacity_l) : null,
        avg_fuel_consumption_kml: form.avg_fuel_consumption_kml ? Number(form.avg_fuel_consumption_kml) : null,
        service_interval_km: form.service_interval_km ? Number(form.service_interval_km) : null,
        next_service_due_km: form.next_service_due_km ? Number(form.next_service_due_km) : null,
        license_expiry_date: form.license_expiry_date || null,
        insurance_expiry_date: form.insurance_expiry_date || null,
        transporter_vendor_name: form.transporter_vendor_name.trim() || null,
        hire_rate_per_ton: form.hire_rate_per_ton ? Number(form.hire_rate_per_ton) : null,
      },
      editingVehicle?.id || null
    );
  };

  return (
    <FleetModalShell
      open={open}
      onClose={onClose}
      title={editingVehicle ? `Edit Vehicle · ${editingVehicle.registration_number}` : 'Register Fleet Vehicle'}
      subtitle="Vehicle master, assigned driver, service interval, and ZINARA / insurance compliance"
      icon={<Truck className="h-5 w-5" />}
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Registration Plate *</label>
            <input
              required
              value={form.registration_number}
              onChange={(e) => setForm({ ...form, registration_number: e.target.value })}
              placeholder="e.g. AGZ 1065"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono font-bold uppercase"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Make &amp; Model *</label>
            <input
              required
              value={form.make_model}
              onChange={(e) => setForm({ ...form, make_model: e.target.value })}
              placeholder="e.g. Shacman X3000"
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Vehicle Type</label>
            <select
              value={form.vehicle_type}
              onChange={(e) => setForm({ ...form, vehicle_type: e.target.value })}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
            >
              <option value="horse_trailer">Horse &amp; Trailer (30t+)</option>
              <option value="rigid_truck">Rigid Truck (4–15t)</option>
              <option value="flatbed">Flatbed</option>
              <option value="tipper">Bulk Tipper</option>
              <option value="van">Delivery Van / Pickup</option>
              <option value="hired_truck">Hired Carrier</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Ownership</label>
            <select
              value={form.ownership}
              onChange={(e) => setForm({ ...form, ownership: e.target.value })}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
            >
              <option value="owned">Hyperfeeds Owned</option>
              <option value="hired">Hired / Subcontracted</option>
              <option value="contracted">Dedicated Contract</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Payload Capacity (t)</label>
            <input
              type="number"
              step="0.5"
              value={form.capacity_tons}
              onChange={(e) => setForm({ ...form, capacity_tons: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Current Odometer (km)</label>
            <input
              type="number"
              value={form.current_odometer_km}
              onChange={(e) => setForm({ ...form, current_odometer_km: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Assigned Driver</label>
            <input
              value={form.assigned_driver_name}
              onChange={(e) => setForm({ ...form, assigned_driver_name: e.target.value })}
              placeholder="Full name"
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Driver Phone</label>
            <input
              value={form.driver_phone}
              onChange={(e) => setForm({ ...form, driver_phone: e.target.value })}
              placeholder="+263 77 ..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">ZINARA / License Expiry</label>
            <input
              type="date"
              value={form.license_expiry_date}
              onChange={(e) => setForm({ ...form, license_expiry_date: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Insurance Expiry</label>
            <input
              type="date"
              value={form.insurance_expiry_date}
              onChange={(e) => setForm({ ...form, insurance_expiry_date: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Target Fuel Efficiency (km/L)</label>
            <input
              type="number"
              step="0.1"
              value={form.avg_fuel_consumption_kml}
              onChange={(e) => setForm({ ...form, avg_fuel_consumption_kml: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Next Service Due (km)</label>
            <input
              type="number"
              value={form.next_service_due_km}
              onChange={(e) => setForm({ ...form, next_service_due_km: e.target.value })}
              placeholder="e.g. 150000"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-4 py-2 text-xs font-bold text-white hover:bg-teal-700 disabled:opacity-60"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {editingVehicle ? 'Save Vehicle Changes' : 'Register Vehicle'}
          </button>
        </div>
      </form>
    </FleetModalShell>
  );
}

/* ── 2. Dispatch / Allocate Truck Modal ── */
export function DispatchTruckModal({
  open,
  vehicles,
  branches,
  preselectedVehicle,
  onClose,
  onSave,
  saving,
}: {
  open: boolean;
  vehicles: FleetVehicle[];
  branches: Array<{ id: string; name: string }>;
  preselectedVehicle: FleetVehicle | null;
  onClose: () => void;
  onSave: (payload: any) => Promise<void>;
  saving: boolean;
}) {
  const [form, setForm] = useState({
    vehicle_id: '',
    driver_name: '',
    driver_phone: '',
    allocation_type: 'dispatch_delivery',
    reference_order_number: '',
    destination: '',
    planned_tonnage: '30',
    start_odometer_km: '0',
    fuel_issued_liters: '',
    price_per_litre: '1.55',
    notes: '',
  });

  useEffect(() => {
    if (!open) return;
    const v = preselectedVehicle || vehicles.find((x) => x.status === 'available') || vehicles[0];
    setForm({
      vehicle_id: v?.id || '',
      driver_name: v?.assigned_driver_name || '',
      driver_phone: v?.driver_phone || '',
      allocation_type: 'dispatch_delivery',
      reference_order_number: '',
      destination: '',
      planned_tonnage: String(v?.capacity_tons || 30),
      start_odometer_km: String(v?.current_odometer_km || 0),
      fuel_issued_liters: '',
      price_per_litre: '1.55',
      notes: '',
    });
  }, [open, preselectedVehicle, vehicles]);

  const fuelCost = Math.round(Number(form.fuel_issued_liters || 0) * Number(form.price_per_litre || 0) * 100) / 100;

  const handleVehicleChange = (id: string) => {
    const v = vehicles.find((x) => x.id === id);
    setForm((prev) => ({
      ...prev,
      vehicle_id: id,
      driver_name: v?.assigned_driver_name || prev.driver_name,
      driver_phone: v?.driver_phone || prev.driver_phone,
      planned_tonnage: v?.capacity_tons ? String(v.capacity_tons) : prev.planned_tonnage,
      start_odometer_km: v?.current_odometer_km ? String(v.current_odometer_km) : prev.start_odometer_km,
    }));
  };

  return (
    <FleetModalShell
      open={open}
      onClose={onClose}
      title="Dispatch Truck / Create Trip"
      subtitle="Assign a Hyperfeeds truck, route, load tonnage, and fuel authorization"
      icon={<Play className="h-5 w-5" />}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await onSave({ ...form, fuel_cost_usd: fuelCost });
        }}
        className="space-y-4 text-xs"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Select Truck *</label>
            <select
              required
              value={form.vehicle_id}
              onChange={(e) => handleVehicleChange(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold"
            >
              <option value="">Choose truck...</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id} disabled={v.status === 'breakdown' || v.status === 'maintenance'}>
                  {v.registration_number} — {v.make_model} ({v.capacity_tons}t · {v.status.replace('_', ' ')})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Driver Name *</label>
            <input
              required
              value={form.driver_name}
              onChange={(e) => setForm({ ...form, driver_name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Trip Purpose</label>
            <select
              value={form.allocation_type}
              onChange={(e) => setForm({ ...form, allocation_type: e.target.value })}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
            >
              <option value="dispatch_delivery">Finished Feed Delivery</option>
              <option value="branch_transfer">Hyperfeeds Branch Transfer</option>
              <option value="material_transfer">Raw Material Haulage</option>
              <option value="raw_material_collection">Supplier RM Collection</option>
              <option value="local_delivery">Local Harare Run</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Destination / Route *</label>
            <input
              required
              list="hyperfeeds-branch-destinations"
              value={form.destination}
              onChange={(e) => setForm({ ...form, destination: e.target.value })}
              placeholder="Pick branch or type destination..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
            <datalist id="hyperfeeds-branch-destinations">
              {branches.map((b) => (
                <option key={b.id} value={b.name} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">D-Note / Order Ref</label>
            <input
              value={form.reference_order_number}
              onChange={(e) => setForm({ ...form, reference_order_number: e.target.value })}
              placeholder="e.g. HFDN-2026-0142"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Planned Load (t)</label>
            <input
              type="number"
              step="0.5"
              value={form.planned_tonnage}
              onChange={(e) => setForm({ ...form, planned_tonnage: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Departure Odometer (km)</label>
            <input
              type="number"
              value={form.start_odometer_km}
              onChange={(e) => setForm({ ...form, start_odometer_km: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Diesel Issued (Litres)</label>
            <input
              type="number"
              step="0.5"
              value={form.fuel_issued_liters}
              onChange={(e) => setForm({ ...form, fuel_issued_liters: e.target.value })}
              placeholder="0"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Fuel Rate ($/L) · Est. Cost</label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                step="0.01"
                value={form.price_per_litre}
                onChange={(e) => setForm({ ...form, price_per_litre: e.target.value })}
                className="w-24 rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
              />
              <span className="flex-1 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 font-mono font-bold text-teal-900">
                ${fuelCost.toFixed(2)}
              </span>
            </div>
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Trip Instructions / Cargo Notes</label>
            <textarea
              rows={2}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Feed product, drop points, or special instructions"
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-bold text-slate-700">
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-4 py-2 font-bold text-white hover:bg-teal-700 disabled:opacity-60"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Dispatch Truck Now
          </button>
        </div>
      </form>
    </FleetModalShell>
  );
}

/* ── 3. Complete Trip / Mark Returned Modal ── */
export function CompleteTripModal({
  allocation,
  vehicle,
  onClose,
  onConfirm,
  saving,
}: {
  allocation: FleetAllocation | null;
  vehicle?: FleetVehicle;
  onClose: () => void;
  onConfirm: (endOdometer: number, notes: string) => Promise<void>;
  saving: boolean;
}) {
  const [endOdo, setEndOdo] = useState('');
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (!allocation) return;
    setEndOdo(String(allocation.start_odometer_km || vehicle?.current_odometer_km || 0));
    setNotes(allocation.notes || '');
  }, [allocation, vehicle]);

  if (!allocation) return null;
  const startOdo = Number(allocation.start_odometer_km || 0);
  const dist = Math.max(0, Number(endOdo || 0) - startOdo);
  const kml =
    dist > 0 && allocation.fuel_issued_liters && allocation.fuel_issued_liters > 0
      ? (dist / allocation.fuel_issued_liters).toFixed(2)
      : null;

  return (
    <FleetModalShell
      open={Boolean(allocation)}
      onClose={onClose}
      title={`Complete Trip · ${allocation.allocation_number}`}
      subtitle={`${vehicle?.registration_number || 'Truck'} returning from ${allocation.destination}`}
      icon={<CheckCircle2 className="h-5 w-5" />}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await onConfirm(Number(endOdo || startOdo), notes);
        }}
        className="space-y-4 text-xs"
      >
        <div className="grid grid-cols-3 gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div>
            <p className="text-[10px] font-bold uppercase text-slate-400">Start Odometer</p>
            <p className="mt-0.5 font-mono text-sm font-extrabold text-slate-900">{startOdo.toLocaleString()} km</p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase text-slate-400">Calculated Distance</p>
            <p className="mt-0.5 font-mono text-sm font-extrabold text-teal-800">{dist.toLocaleString()} km</p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase text-slate-400">Trip Fuel Economy</p>
            <p className="mt-0.5 font-mono text-sm font-extrabold text-slate-900">{kml ? `${kml} km/L` : '—'}</p>
          </div>
        </div>

        <div>
          <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">Return Odometer Reading (km) *</label>
          <input
            type="number"
            required
            min={startOdo}
            value={endOdo}
            onChange={(e) => setEndOdo(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-bold"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            This automatically updates the truck&apos;s odometer and sets its status back to <strong>Available</strong>.
          </p>
        </div>

        <div>
          <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">POD / Return Remarks</label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Delivery signed, any delays, or gate remarks"
            className="w-full rounded-lg border border-slate-300 px-3 py-2"
          />
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-bold text-slate-700">
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Mark Returned &amp; Release Truck
          </button>
        </div>
      </form>
    </FleetModalShell>
  );
}

/* ── 4. Log Workshop Service Modal ── */
export function LogServiceModal({
  open,
  vehicles,
  preselectedVehicle,
  onClose,
  onSave,
  saving,
}: {
  open: boolean;
  vehicles: FleetVehicle[];
  preselectedVehicle: FleetVehicle | null;
  onClose: () => void;
  onSave: (payload: any) => Promise<void>;
  saving: boolean;
}) {
  const [form, setForm] = useState({
    vehicle_id: '',
    service_type: 'preventative',
    description: '',
    work_done_by: 'Hyperfeeds Workshop',
    odometer_reading_km: '0',
    cost_usd: '0',
    parts_replaced: '',
    notes: '',
  });

  useEffect(() => {
    if (!open) return;
    const v = preselectedVehicle || vehicles[0];
    setForm({
      vehicle_id: v?.id || '',
      service_type: 'preventative',
      description: '',
      work_done_by: 'Hyperfeeds Workshop',
      odometer_reading_km: String(v?.current_odometer_km || 0),
      cost_usd: '0',
      parts_replaced: '',
      notes: '',
    });
  }, [open, preselectedVehicle, vehicles]);

  return (
    <FleetModalShell
      open={open}
      onClose={onClose}
      title="Log Workshop Service / Repair"
      subtitle="Track preventative maintenance, tyres, parts cost, and workshop status"
      icon={<Wrench className="h-5 w-5" />}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await onSave(form);
        }}
        className="space-y-3 text-xs"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block font-bold uppercase text-slate-500">Vehicle *</label>
            <select
              required
              value={form.vehicle_id}
              onChange={(e) => {
                const v = vehicles.find((x) => x.id === e.target.value);
                setForm({ ...form, vehicle_id: e.target.value, odometer_reading_km: String(v?.current_odometer_km || 0) });
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold"
            >
              <option value="">Select vehicle...</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>{v.registration_number} — {v.make_model}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase text-slate-500">Service Type</label>
            <select
              value={form.service_type}
              onChange={(e) => setForm({ ...form, service_type: e.target.value })}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
            >
              <option value="preventative">Preventative / Scheduled Service</option>
              <option value="corrective">Corrective Repair</option>
              <option value="tire_replacement">Tyre Replacement / Alignment</option>
              <option value="inspection">VID / Fitness Inspection</option>
              <option value="emergency">Emergency Repair</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block font-bold uppercase text-slate-500">Work Description *</label>
            <input
              required
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="e.g. 15,000km Major Service — oil, fuel filters, brake shoes"
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase text-slate-500">Workshop / Garage</label>
            <input
              value={form.work_done_by}
              onChange={(e) => setForm({ ...form, work_done_by: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase text-slate-500">Cost (USD)</label>
            <input
              type="number"
              step="0.01"
              value={form.cost_usd}
              onChange={(e) => setForm({ ...form, cost_usd: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase text-slate-500">Odometer (km)</label>
            <input
              type="number"
              value={form.odometer_reading_km}
              onChange={(e) => setForm({ ...form, odometer_reading_km: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase text-slate-500">Parts Replaced</label>
            <input
              value={form.parts_replaced}
              onChange={(e) => setForm({ ...form, parts_replaced: e.target.value })}
              placeholder="Filters, bearings, belts..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-bold text-slate-700">Cancel</button>
          <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 font-bold text-white hover:bg-amber-700 disabled:opacity-60">
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Log Workshop Job
          </button>
        </div>
      </form>
    </FleetModalShell>
  );
}

/* ── 5. Report Breakdown Modal ── */
export function ReportBreakdownModal({
  open,
  vehicles,
  preselectedVehicle,
  onClose,
  onSave,
  saving,
}: {
  open: boolean;
  vehicles: FleetVehicle[];
  preselectedVehicle: FleetVehicle | null;
  onClose: () => void;
  onSave: (payload: any) => Promise<void>;
  saving: boolean;
}) {
  const [form, setForm] = useState({
    vehicle_id: '',
    driver_name: '',
    location: '',
    nature_of_breakdown: 'tire_blowout',
    cargo_status: 'intact',
    rescue_vehicle_id: '',
    description: '',
  });

  useEffect(() => {
    if (!open) return;
    const v = preselectedVehicle || vehicles[0];
    setForm({
      vehicle_id: v?.id || '',
      driver_name: v?.assigned_driver_name || '',
      location: '',
      nature_of_breakdown: 'tire_blowout',
      cargo_status: 'intact',
      rescue_vehicle_id: '',
      description: '',
    });
  }, [open, preselectedVehicle, vehicles]);

  return (
    <FleetModalShell
      open={open}
      onClose={onClose}
      tone="rose"
      title="Report Roadside Breakdown"
      subtitle="Trigger immediate fleet recovery, cargo protection, and rescue truck assignment"
      icon={<AlertTriangle className="h-5 w-5 text-rose-200" />}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await onSave(form);
        }}
        className="space-y-3 text-xs"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block font-bold uppercase text-slate-500">Affected Truck *</label>
            <select
              required
              value={form.vehicle_id}
              onChange={(e) => {
                const v = vehicles.find((x) => x.id === e.target.value);
                setForm({ ...form, vehicle_id: e.target.value, driver_name: v?.assigned_driver_name || '' });
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold"
            >
              <option value="">Select vehicle...</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>{v.registration_number} — {v.make_model}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase text-slate-500">Driver on Duty</label>
            <input
              value={form.driver_name}
              onChange={(e) => setForm({ ...form, driver_name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block font-bold uppercase text-slate-500">Exact Highway / Location *</label>
            <input
              required
              value={form.location}
              onChange={(e) => setForm({ ...form, location: e.target.value })}
              placeholder="e.g. Harare–Bulawayo Highway, 45km peg near Norton"
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase text-slate-500">Failure Category</label>
            <select
              value={form.nature_of_breakdown}
              onChange={(e) => setForm({ ...form, nature_of_breakdown: e.target.value })}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
            >
              <option value="tire_blowout">Tyre Blowout</option>
              <option value="engine_failure">Engine Failure</option>
              <option value="brake_system">Brakes / Air Pressure</option>
              <option value="gearbox_transmission">Gearbox / Clutch</option>
              <option value="electrical">Electrical / Battery</option>
              <option value="accident">Road Accident</option>
              <option value="other">Other</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase text-slate-500">Cargo Safety Status</label>
            <select
              value={form.cargo_status}
              onChange={(e) => setForm({ ...form, cargo_status: e.target.value })}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
            >
              <option value="intact">Cargo Intact &amp; Secured</option>
              <option value="transshipped">Transshipped to Rescue Truck</option>
              <option value="partially_damaged">Partially Damaged</option>
              <option value="lost">Lost / Pilfered</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block font-bold uppercase text-slate-500">Rescue / Transshipment Truck (Optional)</label>
            <select
              value={form.rescue_vehicle_id}
              onChange={(e) => setForm({ ...form, rescue_vehicle_id: e.target.value })}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
            >
              <option value="">No rescue vehicle assigned yet</option>
              {vehicles.filter((v) => v.status === 'available' && v.id !== form.vehicle_id).map((v) => (
                <option key={v.id} value={v.id}>{v.registration_number} — {v.make_model} ({v.capacity_tons}t)</option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block font-bold uppercase text-slate-500">Incident Details *</label>
            <textarea
              required
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Describe mechanical fault, driver safety, and recovery instructions"
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-bold text-slate-700">Cancel</button>
          <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 font-bold text-white hover:bg-rose-700 disabled:opacity-60">
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Log Emergency Breakdown
          </button>
        </div>
      </form>
    </FleetModalShell>
  );
}

/* ── 6. Resolve Breakdown Modal ── */
export function ResolveBreakdownModal({
  breakdown,
  vehicle,
  onClose,
  onConfirm,
  saving,
}: {
  breakdown: FleetBreakdown | null;
  vehicle?: FleetVehicle;
  onClose: () => void;
  onConfirm: (downtimeHours: number, repairCost: number, notes: string) => Promise<void>;
  saving: boolean;
}) {
  const [downtime, setDowntime] = useState('4');
  const [cost, setCost] = useState('0');
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (!breakdown) return;
    setDowntime(String(breakdown.downtime_hours || 4));
    setCost(String(breakdown.repair_cost_usd || 0));
    setNotes(breakdown.resolution_notes || '');
  }, [breakdown]);

  if (!breakdown) return null;
  return (
    <FleetModalShell
      open={Boolean(breakdown)}
      onClose={onClose}
      title={`Resolve Breakdown · ${breakdown.incident_number}`}
      subtitle={`${vehicle?.registration_number || 'Truck'} · ${breakdown.location}`}
      icon={<CheckCircle2 className="h-5 w-5" />}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await onConfirm(Number(downtime || 0), Number(cost || 0), notes);
        }}
        className="space-y-3 text-xs"
      >
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block font-bold uppercase text-slate-500">Total Downtime (Hours)</label>
            <input type="number" step="0.5" value={downtime} onChange={(e) => setDowntime(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
          </div>
          <div>
            <label className="mb-1 block font-bold uppercase text-slate-500">Recovery &amp; Repair Cost (USD)</label>
            <input type="number" step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
          </div>
        </div>
        <div>
          <label className="mb-1 block font-bold uppercase text-slate-500">Resolution Notes *</label>
          <textarea
            required
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Repairs completed, truck returned to yard / roadworthy"
            className="w-full rounded-lg border border-slate-300 px-3 py-2"
          />
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-bold text-slate-700">Cancel</button>
          <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 font-bold text-white hover:bg-emerald-700 disabled:opacity-60">
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Mark Resolved &amp; Return Truck to Service
          </button>
        </div>
      </form>
    </FleetModalShell>
  );
}
