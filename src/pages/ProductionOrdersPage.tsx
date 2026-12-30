import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Search, Eye, Play, Check, Package, CheckCircle2, Clock, RefreshCw, Layers, AlertCircle, AlertTriangle, ArrowRight, ArrowRightLeft, X, Factory, FileText, CalendarDays, ClipboardList, Activity, Radio, SquarePen, Trash2, Minimize2, Maximize2, Truck, Lock } from 'lucide-react';
import toast from 'react-hot-toast';
import { format } from 'date-fns';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { ProductionOrder, Formulation, Machine as ProductionLine, Profile, ProductionPlan, ProductionLog } from '../types/database';
import { Dialog, DialogContent } from '../components/ui/dialog';
import { Badge } from '../components/ui/badge';
import StatusBadge from '../components/ui/StatusBadge';
import SearchableSelect from '../components/ui/SearchableSelect';
import PackagingDeclaration from '../components/production/PackagingDeclaration';
import StickyOperationsPanel from '../components/layout/StickyOperationsPanel';
import './production-orders.css';
import { generateBatchNumber, generateProductionBatchNumber, peekProductionBatchNumber } from '../lib/batchNumberGenerator';
import { bagSizeKg, bagsFromKg, kgFromBags, formatBags } from '../lib/bagUnits';
import { inferExpectedPackSizeKg, validateOrderPackIntegrity } from '../lib/packSizeGuard';
import { isCountedBomLine, normalizeFormulaBom } from '../lib/formulaUnits';
import {
  extractPostedSageComponents,
  extractPostedSageReceipt,
  formatVerifiedCurrency,
  normalizeVerifiedCurrency,
  resolveProductionUnitCost,
  SagePdCostEntry,
} from '../lib/productionOrderCosts';

const PD_STOCK_MODE_ENABLED = import.meta.env.VITE_ENABLE_PD_WAREHOUSE_ISSUE === 'true';
interface PdWarehouseReview {
  enabled: boolean;
  ready: boolean;
  lines: { sageCode: string; required: number; available: number | null; unit: string; reason: string | null }[];
}

interface OrderMaterial {
  id: string; 
  raw_material_id: string; 
  planned_qty: number; 
  actual_qty: number;
  wastage_qty: number; 
  unit: string; 
  unit_cost: number; 
  total_cost: number;
  issued: boolean; 
  issued_at?: string;
  issued_by?: string;
  raw_materials?: any;
}

interface ConfirmDialogState {
  open: boolean;
  title: string;
  subtitle?: string;
  message: string;
  details?: { label: string; value: string }[];
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: (() => Promise<void> | void) | null;
}

interface SageIssueStatus {
  id: string;
  status: string;
  message?: string | null;
  sage_response?: any;
  error_details?: any;
  updated_at?: string | null;
}

type SageIssueStatusByOrder = Record<string, SageIssueStatus>;

interface FinishedGoodsTransferStatus {
  id: string;
  transfer_number: string;
  production_order_id: string;
  quantity: number;
  verified_quantity?: number | null;
  verified_bags?: number | null;
  notes?: string | null;
  status: 'pending_finance' | 'pending' | 'posted' | 'failed' | 'cancelled';
  sage_response?: any;
  updated_at?: string | null;
}

type FinishedGoodsTransferStatusByOrder = Record<string, FinishedGoodsTransferStatus>;

// Helper to normalize raw_materials from array to object
const isPackagingMaterialItem = (
  item?: { name?: string | null; code?: string | null; sage_code?: string | null; category?: string | null } | null
): boolean => {
  if (!item) return false;
  const code = String(item.sage_code || item.code || '').trim().toUpperCase();
  const name = String(item.name || '').trim().toUpperCase();
  const category = String(item.category || '').trim().toLowerCase();
  if (category === 'packaging') return true;
  if (/^(?:PA(?!RA\d)|PLD|PGC|PIP|GEP)[A-Z]{0,4}\d+/.test(code)) return true;
  if (/\bPACKAGING\b|\bPACKADGING\b/.test(name)) return true;
  return false;
};

const normalizeRawMaterials = (materials: any[]): OrderMaterial[] => {
  return materials.map(m => {
    const rm = Array.isArray(m.raw_materials) && m.raw_materials.length > 0
      ? m.raw_materials[0]
      : m.raw_materials;
    const isPkg = isPackagingMaterialItem(rm);
    return {
      ...m,
      unit: isPkg ? 'units' : (m.unit || 'kg'),
      raw_materials: rm,
    };
  });
}

type TabFilter = 'all' | 'pending' | 'pending_finance' | 'materials_issued' | 'in_progress' | 'completed';
const tabs: { key: TabFilter; label: string }[] = [
  { key: 'all', label: 'All' }, 
  { key: 'pending', label: 'Pending' },
  { key: 'pending_finance', label: 'Finance Review' },
  { key: 'materials_issued', label: 'Materials Issued' },
  { key: 'in_progress', label: 'In Progress' }, 
  { key: 'completed', label: 'Completed' },
];

const calculateMaterialCost = (items: OrderMaterial[]) =>
  items.reduce((sum, mat) => sum + ((mat.actual_qty || mat.planned_qty) * (mat.unit_cost || 0)), 0);

// Calculate raw material cost from issued ingredients only
const calculateIssuedMaterialCost = (items: OrderMaterial[]) =>
  items.filter(m => m.issued).reduce((sum, mat) => sum + ((mat.actual_qty || mat.planned_qty) * (mat.unit_cost || 0)), 0);

// Calculate planned cost based on BOM quantities
const calculatePlannedMaterialCost = (items: OrderMaterial[]) =>
  items.reduce((sum, mat) => sum + (mat.planned_qty * (mat.unit_cost || 0)), 0);

// Labour rates per production line (per tonne)
const LABOUR_RATES: Record<string, number> = {
  'Main Plant': 2.78,
  'Dog Plant': 18.02,
  'Samora Mix': 5.00,
  'Red Plant': 25.50,
};

const emptyForm = {
  batch_number: '', 
  plan_id: '', 
  formulation_id: '', 
  machine_id: '', 
  planned_qty: 0, 
  planned_bags: 0,
  unit: 'kg',
  unit_size: '25',
  priority: 'normal' as const, 
  planned_start: '', 
  planned_end: '', 
  operator_id: '', 
  shift: 'Day Shift',
  operators: '',
  labour_force: '',
  week_number: '',
  notes: '',
  sage_mfp_external_reference: '',
  sage_mfp_description: '',
};

