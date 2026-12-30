import { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Plus, Search, Eye, Truck, MapPin, Package, AlertTriangle, FileText, X, Scale,
  Warehouse as WarehouseIcon, Calendar, User, Route, Clock, CheckCircle2, Box, ArrowRight,
  Pencil, Sparkles, Printer, RefreshCw, Building, ShieldCheck, DollarSign, Check, Phone, FileCheck, ChevronRight
} from 'lucide-react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { generateDispatchNumber } from '../lib/batchNumberGenerator';
import type { DispatchOrder, DispatchItem, Branch, Warehouse, Formulation } from '../types/database';
import Modal from '../components/ui/Modal';
import { Dialog, DialogContent } from '../components/ui/dialog';
import { Badge } from '../components/ui/badge';
import StatusBadge from '../components/ui/StatusBadge';
import ApprovalButtons from '../components/approval/ApprovalButtons';
import ApprovalHistory from '../components/approval/ApprovalHistory';
import { validateFGStockAvailability, StockError } from '../lib/stockValidation';
import StockOverrideModal from '../components/stock/StockOverrideModal';
import DeliveryNoteModal from '../components/dispatch/DeliveryNoteModal';
import BranchReturnsPanel from '../components/dispatch/BranchReturnsPanel';
import { bagSizeKg, bagsFromKg, kgFromBags } from '../lib/bagUnits';

type Tab = 'all' | 'pending' | 'loading' | 'dispatched' | 'in_transit' | 'delivered';
const TABS: { key: Tab; label: string }[] = [
  { key: 'all', label: 'All Dispatches' },
  { key: 'pending', label: 'Pending' },
  { key: 'loading', label: 'Loading' },
  { key: 'dispatched', label: 'Dispatched' },
  { key: 'in_transit', label: 'In Transit' },
  { key: 'delivered', label: 'Delivered' },
];

type CrmCustomerOption = { id: string; legal_name: string; trading_name: string | null; sage_customer_code: string | null; tax_number: string | null };
type CrmWonDeal = { id: string; title: string; customer_id: string | null };
const crmCustomerName = (c: CrmCustomerOption) => c.trading_name || c.legal_name;
const crmCustomerLabel = (c: CrmCustomerOption) => `${crmCustomerName(c)}${c.sage_customer_code ? ` · ${c.sage_customer_code}` : ''}`;

type DispatchDraftItem = { formulation_id: string; batch_number: string; quantity: number; quantity_bags: number; bag_size_kg: number; unit: string };
const EMPTY_ITEM: DispatchDraftItem = { formulation_id: '', batch_number: '', quantity: 0, quantity_bags: 0, bag_size_kg: 50, unit: 'kg' };

// Hyperfeeds fleet trucks and drivers (merged with live fleet_vehicles from Supabase)
type FleetTruckOption = { reg: string; model: string; driver: string };
const DEFAULT_FLEET_TRUCKS: FleetTruckOption[] = [
  { reg: 'AGZ1065', model: 'Shacman X3000', driver: 'Tinashe Mutsererwa' },
  { reg: 'AEC5643', model: 'UD Trucks UD80', driver: 'Kelvin Chiota' },
  { reg: 'AFE9144', model: 'MAN Truck', driver: 'Kudzie Mararanda' },
  { reg: 'AGJ8855', model: 'Shacman X3000', driver: 'Simon Mujere' },
  { reg: 'AGJ8744', model: 'Shacman H3000', driver: 'Foster Tigere' },
  { reg: 'AGK4207', model: 'Mitsubishi Fuso', driver: 'Yolisha' },
  { reg: 'AHG 2020', model: 'Toyota Dyna', driver: 'Elias Ngwerume' },
];

