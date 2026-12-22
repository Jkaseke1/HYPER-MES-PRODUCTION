import { useEffect, useMemo, useState } from 'react';
import { differenceInDays, format } from 'date-fns';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Fuel,
  Gauge,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import toast from 'react-hot-toast';
import * as XLSX from 'xlsx';
import { supabase } from '../../lib/supabase';
import type { FleetMaintenanceRecord, FleetVehicle } from '../../types/database';

export interface FuelLogEntry {
  id: string;
  vehicle_id: string;
  registration_number: string;
  driver_name: string;
  log_date: string;
  route_or_branch: string;
  odometer_start_km: number;
  odometer_end_km: number;
  distance_km: number;
  litres_issued: number;
  price_per_litre_usd: number;
  total_cost_usd: number;
  actual_kml: number | null;
  coupon_ref: string;
  notes: string;
}

export interface PreTripEntry {
  id: string;
  vehicle_id: string;
  registration_number: string;
  driver_name: string;
  inspection_date: string;
  odometer_km: number;
  checks: Record<string, boolean>;
  status: 'passed' | 'hold';
  remarks: string;
}

export interface LiveDispatchSummary {
  id: string;
  dispatch_number: string;
  dispatch_date: string;
  vehicle_number: string;
  driver_name: string;
  destination: string;
  total_weight: number;
  status: string;
  is_hired_truck: boolean;
}

export interface LiveWeighbridgeSummary {
  id: string;
  ticket_no: string;
  vehicle_reg: string;
  driver_name: string;
  product_name: string;
  supplier_name: string;
  nett_mass: number;
  status: string;
  transport_mode: string;
  created_at: string;
  is_hyperfeeds_fleet: boolean;
}

const FUEL_STORAGE_KEY = 'hyperfeeds_fleet_fuel_logs_v1';
const PRETRIP_STORAGE_KEY = 'hyperfeeds_fleet_pretrip_v1';

const PRETRIP_CHECKS = [
  { key: 'brakes', label: 'Brakes & Air Pressure' },
  { key: 'tyres', label: 'Tyres & Wheel Nuts' },
  { key: 'lights', label: 'Lights & Indicators' },
  { key: 'tarpaulin', label: 'Tarpaulin & Load Ropes' },
  { key: 'extinguisher', label: 'Fire Extinguisher' },
  { key: 'triangles', label: 'Reflective Triangles' },
  { key: 'fluids', label: 'Engine Oil & Coolant' },
  { key: 'license', label: 'Driver License & Disc' },
];

interface Props {
  mode: 'fuel' | 'compliance';
  vehicles: FleetVehicle[];
  maintenanceRecords: FleetMaintenanceRecord[];
  liveDispatches: LiveDispatchSummary[];
  userId?: string | null;
}

