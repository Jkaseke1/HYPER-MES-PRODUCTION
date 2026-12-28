import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { differenceInDays, format } from 'date-fns';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Landmark,
  Link2,
  Loader2,
  Plus,
  ReceiptText,
  RefreshCw,
  Scale,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Truck,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import * as XLSX from 'xlsx';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { isMatthewJongaInventoryUser } from '../lib/roleAccess';
import { useRealtimeRefresh } from '../hooks/useRealtimeRefresh';
import TransporterAccounts, {
  type RateInput,
  type TransporterRateCard,
} from '../components/inbound-transport/TransporterAccounts';
import TransporterSetupDialog, {
  type TransporterMasterInput,
} from '../components/inbound-transport/TransporterSetupDialog';
import SageTransportHistory from '../components/inbound-transport/SageTransportHistory';
import TransportClaimReconciliationDialog, {
  type ClaimReconciliation,
  type SageAllocation,
  type SageHistoryEntry,
} from '../components/inbound-transport/TransportClaimReconciliationDialog';
import TransportExceptionsPanel from '../components/inbound-transport/TransportExceptionsPanel';
import './InboundTransportPage.css';

type Transporter = {
  id: string;
  transporter_code: string;
  name: string;
  legal_name: string | null;
  account_reference: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  tax_registration_no: string | null;
  payment_terms_days: number;
  business_address: string | null;
  vehicle_capabilities: string | null;
  compliance_expiry: string | null;
  notes: string;
  default_currency: string;
  is_active: boolean;
  sage_supplier_account?: string | null;
};
type Ticket = {
  id: string;
  ticket_no: string;
  vehicle_reg: string | null;
  haulier_code: string | null;
  driver_name: string | null;
  nett_mass: number | null;
  driver_signed: boolean;
  inbound_transport_mode: 'supplier_provided' | 'company_hired';
  inbound_transporter_id: string | null;
  inbound_rate_per_tonne: number | null;
  inbound_currency_code: string | null;
};
type Grn = { id: string; grn_number: string; manual_grv_number?: string | null; status: string; weigh_bridge_ticket_id: string | null };
type Claim = {
  id: string;
  claim_number: string;
  status: string;
  net_mass_kg: number;
  rate_per_tonne: number;
  pricing_basis?: 'flat' | 'per_tonne';
  calculated_amount: number;
  currency_code: string;
  invoice_number: string | null;
  waybill_reference: string | null;
  notes: string;
  review_note: string | null;
  payment_reference: string | null;
  created_at: string;
  submitted_at?: string | null;
  reviewed_at?: string | null;
  transporter_id: string;
  weigh_bridge_ticket_id: string;
  grn_id: string;
  inbound_transporters?: Transporter;
};

type RiskFlag = { code: string; label: string; severity: 'high' | 'warn'; detail: string };

const money = (value: number, currency = 'USD') =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 2 }).format(value || 0);

const statusStyle: Record<string, string> = {
  draft: 'border-slate-300 bg-slate-100 text-slate-700',
  submitted: 'border-sky-200 bg-sky-50 text-sky-800',
  approved: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  rejected: 'border-rose-200 bg-rose-50 text-rose-800',
  paid: 'border-teal-200 bg-teal-50 text-teal-800',
  cancelled: 'border-slate-200 bg-slate-50 text-slate-500',
};