export default function DispatchPage() {
  const { profile } = useAuth();
  const isFinance = profile?.role === 'finance' || profile?.role === 'accountant' || profile?.role === 'admin';

  const [orders, setOrders] = useState<DispatchOrder[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [formulations, setFormulations] = useState<Formulation[]>([]);
  const [fleetTrucks, setFleetTrucks] = useState<FleetTruckOption[]>(DEFAULT_FLEET_TRUCKS);
  const [showTruckDropdown, setShowTruckDropdown] = useState(false);
  const [showDriverDropdown, setShowDriverDropdown] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>('all');
  const [hubMode, setHubMode] = useState<'dispatches' | 'branch_to_pd' | 'branch_to_deb'>('dispatches');
  const [raisingIbtId, setRaisingIbtId] = useState<string | null>(null);
  const [ibtModalOrder, setIbtModalOrder] = useState<DispatchOrder | null>(null);
  const [ibtModalItems, setIbtModalItems] = useState<DispatchItem[]>([]);
  const [ibtModalLoading, setIbtModalLoading] = useState(false);
  const [ibtModalRef, setIbtModalRef] = useState('');
  const [linkedBranchOrder, setLinkedBranchOrder] = useState<{
    id: string;
    order_number: string;
    branch_id: string | null;
    branch_name: string;
    items: Array<{ formulation_id: string; qty_bags: number; bag_size_kg: number }>;
    extra_items?: Array<{ id: string; category: string; sage_code: string; name: string; quantity: number; unit: string; post_to_sage: boolean }>;
  } | null>(null);
  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [viewOrder, setViewOrder] = useState<DispatchOrder | null>(null);
  const [viewItems, setViewItems] = useState<DispatchItem[]>([]);

  // D-Note Modal State
  const [showDNote, setShowDNote] = useState(false);
  const [dnoteOrder, setDNoteOrder] = useState<DispatchOrder | null>(null);
  const [dnoteItems, setDNoteItems] = useState<DispatchItem[]>([]);



  // Accounts Approval Modal State
  const [showAccountsApproveModal, setShowAccountsApproveModal] = useState(false);
  const [accountsApproveOrder, setAccountsApproveOrder] = useState<DispatchOrder | null>(null);
  const [accountsApproveItems, setAccountsApproveItems] = useState<DispatchItem[]>([]);
  const [accountsNotes, setAccountsNotes] = useState('');

  const initForm = {
    dispatch_type: 'branch_transfer' as 'branch_transfer' | 'customer_direct',
    customer_name: '',
    customer_code: '',
    branch_id: '',
    warehouse_id: '',
    dispatch_date: format(new Date(), 'yyyy-MM-dd'),
    vehicle_number: '',
    driver_name: '',
    driver_phone: '',
    is_hired_truck: false,
    transporter_name: '',
    trailer_number: '',
    physical_dnote_number: '',
    hfdn_reference: '',
    order_number: '',
    vat_number: '',
    delivery_notes: '',
  };

  const [form, setForm] = useState(initForm);
  const [items, setItems] = useState([{ ...EMPTY_ITEM }]);
  const [saving, setSaving] = useState(false);
  const [dispatchNumber, setDispatchNumber] = useState<string>('');
  const [stockErrors, setStockErrors] = useState<StockError[]>([]);
  const [showStockOverride, setShowStockOverride] = useState(false);
  const [pendingDeliverCallback, setPendingDeliverCallback] = useState<(() => Promise<void>) | null>(null);
  const [batchNumbers, setBatchNumbers] = useState<{ [key: string]: string[] }>({});
  const [stockBalances, setStockBalances] = useState<Record<string, number>>({});
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [crmCustomers, setCrmCustomers] = useState<CrmCustomerOption[]>([]);
  const [crmWonDeals, setCrmWonDeals] = useState<CrmWonDeal[]>([]);
  const [crmLink, setCrmLink] = useState<{ customerId: string; opportunityId: string }>({ customerId: '', opportunityId: '' });

  // CRM is optional for Logistics: a failed lookup leaves the form fully manual.
  const loadCrmOptions = useCallback(async () => {
    const customers: CrmCustomerOption[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from('crm_customers').select('id, legal_name, trading_name, sage_customer_code, tax_number').order('legal_name').range(from, from + 999);
      if (error || !data) break;
      customers.push(...(data as CrmCustomerOption[]));
      if (data.length < 1000) break;
    }
    setCrmCustomers(customers);
    const { data: deals } = await supabase.from('crm_opportunities').select('id, title, customer_id').eq('status', 'won').order('updated_at', { ascending: false }).limit(200);
    const { data: linked, error: linkError } = await supabase.from('dispatch_orders').select('crm_opportunity_id').not('crm_opportunity_id', 'is', null);
    if (linkError) { setCrmWonDeals([]); return; }
    const used = new Set((linked || []).map((row: { crm_opportunity_id: string | null }) => row.crm_opportunity_id));
    setCrmWonDeals(((deals || []) as CrmWonDeal[]).filter((deal) => !used.has(deal.id)));
  }, []);

  const applyCrmCustomer = (customer: CrmCustomerOption, opportunityId = '') => {
    setCrmLink({ customerId: customer.id, opportunityId });
    setForm((prev) => ({
      ...prev,
      dispatch_type: 'customer_direct',
      customer_name: crmCustomerName(customer),
      customer_code: customer.sage_customer_code || prev.customer_code,
      vat_number: prev.vat_number || customer.tax_number || '',
    }));
  };

  const getFormulationBagSize = (formulationId: string) => {
    const formulation = formulations.find((f) => f.id === formulationId);
    const variantSize = formulation?.unit_size_variants?.[0]?.size;
    const namedSize = formulation?.name?.match(/(\d+)\s*kg/i)?.[1];
    return bagSizeKg(variantSize || namedSize || 50);
  };

  const fetchOrders = useCallback(async () => {
    // Some live databases retain dispatch_orders.created_by without a foreign
    // key to profiles. Do not embed that optional relationship: PostgREST
    // rejects the entire dispatch query when the FK is absent.
    let q = supabase.from('dispatch_orders').select('*, branches(name, code, sage_code), warehouses(name, code)').order('created_at', { ascending: false });
    if (tab !== 'all') q = q.eq('status', tab);
    const { data } = await q;
    if (data) setOrders(data as DispatchOrder[]);
  }, [tab]);

  useEffect(() => {
    fetchOrders();
    const channel = supabase
      .channel('dispatch-orders-live-ibt')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dispatch_orders' }, () => {
        void fetchOrders();
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchOrders]);

  // Step 2 IBT: Open Finance IBT Review & Approval Modal (DEB 17 -> GIT 14 Goods In Transit)
  const handleRaiseIbtToTransit = async (order: DispatchOrder) => {
    if (!isFinance) {
      toast.error('Only Finance / Admin can raise an IBT to Goods In Transit (GIT).');
      return;
    }
    if (order.dispatch_type !== 'branch_transfer') return;
    const defaultIbtRef = (order.hfdn_reference || `IBT-${order.dispatch_number}`).trim();
    setIbtModalOrder(order);
    setIbtModalRef(defaultIbtRef);
    setIbtModalItems([]);
    setIbtModalLoading(true);
    try {
      const { data } = await supabase
        .from('dispatch_items')
        .select('*, formulations(name, code, sage_code)')
        .eq('dispatch_order_id', order.id);
      setIbtModalItems((data || []) as DispatchItem[]);
    } finally {
      setIbtModalLoading(false);
    }
  };

  const confirmRaiseIbtToTransit = async () => {
    if (!ibtModalOrder || !isFinance) return;
    const order = ibtModalOrder;
    const defaultIbtRef = (order.hfdn_reference || `IBT-${order.dispatch_number}`).trim();
    const ibtRef = (ibtModalRef.trim() || defaultIbtRef).substring(0, 50);
    if (!ibtRef) {
      toast.error('Enter an IBT Reference # before posting.');
      return;
    }
    setRaisingIbtId(order.id);
    try {
      const { data: claimed, error: updErr } = await supabase
        .from('dispatch_orders')
        .update({
          ibt_transit_status: 'queued',
          ibt_transit_reference: ibtRef,
          hfdn_reference: ibtRef,
          ibt_transit_raised_by: profile?.id || null,
          ibt_transit_raised_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        } as any)
        .eq('id', order.id)
        .in('ibt_transit_status', ['not_started', 'failed'])
        .select('id')
        .maybeSingle();
      if (updErr) throw updErr;
      if (!claimed) {
        toast.error(`IBT for ${order.dispatch_number} was already raised or posted.`);
        setIbtModalOrder(null);
        await fetchOrders();
        return;
      }

      const { error: syncErr } = await supabase.from('sync_log').insert({
        event_type: 'dispatch_ibt_to_transit',
        reference_type: 'dispatch_orders',
        reference_id: order.id,
        status: 'pending',
        message: `Finance queued Unprocessed Sage IBT ${ibtRef} (DEB -> ${(order.branches as any)?.sage_warehouse_code || (order.branches as any)?.name || 'Branch'})`,
        details: {
          dispatch_number: order.dispatch_number,
          ibt_reference: ibtRef,
          branch_id: order.branch_id,
          mode: 'native_unprocessed_ibt',
        },
      });
      if (syncErr) {
        await supabase
          .from('dispatch_orders')
          .update({
            ibt_transit_status: 'failed',
            ibt_transit_sage_response: { status: 'failed', message: syncErr.message },
            updated_at: new Date().toISOString(),
          } as any)
          .eq('id', order.id)
          .eq('ibt_transit_status', 'queued');
        throw syncErr;
      }

      toast.success(`Unprocessed IBT queued for Sage (Ref ${ibtRef}) — will appear in Sage Warehouse IBT Issue.`);
      setIbtModalOrder(null);
      await fetchOrders();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to queue Unprocessed IBT for Sage.');
    } finally {
      setRaisingIbtId(null);
    }
  };

  useEffect(() => {
    const load = async () => {
      const [b, w, f, v, debStockRes] = await Promise.all([
        supabase.from('branches').select('*').eq('is_active', true).order('name'),
        supabase.from('warehouses').select('*').eq('is_active', true).eq('type', 'finished_goods').is('branch_id', null).order('name'),
        supabase.from('formulations').select('*').neq('status', 'archived').order('name'),
        supabase.from('fleet_vehicles').select('registration_number, make_model, assigned_driver_name').order('registration_number'),
        supabase.from('sage_stock_balances').select('sage_code, quantity').eq('warehouse_id', 17),
      ]);
      if (b.data) setBranches(b.data);
      if (w.data) {
        setWarehouses(w.data);
        const defaultWarehouse = w.data.find(wh => wh.code === 'DEB') || w.data.find(wh => wh.code === 'DSP');
        if (defaultWarehouse) {
          setForm(prev => ({ ...prev, warehouse_id: defaultWarehouse.id }));
        }
      }
      if (f.data) {
        setFormulations(f.data);
        if (debStockRes.data) {
          const byCode = new Map<string, number>();
          for (const row of debStockRes.data as Array<{ sage_code: string | null; quantity: number | null }>) {
            const key = String(row.sage_code || '').trim().toUpperCase();
            if (key) byCode.set(key, Number(row.quantity || 0));
          }
          const initialBalances: Record<string, number> = {};
          for (const formRow of f.data as Formulation[]) {
            const sageKey = String(formRow.sage_code || '').trim().toUpperCase();
            const codeKey = String(formRow.code || '').trim().toUpperCase();
            if (sageKey && byCode.has(sageKey)) {
              initialBalances[formRow.id] = byCode.get(sageKey)!;
            } else if (codeKey && byCode.has(codeKey)) {
              initialBalances[formRow.id] = byCode.get(codeKey)!;
            }
          }
          setStockBalances((prev) => ({ ...initialBalances, ...prev }));
        }
      }
      if (v.data && v.data.length > 0) {
        const byNormReg = new Map<string, FleetTruckOption>();
        for (const t of DEFAULT_FLEET_TRUCKS) {
          byNormReg.set(t.reg.replace(/\s+/g, '').toUpperCase(), t);
        }
        for (const row of v.data as Array<{ registration_number: string; make_model: string | null; assigned_driver_name: string | null }>) {
          const reg = String(row.registration_number || '').trim();
          if (!reg) continue;
          byNormReg.set(reg.replace(/\s+/g, '').toUpperCase(), {
            reg,
            model: String(row.make_model || '').trim(),
            driver: String(row.assigned_driver_name || '').trim(),
          });
        }
        setFleetTrucks(Array.from(byNormReg.values()));
      }
    };
    load();
  }, []);

  const updateItem = (idx: number, key: string, value: any) => {
    const newItems = [...items];
    newItems[idx] = { ...newItems[idx], [key]: value };
    if (key === 'formulation_id') {
      const size = getFormulationBagSize(value);
      newItems[idx].batch_number = '';
      newItems[idx].bag_size_kg = size;
      newItems[idx].quantity = kgFromBags(newItems[idx].quantity_bags, size);
    }
    if (key === 'quantity_bags') {
      newItems[idx].quantity = kgFromBags(value, newItems[idx].bag_size_kg);
      newItems[idx].unit = 'kg';
    }
    if (key === 'bag_size_kg') {
      newItems[idx].quantity = kgFromBags(newItems[idx].quantity_bags, value);
    }
    setItems(newItems);
    if (key === 'formulation_id' && value) {
      fetchBatchNumbers(value);
      fetchFGStock(value);
    }
  };

  // Compute live remaining open bags per formulation for a branch reorder
  const computeRemainingBagsForReorder = async (reorderId: string, reorderItems: Array<{ formulation_id: string; qty_bags: number; bag_size_kg: number }>) => {
    const { data: existingDispatches } = await supabase
      .from('dispatch_orders')
      .select('id, status, branch_confirmation_status, dispatch_items(formulation_id, quantity, quantity_bags, bag_size_kg, received_qty, damaged_qty)')
      .eq('branch_order_id', reorderId)
      .neq('status', 'cancelled');

    const committedByFormulation = new Map<string, number>();
    for (const d of (existingDispatches as any[]) || []) {
      for (const di of d.dispatch_items || []) {
        if (!di.formulation_id) continue;
        const pack = bagSizeKg(di.bag_size_kg, 50);
        const dispBags = Math.round(Number(di.quantity_bags ?? bagsFromKg(Number(di.quantity || 0), pack)));
        let eff = dispBags;
        if (d.branch_confirmation_status === 'confirmed') {
          const rec = Math.round(di.received_qty != null ? bagsFromKg(Number(di.received_qty), pack) : dispBags);
          const dmg = Math.round(di.damaged_qty != null ? bagsFromKg(Number(di.damaged_qty), pack) : 0);
          eff = Math.max(0, rec - dmg);
        }
        committedByFormulation.set(di.formulation_id, (committedByFormulation.get(di.formulation_id) || 0) + eff);
      }
    }

    const remainingMap = new Map<string, number>();
    for (const it of reorderItems) {
      const committed = committedByFormulation.get(it.formulation_id) || 0;
      remainingMap.set(it.formulation_id, Math.max(0, Math.round(it.qty_bags) - committed));
    }
    return remainingMap;
  };

  // Handle handoff from Branch Ordering (?fromReorder=<id>) and deep-link (?dispatchId=<id>)
  useEffect(() => {
    const fromReorderId = searchParams.get('fromReorder');
    const dispatchId = searchParams.get('dispatchId');
    if (!fromReorderId && !dispatchId) return;

    const clearParams = () => {
      const next = new URLSearchParams(searchParams);
      next.delete('fromReorder');
      next.delete('dispatchId');
      setSearchParams(next, { replace: true });
    };

    if (dispatchId && orders.length > 0) {
      const target = orders.find((o) => o.id === dispatchId);
      if (target) {
        setHubMode('dispatches');
        void openView(target);
        clearParams();
      }
      return;
    }

    if (fromReorderId && warehouses.length > 0) {
      void (async () => {
        const { data: reorder, error } = await supabase
          .from('branch_orders')
          .select('*')
          .eq('id', fromReorderId)
          .maybeSingle();
        if (error || !reorder) {
          toast.error('Could not load the selected branch reorder.');
          clearParams();
          return;
        }
        if (reorder.status === 'requested' || reorder.status === 'cancelled') {
          toast.error(`Reorder ${reorder.order_number} must be approved before creating a D-Note.`);
          clearParams();
          return;
        }
        const rawItems = (reorder.items || []) as Array<{ formulation_id: string; qty_bags: number; bag_size_kg: number }>;
        const remainingMap = await computeRemainingBagsForReorder(reorder.id, rawItems);
        const prefillItems: DispatchDraftItem[] = rawItems
          .map((it) => {
            const openBags = remainingMap.get(it.formulation_id) || 0;
            if (openBags <= 0) return null;
            const size = bagSizeKg(it.bag_size_kg, 50);
            return {
              formulation_id: it.formulation_id,
              batch_number: '',
              quantity_bags: openBags,
              bag_size_kg: size,
              quantity: kgFromBags(openBags, size),
              unit: 'kg',
            };
          })
          .filter(Boolean) as DispatchDraftItem[];

        if (prefillItems.length === 0) {
          toast.error(`Reorder ${reorder.order_number} has no remaining open bags to dispatch.`);
          clearParams();
          return;
        }

        const debWh = warehouses.find((w) => w.code === 'DEB') || warehouses.find((w) => w.code === 'DSP');
        setHubMode('dispatches');
        setEditingOrderId(null);
        setLinkedBranchOrder({
          id: reorder.id,
          order_number: reorder.order_number,
          branch_id: reorder.branch_id,
          branch_name: reorder.branch_name,
          items: rawItems,
          extra_items: Array.isArray((reorder as any).extra_items) ? (reorder as any).extra_items : [],
        });
        setForm({
          ...initForm,
          dispatch_type: 'branch_transfer',
          branch_id: reorder.branch_id || '',
          warehouse_id: debWh?.id || form.warehouse_id,
          order_number: reorder.order_number,
          delivery_notes: reorder.notes || '',
        });
        setItems(prefillItems);
        setShowCreate(true);
        clearParams();
        for (const pi of prefillItems) {
          if (pi.formulation_id) {
            void fetchFGStock(pi.formulation_id);
            void fetchBatchNumbers(pi.formulation_id);
          }
        }
      })();
    }
  }, [searchParams, warehouses.length, orders.length]);

  const totalWeight = items
    .filter((item) => item.formulation_id && Number(item.quantity) > 0)
    .reduce((sum, item) => sum + Number(item.quantity || 0), 0);

  const filtered = orders.filter((o) => {
    if (!search) return true;
    const s = search.toLowerCase();
    return (
      o.dispatch_number.toLowerCase().includes(s) ||
      o.driver_name?.toLowerCase().includes(s) ||
      o.vehicle_number?.toLowerCase().includes(s) ||
      o.physical_dnote_number?.toLowerCase().includes(s) ||
      o.customer_name?.toLowerCase().includes(s) ||
      (o.branches as any)?.name?.toLowerCase().includes(s)
    );
  });

  const stats = {
    total: orders.length,
    pending: orders.filter(o => o.status === 'pending').length,
    inTransit: orders.filter(o => o.status === 'in_transit' || o.status === 'dispatched' || o.status === 'loading').length,
    delivered: orders.filter(o => o.status === 'delivered').length,
    totalWeight: orders.reduce((s, o) => s + (o.total_weight || 0), 0),
  };

  const handleCreate = async () => {
    const dispatchItems = items.filter((item) => item.formulation_id && Number(item.quantity_bags) > 0);
    if (!form.warehouse_id) {
      toast.error('Select the source warehouse before saving the dispatch.');
      return;
    }
    if (form.dispatch_type === 'branch_transfer' && !form.branch_id) {
      toast.error('Select the destination branch before saving the dispatch.');
      return;
    }
    if (form.dispatch_type === 'customer_direct' && !form.customer_name.trim()) {
      toast.error('Enter the customer name before saving the dispatch.');
      return;
    }
    if (dispatchItems.length === 0) {
      toast.error('Add at least one product with a quantity greater than zero.');
      return;
    }

    setSaving(true);
    try {
      if (editingOrderId) {
        const { error: updateError } = await supabase.from('dispatch_orders').update({ 
          ...form, 
          branch_id: form.dispatch_type === 'branch_transfer' ? form.branch_id : null,
          total_weight: totalWeight 
        }).eq('id', editingOrderId);
        if (updateError) throw updateError;
        await supabase.from('dispatch_items').delete().eq('dispatch_order_id', editingOrderId);
        const rows = dispatchItems.map((i) => ({ dispatch_order_id: editingOrderId, formulation_id: i.formulation_id, batch_number: i.batch_number, quantity: i.quantity, quantity_bags: i.quantity_bags, bag_size_kg: i.bag_size_kg, unit: 'kg', unit_price: 0, line_total: 0 }));
        if (rows.length) await supabase.from('dispatch_items').insert(rows);
        toast.success('Dispatch order updated!');
      } else {
        const generatedNumber = await generateDispatchNumber();
        if (linkedBranchOrder) {
          const { data: createdDispatchId, error: rpcErr } = await supabase.rpc('create_dispatch_from_branch_reorder', {
            p_branch_order_id: linkedBranchOrder.id,
            p_dispatch_number: generatedNumber,
            p_warehouse_id: form.warehouse_id,
            p_dispatch_date: form.dispatch_date,
            p_vehicle_number: form.vehicle_number || null,
            p_driver_name: form.driver_name || null,
            p_driver_phone: form.driver_phone || null,
            p_is_hired_truck: form.is_hired_truck,
            p_transporter_name: form.transporter_name || null,
            p_trailer_number: form.trailer_number || null,
            p_physical_dnote_number: form.physical_dnote_number || null,
            p_hfdn_reference: form.hfdn_reference || null,
            p_order_number: form.order_number || linkedBranchOrder.order_number,
            p_vat_number: form.vat_number || null,
            p_delivery_notes: form.delivery_notes || null,
            p_prepared_by: profile?.id || null,
            p_lines: dispatchItems.map((i) => ({
              formulation_id: i.formulation_id,
              batch_number: i.batch_number || null,
              quantity: i.quantity,
              quantity_bags: i.quantity_bags,
              bag_size_kg: i.bag_size_kg,
            })),
          });
          if (rpcErr) throw rpcErr;
          if (createdDispatchId && linkedBranchOrder.extra_items && linkedBranchOrder.extra_items.length > 0) {
            await supabase
              .from('dispatch_orders')
              .update({ extra_items: linkedBranchOrder.extra_items } as any)
              .eq('id', createdDispatchId);
          }
          setLinkedBranchOrder(null);
          toast.success(`Created D-Note ${generatedNumber} linked to ${linkedBranchOrder.order_number}!`);
        } else {
          const crmFields = form.dispatch_type === 'customer_direct' && crmLink.customerId
            ? { crm_customer_id: crmLink.customerId, ...(crmLink.opportunityId ? { crm_opportunity_id: crmLink.opportunityId } : {}) }
            : {};
          const { data, error } = await supabase.from('dispatch_orders').insert({
            ...form,
            ...crmFields,
            branch_id: form.dispatch_type === 'branch_transfer' ? form.branch_id : null,
            branch_order_id: null,
            dispatch_number: generatedNumber,
            status: 'pending',
            total_weight: totalWeight,
            total_value: 0,
            prepared_by: profile?.id || null,
          }).select().single();
          if (!error && data) {
            const rows = dispatchItems.map((i) => ({ dispatch_order_id: data.id, formulation_id: i.formulation_id, batch_number: i.batch_number, quantity: i.quantity, quantity_bags: i.quantity_bags, bag_size_kg: i.bag_size_kg, unit: 'kg', unit_price: 0, line_total: 0 }));
            if (rows.length) await supabase.from('dispatch_items').insert(rows);
            if ('crm_customer_id' in crmFields) {
              const deal = crmWonDeals.find((d) => d.id === crmLink.opportunityId);
              await supabase.from('crm_activities').insert({
                customer_id: crmLink.customerId,
                activity_type: 'note',
                subject: `Dispatch ${generatedNumber} created${deal ? ` for won deal "${deal.title}"` : ''}`,
                completed_at: new Date().toISOString(),
                created_by: profile?.id || null,
              });
            }
            toast.success('Dispatch order created & D-Note generated!');
          }
          if (error) throw error;
        }
      }
    } catch (error: any) {
      console.error('Error saving dispatch order:', error);
      toast.error(`Failed to save dispatch order: ${error.message}`);
    } finally {
      setSaving(false);
      setShowCreate(false);
      setEditingOrderId(null);
      resetForm();
      setDispatchNumber('');
      fetchOrders();
    }
  };

  const resetForm = () => {
    setForm(initForm);
    setCrmLink({ customerId: '', opportunityId: '' });
    setItems([{ ...EMPTY_ITEM }]);
    const defaultWarehouse = warehouses.find(wh => wh.code === 'DEB') || warehouses.find(wh => wh.code === 'DSP');
    if (defaultWarehouse) {
      setForm(prev => ({ ...prev, warehouse_id: defaultWarehouse.id }));
    }
  };

  const fetchBatchNumbers = async (formulationId: string) => {
    if (!formulationId) return;
    if (batchNumbers[formulationId]) return;
    const { data } = await supabase
      .from('production_orders')
      .select('batch_number')
      .eq('formulation_id', formulationId)
      .eq('status', 'completed')
      .order('batch_number', { ascending: false });
    if (data) setBatchNumbers(prev => ({ ...prev, [formulationId]: data.map(d => d.batch_number) }));
  };

  const fetchFGStock = async (formulationId: string) => {
    if (!formulationId) return;
    const localForm = formulations.find((f) => f.id === formulationId);
    let lookupCode = localForm?.sage_code || localForm?.code || '';
    if (!lookupCode) {
      const { data: formulation } = await supabase
        .from('formulations')
        .select('sage_code, code')
        .eq('id', formulationId)
        .maybeSingle();
      lookupCode = formulation?.sage_code || formulation?.code || '';
    }
    if (!lookupCode) return;
    const DEB_SAGE_WAREHOUSE_ID = 17;
    const { data: sageStock } = await supabase
      .from('sage_stock_balances')
      .select('quantity')
      .ilike('sage_code', lookupCode.trim())
      .eq('warehouse_id', DEB_SAGE_WAREHOUSE_ID)
      .maybeSingle();
    setStockBalances(prev => ({ ...prev, [formulationId]: Number(sageStock?.quantity || 0) }));
  };

  const openView = async (order: DispatchOrder) => {
    setViewOrder(order);
    const { data } = await supabase.from('dispatch_items').select('*, formulations(name, code, sage_code)').eq('dispatch_order_id', order.id);
    if (data) setViewItems(data as DispatchItem[]);
  };

  const openDNoteModal = async (order: DispatchOrder) => {
    setDNoteOrder(order);
    if (viewOrder?.id === order.id && viewItems.length > 0) {
      setDNoteItems(viewItems);
      setShowDNote(true);
    } else {
      setShowDNote(true);
      const { data } = await supabase.from('dispatch_items').select('*, formulations(name, code, sage_code)').eq('dispatch_order_id', order.id);
      if (data) setDNoteItems(data as DispatchItem[]);
    }
  };

  const updateStatus = async (id: string, status: string) => {
    if (status === 'delivered' && viewOrder?.id === id) {
      const itemsToCheck = viewItems
        .filter(item => item.formulation_id)
        .map(item => ({
          formulation_id: item.formulation_id!,
          quantity: item.quantity,
          name: (item.formulations as any)?.name || 'Unknown'
        }));

      const stockCheck = await validateFGStockAvailability(itemsToCheck);
      if (!stockCheck.isValid) {
        setStockErrors(stockCheck.errors);
        setPendingDeliverCallback(() => async () => {
          await performStatusUpdate(id, status);
        });
        setShowStockOverride(true);
        return;
      }
    }

    await performStatusUpdate(id, status);
  };

  const syncFleetVehicleStatus = async (vehicleNumber: string | null | undefined, dispatchStatus: string, excludeDispatchId?: string) => {
    const normPlate = String(vehicleNumber || '').replace(/\s+/g, '').toUpperCase();
    if (!normPlate) return;
    try {
      const { data: fleetList } = await supabase
        .from('fleet_vehicles')
        .select('id, registration_number, status');
      const matched = (fleetList || []).find(
        (v: any) => String(v.registration_number || '').replace(/\s+/g, '').toUpperCase() === normPlate
      );
      if (!matched) return;
      if (['breakdown', 'maintenance', 'decommissioned'].includes(matched.status)) return;

      if (dispatchStatus === 'dispatched' || dispatchStatus === 'in_transit') {
        await supabase.from('fleet_vehicles').update({ status: 'in_transit' }).eq('id', matched.id);
      } else if (dispatchStatus === 'delivered' || dispatchStatus === 'cancelled') {
        const { data: otherActive } = await supabase
          .from('dispatch_orders')
          .select('id, vehicle_number')
          .in('status', ['dispatched', 'in_transit']);
        const stillOnRoad = (otherActive || []).some(
          (o: any) =>
            o.id !== excludeDispatchId &&
            String(o.vehicle_number || '').replace(/\s+/g, '').toUpperCase() === normPlate
        );
        if (!stillOnRoad) {
          await supabase.from('fleet_vehicles').update({ status: 'available' }).eq('id', matched.id);
        }
      }
    } catch (err) {
      console.warn('Non-blocking fleet status sync skipped:', err);
    }
  };

  const performStatusUpdate = async (id: string, status: string) => {
    const updates: any = { status };
    if (status === 'delivered') updates.delivered_at = new Date().toISOString();
    await supabase.from('dispatch_orders').update(updates).eq('id', id);

    const targetOrder = orders.find((o) => o.id === id) || (viewOrder?.id === id ? viewOrder : null);
    if (targetOrder?.vehicle_number) {
      void syncFleetVehicleStatus(targetOrder.vehicle_number, status, id);
    }

    if (status === 'delivered') {
      const itemsForMovement = viewOrder?.id === id ? viewItems : [];
      const movements = itemsForMovement
        .filter((item) => item.formulation_id)
        .map((item) => ({
          movement_type: 'dispatch_out',
          formulation_id: item.formulation_id,
          quantity: item.quantity,
          unit: item.unit,
          notes: `Dispatched — ${viewOrder?.dispatch_number || id}`,
          reference_type: 'dispatch_order',
          reference_id: id,
          batch_number: item.batch_number || null,
          movement_date: new Date().toISOString(),
        }));
      if (movements.length) await supabase.from('stock_movements').insert(movements);
    }

    if (viewOrder?.id === id) setViewOrder({ ...viewOrder, ...updates });
    fetchOrders();
  };

  // Branch Confirmation & Variance Modal State
  const [showBranchConfirmModal, setShowBranchConfirmModal] = useState(false);
  const [branchConfirmOrder, setBranchConfirmOrder] = useState<DispatchOrder | null>(null);
  const [branchConfirmItems, setBranchConfirmItems] = useState<Array<{
    id: string;
    formulation_id: string | null;
    product_name: string;
    product_code: string;
    batch_number: string;
    dispatched_qty: number;
    dispatched_bags: number;
    bag_size_kg: number;
    unit: string;
    received_qty: number;
    received_bags: number;
    damaged_qty: number;
    variance_reason: string;
    line_notes: string;
  }>>([]);
  const [receiverName, setReceiverName] = useState('');
  const [driverSigned, setDriverSigned] = useState(true);
  const [branchNotes, setBranchNotes] = useState('');

  const openBranchConfirmModal = async (order: DispatchOrder) => {
    if (!['in_transit', 'dispatched', 'delivered'].includes(order.status)) {
      toast.error('Branch receipt can only be confirmed once the truck is in transit or delivered.');
      return;
    }

    setBranchConfirmOrder(order);
    setBranchNotes(order.branch_confirmation_notes || '');
    setReceiverName(profile?.full_name || '');
    setDriverSigned(true);

    const { data: itemsData } = await supabase
      .from('dispatch_items')
      .select('*, formulations(id, name, code, sage_code)')
      .eq('dispatch_order_id', order.id);

    const mapped = (itemsData || []).map((it: any) => ({
      id: it.id,
      formulation_id: it.formulation_id || it.formulations?.id || null,
      product_name: it.formulations?.name || 'Finished Product',
      product_code: it.formulations?.code || it.formulations?.sage_code || 'FG-PROD',
      batch_number: it.batch_number || 'N/A',
      dispatched_qty: Number(it.quantity || 0),
      dispatched_bags: Number(it.quantity_bags ?? bagsFromKg(Number(it.quantity || 0), it.bag_size_kg)),
      bag_size_kg: bagSizeKg(it.bag_size_kg),
      unit: it.unit || 'kg',
      received_qty: Number(it.quantity || 0),
      received_bags: Number(it.quantity_bags ?? bagsFromKg(Number(it.quantity || 0), it.bag_size_kg)),
      damaged_qty: 0,
      variance_reason: 'Full Delivery - Intact',
      line_notes: '',
    }));

    setBranchConfirmItems(mapped);
    setShowBranchConfirmModal(true);
  };

  const updateBranchItem = (idx: number, field: string, value: any) => {
    setBranchConfirmItems(prev => {
      const updated = [...prev];
      const current = { ...updated[idx], [field]: value };
      if (field === 'received_bags') {
        current.received_qty = kgFromBags(Number(value || 0), current.bag_size_kg);
      }
      updated[idx] = current;
      return updated;
    });
  };

  const openAccountsApproveModal = async (order: DispatchOrder) => {
    setAccountsApproveOrder(order);
    setAccountsNotes(order.accounts_approval_notes || '');
    setShowAccountsApproveModal(true);

    if (viewOrder?.id === order.id && viewItems.length > 0) {
      setAccountsApproveItems(viewItems);
      return;
    }

    const { data } = await supabase
      .from('dispatch_items')
      .select('*, formulations(id, name, code, sage_code)')
      .eq('dispatch_order_id', order.id);

    setAccountsApproveItems((data || []) as DispatchItem[]);
  };

  // Branch Confirm Delivery Action with Variance Declaration
  const handleConfirmBranchDelivery = async () => {
    if (!branchConfirmOrder) return;
    if (branchConfirmOrder.branch_confirmation_status === 'confirmed') {
      toast.error('This branch receipt has already been confirmed.');
      return;
    }
    setSaving(true);
    try {
      const totalDispatched = branchConfirmItems.reduce((s, i) => s + i.dispatched_qty, 0);
      const totalReceived = branchConfirmItems.reduce((s, i) => s + i.received_qty, 0);
      const totalDamaged = branchConfirmItems.reduce((s, i) => s + i.damaged_qty, 0);
      const totalVariance = totalReceived - totalDispatched;
      const totalDispatchedBags = branchConfirmItems.reduce((s, i) => s + i.dispatched_bags, 0);
      const totalReceivedBags = branchConfirmItems.reduce((s, i) => s + i.received_bags, 0);
      const totalVarianceBags = totalReceivedBags - totalDispatchedBags;

      const lineBreakdown = branchConfirmItems.map(i => {
        const lineVar = i.received_qty - i.dispatched_qty;
        const lineBagVar = i.received_bags - i.dispatched_bags;
        return `${i.product_name} (${i.product_code}): Sent ${i.dispatched_bags} bags (${i.dispatched_qty} ${i.unit}), Recv ${i.received_bags} bags (${i.received_qty} ${i.unit})${lineVar !== 0 ? ` [Var: ${lineBagVar > 0 ? '+' : ''}${lineBagVar} bags / ${lineVar > 0 ? '+' : ''}${lineVar} ${i.unit}]` : ''}${i.damaged_qty > 0 ? ` [Damaged: ${i.damaged_qty} bags]` : ''}${i.variance_reason !== 'Full Delivery - Intact' ? ` Reason: ${i.variance_reason}` : ''}`;
      }).join('; ');

      const formattedNotes = `Receiver: ${receiverName || profile?.full_name || 'Branch Manager'}. Driver Signed: ${driverSigned ? 'Yes' : 'No'}. ${
        totalVariance !== 0 ? `[VARIANCE: ${totalVarianceBags > 0 ? '+' : ''}${totalVarianceBags} bags / ${totalVariance > 0 ? '+' : ''}${totalVariance} kg] ` : '[FULL RECEIPT] '
      }${totalDamaged > 0 ? `[DAMAGED: ${totalDamaged} bags/units] ` : ''}${branchNotes ? `Remarks: ${branchNotes}. ` : ''}Details: ${lineBreakdown}`;

      const updates: Pick<DispatchOrder, 'status' | 'delivered_at' | 'branch_confirmation_status' | 'branch_confirmed_by' | 'branch_confirmed_at' | 'branch_confirmation_notes'> = {
        status: 'delivered',
        delivered_at: new Date().toISOString(),
        branch_confirmation_status: 'confirmed',
        branch_confirmed_by: profile?.id || null,
        branch_confirmed_at: new Date().toISOString(),
        branch_confirmation_notes: formattedNotes,
      };

      if (branchConfirmOrder.status !== 'delivered') {
        await supabase
          .from('dispatch_orders')
          .update({ status: 'delivered', delivered_at: new Date().toISOString() })
          .eq('id', branchConfirmOrder.id);
      }
      if (branchConfirmOrder.vehicle_number) {
        void syncFleetVehicleStatus(branchConfirmOrder.vehicle_number, 'delivered', branchConfirmOrder.id);
      }

      // Persist per-line received_qty and damaged_qty so partial/short receipts accurately reopen outstanding bags on linked branch reorders
      await Promise.all(
        branchConfirmItems.map((item) =>
          supabase
            .from('dispatch_items')
            .update({
              received_qty: item.received_qty,
              damaged_qty: item.damaged_qty,
            } as any)
            .eq('id', item.id)
        )
      );

      const { error } = await supabase.rpc('confirm_branch_dispatch_receipt', {
        p_dispatch_id: branchConfirmOrder.id,
        p_confirmation_notes: formattedNotes,
        p_confirmed_by: profile?.id || null,
        p_lines: branchConfirmItems.map(item => ({
          formulation_id: item.formulation_id,
          quantity: item.received_qty,
          unit: item.unit,
          batch_number: item.batch_number || null,
        })),
      });
      if (error) throw error;

      if (totalVariance < 0 || totalDamaged > 0) {
        toast.error(`Branch Receipt Confirmed with Variance: ${Math.abs(totalVariance)} kg shortfall, ${totalDamaged} damaged!`, { duration: 6000 });
      } else {
        toast.success(`Branch Goods Receipt confirmed for ${branchConfirmOrder.dispatch_number}!`);
      }

      setShowBranchConfirmModal(false);
      if (viewOrder?.id === branchConfirmOrder.id) {
        setViewOrder({ ...viewOrder, ...updates });
      }

      setBranchConfirmOrder(null);
      setBranchNotes('');
      fetchOrders();
    } catch (err: any) {
      toast.error(`Failed to confirm branch delivery: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  // Accounts Approve & Post Action (FINANCE & ADMIN ONLY)
  const handleAccountsApprovePosting = async () => {
    if (!accountsApproveOrder) return;

    if (!isFinance) {
      toast.error('Access restricted: Step 4 posting is reserved for Finance and Admin users.');
      return;
    }
    if (accountsApproveOrder.dispatch_type === 'branch_transfer' && accountsApproveOrder.branch_confirmation_status !== 'confirmed') {
      toast.error('The receiving branch must confirm receipt before Finance releases a branch transfer to Sage.');
      return;
    }

    setSaving(true);
    try {
      const updates: Pick<DispatchOrder, 'accounts_posting_status' | 'accounts_approved_at' | 'accounts_approval_notes'> = {
        accounts_posting_status: 'approved',
        accounts_approved_at: new Date().toISOString(),
        accounts_approval_notes: accountsNotes,
      };
      const { error } = await supabase.from('dispatch_orders').update(updates).eq('id', accountsApproveOrder.id);
      if (error) throw error;

      // Approve the actual Sage review rows prepared by the bridge. The old
      // placeholder WHT/INV row was not a supported bridge transaction and
      // could never be posted safely.
      const { data: syncEvents, error: syncEventError } = await supabase
        .from('sync_log')
        .select('id, status')
        .eq('reference_id', accountsApproveOrder.id)
        .eq('event_type', 'dispatch_delivered')
        .order('created_at', { ascending: false })
        .limit(1);

      if (syncEventError) throw syncEventError;
      let dispatchEvent = syncEvents?.[0];
      if (!dispatchEvent) {
        const { data: createdEvent, error: createEventError } = await supabase
          .from('sync_log')
          .insert({
            event_type: 'dispatch_delivered',
            reference_id: accountsApproveOrder.id,
            reference_type: 'dispatch_orders',
            status: 'pending',
            message: 'Dispatch order delivered',
            details: {
              dispatch_number: accountsApproveOrder.dispatch_number,
              branch_id: accountsApproveOrder.branch_id,
              dispatch_type: accountsApproveOrder.dispatch_type,
              accounts_posting_status: 'approved',
              total_weight: accountsApproveOrder.total_weight,
              total_value: accountsApproveOrder.total_value,
              delivered_at: accountsApproveOrder.delivered_at,
            },
          })
          .select('id, status')
          .single();

        if (createEventError) throw createEventError;
        dispatchEvent = createdEvent;
      }
      if (dispatchEvent.status === 'success') {
        throw new Error('This dispatch has already been posted to Sage.');
      }

      const { data: pendingReviews, error: reviewsError } = await supabase
        .from('sage_posting_reviews')
        .select('id')
        .eq('sync_event_id', dispatchEvent.id)
        .eq('status', 'pending');

      if (reviewsError) throw reviewsError;

      if (pendingReviews && pendingReviews.length > 0) {
        const { error: approveError } = await supabase
          .from('sage_posting_reviews')
          .update({
            status: 'approved',
            reviewed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('sync_event_id', dispatchEvent.id)
          .eq('status', 'pending');
        if (approveError) throw approveError;
      } else {
        // If the bridge has not prepared its rows yet, resume the event. The
        // bridge sees accounts_posting_status=approved and creates real rows
        // as approved, ready for immediate Sage posting.
        const { error: resumeError } = await supabase
          .from('sync_log')
          .update({ status: 'pending', updated_at: new Date().toISOString() })
          .eq('id', dispatchEvent.id);
        if (resumeError) throw resumeError;
      }

      toast.success(`Accounts approval completed for ${accountsApproveOrder.dispatch_number}. Sage posting has been released.`);
      setShowAccountsApproveModal(false);

      if (viewOrder?.id === accountsApproveOrder.id) {
        setViewOrder({ ...viewOrder, ...updates });
      }

      setAccountsApproveOrder(null);
      setAccountsNotes('');
      fetchOrders();
    } catch (err: any) {
      toast.error(`Failed to approve accounts posting: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const STATUS_FLOW: Record<string, { label: string; next: string; icon: any }> = {
    pending: { label: 'Start Loading', next: 'loading', icon: Box },
    loading: { label: 'Mark Dispatched', next: 'dispatched', icon: Truck },
    dispatched: { label: 'In Transit', next: 'in_transit', icon: Route },
    in_transit: { label: 'Confirm Delivery', next: 'delivered', icon: CheckCircle2 },
  };
  const nextStatus = (s: string) => STATUS_FLOW[s] || null;

  // Compute 4-step workflow status stage for any order
  const getOrderStep = (o: DispatchOrder) => {
    let currentStep = 1;
    let step1Done = true;
    let step2Done = false;
    let step3Done = false;
    let step4Done = false;

    if (o.status === 'dispatched' || o.status === 'in_transit' || o.status === 'delivered') {
      step2Done = true;
      currentStep = 2;
    }
    if (o.status === 'delivered' || o.branch_confirmation_status === 'confirmed') {
      currentStep = 3;
    }
    if (o.branch_confirmation_status === 'confirmed') {
      step3Done = true;
    }
    if (o.accounts_posting_status === 'approved') {
      step4Done = true;
      currentStep = 4;
    }

    return { currentStep, step1Done, step2Done, step3Done, step4Done };
  };

  const getDispatchStage = (o: DispatchOrder) => {
    if (o.accounts_posting_status === 'approved') {
      return { label: 'Step 4: Posted to Sage', tone: 'bg-purple-50 text-purple-700 border-purple-200', icon: DollarSign };
    }
    if (o.branch_confirmation_status === 'confirmed') {
      return { label: 'Step 3: Branch Receipt Confirmed', tone: 'bg-emerald-50 text-emerald-700 border-emerald-200', icon: Check };
    }
    if (o.status === 'delivered') {
      return { label: 'Step 3: Awaiting Branch Receipt', tone: 'bg-amber-50 text-amber-700 border-amber-200', icon: Clock };
    }
    if (o.status === 'in_transit') {
      return { label: 'Step 2: In Transit / On Road', tone: 'bg-indigo-50 text-indigo-700 border-indigo-200', icon: Route };
    }
    if (o.status === 'dispatched') {
      return { label: 'Step 2: Dispatched', tone: 'bg-blue-50 text-blue-700 border-blue-200', icon: Truck };
    }
    if (o.status === 'loading') {
      return { label: 'Step 1: Loading', tone: 'bg-cyan-50 text-cyan-700 border-cyan-200', icon: Box };
    }
    return { label: 'Step 1: Pending Loading', tone: 'bg-slate-50 text-slate-600 border-slate-200', icon: Clock };
  };

  return (
    <div className="min-h-[calc(100vh-2rem)] lg:h-[calc(100vh-2rem)] flex flex-col bg-slate-50/70 p-1 sm:p-4 lg:p-6 lg:overflow-hidden">
      <div className="max-w-[1600px] mx-auto w-full flex flex-col h-full space-y-4">

        {/* UNIFIED EXECUTIVE HERO + INLINE KPI STRIP */}
        <div className="shrink-0 space-y-3">
          <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0a1829] via-[#0d2137] to-[#0b2336] text-white shadow-xl shadow-slate-950/15">
            <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-500/10 blur-3xl" />
            <div className="pointer-events-none absolute -left-16 bottom-0 h-44 w-44 rounded-full bg-[#f39200]/10 blur-3xl" />

            <div className="relative flex flex-wrap items-center justify-between gap-4 px-5 py-4 lg:px-6">
              <div className="flex items-center gap-3.5">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-teal-400/30 bg-teal-500/15 text-teal-300">
                  <Truck className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-xl font-extrabold tracking-tight text-white">Dispatch &amp; Branch IBT Hub</h1>
                    <span className="inline-flex items-center gap-1 rounded-full border border-teal-400/40 bg-teal-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-teal-300">
                      <Sparkles className="h-3 w-3" /> Live Sage WHT
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-300">
                    D-Note → Finance IBT (`GIT`) → Branch Confirmation → Final IBT · plus Branch → PD Returns &amp; Branch → DEB Recalls.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={fetchOrders}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-white/20"
                  title="Refresh Dispatches"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Refresh</span>
                </button>
                <button
                  onClick={() => { setHubMode('dispatches'); setLinkedBranchOrder(null); resetForm(); setEditingOrderId(null); setShowCreate(true); loadCrmOptions(); }}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#f39200] px-4 py-2 text-xs font-extrabold text-white shadow-md shadow-amber-950/30 transition-all hover:bg-[#d98100] active:scale-95"
                >
                  <Plus className="h-4 w-4" />
                  New D-Note / Dispatch
                </button>
              </div>
            </div>

            {/* Inline KPI Strip */}
            <div className="relative grid grid-cols-2 lg:grid-cols-4 border-t border-white/10 bg-white/[0.03]">
              <div className="px-5 py-3 border-r border-b lg:border-b-0 border-white/10">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Dispatches</p>
                <p className="mt-0.5 text-xl font-extrabold tabular-nums text-white">{stats.total.toLocaleString()}</p>
              </div>
              <div className="px-5 py-3 lg:border-r border-b lg:border-b-0 border-white/10">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Pending D-Notes</p>
                <p className="mt-0.5 text-xl font-extrabold tabular-nums text-amber-300">{stats.pending.toLocaleString()}</p>
              </div>
              <div className="px-5 py-3 border-r border-white/10">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">In Transit (GIT)</p>
                <p className="mt-0.5 text-xl font-extrabold tabular-nums text-sky-300">{stats.inTransit.toLocaleString()}</p>
              </div>
              <div className="px-5 py-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Volume</p>
                <p className="mt-0.5 text-xl font-extrabold tabular-nums text-emerald-300">
                  {(stats.totalWeight / 1000).toFixed(2)} <span className="text-xs font-semibold text-emerald-200/80">MT</span>
                </p>
              </div>
            </div>
          </section>

          {/* CLEAN 3-FLOW SWITCHER + TOOLBAR */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-2 shadow-2xs">
            <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-100 p-1">
              {[
                { key: 'dispatches' as const, label: 'DEB → Branch (IBT)' },
                { key: 'branch_to_pd' as const, label: 'Branch → PD Returns' },
                { key: 'branch_to_deb' as const, label: 'Branch → DEB Recalls' },
              ].map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => setHubMode(m.key)}
                  className={`rounded-lg px-3.5 py-1.5 text-xs font-extrabold transition-all ${
                    hubMode === m.key
                      ? 'bg-[#0a1829] text-white shadow-2xs'
                      : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {hubMode === 'dispatches' && (
              <div className="flex flex-wrap items-center gap-2 flex-1 justify-end">
                <div className="flex flex-wrap gap-1">
                  {TABS.map((t) => (
                    <button
                      key={t.key}
                      onClick={() => setTab(t.key)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                        tab === t.key
                          ? 'bg-teal-700 text-white'
                          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <div className="relative w-full sm:w-64">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search DSP #, branch, truck..."
                    className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded-xl text-xs font-medium focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600 bg-slate-50/70 focus:bg-white"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {hubMode !== 'dispatches' ? (
          <div className="flex-1 overflow-y-auto min-h-0">
            <BranchReturnsPanel
              mode={hubMode}
              branches={branches}
              formulations={formulations}
              isFinance={isFinance}
            />
          </div>
        ) : (
        /* CLEAN, SPACIOUS WORLD-CLASS DISPATCH LIST */
        <div className="flex-1 overflow-y-auto min-h-0 space-y-2.5 pr-0.5">
          {filtered.map((o) => {
            const isBranch = o.dispatch_type === 'branch_transfer';
            const ibtStatus = (o as any).ibt_transit_status || 'not_started';
            const isBranchConfirmed = o.branch_confirmation_status === 'confirmed';
            const isAccountsApproved = o.accounts_posting_status === 'approved';
            const branchName = (o.branches as any)?.name || 'Branch';

            const ibtRefLabel = String((o as any).ibt_transit_reference || '').trim();
            // Clean 5-step progress indicator for Branch IBTs
            const progressSteps = isBranch
              ? [
                  { label: 'D-Note', done: true },
                  { label: ibtStatus === 'posted' && ibtRefLabel ? ibtRefLabel : 'GIT IBT', done: ibtStatus === 'posted' || isAccountsApproved, active: ibtStatus === 'queued' },
                  { label: 'Transit', done: ['in_transit', 'delivered'].includes(o.status), active: ['loading', 'dispatched'].includes(o.status) },
                  { label: 'Branch', done: isBranchConfirmed, active: o.status === 'delivered' && !isBranchConfirmed },
                  { label: 'Sage', done: isAccountsApproved, active: isBranchConfirmed && !isAccountsApproved },
                ]
              : [
                  { label: 'D-Note', done: true },
                  { label: 'Dispatched', done: ['dispatched', 'in_transit', 'delivered'].includes(o.status) },
                  { label: 'Delivered', done: o.status === 'delivered' },
                  { label: 'Invoiced', done: isAccountsApproved },
                ];

            const stripeColor = isAccountsApproved
              ? 'bg-emerald-500'
              : isBranchConfirmed
                ? 'bg-teal-500'
                : ['in_transit', 'delivered'].includes(o.status)
                  ? 'bg-sky-500'
                  : 'bg-amber-500';

            return (
              <div
                key={o.id}
                className="group relative flex flex-col lg:flex-row lg:items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-4 py-3.5 shadow-2xs transition-all hover:border-slate-300 hover:shadow-md overflow-hidden"
              >
                <div className={`absolute left-0 top-0 bottom-0 w-1.5 ${stripeColor}`} />

                {/* Left: Ref, Route & Truck */}
                <div className="flex flex-wrap items-center gap-4 pl-2 min-w-0">
                  <div className="min-w-[145px]">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-extrabold text-slate-900">{o.dispatch_number}</span>
                      {o.physical_dnote_number && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-600">
                          #{o.physical_dnote_number}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      {format(new Date(o.dispatch_date), 'dd MMM yyyy')}
                    </p>
                  </div>

                  <div className="min-w-[175px]">
                    <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                        {(o.warehouses as any)?.code || 'DEB'}
                      </span>
                      <ArrowRight className="h-3 w-3 text-slate-400" />
                      <span className="truncate">
                        {isBranch ? branchName : (o.customer_name || 'Direct Customer')}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
                      <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                        <Truck className="h-3 w-3 text-slate-400" />
                        {o.vehicle_number || 'Unassigned'}
                      </span>
                      {o.driver_name && <span className="truncate">· {o.driver_name}</span>}
                    </div>
                  </div>

                  <div className="min-w-[95px]">
                    <p className="font-mono text-sm font-extrabold text-slate-900">
                      {Number(o.total_weight || 0).toLocaleString()} <span className="text-[11px] font-semibold text-slate-400">kg</span>
                    </p>
                    <p className="text-[10px] font-semibold text-teal-700">
                      {(Number(o.total_weight || 0) / 1000).toFixed(2)} MT
                    </p>
                  </div>
                </div>

                {/* Middle: Clean 5-Step Progress Strip */}
                <div className="flex items-center gap-1 pl-2 lg:pl-0 overflow-x-auto">
                  {progressSteps.map((s, idx) => (
                    <div key={s.label} className="flex items-center">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold whitespace-nowrap ${
                          s.done
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : s.active
                              ? 'bg-amber-50 text-amber-800 border border-amber-200'
                              : 'bg-slate-50 text-slate-400 border border-slate-200/80'
                        }`}
                      >
                        {s.done ? <Check className="h-2.5 w-2.5" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
                        {s.label}
                      </span>
                      {idx < progressSteps.length - 1 && (
                        <div className={`mx-0.5 h-px w-2.5 ${s.done ? 'bg-emerald-300' : 'bg-slate-200'}`} />
                      )}
                    </div>
                  ))}
                </div>

                {/* Right: 1 Clear Primary Next Action + Secondary Buttons */}
                <div className="flex flex-wrap items-center justify-end gap-2 pl-2 lg:pl-0 shrink-0">
                  {/* Primary Next Step Button */}
                  {isAccountsApproved ? (
                    <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-extrabold text-emerald-700">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Posted to Sage
                    </span>
                  ) : isBranch ? (
                    isBranchConfirmed ? (
                      isFinance ? (
                        <button
                          type="button"
                          onClick={() => openAccountsApproveModal(o)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-purple-600 px-3.5 py-1.5 text-xs font-extrabold text-white shadow-xs transition-all hover:bg-purple-700 active:scale-95"
                        >
                          <DollarSign className="h-3.5 w-3.5" /> Process Final IBT
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800">
                          <Clock className="h-3.5 w-3.5" /> Awaiting Finance IBT
                        </span>
                      )
                    ) : ibtStatus === 'queued' ? (
                      <span className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800">
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Posting GIT...
                      </span>
                    ) : o.status === 'delivered' ? (
                      <button
                        type="button"
                        onClick={() => openBranchConfirmModal(o)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-3.5 py-1.5 text-xs font-extrabold text-white shadow-xs transition-all hover:bg-teal-700 active:scale-95"
                      >
                        <Check className="h-3.5 w-3.5" /> Confirm Branch Receipt
                      </button>
                    ) : ibtStatus === 'posted' && nextStatus(o.status) ? (
                      <button
                        type="button"
                        onClick={() => updateStatus(o.id, nextStatus(o.status)!.next)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-extrabold text-white shadow-xs transition-all hover:bg-emerald-700 active:scale-95"
                      >
                        <ArrowRight className="h-3.5 w-3.5" /> {nextStatus(o.status)!.label}
                      </button>
                    ) : isFinance ? (
                      <button
                        type="button"
                        disabled={raisingIbtId === o.id}
                        onClick={() => void handleRaiseIbtToTransit(o)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-1.5 text-xs font-extrabold text-white shadow-xs transition-all hover:bg-sky-700 active:scale-95 disabled:opacity-50"
                      >
                        <ArrowRight className="h-3.5 w-3.5" /> {ibtStatus === 'failed' ? 'Retry Sage IBT' : 'Raise Sage IBT'}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-600">
                        <Clock className="h-3.5 w-3.5" /> Take D-Note to Finance
                      </span>
                    )
                  ) : isFinance ? (
                    <button
                      type="button"
                      onClick={() => openAccountsApproveModal(o)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-purple-600 px-3.5 py-1.5 text-xs font-extrabold text-white shadow-xs transition-all hover:bg-purple-700 active:scale-95"
                    >
                      <DollarSign className="h-3.5 w-3.5" /> Finance Review &amp; Post
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800">
                      <Clock className="h-3.5 w-3.5" /> Awaiting Finance
                    </span>
                  )}

                  {/* Secondary: D-Note & Details */}
                  <button
                    type="button"
                    onClick={() => openDNoteModal(o)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-700 transition-colors hover:bg-slate-900 hover:text-white"
                    title="Print Official D-Note"
                  >
                    <FileText className="h-3.5 w-3.5" /> D-Note
                  </button>
                  <button
                    type="button"
                    onClick={() => openView(o)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                    title="View full dispatch details"
                  >
                    <Eye className="h-3.5 w-3.5" /> Details
                  </button>
                </div>
              </div>
            );
          })}

          {!filtered.length && (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white py-20 text-slate-400">
              <Truck className="h-12 w-12 mb-3 text-slate-300" />
              <p className="text-sm font-extrabold text-slate-700">No dispatch orders found</p>
              <p className="text-xs mt-1 text-slate-400">Click "New D-Note / Dispatch" to start a branch or customer dispatch.</p>
            </div>
          )}
        </div>
        )}

      </div>

      {/* CREATE / EDIT DISPATCH MODAL */}
      <Dialog open={showCreate} onOpenChange={(v) => { setShowCreate(v); if (!v) setLinkedBranchOrder(null); }}>
        <DialogContent className="max-w-5xl w-[98vw] h-[92vh] max-h-[92vh] p-0 sm:!max-w-5xl flex flex-col border-0 shadow-2xl rounded-3xl overflow-hidden [&>button.absolute]:hidden">
          
          {/* Header Banner */}
          <div className="shrink-0 bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 text-white px-6 py-4 relative">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center">
                  <Truck className="w-5 h-5 text-emerald-400" />
                </div>
                <div>
                  <h2 className="text-lg font-extrabold tracking-tight">
                    {editingOrderId ? `Edit Dispatch Order (${dispatchNumber})` : 'New Dispatch Order (Step 1)'}
                  </h2>
                  <p className="text-slate-300 text-xs">Assign Driver, Hired Transporter, Vehicle & Generate D-Note</p>
                </div>
              </div>
              <button
                onClick={() => setShowCreate(false)}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center transition-colors"
              >
                <X className="w-4 h-4 text-white" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-6 py-6 bg-slate-50/80 space-y-5">
            {linkedBranchOrder && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-teal-300 bg-teal-50 px-4 py-3 text-xs text-teal-900">
                <div>
                  <p className="font-extrabold">
                    Linked to Approved Branch Reorder {linkedBranchOrder.order_number} ({linkedBranchOrder.branch_name})
                  </p>
                  <p className="mt-0.5 text-teal-700">
                    Outstanding quantities are prefilled below. Select the truck &amp; driver, adjust quantities for partial shipments if needed, and save to generate the linked D-Note.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setLinkedBranchOrder(null)}
                  className="rounded-lg border border-teal-300 bg-white px-2.5 py-1 text-[11px] font-bold text-teal-800 hover:bg-teal-100"
                >
                  Unlink
                </button>
              </div>
            )}
            
            {/* DISPATCH DESTINATION TYPE SELECTOR */}
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-3">
              <label className="text-xs font-extrabold text-slate-900 uppercase tracking-wider block">
                1. Select Dispatch Type & Destination
              </label>
              
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setForm({ ...form, dispatch_type: 'branch_transfer' })}
                  className={`p-3.5 rounded-xl border text-left transition-all flex items-center gap-3 ${
                    form.dispatch_type === 'branch_transfer'
                      ? 'bg-indigo-50/80 border-indigo-500 text-indigo-950 ring-2 ring-indigo-500/20'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                    form.dispatch_type === 'branch_transfer' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-500'
                  }`}>
                    <Building className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="font-extrabold text-xs">Branch Transfer (IBT)</p>
                    <p className="text-[10px] text-slate-500">Inter-branch inventory transfer requiring receiving confirmation</p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setForm({ ...form, dispatch_type: 'customer_direct' })}
                  className={`p-3.5 rounded-xl border text-left transition-all flex items-center gap-3 ${
                    form.dispatch_type === 'customer_direct'
                      ? 'bg-amber-50/80 border-amber-500 text-amber-950 ring-2 ring-amber-500/20'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                    form.dispatch_type === 'customer_direct' ? 'bg-amber-600 text-white' : 'bg-slate-100 text-slate-500'
                  }`}>
                    <DollarSign className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="font-extrabold text-xs">Customer Direct Sales</p>
                    <p className="text-[10px] text-slate-500">Direct delivery to client; D-Note triggers Accounts Customer Invoice</p>
                  </div>
                </button>
              </div>

              {/* Destination inputs based on type */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4 pt-2">
                {form.dispatch_type === 'branch_transfer' ? (
                  <div className="space-y-1 md:col-span-2">
                    <label className="text-[11px] font-bold text-slate-600 uppercase">Destination Branch *</label>
                    <select
                      value={form.branch_id}
                      onChange={(e) => setForm({ ...form, branch_id: e.target.value })}
                      className="w-full border border-slate-300 rounded-xl px-3 py-2 text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 bg-white"
                    >
                      <option value="">Select destination branch...</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>{b.name} ({b.sage_code || 'No Code'})</option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <>
                    {crmWonDeals.length > 0 && (
                      <div className="space-y-1 md:col-span-4">
                        <label className="text-[11px] font-bold text-slate-600 uppercase">Won CRM deal (optional)</label>
                        <select
                          value={crmLink.opportunityId}
                          onChange={(e) => {
                            const deal = crmWonDeals.find((d) => d.id === e.target.value);
                            const customer = deal && crmCustomers.find((c) => c.id === deal.customer_id);
                            if (customer) applyCrmCustomer(customer, deal.id);
                            else setCrmLink((prev) => ({ ...prev, opportunityId: '' }));
                          }}
                          className="w-full border border-teal-300 rounded-xl px-3 py-2 text-xs font-semibold bg-teal-50/40"
                        >
                          <option value="">Not from a CRM deal</option>
                          {crmWonDeals.map((deal) => {
                            const customer = crmCustomers.find((c) => c.id === deal.customer_id);
                            return <option key={deal.id} value={deal.id}>{deal.title}{customer ? ` — ${crmCustomerName(customer)}` : ''}</option>;
                          })}
                        </select>
                      </div>
                    )}
                    <div className="space-y-1 md:col-span-2">
                      <label className="text-[11px] font-bold text-slate-600 uppercase">Customer Name *</label>
                      <input
                        type="text"
                        list="dispatch-crm-customers"
                        value={form.customer_name}
                        onChange={(e) => {
                          const customer = crmCustomers.find((c) => crmCustomerLabel(c) === e.target.value);
                          if (customer) { applyCrmCustomer(customer); return; }
                          setCrmLink({ customerId: '', opportunityId: '' });
                          setForm({ ...form, customer_name: e.target.value });
                        }}
                        placeholder={crmCustomers.length ? 'Type to search CRM customers, or enter a name' : 'e.g. Farmer Direct Ltd'}
                        className="w-full border border-slate-300 rounded-xl px-3 py-2 text-xs font-semibold bg-white"
                      />
                      <datalist id="dispatch-crm-customers">
                        {crmCustomers.map((c) => <option key={c.id} value={crmCustomerLabel(c)} />)}
                      </datalist>
                      {crmLink.customerId && <p className="text-[10px] font-semibold text-teal-700">Linked to CRM customer{crmLink.opportunityId ? ' and won deal' : ''}</p>}
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-bold text-slate-600 uppercase">Customer Code</label>
                      <input
                        type="text"
                        value={form.customer_code}
                        onChange={(e) => setForm({ ...form, customer_code: e.target.value })}
                        placeholder="e.g. CUST-091"
                        className="w-full border border-slate-300 rounded-xl px-3 py-2 text-xs font-semibold bg-white"
                      />
                    </div>
                  </>
                )}

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 uppercase">Source Warehouse</label>
                  <select
                    value={form.warehouse_id}
                    onChange={(e) => setForm({ ...form, warehouse_id: e.target.value })}
                    className="w-full border border-slate-300 rounded-xl px-3 py-2 text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 bg-white"
                  >
                    <option value="">Select warehouse...</option>
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>{w.name} ({w.code})</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 uppercase">Dispatch Date</label>
                  <input
                    type="date"
                    value={form.dispatch_date}
                    onChange={(e) => setForm({ ...form, dispatch_date: e.target.value })}
                    className="w-full border border-slate-300 rounded-xl px-3 py-2 text-xs font-medium focus:ring-2 focus:ring-emerald-500/20 bg-white"
                  />
                </div>
              </div>
            </div>

            {/* DRIVER, TRUCK & HIRED TRANSPORTER LOGISTICS */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <div className="flex items-center gap-2">
                  <Truck className="w-4 h-4 text-blue-600" />
                  <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">2. Transporter, Driver & Truck Info</h3>
                </div>

                {/* Hired Truck Toggle */}
                <label className="inline-flex items-center gap-2 cursor-pointer bg-amber-50 px-3 py-1 rounded-xl border border-amber-200 text-amber-900 font-bold text-xs">
                  <input
                    type="checkbox"
                    checked={form.is_hired_truck}
                    onChange={(e) => setForm({ ...form, is_hired_truck: e.target.checked })}
                    className="w-4 h-4 rounded text-amber-600 focus:ring-amber-500"
                  />
                  Hired / Third-Party Truck?
                </label>
              </div>

              {form.is_hired_truck && (
                <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-xl text-xs space-y-2">
                  <span className="font-extrabold text-amber-800 flex items-center gap-1.5">
                    <Truck className="w-3.5 h-3.5 text-amber-700" /> Hired Transporter Details
                  </span>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[10px] font-bold text-amber-900 uppercase">Transporter Company Name *</label>
                      <input
                        type="text"
                        value={form.transporter_name}
                        onChange={(e) => setForm({ ...form, transporter_name: e.target.value })}
                        placeholder="e.g. Swift Freight Logistics / Bolloré"
                        className="w-full border border-amber-300 rounded-lg px-2.5 py-1.5 text-xs font-semibold bg-white"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-amber-900 uppercase">Driver Contact / Phone</label>
                      <input
                        type="text"
                        value={form.driver_phone}
                        onChange={(e) => setForm({ ...form, driver_phone: e.target.value })}
                        placeholder="e.g. +263 77 123 4567"
                        className="w-full border border-amber-300 rounded-lg px-2.5 py-1.5 text-xs font-semibold bg-white"
                      />
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="space-y-1 relative">
                  <label className="text-[11px] font-bold text-slate-600 uppercase">Vehicle Reg Number *</label>
                  <div className="relative">
                    <Truck className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-teal-600" />
                    <input
                      type="text"
                      value={form.vehicle_number}
                      onFocus={() => setShowTruckDropdown(true)}
                      onBlur={() => setTimeout(() => setShowTruckDropdown(false), 140)}
                      onChange={(e) => {
                        const val = e.target.value;
                        const norm = val.replace(/\s+/g, '').toUpperCase();
                        const match = fleetTrucks.find((t) => t.reg.replace(/\s+/g, '').toUpperCase() === norm);
                        setForm({
                          ...form,
                          vehicle_number: val,
                          ...(match?.driver ? { driver_name: match.driver } : {}),
                        });
                        setShowTruckDropdown(true);
                      }}
                      placeholder="Select or type truck..."
                      className="w-full border border-slate-300 rounded-xl pl-8 pr-3 py-2 text-xs font-bold bg-white focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20 outline-none"
                    />
                  </div>
                  {showTruckDropdown && (
                    <div className="absolute left-0 top-full z-40 mt-1.5 w-72 max-h-64 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl ring-1 ring-slate-900/5">
                      <div className="px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                        Hyperfeeds Fleet Trucks
                      </div>
                      {fleetTrucks
                        .filter((t) => {
                          const q = form.vehicle_number.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            t.reg.toLowerCase().includes(q) ||
                            t.model.toLowerCase().includes(q) ||
                            t.driver.toLowerCase().includes(q)
                          );
                        })
                        .map((t) => {
                          const isSelected =
                            t.reg.replace(/\s+/g, '').toUpperCase() ===
                            form.vehicle_number.replace(/\s+/g, '').toUpperCase();
                          return (
                            <button
                              key={t.reg}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                setForm({
                                  ...form,
                                  vehicle_number: t.reg,
                                  ...(t.driver ? { driver_name: t.driver } : {}),
                                });
                                setShowTruckDropdown(false);
                              }}
                              className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                                isSelected
                                  ? 'bg-teal-50 border border-teal-200'
                                  : 'hover:bg-slate-50 border border-transparent'
                              }`}
                            >
                              <span
                                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                                  isSelected
                                    ? 'bg-[#0a1829] text-amber-400'
                                    : 'bg-slate-100 text-teal-700'
                                }`}
                              >
                                <Truck className="h-4 w-4" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-mono text-xs font-extrabold text-slate-900">
                                    {t.reg}
                                  </span>
                                  {t.model && (
                                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 truncate">
                                      {t.model}
                                    </span>
                                  )}
                                </div>
                                {t.driver && (
                                  <p className="mt-0.5 flex items-center gap-1 text-[11px] font-medium text-slate-500 truncate">
                                    <User className="h-3 w-3 text-slate-400 shrink-0" />
                                    {t.driver}
                                  </p>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      {fleetTrucks.every((t) => {
                        const q = form.vehicle_number.trim().toLowerCase();
                        return (
                          q &&
                          !t.reg.toLowerCase().includes(q) &&
                          !t.model.toLowerCase().includes(q) &&
                          !t.driver.toLowerCase().includes(q)
                        );
                      }) && (
                        <div className="px-2.5 py-2 text-[11px] text-slate-500">
                          Using custom reg: <strong className="font-mono text-slate-800">{form.vehicle_number}</strong>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 uppercase">Trailer Reg Number</label>
                  <input
                    type="text"
                    value={form.trailer_number}
                    onChange={(e) => setForm({ ...form, trailer_number: e.target.value })}
                    placeholder="e.g. TR-9021"
                    className="w-full border border-slate-300 rounded-xl px-3 py-2 text-xs font-medium bg-white"
                  />
                </div>

                <div className="space-y-1 relative">
                  <label className="text-[11px] font-bold text-slate-600 uppercase">Driver Name *</label>
                  <div className="relative">
                    <User className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-teal-600" />
                    <input
                      type="text"
                      value={form.driver_name}
                      onFocus={() => setShowDriverDropdown(true)}
                      onBlur={() => setTimeout(() => setShowDriverDropdown(false), 140)}
                      onChange={(e) => {
                        setForm({ ...form, driver_name: e.target.value });
                        setShowDriverDropdown(true);
                      }}
                      placeholder="Select or type driver..."
                      className="w-full border border-slate-300 rounded-xl pl-8 pr-3 py-2 text-xs font-bold bg-white focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20 outline-none"
                    />
                  </div>
                  {showDriverDropdown && (
                    <div className="absolute left-0 top-full z-40 mt-1.5 w-64 max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl ring-1 ring-slate-900/5">
                      <div className="px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                        Hyperfeeds Drivers
                      </div>
                      {fleetTrucks
                        .filter((t) => {
                          if (!t.driver) return false;
                          const q = form.driver_name.trim().toLowerCase();
                          return !q || t.driver.toLowerCase().includes(q) || t.reg.toLowerCase().includes(q);
                        })
                        .map((t) => {
                          const isSelected = t.driver.toLowerCase() === form.driver_name.trim().toLowerCase();
                          return (
                            <button
                              key={`${t.driver}-${t.reg}`}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                setForm({
                                  ...form,
                                  driver_name: t.driver,
                                  ...(!form.vehicle_number ? { vehicle_number: t.reg } : {}),
                                });
                                setShowDriverDropdown(false);
                              }}
                              className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                                isSelected
                                  ? 'bg-teal-50 border border-teal-200'
                                  : 'hover:bg-slate-50 border border-transparent'
                              }`}
                            >
                              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-teal-700">
                                <User className="h-3.5 w-3.5" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <p className="text-xs font-bold text-slate-900 truncate">{t.driver}</p>
                                <p className="flex items-center gap-1 text-[10px] text-slate-500 truncate">
                                  <Truck className="h-2.5 w-2.5 text-slate-400 shrink-0" />
                                  <span className="font-mono font-semibold">{t.reg}</span> · {t.model}
                                </p>
                              </div>
                            </button>
                          );
                        })}
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 uppercase">Physical D-Note Serial # (Book)</label>
                  <input
                    type="text"
                    value={form.physical_dnote_number}
                    onChange={(e) => setForm({ ...form, physical_dnote_number: e.target.value })}
                    placeholder="e.g. 35877"
                    className="w-full border border-rose-300 rounded-xl px-3 py-2 text-xs font-bold text-rose-700 font-mono bg-rose-50/40"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 uppercase">HFDN Ref Number</label>
                  <input
                    type="text"
                    value={form.hfdn_reference}
                    onChange={(e) => setForm({ ...form, hfdn_reference: e.target.value })}
                    placeholder="e.g. 16+0947.5"
                    className="w-full border border-slate-300 rounded-xl px-3 py-2 text-xs font-mono bg-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 uppercase">Order / Invoice Ref</label>
                  <input
                    type="text"
                    value={form.order_number}
                    onChange={(e) => setForm({ ...form, order_number: e.target.value })}
                    placeholder="e.g. ORD-2026-90"
                    className="w-full border border-slate-300 rounded-xl px-3 py-2 text-xs bg-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 uppercase">Delivery Notes / Remarks</label>
                  <input
                    value={form.delivery_notes}
                    onChange={(e) => setForm({ ...form, delivery_notes: e.target.value })}
                    className="w-full border border-slate-300 rounded-xl px-3 py-2 text-xs bg-white"
                    placeholder="Special instructions..."
                  />
                </div>
              </div>
            </div>

            {/* Line Items */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <div className="flex items-center gap-2">
                  <Package className="w-4 h-4 text-emerald-600" />
                  <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">3. Dispatch Products & Quantities</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setItems([...items, { ...EMPTY_ITEM }])}
                  className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 px-3 py-1 rounded-lg"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Product
                </button>
              </div>

              <div className="space-y-3">
                {items.map((item, idx) => (
                  <div key={idx} className="p-3 bg-slate-50 border border-slate-200 rounded-xl grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                    <div className="md:col-span-5 space-y-1">
                      <label className="block text-[10px] font-bold text-slate-500 uppercase">Product Formulation</label>
                      <select
                        value={item.formulation_id}
                        onChange={(e) => updateItem(idx, 'formulation_id', e.target.value)}
                        className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-semibold bg-white"
                      >
                        <option value="">Select product...</option>
                        {formulations.map((f) => (
                          <option key={f.id} value={f.id}>{f.sage_code} — {f.name}</option>
                        ))}
                      </select>
                      {item.formulation_id && (() => {
                        const balKg = stockBalances[item.formulation_id];
                        if (balKg === undefined) {
                          return <p className="text-[10px] font-bold text-slate-400">Sage DEB Stock: loading…</p>;
                        }
                        const balBags = Math.floor(bagsFromKg(balKg, item.bag_size_kg || 50));
                        const isShort = Number(item.quantity_bags || 0) > balBags;
                        return (
                          <p className={`text-[10px] font-bold ${balBags <= 0 || isShort ? 'text-amber-600' : 'text-emerald-700'}`}>
                            Sage DEB Stock: {balBags.toLocaleString()} bags ({balKg.toLocaleString()} kg)
                            {isShort && balBags > 0 ? ' · Short' : ''}
                          </p>
                        );
                      })()}
                    </div>

                    <div className="md:col-span-3 space-y-1">
                      <label className="block text-[10px] font-bold text-slate-500 uppercase">Batch Number</label>
                      {batchNumbers[item.formulation_id]?.length ? (
                        <select
                          value={item.batch_number}
                          onChange={(e) => updateItem(idx, 'batch_number', e.target.value)}
                          className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-mono bg-white"
                        >
                          <option value="">Select batch...</option>
                          {batchNumbers[item.formulation_id].map((bn) => (
                            <option key={bn} value={bn}>{bn}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          value={item.batch_number}
                          onChange={(e) => updateItem(idx, 'batch_number', e.target.value)}
                          placeholder="e.g. BATCH-2026-001"
                          className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-mono bg-white"
                        />
                      )}
                    </div>

                    <div className="md:col-span-2 space-y-1">
                      <label className="block text-[10px] font-bold text-emerald-700 uppercase">Bags</label>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={item.quantity_bags || ''}
                        onChange={(e) => updateItem(idx, 'quantity_bags', +e.target.value)}
                        className="w-full border border-emerald-300 rounded-lg px-2.5 py-1.5 text-xs font-extrabold bg-emerald-50/50 text-emerald-900"
                        placeholder="0"
                      />
                      <p className="text-[10px] text-slate-500">{Number(item.quantity || 0).toLocaleString()} kg</p>
                    </div>

                    <div className="md:col-span-2 space-y-1">
                      <label className="block text-[10px] font-bold text-slate-500 uppercase">Bag Size</label>
                      <div className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white font-semibold text-slate-700">
                        {bagSizeKg(item.bag_size_kg)} kg / bag
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="shrink-0 border-t border-slate-200 bg-white px-6 py-4 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-700">Total: <strong className="text-emerald-700 font-mono text-sm">{items.reduce((sum, item) => sum + Number(item.quantity_bags || 0), 0).toLocaleString()} bags</strong> <span className="text-slate-400">({totalWeight.toLocaleString()} kg)</span></span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 text-xs font-bold text-slate-600 border border-slate-200 rounded-xl hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreate}
                disabled={saving || (form.dispatch_type === 'branch_transfer' && !form.branch_id) || (form.dispatch_type === 'customer_direct' && !form.customer_name)}
                className="px-5 py-2.5 text-xs font-bold bg-gradient-to-r from-emerald-500 to-teal-600 text-white rounded-xl hover:from-emerald-600 hover:to-teal-700 shadow-md disabled:opacity-50 flex items-center gap-2"
              >
                <Truck className="w-4 h-4" />
                {saving ? 'Saving...' : editingOrderId ? 'Update Dispatch' : 'Save & Generate D-Note'}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* VIEW DETAIL MODAL */}
      <Dialog open={!!viewOrder} onOpenChange={(v) => { if (!v) setViewOrder(null); }}>
        <DialogContent className="max-w-6xl w-[98vw] h-[92vh] max-h-[92vh] p-0 sm:!max-w-6xl flex flex-col border-0 shadow-2xl rounded-3xl overflow-hidden [&>button.absolute]:hidden">
          {viewOrder && (
            <>
              {/* Header */}
              <div className="shrink-0 bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 text-white px-6 py-4 relative">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <div className="w-11 h-11 rounded-xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center">
                      <Truck className="w-6 h-6 text-emerald-400" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h2 className="text-xl font-black font-mono tracking-tight">{viewOrder.dispatch_number}</h2>
                        {viewOrder.physical_dnote_number && (
                          <span className="bg-rose-500/20 text-rose-300 text-xs font-extrabold px-2 py-0.5 rounded border border-rose-500/30 font-mono">
                            D-Note Book #{viewOrder.physical_dnote_number}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-300 mt-0.5">
                        Date: {format(new Date(viewOrder.dispatch_date), 'dd MMM yyyy')} • Driver: {viewOrder.driver_name || 'N/A'} • Vehicle: {viewOrder.vehicle_number || 'N/A'}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setViewOrder(null)}
                    className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center transition-colors"
                  >
                    <X className="w-4 h-4 text-white" />
                  </button>
                </div>
              </div>

              {/* Scrollable Content */}
              <div className="flex-1 overflow-y-auto px-6 py-6 bg-slate-50/80 space-y-6">
                
                {/* Action Bar with Official D-Note Printer & Status-Aware Next Buttons */}
                <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => openDNoteModal(viewOrder)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-blue-900 text-white hover:bg-blue-950 shadow-md"
                    >
                      <FileText className="w-4 h-4 text-amber-400" /> Print Official D-Note
                    </button>

                    {/* Step 3: Branch Confirm (Disabled if already confirmed) */}
                    {viewOrder.dispatch_type === 'branch_transfer' && (
                      viewOrder.branch_confirmation_status === 'confirmed' ? (
                        <span className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-extrabold rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-300 cursor-default">
                          <Check className="w-4 h-4 text-emerald-600" /> Step 3: Branch Confirmed
                        </span>
                      ) : viewOrder.status !== 'delivered' ? (
                        <span className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-slate-100 text-slate-500 border border-slate-200 cursor-not-allowed">
                          <Clock className="w-4 h-4" /> Step 3: Available After Delivery
                        </span>
                      ) : (
                        <button
                          onClick={() => openBranchConfirmModal(viewOrder)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white shadow-md"
                        >
                          <Check className="w-4 h-4" /> Step 3: Confirm Branch Receipt
                        </button>
                      )
                    )}

                    {/* Step 4: Accounts Post (FINANCE & ADMIN ONLY) */}
                    {viewOrder.accounts_posting_status === 'approved' ? (
                      <span className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-extrabold rounded-xl bg-purple-50 text-purple-900 border border-purple-300 cursor-default">
                        <DollarSign className="w-4 h-4 text-purple-600" /> Step 4: Posted to Sage
                      </span>
                    ) : (
                      isFinance ? (
                        (viewOrder.dispatch_type === 'customer_direct' || viewOrder.branch_confirmation_status === 'confirmed') && (
                          <button
                            onClick={() => openAccountsApproveModal(viewOrder)}
                            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-purple-600 hover:bg-purple-700 text-white shadow-md"
                          >
                            <DollarSign className="w-4 h-4" /> Step 4: Finance Review & Post
                          </button>
                        )
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-amber-50 text-amber-800 border border-amber-200 cursor-default">
                          <Clock className="w-4 h-4 text-amber-600" /> Step 4: Finance Only
                        </span>
                      )
                    )}
                  </div>

                  {nextStatus(viewOrder.status) && (
                    <button
                      onClick={() => updateStatus(viewOrder.id, nextStatus(viewOrder.status)!.next)}
                      className="inline-flex items-center gap-2 px-5 py-2 text-xs font-bold rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white shadow-lg"
                    >
                      <ArrowRight className="w-4 h-4" />
                      Advance to {nextStatus(viewOrder.status)!.label}
                    </button>
                  )}
                </div>

                {/* ══════════════════════════════════════════════════════════════ */}
                {/* WORKFLOW STATUS BREAKDOWN */}
                {/* ══════════════════════════════════════════════════════════════ */}
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-100 flex items-center gap-2">
                    <Route className="w-4 h-4 text-indigo-500" />
                    <h3 className="text-xs font-extrabold text-slate-800 uppercase tracking-wider">Dispatch Workflow Status</h3>
                  </div>

                  {/* Step blocks */}
                  <div className="grid grid-cols-2 md:grid-cols-4 divide-x divide-y md:divide-y-0 divide-slate-100">

                    {/* STAGE 1: LOADED */}
                    <div className="p-4 space-y-2">
                      <div className="flex items-center gap-2">
                        <div className="w-7 h-7 rounded-full bg-teal-600 text-white text-[10px] font-black flex items-center justify-center shrink-0">1</div>
                        <span className="text-[10px] font-extrabold text-slate-700 uppercase tracking-wider">Loaded & Dispatched</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                        <span className="text-xs font-bold text-teal-700">Complete</span>
                      </div>
                      <p className="text-[10px] text-slate-500">Dispatched on {format(new Date(viewOrder.dispatch_date), 'dd MMM yyyy')}</p>
                      {viewOrder.physical_dnote_number && (
                        <p className="text-[10px] font-mono font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded inline-block">D-Note #{viewOrder.physical_dnote_number}</p>
                      )}
                      {(viewOrder as any).ibt_transit_status === 'posted' && (viewOrder as any).ibt_transit_reference && (
                        <p className="text-[10px] font-mono font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded inline-block">
                          Sage IBT {(viewOrder as any).ibt_transit_reference} Saved
                        </p>
                      )}
                    </div>

                    {/* STAGE 2: IN-TRANSIT */}
                    <div className={`p-4 space-y-2 ${
                      ['dispatched','in_transit','delivered'].includes(viewOrder.status) ? '' : 'opacity-50'
                    }`}>
                      <div className="flex items-center gap-2">
                        <div className={`w-7 h-7 rounded-full text-white text-[10px] font-black flex items-center justify-center shrink-0 ${
                          ['dispatched','in_transit','delivered'].includes(viewOrder.status) ? 'bg-purple-600' : 'bg-slate-300'
                        }`}>2</div>
                        <span className="text-[10px] font-extrabold text-slate-700 uppercase tracking-wider">In-Transit / On Road</span>
                      </div>
                      {['dispatched','in_transit','delivered'].includes(viewOrder.status) ? (
                        <div className="flex items-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4 text-purple-500 shrink-0" />
                          <span className="text-xs font-bold text-purple-700">Vehicle Dispatched</span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <Clock className="w-4 h-4 text-slate-400 shrink-0" />
                          <span className="text-xs font-bold text-slate-400">Not yet dispatched</span>
                        </div>
                      )}
                      <p className="text-[10px] text-slate-500">Vehicle: {viewOrder.vehicle_number || 'Unassigned'}</p>
                      <p className="text-[10px] text-slate-500">Driver: {viewOrder.driver_name || 'N/A'}</p>
                    </div>

                    {/* STAGE 3: BRANCH RECEIPT (IBT only — stays grey until delivered) */}
                    <div className={`p-4 space-y-2 ${
                      viewOrder.dispatch_type !== 'branch_transfer'
                        ? 'bg-slate-50/50'
                        : viewOrder.branch_confirmation_status === 'confirmed' || viewOrder.status === 'delivered'
                          ? ''
                          : 'opacity-50'
                    }`}>
                      <div className="flex items-center gap-2">
                        <div className={`w-7 h-7 rounded-full text-white text-[10px] font-black flex items-center justify-center shrink-0 ${
                          viewOrder.branch_confirmation_status === 'confirmed' ? 'bg-emerald-500' :
                          viewOrder.dispatch_type === 'branch_transfer' && viewOrder.status === 'delivered' ? 'bg-amber-400' : 'bg-slate-300'
                        }`}>3</div>
                        <span className="text-[10px] font-extrabold text-slate-700 uppercase tracking-wider">Branch Receipt</span>
                      </div>
                      {viewOrder.dispatch_type !== 'branch_transfer' ? (
                        <p className="text-[10px] text-slate-400 italic">N/A — Customer Direct</p>
                      ) : viewOrder.branch_confirmation_status === 'confirmed' ? (
                        <>
                          <div className="flex items-center gap-1.5">
                            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                            <span className="text-xs font-bold text-emerald-700">Confirmed Received</span>
                          </div>
                          {viewOrder.branch_confirmation_notes && (
                            <p className="text-[10px] text-slate-500 italic">&ldquo;{viewOrder.branch_confirmation_notes}&rdquo;</p>
                          )}
                          <p className="text-[10px] text-slate-500">Branch: {(viewOrder.branches as any)?.name || '-'}</p>
                        </>
                      ) : viewOrder.status === 'delivered' ? (
                        <div className="flex items-center gap-1.5">
                          <Clock className="w-4 h-4 text-amber-500 shrink-0" />
                          <span className="text-xs font-bold text-amber-700">Awaiting branch confirmation</span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <Clock className="w-4 h-4 text-slate-400 shrink-0" />
                          <span className="text-xs font-bold text-slate-400">Available after delivery</span>
                        </div>
                      )}
                    </div>

                    {/* STAGE 4: ACCOUNTS POSTING */}
                    <div className={`p-4 space-y-2 ${
                      viewOrder.accounts_posting_status === 'approved' ? '' : 'opacity-60'
                    }`}>
                      <div className="flex items-center gap-2">
                        <div className={`w-7 h-7 rounded-full text-white text-[10px] font-black flex items-center justify-center shrink-0 ${
                          viewOrder.accounts_posting_status === 'approved' ? 'bg-emerald-700' : 'bg-slate-300'
                        }`}>4</div>
                        <span className="text-[10px] font-extrabold text-slate-700 uppercase tracking-wider">Accounts & Posting</span>
                      </div>
                      {viewOrder.accounts_posting_status === 'approved' ? (
                        <>
                          <div className="flex items-center gap-1.5">
                            <Sparkles className="w-4 h-4 text-emerald-600 shrink-0" />
                            <span className="text-xs font-bold text-emerald-700">Posted to Sage</span>
                          </div>
                          {viewOrder.accounts_approval_notes && (
                            <p className="text-[10px] text-slate-500 italic">&ldquo;{viewOrder.accounts_approval_notes}&rdquo;</p>
                          )}
                        </>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <DollarSign className="w-4 h-4 text-slate-400 shrink-0" />
                          <span className="text-xs font-bold text-slate-400">Pending finance approval</span>
                        </div>
                      )}
                      <p className="text-[10px] text-slate-500">
                        {viewOrder.dispatch_type === 'customer_direct' ? 'Customer Invoice' : 'Sage IBT Stock Transfer'}
                      </p>
                    </div>

                  </div>
                </div>

                {/* Line Items Table */}
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden space-y-3 p-4">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">Dispatched Line Items ({viewItems.length})</h3>
                    <span className="text-xs font-mono font-bold text-emerald-700">Total: {viewOrder.total_weight.toLocaleString()} kg</span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-900 text-white uppercase tracking-wider font-semibold">
                        <tr>
                          <th className="text-left px-4 py-2.5">Product Formulation</th>
                          <th className="text-left px-4 py-2.5">Sage Code</th>
                          <th className="text-left px-4 py-2.5">Batch #</th>
                          <th className="text-right px-4 py-2.5">Bags</th>
                          <th className="text-left px-4 py-2.5">Weight</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {viewItems.map((item) => (
                          <tr key={item.id} className="hover:bg-slate-50/80">
                            <td className="px-4 py-3 font-bold text-slate-900">{item.formulations?.name || '-'}</td>
                            <td className="px-4 py-3 font-mono font-bold text-blue-700">{item.formulations?.sage_code || '-'}</td>
                            <td className="px-4 py-3 font-mono text-slate-600">{item.batch_number || 'Unassigned'}</td>
                            <td className="px-4 py-3 text-right font-extrabold text-slate-900 font-mono">{Number(item.quantity_bags ?? bagsFromKg(item.quantity, item.bag_size_kg)).toLocaleString(undefined, { maximumFractionDigits: 3 })}</td>
                            <td className="px-4 py-3 text-slate-600">{item.quantity.toLocaleString()} kg <span className="text-[10px] text-slate-400">({bagSizeKg(item.bag_size_kg)} kg/bag)</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* OFFICIAL D-NOTE PRINTABLE MODAL */}
      <DeliveryNoteModal
        isOpen={showDNote}
        onClose={() => setShowDNote(false)}
        order={dnoteOrder}
        items={dnoteItems}
      />

      {/* BRANCH CONFIRM DELIVERY & VARIANCE DECLARATION MODAL */}
      <Dialog open={showBranchConfirmModal} onOpenChange={setShowBranchConfirmModal}>
        <DialogContent className="max-w-4xl w-full p-6 bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-y-auto max-h-[90vh]">
          {branchConfirmOrder && (
            <div className="space-y-4">
              {/* Header Banner */}
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-emerald-600 text-white rounded-2xl shadow-sm">
                    <Building className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-extrabold text-slate-900 text-lg">Branch Delivery Receiving & Declaration</h3>
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-teal-100 text-teal-800 border border-teal-300 font-mono">
                        {branchConfirmOrder.dispatch_number}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 font-medium">
                      Receiving Branch: <strong className="text-slate-800">{(branchConfirmOrder.branches as any)?.name || 'Branch'}</strong> | Vehicle: <strong className="text-slate-800">{branchConfirmOrder.vehicle_number || 'Unassigned'}</strong> (Driver: {branchConfirmOrder.driver_name || 'N/A'})
                    </p>
                  </div>
                </div>
              </div>

              {/* Summary Cards */}
              {(() => {
                const totalSent = branchConfirmItems.reduce((s, i) => s + i.dispatched_qty, 0);
                const totalRecv = branchConfirmItems.reduce((s, i) => s + i.received_qty, 0);
                const totalDamaged = branchConfirmItems.reduce((s, i) => s + i.damaged_qty, 0);
                const variance = totalRecv - totalSent;
                const totalSentBags = branchConfirmItems.reduce((s, i) => s + i.dispatched_bags, 0);
                const totalRecvBags = branchConfirmItems.reduce((s, i) => s + i.received_bags, 0);
                const varianceBags = totalRecvBags - totalSentBags;

                return (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                      <span className="text-[10px] text-slate-500 uppercase font-bold block">Sent / Dispatched</span>
                      <span className="text-base font-black text-slate-900 font-mono">{totalSentBags.toLocaleString()} bags</span>
                      <span className="block text-[10px] text-slate-500 font-mono">{totalSent.toLocaleString()} kg</span>
                    </div>
                    <div className="bg-teal-50 p-3 rounded-xl border border-teal-200">
                      <span className="text-[10px] text-teal-700 uppercase font-bold block">Branch Received</span>
                      <span className="text-base font-black text-teal-900 font-mono">{totalRecvBags.toLocaleString()} bags</span>
                      <span className="block text-[10px] text-teal-700/70 font-mono">{totalRecv.toLocaleString()} kg</span>
                    </div>
                    <div className={`p-3 rounded-xl border ${variance < 0 ? 'bg-red-50 border-red-200 text-red-900' : 'bg-emerald-50 border-emerald-200 text-emerald-900'}`}>
                      <span className="text-[10px] uppercase font-bold block opacity-75">Net Variance</span>
                      <span className="text-base font-black font-mono">
                        {varianceBags > 0 ? `+${varianceBags}` : varianceBags < 0 ? `${varianceBags}` : '0 (Intact)'} bags
                      </span>
                      <span className="block text-[10px] font-mono opacity-70">{variance > 0 ? `+${variance}` : variance < 0 ? `${variance}` : '0'} kg</span>
                    </div>
                    <div className={`p-3 rounded-xl border ${totalDamaged > 0 ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-slate-50 border-slate-200 text-slate-700'}`}>
                      <span className="text-[10px] uppercase font-bold block opacity-75">Damaged / Wet</span>
                      <span className="text-base font-black font-mono">{totalDamaged} bags/units</span>
                    </div>
                  </div>
                );
              })()}

              {/* Line-by-Line Receipt Declaration Table */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-sm bg-white">
                <div className="bg-slate-100 px-4 py-3 border-b border-slate-200 flex justify-between items-center">
                  <span className="font-bold text-xs text-slate-800 uppercase tracking-wider flex items-center gap-2">
                    <Package className="w-4 h-4 text-teal-600" /> Line-by-Line Receipt Declaration ({branchConfirmItems.length} Products)
                  </span>
                  <span className="text-xs text-slate-500 font-medium">Specify actual offloaded quantities & discrepancy reason</span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 uppercase font-bold">
                      <tr>
                        <th className="px-3.5 py-2.5 text-left">Product / Code</th>
                        <th className="px-3.5 py-2.5 text-left">Batch #</th>
                        <th className="px-3.5 py-2.5 text-right">Dispatched</th>
                        <th className="px-3.5 py-2.5 text-right text-teal-800">Received Bags</th>
                        <th className="px-3.5 py-2.5 text-right text-amber-800">Damaged Bags</th>
                        <th className="px-3.5 py-2.5 text-left">Discrepancy Reason</th>
                        <th className="px-3.5 py-2.5 text-left">Line Remarks</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 font-medium">
                      {branchConfirmItems.map((item, idx) => {
                        const lineVariance = item.received_qty - item.dispatched_qty;
                        const lineBagVariance = item.received_bags - item.dispatched_bags;
                        return (
                          <tr key={item.id} className={lineVariance < 0 || item.damaged_qty > 0 ? 'bg-amber-50/40' : 'hover:bg-slate-50'}>
                            <td className="px-3.5 py-2.5">
                              <div className="font-bold text-slate-900">{item.product_name}</div>
                              <div className="font-mono text-[10px] text-teal-700">{item.product_code}</div>
                            </td>
                            <td className="px-3.5 py-2.5 font-mono text-slate-600">{item.batch_number}</td>
                            <td className="px-3.5 py-2.5 text-right font-mono font-bold text-slate-700">
                              <span className="block">{item.dispatched_bags.toLocaleString()} bags</span>
                              <span className="block text-[10px] text-slate-400">{item.dispatched_qty.toLocaleString()} {item.unit} • {item.bag_size_kg}kg/bag</span>
                            </td>
                            <td className="px-3.5 py-2.5 text-right">
                              <input
                                type="number"
                                step="1"
                                min="0"
                                value={item.received_bags}
                                onChange={(e) => updateBranchItem(idx, 'received_bags', Number(e.target.value))}
                                className="w-24 text-right border border-teal-300 rounded-lg px-2 py-1 font-mono font-extrabold focus:ring-2 focus:ring-teal-500 outline-none bg-teal-50"
                              />
                              <span className="block text-[10px] text-teal-700/70 font-mono">
                                {item.received_qty.toLocaleString()} {item.unit}
                              </span>
                              {lineVariance !== 0 && (
                                <span className={`block text-[10px] font-mono font-bold ${lineVariance < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                                  {lineBagVariance > 0 ? `+${lineBagVariance}` : `${lineBagVariance}`} bags / {lineVariance > 0 ? `+${lineVariance}` : `${lineVariance}`} {item.unit}
                                </span>
                              )}
                            </td>
                            <td className="px-3.5 py-2.5 text-right">
                              <input
                                type="number"
                                step="1"
                                min="0"
                                value={item.damaged_qty}
                                onChange={(e) => updateBranchItem(idx, 'damaged_qty', Number(e.target.value))}
                                className="w-20 text-right border border-amber-300 rounded-lg px-2 py-1 font-mono font-bold focus:ring-2 focus:ring-amber-500 outline-none bg-amber-50"
                              />
                            </td>
                            <td className="px-3.5 py-2.5">
                              <select
                                value={item.variance_reason}
                                onChange={(e) => updateBranchItem(idx, 'variance_reason', e.target.value)}
                                className="w-full border border-slate-300 rounded-lg p-1 text-[11px] font-medium outline-none focus:ring-1 focus:ring-teal-500"
                              >
                                <option value="Full Delivery - Intact">Full Delivery - Intact</option>
                                <option value="Short-Landed / Truck Offloaded Less">Short-Landed / Truck Offloaded Less</option>
                                <option value="Wet / Moisture Damage">Wet / Moisture Damage</option>
                                <option value="Torn / Open Bags">Torn / Open Bags</option>
                                <option value="Spillage in Transit">Spillage in Transit</option>
                                <option value="Driver Discrepancy / Broken Seal">Driver Discrepancy / Broken Seal</option>
                              </select>
                            </td>
                            <td className="px-3.5 py-2.5">
                              <input
                                type="text"
                                placeholder="e.g. 2 bags wet"
                                value={item.line_notes}
                                onChange={(e) => updateBranchItem(idx, 'line_notes', e.target.value)}
                                className="w-full border border-slate-200 rounded-lg px-2 py-1 text-[11px]"
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Receiver Information & Remarks */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                <div className="space-y-3 bg-slate-50 p-3.5 rounded-2xl border border-slate-200">
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-slate-700 uppercase">Received By (Branch Staff Name) *</label>
                    <input
                      type="text"
                      value={receiverName}
                      onChange={(e) => setReceiverName(e.target.value)}
                      placeholder="Enter branch staff receiver name..."
                      className="w-full border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold bg-white"
                    />
                  </div>

                  <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={driverSigned}
                      onChange={(e) => setDriverSigned(e.target.checked)}
                      className="w-4 h-4 rounded text-teal-600 focus:ring-teal-500 border-slate-300"
                    />
                    <span>Driver Acknowledged & Signed Delivery Note Remarks</span>
                  </label>
                </div>

                <div className="space-y-1 bg-slate-50 p-3.5 rounded-2xl border border-slate-200">
                  <label className="text-[11px] font-bold text-slate-700 uppercase">General Receiving Inspection Remarks</label>
                  <textarea
                    value={branchNotes}
                    onChange={(e) => setBranchNotes(e.target.value)}
                    placeholder="e.g. Offloaded 18 good bags, 2 bags short. Driver signed physical delivery note with short-landed remark."
                    rows={3}
                    className="w-full border border-slate-300 rounded-xl p-2 text-xs bg-white focus:ring-2 focus:ring-teal-500"
                  />
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-between pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowBranchConfirmModal(false)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 border border-slate-300 rounded-xl hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmBranchDelivery}
                  disabled={saving}
                  className="px-5 py-2.5 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl shadow-md flex items-center gap-2 hover:scale-[1.01] transition-all"
                >
                  <CheckCircle2 className="w-4 h-4" /> {saving ? 'Submitting Receipt...' : 'Confirm Branch Receipt & Submit Declaration'}
                </button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ACCOUNTS APPROVE POSTING MODAL (FINANCE & ADMIN ONLY) */}
      <Dialog open={showAccountsApproveModal} onOpenChange={setShowAccountsApproveModal}>
        <DialogContent className="max-w-3xl w-full p-6 bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-y-auto max-h-[90vh]">
          <div className="space-y-4">
            <div className="flex items-center gap-3 border-b border-slate-100 pb-3">
              <div className="p-2.5 bg-purple-100 rounded-xl text-purple-800">
                <DollarSign className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-extrabold text-slate-900 text-base">Step 4: Finance Review & Sage Post</h3>
                <p className="text-xs text-slate-500">Review dispatch evidence, bags, kg and Sage posting legs before release.</p>
              </div>
            </div>

            {accountsApproveOrder && (
              <>
                {(() => {
                  const totalBags = accountsApproveItems.reduce((sum, item) => sum + Number(item.quantity_bags ?? bagsFromKg(item.quantity, item.bag_size_kg)), 0);
                  const totalKg = accountsApproveItems.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
                  const sourceWarehouse = `${(accountsApproveOrder as any).warehouses?.name || 'Source warehouse'}${(accountsApproveOrder as any).warehouses?.code ? ` (${(accountsApproveOrder as any).warehouses.code})` : ''}`;
                  const destination = accountsApproveOrder.dispatch_type === 'customer_direct'
                    ? (accountsApproveOrder.customer_name || 'Direct customer')
                    : `${(accountsApproveOrder.branches as any)?.name || 'Branch'}${(accountsApproveOrder.branches as any)?.sage_code ? ` (${(accountsApproveOrder.branches as any).sage_code})` : ''}`;

                  return (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                      <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Dispatch</span>
                        <p className="font-mono font-black text-slate-900 mt-1">{accountsApproveOrder.dispatch_number}</p>
                        <p className="text-slate-500 mt-0.5">D-Note #{accountsApproveOrder.physical_dnote_number || 'N/A'}</p>
                      </div>
                      <div className="rounded-2xl border border-purple-200 bg-purple-50 p-3">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-purple-700">Posting Route</span>
                        <p className="font-bold text-purple-950 mt-1">{sourceWarehouse}</p>
                        <p className="text-purple-700">→ {destination}</p>
                      </div>
                      <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">Quantity to Post</span>
                        <p className="font-mono font-black text-emerald-950 mt-1">{totalBags.toLocaleString()} bags</p>
                        <p className="text-emerald-700">{totalKg.toLocaleString()} kg / {(totalKg / 1000).toFixed(2)} t</p>
                      </div>
                    </div>
                  );
                })()}

                <div className="rounded-2xl border border-slate-200 overflow-hidden">
                  <div className="bg-slate-900 text-white px-4 py-2.5 flex items-center justify-between">
                    <span className="text-xs font-extrabold uppercase tracking-wider">Dispatch Products Being Released to Sage</span>
                    <span className="text-[10px] text-slate-300">Finance verification summary</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] font-extrabold">
                        <tr>
                          <th className="px-3 py-2 text-left">Product</th>
                          <th className="px-3 py-2 text-left">Sage Code</th>
                          <th className="px-3 py-2 text-left">Batch #</th>
                          <th className="px-3 py-2 text-right">Bags</th>
                          <th className="px-3 py-2 text-right">Kg</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {accountsApproveItems.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="px-3 py-5 text-center text-slate-500 font-medium">Loading dispatch items...</td>
                          </tr>
                        ) : accountsApproveItems.map((item) => {
                          const bags = Number(item.quantity_bags ?? bagsFromKg(item.quantity, item.bag_size_kg));
                          const size = bagSizeKg(item.bag_size_kg);
                          return (
                            <tr key={item.id} className="hover:bg-slate-50">
                              <td className="px-3 py-2 font-bold text-slate-900">{(item.formulations as any)?.name || 'Product'}</td>
                              <td className="px-3 py-2 font-mono font-bold text-blue-700">{(item.formulations as any)?.sage_code || (item.formulations as any)?.code || '-'}</td>
                              <td className="px-3 py-2 font-mono text-slate-600">{item.batch_number || 'N/A'}</td>
                              <td className="px-3 py-2 text-right font-mono font-black text-slate-900">{bags.toLocaleString()} bags</td>
                              <td className="px-3 py-2 text-right font-mono text-slate-600">{Number(item.quantity || 0).toLocaleString()} kg <span className="text-[10px] text-slate-400">({size}kg/bag)</span></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <p className="font-extrabold uppercase tracking-wider text-[10px] mb-1">Sage posting that will be released</p>
                  {accountsApproveOrder.dispatch_type === 'branch_transfer' ? (
                    <ul className="list-disc pl-4 space-y-1 font-medium">
                      <li>Stock OUT from source warehouse using Sage dispatch issue leg.</li>
                      <li>Stock IN to destination branch warehouse using Sage dispatch receipt leg.</li>
                      <li>The bridge worker posts after this finance approval; this button replaces separate manual approval on Sage Posting Review for dispatch.</li>
                    </ul>
                  ) : (
                    <ul className="list-disc pl-4 space-y-1 font-medium">
                      <li>Customer direct dispatch will be released for invoice/posting workflow.</li>
                      <li>Finance should verify customer, D-Note and quantities before approving.</li>
                    </ul>
                  )}
                </div>
              </>
            )}

            {!isFinance && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 font-bold flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-rose-600 shrink-0" />
                Finance or Admin access required to approve postings.
              </div>
            )}

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-600 uppercase">Finance Approval Remarks</label>
              <textarea
                value={accountsNotes}
                onChange={(e) => setAccountsNotes(e.target.value)}
                placeholder="e.g. Verified against D-Note #35877. Approved for posting."
                rows={3}
                className="w-full border border-slate-300 rounded-xl p-2.5 text-xs bg-slate-50 focus:bg-white"
              />
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowAccountsApproveModal(false)}
                className="px-4 py-2 text-xs font-bold text-slate-600 border border-slate-200 rounded-xl hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleAccountsApprovePosting}
                disabled={saving || !isFinance}
                className="px-4 py-2 text-xs font-bold bg-purple-700 hover:bg-purple-800 text-white rounded-xl shadow-md disabled:opacity-50"
              >
                {saving ? 'Releasing...' : 'Approve & Release Sage Posting'}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Finance Raise Unprocessed Native Sage IBT Approval Modal */}
      {ibtModalOrder && (() => {
        const destName = (ibtModalOrder.branches as any)?.name || 'Branch';
        const destWhCode = String((ibtModalOrder.branches as any)?.sage_warehouse_code || destName).toUpperCase();
        const dnoteLabel = ibtModalOrder.physical_dnote_number ? `DN ${ibtModalOrder.physical_dnote_number}` : ibtModalOrder.dispatch_number;
        const totalBagsModal = ibtModalItems.reduce((s, it) => {
          const pack = bagSizeKg(it.bag_size_kg, 50);
          return s + Math.round(Number(it.quantity_bags ?? bagsFromKg(Number(it.quantity || 0), pack)));
        }, 0);
        const totalKgModal = ibtModalItems.reduce((s, it) => s + Number(it.quantity || 0), 0) || Number(ibtModalOrder.total_weight || 0);
        const isSubmitting = raisingIbtId === ibtModalOrder.id;

        return (
          <div
            className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-slate-950/65 sm:p-3 backdrop-blur-xs"
            onClick={() => !isSubmitting && setIbtModalOrder(null)}
          >
            <div
              className="flex max-h-[96vh] w-full sm:max-w-4xl flex-col overflow-hidden bg-white sm:rounded-2xl border border-slate-200 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Navy Header */}
              <div className="shrink-0 bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-5 py-3 text-white border-b-2 border-[#f39200] flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-500/20 border border-teal-400/30 text-teal-300">
                    <ShieldCheck className="h-4.5 w-4.5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm sm:text-base font-extrabold tracking-tight">Raise Unprocessed Sage IBT (DEB)</h3>
                      <span className="rounded-full bg-amber-500/20 border border-amber-400/40 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-200">
                        DEB → {destWhCode} · UNPROCESSED
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300 font-mono truncate">
                      {ibtModalOrder.dispatch_number}
                      {ibtModalOrder.physical_dnote_number ? ` · D-Note #${ibtModalOrder.physical_dnote_number}` : ''}
                      {ibtModalOrder.order_number ? ` · Order ${ibtModalOrder.order_number}` : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setIbtModalOrder(null)}
                  className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white disabled:opacity-50"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Body — Compact Wide Layout (All 16+ Lines Fit Without Scrolling) */}
              <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3 bg-slate-50/70">
                {/* Compact Route, Truck, Volume + IBT Reference Row */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
                  <div className="md:col-span-7 grid grid-cols-3 gap-2">
                    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                      <p className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400">Sage IBT Route</p>
                      <p className="mt-0.5 text-xs font-extrabold text-[#0a1829]">
                        DEB <span className="text-teal-600">→</span> {destWhCode}
                      </p>
                      <p className="text-[10.5px] font-semibold text-slate-500 truncate">Unprocessed · GIT/VG/DG</p>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                      <p className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400">Truck &amp; Driver</p>
                      <p className="mt-0.5 font-mono text-xs font-extrabold text-[#0a1829] truncate">{ibtModalOrder.vehicle_number || 'TBD'}</p>
                      <p className="text-[10.5px] font-medium text-slate-500 truncate">{ibtModalOrder.driver_name || '—'}</p>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                      <p className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400">Total Volume</p>
                      <p className="mt-0.5 font-mono text-xs font-extrabold text-teal-700">
                        {totalBagsModal > 0 ? `${totalBagsModal.toLocaleString()} bags` : '—'}
                      </p>
                      <p className="font-mono text-[10.5px] font-semibold text-slate-500">{(totalKgModal / 1000).toFixed(2)} MT</p>
                    </div>
                  </div>

                  <div className="md:col-span-5 rounded-xl border border-teal-200 bg-white px-3.5 py-2 flex flex-col justify-center">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[10px] font-extrabold uppercase tracking-wider text-[#0a1829]">
                        IBT Reference # (HFDN) *
                      </label>
                      <span className="font-mono text-[9.5px] text-slate-400 truncate">
                        {dnoteLabel} → {destName}
                      </span>
                    </div>
                    <input
                      type="text"
                      value={ibtModalRef}
                      onChange={(e) => setIbtModalRef(e.target.value)}
                      placeholder="e.g. IBT11329 or HFDN9000"
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-mono text-xs font-extrabold text-[#0a1829] focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/20 outline-none"
                    />
                  </div>
                </div>

                {/* Product Lines — 2-Column Compact Grid so 16+ Lines Fit at Once */}
                <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                  <div className="flex items-center justify-between bg-[#0a1829] px-3.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-200">
                    <span>Native Sage IBT Lines · DEB (17) → {destWhCode} (Unprocessed)</span>
                    <span className="font-mono text-teal-300">{ibtModalItems.length} line{ibtModalItems.length === 1 ? '' : 's'} · {totalBagsModal.toLocaleString()} bags</span>
                  </div>
                  {ibtModalLoading ? (
                    <div className="p-5 text-center text-xs text-slate-400">Loading dispatch products...</div>
                  ) : ibtModalItems.length === 0 ? (
                    <div className="p-5 text-center text-xs text-slate-400">No product lines found on this D-Note.</div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 border-t border-slate-100">
                      {ibtModalItems.map((it, idx) => {
                        const f = it.formulations as any;
                        const pack = bagSizeKg(it.bag_size_kg, 50);
                        const bags = Math.round(Number(it.quantity_bags ?? bagsFromKg(Number(it.quantity || 0), pack)));
                        return (
                          <div
                            key={it.id}
                            className={`flex items-center justify-between gap-2 px-3 py-1.5 text-[11px] border-b border-slate-100 ${
                              idx % 2 === 0 ? 'md:border-r md:border-slate-100' : ''
                            }`}
                          >
                            <div className="min-w-0 truncate">
                              <span className="font-mono text-[10.5px] font-extrabold text-teal-700 mr-1.5">
                                {f?.sage_code || f?.code || 'SKU'}
                              </span>
                              <span className="font-semibold text-slate-800">{f?.name || 'Finished Feed'}</span>
                            </div>
                            <div className="shrink-0 text-right font-mono whitespace-nowrap">
                              <span className="font-extrabold text-[#0a1829]">{bags.toLocaleString()}</span>
                              <span className="ml-1 text-[10px] text-slate-400">({Number(it.quantity || 0).toLocaleString()} kg)</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Sticky Action Footer */}
              <div className="shrink-0 flex items-center justify-between gap-3 border-t border-slate-200 bg-white px-5 py-3">
                <p className="hidden sm:block text-[11px] text-slate-500">
                  Saves an <strong>Unprocessed IBT</strong> in Sage (<strong>DEB → {destWhCode}</strong>). Finance opens &amp; processes it in Sage Warehouse IBT Issue.
                </p>
                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => setIbtModalOrder(null)}
                    className="rounded-xl border border-slate-300 bg-white px-4 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isSubmitting || !ibtModalRef.trim() || ibtModalItems.length === 0}
                    onClick={() => void confirmRaiseIbtToTransit()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-1.5 text-xs font-extrabold text-white shadow-sm hover:bg-teal-700 disabled:opacity-50"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    {isSubmitting ? 'Saving in Sage...' : 'Save Unprocessed IBT in Sage'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Stock Override Modal */}
      <StockOverrideModal
        open={showStockOverride}
        onClose={() => {
          setShowStockOverride(false);
          setStockErrors([]);
          setPendingDeliverCallback(null);
        }}
        errors={stockErrors}
        transactionType="dispatch_delivery"
        onConfirm={async () => {
          if (pendingDeliverCallback) {
            await pendingDeliverCallback();
          }
        }}
      />
    </div>
  );
}
