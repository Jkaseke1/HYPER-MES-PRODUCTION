import { useState, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Trash2, Search, Eye, Package, Calendar, FileText, Hash, DollarSign, Scale, X, ChevronDown, ChevronUp, CheckCircle, AlertCircle, Loader2, RefreshCw, RotateCcw, ShieldCheck, Truck, Pencil } from 'lucide-react';
import GRNApprovalButtons from '../components/approval/GRNApprovalButtons';
import TransporterPicker from '../components/grn/TransporterPicker';
import PendingTransporterDetails from '../components/grn/PendingTransporterDetails';
import { canEditGrnTransport } from '../lib/transportPermissions';
import { isMatthewJongaInventoryUser } from '../lib/roleAccess';
import ApprovalHistory from '../components/approval/ApprovalHistory';
import GRNAttachments from '../components/grn/GRNAttachments';
import ReturnToSupplierModal from '../components/grn/ReturnToSupplierModal';
import { format } from 'date-fns';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { GoodsReceivedNote, Supplier, RawMaterial } from '../types/database';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Badge } from '../components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { cacheData, getCachedData, queueOfflineAction } from '../lib/offlineSync';
import { Label } from '../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Textarea } from '../components/ui/textarea';
import StockTakeFrozenBanner from '../components/stock/StockTakeFrozenBanner';
import StickyOperationsPanel from '../components/layout/StickyOperationsPanel';
import toast from 'react-hot-toast';
import { useRealtimeRefresh } from '../hooks/useRealtimeRefresh';
import { isGrnInput } from '../lib/grnMaterials';
import { grnLineFromWeighbridge } from '../lib/grnWeighbridgeDraft';
import GRNMaterialPicker from '../components/grn/GRNMaterialPicker';
import SearchableSelect, { type SearchableOption } from '../components/ui/SearchableSelect';
import { notifyWorkflow } from '../lib/workflowNotifications';

interface GRNItem {
  raw_material_id: string;
  ordered_qty: number | '';
  received_qty: number | '';
  unit_cost: number | '';
  batch_number: string;
  expiry_date: string;
}

interface SageSyncStatus {
  id: string;
  status: string;
  message?: string | null;
  sage_response?: any;
  error_details?: any;
  updated_at?: string | null;
}

const emptyItem: GRNItem = {
  raw_material_id: '',
  ordered_qty: '',
  received_qty: '',
  unit_cost: '',
  batch_number: '',
  expiry_date: '',
};

const localDateInputValue = () => format(new Date(), 'yyyy-MM-dd');

function formatMoney(value: number | string | null | undefined) {
  const amount = Number(value || 0);
  const roundedToCents = Math.round(amount * 100) / 100;
  return Math.abs(amount - roundedToCents) < 0.000001
    ? amount.toFixed(2)
    : amount.toFixed(4);
}

function manualGrvDigits(value: string | null | undefined) {
  return String(value || '').replace(/^HFGRV/i, '').replace(/\D/g, '');
}

function manualGrvReference(value: string) {
  const digits = manualGrvDigits(value);
  return digits ? `HFGRV${digits}` : '';
}

function materialUnitLabel(material: Partial<RawMaterial> | null | undefined) {
  const code = String(material?.code || '').trim().toUpperCase();
  const name = String(material?.name || '').trim().toLowerCase();
  const storedUnit = String(material?.unit || '').trim().toLowerCase();

  if (['unit', 'units', 'each', 'ea', 'piece', 'pieces', 'pcs'].includes(storedUnit)) return 'units';
  if (name.includes('packaging') || name.includes('packadging') || /^(?:PA(?!RA\d)|PLD|PGC|PIP|GEP)/.test(code)) return 'units';
  return storedUnit || 'kg';
}

interface ReturnToSupplierStatus {
  id: string;
  status: string;
  rts_number?: string | null;
  sage_rts_number?: string | null;
  latest_sync_status?: string | null;
  latest_sync_message?: string | null;
}

const RTS_STATUS_DETAILS: Record<string, { label: string; description: string; tone: string }> = {
  pending_finance: { label: 'Awaiting Finance approval', description: 'Request recorded. No Sage transaction has been queued.', tone: 'amber' },
  approved: { label: 'Approved - waiting for Sage bridge', description: 'Finance approved the return. PlantControl is waiting for the Sage bridge to collect it.', tone: 'blue' },
  processing: { label: 'Posting to Sage', description: 'The bridge is submitting the return to Sage. Do not create another RTS.', tone: 'blue' },
  posted: { label: 'Posted to Sage', description: 'Sage confirmed the supplier return. This GRN is locked against another RTS.', tone: 'emerald' },
  failed: { label: 'Sage posting failed', description: 'Sage rejected the return. Finance must review the recorded error before retrying.', tone: 'rose' },
  cancelled: { label: 'Cancelled', description: 'This return request was cancelled before Sage posting.', tone: 'slate' },
};

