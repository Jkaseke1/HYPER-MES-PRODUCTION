import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Building2,
  CheckCircle2,
  Download,
  Edit2,
  Fuel,
  Gauge,
  Navigation,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Truck,
  User,
  Wrench,
} from 'lucide-react';
import toast from 'react-hot-toast';
import * as XLSX from 'xlsx';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import type {
  FleetAllocation,
  FleetBreakdown,
  FleetMaintenanceRecord,
  FleetVehicle,
} from '../types/database';
import HyperfeedsFleetIntelligence, {
  type FuelLogEntry,
  type LiveDispatchSummary,
  type LiveWeighbridgeSummary,
} from '../components/fleet/HyperfeedsFleetIntelligence';
import FleetControlTower, {
  formatFleetDate,
  formatFleetDateTime,
  getExpiryMeta,
} from '../components/fleet/FleetControlTower';
import FleetAnalyticsPanel from '../components/fleet/FleetAnalyticsPanel';
import FleetTripsPanel from '../components/fleet/FleetTripsPanel';
import {
  CompleteTripModal,
  DispatchTruckModal,
  LogServiceModal,
  ReportBreakdownModal,
  ResolveBreakdownModal,
  VehicleModal,
} from '../components/fleet/FleetModals';

type FleetTab = 'tower' | 'trips' | 'fuel_workshop' | 'assets_compliance' | 'analytics';