export default function HyperfeedsFleetIntelligence({
  mode,
  vehicles,
  maintenanceRecords,
  liveDispatches,
  userId,
}: Props) {
  const [fuelLogs, setFuelLogs] = useState<FuelLogEntry[]>([]);
  const [inspections, setInspections] = useState<PreTripEntry[]>([]);
  const [saving, setSaving] = useState(false);

  const [fuelForm, setFuelForm] = useState({
    vehicle_id: '',
    driver_name: '',
    log_date: format(new Date(), 'yyyy-MM-dd'),
    route_or_branch: '',
    odometer_start_km: '',
    odometer_end_km: '',
    litres_issued: '',
    price_per_litre_usd: '1.55',
    coupon_ref: '',
    notes: '',
  });

  const [preTripForm, setPreTripForm] = useState({
    vehicle_id: '',
    driver_name: '',
    inspection_date: format(new Date(), 'yyyy-MM-dd'),
    odometer_km: '',
    remarks: '',
    checks: Object.fromEntries(PRETRIP_CHECKS.map((c) => [c.key, true])) as Record<string, boolean>,
  });

  useEffect(() => {
    const load = async () => {
      try {
        const [fRes, pRes] = await Promise.all([
          supabase.from('fleet_fuel_logs').select('*').order('log_date', { ascending: false }).limit(200),
          supabase.from('fleet_pre_trip_inspections').select('*').order('inspection_date', { ascending: false }).limit(100),
        ]);
        if (!fRes.error && Array.isArray(fRes.data)) {
          setFuelLogs(fRes.data as FuelLogEntry[]);
        } else {
          const cached = localStorage.getItem(FUEL_STORAGE_KEY);
          if (cached) setFuelLogs(JSON.parse(cached));
        }
        if (!pRes.error && Array.isArray(pRes.data)) {
          setInspections(pRes.data as PreTripEntry[]);
        } else {
          const cached = localStorage.getItem(PRETRIP_STORAGE_KEY);
          if (cached) setInspections(JSON.parse(cached));
        }
      } catch {
        const cachedF = localStorage.getItem(FUEL_STORAGE_KEY);
        if (cachedF) setFuelLogs(JSON.parse(cachedF));
        const cachedP = localStorage.getItem(PRETRIP_STORAGE_KEY);
        if (cachedP) setInspections(JSON.parse(cachedP));
      }
    };
    void load();
  }, []);

  const vehicleById = useMemo(() => new Map(vehicles.map((v) => [v.id, v])), [vehicles]);

  const handleSaveFuel = async (e: React.FormEvent) => {
    e.preventDefault();
    const veh = vehicleById.get(fuelForm.vehicle_id);
    if (!veh) return toast.error('Select a Hyperfeeds vehicle.');
    const litres = Number(fuelForm.litres_issued || 0);
    if (!(litres > 0)) return toast.error('Enter litres issued.');
    const startKm = Number(fuelForm.odometer_start_km || 0);
    const endKm = Number(fuelForm.odometer_end_km || 0);
    const dist = endKm > startKm ? endKm - startKm : 0;
    const price = Number(fuelForm.price_per_litre_usd || 0);
    const totalUsd = Math.round(litres * price * 100) / 100;
    const actualKml = dist > 0 ? Math.round((dist / litres) * 100) / 100 : null;

    const entry: FuelLogEntry = {
      id: `local-${Date.now()}`,
      vehicle_id: veh.id,
      registration_number: veh.registration_number,
      driver_name: fuelForm.driver_name.trim() || veh.assigned_driver_name || 'Driver',
      log_date: fuelForm.log_date,
      route_or_branch: fuelForm.route_or_branch.trim() || 'Derbyshire Yard',
      odometer_start_km: startKm,
      odometer_end_km: endKm,
      distance_km: dist,
      litres_issued: litres,
      price_per_litre_usd: price,
      total_cost_usd: totalUsd,
      actual_kml: actualKml,
      coupon_ref: fuelForm.coupon_ref.trim(),
      notes: fuelForm.notes.trim(),
    };

    setSaving(true);
    try {
      const { data, error } = await supabase
        .from('fleet_fuel_logs')
        .insert({
          vehicle_id: entry.vehicle_id,
          registration_number: entry.registration_number,
          driver_name: entry.driver_name,
          log_date: entry.log_date,
          route_or_branch: entry.route_or_branch,
          odometer_start_km: entry.odometer_start_km,
          odometer_end_km: entry.odometer_end_km,
          distance_km: entry.distance_km,
          litres_issued: entry.litres_issued,
          price_per_litre_usd: entry.price_per_litre_usd,
          total_cost_usd: entry.total_cost_usd,
          actual_kml: entry.actual_kml,
          coupon_ref: entry.coupon_ref || null,
          notes: entry.notes || null,
          created_by: userId || null,
        })
        .select('*')
        .single();

      const saved = !error && data ? (data as FuelLogEntry) : entry;
      const next = [saved, ...fuelLogs];
      setFuelLogs(next);
      try {
        localStorage.setItem(FUEL_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      toast.success(`Logged ${litres}L diesel ($${totalUsd.toFixed(2)}) for ${veh.registration_number}`);
      setFuelForm((prev) => ({
        ...prev,
        odometer_start_km: endKm > 0 ? String(endKm) : '',
        odometer_end_km: '',
        litres_issued: '',
        coupon_ref: '',
        notes: '',
      }));
    } finally {
      setSaving(false);
    }
  };

  const handleSavePreTrip = async (e: React.FormEvent) => {
    e.preventDefault();
    const veh = vehicleById.get(preTripForm.vehicle_id);
    if (!veh) return toast.error('Select a Hyperfeeds vehicle.');
    const allPassed = Object.values(preTripForm.checks).every(Boolean);
    const entry: PreTripEntry = {
      id: `local-pt-${Date.now()}`,
      vehicle_id: veh.id,
      registration_number: veh.registration_number,
      driver_name: preTripForm.driver_name.trim() || veh.assigned_driver_name || 'Driver',
      inspection_date: preTripForm.inspection_date,
      odometer_km: Number(preTripForm.odometer_km || veh.current_odometer_km || 0),
      checks: preTripForm.checks,
      status: allPassed ? 'passed' : 'hold',
      remarks: preTripForm.remarks.trim(),
    };

    setSaving(true);
    try {
      const { data, error } = await supabase
        .from('fleet_pre_trip_inspections')
        .insert({
          vehicle_id: entry.vehicle_id,
          registration_number: entry.registration_number,
          driver_name: entry.driver_name,
          inspection_date: entry.inspection_date,
          odometer_km: entry.odometer_km,
          checks: entry.checks,
          status: entry.status,
          remarks: entry.remarks || null,
          inspected_by: userId || null,
        })
        .select('*')
        .single();

      const saved = !error && data ? (data as PreTripEntry) : entry;
      const next = [saved, ...inspections];
      setInspections(next);
      try {
        localStorage.setItem(PRETRIP_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      toast.success(
        allPassed
          ? `Pre-trip PASSED for ${veh.registration_number} — cleared for loading!`
          : `Pre-trip HOLD logged for ${veh.registration_number} — defects flagged.`
      );
      setPreTripForm((prev) => ({ ...prev, remarks: '' }));
    } finally {
      setSaving(false);
    }
  };

  // Fleet Cost & Efficiency per truck chart data
  const costChartData = useMemo(() => {
    return vehicles.map((v) => {
      const reg = v.registration_number.trim().toUpperCase();
      const fuelUsd = fuelLogs
        .filter((f) => f.vehicle_id === v.id || f.registration_number.toUpperCase() === reg)
        .reduce((s, f) => s + Number(f.total_cost_usd || 0), 0);
      const maintUsd = maintenanceRecords
        .filter((m) => m.vehicle_id === v.id)
        .reduce((s, m) => s + Number((m as any).cost_usd || 0), 0);
      const movedMt =
        liveDispatches
          .filter((d) => String(d.vehicle_number || '').trim().toUpperCase() === reg)
          .reduce((s, d) => s + Number(d.total_weight || 0), 0) / 1000;
      return {
        vehicle: v.registration_number,
        fuelUsd: Math.round(fuelUsd * 100) / 100,
        maintUsd: Math.round(maintUsd * 100) / 100,
        movedMt: Math.round(movedMt * 100) / 100,
      };
    });
  }, [vehicles, fuelLogs, maintenanceRecords, liveDispatches]);

  const fuelSummary = useMemo(() => {
    const totalLitres = fuelLogs.reduce((s, f) => s + Number(f.litres_issued || 0), 0);
    const totalUsd = fuelLogs.reduce((s, f) => s + Number(f.total_cost_usd || 0), 0);
    const totalKm = fuelLogs.reduce((s, f) => s + Number(f.distance_km || 0), 0);
    const avgKml = totalLitres > 0 && totalKm > 0 ? totalKm / totalLitres : 0;
    return { totalLitres, totalUsd, totalKm, avgKml };
  }, [fuelLogs]);

  const exportFuelReport = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        fuelLogs.map((f) => ({
          Date: f.log_date,
          Vehicle: f.registration_number,
          Driver: f.driver_name,
          Route: f.route_or_branch,
          'Odo Start': f.odometer_start_km,
          'Odo End': f.odometer_end_km,
          'Distance (km)': f.distance_km,
          'Litres': f.litres_issued,
          'Price/L (USD)': f.price_per_litre_usd,
          'Total (USD)': f.total_cost_usd,
          'Actual km/L': f.actual_kml ?? '',
          Coupon: f.coupon_ref,
        }))
      ),
      'Diesel & Fuel Log'
    );
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(costChartData), 'Fleet Cost Summary');
    XLSX.writeFile(wb, `Hyperfeeds-Fleet-Fuel-Cost_${format(new Date(), 'yyyy-MM-dd')}.xlsx`);
  };

  if (mode === 'fuel') {
    return (
      <div className="space-y-5">
        {/* Fuel KPIs */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl border border-slate-300/85 bg-gradient-to-b from-white to-[#eef4fa] p-4 shadow-xs">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Total Diesel Issued</p>
            <p className="mt-1 text-2xl font-extrabold text-slate-900 font-mono">
              {fuelSummary.totalLitres.toLocaleString(undefined, { maximumFractionDigits: 1 })} L
            </p>
          </div>
          <div className="rounded-xl border border-amber-300/80 bg-gradient-to-b from-amber-50/70 to-white p-4 shadow-xs">
            <p className="text-[10px] font-bold uppercase tracking-wider text-amber-800">Total Fuel Spend</p>
            <p className="mt-1 text-2xl font-extrabold text-amber-900 font-mono">
              ${fuelSummary.totalUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </p>
          </div>
          <div className="rounded-xl border border-teal-300/80 bg-gradient-to-b from-teal-50/70 to-white p-4 shadow-xs">
            <p className="text-[10px] font-bold uppercase tracking-wider text-teal-800">Fleet Avg Efficiency</p>
            <p className="mt-1 text-2xl font-extrabold text-teal-900 font-mono">
              {fuelSummary.avgKml > 0 ? `${fuelSummary.avgKml.toFixed(2)} km/L` : '—'}
            </p>
          </div>
          <div className="rounded-xl border border-sky-300/80 bg-gradient-to-b from-sky-50/70 to-white p-4 shadow-xs flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-sky-800">Distance Logged</p>
              <p className="mt-1 text-2xl font-extrabold text-slate-900 font-mono">
                {fuelSummary.totalKm.toLocaleString()} km
              </p>
            </div>
            <button
              type="button"
              onClick={exportFuelReport}
              className="inline-flex items-center gap-1 rounded-lg bg-[#0a1829] px-3 py-2 text-xs font-bold text-white hover:bg-[#142c47]"
            >
              <Download className="h-3.5 w-3.5 text-amber-300" /> Excel
            </button>
          </div>
        </div>

        {/* Log Fuel Issuance Form + Fleet Cost Chart */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          <form onSubmit={handleSaveFuel} className="xl:col-span-5 overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-sm">
            <div className="flex items-center gap-2 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
              <Fuel className="h-4 w-4 text-amber-300" />
              <h3 className="text-sm font-bold text-white">Log Diesel Issuance &amp; Odometer</h3>
            </div>
            <div className="p-4 space-y-3">
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="col-span-2">
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Hyperfeeds Truck *</label>
                <select
                  required
                  value={fuelForm.vehicle_id}
                  onChange={(e) => {
                    const v = vehicleById.get(e.target.value);
                    setFuelForm((prev) => ({
                      ...prev,
                      vehicle_id: e.target.value,
                      driver_name: v?.assigned_driver_name || prev.driver_name,
                      odometer_start_km: v?.current_odometer_km ? String(v.current_odometer_km) : prev.odometer_start_km,
                    }));
                  }}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-semibold"
                >
                  <option value="">Select vehicle...</option>
                  {vehicles.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.registration_number} — {v.make_model}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Date</label>
                <input
                  type="date"
                  value={fuelForm.log_date}
                  onChange={(e) => setFuelForm({ ...fuelForm, log_date: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Driver</label>
                <input
                  type="text"
                  value={fuelForm.driver_name}
                  onChange={(e) => setFuelForm({ ...fuelForm, driver_name: e.target.value })}
                  placeholder="Driver name"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Odometer Start (km)</label>
                <input
                  type="number"
                  value={fuelForm.odometer_start_km}
                  onChange={(e) => setFuelForm({ ...fuelForm, odometer_start_km: e.target.value })}
                  placeholder="142500"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Odometer End (km)</label>
                <input
                  type="number"
                  value={fuelForm.odometer_end_km}
                  onChange={(e) => setFuelForm({ ...fuelForm, odometer_end_km: e.target.value })}
                  placeholder="142920"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Litres Issued *</label>
                <input
                  type="number"
                  step="0.1"
                  required
                  value={fuelForm.litres_issued}
                  onChange={(e) => setFuelForm({ ...fuelForm, litres_issued: e.target.value })}
                  placeholder="180"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Price / Litre (USD)</label>
                <input
                  type="number"
                  step="0.01"
                  value={fuelForm.price_per_litre_usd}
                  onChange={(e) => setFuelForm({ ...fuelForm, price_per_litre_usd: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Route / Branch</label>
                <input
                  type="text"
                  value={fuelForm.route_or_branch}
                  onChange={(e) => setFuelForm({ ...fuelForm, route_or_branch: e.target.value })}
                  placeholder="e.g. Derbyshire → Mutare"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Coupon / Slip #</label>
                <input
                  type="text"
                  value={fuelForm.coupon_ref}
                  onChange={(e) => setFuelForm({ ...fuelForm, coupon_ref: e.target.value })}
                  placeholder="DSL-0042"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={saving}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 py-2.5 text-xs font-extrabold text-white"
            >
              <Plus className="h-4 w-4" /> Record Diesel Issuance
            </button>
            </div>
          </form>

          {/* Visual Fleet Cost vs Tonnage Chart */}
          <div className="xl:col-span-7 overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-sm">
            <div className="bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
              <h3 className="text-sm font-bold text-white">Fleet Operating Cost (Fuel vs Maintenance USD)</h3>
              <p className="text-[11px] text-slate-300/85">Compare diesel spend and repair costs per Hyperfeeds truck</p>
            </div>
            <div className="p-4">
            <div className="h-64 w-full rounded-xl border border-slate-300/75 bg-gradient-to-b from-[#e4edf6] via-[#edf3fa] to-[#f8fbfe] p-2">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={costChartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#cbd5e1" vertical={false} />
                  <XAxis dataKey="vehicle" tick={{ fontSize: 10.5, fill: '#475569' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit="$" />
                  <Tooltip contentStyle={{ backgroundColor: '#0a192b', color: '#fff', border: 'none', borderRadius: 8, fontSize: 11 }} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="fuelUsd" name="Fuel Cost (USD)" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="maintUsd" name="Maintenance (USD)" fill="#0d9488" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            </div>
          </div>
        </div>

        {/* Fuel Ledger Table with Abnormal Burn Alerts */}
        <div className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-sm">
          <div className="bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
            <h3 className="text-sm font-bold text-white">Diesel Issuance &amp; km/L Variance Register</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2.5 text-left">Date</th>
                  <th className="px-3 py-2.5 text-left">Vehicle</th>
                  <th className="px-3 py-2.5 text-left">Driver &amp; Route</th>
                  <th className="px-3 py-2.5 text-right">Distance</th>
                  <th className="px-3 py-2.5 text-right">Litres</th>
                  <th className="px-3 py-2.5 text-right">Cost (USD)</th>
                  <th className="px-3 py-2.5 text-right">Actual km/L</th>
                  <th className="px-3 py-2.5 text-left">Efficiency Check</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {fuelLogs.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-400">
                      No diesel issuances logged yet — use the form above to record your first truck refuel.
                    </td>
                  </tr>
                ) : (
                  fuelLogs.map((f) => {
                    const veh = vehicleById.get(f.vehicle_id);
                    const targetKml = Number(veh?.avg_fuel_consumption_kml || 2.2);
                    const isAbnormal = f.actual_kml !== null && f.actual_kml < targetKml * 0.85;
                    return (
                      <tr key={f.id} className={isAbnormal ? 'bg-rose-50/40' : 'hover:bg-slate-50'}>
                        <td className="px-3 py-2 font-mono">{f.log_date}</td>
                        <td className="px-3 py-2 font-mono font-bold text-slate-900">{f.registration_number}</td>
                        <td className="px-3 py-2">
                          <span className="font-semibold text-slate-800">{f.driver_name}</span>
                          <span className="block text-[10px] text-slate-500">{f.route_or_branch}</span>
                        </td>
                        <td className="px-3 py-2 text-right font-mono">{f.distance_km > 0 ? `${f.distance_km} km` : '—'}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold">{f.litres_issued} L</td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-amber-800">${f.total_cost_usd.toFixed(2)}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold">
                          {f.actual_kml !== null ? `${f.actual_kml.toFixed(2)}` : '—'}
                        </td>
                        <td className="px-3 py-2">
                          {f.actual_kml === null ? (
                            <span className="text-slate-400">Enter Odo End</span>
                          ) : isAbnormal ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                              <AlertTriangle className="h-3 w-3" /> High Burn (Target {targetKml})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                              <CheckCircle2 className="h-3 w-3" /> Normal
                            </span>
                          )}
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
    );
  }

  // COMPLIANCE, ZINARA, INSURANCE, SERVICE RADAR & PRE-TRIP CHECKLIST
  return (
    <div className="space-y-5">
      {/* Live Compliance & Service Due Radar */}
      <div className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-sm">
        <div className="flex items-center justify-between bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-teal-300" />
            <div>
              <h3 className="text-sm font-bold text-white">Hyperfeeds Fleet Compliance &amp; Service Due Radar</h3>
              <p className="text-[11px] text-slate-300/85">Live ZINARA license, insurance expiry, and km-to-next-service alerts across all trucks</p>
            </div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5 text-left">Truck</th>
                <th className="px-3 py-2.5 text-left">Driver</th>
                <th className="px-3 py-2.5 text-right">Odometer</th>
                <th className="px-3 py-2.5 text-left">Service Due</th>
                <th className="px-3 py-2.5 text-left">ZINARA / License</th>
                <th className="px-3 py-2.5 text-left">Insurance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {vehicles.map((v) => {
                const kmLeft =
                  v.next_service_due_km != null && v.current_odometer_km != null
                    ? Number(v.next_service_due_km) - Number(v.current_odometer_km)
                    : null;
                const licDays = v.license_expiry_date
                  ? differenceInDays(new Date(v.license_expiry_date), new Date())
                  : null;
                const insDays = v.insurance_expiry_date
                  ? differenceInDays(new Date(v.insurance_expiry_date), new Date())
                  : null;

                const expiryBadge = (days: number | null, dateStr?: string) => {
                  if (days === null || !dateStr) return <span className="text-slate-400">Not set</span>;
                  if (days < 0)
                    return (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                        <ShieldAlert className="h-3 w-3" /> Expired ({dateStr})
                      </span>
                    );
                  if (days <= 30)
                    return (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                        Due in {days}d ({dateStr})
                      </span>
                    );
                  return (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                      Valid ({dateStr})
                    </span>
                  );
                };

                return (
                  <tr key={v.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5">
                      <span className="font-mono font-extrabold text-slate-900">{v.registration_number}</span>
                      <span className="block text-[10px] text-slate-500">{v.make_model}</span>
                    </td>
                    <td className="px-3 py-2.5 font-medium text-slate-700">{v.assigned_driver_name || 'Unassigned'}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{Number(v.current_odometer_km || 0).toLocaleString()} km</td>
                    <td className="px-3 py-2.5">
                      {kmLeft === null ? (
                        <span className="text-slate-400">—</span>
                      ) : kmLeft <= 0 ? (
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                          OVERDUE by {Math.abs(kmLeft).toLocaleString()} km
                        </span>
                      ) : kmLeft <= 1500 ? (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                          {kmLeft.toLocaleString()} km left
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                          <Gauge className="h-3 w-3" /> {kmLeft.toLocaleString()} km left
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">{expiryBadge(licDays, v.license_expiry_date)}</td>
                    <td className="px-3 py-2.5">{expiryBadge(insDays, v.insurance_expiry_date)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pre-Trip Yard Safety Inspection Form + Recent Log */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <form onSubmit={handleSavePreTrip} className="xl:col-span-5 rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-2.5">
            <ClipboardCheck className="h-4 w-4 text-teal-600" />
            <h3 className="text-sm font-extrabold text-slate-900">Pre-Trip Safety &amp; Loading Bay Inspection</h3>
          </div>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div className="col-span-2">
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Vehicle *</label>
              <select
                required
                value={preTripForm.vehicle_id}
                onChange={(e) => {
                  const v = vehicleById.get(e.target.value);
                  setPreTripForm((prev) => ({
                    ...prev,
                    vehicle_id: e.target.value,
                    driver_name: v?.assigned_driver_name || prev.driver_name,
                    odometer_km: v?.current_odometer_km ? String(v.current_odometer_km) : prev.odometer_km,
                  }));
                }}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-semibold"
              >
                <option value="">Select Hyperfeeds truck...</option>
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.registration_number} — {v.make_model}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Driver</label>
              <input
                type="text"
                value={preTripForm.driver_name}
                onChange={(e) => setPreTripForm({ ...preTripForm, driver_name: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Odometer (km)</label>
              <input
                type="number"
                value={preTripForm.odometer_km}
                onChange={(e) => setPreTripForm({ ...preTripForm, odometer_km: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 pt-1">
            {PRETRIP_CHECKS.map((c) => (
              <label
                key={c.key}
                className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-semibold cursor-pointer ${
                  preTripForm.checks[c.key]
                    ? 'border-emerald-200 bg-emerald-50/60 text-emerald-900'
                    : 'border-rose-200 bg-rose-50/60 text-rose-900'
                }`}
              >
                <input
                  type="checkbox"
                  checked={Boolean(preTripForm.checks[c.key])}
                  onChange={(e) =>
                    setPreTripForm((prev) => ({
                      ...prev,
                      checks: { ...prev.checks, [c.key]: e.target.checked },
                    }))
                  }
                  className="accent-teal-600"
                />
                <span>{c.label}</span>
              </label>
            ))}
          </div>
          <input
            type="text"
            value={preTripForm.remarks}
            onChange={(e) => setPreTripForm({ ...preTripForm, remarks: e.target.value })}
            placeholder="Defect notes / remarks (optional)..."
            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
          />
          <button
            type="submit"
            disabled={saving}
            className="w-full rounded-xl bg-[#0a1829] hover:bg-[#142c47] py-2.5 text-xs font-extrabold text-white"
          >
            Save Pre-Trip Sign-Off
          </button>
        </form>

        <div className="xl:col-span-7 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-4 py-3 flex items-center gap-2">
            <Truck className="h-4 w-4 text-slate-600" />
            <h3 className="text-sm font-extrabold text-slate-900">Recent Pre-Trip Inspections ({inspections.length})</h3>
          </div>
          <div className="divide-y divide-slate-100">
            {inspections.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">
                No pre-trip checks recorded yet. Complete the checklist before clearing a truck to load.
              </div>
            ) : (
              inspections.slice(0, 12).map((ins) => (
                <div key={ins.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="font-mono font-bold text-slate-900">
                      {ins.registration_number} · <span className="font-sans font-semibold">{ins.driver_name}</span>
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {ins.inspection_date} · {Number(ins.odometer_km || 0).toLocaleString()} km
                      {ins.remarks ? ` · ${ins.remarks}` : ''}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold uppercase ${
                      ins.status === 'passed' ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'
                    }`}
                  >
                    {ins.status === 'passed' ? 'Cleared' : 'Hold / Defect'}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