export default function GoodsReceivedPage() {
  const { profile } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const hasInventoryOverride = isMatthewJongaInventoryUser(profile);
  const canViewInboundTransportDetails = ['admin', 'raw_material_manager', 'rm_manager', 'warehouse_manager', 'weighbridge', 'weigh_bridge'].includes(profile?.role || '') || hasInventoryOverride;
  const canCaptureTransportCost = ['admin', 'raw_material_manager', 'rm_manager', 'warehouse_manager'].includes(profile?.role || '') || hasInventoryOverride;
  const canCompleteGrnCosting = ['admin', 'finance', 'production_receiver', 'supervisor', 'production_manager', 'raw_material_manager', 'rm_manager'].includes(profile?.role || '');
  const canManageGrnCorrections = ['admin', 'finance', 'accountant', 'raw_material_manager', 'rm_manager', 'warehouse_manager', 'production_manager'].includes(profile?.role || '');
  const [grns, setGrns] = useState<GoodsReceivedNote[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [materials, setMaterials] = useState<RawMaterial[]>([]);
  const [finishedCodes, setFinishedCodes] = useState<Set<string>>(new Set());
  const [inputCatalogueReady, setInputCatalogueReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [createdGrnRecovery, setCreatedGrnRecovery] = useState<{ id: string; number: string; message: string } | null>(null);
  const [viewModalOpen, setViewModalOpen] = useState(false);
  const [viewing, setViewing] = useState<GoodsReceivedNote | null>(null);
  const [viewItems, setViewItems] = useState<any[]>([]);
  const [viewRts, setViewRts] = useState<any | null>(null);
  const [viewTransportClaim, setViewTransportClaim] = useState<any | null>(null);
  const [savingViewTransportCost, setSavingViewTransportCost] = useState(false);
  const [editingTransportCost, setEditingTransportCost] = useState(false);
  const canEditFinanceCosts = ['admin', 'finance', 'accountant'].includes(profile?.role || '');
  const [editingFinanceCosts, setEditingFinanceCosts] = useState(false);
  const [savingFinanceCosts, setSavingFinanceCosts] = useState(false);
  const [originalFinanceItems, setOriginalFinanceItems] = useState<any[]>([]);
  const [grnEditOpen, setGrnEditOpen] = useState(false);
  const [editingGrn, setEditingGrn] = useState<GoodsReceivedNote | null>(null);
  const [editSupplierId, setEditSupplierId] = useState('');
  const [editUnregisteredSupplierName, setEditUnregisteredSupplierName] = useState('');
  const [editWeighBridgeTicketId, setEditWeighBridgeTicketId] = useState('none');
  const [editManualGrvNumber, setEditManualGrvNumber] = useState('');
  const [editReceivedDate, setEditReceivedDate] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editItems, setEditItems] = useState<any[]>([]);
  const [originalEditItems, setOriginalEditItems] = useState<any[]>([]);
  const [loadingGrnEdit, setLoadingGrnEdit] = useState(false);
  const [editLoadError, setEditLoadError] = useState('');
  const [editReferences, setEditReferences] = useState({ supplier_invoice_no: '', supplier_delivery_note_no: '', supplier_order_no: '', external_reference: '' });
  const [savingGrnEdit, setSavingGrnEdit] = useState(false);
  const [missingGrvReference, setMissingGrvReference] = useState('');
  const [savingReference, setSavingReference] = useState(false);
  const [referenceFeedback, setReferenceFeedback] = useState('');
  const [missingSupplierCode, setMissingSupplierCode] = useState('');
  const [savingSupplierCode, setSavingSupplierCode] = useState(false);
  const [supplierCodeFeedback, setSupplierCodeFeedback] = useState('');
  const [adminSupplierCorrectionOpen, setAdminSupplierCorrectionOpen] = useState(false);
  const [adminSupplierId, setAdminSupplierId] = useState('');
  const [adminReceivedDate, setAdminReceivedDate] = useState('');
  const [adminSupplierReason, setAdminSupplierReason] = useState('');
  const [savingAdminSupplierCorrection, setSavingAdminSupplierCorrection] = useState(false);
  const [showReturnToSupplierModal, setShowReturnToSupplierModal] = useState(false);
  const canManageReturns = ['admin', 'finance'].includes(profile?.role || '');
  useEffect(() => {
    setMissingGrvReference('');
    setReferenceFeedback('');
    setMissingSupplierCode('');
    setSupplierCodeFeedback('');
  }, [viewing?.id]);

  async function saveMissingGrvReference() {
    if (!viewing || savingReference) return;
    const grnId = viewing.id;
    setSavingReference(true);
    setReferenceFeedback('');
    try {
      const { data, error } = await supabase.rpc('complete_missing_manual_grv', {
        p_grn_id: grnId,
        p_manual_grv: missingGrvReference.trim(),
      });
      if (error) throw error;
      setViewing(current => current?.id === grnId ? { ...current, manual_grv_number: data } : current);
      setReferenceFeedback('Reference saved. You can now retry Sage GRV.');
      await fetchData();
    } catch (error: any) {
      setReferenceFeedback(error.message || 'Could not save the manual GRV reference.');
    } finally {
      setSavingReference(false);
    }
  }

  async function saveMissingSupplierCode() {
    if (!viewing || savingSupplierCode) return;
    const grnId = viewing.id;
    setSavingSupplierCode(true);
    setSupplierCodeFeedback('');
    try {
      const { data, error } = await supabase.rpc('complete_missing_supplier_sage_code', {
        p_grn_id: grnId,
        p_supplier_code: missingSupplierCode.trim(),
      });
      if (error) throw error;
      setSupplierCodeFeedback(`Sage supplier code ${data} saved. You can now retry Sage GRV.`);
      await fetchData();
    } catch (error: any) {
      setSupplierCodeFeedback(error.message || 'Could not save the Sage supplier code.');
    } finally {
      setSavingSupplierCode(false);
    }
  }

  const openAdminSupplierCorrection = () => {
    if (!viewing || !['admin', 'finance'].includes(profile?.role || '')) return;
    setAdminSupplierId(viewing.supplier_id || '');
    setAdminReceivedDate(viewing.received_date || '');
    setAdminSupplierReason('');
    setAdminSupplierCorrectionOpen(true);
  };

  const saveAdminSupplierCorrection = async () => {
    if (!viewing || !adminReceivedDate || !adminSupplierReason.trim() || savingAdminSupplierCorrection) return;
    setSavingAdminSupplierCorrection(true);
    try {
      const isAdmin = profile?.role === 'admin';
      const { error } = isAdmin
        ? await supabase.rpc('correct_failed_grn_details', {
          p_grn_id: viewing.id,
          p_expected_supplier_id: viewing.supplier_id,
          p_expected_received_date: viewing.received_date,
          p_supplier_id: adminSupplierId || null,
          p_received_date: adminReceivedDate,
          p_reason: adminSupplierReason.trim(),
        })
        : await supabase.rpc('correct_failed_grn_date', {
          p_grn_id: viewing.id,
          p_expected_received_date: viewing.received_date,
          p_received_date: adminReceivedDate,
          p_reason: adminSupplierReason.trim(),
        });
      if (error) throw error;
      setAdminSupplierCorrectionOpen(false);
      await fetchData();
      toast.success(`${viewing.grn_number} corrected. Review the details, then retry Sage when ready.`);
    } catch (error: any) {
      toast.error(error.message || 'Could not correct the GRN supplier.');
    } finally {
      setSavingAdminSupplierCorrection(false);
    }
  };

  const [tonnageByGrnId, setTonnageByGrnId] = useState<Record<string, number>>({});
  const [syncByGrnId, setSyncByGrnId] = useState<Record<string, SageSyncStatus>>({});
  const [rtsByGrnId, setRtsByGrnId] = useState<Record<string, ReturnToSupplierStatus>>({});
  const notifiedSyncRef = useRef<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [retryingSagePost, setRetryingSagePost] = useState(false);
  const [showRetrySageDialog, setShowRetrySageDialog] = useState(false);
  const [submittingCosting, setSubmittingCosting] = useState(false);
  
  // Form state
  const [supplierId, setSupplierId] = useState('');
  const [unregisteredSupplierName, setUnregisteredSupplierName] = useState('');
  const [receivedDate, setReceivedDate] = useState(localDateInputValue);
  const [notes, setNotes] = useState('');
  const [manualGrvNumber, setManualGrvNumber] = useState('');
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('');
  const [supplierDeliveryNoteNo, setSupplierDeliveryNoteNo] = useState('');
  const [supplierOrderNo, setSupplierOrderNo] = useState('');
  const [externalReference, setExternalReference] = useState('');
  const [weighBridgeTicketId, setWeighBridgeTicketId] = useState('');
  const [wbTickets, setWbTickets] = useState<any[]>([]);
  const [correctionWbTickets, setCorrectionWbTickets] = useState<any[]>([]);
  const [loadingTicketProduct, setLoadingTicketProduct] = useState(false);
  const [wbExpanded, setWbExpanded] = useState(false);
  const [transportAmount, setTransportAmount] = useState('');
  const [transportCurrency, setTransportCurrency] = useState('USD');
  const [transportInvoice, setTransportInvoice] = useState('');
  const [transportWaybill, setTransportWaybill] = useState('');
  const [transportNotes, setTransportNotes] = useState('');
  const [items, setItems] = useState<GRNItem[]>([emptyItem]);

  // Weigh bridge inline form fields
  const [wbForm, setWbForm] = useState({
    transaction_no: '',
    vehicle_reg: '',
    haulier_code: 'HYPER',
    product_code: '',
    comment: '',
    trailer_number: '',
    driver_name: '',
    driver_id: '',
    time_in: '',
    first_mass: '',
    time_out: '',
    second_mass: '',
    nett_mass: '',
    packaging_unit_count: '',
    driver_signed: false,
  });

  async function fetchData(showLoading = true) {
    if (showLoading) setLoading(true);
    try {
      const codes = new Set<string>();
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await supabase.from('formulations').select('code,sage_code').range(offset, offset + 499);
        if (error) throw new Error('Cannot validate GRN input catalogue. Please refresh or contact an administrator.');
        (data || []).forEach((item) => [item.code, item.sage_code].forEach((code) => { if (code) codes.add(code.trim().toUpperCase()); }));
        if ((data || []).length < 500) break;
      }
      setFinishedCodes(codes);
      setInputCatalogueReady(true);
      const [grnsRes, suppliersRes, materialsRes, wbRes, correctionWbRes] = await Promise.all([
        supabase.from('goods_received_notes').select('*, receiver:profiles!received_by(full_name, email), approver:profiles!approved_by(full_name), suppliers(name, code, sage_code), warehouses(name), weigh_bridge_tickets(id, ticket_no, status, vehicle_reg, nett_mass, inbound_transport_mode, inbound_rate_per_tonne, inbound_currency_code, inbound_invoice_number, inbound_waybill_reference, inbound_transporter_id, inbound_transporters(name, transporter_code))').order('created_at', { ascending: false }),
        supabase.from('suppliers').select('*').eq('is_active', true).order('name'),
        supabase.from('raw_materials').select('*').eq('is_active', true).order('name'),
        supabase.from('weigh_bridge_tickets').select('*, suppliers(name, code), inbound_transporters(name, transporter_code)').eq('status', 'open').order('created_at', { ascending: false }),
        supabase.from('weigh_bridge_tickets').select('*, suppliers(name, code, sage_code)').in('status', ['open', 'in_grn', 'linked']).order('created_at', { ascending: false }),
      ]);

      if (grnsRes.data) {
        setGrns(grnsRes.data as any);
        cacheData('goods_received_notes', grnsRes.data);
        await fetchSageSyncStatuses(grnsRes.data as any[], false);
        await fetchRtsStatuses(grnsRes.data as any[]);
        const grnIds = grnsRes.data.map((row: any) => row.id);
        const { data: grnItems } = grnIds.length
          ? await supabase.from('grn_items').select('grn_id, received_qty').in('grn_id', grnIds)
          : { data: [] };
        const totals: Record<string, number> = {};
        (grnItems || []).forEach((row: any) => {
          totals[row.grn_id] = (totals[row.grn_id] || 0) + Number(row.received_qty || 0);
        });
        setTonnageByGrnId(totals);
      }
      if (suppliersRes.data) {
        setSuppliers(suppliersRes.data as any);
        cacheData('suppliers', suppliersRes.data);
      }
      if (materialsRes.data) {
        setMaterials(materialsRes.data as any);
        cacheData('raw_materials', materialsRes.data);
      }
      if (wbRes.data) {
        const linkedTicketIds = new Set((grnsRes.data || []).map((grn: any) => grn.weigh_bridge_ticket_id).filter(Boolean));
        const availableTickets = wbRes.data.filter((ticket: any) => !linkedTicketIds.has(ticket.id));
        setWbTickets(availableTickets as any);
        cacheData('weigh_bridge_tickets', availableTickets);
      }
      if (correctionWbRes.data) setCorrectionWbTickets(correctionWbRes.data as any);

      if (!navigator.onLine || grnsRes.error) {
        const cachedGrns = await getCachedData('goods_received_notes');
        const cachedSuppliers = await getCachedData('suppliers');
        const cachedMaterials = await getCachedData('raw_materials');
        const cachedWb = await getCachedData('weigh_bridge_tickets');

        if (cachedGrns) {
          setGrns(cachedGrns);
          await fetchSageSyncStatuses(cachedGrns as any[], false);
          await fetchRtsStatuses(cachedGrns as any[]);
        }
        if (cachedSuppliers) setSuppliers(cachedSuppliers);
        if (cachedMaterials) setMaterials(cachedMaterials);
        if (cachedWb) setWbTickets(cachedWb);
        if (cachedWb) setCorrectionWbTickets(cachedWb);
      }
    } catch {
      const cachedGrns = await getCachedData('goods_received_notes');
      const cachedSuppliers = await getCachedData('suppliers');
      const cachedMaterials = await getCachedData('raw_materials');
      const cachedWb = await getCachedData('weigh_bridge_tickets');

      if (cachedGrns) {
        setGrns(cachedGrns);
        await fetchSageSyncStatuses(cachedGrns as any[], false);
        await fetchRtsStatuses(cachedGrns as any[]);
      }
      if (cachedSuppliers) setSuppliers(cachedSuppliers);
      if (cachedMaterials) setMaterials(cachedMaterials);
      if (cachedWb) setWbTickets(cachedWb);
      if (cachedWb) setCorrectionWbTickets(cachedWb);
    }
    if (showLoading) setLoading(false);
  }

  useEffect(() => {
    fetchData();
  }, []);

  useRealtimeRefresh(
    'goods-received-live',
    ['goods_received_notes', 'grn_items', 'weigh_bridge_tickets', 'sync_log', 'return_to_supplier_requests'],
    () => {
      // Do not replace an operator's active capture or review with live data.
      if (modalOpen || viewModalOpen) return;
      return fetchData(false);
    },
  );

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden && grns.length > 0) {
        fetchSageSyncStatuses(grns as any[]);
      }
    }, 60000);

    return () => window.clearInterval(timer);
  }, [grns]);

  async function fetchSageSyncStatuses(grnRows: any[], notify = true) {
    const grnIds = (grnRows || []).map((grn) => grn.id).filter(Boolean);
    if (grnIds.length === 0) {
      setSyncByGrnId({});
      return;
    }

    const { data, error } = await supabase
      .from('sync_log')
      .select('id, reference_id, status, message, sage_response, error_details, updated_at')
      .eq('event_type', 'grn_confirmed')
      .in('reference_id', grnIds)
      .order('updated_at', { ascending: false });

    if (error) {
      console.warn('Failed to load GRN Sage sync statuses:', error.message);
      return;
    }

    const latestByGrn: Record<string, SageSyncStatus> = {};
    (data || []).forEach((row: any) => {
      if (!latestByGrn[row.reference_id]) {
        latestByGrn[row.reference_id] = row;
      }
    });

    setSyncByGrnId(latestByGrn);

    if (!notify) {
      Object.entries(latestByGrn).forEach(([grnId, sync]) => {
        if (['success', 'failed'].includes(sync.status)) {
          notifiedSyncRef.current[grnId] = `${sync.status}:${sync.updated_at || ''}`;
        }
      });
      return;
    }
    Object.entries(latestByGrn).forEach(([grnId, sync]) => {
      if (!['success', 'failed'].includes(sync.status)) return;
      const notificationKey = `${sync.status}:${sync.updated_at || ''}`;
      if (notifiedSyncRef.current[grnId] === notificationKey) return;
      notifiedSyncRef.current[grnId] = notificationKey;

      const grn = grnRows.find((row) => row.id === grnId);
      const grnNumber = grn?.grn_number || 'GRN';

      if (sync.status === 'success') {
        const grvNumber = getSageGrvNumber(sync);
        const purchaseOrderNumber = getSagePurchaseOrderNumber(sync);
        const documentLabel = [purchaseOrderNumber, grvNumber].filter(Boolean).join(' / ');
        toast.success(documentLabel ? `${grnNumber} posted to Sage as ${documentLabel}` : `${grnNumber} posted to Sage`);
      } else {
        toast.error(`${grnNumber} Sage posting failed`);
      }
    });
  }

  async function fetchRtsStatuses(grnRows: any[]) {
    const grnIds = (grnRows || []).map((grn) => grn.id).filter(Boolean);
    if (grnIds.length === 0) {
      setRtsByGrnId({});
      return;
    }

    const { data, error } = await supabase
      .from('return_to_supplier_requests')
      .select('id, original_grn_id, status, rts_number, sage_rts_number')
      .in('original_grn_id', grnIds);

    if (error) {
      // RTS records are Finance-controlled. Users without Finance access keep
      // their normal GRN workflow status and receive no RTS detail.
      if (error.code !== '42501') console.warn('Failed to load RTS statuses:', error.message);
      return;
    }

    const rtsRows = data || [];
    const rtsIds = rtsRows.map((row: any) => row.id).filter(Boolean);
    const latestSyncByRtsId: Record<string, { status?: string | null; message?: string | null }> = {};

    if (rtsIds.length > 0) {
      const { data: syncRows, error: syncError } = await supabase
        .from('sync_log')
        .select('reference_id, status, message, updated_at')
        .eq('event_type', 'return_to_supplier_requested')
        .in('reference_id', rtsIds)
        .order('updated_at', { ascending: false });

      if (syncError) {
        console.warn('Failed to load RTS bridge statuses:', syncError.message);
      } else {
        (syncRows || []).forEach((sync: any) => {
          if (!latestSyncByRtsId[sync.reference_id]) {
            latestSyncByRtsId[sync.reference_id] = sync;
          }
        });
      }
    }

    const latestByGrn: Record<string, ReturnToSupplierStatus> = {};
    rtsRows.forEach((row: any) => {
      const latestSync = latestSyncByRtsId[row.id];
      latestByGrn[row.original_grn_id] = {
        ...row,
        latest_sync_status: latestSync?.status || null,
        latest_sync_message: latestSync?.message || null,
      };
    });
    setRtsByGrnId(latestByGrn);
  }

  const generateGRNNumber = async () => {
    const year = new Date().getFullYear();
    const { data: sequence, error } = await supabase.rpc('reserve_next_sage_grv_sequence');

    if (error || !Number.isInteger(sequence)) {
      throw error || new Error('Sage GRV sequence did not return a number.');
    }

    return `GRN-${year}-${String(sequence).padStart(6, '0')}`;
  };

  const renderGrnTransport = (inCorrection = false) => {
    const grn = viewing;
    if (!grn || !canViewInboundTransportDetails) return null;

    const ticket = Array.isArray((grn as any)?.weigh_bridge_tickets) ? (grn as any).weigh_bridge_tickets[0] : (grn as any)?.weigh_bridge_tickets;
    if (!ticket) return <section className="border border-amber-200 bg-amber-50 p-4"><h3 className="font-semibold">Transport costs</h3><p className="mt-2 text-sm">No linked weighbridge ticket was loaded. Reopen the GRV before entering freight costs.</p></section>;
    if (inCorrection && editWeighBridgeTicketId !== (grn.weigh_bridge_ticket_id || 'none')) return <section className="border border-amber-200 bg-amber-50 p-4"><h3 className="font-semibold">Transport costs</h3><p className="mt-2 text-sm">Save the changed weighbridge link and reopen this GRV before editing transport costs.</p></section>;
    const hired = ticket.inbound_transport_mode === 'company_hired';
    const transporter = Array.isArray(ticket.inbound_transporters) ? ticket.inbound_transporters[0] : ticket.inbound_transporters;
    const canCorrectTransport = canEditGrnTransport(profile?.role, grn.status, viewTransportClaim?.status, profile);
    return <div className={`rounded-lg border p-2.5 ${hired ? 'border-amber-200 bg-amber-50/60' : 'border-slate-200 bg-slate-50'}`}><div className="flex items-center gap-1.5 mb-1.5"><ShieldCheck className={`w-3.5 h-3.5 ${hired ? 'text-amber-700' : 'text-slate-500'}`} /><h3 className="text-xs font-semibold text-slate-700">Transport costs</h3></div>{hired ? <><div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs"><div><span className="text-slate-400">Mode:</span> <span className="font-semibold text-amber-800">Company-hired</span></div><div><span className="text-slate-400">Transporter:</span> <span className="text-slate-800">{transporter?.name || 'Not recorded'} {transporter?.transporter_code ? `(${transporter.transporter_code})` : ''}</span></div><div><span className="text-slate-400">Transport total:</span> <span className="font-mono text-slate-800">{viewTransportClaim ? `${viewTransportClaim.currency_code} ${viewTransportClaim.calculated_amount}` : 'Missing'}</span></div><div><span className="text-slate-400">Supplier document:</span> <span className="font-mono text-slate-800">{viewTransportClaim?.invoice_number || viewTransportClaim?.waybill_reference || 'Missing'}</span></div></div>{canCorrectTransport && !viewTransportClaim && (['admin', 'raw_material_manager', 'rm_manager'].includes(profile?.role || '') || hasInventoryOverride) && <details className="mt-3 border-t border-amber-200 pt-3" open={!ticket.inbound_transporter_id}><summary className="cursor-pointer text-xs font-semibold text-amber-900">Select / add transporter</summary><div className="mt-2"><TransporterPicker value={ticket.inbound_transporter_id || ''} onSelect={async selected => {
      const { error } = await supabase.rpc('complete_pending_grn_transporter', { p_grn_id: grn.id, p_transporter_id: selected.id });
      if (error) throw error;
      setViewing(current => current?.id === grn.id ? { ...current, weigh_bridge_tickets: Array.isArray((current as any).weigh_bridge_tickets) ? [{ ...ticket, inbound_transporter_id: selected.id, haulier_code: selected.transporter_code, inbound_transporters: selected }] : { ...ticket, inbound_transporter_id: selected.id, haulier_code: selected.transporter_code, inbound_transporters: selected } } as any : current);
      toast.success('Transporter details saved.');
    }} /></div>{ticket.inbound_transporter_id && <PendingTransporterDetails key={grn.id + ':' + ticket.inbound_transporter_id} grnId={grn.id} transporterId={ticket.inbound_transporter_id} onSaved={name => {
      setViewing(current => {
        if (current?.id !== grn.id) return current;
        const currentTicket = Array.isArray((current as any).weigh_bridge_tickets) ? (current as any).weigh_bridge_tickets[0] : (current as any).weigh_bridge_tickets;
        if (currentTicket?.inbound_transporter_id !== ticket.inbound_transporter_id) return current;
        const nextTicket = { ...currentTicket, inbound_transporters: { ...transporter, name } };
        return { ...current, weigh_bridge_tickets: Array.isArray((current as any).weigh_bridge_tickets) ? [nextTicket] : nextTicket } as any;
      });
    }} />}</details>}{canCorrectTransport && viewTransportClaim && !editingTransportCost && <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => setEditingTransportCost(true)}><Pencil className="mr-1.5 h-3.5 w-3.5" />Edit transport details</Button>}{canCorrectTransport && (!viewTransportClaim || editingTransportCost) && <fieldset disabled={savingViewTransportCost} className="mt-3 space-y-2 border-t border-amber-200 pt-3"><p className="text-[11px] font-semibold text-amber-900">Edit transport details</p><div className="grid grid-cols-2 gap-2"><label className="space-y-1 text-xs font-medium text-slate-700">Total transport amount<Input aria-label="Total transport amount" type="number" min="0" step="0.01" value={transportAmount} onChange={(event) => setTransportAmount(event.target.value)} placeholder="Total transport amount" className="h-8 bg-white text-xs" /></label><label className="space-y-1 text-xs font-medium text-slate-700">Currency<Select value={transportCurrency} onValueChange={setTransportCurrency}><SelectTrigger className="h-8 bg-white text-xs"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="USD">USD</SelectItem><SelectItem value="ZIG">ZIG</SelectItem><SelectItem value="ZAR">ZAR</SelectItem></SelectContent></Select></label></div><Input aria-label="Transport invoice number" value={transportInvoice} onChange={(event) => setTransportInvoice(event.target.value)} placeholder="Invoice number (optional)" className="h-8 bg-white text-xs" /><Input aria-label="Waybill reference" value={transportWaybill} onChange={(event) => setTransportWaybill(event.target.value)} placeholder="Waybill reference (optional)" className="h-8 bg-white text-xs" /><label className="block text-xs font-medium text-slate-700">Transport notes<Textarea value={transportNotes} onChange={(event) => setTransportNotes(event.target.value)} maxLength={2000} className="mt-1 bg-white text-xs" /></label><Button type="button" size="sm" onClick={() => void saveMissingTransportCost()} disabled={savingViewTransportCost} className="w-full bg-amber-700 text-white hover:bg-amber-800">{savingViewTransportCost ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Truck className="mr-1.5 h-3.5 w-3.5" />}{savingViewTransportCost ? 'Saving...' : 'Save transport details'}</Button></fieldset>}<p className="mt-2 text-[10px] text-amber-800">The Weighbridge transport option stays fixed. Select the transporter before saving freight costs; payment remains verified from Sage.</p></> : <p className="text-xs text-slate-600">{ticket.inbound_transport_mode === 'supplier_provided' ? 'Supplier-provided transport. No company-hired freight cost is required for this delivery.' : 'The linked ticket has no recorded transport arrangement. Verify the signed delivery documents before entering a company freight charge.'}</p>}</div>;

  };

  const handleSaveGRN = async () => {
    if (createdGrnRecovery) { notifyWorkflow('Saved GRN needs completion', 'Open the existing draft to finish it instead of creating another GRN.', 'error'); return; }
    if (!inputCatalogueReady || items.some((item) => {
      const material = materials.find((candidate) => candidate.id === item.raw_material_id);
      return !material || !isGrnInput(material, finishedCodes);
    })) {
      notifyWorkflow('Choose an approved input', 'Finished feeds cannot be received into the raw-material warehouse.', 'error');
      return;
    }
    if ((!supplierId || (supplierId === 'other' && !unregisteredSupplierName.trim())) || !manualGrvNumber.trim() || items.length === 0 || !items[0].raw_material_id) {
      notifyWorkflow('Required details missing', 'Enter the supplier, GRV number and at least one material line.', 'error');
      return;
    }

    const selectedSupplierId = supplierId === 'other' ? null : supplierId;

    if (weighBridgeTicketId) {
      const ticket = wbTickets.find((candidate: any) => candidate.id === weighBridgeTicketId);
      const linkedMaterial = materials.find((material: any) =>
        material.id === items[0].raw_material_id
        && (material.code === ticket?.product_code || material.sage_code === ticket?.product_code),
      );

      if (!ticket || ticket.status !== 'open') {
        notifyWorkflow('Ticket unavailable', 'Select an open weighbridge ticket. Linked or cancelled tickets cannot be reused.', 'error');
        return;
      }
      const existingGrn = grns.find((grn: any) => grn.weigh_bridge_ticket_id === weighBridgeTicketId);
      if (existingGrn) {
        notifyWorkflow('Ticket already received', `Ticket is linked to ${existingGrn.grn_number}. Open that GRN instead of creating another one.`, 'error');
        return;
      }
      if (ticket.supplier_id !== selectedSupplierId) {
        notifyWorkflow('Supplier does not match', 'The weighbridge ticket supplier must match the GRN supplier.', 'error');
        return;
      }
      if (!linkedMaterial) {
        notifyWorkflow('Material does not match', 'The weighbridge ticket material must match the GRN material.', 'error');
        return;
      }
      if (!(Number(ticket.nett_mass) > 0) || !ticket.driver_signed) {
        notifyWorkflow('Ticket is not ready', 'A linked ticket needs a positive nett mass and driver sign-off.', 'error');
        return;
      }
      if (ticket.inbound_transport_mode === 'company_hired' && canCaptureTransportCost && (!Number.isFinite(Number(transportAmount)) || Number(transportAmount) <= 0)) {
        notifyWorkflow('Transport amount required', 'Enter the total transport amount for this company-hired delivery.', 'error');
        return;
      }
    }

    let createdReceipt: { id: string; grn_number: string } | null = null;
    setSaving(true);
    try {
      const grnNumber = await generateGRNNumber();
      
      // Get warehouse ID
      const { data: warehouse } = await supabase
        .from('warehouses')
        .select('id')
        .eq('code', 'RM')
        .single();

      // Create GRN header
      const grnData: any = {
        grn_number: grnNumber,
        supplier_id: selectedSupplierId,
        unregistered_supplier_name: supplierId === 'other' ? unregisteredSupplierName.trim() : null,
        warehouse_id: warehouse?.id,
        received_date: receivedDate,
        manual_grv_number: manualGrvNumber.trim(),
        status: 'pending_costing',
        notes: notes || null,
        supplier_invoice_no: supplierInvoiceNo.trim() || null,
        supplier_delivery_note_no: supplierDeliveryNoteNo.trim() || null,
        supplier_order_no: supplierOrderNo.trim() || null,
        external_reference: externalReference.trim() || null,
        received_by: profile?.id,
      };

      if (weighBridgeTicketId) {
        grnData.weigh_bridge_ticket_id = weighBridgeTicketId;
      }

      const { data: grn, error: grnError } = await supabase
        .from('goods_received_notes')
        .insert(grnData)
        .select()
        .single();

      if (grnError) throw grnError;
      createdReceipt = { id: grn.id, grn_number: grn.grn_number };

      // Create GRN items
      const grnItems = items.map(item => ({
        grn_id: grn.id,
        raw_material_id: item.raw_material_id,
        ordered_qty: Number(item.ordered_qty) || 0,
        received_qty: Number(item.received_qty) || 0,
        unit_cost: Number(item.unit_cost) || 0,
        batch_number: item.batch_number || null,
        expiry_date: item.expiry_date || null,
      }));

      const { error: itemsError } = await supabase
        .from('grn_items')
        .insert(grnItems);

      if (itemsError) throw itemsError;

      const ticket = wbTickets.find((candidate: any) => candidate.id === weighBridgeTicketId);
      if (ticket?.inbound_transport_mode === 'company_hired' && canCaptureTransportCost) {
        const { error: transportError } = await supabase.rpc('save_inbound_transport_flat_claim', {
          p_claim_id: null,
          p_weigh_bridge_ticket_id: ticket.id,
          p_transporter_id: ticket.inbound_transporter_id,
          p_transport_amount: Number(transportAmount),
          p_currency_code: transportCurrency,
          p_invoice_number: transportInvoice,
          p_waybill_reference: transportWaybill,
          p_notes: transportNotes || 'Cost details recorded by Raw Materials Manager on the GRN.',
        });
        if (transportError) throw transportError;
      }

      if (weighBridgeTicketId) {
        const { error: ticketError } = await supabase
          .from('weigh_bridge_tickets')
          .update({ status: 'in_grn', updated_at: new Date().toISOString() })
          .eq('id', weighBridgeTicketId)
          .eq('status', 'open');
        if (ticketError) throw ticketError;
      }

      notifyWorkflow('GRN saved', `${grn.grn_number} is ready for costing review.`);
      setModalOpen(false);
      resetForm();
      fetchData();
    } catch (error: any) {
      console.error('Error creating GRN:', error);
      if (createdReceipt) {
        setCreatedGrnRecovery({ id: createdReceipt.id, number: createdReceipt.grn_number,
          message: error.message || 'A remaining receipt step failed.' });
        notifyWorkflow('GRN saved, completion needs attention', `${createdReceipt.grn_number} is already saved. Use the recovery prompt to complete the remaining steps; do not submit it again.`, 'error');
        await fetchData(false);
      } else if (String(error?.message || '').includes('uq_grn_weighbridge_ticket')) {
        notifyWorkflow('Ticket already received', 'This weighbridge ticket is linked to a GRN. Refresh the list and open that receipt instead.', 'error');
        await fetchData(false);
      } else if (error?.code === '23505') {
        notifyWorkflow('GRN reference already exists', 'That GRN or manual GRV reference is already in use. Check the register and enter a unique reference.', 'error');
      } else {
        notifyWorkflow('Could not save GRN', error.message || 'Please check the details and try again.', 'error');
      }
    } finally {
      setSaving(false);
    }
  };

  const resetForm = () => {
    setCreatedGrnRecovery(null);
    setSupplierId('');
    setUnregisteredSupplierName('');
    setReceivedDate(localDateInputValue());
    setNotes('');
    setManualGrvNumber('');
    setSupplierInvoiceNo('');
    setSupplierDeliveryNoteNo('');
    setSupplierOrderNo('');
    setExternalReference('');
    setWeighBridgeTicketId('');
    setTransportAmount('');
    setTransportCurrency('USD');
    setTransportInvoice('');
    setTransportWaybill('');
    setTransportNotes('');
    setItems([emptyItem]);
    setWbForm({
      transaction_no: '', vehicle_reg: '', haulier_code: 'HYPER', product_code: '',
      comment: '', trailer_number: '', driver_name: '', driver_id: '',
      time_in: '', first_mass: '', time_out: '', second_mass: '', nett_mass: '', driver_signed: false,
    });
  };

  const handleViewGRN = async (grn: GoodsReceivedNote) => {
    setEditingTransportCost(false);
    setEditingFinanceCosts(false);
    setViewing(grn);
    const [{ data: itemData }, { data: rtsData }, { data: transportClaim }] = await Promise.all([
      supabase
        .from('grn_items')
        .select('*, raw_materials(code, name, unit)')
        .eq('grn_id', grn.id),
      supabase
        .from('return_to_supplier_requests')
        .select('id, rts_number, status, reason, sage_rts_number, created_at, approved_at, posted_at')
        .eq('original_grn_id', grn.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from('inbound_transport_claims')
        .select('id, calculated_amount, currency_code, invoice_number, waybill_reference, notes, status')
        .eq('grn_id', grn.id)
        .maybeSingle(),
    ]);
    setViewItems(itemData || []);
    setViewRts(rtsData || null);
    setViewTransportClaim(transportClaim || null);
    const ticket = Array.isArray((grn as any).weigh_bridge_tickets) ? (grn as any).weigh_bridge_tickets[0] : (grn as any).weigh_bridge_tickets;
    setTransportAmount(transportClaim?.calculated_amount == null ? '' : String(transportClaim.calculated_amount));
    setTransportCurrency(transportClaim?.currency_code || ticket?.inbound_currency_code || 'USD');
    setTransportInvoice(transportClaim?.invoice_number || '');
    setTransportWaybill(transportClaim?.waybill_reference || '');
    setTransportNotes(transportClaim?.notes || '');
    setViewModalOpen(true);
    return transportClaim;
  };

  useEffect(() => {
    const grnId = searchParams.get('grnId');
    if (!grnId || loading || grns.length === 0) return;
    const match = grns.find((g) => g.id === grnId);
    if (match) {
      setSearch(match.grn_number || '');
      void handleViewGRN(match);
    }
    const next = new URLSearchParams(searchParams);
    next.delete('grnId');
    setSearchParams(next, { replace: true });
  }, [searchParams, grns, loading, setSearchParams]);

  const openCreatedGrnRecovery = async () => {
    if (!createdGrnRecovery || saving) return;
    const enteredTransport = { amount: transportAmount, currency: transportCurrency,
      invoice: transportInvoice, waybill: transportWaybill, notes: transportNotes };
    setSaving(true);
    try {
      const { data, error } = await supabase.from('goods_received_notes')
        .select('*, suppliers(name, code, sage_code), warehouses(name), weigh_bridge_tickets(*, inbound_transporters(name, transporter_code))')
        .eq('id', createdGrnRecovery.id).single();
      if (error) throw error;
      if (!data) throw new Error('The saved GRN could not be loaded. Reopen it from the register.');
      const savedClaim = await handleViewGRN(data as GoodsReceivedNote);
      setModalOpen(false);
      resetForm();
      if (!savedClaim) {
        setTransportAmount(enteredTransport.amount); setTransportCurrency(enteredTransport.currency);
        setTransportInvoice(enteredTransport.invoice); setTransportWaybill(enteredTransport.waybill);
        setTransportNotes(enteredTransport.notes);
      }
    } catch (error: any) { toast.error(error.message || 'Could not open the saved GRN.'); }
    finally { setSaving(false); }
  };

  const saveMissingTransportCost = async () => {
    if (!viewing || !canCaptureTransportCost) return;
    const ticket = Array.isArray((viewing as any).weigh_bridge_tickets) ? (viewing as any).weigh_bridge_tickets[0] : (viewing as any).weigh_bridge_tickets;
    if (!ticket || ticket.inbound_transport_mode !== 'company_hired' || !ticket.inbound_transporter_id) {
      toast.error('This GRN does not have a company-hired transporter selected at the weighbridge.');
      return;
    }
    if (!canEditGrnTransport(profile?.role, viewing.status, viewTransportClaim?.status, profile)) {
      toast.error('Transport cost evidence is locked after GRN approval.');
      return;
    }
    if (!Number.isFinite(Number(transportAmount)) || Number(transportAmount) <= 0) { toast.error('Enter the total transport amount for this delivery.'); return; }
    setSavingViewTransportCost(true);
    try {
      const { data, error } = await supabase.rpc('save_inbound_transport_flat_claim', {
        p_claim_id: viewTransportClaim?.id || null,
        p_weigh_bridge_ticket_id: ticket.id,
        p_transporter_id: ticket.inbound_transporter_id,
        p_transport_amount: Number(transportAmount),
        p_currency_code: transportCurrency,
        p_invoice_number: transportInvoice || null,
        p_waybill_reference: transportWaybill || null,
        p_notes: transportNotes || null,
      });
      if (error) throw error;
      setViewTransportClaim({ id: data, pricing_basis: 'flat', calculated_amount: Number(transportAmount), currency_code: transportCurrency, invoice_number: transportInvoice, waybill_reference: transportWaybill, notes: transportNotes, status: viewTransportClaim?.status || 'draft' });
      setEditingTransportCost(false);
      toast.success('Expected transport cost recorded. Sage reconciliation will track the payment status.');
      await fetchData(false);
    } catch (error: any) { toast.error(`Could not save transport cost: ${error.message}`); } finally { setSavingViewTransportCost(false); }
  };

  useEffect(() => {
    if (!viewModalOpen || !viewing?.id) return;
    let active = true;
    const refreshRts = async () => {
      const { data } = await supabase
        .from('return_to_supplier_requests')
        .select('id, rts_number, status, reason, sage_rts_number, created_at, approved_at, posted_at')
        .eq('original_grn_id', viewing.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (active) setViewRts(data || null);
    };
    void refreshRts();
    const intervalId = window.setInterval(refreshRts, 5000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [viewModalOpen, viewing?.id]);

  const openGrnCorrection = async (grnToCorrect: GoodsReceivedNote | null = viewing) => {
    if (!grnToCorrect || !canManageGrnCorrections) return;
    if (!['pending', 'pending_costing', 'pending_finance'].includes(grnToCorrect.status)) {
      toast.error('Approved or rejected GRNs are locked. Correct the GRN before final approval.');
      return;
    }
    setEditingGrn(null);
    setEditItems([]);
    setOriginalEditItems([]);
    setEditLoadError('');
    setLoadingGrnEdit(true);
    setGrnEditOpen(true);
    try {
      const snapshot = await supabase.rpc('get_grn_correction', { p_grn_id: grnToCorrect.id });
      if (snapshot.error) {
        if (snapshot.error.code === 'PGRST202') throw new Error('The GRV editor database update is not installed. Apply the LIVE GRV migration, then retry.');
        throw snapshot.error;
      }
      const grn = snapshot.data?.header;
      const lines = snapshot.data?.lines;
      if (!grn || !Array.isArray(lines)) throw new Error('Could not load the complete GRV. Retry before editing.');
      if (!['pending', 'pending_costing', 'pending_finance'].includes(grn.status)) throw new Error('This GRV is no longer editable. Refresh the register.');
      setEditingGrn(grn);
      setEditSupplierId(grn.supplier_id || 'other');
      setEditUnregisteredSupplierName(grn.unregistered_supplier_name || '');
      setEditWeighBridgeTicketId(grn.weigh_bridge_ticket_id || 'none');
      setEditManualGrvNumber(grn.manual_grv_number || '');
      setEditReceivedDate(grn.received_date || '');
      setEditNotes(grn.notes || '');
      setEditReferences({ supplier_invoice_no: grn.supplier_invoice_no || '', supplier_delivery_note_no: grn.supplier_delivery_note_no || '', supplier_order_no: grn.supplier_order_no || '', external_reference: grn.external_reference || '' });
      setEditItems(lines.map((item: GRNItem) => ({ ...item })));
      setOriginalEditItems(lines.map((item: GRNItem) => ({ ...item })));
    } catch (error: any) {
      setEditLoadError(error.message || 'Could not load the complete GRV.');
    } finally { setLoadingGrnEdit(false); }
  };

  const reopenFailedGrnForLineCorrection = async () => {
    if (!viewing || !['admin', 'finance'].includes(profile?.role || '') || !adminSupplierReason.trim() || savingAdminSupplierCorrection) return;
    const grnToCorrect = viewing;
    setSavingAdminSupplierCorrection(true);
    try {
      const { error } = await supabase.rpc('reopen_failed_grn_for_line_correction', {
        p_grn_id: grnToCorrect.id,
        p_reason: adminSupplierReason.trim(),
      });
      if (error) throw error;

      const reopenedGrn = { ...grnToCorrect, status: 'pending' as GoodsReceivedNote['status'] };
      setViewing(reopenedGrn);
      setAdminSupplierCorrectionOpen(false);
      await fetchData(false);
      await openGrnCorrection(reopenedGrn);
      toast.success(`${grnToCorrect.grn_number} reopened with an audit record. Correct the lines, save, then complete costing and Finance approval again.`);
    } catch (error: any) {
      toast.error(error.message || 'Could not reopen this failed GRN for line correction.');
    } finally {
      setSavingAdminSupplierCorrection(false);
    }
  };

  const loadCorrectionTicketProduct = async () => {
    if (!editingGrn || !canManageGrnCorrections || editItems.length || originalEditItems.length || loadingTicketProduct || !inputCatalogueReady) return;
    if (editWeighBridgeTicketId === 'none') { toast.error('Select the linked weighbridge ticket first.'); return; }
    setLoadingTicketProduct(true);
    try {
      const { data: ticket, error } = await supabase.from('weigh_bridge_tickets')
        .select('id, ticket_no, product_code, status, driver_signed, nett_mass, packaging_unit_count').eq('id', editWeighBridgeTicketId).single();
      if (error) throw error;
      if (!ticket) throw new Error('The linked weighbridge ticket could not be loaded.');
      const { material, receivedQty } = grnLineFromWeighbridge(ticket, materials.filter(candidate => isGrnInput(candidate, finishedCodes)));
      setEditItems(current => current.length ? current : [{ ...emptyItem, id: `new-${crypto.randomUUID()}`,
        raw_material_id: material.id, raw_materials: material, ordered_qty: 0, received_qty: receivedQty }]);
      toast.success(receivedQty === '' ? 'Product loaded. Enter received quantity and unit cost from the receipt documents.'
        : 'Product and signed net weight loaded. Verify the quantity and enter the unit cost.');
    } catch (error: any) { toast.error(error.message || 'Could not load the weighbridge product.'); }
    finally { setLoadingTicketProduct(false); }
  };

  const saveGrnCorrection = async () => {
    if (savingGrnEdit || loadingGrnEdit || editLoadError) return;
    if (!editingGrn || !canManageGrnCorrections) {
      toast.error('You do not have permission to correct this GRV.');
      return;
    }
    if (!['pending', 'pending_costing', 'pending_finance'].includes(editingGrn.status)) {
      toast.error('Approved or rejected GRNs are locked. Correct the GRN before final approval.');
      return;
    }
    if (!editingGrn || !editManualGrvNumber.trim() || (!editSupplierId || (editSupplierId === 'other' && !editUnregisteredSupplierName.trim()))) {
      toast.error('Manual GRV number and supplier are required.');
      return;
    }
    if (!editReceivedDate || !editItems.length || editItems.some(item =>
      !item.raw_material_id || item.received_qty === '' || !Number.isFinite(Number(item.received_qty)) || Number(item.received_qty) <= 0 ||
      item.unit_cost === '' || !Number.isFinite(Number(item.unit_cost)) || Number(item.unit_cost) < 0 ||
      item.ordered_qty === '' || !Number.isFinite(Number(item.ordered_qty)) || Number(item.ordered_qty) < 0)) {
      toast.error('Enter a receipt date, a positive received quantity, and non-negative ordered quantity and unit cost on every line.');
      return;
    }
    setSavingGrnEdit(true);
    try {
      const newTicketId = editWeighBridgeTicketId === 'none' ? null : editWeighBridgeTicketId;
      const selectedTicket = newTicketId
        ? correctionWbTickets.find((ticket) => ticket.id === newTicketId)
        : null;

      if (newTicketId && (!selectedTicket || !['open', 'in_grn', 'linked'].includes(selectedTicket.status))) {
        throw new Error('The selected weighbridge ticket is no longer available for correction. Refresh and try again.');
      }

      const serializeLines = (lines: any[]) => lines.map(item => ({
        id: item.id?.startsWith('new-') ? null : item.id,
        raw_material_id: item.raw_material_id,
        ordered_qty: Number(item.ordered_qty ?? 0), received_qty: Number(item.received_qty), unit_cost: Number(item.unit_cost ?? 0),
        batch_number: item.batch_number || null, expiry_date: item.expiry_date || null,
      }));
      const { error: headerError } = await supabase.rpc('save_grn_correction', {
        p_grn_id: editingGrn.id,
        p_expected_updated_at: editingGrn.updated_at,
        p_expected_lines: serializeLines(originalEditItems),
        p_header: {
          supplier_id: editSupplierId === 'other' ? null : editSupplierId,
          unregistered_supplier_name: editSupplierId === 'other' ? editUnregisteredSupplierName.trim() : null,
          weigh_bridge_ticket_id: newTicketId,
          manual_grv_number: editManualGrvNumber.trim(),
          received_date: editReceivedDate,
          notes: editNotes.trim() || null,
          ...Object.fromEntries(Object.entries(editReferences).map(([key, value]) => [key, value.trim() || null])),
        },
        p_lines: serializeLines(editItems),
      });
      if (headerError) throw headerError;

      toast.success(`${editingGrn.grn_number} corrected. Complete costing again before Finance approval.`);
      setGrnEditOpen(false);
      setViewModalOpen(false);
      setEditingGrn(null);
      await fetchData();
    } catch (error: any) {
      toast.error(`Could not save GRN correction: ${error.message}`);
    } finally {
      setSavingGrnEdit(false);
    }
  };

  const submitGrnCosting = async () => {
    if (!viewing || !canCompleteGrnCosting || viewing.status !== 'pending_costing') return;
    const missingCost = viewItems.some((item) => Number(item.unit_cost) <= 0);
    if (missingCost) {
      toast.error('Enter a positive unit cost for every GRN line before sending it to Finance.');
      return;
    }

    setSubmittingCosting(true);
    try {
      const updates = viewItems.map((item) => supabase
        .from('grn_items')
        .update({ unit_cost: Number(item.unit_cost) })
        .eq('id', item.id)
        .eq('grn_id', viewing.id));
      const results = await Promise.all(updates);
      const updateError = results.find((result) => result.error)?.error;
      if (updateError) throw updateError;

      const { error } = await supabase.rpc('submit_grn_for_finance', { p_grn_id: viewing.id });
      if (error) throw error;

      toast.success(`${viewing.grn_number} sent to Finance for approval.`);
      setViewModalOpen(false);
      await fetchData();
    } catch (error: any) {
      toast.error(error?.message || 'Could not submit GRN costing.');
    } finally {
      setSubmittingCosting(false);
    }
  };

  const saveFinanceUnitCosts = async () => {
    if (!viewing || !canEditFinanceCosts || savingFinanceCosts) return;
    if (!viewItems.length || viewItems.some(item => !Number.isFinite(Number(item.unit_cost)) || Number(item.unit_cost) <= 0)) {
      toast.error('Enter a positive unit cost for every line.');
      return;
    }
    setSavingFinanceCosts(true);
    try {
      const { error } = await supabase.rpc('save_grn_finance_unit_costs', {
        p_grn_id: viewing.id,
        p_lines: viewItems.map(item => ({ id: item.id, unit_cost: Number(item.unit_cost) })),
      });
      if (error) throw error;
      setEditingFinanceCosts(false);
      toast.success('Unit costs saved.');
      await fetchData();
    } catch (error: any) {
      toast.error(error?.message || 'Could not save unit costs.');
    } finally {
      setSavingFinanceCosts(false);
    }
  };

  const addItem = () => {
    setItems([...items, { ...emptyItem }]);
  };

  const removeItem = (index: number) => {
    setItems(items.filter((_, i) => i !== index));
  };

  const updateItem = (index: number, field: keyof GRNItem, value: any) => {
    const newItems = [...items];
    newItems[index] = { ...newItems[index], [field]: value };
    setItems(newItems);
  };

  const parseLineItemNumber = (value: string): number | '' => {
    if (value === '') return '';
    const parsed = Number(value);
    return Number.isNaN(parsed) ? '' : parsed;
  };

  const [statusFilter, setStatusFilter] = useState<'all' | 'pending_costing' | 'pending_finance' | 'pending' | 'approved' | 'rejected'>('all');

  const getStatusBadge = (status: string) => {
    const details: Record<string, { label: string; detail: string; icon: typeof FileText; className: string }> = {
      pending_costing: { label: 'Costing required', detail: 'Raw materials review', icon: DollarSign, className: 'border-orange-200 bg-orange-50 text-orange-800' },
      pending_finance: { label: 'Finance review', detail: 'Approval required', icon: ShieldCheck, className: 'border-amber-200 bg-amber-50 text-amber-800' },
      pending: { label: 'GRN review', detail: 'Awaiting next step', icon: FileText, className: 'border-slate-200 bg-slate-50 text-slate-700' },
      approved: { label: 'Approved', detail: 'Ready for Sage', icon: CheckCircle, className: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
      rejected: { label: 'Needs correction', detail: 'GRN returned', icon: AlertCircle, className: 'border-rose-200 bg-rose-50 text-rose-800' },
    };
    const detail = details[status] || { label: status, detail: 'Workflow status', icon: FileText, className: 'border-slate-200 bg-slate-50 text-slate-700' };
    const Icon = detail.icon;

    return (
      <div className={`flex w-[146px] min-h-[52px] items-center gap-2 rounded-lg border px-2 py-1.5 ${detail.className}`}>
        <Icon className="h-4 w-4 shrink-0" />
        <div className="min-w-0 leading-tight">
          <p className="break-words text-[11px] font-bold">{detail.label}</p>
          <p className="mt-0.5 break-words text-[10px] opacity-75">{detail.detail}</p>
        </div>
      </div>
    );
  };

  const getGrnWorkflowBadge = (grn: any) => {
    const rts = rtsByGrnId[grn.id];
    const rtsError = String(rts?.latest_sync_message || '');
    const hasNegativeStockBlock = /negative stock|negative inventory/i.test(rtsError);
    const hasFailedRtsSync = rts?.latest_sync_status === 'failed';
    if (rts?.status === 'posted') {
      return (
        <div className="flex w-[146px] min-h-[52px] items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1.5 text-rose-800" title={rts.sage_rts_number ? `Sage RTS ${rts.sage_rts_number}` : rts.rts_number || undefined}>
          <RotateCcw className="h-4 w-4 shrink-0" />
          <div className="leading-tight"><p className="text-[11px] font-bold">RTS completed</p><p className="mt-0.5 text-[10px] opacity-75">Return posted to Sage</p></div>
        </div>
      );
    }

    if (hasNegativeStockBlock) {
      return <div className="flex w-[146px] min-h-[52px] items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900" title={rtsError}><AlertCircle className="h-4 w-4 shrink-0" /><div className="min-w-0 leading-tight"><p className="text-[11px] font-bold">RTS blocked</p><p className="mt-0.5 text-[10px] opacity-75">Insufficient Sage stock</p></div></div>;
    }

    if (hasFailedRtsSync || rts?.status === 'failed') {
      return <div className="flex w-[146px] min-h-[52px] items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-2 py-1.5 text-blue-800" title={rtsError || 'Sage posting needs a controlled retry.'}><RefreshCw className="h-4 w-4 shrink-0" /><div className="min-w-0 leading-tight"><p className="text-[11px] font-bold">RTS retry required</p><p className="mt-0.5 text-[10px] opacity-75">Review before retrying</p></div></div>;
    }

    if (rts && ['pending_finance', 'approved', 'processing'].includes(rts.status)) {
      return <div className="flex w-[146px] min-h-[52px] items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-amber-800"><RotateCcw className="h-4 w-4 shrink-0" /><div className="min-w-0 leading-tight"><p className="text-[11px] font-bold">RTS in progress</p><p className="mt-0.5 text-[10px] opacity-75">Supplier return workflow</p></div></div>;
    }

    return getStatusBadge(grn.status);
  };

  const getSageGrvNumber = (sync?: SageSyncStatus) => {
    if (!sync?.sage_response) return '';
    return sync.sage_response.grvNumber ||
      sync.sage_response.documentNumber ||
      sync.sage_response.goodsReceipt?.grvNumber ||
      sync.sage_response.goodsReceipt?.documentNumber ||
      '';
  };

  const getSagePurchaseOrderNumber = (sync?: SageSyncStatus) => {
    if (!sync?.sage_response) return '';
    return sync.sage_response.purchaseOrderNumber ||
      sync.sage_response.goodsReceipt?.purchaseOrderNumber ||
      '';
  };

  const getSageErrorMessage = (sync?: SageSyncStatus) => {
    return sync?.error_details?.response?.exceptionMessage ||
      sync?.error_details?.response?.message ||
      sync?.error_details?.message ||
      sync?.message ||
      'Sage posting failed';
  };

  const canRetrySagePosting = ['admin', 'finance', 'accountant'].includes(profile?.role || '');

  const retryFailedSagePosting = async () => {
    if (!viewing || !selectedSync || selectedSync.status !== 'failed' || !canRetrySagePosting) return;

    setRetryingSagePost(true);
    try {
      const { data, error } = await supabase
        .from('sync_log')
        .update({
          status: 'pending',
          message: `Manual retry requested for GRN ${viewing.grn_number}`,
          error_details: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', selectedSync.id)
        .eq('status', 'failed')
        .select('id')
        .maybeSingle();

      if (error) throw error;
      if (!data) throw new Error('This Sage posting is no longer failed and cannot be retried. Refresh the GRN status.');

      notifiedSyncRef.current[viewing.id] = '';
      setShowRetrySageDialog(false);
      await fetchSageSyncStatuses(grns, false);
      toast.success(`${viewing.grn_number} requeued for Sage posting`);
    } catch (error: any) {
      console.error('Failed to retry Sage GRV posting:', error);
      toast.error(`Could not requeue ${viewing.grn_number}: ${error.message}`);
    } finally {
      setRetryingSagePost(false);
    }
  };

  const getSageBadge = (grnId: string) => {
    const sync = syncByGrnId[grnId];

    if (!sync) {
      return <Badge variant="outline" className="bg-white text-slate-500 border-slate-200 font-semibold">Not queued</Badge>;
    }

    if (sync.status === 'success') {
      const grvNumber = getSageGrvNumber(sync);
      const purchaseOrderNumber = getSagePurchaseOrderNumber(sync);
      const documentLabel = [purchaseOrderNumber, grvNumber].filter(Boolean).join(' / ');
      return (
        <Badge className="max-w-full bg-emerald-50 text-emerald-700 hover:bg-emerald-50 border border-emerald-200 font-semibold" title={documentLabel || undefined}>
          <CheckCircle className="h-3 w-3 mr-1" />
          <span className="truncate">{documentLabel ? `Posted ${documentLabel}` : 'Posted to Sage'}</span>
        </Badge>
      );
    }

    if (sync.status === 'failed') {
      return (
        <Badge className="bg-rose-50 text-rose-700 hover:bg-rose-50 border border-rose-200 font-semibold" title={getSageErrorMessage(sync)}>
          <AlertCircle className="h-3 w-3 mr-1" />
          Failed
        </Badge>
      );
    }

    if (sync.status === 'pending' || sync.status === 'processing') {
      const isProcessing = sync.status === 'processing';
      return (
        <Badge className={isProcessing ? 'bg-blue-50 text-blue-700 hover:bg-blue-50 border border-blue-200 font-semibold max-w-full' : 'bg-amber-50 text-amber-700 hover:bg-amber-50 border border-amber-200 font-semibold'} title={sync.message || undefined}>
          {isProcessing ? <Loader2 className="h-3 w-3 mr-1 animate-spin shrink-0" /> : <span className="w-1.5 h-1.5 mr-1 rounded-full bg-amber-500 shrink-0" />}
          <span className="truncate">{isProcessing ? (sync.message || 'Processing Sage GRV') : 'Queued'}</span>
        </Badge>
      );
    }

    return <Badge variant="outline" className="font-semibold capitalize">{sync.status}</Badge>;
  };

  const supplierLabel = (supplier?: Supplier | null) => {
    if (!supplier) return '';
    const code = supplier.sage_code || supplier.code;
    return code ? `${code} - ${supplier.name}` : supplier.name;
  };

  const supplierOptions = useMemo<SearchableOption[]>(() => {
    const list: SearchableOption[] = [
      {
        value: 'other',
        code: 'OTHER',
        label: 'Other - supplier not in system',
        group: 'Unregistered',
        sublabel: 'Enter a manual supplier name for this receipt',
      },
    ];
    for (const s of suppliers) {
      const code = s.sage_code || s.code || '';
      list.push({
        value: s.id,
        code: code || undefined,
        label: s.name,
        group: 'Sage Suppliers',
        keywords: `${code} ${s.name}`,
      });
    }
    return list;
  }, [suppliers]);

  const grnSupplierLabel = (grn: any) =>
    supplierLabel(grn?.suppliers) || grn?.unregistered_supplier_name || 'N/A';

  const grnWeighbridgeLabel = (grn: any) => {
    const linkedTicket = Array.isArray(grn?.weigh_bridge_tickets)
      ? grn.weigh_bridge_tickets[0]
      : grn?.weigh_bridge_tickets;
    return grn?.wb_transaction_no || grn?.weigh_bridge_ticket_no || linkedTicket?.ticket_no || '';
  };

  const getGrnQueuePriority = (grn: any) => {
    const sync = syncByGrnId[grn.id];

    // Keep work requiring attention above completed receipts. An approved GRN
    // remains visible near the top while Sage is queued, processing, or failed.
    if (grn.status === 'pending_costing') return 0;
    if (grn.status === 'pending_finance' || grn.status === 'pending') return 1;
    if (grn.status === 'approved' && sync?.status !== 'success') return 2;
    if (grn.status === 'rejected') return 3;
    return 4;
  };

  const filteredGRNs = grns.filter(grn => {
    const matchesSearch = grn.grn_number.toLowerCase().includes(search.toLowerCase()) ||
      grn.suppliers?.name.toLowerCase().includes(search.toLowerCase()) ||
      grn.suppliers?.code?.toLowerCase().includes(search.toLowerCase()) ||
      grn.suppliers?.sage_code?.toLowerCase().includes(search.toLowerCase());
    const matchesStatus = statusFilter === 'all' || grn.status === statusFilter;
    return matchesSearch && matchesStatus;
  }).sort((a, b) => {
    const priorityDifference = getGrnQueuePriority(a) - getGrnQueuePriority(b);
    if (priorityDifference !== 0) return priorityDifference;
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });

  const stats = {
    total: grns.length,
    pending: grns.filter(g => g.status === 'pending' || g.status === 'pending_finance').length,
    approved: grns.filter(g => g.status === 'approved').length,
    thisMonth: grns.filter(g => {
      const grnDate = new Date(g.created_at);
      const now = new Date();
      return grnDate.getMonth() === now.getMonth() && grnDate.getFullYear() === now.getFullYear();
    }).length,
  };

  const statusCounts = {
    all: grns.length,
    pending_costing: grns.filter(g => g.status === 'pending_costing').length,
    pending_finance: grns.filter(g => g.status === 'pending_finance').length,
    approved: grns.filter(g => g.status === 'approved').length,
    rejected: grns.filter(g => g.status === 'rejected').length,
  };

  const sageActivity = Object.values(syncByGrnId).reduce(
    (totals, sync) => {
      if (sync.status === 'pending') totals.queued += 1;
      if (sync.status === 'processing') totals.processing += 1;
      if (sync.status === 'success') totals.posted += 1;
      if (sync.status === 'failed') totals.failed += 1;
      return totals;
    },
    { queued: 0, processing: 0, posted: 0, failed: 0 },
  );

  const rtsSummary = Object.values(rtsByGrnId).reduce(
    (totals, rts) => {
      if (['pending_finance', 'approved', 'processing'].includes(rts.status)) totals.inProgress += 1;
      if (rts.status === 'posted') totals.completed += 1;
      if (rts.status === 'failed') totals.failed += 1;
      return totals;
    },
    { inProgress: 0, completed: 0, failed: 0 },
  );

  const totalOrderedQty = items.reduce((sum, item) => sum + (Number(item.ordered_qty) || 0), 0);
  const totalReceivedQty = items.reduce((sum, item) => sum + (Number(item.received_qty) || 0), 0);
  const receiptUnits = Array.from(new Set(items.map((item) => materialUnitLabel(materials.find((material) => material.id === item.raw_material_id)))));
  const receiptUnitLabel = receiptUnits.length === 1 ? receiptUnits[0] : 'mixed units';
  const totalReceivedValue = items.reduce(
    (sum, item) => sum + (Number(item.received_qty) || 0) * (Number(item.unit_cost) || 0),
    0
  );
  const wbNettMassValue = Number(wbForm.nett_mass || 0);
  const wbVariancePct = wbNettMassValue > 0 ? Math.abs((totalReceivedQty - wbNettMassValue) / wbNettMassValue) * 100 : 0;
  const selectedSync = viewing ? syncByGrnId[viewing.id] : undefined;
  const selectedGrvNumber = getSageGrvNumber(selectedSync);
  const viewedGrossTotal = viewItems.reduce((sum, item) => sum + Number(item.received_qty || 0) * Number(item.unit_cost || 0), 0);
  const viewedVatMode = (viewing as any)?.vat_mode || 'pending_finance';
  const viewedVatTreatment = (viewing as any)?.vat_treatment || null;
  const viewedVatRate = Number((viewing as any)?.vat_rate || 0);
  const viewedIsInclusive = viewedVatMode === 'inclusive';
  const viewedIsZeroTax = viewedVatTreatment === 'zero_rated' || viewedVatTreatment === 'exempt' || viewedVatMode === 'no_vat';
  const viewedNetTotal = viewedIsInclusive && viewedVatRate > 0
    ? viewedGrossTotal / (1 + viewedVatRate / 100)
    : viewedGrossTotal;
  const viewedVatAmount = viewedIsZeroTax
    ? 0
    : viewedIsInclusive
      ? viewedGrossTotal - viewedNetTotal
      : viewedGrossTotal * (viewedVatRate / 100);
  const viewedInvoiceTotal = viewedIsInclusive ? viewedGrossTotal : viewedGrossTotal + viewedVatAmount;
  const viewedVatLabel = viewedVatTreatment === 'zero_rated'
    ? 'Zero Rated'
    : viewedVatTreatment === 'exempt' || viewedVatMode === 'no_vat'
      ? 'Exempt / No VAT'
      : viewedVatMode === 'inclusive'
        ? 'Tax Inclusive'
        : viewedVatMode === 'exclusive'
          ? 'Tax Exclusive'
          : 'Finance review pending';

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-gray-500 font-medium animate-pulse">Loading Goods Received Notes...</div>
      </div>
    );
  }

  return (
    <div className="space-y-5 p-2 sm:p-4 lg:p-6 max-w-[1620px] mx-auto">
      <StockTakeFrozenBanner />

      <StickyOperationsPanel>
        <section className="relative overflow-hidden rounded-3xl border border-teal-400/20 bg-gradient-to-br from-[#061423] via-[#0b2339] to-[#083b46] text-white shadow-xl shadow-slate-950/20">
          {/* Specular Top Sheen & Ambient Glows */}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal-300/60 to-transparent" />
          <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-emerald-400/15 blur-3xl" />
          <div className="pointer-events-none absolute -left-20 bottom-0 h-56 w-56 rounded-full bg-cyan-400/10 blur-3xl" />

          <div className="relative px-5 py-5 lg:px-7 lg:py-6 space-y-5">
            {/* Hero Title + CTA */}
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[10.5px] font-extrabold uppercase tracking-widest text-amber-200">
                    <Package className="h-3 w-3" /> Inbound Receiving
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[10.5px] font-bold text-emerald-200">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> Sage Connected
                  </span>
                </div>
                <h1 className="text-2xl sm:text-[26px] font-black tracking-tight text-white">
                  Goods Received Notes
                </h1>
                <p className="text-xs sm:text-[13px] text-slate-200/85">
                  Live receiving control for raw-material deliveries, weighbridge matching, VAT review, and Sage GRV posting.
                </p>
              </div>
              <Button
                onClick={() => setModalOpen(true)}
                size="lg"
                className="h-auto shrink-0 rounded-xl bg-gradient-to-r from-[#f39200] to-[#ea580c] px-5 py-2.5 text-xs sm:text-sm font-extrabold text-white shadow-lg shadow-amber-950/35 transition hover:from-[#fb923c] hover:to-[#f39200]"
              >
                <Plus className="mr-1.5 h-4 w-4" />
                New GRN Delivery
              </Button>
            </div>

            {/* 6 Embedded Frosted-Glass Live Metric Cards */}
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5">
              <button
                type="button"
                onClick={() => setStatusFilter('all')}
                className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 text-left backdrop-blur-md transition hover:bg-white/[0.13]"
              >
                <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/80">Register</p>
                <p className="mt-1 font-mono text-2xl font-black text-white">{stats.total}</p>
                <p className="mt-0.5 text-[11px] text-slate-300/80">Received notes</p>
              </button>

              <button
                type="button"
                onClick={() => setStatusFilter('pending_finance')}
                className="rounded-2xl border border-amber-400/25 bg-amber-500/[0.10] p-3.5 text-left backdrop-blur-md transition hover:bg-amber-500/[0.18]"
              >
                <p className="text-[10px] font-bold uppercase tracking-wider text-amber-200/90">Awaiting Finance</p>
                <p className="mt-1 font-mono text-2xl font-black text-amber-300">{stats.pending}</p>
                <p className="mt-0.5 text-[11px] text-amber-100/80">Ready for VAT review</p>
              </button>

              <button
                type="button"
                onClick={() => setStatusFilter('approved')}
                className="rounded-2xl border border-emerald-400/25 bg-emerald-500/[0.09] p-3.5 text-left backdrop-blur-md transition hover:bg-emerald-500/[0.16]"
              >
                <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-200/90">Sage Posted</p>
                <p className="mt-1 font-mono text-2xl font-black text-emerald-300">{stats.approved}</p>
                <p className="mt-0.5 text-[11px] text-emerald-100/80">GRVs confirmed</p>
              </button>

              <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
                <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/80">This Month</p>
                <p className="mt-1 font-mono text-2xl font-black text-cyan-300">{stats.thisMonth}</p>
                <p className="mt-0.5 text-[11px] text-slate-300/80">Current receipts</p>
              </div>

              <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
                <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/80">RTS Summary</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-bold">
                  <span className="inline-flex items-center gap-1 text-amber-300">
                    <Loader2 className={`h-3 w-3 ${rtsSummary.inProgress > 0 ? 'animate-spin' : ''}`} />
                    {rtsSummary.inProgress} active
                  </span>
                  <span className="inline-flex items-center gap-1 text-rose-300">
                    <RotateCcw className="h-3 w-3" />
                    {rtsSummary.completed} done
                  </span>
                  {rtsSummary.failed > 0 && (
                    <span className="inline-flex items-center gap-1 text-rose-300">
                      <AlertCircle className="h-3 w-3" />
                      {rtsSummary.failed} failed
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[10.5px] text-slate-300/75">Supplier returns</p>
              </div>

              <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
                <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/80">Live Sage Queue</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-bold">
                  <span className="inline-flex items-center gap-1 text-amber-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                    Q: {sageActivity.queued}
                  </span>
                  <span className="inline-flex items-center gap-1 text-cyan-300">
                    <Loader2 className={`h-3 w-3 ${sageActivity.processing > 0 ? 'animate-spin' : ''}`} />
                    {sageActivity.processing}
                  </span>
                  <span className="inline-flex items-center gap-1 text-emerald-300">
                    <CheckCircle className="h-3 w-3" />
                    {sageActivity.posted}
                  </span>
                  {sageActivity.failed > 0 && (
                    <span className="inline-flex items-center gap-1 text-rose-300">
                      <AlertCircle className="h-3 w-3" />
                      {sageActivity.failed}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[10.5px] text-slate-300/75">Current bridge queue</p>
              </div>
            </div>

            {/* Integrated Frosted-Glass Status Filter Dock */}
            <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-white/12 bg-slate-950/35 p-1.5 backdrop-blur-md">
              {(['all', 'pending_costing', 'pending_finance', 'approved', 'rejected'] as const).map((st) => {
                const labels = {
                  all: 'All GRNs',
                  pending_costing: 'Costing',
                  pending_finance: 'Finance Review',
                  approved: 'Approved & Posted',
                  rejected: 'Rejected',
                };
                const active = statusFilter === st;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`inline-flex shrink-0 items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-extrabold transition-all ${
                      active
                        ? 'bg-white text-[#061423] shadow-md'
                        : 'text-slate-200/90 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <span>{labels[st]}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] font-bold ${
                        active ? 'bg-teal-100 text-teal-900' : 'bg-white/15 text-white'
                      }`}
                    >
                      {statusCounts[st]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      </StickyOperationsPanel>

      {/* Modernized Delivery Register Card (Search integrated cleanly into Header) */}
      <Card className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
        <CardHeader className="border-b border-slate-200/80 bg-white px-5 py-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <CardTitle className="text-base sm:text-lg font-extrabold tracking-tight text-slate-900">
                  Delivery Register
                </CardTitle>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10.5px] font-bold text-emerald-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  {filteredGRNs.length} of {grns.length}
                </span>
              </div>
              <CardDescription className="mt-0.5 text-xs text-slate-500">
                Click any delivery row to inspect items, complete VAT review, or track Sage posting.
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-80">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <Input
                  placeholder="Search GRN #, HFGRV #, supplier, WB ticket..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="h-9 rounded-xl border-slate-200 bg-slate-50 pl-9 pr-3 text-xs font-medium focus:border-teal-600 focus:bg-white"
                />
              </div>
              {(search || statusFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => { setSearch(''); setStatusFilter('all'); }}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-teal-700 transition hover:bg-teal-50"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {/* Desktop Table View — Clean, modern, zero repetitive subtitle noise */}
          <div className="hidden md:block overflow-x-auto">
            <Table className="table-fixed w-full">
              <TableHeader>
                <TableRow className="border-b border-slate-200 bg-slate-50/90 hover:bg-slate-50/90">
                  <TableHead className="w-[14%] px-3 py-3 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">GRN #</TableHead>
                  <TableHead className="w-[11%] px-2.5 py-3 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Manual GRV</TableHead>
                  <TableHead className="w-[21%] px-2.5 py-3 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Supplier</TableHead>
                  <TableHead className="w-[8%] px-2 py-3 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">WB Ticket</TableHead>
                  <TableHead className="w-[10%] px-2 py-3 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Received</TableHead>
                  <TableHead className="w-[9%] px-2 py-3 text-right text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Tonnage</TableHead>
                  <TableHead className="w-[11%] px-2 py-3 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">GRN Status</TableHead>
                  <TableHead className="w-[11%] px-2 py-3 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Sage Posting</TableHead>
                  <TableHead className="w-[5%] px-3 py-3 text-right text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Open</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="divide-y divide-slate-100">
                {filteredGRNs.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center text-slate-400 py-14 text-xs">
                      No Goods Received Notes found matching criteria
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredGRNs.map((grn) => {
                    const kg = tonnageByGrnId[grn.id] || 0;
                    const wbNo = grnWeighbridgeLabel(grn);
                    const manualGrv = (grn as any).manual_grv_number || '';
                    return (
                      <TableRow
                        key={grn.id}
                        onClick={() => handleViewGRN(grn)}
                        className={`group cursor-pointer transition-colors hover:bg-teal-50/40 ${
                          grn.status === 'approved'
                            ? 'border-l-[3px] border-l-emerald-400'
                            : grn.status === 'rejected'
                              ? 'border-l-[3px] border-l-rose-400'
                              : 'border-l-[3px] border-l-amber-400'
                        }`}
                      >
                        <TableCell className="px-3 py-3 align-middle">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {wbNo && (
                              <span title="Weighbridge ticket linked" className="shrink-0 flex h-5 w-5 items-center justify-center rounded-md bg-emerald-50 text-emerald-600">
                                <Scale className="w-3 h-3" />
                              </span>
                            )}
                            <span className="truncate font-mono text-xs font-extrabold text-[#061423] group-hover:text-teal-700">
                              {grn.grn_number}
                            </span>
                          </div>
                        </TableCell>

                        <TableCell className="px-2.5 py-3 align-middle" title={manualGrv || 'No manual GRV reference'}>
                          {manualGrv ? (
                            <span className="inline-block max-w-full truncate rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] font-bold text-slate-800">
                              {manualGrv}
                            </span>
                          ) : (
                            <span className="text-xs text-slate-300">—</span>
                          )}
                        </TableCell>

                        <TableCell className="px-2.5 py-3 align-middle" title={grnSupplierLabel(grn)}>
                          <p className="line-clamp-2 whitespace-normal break-words text-xs font-bold leading-snug text-slate-900">
                            {grnSupplierLabel(grn)}
                          </p>
                        </TableCell>

                        <TableCell className="px-2 py-3 align-middle">
                          {wbNo ? (
                            <span className="inline-block rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                              {wbNo}
                            </span>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </TableCell>

                        <TableCell className="px-2 py-3 align-middle text-xs font-semibold text-slate-600 whitespace-nowrap">
                          {format(new Date(grn.received_date), 'dd MMM yyyy')}
                        </TableCell>

                        <TableCell className="px-2 py-3 align-middle text-right font-mono">
                          <span className="block text-xs font-extrabold text-slate-900">
                            {kg.toLocaleString(undefined, { maximumFractionDigits: 0 })} <span className="font-normal text-slate-400">kg</span>
                          </span>
                          {kg >= 1000 && (
                            <span className="block text-[10px] font-semibold text-slate-400">
                              {(kg / 1000).toFixed(2)} MT
                            </span>
                          )}
                        </TableCell>

                        <TableCell className="px-2 py-3 align-middle">{getGrnWorkflowBadge(grn)}</TableCell>

                        <TableCell className="px-2 py-3 align-middle overflow-hidden">{getSageBadge(grn.id)}</TableCell>

                        <TableCell className="px-3 py-3 align-middle text-right">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleViewGRN(grn);
                            }}
                            className="h-8 w-8 rounded-lg border-slate-200 bg-white p-0 text-slate-600 transition group-hover:border-teal-600 group-hover:bg-teal-600 group-hover:text-white"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span className="sr-only">Inspect {grn.grn_number}</span>
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>

          {/* Mobile Card List View (Phones & Tablets) */}
          <div className="block md:hidden divide-y divide-slate-100">
            {filteredGRNs.length === 0 ? (
              <div className="p-8 text-center text-slate-400 text-sm">
                No Goods Received Notes found matching criteria
              </div>
            ) : (
              filteredGRNs.map((grn) => (
                <div key={grn.id} className="p-4 space-y-3 bg-white hover:bg-slate-50/50 transition-colors">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold bg-slate-900 text-white px-2 py-1 rounded">
                        {grn.grn_number}
                      </span>
                      {grnWeighbridgeLabel(grn) && (
                        <Badge variant="outline" className="text-[10px] text-teal-700 border-teal-300 bg-teal-50">
                          <Scale className="w-3 h-3 mr-1 text-teal-600 inline" /> {grnWeighbridgeLabel(grn)}
                        </Badge>
                      )}
                    </div>
                    {getGrnWorkflowBadge(grn)}
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-slate-50 border border-slate-100 px-3 py-2">
                    <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Sage</span>
                    {getSageBadge(grn.id)}
                  </div>

                  <div>
                    <h4 className="font-bold text-slate-900 text-base">{grnSupplierLabel(grn)}</h4>
                    <p className="text-xs font-mono font-semibold text-slate-600 mt-1">Manual GRV: {(grn as any).manual_grv_number || '—'}</p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Received: {format(new Date(grn.received_date), 'PPP')} · Tonnage: {(tonnageByGrnId[grn.id] || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })} kg
                    </p>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                    <span className="text-[11px] text-slate-400">
                      {format(new Date(grn.created_at), 'MMM d, HH:mm')}
                    </span>
                    <Button
                      variant="default"
                      size="sm"
                      onClick={() => handleViewGRN(grn)}
                      className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold px-4"
                    >
                      <Eye className="h-3.5 w-3.5 mr-1" />
                      View Details
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        </CardContent>
      </Card>

      {/* Create GRN Modal */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-[1440px] w-[calc(100vw-24px)] h-[94vh] max-h-[94vh] p-0 sm:!max-w-[1440px] flex flex-col overflow-hidden rounded-2xl border border-slate-200 shadow-2xl [&>button.absolute]:hidden">
          <DialogHeader className="shrink-0 bg-gradient-to-r from-[#061423] via-[#0b2339] to-[#083b46] text-white px-5 py-4 relative border-b-2 border-amber-400/80">
            <div className="flex items-center justify-between pr-10">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 bg-[#f97316]/15 border border-[#f97316]/35 rounded-lg flex items-center justify-center">
                  <Package className="w-5 h-5 text-orange-200" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <DialogTitle className="text-lg font-extrabold tracking-tight text-white">Create GRN Delivery</DialogTitle>
                    <span className="text-[10px] font-bold bg-slate-800 text-slate-300 border border-slate-700 px-2 py-0.5 rounded-full uppercase tracking-wider">Draft</span>
                  </div>
                  <DialogDescription className="text-slate-400 text-xs font-medium mt-0.5">
                    Capture supplier receipt, weighbridge evidence, raw material lines and Sage approval value.
                  </DialogDescription>
                </div>
              </div>
              <div className="hidden md:flex items-center gap-2 text-xs">
                <div className="flex items-center gap-1.5 bg-[#f97316]/10 border border-[#f97316]/25 px-3 py-1.5 rounded-lg text-orange-200 font-semibold">
                  <div className="w-2 h-2 rounded-full bg-[#f97316]" />
                  Finance review enabled
                </div>
              </div>
            </div>
            <button
              onClick={() => setModalOpen(false)}
              className="absolute top-4 right-4 w-8 h-8 rounded-full bg-white/10 hover:bg-white/25 border border-white/20 flex items-center justify-center transition-colors text-white"
              aria-label="Close"
            >
              <X className="w-4 h-4 text-white" />
            </button>
          </DialogHeader>

          {createdGrnRecovery && <div role="alert" className="shrink-0 space-y-2 border-b border-amber-300 bg-amber-50 px-5 py-3 text-sm text-amber-950"><p className="font-bold">{createdGrnRecovery.number} is already saved as a draft.</p><p>{createdGrnRecovery.message}</p><p>Complete the existing draft. Do not create this receipt again.</p><Button type="button" variant="outline" disabled={saving} onClick={() => void openCreatedGrnRecovery()}><Eye className="mr-2 h-4 w-4" />Open saved GRN</Button></div>}
          <div className="flex-1 overflow-y-auto bg-[#f3f6f9]" style={{ scrollbarWidth: 'thin' }}>
            <div className="border-b border-slate-200 bg-white px-4 py-2.5">
              <div className="mx-auto grid max-w-[1380px] grid-cols-2 gap-2 md:grid-cols-4">
                {[
                  ['01', 'Receipt details', Boolean(supplierId && receivedDate && manualGrvNumber.trim())],
                  ['02', 'Finance references', Boolean(supplierInvoiceNo || supplierDeliveryNoteNo || supplierOrderNo || externalReference)],
                  ['03', 'Weighbridge', Boolean(weighBridgeTicketId)],
                  ['04', 'Material lines', items.every((item) => Boolean(item.raw_material_id && Number(item.received_qty) > 0))],
                ].map(([step, label, complete]) => (
                  <div key={String(step)} className={`flex min-h-9 items-center gap-2 border px-3 py-1.5 ${complete ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200 bg-slate-50'}`}>
                    <span className={`font-mono text-[10px] font-bold ${complete ? 'text-emerald-700' : 'text-slate-400'}`}>{step}</span>
                    <span className={`truncate text-xs font-bold ${complete ? 'text-emerald-900' : 'text-slate-600'}`}>{label}</span>
                    {complete && <CheckCircle className="ml-auto h-3.5 w-3.5 shrink-0 text-emerald-600" />}
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] gap-4 p-4 [&_input]:h-10 [&_[role='combobox']]:h-10">
              <div className="space-y-4">

                {/* GRN Header Panel */}
                <div className="relative z-20 overflow-visible rounded-lg border border-slate-200 bg-white shadow-sm">
                  <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-4 py-3">
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 min-w-8 items-center justify-center rounded-md bg-[#09072c] px-2 text-[10px] font-black text-orange-300">
                        01
                      </div>
                      <div>
                        <p className="text-sm font-extrabold text-slate-900">Receipt Details</p>
                        <p className="text-[11px] text-slate-500">Supplier, receipt date and delivery notes</p>
                      </div>
                    </div>
                    <span className="text-[10px] font-bold bg-orange-50 text-orange-800 border border-orange-200 px-2.5 py-1 rounded-full uppercase tracking-wider">Required</span>
                  </div>
                  <div className="p-4">
                    <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(300px,1.2fr)_200px_minmax(240px,1fr)]">
                      <div className="space-y-1.5">
                        <Label htmlFor="supplier" className="text-xs font-bold text-slate-700 uppercase tracking-wide">Supplier *</Label>
                        <SearchableSelect
                          value={supplierId}
                          onChange={(nextId) => {
                            setSupplierId(nextId);
                            if (nextId !== 'other') {
                              setUnregisteredSupplierName('');
                            }
                          }}
                          options={supplierOptions}
                          title="Select Supplier"
                          placeholder="Search supplier name or Sage code..."
                          searchPlaceholder="Type supplier name or Sage code (e.g. GRAINCO, AAZ0001)..."
                          emptyMessage="No active supplier matches this search."
                          ariaLabel="Supplier"
                        />
                        {supplierId === 'other' && (
                          <Input
                            value={unregisteredSupplierName}
                            onChange={(e) => setUnregisteredSupplierName(e.target.value)}
                            placeholder="Enter supplier name"
                            className="mt-2 bg-white border-slate-300 font-medium focus:border-orange-500"
                          />
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="received_date" className="text-xs font-bold text-slate-700 uppercase tracking-wide">Received Date *</Label>
                        <Input
                          id="received_date"
                          type="date"
                          value={receivedDate}
                          onChange={(e) => setReceivedDate(e.target.value)}
                          className="bg-white border-slate-300 font-medium focus:border-orange-500"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="manual_grv_number" className="text-xs font-bold uppercase tracking-wide text-slate-700">Manual GRV Number *</Label>
                        <div className="flex overflow-hidden rounded-md border border-slate-300 bg-white focus-within:border-orange-500">
                          <span className="flex items-center border-r border-slate-200 bg-slate-50 px-3 font-mono font-bold text-slate-500">HFGRV</span>
                          <Input
                            id="manual_grv_number"
                            value={manualGrvDigits(manualGrvNumber)}
                            onChange={(e) => setManualGrvNumber(manualGrvReference(e.target.value))}
                            placeholder="e.g. 10346"
                            inputMode="numeric"
                            pattern="[0-9]+"
                            required
                            className="border-0 bg-white font-mono font-semibold placeholder:text-slate-300 focus-visible:ring-0"
                          />
                        </div>
                        <p className="text-[10px] text-slate-400">Enter the numeric GRV number only</p>
                      </div>
                    </div>
                  </div>
                </div>

              {/* Sage Reference Controls */}
              <div className="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
                <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-4 py-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 min-w-8 items-center justify-center rounded-md bg-[#09072c] px-2 text-[10px] font-black text-orange-300">
                      02
                    </div>
                    <div>
                      <p className="text-sm font-extrabold text-slate-900">Sage & Finance References</p>
                      <p className="text-[11px] text-slate-500 font-medium">Document references for matching and audit traceability</p>
                    </div>
                  </div>
                  <span className="hidden text-[10px] font-bold uppercase tracking-wider text-slate-400 sm:inline">Optional at capture</span>
                </div>
                <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2 xl:grid-cols-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-600">Supplier Invoice No</Label>
                    <Input
                      value={supplierInvoiceNo}
                      onChange={(e) => setSupplierInvoiceNo(e.target.value)}
                      placeholder="e.g. INV27539"
                      className="bg-white border-slate-300 font-mono focus:border-orange-500 focus:ring-orange-500/20"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-600">Supplier Delivery Note No</Label>
                    <Input
                      value={supplierDeliveryNoteNo}
                      onChange={(e) => setSupplierDeliveryNoteNo(e.target.value)}
                      placeholder="e.g. DN-4567"
                      className="bg-white border-slate-300 font-mono focus:border-orange-500 focus:ring-orange-500/20"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-600">Supplier Order / PO No</Label>
                    <Input
                      value={supplierOrderNo}
                      onChange={(e) => setSupplierOrderNo(e.target.value)}
                      placeholder="e.g. PO61092"
                      className="bg-white border-slate-300 font-mono focus:border-orange-500 focus:ring-orange-500/20"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-600">External / Weighbridge Ref</Label>
                    <Input
                      value={externalReference}
                      onChange={(e) => setExternalReference(e.target.value)}
                      placeholder="Defaults to WB ticket if left blank"
                      className="bg-white border-slate-300 font-mono focus:border-orange-500 focus:ring-orange-500/20"
                    />
                  </div>
                </div>
              </div>

              {/* Weigh Bridge Ticket Section */}
              <div className="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
                <button
                  type="button"
                  onClick={() => setWbExpanded(!wbExpanded)}
                  className="w-full flex items-center justify-between px-4 py-3 border-b border-slate-200 text-left hover:bg-slate-50"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 bg-orange-50 rounded-lg flex items-center justify-center text-orange-700 border border-orange-100">
                      <Scale className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-sm font-extrabold text-slate-900">Weighbridge Evidence</p>
                      <p className="text-[11px] text-slate-500 font-medium">Link a matching PlantControl weighbridge ticket</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {weighBridgeTicketId && <span className="text-[10px] font-bold bg-orange-50 text-orange-700 border border-orange-200 px-2 py-1 rounded-full uppercase tracking-wider">Linked</span>}
                    {wbExpanded ? <ChevronUp className="w-4 h-4 text-slate-500" /> : <ChevronDown className="w-4 h-4 text-slate-500" />}
                  </div>
                </button>

                {wbExpanded && (
                  <div className="p-5 space-y-5">
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2">
                        <Label className="text-xs font-bold text-slate-600 uppercase tracking-wide">Link Existing Ticket</Label>
                        <p className="text-xs text-slate-500">This screen cannot create or edit weighbridge tickets. Select a matching open ticket captured in PlantControl.</p>
                      <div className="flex flex-col md:flex-row md:items-center gap-2">
                        <Select
                          value={weighBridgeTicketId}
                          onValueChange={(val) => {
                            setWeighBridgeTicketId(val);
                            const ticket = wbTickets.find((t: any) => t.id === val);
                            if (ticket) {
                              setTransportAmount('');
                              setTransportCurrency(ticket.inbound_currency_code || 'USD');
                              setTransportInvoice('');
                              setTransportWaybill('');
                              setTransportNotes('');
                              const matchedMaterial = materials.find((m) => m.code === ticket.product_code || (m as any).sage_code === ticket.product_code);
                              if (ticket.supplier_id) {
                                setSupplierId(ticket.supplier_id || 'other');
                                setUnregisteredSupplierName(ticket.supplier_id ? '' : (ticket.unregistered_supplier_name || ''));
                              }
                              if (ticket.ticket_no && !externalReference) {
                                setExternalReference(ticket.ticket_no);
                              }
                              if (matchedMaterial) {
                                setItems((prev) => {
                                  const next = prev.length > 0 ? [...prev] : [{ ...emptyItem }];
                                  next[0] = {
                                    ...next[0],
                                    raw_material_id: matchedMaterial.id,
                                    received_qty: !next[0].received_qty ? grnLineFromWeighbridge(ticket, materials.filter((candidate) => isGrnInput(candidate, finishedCodes))).receivedQty : next[0].received_qty,
                                    ordered_qty: !next[0].ordered_qty ? grnLineFromWeighbridge(ticket, materials.filter((candidate) => isGrnInput(candidate, finishedCodes))).receivedQty : next[0].ordered_qty,
                                  };
                                  return next;
                                });
                              }
                              setWbForm({
                                transaction_no: ticket.ticket_no || '',
                                vehicle_reg: ticket.vehicle_reg || '',
                                haulier_code: ticket.haulier_code || 'HYPER',
                                product_code: ticket.product_code || '',
                                comment: ticket.comment || '',
                                trailer_number: ticket.trailer_number || '',
                                driver_name: ticket.driver_name || '',
                                driver_id: ticket.driver_id || '',
                                time_in: ticket.time_in ? ticket.time_in.slice(0, 16) : '',
                                first_mass: ticket.first_mass != null ? String(ticket.first_mass) : '',
                                time_out: ticket.time_out ? ticket.time_out.slice(0, 16) : '',
                                second_mass: ticket.second_mass != null ? String(ticket.second_mass) : '',
                                nett_mass: ticket.nett_mass != null ? String(ticket.nett_mass) : '',
                                packaging_unit_count: ticket.packaging_unit_count != null ? String(ticket.packaging_unit_count) : '',
                                driver_signed: ticket.driver_signed || false,
                              });
                            }
                          }}
                        >
                          <SelectTrigger className="md:flex-1 bg-white border-slate-300">
                            <SelectValue placeholder="Select an existing ticket..." />
                          </SelectTrigger>
                          <SelectContent>
                            {wbTickets.map((t: any) => (
                              <SelectItem key={t.id} value={t.id}>
                                {t.ticket_no} | {t.product_name || t.product_code || 'No product'} | {t.suppliers?.name || 'No supplier'} | {t.vehicle_reg || 'No reg'} | {t.nett_mass != null ? `${Number(t.nett_mass).toLocaleString()} kg` : 'No mass'}{t.packaging_unit_count != null ? ` | ${Number(t.packaging_unit_count).toLocaleString()} units` : ''}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {weighBridgeTicketId && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setWeighBridgeTicketId('');
                              setTransportAmount('');
                              setTransportCurrency('USD');
                              setTransportInvoice('');
                              setTransportWaybill('');
                              setTransportNotes('');
                              setWbForm({
                                transaction_no: '', vehicle_reg: '', haulier_code: 'HYPER', product_code: '',
                                comment: '', trailer_number: '', driver_name: '', driver_id: '',
                                time_in: '', first_mass: '', time_out: '', second_mass: '', nett_mass: '', packaging_unit_count: '', driver_signed: false,
                              });
                            }}
                            className="text-slate-600 hover:text-red-600 shrink-0"
                          >
                            Clear
                          </Button>
                        )}
                      </div>
                      {wbTickets.length === 0 && (
                        <p className="text-xs text-slate-500">No open WB tickets. Go to <strong>Weigh Bridge</strong> to create one first.</p>
                      )}
                    </div>

                    {canViewInboundTransportDetails && (() => {
                      const ticket = wbTickets.find((candidate: any) => candidate.id === weighBridgeTicketId);
                      if (!ticket) return null;
                      const companyHired = ticket.inbound_transport_mode === 'company_hired';
                      const transporter = Array.isArray(ticket.inbound_transporters)
                        ? ticket.inbound_transporters[0]
                        : ticket.inbound_transporters;
                      const expectedCost = Number(transportAmount || 0);

                      return (
                        <div className={`border p-4 ${companyHired ? 'border-amber-200 bg-amber-50' : 'border-slate-200 bg-slate-50'}`}>
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="flex gap-3">
                              <div className={`flex h-9 w-9 shrink-0 items-center justify-center ${companyHired ? 'bg-amber-100 text-amber-800' : 'bg-slate-200 text-slate-600'}`}>
                                <Truck className="h-4 w-4" />
                              </div>
                              <div>
                                <p className="text-sm font-bold text-slate-900">Inbound transport accountability</p>
                                <p className="mt-0.5 text-xs text-slate-600">
                                  {companyHired
                                    ? 'Weighbridge selected the transporter. Raw Materials now records the expected freight cost for reconciliation against Sage.'
                                    : 'Supplier-provided transport recorded on the signed weighbridge ticket.'}
                                </p>
                              </div>
                            </div>
                            <span className={`border px-2 py-1 text-xs font-bold ${companyHired ? 'border-amber-300 bg-amber-100 text-amber-900' : 'border-slate-300 bg-white text-slate-700'}`}>
                              {companyHired ? 'Company-hired' : 'Supplier-provided'}
                            </span>
                          </div>

                          {companyHired && (['admin', 'raw_material_manager', 'rm_manager'].includes(profile?.role || '') || hasInventoryOverride) && <details className="mt-3 border-t border-orange-200 pt-3">
                            <summary className="cursor-pointer text-sm font-semibold text-orange-800">Edit transporter</summary>
                            <div className="mt-3"><TransporterPicker value={ticket.inbound_transporter_id || ''} onSelect={async (selected) => {
                              const { error } = await supabase.rpc('set_ticket_transporter_before_grn', { p_ticket_id: ticket.id, p_transporter_id: selected.id });
                              if (error) throw error;
                              setWbTickets(current => current.map(row => row.id === ticket.id ? { ...row, inbound_transporter_id: selected.id, haulier_code: selected.transporter_code, inbound_transporters: selected } : row));
                            }} /></div>
                          </details>}
                          {companyHired ? <>
                            <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                              <div><p className="text-xs font-semibold text-slate-500">Transporter</p><p className="mt-1 font-semibold text-slate-900">{transporter?.name || ticket.haulier_code || 'Not recorded'}</p></div>
                              <div><p className="text-xs font-semibold text-slate-500">Signed nett mass</p><p className="mt-1 font-mono font-semibold text-slate-900">{Number(ticket.nett_mass || 0).toLocaleString()} kg</p></div>
                              <div><p className="text-xs font-semibold text-slate-500">Expected freight</p><p className="mt-1 font-mono font-semibold text-amber-900">{transportCurrency} {expectedCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p></div>
                            </div>
                            {canCaptureTransportCost ? <div className="mt-4 grid gap-3 border-t border-amber-200 pt-4 sm:grid-cols-2 lg:grid-cols-4">
                              <div><Label className="text-xs font-semibold text-slate-600">Total transport amount *</Label><Input type="number" min="0" step="0.01" value={transportAmount} onChange={(event) => setTransportAmount(event.target.value)} placeholder="0.00" className="mt-1 bg-white" /></div>
                              <div><Label className="text-xs font-semibold text-slate-600">Currency</Label><Select value={transportCurrency} onValueChange={setTransportCurrency}><SelectTrigger className="mt-1 bg-white"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="USD">USD</SelectItem><SelectItem value="ZIG">ZIG</SelectItem><SelectItem value="ZAR">ZAR</SelectItem></SelectContent></Select></div>
                              <div><Label className="text-xs font-semibold text-slate-600">Invoice number</Label><Input value={transportInvoice} onChange={(event) => setTransportInvoice(event.target.value)} placeholder="Optional" className="mt-1 bg-white" /></div>
                              <div><Label className="text-xs font-semibold text-slate-600">Waybill reference</Label><Input value={transportWaybill} onChange={(event) => setTransportWaybill(event.target.value)} placeholder="Optional" className="mt-1 bg-white" /></div>
                              <div className="sm:col-span-2 lg:col-span-4"><Label className="text-xs font-semibold text-slate-600">Transport notes</Label><Input value={transportNotes} onChange={(event) => setTransportNotes(event.target.value)} placeholder="Route, agreed terms, or supporting detail" className="mt-1 bg-white" /><p className="mt-2 text-[11px] text-amber-800">Saving this GRN creates the expected transport cost. PlantControl later matches Sage charges and payments to show unpaid, part-paid, or paid.</p></div>
                            </div> : <p className="mt-3 text-xs text-amber-800">Only the Raw Materials Manager or Admin records transport cost details. Finance cannot access this information.</p>}
                          </> : (
                            <p className="mt-3 text-xs font-medium text-slate-700">No company freight claim can be created for this GRN. PlantControl will retain this delivery as supplier-provided transport for audit purposes.</p>
                          )}
                        </div>
                      );
                    })()}


                    <fieldset disabled className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                      {/* Vehicle & Driver */}
                      <div className="rounded-lg border border-slate-200 bg-slate-50 overflow-hidden">
                        <div className="bg-white border-b border-slate-200 px-4 py-3">
                          <p className="text-xs font-bold text-slate-700 uppercase tracking-wider">Vehicle & Driver</p>
                        </div>
                        <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">Ticket No</Label>
                            <Input value={wbForm.transaction_no} onChange={(e) => setWbForm({ ...wbForm, transaction_no: e.target.value })} placeholder="WB-001" className="bg-white" />
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">Vehicle Reg</Label>
                            <Input value={wbForm.vehicle_reg} onChange={(e) => setWbForm({ ...wbForm, vehicle_reg: e.target.value })} placeholder="ABC-1234" className="bg-white" />
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">Haulier</Label>
                            <Input value={wbForm.haulier_code} onChange={(e) => setWbForm({ ...wbForm, haulier_code: e.target.value })} className="bg-white" />
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">Trailer No</Label>
                            <Input value={wbForm.trailer_number} onChange={(e) => setWbForm({ ...wbForm, trailer_number: e.target.value })} className="bg-white" />
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">Driver Name</Label>
                            <Input value={wbForm.driver_name} onChange={(e) => setWbForm({ ...wbForm, driver_name: e.target.value })} className="bg-white" />
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">Driver ID</Label>
                            <Input value={wbForm.driver_id} onChange={(e) => setWbForm({ ...wbForm, driver_id: e.target.value })} className="bg-white" />
                          </div>
                        </div>
                      </div>

                      {/* Weighing Data */}
                      <div className="rounded-lg border border-slate-200 bg-slate-50 overflow-hidden">
                        <div className="bg-white border-b border-slate-200 px-4 py-3">
                          <p className="text-xs font-bold text-slate-700 uppercase tracking-wider">Weighing Data</p>
                        </div>
                        <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">Product Code</Label>
                            <Input value={wbForm.product_code} onChange={(e) => setWbForm({ ...wbForm, product_code: e.target.value })} className="bg-white" />
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">Comment</Label>
                            <Input value={wbForm.comment} onChange={(e) => setWbForm({ ...wbForm, comment: e.target.value })} placeholder="Optional..." className="bg-white" />
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">Time In</Label>
                            <Input type="datetime-local" value={wbForm.time_in} onChange={(e) => setWbForm({ ...wbForm, time_in: e.target.value })} className="bg-white" />
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">Time Out</Label>
                            <Input type="datetime-local" value={wbForm.time_out} onChange={(e) => setWbForm({ ...wbForm, time_out: e.target.value })} className="bg-white" />
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">First Mass (kg)</Label>
                            <Input type="number" value={wbForm.first_mass} onChange={(e) => setWbForm({ ...wbForm, first_mass: e.target.value })} className="bg-white" />
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">Second Mass (kg)</Label>
                            <Input type="number" value={wbForm.second_mass} onChange={(e) => setWbForm({ ...wbForm, second_mass: e.target.value })} className="bg-white" />
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs font-semibold text-slate-500">Nett Mass (kg)</Label>
                            <Input type="number" value={wbForm.nett_mass} onChange={(e) => setWbForm({ ...wbForm, nett_mass: e.target.value })} className="bg-white font-bold" />
                          </div>
                          <div className="flex items-end">
                            <div className="flex items-center gap-2 h-10 px-3 rounded-lg border border-slate-200 bg-white w-full cursor-pointer">
                              <input
                                type="checkbox"
                                id="wb_driver_signed"
                                checked={wbForm.driver_signed}
                                onChange={(e) => setWbForm({ ...wbForm, driver_signed: e.target.checked })}
                                className="w-4 h-4 rounded border-slate-300 text-orange-500 focus:ring-orange-500"
                              />
                              <Label htmlFor="wb_driver_signed" className="text-xs font-semibold cursor-pointer">Driver Signed</Label>
                            </div>
                          </div>
                        </div>
                      </div>
                    </fieldset>
                  </div>
                )}
              </div>

              {/* Line Items Section */}
              <div className="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
                <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-4 py-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 min-w-8 items-center justify-center rounded-md bg-[#09072c] px-2 text-[10px] font-black text-orange-300">
                      04
                    </div>
                    <div>
                      <p className="text-sm font-extrabold text-slate-900">Raw Material Lines</p>
                      <p className="text-[11px] text-slate-500">{items.length} receipt line{items.length !== 1 ? 's' : ''} captured</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={addItem}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#09072c] hover:bg-[#18143e] text-white text-xs font-bold rounded-lg transition-all"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Item
                  </button>
                </div>

                <div className="space-y-3 p-4">
                  {items.map((item, index) => (
                    <div key={index} className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
                      {/* Item header */}
                      <div className="flex items-center justify-between border-b border-slate-200 bg-[#09072c] px-3.5 py-2.5 text-white">
                        <div className="flex items-center gap-2">
                          <span className="flex h-6 w-6 items-center justify-center rounded bg-orange-500 text-[10px] font-black text-white">{index + 1}</span>
                          <span className="text-xs font-bold uppercase tracking-wide text-white">Material line {index + 1}</span>
                        </div>
                        <div className="flex items-center gap-3">
                          <div className="flex gap-2 text-xs">
                            <span className="rounded border border-white/15 bg-white/10 px-2 py-0.5 font-mono font-bold text-slate-200">{Number(item.received_qty || 0).toLocaleString()} {materialUnitLabel(materials.find((material) => material.id === item.raw_material_id))}</span>
                            <span className="rounded border border-orange-400/25 bg-orange-500/15 px-2 py-0.5 font-mono font-bold text-orange-200">${formatMoney((Number(item.received_qty) || 0) * (Number(item.unit_cost) || 0))}</span>
                          </div>
                          {items.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeItem(index)}
                              className="rounded border border-rose-300/30 px-2.5 py-1 text-xs font-bold text-rose-200 transition-colors hover:bg-rose-500/15 hover:text-white"
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Compact material entry row */}
                      <div className="grid grid-cols-2 gap-3 p-4 md:grid-cols-3 xl:grid-cols-7">
                        <div className="col-span-2 space-y-1.5 xl:col-span-2">
                          <Label className="text-xs font-bold uppercase tracking-wide text-slate-700">Raw Material *</Label>
                          <GRNMaterialPicker
                            materials={materials}
                            finishedCodes={finishedCodes}
                            value={item.raw_material_id}
                            disabled={!inputCatalogueReady}
                            onSelect={(value) => updateItem(index, 'raw_material_id', value)}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-xs font-semibold text-slate-500">Ordered Qty ({materialUnitLabel(materials.find((material) => material.id === item.raw_material_id))})</Label>
                          <Input
                            type="number"
                            value={item.ordered_qty}
                            onChange={(e) => updateItem(index, 'ordered_qty', parseLineItemNumber(e.target.value))}
                            step="0.01"
                            className="bg-white border-slate-200"
                            placeholder="0.00"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-xs font-bold text-orange-600">Received Qty * ({materialUnitLabel(materials.find((material) => material.id === item.raw_material_id))})</Label>
                          <Input
                            type="number"
                            value={item.received_qty}
                            onChange={(e) => updateItem(index, 'received_qty', parseLineItemNumber(e.target.value))}
                            step="0.01"
                            className="bg-white border-orange-300 focus:border-orange-500 font-extrabold text-slate-900"
                            placeholder="0.00"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-xs font-semibold text-slate-500">Unit Cost ($)</Label>
                          <Input
                            type="number"
                            value={item.unit_cost}
                            onChange={(e) => updateItem(index, 'unit_cost', parseLineItemNumber(e.target.value))}
                            step="0.0001"
                            className="bg-white border-slate-200 font-medium"
                            placeholder={canCompleteGrnCosting ? '0.0000' : 'Completed by Production'}
                            disabled={!canCompleteGrnCosting}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-xs font-semibold text-slate-500">Batch Number</Label>
                          <Input
                            value={item.batch_number}
                            onChange={(e) => updateItem(index, 'batch_number', e.target.value)}
                            className="bg-white border-slate-200 font-mono"
                            placeholder="e.g. BTH-001"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-xs font-semibold text-slate-500">Expiry Date</Label>
                          <Input
                            type="date"
                            value={item.expiry_date}
                            onChange={(e) => updateItem(index, 'expiry_date', e.target.value)}
                            className="bg-white border-slate-200"
                          />
                        </div>
                      </div>
                    </div>
                  ))}

                </div>
              </div>

              </div>

              {/* Receipt Overview Panel */}
              <aside className="lg:sticky lg:top-4 h-fit rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
                <div className="border-b border-slate-200 bg-[#09072c] px-4 py-3 text-white">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 bg-white/10 rounded-lg flex items-center justify-center border border-white/15 text-orange-300">
                      <Hash className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-sm font-extrabold text-white">Receipt Summary</p>
                      <p className="text-[11px] text-slate-400">Live quantity and value controls</p>
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 p-3">
                  <div className="border border-slate-200 bg-slate-50 px-3 py-2.5">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Total Ordered</p>
                    <p className="font-extrabold text-slate-900 text-lg mt-0.5 font-mono">{totalOrderedQty.toLocaleString()} <span className="text-[10px] font-medium text-slate-500">{receiptUnitLabel}</span></p>
                  </div>
                  <div className="border border-orange-200 bg-orange-50 px-3 py-2.5">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-orange-800">Total Received</p>
                    <p className="font-extrabold text-slate-900 text-lg mt-0.5 font-mono">{totalReceivedQty.toLocaleString()} <span className="text-[10px] font-medium text-orange-800">{receiptUnitLabel}</span></p>
                  </div>
                  <div className="border border-slate-200 bg-slate-50 px-3 py-2.5">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Weighbridge Nett</p>
                    <p className="font-extrabold text-slate-900 text-lg mt-0.5 font-mono">{wbNettMassValue ? wbNettMassValue.toLocaleString() : 0} <span className="text-[10px] font-medium text-slate-500">kg</span></p>
                  </div>
                  <div className="border border-orange-200 bg-orange-50 px-3 py-2.5">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-orange-800">Estimated Total Before VAT</p>
                    <p className="font-extrabold text-slate-900 text-lg mt-0.5 font-mono">${totalReceivedValue.toFixed(2)}</p>
                  </div>

                  <div className={`col-span-2 px-3 py-2.5 text-[11px] font-medium flex items-start gap-2 ${wbNettMassValue > 0 && wbVariancePct > 2 ? 'bg-amber-50 border border-amber-200 text-amber-700' : 'bg-emerald-50 border border-emerald-200 text-emerald-700'}`}>
                    <div className={`w-2 h-2 rounded-full mt-1 ${wbNettMassValue > 0 && wbVariancePct > 2 ? 'bg-amber-500' : 'bg-emerald-500'}`} />
                    <span>
                      {wbNettMassValue > 0
                        ? `Variance: ${wbVariancePct.toFixed(1)}% between GRN received quantity and weighbridge nett mass.`
                        : 'Variance check will appear once a weighbridge nett mass is captured.'}
                    </span>
                  </div>
                </div>
                <div className="border-t border-slate-200 bg-slate-50 px-4 py-3 space-y-2">
                  <div className="flex items-center justify-between gap-3 text-[11px]">
                    <span className="text-slate-500">Supplier</span>
                    <span className={`font-bold ${supplierId ? 'text-emerald-700' : 'text-amber-700'}`}>{supplierId ? 'Selected' : 'Required'}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3 text-[11px]">
                    <span className="text-slate-500">Material lines</span>
                    <span className={`font-bold ${items.every((item) => Boolean(item.raw_material_id && Number(item.received_qty) > 0)) ? 'text-emerald-700' : 'text-amber-700'}`}>
                      {items.every((item) => Boolean(item.raw_material_id && Number(item.received_qty) > 0)) ? 'Complete' : 'Incomplete'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3 text-[11px]">
                    <span className="text-slate-500">Weighbridge evidence</span>
                    <span className={`font-bold ${weighBridgeTicketId ? 'text-emerald-700' : 'text-slate-500'}`}>{weighBridgeTicketId ? 'Linked' : 'Optional'}</span>
                  </div>
                </div>
              </aside>
            </div>
          </div>

          {/* Footer */}
          <div className="shrink-0 flex items-center justify-between gap-3 border-t border-slate-200 bg-white px-5 py-3">
            <div className="hidden items-center gap-2 sm:flex">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              <p className="text-xs text-slate-500 font-medium">Approval posts this GRN to Sage 200 Evolution</p>
            </div>
            <div className="flex gap-3 ml-auto">
              <button
                onClick={() => setModalOpen(false)}
                disabled={saving}
                className="px-5 py-2.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg transition-all disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveGRN}
                disabled={saving || Boolean(createdGrnRecovery)}
                className="inline-flex items-center gap-2 px-6 py-2.5 text-xs font-bold text-white bg-[#f97316] hover:bg-[#ea580c] rounded-lg shadow-sm transition-all disabled:opacity-50"
              >
                {saving ? (
                  <><div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Creating...</>
                ) : (
                  <><Package className="w-4 h-4" /> Create GRN</>
                )}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showRetrySageDialog} onOpenChange={setShowRetrySageDialog}>
        <DialogContent className="max-w-md overflow-hidden p-0">
          <div className="border-b border-amber-200 bg-amber-50 px-6 py-5">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
                <AlertCircle className="h-5 w-5" />
              </div>
              <div>
                <DialogTitle className="text-base font-bold text-slate-900">Retry Sage GRV posting</DialogTitle>
                <DialogDescription className="mt-1 text-sm text-slate-600">
                  Requeue this approved GRN after reviewing the Sage error.
                </DialogDescription>
              </div>
            </div>
          </div>
          <div className="space-y-4 px-6 py-5">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">GRN</p>
              <p className="mt-1 font-mono text-sm font-bold text-slate-900">{viewing?.grn_number}</p>
            </div>
            <p className="text-sm leading-6 text-slate-700">
              The bridge checks Sage for this MES GRN reference before posting. If a GRV already exists, it returns that document instead of creating another one.
            </p>
            <div className="flex justify-end gap-3 pt-1">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowRetrySageDialog(false)}
                disabled={retryingSagePost}
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={retryFailedSagePosting}
                disabled={retryingSagePost}
                className="bg-rose-700 text-white hover:bg-rose-800"
              >
                {retryingSagePost ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1.5 h-4 w-4" />}
                {retryingSagePost ? 'Requeuing...' : 'Confirm Retry'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* View GRN Modal */}
      <Dialog open={viewModalOpen} onOpenChange={setViewModalOpen}>
        <DialogContent className="max-w-[1320px] w-[98vw] h-[94vh] max-h-[94vh] p-0 sm:!max-w-[1320px] flex flex-col [&>button.absolute]:hidden">
          {/* Header Banner */}
          <div className="bg-slate-900 text-white px-5 py-3 rounded-t-lg flex-shrink-0 relative">
            <div className="flex items-center justify-between pr-10">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-emerald-500 rounded-lg flex items-center justify-center shadow-lg">
                  <Package className="w-5 h-5 text-white" />
                </div>
                <div>
                  <h2 className="text-lg font-bold tracking-tight">{viewing?.grn_number}</h2>
                  <p className="text-slate-400 text-xs">
                    <Calendar className="w-3 h-3 inline mr-1" />
                    GRN transaction date: {viewing && format(new Date(viewing.received_date), 'PPP')}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                {viewing && getSageBadge(viewing.id)}
                {viewing && (
                  <Badge
                    variant={viewing.status === 'approved' ? 'default' : viewing.status === 'rejected' ? 'destructive' : 'secondary'}
                    className="text-sm px-3 py-1 capitalize"
                  >
                    {viewing.status}
                  </Badge>
                )}
                {viewRts && (() => {
                  const detail = RTS_STATUS_DETAILS[viewRts.status] || RTS_STATUS_DETAILS.processing;
                  const tone = detail.tone === 'emerald' ? 'bg-emerald-100 text-emerald-800' : detail.tone === 'rose' ? 'bg-rose-100 text-rose-800' : detail.tone === 'blue' ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-800';
                  return <Badge className={`text-xs px-3 py-1 ${tone}`}>RTS: {detail.label}</Badge>;
                })()}
                {viewing && ['admin', 'finance'].includes(profile?.role || '') && viewing.status === 'approved' && syncByGrnId[viewing.id]?.status === 'failed' && !getSageGrvNumber(syncByGrnId[viewing.id]) && (
                  <Button type="button" size="sm" onClick={openAdminSupplierCorrection} className="bg-amber-400 text-slate-950 hover:bg-amber-300">
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Correct failed GRN
                  </Button>
                )}
                {viewing && canManageReturns && viewing.status === 'approved' && selectedSync?.status === 'success' && !viewRts && (
                  <Button type="button" size="sm" onClick={() => setShowReturnToSupplierModal(true)} className="bg-rose-700 text-white hover:bg-rose-800" title="Create a Finance-controlled return to supplier">
                    <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Return to Supplier
                  </Button>
                )}
                {canManageReturns && viewRts && (
                  <Button
                    type="button"
                    size="sm"
                    disabled
                    className="border border-amber-300 bg-amber-50 text-amber-800 opacity-100"
                    title="This GRN already has an RTS request and cannot be processed twice"
                  >
                  <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> RTS status
                  </Button>
                )}
                {viewing && canManageGrnCorrections && ['pending', 'pending_costing', 'pending_finance'].includes(viewing.status) && (
                  <Button type="button" size="sm" onClick={() => void openGrnCorrection()} className="bg-orange-500 text-white hover:bg-orange-600">
                    Edit GRV
                  </Button>
                )}
              </div>
            </div>
            {/* Close Button */}
            <button
              onClick={() => setViewModalOpen(false)}
              className="absolute top-3 right-3 w-8 h-8 rounded-full bg-white/20 hover:bg-white/40 flex items-center justify-center transition-colors"
              aria-label="Close"
            >
              <X className="w-4 h-4 text-white" />
            </button>
          </div>

          {/* Approval Actions */}
          {viewing && canEditFinanceCosts && ['pending', 'pending_costing', 'pending_finance'].includes(viewing.status) && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-teal-100 bg-teal-50 px-5 py-3">
              <p className="text-sm font-semibold text-teal-900">Finance unit costs</p>
              {editingFinanceCosts ? <div className="flex gap-2">
                <Button type="button" variant="outline" disabled={savingFinanceCosts} onClick={() => { setViewItems(originalFinanceItems); setEditingFinanceCosts(false); }}>Cancel</Button>
                <Button type="button" disabled={savingFinanceCosts} onClick={saveFinanceUnitCosts} className="bg-teal-700 text-white hover:bg-teal-800">
                  {savingFinanceCosts && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save Unit Costs
                </Button>
              </div> : <Button type="button" onClick={() => { setOriginalFinanceItems(viewItems.map(item => ({ ...item }))); setEditingFinanceCosts(true); }} className="bg-teal-700 text-white hover:bg-teal-800">Edit Unit Costs</Button>}
            </div>
          )}

          {viewRts && (() => {
            const detail = RTS_STATUS_DETAILS[viewRts.status] || RTS_STATUS_DETAILS.processing;
            const theme = detail.tone === 'emerald' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : detail.tone === 'rose' ? 'border-rose-200 bg-rose-50 text-rose-900' : detail.tone === 'blue' ? 'border-blue-200 bg-blue-50 text-blue-900' : 'border-amber-200 bg-amber-50 text-amber-900';
            const marker = detail.tone === 'emerald' ? 'bg-emerald-600' : detail.tone === 'rose' ? 'bg-rose-600' : detail.tone === 'blue' ? 'bg-blue-600' : 'bg-amber-500';
            const stages = [
              { label: 'Requested', complete: Boolean(viewRts.created_at) },
              { label: 'Finance approved', complete: Boolean(viewRts.approved_at) },
              { label: 'Queued to Sage', complete: ['approved', 'processing', 'posted'].includes(viewRts.status) },
              { label: 'Sage posted', complete: viewRts.status === 'posted' },
            ];
            return (
              <div className={`mx-5 mt-2 rounded-lg border px-4 py-3 ${theme}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wide opacity-70">Return to Supplier status</p>
                    <p className="mt-0.5 text-sm font-bold">{detail.label}</p>
                    <p className="mt-1 text-xs opacity-80">{detail.description}</p>
                  </div>
                  <div className="text-right">
                    <p className="font-mono text-xs font-bold">{viewRts.rts_number}</p>
                    {viewRts.sage_rts_number && <p className="mt-1 text-xs font-bold">Sage RTS: {viewRts.sage_rts_number}</p>}
                    {viewRts.posted_at && <p className="mt-1 text-[10px] opacity-70">Posted {format(new Date(viewRts.posted_at), 'PP p')}</p>}
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {stages.map((stage) => (
                    <div key={stage.label} className="flex items-center gap-2 text-[10px] font-semibold">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${stage.complete ? marker : 'bg-slate-300'}`} />
                      <span>{stage.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
          {viewing && !editingFinanceCosts && viewing.status === 'pending_costing' && canCompleteGrnCosting && (
            <div className="flex flex-shrink-0 items-center justify-between gap-3 border-b border-orange-200 bg-orange-50 px-5 py-3">
              <div>
                <p className="text-sm font-bold text-orange-900">Production costing required</p>
                <p className="text-xs text-orange-800">Enter the unit cost for each line, then submit this GRN to Finance.</p>
              </div>
              <Button type="button" onClick={submitGrnCosting} disabled={submittingCosting} className="shrink-0 bg-orange-600 text-white hover:bg-orange-700">
                {submittingCosting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle className="mr-2 h-4 w-4" />}
                {submittingCosting ? 'Saving...' : profile?.role === 'finance' ? 'Save Unit Costs' : 'Save Costing & Send to Finance'}
              </Button>
            </div>
          )}
          {viewing && !editingFinanceCosts && (viewing.status === 'pending_finance' || viewing.status === 'pending') && (
            <div className="flex-shrink-0 px-5 py-2 bg-white border-b border-slate-200">
              <GRNApprovalButtons
                key={viewing.id}
                grnId={viewing.id}
                currentStatus={viewing.status}
                vatMode={(viewing as any).vat_mode}
                vatReviewedAt={(viewing as any).vat_reviewed_at}
                onApproved={() => { setViewModalOpen(false); fetchData(); }}
                onRejected={() => { setViewModalOpen(false); fetchData(); }}
                onTaxReviewed={(vatMode) => {
                  const zeroRated = vatMode === 'zero_rated';
                  const persistedVatMode = zeroRated ? 'no_vat' : vatMode;
                  setViewing((current) => current ? {
                    ...current,
                    vat_mode: persistedVatMode,
                    vat_treatment: persistedVatMode === 'no_vat' ? (zeroRated ? 'zero_rated' : 'exempt') : 'taxable',
                    vat_tax_type_id: persistedVatMode === 'no_vat' ? (zeroRated ? 6 : 7) : 9,
                    vat_code: persistedVatMode === 'no_vat' ? (zeroRated ? '02' : '03') : '515',
                    vat_rate: persistedVatMode === 'no_vat' ? 0 : 15.5,
                    vat_reviewed_at: new Date().toISOString(),
                  } as any : current);
                  fetchData();
                }}
              />
            </div>
          )}

          {/* Rejection Reason */}
          {viewing && (viewing as any).rejection_reason && (
            <div className="flex-shrink-0 mx-5 mt-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              <p className="text-xs font-semibold text-red-800">Rejection: <span className="font-normal text-red-700">{(viewing as any).rejection_reason}</span></p>
            </div>
          )}

          {viewing && (
            <div className={`flex-shrink-0 mx-5 mt-2 rounded-lg px-3 py-2 border ${
              selectedSync?.status === 'success'
                ? 'bg-emerald-50 border-emerald-200'
                : selectedSync?.status === 'failed'
                  ? 'bg-rose-50 border-rose-200'
                  : 'bg-slate-50 border-slate-200'
            }`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {getSageBadge(viewing.id)}
                  <span className="text-xs font-semibold text-slate-700">
                    {selectedSync?.message || (viewing.status === 'approved' ? 'Waiting for Sage bridge posting result' : 'Sage posting starts after approval')}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-400 font-semibold uppercase tracking-wide">Sage GRV</span>
                  <span className="font-mono font-bold text-slate-900">{selectedGrvNumber || '-'}</span>
                </div>
              </div>
              {selectedSync?.status === 'failed' && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-rose-700">{getSageErrorMessage(selectedSync)}</p>
                  {canRetrySagePosting && (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => setShowRetrySageDialog(true)}
                      disabled={retryingSagePost}
                      className="bg-rose-700 text-white hover:bg-rose-800"
                    >
                      {retryingSagePost ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
                      {retryingSagePost ? 'Requeuing...' : 'Retry Sage GRV'}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Main Content - Two Column */}
          <div className="flex-1 overflow-y-auto px-5 py-3">
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-3 h-full">
              {/* Left Column: Info + Weigh Bridge */}
              <div className="xl:col-span-4 space-y-2">
                {/* Supplier / Warehouse / transaction and created dates */}
                <div className="grid grid-cols-2 gap-2">
                  <div className="border-l-3 border-l-blue-500 bg-white rounded-lg border border-slate-200 p-2.5">
                    <p className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Supplier</p>
                    <p className="text-xs font-semibold text-slate-800 mt-0.5">{grnSupplierLabel(viewing)}</p>
                  </div>
                  <div className="border-l-3 border-l-amber-500 bg-white rounded-lg border border-slate-200 p-2.5">
                    <p className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Warehouse</p>
                    <p className="text-xs font-semibold text-slate-800 mt-0.5">{viewing?.warehouses?.name || 'N/A'}</p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="border-l-3 border-l-amber-500 bg-amber-50 rounded-lg border border-amber-200 p-2.5">
                    <p className="text-[10px] text-amber-800 font-semibold uppercase tracking-wider">GRN / Sage transaction date</p>
                    <p className="text-sm font-bold text-slate-900 mt-0.5">{viewing && format(new Date(viewing.received_date), 'dd MMM yyyy')}</p>
                  </div>
                  <div className="border-l-3 border-l-emerald-500 bg-white rounded-lg border border-slate-200 p-2.5">
                    <p className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Date created in MES</p>
                    <p className="text-xs font-semibold text-slate-800 mt-0.5">{viewing && format(new Date(viewing.created_at), 'dd MMM yyyy')}</p>
                  </div>
                </div>
                <div className="border-l-3 border-l-purple-500 bg-white rounded-lg border border-slate-200 p-2.5">
                  <p className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Initiated By</p>
                  <p className="text-xs font-semibold text-slate-800 mt-0.5">{(viewing as any)?.receiver?.full_name || (viewing as any)?.receiver?.email || 'System'}</p>
                </div>
                <div className="border-l-3 border-l-teal-500 bg-white rounded-lg border border-slate-200 p-2.5">
                  <p className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Sage GRV Number</p>
                  <p className="text-xs font-mono font-bold text-slate-800 mt-0.5">{selectedGrvNumber || '-'}</p>
                </div>
                <div className="border-l-3 border-l-orange-500 bg-white rounded-lg border border-slate-200 p-2.5">
                  <p className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Manual GRV Number</p>
                  <p className="text-xs font-mono font-bold text-slate-800 mt-0.5">{(viewing as any)?.manual_grv_number || '-'}</p>
                  {viewing?.status === 'approved' && !viewing.manual_grv_number?.trim() &&
                    selectedSync?.status === 'failed' &&
                    selectedSync.message?.includes('has no manual HFGRV reference') &&
                    ['admin', 'finance'].includes(profile?.role || '') && (
                    <form className="mt-3 space-y-2" onSubmit={event => { event.preventDefault(); void saveMissingGrvReference(); }}>
                      <Label htmlFor="missing-manual-grv">Manual GRV reference</Label>
                      <div className="flex overflow-hidden rounded-md border border-slate-300 bg-white">
                        <span className="flex items-center border-r border-slate-200 bg-slate-50 px-3 font-mono font-bold text-slate-500">HFGRV</span>
                        <Input id="missing-manual-grv" value={manualGrvDigits(missingGrvReference)}
                          onChange={event => setMissingGrvReference(manualGrvReference(event.target.value))}
                          placeholder="e.g. 10346" inputMode="numeric" pattern="[0-9]+" required maxLength={50}
                          disabled={savingReference} className="border-0 font-mono placeholder:text-slate-300 focus-visible:ring-0" />
                      </div>
                      <Button type="submit" disabled={savingReference} size="sm">
                        {savingReference ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle className="mr-2 h-4 w-4" />}
                        {savingReference ? 'Saving...' : 'Save manual GRV'}
                      </Button>
                    </form>
                  )}
                  {referenceFeedback && <p role="status" className="mt-2 text-xs text-slate-700">{referenceFeedback}</p>}
                </div>

                {viewing?.status === 'approved' &&
                  selectedSync?.status === 'failed' &&
                  (selectedSync.message || '').toLowerCase().includes('no sage supplier code') &&
                  ['admin', 'finance'].includes(profile?.role || '') && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-2.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-rose-700">Finance correction</p>
                    <p className="mt-1 text-xs text-slate-700">The supplier is missing its Sage account code. Enter the code from Sage, then retry posting.</p>
                    <form className="mt-3 space-y-2" onSubmit={event => { event.preventDefault(); void saveMissingSupplierCode(); }}>
                      <Label htmlFor="missing-sage-supplier-code">Sage supplier code</Label>
                      <Input id="missing-sage-supplier-code" value={missingSupplierCode}
                        onChange={event => setMissingSupplierCode(event.target.value.toUpperCase())}
                        placeholder="e.g. SUP0001" required maxLength={50} disabled={savingSupplierCode} />
                      <Button type="submit" disabled={savingSupplierCode} size="sm" className="bg-rose-700 text-white hover:bg-rose-800">
                        {savingSupplierCode ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle className="mr-2 h-4 w-4" />}
                        {savingSupplierCode ? 'Saving...' : 'Save supplier code'}
                      </Button>
                    </form>
                    {supplierCodeFeedback && <p role="status" className="mt-2 text-xs text-slate-700">{supplierCodeFeedback}</p>}
                  </div>
                )}

                {(viewing as any)?.supplier_invoice_no || (viewing as any)?.supplier_delivery_note_no || (viewing as any)?.supplier_order_no || (viewing as any)?.external_reference ? (
                  <div className="bg-blue-50/70 rounded-lg border border-blue-200 p-2.5">
                    <div className="flex items-center gap-1.5 mb-1.5">
                      <FileText className="w-3.5 h-3.5 text-blue-600" />
                      <h3 className="text-xs font-semibold text-slate-700">Sage / Finance References</h3>
                    </div>
                    <div className="grid grid-cols-1 gap-y-1 text-xs">
                      <div><span className="text-slate-400">Supplier Invoice:</span> <span className="font-mono text-slate-800">{(viewing as any).supplier_invoice_no || '-'}</span></div>
                      <div><span className="text-slate-400">Delivery Note:</span> <span className="font-mono text-slate-800">{(viewing as any).supplier_delivery_note_no || '-'}</span></div>
                      <div><span className="text-slate-400">Order / PO:</span> <span className="font-mono text-slate-800">{(viewing as any).supplier_order_no || '-'}</span></div>
                      <div><span className="text-slate-400">External Ref:</span> <span className="font-mono text-slate-800">{(viewing as any).external_reference || '-'}</span></div>
                    </div>
                  </div>
                ) : null}

                {/* Weigh Bridge Ticket */}
                {viewing && grnWeighbridgeLabel(viewing) && (
                  <div className="bg-white rounded-lg border border-teal-200 p-2.5">
                    <div className="flex items-center gap-1.5 mb-1.5">
                      <Scale className="w-3.5 h-3.5 text-teal-600" />
                      <h3 className="text-xs font-semibold text-slate-700">Weigh Bridge Ticket</h3>
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                      <div><span className="text-slate-400">Ticket:</span> <span className="font-mono text-slate-800">{grnWeighbridgeLabel(viewing)}</span></div>
                      {canViewInboundTransportDetails && <><div><span className="text-slate-400">Vehicle:</span> <span className="text-slate-800">{(viewing as any).wb_vehicle_reg || '-'}</span></div><div><span className="text-slate-400">Haulier:</span> <span className="text-slate-800">{(viewing as any).wb_haulier_code || '-'}</span></div><div><span className="text-slate-400">Driver:</span> <span className="text-slate-800">{(viewing as any).wb_driver_name || '-'}</span></div></>}
                      <div><span className="text-slate-400">1st Mass:</span> <span className="text-slate-800">{(viewing as any).wb_first_mass != null ? `${(viewing as any).wb_first_mass} kg` : '-'}</span></div>
                      <div><span className="text-slate-400">2nd Mass:</span> <span className="text-slate-800">{(viewing as any).wb_second_mass != null ? `${(viewing as any).wb_second_mass} kg` : '-'}</span></div>
                      <div><span className="text-slate-400">Nett:</span> <span className="font-semibold text-teal-700">{(viewing as any).wb_nett_mass != null ? `${(viewing as any).wb_nett_mass} kg` : '-'}</span></div>
                      <div><span className="text-slate-400">Signed:</span> <span className="text-slate-800">{(viewing as any).wb_driver_signed ? 'Yes' : 'No'}</span></div>
                    </div>
                    {canViewInboundTransportDetails && (viewing as any).wb_comment && (
                      <p className="text-[10px] text-slate-500 mt-1.5 italic">{(viewing as any).wb_comment}</p>
                    )}
                  </div>
                )}

                {renderGrnTransport()}
                {/* Notes */}
                {viewing?.notes && (
                  <div className="bg-amber-50/60 rounded-lg border border-amber-200 p-2.5">
                    <div className="flex items-start gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-amber-600 mt-0.5 shrink-0" />
                      <p className="text-xs text-slate-700">{viewing.notes}</p>
                    </div>
                  </div>
                )}

                {/* Approval History & Attachments - compact */}
                {viewing && (
                  <div className="space-y-1.5 pt-1">
                    <details className="bg-white rounded-lg border border-slate-200">
                      <summary className="cursor-pointer text-xs font-semibold text-slate-600 px-2.5 py-1.5">Approval History</summary>
                      <div className="px-2.5 pb-2">
                        <ApprovalHistory entityType="grn" entityId={viewing.id} />
                      </div>
                    </details>
                    <details className="bg-white rounded-lg border border-slate-200">
                      <summary className="cursor-pointer text-xs font-semibold text-slate-600 px-2.5 py-1.5">Attachments</summary>
                      <div className="px-2.5 pb-2">
                        <GRNAttachments grnId={viewing.id} />
                      </div>
                    </details>
                  </div>
                )}
              </div>

              {/* Right Column: Line Items + Totals */}
              <div className="xl:col-span-8 flex flex-col">
                <div className="flex items-center gap-2 mb-2">
                  <Scale className="w-4 h-4 text-slate-600" />
                  <h3 className="text-sm font-bold text-slate-800">Line Items</h3>
                  <span className="text-[10px] text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded-full">{viewItems.length} item{viewItems.length !== 1 ? 's' : ''}</span>
                </div>

                <div className="mb-3 grid grid-cols-2 gap-2 rounded-lg border border-teal-200 bg-teal-50/50 p-3 md:grid-cols-6">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wide text-teal-800">VAT Treatment</p>
                    <p className="mt-1 text-xs font-bold text-slate-900">{viewedVatLabel}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wide text-teal-800">Sage Tax</p>
                    <p className="mt-1 font-mono text-xs font-bold text-slate-900">{(viewing as any)?.vat_code || '-'}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wide text-teal-800">Rate</p>
                    <p className="mt-1 text-xs font-bold text-slate-900">{viewedVatRate.toFixed(2)}%</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wide text-teal-800">Exclusive Total</p>
                    <p className="mt-1 text-xs font-bold text-slate-900">${formatMoney(viewedNetTotal)}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wide text-teal-800">VAT Amount</p>
                    <p className="mt-1 text-xs font-bold text-slate-900">${formatMoney(viewedVatAmount)}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wide text-teal-800">Inclusive Total</p>
                    <p className="mt-1 text-xs font-bold text-slate-900">${formatMoney(viewedInvoiceTotal)}</p>
                  </div>
                </div>

                <div className="border border-slate-200 rounded-xl overflow-hidden shadow-sm flex-1 overflow-y-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-slate-50 hover:bg-slate-50">
                        <TableHead className="text-[10px] font-bold text-slate-500 uppercase tracking-wider py-2 px-3">Material</TableHead>
                        <TableHead className="text-[10px] font-bold text-slate-500 uppercase tracking-wider text-right py-2 px-3 w-[80px]">Ordered</TableHead>
                        <TableHead className="text-[10px] font-bold text-slate-500 uppercase tracking-wider text-right py-2 px-3 w-[80px]">Received</TableHead>
                        <TableHead className="text-[10px] font-bold text-slate-500 uppercase tracking-wider text-right py-2 px-3 w-[80px]">Unit Cost</TableHead>
                        <TableHead className="text-[10px] font-bold text-slate-500 uppercase tracking-wider text-right py-2 px-3 w-[90px]">Line Total</TableHead>
                        <TableHead className="text-[10px] font-bold text-slate-500 uppercase tracking-wider py-2 px-3 w-[100px]">Batch</TableHead>
                        <TableHead className="text-[10px] font-bold text-slate-500 uppercase tracking-wider py-2 px-3 w-[90px]">Expiry</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {viewItems.map((item, index) => (
                        <TableRow key={index} className="hover:bg-slate-50/50">
                          <TableCell className="py-2 px-3">
                            <div>
                              <p className="text-xs font-semibold text-slate-800">{item.raw_materials?.name}</p>
                              <p className="text-[10px] text-slate-500 font-mono">{item.raw_materials?.code}</p>
                            </div>
                          </TableCell>
                          <TableCell className="text-xs text-right text-slate-600 py-2 px-3">{item.ordered_qty.toLocaleString()} {materialUnitLabel(item.raw_materials)}</TableCell>
                          <TableCell className="text-xs text-right text-slate-800 py-2 px-3 font-semibold">{item.received_qty.toLocaleString()} {materialUnitLabel(item.raw_materials)}</TableCell>
                          <TableCell className="text-xs text-right text-slate-600 py-2 px-3">
                            {editingFinanceCosts || (viewing?.status === 'pending_costing' && canCompleteGrnCosting) ? (
                              <Input
                                type="number"
                                min="0.0001"
                                step="0.0001"
                                disabled={savingFinanceCosts}
                                value={item.unit_cost ?? ''}
                                onChange={(event) => setViewItems((current) => current.map((line) => line.id === item.id ? { ...line, unit_cost: event.target.value === '' ? '' : Number(event.target.value) } : line))}
                                className="h-8 w-24 text-right text-xs"
                              />
                            ) : `$${Number(item.unit_cost || 0).toFixed(4)}`}
                          </TableCell>
                          <TableCell className="text-xs text-right font-bold text-emerald-700 py-2 px-3">${formatMoney(item.received_qty * item.unit_cost)}</TableCell>
                          <TableCell className="text-xs text-slate-600 py-2 px-3">
                            {item.batch_number ? (
                              <span className="bg-slate-100 px-1.5 py-0.5 rounded text-[10px] font-mono">{item.batch_number}</span>
                            ) : (
                              <span className="text-slate-400 text-[10px]">-</span>
                            )}
                          </TableCell>
                          <TableCell className="text-xs text-slate-600 py-2 px-3">
                            {item.expiry_date ? format(new Date(item.expiry_date), 'PP') : <span className="text-slate-400 text-[10px]">-</span>}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>

                {/* Totals Footer */}
                <div className="mt-2 bg-slate-900 text-white rounded-xl p-3 flex items-center justify-between flex-shrink-0">
                  <div className="flex items-center gap-4">
                    <span className="text-xs text-slate-300">
                      Ordered: <strong className="text-white">{viewItems.reduce((s, i) => s + (i.ordered_qty || 0), 0).toLocaleString()} {viewItems.length === 1 ? materialUnitLabel(viewItems[0]?.raw_materials) : 'mixed units'}</strong>
                    </span>
                    <div className="w-px h-4 bg-slate-700" />
                    <span className="text-xs text-slate-300">
                      Received: <strong className="text-white">{viewItems.reduce((s, i) => s + (i.received_qty || 0), 0).toLocaleString()} {viewItems.length === 1 ? materialUnitLabel(viewItems[0]?.raw_materials) : 'mixed units'}</strong>
                    </span>
                  </div>
                  <div className="flex items-center gap-2 bg-emerald-500 px-3 py-1.5 rounded-lg">
                    <DollarSign className="w-4 h-4 text-white" />
                    <div>
                      <p className="text-[10px] text-emerald-100 font-medium">Total Value</p>
                      <p className="text-sm font-bold text-white">${viewItems.reduce((s, i) => s + (i.received_qty || 0) * (i.unit_cost || 0), 0).toFixed(2)}</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ReturnToSupplierModal
        open={showReturnToSupplierModal}
        onOpenChange={setShowReturnToSupplierModal}
        grn={viewing}
        items={viewItems}
        sageGrvNumber={selectedGrvNumber}
        onCreated={async () => {
          await fetchData(false);
          if (viewing?.id) {
            const { data } = await supabase
              .from('return_to_supplier_requests')
              .select('id, rts_number, status, reason, sage_rts_number, created_at, approved_at, posted_at')
              .eq('original_grn_id', viewing.id)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();
            setViewRts(data || null);
          }
        }}
      />

      <Dialog open={adminSupplierCorrectionOpen} onOpenChange={setAdminSupplierCorrectionOpen}>
        <DialogContent className="max-w-2xl overflow-hidden p-0">
          <DialogHeader className="border-b border-slate-200 bg-slate-50 px-6 py-5">
            <div className="flex items-start justify-between gap-4 pr-8">
              <div>
                <DialogTitle className="text-xl text-slate-900">Correct failed GRN</DialogTitle>
                <DialogDescription className="mt-1">
                  Correct the date or supplier, or reopen this failed GRN to edit receipt lines. Line edits are audited, reverse the current Plant Control stock effect, and require approval again before Sage can retry.
                </DialogDescription>
              </div>
              <Badge variant="destructive" className="shrink-0">Sage failed</Badge>
            </div>
          </DialogHeader>
          <div className="space-y-5 px-6 py-5">
            <div className="grid gap-3 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-2">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">GRN</p>
                <p className="mt-1 font-mono text-sm font-bold text-slate-900">{viewing?.grn_number || 'Unknown'}</p>
              </div>
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Current supplier</p>
                <p className="mt-1 text-sm font-semibold text-slate-900">{viewing ? grnSupplierLabel(viewing) : 'Not mapped'}</p>
              </div>
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Current transaction date</p>
                <p className="mt-1 text-sm font-semibold text-slate-900">{viewing && format(new Date(viewing.received_date), 'dd MMM yyyy')}</p>
              </div>
              <div className="sm:col-span-2">
                <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Sage message</p>
                <p className="mt-1 text-sm text-rose-700">{syncByGrnId[viewing?.id || '']?.message || 'Sage could not post this GRN.'}</p>
              </div>
            </div>
            {profile?.role === 'admin' && <div className="space-y-1.5">
              <Label className="text-xs font-bold uppercase tracking-wide text-slate-600">Sage supplier</Label>
              <Select value={adminSupplierId} onValueChange={setAdminSupplierId}>
                <SelectTrigger className="h-11"><SelectValue placeholder="Choose the supplier from Sage" /></SelectTrigger>
                <SelectContent>
                  {suppliers.map((supplier) => (
                    <SelectItem key={supplier.id} value={supplier.id}>{supplierLabel(supplier)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>}
            <div className="space-y-1.5">
              <Label className="text-xs font-bold uppercase tracking-wide text-slate-600">Correct GRN / Sage transaction date *</Label>
              <Input type="date" value={adminReceivedDate} onChange={(event) => setAdminReceivedDate(event.target.value)} />
              <p className="text-xs text-slate-500">Use the date supported by the supplier invoice, delivery note, or receiving evidence.</p>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-bold uppercase tracking-wide text-slate-600">Audit reason *</Label>
              <Textarea value={adminSupplierReason} onChange={(event) => setAdminSupplierReason(event.target.value)} placeholder="Record why the GRN needs correction and the receipt evidence used" rows={3} />
            </div>
            <div className="flex flex-col gap-3 border-t border-slate-200 pt-4">
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
                <Button type="button" variant="outline" onClick={() => setAdminSupplierCorrectionOpen(false)} disabled={savingAdminSupplierCorrection}>Back to GRN</Button>
                <Button type="button" onClick={saveAdminSupplierCorrection} disabled={savingAdminSupplierCorrection || !adminReceivedDate || !adminSupplierReason.trim()} className="bg-amber-500 text-slate-950 hover:bg-amber-600">
                  {savingAdminSupplierCorrection ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <CheckCircle className="mr-1.5 h-4 w-4" />}
                  Save date / supplier correction
                </Button>
              </div>
              {['admin', 'finance'].includes(profile?.role || '') && <div className="rounded-lg border border-orange-200 bg-orange-50 p-3">
                <p className="text-sm font-semibold text-orange-950">Need to replace an incorrect material line?</p>
                <p className="mt-1 text-xs leading-5 text-orange-900">Reopening records the current GRN and reverses its Plant Control receipt movements. The corrected GRN returns to costing and Finance approval; Sage posting waits until it is approved again.</p>
                <Button type="button" onClick={reopenFailedGrnForLineCorrection} disabled={savingAdminSupplierCorrection || !adminSupplierReason.trim()} className="mt-3 bg-orange-600 text-white hover:bg-orange-700">
                  {savingAdminSupplierCorrection ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Pencil className="mr-1.5 h-4 w-4" />}
                  Reopen and edit line items
                </Button>
              </div>}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Pre-approval GRV correction modal */}
      <Dialog open={grnEditOpen} onOpenChange={open => { if (!savingGrnEdit && !loadingGrnEdit && !loadingTicketProduct) setGrnEditOpen(open); }}>
        <DialogContent className="flex max-w-[min(1200px,96vw)] w-[96vw] h-[92vh] min-h-0 min-w-0 flex-col gap-0 overflow-hidden p-0 [&>button.absolute]:hidden">
          <DialogHeader className="shrink-0 bg-slate-900 px-5 py-4 text-white">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 pr-10">
              <div className="min-w-0">
                <DialogTitle className="text-lg font-extrabold text-white">Correct GRV {editingGrn?.grn_number}</DialogTitle>
                <DialogDescription className="mt-1 text-xs text-slate-300">Finance and manager correction window before approval. The original initiator remains unchanged.</DialogDescription>
              </div>
              <Badge className="border border-orange-300/30 bg-orange-500/15 text-orange-200">Pre-approval only</Badge>
            </div>
            <button disabled={savingGrnEdit || loadingGrnEdit || loadingTicketProduct} onClick={() => setGrnEditOpen(false)} className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20" aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50 p-5">
            {loadingGrnEdit ? <div role="status" className="flex items-center gap-2 p-6"><Loader2 className="h-5 w-5 animate-spin" />Loading GRV lines...</div> : editLoadError ? <div role="alert" className="border border-red-200 bg-red-50 p-4 text-red-800">{editLoadError}<Button variant="outline" onClick={() => void openGrnCorrection()} className="ml-3">Retry</Button></div> : <>
            <fieldset disabled={savingGrnEdit} className="min-w-0">
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 md:grid-cols-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-bold uppercase tracking-wide text-slate-600">Supplier *</Label>
                <Select value={editSupplierId} onValueChange={(value) => { setEditSupplierId(value); if (value !== 'other') setEditUnregisteredSupplierName(''); }}>
                  <SelectTrigger><SelectValue placeholder="Select supplier" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="other">Other - supplier not in system</SelectItem>
                    {suppliers.map((supplier) => <SelectItem key={supplier.id} value={supplier.id}>{supplierLabel(supplier)}</SelectItem>)}
                  </SelectContent>
                </Select>
                {editSupplierId === 'other' && <Input value={editUnregisteredSupplierName} onChange={(e) => setEditUnregisteredSupplierName(e.target.value)} placeholder="Supplier name" />}
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-bold uppercase tracking-wide text-slate-600">Manual GRV Number *</Label>
                <div className="flex overflow-hidden rounded-md border border-slate-300 bg-white">
                  <span className="flex items-center border-r border-slate-200 bg-slate-50 px-3 font-mono font-bold text-slate-500">HFGRV</span>
                  <Input value={manualGrvDigits(editManualGrvNumber)} onChange={(e) => setEditManualGrvNumber(manualGrvReference(e.target.value))} placeholder="e.g. 10346" inputMode="numeric" pattern="[0-9]+" className="border-0 font-mono font-semibold placeholder:text-slate-300 focus-visible:ring-0" />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-bold uppercase tracking-wide text-slate-600">Linked weighbridge</Label>
                <Select value={editWeighBridgeTicketId} onValueChange={(value) => {
                  if (value === 'none') {
                    const linked = Array.isArray((editingGrn as any)?.weigh_bridge_tickets)
                      ? (editingGrn as any).weigh_bridge_tickets[0]
                      : (editingGrn as any)?.weigh_bridge_tickets;
                    if (linked?.ticket_no && editReferences.external_reference.trim() === linked.ticket_no) {
                      setEditReferences((current) => ({ ...current, external_reference: '' }));
                    }
                  }
                  setEditWeighBridgeTicketId(value);
                }} disabled={loadingTicketProduct}>
                  <SelectTrigger><SelectValue placeholder="Select ticket" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No weighbridge ticket</SelectItem>
                    {correctionWbTickets.map((ticket) => (
                      <SelectItem key={ticket.id} value={ticket.id}>
                        {ticket.ticket_no} {ticket.product_code ? `- ${ticket.product_code}` : ''} ({ticket.status})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-slate-500">Changing this also releases the old ticket and reserves the new one.</p>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-bold uppercase tracking-wide text-slate-600">Received Date *</Label>
                <Input type="date" value={editReceivedDate} onChange={(e) => setEditReceivedDate(e.target.value)} />
              </div>
              {Object.entries(editReferences).map(([key, value]) => <div key={key} className="space-y-1.5">
                <Label>{({ supplier_invoice_no: 'Supplier invoice', supplier_delivery_note_no: 'Delivery note', supplier_order_no: 'Supplier order', external_reference: 'External reference' } as Record<string, string>)[key]}</Label>
                <Input value={value} onChange={e => setEditReferences(current => ({ ...current, [key]: e.target.value }))} />
              </div>)}
              <div className="md:col-span-3 space-y-1.5">
                <Label className="text-xs font-bold uppercase tracking-wide text-slate-600">Correction note</Label>
                <Textarea value={editNotes} onChange={(e) => setEditNotes(e.target.value)} placeholder="Explain the correction for the audit trail" rows={2} />
              </div>
            </div>

            <div className="mt-4">{renderGrnTransport(true)}</div>

            <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 bg-white">
              <div className="border-b border-slate-200 bg-slate-50 px-4 py-3">
                <p className="text-sm font-extrabold text-slate-900">GRV line corrections</p>
              </div>
              {!editItems.length && <div className="space-y-3 border-b border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><p role="status">No material lines are saved on this draft. Add the missing lines from the original receipt documents.</p>{editWeighBridgeTicketId !== 'none' && <Button type="button" variant="outline" onClick={() => void loadCorrectionTicketProduct()} disabled={!inputCatalogueReady || loadingTicketProduct || savingGrnEdit}><Scale className="mr-2 h-4 w-4" />{loadingTicketProduct ? 'Loading product...' : 'Load from weighbridge'}</Button>}</div>}
              <div className="overflow-x-auto">
                <Table className="min-w-[1040px]">
                  <TableHeader><TableRow className="bg-white"><TableHead className="min-w-64">Material</TableHead><TableHead>Ordered</TableHead><TableHead>Received</TableHead><TableHead>Unit cost</TableHead><TableHead>Line value</TableHead><TableHead>Batch</TableHead><TableHead>Expiry</TableHead><TableHead /></TableRow></TableHeader>
                  <TableBody>
                    {editItems.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell><GRNMaterialPicker materials={materials} finishedCodes={finishedCodes} value={item.raw_material_id} disabled={!inputCatalogueReady} onSelect={id => setEditItems(current => current.map(line => line.id === item.id ? { ...line, raw_material_id: id, raw_materials: materials.find(material => material.id === id) } : line))} /><span className="text-xs text-slate-500">{item.raw_materials?.unit || '-'}</span></TableCell>
                        <TableCell><Input aria-label="Ordered quantity" type="number" min="0" step="0.001" value={item.ordered_qty ?? 0} onChange={e => setEditItems(current => current.map(line => line.id === item.id ? { ...line, ordered_qty: e.target.value } : line))} className="min-w-24" /></TableCell>
                        <TableCell><Input type="number" min="0" step="0.001" value={item.received_qty ?? ''} onChange={(e) => setEditItems((current) => current.map((line) => line.id === item.id ? { ...line, received_qty: e.target.value === '' ? '' : Number(e.target.value) } : line))} className="h-8 text-right text-xs" /></TableCell>
                        <TableCell><Input type="number" min="0" step="0.0001" value={item.unit_cost ?? ''} onChange={(e) => setEditItems((current) => current.map((line) => line.id === item.id ? { ...line, unit_cost: e.target.value === '' ? '' : Number(e.target.value) } : line))} className="h-8 text-right text-xs" /></TableCell>
                        <TableCell className="whitespace-nowrap font-mono text-xs">{formatMoney(Number(item.received_qty) * Number(item.unit_cost))}</TableCell>
                        <TableCell><Input value={item.batch_number || ''} onChange={(e) => setEditItems((current) => current.map((line) => line.id === item.id ? { ...line, batch_number: e.target.value } : line))} className="h-8 text-xs" /></TableCell>
                        <TableCell><Input type="date" value={item.expiry_date || ''} onChange={(e) => setEditItems((current) => current.map((line) => line.id === item.id ? { ...line, expiry_date: e.target.value } : line))} className="h-8 text-xs" /></TableCell>
                        <TableCell><Button variant="ghost" size="icon" title="Remove line" aria-label="Remove line" disabled={editItems.length <= 1} onClick={() => setEditItems(current => current.filter(line => line.id !== item.id))}><Trash2 className="h-4 w-4" /></Button></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <div className="flex items-center justify-between border-t p-3"><Button variant="outline" onClick={() => setEditItems(current => [...current, { ...emptyItem, id: `new-${crypto.randomUUID()}`, ordered_qty: 0, unit_cost: 0 }])}><Plus className="mr-2 h-4 w-4" />Add line</Button><span className="font-semibold">Total: {formatMoney(editItems.reduce((sum, item) => sum + Number(item.received_qty || 0) * Number(item.unit_cost || 0), 0))}</span></div>
            </div>
            </fieldset></>}
          </div>
            <div className="flex shrink-0 justify-end gap-2 border-t bg-white p-4">
              <Button type="button" variant="outline" onClick={() => setGrnEditOpen(false)} disabled={savingGrnEdit || loadingGrnEdit || loadingTicketProduct}>Cancel</Button>
              <Button type="button" onClick={saveGrnCorrection} disabled={savingGrnEdit || loadingGrnEdit || !!editLoadError || !editingGrn || !editItems.length} className="bg-orange-600 text-white hover:bg-orange-700">
                {savingGrnEdit ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle className="mr-2 h-4 w-4" />}
                {savingGrnEdit ? 'Saving correction...' : 'Save GRV correction'}
              </Button>
            </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
