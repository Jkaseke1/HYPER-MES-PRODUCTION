import { Fragment, useState, useEffect, useMemo, useRef } from 'react';
import { Boxes, Search, RefreshCw, AlertTriangle, Package, Calendar, CheckCircle2, Loader2, Truck, UserRound, X, SlidersHorizontal, Radio, Activity, ArrowUpRight, ChevronDown, ChevronRight, Pencil, Scale, Eye, EyeOff } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { transferSyncStatus } from '../lib/transferSyncStatus';
import { incomingIstDate } from '../lib/incomingIstDate';
import { incomingReceiptBlockReason } from '../lib/incomingReceiptSafety';
import { transferQuantitySummary } from '../lib/transferQuantitySummary';
import {
  buildFinishedGoodExclusionSets,
  isExcludedFromProductionRawMaterials,
  NON_STOCK_SAGE_CODES,
  normalizeMaterialCode,
} from '../lib/productionWarehouseFilter';
import SageTransferHistory from '../components/SageTransferHistory';
import ProductionWarehouseERP from '../components/warehouse/ProductionWarehouseERP';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { bagSizeKg, bagsFromKg } from '../lib/bagUnits';
import './ProductionWarehousePage.css';

interface TransferRow {
  id: string;
  raw_material_id: string;
  quantity: number;
  unit: string;
  movement_date: string;
  batch_number: string;
  notes: string;
  created_at: string;
  reference_type?: string | null;
  raw_materials?: { name: string; code: string; unit: string };
}

interface AggregatedMaterial {
  raw_material_id: string;
  name: string;
  code: string;
  sage_code?: string | null;
  category?: string | null;
  cost_per_unit?: number;
  unit: string;
  mes_ledger_quantity: number;
  sage_pd_quantity: number | null;
  sage_pd_synced_at: string | null;
  last_transfer: string | null;
  transfer_count: number;
  transfers: TransferRow[];
  production_reorder_level: number;
}

interface ProductionMaterialSetting { id: string; name: string; code: string; sage_code?: string | null; category?: string | null; cost_per_unit?: number; unit: string; reorder_level: number; production_reorder_level?: number; }

import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

interface PendingTransfer {
  id: string;
  transfer_number: string;
  raw_material_id: string;
  quantity: number;
  unit: string;
  status: string;
  transfer_batch_key?: string | null;
  created_at: string;
  transfer_date?: string | null;
  purpose?: string;
  notes?: string;
  requester?: { full_name?: string | null } | null;
  receiver?: { full_name?: string | null } | null;
  production_approved_at?: string | null;
  raw_materials?: { name: string; code: string; unit?: string };
}


interface SageTransferStatus extends PendingTransfer {
  sync_log_id: string;
  sync_status: 'success' | 'failed' | 'pending' | 'processing' | 'retry';
  sync_message?: string | null;
  sync_updated_at: string;
}

interface IncomingStage {
  label: string;
  detail: string;
  tone: 'amber' | 'blue' | 'emerald' | 'orange' | 'rose' | 'slate';
  canReceive: boolean;
}

interface IncomingSyncStage {
  sync_error_details?: { postingOutcomeUnknown?: boolean };
  sync_created_at?: string;
  sage_environment?: string;
  sync_status: SageTransferStatus['sync_status'];
  sync_message?: string | null;
  sync_updated_at: string;
  sdk_posted_at?: string | null;
}

interface LineSageStage {
  label: string;
  detail: string;
  className: string;
}

interface MaterialTransferReversal {
  original_transfer_id: string;
  reversal_number: string;
  status: 'pending' | 'processing' | 'posted' | 'failed' | 'cancelled';
  sage_reference?: string | null;
  failure_message?: string | null;
}

interface IncomingBundle {
  key: string;
  transfers: PendingTransfer[];
  pendingTransfers: PendingTransfer[];
  purpose: string;
  requester: string;
  createdAt: string;
  istDate: ReturnType<typeof incomingIstDate>;
  totalQuantity: string;
}

type ReceiptNotice = { tone: 'success' | 'error'; message: string } | null;

const formatWarehouseQuantity = (value: number) =>
  value.toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 4 });