export default function FleetManagementPage() {
  const { profile } = useAuth();
  const [activeTab, setActiveTab] = useState<FleetTab>('tower');
  const [fuelWorkshopView, setFuelWorkshopView] = useState<'fuel' | 'workshop'>('fuel');
  const [assetsView, setAssetsView] = useState<'fleet' | 'compliance' | 'hired'>('fleet');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);

  // Core Datasets
  const [vehicles, setVehicles] = useState<FleetVehicle[]>([]);
  const [allocations, setAllocations] = useState<FleetAllocation[]>([]);
  const [maintenanceRecords, setMaintenanceRecords] = useState<FleetMaintenanceRecord[]>([]);
  const [breakdowns, setBreakdowns] = useState<FleetBreakdown[]>([]);
  const [liveDispatches, setLiveDispatches] = useState<LiveDispatchSummary[]>([]);
  const [liveWeighbridgeTickets, setLiveWeighbridgeTickets] = useState<LiveWeighbridgeSummary[]>([]);
  const [fuelLogs, setFuelLogs] = useState<FuelLogEntry[]>([]);
  const [inboundTransporters, setInboundTransporters] = useState<any[]>([]);
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([]);

  // Selection, Search & Filters
  const [selectedVehicleId, setSelectedVehicleId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  // Modals
  const [showVehicleModal, setShowVehicleModal] = useState(false);
  const [editingVehicle, setEditingVehicle] = useState<FleetVehicle | null>(null);
  const [showDispatchModal, setShowDispatchModal] = useState(false);
  const [dispatchPreselect, setDispatchPreselect] = useState<FleetVehicle | null>(null);
  const [completingAllocation, setCompletingAllocation] = useState<FleetAllocation | null>(null);
  const [showServiceModal, setShowServiceModal] = useState(false);
  const [servicePreselect, setServicePreselect] = useState<FleetVehicle | null>(null);
  const [showBreakdownModal, setShowBreakdownModal] = useState(false);
  const [breakdownPreselect, setBreakdownPreselect] = useState<FleetVehicle | null>(null);
  const [resolvingBreakdown, setResolvingBreakdown] = useState<FleetBreakdown | null>(null);

  const fetchFleetData = useCallback(async (isInitial = false) => {
    if (isInitial) setLoading(true);
    else setRefreshing(true);
    try {
      const [vRes, aRes, mRes, bRes, dRes, tRes, fRes, brRes, wbRes] = await Promise.all([
        supabase.from('fleet_vehicles').select('*').order('registration_number'),
        supabase
          .from('fleet_allocations')
          .select('*, vehicles:fleet_vehicles(registration_number, make_model)')
          .order('created_at', { ascending: false }),
        supabase
          .from('fleet_maintenance')
          .select('*, vehicles:fleet_vehicles(registration_number, make_model)')
          .order('created_at', { ascending: false }),
        supabase
          .from('fleet_breakdowns')
          .select('*, vehicles:fleet_vehicles!fleet_breakdowns_vehicle_id_fkey(registration_number, make_model)')
          .order('created_at', { ascending: false }),
        supabase
          .from('dispatch_orders')
          .select('*, branches(name, code)')
          .order('created_at', { ascending: false })
          .limit(100),
        supabase.from('inbound_transporters').select('*').eq('is_active', true).order('name'),
        supabase.from('fleet_fuel_logs').select('*').order('log_date', { ascending: false }).limit(200),
        supabase.from('branches').select('id, name').order('name'),
        supabase
          .from('weigh_bridge_tickets')
          .select('id, ticket_no, vehicle_reg, driver_name, product_name, nett_mass, status, inbound_transport_mode, unregistered_supplier_name, created_at, suppliers(name)')
          .neq('status', 'cancelled')
          .order('created_at', { ascending: false })
          .limit(120),
      ]);

      const fleetRows = !vRes.error && vRes.data ? (vRes.data as FleetVehicle[]) : [];
      const fleetPlateSet = new Set(
        fleetRows.map((v) => String(v.registration_number || '').replace(/\s+/g, '').toUpperCase())
      );

      if (!vRes.error && vRes.data) {
        setVehicles(fleetRows);
        setSelectedVehicleId((prev) => prev || fleetRows[0]?.id || null);
      }
      if (!aRes.error && aRes.data) setAllocations(aRes.data as FleetAllocation[]);
      if (!mRes.error && mRes.data) setMaintenanceRecords(mRes.data as FleetMaintenanceRecord[]);
      if (!bRes.error && bRes.data) setBreakdowns(bRes.data as FleetBreakdown[]);
      if (!dRes.error && dRes.data) {
        setLiveDispatches(
          dRes.data.map((d: any) => ({
            id: d.id,
            dispatch_number: d.dispatch_number || '—',
            dispatch_date: d.dispatch_date || d.created_at || '',
            vehicle_number: d.vehicle_number || 'Unassigned',
            driver_name: d.driver_name || '—',
            destination: d.branches?.name || d.customer_name || 'Direct Customer',
            total_weight: Number(d.total_weight || 0),
            status: d.status || 'pending',
            is_hired_truck: Boolean(d.is_hired_truck || d.transporter_name),
          }))
        );
      }
      if (!wbRes.error && wbRes.data) {
        setLiveWeighbridgeTickets(
          wbRes.data.map((w: any) => {
            const normPlate = String(w.vehicle_reg || '').replace(/\s+/g, '').toUpperCase();
            return {
              id: w.id,
              ticket_no: w.ticket_no || '—',
              vehicle_reg: w.vehicle_reg || 'Unassigned',
              driver_name: w.driver_name || '—',
              product_name: w.product_name || 'Raw Material',
              supplier_name: w.suppliers?.name || w.unregistered_supplier_name || 'Supplier',
              nett_mass: Number(w.nett_mass || 0),
              status: w.status || 'open',
              transport_mode: w.inbound_transport_mode || 'supplier_provided',
              created_at: w.created_at || '',
              is_hyperfeeds_fleet: Boolean(normPlate && fleetPlateSet.has(normPlate)),
            };
          })
        );
      }
      if (!tRes.error && tRes.data) setInboundTransporters(tRes.data);
      if (!fRes.error && fRes.data) setFuelLogs(fRes.data as FuelLogEntry[]);
      if (!brRes.error && brRes.data) setBranches(brRes.data);
    } catch (err) {
      console.error('Error loading fleet data:', err);
      toast.error('Unable to sync latest fleet data.');
    } finally {
      if (isInitial) setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchFleetData(true);
  }, [fetchFleetData]);

  /* ── KPI & Executive Metrics ── */
  const metrics = useMemo(() => {
    const total = vehicles.length;
    const available = vehicles.filter((v) => v.status === 'available').length;
    const onRoad = vehicles.filter((v) => v.status === 'in_transit' || v.status === 'allocated').length;
    const workshop = vehicles.filter((v) => v.status === 'maintenance').length;
    const breakdownCount = vehicles.filter((v) => v.status === 'breakdown').length;
    const totalCapacity = vehicles.reduce((s, v) => s + Number(v.capacity_tons || 0), 0);
    const activeTrips = allocations.filter((a) => ['in_transit', 'allocated'].includes(a.status)).length;
    const openBreakdowns = breakdowns.filter((b) => b.status !== 'resolved').length;
    const openService = maintenanceRecords.filter((m) => m.status !== 'completed' && m.status !== 'cancelled').length;
    const complianceWarnings = vehicles.filter((v) => {
      const l = getExpiryMeta(v.license_expiry_date).tone;
      const i = getExpiryMeta(v.insurance_expiry_date).tone;
      return l === 'expired' || l === 'warn' || i === 'expired' || i === 'warn';
    }).length;
    const availabilityPct = total > 0 ? Math.round(((available + onRoad) / total) * 100) : 0;
    const fuelLogUsd = fuelLogs.reduce((s, f) => s + Number(f.total_cost_usd || 0), 0);
    const allocFuelUsd = allocations.reduce((s, a) => s + Number(a.fuel_cost_usd || 0), 0);
    const totalFuelUsd = fuelLogUsd > 0 ? fuelLogUsd : allocFuelUsd;
    const totalMaintUsd = maintenanceRecords.reduce((s, m) => s + Number(m.cost_usd || 0), 0);
    return {
      total,
      available,
      onRoad,
      workshop,
      breakdownCount,
      totalCapacity,
      activeTrips,
      openBreakdowns,
      openService,
      complianceWarnings,
      availabilityPct,
      totalFuelUsd,
      totalMaintUsd,
    };
  }, [vehicles, allocations, breakdowns, maintenanceRecords, fuelLogs]);

  /* ── Driver Scorecard (Derived from live vehicles, trips, dispatches & fuel) ── */
  const driverScorecard = useMemo(() => {
    const map = new Map<
      string,
      {
        driver: string;
        truck: string;
        phone: string;
        trips: number;
        tonnes: number;
        litres: number;
        km: number;
        breakdowns: number;
      }
    >();

    vehicles.forEach((v) => {
      const name = (v.assigned_driver_name || '').trim();
      if (!name) return;
      map.set(name.toUpperCase(), {
        driver: name,
        truck: v.registration_number,
        phone: v.driver_phone || '—',
        trips: 0,
        tonnes: 0,
        litres: 0,
        km: 0,
        breakdowns: 0,
      });
    });

    allocations.forEach((a) => {
      const key = (a.driver_name || '').trim().toUpperCase();
      if (!key) return;
      const cur = map.get(key) || {
        driver: a.driver_name,
        truck: a.vehicles?.registration_number || '—',
        phone: a.driver_phone || '—',
        trips: 0,
        tonnes: 0,
        litres: 0,
        km: 0,
        breakdowns: 0,
      };
      cur.trips += 1;
      cur.tonnes += Number(a.planned_tonnage || 0);
      cur.litres += Number(a.fuel_issued_liters || 0);
      if (a.end_odometer_km && a.start_odometer_km && a.end_odometer_km > a.start_odometer_km) {
        cur.km += a.end_odometer_km - a.start_odometer_km;
      }
      map.set(key, cur);
    });

    fuelLogs.forEach((f) => {
      const key = (f.driver_name || '').trim().toUpperCase();
      if (!key) return;
      const cur = map.get(key);
      if (cur) {
        cur.litres += Number(f.litres_issued || 0);
        cur.km += Number(f.distance_km || 0);
      }
    });

    breakdowns.forEach((b) => {
      const key = (b.driver_name || '').trim().toUpperCase();
      const cur = map.get(key);
      if (cur) cur.breakdowns += 1;
    });

    liveWeighbridgeTickets
      .filter((w) => w.is_hyperfeeds_fleet)
      .forEach((w) => {
        const normPlate = String(w.vehicle_reg || '').replace(/\s+/g, '').toUpperCase();
        const veh = vehicles.find(
          (v) => String(v.registration_number || '').replace(/\s+/g, '').toUpperCase() === normPlate
        );
        const key = (veh?.assigned_driver_name || w.driver_name || '').trim().toUpperCase();
        if (!key) return;
        const cur = map.get(key);
        if (cur) {
          cur.trips += 1;
          cur.tonnes += Number(w.nett_mass || 0) / 1000;
        }
      });

    return Array.from(map.values()).sort((a, b) => b.tonnes - a.tonnes || b.trips - a.trips);
  }, [vehicles, allocations, fuelLogs, breakdowns, liveWeighbridgeTickets]);

  /* ── Mutations ── */
  const handleSaveVehicle = async (payload: any, editingId: string | null) => {
    setSaving(true);
    try {
      if (editingId) {
        const { error } = await supabase.from('fleet_vehicles').update(payload).eq('id', editingId);
        if (error) throw error;
        toast.success(`Updated ${payload.registration_number}`);
      } else {
        const { error } = await supabase.from('fleet_vehicles').insert(payload);
        if (error) throw error;
        toast.success(`Registered ${payload.registration_number}`);
      }
      setShowVehicleModal(false);
      setEditingVehicle(null);
      await fetchFleetData(false);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save vehicle.');
    } finally {
      setSaving(false);
    }
  };

  const handleDispatchTruck = async (form: any) => {
    const targetVeh = vehicles.find((v) => v.id === form.vehicle_id);
    if (!targetVeh) return toast.error('Select a truck to dispatch.');
    setSaving(true);
    try {
      const payload = {
        allocation_number: `TRK-ALLOC-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`,
        vehicle_id: targetVeh.id,
        driver_name: form.driver_name || targetVeh.assigned_driver_name || 'Assigned Driver',
        driver_phone: form.driver_phone || targetVeh.driver_phone || null,
        allocation_type: form.allocation_type,
        reference_order_number: form.reference_order_number || null,
        destination: form.destination.trim(),
        planned_tonnage: Number(form.planned_tonnage || 0),
        start_odometer_km: Number(form.start_odometer_km || targetVeh.current_odometer_km || 0),
        fuel_issued_liters: form.fuel_issued_liters ? Number(form.fuel_issued_liters) : null,
        fuel_cost_usd: form.fuel_cost_usd ? Number(form.fuel_cost_usd) : null,
        dispatch_time: new Date().toISOString(),
        status: 'in_transit',
        notes: form.notes || null,
        created_by: profile?.id || null,
      };
      const { error } = await supabase.from('fleet_allocations').insert(payload);
      if (error) throw error;
      const { error: vehErr } = await supabase
        .from('fleet_vehicles')
        .update({
          status: 'in_transit',
          current_odometer_km: Math.max(
            Number(targetVeh.current_odometer_km || 0),
            Number(form.start_odometer_km || 0)
          ),
        })
        .eq('id', targetVeh.id);
      if (vehErr) throw vehErr;

      toast.success(`${targetVeh.registration_number} dispatched to ${payload.destination}`);
      setShowDispatchModal(false);
      setDispatchPreselect(null);
      await fetchFleetData(false);
    } catch (err: any) {
      toast.error(err?.message || 'Dispatch failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleCompleteTrip = async (endOdometer: number, notes: string) => {
    if (!completingAllocation) return;
    setSaving(true);
    try {
      const { error } = await supabase
        .from('fleet_allocations')
        .update({
          status: 'returned',
          end_odometer_km: endOdometer,
          actual_return_time: new Date().toISOString(),
          notes: notes || completingAllocation.notes || null,
        })
        .eq('id', completingAllocation.id);
      if (error) throw error;

      const { error: vehErr } = await supabase
        .from('fleet_vehicles')
        .update({
          status: 'available',
          current_odometer_km: endOdometer,
        })
        .eq('id', completingAllocation.vehicle_id);
      if (vehErr) throw vehErr;

      toast.success(`Trip ${completingAllocation.allocation_number} completed — truck is now Available.`);
      setCompletingAllocation(null);
      await fetchFleetData(false);
    } catch (err: any) {
      toast.error(err?.message || 'Could not complete trip.');
    } finally {
      setSaving(false);
    }
  };

  const handleLogService = async (form: any) => {
    const targetVeh = vehicles.find((v) => v.id === form.vehicle_id);
    if (!targetVeh) return toast.error('Select a vehicle.');
    setSaving(true);
    try {
      const { error } = await supabase.from('fleet_maintenance').insert({
        maintenance_number: `FLT-SVC-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`,
        vehicle_id: targetVeh.id,
        service_type: form.service_type,
        description: form.description,
        work_done_by: form.work_done_by,
        odometer_reading_km: Number(form.odometer_reading_km || targetVeh.current_odometer_km || 0),
        cost_usd: Number(form.cost_usd || 0),
        parts_replaced: form.parts_replaced || null,
        service_date: format(new Date(), 'yyyy-MM-dd'),
        status: 'in_progress',
        notes: form.notes || null,
        created_by: profile?.id || null,
      });
      if (error) throw error;
      await supabase.from('fleet_vehicles').update({ status: 'maintenance' }).eq('id', targetVeh.id);
      toast.success(`Workshop job opened for ${targetVeh.registration_number}`);
      setShowServiceModal(false);
      setServicePreselect(null);
      await fetchFleetData(false);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to log service.');
    } finally {
      setSaving(false);
    }
  };

  const handleCompleteService = async (record: FleetMaintenanceRecord) => {
    setSaving(true);
    try {
      const today = format(new Date(), 'yyyy-MM-dd');
      const { error } = await supabase
        .from('fleet_maintenance')
        .update({ status: 'completed', completion_date: today })
        .eq('id', record.id);
      if (error) throw error;

      const veh = vehicles.find((v) => v.id === record.vehicle_id);
      const interval = Number(veh?.service_interval_km || 15000);
      const svcOdo = Number(record.odometer_reading_km || veh?.current_odometer_km || 0);
      await supabase
        .from('fleet_vehicles')
        .update({
          status: 'available',
          last_service_date: today,
          last_service_odometer_km: svcOdo,
          next_service_due_km: svcOdo > 0 ? svcOdo + interval : veh?.next_service_due_km || null,
          current_odometer_km: Math.max(Number(veh?.current_odometer_km || 0), svcOdo),
        })
        .eq('id', record.vehicle_id);

      toast.success(`Service ${record.maintenance_number} completed — truck returned to Available.`);
      await fetchFleetData(false);
    } catch (err: any) {
      toast.error(err?.message || 'Could not complete service.');
    } finally {
      setSaving(false);
    }
  };

  const handleReportBreakdown = async (form: any) => {
    const targetVeh = vehicles.find((v) => v.id === form.vehicle_id);
    if (!targetVeh) return toast.error('Select affected truck.');
    setSaving(true);
    try {
      const { error } = await supabase.from('fleet_breakdowns').insert({
        incident_number: `BRK-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`,
        vehicle_id: targetVeh.id,
        driver_name: form.driver_name || targetVeh.assigned_driver_name || 'Driver',
        incident_date_time: new Date().toISOString(),
        location: form.location,
        nature_of_breakdown: form.nature_of_breakdown,
        description: form.description,
        cargo_status: form.cargo_status,
        rescue_vehicle_id: form.rescue_vehicle_id || null,
        status: 'reported',
        created_by: profile?.id || null,
      });
      if (error) throw error;
      await supabase.from('fleet_vehicles').update({ status: 'breakdown' }).eq('id', targetVeh.id);
      toast.error(`Breakdown logged for ${targetVeh.registration_number}`);
      setShowBreakdownModal(false);
      setBreakdownPreselect(null);
      await fetchFleetData(false);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to report breakdown.');
    } finally {
      setSaving(false);
    }
  };

  const handleResolveBreakdown = async (downtimeHours: number, repairCost: number, notes: string) => {
    if (!resolvingBreakdown) return;
    setSaving(true);
    try {
      const { error } = await supabase
        .from('fleet_breakdowns')
        .update({
          status: 'resolved',
          downtime_hours: downtimeHours,
          repair_cost_usd: repairCost,
          resolved_at: new Date().toISOString(),
          resolution_notes: notes,
        })
        .eq('id', resolvingBreakdown.id);
      if (error) throw error;
      await supabase.from('fleet_vehicles').update({ status: 'available' }).eq('id', resolvingBreakdown.vehicle_id);
      toast.success(`Breakdown ${resolvingBreakdown.incident_number} resolved — truck back in service.`);
      setResolvingBreakdown(null);
      await fetchFleetData(false);
    } catch (err: any) {
      toast.error(err?.message || 'Could not resolve breakdown.');
    } finally {
      setSaving(false);
    }
  };

  const exportFleetWorkbook = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        vehicles.map((v) => ({
          Registration: v.registration_number,
          Model: v.make_model,
          Ownership: v.ownership,
          'Capacity (t)': v.capacity_tons,
          Status: v.status,
          Driver: v.assigned_driver_name || '',
          Phone: v.driver_phone || '',
          'Odometer (km)': v.current_odometer_km,
          'Next Service (km)': v.next_service_due_km || '',
          'ZINARA Expiry': v.license_expiry_date || '',
          'Insurance Expiry': v.insurance_expiry_date || '',
        }))
      ),
      'Fleet Register'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        allocations.map((a) => ({
          Ref: a.allocation_number,
          Truck: a.vehicles?.registration_number || '',
          Driver: a.driver_name,
          Destination: a.destination,
          'Load (t)': a.planned_tonnage,
          'Fuel (L)': a.fuel_issued_liters || 0,
          'Fuel (USD)': a.fuel_cost_usd || 0,
          Dispatched: formatFleetDateTime(a.dispatch_time || a.created_at),
          Returned: formatFleetDateTime(a.actual_return_time),
          Status: a.status,
        }))
      ),
      'Trips'
    );
    XLSX.writeFile(wb, `Hyperfeeds-Fleet-Report_${format(new Date(), 'yyyy-MM-dd')}.xlsx`);
  };

  const navTabs: Array<{ key: FleetTab; label: string; icon: any; badge?: number; alert?: boolean }> = [
    { key: 'tower', label: '1. Fleet Overview', icon: Gauge },
    {
      key: 'trips',
      label: '2. Movements (In & Out)',
      icon: Navigation,
      badge: metrics.activeTrips + liveDispatches.length + liveWeighbridgeTickets.filter((w) => w.is_hyperfeeds_fleet).length,
    },
    {
      key: 'fuel_workshop',
      label: '3. Fuel & Workshop',
      icon: Wrench,
      badge: metrics.openService + metrics.openBreakdowns,
      alert: metrics.openBreakdowns > 0,
    },
    {
      key: 'assets_compliance',
      label: '4. Assets & Compliance',
      icon: ShieldCheck,
      badge: metrics.complianceWarnings || metrics.total,
      alert: metrics.complianceWarnings > 0,
    },
    { key: 'analytics', label: '5. Analytics', icon: BarChart3 },
  ];

  const vehicleMap = useMemo(() => new Map(vehicles.map((v) => [v.id, v])), [vehicles]);

  return (
    <div className="-mx-4 -mt-4 -mb-6 flex min-h-[calc(100vh-4rem)] flex-col bg-gradient-to-br from-[#c6d4e3] via-[#d2dfec] to-[#bfcfe0] pb-8 sm:-mx-6 sm:-mt-6">
      {/* 1. Executive Dark Navy-to-Teal Fleet Command Header */}
      <header className="relative overflow-hidden bg-gradient-to-br from-[#07111f] via-[#0b1c31] to-[#0d2e3d] text-white shadow-md">
        <div className="pointer-events-none absolute -right-24 -top-24 h-60 w-60 rounded-full bg-teal-400/15 blur-3xl" />
        <div className="relative mx-auto max-w-[1600px] px-4 py-3.5 sm:px-6">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            {/* Identity */}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded border border-teal-400/35 bg-teal-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.16em] text-teal-300">
                  Hyperfeeds Logistics
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                  <Activity className="h-3 w-3" /> {metrics.availabilityPct}% Fleet Ready
                </span>
              </div>
              <h1 className="mt-1 text-lg font-extrabold tracking-tight text-white">
                Fleet Operations Control Tower
              </h1>
              <p className="text-[11px] text-slate-300/80">
                {metrics.total} trucks · {metrics.totalCapacity} t fleet capacity · {inboundTransporters.length} approved hired carriers
              </p>
            </div>

            {/* 4 Executive Frosted KPI Tiles */}
            <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-4 xl:max-w-2xl">
              <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-300">Available / Ready</span>
                <p className="mt-0.5 font-mono text-xl font-extrabold text-emerald-300">
                  {metrics.available} <span className="text-xs font-medium text-slate-300">/ {metrics.total}</span>
                </p>
                <p className="text-[10px] text-slate-300/80">{metrics.totalCapacity} t total payload</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-300">Active On Road</span>
                <p className="mt-0.5 font-mono text-xl font-extrabold text-sky-300">{metrics.onRoad}</p>
                <p className="text-[10px] text-slate-300/80">{metrics.activeTrips} open trip{metrics.activeTrips === 1 ? '' : 's'}</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-300">Fleet Spend (YTD)</span>
                <p className="mt-0.5 font-mono text-xl font-extrabold text-white">
                  ${Math.round(metrics.totalFuelUsd + metrics.totalMaintUsd).toLocaleString()}
                </p>
                <p className="text-[10px] text-slate-300/80">
                  Fuel ${Math.round(metrics.totalFuelUsd).toLocaleString()} · Svc ${Math.round(metrics.totalMaintUsd).toLocaleString()}
                </p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-300">Attention</span>
                <p
                  className={`mt-0.5 font-mono text-xl font-extrabold ${
                    metrics.openBreakdowns > 0
                      ? 'text-rose-300'
                      : metrics.workshop + metrics.complianceWarnings > 0
                        ? 'text-amber-300'
                        : 'text-teal-300'
                  }`}
                >
                  {metrics.openBreakdowns + metrics.workshop + metrics.complianceWarnings}
                </p>
                <p className="text-[10px] text-slate-300/80">
                  {metrics.openBreakdowns} brk · {metrics.workshop} shop · {metrics.complianceWarnings} docs
                </p>
              </div>
            </div>

            {/* Clean Restrained Action Cluster */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setDispatchPreselect(null);
                  setShowDispatchModal(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-400 px-3 py-2 text-xs font-extrabold text-slate-950 shadow-xs transition hover:bg-teal-300"
              >
                <Play className="h-3.5 w-3.5" /> Dispatch Truck
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingVehicle(null);
                  setShowVehicleModal(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-2 text-xs font-semibold text-white transition hover:bg-white/20"
              >
                <Plus className="h-3.5 w-3.5 text-teal-300" /> Truck
              </button>
              <button
                type="button"
                onClick={exportFleetWorkbook}
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-2 text-xs font-semibold text-white transition hover:bg-white/20"
                title="Export Fleet Excel"
              >
                <Download className="h-3.5 w-3.5 text-amber-300" />
              </button>
              <button
                type="button"
                onClick={() => void fetchFleetData(false)}
                disabled={refreshing}
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-2 text-xs font-semibold text-white transition hover:bg-white/20 disabled:opacity-50"
                title="Refresh fleet data"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-4 px-4 pt-4 sm:px-6">
        {/* 2. Clean Zero-Scroll Navigation Bar + Search */}
        <div className="flex flex-col gap-2.5 rounded-xl border border-slate-300/85 bg-[#0d1f35] p-2 text-white shadow-sm lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-1">
            {navTabs.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    active
                      ? 'bg-teal-400 text-slate-950 shadow-xs'
                      : 'text-slate-200 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                  {tab.badge !== undefined && tab.badge > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] font-extrabold ${
                        active
                          ? 'bg-slate-950/20 text-slate-950'
                          : tab.alert
                            ? 'bg-rose-500 text-white'
                            : 'bg-white/15 text-slate-100'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="relative w-full lg:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search truck, driver, route..."
              className="w-full rounded-lg border border-white/15 bg-white/10 py-1.5 pl-8 pr-3 text-xs text-white placeholder:text-slate-400 focus:border-teal-400 focus:bg-white/15 focus:outline-none"
            />
          </div>
        </div>

        {/* Loading State */}
        {loading ? (
          <div className="flex min-h-[45vh] flex-col items-center justify-center rounded-xl border border-slate-300/80 bg-[#f7fafd]">
            <div className="h-7 w-7 animate-spin rounded-full border-2 border-slate-300 border-t-teal-600" />
            <p className="mt-3 text-xs font-bold text-slate-600">Loading Hyperfeeds Fleet Control Tower...</p>
          </div>
        ) : (
          <>
            {/* TAB 1: CONTROL TOWER */}
            {activeTab === 'tower' && (
              <FleetControlTower
                vehicles={vehicles}
                allocations={allocations}
                maintenanceRecords={maintenanceRecords}
                breakdowns={breakdowns}
                liveDispatches={liveDispatches}
                liveWeighbridgeTickets={liveWeighbridgeTickets}
                fuelLogs={fuelLogs}
                selectedVehicleId={selectedVehicleId}
                onSelectVehicle={setSelectedVehicleId}
                statusFilter={statusFilter}
                onStatusFilterChange={setStatusFilter}
                search={search}
                onDispatchTruck={(v) => {
                  setDispatchPreselect(v);
                  setShowDispatchModal(true);
                }}
                onCompleteTrip={setCompletingAllocation}
                onEditVehicle={(v) => {
                  setEditingVehicle(v);
                  setShowVehicleModal(true);
                }}
                onLogService={(v) => {
                  setServicePreselect(v);
                  setShowServiceModal(true);
                }}
                onReportBreakdown={(v) => {
                  setBreakdownPreselect(v);
                  setShowBreakdownModal(true);
                }}
                onOpenFuelTab={() => {
                  setFuelWorkshopView('fuel');
                  setActiveTab('fuel_workshop');
                }}
                onOpenComplianceTab={() => {
                  setAssetsView('compliance');
                  setActiveTab('assets_compliance');
                }}
                onOpenAnalyticsTab={() => setActiveTab('analytics')}
              />
            )}

            {/* TAB 2: MOVEMENTS (IN & OUT) */}
            {activeTab === 'trips' && (
              <FleetTripsPanel
                allocations={allocations}
                vehicles={vehicles}
                liveDispatches={liveDispatches}
                liveWeighbridgeTickets={liveWeighbridgeTickets}
                search={search}
                onNewAllocation={() => {
                  setDispatchPreselect(null);
                  setShowDispatchModal(true);
                }}
                onCompleteTrip={setCompletingAllocation}
              />
            )}

            {/* TAB 3: FUEL & WORKSHOP */}
            {activeTab === 'fuel_workshop' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-300/85 bg-[#f8fbfe] px-4 py-2.5 shadow-xs">
                  <div className="inline-flex gap-1 rounded-lg bg-[#e6eef7] p-1 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => setFuelWorkshopView('fuel')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
                        fuelWorkshopView === 'fuel' ? 'bg-[#0d1f35] text-teal-300 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Fuel className="h-3.5 w-3.5" /> Diesel &amp; Fuel Control
                    </button>
                    <button
                      type="button"
                      onClick={() => setFuelWorkshopView('workshop')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
                        fuelWorkshopView === 'workshop' ? 'bg-[#0d1f35] text-amber-300 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Wrench className="h-3.5 w-3.5" /> Workshop &amp; Breakdowns ({metrics.openService + metrics.openBreakdowns})
                    </button>
                  </div>
                </div>

                {fuelWorkshopView === 'fuel' && (
                  <HyperfeedsFleetIntelligence
                    mode="fuel"
                    vehicles={vehicles}
                    maintenanceRecords={maintenanceRecords}
                    liveDispatches={liveDispatches}
                    userId={profile?.id}
                  />
                )}

                {fuelWorkshopView === 'workshop' && (
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                {/* Service & Repairs */}
                <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-sm xl:col-span-7">
                  <div className="flex items-center justify-between gap-2 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
                    <div className="flex items-center gap-2">
                      <Wrench className="h-4 w-4 text-amber-300" />
                      <div>
                        <h2 className="text-sm font-bold text-white">Workshop &amp; Preventative Service</h2>
                        <p className="text-[11px] text-slate-300/85">Scheduled services, tyres, and repairs</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setServicePreselect(null);
                        setShowServiceModal(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-300"
                    >
                      <Plus className="h-3.5 w-3.5" /> Log Service
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-[#e6eef7] text-left text-[10px] font-bold uppercase text-slate-500">
                          <th className="px-3 py-2">Job # / Truck</th>
                          <th className="px-3 py-2">Work Description</th>
                          <th className="px-3 py-2 text-right">Cost</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200/80">
                        {maintenanceRecords.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="px-4 py-10 text-center text-slate-400">
                              No workshop jobs logged yet.
                            </td>
                          </tr>
                        ) : (
                          maintenanceRecords.map((m) => {
                            const v = m.vehicles || vehicleMap.get(m.vehicle_id);
                            return (
                              <tr key={m.id} className="odd:bg-white even:bg-[#f2f6fb]">
                                <td className="px-3 py-2.5">
                                  <span className="block font-mono font-bold text-slate-900">{v?.registration_number || '—'}</span>
                                  <span className="font-mono text-[10px] text-slate-500">{m.maintenance_number}</span>
                                </td>
                                <td className="px-3 py-2.5">
                                  <span className="block font-semibold text-slate-800">{m.description}</span>
                                  <span className="text-[10.5px] text-slate-500">
                                    {m.work_done_by} · {formatFleetDate(m.service_date)} · {Number(m.odometer_reading_km || 0).toLocaleString()} km
                                  </span>
                                </td>
                                <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900">
                                  ${Number(m.cost_usd || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                                </td>
                                <td className="px-3 py-2.5">
                                  <span
                                    className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                                      m.status === 'completed'
                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                        : 'border-amber-200 bg-amber-50 text-amber-800'
                                    }`}
                                  >
                                    {m.status.replace('_', ' ')}
                                  </span>
                                </td>
                                <td className="px-3 py-2.5 text-right">
                                  {m.status !== 'completed' && (
                                    <button
                                      type="button"
                                      disabled={saving}
                                      onClick={() => void handleCompleteService(m)}
                                      className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-800 hover:bg-emerald-100"
                                    >
                                      <CheckCircle2 className="h-3 w-3" /> Complete
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>

                {/* Breakdown & Recovery */}
                <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-sm xl:col-span-5">
                  <div className="flex items-center justify-between gap-2 bg-gradient-to-r from-[#2c0d16] via-[#4a1220] to-[#681829] px-4 py-3 text-white">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 text-rose-300" />
                      <div>
                        <h2 className="text-sm font-bold text-white">Roadside Breakdowns</h2>
                        <p className="text-[11px] text-rose-200/85">Emergency dispatch &amp; cargo rescue</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setBreakdownPreselect(null);
                        setShowBreakdownModal(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-400"
                    >
                      <AlertTriangle className="h-3.5 w-3.5" /> Report
                    </button>
                  </div>
                  <div className="divide-y divide-slate-200/80">
                    {breakdowns.length === 0 ? (
                      <div className="px-4 py-12 text-center text-xs text-emerald-700">
                        <CheckCircle2 className="mx-auto mb-1.5 h-6 w-6 text-emerald-600" />
                        No roadside breakdowns recorded.
                      </div>
                    ) : (
                      breakdowns.map((b) => {
                        const v = b.vehicles || vehicleMap.get(b.vehicle_id);
                        const isResolved = b.status === 'resolved';
                        return (
                          <div key={b.id} className="p-3.5 bg-white hover:bg-slate-50">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-xs font-extrabold text-slate-900">
                                    {v?.registration_number || 'Truck'}
                                  </span>
                                  <span className="font-mono text-[10px] text-slate-400">{b.incident_number}</span>
                                </div>
                                <p className="mt-0.5 text-xs font-bold text-rose-800">{b.location}</p>
                                <p className="mt-0.5 text-[11px] text-slate-600">{b.description}</p>
                              </div>
                              {!isResolved ? (
                                <button
                                  type="button"
                                  onClick={() => setResolvingBreakdown(b)}
                                  className="shrink-0 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-800 hover:bg-emerald-100"
                                >
                                  Resolve
                                </button>
                              ) : (
                                <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                                  Resolved
                                </span>
                              )}
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-3 text-[10.5px] text-slate-500">
                              <span>Driver: {b.driver_name}</span>
                              <span>Cargo: <strong className="uppercase">{b.cargo_status}</strong></span>
                              {b.downtime_hours ? <span>Downtime: {b.downtime_hours}h</span> : null}
                              {b.repair_cost_usd ? <span>Cost: ${b.repair_cost_usd}</span> : null}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>
              </div>
                )}
              </div>
            )}

            {/* TAB 4: ASSETS, COMPLIANCE & HIRED CARRIERS */}
            {activeTab === 'assets_compliance' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-300/85 bg-[#f8fbfe] px-4 py-2.5 shadow-xs">
                  <div className="inline-flex flex-wrap gap-1 rounded-lg bg-[#e6eef7] p-1 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => setAssetsView('fleet')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
                        assetsView === 'fleet' ? 'bg-[#0d1f35] text-teal-300 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Truck className="h-3.5 w-3.5" /> Trucks &amp; Drivers ({vehicles.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setAssetsView('compliance')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
                        assetsView === 'compliance' ? 'bg-[#0d1f35] text-teal-300 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <ShieldCheck className="h-3.5 w-3.5" /> ZINARA &amp; Pre-Trip
                    </button>
                    <button
                      type="button"
                      onClick={() => setAssetsView('hired')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
                        assetsView === 'hired' ? 'bg-[#0d1f35] text-teal-300 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Building2 className="h-3.5 w-3.5" /> Hired Carriers ({inboundTransporters.length})
                    </button>
                  </div>
                </div>

                {assetsView === 'fleet' && (
                  <div className="space-y-4">
                    <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
                        <div>
                          <h2 className="text-sm font-bold text-white">Hyperfeeds Vehicle Asset Register</h2>
                          <p className="text-[11px] text-slate-300/85">Click Edit on any truck to update odometer, driver, ZINARA, or insurance dates</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingVehicle(null);
                            setShowVehicleModal(true);
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-teal-400 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-teal-300"
                        >
                          <Plus className="h-3.5 w-3.5" /> Register Vehicle
                        </button>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 bg-[#e6eef7] text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                              <th className="px-4 py-2.5">Registration &amp; Model</th>
                              <th className="px-4 py-2.5">Driver</th>
                              <th className="px-4 py-2.5 text-right">Capacity</th>
                              <th className="px-4 py-2.5 text-right">Odometer</th>
                              <th className="px-4 py-2.5">ZINARA / License</th>
                              <th className="px-4 py-2.5">Insurance</th>
                              <th className="px-4 py-2.5">Status</th>
                              <th className="px-4 py-2.5 text-right">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200/80">
                            {vehicles
                              .filter(
                                (v) =>
                                  !search.trim() ||
                                  v.registration_number.toLowerCase().includes(search.toLowerCase()) ||
                                  v.make_model.toLowerCase().includes(search.toLowerCase()) ||
                                  (v.assigned_driver_name || '').toLowerCase().includes(search.toLowerCase())
                              )
                              .map((v) => {
                                const lic = getExpiryMeta(v.license_expiry_date);
                                const ins = getExpiryMeta(v.insurance_expiry_date);
                                return (
                                  <tr key={v.id} className="odd:bg-[#f9fbfd] even:bg-[#eff5fb] hover:bg-teal-50/50">
                                    <td className="px-4 py-2.5">
                                      <span className="font-mono font-extrabold text-slate-900">{v.registration_number}</span>
                                      <span className="ml-1.5 rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-600">
                                        {v.ownership}
                                      </span>
                                      <span className="block text-[11px] text-slate-600">{v.make_model}</span>
                                    </td>
                                    <td className="px-4 py-2.5">
                                      <span className="block font-semibold text-slate-800">{v.assigned_driver_name || 'Unassigned'}</span>
                                      <span className="text-[10.5px] text-slate-500">{v.driver_phone || '—'}</span>
                                    </td>
                                    <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900">{v.capacity_tons} t</td>
                                    <td className="px-4 py-2.5 text-right font-mono text-slate-800">
                                      {Number(v.current_odometer_km || 0) > 0 ? `${Number(v.current_odometer_km).toLocaleString()} km` : '—'}
                                      {v.next_service_due_km ? (
                                        <span className="block text-[10px] text-slate-500">Svc @ {v.next_service_due_km.toLocaleString()}</span>
                                      ) : null}
                                    </td>
                                    <td className="px-4 py-2.5">
                                      <span className={`font-semibold ${lic.tone === 'expired' ? 'text-rose-700' : lic.tone === 'warn' ? 'text-amber-700' : lic.tone === 'ok' ? 'text-emerald-700' : 'text-slate-400'}`}>
                                        {lic.label}
                                      </span>
                                    </td>
                                    <td className="px-4 py-2.5">
                                      <span className={`font-semibold ${ins.tone === 'expired' ? 'text-rose-700' : ins.tone === 'warn' ? 'text-amber-700' : ins.tone === 'ok' ? 'text-emerald-700' : 'text-slate-400'}`}>
                                        {ins.label}
                                      </span>
                                    </td>
                                    <td className="px-4 py-2.5">
                                      <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                                        {v.status.replace('_', ' ')}
                                      </span>
                                    </td>
                                    <td className="px-4 py-2.5 text-right">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingVehicle(v);
                                          setShowVehicleModal(true);
                                        }}
                                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                                      >
                                        <Edit2 className="h-3 w-3" /> Edit
                                      </button>
                                    </td>
                                  </tr>
                                );
                              })}
                          </tbody>
                        </table>
                      </div>
                    </section>

                    <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-sm">
                      <div className="flex items-center justify-between border-b border-slate-200 bg-[#e6eef7] px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <User className="h-4 w-4 text-teal-800" />
                          <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                            Driver Operations Scorecard
                          </h3>
                        </div>
                        <span className="font-mono text-[11px] font-bold text-slate-500">{driverScorecard.length} drivers</span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 bg-slate-50 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                              <th className="px-4 py-2">Driver</th>
                              <th className="px-4 py-2">Primary Truck</th>
                              <th className="px-4 py-2">Phone</th>
                              <th className="px-4 py-2 text-right">Trips</th>
                              <th className="px-4 py-2 text-right">Tonnes Hauled</th>
                              <th className="px-4 py-2 text-right">Avg Fuel Efficiency</th>
                              <th className="px-4 py-2 text-right">Breakdowns</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200/70">
                            {driverScorecard.map((d) => (
                              <tr key={d.driver} className="odd:bg-white even:bg-[#f2f6fb]">
                                <td className="px-4 py-2 font-bold text-slate-900">{d.driver}</td>
                                <td className="px-4 py-2 font-mono font-semibold text-teal-800">{d.truck}</td>
                                <td className="px-4 py-2 text-slate-600">{d.phone}</td>
                                <td className="px-4 py-2 text-right font-mono font-bold">{d.trips}</td>
                                <td className="px-4 py-2 text-right font-mono font-bold text-slate-900">{d.tonnes.toFixed(1)} t</td>
                                <td className="px-4 py-2 text-right font-mono text-slate-700">
                                  {d.km > 0 && d.litres > 0 ? `${(d.km / d.litres).toFixed(2)} km/L` : '—'}
                                </td>
                                <td className="px-4 py-2 text-right font-mono font-bold">
                                  <span className={d.breakdowns > 0 ? 'text-rose-700' : 'text-emerald-700'}>{d.breakdowns}</span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  </div>
                )}

                {assetsView === 'compliance' && (
                  <HyperfeedsFleetIntelligence
                    mode="compliance"
                    vehicles={vehicles}
                    maintenanceRecords={maintenanceRecords}
                    liveDispatches={liveDispatches}
                    userId={profile?.id}
                  />
                )}

                {assetsView === 'hired' && (
                <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
                    <div className="flex items-center gap-2">
                      <Building2 className="h-4 w-4 text-teal-300" />
                      <div>
                        <h3 className="text-sm font-bold text-white">Approved Hired &amp; Subcontracted Carriers</h3>
                        <p className="text-[11px] text-slate-300/85">Synced from Inbound Transport Controls &amp; Sage Supplier Accounts</p>
                      </div>
                    </div>
                    <Link
                      to="/inbound-transport"
                      className="inline-flex items-center gap-1 rounded-lg bg-teal-400 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-teal-300"
                    >
                      Open Inbound Transport Costs <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-[#e6eef7] text-left text-[10px] font-bold uppercase text-slate-500">
                          <th className="px-4 py-2">Code</th>
                          <th className="px-4 py-2">Transporter</th>
                          <th className="px-4 py-2">Sage Supplier Account</th>
                          <th className="px-4 py-2">Contact</th>
                          <th className="px-4 py-2">Terms</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200/80">
                        {inboundTransporters.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                              No approved transporters registered yet.
                            </td>
                          </tr>
                        ) : (
                          inboundTransporters.map((t: any) => (
                            <tr key={t.id} className="odd:bg-white even:bg-[#f2f6fb]">
                              <td className="px-4 py-2 font-mono font-bold text-slate-900">{t.transporter_code}</td>
                              <td className="px-4 py-2 font-bold text-slate-800">{t.name}</td>
                              <td className="px-4 py-2 font-mono text-teal-800">{t.sage_supplier_account || 'Not mapped'}</td>
                              <td className="px-4 py-2 text-slate-600">{t.contact_name || '—'} {t.contact_phone ? `· ${t.contact_phone}` : ''}</td>
                              <td className="px-4 py-2 font-mono text-slate-600">{t.payment_terms_days || 30}d · {t.default_currency || 'USD'}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
                )}
              </div>
            )}

            {/* TAB 5: EXECUTIVE FLEET ANALYTICS */}
            {activeTab === 'analytics' && (
              <FleetAnalyticsPanel
                vehicles={vehicles}
                allocations={allocations}
                maintenanceRecords={maintenanceRecords}
                breakdowns={breakdowns}
                liveDispatches={liveDispatches}
                liveWeighbridgeTickets={liveWeighbridgeTickets}
                fuelLogs={fuelLogs}
                onExportExcel={exportFleetWorkbook}
                onSelectVehicle={(id) => {
                  setSelectedVehicleId(id);
                  setActiveTab('tower');
                }}
              />
            )}
          </>
        )}
      </main>

      {/* Modals */}
      <VehicleModal
        open={showVehicleModal}
        editingVehicle={editingVehicle}
        onClose={() => {
          setShowVehicleModal(false);
          setEditingVehicle(null);
        }}
        onSave={handleSaveVehicle}
        saving={saving}
      />
      <DispatchTruckModal
        open={showDispatchModal}
        vehicles={vehicles}
        branches={branches}
        preselectedVehicle={dispatchPreselect}
        onClose={() => {
          setShowDispatchModal(false);
          setDispatchPreselect(null);
        }}
        onSave={handleDispatchTruck}
        saving={saving}
      />
      <CompleteTripModal
        allocation={completingAllocation}
        vehicle={completingAllocation ? vehicleMap.get(completingAllocation.vehicle_id) : undefined}
        onClose={() => setCompletingAllocation(null)}
        onConfirm={handleCompleteTrip}
        saving={saving}
      />
      <LogServiceModal
        open={showServiceModal}
        vehicles={vehicles}
        preselectedVehicle={servicePreselect}
        onClose={() => {
          setShowServiceModal(false);
          setServicePreselect(null);
        }}
        onSave={handleLogService}
        saving={saving}
      />
      <ReportBreakdownModal
        open={showBreakdownModal}
        vehicles={vehicles}
        preselectedVehicle={breakdownPreselect}
        onClose={() => {
          setShowBreakdownModal(false);
          setBreakdownPreselect(null);
        }}
        onSave={handleReportBreakdown}
        saving={saving}
      />
      <ResolveBreakdownModal
        breakdown={resolvingBreakdown}
        vehicle={resolvingBreakdown ? vehicleMap.get(resolvingBreakdown.vehicle_id) : undefined}
        onClose={() => setResolvingBreakdown(null)}
        onConfirm={handleResolveBreakdown}
        saving={saving}
      />
    </div>
  );
}