function calcMedian(nums: number[]): number {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export default function InboundTransportPage() {
  const { profile } = useAuth();
  const [claims, setClaims] = useState<Claim[]>([]);
  const [transporters, setTransporters] = useState<Transporter[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [grns, setGrns] = useState<Grn[]>([]);
  const [rateCards, setRateCards] = useState<TransporterRateCard[]>([]);
  const [reconciliations, setReconciliations] = useState<ClaimReconciliation[]>([]);
  const [sageEntries, setSageEntries] = useState<SageHistoryEntry[]>([]);
  const [chargeAllocations, setChargeAllocations] = useState<SageAllocation[]>([]);
  const [paymentAllocations, setPaymentAllocations] = useState<SageAllocation[]>([]);
  const [dbExceptionCounts, setDbExceptionCounts] = useState<{ total: number; high: number }>({ total: 0, high: 0 });

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Navigation & Filters
  const [activeTab, setActiveTab] = useState<'claims' | 'accounts' | 'sage-history' | 'exceptions'>('claims');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'draft' | 'submitted' | 'approved' | 'paid' | 'flagged'>('all');
  const [transporterFilter, setTransporterFilter] = useState('');

  // Modals
  const [reconcileClaim, setReconcileClaim] = useState<Claim | null>(null);
  const [docEditClaim, setDocEditClaim] = useState<Claim | null>(null);
  const [docForm, setDocForm] = useState({ invoice: '', waybill: '', notes: '' });
  const [reviewingClaim, setReviewingClaim] = useState<Claim | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [showTransporter, setShowTransporter] = useState(false);
  const [showTransporterSetup, setShowTransporterSetup] = useState(false);
  const [transporterForm, setTransporterForm] = useState({
    code: '',
    name: '',
    contactName: '',
    contactPhone: '',
    currency: 'USD',
  });

  const canPrepare =
    ['admin', 'md', 'raw_material_manager', 'rm_manager', 'warehouse_manager'].includes(profile?.role || '') ||
    isMatthewJongaInventoryUser(profile);
  const canReview = ['admin', 'md'].includes(profile?.role || '');
  const canConfigureTransporters = profile?.role === 'admin';

  const fetchData = useCallback(async (isInitial = false) => {
    if (isInitial) setLoading(true);
    else setRefreshing(true);
    const [claimsRes, transportersRes, ticketsRes, grnsRes, rateCardsRes, excRes] = await Promise.all([
      supabase
        .from('inbound_transport_claims')
        .select(
          '*, inbound_transporters(id, transporter_code, name, legal_name, account_reference, contact_name, contact_phone, contact_email, tax_registration_no, payment_terms_days, business_address, vehicle_capabilities, compliance_expiry, notes, default_currency, is_active, sage_supplier_account)'
        )
        .order('created_at', { ascending: false }),
      supabase.from('inbound_transporters').select('*').eq('is_active', true).order('name'),
      supabase
        .from('weigh_bridge_tickets')
        .select(
          'id, ticket_no, vehicle_reg, haulier_code, driver_name, nett_mass, driver_signed, inbound_transport_mode, inbound_transporter_id, inbound_rate_per_tonne, inbound_currency_code'
        )
        .eq('driver_signed', true)
        .gt('nett_mass', 0)
        .order('created_at', { ascending: false }),
      supabase
        .from('goods_received_notes')
        .select('id, grn_number, manual_grv_number, status, weigh_bridge_ticket_id')
        .not('weigh_bridge_ticket_id', 'is', null)
        .order('created_at', { ascending: false }),
      supabase
        .from('inbound_transporter_rate_cards')
        .select(
          'id, transporter_id, route_from, route_to, vehicle_type, material_group, currency_code, rate_per_tonne, effective_from, effective_to, is_active, notes'
        )
        .order('effective_from', { ascending: false }),
      supabase.from('v_inbound_transport_exceptions').select('severity').limit(250),
    ]);

    if (claimsRes.error || transportersRes.error || ticketsRes.error || grnsRes.error || rateCardsRes.error) {
      setError(
        claimsRes.error?.message ||
          transportersRes.error?.message ||
          ticketsRes.error?.message ||
          grnsRes.error?.message ||
          rateCardsRes.error?.message ||
          'Unable to load transport data.'
      );
    } else {
      setClaims((claimsRes.data || []) as Claim[]);
      setTransporters((transportersRes.data || []) as Transporter[]);
      setTickets((ticketsRes.data || []) as Ticket[]);
      setGrns((grnsRes.data || []) as Grn[]);
      setRateCards((rateCardsRes.data || []) as TransporterRateCard[]);
      if (!excRes.error && excRes.data) {
        const list = excRes.data as Array<{ severity: string }>;
        setDbExceptionCounts({
          total: list.length,
          high: list.filter((e) => e.severity === 'high').length,
        });
      }

      const [reconciliationRes, historyRes, chargeRes, paymentRes] = await Promise.all([
        supabase.from('v_inbound_transport_claim_reconciliation').select('*'),
        supabase
          .from('inbound_transport_sage_history')
          .select('id, supplier_account, transaction_type, reference, audit_number, description, transaction_date, debit, credit')
          .eq('company_database', 'Hyperfeeds 2024')
          .range(0, 999),
        supabase
          .from('inbound_transport_sage_charge_allocations')
          .select('claim_id, sage_history_id, allocated_amount'),
        supabase
          .from('inbound_transport_sage_payment_allocations')
          .select('claim_id, sage_history_id, allocated_amount'),
      ]);
      setReconciliations(reconciliationRes.error ? [] : ((reconciliationRes.data || []) as ClaimReconciliation[]));
      setSageEntries(historyRes.error ? [] : ((historyRes.data || []) as SageHistoryEntry[]));
      setChargeAllocations(chargeRes.error ? [] : ((chargeRes.data || []) as SageAllocation[]));
      setPaymentAllocations(paymentRes.error ? [] : ((paymentRes.data || []) as SageAllocation[]));
      setError(null);
    }
    if (isInitial) setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    void fetchData(true);
  }, [fetchData]);

  useRealtimeRefresh(
    'inbound-transport-live',
    ['inbound_transport_claims', 'inbound_transporters', 'inbound_transporter_rate_cards', 'weigh_bridge_tickets', 'goods_received_notes'],
    () => fetchData(false)
  );

  const ticketById = useMemo(() => new Map(tickets.map((t) => [t.id, t])), [tickets]);
  const grnById = useMemo(() => new Map(grns.map((g) => [g.id, g])), [grns]);
  const reconByClaimId = useMemo(() => new Map(reconciliations.map((r) => [r.claim_id, r])), [reconciliations]);

  /* ── Real-Time Anti-Fraud & Anomaly Engine per Claim ── */
  const { riskFlagsByClaimId, transporterMedianById } = useMemo(() => {
    const amountsByTransporter = new Map<string, number[]>();
    const docCounts = new Map<string, number>();
    const vehicleDayCounts = new Map<string, number>();

    claims.forEach((c) => {
      if (c.status === 'cancelled') return;
      const amt = Number(c.calculated_amount || 0);
      if (amt > 0) {
        const arr = amountsByTransporter.get(c.transporter_id) || [];
        arr.push(amt);
        amountsByTransporter.set(c.transporter_id, arr);
      }
      const inv = (c.invoice_number || '').trim().toUpperCase();
      const wb = (c.waybill_reference || '').trim().toUpperCase();
      if (inv) docCounts.set(`INV:${inv}`, (docCounts.get(`INV:${inv}`) || 0) + 1);
      if (wb) docCounts.set(`WB:${wb}`, (docCounts.get(`WB:${wb}`) || 0) + 1);

      const ticket = ticketById.get(c.weigh_bridge_ticket_id);
      const plate = String(ticket?.vehicle_reg || '').replace(/\s+/g, '').toUpperCase();
      const day = String(c.created_at || '').slice(0, 10);
      if (plate && day) {
        const key = `${plate}|${day}`;
        vehicleDayCounts.set(key, (vehicleDayCounts.get(key) || 0) + 1);
      }
    });

    const medians = new Map<string, number>();
    amountsByTransporter.forEach((arr, id) => {
      if (arr.length >= 2) medians.set(id, calcMedian(arr));
    });

    const flagsMap = new Map<string, RiskFlag[]>();
    claims.forEach((c) => {
      const flags: RiskFlag[] = [];
      const amt = Number(c.calculated_amount || 0);
      const median = medians.get(c.transporter_id) || 0;
      const recon = reconByClaimId.get(c.id);
      const ticket = ticketById.get(c.weigh_bridge_ticket_id);

      // 1. Price / Rate Spike (>12% above transporter's historical median)
      if (median > 0 && amt > median * 1.12) {
        const pct = Math.round(((amt - median) / median) * 100);
        flags.push({
          code: 'rate_spike',
          label: `Rate Spike +${pct}%`,
          severity: 'high',
          detail: `Claim ${money(amt, c.currency_code)} is ${pct}% above ${c.inbound_transporters?.name || 'transporter'} median (${money(median, c.currency_code)}).`,
        });
      }

      // 2. Duplicate Invoice or Waybill
      const inv = (c.invoice_number || '').trim().toUpperCase();
      const wb = (c.waybill_reference || '').trim().toUpperCase();
      if (inv && (docCounts.get(`INV:${inv}`) || 0) > 1) {
        flags.push({
          code: 'dup_invoice',
          label: 'Duplicate Invoice',
          severity: 'high',
          detail: `Invoice ${c.invoice_number} appears on multiple transport claims.`,
        });
      }
      if (wb && (docCounts.get(`WB:${wb}`) || 0) > 1) {
        flags.push({
          code: 'dup_waybill',
          label: 'Duplicate Waybill',
          severity: 'high',
          detail: `Waybill ${c.waybill_reference} appears on multiple transport claims.`,
        });
      }

      // 3. Same Truck, Same Day duplicate delivery check
      const plate = String(ticket?.vehicle_reg || '').replace(/\s+/g, '').toUpperCase();
      const day = String(c.created_at || '').slice(0, 10);
      if (plate && day && (vehicleDayCounts.get(`${plate}|${day}`) || 0) > 1) {
        flags.push({
          code: 'same_truck_day',
          label: 'Same Truck / Day',
          severity: 'warn',
          detail: `Vehicle ${ticket?.vehicle_reg} has multiple transport claims on ${day}. Confirm multiple trips.`,
        });
      }

      // 4. Sage Overpayment / Over-Charge
      if (recon && (Number(recon.payment_allocated || 0) > amt + 0.5 || Number(recon.charge_allocated || 0) > amt + 0.5)) {
        flags.push({
          code: 'sage_overpaid',
          label: 'Sage Exceeds Claim',
          severity: 'high',
          detail: `Sage allocated amount exceeds approved PlantControl claim value.`,
        });
      }

      // 5. Missing Supporting Document
      if (!inv && !wb && ['draft', 'submitted', 'approved'].includes(c.status)) {
        flags.push({
          code: 'missing_doc',
          label: 'Missing Doc',
          severity: 'warn',
          detail: 'Attach supplier invoice number or waybill reference before submission.',
        });
      }

      // 6. Approved but Unpaid > 14 days
      if (c.status === 'approved' && recon?.reconciliation_status !== 'paid') {
        const ageDays = differenceInDays(new Date(), new Date(c.reviewed_at || c.created_at));
        if (ageDays > 14) {
          flags.push({
            code: 'overdue_payment',
            label: `Unpaid ${ageDays}d`,
            severity: 'warn',
            detail: `Approved ${ageDays} days ago with no full Sage payment matched yet.`,
          });
        }
      }

      flagsMap.set(c.id, flags);
    });

    return { riskFlagsByClaimId: flagsMap, transporterMedianById: medians };
  }, [claims, ticketById, reconByClaimId]);

  /* ── Executive KPIs ── */
  const stats = useMemo(() => {
    const drafts = claims.filter((c) => c.status === 'draft' || c.status === 'rejected');
    const submitted = claims.filter((c) => c.status === 'submitted');
    const approvedUnpaid = claims.filter(
      (c) => c.status === 'approved' && reconByClaimId.get(c.id)?.reconciliation_status !== 'paid'
    );
    const paidClaims = claims.filter(
      (c) => c.status === 'paid' || reconByClaimId.get(c.id)?.reconciliation_status === 'paid'
    );
    const draftValue = drafts.reduce((s, c) => s + Number(c.calculated_amount || 0), 0);
    const submittedValue = submitted.reduce((s, c) => s + Number(c.calculated_amount || 0), 0);
    const unpaidValue = approvedUnpaid.reduce((s, c) => s + Number(c.calculated_amount || 0), 0);
    const paidValue = claims.reduce(
      (s, c) => s + Number(reconByClaimId.get(c.id)?.payment_allocated || 0),
      0
    );
    const highRiskClaims = claims.filter((c) =>
      (riskFlagsByClaimId.get(c.id) || []).some((f) => f.severity === 'high')
    ).length;
    const overdueUnpaid = approvedUnpaid.filter(
      (c) => differenceInDays(new Date(), new Date(c.reviewed_at || c.created_at)) > 14
    ).length;

    return {
      draftCount: drafts.length,
      draftValue,
      submittedCount: submitted.length,
      submittedValue,
      approvedUnpaidCount: approvedUnpaid.length,
      unpaidValue,
      overdueUnpaid,
      paidCount: paidClaims.length,
      paidValue,
      totalAlerts: dbExceptionCounts.total + highRiskClaims,
      highAlerts: dbExceptionCounts.high + highRiskClaims,
    };
  }, [claims, reconByClaimId, riskFlagsByClaimId, dbExceptionCounts]);

  const filteredClaims = useMemo(() => {
    const q = search.trim().toLowerCase();
    return claims.filter((c) => {
      const recon = reconByClaimId.get(c.id);
      const flags = riskFlagsByClaimId.get(c.id) || [];
      if (statusFilter === 'draft' && !['draft', 'rejected'].includes(c.status)) return false;
      if (statusFilter === 'submitted' && c.status !== 'submitted') return false;
      if (statusFilter === 'approved' && c.status !== 'approved') return false;
      if (statusFilter === 'paid' && c.status !== 'paid' && recon?.reconciliation_status !== 'paid') return false;
      if (statusFilter === 'flagged' && flags.length === 0) return false;
      if (transporterFilter && c.transporter_id !== transporterFilter) return false;
      if (!q) return true;
      const ticket = ticketById.get(c.weigh_bridge_ticket_id);
      const grn = grnById.get(c.grn_id);
      return (
        c.claim_number.toLowerCase().includes(q) ||
        (c.invoice_number || '').toLowerCase().includes(q) ||
        (c.waybill_reference || '').toLowerCase().includes(q) ||
        (c.inbound_transporters?.name || '').toLowerCase().includes(q) ||
        (ticket?.ticket_no || '').toLowerCase().includes(q) ||
        (ticket?.vehicle_reg || '').toLowerCase().includes(q) ||
        (grn?.grn_number || '').toLowerCase().includes(q) ||
        (grn?.manual_grv_number || '').toLowerCase().includes(q)
      );
    });
  }, [claims, statusFilter, transporterFilter, search, ticketById, grnById, reconByClaimId, riskFlagsByClaimId]);

  /* ── Handlers ── */
  const openDocAttach = (claim: Claim) => {
    setDocEditClaim(claim);
    setDocForm({
      invoice: claim.invoice_number || '',
      waybill: claim.waybill_reference || '',
      notes: claim.notes || '',
    });
  };

  const handleSaveDocuments = async (andSubmit: boolean) => {
    if (!docEditClaim) return;
    if (!docForm.invoice.trim() && !docForm.waybill.trim()) {
      toast.error('Enter a supplier invoice number or waybill reference.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { error: rpcErr } = await supabase.rpc('attach_inbound_transport_claim_documents', {
        p_claim_id: docEditClaim.id,
        p_invoice_number: docForm.invoice.trim(),
        p_waybill_reference: docForm.waybill.trim(),
        p_notes: docForm.notes.trim() || null,
        p_submit: andSubmit,
      });
      if (rpcErr) {
        // Fallback for environments before the 20261223 migration is applied (works when GRN is still pending)
        if (/Could not find the function|attach_inbound_transport_claim_documents/i.test(rpcErr.message)) {
          const { error: fallbackErr } = await supabase.rpc('save_inbound_transport_flat_claim', {
            p_claim_id: docEditClaim.id,
            p_weigh_bridge_ticket_id: docEditClaim.weigh_bridge_ticket_id,
            p_transporter_id: docEditClaim.transporter_id,
            p_transport_amount: Number(docEditClaim.calculated_amount),
            p_currency_code: docEditClaim.currency_code,
            p_invoice_number: docForm.invoice.trim(),
            p_waybill_reference: docForm.waybill.trim(),
            p_notes: docForm.notes.trim(),
          });
          if (fallbackErr) {
            throw new Error(
              `${fallbackErr.message} (Apply migration 20261223_allow_transport_claim_doc_attachment.sql to attach invoices after GRN approval.)`
            );
          }
          if (andSubmit) {
            const { error: subErr } = await supabase.rpc('submit_inbound_transport_claim', {
              p_claim_id: docEditClaim.id,
            });
            if (subErr) throw subErr;
          }
        } else {
          throw rpcErr;
        }
      }
      toast.success(
        andSubmit
          ? `Document attached and ${docEditClaim.claim_number} submitted to Admin!`
          : `Document saved on ${docEditClaim.claim_number}.`
      );
      setDocEditClaim(null);
      await fetchData(false);
    } catch (err: any) {
      setError(err?.message || 'Could not update transport documents.');
      toast.error(err?.message || 'Could not update transport documents.');
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitClaim = async (claim: Claim) => {
    if (!claim.invoice_number && !claim.waybill_reference) {
      openDocAttach(claim);
      return;
    }
    setSaving(true);
    setError(null);
    const { error: submitError } = await supabase.rpc('submit_inbound_transport_claim', { p_claim_id: claim.id });
    if (submitError) {
      setError(submitError.message);
      toast.error(submitError.message);
    } else {
      toast.success(`${claim.claim_number} submitted for Admin approval.`);
    }
    setSaving(false);
    await fetchData(false);
  };

  const handleReviewDecision = async (approved: boolean) => {
    if (!reviewingClaim) return;
    if (!approved && !reviewNote.trim()) {
      toast.error('Please enter a reason for returning this claim.');
      return;
    }
    setSaving(true);
    setError(null);
    const { error: reviewError } = await supabase.rpc('review_inbound_transport_claim', {
      p_claim_id: reviewingClaim.id,
      p_approved: approved,
      p_note: reviewNote.trim() || null,
    });
    if (reviewError) {
      setError(reviewError.message);
      toast.error(reviewError.message);
    } else {
      toast.success(
        approved
          ? `${reviewingClaim.claim_number} approved — ready for Sage reconciliation.`
          : `${reviewingClaim.claim_number} returned to Raw Materials.`
      );
      setReviewingClaim(null);
      setReviewNote('');
    }
    setSaving(false);
    await fetchData(false);
  };

  const addTransporter = async () => {
    if (!transporterForm.code.trim() || !transporterForm.name.trim()) return;
    setSaving(true);
    setError(null);
    const { error: transporterError } = await supabase.from('inbound_transporters').insert({
      transporter_code: transporterForm.code.trim().toUpperCase(),
      name: transporterForm.name.trim(),
      contact_name: transporterForm.contactName.trim() || null,
      contact_phone: transporterForm.contactPhone.trim() || null,
      default_currency: transporterForm.currency,
      created_by: profile?.id,
    });
    if (transporterError) {
      setError(transporterError.message);
      toast.error(transporterError.message);
    } else {
      toast.success(`Transporter ${transporterForm.name} added.`);
      setShowTransporter(false);
      setTransporterForm({ code: '', name: '', contactName: '', contactPhone: '', currency: 'USD' });
      await fetchData(false);
    }
    setSaving(false);
  };

  const createTransporterMaster = async (input: TransporterMasterInput) => {
    setSaving(true);
    setError(null);
    const { error: transporterError } = await supabase.from('inbound_transporters').insert({
      transporter_code: input.code.trim().toUpperCase(),
      name: input.name.trim(),
      legal_name: input.legalName.trim(),
      account_reference: input.accountReference.trim() || null,
      default_currency: input.currency,
      payment_terms_days: Number(input.paymentTermsDays),
      contact_name: input.contactName.trim() || null,
      contact_phone: input.contactPhone.trim() || null,
      contact_email: input.contactEmail.trim() || null,
      tax_registration_no: input.taxRegistrationNo.trim() || null,
      business_address: input.address.trim() || null,
      vehicle_capabilities: input.vehicleCapabilities.trim() || null,
      compliance_expiry: input.complianceExpiry || null,
      notes: input.notes.trim(),
      created_by: profile?.id,
    });
    if (transporterError) {
      setError(transporterError.message);
      toast.error(transporterError.message);
    } else {
      toast.success(`Transporter ${input.name} configured.`);
      await fetchData(false);
    }
    setSaving(false);
    return !transporterError;
  };

  const addRateCard = async (transporterId: string, input: RateInput) => {
    setSaving(true);
    setError(null);
    const { error: rateError } = await supabase.from('inbound_transporter_rate_cards').insert({
      transporter_id: transporterId,
      route_from: input.routeFrom.trim(),
      route_to: input.routeTo.trim(),
      vehicle_type: input.vehicleType.trim() || null,
      material_group: input.materialGroup.trim() || null,
      currency_code: input.currency,
      rate_per_tonne: Number(input.rate),
      effective_from: input.effectiveFrom,
      effective_to: input.effectiveTo || null,
      notes: input.notes.trim(),
      created_by: profile?.id,
    });
    if (rateError) {
      setError(rateError.message);
      toast.error(rateError.message);
    } else {
      toast.success('Rate card added.');
      await fetchData(false);
    }
    setSaving(false);
    return !rateError;
  };

  const exportClaimsExcel = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        filteredClaims.map((c) => {
          const ticket = ticketById.get(c.weigh_bridge_ticket_id);
          const grn = grnById.get(c.grn_id);
          const recon = reconByClaimId.get(c.id);
          const flags = riskFlagsByClaimId.get(c.id) || [];
          return {
            'Claim #': c.claim_number,
            Date: c.created_at ? format(new Date(c.created_at), 'yyyy-MM-dd') : '',
            Transporter: c.inbound_transporters?.name || '',
            'Sage Account': c.inbound_transporters?.sage_supplier_account || '',
            Ticket: ticket?.ticket_no || '',
            GRN: grn?.grn_number || '',
            Vehicle: ticket?.vehicle_reg || '',
            'Net Mass (t)': (Number(c.net_mass_kg || 0) / 1000).toFixed(2),
            Invoice: c.invoice_number || '',
            Waybill: c.waybill_reference || '',
            Currency: c.currency_code,
            Amount: Number(c.calculated_amount || 0),
            'Sage Charge': Number(recon?.charge_allocated || 0),
            'Sage Paid': Number(recon?.payment_allocated || 0),
            'Sage Status': recon?.reconciliation_status || 'awaiting_sage_charge',
            Status: c.status,
            'Control Flags': flags.map((f) => f.label).join('; '),
          };
        })
      ),
      'Inbound Transport Claims'
    );
    XLSX.writeFile(wb, `Hyperfeeds-Inbound-Transport-Audit_${format(new Date(), 'yyyy-MM-dd')}.xlsx`);
  };

  return (
    <div className="-mx-4 -mt-4 -mb-6 flex min-h-[calc(100vh-4rem)] flex-col bg-gradient-to-br from-[#c6d4e3] via-[#d2dfec] to-[#bfcfe0] pb-8 sm:-mx-6 sm:-mt-6">
      {/* 1. Executive Dark Navy-to-Teal Control Header */}
      <header className="relative overflow-hidden bg-gradient-to-br from-[#07111f] via-[#0b1c31] to-[#0d2e3d] text-white shadow-md">
        <div className="pointer-events-none absolute -right-24 -top-24 h-60 w-60 rounded-full bg-teal-400/15 blur-3xl" />
        <div className="relative mx-auto max-w-[1600px] px-4 py-3.5 sm:px-6">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded border border-teal-400/35 bg-teal-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.16em] text-teal-300">
                  Freight &amp; Payment Control
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/10 px-2 py-0.5 text-[10px] font-semibold text-slate-200">
                  <ShieldCheck className="h-3 w-3 text-teal-300" /> Weighbridge → GRN → Admin → Sage PostAP
                </span>
              </div>
              <h1 className="mt-1 text-lg font-extrabold tracking-tight text-white">
                Inbound Transport Costs &amp; Anti-Fraud Audit
              </h1>
              <p className="text-[11px] text-slate-300/80">
                Verify hired carrier claims against weighbridge evidence, flag rate spikes &amp; duplicates, and confirm Sage payments.
              </p>
            </div>

            {/* 5 Executive Frosted KPI Tiles */}
            <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-5 xl:max-w-3xl">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('claims');
                  setStatusFilter('draft');
                }}
                className="rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2 text-left transition hover:border-amber-400/40 hover:bg-white/[0.1]"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">Drafts</span>
                <p className="mt-0.5 font-mono text-lg font-extrabold text-amber-300">{stats.draftCount}</p>
                <p className="truncate font-mono text-[10px] text-slate-300/80">{money(stats.draftValue)}</p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab('claims');
                  setStatusFilter('submitted');
                }}
                className="rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2 text-left transition hover:border-sky-400/40 hover:bg-white/[0.1]"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">Awaiting Admin</span>
                <p className="mt-0.5 font-mono text-lg font-extrabold text-sky-300">{stats.submittedCount}</p>
                <p className="truncate font-mono text-[10px] text-slate-300/80">{money(stats.submittedValue)}</p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab('claims');
                  setStatusFilter('approved');
                }}
                className="rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2 text-left transition hover:border-emerald-400/40 hover:bg-white/[0.1]"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">Approved Unpaid</span>
                <p className="mt-0.5 font-mono text-lg font-extrabold text-emerald-300">{stats.approvedUnpaidCount}</p>
                <p className="truncate font-mono text-[10px] text-slate-300/80">
                  {money(stats.unpaidValue)}{stats.overdueUnpaid > 0 ? ` · ${stats.overdueUnpaid} >14d` : ''}
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab('claims');
                  setStatusFilter('paid');
                }}
                className="rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2 text-left transition hover:border-teal-400/40 hover:bg-white/[0.1]"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">Paid in Sage</span>
                <p className="mt-0.5 font-mono text-lg font-extrabold text-teal-300">{money(stats.paidValue)}</p>
                <p className="truncate text-[10px] text-slate-300/80">{stats.paidCount} matched</p>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('exceptions')}
                className="rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2 text-left transition hover:border-rose-400/50 hover:bg-white/[0.1]"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">Control Alerts</span>
                <p
                  className={`mt-0.5 font-mono text-lg font-extrabold ${
                    stats.highAlerts > 0 ? 'text-rose-300' : stats.totalAlerts > 0 ? 'text-amber-300' : 'text-teal-300'
                  }`}
                >
                  {stats.totalAlerts}
                </p>
                <p className="truncate text-[10px] text-slate-300/80">{stats.highAlerts} high risk</p>
              </button>
            </div>

            {/* Clean High-Contrast Action Buttons */}
            <div className="flex flex-wrap items-center gap-1.5">
              {canConfigureTransporters && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowTransporterSetup(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-teal-400 px-3 py-2 text-xs font-extrabold text-slate-950 transition hover:bg-teal-300"
                  >
                    <Truck className="h-3.5 w-3.5" /> Set Up Carrier
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowTransporter(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/20 bg-white/10 px-2.5 py-2 text-xs font-semibold text-white transition hover:bg-white/20"
                  >
                    <Plus className="h-3.5 w-3.5 text-teal-300" /> Quick Add
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={exportClaimsExcel}
                className="inline-flex items-center gap-1 rounded-lg border border-white/20 bg-white/10 px-2.5 py-2 text-xs font-semibold text-white transition hover:bg-white/20"
                title="Export Excel Audit Report"
              >
                <Download className="h-3.5 w-3.5 text-amber-300" />
              </button>
              <button
                type="button"
                onClick={() => void fetchData(false)}
                disabled={refreshing}
                className="inline-flex items-center gap-1 rounded-lg border border-white/20 bg-white/10 px-2.5 py-2 text-xs font-semibold text-white transition hover:bg-white/20 disabled:opacity-50"
                title="Refresh"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-4 px-4 pt-4 sm:px-6">
        {error && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
              {error}
            </span>
            <button type="button" onClick={() => setError(null)} className="text-rose-500 hover:text-rose-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* 2. Dark Navy Navigation Tabs */}
        <div className="flex flex-col gap-2.5 rounded-xl border border-slate-300/85 bg-[#0d1f35] p-2 text-white shadow-sm lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-1" role="tablist">
            {[
              { key: 'claims' as const, label: 'Transport Claims', icon: ReceiptText, badge: claims.length },
              { key: 'accounts' as const, label: 'Transporter Accounts', icon: Truck, badge: transporters.length },
              { key: 'sage-history' as const, label: 'Sage PostAP History', icon: Landmark, badge: sageEntries.length },
              {
                key: 'exceptions' as const,
                label: 'Exceptions & Anti-Fraud',
                icon: ShieldAlert,
                badge: dbExceptionCounts.total,
                alert: dbExceptionCounts.high > 0,
              },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.key)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    active ? 'bg-teal-400 text-slate-950 shadow-xs' : 'text-slate-200 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                  {tab.badge > 0 && (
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

          {activeTab === 'claims' && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={transporterFilter}
                onChange={(e) => setTransporterFilter(e.target.value)}
                className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-semibold text-white [&>option]:text-slate-900"
              >
                <option value="">All transporters</option>
                {transporters.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.transporter_code})
                  </option>
                ))}
              </select>
              <div className="relative w-full sm:w-56">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search claim, GRN, truck..."
                  className="w-full rounded-lg border border-white/15 bg-white/10 py-1.5 pl-8 pr-3 text-xs text-white placeholder:text-slate-400 focus:border-teal-400 focus:outline-none"
                />
              </div>
            </div>
          )}
        </div>

        {/* TAB 1: TRANSPORT CLAIMS */}
        {activeTab === 'claims' && (
          <section className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-[0_10px_26px_-12px_rgba(10,25,43,0.22)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-[#e6eef7] px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-1 text-[11px] font-bold">
                {(
                  [
                    { k: 'all', l: `All (${claims.length})` },
                    { k: 'draft', l: `Draft (${stats.draftCount})` },
                    { k: 'submitted', l: `Awaiting Admin (${stats.submittedCount})` },
                    { k: 'approved', l: `Approved Unpaid (${stats.approvedUnpaidCount})` },
                    { k: 'paid', l: `Paid (${stats.paidCount})` },
                    {
                      k: 'flagged',
                      l: `Flagged (${claims.filter((c) => (riskFlagsByClaimId.get(c.id) || []).length > 0).length})`,
                    },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.k}
                    type="button"
                    onClick={() => setStatusFilter(f.k)}
                    className={`rounded-md px-2.5 py-1 transition ${
                      statusFilter === f.k
                        ? 'bg-[#0d1f35] text-white shadow-2xs'
                        : 'text-slate-600 hover:bg-white hover:text-slate-900'
                    }`}
                  >
                    {f.l}
                  </button>
                ))}
              </div>
              <span className="text-[11px] font-medium text-slate-500">
                Showing <strong>{filteredClaims.length}</strong> claim{filteredClaims.length === 1 ? '' : 's'}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-[#edf3fa] text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-3.5 py-2.5">Claim &amp; Supplier Doc</th>
                    <th className="px-3.5 py-2.5">Delivery Evidence</th>
                    <th className="px-3.5 py-2.5">Transporter</th>
                    <th className="px-3.5 py-2.5 text-right">Amount</th>
                    <th className="px-3.5 py-2.5">Control &amp; Risk Signals</th>
                    <th className="px-3.5 py-2.5">Sage Payment Chain</th>
                    <th className="px-3.5 py-2.5">Status</th>
                    <th className="px-3.5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80">
                  {loading ? (
                    <tr>
                      <td colSpan={8} className="py-16 text-center text-slate-400">
                        <Loader2 className="mx-auto h-5 w-5 animate-spin text-teal-600" />
                      </td>
                    </tr>
                  ) : filteredClaims.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-14 text-center text-slate-400">
                        No inbound transport claims match this filter.
                      </td>
                    </tr>
                  ) : (
                    filteredClaims.map((claim) => {
                      const ticket = ticketById.get(claim.weigh_bridge_ticket_id);
                      const grn = grnById.get(claim.grn_id);
                      const recon = reconByClaimId.get(claim.id);
                      const chainState = recon?.reconciliation_status || 'awaiting_sage_charge';
                      const flags = riskFlagsByClaimId.get(claim.id) || [];
                      const hasDoc = Boolean(claim.invoice_number || claim.waybill_reference);
                      return (
                        <tr
                          key={claim.id}
                          className="odd:bg-[#f9fbfd] even:bg-[#eff5fb] transition hover:bg-teal-50/50"
                        >
                          <td className="px-3.5 py-2.5">
                            <span className="block font-mono font-extrabold text-slate-900">
                              {claim.claim_number}
                            </span>
                            {hasDoc ? (
                              <span className="mt-0.5 inline-flex items-center gap-1 font-mono text-[10.5px] font-semibold text-teal-800">
                                <FileText className="h-3 w-3" />
                                {claim.invoice_number || claim.waybill_reference}
                              </span>
                            ) : (
                              <span className="mt-0.5 block text-[10.5px] font-semibold text-amber-700">
                                No invoice / waybill attached
                              </span>
                            )}
                          </td>

                          <td className="px-3.5 py-2.5">
                            <div className="flex items-center gap-1.5">
                              {ticket ? (
                                <Link
                                  to={`/weigh-bridge?ticketId=${encodeURIComponent(ticket.id)}`}
                                  className="inline-flex items-center gap-1 font-mono font-bold text-slate-900 hover:text-teal-700 hover:underline"
                                >
                                  <Scale className="h-3 w-3 text-slate-400" />
                                  {ticket.ticket_no}
                                </Link>
                              ) : (
                                <span className="font-medium text-slate-700">Weighbridge ticket</span>
                              )}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-500">
                              {grn ? (
                                <Link
                                  to={`/goods-received?grnId=${encodeURIComponent(grn.id)}`}
                                  className="font-mono hover:text-teal-700 hover:underline"
                                >
                                  {grn.manual_grv_number || grn.grn_number}
                                </Link>
                              ) : (
                                <span>Linked GRN</span>
                              )}
                              <span>·</span>
                              <span className="font-mono font-semibold text-slate-700">
                                {ticket?.vehicle_reg || 'No reg'}
                              </span>
                            </div>
                          </td>

                          <td className="px-3.5 py-2.5">
                            <span className="block font-bold text-slate-900">
                              {claim.inbound_transporters?.name || '—'}
                            </span>
                            <span className="font-mono text-[10.5px] text-slate-500">
                              {claim.inbound_transporters?.sage_supplier_account ||
                                claim.inbound_transporters?.transporter_code ||
                                'Unmapped'}
                            </span>
                          </td>

                          <td className="px-3.5 py-2.5 text-right">
                            <span className="block font-mono text-sm font-extrabold text-slate-900">
                              {money(Number(claim.calculated_amount), claim.currency_code)}
                            </span>
                            <span className="block font-mono text-[10px] text-slate-500">
                              {(Number(claim.net_mass_kg || 0) / 1000).toFixed(2)} t ·{' '}
                              {claim.pricing_basis === 'flat' ? 'Flat' : `${money(Number(claim.rate_per_tonne), claim.currency_code)}/t`}
                            </span>
                          </td>

                          <td className="px-3.5 py-2.5">
                            {flags.length === 0 ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                                <CheckCircle2 className="h-3 w-3" /> Clear
                              </span>
                            ) : (
                              <div className="flex flex-wrap gap-1">
                                {flags.map((f) => (
                                  <span
                                    key={f.code}
                                    title={f.detail}
                                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                      f.severity === 'high'
                                        ? 'border-rose-300 bg-rose-50 text-rose-700'
                                        : 'border-amber-300 bg-amber-50 text-amber-800'
                                    }`}
                                  >
                                    <AlertTriangle className="h-2.5 w-2.5" />
                                    {f.label}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>

                          <td className="px-3.5 py-2.5">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                chainState === 'paid'
                                  ? 'border-teal-200 bg-teal-50 text-teal-800'
                                  : chainState === 'part_paid'
                                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                                    : chainState === 'awaiting_payment'
                                      ? 'border-sky-200 bg-sky-50 text-sky-800'
                                      : 'border-slate-200 bg-white text-slate-600'
                              }`}
                            >
                              {chainState === 'awaiting_sage_charge'
                                ? 'Awaiting Sage charge'
                                : chainState === 'awaiting_payment'
                                  ? 'Charge matched'
                                  : chainState === 'part_paid'
                                    ? 'Part-paid in Sage'
                                    : 'Paid in Sage'}
                            </span>
                            <span className="mt-0.5 block font-mono text-[10.5px] text-slate-500">
                              Paid: {money(Number(recon?.payment_allocated || 0), claim.currency_code)}
                            </span>
                          </td>

                          <td className="px-3.5 py-2.5">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold capitalize ${
                                statusStyle[claim.status] || statusStyle.draft
                              }`}
                            >
                              {claim.status}
                            </span>
                            {claim.review_note && (
                              <span
                                className="mt-0.5 block max-w-36 truncate text-[10px] text-rose-700"
                                title={claim.review_note}
                              >
                                {claim.review_note}
                              </span>
                            )}
                          </td>

                          <td className="px-3.5 py-2.5">
                            <div className="flex justify-end gap-1.5">
                              {canPrepare && ['draft', 'rejected'].includes(claim.status) && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => openDocAttach(claim)}
                                    className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                                  >
                                    <FileText className="h-3 w-3" /> {hasDoc ? 'Edit Doc' : 'Attach Doc'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={saving}
                                    onClick={() => void handleSubmitClaim(claim)}
                                    className="inline-flex items-center gap-1 rounded-md border border-sky-300 bg-sky-50 px-2 py-1 text-[11px] font-bold text-sky-800 hover:bg-sky-100"
                                  >
                                    <Send className="h-3 w-3" /> Submit
                                  </button>
                                </>
                              )}
                              {canReview && claim.status === 'submitted' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReviewingClaim(claim);
                                    setReviewNote('');
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-700"
                                >
                                  <ShieldCheck className="h-3 w-3" /> Review
                                </button>
                              )}
                              {canReview && ['approved', 'paid'].includes(claim.status) && (
                                <button
                                  type="button"
                                  onClick={() => setReconcileClaim(claim)}
                                  className="inline-flex items-center gap-1 rounded-md border border-teal-300 bg-teal-50 px-2.5 py-1 text-[11px] font-bold text-teal-800 hover:bg-teal-100"
                                >
                                  <Link2 className="h-3 w-3" /> Reconcile
                                </button>
                              )}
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

        {/* TAB 2: TRANSPORTER ACCOUNTS */}
        {activeTab === 'accounts' && (
          <div id="transporter-accounts-panel" role="tabpanel">
            <TransporterAccounts
              transporters={transporters}
              claims={claims}
              rateCards={rateCards}
              saving={saving}
              onAddRate={addRateCard}
            />
          </div>
        )}

        {/* TAB 3: SAGE HISTORY */}
        {activeTab === 'sage-history' && (
          <div id="sage-history-panel" role="tabpanel">
            <SageTransportHistory />
          </div>
        )}

        {/* TAB 4: EXCEPTIONS & ANTI-FRAUD */}
        {activeTab === 'exceptions' && (
          <div id="transport-exceptions-panel" role="tabpanel">
            <TransportExceptionsPanel
              onCountChange={(total, high) => setDbExceptionCounts({ total, high })}
            />
          </div>
        )}
      </main>

      {/* Attach Invoice / Waybill Modal */}
      {docEditClaim && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-2xl">
            <div className="flex items-center justify-between bg-gradient-to-r from-[#07111f] via-[#0c2036] to-[#0f3443] px-5 py-4 text-white">
              <div>
                <h2 className="text-base font-extrabold text-white">
                  Attach Carrier Document · {docEditClaim.claim_number}
                </h2>
                <p className="text-xs text-slate-300">
                  {docEditClaim.inbound_transporters?.name} ·{' '}
                  {money(Number(docEditClaim.calculated_amount), docEditClaim.currency_code)} (Amount locked to GRN)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDocEditClaim(null)}
                className="rounded-lg border border-white/15 bg-white/10 p-1.5 text-slate-200 hover:bg-white/20"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-5 text-xs">
              <div>
                <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">
                  Supplier Invoice Number
                </label>
                <input
                  value={docForm.invoice}
                  onChange={(e) => setDocForm({ ...docForm, invoice: e.target.value })}
                  placeholder="e.g. INV-004812"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-semibold"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">
                  Waybill / POD Reference
                </label>
                <input
                  value={docForm.waybill}
                  onChange={(e) => setDocForm({ ...docForm, waybill: e.target.value })}
                  placeholder="e.g. WB-7741"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-semibold"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">
                  Supporting Remarks (Optional)
                </label>
                <textarea
                  rows={2}
                  value={docForm.notes}
                  onChange={(e) => setDocForm({ ...docForm, notes: e.target.value })}
                  placeholder="Route details, agreed flat rate confirmation..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setDocEditClaim(null)}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveDocuments(false)}
                className="rounded-lg border border-teal-300 bg-teal-50 px-3.5 py-2 text-xs font-bold text-teal-900 hover:bg-teal-100 disabled:opacity-60"
              >
                Save Document Only
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveDocuments(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-4 py-2 text-xs font-bold text-white hover:bg-teal-700 disabled:opacity-60"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <Send className="h-3.5 w-3.5" /> Save &amp; Submit to Admin
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modern Admin Review Modal (replaces window.prompt) */}
      {reviewingClaim && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-2xl">
            <div className="flex items-center justify-between bg-gradient-to-r from-[#07111f] via-[#0c2036] to-[#0f3443] px-5 py-4 text-white">
              <div>
                <h2 className="text-base font-extrabold text-white">
                  Admin Control Review · {reviewingClaim.claim_number}
                </h2>
                <p className="text-xs text-slate-300">
                  Verify weighbridge evidence, carrier invoice, and rate reasonableness before approval
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewingClaim(null)}
                className="rounded-lg border border-white/15 bg-white/10 p-1.5 text-slate-200 hover:bg-white/20"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5 text-xs">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <span className="text-[10px] font-bold uppercase text-slate-400">Transporter</span>
                  <p className="mt-0.5 font-bold text-slate-900">{reviewingClaim.inbound_transporters?.name}</p>
                  <p className="font-mono text-[10.5px] text-slate-500">
                    {reviewingClaim.inbound_transporters?.sage_supplier_account || 'Not mapped'}
                  </p>
                </div>
                <div className="rounded-xl border border-teal-200 bg-teal-50 p-3">
                  <span className="text-[10px] font-bold uppercase text-teal-700">Claim Amount</span>
                  <p className="mt-0.5 font-mono text-base font-black text-teal-900">
                    {money(Number(reviewingClaim.calculated_amount), reviewingClaim.currency_code)}
                  </p>
                  <p className="text-[10.5px] text-teal-700">
                    Median:{' '}
                    {transporterMedianById.get(reviewingClaim.transporter_id)
                      ? money(transporterMedianById.get(reviewingClaim.transporter_id)!, reviewingClaim.currency_code)
                      : 'First claim'}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <span className="text-[10px] font-bold uppercase text-slate-400">Invoice / Waybill</span>
                  <p className="mt-0.5 font-mono font-bold text-slate-900">
                    {reviewingClaim.invoice_number || reviewingClaim.waybill_reference || 'None'}
                  </p>
                  <p className="font-mono text-[10.5px] text-slate-500">
                    {(Number(reviewingClaim.net_mass_kg || 0) / 1000).toFixed(2)} t net
                  </p>
                </div>
              </div>

              {(riskFlagsByClaimId.get(reviewingClaim.id) || []).length > 0 && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3">
                  <p className="mb-1.5 flex items-center gap-1.5 text-xs font-extrabold text-rose-800">
                    <AlertTriangle className="h-4 w-4" /> Control Alerts Flagged on This Claim
                  </p>
                  <ul className="space-y-1 text-[11px] text-rose-800">
                    {(riskFlagsByClaimId.get(reviewingClaim.id) || []).map((f) => (
                      <li key={f.code}>
                        • <strong>{f.label}:</strong> {f.detail}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <label className="mb-1 block font-bold uppercase tracking-wider text-slate-500">
                  Admin Review Note (Required if Returning)
                </label>
                <textarea
                  rows={2}
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                  placeholder="Optional approval note, or reason for returning to Raw Materials..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setReviewingClaim(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleReviewDecision(false)}
                className="rounded-lg border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-60"
              >
                Return Claim
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleReviewDecision(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <CheckCircle2 className="h-3.5 w-3.5" /> Approve Claim
              </button>
            </div>
          </div>
        </div>
      )}

      <TransporterSetupDialog
        open={showTransporterSetup}
        saving={saving}
        onClose={() => setShowTransporterSetup(false)}
        onSave={createTransporterMaster}
      />

      {showTransporter && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-2xl">
            <div className="flex items-center justify-between bg-gradient-to-r from-[#07111f] via-[#0c2036] to-[#0f3443] px-5 py-4 text-white">
              <h2 className="font-bold text-white">Quick Add Transporter</h2>
              <button onClick={() => setShowTransporter(false)} className="text-slate-300 hover:text-white" title="Close">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-3 p-5 text-xs">
              <label className="block font-bold uppercase text-slate-500">
                Code
                <input
                  value={transporterForm.code}
                  onChange={(e) => setTransporterForm({ ...transporterForm, code: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                  placeholder="e.g. LUL0001"
                />
              </label>
              <label className="block font-bold uppercase text-slate-500">
                Transporter Name
                <input
                  value={transporterForm.name}
                  onChange={(e) => setTransporterForm({ ...transporterForm, name: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </label>
              <label className="block font-bold uppercase text-slate-500">
                Default Currency
                <select
                  value={transporterForm.currency}
                  onChange={(e) => setTransporterForm({ ...transporterForm, currency: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                >
                  <option>USD</option>
                  <option>ZIG</option>
                  <option>ZAR</option>
                </select>
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                onClick={() => setShowTransporter(false)}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700"
              >
                Cancel
              </button>
              <button
                onClick={() => void addTransporter()}
                disabled={saving}
                className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-bold text-white hover:bg-teal-700 disabled:opacity-60"
              >
                Add Transporter
              </button>
            </div>
          </div>
        </div>
      )}

      {reconcileClaim && (
        <TransportClaimReconciliationDialog
          claim={reconcileClaim}
          evidence={{
            ticketNo: ticketById.get(reconcileClaim.weigh_bridge_ticket_id)?.ticket_no,
            grnNumber: grnById.get(reconcileClaim.grn_id)?.grn_number,
            manualGrvNumber: grnById.get(reconcileClaim.grn_id)?.manual_grv_number,
          }}
          reconciliation={reconByClaimId.get(reconcileClaim.id)}
          entries={sageEntries}
          chargeAllocations={chargeAllocations}
          paymentAllocations={paymentAllocations}
          onClose={() => setReconcileClaim(null)}
          onSaved={async () => {
            await fetchData(false);
            setReconcileClaim(null);
          }}
        />
      )}
    </div>
  );
}