export default function ProductionOrdersPage() {
  const { profile } = useAuth();
  const normalizedUserRole = (profile?.role || '').toLowerCase();
  const isProductionOfficer = normalizedUserRole === 'production_officer';
  // Only Finance (and Admin) are permitted to Start Manufacture, Retry Sage Issues, or Complete Manufacture
  const canCompleteManufacture = ['admin', 'administrator', 'finance', 'finance_manager', 'accountant'].includes(normalizedUserRole);
  const [searchParams, setSearchParams] = useSearchParams();
  const [orders, setOrders] = useState<ProductionOrder[]>([]);
  const [formulations, setFormulations] = useState<Formulation[]>([]);
  const [productionLines, setProductionLines] = useState<ProductionLine[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [tab, setTab] = useState<TabFilter>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [showOptionalSchedule, setShowOptionalSchedule] = useState(false);
  const [showDetail, setShowDetail] = useState(false);
  const [openingDeepLink, setOpeningDeepLink] = useState(() => Boolean(searchParams.get('orderId')));
  const [showEditQty, setShowEditQty] = useState(false);
  const [showFinishedGoodsTransfer, setShowFinishedGoodsTransfer] = useState(false);
  const [finishedGoodsTransferQty, setFinishedGoodsTransferQty] = useState('');
  const [finishedGoodsVerifiedBags, setFinishedGoodsVerifiedBags] = useState('');
  const [finishedGoodsTransferNotes, setFinishedGoodsTransferNotes] = useState('');
  const [productionTransferVerified, setProductionTransferVerified] = useState(false);
  const [financeTransferVerified, setFinanceTransferVerified] = useState(false);
  const [financeTransferReview, setFinanceTransferReview] = useState<FinishedGoodsTransferStatus | null>(null);
  const [finishedGoodsTransferSaving, setFinishedGoodsTransferSaving] = useState(false);
  const [selected, setSelected] = useState<ProductionOrder | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [materials, setMaterials] = useState<OrderMaterial[]>([]);
  const [detailMaterials, setDetailMaterials] = useState<OrderMaterial[]>([]);
  const [editQtyForm, setEditQtyForm] = useState({ planned_qty: 0 });
  const [productionFloorStock, setProductionFloorStock] = useState<Record<string, number>>({});
  const [sageStockBalances, setSageStockBalances] = useState<Record<string, number>>({});
  const [sageStockSyncedAt, setSageStockSyncedAt] = useState<Record<string, string | null>>({});
  const [pdWarehouseReview, setPdWarehouseReview] = useState<PdWarehouseReview | null>(null);
  const [detailBomPackaging, setDetailBomPackaging] = useState<any[]>([]);
  const [sagePdCosts, setSagePdCosts] = useState<Record<string, SagePdCostEntry>>({});
  const [logs, setLogs] = useState<ProductionLog[]>([]);
  const [detailTab, setDetailTab] = useState<'materials' | 'costing' | 'output' | 'variance' | 'downtime' | 'logs' | 'operations'>('materials');
  const [operations, setOperations] = useState<any[]>([]);
  const [downtimeEntries, setDowntimeEntries] = useState<any[]>([]);
  const [downtimeForm, setDowntimeForm] = useState({ downtime_hours: '', category: 'Mechanical', reason: '' });
  const [labourRatePerTonne, setLabourRatePerTonne] = useState<number>(5.00);
  const [overheadPct, setOverheadPct] = useState<number>(5);
  const [usdZigRate, setUsdZigRate] = useState<number | null>(null);
  const [bomVariances, setBomVariances] = useState<any[]>([]);
  const [costing, setCosting] = useState({ raw_material_cost: 0, labour_cost: 0, production_line_cost: 0, overhead_cost: 0 });
  const [output, setOutput] = useState({ actual_qty: 0, actual_bags: 0, rejected_qty: 0, rejected_bags: 0, wastage_qty: 0, wastage_bags: 0, actual_hours: '' as string, average_throughput: '' as string });
  const [saving, setSaving] = useState(false);
  const [plans, setPlans] = useState<ProductionPlan[]>([]);
  const [workflowError, setWorkflowError] = useState<string | null>(null);
  const [bomPreview, setBomPreview] = useState<any[]>([]);
  const [selectedFormulation, setSelectedFormulation] = useState<Formulation | null>(null);
  const [bomPackaging, setBomPackaging] = useState<any[]>([]);
  const [availablePackagingOptions, setAvailablePackagingOptions] = useState<{ code: string; name: string; packagingSkuId?: string | null }[]>([]);
  const [selectedPackagingCode, setSelectedPackagingCode] = useState<string>('');
  const [showPkgModal, setShowPkgModal] = useState(false);
  const [minimizedModal, setMinimizedModal] = useState<'create' | 'detail' | null>(null);
  const [pkgBomItems, setPkgBomItems] = useState<any[]>([]);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState>({
    open: false,
    title: '',
    message: '',
    confirmLabel: 'Confirm',
    destructive: false,
    onConfirm: null,
  });
  const [confirmingAction, setConfirmingAction] = useState(false);
  const [replacingMaterial, setReplacingMaterial] = useState<any | null>(null);
  const [replacementCatalog, setReplacementCatalog] = useState<any[]>([]);
  const [loadingReplacementCatalog, setLoadingReplacementCatalog] = useState(false);
  const [replacementMaterialId, setReplacementMaterialId] = useState('');
  const [alsoUpdateBomOnReplace, setAlsoUpdateBomOnReplace] = useState(true);
  const [replacingSaving, setReplacingSaving] = useState(false);
  const [sageIssueStatus, setSageIssueStatus] = useState<SageIssueStatus | null>(null);
  const [retryingSageIssue, setRetryingSageIssue] = useState(false);
  const [sageCompletionStatus, setSageCompletionStatus] = useState<SageIssueStatus | null>(null);
  const [sageIssueStatuses, setSageIssueStatuses] = useState<SageIssueStatusByOrder>({});
  const [finishedGoodsTransferStatuses, setFinishedGoodsTransferStatuses] = useState<FinishedGoodsTransferStatusByOrder>({});
  const notifiedSageIssueRef = useRef<Record<string, string>>({});
  const notifiedSageCompletionRef = useRef<Record<string, string>>({});
  const notifiedFinishedGoodsTransferRef = useRef<Record<string, string>>({});
  const SAGE_STOCK_MAX_AGE_MINUTES = 120;

  const showSageNotification = useCallback((
    kind: 'processing' | 'success' | 'error',
    title: string,
    detail: string,
  ) => {
    const presentation = {
      processing: {
        icon: <RefreshCw className="h-5 w-5 animate-spin text-blue-600" />,
        iconClass: 'bg-blue-50 border-blue-100',
        labelClass: 'text-blue-700 bg-blue-50 border-blue-100',
        label: 'Sage processing',
        duration: 6000,
      },
      success: {
        icon: <CheckCircle2 className="h-5 w-5 text-emerald-600" />,
        iconClass: 'bg-emerald-50 border-emerald-100',
        labelClass: 'text-emerald-700 bg-emerald-50 border-emerald-100',
        label: 'Sage confirmed',
        duration: 5000,
      },
      error: {
        icon: <AlertTriangle className="h-5 w-5 text-red-600" />,
        iconClass: 'bg-red-50 border-red-100',
        labelClass: 'text-red-700 bg-red-50 border-red-100',
        label: 'Sage attention',
        duration: 9000,
      },
    }[kind];

    toast.custom((notification) => (
      <div className={`w-[360px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl transition-all duration-200 ${notification.visible ? 'translate-y-0 opacity-100' : '-translate-y-2 opacity-0'}`}>
        <div className="flex items-start gap-3 p-3.5">
          <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${presentation.iconClass}`}>
            {presentation.icon}
          </div>
          <div className="min-w-0 flex-1">
            <div className="mb-1 flex items-center gap-2">
              <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${presentation.labelClass}`}>{presentation.label}</span>
            </div>
            <p className="text-sm font-bold text-slate-900">{title}</p>
            <p className="mt-0.5 text-xs leading-5 text-slate-600">{detail}</p>
          </div>
          <button
            type="button"
            onClick={() => toast.dismiss(notification.id)}
            className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
            title="Dismiss notification"
            aria-label="Dismiss notification"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className={`h-1 ${kind === 'success' ? 'bg-emerald-500' : kind === 'error' ? 'bg-red-500' : 'bg-blue-500'}`} />
      </div>
    ), { duration: presentation.duration });
  }, []);

  const notifyFinishedGoodsTransferResult = useCallback((transfer: FinishedGoodsTransferStatus) => {
    const key = `${transfer.status}:${transfer.updated_at || ''}`;
    if (notifiedFinishedGoodsTransferRef.current[transfer.id] === key) return;
    notifiedFinishedGoodsTransferRef.current[transfer.id] = key;

    if (transfer.status === 'posted') {
      showSageNotification('success', 'Dispatch transfer posted', `${transfer.transfer_number} has moved from Production to DEB in Sage.`);
    } else if (transfer.status === 'failed') {
      showSageNotification('error', 'Dispatch transfer needs attention', transfer.sage_response?.message || `${transfer.transfer_number} was not posted to Sage. Review the transfer before retrying.`);
    }

    if (typeof window !== 'undefined' && ['posted', 'failed'].includes(transfer.status)) {
      const watchKey = 'sage-finished-goods-transfer-watch';
      if (window.sessionStorage.getItem(watchKey) === transfer.id) window.sessionStorage.removeItem(watchKey);
    }
  }, [showSageNotification]);

  const openConfirmDialog = (config: Omit<ConfirmDialogState, 'open'>) => {
    setConfirmDialog({
      open: true,
      ...config,
    });
  };

  const closeConfirmDialog = () => {
    if (confirmingAction) return;
    setConfirmDialog((prev) => ({ ...prev, open: false, onConfirm: null }));
  };

  const openFinishedGoodsTransfer = () => {
    if (!selected || selected.status !== 'completed') return;
    const existing = finishedGoodsTransferStatuses[selected.id];
    if (existing?.status === 'pending_finance' || existing?.status === 'failed') {
      setFinishedGoodsTransferQty(String(existing.verified_quantity || existing.quantity));
      setFinishedGoodsVerifiedBags(String(existing.verified_bags || bagsFromKg(existing.quantity, selected.unit_size)));
      setFinishedGoodsTransferNotes(existing.notes || '');
      setProductionTransferVerified(true);
      setFinanceTransferVerified(false);
      setFinanceTransferReview(existing);
      setWorkflowError(null);
      setShowFinishedGoodsTransfer(true);
      return;
    }
    setFinishedGoodsTransferQty(String(selected.actual_qty || 0));
    setFinishedGoodsVerifiedBags(String(selected.actual_bags || bagsFromKg(selected.actual_qty || 0, selected.unit_size)));
    setFinishedGoodsTransferNotes('');
    setProductionTransferVerified(false);
    setFinanceTransferVerified(false);
    setFinanceTransferReview(null);
    setWorkflowError(null);
    setShowFinishedGoodsTransfer(true);
  };

  const finalizeProductionHandover = async () => {
    if (!selected) return;
    const quantity = Number(finishedGoodsTransferQty);
    if (!selected.formulation_id) {
      setWorkflowError('This batch has no finished-good formulation to transfer.');
      return;
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      setWorkflowError('Enter a finished-goods transfer quantity greater than zero.');
      return;
    }
    const verifiedBags = Number(finishedGoodsVerifiedBags);
    const expectedBags = bagsFromKg(quantity, selected.unit_size);
    if (quantity > Number(selected.actual_qty || 0) + 0.001) {
      setWorkflowError('The physical quantity cannot exceed the completed batch output.');
      return;
    }
    if (!Number.isFinite(verifiedBags) || verifiedBags <= 0 || Math.abs(verifiedBags - expectedBags) > 0.001) {
      setWorkflowError(`Physical bag count must match the transfer quantity (${expectedBags.toLocaleString()} bags).`);
      return;
    }
    if (!productionTransferVerified) {
      setWorkflowError('Production must confirm the physical finished-goods count before Finance review.');
      return;
    }
    setFinishedGoodsTransferSaving(true);
    try {
      const transferNumber = await generateBatchNumber('FGT');
      const { data: insertedTransfer, error } = await supabase.from('finished_goods_transfers').insert({
        transfer_number: transferNumber,
        production_order_id: selected.id,
        formulation_id: selected.formulation_id,
        quantity,
        unit: selected.unit || 'kg',
        transfer_date: format(new Date(), 'yyyy-MM-dd'),
        notes: finishedGoodsTransferNotes.trim() || null,
        initiated_by: profile?.id || null,
        verified_quantity: quantity,
        verified_bags: verifiedBags,
        production_verified_by: profile?.id || null,
        production_verified_at: new Date().toISOString(),
        status: 'pending_finance',
      }).select('*').single();
      if (error) throw error;
      if (insertedTransfer) {
        setFinishedGoodsTransferStatuses((current) => ({
          ...current,
          [insertedTransfer.production_order_id]: insertedTransfer,
        }));
      }
      toast.success(`Production handover ${transferNumber} recorded. Finance review is required before Sage posting.`);
      setShowFinishedGoodsTransfer(false);
    } catch (error: any) {
      console.error('Error creating finished-goods transfer:', error);
      setWorkflowError(error?.message || 'Could not queue the finished-goods transfer.');
    } finally {
      setFinishedGoodsTransferSaving(false);
    }
  };

  const approveFinishedGoodsTransfer = async () => {
    if (!financeTransferReview) return;
    if (!financeTransferVerified) {
      setWorkflowError('Finance must confirm the reconciled production handover before Sage posting.');
      return;
    }
    setFinishedGoodsTransferSaving(true);
    try {
      const retryingFailedTransfer = financeTransferReview.status === 'failed';
      const { data: updatedTransfer, error } = await supabase
        .from('finished_goods_transfers')
        .update({
          finance_verified_by: profile?.id || null,
          finance_verified_at: new Date().toISOString(),
          status: 'pending',
          sage_response: {},
          updated_at: new Date().toISOString(),
        })
        .eq('id', financeTransferReview.id)
        .in('status', ['pending_finance', 'failed'])
        .select('*')
        .single();
      if (error) throw error;
      if (updatedTransfer) {
        setFinishedGoodsTransferStatuses((current) => ({
          ...current,
          [updatedTransfer.production_order_id]: updatedTransfer,
        }));
      }
      if (typeof window !== 'undefined') {
        window.sessionStorage.setItem('sage-finished-goods-transfer-watch', financeTransferReview.id);
      }
      showSageNotification('processing', retryingFailedTransfer ? 'Retrying dispatch transfer' : 'Dispatch transfer queued', `${financeTransferReview.transfer_number} is queued for Sage PD to DEB posting. MES will confirm the result when the bridge finishes.`);
      toast.success(retryingFailedTransfer
        ? `${financeTransferReview.transfer_number} has been re-queued for Sage posting.`
        : `Finance approved ${financeTransferReview.transfer_number}. Sage transfer is queued.`);
      setShowFinishedGoodsTransfer(false);
    } catch (error: any) {
      console.error('Error approving finished-goods transfer:', error);
      setWorkflowError(error?.message || 'Could not approve the finished-goods transfer.');
    } finally {
      setFinishedGoodsTransferSaving(false);
    }
  };

  const handleConfirmDialog = async () => {
    if (!confirmDialog.onConfirm) return;
    setConfirmingAction(true);
    try {
      await confirmDialog.onConfirm();
      setConfirmDialog((prev) => ({ ...prev, open: false, onConfirm: null }));
    } catch (error: any) {
      setWorkflowError(error?.message || 'Action failed. Please try again.');
    } finally {
      setConfirmingAction(false);
    }
  };

  // Delete production order with status and admin protection
  const deleteOrder = async (order: ProductionOrder) => {
    // Check if user is admin
    if (profile?.role !== 'admin') {
      setWorkflowError('Access denied — only administrators can delete production orders.');
      return;
    }

    if (order.status !== 'pending') {
      setWorkflowError('Cannot delete — this order has been processed. Only pending orders can be deleted.');
      return;
    }

    openConfirmDialog({
      title: 'Delete Production Order',
      message: `Delete production order ${order.batch_number}? This action cannot be undone.`,
      confirmLabel: 'Delete Order',
      destructive: true,
      onConfirm: async () => {
        setSaving(true);
        try {
          const { error } = await supabase.from('production_orders').delete().eq('id', order.id);
          if (error) throw error;
          setShowDetail(false);
          fetchOrders();
        } catch (error: any) {
          console.error('Error deleting order:', error);
          setWorkflowError(`Failed to delete order: ${error.message}`);
          setSaving(false);
        }
      },
    });
  };

  const getOrderFormulationName = (order: ProductionOrder | null): string => {
    if (!order) return '';
    if (order.formulations?.name) return order.formulations.name;
    if (order.formulation_id) {
      const found = formulations.find((f) => f.id === order.formulation_id);
      if (found?.name) return found.name;
    }
    if ((order as any).product_name) return (order as any).product_name;
    if ((order as any).description) return (order as any).description;
    if (order.notes && !order.notes.trim().startsWith('{')) return order.notes.trim();
    return '';
  };

  const fetchOrders = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    let q = supabase.from('production_orders').select('*, creator:profiles!created_by(full_name, email), operator:profiles!operator_id(full_name, email), formulations(name, code, batch_size, nominal_speed), machines(name, code)').order('created_at', { ascending: false });
    const { data, error } = await q;
    if (error) {
      console.error('Error fetching orders:', error);
      setOrders([]);
    } else {
      setOrders((data as ProductionOrder[]) || []);
    }
    if (!silent) setLoading(false);
  }, []);

  useEffect(() => { fetchOrders(); }, [fetchOrders]);

  // Reconcile the list even when a browser misses a Supabase Realtime event.
  useEffect(() => {
    const interval = window.setInterval(() => { void fetchOrders(true); }, 60000);
    return () => window.clearInterval(interval);
  }, [fetchOrders]);

  const loadSageIssueStatuses = useCallback(async (orderIds: string[]) => {
    if (!orderIds.length) {
      setSageIssueStatuses({});
      return;
    }

    const { data, error } = await supabase
      .from('sync_log')
      .select('id, reference_id, status, message, sage_response, error_details, updated_at')
      .eq('event_type', 'materials_issued')
      .eq('reference_type', 'production_orders')
      .in('reference_id', orderIds)
      .order('updated_at', { ascending: false });

    if (error) {
      console.error('Error loading Sage issue statuses:', error);
      return;
    }

    const nextStatuses: SageIssueStatusByOrder = {};
    for (const row of data || []) {
      const orderId = (row as any).reference_id;
      if (orderId && !nextStatuses[orderId]) nextStatuses[orderId] = row as SageIssueStatus;
    }
    setSageIssueStatuses(nextStatuses);
  }, []);

  const loadFinishedGoodsTransferStatuses = useCallback(async (orderIds: string[]) => {
    if (!orderIds.length) {
      setFinishedGoodsTransferStatuses({});
      return;
    }
    const { data, error } = await supabase
      .from('finished_goods_transfers')
      .select('id, transfer_number, production_order_id, quantity, verified_quantity, verified_bags, notes, status, sage_response, updated_at')
      .in('production_order_id', orderIds)
      .order('updated_at', { ascending: false });
    if (error) {
      console.error('Error loading finished-goods transfer statuses:', error);
      return;
    }
    const nextStatuses: FinishedGoodsTransferStatusByOrder = {};
    for (const row of data || []) {
      const orderId = (row as any).production_order_id;
      if (orderId && !nextStatuses[orderId]) nextStatuses[orderId] = row as FinishedGoodsTransferStatus;
    }
    setFinishedGoodsTransferStatuses(nextStatuses);
    if (typeof window !== 'undefined') {
      const watchedId = window.sessionStorage.getItem('sage-finished-goods-transfer-watch');
      const watchedTransfer = Object.values(nextStatuses).find((transfer) => transfer.id === watchedId);
      if (watchedTransfer && ['posted', 'failed'].includes(watchedTransfer.status)) notifyFinishedGoodsTransferResult(watchedTransfer);
    }
  }, [notifyFinishedGoodsTransferResult]);

  // Fast 5s polling whenever any order is actively posting/queued in Sage; gentle 30s when idle.
  const hasActiveSageSync = Object.values(sageIssueStatuses).some((s) =>
    ['pending', 'processing', 'retry'].includes(String(s?.status || '').toLowerCase())
  );
  const orderIdsKey = orders.map((order) => order.id).filter(Boolean).join(',');

  useEffect(() => {
    const orderIds = orderIdsKey ? orderIdsKey.split(',') : [];
    loadSageIssueStatuses(orderIds);
    loadFinishedGoodsTransferStatuses(orderIds);
    const pollMs = hasActiveSageSync ? 5000 : 30000;
    const interval = window.setInterval(() => {
      loadSageIssueStatuses(orderIds);
      loadFinishedGoodsTransferStatuses(orderIds);
      if (hasActiveSageSync) void fetchOrders(true);
    }, pollMs);
    return () => window.clearInterval(interval);
  }, [orderIdsKey, hasActiveSageSync, fetchOrders, loadSageIssueStatuses, loadFinishedGoodsTransferStatuses]);

  const loadSageIssueStatus = useCallback(async (orderId: string, notify = false) => {
    const { data, error } = await supabase
      .from('sync_log')
      .select('id, status, message, sage_response, error_details, updated_at')
      .eq('event_type', 'materials_issued')
      .eq('reference_type', 'production_orders')
      .eq('reference_id', orderId)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      console.error('Error loading Sage material issue status:', error);
      return;
    }

    setSageIssueStatus((data as SageIssueStatus | null) || null);
    if (!notify || !data) return;

    const notificationKey = `${data.status}:${data.updated_at || ''}`;
    if (notifiedSageIssueRef.current[orderId] === notificationKey) return;
    notifiedSageIssueRef.current[orderId] = notificationKey;

    if (data.status === 'success') {
      const reference = data.sage_response?.materialIssue?.reference || 'Sage';
      showSageNotification('success', 'Material issue posted', `${reference} is confirmed in Sage and production can start.`);
    } else if (data.status === 'failed') {
      showSageNotification('error', 'Material issue needs attention', data.message || 'Open the production order to review the Sage response.');
    } else if (data.status === 'pending' || data.status === 'processing') {
      showSageNotification('processing', data.status === 'pending' ? 'Material issue queued' : 'Posting material issue', data.message || 'Sage is processing this production order.');
    }
  }, [showSageNotification]);

  useEffect(() => {
    if (!selected?.id) {
      setSageIssueStatus(null);
      return;
    }

    loadSageIssueStatus(selected.id);
    const activePollMs = ['pending', 'processing', 'retry'].includes(String(sageIssueStatus?.status || '').toLowerCase()) ? 5000 : 30000;
    const interval = window.setInterval(() => loadSageIssueStatus(selected.id, true), activePollMs);
    return () => window.clearInterval(interval);
  }, [selected?.id, loadSageIssueStatus]);

  const retrySageMaterialIssue = useCallback(async () => {
    if (!selected?.id || !sageIssueStatus?.id || sageIssueStatus.status !== 'failed') return;

    setRetryingSageIssue(true);
    setWorkflowError(null);
    try {
      const { error } = await supabase.rpc('request_sync_retry', { p_log_id: sageIssueStatus.id });
      if (error) throw error;

      showSageNotification(
        'processing',
        'Material issue retry queued',
        'The existing failed Sage event was requeued. MES materials will not be issued again.'
      );
      await loadSageIssueStatus(selected.id, true);
    } catch (error: any) {
      setWorkflowError(`Could not retry Sage material issue: ${error?.message || 'Unknown error'}`);
    } finally {
      setRetryingSageIssue(false);
    }
  }, [selected?.id, sageIssueStatus, showSageNotification, loadSageIssueStatus]);

  const loadSageCompletionStatus = useCallback(async (orderId: string) => {
    const { data, error } = await supabase
      .from('sync_log')
      .select('status, message, sage_response, error_details, updated_at')
      .eq('event_type', 'production_completed')
      .eq('reference_type', 'production_orders')
      .eq('reference_id', orderId)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      console.error('Error loading Sage completion status:', error);
      return;
    }
    setSageCompletionStatus((data as SageIssueStatus | null) || null);
  }, []);

  useEffect(() => {
    if (!selected?.id) {
      setSageCompletionStatus(null);
      return;
    }
    loadSageCompletionStatus(selected.id);
    const interval = window.setInterval(() => loadSageCompletionStatus(selected.id), 30000);
    return () => window.clearInterval(interval);
  }, [selected?.id, loadSageCompletionStatus]);

  // Keep an open batch reconciled through the final Sage-to-MES handoff even if
  // Realtime is temporarily unavailable in the user's browser.
  useEffect(() => {
    const isFinalizing = selected?.status !== 'completed'
      && ['pending', 'processing', 'success'].includes(sageCompletionStatus?.status || '');
    if (!selected?.id || !isFinalizing) return;

    const refreshCompletion = async () => {
      const { data, error } = await supabase
        .from('production_orders')
        .select('*')
        .eq('id', selected.id)
        .maybeSingle();
      if (!error && data) {
        const updatedOrder = data as ProductionOrder;
        setSelected((current) => current?.id === updatedOrder.id ? { ...current, ...updatedOrder } : current);
        setOrders((current) => current.map((order) => order.id === updatedOrder.id ? { ...order, ...updatedOrder } : order));
      }
      loadSageCompletionStatus(selected.id);
    };

    void refreshCompletion();
    const interval = window.setInterval(refreshCompletion, 30000);
    return () => window.clearInterval(interval);
  }, [selected?.id, selected?.status, sageCompletionStatus?.status, loadSageCompletionStatus]);

  // Keep the production queue current when another MES user, the bridge, or a
  // database workflow changes an order. This removes the need to refresh the
  // browser repeatedly while a batch is being processed.
  useEffect(() => {
    const channel = supabase
      .channel('production-orders-live-updates')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'production_orders' }, (payload) => {
        const updatedOrder = payload.new as ProductionOrder;
        if (updatedOrder?.id) {
          setSelected((current) => current?.id === updatedOrder.id ? { ...current, ...updatedOrder } : current);
        }
        void fetchOrders(true);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'production_order_materials' }, () => {
        void fetchOrders(true);
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'finished_goods_transfers' }, (payload) => {
        const transfer = payload.new as FinishedGoodsTransferStatus;
        if (!transfer?.production_order_id) return;
        setFinishedGoodsTransferStatuses((current) => ({ ...current, [transfer.production_order_id]: transfer }));
        notifyFinishedGoodsTransferResult(transfer);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sync_log' }, (payload) => {
        const event = payload.new as any;
        if (event?.reference_type !== 'production_orders') return;

        if (event?.event_type === 'production_completed') {
          const status = {
            status: event.status,
            message: event.message,
            sage_response: event.sage_response,
            error_details: event.error_details,
            updated_at: event.updated_at,
          };
          setSageCompletionStatus((current) => selected?.id === event.reference_id ? status : current);

          const notificationKey = `${event.status}:${event.updated_at || ''}`;
          if (notifiedSageCompletionRef.current[event.reference_id] === notificationKey) return;
          notifiedSageCompletionRef.current[event.reference_id] = notificationKey;

          if (event.status === 'success') {
            showSageNotification('success', 'Finished goods posted', 'Sage confirmed the finished-goods receipt. MES is finalizing the batch now.');
          } else if (event.status === 'failed') {
            showSageNotification('error', 'Finished-goods receipt needs attention', event.message || 'Open the batch to review the Sage response.');
          }
          return;
        }

        if (event.event_type !== 'materials_issued') return;

        setSageIssueStatuses((current) => ({
          ...current,
          [event.reference_id]: {
            status: event.status,
            message: event.message,
            sage_response: event.sage_response,
            error_details: event.error_details,
            updated_at: event.updated_at,
          },
        }));

        const notificationKey = `${event.status}:${event.updated_at || ''}`;
        if (notifiedSageIssueRef.current[event.reference_id] === notificationKey) return;
        notifiedSageIssueRef.current[event.reference_id] = notificationKey;

        if (event.status === 'success') {
          const reference = event.sage_response?.materialIssue?.reference || 'the production order';
          showSageNotification('success', 'Material issue posted', `${reference} is confirmed in Sage and production can start.`);
        } else if (event.status === 'failed') {
          showSageNotification('error', 'Material issue needs attention', event.message || 'Open the production order to review the Sage response.');
        } else if (event.status === 'processing') {
          showSageNotification('processing', 'Posting material issue', event.message || 'Sage is processing this production order.');
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchOrders, selected?.id, showSageNotification, notifyFinishedGoodsTransferResult]);

  const renderSageIssueStatus = (order: ProductionOrder, compact = false) => {
    const status = sageIssueStatuses[order.id];
    const className = compact ? 'text-[11px]' : 'text-xs';
    if (!status) {
      if (['materials_issued', 'in_progress', 'completed'].includes(order.status)) {
        return <span className={`${className} font-semibold text-slate-500`}>Awaiting status</span>;
      }
      return <span className={`${className} text-slate-400`}>Not issued</span>;
    }
    if (status.status === 'success') {
      const reference = status.sage_response?.materialIssue?.reference;
      return <span className={`${className} inline-flex items-center gap-1 font-semibold text-emerald-700`} title={reference ? `Posted to Sage as ${reference} (MFDR)` : 'Posted to Sage'}><CheckCircle2 className="w-3.5 h-3.5" />Posted{reference ? ` ${reference}` : ''}</span>;
    }
    if (status.status === 'failed') {
      return <span className={`${className} inline-flex items-center gap-1 font-semibold text-red-700`} title={status.error_details?.message || status.message || 'Sage material issue failed'}><AlertCircle className="w-3.5 h-3.5" />Failed</span>;
    }
    if (status.status === 'processing') {
      return <span className={`${className} inline-flex items-center gap-1 font-semibold text-amber-700`}><RefreshCw className="w-3.5 h-3.5 animate-spin" />Posting</span>;
    }
    return <span className={`${className} inline-flex items-center gap-1 font-semibold text-amber-700`}><Clock className="w-3.5 h-3.5" />Queued</span>;
  };

  const renderOrderStage = (order: ProductionOrder, compact = false) => {
    const transfer = finishedGoodsTransferStatuses[order.id];
    const className = compact ? 'text-[11px]' : 'text-xs';
    if (order.status === 'completed' && transfer?.status === 'posted') {
      return <span className={`${className} inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700`}><CheckCircle2 className="h-3.5 w-3.5" />Transferred to Dispatch</span>;
    }
    if (order.status === 'completed' && transfer?.status === 'pending_finance') {
      return <span className={`${className} inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 font-semibold text-amber-700`}><Clock className="h-3.5 w-3.5" />Finance Review Required</span>;
    }
    if (order.status === 'completed' && transfer?.status === 'pending') {
      return <span className={`${className} inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 font-semibold text-blue-700`}><Clock className="h-3.5 w-3.5" />Dispatch Transfer Queued</span>;
    }
    if (order.status === 'completed' && transfer?.status === 'failed') {
      const errorMessage = transfer.sage_response?.message || 'Sage did not post the PD to DEB transfer.';
      return <span className={`${className} inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 px-2.5 py-1 font-semibold text-red-700`} title={errorMessage}><AlertTriangle className="h-3.5 w-3.5" />Dispatch Transfer Failed</span>;
    }
    if (order.status === 'completed') {
      return <span className={`${className} inline-flex rounded-full border border-teal-200 bg-teal-50 px-2.5 py-1 font-semibold text-teal-700`}>Completed - In Production</span>;
    }
    return <StatusBadge status={order.status} />;
  };

  const renderRegisterStage = (order: ProductionOrder) => {
    const transfer = finishedGoodsTransferStatuses[order.id];
    const base = 'inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap';
    if (order.status === 'completed') {
      if (transfer?.status === 'posted') {
        return <span className={`${base} border-emerald-200/90 bg-emerald-50/70 text-emerald-800`}>Transferred · DEB</span>;
      }
      if (transfer?.status === 'pending_finance') {
        return <span className={`${base} border-amber-200/90 bg-amber-50/70 text-amber-800`}>Handover Review</span>;
      }
      if (transfer?.status === 'pending') {
        return <span className={`${base} border-sky-200/90 bg-sky-50/70 text-sky-800`}>Transfer Queued</span>;
      }
      if (transfer?.status === 'failed') {
        const errorMessage = transfer.sage_response?.message || 'Sage did not post the PD to DEB transfer.';
        return <span className={`${base} border-rose-200/90 bg-rose-50/80 text-rose-800`} title={errorMessage}>Transfer Failed</span>;
      }
      return <span className={`${base} border-teal-200/90 bg-teal-50/75 text-teal-800`}>Completed · PD</span>;
    }
    if (order.status === 'pending') {
      return <span className={`${base} border-amber-200/90 bg-amber-50/75 text-amber-800`}>Pending</span>;
    }
    if (order.status === 'pending_finance') {
      return <span className={`${base} border-violet-200/90 bg-violet-50/75 text-violet-800`}>Finance Review</span>;
    }
    if (order.status === 'materials_issued') {
      return <span className={`${base} border-sky-200/90 bg-sky-50/75 text-sky-800`}>Materials Issued</span>;
    }
    if (order.status === 'in_progress') {
      return <span className={`${base} border-teal-200/90 bg-teal-50/75 text-teal-800`}>In Progress</span>;
    }
    return <StatusBadge status={order.status} />;
  };

  const renderRegisterSageSync = (order: ProductionOrder) => {
    const status = sageIssueStatuses[order.id];
    const mfpStatus = order.sage_mfp_posting_status;
    if (status?.status === 'failed' || mfpStatus === 'warning') {
      const reason = status?.error_details?.message || status?.message || 'Sage posting requires attention';
      return (
        <span className="inline-flex items-center gap-1.5 rounded-md border border-rose-200/90 bg-rose-50/80 px-2 py-0.5 text-xs font-semibold text-rose-700" title={reason}>
          <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
          Failed
        </span>
      );
    }
    if (status?.status === 'processing') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700">
          <RefreshCw className="h-3 w-3 animate-spin text-amber-600" />
          Posting
        </span>
      );
    }
    if (status?.status === 'pending') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700">
          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
          Pending
        </span>
      );
    }
    if (status?.status === 'success' || mfpStatus === 'posted') {
      const reference = status?.sage_response?.materialIssue?.reference;
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700" title={reference ? `Posted to Sage (${reference})` : 'Posted to Sage'}>
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          Posted
        </span>
      );
    }
    if (['materials_issued', 'in_progress', 'completed'].includes(order.status)) {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700">
          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
          Pending
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
        <span className="h-1.5 w-1.5 rounded-full bg-slate-300" />
        Not issued
      </span>
    );
  };

  const selectedSageIssue = selected ? (sageIssueStatus || sageIssueStatuses[selected.id]) : null;
  const canStartProduction = selectedSageIssue?.status === 'success';
  useEffect(() => {
    Promise.all([
      supabase.from('formulations').select('*').eq('status', 'active'),
      supabase.from('machines').select('*').eq('is_active', true),
      supabase.from('profiles').select('*'),
      supabase.from('production_plans').select('*').order('created_at', { ascending: false }),
    ]).then(([f, m, p, pl]) => {
      setFormulations((f.data as Formulation[]) || []);
      setProductionLines((m.data as ProductionLine[]) || []);
      setProfiles((p.data as Profile[]) || []);
      setPlans((pl.data as ProductionPlan[]) || []);
    });
  }, []);

  const openCreate = async () => { 
    const [batchNumber, skuRes, paRmRes] = await Promise.all([
      peekProductionBatchNumber(),
      supabase.from('packaging_skus').select('id, sku_code, sage_stock_code, description').eq('is_active', true).order('sku_code'),
      supabase
        .from('raw_materials')
        .select('code, sage_code, name, category')
        .eq('is_active', true)
        .or('category.eq.packaging,code.ilike.PA%,code.ilike.PLD%,code.ilike.PGC%,code.ilike.PIP%,code.ilike.GEP%,name.ilike.%packaging%,name.ilike.%packadging%')
        .order('code'),
    ]);
    const optionMap = new Map<string, { code: string; name: string; packagingSkuId?: string | null }>();
    for (const s of skuRes.data || []) {
      const code = String((s as any).sage_stock_code || (s as any).sku_code || '').trim().toUpperCase();
      if (!code) continue;
      optionMap.set(code, { code, name: (s as any).description || code, packagingSkuId: (s as any).id });
    }
    for (const r of paRmRes.data || []) {
      const code = String((r as any).sage_code || (r as any).code || '').trim().toUpperCase();
      if (!code || code === 'PARA500' || optionMap.has(code)) continue;
      optionMap.set(code, { code, name: (r as any).name || code, packagingSkuId: null });
    }
    setAvailablePackagingOptions(Array.from(optionMap.values()).sort((a, b) => a.code.localeCompare(b.code)));
    setSelectedPackagingCode('');
    const todayIso = new Date().toLocaleDateString('en-CA');
    setForm({ ...emptyForm, batch_number: batchNumber, planned_start: todayIso }); 
    setMaterials([]); 
    setWorkflowError(null);
    setMinimizedModal(null);
    setShowCreate(true); 
  };
  const inputCls = 'w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 transition-colors';
  const labelCls = 'block text-xs font-semibold text-slate-600 uppercase tracking-wide mb-1.5';

  // Load BOM ingredients when formulation changes (Issue 1)
  const onFormulationChange = async (fid: string) => {
    setForm((f) => ({ ...f, formulation_id: fid }));
    setSelectedPackagingCode('');
    if (!fid) { 
      setMaterials([]);
      setBomPreview([]);
      setBomPackaging([]);
      setSelectedFormulation(null);
      return; 
    }
    const sel = formulations.find((f) => f.id === fid);
    if (!sel) return;
    
    setSelectedFormulation(sel);

    // Auto-set unit size from SKU code (e.g. RRS25 -> 25, BFP50 -> 50), unit_size_variants, or formulation name
    const variants = sel.unit_size_variants;
    const skuInferredKg = inferExpectedPackSizeKg((sel as any).sage_code || sel.code, sel.name);
    let inferredSize: string | null = skuInferredKg ? String(skuInferredKg) : null;
    if (!inferredSize && variants && variants.length > 0) {
      const parsed = parseInt(variants[0].size);
      if (!isNaN(parsed)) inferredSize = String(parsed);
    }
    if (!inferredSize) {
      const m = sel.name.match(/(\d+)\s*kg/i);
      if (m) inferredSize = m[1];
    }
    setForm(f => ({
      ...f,
      sage_mfp_description: sel.name || f.sage_mfp_description,
      ...(inferredSize ? { unit_size: inferredSize, planned_qty: kgFromBags(f.planned_bags, inferredSize), unit: 'kg' } : {}),
    }));

    // Check if BOM exists for this formulation
    const [bomResult, packagingResult] = await Promise.all([
      supabase
        .from('formulation_ingredients')
        .select('*, raw_materials(name, code, category, unit, cost_per_unit, cost_per_unit_usd, current_stock)')
        .eq('formulation_id', fid)
        .eq('is_active', true),
      supabase
        .from('production_bom_packaging')
        .select('*')
        .eq('formulation_id', fid),
    ]);
    const { data: bomData, error: bomError } = bomResult;
    setBomPackaging(packagingResult.data || []);
    
    if (bomError || !bomData || bomData.length === 0) {
      setWorkflowError(`No BOM ingredients found for ${sel.name}. Please set up the BOM first.`);
      setMaterials([]);
      setBomPreview([]);
      return;
    }

    const materialIds = [...new Set(bomData.map((line: any) => line.raw_material_id).filter(Boolean))];
    const { data: registeredCosts, error: costRegisterError } = materialIds.length
      ? await supabase
        .from('rm_cost_register')
        .select('raw_material_id, cost_per_tonne_usd, effective_date, created_at')
        .in('raw_material_id', materialIds)
        .order('effective_date', { ascending: false })
        .order('created_at', { ascending: false })
      : { data: [], error: null };
    if (costRegisterError) console.warn('Could not load registered RM costs; using material costs where available.', costRegisterError);
    const latestCostByMaterial = new Map<string, number>();
    (registeredCosts || []).forEach((entry: any) => {
      if (!latestCostByMaterial.has(entry.raw_material_id)) {
        latestCostByMaterial.set(entry.raw_material_id, Number(entry.cost_per_tonne_usd) || 0);
      }
    });
    const getLineCost = (line: any) => resolveProductionUnitCost({
      lineUnit: line.unit,
      material: line.raw_materials,
      costPerTonneUsd: latestCostByMaterial.get(line.raw_material_id),
      counted: isCountedBomLine(line),
    });
    
    setWorkflowError(null);
    const scale = form.planned_qty > 0 ? form.planned_qty / sel.batch_size : 1;
    const materials = bomData.map((ing: any) => ({
      id: ing.id, 
      raw_material_id: ing.raw_material_id,
      planned_qty: Math.round(ing.quantity * scale * 100) / 100, 
      actual_qty: 0, 
      wastage_qty: 0,
      unit: (isCountedBomLine(ing) || isPackagingMaterialItem(ing.raw_materials)) ? 'units' : (ing.unit || 'kg'), 
      unit_cost: getLineCost(ing),
      total_cost: Math.round(ing.quantity * scale * getLineCost(ing) * 100) / 100,
      issued: false, 
      raw_materials: ing.raw_materials,
    }));
    setMaterials(materials);
    
    // Formula quantities are stored against the approved formula batch size.
    // Never assume a fixed 50kg recipe: a 1,000kg formula must remain a 1,000kg recipe.
    const preview = bomData.map((ing: any, idx: number) => ({
      index: idx + 1,
      code: ing.raw_materials?.code || '-',
      name: ing.raw_materials?.name || '-',
      isPackaging: isCountedBomLine(ing) || isPackagingMaterialItem(ing.raw_materials),
      unit: (isCountedBomLine(ing) || isPackagingMaterialItem(ing.raw_materials)) ? 'units' : (ing.unit || 'kg'),
      bomPercent: isCountedBomLine(ing) ? 0 : Math.round((ing.quantity / sel.batch_size) * 10000) / 100,
      quantity: ing.quantity,
      unitCost: getLineCost(ing),
    }));
    setBomPreview(preview);
  };

  const getCreatePackMismatchErrors = () => {
    if (!selectedFormulation) return [] as string[];
    const selectedPkgOpt = selectedPackagingCode
      ? availablePackagingOptions.find((opt) => opt.code === selectedPackagingCode)
      : null;
    const pkgItems = bomPackaging.length > 0
      ? bomPackaging.map((p: any) => ({ code: p.item_code, description: p.description }))
      : selectedPkgOpt
        ? [{ code: selectedPkgOpt.code, description: selectedPkgOpt.name }]
        : [];
    return validateOrderPackIntegrity({
      productCode: (selectedFormulation as any).sage_code || selectedFormulation.code,
      productName: selectedFormulation.name,
      unitSizeKg: form.unit_size,
      plannedQtyKg: Number(form.planned_qty || 0),
      bagCount: Number(form.planned_bags || bagsFromKg(Number(form.planned_qty || 0), form.unit_size)),
      packagingItems: pkgItems,
    });
  };

  const getSelectedOrderPackMismatchErrors = () => {
    if (!selected) return [] as string[];
    const f = (selected as any).formulation || (selected as any).formulations;
    const qtyKg = Number(output.actual_qty || selected.actual_qty || selected.planned_qty || 0);
    const bags = Number(output.actual_bags || selected.actual_bags || selected.planned_bags || bagsFromKg(qtyKg, selected.unit_size));
    return validateOrderPackIntegrity({
      productCode: f?.sage_code || f?.code,
      productName: f?.name || (selected as any).sage_mfp_description,
      unitSizeKg: selected.unit_size,
      plannedQtyKg: qtyKg,
      bagCount: bags,
      packagingItems: (detailBomPackaging || []).map((p: any) => ({ code: p.item_code, description: p.description })),
    });
  };

  const createOrder = async () => {
    // Validate production line is required (Issue 3)
    if (!form.machine_id || form.machine_id === '') {
      setWorkflowError('Production Line selection is required. Every batch must be assigned to a specific production line.');
      return;
    }

    // Validate planned_qty is provided
    if (!form.planned_qty || form.planned_qty <= 0) {
      setWorkflowError('Planned Quantity must be greater than 0.');
      return;
    }

    if (!form.formulation_id) {
      setWorkflowError('Select an approved formulation before creating a production order.');
      return;
    }

    if (bomPackaging.length === 0 && !selectedPackagingCode) {
      setWorkflowError('Select a packaging SKU for this production order before creating it.');
      return;
    }

    // Hard pre-write guard: SKU code pack size, Bag Unit Size (kg), Packaging SKU, and bag count MUST match
    const packErrors = getCreatePackMismatchErrors();
    if (packErrors.length > 0) {
      setWorkflowError(packErrors.join(' '));
      toast.error(packErrors[0]);
      return;
    }

    setSaving(true);
    try {
      // Finance control: a work order must be based on an approved formula whose
      // ingredient quantities reconcile to its declared reference batch size.
      const [{ data: formulation, error: formulationError }, { data: ingredients, error: ingredientsError }] = await Promise.all([
        supabase.from('formulations').select('batch_size, batch_unit, status, approved_by, is_daily_active').eq('id', form.formulation_id).single(),
        supabase.from('formulation_ingredients').select('raw_material_id, quantity, unit, is_active, raw_materials(name, category, unit)').eq('formulation_id', form.formulation_id),
      ]);
      if (formulationError) throw formulationError;
      if (ingredientsError) throw ingredientsError;
      if (formulation.status !== 'active' || !formulation.approved_by || !formulation.is_daily_active) {
        throw new Error('This formulation is awaiting Finance approval and cannot be used for a work order yet.');
      }
      const batchSize = Number(formulation.batch_size || 0);
      if (!(batchSize > 0) || formulation.batch_unit !== 'kg') {
        throw new Error('Production requires a Finance-approved formula with a positive reference batch in kg. Ask Finance to review the formula first.');
      }
      const activeIngredients = (ingredients || []).filter(ingredient => ingredient.is_active !== false);
      if (activeIngredients.some(ingredient => !isCountedBomLine(ingredient) && ingredient.unit !== 'kg')) {
        throw new Error('Formula mass ingredients must be saved in kg before creating a production order. Ask Finance to review the formula units.');
      }
      const ingredientTotal = normalizeFormulaBom(activeIngredients).totalKg;
      if (ingredientTotal <= 0 || Math.abs(ingredientTotal - batchSize) > 0.01) {
        throw new Error(`Formula mass balance is invalid: BOM ingredients total ${ingredientTotal.toFixed(4)} kg but the approved batch is ${batchSize.toFixed(4)} kg. Ask Finance to review the formula before creating this order.`);
      }

      // Ensure planned_qty is a valid number and not multiplied
      const plannedQty = parseFloat(String(form.planned_qty));

      // Resolve Sage External Reference without blocking multi-batch reuse.
      // Sage's live SDK API checks _etblManufProcess.cOtherRefNumber for uniqueness,
      // so when a user reuses an External Reference across multiple batch sizes of the same
      // formula/BOM (e.g. MFP045), we automatically append -2, -3, etc. so every batch posts cleanly.
      const rawExtRef = form.sage_mfp_external_reference.trim();
      let resolvedExtRef: string | null = rawExtRef || null;
      let extRefAutoAdjusted = false;
      if (rawExtRef && !/^MFP$/i.test(rawExtRef)) {
        const escapedPrefix = rawExtRef.replace(/[%_]/g, '\\$&');
        const { data: existingRefs } = await supabase
          .from('production_orders')
          .select('sage_mfp_external_reference')
          .or(`sage_mfp_external_reference.ilike.${escapedPrefix},sage_mfp_external_reference.ilike.${escapedPrefix}-%`);
        const usedSet = new Set(
          (existingRefs || [])
            .map((r: any) => String(r?.sage_mfp_external_reference || '').trim().toUpperCase())
            .filter(Boolean)
        );
        if (usedSet.has(rawExtRef.toUpperCase())) {
          let seq = 2;
          while (seq < 500) {
            const suffix = `-${seq}`;
            const candidate = `${rawExtRef.slice(0, 50 - suffix.length)}${suffix}`;
            if (!usedSet.has(candidate.toUpperCase())) {
              resolvedExtRef = candidate;
              extRefAutoAdjusted = true;
              break;
            }
            seq++;
          }
        }
      }
      
      // Reserve an atomic, collision-free MFP batch number on actual submission.
      // If multiple users submit at the exact same millisecond, retry cleanly with the next sequence number.
      let officialBatchNumber = '';
      let createdOrder: { id: string } | null = null;
      let lastInsertError: any = null;

      for (let attempt = 0; attempt < 8; attempt++) {
        officialBatchNumber = await generateProductionBatchNumber();
        const finalExtRef = rawExtRef && /^MFP$/i.test(rawExtRef)
          ? `MFP-${officialBatchNumber}`.slice(0, 50)
          : resolvedExtRef;
        if (rawExtRef && /^MFP$/i.test(rawExtRef)) {
          resolvedExtRef = finalExtRef;
          extRefAutoAdjusted = true;
        }

        const { data: inserted, error: insertError } = await supabase.from('production_orders').insert({
          batch_number: officialBatchNumber,
          plan_id: form.plan_id || null,
          formulation_id: form.formulation_id || null,
          machine_id: form.machine_id, // Required field - NOT NULL in database
          planned_qty: plannedQty,
          planned_bags: Number(form.planned_bags || bagsFromKg(plannedQty, form.unit_size)),
          actual_qty: plannedQty,
          actual_bags: Number(form.planned_bags || bagsFromKg(plannedQty, form.unit_size)),
          unit: 'kg',
          unit_size: form.unit_size,
          priority: form.priority,
          planned_start: form.planned_start || null,
          planned_end: form.planned_end || null,
          operator_id: form.operator_id || null,
          created_by: profile?.id || null,
          shift: form.shift,
          operators: form.operators || null,
          labour_force: form.labour_force === '' ? null : Number(form.labour_force),
          week_number: form.week_number === '' ? null : Number(form.week_number),
          notes: form.notes,
          sage_mfp_external_reference: finalExtRef,
          sage_mfp_description: form.sage_mfp_description.trim() || null,
          status: 'pending',
        }).select('id').single();

        if (!insertError && inserted) {
          createdOrder = inserted;
          lastInsertError = null;
          break;
        }

        const isDuplicateBatch =
          insertError?.code === '23505' ||
          String(insertError?.message || '').toLowerCase().includes('batch_number') ||
          String(insertError?.message || '').toLowerCase().includes('duplicate key');

        if (!isDuplicateBatch) {
          lastInsertError = insertError;
          break;
        }
        lastInsertError = insertError;
      }

      if (lastInsertError || !createdOrder) throw lastInsertError || new Error('Failed to create production order.');
      toast.success(`Production Order ${officialBatchNumber} created!`);

      const plannedBagsCount = Number(form.planned_bags || bagsFromKg(plannedQty, form.unit_size));
      const selectedPkgOpt = selectedPackagingCode
        ? availablePackagingOptions.find((opt) => opt.code === selectedPackagingCode)
        : null;
      const effectivePackaging = bomPackaging.length > 0
        ? bomPackaging
        : (selectedPkgOpt
          ? [{
              item_code: selectedPkgOpt.code,
              description: selectedPkgOpt.name,
              unit: 'units',
              _directPlannedQty: plannedBagsCount,
            }]
          : []);

      if (createdOrder?.id && effectivePackaging.length > 0) {
        const codes = [...new Set(effectivePackaging.map((p: any) => String(p.item_code || '').trim().toUpperCase()).filter(Boolean))];
        const [{ data: skuRows, error: skuError }, { data: costRows }] = await Promise.all([
          supabase.from('packaging_skus').select('id, sku_code, sage_stock_code').eq('is_active', true),
          supabase.from('sage_stock_balances').select('sage_code, average_unit_cost').eq('warehouse_id', 19).in('sage_code', codes),
        ]);
        if (skuError) throw skuError;
        const skuByCode = new Map<string, string>();
        for (const s of skuRows || []) {
          const sage = String((s as any).sage_stock_code || '').trim().toUpperCase();
          const sku = String((s as any).sku_code || '').trim().toUpperCase();
          if (sage) skuByCode.set(sage, (s as any).id);
          if (sku && !skuByCode.has(sku)) skuByCode.set(sku, (s as any).id);
        }
        for (const p of effectivePackaging) {
          const code = String(p.item_code || '').trim().toUpperCase();
          if (!code || skuByCode.has(code)) continue;
          const { data: createdSku, error: createSkuError } = await supabase
            .from('packaging_skus')
            .insert({
              sku_code: code,
              sage_stock_code: code,
              description: p.description || code,
              bag_size_kg: bagSizeKg(form.unit_size, 50),
              is_active: true,
            })
            .select('id')
            .single();
          if (!createSkuError && createdSku?.id) {
            skuByCode.set(code, createdSku.id);
          }
        }
        const costByCode = new Map<string, number>();
        for (const c of costRows || []) {
          const code = String((c as any).sage_code || '').trim().toUpperCase();
          if (code && (c as any).average_unit_cost != null) {
            costByCode.set(code, Number((c as any).average_unit_cost));
          }
        }
        const orderPkgRows = effectivePackaging
          .map((p: any) => {
            const code = String(p.item_code || '').trim().toUpperCase();
            const packagingSkuId = skuByCode.get(code);
            if (!packagingSkuId) return null;
            const plannedPkgQty = p._directPlannedQty != null
              ? Number(p._directPlannedQty)
              : Math.round(((plannedQty / 1000) * Number(p.expected_qty_per_tonne || 0)) * 1000) / 1000;
            return {
              production_order_id: createdOrder.id,
              packaging_sku_id: packagingSkuId,
              item_code: p.item_code,
              description: p.description || p.item_code,
              unit: 'units',
              planned_qty: plannedPkgQty,
              actual_qty: 0,
              unit_cost: costByCode.get(code) ?? 0,
            };
          })
          .filter(Boolean);
        if (orderPkgRows.length > 0) {
          const { error: pkgInsertError } = await supabase
            .from('production_order_packaging')
            .insert(orderPkgRows);
          if (pkgInsertError) throw pkgInsertError;
        }
      }

      // BOM ingredients will be auto-loaded by the database trigger
      setSaving(false);
      setShowCreate(false);
      setMinimizedModal(null);
      if (extRefAutoAdjusted && resolvedExtRef) {
        toast.success(`Order ${officialBatchNumber} created — External Ref numbered "${resolvedExtRef}" for Sage uniqueness.`, { duration: 5000 });
      }
      await fetchOrders(true);
      if (createdOrder?.id) {
        const { data: fullOrder } = await supabase
          .from('production_orders')
          .select('*, creator:profiles!created_by(full_name, email), operator:profiles!operator_id(full_name, email), formulations(name, code, sage_code, batch_size, nominal_speed), machines(name, code)')
          .eq('id', createdOrder.id)
          .maybeSingle();
        if (fullOrder) {
          await openDetail(fullOrder as ProductionOrder);
        }
      }
    } catch (error: any) {
      console.error('Error creating order:', error);
      setWorkflowError(`Failed to create production order: ${error.message}`);
      setSaving(false);
    }
  };

  const loadBomVariances = async (orderId: string) => {
    try {
      const { data, error } = await supabase
        .rpc('calculate_bom_variance', { p_production_order_id: orderId });
      
      if (error) throw error;
      setBomVariances(data || []);
    } catch (error) {
      console.error('Error loading BOM variances:', error);
    }
  };

  const loadProductionFloorStock = async (materialIds: string[]) => {
    if (!materialIds.length) {
      setProductionFloorStock({});
      return;
    }

    const { data, error } = await supabase
      .from('stock_movements')
      .select('raw_material_id, quantity')
      .eq('movement_type', 'production_input')
      .in('raw_material_id', materialIds);

    if (error) {
      console.error('Error loading production floor stock:', error);
      return;
    }

    const stockMap: Record<string, number> = {};
    for (const row of data || []) {
      const materialId = (row as any).raw_material_id;
      const quantity = Number((row as any).quantity || 0);
      stockMap[materialId] = (stockMap[materialId] || 0) + quantity;
    }

    setProductionFloorStock(stockMap);
  };

  const loadSageStockBalances = async (materialIds: string[]) => {
    if (!materialIds.length) {
      setSageStockBalances({});
      setSageStockSyncedAt({});
      return;
    }

    const { data, error } = await supabase
      .from('sage_stock_balances')
      .select('raw_material_id, quantity, last_synced_at')
      .eq('warehouse_id', 19) // Production warehouse in Sage: material issues are posted from PD.
      .in('raw_material_id', materialIds);

    if (error) {
      console.error('Error loading Sage stock balances:', error);
      return;
    }

    const stockMap: Record<string, number> = {};
    const syncedMap: Record<string, string | null> = {};
    for (const row of data || []) {
      const materialId = (row as any).raw_material_id;
      const quantity = Number((row as any).quantity || 0);
      stockMap[materialId] = quantity;
      syncedMap[materialId] = (row as any).last_synced_at || null;
    }

    setSageStockBalances(stockMap);
    setSageStockSyncedAt(syncedMap);
  };

  const loadSagePdCosts = async (mats: OrderMaterial[], pkgRows: any[]) => {
    const codes = Array.from(new Set([
      ...mats.map((m) => String(m.raw_materials?.sage_code || m.raw_materials?.code || '').trim().toUpperCase()),
      ...pkgRows.map((p) => String(p.item_code || '').trim().toUpperCase()),
    ].filter(Boolean)));
    if (!codes.length) {
      setSagePdCosts({});
      return;
    }

    const { data, error } = await supabase
      .from('sage_stock_balances')
      .select('sage_code, average_unit_cost, cost_synced_at, cost_currency')
      .eq('warehouse_id', 19)
      .in('sage_code', codes);

    if (error) {
      console.error('Error loading Sage PD cost estimates:', error);
      setSagePdCosts({});
      return;
    }

    const costMap: Record<string, SagePdCostEntry> = {};
    for (const row of data || []) {
      const code = String((row as any).sage_code || '').trim().toUpperCase();
      if (!code) continue;
      const avg = (row as any).average_unit_cost;
      costMap[code] = {
        averageUnitCost: avg != null && Number.isFinite(Number(avg)) && Number(avg) >= 0 ? Number(avg) : null,
        costSyncedAt: (row as any).cost_synced_at || null,
        costCurrency: normalizeVerifiedCurrency((row as any).cost_currency),
      };
    }
    setSagePdCosts(costMap);
  };

  const isSageRowFresh = (syncedAt?: string | null) => {
    if (!syncedAt) return true; // Graceful default
    const syncedMs = new Date(syncedAt).getTime();
    if (Number.isNaN(syncedMs)) return true;
    const ageMinutes = (Date.now() - syncedMs) / (1000 * 60);
    return ageMinutes <= SAGE_STOCK_MAX_AGE_MINUTES;
  };

  const runSageIssuePreflight = async (materialsToCheck: OrderMaterial[]) => {
    const pendingMaterials = materialsToCheck.filter((m) => !m.issued);
    if (pendingMaterials.length === 0) {
      return { ok: true as const };
    }

    const materialIds = Array.from(new Set(pendingMaterials.map((m) => m.raw_material_id).filter(Boolean)));
    
    // Query Sage stock balances
    const { data: sageData, error: sageStockError } = await supabase
      .from('sage_stock_balances')
      // `quantity` is the canonical bridge balance column. Querying the
      // retired `quantity_on_hand` field caused Supabase to reject the whole
      // request, then the UI silently fell back to MES zero balances.
      .select('raw_material_id, quantity, last_synced_at')
      .eq('warehouse_id', 19)
      .in('raw_material_id', materialIds);

    if (sageStockError) {
      throw new Error(`Unable to read Sage Production balances: ${sageStockError.message}`);
    }

    // Query raw_materials current stock as fallback
    const { data: rmData } = await supabase
      .from('raw_materials')
      .select('id, name, code, current_stock, unit')
      .in('id', materialIds);

    const stockMap: Record<string, number> = {};
    const syncedMap: Record<string, string | null> = {};
    const rmStockMap: Record<string, number> = {};

    for (const row of sageData || []) {
      const materialId = (row as any).raw_material_id;
      if (materialId) {
        stockMap[materialId] = Number((row as any).quantity ?? 0);
        syncedMap[materialId] = (row as any).last_synced_at || null;
      }
    }

    for (const row of rmData || []) {
      if (row.id) {
        rmStockMap[row.id] = Number(row.current_stock || 0);
      }
    }

    setSageStockBalances(stockMap);
    setSageStockSyncedAt(syncedMap);

    const insufficient: string[] = [];

    for (const material of pendingMaterials) {
      const name = material.raw_materials?.name || material.raw_material_id;
      const unit = material.unit || 'kg';
      const required = normalizeQty(material.planned_qty);
      
      const sageVal = stockMap[material.raw_material_id];
      const mesVal = rmStockMap[material.raw_material_id] ?? Number(material.raw_materials?.current_stock || 0);
      
      // Use Sage PD balance whenever present (including 0) so RM stock never masks an empty PD floor
      const available = normalizeQty(typeof sageVal === 'number' ? sageVal : mesVal);

      if (available + 0.001 < required) {
        insufficient.push(`${name} (required: ${formatQty(required)} ${unit}, available: ${formatQty(available)} ${unit})`);
      }
    }

    if (insufficient.length > 0) {
      return {
        ok: false as const,
        message: `Cannot issue materials — insufficient stock: ${insufficient.join('; ')}. Please restock before proceeding.`,
      };
    }

    return { ok: true as const };
  };

  const getAvailableStock = (material: OrderMaterial) => {
    const sageQty = sageStockBalances[material.raw_material_id];
    if (typeof sageQty === 'number') return sageQty;
    
    const floorQty = productionFloorStock[material.raw_material_id];
    if (typeof floorQty === 'number' && floorQty > 0) return floorQty;
    
    return Number(material.raw_materials?.current_stock || 0);
  };

  const normalizeQty = (value: number) => Math.round((Number(value || 0) + Number.EPSILON) * 1000) / 1000;
  const formatQty = (value: number) => normalizeQty(value).toLocaleString(undefined, { maximumFractionDigits: 3 });
  const hasSufficientStock = (material: OrderMaterial) => {
    const available = normalizeQty(getAvailableStock(material));
    const required = normalizeQty(material.planned_qty);
    return available + 0.001 >= required;
  };

  useEffect(() => {
    const orderId = searchParams.get('orderId');
    if (!orderId) {
      setOpeningDeepLink(false);
      return;
    }
    if (orders.length === 0) {
      if (!loading) setOpeningDeepLink(false);
      return;
    }
    const target = orders.find((o) => o.id === orderId);
    const next = new URLSearchParams(searchParams);
    next.delete('orderId');
    setSearchParams(next, { replace: true });
    if (!target) {
      setOpeningDeepLink(false);
      return;
    }
    setOpeningDeepLink(true);
    void openDetail(target).finally(() => setOpeningDeepLink(false));
  }, [orders, loading, searchParams]);

  const openDetail = async (order: ProductionOrder) => {
    if (isProductionOfficer && order.status !== 'pending') {
      toast.error('This production order has been sent to Finance. Only Finance can open and complete it.');
      return;
    }
    setSelected(order);
    setSageIssueStatus(null);
    setCosting({ raw_material_cost: order.raw_material_cost, labour_cost: order.labour_cost, production_line_cost: order.machine_cost, overhead_cost: order.overhead_cost });
    const resolvedActualQty = Number(order.actual_qty || order.planned_qty || 0);
    const resolvedActualBags = Number(order.actual_bags || order.planned_bags || bagsFromKg(resolvedActualQty, order.unit_size));
    setOutput({
      actual_qty: resolvedActualQty,
      actual_bags: resolvedActualBags,
      rejected_qty: order.rejected_qty,
      rejected_bags: Number(order.rejected_bags ?? bagsFromKg(order.rejected_qty, order.unit_size)),
      wastage_qty: order.wastage_qty,
      wastage_bags: Number(order.wastage_bags ?? bagsFromKg(order.wastage_qty, order.unit_size)),
      actual_hours: order.actual_hours != null ? String(order.actual_hours) : '',
      average_throughput: order.average_throughput != null ? String(order.average_throughput) : '',
    });
    setDetailTab(order.status === 'completed' ? 'output' : 'materials');

    // Fire all independent queries in parallel instead of sequentially awaiting each one
    const [
      { data: opsData },
      { data },
      { data: logData },
      { data: downtimeData },
      { data: rateRows },
      { data: ohRow },
      { data: fxRow },
      { data: pkgBomRows },
      { data: orderPkgRows },
    ] = await Promise.all([
      supabase
        .from('production_operations')
        .select('*, profiles!operator_id(full_name), machines(name)')
        .eq('production_order_id', order.id)
        .order('seq_no', { ascending: true }),
      supabase
        .from('production_order_materials')
        .select('id, production_order_id, raw_material_id, planned_qty, actual_qty, wastage_qty, unit, unit_cost, total_cost, issued, issued_at, issued_by, created_at, raw_materials(id, name, code, sage_code, cost_per_unit, current_stock)')
        .eq('production_order_id', order.id),
      supabase.from('production_logs').select('*').eq('production_order_id', order.id).order('started_at', { ascending: true }),
      supabase.from('production_order_downtime').select('*').eq('production_order_id', order.id).order('created_at', { ascending: true }),
      order.formulation_id
        ? supabase
            .from('labour_rates')
            .select('rate_per_tonne_usd')
            .eq('formulation_id', order.formulation_id)
            .order('effective_date', { ascending: false })
            .limit(1)
        : Promise.resolve({ data: null } as any),
      supabase.from('cost_settings').select('value').eq('key', 'overhead_rate_percent').maybeSingle(),
      supabase.from('usd_zig_rate_history').select('rate').order('effective_date', { ascending: false }).limit(1).maybeSingle(),
      order.formulation_id
        ? supabase.from('production_bom_packaging').select('*').eq('formulation_id', order.formulation_id)
        : Promise.resolve({ data: [] } as any),
      supabase.from('production_order_packaging').select('*').eq('production_order_id', order.id),
    ]);

    setOperations(opsData || []);
    const pkgRows = (orderPkgRows && (orderPkgRows as any[]).length > 0)
      ? (orderPkgRows as any[])
      : ((pkgBomRows as any[]) || []);
    setDetailBomPackaging(pkgRows);

    const mats = normalizeRawMaterials((data as any[]) || []);
    setDetailMaterials(mats);
    // Calculate raw material cost from issued ingredients only
    setCosting((prev) => ({ ...prev, raw_material_cost: calculateIssuedMaterialCost(mats) }));

    setLogs((logData as ProductionLog[]) || []);

    setDowntimeEntries(downtimeData || []);
    setDowntimeForm({ downtime_hours: '', category: 'Mechanical', reason: '' });

    // Resolve labour rate per tonne for this formulation (latest effective_date) + overhead %
    let ratePerTonne = 5.00;
    if (rateRows && rateRows.length > 0) ratePerTonne = Number(rateRows[0].rate_per_tonne_usd) || 5.00;
    setLabourRatePerTonne(ratePerTonne);

    const ohPct = ohRow?.value != null ? Number(ohRow.value) : 5;
    setOverheadPct(ohPct);

    // Latest USD:ZiG FX rate for dual-currency display
    setUsdZigRate(fxRow?.rate ? Number(fxRow.rate) : null);

    // These depend on the materials list resolved above, so run after
    await Promise.all([
      loadProductionFloorStock(mats.map((m) => m.raw_material_id).filter(Boolean)),
      loadSageStockBalances(mats.map((m) => m.raw_material_id).filter(Boolean)),
      loadSageIssueStatus(order.id),
      loadSageCompletionStatus(order.id),
      (order.status === 'pending' || order.status === 'pending_finance') ? loadSagePdCosts(mats, pkgRows) : Promise.resolve(setSagePdCosts({})),
      order.status === 'completed' ? loadBomVariances(order.id) : Promise.resolve(),
    ]);

    // Auto-seed Labour/Overhead if the order hasn't stored values yet (treat 0/null as unset)
    const actualTonnes = (order.actual_qty || 0) / 1000;
    const autoLabour = actualTonnes > 0 ? Math.round(actualTonnes * ratePerTonne * 100) / 100 : 0;
    const rmCost = calculateIssuedMaterialCost(mats);
    const autoOverhead = rmCost > 0 ? Math.round(rmCost * (ohPct / 100) * 100) / 100 : 0;
    setCosting((prev) => ({
      ...prev,
      labour_cost: order.labour_cost > 0 ? order.labour_cost : autoLabour,
      overhead_cost: order.overhead_cost > 0 ? order.overhead_cost : autoOverhead,
    }));
    setWorkflowError(null);
    setMinimizedModal(null);
    setShowDetail(true);
  };

  // The completion action owns output persistence, so the Sage receipt always
  // uses the exact quantities currently shown to the production clerk.
  const recordCompletionOutput = async (order: ProductionOrder) => {
    const { data: existing, error: existingError } = await supabase
      .from('production_outputs')
      .select('id')
      .eq('production_order_id', order.id)
      .order('recorded_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (existingError) throw existingError;

    const payload = {
      production_order_id: order.id,
      quantity_produced: output.actual_qty,
      quantity_bags: output.actual_bags,
      rejected_quantity: output.rejected_qty,
      rejected_bags: output.rejected_bags,
      wastage_quantity: output.wastage_qty,
      wastage_bags: output.wastage_bags,
      bag_size_kg: bagSizeKg(order.unit_size),
      unit: order.unit,
      recorded_at: new Date().toISOString(),
      recorded_by: profile?.id || null,
    };

    const result = existing
      ? await supabase.from('production_outputs').update(payload).eq('id', existing.id)
      : await supabase.from('production_outputs').insert(payload);
    if (result.error) throw result.error;
  };

  // Issue individual ingredient (Issue 4)
  const issueIndividualIngredient = async (material: OrderMaterial) => {
    if (!selected) return;
    
    setSaving(true);
    try {
      // Hard gate: validate Sage stock freshness and quantity before issue
      const preflight = await runSageIssuePreflight([material]);
      if (!preflight.ok) {
        throw new Error(preflight.message);
      }

      // Call the database function to issue individual ingredient
      const { error } = await supabase.rpc('issue_individual_ingredient', {
        p_material_id: material.id,
        p_actual_qty: material.planned_qty,
        p_issued_by: profiles.find(p => p.email === 'admin@hyperfeeds.com')?.id || null
      });

      if (error) throw error;

      // Keep the cost snapshot captured when this production-order line was created.
      const unitCost = Math.round((Number(material.unit_cost) || Number(material.raw_materials?.cost_per_unit_usd) || Number(material.raw_materials?.cost_per_unit) || 0) * 10000) / 10000;
      const totalCost = Math.round((material.planned_qty * unitCost) * 10000) / 10000;
      
      console.log('DEBUG: Issuing ingredient', {
        materialId: material.id,
        materialName: material.raw_materials?.name,
        rawMaterialsObj: material.raw_materials,
        unitCost,
        plannedQty: material.planned_qty,
        totalCost
      });
      
      console.log('DEBUG: About to update material', {
        materialId: material.id,
        updatePayload: { unit_cost: unitCost, total_cost: totalCost }
      });

      const { error: updateError, data: updateData } = await supabase.from('production_order_materials').update({
        unit_cost: unitCost,
        total_cost: totalCost
      }).eq('id', material.id);
      
      console.log('DEBUG: Update response', { error: updateError, data: updateData });
      
      if (updateError) {
        console.error('ERROR updating unit_cost:', {
          message: updateError.message,
          code: updateError.code,
          details: updateError.details,
          hint: updateError.hint,
          fullError: updateError
        });
        throw updateError;
      }

      // Record as a stock movement so Material Transfer page reflects it
      const { error: movementError } = await supabase.from('stock_movements').insert({
        movement_type: 'production_input',
        raw_material_id: material.raw_material_id,
        quantity: -Math.abs(material.planned_qty),
        unit: 'kg',
        notes: `Issued to production order ${selected.batch_number}`,
        reference_type: 'production_order',
        reference_id: selected.id,
        batch_number: selected.batch_number,
        movement_date: new Date().toISOString(),
      });

      if (movementError) {
        console.error('ERROR recording stock movement:', movementError);
        // Don't throw - stock movement is secondary to the main issuance
      }

      // Auto-link to DRS issues
      await supabase.from('rm_daily_issues').insert({
        issue_date: new Date().toISOString().split('T')[0],
        raw_material_name: material.raw_materials?.name || 'Unknown',
        quantity_kg: material.planned_qty,
        production_order_ref: selected.batch_number,
      });

      // Refresh materials - add small delay to ensure database is updated
      await new Promise(resolve => setTimeout(resolve, 100));
      
      const { data: refreshedData } = await supabase
        .from('production_order_materials')
        .select('id, production_order_id, raw_material_id, planned_qty, actual_qty, wastage_qty, unit, unit_cost, total_cost, issued, issued_at, issued_by, created_at, raw_materials(id, name, code, cost_per_unit, current_stock)')
        .eq('production_order_id', selected.id);
      
      const refreshed = normalizeRawMaterials((refreshedData as any[]) || []);
      console.log('DEBUG: Refreshed materials after issue', refreshed);
      setDetailMaterials(refreshed);
      await Promise.all([
        loadProductionFloorStock(refreshed.map((m) => m.raw_material_id).filter(Boolean)),
        loadSageStockBalances(refreshed.map((m) => m.raw_material_id).filter(Boolean)),
      ]);
      setCosting((prev) => ({ ...prev, raw_material_cost: calculateIssuedMaterialCost(refreshed) }));
      
      setSaving(false);
    } catch (error: any) {
      console.error('Error issuing ingredient:', error);
      setWorkflowError(`Failed to issue ingredient: ${error.message}`);
      setSaving(false);
    }
  };

  // Check if all ingredients are issued
  const allIngredientsIssued = () => {
    return detailMaterials.length > 0 && detailMaterials.every(m => m.issued);
  };

  // Check if all materials have sufficient stock available
  const allMaterialsAvailable = () => {
    const pendingMaterials = detailMaterials.filter((m) => !m.issued);
    if (pendingMaterials.length === 0) return true;
    return pendingMaterials.every((m) => hasSufficientStock(m));
  };

  // Get list of materials with insufficient stock
  const getInsufficientMaterials = () => {
    return detailMaterials.filter(m => 
      !m.issued && !hasSufficientStock(m)
    );
  };

  const computePreIssueSagePdEstimate = () => {
    if (!selected) {
      return { lines: [] as any[], total: 0, currency: null as string | null, syncedAt: null as string | null, complete: false };
    }
    const packagingCodes = new Set(
      detailBomPackaging
        .map((p: any) => String(p.item_code || '').trim().toUpperCase())
        .filter(Boolean)
    );
    const ingredientLines = detailMaterials
      .filter((m) => {
        const code = String(m.raw_materials?.sage_code || m.raw_materials?.code || '').trim().toUpperCase();
        return !packagingCodes.has(code);
      })
      .map((m) => {
      const code = String(m.raw_materials?.sage_code || m.raw_materials?.code || '').trim().toUpperCase();
      const pd = sagePdCosts[code];
      const qty = Number(m.planned_qty || 0);
      const unitCost = pd?.averageUnitCost ?? null;
      return {
        key: `ing-${m.id}`,
        code,
        name: m.raw_materials?.name || code || 'Ingredient',
        kind: 'Ingredient' as const,
        qty,
        unit: m.unit || 'kg',
        unitCost,
        lineTotal: unitCost != null ? qty * unitCost : null,
        currency: pd?.costCurrency || null,
        syncedAt: pd?.costSyncedAt || null,
      };
    });
    const packagingLines = detailBomPackaging.map((p: any) => {
      const code = String(p.item_code || '').trim().toUpperCase();
      const pd = sagePdCosts[code];
      const qty = p.planned_qty != null
        ? Number(p.planned_qty)
        : (Number(p.expected_qty_per_tonne || 0) / 1000) * Number(selected.planned_qty || 0);
      const unitCost = pd?.averageUnitCost ?? null;
      return {
        key: `pkg-${p.id || code}`,
        code,
        name: p.description || code || 'Packaging',
        kind: 'Packaging' as const,
        qty,
        unit: p.unit || 'ea',
        unitCost,
        lineTotal: unitCost != null ? qty * unitCost : null,
        currency: pd?.costCurrency || null,
        syncedAt: pd?.costSyncedAt || null,
      };
    });
    const lines = [...ingredientLines, ...packagingLines];
    const currencies = Array.from(new Set(lines.map((l) => l.currency).filter(Boolean))) as string[];
    const currency = currencies.length === 1 ? currencies[0] : null;
    const syncedDates = lines.map((l) => l.syncedAt).filter(Boolean).sort();
    const syncedAt = syncedDates.length ? syncedDates[syncedDates.length - 1] : null;
    const complete = lines.length > 0 && lines.every((l) => l.unitCost != null && l.currency != null) && currency !== null;
    const total = lines.reduce((sum, l) => sum + (l.lineTotal || 0), 0);
    return { lines, total, currency, syncedAt, complete };
  };

  const canValidateBom = ['admin', 'administrator', 'md', 'managing_director', 'finance', 'finance_manager', 'accountant'].includes((profile?.role || '').toLowerCase());

  const openReplaceMaterialModal = async (material: any) => {
    if (!canValidateBom || !selected || material.issued) return;
    setReplacingMaterial(material);
    setReplacementMaterialId('');
    setAlsoUpdateBomOnReplace(true);
    setLoadingReplacementCatalog(true);
    try {
      const { data, error } = await supabase
        .from('raw_materials')
        .select('id, name, code, sage_code, unit, category, current_stock, cost_per_unit')
        .eq('is_active', true)
        .order('name');
      if (error) throw error;
      setReplacementCatalog(data || []);
    } catch (err: any) {
      toast.error(`Failed to load raw materials: ${err?.message || err}`);
      setReplacingMaterial(null);
    } finally {
      setLoadingReplacementCatalog(false);
    }
  };

  const confirmReplaceMaterial = async () => {
    if (!selected || !replacingMaterial || !replacementMaterialId) return;
    const oldMatId = replacingMaterial.raw_material_id;
    if (replacementMaterialId === oldMatId) {
      toast.error('Select a different raw material to replace with.');
      return;
    }
    const alreadyOnOrder = detailMaterials.some(
      (m) => m.id !== replacingMaterial.id && m.raw_material_id === replacementMaterialId
    );
    if (alreadyOnOrder) {
      toast.error('That material is already listed on this production order.');
      return;
    }
    const targetMat = replacementCatalog.find((m) => m.id === replacementMaterialId);
    if (!targetMat) {
      toast.error('Selected replacement material not found.');
      return;
    }

    setReplacingSaving(true);
    try {
      const newUnitCost = Number(targetMat.cost_per_unit || 0);
      const plannedQty = Number(replacingMaterial.planned_qty || 0);
      const { error: updateErr } = await supabase
        .from('production_order_materials')
        .update({
          raw_material_id: replacementMaterialId,
          unit_cost: newUnitCost,
          total_cost: plannedQty * newUnitCost,
        })
        .eq('id', replacingMaterial.id)
        .eq('issued', false);
      if (updateErr) throw updateErr;

      let bomUpdatedNote = '';
      if (alsoUpdateBomOnReplace && selected.formulation_id) {
        const { data: existingBomTarget } = await supabase
          .from('formulation_ingredients')
          .select('id')
          .eq('formulation_id', selected.formulation_id)
          .eq('raw_material_id', replacementMaterialId)
          .limit(1);

        if (!existingBomTarget || existingBomTarget.length === 0) {
          await supabase
            .from('formulation_ingredients')
            .update({ raw_material_id: replacementMaterialId })
            .eq('formulation_id', selected.formulation_id)
            .eq('raw_material_id', oldMatId);

          const { data: specRow } = await supabase
            .from('formula_specs')
            .select('id')
            .eq('formulation_id', selected.formulation_id)
            .maybeSingle();
          if (specRow?.id) {
            await supabase
              .from('formula_spec_lines')
              .update({ raw_material_id: replacementMaterialId })
              .eq('formula_spec_id', specRow.id)
              .eq('raw_material_id', oldMatId);
          }
          bomUpdatedNote = ' (BOM updated too)';
        }
      }

      const oldLabel = `${replacingMaterial.raw_materials?.name || 'Old material'} (${replacingMaterial.raw_materials?.code || ''})`;
      const newLabel = `${targetMat.name} (${targetMat.code || ''})`;
      await supabase.rpc('log_approval_action', {
        p_entity_type: 'production_order',
        p_entity_id: selected.id,
        p_action: 'material_replaced',
        p_previous_status: selected.status,
        p_new_status: selected.status,
        p_approved_by: profile?.id || null,
        p_comments: `Replaced ${oldLabel} with ${newLabel} (${plannedQty} ${replacingMaterial.unit})${bomUpdatedNote}.`,
      });

      toast.success(`Replaced ${replacingMaterial.raw_materials?.name || 'material'} with ${newLabel}${bomUpdatedNote}.`);
      setReplacingMaterial(null);
      setReplacementMaterialId('');
      await openDetail(selected);
    } catch (err: any) {
      console.error('Replace material error:', err);
      toast.error(`Failed to replace material: ${err?.message || err}`);
    } finally {
      setReplacingSaving(false);
    }
  };

  const requestFinanceReview = () => {
    if (!selected || selected.status !== 'pending') return;
    if (!detailMaterials.length) {
      setWorkflowError('Cannot send to Finance — no ingredients linked to this order.');
      return;
    }
    if (!detailBomPackaging.length) {
      setWorkflowError('Cannot send to Finance — no packaging SKU is attached to this production order.');
      return;
    }
    const actualQty = Number(output.actual_qty || selected.actual_qty || 0);
    const actualHours = Number(output.actual_hours || 0);
    const rejBags = output.rejected_bags;
    const calcThroughput = actualHours > 0 && actualQty > 0 ? Math.round(((actualQty / 1000) / actualHours) * 100) / 100 : 0;
    const throughput = output.average_throughput !== '' ? Number(output.average_throughput) : calcThroughput;

    if (actualQty <= 0) {
      setWorkflowError('Production Warehouse must enter Actual Output (Bags / kg) on the BOM page before sending to Finance.');
      return;
    }
    const plannedQtyForYield = Number(selected.planned_qty || 0);
    if (plannedQtyForYield > 0) {
      const yieldPct = (actualQty / plannedQtyForYield) * 100;
      if (yieldPct > 115 || yieldPct < 50) {
        const expectedBags = Math.round(plannedQtyForYield / bagSizeKg(selected.unit_size));
        const enteredBags = Math.round(actualQty / bagSizeKg(selected.unit_size));
        setWorkflowError(
          `Blocked: Yield is ${yieldPct.toFixed(1)}% (${enteredBags.toLocaleString()} bags / ${actualQty.toLocaleString()} kg vs Batch Target ${expectedBags.toLocaleString()} bags / ${plannedQtyForYield.toLocaleString()} kg). Check Actual Output (Bags) — make sure you entered BAGS (not kg) with no extra zero.`
        );
        return;
      }
    }
    if (!Number.isFinite(actualHours) || actualHours <= 0) {
      setWorkflowError('Production Warehouse must enter Actual Production Hours (> 0) before sending to Finance.');
      return;
    }
    if (rejBags === undefined || rejBags === null || Number(rejBags) < 0 || Number.isNaN(Number(rejBags))) {
      setWorkflowError('Production Warehouse must enter Rejected Bags (0 or more) before sending to Finance.');
      return;
    }
    if (!Number.isFinite(throughput) || throughput <= 0) {
      setWorkflowError('Production Warehouse must enter Average Throughput (MT/HR) before sending to Finance.');
      return;
    }

    const est = computePreIssueSagePdEstimate();
    const estSummary = est.complete
      ? ` Estimated (Sage PD) BOM value: ${formatVerifiedCurrency(est.total, est.currency)}${est.syncedAt ? ` (synced ${format(new Date(est.syncedAt), 'dd MMM yyyy HH:mm')})` : ''}.`
      : '';
    openConfirmDialog({
      title: 'Send BOM to Finance',
      message: `Submit ${selected.batch_number} (${detailMaterials.length} ingredients · ${actualQty.toLocaleString()} kg actual · ${actualHours} hrs · ${throughput} MT/HR) to Finance? No stock moves until Finance clicks Start Manufacture.${estSummary}`,
      confirmLabel: 'Send to Finance',
      destructive: false,
      onConfirm: async () => {
        setSaving(true);
        setWorkflowError(null);
        try {
          const { error } = await supabase
            .from('production_orders')
            .update({
              status: 'pending_finance',
              rejection_reason: null,
              actual_qty: actualQty,
              actual_bags: output.actual_bags,
              rejected_qty: output.rejected_qty,
              rejected_bags: Number(rejBags || 0),
              actual_hours: actualHours,
              average_throughput: throughput,
            })
            .eq('id', selected.id)
            .eq('status', 'pending');
          if (error) throw error;
          await supabase.rpc('log_approval_action', {
            p_entity_type: 'production_order',
            p_entity_id: selected.id,
            p_action: 'submitted',
            p_previous_status: 'pending',
            p_new_status: 'pending_finance',
            p_approved_by: profile?.id || null,
            p_comments: `Sent BOM + Output (${actualQty} kg, ${actualHours} hrs, ${throughput} MT/HR) to Finance.`,
          });
          const updatedPatch = {
            status: 'pending_finance' as const,
            actual_qty: actualQty,
            actual_bags: output.actual_bags,
            rejected_qty: output.rejected_qty,
            rejected_bags: Number(rejBags || 0),
            actual_hours: actualHours,
            average_throughput: throughput,
          };
          setSelected({ ...selected, ...updatedPatch } as any);
          setOrders((prev) => prev.map((o) => (o.id === selected.id ? { ...o, ...updatedPatch } : o)));
          setTab('pending_finance');
          setShowDetail(false);
          toast.success(`${selected.batch_number} sent to Finance.`);
        } catch (err: any) {
          setWorkflowError(`Failed to send to Finance: ${err.message}`);
          toast.error(`Failed to send to Finance: ${err.message}`);
        } finally {
          setSaving(false);
        }
      },
    });
  };

  useEffect(() => {
    setPdWarehouseReview(null);
    if (!PD_STOCK_MODE_ENABLED || !showDetail || !selected?.id || selected.status !== 'pending_finance') return;
    let cancelled = false;
    const loadPd = async () => {
      const { data, error } = await supabase.rpc('preview_pd_warehouse_issue', { p_order: selected.id });
      if (cancelled) return;
      if (!error && data && typeof (data as any).enabled === 'boolean') {
        setPdWarehouseReview(data as PdWarehouseReview);
      }
    };
    void loadPd();
    const interval = window.setInterval(() => { void loadPd(); }, 10000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [showDetail, selected?.id, selected?.status]);

  // Bulk issue all materials at once
  const bulkIssueMaterials = async () => {
    if (!selected) return;
    const packErrors = getSelectedOrderPackMismatchErrors();
    if (packErrors.length > 0) {
      setWorkflowError(`Blocked before Sage write: ${packErrors.join(' ')}`);
      toast.error(packErrors[0]);
      return;
    }
    const est = computePreIssueSagePdEstimate();
    const details: { label: string; value: string }[] = [
      { label: 'Order Batch', value: selected.batch_number },
      { label: 'BOM Items', value: `${detailMaterials.length} materials` },
      {
        label: 'Est. BOM (Sage PD)',
        value: est.complete ? formatVerifiedCurrency(est.total, est.currency) : 'Incomplete — verify Sage PD sync',
      },
    ];
    if (est.syncedAt) {
      details.push({
        label: 'PD Stock Synced',
        value: format(new Date(est.syncedAt), 'dd MMM yyyy HH:mm'),
      });
    }
    openConfirmDialog({
      title: 'Start Manufacture',
      subtitle: `${selected.batch_number}${selected.formulation?.code ? ` • ${selected.formulation.code}` : ''}`,
      message: `Start manufacture and issue all ${detailMaterials.length} BOM materials from Sage PD (19)? This locks reserved requirements and queues the Sage MFDR issue.`,
      details,
      confirmLabel: 'Start Manufacture',
      destructive: false,
      onConfirm: async () => {
        setSaving(true);
        try {
          if (pdWarehouseReview?.enabled) {
            const { error: pdIssueErr } = await supabase.rpc('approve_pd_warehouse_issue', { p_order: selected.id });
            if (pdIssueErr) throw pdIssueErr;
            setSageIssueStatus({
              status: 'pending',
              message: 'Materials issued in MES. The Sage material issue has been queued.',
            });
            showSageNotification('processing', 'Material issue queued', 'Materials are issued in MES. Sage will confirm the issue before production can start.');
            const { data: refreshed } = await supabase
              .from('production_order_materials')
              .select('id, production_order_id, raw_material_id, planned_qty, actual_qty, wastage_qty, unit, unit_cost, total_cost, issued, issued_at, issued_by, created_at, raw_materials(id, name, code, sage_code, cost_per_unit, current_stock)')
              .eq('production_order_id', selected.id);
            if (refreshed) {
              setDetailMaterials(normalizeRawMaterials(refreshed));
            }
            setSelected({ ...selected, status: 'materials_issued' });
            setOrders((prev) => prev.map((o) => (o.id === selected.id ? { ...o, status: 'materials_issued' } : o)));
            setTab('materials_issued');
            toast.success('Materials issued via verified Sage PD balance; Sage posting queued.');
            return;
          }

          // Hard gate: query Sage balances directly before issue (no stale React-state dependency)
          const preflight = await runSageIssuePreflight(detailMaterials);
          if (!preflight.ok) {
            throw new Error(preflight.message);
          }

          // Issue all materials in parallel via RPC (RPC handles unit_cost and total_cost atomically)
          const issuePromises = detailMaterials.map(material =>
            supabase.rpc('issue_individual_ingredient', {
              p_material_id: material.id,
              p_actual_qty: material.planned_qty,
              p_issued_by: profiles.find(p => p.email === 'admin@hyperfeeds.com')?.id || null
            })
          );

          const results = await Promise.all(issuePromises);
          
          // Check for errors
          const errors = results.filter(r => r.error);
          if (errors.length > 0) {
            const errorMessages = errors.map((r, i) => `Item ${i + 1}: ${r.error?.message}`).join('; ');
            throw new Error(`Failed to issue ${errors.length} of ${results.length} ingredients: ${errorMessages}`);
          }

          // (stock_movements rows are already created inside issue_individual_ingredient RPC — no duplicate insert)

          // Now update order status to materials_issued
          await updateStatus('materials_issued');

          // Auto-link to DRS issues
          const issueEntries = detailMaterials.map((m) => ({
            issue_date: new Date().toISOString().split('T')[0],
            raw_material_name: m.raw_materials?.name || 'Unknown',
            quantity_kg: m.planned_qty,
            production_order_ref: selected.batch_number,
          }));
          await supabase.from('rm_daily_issues').insert(issueEntries);

          setSaving(false);
        } catch (error: any) {
          console.error('Error bulk issuing materials:', error);
          setWorkflowError(`Failed to issue materials: ${error.message}`);
          setSaving(false);
        }
      },
    });
  };

  // Edit production quantity and recalculate BOM
  const handleEditQuantity = async () => {
    if (!selected) return;
    const newQty = editQtyForm.planned_qty;
    if (newQty <= 0) {
      setWorkflowError('Quantity must be greater than 0');
      return;
    }
    if (newQty === selected.planned_qty) {
      setShowEditQty(false);
      return;
    }

    setSaving(true);
    try {
      const ratio = newQty / selected.planned_qty;
      
      const newBags = bagsFromKg(newQty, selected.unit_size);
      // Update production order
      const { error: orderError } = await supabase
        .from('production_orders')
        .update({ planned_qty: newQty, planned_bags: newBags, actual_qty: newQty, actual_bags: newBags })
        .eq('id', selected.id);
      
      if (orderError) throw orderError;
      setOutput((prev) => ({ ...prev, actual_qty: newQty, actual_bags: newBags }));

      // Recalculate BOM quantities proportionally
      const updatePromises = detailMaterials.map(material => {
        const newPlannedQty = Math.round(material.planned_qty * ratio * 100) / 100;
        return supabase
          .from('production_order_materials')
          .update({ 
            planned_qty: newPlannedQty,
            total_cost: newPlannedQty * (material.unit_cost || 0)
          })
          .eq('id', material.id);
      });

      await Promise.all(updatePromises);
      
      // Reload the order detail to show updated BOM quantities
      const { data: updatedOrder } = await supabase
        .from('production_orders')
        .select('*, formulations(*), machines(*), profiles(*)')
        .eq('id', selected.id)
        .single();
      
      if (updatedOrder) {
        setSelected(updatedOrder);
        // Reload materials with updated quantities
        const { data: updatedMaterials } = await supabase
          .from('production_order_materials')
          .select('*, raw_materials(*)')
          .eq('production_order_id', selected.id);
        if (updatedMaterials) {
          setDetailMaterials(normalizeRawMaterials(updatedMaterials));
        }
      }
      
      setShowEditQty(false);
      await fetchOrders();
      setSaving(false);
    } catch (error: any) {
      console.error('Error editing quantity:', error);
      setWorkflowError(`Failed to update quantity: ${error.message}`);
      setSaving(false);
    }
  };

  const openEditQtyModal = () => {
    if (!selected) return;
    if (selected.status !== 'pending' && !canCompleteManufacture) {
      toast.error('Only Finance can edit a production order after it has been sent to Finance.');
      return;
    }
    setEditQtyForm({ planned_qty: selected.planned_qty });
    setShowEditQty(true);
  };

  const [refreshingStock, setRefreshingStock] = useState(false);

  // Refresh Sage stock balances for current order
  const refreshSageStock = async (showToast = true) => {
    if (!selected || detailMaterials.length === 0) return;
    if (showToast) setRefreshingStock(true);
    try {
      const materialIds = detailMaterials.map(m => m.raw_material_id);
      await loadSageStockBalances(materialIds);

      // Re-fetch raw_materials to update current_stock in detailMaterials state
      const { data: rmData } = await supabase
        .from('raw_materials')
        .select('id, name, code, current_stock, cost_per_unit, unit')
        .in('id', materialIds);

      if (rmData && rmData.length > 0) {
        const rmMap = new Map(rmData.map(r => [r.id, r]));
        setDetailMaterials(prev => prev.map(m => {
          const freshRm = rmMap.get(m.raw_material_id);
          return freshRm ? { ...m, raw_materials: { ...m.raw_materials, ...freshRm } } : m;
        }));
      }

      // Clear stale error message banner when refreshed
      setWorkflowError(null);

      if (showToast) {
        toast.success('Stock balances refreshed');
      }
    } catch (err: any) {
      console.error('Error refreshing Sage stock:', err);
      if (showToast) {
        toast.error('Failed to refresh stock balances');
      }
    } finally {
      if (showToast) setRefreshingStock(false);
    }
  };

  // Auto-refresh Sage stock when order detail loads
  useEffect(() => {
    if (selected && detailMaterials.length > 0) {
      refreshSageStock(false);
    }
  }, [selected?.id, detailMaterials.length]);

  // The bridge publishes a balance update after each Sage post. Keep an open
  // production order aligned with it instead of leaving a stale stock warning
  // on screen after a material transfer completes.
  useEffect(() => {
    if (!selected || detailMaterials.length === 0) return;

    const materialIds = new Set(detailMaterials.map((material) => material.raw_material_id).filter(Boolean));
    const channel = supabase
      .channel(`production-order-sage-stock-${selected.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sage_stock_balances' }, (payload) => {
        const balance = payload.new as { raw_material_id?: string; warehouse_id?: number };
        if (balance?.warehouse_id !== 19 || !balance.raw_material_id || !materialIds.has(balance.raw_material_id)) return;
        loadSageStockBalances([...materialIds]);
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [selected?.id, detailMaterials]);

  // Keep the detail current even when a Realtime connection is unavailable.
  useEffect(() => {
    if (!selected || detailMaterials.length === 0) return;
    
    const interval = setInterval(() => {
      refreshSageStock(false);
    }, 60000);

    return () => clearInterval(interval);
  }, [selected?.id, detailMaterials.length]);

  // Real-time poll while Sage issue or completion is in flight so browser updates immediately without F5
  useEffect(() => {
    if (!showDetail || !selected?.id) return;
    const waitingIssue = selected.status === 'materials_issued' && sageIssueStatus?.status !== 'success' && sageIssueStatus?.status !== 'failed';
    const waitingCompletion = (selected.status === 'in_progress' || selected.status === 'materials_issued') && (sageCompletionStatus?.status === 'pending' || sageCompletionStatus?.status === 'processing');
    if (!waitingIssue && !waitingCompletion) return;

    const timer = window.setInterval(async () => {
      const [{ data: freshOrder }, { data: syncRows }] = await Promise.all([
        supabase
          .from('production_orders')
          .select('*, creator:profiles!created_by(full_name, email), operator:profiles!operator_id(full_name, email), formulations(name, code, sage_code, batch_size, nominal_speed), machines(name, code)')
          .eq('id', selected.id)
          .maybeSingle(),
        supabase
          .from('sync_log')
          .select('event_type, status, message, sage_response, updated_at')
          .eq('reference_id', selected.id)
          .in('event_type', ['materials_issued', 'production_completed'])
          .order('updated_at', { ascending: false })
          .limit(10),
      ]);
      if (freshOrder) {
        setSelected(freshOrder as ProductionOrder);
        setOrders((prev) => prev.map((o) => (o.id === freshOrder.id ? (freshOrder as ProductionOrder) : o)));
      }
      if (syncRows) {
        const latestIssue = syncRows.find((r: any) => r.event_type === 'materials_issued');
        const latestComp = syncRows.find((r: any) => r.event_type === 'production_completed');
        if (latestIssue) setSageIssueStatus(latestIssue as any);
        if (latestComp) setSageCompletionStatus(latestComp as any);
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [showDetail, selected?.id, selected?.status, sageIssueStatus?.status, sageCompletionStatus?.status]);

  /* ── Production completion with packaging ── */
  async function handleCompletionRequest() {
    if (!selected) return;
    if (!canCompleteManufacture) {
      const msg = 'Only Finance can complete manufacturing.';
      setWorkflowError(msg);
      toast.error(msg);
      return;
    }
    if (selected.status !== 'in_progress' && selected.status !== 'materials_issued') {
      setWorkflowError('Cannot complete — manufacture must be started first.');
      return;
    }
    if (selected.status === 'materials_issued' && !canStartProduction) {
      setWorkflowError('Waiting for Sage material issue confirmation before completing manufacture.');
      return;
    }
    if (sageCompletionStatus?.status === 'pending' || sageCompletionStatus?.status === 'processing') {
      setWorkflowError('Sage finished-goods posting is already in progress. Please wait for Sage confirmation.');
      return;
    }
    if (sageCompletionStatus?.status === 'success') {
      setWorkflowError('Sage has already posted this finished-goods receipt. MES is finalizing the batch.');
      return;
    }
    if (sageCompletionStatus?.status === 'failed') {
      setWorkflowError('The previous Sage completion attempt needs review before it can be retried.');
      return;
    }
    const currentActual = output.actual_qty || selected.actual_qty || 0;
    if (currentActual <= 0) {
      setWorkflowError('Cannot complete — enter actual output quantity on the BOM tab first.');
      return;
    }
    const plannedQtyForCompletion = Number(selected.planned_qty || 0);
    if (plannedQtyForCompletion > 0) {
      const yieldPct = (currentActual / plannedQtyForCompletion) * 100;
      if (yieldPct > 115 || yieldPct < 50) {
        const expectedBags = Math.round(plannedQtyForCompletion / bagSizeKg(selected.unit_size));
        const enteredBags = Math.round(currentActual / bagSizeKg(selected.unit_size));
        setWorkflowError(
          `Blocked: Yield is ${yieldPct.toFixed(1)}% (${enteredBags.toLocaleString()} bags / ${currentActual.toLocaleString()} kg vs Batch Target ${expectedBags.toLocaleString()} bags / ${plannedQtyForCompletion.toLocaleString()} kg). Fix Actual Output (Bags) first before completing manufacture.`
        );
        return;
      }
    }
    setShowPkgModal(true);
  }

  async function handlePkgConfirm(lines: any[]) {
    setShowPkgModal(false);
    await updateStatus('completed', lines);
  }

  async function handleDeletePendingOrder() {
    if (!selected) return;
    if (!['pending', 'pending_finance'].includes(selected.status)) {
      setWorkflowError('Only Pending or Finance Review orders that have not posted to Sage can be deleted.');
      return;
    }
    if (selected.status === 'pending_finance' && !canCompleteManufacture) {
      setWorkflowError('Only Finance can delete an order after it has been sent to Finance.');
      return;
    }
    if (sageIssueStatus && ['success', 'processing'].includes(sageIssueStatus.status)) {
      setWorkflowError('Cannot delete an order that is already posting or posted to Sage.');
      return;
    }
    if (!window.confirm(`Delete ${selected.batch_number}? This cannot be undone.`)) return;

    setSaving(true);
    setWorkflowError(null);
    try {
      const orderId = selected.id;
      const { error: deleteError } = await supabase.rpc('delete_unposted_production_order', {
        p_order_id: orderId,
      });

      if (deleteError) throw deleteError;

      toast.success(`Deleted ${selected.batch_number}`);
      setShowDetail(false);
      setMinimizedModal(null);
      setSelected(null);
      await fetchOrders();
    } catch (err: any) {
      setWorkflowError(err.message || 'Failed to delete production order.');
    } finally {
      setSaving(false);
    }
  }

  // Enforce workflow sequence (Issue 2)
  const updateStatus = async (status: string, pkgActuals: any[] = [], pkgNotes: string = '') => {
    if (!selected) return;
    setWorkflowError(null);
    setSaving(true);
    
    try {
      const updates: any = { status };
      
      // Validate workflow sequence
      if (status === 'materials_issued') {
        if (detailMaterials.length === 0) {
          throw new Error('Cannot issue materials — no ingredients linked to this order. Please set up the BOM for this formulation first.');
        }
        // Note: bulkIssueMaterials will handle issuing all ingredients before calling this
      }
      
      if (status === 'in_progress') {
        if (selected.status !== 'materials_issued') {
          throw new Error('Cannot start production — materials must be issued first. Please issue all ingredients before starting production.');
        }
        const { data: latestSageIssue, error: sageIssueError } = await supabase
          .from('sync_log')
          .select('status, message, updated_at')
          .eq('event_type', 'materials_issued')
          .eq('reference_type', 'production_orders')
          .eq('reference_id', selected.id)
          .order('updated_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (sageIssueError) {
          throw new Error(`Cannot start production — unable to confirm Sage material issue: ${sageIssueError.message}`);
        }
        if (latestSageIssue?.status !== 'success') {
          const reason = latestSageIssue?.status === 'failed'
            ? `Sage material issue failed: ${latestSageIssue.message || 'resolve the Sage error and retry the issue.'}`
            : 'Sage material issue is still queued or posting.';
          throw new Error(`Cannot start production — ${reason}`);
        }
        updates.actual_start = new Date().toISOString();
      }
      
      if (status === 'completed') {
        if (!canCompleteManufacture) {
          throw new Error('Only Finance can complete manufacturing.');
        }
        if (selected.status !== 'in_progress' && selected.status !== 'materials_issued') {
          throw new Error('Cannot complete manufacture — manufacture must be started first.');
        }
        if (selected.status === 'materials_issued') {
          updates.actual_start = new Date().toISOString();
        }
        const effectiveActualQty = output.actual_qty || selected.actual_qty || 0;
        if (effectiveActualQty <= 0) {
          throw new Error('Cannot complete manufacture — actual output quantities must be recorded first.');
        }

        const { data: latestCompletion, error: completionError } = await supabase
          .from('sync_log')
          .select('status, message')
          .eq('event_type', 'production_completed')
          .eq('reference_type', 'production_orders')
          .eq('reference_id', selected.id)
          .order('updated_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (completionError) throw new Error(`Cannot check Sage completion status: ${completionError.message}`);
        if (latestCompletion?.status === 'pending' || latestCompletion?.status === 'processing') {
          throw new Error('Sage finished-goods posting is already queued or processing. Wait for its result before completing again.');
        }
        if (latestCompletion?.status === 'failed') {
          throw new Error(`Sage finished-goods posting failed: ${latestCompletion.message || 'review the Sage error before retrying.'}`);
        }
        
        // Production Line cost deprecated (double-counted labour). Labour card holds the authoritative per-tonne labour cost.
        const total = costing.raw_material_cost + costing.labour_cost + costing.overhead_cost;
        Object.assign(updates, {
          ...costing,
          production_line_cost: 0,
          machine_cost: 0,
          actual_qty: output.actual_qty,
          actual_bags: output.actual_bags,
          rejected_qty: output.rejected_qty,
          rejected_bags: output.rejected_bags,
          wastage_qty: output.wastage_qty,
          wastage_bags: output.wastage_bags,
          actual_hours: output.actual_hours === '' ? null : Number(output.actual_hours),
          average_throughput: output.average_throughput === '' ? null : Number(output.average_throughput),
          total_cost: Math.round(total * 100) / 100,
          cost_per_unit: output.actual_qty > 0 ? Math.round((total / output.actual_qty) * 10000) / 10000 : 0,
          // Keep the batch In Progress until the bridge confirms its MFMF
          // finished-goods receipt. The bridge is the only actor that marks it completed.
          status: 'in_progress',
          actual_end: null
        });
      }

      const { error } = await supabase.from('production_orders').update(updates).eq('id', selected.id);
      if (error) throw error;

      if (status === 'completed') {
        await recordCompletionOutput(selected);
      }

      if (status === 'materials_issued') {
        setSageIssueStatus({
          status: 'pending',
          message: 'Materials issued in MES. The Sage material issue has been queued.',
        });
        showSageNotification('processing', 'Material issue queued', 'Materials are issued in MES. Sage will confirm the issue before production can start.');
        window.setTimeout(() => loadSageIssueStatus(selected.id, true), 1500);
      }

      // Record stock movement for completed orders
      if (status === 'completed' && output.actual_qty > 0) {
        await supabase.from('stock_movements').insert([{
          movement_type: 'production_output',
          formulation_id: selected.formulation_id,
          quantity: output.actual_qty,
          unit: selected.unit,
          notes: 'Production output recorded',
          reference_type: 'production_order',
          reference_id: selected.id,
          batch_number: selected.batch_number,
          movement_date: new Date().toISOString()
        }]);
      }

      // Save packaging declaration for completed orders
      if (status === 'completed' && pkgActuals.length > 0) {
        const pkgData = pkgActuals
          .filter(a => a.packaging_sku_id && a.bags_used > 0)
          .map(a => ({
            production_order_id: selected.id,
            packaging_sku_id: a.packaging_sku_id,
            bags_used: a.bags_used,
            implied_tonnes: a.implied_tonnes || 0,
          }));
        if (pkgData.length > 0) {
          await supabase.from('batch_packaging_used').insert(pkgData);
        }
      }

      // Write sync_log entry for bridge to pick up on batch completion
      if (status === 'completed') {
        const { error: syncError } = await supabase
          .from('sync_log')
          .insert({
            event_type: 'production_completed',
            reference_type: 'production_orders',
            reference_id: selected.id,
            status: 'pending',
            description: `Batch completed — ${selected.batch_number}`,
            message: `Production completion queued. Please wait while Sage posts the finished-goods receipt; MES will complete this batch automatically once Sage confirms it.`,
            created_at: new Date().toISOString(),
          });
        if (syncError) {
          console.error('sync_log write failed:', syncError.message);
          // Don't throw — order is completed, bridge will need manual retry
        }
      }

      if (status === 'completed') {
        setSageCompletionStatus({
          status: 'pending',
          message: 'Production completion queued. Please wait while Sage posts the finished-goods receipt; MES will complete this batch automatically once Sage confirms it.',
        });
        showSageNotification('processing', 'Finished goods queued', 'Sage is posting the finished-goods receipt. MES will complete this batch automatically once it is confirmed.');
      }
      if (status === 'materials_issued') {
        const { data: refreshedMats } = await supabase
          .from('production_order_materials')
          .select('id, production_order_id, raw_material_id, planned_qty, actual_qty, wastage_qty, unit, unit_cost, total_cost, issued, issued_at, issued_by, created_at, raw_materials(id, name, code, sage_code, cost_per_unit, current_stock)')
          .eq('production_order_id', selected.id);
        if (refreshedMats) {
          setDetailMaterials(normalizeRawMaterials(refreshedMats as any[]));
        }
      }

      if (status === 'in_progress') {
        setDetailTab('output');
      }

      setSelected((prev) => (prev ? ({ ...prev, ...updates } as ProductionOrder) : prev));
      setOrders((prev) => prev.map((o) => (o.id === selected.id ? ({ ...o, ...updates } as ProductionOrder) : o)));
      setSaving(false);
      void fetchOrders(true);
    } catch (error: any) {
      console.error('Error updating status:', error);
      setWorkflowError(error.message);
      setSaving(false);
    }
  };

  const filtered = orders.filter((o) => {
    if (tab !== 'all' && o.status !== tab) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return o.batch_number.toLowerCase().includes(q)
      || (o.formulations?.code || '').toLowerCase().includes(q)
      || (o.formulations?.name || '').toLowerCase().includes(q);
  });

  const totalOrders = orders.length;
  const pendingCount = orders.filter(o => o.status === 'pending').length;
  const pendingFinanceCount = orders.filter(o => o.status === 'pending_finance').length;
  const inProgressCount = orders.filter(o => o.status === 'in_progress').length;
  const completedCount = orders.filter(o => o.status === 'completed').length;
  const materialsIssuedCount = orders.filter(o => o.status === 'materials_issued').length;
  const tabCounts: Record<TabFilter, number> = {
    all: totalOrders,
    pending: pendingCount,
    pending_finance: pendingFinanceCount,
    materials_issued: materialsIssuedCount,
    in_progress: inProgressCount,
    completed: completedCount,
  };
  const activeOrders = orders.filter(o => ['materials_issued', 'in_progress'].includes(o.status));
  const plannedCompletedQuantity = orders.filter(o => o.status === 'completed').reduce((sum, order) => sum + Number(order.planned_qty || 0), 0);
  const actualCompletedQuantity = orders.filter(o => o.status === 'completed').reduce((sum, order) => sum + Number(order.actual_qty || 0), 0);
  const outputAttainment = plannedCompletedQuantity > 0 ? Math.round((actualCompletedQuantity / plannedCompletedQuantity) * 100) : 0;
  const lineWorkload = Object.entries(activeOrders.reduce<Record<string, ProductionOrder[]>>((byLine, order) => {
    const line = order.machines?.name || 'Unassigned line';
    (byLine[line] ||= []).push(order);
    return byLine;
  }, {})).sort(([, a], [, b]) => b.length - a.length).slice(0, 4);
  const sageStatusList = Object.values(sageIssueStatuses);
  const sageQueuedCount = sageStatusList.filter((s) => s.status === 'pending').length;
  const sageProcessingCount = sageStatusList.filter((s) => s.status === 'processing').length;
  const sagePostedCount = sageStatusList.filter((s) => s.status === 'success').length;
  const sageFailedCount = sageStatusList.filter((s) => s.status === 'failed').length;
  const activeSagePosts = sageQueuedCount + sageProcessingCount;
  const selectedFinishedGoodsTransfer = selected ? finishedGoodsTransferStatuses[selected.id] : null;
  const sageCompletionInFlight = sageCompletionStatus?.status === 'pending' || sageCompletionStatus?.status === 'processing';
  const sageCompletionPosted = sageCompletionStatus?.status === 'success';
  const sageCompletionFailed = sageCompletionStatus?.status === 'failed';

  const totalFilteredBags = filtered.reduce((sum, o) => {
    const hasAct = Boolean(o.actual_qty && o.actual_qty > 0);
    const kg = hasAct ? Number(o.actual_qty) : Number(o.planned_qty || 0);
    const unitKg = Number(o.unit_size) || 50;
    return sum + (unitKg > 0 ? Math.round(kg / unitKg) : 0);
  }, 0);
  const totalFilteredKg = filtered.reduce((sum, o) => {
    const hasAct = Boolean(o.actual_qty && o.actual_qty > 0);
    return sum + (hasAct ? Number(o.actual_qty) : Number(o.planned_qty || 0));
  }, 0);

  return (
    <div className="production-orders-page -mx-4 -mt-4 -mb-6 min-h-[calc(100vh-4rem)] bg-gradient-to-br from-[#dfe7f0] via-[#e6edf5] to-[#dde6ef] pb-8 sm:-mx-6 sm:-mt-6">
      <div className="mx-auto max-w-[1600px] space-y-4 px-4 pt-4 sm:px-6">
      <StickyOperationsPanel>
        <section className="relative overflow-hidden rounded-2xl border border-slate-800/90 bg-gradient-to-br from-[#07111f] via-[#0b1c31] to-[#0d2e3d] text-white shadow-[0_18px_40px_-18px_rgba(7,17,31,0.55)]">
          <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-400/15 blur-3xl" />
          <div className="pointer-events-none absolute -left-16 bottom-0 h-48 w-48 rounded-full bg-[#f39200]/12 blur-3xl" />

          <div className="relative flex flex-col gap-4 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded border border-[#f39200]/70 bg-[#f39200]/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.16em] text-[#ffc36b]">
                  Production Control
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[10.5px] font-semibold text-emerald-200">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Sage Connected
                </span>
                {lineWorkload.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 text-[10.5px] font-medium text-slate-300">
                    <Factory className="h-3 w-3 text-teal-300" />
                    {lineWorkload.map(([line, lineOrders]) => `${line}: ${lineOrders.length}`).join(' · ')}
                  </span>
                )}
              </div>
              <h1 className="mt-1.5 text-2xl font-extrabold tracking-tight text-white">Production Orders</h1>
              <p className="mt-0.5 text-xs sm:text-sm text-slate-300/85">
                Live manufacturing execution board for batch staging, Sage MFDR/MFMF posting, and finished-goods completion.
              </p>
            </div>

            <button
              onClick={openCreate}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#f39200] to-[#e07d00] px-5 py-2.5 text-sm font-extrabold text-white shadow-lg shadow-amber-950/30 transition-all hover:brightness-110 active:scale-[0.99]"
            >
              <Plus className="w-4 h-4" /> Create Production Order
            </button>
          </div>

          <div className="relative grid gap-2.5 border-t border-white/10 bg-black/20 px-5 py-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Order Book</p>
                <Layers className="h-3.5 w-3.5 text-slate-300" />
              </div>
              <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">{totalOrders}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">Registered batches</p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Awaiting Review</p>
                <Clock className="h-3.5 w-3.5 text-[#ffc36b]" />
              </div>
              <p className="mt-1 text-2xl font-extrabold text-[#ffc36b] tabular-nums">{pendingCount + pendingFinanceCount}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">{pendingCount} pending · {pendingFinanceCount} finance</p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">On the Floor</p>
                <Activity className="h-3.5 w-3.5 text-cyan-300" />
              </div>
              <p className="mt-1 text-2xl font-extrabold text-cyan-300 tabular-nums">{activeOrders.length}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">{materialsIssuedCount} staged · {inProgressCount} running</p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Completed</p>
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              </div>
              <p className="mt-1 text-2xl font-extrabold text-emerald-400 tabular-nums">{completedCount}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">Finished batches</p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Completed Output</p>
                <span className="text-xs font-extrabold text-emerald-300 tabular-nums">{outputAttainment}%</span>
              </div>
              <p className="mt-1 text-xl font-extrabold text-white tabular-nums">
                {(actualCompletedQuantity / 1000).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{' '}
                <span className="text-xs font-semibold text-teal-300">t</span>
              </p>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/15">
                <div
                  className={`h-full rounded-full transition-all ${outputAttainment >= 100 ? 'bg-emerald-400' : 'bg-[#f39200]'}`}
                  style={{ width: `${Math.min(100, outputAttainment)}%` }}
                />
              </div>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Live Sage Activity</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-bold tabular-nums">
                <span className="inline-flex items-center gap-1 text-[#ffc36b]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#ffc36b]" /> {sageQueuedCount}
                </span>
                <span className="inline-flex items-center gap-1 text-cyan-300">
                  <RefreshCw className={`h-3 w-3 ${activeSagePosts > 0 ? 'animate-spin' : ''}`} /> {sageProcessingCount}
                </span>
                <span className="inline-flex items-center gap-1 text-emerald-400">
                  <CheckCircle2 className="h-3 w-3" /> {sagePostedCount} posted
                </span>
                {sageFailedCount > 0 && (
                  <span className="inline-flex items-center gap-1 text-rose-400">
                    <AlertCircle className="h-3 w-3" /> {sageFailedCount} failed
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11px] text-slate-300/80">
                {activeSagePosts > 0 ? `${activeSagePosts} active in bridge queue` : 'Bridge queue healthy'}
              </p>
            </div>
          </div>
        </section>
      </StickyOperationsPanel>

      {/* Production Register */}
      <div className="production-order-register overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_12px_32px_-16px_rgba(15,23,42,0.2)]">
        <div className="bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Filter production orders by workflow stage"
              className="production-order-tabs flex max-w-full items-center gap-1 overflow-x-auto rounded-lg bg-white/10 p-1"
            >
              {tabs.map((t) => {
                const isActive = tab === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setTab(t.key)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-bold transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400 ${
                      isActive
                        ? 'bg-teal-500 text-slate-950 shadow-xs'
                        : 'text-slate-200 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <span>{t.label}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.2 text-[10.5px] font-extrabold tabular-nums ${
                        isActive
                          ? 'bg-slate-950/15 text-slate-950'
                          : 'bg-white/10 text-teal-200'
                      }`}
                    >
                      {tabCounts[t.key]}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-1 sm:flex-initial items-center justify-end gap-3 min-w-[220px]">
              {(search.trim() !== '' || tab !== 'all') && (
                <span className="text-xs text-slate-300 tabular-nums whitespace-nowrap">
                  Showing <strong className="font-bold text-white">{filtered.length}</strong> of {totalOrders}
                </span>
              )}
              <div className="relative w-full sm:w-64 md:w-72">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-300" />
                <input
                  type="text"
                  placeholder="Search batch, code, or formula..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="production-order-search h-9 w-full rounded-lg border border-white/15 bg-white/10 py-1.5 pl-9 pr-8 text-xs sm:text-sm text-white placeholder:text-slate-300/75 transition-colors focus:border-teal-400 focus:bg-white/15 focus:outline-none focus:ring-2 focus:ring-teal-400/30"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-300 hover:bg-white/15 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="w-7 h-7 border-3 border-teal-200 border-t-teal-600 rounded-full animate-spin" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-slate-400">
            <Package className="w-10 h-10 mb-2.5 text-slate-300" />
            <p className="text-sm font-medium text-slate-600">No production orders match the current filter</p>
            {(search || tab !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setTab('all');
                }}
                className="mt-2 text-xs font-semibold text-teal-700 hover:text-teal-800 focus-visible:outline-none focus-visible:underline"
              >
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <div>
            {/* Desktop Table View */}
            <div className="hidden md:block overflow-x-auto">
              <table className="production-order-table w-full text-sm border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/80 bg-slate-50/70 text-[11px] uppercase tracking-wider text-slate-500">
                    <th scope="col" className="text-left pl-5 pr-3 py-2.5 font-semibold">Batch</th>
                    <th scope="col" className="text-left px-3 py-2.5 font-semibold">Formulation</th>
                    <th scope="col" className="text-left px-3 py-2.5 font-semibold">Line</th>
                    <th scope="col" className="text-right px-3 py-2.5 font-semibold">Output</th>
                    <th scope="col" className="text-left pl-4 pr-3 py-2.5 font-semibold">Workflow Stage</th>
                    <th scope="col" className="text-left pl-4 pr-3 py-2.5 font-semibold border-l border-slate-200/60">Sage Sync</th>
                    <th scope="col" className="text-right pl-3 pr-5 py-2.5 font-semibold">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((order) => {
                    const extRef = order.sage_mfp_external_reference?.trim();
                    const showExtRef = Boolean(extRef && extRef !== order.batch_number);
                    const mfgDateLabel = order.planned_start
                      ? format(new Date(String(order.planned_start).slice(0, 10) + 'T00:00:00'), 'dd MMM yyyy')
                      : null;
                    const operatorName = order.creator?.full_name || order.creator?.email || order.profiles?.full_name || 'Unknown user';
                    const createdLabel = order.created_at ? format(new Date(order.created_at), 'dd MMM yyyy HH:mm') : null;
                    const hasActual = Boolean(order.actual_qty && order.actual_qty > 0);
                    const displayKg = hasActual ? Number(order.actual_qty) : Number(order.planned_qty || 0);
                    const bagCountText = formatBags(displayKg, order.unit_size);
                    const bagWord = bagCountText === '1' ? 'bag' : 'bags';

                    const displayTonnes = (displayKg / 1000).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                    const opInitials = operatorName
                      .split(/\s+/)
                      .map((p) => p[0])
                      .join('')
                      .slice(0, 2)
                      .toUpperCase();

                    const lockedAfterFinanceSend = isProductionOfficer && order.status !== 'pending';

                    return (
                      <tr
                        key={order.id}
                        className="production-order-row group odd:bg-white even:bg-slate-50/50 transition-colors hover:bg-teal-50/40"
                      >
                        <td className="pl-5 pr-3 py-3.5 align-middle">
                          <div className="flex items-center gap-2">
                            <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${order.status === 'completed' ? 'bg-emerald-500' : order.status === 'in_progress' ? 'bg-cyan-500 animate-pulse' : 'bg-amber-400'}`} />
                            {lockedAfterFinanceSend ? (
                              <span
                                className="font-mono text-sm font-extrabold tracking-tight text-slate-700 tabular-nums"
                                title="Sent to Finance — locked to Finance"
                              >
                                {order.batch_number}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => openDetail(order)}
                                className="font-mono text-sm font-extrabold tracking-tight text-[#0a1829] tabular-nums hover:text-teal-700 hover:underline"
                                title={createdLabel ? `Created ${createdLabel}` : undefined}
                              >
                                {order.batch_number}
                              </button>
                            )}
                            {showExtRef && (
                              <span className="rounded-md bg-amber-50 border border-amber-200/90 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-800">
                                {extRef}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 pl-4.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                            {mfgDateLabel && <span className="font-medium">Mfg {mfgDateLabel}</span>}
                            <span className="inline-flex items-center gap-1">
                              <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-slate-200/80 text-[9px] font-extrabold text-slate-700">
                                {opInitials}
                              </span>
                              <span className="truncate max-w-[140px]">{operatorName}</span>
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-3.5 align-middle">
                          <div className="text-sm font-bold text-slate-900 leading-snug">
                            {order.formulations?.name || '—'}
                          </div>
                          <div className="mt-1 flex items-center gap-1.5">
                            <span className="inline-flex rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-slate-700">
                              {order.formulations?.code || 'N/A'}
                            </span>
                            {order.unit_size && (
                              <span className="text-[10.5px] font-medium text-slate-400">
                                {order.unit_size}kg pack
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3.5 align-middle whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/90 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700">
                            <Factory className="w-3.5 h-3.5 text-teal-600" />
                            {order.machines?.name || '—'}
                          </span>
                        </td>
                        <td className="px-3 py-3.5 align-middle text-right tabular-nums whitespace-nowrap">
                          <div className="font-mono text-sm font-black text-slate-950">
                            {displayTonnes} <span className="text-xs font-bold text-teal-700">t</span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            <strong className="font-semibold text-slate-700">{bagCountText} {bagWord}</strong> ·{' '}
                            <span className={hasActual ? 'text-teal-700 font-semibold' : 'text-slate-400'}>
                              {hasActual ? 'actual' : 'planned'}
                            </span>
                          </div>
                        </td>
                        <td className="pl-4 pr-3 py-3.5 align-middle whitespace-nowrap">
                          {renderRegisterStage(order)}
                        </td>
                        <td className="pl-4 pr-3 py-3.5 align-middle whitespace-nowrap border-l border-slate-100">
                          {renderRegisterSageSync(order)}
                        </td>
                        <td className="pl-3 pr-5 py-3.5 align-middle text-right whitespace-nowrap">
                          {lockedAfterFinanceSend ? (
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold ${
                                order.status === 'completed'
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                  : 'border-violet-200 bg-violet-50 text-violet-700'
                              }`}
                              title="Locked to Finance after Send to Finance"
                            >
                              <Lock className="w-3 h-3" />
                              {order.status === 'completed' ? 'Completed' : 'With Finance'}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => openDetail(order)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0a1829] px-3 py-1.5 text-xs font-bold text-white shadow-2xs transition-all hover:bg-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                              title={`Manage ${order.batch_number}`}
                            >
                              <Eye className="w-3.5 h-3.5 text-teal-300" />
                              Manage
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* Register Totals Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/90 px-5 py-2.5 text-xs font-semibold text-slate-600">
                <span>
                  Showing <strong className="text-slate-900">{filtered.length}</strong> batch{filtered.length === 1 ? '' : 'es'}
                </span>
                <div className="flex items-center gap-4 font-mono tabular-nums">
                  <span>
                    Bags: <strong className="text-slate-900">{totalFilteredBags.toLocaleString()}</strong>
                  </span>
                  <span>
                    Total Output:{' '}
                    <strong className="text-teal-800">
                      {(totalFilteredKg / 1000).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} t
                    </strong>
                  </span>
                </div>
              </div>
            </div>

            {/* Narrow-Screen Card View */}
            <div className="block md:hidden divide-y divide-slate-100">
              {filtered.map((order) => {
                const extRef = order.sage_mfp_external_reference?.trim();
                const showExtRef = Boolean(extRef && extRef !== order.batch_number);
                const mfgDateLabel = order.planned_start
                  ? format(new Date(String(order.planned_start).slice(0, 10) + 'T00:00:00'), 'dd MMM yyyy')
                  : null;
                const operatorName = order.creator?.full_name || order.creator?.email || order.profiles?.full_name || 'Unknown user';
                const hasActual = Boolean(order.actual_qty && order.actual_qty > 0);
                const displayKg = hasActual ? Number(order.actual_qty) : Number(order.planned_qty || 0);
                const bagCountText = formatBags(displayKg, order.unit_size);
                const bagWord = bagCountText === '1' ? 'bag' : 'bags';

                return (
                  <div key={order.id} className="p-4 space-y-2.5 bg-white hover:bg-slate-50/60 transition-colors">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-mono text-sm font-bold text-slate-950 tabular-nums">
                          {order.batch_number}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5">
                          {mfgDateLabel && <span>Mfg {mfgDateLabel}</span>}
                          {mfgDateLabel && showExtRef && <span aria-hidden="true" className="text-slate-300">·</span>}
                          {showExtRef && <span className="font-mono text-[11px] text-slate-600">Ref {extRef}</span>}
                        </div>
                      </div>
                      <div className="text-right tabular-nums shrink-0">
                        <div className="text-sm font-bold text-slate-900">
                          {bagCountText} {bagWord}
                        </div>
                        <div className="text-xs text-slate-500">
                          {displayKg.toLocaleString()} kg · <span className={hasActual ? 'text-teal-700 font-medium' : 'text-slate-400'}>{hasActual ? 'actual' : 'planned'}</span>
                        </div>
                      </div>
                    </div>

                    <div>
                      <div className="text-sm font-semibold text-slate-900">
                        {order.formulations?.name || 'Production Batch'}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        <span className="font-mono">{order.formulations?.code || 'N/A'}</span>
                        <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                        <span>{order.machines?.name || 'Main Plant'}</span>
                        <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                        <span>{operatorName}</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                      <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                        {renderRegisterStage(order)}
                        <span className="h-3.5 w-px bg-slate-200" aria-hidden="true" />
                        {renderRegisterSageSync(order)}
                      </div>
                      {isProductionOfficer && order.status !== 'pending' ? (
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold shrink-0 ${
                            order.status === 'completed'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : 'border-violet-200 bg-violet-50 text-violet-700'
                          }`}
                        >
                          <Lock className="w-3 h-3" />
                          {order.status === 'completed' ? 'Completed' : 'With Finance'}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => openDetail(order)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 shrink-0"
                        >
                          <Eye className="w-3.5 h-3.5 text-slate-500" />
                          Manage
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Create Order Modal */}
      <Dialog
        open={showCreate && minimizedModal !== 'create'}
        onOpenChange={(open) => {
          if (!open) setShowCreate(false);
        }}
      >
        <DialogContent
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => {
            e.preventDefault();
            setMinimizedModal('create');
          }}
          className="max-w-[1140px] w-[96vw] h-[90vh] max-h-[900px] p-0 sm:!max-w-[1140px] flex flex-col overflow-hidden rounded-2xl border border-slate-800 shadow-2xl [&>button.absolute]:hidden"
        >
          <div className="shrink-0 relative overflow-hidden border-b border-slate-800 bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] text-white px-6 py-4">
            <div className="pointer-events-none absolute -right-16 -top-16 h-40 w-40 rounded-full bg-teal-500/15 blur-2xl" />
            <div className="relative flex items-center justify-between pr-20">
              <div className="flex items-center gap-3.5">
                <div className="w-11 h-11 bg-gradient-to-br from-teal-500 to-emerald-600 rounded-xl flex items-center justify-center shadow-lg shadow-teal-950/50 border border-white/15">
                  <Factory className="w-5 h-5 text-white" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="border border-[#f39200]/70 bg-[#f39200]/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#ffc36b]">
                      Batch Setup
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/10 text-emerald-300 border border-white/15 font-semibold">
                      Draft
                    </span>
                  </div>
                  <h2 className="mt-1 text-lg font-extrabold tracking-tight text-white">New Production Order</h2>
                  <p className="text-slate-300 text-xs">Choose the approved formula, production line, batch size, and packaging SKU.</p>
                </div>
              </div>
            </div>
            <div className="absolute top-3.5 right-3.5 flex items-center gap-1.5 z-10">
              <button
                type="button"
                onClick={() => setMinimizedModal('create')}
                className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 border border-white/15 flex items-center justify-center transition-colors"
                title="Minimize form"
                aria-label="Minimize form"
              >
                <Minimize2 className="w-4 h-4 text-slate-200" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setMinimizedModal(null);
                  setShowCreate(false);
                }}
                className="w-8 h-8 rounded-lg bg-white/10 hover:bg-rose-500/80 border border-white/15 flex items-center justify-center transition-colors"
                title="Close"
                aria-label="Close"
              >
                <X className="w-4 h-4 text-white" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-5 bg-slate-50 space-y-4">
          {workflowError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl">
              <div className="flex items-center gap-2 text-red-800">
                <AlertCircle className="w-4 h-4" />
                <span className="text-sm font-medium">{workflowError}</span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-2xl border border-slate-800 bg-[#0d2137] px-5 py-3.5 text-sm shadow-sm">
            <div className="flex items-center justify-between sm:block">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">Actual Output</span>
              <strong className="text-base font-extrabold text-white font-mono tabular-nums">{Number(form.planned_qty || 0).toLocaleString()} kg</strong>
            </div>
            <div className="flex items-center justify-between sm:block sm:border-l sm:border-white/10 sm:pl-4">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">Actual Bags</span>
              <strong className="text-base font-extrabold text-emerald-300 font-mono tabular-nums">{Math.ceil(Number(form.planned_qty || 0) / (parseInt(form.unit_size, 10) || 50) || 0).toLocaleString()} × {form.unit_size || 50} kg</strong>
            </div>
            <div className="flex items-center justify-between sm:block sm:border-l sm:border-white/10 sm:pl-4">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">Formula BOM Lines</span>
              <strong className="text-base font-extrabold text-[#ffc36b] font-mono tabular-nums">{bomPreview.length}</strong>
            </div>
          </div>

          {/* Core Order Setup Card */}
          <div className="border border-slate-200/90 bg-white p-5 space-y-4 rounded-2xl shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-lg bg-[#0c1b2a] text-white flex items-center justify-center font-bold text-xs">1</div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Batch Details</h3>
                  <p className="text-[11px] text-slate-400">Core Sage manufacturing identity, quantity, and packaging</p>
                </div>
              </div>
              <span className="text-[11px] font-bold text-teal-800 bg-teal-50 px-3 py-1 rounded-full border border-teal-200/80">
                Auto-Sequenced from Sage
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className={labelCls}>Batch Sequence #</label>
                <div className="relative">
                  <input
                    type="text"
                    value={form.batch_number}
                    onChange={(e) => setForm({ ...form, batch_number: e.target.value })}
                    className={`${inputCls} font-mono font-bold bg-slate-50 text-teal-900 border-teal-300`}
                    required
                    readOnly
                  />
                  <div className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-teal-600 bg-teal-100 px-2 py-0.5 rounded">
                    LOCKED
                  </div>
                </div>
              </div>

              <div>
                <label className={labelCls}>Production Formula *</label>
                {(() => {
                  const dailyActiveFormulations = formulations.filter(
                    f => f.status === 'active' && !!f.approved_by && (f as any).is_daily_active === true
                  );

                  return (
                    <div>
                      <SearchableSelect
                        value={form.formulation_id}
                        onChange={(val) => onFormulationChange(val)}
                        title="Production Formula Catalogue"
                        placeholder="Search & select formula..."
                        searchPlaceholder="Search formula name, BOM code or Sage code..."
                        emptyMessage="No active formulas match your search"
                        className="py-2 font-bold text-slate-900 border-slate-300"
                        options={dailyActiveFormulations.map((f) => ({
                          value: f.id,
                          code: f.code,
                          label: f.name,
                          sublabel: f.category || 'Active BOM',
                          unit: `v${f.version}`,
                          group: f.category || 'Active Formulas',
                          keywords: `${(f as any).sage_code || ''} v${f.version}`,
                        }))}
                      />
                      {dailyActiveFormulations.length === 0 && (
                        <div className="mt-2 p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 space-y-1">
                          <p className="font-bold">🔒 No Formulations Currently Active for Today</p>
                          <p>Finance (Jonga) has not activated any BOM versions on the Formulations page for today's run. Please ask Finance to set active BOMs.</p>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div>
                <label className={labelCls}>Production Line *</label>
                <select
                  value={form.machine_id}
                  onChange={(e) => setForm({ ...form, machine_id: e.target.value })}
                  className={`${inputCls} font-medium ${!form.machine_id ? 'border-amber-300 bg-amber-50/50' : 'border-slate-300'}`}
                  required
                >
                  <option value="">Select production line (required)</option>
                  {productionLines.map((m) => (
                    <option key={m.id} value={m.id}>{m.code} — {m.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className={labelCls}>Actual Output (Bags) *</label>
                <div className="relative">
                  <input
                    type="number"
                    step="1"
                    min="1"
                    value={form.planned_bags || ''}
                    onChange={(e) => {
                      const plannedBags = parseFloat(e.target.value) || 0;
                      setForm({ ...form, planned_bags: plannedBags, planned_qty: kgFromBags(plannedBags, form.unit_size), unit: 'kg' });
                    }}
                    className={`${inputCls} font-mono font-bold text-base pr-16`}
                    required
                  />
                  <div className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500">
                    bags
                  </div>

                </div>
                <p className="mt-1 text-[11px] text-slate-500">Sage stock quantity: {Number(form.planned_qty || 0).toLocaleString()} kg</p>
              </div>

              <div>
                <label className={labelCls}>Sage / Stock Unit</label>
                <div className={`${inputCls} bg-slate-50 text-slate-600`}>Kilograms (stored automatically)</div>
              </div>

              <div>
                <label className={labelCls}>Bag Unit Size (kg)</label>
                <select
                  value={form.unit_size}
                  onChange={(e) => {
                    const unitSize = e.target.value;
                    setForm({ ...form, unit_size: unitSize, planned_qty: kgFromBags(form.planned_bags, unitSize), unit: 'kg' });
                  }}
                  className={`${inputCls} font-bold`}
                >
                  <option value="50">50 kg Bag</option>
                  <option value="40">40 kg Bag</option>
                  <option value="25">25 kg Bag</option>
                  <option value="20">20 kg Bag</option>
                  <option value="10">10 kg Bag</option>
                  <option value="5">5 kg Bag</option>
                </select>
              </div>

              <div>
                <label className={labelCls}>Manufacture Date *</label>
                <input
                  type="date"
                  value={form.planned_start}
                  onChange={(e) => setForm({ ...form, planned_start: e.target.value })}
                  className={`${inputCls} font-medium`}
                  required
                />
                <p className="mt-1 text-[11px] text-slate-500">Used as the Sage posting date (for catch-up runs)</p>
              </div>

              <div>
                <label className={labelCls}>External Reference</label>
                <input
                  type="text"
                  maxLength={50}
                  value={form.sage_mfp_external_reference}
                  onChange={(e) => setForm({ ...form, sage_mfp_external_reference: e.target.value })}
                  placeholder="Optional — reused refs auto-number (-2, -3) for Sage"
                  className={`${inputCls} font-mono`}
                />
              </div>

              <div>
                <label className={labelCls}>Description</label>
                <input
                  type="text"
                  maxLength={50}
                  value={form.sage_mfp_description}
                  onChange={(e) => setForm({ ...form, sage_mfp_description: e.target.value })}
                  placeholder="e.g. Broiler Finisher Pellets 50kg"
                  className={inputCls}
                />
              </div>
            </div>

            {selectedFormulation && (
              <div className={`rounded-lg border p-3.5 transition-colors ${
                bomPackaging.length > 0 || selectedPackagingCode
                  ? 'border-teal-200 bg-white'
                  : 'border-amber-300 bg-amber-50/90'
              }`}>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2">
                    <Package className="w-4 h-4 text-teal-700" />
                    <span className="text-xs font-bold uppercase tracking-wide text-slate-800">
                      Packaging SKU * {bomPackaging.length > 0 ? `(Linked to ${selectedFormulation.code})` : `(Required for ${selectedFormulation.code})`}
                    </span>
                  </div>
                  <span className="rounded-full bg-teal-50 border border-teal-200 px-2.5 py-0.5 text-xs font-bold text-teal-800">
                    {Number(form.planned_bags || bagsFromKg(form.planned_qty, form.unit_size)).toLocaleString()} bags
                  </span>
                </div>
                {bomPackaging.length > 0 ? (
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {bomPackaging.map((item: any) => {
                      const expectedQty = (Number(item.expected_qty_per_tonne || 0) / 1000) * Number(form.planned_qty || 0);
                      return (
                        <div key={item.id} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                          <p className="font-bold text-slate-800">{item.item_code} — {item.description}</p>
                          <p className="mt-0.5 text-slate-600">Expected: <strong>{expectedQty.toFixed(4)} {item.unit}</strong></p>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <SearchableSelect
                      value={selectedPackagingCode}
                      onChange={(val) => setSelectedPackagingCode(val)}
                      title="Packaging Bag Catalogue"
                      placeholder="Search & select Packaging SKU (required)..."
                      searchPlaceholder="Search bag code or description (e.g. PAS0050, Starter 50kg)..."
                      emptyMessage="No matching packaging bags found"
                      className={`py-2 font-semibold ${!selectedPackagingCode ? 'border-amber-400 bg-white' : 'border-teal-300'}`}
                      options={availablePackagingOptions.map((opt) => ({
                        value: opt.code,
                        code: opt.code,
                        label: opt.name,
                        unit: 'bags',
                        group: 'Packaging',
                      }))}
                    />
                    {!selectedPackagingCode && (
                      <p className="text-[11px] font-medium text-amber-800">
                        Pick the bag SKU for this batch before clicking Create Order.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Hard Pre-Write Pack-Size & Packaging Mismatch Alert */}
            {(() => {
              const packErrors = getCreatePackMismatchErrors();
              if (packErrors.length === 0) return null;
              return (
                <div role="alert" className="rounded-xl border-2 border-rose-300 bg-rose-50 px-4 py-3 text-rose-900 shadow-xs">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="h-5 w-5 shrink-0 text-rose-600 mt-0.5" />
                    <div className="space-y-1 text-xs">
                      <p className="font-extrabold uppercase tracking-wide text-rose-800">
                        Pack-Size / Packaging Mismatch — Blocked Before Sage
                      </p>
                      {packErrors.map((errMsg, idx) => (
                        <p key={idx} className="font-semibold leading-relaxed text-rose-900">• {errMsg}</p>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>

          <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
            <button type="button" aria-expanded={showOptionalSchedule} onClick={() => setShowOptionalSchedule((shown) => !shown)} className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors hover:bg-slate-50">
              <span>
                <span className="block text-sm font-semibold text-slate-900">Schedule &amp; crew</span>
                <span className="mt-0.5 block text-xs text-slate-500">Optional. Add a shift, operator, dates or crew size.</span>
              </span>
              <span className="text-xs font-semibold text-teal-700">{showOptionalSchedule ? 'Hide details' : 'Add details'}</span>
            </button>
            {showOptionalSchedule && <div className="grid grid-cols-1 gap-4 border-t border-teal-200 px-4 py-4 md:grid-cols-3">
              <div>
                <label className={labelCls}>Priority</label>
                <select
                  value={form.priority}
                  onChange={(e) => setForm({ ...form, priority: e.target.value as any })}
                  className={inputCls}
                >
                  <option value="normal">Normal Priority</option>
                  <option value="high">High Priority</option>
                  <option value="urgent">Urgent</option>
                  <option value="low">Low Priority</option>
                </select>
              </div>

              <div>
                <label className={labelCls}>Plant Operator</label>
                <select
                  value={form.operator_id}
                  onChange={(e) => setForm({ ...form, operator_id: e.target.value })}
                  className={inputCls}
                >
                  <option value="">Select operator</option>
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>{p.full_name || p.email}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className={labelCls}>Shift</label>
                <select
                  value={form.shift}
                  onChange={(e) => setForm({ ...form, shift: e.target.value })}
                  className={inputCls}
                >
                  <option value="Day Shift">Day Shift (07:00 – 17:00)</option>
                  <option value="Night Shift">Night Shift (17:00 – 05:00)</option>
                </select>
              </div>

              <div>
                <label className={labelCls}>Planned Start Date</label>
                <input
                  type="date"
                  value={form.planned_start}
                  onChange={(e) => setForm({ ...form, planned_start: e.target.value })}
                  className={inputCls}
                />
              </div>

              <div>
                <label className={labelCls}>Planned End Date</label>
                <input
                  type="date"
                  value={form.planned_end}
                  onChange={(e) => setForm({ ...form, planned_end: e.target.value })}
                  className={inputCls}
                />
              </div>

              <div>
                <label className={labelCls}>Labour Force (Crew)</label>
                <input
                  type="number"
                  min="0"
                  value={form.labour_force}
                  onChange={(e) => setForm({ ...form, labour_force: e.target.value })}
                  className={inputCls}
                  placeholder="e.g. 5 workers"
                />
              </div>
            </div>}
          </div>

          {bomPreview.length > 0 && selectedFormulation && (
            <div className="space-y-3 rounded-2xl border border-slate-200/90 bg-white shadow-xs p-5">
              {(() => {
                const premixLines = bomPreview.filter((ingredient: any) =>
                  /premix/i.test(`${ingredient.code || ''} ${ingredient.name || ''}`)
                );
                const premixKg = premixLines.reduce((sum: number, ingredient: any) =>
                  sum + ((Number(ingredient.quantity) || 0) / Number(selectedFormulation.batch_size || 1)) * Number(form.planned_qty || 0), 0
                );
                return (
              <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-teal-600" />
                  <h3 className="text-sm font-semibold text-slate-800">BOM Preview — Scaled to Actual Quantity</h3>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => window.open(`${window.location.pathname}#/formulations?editId=${encodeURIComponent(selectedFormulation.id)}`, '_blank', 'noopener,noreferrer')}
                    className="inline-flex items-center gap-1.5 rounded-md border border-teal-300 bg-white px-2.5 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-50"
                    title="Open this formula in a new tab to edit it"
                  >
                    <SquarePen className="h-3.5 w-3.5" /> Edit formula
                  </button>
                  {premixLines.length > 0 && (
                    <Badge className="bg-fuchsia-100 text-fuchsia-800 border border-fuchsia-200 text-[11px]">
                      Premix: {premixKg.toFixed(2)} kg
                    </Badge>
                  )}
                  <Badge variant="outline" className="text-[11px] border-teal-300 text-teal-700">{selectedFormulation.code} · {selectedFormulation.name}</Badge>
                </div>
              </div>
                );
              })()}
              <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
                <div className="overflow-x-auto max-h-96 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-teal-50 sticky top-0">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium text-slate-700">#</th>
                        <th className="px-3 py-2 text-left font-medium text-slate-700">Code</th>
                        <th className="px-3 py-2 text-left font-medium text-slate-700">Ingredient Name</th>
                        <th className="px-3 py-2 text-right font-medium text-slate-700">BOM %</th>
                        <th className="px-3 py-2 text-right font-medium text-slate-700">Per Bag</th>
                        <th className="px-3 py-2 text-right font-medium text-slate-700">Actual Quantity</th>
                        <th className="px-3 py-2 text-right font-medium text-slate-700">Unit Cost</th>
                        <th className="px-3 py-2 text-right font-medium text-slate-700">Cost / Bag</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {bomPreview.map((ing: any) => {
                        const bagSize = bagSizeKg(form.unit_size, 50);
                        const qtyPerBag = (Number(ing.quantity) / Number(selectedFormulation.batch_size || 1)) * bagSize;
                        // BOM preview cost is quoted per bag: ingredient kg per bag × unit cost.
                        const lineTotal = qtyPerBag * ing.unitCost;
                        const isPremix = /premix/i.test(`${ing.code || ''} ${ing.name || ''}`);
                        return (
                          <tr key={ing.index} className={`hover:bg-slate-50 ${isPremix ? 'bg-fuchsia-50/60' : ''}`}>
                            <td className="px-3 py-2 text-slate-600">{ing.index}</td>
                            <td className="px-3 py-2 font-medium text-slate-800">{ing.code}</td>
                            <td className="px-3 py-2 text-slate-700">
                              <span className="inline-flex items-center gap-2">
                                {ing.name}
                                {isPremix && <Badge className="bg-fuchsia-100 text-fuchsia-800 border border-fuchsia-200 text-[10px] px-1.5 py-0">Premix</Badge>}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right text-slate-600">{ing.isPackaging ? 'Packaging' : `${ing.bomPercent.toFixed(2)}%`}</td>
                            <td className="px-3 py-2 text-right font-medium text-teal-700">{qtyPerBag.toFixed(4)} {ing.unit}</td>
                            <td className="px-3 py-2 text-right font-medium text-teal-700">{((Number(ing.quantity) / Number(selectedFormulation.batch_size || 1)) * form.planned_qty).toFixed(3)} {ing.unit}</td>
                            <td className="px-3 py-2 text-right text-slate-600">{ing.unitCost > 0 ? `$${ing.unitCost.toFixed(4)}` : 'Not costed'}</td>
                            <td className="px-3 py-2 text-right font-medium text-slate-800">{ing.unitCost > 0 ? `$${lineTotal.toFixed(4)}` : 'Not costed'}</td>
                          </tr>
                        );
                      })}
                      <tr className="bg-teal-50 font-medium">
                        <td colSpan={4} className="px-3 py-2 text-right text-slate-700">Total:</td>
                        <td className="px-3 py-2 text-right text-teal-800">{bomPreview.filter(ing => !ing.isPackaging).reduce((sum, ing) => sum + Number(ing.quantity) / Number(selectedFormulation.batch_size || 1) * bagSizeKg(form.unit_size), 0).toFixed(2)} kg</td>
                        <td className="px-3 py-2 text-right text-teal-800">{bomPreview.filter(ing => !ing.isPackaging).reduce((sum, ing) => sum + Number(ing.quantity) / Number(selectedFormulation.batch_size || 1) * form.planned_qty, 0).toFixed(3)} kg</td>
                        <td colSpan={2} className="px-3 py-2 text-right text-slate-800">
                          {bomPreview.some(ing => !(ing.unitCost > 0)) ? 'Not costed' : `$${bomPreview.reduce((sum: number, ing: any) => {
                            const qtyPerBag = (Number(ing.quantity) / Number(selectedFormulation.batch_size || 1)) * bagSizeKg(form.unit_size, 50);
                            return sum + (qtyPerBag * ing.unitCost);
                          }, 0).toFixed(4)}`}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
              
              {/* Summary Stats */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {(() => {
                  const costPerBag = bomPreview.reduce((sum: number, ing: any) => {
                    const qtyPerBag = (Number(ing.quantity) / Number(selectedFormulation.batch_size || 1)) * bagSizeKg(form.unit_size, 50);
                    return sum + (qtyPerBag * ing.unitCost);
                  }, 0);
                  const bagSize = bagSizeKg(form.unit_size);
                  const costsComplete = bomPreview.every(ing => ing.unitCost > 0);
                  const numBags = Math.ceil(form.planned_qty / bagSize);
                  const costPerKg = bagSize > 0 ? costPerBag / bagSize : 0;
                  
                  return (
                    <>
                      <div className="p-3 bg-green-50 border border-green-200 rounded-lg">
                        <div className="text-xs font-medium text-green-700 mb-1">Expected Output</div>
                        <div className="text-sm font-semibold text-green-900">{form.planned_qty.toFixed(2)} kg</div>
                        <div className="text-xs text-green-600 mt-1">{numBags} × {bagSize}kg bags</div>
                      </div>
                      <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg">
                        <div className="text-xs font-medium text-blue-700 mb-1">Cost per Bag</div>
                        <div className="text-sm font-semibold text-blue-900">{costsComplete ? `$${costPerBag.toFixed(2)}` : 'Not costed'}</div>
                      </div>
                      <div className="p-3 bg-purple-50 border border-purple-200 rounded-lg">
                        <div className="text-xs font-medium text-purple-700 mb-1">Cost per kg</div>
                        <div className="text-sm font-semibold text-purple-900">{costsComplete ? `$${costPerKg.toFixed(2)}` : 'Not costed'}</div>
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>
          )}
          </div>

          <div className="shrink-0 flex items-center justify-between gap-2 border-t border-slate-200 bg-white px-6 py-3.5">
            <button
              type="button"
              onClick={() => setMinimizedModal('create')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
            >
              <Minimize2 className="w-3.5 h-3.5" />
              Minimize
            </button>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setMinimizedModal(null);
                  setShowCreate(false);
                }}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-xl hover:bg-slate-50 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={createOrder}
                disabled={saving || !form.machine_id || !form.formulation_id || !(form.planned_qty > 0) || (bomPackaging.length === 0 && !selectedPackagingCode) || getCreatePackMismatchErrors().length > 0}
                className="inline-flex items-center gap-2 px-5 py-2 text-sm font-bold text-white bg-[#f39200] hover:bg-[#e08500] rounded-xl shadow-sm transition-colors disabled:opacity-50"
              >
                {saving ? 'Creating...' : 'Create & Open Batch'}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Edit Quantity Modal */}
      <Dialog open={showEditQty} onOpenChange={setShowEditQty}>
        <DialogContent className="max-w-md">
          <h3 className="text-lg font-semibold mb-4">Edit Production Quantity</h3>
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Current Quantity</label>
              <div className="text-lg font-bold text-slate-800">{selected?.planned_qty?.toLocaleString()} kg</div>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">New Quantity (kg)</label>
              <input
                type="number"
                value={editQtyForm.planned_qty}
                onChange={(e) => setEditQtyForm({ planned_qty: Number(e.target.value) })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                min="1"
              />
              <p className="text-xs text-slate-500 mt-1">BOM quantities will be recalculated proportionally</p>
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-6">
            <button
              onClick={() => setShowEditQty(false)}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              onClick={handleEditQuantity}
              disabled={saving}
              className="px-4 py-2 text-sm font-semibold text-white bg-teal-600 rounded-lg hover:bg-teal-700 disabled:opacity-50"
            >
              {saving ? 'Updating...' : 'Update Quantity'}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showFinishedGoodsTransfer} onOpenChange={setShowFinishedGoodsTransfer}>
        <DialogContent className="max-w-xl w-[95vw] p-0 overflow-hidden rounded-2xl border border-slate-800 shadow-2xl [&>button.absolute]:hidden">
          <div className="relative overflow-hidden bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-4 text-white border-b border-slate-800">
            <div className="pointer-events-none absolute -right-14 -top-14 h-36 w-36 rounded-full bg-teal-500/15 blur-2xl" />
            <div className="relative flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-teal-500 to-emerald-600 flex items-center justify-center shadow-lg shadow-teal-950/50 border border-white/15 shrink-0">
                  <Truck className="w-5 h-5 text-white" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="border border-[#f39200]/70 bg-[#f39200]/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#ffc36b]">
                      FG Handover
                    </span>
                    <span className={`text-[11px] px-2 py-0.5 rounded-full border font-semibold ${
                      financeTransferReview?.status === 'failed'
                        ? 'bg-rose-500/20 text-rose-200 border-rose-400/30'
                        : financeTransferReview
                          ? 'bg-sky-500/20 text-sky-200 border-sky-400/30'
                          : 'bg-white/10 text-emerald-300 border-white/15'
                    }`}>
                      {financeTransferReview?.status === 'failed'
                        ? 'Retry Required'
                        : financeTransferReview
                          ? 'Step 2 · Finance Release'
                          : 'Step 1 · Physical Count'}
                    </span>
                  </div>
                  <h2 className="mt-1 text-lg font-extrabold tracking-tight text-white">Transfer Finished Goods</h2>
                  <p className="text-xs text-slate-300 truncate">
                    <span className="font-mono font-bold text-teal-300">{selected?.batch_number}</span>
                    <span className="mx-1.5 text-slate-500">·</span>
                    <span>{selected?.formulations?.name || 'Finished goods'}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowFinishedGoodsTransfer(false)}
                className="w-8 h-8 rounded-lg bg-white/10 hover:bg-rose-500/80 border border-white/15 flex items-center justify-center transition-colors shrink-0"
                aria-label="Close"
              >
                <X className="w-4 h-4 text-white" />
              </button>
            </div>

            {/* Route Strip */}
            <div className="relative mt-3.5 grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-xl border border-white/10 bg-black/20 px-3.5 py-2.5 text-xs">
              <div className="min-w-0">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">From Source</span>
                <span className="font-semibold text-white truncate block">Production <span className="font-mono text-teal-300">PD (19)</span></span>
              </div>
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-teal-500/20 border border-teal-400/30 text-teal-300">
                <ArrowRight className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0 text-right">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">To Destination</span>
                <span className="font-semibold text-white truncate block">Dispatch <span className="font-mono text-emerald-300">DEB (17)</span></span>
              </div>
            </div>
          </div>

          <div className="p-5 bg-slate-50/90 space-y-4">
            {/* Batch & Stock Summary Strip */}
            {(() => {
              const packKg = bagSizeKg(selected?.unit_size);
              const actualKg = Number(selected?.actual_qty || 0);
              const actualBags = Number(selected?.actual_bags || bagsFromKg(actualKg, selected?.unit_size));
              const plannedKg = Number(selected?.planned_qty || 0);
              const yieldPct = plannedKg > 0 ? Math.round((actualKg / plannedKg) * 100) : 100;
              const skuCode = selected?.formulations?.sage_code || selected?.formulations?.code || 'FG';
              const step1Done = Boolean(financeTransferReview);

              return (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="rounded-xl border border-slate-200/90 bg-white px-4 py-3 shadow-2xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Product SKU</span>
                        <span className="rounded bg-teal-50 border border-teal-200 px-1.5 py-0.5 font-mono text-[10px] font-bold text-teal-800">{skuCode}</span>
                      </div>
                      <div className="mt-1.5 flex items-baseline gap-1.5">
                        <strong className="text-base font-extrabold text-slate-900 font-mono tabular-nums">{packKg} kg</strong>
                        <span className="text-xs text-slate-500">per bag</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-400 truncate">{selected?.machines?.name || 'Main Plant'}</p>
                    </div>

                    <div className="rounded-xl border border-slate-200/90 bg-white px-4 py-3 shadow-2xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Production Stock</span>
                        <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5 tabular-nums">{yieldPct}% yield</span>
                      </div>
                      <div className="mt-1.5 flex items-baseline gap-1.5">
                        <strong className="text-lg font-extrabold text-slate-900 font-mono tabular-nums">{actualKg.toLocaleString()}</strong>
                        <span className="text-xs font-semibold text-slate-500">kg</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-400 tabular-nums">Planned: {plannedKg.toLocaleString()} kg</p>
                    </div>

                    <div className="rounded-xl border border-slate-200/90 bg-white px-4 py-3 shadow-2xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Packed Stock</span>
                        <Package className="w-3.5 h-3.5 text-teal-600" />
                      </div>
                      <div className="mt-1.5 flex items-baseline gap-1.5">
                        <strong className="text-lg font-extrabold text-teal-700 font-mono tabular-nums">{actualBags.toLocaleString()}</strong>
                        <span className="text-xs font-semibold text-slate-500">{actualBags === 1 ? 'bag' : 'bags'}</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-400">Available in PD (19)</p>
                    </div>
                  </div>

                  {/* 2-Step Handover Progress */}
                  <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-slate-200/90 bg-white p-2.5 shadow-2xs">
                    <div className={`flex items-center gap-2.5 rounded-lg px-3 py-2 border ${
                      step1Done ? 'border-emerald-200 bg-emerald-50/70' : 'border-teal-200 bg-teal-50/70'
                    }`}>
                      <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold ${
                        step1Done ? 'bg-emerald-600 text-white' : 'bg-teal-600 text-white'
                      }`}>
                        {step1Done ? <Check className="w-3.5 h-3.5" /> : '1'}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 truncate">Production Count</div>
                        <div className="text-[10px] font-medium text-slate-500 truncate">{step1Done ? 'Physically verified' : 'Confirming PD stock'}</div>
                      </div>
                    </div>

                    <div className={`flex items-center gap-2.5 rounded-lg px-3 py-2 border ${
                      step1Done ? 'border-sky-200 bg-sky-50/70' : 'border-slate-200/80 bg-slate-50/70'
                    }`}>
                      <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold ${
                        step1Done ? 'bg-sky-600 text-white' : 'bg-slate-200 text-slate-600'
                      }`}>
                        2
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 truncate">Finance Release</div>
                        <div className="text-[10px] font-medium text-slate-500 truncate">{step1Done ? 'Posts WTrf to Sage DEB' : 'Awaiting handover'}</div>
                      </div>
                    </div>
                  </div>

                  {/* Physical Count Reconciliation Card */}
                  {(() => {
                    const handoverKg = Number(finishedGoodsTransferQty || 0);
                    const handoverBags = Number(finishedGoodsVerifiedBags || 0);
                    const expectedBags = bagsFromKg(handoverKg, selected?.unit_size);
                    const kgDiff = Math.round((handoverKg - actualKg) * 1000) / 1000;
                    const bagDiff = Math.round((handoverBags - expectedBags) * 1000) / 1000;
                    const isExact = handoverKg > 0 && kgDiff === 0 && bagDiff === 0;

                    return (
                      <div className="rounded-xl border border-slate-200/90 bg-white overflow-hidden shadow-2xs">
                        <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2.5">
                          <div className="flex items-center gap-2">
                            <ClipboardList className="w-4 h-4 text-teal-700" />
                            <span className="text-xs font-extrabold uppercase tracking-wider text-slate-700">Physical Count Reconciliation</span>
                          </div>
                          <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold tabular-nums ${
                            isExact
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : 'border-amber-200 bg-amber-50 text-amber-800'
                          }`}>
                            {isExact ? (
                              <>
                                <CheckCircle2 className="w-3 h-3" /> Exact Match
                              </>
                            ) : (
                              <>
                                <AlertTriangle className="w-3 h-3" /> Variance ({kgDiff >= 0 ? `+${kgDiff}` : kgDiff} kg)
                              </>
                            )}
                          </span>
                        </div>

                        <div className="p-4 space-y-3.5">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                            <div>
                              <label className={labelCls}>Physical kg for handover</label>
                              <div className="relative">
                                <input
                                  type="number"
                                  min="0.001"
                                  step="0.001"
                                  value={finishedGoodsTransferQty}
                                  onChange={(event) => setFinishedGoodsTransferQty(event.target.value)}
                                  className={`${inputCls} pr-10 font-mono font-bold tabular-nums disabled:bg-slate-50 disabled:text-slate-600`}
                                  disabled={Boolean(financeTransferReview)}
                                />
                                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-400">kg</span>
                              </div>
                            </div>
                            <div>
                              <label className={labelCls}>Physical bag count</label>
                              <div className="relative">
                                <input
                                  type="number"
                                  min="0.001"
                                  step="0.001"
                                  value={finishedGoodsVerifiedBags}
                                  onChange={(event) => setFinishedGoodsVerifiedBags(event.target.value)}
                                  className={`${inputCls} pr-12 font-mono font-bold tabular-nums disabled:bg-slate-50 disabled:text-slate-600`}
                                  disabled={Boolean(financeTransferReview)}
                                />
                                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-400">bags</span>
                              </div>
                              <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
                                Expected at {packKg} kg/bag: <strong className="font-semibold text-slate-700">{expectedBags.toLocaleString()}</strong> {expectedBags === 1 ? 'bag' : 'bags'}
                              </p>
                            </div>
                          </div>

                          <div>
                            <label className={labelCls}>Count-sheet, pallet, or variance reference</label>
                            <textarea
                              value={finishedGoodsTransferNotes}
                              onChange={(event) => setFinishedGoodsTransferNotes(event.target.value)}
                              rows={2}
                              className={`${inputCls} resize-none disabled:bg-slate-50 disabled:text-slate-600`}
                              placeholder="Optional traceability note (e.g. count sheet #, pallet ref, or variance reason)"
                              disabled={Boolean(financeTransferReview)}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </>
              );
            })()}

            {/* Verification Confirmation */}
            {financeTransferReview ? (
              <label className="flex items-start gap-3 rounded-xl border border-sky-200 border-l-4 border-l-sky-600 bg-sky-50/90 p-3.5 text-xs font-semibold text-sky-950 cursor-pointer hover:bg-sky-50 transition-colors">
                <input
                  type="checkbox"
                  checked={financeTransferVerified}
                  onChange={(event) => setFinanceTransferVerified(event.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-sky-300 text-teal-600 focus:ring-teal-600"
                />
                <span className="leading-relaxed">
                  {financeTransferReview?.status === 'failed'
                    ? 'Finance confirms the physical handover remains correct and authorizes a retry of the same Sage PD to DEB transfer.'
                    : 'Finance confirms this physical handover agrees with the completed production quantity and authorizes Sage posting from PD to DEB.'}
                </span>
              </label>
            ) : (
              <label className="flex items-start gap-3 rounded-xl border border-amber-200/90 border-l-4 border-l-amber-500 bg-amber-50/80 p-3.5 text-xs font-semibold text-amber-950 cursor-pointer hover:bg-amber-50 transition-colors">
                <input
                  type="checkbox"
                  checked={productionTransferVerified}
                  onChange={(event) => setProductionTransferVerified(event.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-amber-300 text-teal-600 focus:ring-teal-600"
                />
                <span className="leading-relaxed">
                  Production confirms the physical stock above is on hand in <span className="font-mono font-bold">PD</span> and ready for Finance verification before Sage posting.
                </span>
              </label>
            )}
          </div>

          <div className="px-6 py-3.5 bg-white border-t border-slate-200 flex items-center justify-between gap-3">
            <span className="text-[11px] font-medium text-slate-400 hidden sm:inline">
              Sage WTrf · PD → DEB
            </span>
            <div className="flex items-center gap-2.5 ml-auto">
              <button
                type="button"
                onClick={() => setShowFinishedGoodsTransfer(false)}
                disabled={finishedGoodsTransferSaving}
                className="px-4 py-2 text-xs sm:text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-xl hover:bg-slate-50 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={financeTransferReview ? approveFinishedGoodsTransfer : finalizeProductionHandover}
                disabled={finishedGoodsTransferSaving || (financeTransferReview ? !financeTransferVerified : !productionTransferVerified)}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-bold text-white bg-teal-600 hover:bg-teal-700 rounded-xl shadow-sm transition-colors disabled:opacity-50"
              >
                <ArrowRight className="w-4 h-4" />
                {finishedGoodsTransferSaving
                  ? 'Saving...'
                  : financeTransferReview?.status === 'failed'
                    ? 'Finance Approve & Retry Sage'
                    : financeTransferReview
                      ? 'Finance Approve & Queue Sage'
                      : 'Finalize Production Handover'}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {openingDeepLink && !showDetail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#040418]/75">
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-slate-700 bg-[#0a1829] px-8 py-6 text-white shadow-2xl">
            <RefreshCw className="h-6 w-6 animate-spin text-teal-400" />
            <p className="text-sm font-bold tracking-tight">Opening Batch Workspace...</p>
          </div>
        </div>
      )}

      {/* Order Detail Modal - Persistent & Minimizable Workspace */}
      <Dialog
        open={showDetail && minimizedModal !== 'detail'}
        onOpenChange={(open) => {
          if (!open) setShowDetail(false);
        }}
      >
        <DialogContent
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => {
            e.preventDefault();
            setMinimizedModal('detail');
          }}
          className="max-w-[1280px] w-[96vw] max-h-[94vh] p-0 overflow-hidden flex flex-col rounded-2xl border border-slate-800 shadow-2xl sm:!max-w-[1280px] [&>button.absolute]:hidden"
        >
          {/* Header */}
          <div className="bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] border-b border-slate-800 text-white px-6 py-4 flex-shrink-0 relative overflow-hidden">
            <div className="pointer-events-none absolute -right-20 -top-20 h-48 w-48 rounded-full bg-teal-500/15 blur-3xl" />
            <div className="absolute top-3.5 right-3.5 flex items-center gap-1.5 z-10">
              <button
                type="button"
                onClick={() => setMinimizedModal('detail')}
                className="inline-flex items-center gap-1 px-2.5 h-8 rounded-lg bg-white/10 hover:bg-white/20 border border-white/15 text-[11px] font-semibold text-slate-200 transition-colors"
                title="Minimize batch workspace"
                aria-label="Minimize batch workspace"
              >
                <Minimize2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Minimize</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMinimizedModal(null);
                  setShowDetail(false);
                }}
                className="w-8 h-8 rounded-lg bg-white/10 hover:bg-rose-500/80 border border-white/15 flex items-center justify-center transition-colors"
                title="Close"
                aria-label="Close"
              >
                <X className="w-4 h-4 text-white" />
              </button>
            </div>
            <div className="relative flex items-center gap-4 pr-28">
              <div className="w-12 h-12 bg-gradient-to-br from-teal-500 to-emerald-600 rounded-xl flex items-center justify-center shadow-lg shadow-teal-950/50 border border-white/15 shrink-0">
                <Factory className="w-6 h-6 text-white" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="border border-[#f39200]/70 bg-[#f39200]/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#ffc36b]">
                    Batch Workspace
                  </span>
                  <h2 className="text-xl font-extrabold tracking-tight font-mono">{selected?.batch_number}</h2>
                  {selected && renderOrderStage(selected)}
                  {downtimeEntries.length > 0 && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-xs font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded-full">
                      <Clock className="w-3 h-3" />
                      {downtimeEntries.reduce((s, d) => s + Number(d.downtime_hours || 0), 0).toFixed(2)}h downtime
                    </span>
                  )}
                </div>
                <p className="text-slate-300 text-xs mt-1 truncate">
                  <span className="font-semibold text-white">{getOrderFormulationName(selected) || 'Production Order'}</span> • Line: <span className="font-semibold text-white">{selected?.machines?.name || 'Main Plant'}</span> • Bag size: {selected?.unit_size || '50'}kg
                  {((selected as any)?.creator?.full_name || (selected as any)?.operator?.full_name) && (
                    <span className="text-slate-400"> • Initiated by {(selected as any)?.creator?.full_name || (selected as any)?.operator?.full_name || (selected as any)?.creator?.email}</span>
                  )}
                </p>
              </div>
            </div>

            {/* Live 5-Stage Workflow Progress Stepper */}
            {selected && (() => {
              const stages = [
                { key: 'pending', label: '1. Created' },
                { key: 'pending_finance', label: '2. Finance Review' },
                { key: 'materials_issued', label: '3. Materials Issued' },
                { key: 'in_progress', label: '4. In Progress' },
                { key: 'completed', label: '5. Completed' },
              ];
              const currentIdx = Math.max(0, stages.findIndex((s) => s.key === selected.status));
              return (
                <div className="relative mt-3.5 pt-3 border-t border-white/10 grid grid-cols-5 gap-1.5">
                  {stages.map((stage, idx) => {
                    const isDone = idx < currentIdx || selected.status === 'completed';
                    const isCurrent = idx === currentIdx && selected.status !== 'completed';
                    return (
                      <div
                        key={stage.key}
                        className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold border transition-all ${
                          isDone
                            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                            : isCurrent
                              ? 'border-[#f39200]/70 bg-[#f39200]/20 text-white shadow-xs'
                              : 'border-white/10 bg-white/5 text-slate-400'
                        }`}
                      >
                        {isDone ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        ) : isCurrent ? (
                          <span className="w-2 h-2 rounded-full bg-[#ffc36b] animate-pulse shrink-0" />
                        ) : (
                          <span className="w-1.5 h-1.5 rounded-full bg-slate-500 shrink-0" />
                        )}
                        <span className="truncate">{stage.label}</span>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>

          {selected && (
            <div className="flex-1 overflow-y-auto bg-slate-50">
              {/* Error Banner */}
              {workflowError && (
                <div className="mx-4 mt-3 p-3 bg-red-50 border border-red-200 rounded-xl">
                  <div className="flex items-center gap-2 text-red-800">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                    <span className="text-xs font-semibold">{workflowError}</span>
                  </div>
                </div>
              )}

              {sageIssueStatus && (
                <div className={`mx-4 mt-3 p-3 border rounded-xl flex items-start gap-3 ${
                  sageIssueStatus.status === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : sageIssueStatus.status === 'failed'
                      ? 'bg-red-50 border-red-200 text-red-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}>
                  {sageIssueStatus.status === 'success' ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  ) : sageIssueStatus.status === 'failed' ? (
                    <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                  ) : (
                    <Clock className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-extrabold uppercase tracking-wide">
                      Sage Material Issue: {sageIssueStatus.status === 'success' ? 'Posted' : sageIssueStatus.status}
                    </div>
                    <div className="text-xs mt-0.5 break-words">
                      {sageIssueStatus.status === 'success' && sageIssueStatus.sage_response?.materialIssue?.reference
                        ? `Posted to Sage as ${sageIssueStatus.sage_response.materialIssue.reference} (${sageIssueStatus.sage_response.materialIssue.transactionCode || 'MFDR'}).`
                        : sageIssueStatus.message || 'Awaiting Sage bridge update.'}
                    </div>
                    {sageIssueStatus.status === 'failed' && sageIssueStatus.error_details?.message && (
                      <div className="text-[11px] mt-1 text-red-700 break-words">{sageIssueStatus.error_details.message}</div>
                    )}
                  </div>
                </div>
              )}

              {sageCompletionStatus && (
                <div className={`mx-4 mt-3 p-3 border rounded-xl flex items-start gap-3 ${
                  sageCompletionStatus.status === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : sageCompletionStatus.status === 'failed'
                      ? 'bg-red-50 border-red-200 text-red-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}>
                  {sageCompletionStatus.status === 'success' ? <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" /> : sageCompletionStatus.status === 'failed' ? <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" /> : <RefreshCw className="w-5 h-5 text-amber-600 shrink-0 mt-0.5 animate-spin" />}
                  <div className="min-w-0">
                    <div className="text-xs font-extrabold uppercase tracking-wide">Sage Finished-Goods Receipt: {sageCompletionStatus.status === 'success' ? 'Posted' : sageCompletionStatus.status === 'processing' ? 'Posting' : sageCompletionStatus.status}</div>
                    <div className="text-xs mt-0.5 break-words">{sageCompletionStatus.message || 'Waiting for Sage finished-goods posting.'}</div>
                    {sageCompletionStatus.status === 'failed' && sageCompletionStatus.error_details?.message && <div className="text-[11px] mt-1 text-red-700 break-words">{sageCompletionStatus.error_details.message}</div>}
                  </div>
                </div>
              )}

              {selectedFinishedGoodsTransfer && (
                <div className={`mx-4 mt-3 p-3 border rounded-xl flex items-start gap-3 ${
                  selectedFinishedGoodsTransfer.status === 'posted'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : selectedFinishedGoodsTransfer.status === 'failed'
                      ? 'bg-red-50 border-red-200 text-red-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}>
                  {selectedFinishedGoodsTransfer.status === 'posted' ? <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" /> : selectedFinishedGoodsTransfer.status === 'failed' ? <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" /> : <Clock className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />}
                  <div className="min-w-0">
                    <div className="text-xs font-extrabold uppercase tracking-wide">Sage Finished-Goods Transfer: {selectedFinishedGoodsTransfer.status === 'posted' ? 'Posted to DEB' : selectedFinishedGoodsTransfer.status === 'failed' ? 'Failed at PD to DEB posting' : selectedFinishedGoodsTransfer.status}</div>
                    <div className="text-xs mt-0.5 break-words">{selectedFinishedGoodsTransfer.transfer_number} - {Number(selectedFinishedGoodsTransfer.quantity).toLocaleString()} kg from Production to DEB.</div>
                    {selectedFinishedGoodsTransfer.status === 'failed' && (
                      <div className="mt-1 text-[11px] text-red-700 break-words">{selectedFinishedGoodsTransfer.sage_response?.message || 'Sage did not post this PD to DEB transfer. Finance can review and re-queue the same verified transfer.'}</div>
                    )}
                  </div>
                </div>
              )}

              {/* Quick Stats Row */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-4 bg-white border-b border-slate-200 shadow-sm">
                <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-3 text-center">
                  <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Batch Target</div>
                  <div className="text-lg font-extrabold text-slate-900 font-mono mt-0.5">{selected.planned_qty?.toLocaleString()} <span className="text-xs font-normal text-slate-500">{selected.unit}</span></div>
                </div>
                <div className="rounded-xl border border-emerald-100 bg-emerald-50/40 p-3 text-center">
                  <div className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider">Actual Output</div>
                  <div className="text-lg font-extrabold text-emerald-700 font-mono mt-0.5">{(selected.actual_qty || output.actual_qty || 0).toLocaleString()} <span className="text-xs font-normal text-emerald-600">{selected.unit}</span></div>
                </div>
                <div className="rounded-xl border border-blue-100 bg-blue-50/40 p-3 text-center">
                  <div className="text-[10px] font-bold text-blue-700 uppercase tracking-wider">Yield</div>
                  <div className="text-lg font-extrabold text-blue-700 font-mono mt-0.5">
                    {selected.planned_qty > 0 ? Math.round(((selected.actual_qty || output.actual_qty || 0) / selected.planned_qty) * 100) : 0}%
                  </div>
                </div>
                <div className="rounded-xl border border-amber-100 bg-amber-50/40 p-3 text-center">
                  <div className="text-[10px] font-bold text-amber-700 uppercase tracking-wider">Materials Issued</div>
                  <div className="text-lg font-extrabold text-amber-700 font-mono mt-0.5">{detailMaterials.filter(m => m.issued).length}/{detailMaterials.length}</div>
                </div>
                <div className="rounded-xl border border-slate-100 bg-slate-900 text-white p-3 text-center col-span-2 sm:col-span-1">
                  {(() => {
                    const postedReceipt = extractPostedSageReceipt(sageCompletionStatus);
                    const postedComp = extractPostedSageComponents(sageIssueStatus, sageCompletionStatus);
                    const preEst = computePreIssueSagePdEstimate();
                    if ((selected.status === 'pending' || selected.status === 'pending_finance') && sageIssueStatus?.status !== 'success') {
                      return (
                        <>
                          <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Est. BOM (Sage PD)</div>
                          <div className="text-sm font-extrabold text-amber-300 font-mono mt-1">
                            {preEst.lines.length > 0 && preEst.currency
                              ? formatVerifiedCurrency(preEst.total, preEst.currency)
                              : preEst.lines.some((l) => l.unitCost != null)
                                ? formatVerifiedCurrency(preEst.total, null)
                                : 'Pending sync'}
                          </div>
                        </>
                      );
                    }
                    const postedRm = postedReceipt?.componentCostDrawn
                      ?? (postedComp.components.length ? postedComp.components.reduce((s, c) => s + c.totalCost, 0) : null)
                      ?? costing.raw_material_cost;
                    const verifiedCurrency = postedReceipt?.companyCurrency || postedComp.currency;
                    return (
                      <>
                        <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Total Cost</div>
                        <div className="text-base font-extrabold text-teal-400 font-mono mt-0.5">
                          {formatVerifiedCurrency(postedRm + costing.labour_cost + costing.overhead_cost, verifiedCurrency)}
                        </div>
                      </>
                    );
                  })()}
                </div>
              </div>

              {/* Workflow Actions Bar */}
              <div className="flex items-center justify-between gap-3 px-4 py-3 bg-white border-b border-slate-200 flex-wrap">
                <div className="flex items-center gap-3">
                  {selected.status === 'pending' && (
                    <button
                      onClick={requestFinanceReview}
                      disabled={saving || confirmingAction || detailMaterials.length === 0}
                      className="inline-flex items-center gap-2 px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-extrabold shadow-sm shadow-violet-200 transition-all disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                      {saving ? 'Sending to Finance...' : 'Send BOM to Finance'}
                    </button>
                  )}
                  {selected.status === 'pending_finance' && (
                    canCompleteManufacture ? (
                      <button
                        onClick={() => (allIngredientsIssued() ? updateStatus('materials_issued') : bulkIssueMaterials())}
                        disabled={saving || confirmingAction || detailMaterials.length === 0 || (!allIngredientsIssued() && !allMaterialsAvailable())}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-500 hover:bg-emerald-600 text-white rounded-xl text-xs font-extrabold shadow-sm shadow-emerald-200 transition-all disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                        {saving ? 'Starting Manufacture...' : 'Start Manufacture'}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-violet-200 bg-violet-50 text-xs font-bold text-violet-700">
                        <Clock className="w-3.5 h-3.5" />
                        Awaiting Finance Review
                      </span>
                    )
                  )}
                  {(selected.status === 'materials_issued' || selected.status === 'in_progress') && (
                    canCompleteManufacture ? (
                      <>
                        {sageIssueStatus?.status === 'failed' && (
                          <button
                            onClick={retrySageMaterialIssue}
                            disabled={saving || retryingSageIssue}
                            title="Requeue the existing failed Sage material issue. MES materials will not be issued again."
                            className="inline-flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-xs font-extrabold shadow-sm shadow-amber-200 transition-all disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <RefreshCw className={`w-4 h-4 ${retryingSageIssue ? 'animate-spin' : ''}`} />
                            {retryingSageIssue ? 'Requeuing Sage Issue' : 'Retry Sage Issue'}
                          </button>
                        )}
                        <button
                          onClick={handleCompletionRequest}
                          disabled={saving || !canStartProduction || sageCompletionInFlight || sageCompletionPosted || sageCompletionFailed || ((output.actual_qty || selected.actual_qty || 0) <= 0)}
                          className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-extrabold shadow-sm shadow-emerald-200 transition-all disabled:opacity-50"
                        >
                          {sageCompletionInFlight || (selected.status === 'materials_issued' && !canStartProduction)
                            ? <RefreshCw className="w-4 h-4 animate-spin" />
                            : <CheckCircle2 className="w-4 h-4" />}
                          {selected.status === 'materials_issued' && !canStartProduction
                            ? 'Posting Sage Issue...'
                            : sageCompletionInFlight
                              ? 'Posting Sage Receipt...'
                              : sageCompletionPosted
                                ? 'Sage Receipt Posted'
                                : sageCompletionFailed
                                  ? 'Sage Completion Failed'
                                  : 'Complete Manufacture'}
                        </button>
                      </>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-violet-200 bg-violet-50 text-xs font-bold text-violet-700">
                        <Lock className="w-3.5 h-3.5" />
                        Awaiting Finance to Complete Manufacture
                      </span>
                    )
                  )}
                  {selected.status === 'completed' && (
                    <span className="inline-flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-extrabold text-emerald-800">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      Manufacture Completed — Sitting in PD Warehouse (Transfer PD → DEB in Finished Goods)
                    </span>
                  )}
                </div>
                {(selected.status === 'pending' || (selected.status === 'pending_finance' && canCompleteManufacture)) && (
                  <div className="flex gap-2">
                    <button
                      onClick={openEditQtyModal}
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 rounded-xl text-xs font-bold transition-colors"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      Edit Qty
                    </button>
                    {(!sageIssueStatus || !['success', 'processing'].includes(sageIssueStatus.status)) && (
                      <button
                        onClick={handleDeletePendingOrder}
                        disabled={saving || confirmingAction}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold transition-colors disabled:opacity-50"
                        title="Delete unposted production order"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete Order
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Production Batch Summary Card Bar (Product, Bag Count & Warehouse) */}
              <div className="mx-4 my-3 p-4 bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] text-white rounded-2xl shadow-sm border border-slate-800 grid grid-cols-1 md:grid-cols-3 gap-4">
                {/* Product Summary */}
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-teal-500/15 border border-teal-500/30 flex items-center justify-center text-teal-300 shrink-0">
                    <Package className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-wider font-bold text-slate-400">Product Summary</div>
                    <div className="text-xs font-bold text-white flex items-center gap-1.5 mt-0.5 truncate">
                      <span className="text-teal-300 bg-teal-950/80 border border-teal-800 px-2 py-0.5 rounded font-mono shrink-0">
                        {selected.formulations?.sage_code || selected.formulations?.code || 'FG'}
                      </span>
                      <span className="text-slate-500">•</span>
                      <span className="truncate">{getOrderFormulationName(selected) || 'Formulation Product'}</span>
                    </div>
                  </div>
                </div>

                {/* Bags Quantity Produced / Expected */}
                <div className="flex items-center gap-3 md:border-l md:border-white/10 md:pl-4">
                  <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-300 shrink-0">
                    <Layers className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-wider font-bold text-slate-400">
                      {selected.status === 'completed' ? 'Quantity Produced (Bags)' : 'Expected Quantity (Bags)'}
                    </div>
                    <div className="text-xs font-bold text-amber-300 flex items-center gap-1.5 mt-0.5 font-mono">
                      <span className="text-sm font-extrabold text-[#ffc36b]">
                        {Math.round((selected.actual_qty || output.actual_qty || selected.planned_qty || 0) / (parseFloat(selected.unit_size) || 50)).toLocaleString()} Bags
                      </span>
                      <span className="text-[11px] text-slate-300 font-sans font-normal">
                        ({selected.unit_size || '50'}kg/bag · {(selected.actual_qty || output.actual_qty || selected.planned_qty || 0).toLocaleString()} kg)
                      </span>
                    </div>
                  </div>
                </div>

                {/* Target Warehouse */}
                <div className="flex items-center gap-3 md:border-l md:border-white/10 md:pl-4">
                  <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-300 shrink-0">
                    <Factory className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-wider font-bold text-slate-400">Finished-Goods Location</div>
                    <div className="text-xs font-bold text-cyan-200 flex items-center gap-1.5 mt-0.5">
                      <span>Production Warehouse</span>
                      <span className="text-[10px] bg-cyan-950/90 border border-cyan-800 text-cyan-300 px-2 py-0.5 rounded font-mono font-bold">Sage PD (19)</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Real-Time Manufacturing Status Bar */}
              <div className="border-b border-slate-200 bg-slate-50/90 px-4 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      { label: '1. BOM & Output Declared', done: selected.status !== 'pending' },
                      { label: '2. Finance Review', done: ['materials_issued', 'in_progress', 'completed'].includes(selected.status) },
                      { label: '3. Manufacture Started (Sage Issue)', done: canStartProduction || selected.status === 'in_progress' || selected.status === 'completed' },
                      { label: '4. Manufacture Completed (PD)', done: selected.status === 'completed' },
                    ].map((step) => (
                      <span
                        key={step.label}
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-bold ${
                          step.done ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-white text-slate-500 border border-slate-200'
                        }`}
                      >
                        {step.done && <CheckCircle2 className="h-3 w-3 text-emerald-600" />}
                        {step.label}
                      </span>
                    ))}
                  </div>
                  <span className="font-mono font-semibold text-slate-600">
                    {sageCompletionInFlight
                      ? '⏳ Live: Posting MFMF to Sage...'
                      : selected.status === 'materials_issued' && !canStartProduction
                        ? '⏳ Live: Posting MFDR Issue to Sage...'
                        : selected.status === 'completed'
                          ? '✅ Live: Completed in Sage PD'
                          : `Status: ${selected.status.replace('_', ' ')}`}
                  </span>
                </div>
              </div>

              {/* Navigation Tabs */}
              <div className="border-b border-slate-200 bg-white px-4 py-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="inline-flex items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/80 bg-slate-100/80 p-1">
                    {(['materials', 'costing', 'operations', 'variance', 'downtime', 'logs'] as const).map((t) => (
                      <button
                        key={t}
                        onClick={() => {
                          setDetailTab(t);
                          if (t === 'materials') refreshSageStock();
                        }}
                        className={`py-1.5 px-3 text-xs font-semibold rounded-lg transition-all shrink-0 ${
                          detailTab === t
                            ? 'bg-[#0c1b2a] text-white shadow-xs'
                            : 'text-slate-600 hover:bg-white/80 hover:text-slate-900'
                        }`}
                        disabled={t === 'variance' && selected?.status !== 'completed'}
                      >
                        {t.charAt(0).toUpperCase() + t.slice(1)}
                        {t === 'variance' && selected?.status !== 'completed' && (
                          <span className="ml-1 text-[10px] text-slate-400 font-normal">(Done)</span>
                        )}
                      </button>
                    ))}
                  </div>
                  {detailTab === 'materials' && (
                    <button
                      onClick={() => refreshSageStock(true)}
                      disabled={saving || refreshingStock}
                      className="text-xs font-bold text-teal-700 bg-teal-50 border border-teal-200 px-3 py-1.5 rounded-lg hover:bg-teal-100 flex items-center gap-1.5 transition-colors shrink-0 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${refreshingStock ? 'animate-spin text-teal-600' : ''}`} />
                      {refreshingStock ? 'Refreshing...' : 'Refresh Sage Stock'}
                    </button>
                  )}
                </div>
              </div>

              {/* Tab Content */}
              <div className="p-4">

            {/* Materials Tab */}
            {detailTab === 'materials' && (
              <div className="space-y-4">
                {/* Production Warehouse Output & Metrics (Required before Sending to Finance) */}
                <div className="rounded-xl border border-teal-200 bg-teal-50/40 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-extrabold text-slate-900">Production Output &amp; Warehouse Metrics</h4>
                      <p className="text-xs text-slate-500">Batch output is locked from order creation and confirmed at Complete Manufacture</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-extrabold text-emerald-800 font-mono">
                        Output: {Number(output.actual_bags || selected.planned_bags || bagsFromKg(selected.planned_qty, selected.unit_size)).toLocaleString()} Bags ({Number(output.actual_qty || selected.planned_qty || 0).toLocaleString()} kg)
                      </span>
                      {selected.formulations?.code && (
                        <a href="#/formulations" className="rounded-lg border border-teal-200 bg-white px-2.5 py-1 text-xs font-bold text-teal-700 hover:bg-teal-50">
                          Linked Formula: {selected.formulations.code}
                        </a>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className={labelCls}>Rejected (Bags) *</label>
                      <input
                        type="number"
                        step="1"
                        min="0"
                        value={output.rejected_bags ?? 0}
                        onChange={(e) => {
                          const rejectedBags = parseFloat(e.target.value) || 0;
                          setOutput({ ...output, rejected_bags: rejectedBags, rejected_qty: kgFromBags(rejectedBags, selected.unit_size) });
                        }}
                        className={inputCls}
                        disabled={selected.status === 'pending' ? false : (!canCompleteManufacture || !['materials_issued', 'in_progress'].includes(selected.status))}
                      />
                      <p className="mt-1 text-[11px] text-slate-500">{output.rejected_qty.toLocaleString()} kg</p>
                    </div>
                    <div>
                      <label className={labelCls}>Actual Hours *</label>
                      <input
                        type="number"
                        step="0.25"
                        min="0"
                        value={output.actual_hours}
                        onChange={(e) => setOutput({ ...output, actual_hours: e.target.value })}
                        className={inputCls}
                        placeholder="e.g. 7"
                        disabled={selected.status === 'pending' ? false : (!canCompleteManufacture || !['materials_issued', 'in_progress'].includes(selected.status))}
                      />
                      <p className="mt-1 text-[11px] text-slate-500">
                        {Number(output.actual_hours) > 0 && output.actual_qty > 0
                          ? `${(output.actual_qty / 1000).toFixed(2)} MT in ${output.actual_hours} hr(s)`
                          : 'Enter total run hours'}
                      </p>
                    </div>
                    <div>
                      <div className="flex items-center justify-between">
                        <label className={labelCls}>Rate (MT/hr) · Auto / Manual</label>
                        {output.average_throughput !== '' && (selected.status === 'pending' || canCompleteManufacture) && (
                          <button
                            type="button"
                            onClick={() => setOutput({ ...output, average_throughput: '' })}
                            className="text-[10px] font-bold text-teal-700 hover:underline mb-1"
                          >
                            Reset to Auto
                          </button>
                        )}
                      </div>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={output.average_throughput}
                        onChange={(e) => setOutput({ ...output, average_throughput: e.target.value })}
                        className={inputCls}
                        placeholder={
                          Number(output.actual_hours) > 0 && output.actual_qty > 0
                            ? `${((output.actual_qty / 1000) / Number(output.actual_hours)).toFixed(2)} MT/hr (auto)`
                            : 'Auto from MT ÷ Hours'
                        }
                        disabled={selected.status === 'pending' ? false : (!canCompleteManufacture || !['materials_issued', 'in_progress'].includes(selected.status))}
                      />
                      <p className="mt-1 text-[11px] text-teal-700 font-medium">
                        {output.average_throughput !== ''
                          ? `Manual override: ${Number(output.average_throughput).toFixed(2)} MT/hr`
                          : Number(output.actual_hours) > 0 && output.actual_qty > 0
                            ? `Auto: ${(output.actual_qty / 1000).toFixed(2)} MT ÷ ${output.actual_hours} hr = ${((output.actual_qty / 1000) / Number(output.actual_hours)).toFixed(2)} MT/hr`
                            : 'Leave blank to auto-calculate, or type rate manually'}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-base font-extrabold text-slate-900">Components (BOM Ingredients)</h3>
                    <p className="text-xs text-slate-400">List of raw materials required to execute this batch</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-bold px-3 py-1.5 bg-slate-100 border border-slate-200 rounded-lg text-slate-700">
                      {detailMaterials.filter(m => m.issued).length} of {detailMaterials.length} issued
                    </span>
                    {selected.status === 'pending_finance' && getSelectedOrderPackMismatchErrors().length > 0 && (
                      <div role="alert" className="w-full rounded-xl border-2 border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900 mb-2">
                        <p className="font-extrabold uppercase tracking-wide text-rose-800 flex items-center gap-1.5">
                          <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
                          Pack-Size Mismatch — Sage Issue Blocked
                        </p>
                        {getSelectedOrderPackMismatchErrors().map((errMsg, idx) => (
                          <p key={idx} className="mt-0.5 font-semibold">• {errMsg}</p>
                        ))}
                      </div>
                    )}
                    {detailMaterials.some(m => !m.issued) && selected.status === 'pending_finance' && canValidateBom && (
                      <button
                        onClick={bulkIssueMaterials}
                        disabled={saving || !allMaterialsAvailable() || getSelectedOrderPackMismatchErrors().length > 0}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white font-black text-xs rounded-xl shadow-md shadow-emerald-200 transition-all disabled:opacity-50"
                      >
                        <Check className="w-4 h-4" />
                        Issue All at Once ({detailMaterials.filter(m => !m.issued).length} Items)
                      </button>
                    )}
                  </div>
                </div>

                {!allMaterialsAvailable() && (
                  <div className="p-4 bg-red-50 border border-red-200 rounded-xl">
                    <div className="flex items-start gap-3">
                      <AlertTriangle className="w-5 h-5 text-red-600 mt-0.5 flex-shrink-0" />
                      <div>
                        <h4 className="font-bold text-red-900 text-sm mb-1">⚠️ Insufficient Stock - Cannot Proceed</h4>
                        <p className="text-xs text-red-700 mb-2">The following materials do not have sufficient stock available:</p>
                        <ul className="text-xs text-red-700 space-y-1 font-medium">
                          {getInsufficientMaterials().map((m) => (
                            <li key={m.id}>• <strong>{m.raw_materials?.name}</strong> — Need {formatQty(m.planned_qty)} {m.unit}, have {formatQty(getAvailableStock(m))} {m.unit}</li>
                          ))}
                        </ul>
                        <p className="text-xs text-red-600 mt-2 font-medium">Please restock these materials in Sage or MES before issuing.</p>
                      </div>
                    </div>
                  </div>
                )}
                
                {detailMaterials.length === 0 ? (
                  <div className="text-center py-12 bg-white border border-slate-200 rounded-2xl text-slate-400">
                    <Layers className="w-12 h-12 mx-auto mb-3 text-slate-300" />
                    <p className="text-sm font-medium">No ingredients loaded — BOM may not be set up</p>
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-2xl overflow-hidden bg-white shadow-sm">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="bg-slate-100/80 border-b border-slate-200 text-slate-700 font-bold uppercase text-[10px]">
                          <th className="text-left px-4 py-3">Material</th>
                          <th className="text-right px-3 py-3">Planned Qty</th>
                          <th className="text-right px-3 py-3">Actual Qty</th>
                          <th className="text-right px-3 py-3">Unit Cost</th>
                          <th className="text-right px-3 py-3">Total Cost</th>
                          <th className="text-center px-3 py-3">Status</th>
                          <th className="text-center px-3 py-3">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {detailMaterials.map((material) => {
                          const availableStock = normalizeQty(getAvailableStock(material));
                          const isOutOfStock = !hasSufficientStock(material);
                          const qty = material.issued ? (material.actual_qty || material.planned_qty) : material.planned_qty;
                          const lineCost = (qty || 0) * (material.unit_cost || 0);

                          return (
                            <tr key={material.id} className="hover:bg-slate-50/80 transition-colors">
                              <td className="px-4 py-3">
                                <div className="font-bold text-slate-900 text-sm">{material.raw_materials?.name}</div>
                                <div className="text-[10px] text-slate-400 font-mono">{material.raw_materials?.code}</div>
                              </td>
                              <td className="px-3 py-3 text-right font-mono font-medium text-slate-700">
                                {material.planned_qty.toLocaleString()} <span className="text-slate-400 text-[10px]">{material.unit}</span>
                              </td>
                              <td className="px-3 py-3 text-right font-mono font-bold text-slate-900">
                                {material.issued ? (material.actual_qty || material.planned_qty).toLocaleString() : '-'} {material.issued ? <span className="text-slate-400 text-[10px]">{material.unit}</span> : ''}
                              </td>
                              <td className="px-3 py-3 text-right font-mono text-slate-600">
                                ${Number(material.unit_cost || 0).toFixed(4)}
                              </td>
                              <td className="px-3 py-3 text-right font-mono font-bold text-slate-900">
                                ${material.issued ? lineCost.toFixed(2) : '0.00'}
                              </td>
                              <td className="px-3 py-3 text-center">
                                {material.issued ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[10px] font-bold bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-full">
                                    <CheckCircle2 className="w-3 h-3" /> Issued
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[10px] font-bold bg-amber-100 text-amber-700 border border-amber-200 rounded-full">
                                    <Clock className="w-3 h-3" /> Pending
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-3 text-center">
                                {!material.issued && (selected.status === 'pending_finance' || selected.status === 'pending') && canValidateBom && (
                                  <div className="flex flex-col items-center gap-1">
                                    {selected.status === 'pending_finance' && isOutOfStock && (
                                      <span className="text-[10px] text-red-600 font-bold flex items-center gap-0.5">
                                        <AlertTriangle className="w-3 h-3" /> Out of stock
                                      </span>
                                    )}
                                    <div className="flex items-center justify-center gap-1.5">
                                      {selected.status === 'pending_finance' && (
                                        <button
                                          onClick={() => issueIndividualIngredient(material)}
                                          disabled={saving || isOutOfStock}
                                          className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg transition-all ${
                                            isOutOfStock
                                              ? 'bg-red-100 text-red-700 cursor-not-allowed opacity-50'
                                              : 'bg-emerald-500 hover:bg-emerald-600 text-white shadow-sm'
                                          }`}
                                        >
                                          <Check className="w-3 h-3" /> Issue
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => openReplaceMaterialModal(material)}
                                        disabled={saving}
                                        title="Admin / Finance: swap this material before issuing stock"
                                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 transition-colors"
                                      >
                                        <ArrowRightLeft className="w-3 h-3" /> Replace
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Costing Tab */}
            {detailTab === 'costing' && (
              <div className="space-y-6">
                <h3 className="text-lg font-semibold text-slate-800">Cost Breakdown</h3>

                {(() => {
                  const isPreIssue = (selected.status === 'pending' || selected.status === 'pending_finance') && sageIssueStatus?.status !== 'success';
                  const preEst = isPreIssue ? computePreIssueSagePdEstimate() : null;
                  const postedComp = extractPostedSageComponents(sageIssueStatus, sageCompletionStatus);
                  const postedReceipt = extractPostedSageReceipt(sageCompletionStatus);
                  const postedCompTotal = postedComp.components.length > 0
                    ? postedComp.components.reduce((sum, c) => sum + c.totalCost, 0)
                    : null;

                  // Preserve historical order costs tied to their posting:
                  // - Pre-issue: use verified Sage PD estimate (ingredients + packaging).
                  // - Post-issue / completed: use posted Sage MFDR/MFMF values, falling back to frozen order snapshot.
                  const rawMaterialCost = isPreIssue
                    ? (preEst?.total ?? 0)
                    : (postedReceipt?.componentCostDrawn ?? postedCompTotal ?? costing.raw_material_cost);
                  const displayCurrency = isPreIssue
                    ? (preEst?.currency ?? null)
                    : (postedReceipt?.companyCurrency ?? postedComp.currency ?? null);

                  const actualTonnes = output.actual_qty > 0 ? output.actual_qty / 1000 : 0;
                  const totalCost = rawMaterialCost + costing.labour_cost + costing.overhead_cost;
                  const costPerKg = output.actual_qty > 0 ? totalCost / output.actual_qty : 0;

                  const plannedBomCost = isPreIssue
                    ? (preEst?.total ?? 0)
                    : (postedCompTotal ?? calculatePlannedMaterialCost(detailMaterials));
                  const plannedTotalCost = plannedBomCost + costing.labour_cost + costing.overhead_cost;
                  const plannedCostPerKg = selected.planned_qty > 0 ? plannedTotalCost / selected.planned_qty : 0;
                  const varianceCostPerKg = costPerKg - plannedCostPerKg;

                  return (
                    <>
                      {/* Pre-issue Verified Sage PD Estimate Banner & Breakdown */}
                      {isPreIssue && preEst && (
                        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="text-xs font-extrabold uppercase tracking-wider text-amber-900">
                                Estimated (Sage PD) — Pre-Issue Cost Review
                              </div>
                              <div className="text-xs text-amber-800 mt-0.5">
                                {preEst.complete
                                  ? `Verified Sage PD (Warehouse 19) average unit costs · Currency: ${preEst.currency}${preEst.syncedAt ? ` · Synced ${format(new Date(preEst.syncedAt), 'dd MMM yyyy HH:mm')}` : ''}`
                                  : 'Estimate incomplete: one or more ingredients or packaging items are missing a verified Sage PD cost or currency.'}
                              </div>
                            </div>
                            <span className="rounded-full border border-amber-300 bg-white px-3 py-1 text-xs font-bold text-amber-900">
                              Estimate · {formatVerifiedCurrency(preEst.total, preEst.currency)}
                            </span>
                          </div>
                          <div className="overflow-x-auto rounded-lg border border-amber-200 bg-white">
                            <table className="w-full text-xs">
                              <thead className="bg-amber-50/80 text-slate-600">
                                <tr>
                                  <th className="text-left px-3 py-2 font-semibold">Code</th>
                                  <th className="text-left px-3 py-2 font-semibold">Item</th>
                                  <th className="text-left px-3 py-2 font-semibold">Type</th>
                                  <th className="text-right px-3 py-2 font-semibold">Planned Qty</th>
                                  <th className="text-right px-3 py-2 font-semibold">Sage PD Unit Cost</th>
                                  <th className="text-right px-3 py-2 font-semibold">Est. Total</th>
                                  <th className="text-right px-3 py-2 font-semibold">Cost Synced</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {preEst.lines.map((line) => (
                                  <tr key={line.key}>
                                    <td className="px-3 py-2 font-mono text-slate-700">{line.code || '—'}</td>
                                    <td className="px-3 py-2 text-slate-800 font-medium">{line.name}</td>
                                    <td className="px-3 py-2">
                                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${line.kind === 'Packaging' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700'}`}>
                                        {line.kind}
                                      </span>
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono">{line.qty.toLocaleString(undefined, { maximumFractionDigits: 3 })} {line.unit}</td>
                                    <td className="px-3 py-2 text-right font-mono">{formatVerifiedCurrency(line.unitCost, line.currency, 4)}</td>
                                    <td className="px-3 py-2 text-right font-mono font-semibold">{formatVerifiedCurrency(line.lineTotal, line.currency, 2)}</td>
                                    <td className="px-3 py-2 text-right text-slate-500">{line.syncedAt ? format(new Date(line.syncedAt), 'dd MMM HH:mm') : '—'}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}

                      {/* Post-Completion Sage MFMF Finished-Goods Receipt */}
                      {!isPreIssue && postedReceipt && (
                        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="text-xs font-extrabold uppercase tracking-wider text-emerald-900">
                                Posted Sage Finished-Goods Receipt (MFMF)
                              </div>
                              <div className="text-xs text-emerald-800 mt-0.5">
                                {postedReceipt.finishedGoodCode || selected.formulations?.sage_code || 'Finished Good'}
                                {postedReceipt.quantity != null ? ` · ${postedReceipt.quantity.toLocaleString()} Sage units` : ''}
                                {postedReceipt.documentNumber ? ` · Doc ${postedReceipt.documentNumber}` : ''}
                                {postedReceipt.documentId ? ` (#${postedReceipt.documentId})` : ''}
                                {postedReceipt.postedAt ? ` · Posted ${format(new Date(postedReceipt.postedAt), 'dd MMM yyyy HH:mm')}` : ''}
                              </div>
                            </div>
                            <span className="rounded-full border border-emerald-300 bg-white px-3 py-1 text-xs font-bold text-emerald-900">
                              Receipt: {formatVerifiedCurrency(postedReceipt.finishedGoodsReceiptValue, postedReceipt.companyCurrency)}
                            </span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                            <div className="rounded-lg border border-emerald-200 bg-white p-2.5">
                              <div className="text-[10px] font-bold uppercase text-emerald-700">Component Cost Drawn</div>
                              <div className="text-sm font-bold text-slate-900 font-mono mt-0.5">
                                {formatVerifiedCurrency(postedReceipt.componentCostDrawn, postedReceipt.companyCurrency)}
                              </div>
                            </div>
                            <div className="rounded-lg border border-emerald-200 bg-white p-2.5">
                              <div className="text-[10px] font-bold uppercase text-emerald-700">FG Receipt Value</div>
                              <div className="text-sm font-bold text-slate-900 font-mono mt-0.5">
                                {formatVerifiedCurrency(postedReceipt.finishedGoodsReceiptValue, postedReceipt.companyCurrency)}
                              </div>
                            </div>
                            <div className="rounded-lg border border-emerald-200 bg-white p-2.5">
                              <div className="text-[10px] font-bold uppercase text-emerald-700">FG Unit Receipt Cost</div>
                              <div className="text-sm font-bold text-slate-900 font-mono mt-0.5">
                                {formatVerifiedCurrency(postedReceipt.unitCost, postedReceipt.companyCurrency, 5)}
                              </div>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Posted MFDR Component Costs (Historical costs locked to posting) */}
                      {!isPreIssue && postedComp.components.length > 0 && (
                        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
                            <div>
                              <div className="text-xs font-bold uppercase tracking-wider text-slate-800">
                                Actual Component Costs (Posted Sage MFDR)
                              </div>
                              <div className="text-[11px] text-slate-500">
                                Tied to this order&apos;s Sage posting — unaffected by later stock syncs.
                              </div>
                            </div>
                            <span className="text-xs font-bold font-mono text-slate-800">
                              {formatVerifiedCurrency(postedCompTotal, postedComp.currency)}
                            </span>
                          </div>
                          <div className="overflow-x-auto">
                            <table className="w-full text-xs">
                              <thead className="bg-slate-50 text-slate-600">
                                <tr>
                                  <th className="text-left px-3 py-2 font-semibold">Sage Code</th>
                                  <th className="text-left px-3 py-2 font-semibold">Description</th>
                                  <th className="text-left px-3 py-2 font-semibold">Type</th>
                                  <th className="text-right px-3 py-2 font-semibold">Posted Qty</th>
                                  <th className="text-right px-3 py-2 font-semibold">Posted Unit Cost</th>
                                  <th className="text-right px-3 py-2 font-semibold">Posted Total</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {postedComp.components.map((c, idx) => {
                                  const codeUp = String(c.sageCode || '').trim().toUpperCase();
                                  const matchedPkg = detailBomPackaging.find((p: any) => String(p.item_code || '').trim().toUpperCase() === codeUp);
                                  const matchedIng = detailMaterials.find((m) => String(m.raw_materials?.sage_code || m.raw_materials?.code || '').trim().toUpperCase() === codeUp);
                                  const isPkg = Boolean(matchedPkg) || /^PA[A-Z0-9]/i.test(codeUp);
                                  const unitLabel = isPkg ? (matchedPkg?.unit || 'bags') : (matchedIng?.unit || 'kg');
                                  const friendlyName = matchedPkg?.description || matchedIng?.raw_materials?.name || c.description;
                                  return (
                                    <tr key={`${c.sageCode}-${idx}`}>
                                      <td className="px-3 py-2 font-mono text-slate-700">{c.sageCode}</td>
                                      <td className="px-3 py-2 text-slate-800 font-medium">{friendlyName}</td>
                                      <td className="px-3 py-2">
                                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${isPkg ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700'}`}>
                                          {isPkg ? 'Packaging' : 'Ingredient'}
                                        </span>
                                      </td>
                                      <td className="px-3 py-2 text-right font-mono font-semibold">
                                        {c.quantity.toLocaleString(undefined, { maximumFractionDigits: 4 })}{' '}
                                        <span className="text-[10px] font-bold text-slate-500">{unitLabel}</span>
                                      </td>
                                      <td className="px-3 py-2 text-right font-mono">{formatVerifiedCurrency(c.unitCost, postedComp.currency, 4)}</td>
                                      <td className="px-3 py-2 text-right font-mono font-semibold">{formatVerifiedCurrency(c.totalCost, postedComp.currency, 2)}</td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}

                      {/* Cost Summary Cards */}
                      <div className="grid grid-cols-4 gap-3">
                        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                          <div className="text-xs font-medium text-slate-500 mb-1">
                            {isPreIssue ? 'Est. Material & Pkg (Sage PD)' : 'Actual Material & Pkg'}
                          </div>
                          <div className="text-lg font-bold text-slate-800 font-mono">
                            {formatVerifiedCurrency(rawMaterialCost, displayCurrency)}
                          </div>
                          <div className="text-xs text-slate-400 mt-1">
                            {isPreIssue ? 'Estimated from Sage PD' : postedComp.components.length ? 'From posted Sage MFDR' : 'Historical MES snapshot'}
                          </div>
                        </div>
                        <div className="bg-purple-50 border border-purple-200 rounded-lg p-3">
                          <div className="text-xs font-medium text-purple-600 mb-1">Labour</div>
                          <div className="text-lg font-bold text-purple-700 font-mono">
                            {formatVerifiedCurrency(costing.labour_cost, displayCurrency)}
                          </div>
                          <div className="text-xs text-purple-600 mt-1">
                            {actualTonnes.toFixed(2)}t × {labourRatePerTonne.toFixed(2)}/t
                            {usdZigRate !== null && displayCurrency === 'USD' && <span className="block text-purple-500">≈ ZiG {(costing.labour_cost * usdZigRate).toFixed(2)}</span>}
                          </div>
                        </div>
                        <div className="bg-orange-50 border border-orange-200 rounded-lg p-3">
                          <div className="text-xs font-medium text-orange-600 mb-1">Overhead</div>
                          <div className="text-lg font-bold text-orange-700 font-mono">
                            {formatVerifiedCurrency(costing.overhead_cost, displayCurrency)}
                          </div>
                          <div className="text-xs text-orange-600 mt-1">{overheadPct}% of RM cost</div>
                        </div>
                        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                          <div className="text-xs font-medium text-emerald-600 mb-1">
                            {isPreIssue ? 'Estimated Total' : 'Total Cost'}
                          </div>
                          <div className="text-lg font-bold text-emerald-700 font-mono">
                            {formatVerifiedCurrency(totalCost, displayCurrency)}
                          </div>
                          <div className="text-xs text-emerald-600 mt-1">
                            All costs
                            {usdZigRate !== null && displayCurrency === 'USD' && <span className="block text-emerald-500">≈ ZiG {(totalCost * usdZigRate).toFixed(2)}</span>}
                          </div>
                        </div>
                      </div>

                      {/* Cost Per Unit Cards */}
                      {(() => {
                        const bagKg = bagSizeKg(selected.unit_size);
                        const bagsBasis = output.actual_bags > 0
                          ? output.actual_bags
                          : bagsFromKg(output.actual_qty > 0 ? output.actual_qty : selected.planned_qty, selected.unit_size);
                        const fullCostPerBag = bagsBasis > 0 ? totalCost / bagsBasis : 0;
                        const matPkgPerBag = bagsBasis > 0 ? rawMaterialCost / bagsBasis : 0;
                        return (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 border-t border-slate-200 pt-4">
                        <div className="bg-teal-50 border border-teal-200 rounded-lg p-4">
                          <div className="text-xs font-bold uppercase tracking-wide text-teal-700 mb-1">Cost per {bagKg}kg Bag (All-In)</div>
                          <div className="text-xl font-extrabold text-teal-800 font-mono">
                            {formatVerifiedCurrency(fullCostPerBag, displayCurrency, 2)}
                          </div>
                          <div className="text-xs text-teal-700 mt-1">
                            {bagsBasis.toLocaleString()} bags · Mat &amp; Pkg: {formatVerifiedCurrency(matPkgPerBag, displayCurrency, 2)}/bag
                            {usdZigRate !== null && displayCurrency === 'USD' && (
                              <span className="block text-teal-600">≈ ZiG {(fullCostPerBag * usdZigRate).toFixed(2)}/bag</span>
                            )}
                          </div>
                        </div>
                        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
                          <div className="text-xs font-medium text-amber-600 mb-1">Actual Cost per kg</div>
                          <div className="text-xl font-bold text-amber-700 font-mono">
                            {formatVerifiedCurrency(costPerKg, displayCurrency, 4)}
                          </div>
                          <div className="text-xs text-amber-600 mt-1">Based on {output.actual_qty} kg output</div>
                        </div>
                        <div className="bg-slate-50 border border-slate-200 rounded-lg p-4">
                          <div className="text-xs font-medium text-slate-600 mb-1">Expected Cost per kg</div>
                          <div className="text-xl font-bold text-slate-700 font-mono">
                            {formatVerifiedCurrency(plannedCostPerKg, displayCurrency, 4)}
                          </div>
                          <div className="text-xs text-slate-600 mt-1">Based on {selected.planned_qty} kg expected</div>
                        </div>
                        <div className={`rounded-lg p-4 border ${varianceCostPerKg > 0 ? 'bg-red-50 border-red-200' : varianceCostPerKg < 0 ? 'bg-emerald-50 border-emerald-200' : 'bg-slate-50 border-slate-200'}`}>
                          <div className={`text-xs font-medium mb-1 ${varianceCostPerKg > 0 ? 'text-red-600' : varianceCostPerKg < 0 ? 'text-emerald-600' : 'text-slate-600'}`}>
                            Variance per kg
                          </div>
                          <div className={`text-xl font-bold font-mono ${varianceCostPerKg > 0 ? 'text-red-700' : varianceCostPerKg < 0 ? 'text-emerald-700' : 'text-slate-700'}`}>
                            {(varianceCostPerKg > 0 ? '+' : '') + formatVerifiedCurrency(varianceCostPerKg, displayCurrency, 4)}
                          </div>
                          <div className={`text-xs mt-1 ${varianceCostPerKg > 0 ? 'text-red-600' : varianceCostPerKg < 0 ? 'text-emerald-600' : 'text-slate-600'}`}>
                            {varianceCostPerKg > 0 ? 'Over budget' : varianceCostPerKg < 0 ? 'Under budget' : 'On budget'}
                          </div>
                        </div>
                      </div>
                        );
                      })()}

                      {/* Editable Fields with auto-calc */}
                      {(() => {
                        const autoLabour = actualTonnes > 0 ? Math.round(actualTonnes * labourRatePerTonne * 100) / 100 : 0;
                        const autoOverhead = rawMaterialCost > 0 ? Math.round(rawMaterialCost * (overheadPct / 100) * 100) / 100 : 0;
                        const labourOverridden = Math.abs(costing.labour_cost - autoLabour) > 0.01 && costing.labour_cost > 0;
                        const overheadOverridden = Math.abs(costing.overhead_cost - autoOverhead) > 0.01 && costing.overhead_cost > 0;
                        return (
                          <div className="grid grid-cols-2 gap-4 border-t border-slate-200 pt-4">
                            <div>
                              <div className="flex items-center justify-between mb-1">
                                <label className={labelCls + ' !mb-0'}>Labour Cost</label>
                                {autoLabour > 0 && labourOverridden && selected.status === 'in_progress' && (
                                  <button
                                    onClick={() => setCosting({ ...costing, labour_cost: autoLabour })}
                                    className="text-xs font-medium text-teal-600 hover:text-teal-700"
                                  >
                                    Reset to auto (${autoLabour.toFixed(2)})
                                  </button>
                                )}
                              </div>
                              <input
                                type="number"
                                step="0.01"
                                value={costing.labour_cost}
                                onChange={(e) => setCosting({ ...costing, labour_cost: parseFloat(e.target.value) || 0 })}
                                className={inputCls}
                                disabled={selected.status !== 'in_progress' || !canCompleteManufacture}
                              />
                              <div className="text-xs text-slate-500 mt-1">
                                {autoLabour > 0 ? (
                                  <>Auto-calculated: {actualTonnes.toFixed(2)}t × ${labourRatePerTonne.toFixed(2)}/t = <strong>${autoLabour.toFixed(2)}</strong>{usdZigRate !== null && <> (≈ ZiG {(autoLabour * usdZigRate).toFixed(2)})</>}{labourOverridden && ' — overridden'}</>
                                ) : (
                                  <>Record <em>actual output quantity</em> to auto-calculate. Rate: ${labourRatePerTonne.toFixed(2)}/tonne{usdZigRate !== null && <> (≈ ZiG {(labourRatePerTonne * usdZigRate).toFixed(2)}/t)</>}</>
                                )}
                              </div>
                            </div>
                            <div>
                              <div className="flex items-center justify-between mb-1">
                                <label className={labelCls + ' !mb-0'}>Overhead Cost</label>
                                {autoOverhead > 0 && overheadOverridden && selected.status === 'in_progress' && canCompleteManufacture && (
                                  <button
                                    onClick={() => setCosting({ ...costing, overhead_cost: autoOverhead })}
                                    className="text-xs font-medium text-teal-600 hover:text-teal-700"
                                  >
                                    Reset to auto (${autoOverhead.toFixed(2)})
                                  </button>
                                )}
                              </div>
                              <input
                                type="number"
                                step="0.01"
                                value={costing.overhead_cost}
                                onChange={(e) => setCosting({ ...costing, overhead_cost: parseFloat(e.target.value) || 0 })}
                                className={inputCls}
                                disabled={selected.status !== 'in_progress' || !canCompleteManufacture}
                              />
                              <div className="text-xs text-slate-500 mt-1">
                                Auto-calculated: {overheadPct}% of ${rawMaterialCost.toFixed(2)} RM = <strong>${autoOverhead.toFixed(2)}</strong>{overheadOverridden && ' (overridden)'}
                              </div>
                            </div>
                          </div>
                        );
                      })()}

                      {/* Read-only Fields */}
                      <div className="grid grid-cols-2 gap-4 border-t border-slate-200 pt-4">
                        <div>
                          <label className={labelCls}>Raw Material Cost (Auto-calculated)</label>
                          <input
                            type="number"
                            step="0.01"
                            value={rawMaterialCost}
                            className={`${inputCls} bg-slate-100 cursor-not-allowed`}
                            disabled
                          />
                          <div className="text-xs text-slate-500 mt-1">Sum of {detailMaterials.filter(m => m.issued).length} issued ingredients</div>
                        </div>
                      </div>
                    </>
                  );
                })()}
              </div>
            )}

            {/* Output Tab */}
            {detailTab === 'output' && (
              <div className="space-y-4">
                <h3 className="text-lg font-semibold text-slate-800">Production Output</h3>
                <div className="grid grid-cols-3 gap-4">
                  <div>
                    <label className={labelCls}>Actual Output (Bags)</label>
                    <input
                      type="number"
                      step="1"
                      value={output.actual_bags || ''}
                      onChange={(e) => {
                        const actualBags = parseFloat(e.target.value) || 0;
                        setOutput({ ...output, actual_bags: actualBags, actual_qty: kgFromBags(actualBags, selected.unit_size) });
                      }}
                      className={inputCls}
                      disabled={selected.status !== 'in_progress' || !canCompleteManufacture}
                    />
                    <p className="mt-1 text-[11px] text-slate-500">{output.actual_qty.toLocaleString()} kg at {bagSizeKg(selected.unit_size)} kg/bag</p>
                  </div>
                  <div>
                    <label className={labelCls}>Rejected (Bags)</label>
                    <input
                      type="number"
                      step="1"
                      value={output.rejected_bags || ''}
                      onChange={(e) => {
                        const rejectedBags = parseFloat(e.target.value) || 0;
                        setOutput({ ...output, rejected_bags: rejectedBags, rejected_qty: kgFromBags(rejectedBags, selected.unit_size) });
                      }}
                      className={inputCls}
                      disabled={selected.status !== 'in_progress' || !canCompleteManufacture}
                    />
                    <p className="mt-1 text-[11px] text-slate-500">{output.rejected_qty.toLocaleString()} kg</p>
                  </div>
                  <div>
                    <label className={labelCls}>Wastage (Bags)</label>
                    <input
                      type="number"
                      step="1"
                      value={output.wastage_bags || ''}
                      onChange={(e) => {
                        const wastageBags = parseFloat(e.target.value) || 0;
                        setOutput({ ...output, wastage_bags: wastageBags, wastage_qty: kgFromBags(wastageBags, selected.unit_size) });
                      }}
                      className={inputCls}
                      disabled={selected.status !== 'in_progress' || !canCompleteManufacture}
                    />
                    <p className="mt-1 text-[11px] text-slate-500">{output.wastage_qty.toLocaleString()} kg</p>
                  </div>
                  <div>
                    <label className={labelCls}>Actual Production Hours</label>
                    <input
                      type="number"
                      step="0.25"
                      min="0"
                      value={output.actual_hours}
                      onChange={(e) => setOutput({ ...output, actual_hours: e.target.value })}
                      className={inputCls}
                      placeholder="e.g. 7"
                      disabled={selected.status !== 'in_progress' || !canCompleteManufacture}
                    />
                    <div className="text-[11px] text-slate-500 mt-1">
                      {Number(output.actual_hours) > 0 && output.actual_qty > 0
                        ? `${(output.actual_qty / 1000).toFixed(2)} MT in ${output.actual_hours} hr(s)`
                        : 'Enter actual hours run'}
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center justify-between">
                      <label className={labelCls}>Rate (MT/hr) · Auto / Manual</label>
                      {output.average_throughput !== '' && canCompleteManufacture && selected.status === 'in_progress' && (
                        <button
                          type="button"
                          onClick={() => setOutput({ ...output, average_throughput: '' })}
                          className="text-[10px] font-bold text-teal-700 hover:underline mb-1"
                        >
                          Reset to Auto
                        </button>
                      )}
                    </div>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={output.average_throughput}
                      onChange={(e) => setOutput({ ...output, average_throughput: e.target.value })}
                      className={inputCls}
                      placeholder={
                        Number(output.actual_hours) > 0 && output.actual_qty > 0
                          ? `${((output.actual_qty / 1000) / Number(output.actual_hours)).toFixed(2)} MT/hr (auto)`
                          : 'Auto from MT ÷ Hours'
                      }
                      disabled={selected.status !== 'in_progress' || !canCompleteManufacture}
                    />
                    <div className="text-[11px] text-teal-700 font-medium mt-1">
                      {output.average_throughput !== ''
                        ? `Manual override: ${Number(output.average_throughput).toFixed(2)} MT/hr`
                        : Number(output.actual_hours) > 0 && output.actual_qty > 0
                          ? `Auto: ${(output.actual_qty / 1000).toFixed(2)} MT ÷ ${output.actual_hours} hr = ${((output.actual_qty / 1000) / Number(output.actual_hours)).toFixed(2)} MT/hr`
                          : 'Leave blank to auto-calculate, or type rate manually'}
                    </div>
                  </div>
                </div>

                {/* Yield & Process Loss Summary */}
                {(output.actual_qty > 0 || selected.actual_qty > 0) && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-center">
                      <p className="text-xs text-emerald-600 uppercase font-medium">Yield %</p>
                      <p className="text-xl font-bold text-emerald-800">
                        {selected.planned_qty > 0 ? Math.round(((selected.actual_qty || output.actual_qty) / selected.planned_qty) * 1000) / 10 : 0}%
                      </p>
                      <p className="text-xs text-emerald-600 mt-1">
                        {(selected.actual_qty || output.actual_qty).toLocaleString()} of {selected.planned_qty.toLocaleString()} kg
                      </p>
                    </div>
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-center">
                      <p className="text-xs text-amber-600 uppercase font-medium">Process Loss</p>
                      <p className="text-xl font-bold text-amber-800">
                        {selected.planned_qty > 0 ? Math.round(((selected.planned_qty - (selected.actual_qty || output.actual_qty)) / selected.planned_qty) * 1000) / 10 : 0}%
                      </p>
                      <p className="text-xs text-amber-600 mt-1">
                        {Math.max(0, selected.planned_qty - (selected.actual_qty || output.actual_qty)).toLocaleString()} kg lost
                      </p>
                    </div>
                    <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-center">
                      <p className="text-xs text-red-600 uppercase font-medium">Rejects + Wastage</p>
                      <p className="text-xl font-bold text-red-800">
                        {((output.rejected_qty || selected.rejected_qty || 0) + (output.wastage_qty || selected.wastage_qty || 0)).toLocaleString()} kg
                      </p>
                      <p className="text-xs text-red-600 mt-1">
                        {(output.rejected_qty || selected.rejected_qty || 0)} rejected + {(output.wastage_qty || selected.wastage_qty || 0)} wastage
                      </p>
                    </div>
                    <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg text-center">
                      <p className="text-xs text-blue-600 uppercase font-medium">Efficiency vs Nominal</p>
                      <p className="text-xl font-bold text-blue-800">
                        {(selected.formulations?.nominal_speed || 0) > 0 && Number(output.average_throughput || selected.average_throughput || 0) > 0
                          ? Math.round((Number(output.average_throughput || selected.average_throughput || 0) / (selected.formulations?.nominal_speed || 1)) * 1000) / 10
                          : 0}%
                      </p>
                      <p className="text-xs text-blue-600 mt-1">
                        Nominal: {(selected.formulations?.nominal_speed || 0).toFixed(2)} mt/hr
                      </p>
                    </div>
                  </div>
                )}

                {/* Output Status */}
                {selected.actual_qty > 0 && (
                  <div className="p-3 bg-green-50 border border-green-200 rounded-lg">
                    <div className="text-sm font-medium text-green-800">
                      Production output recorded: {selected.actual_qty} {selected.unit}
                    </div>
                    <div className="text-xs text-green-600 mt-1">
                      {selected.status === 'completed' ? 'Finished goods are ready for the Production and Finance dispatch handover.' : 'Output will be saved automatically when you complete production.'}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Operations / Job Cards Tab */}
            {detailTab === 'operations' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-semibold text-slate-800">Job Cards (Per-Operation Tracking)</h3>
                  {selected.status !== 'completed' && (
                    <button
                      onClick={async () => {
                        if (!selected) return;
                        setSaving(true);
                        // Seed default operations from templates
                        const { data: templates } = await supabase.from('operation_templates').select('*').eq('is_active', true).order('seq_no');
                        if (!templates?.length) { setSaving(false); return; }
                        const ops = templates.map((t: any) => ({
                          production_order_id: selected.id,
                          seq_no: t.seq_no,
                          operation_name: t.name,
                          description: t.description,
                          estimated_time_mins: t.default_estimated_time_mins,
                          prep_time_mins: t.default_prep_time_mins,
                          planned_qty: selected.planned_qty,
                          status: 'pending',
                        }));
                        const { error } = await supabase.from('production_operations').insert(ops);
                        setSaving(false);
                        if (error) { setWorkflowError('Failed to create operations: ' + error.message); return; }
                        // Refresh
                        const { data: opsData } = await supabase.from('production_operations').select('*, profiles!operator_id(full_name), machines(name)').eq('production_order_id', selected.id).order('seq_no');
                        setOperations(opsData || []);
                      }}
                      disabled={saving || operations.length > 0}
                      className="inline-flex items-center gap-2 px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-sm font-semibold transition-colors disabled:opacity-50"
                    >
                      <Play className="w-4 h-4" />
                      {operations.length > 0 ? 'Operations Created' : 'Generate Operations'}
                    </button>
                  )}
                </div>

                {operations.length === 0 ? (
                  <div className="text-center py-8 text-slate-500 border border-dashed border-slate-200 rounded-lg">
                    <Layers className="w-10 h-10 mx-auto mb-2 text-slate-300" />
                    <p className="text-sm">No operations recorded yet</p>
                    <p className="text-xs text-slate-400 mt-1">Generate operations to track each manufacturing step</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {operations.map((op: any) => (
                      <div key={op.id} className={`border rounded-lg p-4 ${op.status === 'completed' ? 'border-emerald-200 bg-emerald-50/30' : op.status === 'in_progress' ? 'border-blue-200 bg-blue-50/30' : 'border-slate-200'}`}>
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center gap-3">
                            <span className="w-7 h-7 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center text-xs font-bold">{op.seq_no}</span>
                            <div>
                              <p className="font-semibold text-slate-800 text-sm">{op.operation_name}</p>
                              <p className="text-xs text-slate-500">{op.description}</p>
                            </div>
                          </div>
                          <span className={`text-xs font-medium px-2 py-1 rounded-full ${
                            op.status === 'completed' ? 'bg-emerald-100 text-emerald-700' :
                            op.status === 'in_progress' ? 'bg-blue-100 text-blue-700' :
                            op.status === 'skipped' ? 'bg-slate-100 text-slate-600' :
                            'bg-amber-100 text-amber-700'
                          }`}>{op.status.replace('_', ' ')}</span>
                        </div>
                        <div className="grid grid-cols-4 gap-3 text-sm">
                          <div>
                            <p className="text-xs text-slate-500">Planned Qty</p>
                            <p className="font-medium text-slate-700">{op.planned_qty?.toLocaleString() || 0} kg</p>
                          </div>
                          <div>
                            <p className="text-xs text-slate-500">Actual Qty</p>
                            <p className="font-medium text-slate-700">{op.actual_qty?.toLocaleString() || 0} kg</p>
                          </div>
                          <div>
                            <p className="text-xs text-slate-500">Est. Time</p>
                            <p className="font-medium text-slate-700">{op.estimated_time_mins || 0} min</p>
                          </div>
                          <div>
                            <p className="text-xs text-slate-500">Actual Time</p>
                            <p className="font-medium text-slate-700">{op.actual_time_mins || 0} min</p>
                          </div>
                        </div>
                        {op.profiles?.full_name && (
                          <p className="text-xs text-slate-500 mt-2">Operator: {op.profiles.full_name}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Variance Tab */}
            {detailTab === 'variance' && selected.status === 'completed' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-lg font-semibold text-slate-800">BOM Variance Analysis</h3>
                  <div className="text-sm text-slate-600">
                    Comparing BOM required vs actual materials used
                  </div>
                </div>
                
                {bomVariances.length === 0 ? (
                  <div className="text-center py-8 text-slate-500">
                    <AlertCircle className="w-12 h-12 mx-auto mb-3 text-slate-300" />
                    <p>No variance data available</p>
                  </div>
                ) : (
                  <>
                    {/* Variance Summary */}
                    <div className="grid grid-cols-4 gap-4 mb-6">
                      <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                        <div className="text-xs font-medium text-emerald-600 mb-1">Within Tolerance</div>
                        <div className="text-lg font-bold text-emerald-700">
                          {bomVariances.filter(v => v.status === 'Within Tolerance').length}
                        </div>
                      </div>
                      <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
                        <div className="text-xs font-medium text-amber-600 mb-1">Minor Variance</div>
                        <div className="text-lg font-bold text-amber-700">
                          {bomVariances.filter(v => v.status === 'Minor Variance').length}
                        </div>
                      </div>
                      <div className="bg-red-50 border border-red-200 rounded-lg p-3">
                        <div className="text-xs font-medium text-red-600 mb-1">Major Variance</div>
                        <div className="text-lg font-bold text-red-700">
                          {bomVariances.filter(v => v.status === 'Major Variance').length}
                        </div>
                      </div>
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                        <div className="text-xs font-medium text-slate-600 mb-1">Total Variance</div>
                        <div className="text-lg font-bold text-slate-700">
                          ${bomVariances.reduce((sum, v) => sum + (v.cost_variance || 0), 0).toFixed(2)}
                        </div>
                      </div>
                    </div>

                    {/* Detailed Variance Table */}
                    <div className="border border-slate-200 rounded-lg overflow-hidden">
                      <table className="w-full text-sm">
                        <thead className="bg-slate-50">
                          <tr>
                            <th className="text-left px-3 py-2 font-medium text-slate-600">Material</th>
                            <th className="text-right px-3 py-2 font-medium text-slate-600">BOM Required</th>
                            <th className="text-right px-3 py-2 font-medium text-slate-600">Actual Used</th>
                            <th className="text-right px-3 py-2 font-medium text-slate-600">Qty Variance</th>
                            <th className="text-right px-3 py-2 font-medium text-slate-600">% Variance</th>
                            <th className="text-right px-3 py-2 font-medium text-slate-600">Cost Variance</th>
                            <th className="text-center px-3 py-2 font-medium text-slate-600">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {bomVariances.map((variance, index) => (
                            <tr key={index}>
                              <td className="px-3 py-2">
                                <div className="font-medium">{variance.raw_material_name}</div>
                                <div className="text-xs text-slate-500">{variance.raw_material_code}</div>
                              </td>
                              <td className="px-3 py-2 text-right">{variance.planned_qty} {variance.unit}</td>
                              <td className="px-3 py-2 text-right">{variance.actual_qty} {variance.unit}</td>
                              <td className="px-3 py-2 text-right">
                                <span className={`font-medium ${
                                  variance.variance_qty > 0 ? 'text-red-600' : 
                                  variance.variance_qty < 0 ? 'text-amber-600' : 'text-emerald-600'
                                }`}>
                                  {variance.variance_qty > 0 ? '+' : ''}{variance.variance_qty} {variance.unit}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-right">
                                <span className={`font-medium ${
                                  Math.abs(variance.variance_pct) <= 5 ? 'text-emerald-600' :
                                  Math.abs(variance.variance_pct) <= 10 ? 'text-amber-600' : 'text-red-600'
                                }`}>
                                  {variance.variance_pct > 0 ? '+' : ''}{variance.variance_pct}%
                                </span>
                              </td>
                              <td className="px-3 py-2 text-right">
                                <span className={`font-medium ${
                                  variance.cost_variance > 0 ? 'text-red-600' : 
                                  variance.cost_variance < 0 ? 'text-emerald-600' : 'text-slate-600'
                                }`}>
                                  ${variance.cost_variance > 0 ? '+' : ''}{variance.cost_variance.toFixed(2)}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-center">
                                <span className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-full ${
                                  variance.status === 'Within Tolerance' ? 'bg-emerald-100 text-emerald-700' :
                                  variance.status === 'Minor Variance' ? 'bg-amber-100 text-amber-700' :
                                  variance.status === 'Major Variance' ? 'bg-red-100 text-red-700' :
                                  'bg-slate-100 text-slate-700'
                                }`}>
                                  {variance.status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Variance Insights */}
                    <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
                      <div className="flex items-start gap-3">
                        <AlertCircle className="w-5 h-5 text-blue-600 mt-0.5" />
                        <div className="text-sm text-blue-800">
                          <div className="font-medium mb-1">Variance Analysis Insights</div>
                          <ul className="space-y-1 text-xs">
                            <li>• Materials with &le;5% variance are within acceptable tolerance</li>
                            <li>• Materials with 5-10% variance require investigation</li>
                            <li>• Materials with &gt;10% variance indicate significant process issues</li>
                            <li>• Total cost variance impacts profitability and pricing decisions</li>
                          </ul>
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Downtime Tab */}
            {detailTab === 'downtime' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-semibold text-slate-800">Downtime</h3>
                  <div className="text-sm text-slate-600">
                    Total: <strong className="text-slate-800">{downtimeEntries.reduce((s, d) => s + Number(d.downtime_hours || 0), 0).toFixed(2)} hrs</strong>
                  </div>
                </div>

                {(selected.status === 'in_progress' || selected.status === 'completed') ? (
                  <div className="grid grid-cols-12 gap-2 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                    <input
                      type="number"
                      step="0.25"
                      min="0"
                      value={downtimeForm.downtime_hours}
                      onChange={(e) => setDowntimeForm({ ...downtimeForm, downtime_hours: e.target.value })}
                      placeholder="Hours"
                      className="col-span-2 px-2 py-1.5 border border-slate-200 rounded text-sm focus:outline-none focus:ring-1 focus:ring-teal-500"
                    />
                    <select
                      value={downtimeForm.category}
                      onChange={(e) => setDowntimeForm({ ...downtimeForm, category: e.target.value })}
                      className="col-span-3 px-2 py-1.5 border border-slate-200 rounded text-sm focus:outline-none focus:ring-1 focus:ring-teal-500"
                    >
                      {['Mechanical','Electrical','Power Outage','Waiting - Materials','Waiting - Maintenance','Other'].map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                    <input
                      type="text"
                      value={downtimeForm.reason}
                      onChange={(e) => setDowntimeForm({ ...downtimeForm, reason: e.target.value })}
                      placeholder="Reason"
                      className="col-span-5 px-2 py-1.5 border border-slate-200 rounded text-sm focus:outline-none focus:ring-1 focus:ring-teal-500"
                    />
                    <button
                      onClick={async () => {
                        if (!downtimeForm.downtime_hours || !downtimeForm.reason) return;
                        const { data: { user } } = await supabase.auth.getUser();
                        const { error } = await supabase.from('production_order_downtime').insert({
                          production_order_id: selected.id,
                          downtime_hours: Number(downtimeForm.downtime_hours),
                          category: downtimeForm.category,
                          reason: downtimeForm.reason,
                          created_by: user?.id || null,
                        });
                        if (error) { alert('Failed to save downtime: ' + error.message); return; }
                        const { data } = await supabase.from('production_order_downtime').select('*').eq('production_order_id', selected.id).order('created_at', { ascending: true });
                        setDowntimeEntries(data || []);
                        setDowntimeForm({ downtime_hours: '', category: 'Mechanical', reason: '' });
                      }}
                      className="col-span-2 px-3 py-1.5 text-sm font-medium bg-teal-600 hover:bg-teal-700 text-white rounded transition-colors"
                    >
                      + Add
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 italic">Downtime can only be added once production is In Progress or Completed.</p>
                )}

                {downtimeEntries.length === 0 ? (
                  <div className="text-center py-8 text-slate-500">
                    <Clock className="w-10 h-10 mx-auto mb-2 text-slate-300" />
                    <p className="text-sm">No downtime recorded for this order</p>
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50">
                        <tr>
                          <th className="text-left px-3 py-2 font-medium text-slate-600">Hours</th>
                          <th className="text-left px-3 py-2 font-medium text-slate-600">Category</th>
                          <th className="text-left px-3 py-2 font-medium text-slate-600">Reason</th>
                          <th className="text-left px-3 py-2 font-medium text-slate-600">Logged</th>
                          <th className="text-center px-3 py-2 font-medium text-slate-600"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {downtimeEntries.map((d) => (
                          <tr key={d.id}>
                            <td className="px-3 py-2 font-medium text-slate-800">{Number(d.downtime_hours).toFixed(2)}</td>
                            <td className="px-3 py-2 text-slate-700">{d.category}</td>
                            <td className="px-3 py-2 text-slate-600">{d.reason}</td>
                            <td className="px-3 py-2 text-slate-500 text-xs">{format(new Date(d.created_at), 'dd MMM HH:mm')}</td>
                            <td className="px-3 py-2 text-center">
                              {(selected.status === 'in_progress' || selected.status === 'completed') && (
                                <button
                                  onClick={() => {
                                    openConfirmDialog({
                                      title: 'Delete Downtime Entry',
                                      message: 'Delete this downtime entry?',
                                      confirmLabel: 'Delete Entry',
                                      destructive: true,
                                      onConfirm: async () => {
                                        await supabase.from('production_order_downtime').delete().eq('id', d.id);
                                        setDowntimeEntries(prev => prev.filter(x => x.id !== d.id));
                                      },
                                    });
                                  }}
                                  className="text-xs text-red-600 hover:text-red-700 font-medium"
                                >
                                  Delete
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Logs Tab */}
            {detailTab === 'logs' && (
              <div className="space-y-4">
                <h3 className="text-lg font-semibold text-slate-800">Production Logs</h3>
                <div className="border border-slate-200 rounded-lg overflow-hidden">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50">
                      <tr>
                        <th className="text-left px-3 py-2 font-medium text-slate-600">Type</th>
                        <th className="text-left px-3 py-2 font-medium text-slate-600">Description</th>
                        <th className="text-left px-3 py-2 font-medium text-slate-600">Start Time</th>
                        <th className="text-left px-3 py-2 font-medium text-slate-600">Duration</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {logs.map((log) => (
                        <tr key={log.id}>
                          <td className="px-3 py-2">
                            <span className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-full ${
                              log.log_type === 'start' ? 'bg-blue-100 text-blue-700' :
                              log.log_type === 'stop' ? 'bg-red-100 text-red-700' :
                              'bg-slate-100 text-slate-700'
                            }`}>
                              {log.log_type}
                            </span>
                          </td>
                          <td className="px-3 py-2">{log.description}</td>
                          <td className="px-3 py-2">{log.started_at ? format(new Date(log.started_at), 'dd MMM yyyy HH:mm') : '-'}</td>
                          <td className="px-3 py-2">{log.duration_minutes ? `${log.duration_minutes} min` : '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Packaging Declaration Modal */}
      <Dialog open={showPkgModal} onOpenChange={(open) => setShowPkgModal(open)}>
        <DialogContent className="max-w-3xl p-0 overflow-hidden border-none bg-transparent">
          <div className="p-6 bg-white rounded-2xl shadow-2xl">
            {selected && (
              <PackagingDeclaration
                productionOrderId={selected.id}
                actualOutputQty={
                  selected.unit === 'tonnes'
                    ? (output.actual_qty || selected.actual_qty || 0)
                    : (output.actual_qty || selected.actual_qty || 0) / 1000
                }
                formulationId={selected.formulation_id}
                unitSize={selected.unit_size}
                formulationName={getOrderFormulationName(selected)}
                onSave={handlePkgConfirm}
                disabled={saving}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmDialog.open} onOpenChange={(open) => { if (!open) closeConfirmDialog(); }}>
        <DialogContent className="max-w-md p-0 overflow-hidden rounded-2xl border-0 shadow-2xl">
          <div
            className={`px-6 py-5 text-white flex items-start gap-3.5 ${
              confirmDialog.destructive
                ? 'bg-gradient-to-r from-slate-900 via-red-950 to-rose-900'
                : 'bg-gradient-to-r from-slate-900 via-emerald-950 to-teal-900'
            }`}
          >
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                confirmDialog.destructive
                  ? 'bg-red-500/20 border-red-400/30 text-red-300'
                  : 'bg-emerald-500/20 border-emerald-400/30 text-emerald-300'
              }`}
            >
              {confirmDialog.destructive ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <CheckCircle2 className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold tracking-tight text-white">{confirmDialog.title}</h3>
              {confirmDialog.subtitle && (
                <p className="text-xs font-medium text-emerald-200/80 mt-0.5 truncate">
                  {confirmDialog.subtitle}
                </p>
              )}
            </div>
          </div>

          <div className="p-6 bg-white space-y-4">
            <p className="text-sm leading-relaxed text-slate-600">{confirmDialog.message}</p>

            {confirmDialog.details && confirmDialog.details.length > 0 && (
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3.5">
                {confirmDialog.details.map((item) => (
                  <div key={item.label} className="min-w-0">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      {item.label}
                    </div>
                    <div className="text-sm font-semibold text-slate-800 mt-0.5 truncate">
                      {item.value}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-slate-100">
              <button
                onClick={closeConfirmDialog}
                disabled={confirmingAction}
                className="px-4 py-2 text-sm font-medium border border-slate-200 text-slate-700 rounded-xl hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmDialog}
                disabled={confirmingAction}
                className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white rounded-xl shadow-sm transition-colors disabled:opacity-50 ${
                  confirmDialog.destructive
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-teal-600 hover:bg-teal-700'
                }`}
              >
                {confirmingAction && <RefreshCw className="w-4 h-4 animate-spin" />}
                {confirmingAction ? 'Processing...' : confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Minimized Floating Workspace Dock */}
      {minimizedModal === 'detail' && showDetail && selected && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-3 rounded-2xl border border-slate-700 bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-4 py-3 text-white shadow-2xl shadow-slate-950/40">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-teal-500/20 border border-teal-400/30 text-teal-300">
            <Factory className="h-4 w-4" />
          </div>
          <div className="min-w-0 pr-2">
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-extrabold text-white">{selected.batch_number}</span>
              {renderOrderStage(selected, true)}
            </div>
            <p className="text-[11px] text-slate-300 truncate max-w-[220px]">
              {getOrderFormulationName(selected) || 'Production Batch'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMinimizedModal(null)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#f39200] hover:bg-[#e08500] px-3 py-1.5 text-xs font-bold text-white shadow-sm transition-colors"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            Restore
          </button>
          <button
            type="button"
            onClick={() => {
              setMinimizedModal(null);
              setShowDetail(false);
            }}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white transition-colors"
            title="Close workspace"
            aria-label="Close workspace"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Admin / Finance Replace Material Dialog */}
      <Dialog
        open={!!replacingMaterial}
        onOpenChange={(open) => {
          if (!open && !replacingSaving) {
            setReplacingMaterial(null);
            setReplacementMaterialId('');
          }
        }}
      >
        <DialogContent className="max-w-lg p-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
          <div className="bg-gradient-to-r from-[#0a1829] via-[#0d2238] to-[#0b3542] px-5 py-4 text-white">
            <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-amber-300">
              <ArrowRightLeft className="w-3.5 h-3.5" />
              Admin &amp; Finance Material Swap
            </div>
            <h3 className="mt-1 text-base font-extrabold">Replace Raw Material on {selected?.batch_number}</h3>
            <p className="text-xs text-slate-300 mt-0.5">
              Swap an incorrect or deleted material before stock is issued to Sage. Quantity ({replacingMaterial?.planned_qty?.toLocaleString?.() || 0} {replacingMaterial?.unit || 'kg'}) stays unchanged.
            </p>
          </div>
          <div className="p-5 space-y-4">
            <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-3.5 py-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-rose-700">Current Material (Replacing)</div>
              <div className="mt-0.5 flex items-center justify-between gap-2">
                <div>
                  <span className="text-sm font-bold text-slate-900">{replacingMaterial?.raw_materials?.name || 'Unknown'}</span>
                  <span className="ml-2 rounded bg-white px-1.5 py-0.5 font-mono text-[11px] font-bold text-rose-700 border border-rose-200">
                    {replacingMaterial?.raw_materials?.code}
                  </span>
                </div>
                <span className="font-mono text-xs font-bold text-slate-700">
                  {Number(replacingMaterial?.planned_qty || 0).toLocaleString()} {replacingMaterial?.unit || 'kg'}
                </span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">Replacement Material (Active Sage Stock) *</label>
              {loadingReplacementCatalog ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-500">
                  Loading active raw materials...
                </div>
              ) : (
                <SearchableSelect
                  value={replacementMaterialId}
                  onChange={setReplacementMaterialId}
                  title="Active Raw Materials Catalogue"
                  placeholder="Search replacement material (e.g. Broiler Finisher Premix / BFP0001)..."
                  searchPlaceholder="Type material name or Sage code..."
                  options={replacementCatalog
                    .filter((m) => !detailMaterials.some((dm) => dm.raw_material_id === m.id))
                    .map((m) => ({
                      value: m.id,
                      code: m.code || m.sage_code || '',
                      label: m.name,
                      sublabel: `Stock: ${Number(m.current_stock || 0).toLocaleString()} ${m.unit || 'kg'} · Cost: $${Number(m.cost_per_unit || 0).toFixed(4)}`,
                      unit: m.unit || 'kg',
                      group: m.category || 'Raw Materials',
                      keywords: `${m.code || ''} ${m.sage_code || ''} ${m.name || ''}`,
                    }))}
                />
              )}
            </div>

            {selected?.formulation_id && (
              <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={alsoUpdateBomOnReplace}
                  onChange={(e) => setAlsoUpdateBomOnReplace(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  <strong className="text-slate-900">Also update this formula&apos;s BOM ({(selected as any)?.formulations?.code || 'BOM'})</strong> so future production orders automatically use the new material instead of {replacingMaterial?.raw_materials?.code}.
                </span>
              </label>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setReplacingMaterial(null);
                  setReplacementMaterialId('');
                }}
                disabled={replacingSaving}
                className="px-4 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmReplaceMaterial}
                disabled={replacingSaving || !replacementMaterialId}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-extrabold text-white bg-teal-600 hover:bg-teal-700 rounded-xl shadow-sm transition-colors disabled:opacity-50"
              >
                {replacingSaving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <ArrowRightLeft className="w-3.5 h-3.5" />}
                {replacingSaving ? 'Replacing...' : 'Confirm Replacement'}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {minimizedModal === 'create' && showCreate && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-3 rounded-2xl border border-slate-700 bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-4 py-3 text-white shadow-2xl shadow-slate-950/40">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/20 border border-amber-400/30 text-amber-300">
            <Plus className="h-4 w-4" />
          </div>
          <div className="min-w-0 pr-2">
            <div className="text-xs font-extrabold text-white">New Production Order</div>
            <p className="text-[11px] text-slate-300 font-mono">{form.batch_number || 'Draft'}</p>
          </div>
          <button
            type="button"
            onClick={() => setMinimizedModal(null)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#f39200] hover:bg-[#e08500] px-3 py-1.5 text-xs font-bold text-white shadow-sm transition-colors"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            Restore
          </button>
          <button
            type="button"
            onClick={() => {
              setMinimizedModal(null);
              setShowCreate(false);
            }}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white transition-colors"
            title="Close draft"
            aria-label="Close draft"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      </div>
    </div>
  );
}