export default function ProductionWarehousePage({ mode = 'warehouse' }: { mode?: 'warehouse' | 'receiving' }) {
  const { profile } = useAuth();
  const isProductionReceiver = profile?.role === 'production_receiver';
  // Keep the UI aligned with approve_material_transfer_to_production on the API.
  const canApproveMaterialTransfer = [
    'admin',
    'production_manager',
    'production_officer',
    'supervisor',
    'logistics',
    'finance',
    'accountant',
    'production_receiver',
  ].includes(profile?.role || '');
  const canAdminEditIstLine = ['admin', 'administrator', 'md', 'managing_director', 'finance'].includes(
    String(profile?.role || '').toLowerCase()
  );
  const canAlignPdBalance = ['admin', 'administrator', 'md', 'managing_director', 'finance', 'accountant'].includes(
    String(profile?.role || '').toLowerCase()
  );
  const [editingTransferLine, setEditingTransferLine] = useState<PendingTransfer | null>(null);
  const [editMaterialId, setEditMaterialId] = useState('');
  const [editMaterialSearch, setEditMaterialSearch] = useState('');
  const [editQuantity, setEditQuantity] = useState('');
  const [editReason, setEditReason] = useState('');
  const [savingTransferEdit, setSavingTransferEdit] = useState(false);
  const [aligningMaterial, setAligningMaterial] = useState<AggregatedMaterial | null>(null);
  const [alignTargetQty, setAlignTargetQty] = useState('');
  const [alignReason, setAlignReason] = useState('');
  const [alignReference, setAlignReference] = useState('');
  const [savingAlignment, setSavingAlignment] = useState(false);
  const [showBulkAlignModal, setShowBulkAlignModal] = useState(false);
  const [bulkAlignReason, setBulkAlignReason] = useState('');
  const [bulkAlignReference, setBulkAlignReference] = useState('');
  const [savingBulkAlignment, setSavingBulkAlignment] = useState(false);
  const [transfers, setTransfers] = useState<TransferRow[]>([]);
  const [balances, setBalances] = useState<Record<string, number>>({});
  const [sageProductionBalances, setSageProductionBalances] = useState<Record<string, { quantity: number; syncedAt: string | null }>>({});
  const [sageProductionByCode, setSageProductionByCode] = useState<Record<string, { quantity: number; syncedAt: string | null }>>({});
  const [finishedGoodCodes, setFinishedGoodCodes] = useState<Set<string>>(() => new Set());
  const [finishedGoodRawMaterialIds, setFinishedGoodRawMaterialIds] = useState<Set<string>>(() => new Set());
  const [pdFinishedGoods, setPdFinishedGoods] = useState<Array<{ code: string; name: string; bags: number; bagKg: number; totalKg: number; syncedAt: string | null }>>([]);
  const [stockFilter, setStockFilter] = useState<'all' | 'in_stock' | 'low' | 'variance'>('all');
  const [hideZeroStock, setHideZeroStock] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('plantcontrol_pd_hide_zero_stock') === 'true';
    } catch {
      return false;
    }
  });
  const toggleHideZeroStock = () => {
    setHideZeroStock((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('plantcontrol_pd_hide_zero_stock', String(next));
      } catch {
        // Ignore storage quota/privacy mode errors.
      }
      return next;
    });
  };
  const [pendingAcceptanceTransfers, setPendingAcceptanceTransfers] = useState<PendingTransfer[]>([]);
  const [incomingTransfers, setIncomingTransfers] = useState<PendingTransfer[]>([]);
  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const [receivingBundleKey, setReceivingBundleKey] = useState<string | null>(null);
  const [selectedIncomingBundleKey, setSelectedIncomingBundleKey] = useState<string | null>(null);
  const [hasProcessedIncomingIst, setHasProcessedIncomingIst] = useState(false);
  const [expandedIncomingBundle, setExpandedIncomingBundle] = useState<string | null>(null);
  const [receiptToConfirm, setReceiptToConfirm] = useState<PendingTransfer | null>(null);
  const [receiptNotice, setReceiptNotice] = useState<ReceiptNotice>(null);
  const [loading, setLoading] = useState(true);
  const [pageView, setPageView] = useState<'receiving' | 'stock' | 'sage'>(mode === 'receiving' ? 'receiving' : 'stock');

  useEffect(() => {
    setPageView(mode === 'receiving' ? 'receiving' : 'stock');
  }, [mode]);
  const [incomingFilter, setIncomingFilter] = useState<'all' | 'awaiting' | 'processed'>('all');
  const [incomingSearch, setIncomingSearch] = useState('');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState(new Date());
  const [materialSettings, setMaterialSettings] = useState<ProductionMaterialSetting[]>([]);
  const [thresholdDraft, setThresholdDraft] = useState<Record<string, string>>({});
  const [lastAlertSignature, setLastAlertSignature] = useState('');
  const [incomingSyncByTransferId, setIncomingSyncByTransferId] = useState<Record<string, IncomingSyncStage>>({});
  const [incomingReversalsByTransferId, setIncomingReversalsByTransferId] = useState<Record<string, MaterialTransferReversal>>({});
  const [receiptChecksReady, setReceiptChecksReady] = useState(false);
  const [receiptChecksError, setReceiptChecksError] = useState<string | null>(null);
  const [receiptChecksRefreshing, setReceiptChecksRefreshing] = useState(false);
  const refreshInFlight = useRef(false);
  const refreshQueued = useRef(false);
  const realtimeRefreshTimer = useRef<number | null>(null);

  async function fetchTransfers(silent = false) {
    if (refreshInFlight.current) {
      refreshQueued.current = true;
      return;
    }
    refreshInFlight.current = true;
    setReceiptChecksRefreshing(true);
    if (!silent) setLoading(true);
    try {
    const [
      { data: smData, error: smError },
      { data: wbData, error: wbError },
      { data: sagePdData, error: sagePdError },
      { data: incomingData, error: pendingError },
      { data: settingsData, error: settingsError },
      { data: formulationsData, error: formulationsError },
    ] = await Promise.all([
      supabase
        .from('stock_movements')
        .select('id, raw_material_id, quantity, unit, movement_date, batch_number, notes, created_at, reference_type, raw_materials(name, code, unit)')
        .eq('movement_type', 'production_input')
        .order('created_at', { ascending: false }),
      supabase
        .from('warehouse_stock_balances')
        .select('raw_material_id, quantity, warehouses!inner(code)')
        .eq('warehouses.code', 'PRODUCTION'),
      supabase
        .from('sage_stock_balances')
        .select('raw_material_id, formulation_id, sage_code, quantity, last_synced_at, formulations(name, code)')
        .eq('warehouse_id', 19),
      supabase
        .from('material_transfers')
        .select('id, transfer_number, raw_material_id, quantity, unit, status, transfer_batch_key, purpose, notes, transfer_date, created_at, production_approved_at, receiver:profiles!production_approved_by(full_name), requester:profiles!requested_by(full_name), raw_materials(name, code, unit)')
        .in('status', ['in_buffer', 'received'])
        .order('created_at', { ascending: false })
        .limit(500),
      supabase.from('raw_materials').select('*').eq('is_active', true).order('name'),
      supabase.from('formulations').select('code, sage_code'),
    ]);
    if (smError) console.error('Failed to load production movements:', smError);
    if (wbError) console.error('Failed to load production balances:', wbError);
    if (sagePdError) console.error('Failed to load Sage Production balances:', sagePdError);
    if (pendingError) console.error('Failed to load incoming production transfers:', pendingError);
    if (settingsError) console.error('Failed to load production stock thresholds:', settingsError);
    if (formulationsError) console.error('Failed to load formulations for PD filtering:', formulationsError);
    if (pendingError) throw new Error('Incoming transfer checks failed. Refresh before receiving.');

    setTransfers((smData as any) || []);
    const nextIncomingTransfers = (incomingData as any) || [];
    setIncomingTransfers(nextIncomingTransfers);
    setPendingAcceptanceTransfers(nextIncomingTransfers.filter((transfer: PendingTransfer) => transfer.status === 'in_buffer'));

    const incomingTransferIds = nextIncomingTransfers.map((transfer: PendingTransfer) => transfer.id);
    if (incomingTransferIds.length > 0) {
      const [
        { data: incomingSyncRows, error: incomingSyncError },
        { data: incomingReversalRows, error: incomingReversalsError },
      ] = await Promise.all([
        supabase
          .from('sync_log')
          .select('id, reference_id, status, message, created_at, updated_at, sage_response, error_details')
          .eq('event_type', 'material_transfer_to_production')
          .in('reference_id', incomingTransferIds)
          .in('status', ['success', 'failed', 'pending', 'processing', 'retry'])
          .order('updated_at', { ascending: false }),
        supabase
          .from('material_transfer_reversals')
          .select('original_transfer_id, reversal_number, status, sage_reference, failure_message')
          .in('original_transfer_id', incomingTransferIds)
          .order('requested_at', { ascending: false }),
      ]);
      if (incomingSyncError) {
        console.error('Failed to load incoming transfer stages:', incomingSyncError);
      } else {
        const nextIncomingSync: Record<string, IncomingSyncStage> = {};
        (incomingSyncRows || []).forEach((row: any) => {
          if (!nextIncomingSync[row.reference_id]) {
            nextIncomingSync[row.reference_id] = {
              sync_created_at: row.created_at,
              sync_error_details: row.error_details,
              sage_environment: row.sage_response?.environment,
              sync_status: row.status,
              sync_message: row.message,
              sync_updated_at: row.updated_at,
              sdk_posted_at: row.sage_response?.postedAtUtc || null,
            };
          }
        });
        setIncomingSyncByTransferId(nextIncomingSync);
      }
      if (incomingReversalsError) {
        console.error('Failed to load incoming transfer returns:', incomingReversalsError);
      } else {
        const nextIncomingReversals: Record<string, MaterialTransferReversal> = {};
        (incomingReversalRows || []).forEach((row: MaterialTransferReversal) => {
          if (!nextIncomingReversals[row.original_transfer_id]) {
            nextIncomingReversals[row.original_transfer_id] = row;
          }
        });
        setIncomingReversalsByTransferId(nextIncomingReversals);
      }
      setReceiptChecksReady(!pendingError && !incomingSyncError && !incomingReversalsError);
      setReceiptChecksError(incomingSyncError || incomingReversalsError ? 'Sage queue or return checks failed. Refresh before receiving.' : null);
    } else {
      setIncomingSyncByTransferId({});
      setIncomingReversalsByTransferId({});
      setReceiptChecksReady(!pendingError);
      setReceiptChecksError(null);
    }

    setMaterialSettings((settingsData as ProductionMaterialSetting[]) || []);
    const balMap: Record<string, number> = {};
    (wbData as any || []).forEach((b: any) => {
      balMap[b.raw_material_id] = Number(b.quantity || 0);
    });
    setBalances(balMap);
    const { finishedGoodCodes: nextFgCodes, finishedGoodRawMaterialIds: nextFgRawMaterialIds } =
      buildFinishedGoodExclusionSets(formulationsData as any, sagePdData as any);
    setFinishedGoodCodes(nextFgCodes);
    setFinishedGoodRawMaterialIds(nextFgRawMaterialIds);

    const sagePdMap: Record<string, { quantity: number; syncedAt: string | null }> = {};
    const sagePdCodeMap: Record<string, { quantity: number; syncedAt: string | null }> = {};
    (sagePdData as any || []).forEach((balance: any) => {
      const qty = Number(balance.quantity || 0);
      const codeKey = normalizeMaterialCode(balance.sage_code);
      if (NON_STOCK_SAGE_CODES.has(codeKey) || qty >= 2147483647) return;
      const entry = {
        quantity: qty,
        syncedAt: balance.last_synced_at || null,
      };
      if (balance.raw_material_id) {
        sagePdMap[balance.raw_material_id] = entry;
      }
      // Keep code lookup available for dual-role manufactured raw materials
      // (e.g. FFS0001 Full Fat Soya Meal); pure Finished Goods are filtered
      // out of `aggregated` via isExcludedFromProductionRawMaterials.
      if (codeKey && !sagePdCodeMap[codeKey]) {
        sagePdCodeMap[codeKey] = entry;
      }
    });
    setSageProductionBalances(sagePdMap);
    setSageProductionByCode(sagePdCodeMap);
    const fgPdList = (sagePdData as any || [])
      .filter((b: any) => b.formulation_id && Number(b.quantity || 0) > 0)
      .map((b: any) => {
        const f = Array.isArray(b.formulations) ? b.formulations[0] : b.formulations;
        const name = f?.name || b.sage_code;
        const code = f?.code || b.sage_code;
        const match = String(name || '').match(/(\d+)\s*kg/i) || String(code || '').match(/(\d+)$/);
        const bagKg = match ? bagSizeKg(match[1], 50) : 50;
        const totalKg = Number(b.quantity || 0);
        const bags = bagsFromKg(totalKg, bagKg);
        return { code, name, bags, bagKg, totalKg, syncedAt: b.last_synced_at || null };
      })
      .sort((a: any, b: any) => a.name.localeCompare(b.name));
    setPdFinishedGoods(fgPdList);
    setLastRefresh(new Date());
    } catch (error: any) {
      setReceiptChecksReady(false);
      setReceiptChecksError(error?.message || 'Receipt checks failed. Refresh before receiving.');
    } finally {
      refreshInFlight.current = false;
      setReceiptChecksRefreshing(false);
      if (!silent) setLoading(false);
      if (refreshQueued.current) {
        refreshQueued.current = false;
        window.setTimeout(() => void fetchTransfers(true), 150);
      }
    }
  }

  function openAlignModal(material: AggregatedMaterial) {
    const defaultTarget = material.sage_pd_quantity !== null
      ? material.sage_pd_quantity
      : Math.max(0, material.mes_ledger_quantity);
    setAligningMaterial(material);
    setAlignTargetQty(String(defaultTarget));
    setAlignReference(`PD-ALIGN-${format(new Date(), 'yyyyMMdd')}`);
    setAlignReason('');
  }

  async function handleConfirmAlignMaterial() {
    if (!aligningMaterial) return;
    const targetNum = Number(alignTargetQty);
    if (!Number.isFinite(targetNum) || targetNum < 0) {
      toast.error('Target PD floor balance must be zero or greater');
      return;
    }
    if (!alignReason.trim()) {
      toast.error('Please enter a written reason for the audit trail');
      return;
    }
    setSavingAlignment(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.id) throw new Error('User not authenticated');

      const { data, error } = await supabase.rpc('align_pd_floor_balance', {
        p_raw_material_id: aligningMaterial.raw_material_id,
        p_target_quantity: targetNum,
        p_aligned_by: user.id,
        p_reason: alignReason.trim(),
        p_reference: alignReference.trim() || null,
      });

      if (error) throw error;
      const result = data as any;
      if (result?.status === 'already_aligned') {
        toast.success(`${aligningMaterial.name} is already aligned at ${formatWarehouseQuantity(targetNum)} ${aligningMaterial.unit}`);
      } else {
        toast.success(
          `Aligned ${aligningMaterial.name} (${aligningMaterial.code}) PD floor ledger to ${formatWarehouseQuantity(targetNum)} ${aligningMaterial.unit}`
        );
      }
      setAligningMaterial(null);
      await fetchTransfers(true);
    } catch (err: any) {
      toast.error(err?.message || 'Could not align PD floor balance');
    } finally {
      setSavingAlignment(false);
    }
  }

  function openBulkAlignModal() {
    setBulkAlignReference(`PD-ALIGN-${format(new Date(), 'yyyyMMdd')}`);
    setBulkAlignReason('');
    setShowBulkAlignModal(true);
  }

  async function handleConfirmBulkAlign() {
    if (!bulkAlignReason.trim()) {
      toast.error('Please enter a written reason for the audit trail');
      return;
    }
    if (varianceMaterials.length === 0) {
      setShowBulkAlignModal(false);
      return;
    }
    setSavingBulkAlignment(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.id) throw new Error('User not authenticated');

      let alignedCount = 0;
      const failures: string[] = [];
      for (const m of varianceMaterials) {
        if (m.sage_pd_quantity === null) continue;
        const { error } = await supabase.rpc('align_pd_floor_balance', {
          p_raw_material_id: m.raw_material_id,
          p_target_quantity: m.sage_pd_quantity,
          p_aligned_by: user.id,
          p_reason: bulkAlignReason.trim(),
          p_reference: bulkAlignReference.trim() || null,
        });
        if (error) {
          failures.push(`${m.code}: ${error.message}`);
        } else {
          alignedCount += 1;
        }
      }

      await fetchTransfers(true);
      if (failures.length > 0) {
        toast.error(`Aligned ${alignedCount} item(s); ${failures.length} failed (${failures[0]})`);
      } else {
        toast.success(`Aligned ${alignedCount} PD floor material${alignedCount === 1 ? '' : 's'} to live Sage PD (WH 19)`);
        setShowBulkAlignModal(false);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Could not complete bulk PD floor alignment');
    } finally {
      setSavingBulkAlignment(false);
    }
  }

  function openEditTransferLine(transfer: PendingTransfer) {
    setEditingTransferLine(transfer);
    setEditMaterialId(transfer.raw_material_id);
    setEditMaterialSearch('');
    setEditQuantity(String(transfer.quantity ?? ''));
    setEditReason('');
  }

  async function handleSaveTransferLineEdit() {
    if (!editingTransferLine) return;
    const qtyNum = Number(editQuantity);
    if (!editMaterialId) {
      toast.error('Please select the correct raw material');
      return;
    }
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      toast.error('Quantity must be greater than zero');
      return;
    }
    setSavingTransferEdit(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.id) throw new Error('User not authenticated');

      const { data, error } = await supabase.rpc('admin_edit_buffer_material_transfer', {
        p_transfer_id: editingTransferLine.id,
        p_new_raw_material_id: editMaterialId,
        p_new_quantity: qtyNum,
        p_edited_by: user.id,
        p_reason: editReason.trim() || null,
      });

      if (error) throw error;
      const result = data as any;
      toast.success(
        `Updated IST line to ${result?.new_name || 'material'} (${result?.new_code || ''}) · ${qtyNum.toLocaleString()} kg`
      );
      setEditingTransferLine(null);
      await fetchTransfers(true);
    } catch (err: any) {
      toast.error(err?.message || 'Could not update IST transfer line');
    } finally {
      setSavingTransferEdit(false);
    }
  }

  async function handleAcceptToProduction(transfer: PendingTransfer) {
    setAcceptingId(transfer.id);
    setReceiptNotice(null);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.id) throw new Error('User not authenticated');

      const { error } = await supabase.rpc('approve_material_transfer_to_production', {
        p_transfer_id: transfer.id,
        p_approved_by: user.id,
      });

      if (error) throw error;

      setReceiptToConfirm(null);
      setReceiptNotice({
        tone: 'success',
        message: `${transfer.raw_materials?.name || 'Material'} received locally in PD. Sage posting is queued and not yet confirmed.`,
      });
      await fetchTransfers(true);
    } catch (err: any) {
      setReceiptNotice({
        tone: 'error',
        message: err?.message || 'The transfer could not be received. Please try again.',
      });
    } finally {
      setAcceptingId(null);
    }
  }

  useEffect(() => { fetchTransfers(); }, []);

  useEffect(() => {
    const scheduleRealtimeRefresh = () => {
      if (realtimeRefreshTimer.current !== null) window.clearTimeout(realtimeRefreshTimer.current);
      realtimeRefreshTimer.current = window.setTimeout(() => {
        realtimeRefreshTimer.current = null;
        void fetchTransfers(true);
      }, 300);
    };
    const channel = supabase
      .channel('production-warehouse-live-updates')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stock_movements' }, () => {
        scheduleRealtimeRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sage_stock_balances' }, () => {
        scheduleRealtimeRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'warehouse_stock_balances' }, () => {
        scheduleRealtimeRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'material_transfers' }, () => {
        scheduleRealtimeRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'material_transfer_reversals' }, () => {
        scheduleRealtimeRefresh();
      })
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'sync_log',
        filter: 'event_type=eq.material_transfer_to_production',
      }, () => {
        scheduleRealtimeRefresh();
      })
      .subscribe();

    const intervalId = window.setInterval(() => {
      fetchTransfers(true);
    }, 15000);

    return () => {
      window.clearInterval(intervalId);
      if (realtimeRefreshTimer.current !== null) window.clearTimeout(realtimeRefreshTimer.current);
      supabase.removeChannel(channel);
    };
  }, []);

  const aggregated = useMemo<AggregatedMaterial[]>(() => {
    const settingById = new Map(materialSettings.map((setting) => [setting.id, setting]));
    const map: Record<string, AggregatedMaterial> = {};
    for (const t of transfers) {
      const id = t.raw_material_id;
      const setting = settingById.get(id);
      const transferCode = (t.raw_materials as any)?.code || setting?.code || '';
      if (
        isExcludedFromProductionRawMaterials(
          {
            id,
            code: transferCode,
            sage_code: setting?.sage_code,
            category: setting?.category,
            hasFloorActivity: true,
          },
          finishedGoodCodes,
          finishedGoodRawMaterialIds,
        )
      ) {
        continue;
      }
      if (!map[id]) {
        map[id] = {
          raw_material_id: id,
          name: (t.raw_materials as any)?.name || 'Unknown',
          code: transferCode,
          sage_code: setting?.sage_code,
          category: setting?.category,
          cost_per_unit: Number(setting?.cost_per_unit || 0),
          unit: (t.raw_materials as any)?.unit || t.unit,
          mes_ledger_quantity: 0,
          sage_pd_quantity: null,
          sage_pd_synced_at: null,
          last_transfer: t.movement_date || t.created_at,
          transfer_count: 0,
          transfers: [],
          production_reorder_level: 0,
        };
      }
      map[id].mes_ledger_quantity += Number(t.quantity || 0);
      map[id].transfer_count += 1;
      map[id].transfers.push(t);
      if (map[id].last_transfer === null || (t.movement_date || t.created_at) > map[id].last_transfer) {
        map[id].last_transfer = t.movement_date || t.created_at;
      }
    }
    for (const setting of materialSettings) {
      if (
        isExcludedFromProductionRawMaterials(
          {
            ...setting,
            hasFloorActivity: balances[setting.id] !== undefined || Boolean(map[setting.id]),
          },
          finishedGoodCodes,
          finishedGoodRawMaterialIds,
        )
      ) {
        continue;
      }
      const threshold = Number(setting.production_reorder_level ?? setting.reorder_level ?? 0);
      if (!map[setting.id]) {
        map[setting.id] = {
          raw_material_id: setting.id,
          name: setting.name,
          code: setting.code,
          sage_code: setting.sage_code,
          category: setting.category,
          cost_per_unit: Number(setting.cost_per_unit || 0),
          unit: setting.unit,
          mes_ledger_quantity: 0,
          sage_pd_quantity: null,
          sage_pd_synced_at: null,
          last_transfer: null,
          transfer_count: 0,
          transfers: [],
          production_reorder_level: threshold,
        };
      } else {
        map[setting.id].production_reorder_level = threshold;
        map[setting.id].sage_code = setting.sage_code;
        map[setting.id].category = setting.category;
        map[setting.id].cost_per_unit = Number(setting.cost_per_unit || 0);
      }
    }
    for (const id of Object.keys(map)) {
      if (balances[id] !== undefined) {
        map[id].mes_ledger_quantity = balances[id];
      }
      const codeKey = normalizeMaterialCode(map[id].sage_code || map[id].code);
      const pdEntry = sageProductionBalances[id] ?? (codeKey ? sageProductionByCode[codeKey] : undefined);
      if (pdEntry !== undefined) {
        map[id].sage_pd_quantity = pdEntry.quantity;
        map[id].sage_pd_synced_at = pdEntry.syncedAt;
      }
    }
    return Object.values(map).sort((a, b) => a.name.localeCompare(b.name));
  }, [transfers, balances, sageProductionBalances, sageProductionByCode, materialSettings, finishedGoodCodes, finishedGoodRawMaterialIds]);

  const varianceMaterials = useMemo(
    () => aggregated.filter((m) => m.sage_pd_quantity !== null && Math.abs(m.sage_pd_quantity - Math.max(0, m.mes_ledger_quantity)) > 0.01),
    [aggregated],
  );

  const stockCounts = useMemo(() => {
    let inStock = 0;
    let low = 0;
    let variance = 0;
    let zeroStock = 0;
    for (const m of aggregated) {
      const pdQty = m.sage_pd_quantity ?? 0;
      const mesQty = Math.max(0, m.mes_ledger_quantity);
      if (pdQty > 0) inStock += 1;
      if (pdQty <= 0 && mesQty <= 0) zeroStock += 1;
      if (m.production_reorder_level > 0 && (m.sage_pd_quantity !== null ? pdQty : mesQty) < m.production_reorder_level) low += 1;
      if (m.sage_pd_quantity !== null && Math.abs(pdQty - mesQty) > 0.01) variance += 1;
    }
    return { all: aggregated.length, inStock, low, variance, zeroStock };
  }, [aggregated]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return aggregated.filter((m) => {
      if (q && !m.name.toLowerCase().includes(q) && !m.code.toLowerCase().includes(q) && !(m.sage_code || '').toLowerCase().includes(q)) {
        return false;
      }
      const pdQty = m.sage_pd_quantity ?? 0;
      const mesQty = Math.max(0, m.mes_ledger_quantity);
      if (hideZeroStock && pdQty <= 0 && mesQty <= 0) return false;
      if (stockFilter === 'in_stock') return pdQty > 0;
      if (stockFilter === 'low') {
        const refQty = m.sage_pd_quantity !== null ? m.sage_pd_quantity : mesQty;
        return m.production_reorder_level > 0 && refQty < m.production_reorder_level;
      }
      if (stockFilter === 'variance') {
        return m.sage_pd_quantity !== null && Math.abs(pdQty - mesQty) > 0.01;
      }
      return true;
    });
  }, [aggregated, search, stockFilter, hideZeroStock]);

  const totalMaterials = aggregated.length;
  const totalSagePdQty = transferQuantitySummary(aggregated.map(material => ({ quantity: Math.max(0, material.sage_pd_quantity || 0), unit: material.unit })));
  const lastSagePdSync = aggregated.reduce<string | null>((latest, material) => {
    if (!material.sage_pd_synced_at) return latest;
    if (!latest || new Date(material.sage_pd_synced_at) > new Date(latest)) return material.sage_pd_synced_at;
    return latest;
  }, null);
  const recentCount = aggregated.filter(m => {
    if (!m.last_transfer) return false;
    const d = new Date(m.last_transfer);
    const diff = (Date.now() - d.getTime()) / (1000 * 60 * 60 * 24);
    return diff <= 7;
  }).length;
  const pendingReceiptQuantity = transferQuantitySummary(pendingAcceptanceTransfers);
  const incomingBundles = useMemo<IncomingBundle[]>(() => {
    const groups = new Map<string, PendingTransfer[]>();
    incomingTransfers.forEach((transfer) => {
      const dateKey = incomingIstDate([transfer]).value || 'missing-ist-date';
      const requesterKey = transfer.requester?.full_name || 'Unknown requester';
      const key = transfer.transfer_batch_key || `${dateKey}|${transfer.purpose || 'Unspecified'}|${requesterKey}`;
      groups.set(key, [...(groups.get(key) || []), transfer]);
    });
    return [...groups.entries()].map(([key, group]) => ({
      key,
      transfers: group,
      pendingTransfers: group.filter((transfer) => transfer.status === 'in_buffer'),
      purpose: group[0].purpose || 'Unspecified transfer',
      requester: group[0].requester?.full_name || 'Unknown requester',
      createdAt: group[0].created_at,
      istDate: incomingIstDate(group),
      totalQuantity: transferQuantitySummary(group),
    }));
  }, [incomingTransfers]);
  const visibleIncomingBundles = useMemo(() => incomingBundles.filter((bundle) => {
    if (incomingFilter === 'awaiting' && bundle.pendingTransfers.length === 0) return false;
    if (incomingFilter === 'processed' && bundle.pendingTransfers.length > 0) return false;
    const query = incomingSearch.trim().toLowerCase();
    if (!query) return true;
    return [bundle.purpose, ...bundle.transfers.flatMap((transfer) => [
      transfer.transfer_number,
      incomingReversalsByTransferId[transfer.id]?.sage_reference || '',
    ])].some((reference) => reference.toLowerCase().includes(query));
  }), [incomingBundles, incomingFilter, incomingSearch, incomingReversalsByTransferId]);
  const expandedIncomingBundleData = useMemo(
    () => incomingBundles.find((bundle) => bundle.key === expandedIncomingBundle) || null,
    [incomingBundles, expandedIncomingBundle],
  );
  const getIncomingStage = (bundle: IncomingBundle): IncomingStage => {
    const waitingLines = bundle.pendingTransfers;
    if (waitingLines.length > 0) {
      if (!receiptChecksReady) return receiptChecksError
        ? { label: 'Receipt checks unavailable', detail: receiptChecksError, tone: 'rose', canReceive: false }
        : { label: 'Checking receipt', detail: 'Loading transfer, Sage queue and return checks.', tone: 'slate', canReceive: false };
      const blockReason = incomingReceiptBlockReason(waitingLines, incomingSyncByTransferId, incomingReversalsByTransferId);
      if (blockReason) return { label: 'Verify outstanding lines', detail: blockReason, tone: 'rose', canReceive: false };
      if (waitingLines.length !== bundle.transfers.length) {
        return { label: 'Partly received', detail: `${waitingLines.length} line${waitingLines.length === 1 ? '' : 's'} remain in Buffer. Resume receives only these lines; already received lines are excluded.`, tone: 'amber', canReceive: true };
      }
      return { label: 'Ready for production receipt', detail: 'All lines are allocated in Buffer and can now be received into Production Warehouse 19.', tone: 'amber', canReceive: true };
    }

    const returnLines = bundle.transfers
      .map((transfer) => incomingReversalsByTransferId[transfer.id])
      .filter(Boolean) as MaterialTransferReversal[];
    const completedReturns = returnLines.filter((reversal) => reversal.status === 'posted');
    if (completedReturns.length > 0) {
      const isWholeBundleReturned = completedReturns.length === bundle.transfers.length;
      return {
        label: isWholeBundleReturned ? 'Returned to RM' : 'Contains return to RM',
        detail: `${completedReturns.length} material${completedReturns.length === 1 ? '' : 's'} in this IST ${completedReturns.length === 1 ? 'was' : 'were'} Sage-confirmed as returned from Production to RM.`,
        tone: 'orange',
        canReceive: false,
      };
    }

    const syncLines = bundle.transfers.map((transfer) => incomingSyncByTransferId[transfer.id]).filter(Boolean);
    if (syncLines.some((sync) => sync.sync_status === 'failed' && sync.sync_error_details?.postingOutcomeUnknown)) {
      return { label: 'Sage outcome unknown: verify', detail: 'A posting response was lost or could not be recorded. Check Sage before retrying; the movement may already exist.', tone: 'rose', canReceive: false };
    }
    if (syncLines.some((sync) => sync.sync_status === 'failed')) {
      const failed = syncLines.find((sync) => sync.sync_status === 'failed');
      return { label: 'Sage posting failed', detail: failed?.sync_message || 'The RM to PD Sage posting failed and needs review.', tone: 'rose', canReceive: false };
    }
    const stages = syncLines.map((sync) => transferSyncStatus({ status: sync.sync_status, created_at: sync.sync_created_at, updated_at: sync.sync_updated_at, sage_response: { environment: sync.sage_environment } }));
    const delayed = stages.find((stage) => stage.delayed);
    const confirmedCount = stages.filter((stage) => stage.confirmed).length;
    if (delayed) return { label: delayed.label, detail: `PD received locally. ${confirmedCount}/${bundle.transfers.length} lines have Sage confirmation. Queue age exceeds five minutes; check bridge status before retrying.`, tone: 'rose', canReceive: false };
    if (syncLines.some((sync) => sync.sage_environment && sync.sage_environment.toLowerCase() !== 'production')) {
      return { label: 'Verify Production posting', detail: 'A response identifies a different Sage environment. Do not assume Production is posted or replay the transfer.', tone: 'amber', canReceive: false };
    }
    if (syncLines.some((sync) => sync.sync_status === 'processing')) {
      return { label: 'Processing: Sage not confirmed', detail: `PD received locally. ${confirmedCount}/${bundle.transfers.length} lines have Sage confirmation.`, tone: 'blue', canReceive: false };
    }
    if (syncLines.some((sync) => ['pending', 'retry'].includes(sync.sync_status))) {
      return { label: 'Queued: Sage not confirmed', detail: `PD received locally. ${confirmedCount}/${bundle.transfers.length} lines have Sage confirmation.`, tone: 'amber', canReceive: false };
    }
    if (syncLines.length === bundle.transfers.length && syncLines.every((sync) => sync.sync_status === 'success')) {
      return { label: 'Posted RM to PD', detail: 'Production receipt and the Sage RM to PD warehouse transfer are complete.', tone: 'emerald', canReceive: false };
    }
    return { label: 'Received: awaiting Sage queue', detail: 'Production receipt is complete; waiting for the Sage posting event to be created.', tone: 'slate', canReceive: false };
  };
  const stockHealth = useMemo(() => {
    const critical = aggregated.filter((m) => m.production_reorder_level > 0 && Number(m.sage_pd_quantity || 0) === 0);
    const low = aggregated.filter((m) => m.production_reorder_level > 0 && Number(m.sage_pd_quantity || 0) > 0 && Number(m.sage_pd_quantity || 0) <= m.production_reorder_level);
    return { critical, low, healthy: aggregated.length - critical.length - low.length };
  }, [aggregated]);
  const floorReadiness = totalMaterials ? Math.round((stockHealth.healthy / totalMaterials) * 100) : 100;
  const movedThisWeek = transferQuantitySummary(transfers
    .filter((transfer) => Date.now() - new Date(transfer.movement_date || transfer.created_at).getTime() <= 7 * 24 * 60 * 60 * 1000)
    .map((transfer) => ({ ...transfer, quantity: Math.abs(Number(transfer.quantity || 0)) })));

  useEffect(() => {
    const signature = [...stockHealth.critical, ...stockHealth.low].map((m) => `${m.raw_material_id}:${m.sage_pd_quantity}`).join('|');
    if (signature && signature !== lastAlertSignature) {
      const total = stockHealth.critical.length + stockHealth.low.length;
      toast.custom((notification) => (
        <div className="flex w-[360px] items-start gap-3 border border-amber-200 bg-white p-4 shadow-xl" role="status">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center bg-amber-100 text-amber-700">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-slate-900">Production stock needs attention</p>
            <p className="mt-0.5 text-xs leading-5 text-slate-600">
              {stockHealth.critical.length > 0 ? `${stockHealth.critical.length} critical` : `${total} below minimum`} in Production Warehouse.
            </p>
          </div>
          <button type="button" onClick={() => toast.dismiss(notification.id)} className="p-1 text-slate-400 hover:text-slate-700" aria-label="Dismiss stock alert">
            <X className="h-4 w-4" />
          </button>
        </div>
      ), { duration: 8000, position: 'top-right' });
    }
    setLastAlertSignature(signature);
  }, [stockHealth, lastAlertSignature]);

  async function saveProductionThreshold(materialId: string, value: string) {
    const threshold = Math.max(0, Number(value || 0));
    const { error } = await supabase.from('raw_materials').update({ production_reorder_level: threshold }).eq('id', materialId);
    if (error) {
      // Older databases may not yet have the separate Production threshold
      // column. Keep the control usable by persisting the established shared
      // reorder level until that additive migration is applied.
      const missingProductionThresholdColumn = error.code === 'PGRST204'
        || /production_reorder_level|column/i.test(error.message || '');
      if (!missingProductionThresholdColumn) return toast.error('Could not save the Production threshold. Please try again.');

      const { error: fallbackError } = await supabase
        .from('raw_materials')
        .update({ reorder_level: threshold })
        .eq('id', materialId);
      if (fallbackError) return toast.error('Could not save the stock threshold. Please try again.');

      setMaterialSettings((items) => items.map((item) => item.id === materialId
        ? { ...item, reorder_level: threshold, production_reorder_level: threshold }
        : item));
      toast.success('Production minimum saved using the current shared reorder level.');
      return;
    }
    setMaterialSettings((items) => items.map((item) => item.id === materialId ? { ...item, production_reorder_level: threshold } : item));
    toast.success('Production threshold saved.');
  }


  async function handleReceiveBundle(bundle: IncomingBundle) {
    if (receivingBundleKey) return;
    if (refreshInFlight.current) {
      setReceiptNotice({ tone: 'error', message: 'Receipt checks are refreshing. Wait for them to finish before receiving.' });
      return;
    }
    const stage = getIncomingStage(bundle);
    if (!stage.canReceive) {
      setReceiptNotice({ tone: 'error', message: stage.detail });
      return;
    }
    setReceivingBundleKey(bundle.key);
    setReceiptNotice(null);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.id) throw new Error('User not authenticated');
      const failures: string[] = [];
      for (const transfer of bundle.pendingTransfers) {
        const { error } = await supabase.rpc('approve_material_transfer_to_production', { p_transfer_id: transfer.id, p_approved_by: user.id });
        if (error) failures.push(`${transfer.raw_materials?.name || transfer.transfer_number}: ${error.message}`);
      }
      await fetchTransfers(true);
      setReceiptNotice(failures.length
        ? { tone: 'error', message: `${bundle.pendingTransfers.length - failures.length} of ${bundle.pendingTransfers.length} lines received. ${failures.join(' | ')}` }
        : { tone: 'success', message: `${bundle.pendingTransfers.length} materials received into Production Warehouse.` });
      setSelectedIncomingBundleKey(null);
      setHasProcessedIncomingIst(true);
    } catch (err: any) {
      setReceiptNotice({ tone: 'error', message: err?.message || 'The transfer bundle could not be received.' });
    } finally {
      setReceivingBundleKey(null);
    }
  }


  const getLineSageStage = (transfer: PendingTransfer): LineSageStage => {
    const reversal = incomingReversalsByTransferId[transfer.id];
    if (reversal?.status === 'posted') {
      return { label: 'Returned to RM', detail: `Sage confirmed the PD to RM return${reversal.sage_reference ? ` as ${reversal.sage_reference}` : ''}.`, className: 'border-orange-200 bg-orange-50 text-orange-700' };
    }
    if (reversal?.status === 'failed') {
      return { label: 'Return failed', detail: reversal.failure_message || 'The PD to RM return needs attention.', className: 'border-rose-200 bg-rose-50 text-rose-700' };
    }
    if (reversal?.status === 'processing') {
      return { label: 'Returning to RM', detail: 'The Sage bridge is posting this PD to RM return now.', className: 'border-sky-200 bg-sky-50 text-sky-700' };
    }
    if (reversal?.status === 'pending') {
      return { label: 'Return queued', detail: 'This PD to RM return is queued for Sage posting.', className: 'border-amber-200 bg-amber-50 text-amber-800' };
    }
    if (transfer.status !== 'received') {
      return { label: 'Awaiting receipt', detail: 'This line has not yet been received into Production Warehouse.', className: 'border-amber-200 bg-amber-50 text-amber-800' };
    }
    const sync = incomingSyncByTransferId[transfer.id];
    if (!sync) {
      return { label: 'Awaiting Sage queue', detail: 'Production receipt is complete; waiting for the Sage posting event.', className: 'border-slate-200 bg-slate-50 text-slate-700' };
    }
    const stage = transferSyncStatus({ status: sync.sync_status, created_at: sync.sync_created_at, updated_at: sync.sync_updated_at, sage_response: { environment: sync.sage_environment }, error_details: sync.sync_error_details });
    if (stage.delayed || sync.sync_error_details?.postingOutcomeUnknown || (sync.sync_status === 'success' && !stage.confirmed)) {
      return { label: stage.label, detail: 'PD receipt is recorded locally. Production Sage posting requires verification; do not blindly retry.', className: 'border-rose-200 bg-rose-50 text-rose-700' };
    }
    if (sync.sync_status === 'success') {
      return { label: 'Posted to Sage', detail: sync.sync_message || 'This RM to PD transfer was posted to Sage.', className: 'border-emerald-200 bg-emerald-50 text-emerald-700' };
    }
    if (sync.sync_status === 'failed') {
      return { label: 'Sage failed', detail: sync.sync_message || 'Sage posting failed for this material.', className: 'border-rose-200 bg-rose-50 text-rose-700' };
    }
    if (sync.sync_status === 'processing') {
      return { label: 'Posting to Sage', detail: sync.sync_message || 'The Sage bridge is posting this material now.', className: 'border-sky-200 bg-sky-50 text-sky-700' };
    }
    return { label: sync.sync_status === 'retry' ? 'Retry queued' : 'Queued for Sage', detail: sync.sync_message || 'This material is queued for Sage posting.', className: 'border-amber-200 bg-amber-50 text-amber-800' };
  };

  const getLineSageReference = (transfer: PendingTransfer) => {
    const reversal = incomingReversalsByTransferId[transfer.id];
    return reversal?.sage_reference || transfer.transfer_number || 'Awaiting Sage reference';
  };

  return (
    <div className={mode === 'warehouse' ? 'min-w-0' : 'production-workspace mx-auto max-w-[1500px] space-y-4 p-4 lg:p-6'}>
      {mode === 'warehouse' ? (
        <ProductionWarehouseERP
          aggregated={aggregated}
          transfers={transfers}
          pdFinishedGoods={pdFinishedGoods}
          varianceMaterials={varianceMaterials}
          pendingAcceptanceCount={pendingAcceptanceTransfers.length}
          pendingReceiptQuantity={pendingReceiptQuantity}
          totalSagePdQty={totalSagePdQty}
          lastSagePdSync={lastSagePdSync}
          lastRefresh={lastRefresh}
          loading={loading}
          isProductionReceiver={isProductionReceiver}
          canAlignPdBalance={canAlignPdBalance}
          hideZeroStock={hideZeroStock}
          onToggleHideZeroStock={toggleHideZeroStock}
          thresholdDraft={thresholdDraft}
          onChangeThresholdDraft={(materialId, value) =>
            setThresholdDraft((draft) => ({ ...draft, [materialId]: value }))
          }
          onSaveThreshold={saveProductionThreshold}
          onOpenAlignModal={openAlignModal}
          onOpenBulkAlignModal={openBulkAlignModal}
          onRefresh={() => void fetchTransfers()}
        />
      ) : (
      <>
      <section className="warehouse-heading flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="warehouse-heading-tag">RM → PD Receiving Desk</span>
            <span className="warehouse-heading-live"><Radio className="h-3 w-3" /> Live Sage</span>
          </div>
          <h1 className="mt-3 text-2xl font-bold">Incoming Materials</h1>
          <p className="mt-1 text-sm text-slate-300">Holding Bay to Warehouse 19 · {pendingAcceptanceTransfers.length} IST line{pendingAcceptanceTransfers.length === 1 ? '' : 's'} awaiting receipt</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/production-warehouse"
            className="warehouse-refresh inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold"
          >
            <Boxes className="w-4 h-4" />
            Production Warehouse (PD)
          </Link>
          <button
            onClick={() => fetchTransfers()}
            className="warehouse-refresh flex items-center gap-2 px-4 py-2.5 text-sm font-semibold"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </section>

      <nav className="warehouse-tabs" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr)) auto' }} aria-label="Incoming materials views">
        <button type="button" onClick={() => setPageView('receiving')} className={`warehouse-tab ${pageView === 'receiving' ? 'is-active' : ''}`}>
          <span className="warehouse-tab-icon"><Truck className="h-4 w-4" /></span>
          <span><strong>Incoming IST Queue</strong><small>{pendingAcceptanceTransfers.length} awaiting receipt</small></span>
        </button>
        <button type="button" onClick={() => setPageView('sage')} className={`warehouse-tab ${pageView === 'sage' ? 'is-active' : ''}`}>
          <span className="warehouse-tab-icon"><Radio className="h-4 w-4" /></span>
          <span><strong>Sage Transfer Audit</strong><small>Posting and reversal history</small></span>
        </button>
        <span className="ml-auto hidden px-3 text-xs font-medium text-slate-400 md:inline">Last refresh {format(lastRefresh, 'HH:mm:ss')}</span>
      </nav>

      {receiptNotice && (
        <div className={`flex items-start justify-between gap-4 border-l-4 px-4 py-3 text-sm shadow-sm ${receiptNotice.tone === 'success' ? 'border-emerald-500 bg-emerald-50 text-emerald-900' : 'border-rose-500 bg-rose-50 text-rose-900'}`}>
          <div className="flex items-start gap-2">
            {receiptNotice.tone === 'success' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />}
            <span className="font-medium">{receiptNotice.message}</span>
          </div>
          <button type="button" onClick={() => setReceiptNotice(null)} className="text-current/60 hover:text-current" aria-label="Dismiss notification"><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* Live RM inbox for Production receiving */}
      {pageView === 'receiving' && (
      <section className="warehouse-receiving border border-slate-200 bg-white">
          <div className="incoming-table-tools flex flex-wrap items-center justify-between gap-3 border-b border-teal-100 px-5 py-2.5">
            <div className="flex items-center gap-2 text-sm">
              <Truck className="h-4 w-4 text-teal-700" />
              <span className="font-bold text-slate-800">Incoming ISTs</span>
              <span className="border border-teal-200 bg-teal-50 px-2 py-0.5 text-xs font-bold text-teal-700">{pendingAcceptanceTransfers.length} ready</span>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <div className="relative w-full sm:w-64">
                <label htmlFor="incoming-ist-search" className="sr-only">Search loaded ISTs by Sage IST or line reference</label>
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input id="incoming-ist-search" type="search" value={incomingSearch} onChange={(event) => setIncomingSearch(event.target.value)} placeholder="Search Sage IST number..." className="w-full rounded-md border border-teal-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-800 focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500" />
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="incoming-status-filter" className="sr-only">Show incoming ISTs</label>
                <select id="incoming-status-filter" value={incomingFilter} onChange={(event) => setIncomingFilter(event.target.value as typeof incomingFilter)} className="border border-teal-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 focus:border-teal-500 focus:outline-none">
                  <option value="awaiting">Awaiting receipt</option>
                  <option value="processed">Processed</option>
                  <option value="all">All ISTs</option>
                </select>
              </div>
              <div className="incoming-queue-total text-right">
                <p className="font-mono text-lg font-bold text-slate-900">{pendingReceiptQuantity}</p>
                <p className="text-xs font-medium text-slate-500">awaiting receipt</p>
              </div>
            {!isProductionReceiver && (
              <Link
                to="/material-transfer"
                className="text-sm font-semibold text-teal-700 hover:text-teal-900"
              >
                Transfer history
              </Link>
            )}
          </div>
          <div className="incoming-column-header hidden border-b border-slate-200 bg-slate-50 px-5 py-2 xl:grid xl:grid-cols-[40px_minmax(96px,.8fr)_104px_180px_minmax(100px,.8fr)_154px_118px_92px_112px] xl:items-center xl:gap-3">
            <span />
            <span>IST</span>
            <span>Materials</span>
            <span>Status</span>
            <span>Requested by</span>
            <span>IST date</span>
            <span className="text-right">Transfer total</span>
            <span>Sage refs</span>
            <span className="text-right">Action</span>
          </div>
          </div>

          <div className="divide-y divide-teal-100 px-5">
            {visibleIncomingBundles.map((bundle) => {
              const isOpen = expandedIncomingBundle === bundle.key;
              const isReceiving = receivingBundleKey === bundle.key;
              const stage = getIncomingStage(bundle);
              const stageClassName = stage.tone === 'rose'
                ? 'border-rose-200 bg-rose-50 text-rose-700'
                : stage.tone === 'blue'
                  ? 'border-sky-200 bg-sky-50 text-sky-700'
                  : stage.tone === 'orange'
                    ? 'border-orange-200 bg-orange-50 text-orange-700'
                  : stage.tone === 'emerald'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : stage.tone === 'slate'
                      ? 'border-slate-200 bg-slate-50 text-slate-700'
                      : 'border-amber-200 bg-amber-50 text-amber-800';
              return (
                <div key={bundle.key} className={`incoming-bundle py-3 ${selectedIncomingBundleKey && selectedIncomingBundleKey !== bundle.key ? 'opacity-60' : ''}`}>
                  <div className="warehouse-ist-row incoming-bundle-summary grid gap-3 xl:grid-cols-[40px_minmax(96px,.8fr)_104px_180px_minmax(100px,.8fr)_154px_118px_92px_112px] xl:items-center">
                    <button type="button" onClick={() => setExpandedIncomingBundle(isOpen ? null : bundle.key)} className="incoming-expand-button flex h-8 w-8 items-center justify-center border border-teal-200 bg-teal-50 text-teal-700" aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${bundle.purpose || 'incoming IST'}`}>
                      {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    </button>
                        <button type="button" onClick={() => setExpandedIncomingBundle(isOpen ? null : bundle.key)} className="min-w-0 text-left" title="Show full IST details">
                      <p className="truncate font-mono text-sm font-bold text-slate-900">{bundle.purpose || 'Raw Materials to Production'}</p>
                    </button>
                    <span className="incoming-material-count border border-amber-200 bg-amber-50 px-2 py-0.5 text-center text-xs font-semibold text-amber-800">{bundle.transfers.length} materials</span>
                    <span title={stage.detail} className={`incoming-status min-w-0 whitespace-normal border px-2 py-0.5 text-center text-xs font-semibold leading-4 ${stageClassName}`}>{stage.label}</span>
                    <span className="inline-flex items-center gap-1.5 text-sm text-slate-600"><UserRound className="h-3.5 w-3.5 text-slate-400" />{bundle.requester}</span>
                    <span className="inline-flex items-center gap-1.5 text-xs text-slate-600"><Calendar className="h-3.5 w-3.5 text-slate-400" />{bundle.istDate.label}</span>
                    <div className="incoming-bundle-quantity text-right">
                      <p className="font-mono text-sm font-bold text-slate-900">{bundle.totalQuantity}</p>
                    </div>
                    <span className="font-mono text-[11px] text-slate-600" title={bundle.transfers.map(getLineSageReference).join('\n')}>
                      {bundle.transfers.length === 1 ? getLineSageReference(bundle.transfers[0]) : `${bundle.transfers.length} line refs`}
                    </span>
                    <div className="incoming-action flex justify-end">
                    {canApproveMaterialTransfer && stage.canReceive && (
                      selectedIncomingBundleKey === bundle.key ? (
                        <button type="button" title={`Receive only ${bundle.pendingTransfers.length} outstanding lines into Production`} disabled={Boolean(receivingBundleKey) || receiptChecksRefreshing} onClick={() => handleReceiveBundle(bundle)} className="inline-flex min-h-10 items-center justify-center gap-2 bg-teal-700 px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:cursor-wait">
                          {isReceiving ? <><Loader2 className="h-4 w-4 animate-spin" /> Processing</> : <><CheckCircle2 className="h-4 w-4" />{bundle.pendingTransfers.length < bundle.transfers.length ? `Receive ${bundle.pendingTransfers.length}` : 'Approve'}</>}
                        </button>
                      ) : (
                      <button type="button" title={hasProcessedIncomingIst ? 'Select the next IST to approve' : 'Select this IST for approval'} disabled={Boolean(selectedIncomingBundleKey) || receiptChecksRefreshing} onClick={() => setSelectedIncomingBundleKey(bundle.key)} className="inline-flex min-h-10 items-center justify-center gap-2 border border-teal-300 bg-white px-3 py-2 text-sm font-semibold text-teal-800 transition-colors hover:bg-teal-50 disabled:cursor-not-allowed">
                          <CheckCircle2 className="h-4 w-4" /> {bundle.pendingTransfers.length < bundle.transfers.length ? `Resume ${bundle.pendingTransfers.length}` : hasProcessedIncomingIst ? 'Next' : 'Select'}
                        </button>
                      )
                    )}
                    {stage.tone === 'rose' && (
                      <span title={stage.detail} className="text-right text-xs font-semibold text-rose-700">Blocked</span>
                    )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {visibleIncomingBundles.length === 0 && (
            <div className="border-t border-teal-100 px-5 py-10 text-center">
              <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-500" />
              <p className="mt-2 text-sm font-bold text-slate-800">{incomingSearch.trim() ? 'No matching ISTs in the loaded records' : 'No ISTs in this view'}</p>
            </div>
          )}
        </section>
      )}

      {pageView === 'sage' && <SageTransferHistory />}

      {expandedIncomingBundleData && (() => {
        const stage = getIncomingStage(expandedIncomingBundleData);
        const stageClassName = stage.tone === 'rose'
          ? 'border-rose-200 bg-rose-50 text-rose-700'
          : stage.tone === 'blue'
            ? 'border-sky-200 bg-sky-50 text-sky-700'
            : stage.tone === 'orange'
              ? 'border-orange-200 bg-orange-50 text-orange-700'
            : stage.tone === 'emerald'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
              : stage.tone === 'slate'
                ? 'border-slate-200 bg-slate-50 text-slate-700'
                : 'border-amber-200 bg-amber-50 text-amber-800';
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-3 sm:p-5" role="dialog" aria-modal="true" aria-labelledby="ist-detail-title">
            <section className="flex h-[calc(100vh-1.5rem)] w-full max-w-[1500px] flex-col overflow-hidden border border-slate-200 bg-white shadow-2xl sm:h-[calc(100vh-2.5rem)]">
              <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 bg-slate-950 px-5 py-3 text-white sm:px-6">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center border border-teal-400/30 bg-teal-400/10 text-teal-300"><Truck className="h-4 w-4" /></span>
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-teal-300">Internal stock transfer</p>
                    <h2 id="ist-detail-title" className="mt-0.5 truncate font-mono text-lg font-bold">{expandedIncomingBundleData.purpose || 'Raw Materials to Production'}</h2>
                  </div>
                </div>
                <button type="button" onClick={() => setExpandedIncomingBundle(null)} className="flex h-9 w-9 shrink-0 items-center justify-center border border-slate-600 text-slate-200 hover:bg-slate-800" aria-label="Close IST details"><X className="h-5 w-5" /></button>
              </header>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-slate-200 bg-slate-50 px-5 py-2.5 text-xs text-slate-600">
                <span><strong className="mr-1 text-slate-900">Requested by:</strong>{expandedIncomingBundleData.requester}</span>
                <span><strong className="mr-1 text-slate-900">IST date:</strong>{expandedIncomingBundleData.istDate.label}</span>
                <span><strong className="mr-1 text-slate-900">Created:</strong>{format(new Date(expandedIncomingBundleData.createdAt), 'dd MMM yyyy, HH:mm')}</span>
                <span><strong className="mr-1 text-slate-900">Total:</strong><span className="font-mono font-bold text-slate-900">{expandedIncomingBundleData.transfers.length} lines | {expandedIncomingBundleData.totalQuantity}</span></span>
                <span title={stage.detail} className={`inline-flex border px-2 py-1 text-[11px] font-semibold ${stageClassName}`}>{stage.label}</span>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50 p-3 sm:p-4">
                <div className="overflow-hidden border border-slate-200 bg-slate-200">
                  <div className="grid gap-px xl:grid-cols-2">
                    {expandedIncomingBundleData.transfers.map((transfer) => {
                      const lineStage = getLineSageStage(transfer);
                      const sync = incomingSyncByTransferId[transfer.id];
                      const postingTime = sync?.sdk_posted_at || sync?.sync_updated_at;
                      return (
                        <div key={transfer.id} className="min-w-0 bg-white px-4 py-3">
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-bold text-slate-900">{transfer.raw_materials?.name || 'Raw material'}</p>
                            <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500"><span className="text-teal-700">{transfer.raw_materials?.code || 'No Sage code'}</span><span className="mx-1 text-slate-300">|</span>{transfer.transfer_number}</p>
                          </div>
                          <p className="truncate font-mono text-[11px] text-slate-600" title={getLineSageReference(transfer)}>{getLineSageReference(transfer)}</p>
                          <div className="flex shrink-0 items-center gap-2">
                            <span title={lineStage.detail} className={`inline-flex max-w-[118px] truncate border px-2 py-1 text-[10px] font-semibold ${lineStage.className}`}>{lineStage.label}</span>
                            <span className="whitespace-nowrap text-right font-mono text-xs font-bold text-slate-900">{Number(transfer.quantity).toLocaleString()} {transfer.unit}</span>
                            {canAdminEditIstLine && transfer.status === 'in_buffer' && !sync && (
                              <button
                                type="button"
                                onClick={() => openEditTransferLine(transfer)}
                                className="inline-flex items-center gap-1 rounded border border-teal-300 bg-teal-50 px-2 py-1 text-[11px] font-bold text-teal-800 hover:bg-teal-600 hover:text-white transition-colors"
                                title="Admin: change material or quantity before PD receipt"
                              >
                                <Pencil className="h-3 w-3" /> Edit
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 pt-2 text-xs text-slate-600">
                          <span><strong>PD received by:</strong> {transfer.status === 'in_buffer' ? 'Awaiting receipt' : transfer.receiver?.full_name || 'Not recorded / unavailable'}</span>
                          {transfer.production_approved_at && !Number.isNaN(Date.parse(transfer.production_approved_at)) && <span><strong>PD received:</strong> {format(new Date(transfer.production_approved_at), 'dd MMM yyyy, HH:mm:ss')}</span>}
                          {sync && postingTime && !Number.isNaN(Date.parse(postingTime)) && <span><strong>{sync.sync_status === 'success' ? (sync.sdk_posted_at ? 'SDK posting completed:' : 'Bridge confirmed Sage posting:') : 'Sage status updated:'}</strong> {format(new Date(postingTime), 'dd MMM yyyy, HH:mm:ss')}</span>}
                          {!sync && <span><strong>Sage:</strong> {transfer.status === 'in_buffer' ? 'Not queued until PD receipt' : 'No posting confirmation available'}</span>}
                        </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>
          </div>
        );
      })()}

      {editingTransferLine && (() => {
        const q = editMaterialSearch.trim().toLowerCase();
        const filteredMaterials = materialSettings
          .filter((m) =>
            !isExcludedFromProductionRawMaterials(m, finishedGoodCodes, finishedGoodRawMaterialIds) &&
            (!q ||
              m.name.toLowerCase().includes(q) ||
              m.code.toLowerCase().includes(q) ||
              String(m.sage_code || '').toLowerCase().includes(q))
          )
          .sort((a, b) => a.name.localeCompare(b.name));
        const selectedMat = materialSettings.find((m) => m.id === editMaterialId);
        const parsedQty = Number(editQuantity);
        const hasChange =
          editMaterialId !== editingTransferLine.raw_material_id ||
          (Number.isFinite(parsedQty) && Math.abs(parsedQty - Number(editingTransferLine.quantity)) > 0.0001);
        const quickReasons = ['Wrong material picked', 'Weighbridge / scale correction', 'IST entry typo'];

        return (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/65 backdrop-blur-xs p-3 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="edit-ist-line-title">
            <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-2xl shadow-slate-950/30">
              {/* Sleek Modern Header */}
              <div className="relative overflow-hidden border-b border-slate-800 bg-gradient-to-r from-[#0a1829] via-[#0e223a] to-[#0a1d30] px-6 py-4 text-white">
                <div className="pointer-events-none absolute -right-12 -top-12 h-32 w-32 rounded-full bg-teal-500/15 blur-2xl" />
                <div className="relative flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-teal-400/30 bg-teal-500/15 text-teal-300">
                      <Pencil className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-bold uppercase tracking-widest text-teal-300">
                          Admin IST Correction
                        </span>
                        <span className="rounded-full border border-white/15 bg-white/10 px-2 py-0.5 font-mono text-[10px] text-slate-200">
                          {editingTransferLine.transfer_number}
                        </span>
                      </div>
                      <h2 id="edit-ist-line-title" className="mt-0.5 text-base font-extrabold tracking-tight text-white">
                        Swap Raw Material or Adjust Quantity
                      </h2>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditingTransferLine(null)}
                    disabled={savingTransferEdit}
                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/5 text-slate-300 transition hover:bg-white/15 hover:text-white"
                    aria-label="Close edit modal"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="space-y-4 p-5 sm:p-6 text-xs">
                {/* Live Before -> After Comparison Pill */}
                <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
                  <div className="rounded-lg border border-rose-200/80 bg-white px-3 py-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-rose-500">Current Line</span>
                    <p className="mt-0.5 font-bold text-slate-800 truncate">
                      {editingTransferLine.raw_materials?.name || 'Material'}
                    </p>
                    <p className="font-mono text-[11px] text-slate-500">
                      {editingTransferLine.raw_materials?.code} · {Number(editingTransferLine.quantity).toLocaleString()} {editingTransferLine.unit}
                    </p>
                  </div>

                  <div className="flex justify-center">
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-200/80 text-slate-600 font-bold">
                      →
                    </span>
                  </div>

                  <div className={`rounded-lg border px-3 py-2 transition ${hasChange ? 'border-teal-300 bg-teal-50/70' : 'border-slate-200 bg-white'}`}>
                    <span className={`text-[10px] font-bold uppercase tracking-wider ${hasChange ? 'text-teal-700' : 'text-slate-400'}`}>
                      Updated Line
                    </span>
                    <p className="mt-0.5 font-bold text-slate-900 truncate">
                      {selectedMat?.name || editingTransferLine.raw_materials?.name || 'Select material'}
                    </p>
                    <p className="font-mono text-[11px] font-semibold text-teal-800">
                      {selectedMat?.sage_code || selectedMat?.code || editingTransferLine.raw_materials?.code} ·{' '}
                      {Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty.toLocaleString() : '—'} {selectedMat?.unit || editingTransferLine.unit}
                    </p>
                  </div>
                </div>

                {/* Searchable Material Picker */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="font-bold text-slate-700">Correct Raw Material *</label>
                    <span className="text-[11px] text-slate-400">{filteredMaterials.length} available</span>
                  </div>
                  <div className="relative mb-2">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={editMaterialSearch}
                      onChange={(e) => setEditMaterialSearch(e.target.value)}
                      placeholder="Search code or name (e.g. MCP0001, Mono Calcium...)"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50/70 pl-9 pr-3 py-2.5 text-xs font-medium text-slate-800 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/15"
                    />
                  </div>
                  <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
                    {filteredMaterials.length === 0 ? (
                      <p className="p-4 text-center text-slate-400">No matching raw materials found</p>
                    ) : (
                      filteredMaterials.slice(0, 60).map((m) => {
                        const isSelected = m.id === editMaterialId;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => setEditMaterialId(m.id)}
                            className={`flex w-full items-center justify-between px-3.5 py-2.5 text-left transition ${
                              isSelected
                                ? 'bg-teal-50/90 text-teal-950 font-bold'
                                : 'hover:bg-slate-50 text-slate-700'
                            }`}
                          >
                            <span className="flex items-center gap-2 truncate pr-2">
                              {isSelected ? (
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-teal-600" />
                              ) : (
                                <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-slate-300" />
                              )}
                              <span className="truncate">{m.name}</span>
                            </span>
                            <span className={`shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px] font-bold ${
                              isSelected ? 'bg-teal-600 text-white' : 'bg-slate-100 text-slate-600'
                            }`}>
                              {m.sage_code || m.code}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Quantity & Audit Reason */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1.5">
                      Quantity ({selectedMat?.unit || editingTransferLine.unit}) *
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0.0001"
                      value={editQuantity}
                      onChange={(e) => setEditQuantity(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 font-mono text-sm font-extrabold text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/15"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1.5">Reason for Audit Trail</label>
                    <input
                      type="text"
                      value={editReason}
                      onChange={(e) => setEditReason(e.target.value)}
                      placeholder="e.g. Wrong material picked (MCP not AMC)"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs font-medium text-slate-800 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/15"
                    />
                  </div>
                </div>

                {/* Quick Reason Chips */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mr-1">Quick reason:</span>
                  {quickReasons.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setEditReason(r)}
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                        editReason === r
                          ? 'border-teal-500 bg-teal-50 text-teal-800'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/80 px-6 py-4">
                <p className="text-[11px] text-slate-500">
                  Buffer reservation updates atomically · Sage untouched until PD receipt.
                </p>
                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setEditingTransferLine(null)}
                    disabled={savingTransferEdit}
                    className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-100"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveTransferLineEdit()}
                    disabled={savingTransferEdit || !hasChange}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-extrabold text-white shadow-sm transition hover:bg-teal-700 disabled:opacity-50"
                  >
                    {savingTransferEdit ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    Save Correction
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
      </>
      )}

      {aligningMaterial && (() => {
        const currentMes = Math.max(0, aligningMaterial.mes_ledger_quantity);
        const sagePd = aligningMaterial.sage_pd_quantity;
        const parsedTarget = Number(alignTargetQty);
        const validTarget = alignTargetQty.trim() !== '' && Number.isFinite(parsedTarget) && parsedTarget >= 0;
        const delta = validTarget ? parsedTarget - currentMes : null;
        const quickReasons = [
          'Physical stock take verified against Sage PD (WH 19)',
          'Opening balance aligned to Sage PD (WH 19)',
          'Direct Sage PD transfer / adjustment reconciled',
        ];
        return (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-3 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="align-pd-balance-title">
            <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
              <div className="flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-950 px-6 py-4 text-white">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-teal-400/30 bg-teal-500/15 text-teal-300">
                    <Scale className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-widest text-teal-300">MES Floor Ledger Reconciliation</p>
                    <h2 id="align-pd-balance-title" className="mt-0.5 text-base font-extrabold text-white">
                      Align PD Floor Balance — {aligningMaterial.name}
                    </h2>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAligningMaterial(null)}
                  disabled={savingAlignment}
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/5 text-slate-300 hover:bg-white/15 hover:text-white"
                  aria-label="Close alignment modal"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-4 p-5 sm:p-6 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Current MES Floor</span>
                    <p className="mt-1 font-mono text-sm font-bold text-slate-800">
                      {formatWarehouseQuantity(currentMes)} {aligningMaterial.unit}
                    </p>
                  </div>
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Live Sage PD (19)</span>
                    <p className="mt-1 font-mono text-sm font-bold text-emerald-800">
                      {sagePd !== null ? `${formatWarehouseQuantity(sagePd)} ${aligningMaterial.unit}` : 'Not synced'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-teal-200 bg-teal-50/50 px-3 py-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-teal-700">Ledger Delta</span>
                    <p className={`mt-1 font-mono text-sm font-bold ${delta === null ? 'text-slate-400' : Math.abs(delta) <= 0.0001 ? 'text-emerald-700' : delta > 0 ? 'text-teal-800' : 'text-rose-700'}`}>
                      {delta === null ? '—' : `${delta > 0 ? '+' : ''}${formatWarehouseQuantity(delta)} ${aligningMaterial.unit}`}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="align-target-qty" className="font-bold text-slate-700">
                        Verified Target PD Balance ({aligningMaterial.unit}) *
                      </label>
                      {sagePd !== null && (
                        <button
                          type="button"
                          onClick={() => setAlignTargetQty(String(sagePd))}
                          className="text-[11px] font-bold text-teal-700 hover:underline"
                        >
                          Use Sage PD
                        </button>
                      )}
                    </div>
                    <input
                      id="align-target-qty"
                      type="number"
                      step="any"
                      min="0"
                      value={alignTargetQty}
                      onChange={(e) => setAlignTargetQty(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 font-mono text-sm font-extrabold text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/15"
                    />
                  </div>
                  <div>
                    <label htmlFor="align-reference" className="block font-bold text-slate-700 mb-1.5">
                      Stock Take / Alignment Ref
                    </label>
                    <input
                      id="align-reference"
                      type="text"
                      value={alignReference}
                      onChange={(e) => setAlignReference(e.target.value)}
                      placeholder="e.g. ST-2026-001 or PD-ALIGN-20261226"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 font-mono text-xs font-medium text-slate-800 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/15"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="align-reason" className="block font-bold text-slate-700 mb-1.5">
                    Audit Reason *
                  </label>
                  <input
                    id="align-reason"
                    type="text"
                    value={alignReason}
                    onChange={(e) => setAlignReason(e.target.value)}
                    placeholder="e.g. Physical stock take verified against Sage PD (WH 19)"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs font-medium text-slate-800 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/15"
                  />
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mr-1">Quick reason:</span>
                    {quickReasons.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setAlignReason(r)}
                        className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                          alignReason === r
                            ? 'border-teal-500 bg-teal-50 text-teal-800'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/80 px-6 py-4">
                <p className="text-[11px] text-slate-500">
                  Local MES floor ledger only · Sage WH 19 and RM balances are untouched.
                </p>
                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setAligningMaterial(null)}
                    disabled={savingAlignment}
                    className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleConfirmAlignMaterial()}
                    disabled={savingAlignment || !validTarget || !alignReason.trim()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-extrabold text-white shadow-sm hover:bg-teal-700 disabled:opacity-50"
                  >
                    {savingAlignment ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    Confirm Alignment
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {showBulkAlignModal && (() => {
        const quickReasons = [
          'Physical stock take verified against Sage PD (WH 19)',
          'PD opening balances aligned to verified Sage PD (WH 19)',
        ];
        return (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-3 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="bulk-align-pd-title">
            <div className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
              <div className="flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-950 px-6 py-4 text-white">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-teal-400/30 bg-teal-500/15 text-teal-300">
                    <Scale className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-widest text-teal-300">Bulk PD Floor Alignment</p>
                    <h2 id="bulk-align-pd-title" className="mt-0.5 text-base font-extrabold text-white">
                      Align {varianceMaterials.length} Raw Material{varianceMaterials.length === 1 ? '' : 's'} to Live Sage PD (19)
                    </h2>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowBulkAlignModal(false)}
                  disabled={savingBulkAlignment}
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/5 text-slate-300 hover:bg-white/15 hover:text-white"
                  aria-label="Close bulk alignment modal"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-4 p-5 sm:p-6 text-xs">
                <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left border-collapse">
                    <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="py-2 px-3">Material</th>
                        <th className="py-2 px-3 text-right">MES Floor</th>
                        <th className="py-2 px-3 text-right">Sage PD (19)</th>
                        <th className="py-2 px-3 text-right">Adjustment</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {varianceMaterials.map((m) => {
                        const mes = Math.max(0, m.mes_ledger_quantity);
                        const sage = m.sage_pd_quantity ?? 0;
                        const diff = sage - mes;
                        return (
                          <tr key={m.raw_material_id}>
                            <td className="py-2 px-3">
                              <p className="font-semibold text-slate-900">{m.name}</p>
                              <p className="font-mono text-[10px] text-slate-400">{m.code}</p>
                            </td>
                            <td className="py-2 px-3 text-right font-mono text-slate-600">{formatWarehouseQuantity(mes)} {m.unit}</td>
                            <td className="py-2 px-3 text-right font-mono font-bold text-emerald-700">{formatWarehouseQuantity(sage)} {m.unit}</td>
                            <td className={`py-2 px-3 text-right font-mono font-bold ${diff >= 0 ? 'text-teal-700' : 'text-rose-700'}`}>
                              {diff > 0 ? '+' : ''}{formatWarehouseQuantity(diff)} {m.unit}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="bulk-align-reference" className="block font-bold text-slate-700 mb-1.5">
                      Stock Take / Alignment Ref
                    </label>
                    <input
                      id="bulk-align-reference"
                      type="text"
                      value={bulkAlignReference}
                      onChange={(e) => setBulkAlignReference(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 font-mono text-xs font-medium text-slate-800 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/15"
                    />
                  </div>
                  <div>
                    <label htmlFor="bulk-align-reason" className="block font-bold text-slate-700 mb-1.5">
                      Audit Reason *
                    </label>
                    <input
                      id="bulk-align-reason"
                      type="text"
                      value={bulkAlignReason}
                      onChange={(e) => setBulkAlignReason(e.target.value)}
                      placeholder="e.g. Physical stock take verified against Sage PD"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs font-medium text-slate-800 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/15"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mr-1">Quick reason:</span>
                  {quickReasons.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setBulkAlignReason(r)}
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                        bulkAlignReason === r
                          ? 'border-teal-500 bg-teal-50 text-teal-800'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/80 px-6 py-4">
                <p className="text-[11px] text-slate-500">
                  Writes one auditable PD Alignment movement per item · Sage WH 19 is never modified.
                </p>
                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowBulkAlignModal(false)}
                    disabled={savingBulkAlignment}
                    className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleConfirmBulkAlign()}
                    disabled={savingBulkAlignment || !bulkAlignReason.trim() || varianceMaterials.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-extrabold text-white shadow-sm hover:bg-teal-700 disabled:opacity-50"
                  >
                    {savingBulkAlignment ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    Align All ({varianceMaterials.length})
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {receiptToConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4" role="dialog" aria-modal="true" aria-labelledby="receive-transfer-title">
          <div className="w-full max-w-lg border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <p className="text-xs font-bold uppercase text-teal-700">Production receipt</p>
                <h2 id="receive-transfer-title" className="mt-1 text-lg font-bold text-slate-900">Receive material into Production?</h2>
              </div>
              <button type="button" onClick={() => setReceiptToConfirm(null)} disabled={acceptingId === receiptToConfirm.id} className="text-slate-400 hover:text-slate-700" aria-label="Close receipt confirmation"><X className="h-5 w-5" /></button>
            </div>
            <div className="space-y-4 px-5 py-5 text-sm">
              <div className="flex items-center justify-between gap-4 border-l-4 border-teal-600 bg-teal-50 px-4 py-3">
                <div>
                  <p className="font-semibold text-slate-900">{receiptToConfirm.raw_materials?.name}</p>
                  <p className="font-mono text-xs text-slate-500">{receiptToConfirm.transfer_number} · {receiptToConfirm.raw_materials?.code}</p>
                </div>
                <p className="font-mono text-lg font-bold text-teal-800">{Number(receiptToConfirm.quantity).toLocaleString()} {receiptToConfirm.unit}</p>
              </div>
              <p className="leading-6 text-slate-600">This confirms the physical handover from the Holding Bay and makes the material available in Production Warehouse 19.</p>
            </div>
            <div className="flex justify-end gap-3 border-t border-slate-200 px-5 py-4">
              <button type="button" onClick={() => setReceiptToConfirm(null)} disabled={acceptingId === receiptToConfirm.id} className="border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
              <button type="button" onClick={() => handleAcceptToProduction(receiptToConfirm)} disabled={acceptingId === receiptToConfirm.id} className="inline-flex items-center gap-2 bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60">
                {acceptingId === receiptToConfirm.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                Confirm receipt
              </button>
            </div>
          </div>
        </div>
      )}

      {mode === 'receiving' && pageView === 'stock' && <>
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Sage PD (WH 19)</span>
            <span className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600"><Package className="h-4 w-4" /></span>
          </div>
          <p className="mt-2.5 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">{totalSagePdQty}</p>
          <p className="mt-1 text-xs text-slate-500">Last sync {lastSagePdSync ? format(new Date(lastSagePdSync), 'dd MMM HH:mm') : 'pending'}</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Floor Readiness</span>
            <span className={`w-8 h-8 rounded-lg border flex items-center justify-center ${stockHealth.critical.length ? 'bg-rose-50 border-rose-100 text-rose-600' : stockHealth.low.length ? 'bg-amber-50 border-amber-100 text-amber-600' : 'bg-emerald-50 border-emerald-100 text-emerald-600'}`}><Activity className="h-4 w-4" /></span>
          </div>
          <p className="mt-2.5 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">{floorReadiness}%</p>
          <p className="mt-1 text-xs text-slate-500">{stockHealth.healthy} of {totalMaterials} above floor min</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Inbound IST Queue</span>
            <span className="w-8 h-8 rounded-lg bg-amber-50 border border-amber-100 flex items-center justify-center text-amber-600"><Truck className="h-4 w-4" /></span>
          </div>
          <p className="mt-2.5 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">{pendingReceiptQuantity}</p>
          <p className="mt-1 text-xs text-slate-500">{pendingAcceptanceTransfers.length} transfer{pendingAcceptanceTransfers.length === 1 ? '' : 's'} awaiting PD receipt</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">7-Day Floor Volume</span>
            <span className="w-8 h-8 rounded-lg bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-600"><ArrowUpRight className="h-4 w-4" /></span>
          </div>
          <p className="mt-2.5 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">{movedThisWeek}</p>
          <p className="mt-1 text-xs text-slate-500">{recentCount} active SKU{recentCount === 1 ? '' : 's'} this week</p>
        </div>
      </section>

      {(stockHealth.critical.length > 0 || stockHealth.low.length > 0) && (
        <section className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5 ${stockHealth.critical.length ? 'border-rose-200 bg-rose-50/70' : 'border-amber-200 bg-amber-50/70'}`}>
          <div className="flex items-center gap-2.5">
            <AlertTriangle className={`h-4 w-4 shrink-0 ${stockHealth.critical.length ? 'text-rose-600' : 'text-amber-600'}`} />
            <p className="text-xs font-semibold text-slate-800">
              {stockHealth.critical.length + stockHealth.low.length} item(s) below Floor Minimum
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {[...stockHealth.critical, ...stockHealth.low].slice(0, 3).map((m) => (
              <span key={m.raw_material_id} className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700">
                {m.code}: {formatWarehouseQuantity(Number(m.sage_pd_quantity || 0))} / {formatWarehouseQuantity(m.production_reorder_level)} {m.unit}
              </span>
            ))}
            <button
              type="button"
              onClick={() => setStockFilter('low')}
              className="text-xs font-bold text-slate-900 underline underline-offset-2 hover:text-teal-700"
            >
              View Below Min
            </button>
          </div>
        </section>
      )}

      <div className="floor-inventory-panel bg-white rounded-xl border border-slate-200 shadow-sm">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="relative max-w-sm flex-1 min-w-[220px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search by material name, MES code, or Sage code..."
              className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 ml-0 md:ml-2">
            {[
              { id: 'all', label: 'All Items', count: stockCounts.all },
              { id: 'in_stock', label: 'In Stock (PD)', count: stockCounts.inStock },
              { id: 'low', label: 'Below Min', count: stockCounts.low },
              { id: 'variance', label: 'Sage vs MES Variance', count: stockCounts.variance },
            ].map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setStockFilter(pill.id as any)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  stockFilter === pill.id
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80'
                }`}
              >
                <span>{pill.label}</span>
                <span className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold ${
                  stockFilter === pill.id ? 'bg-white/20 text-white' : 'bg-white text-slate-500'
                }`}>
                  {pill.count}
                </span>
              </button>
            ))}
            <button
              type="button"
              aria-pressed={hideZeroStock}
              onClick={toggleHideZeroStock}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                hideZeroStock
                  ? 'border-teal-600 bg-teal-600 text-white shadow-sm'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
              title={hideZeroStock ? 'Showing stocked items only — click to show zero-stock items too' : 'Hide items with 0.0000 balance in both Sage PD and MES floor ledger'}
            >
              {hideZeroStock ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              <span>{hideZeroStock ? `0 Stock Hidden (${stockCounts.zeroStock})` : 'Hide 0 Stock'}</span>
            </button>
            {canAlignPdBalance && varianceMaterials.length > 0 && (
              <button
                type="button"
                onClick={openBulkAlignModal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border border-teal-300 bg-teal-50 text-teal-800 hover:bg-teal-600 hover:text-white transition-colors"
                title="Align all raw-material MES floor variances to verified Sage PD (WH 19) balances"
              >
                <Scale className="w-3.5 h-3.5" />
                Align All ({varianceMaterials.length})
              </button>
            )}
          </div>
          <p className="text-xs text-slate-400 ml-auto hidden xl:block">Refreshed {format(lastRefresh, 'HH:mm:ss')}</p>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="w-8 h-8 border-4 border-teal-200 border-t-teal-600 rounded-full animate-spin" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-slate-400">
            <Boxes className="w-12 h-12 mb-3" />
            <p className="text-sm font-medium">No materials match this filter</p>
            <p className="text-xs mt-1">Switch filter tabs or clear search to view all Production Warehouse (PD 19) items</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-4">Material / Code</th>
                  <th className="py-3 px-4 text-right">Sage PD (19)</th>
                  <th className="py-3 px-4 text-right hidden md:table-cell">MES Floor Ledger</th>
                  <th className="py-3 px-4 text-right hidden lg:table-cell">Variance</th>
                  {!isProductionReceiver && <th className="py-3 px-4 text-right hidden lg:table-cell">Floor Min</th>}
                  <th className="py-3 px-4 text-right hidden sm:table-cell">Last Movement</th>
                  <th className="py-3 px-4 text-right hidden sm:table-cell">Txns</th>
                  <th className="py-3 px-4 text-right w-16">Ledger</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((m) => {
                  const isExpanded = expanded === m.raw_material_id;
                  const mesQty = Math.max(0, m.mes_ledger_quantity);
                  const hasSage = m.sage_pd_quantity !== null;
                  const variance = hasSage ? (m.sage_pd_quantity as number) - mesQty : null;
                  const isLow = m.production_reorder_level > 0 && (hasSage ? (m.sage_pd_quantity as number) : mesQty) < m.production_reorder_level;
                  return (
                    <Fragment key={m.raw_material_id}>
                      <tr
                        onClick={() => setExpanded(isExpanded ? null : m.raw_material_id)}
                        className={`cursor-pointer transition-colors ${isExpanded ? 'bg-teal-50/40' : 'hover:bg-slate-50/80'}`}
                      >
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className={`w-9 h-9 rounded-xl border flex items-center justify-center flex-shrink-0 ${
                              isLow ? 'bg-amber-50 border-amber-200 text-amber-600' : 'bg-teal-50 border-teal-100 text-teal-600'
                            }`}>
                              <Package className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <p className="font-semibold text-slate-900 truncate">{m.name}</p>
                                {isLow && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold uppercase">Low</span>
                                )}
                              </div>
                              <p className="text-xs text-slate-400 font-mono truncate">
                                {m.code}{m.sage_code && m.sage_code !== m.code ? ` · Sage ${m.sage_code}` : ''}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <p className={`font-bold tabular-nums ${hasSage && (m.sage_pd_quantity as number) > 0 ? 'text-emerald-700' : 'text-slate-400'}`}>
                            {hasSage ? `${formatWarehouseQuantity(m.sage_pd_quantity as number)} ${m.unit}` : 'Not synced'}
                          </p>
                          <p className="text-[11px] text-slate-400">
                            {m.sage_pd_synced_at ? `Synced ${format(new Date(m.sage_pd_synced_at), 'dd MMM HH:mm')}` : 'Awaiting PD sync'}
                          </p>
                        </td>
                        <td className="py-3 px-4 text-right hidden md:table-cell">
                          <p className="font-semibold text-slate-800 tabular-nums">
                            {formatWarehouseQuantity(mesQty)} <span className="text-xs font-normal text-slate-400">{m.unit}</span>
                          </p>
                          <p className="text-[11px] text-slate-400">Operational floor</p>
                        </td>
                        <td className="py-3 px-4 text-right hidden lg:table-cell">
                          {variance === null ? (
                            <span className="text-xs text-slate-400">—</span>
                          ) : Math.abs(variance) <= 0.01 ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              Aligned
                            </span>
                          ) : (
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 tabular-nums">
                                {variance > 0 ? '+' : ''}{formatWarehouseQuantity(variance)} {m.unit}
                              </span>
                              {canAlignPdBalance && (
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    openAlignModal(m);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-teal-300 bg-teal-50 px-2 py-0.5 text-[11px] font-bold text-teal-800 hover:bg-teal-600 hover:text-white transition-colors"
                                  title="Align MES floor ledger to verified Sage PD / physical stock count"
                                >
                                  <Scale className="h-3 w-3" /> Align
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                        {!isProductionReceiver && (
                          <td className="py-3 px-4 text-right hidden lg:table-cell" onClick={(event) => event.stopPropagation()}>
                            <div className="inline-flex items-center justify-end gap-1">
                              <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400" />
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={thresholdDraft[m.raw_material_id] ?? String(m.production_reorder_level || '')}
                                onChange={(event) => setThresholdDraft((draft) => ({ ...draft, [m.raw_material_id]: event.target.value }))}
                                onBlur={(event) => saveProductionThreshold(m.raw_material_id, event.target.value)}
                                className="w-20 rounded-md border border-slate-200 bg-white px-1.5 py-1 text-right font-mono text-xs text-slate-700 focus:border-teal-500 focus:outline-none"
                              />
                              <span className="text-[10px] text-slate-400">{m.unit}</span>
                            </div>
                          </td>
                        )}
                        <td className="py-3 px-4 text-right hidden sm:table-cell">
                          {m.last_transfer ? (
                            <span className="inline-flex items-center gap-1 text-slate-600 text-xs font-medium">
                              <Calendar className="w-3 h-3 text-slate-400" />
                              {format(new Date(m.last_transfer), 'dd MMM yyyy')}
                            </span>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right hidden sm:table-cell">
                          <span className="inline-flex items-center justify-center min-w-[24px] px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-xs font-semibold tabular-nums">
                            {m.transfer_count}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <span className={`inline-block text-slate-400 text-lg transition-transform ${isExpanded ? 'rotate-90 text-teal-600' : ''}`}>›</span>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr>
                          <td colSpan={isProductionReceiver ? 7 : 8} className="px-6 py-4 bg-slate-50/90 border-t border-slate-200">
                            {m.transfers.length === 0 ? (
                              <p className="text-xs text-slate-500 py-2">No MES floor movements recorded for this item yet.</p>
                            ) : (
                              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                                <div className="px-4 py-2.5 bg-slate-100/70 border-b border-slate-200 flex items-center justify-between">
                                  <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                                    Movement Ledger — {m.name} ({m.code})
                                  </span>
                                  <span className="text-xs text-slate-500">{m.transfers.length} entry(s)</span>
                                </div>
                                <table className="w-full text-xs">
                                  <thead>
                                    <tr className="border-b border-slate-200 text-left bg-slate-50/60">
                                      <th className="py-2 px-3 font-semibold text-slate-500">Date</th>
                                      <th className="py-2 px-3 font-semibold text-slate-500">Batch / Ref</th>
                                      <th className="py-2 px-3 font-semibold text-slate-500">Type</th>
                                      <th className="py-2 px-3 font-semibold text-slate-500 text-right">Qty</th>
                                      <th className="py-2 px-3 font-semibold text-slate-500">Purpose / Notes</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {m.transfers.map((t) => {
                                      const qty = Number(t.quantity || 0);
                                      const isDeduction = qty < 0;
                                      const isAlignment = t.reference_type === 'pd_balance_alignment';
                                      return (
                                        <tr key={t.id} className="hover:bg-slate-50/80">
                                          <td className="py-2 px-3 text-slate-600 whitespace-nowrap">
                                            {t.movement_date ? format(new Date(t.movement_date), 'dd MMM yyyy') : '—'}
                                          </td>
                                          <td className="py-2 px-3 font-mono text-slate-700 whitespace-nowrap">{t.batch_number || '—'}</td>
                                          <td className="py-2 px-3 whitespace-nowrap">
                                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                              isAlignment
                                                ? 'bg-sky-50 text-sky-700 border border-sky-200'
                                                : isDeduction
                                                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                                  : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                            }`}>
                                              {isAlignment ? 'PD Alignment' : isDeduction ? 'PD Deduction' : 'Floor Receipt'}
                                            </span>
                                          </td>
                                          <td className={`py-2 px-3 text-right font-semibold tabular-nums whitespace-nowrap ${
                                            isDeduction ? 'text-rose-700' : 'text-emerald-700'
                                          }`}>
                                            {qty > 0 ? '+' : ''}{qty.toLocaleString()} {t.unit}
                                          </td>
                                          <td className="py-2 px-3 text-slate-600 max-w-md truncate">{t.notes || '—'}</td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/50">
          <p className="text-xs text-slate-500">{filtered.length} material{filtered.length !== 1 ? 's' : ''} on production floor</p>
        </div>
      </div>

      {/* Manufactured Finished Goods Sitting in PD Warehouse (Units / Bags) */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 bg-slate-50/60">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900">Manufactured Finished Goods in PD (Bags / Units)</h3>
            <p className="text-xs text-slate-500">Completed manufactures sitting in Production Warehouse (19) ready for Transfer PD → DEB</p>
          </div>
          <Link to="/finished-goods" className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-teal-700">
            Transfer PD → DEB <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>
        {pdFinishedGoods.length === 0 ? (
          <p className="p-6 text-center text-xs text-slate-500">No finished goods currently sitting in PD.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2 text-left">Finished Product</th>
                  <th className="px-4 py-2 text-left">Sage Code</th>
                  <th className="px-4 py-2 text-right">Bags (Units)</th>
                  <th className="px-4 py-2 text-right">Total Weight (kg)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pdFinishedGoods.map((fg) => (
                  <tr key={fg.code} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-semibold text-slate-900">{fg.name}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{fg.code}</td>
                    <td className="px-4 py-2.5 text-right font-mono font-bold text-teal-700">{fg.bags.toLocaleString()} bags <span className="text-[11px] font-normal text-slate-400">({fg.bagKg}kg)</span></td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-800">{fg.totalKg.toLocaleString()} kg</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </>}
    </div>
  );
}
