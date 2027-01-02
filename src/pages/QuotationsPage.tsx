import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  DollarSign,
  FileText,
  Landmark,
  Layers,
  Loader2,
  Lock,
  MessageSquare,
  Package,
  Pencil,
  Phone,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Truck,
  UserRound,
  Users,
  Wheat,
  X,
} from 'lucide-react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import QuotationPrintModal, {
  DEFAULT_BANKING_DETAILS,
  normalizeQuotationCurrency,
  shareQuotationPdfOnWhatsApp,
  type PrintableQuotation,
  type QuotationBankingDetails,
  type QuotationLineItem,
} from '../components/crm/QuotationPrintModal';
import MerchandiserIdentityGate, { useActiveMerchandiser } from '../components/crm/MerchandiserIdentityGate';
import { ensurePackSizeInDescription } from '../lib/finishedGoodDescription';

interface CatalogItem {
  key: string;
  item_code: string;
  description: string;
  category: 'Chicks' | 'Finished Feeds' | 'Equipment & Vet Meds';
  unit: string;
  formulation_id: string | null;
  default_price?: number;
}

interface CrmCustomerRow {
  id: string;
  legal_name: string;
  trading_name: string | null;
  sage_customer_code: string | null;
  primary_phone: string | null;
  account_balance: number | null;
  credit_limit: number | null;
  on_hold: boolean;
}

interface QuotationRecord extends PrintableQuotation {
  customer_id: string | null;
  rep_id: string | null;
  status: string;
  credit_check_status: string;
  credit_override_reason?: string | null;
  discount_pct: number;
  valid_until?: string | null;
  revision: number;
  sage_quote_id?: number | null;
  sage_quote_number?: string | null;
  sage_sync_status?: 'not_queued' | 'pending' | 'synced' | 'failed' | string | null;
  sage_sync_message?: string | null;
  sage_synced_at?: string | null;
}

interface DraftLine {
  rowKey: string;
  formulation_id: string | null;
  item_code: string;
  description: string;
  quantity_raw: string;
  unit: string;
  unit_price_raw: string;
  discount_amount_raw: string;
  discount_pct_raw: string;
  vat_pct_raw: string;
  is_custom?: boolean;
}

const PRICE_MEMORY_STORAGE_KEY = 'hyperfeeds_quote_price_memory_v1';

// Seeded from actual Hyperfeeds official quotation prices + equipment/vet catalog
const SEED_PRICES: Record<string, number> = {
  DOC: 0.96,
  BSC50: 36.0,
  BGP50: 35.0,
  BFP50: 34.0,
  STRINT100: 3.0,
  STRESS100: 3.0,
  STR100: 3.0,
  TF3: 2.0,
  TF6: 3.5,
  TF8: 5.0,
  WF3: 2.0,
  WF6: 3.5,
  WF9: 5.0,
  ASHO100: 4.0,
};

const STATIC_SALES_ITEMS: Omit<CatalogItem, 'key'>[] = [
  // Chicks
  { item_code: 'DOC', description: 'Day Old Broiler Chicks', category: 'Chicks', unit: '', formulation_id: null, default_price: 0.96 },
  { item_code: 'DOCL', description: 'Day Old Layer Chicks', category: 'Chicks', unit: '', formulation_id: null },
  { item_code: 'DOCRR', description: 'Day Old Road Runner Chicks', category: 'Chicks', unit: '', formulation_id: null },
  // Vet Meds & Supplements
  { item_code: 'STRINT100', description: 'Stress Pack 100g', category: 'Equipment & Vet Meds', unit: '', formulation_id: null, default_price: 3.0 },
  { item_code: 'STRESS100', description: 'Stressmix 100g', category: 'Equipment & Vet Meds', unit: '', formulation_id: null, default_price: 3.0 },
  { item_code: 'STR100', description: "Irvine's Stressmix 100g", category: 'Equipment & Vet Meds', unit: '', formulation_id: null, default_price: 3.0 },
  { item_code: 'STR1000', description: 'Stressmix 1kg', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'STRW100', description: 'Stresswin 100g', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'ASHO100', description: 'Ashoxy 20% 100g', category: 'Equipment & Vet Meds', unit: '', formulation_id: null, default_price: 4.0 },
  { item_code: 'ASHO25', description: 'Ashoxy 20% 25g', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'ASHOC100', description: 'Ashoxy Chick 100g', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'ASHOE100', description: 'Ashoxy Egg 100g', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'ASHOLA', description: 'Ashoxy 20% LA 100ml', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'ASH10', description: 'Ashoxy 10% 100ml', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'NILFOR500', description: 'Nilzash Forte Suspension 500ml', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  // Poultry Equipment
  { item_code: 'TF3', description: 'Tube Feeder 3kg', category: 'Equipment & Vet Meds', unit: '', formulation_id: null, default_price: 2.0 },
  { item_code: 'TF6', description: 'Tube Feeder 6kg', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'TF8', description: 'Tube Feeder 8kg', category: 'Equipment & Vet Meds', unit: '', formulation_id: null, default_price: 5.0 },
  { item_code: 'TF9', description: 'Tube Feeder 9kg', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'TF12', description: 'Tube Feeder 12kg', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'WF2', description: 'Water Font 2L', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'WF3', description: 'Water Font 3L', category: 'Equipment & Vet Meds', unit: '', formulation_id: null, default_price: 2.0 },
  { item_code: 'WF4', description: 'Water Font 4L', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'WF6', description: 'Water Font 6L', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'WF9', description: 'Water Font 9L', category: 'Equipment & Vet Meds', unit: '', formulation_id: null, default_price: 5.0 },
  { item_code: 'WF10', description: 'Water Font 10L', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'WF11', description: 'Water Font 11L', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
  { item_code: 'LH', description: 'Lamp Holder', category: 'Equipment & Vet Meds', unit: '', formulation_id: null },
];

interface SavedInProgressQuotationDraft {
  editingId: string | null;
  customerMode: 'walkin' | 'account';
  selectedCustomerId: string;
  customerSearch: string;
  customerName: string;
  customerPhone: string;
  customerVat: string;
  customerBp: string;
  shipTo: string;
  accountCode: string;
  quoteDate: string;
  validUntil: string;
  currency: 'USD' | 'ZWG';
  selectedPriceListId: number;
  orderRef: string;
  deliveryNoteRef: string;
  invoiceRef: string;
  notes: string;
  banking: QuotationBankingDetails;
  draftLines: DraftLine[];
  savedAt: string;
  summary: {
    customerLabel: string;
    lineCount: number;
    totalAmount: number;
  };
}

function makeEmptyDraftLine(isCustom = false, initialDescription = ''): DraftLine {
  return {
    rowKey: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    formulation_id: null,
    item_code: isCustom ? 'CUSTOM' : '',
    description: initialDescription,
    quantity_raw: '',
    unit: '',
    unit_price_raw: '',
    discount_amount_raw: '',
    discount_pct_raw: '0',
    vat_pct_raw: '0',
    is_custom: isCustom,
  };
}

function stripLeadingZerosInCode(val: string): string {
  return val.toLowerCase().replace(/([a-z]+)0+(\d+)/g, '$1$2');
}

function fmtCurrency(val: number | null | undefined, cur = 'USD'): string {
  const normalized = normalizeQuotationCurrency(cur);
  return `${normalized} ${Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function safeDateDisplay(val?: string | null): string {
  if (!val) return '—';
  const d = new Date(val.length === 10 ? `${val}T00:00:00` : val);
  if (!Number.isFinite(d.getTime())) return '—';
  return format(d, 'dd MMM yyyy');
}

function safeTimeDisplay(val?: string | null): string {
  if (!val || val.length <= 10) return '';
  const d = new Date(val);
  if (!Number.isFinite(d.getTime())) return '';
  return format(d, 'HH:mm');
}

export default function QuotationsPage() {
  const { user, profile } = useAuth();
  const { requiresGate, activeMerchandiserLabel } = useActiveMerchandiser();
  const role = String(profile?.role || '').toLowerCase();
  const isAdmin = role === 'admin' || role === 'administrator';
  const isFinanceOrAdmin = ['admin', 'administrator', 'md', 'managing_director', 'finance', 'accountant'].includes(role);
  const isMerchandiserOnly = role === 'merchandiser' || String(user?.email || '').trim().toLowerCase() === 'crm@hyperfeeds.co.zw';

  const [quotations, setQuotations] = useState<QuotationRecord[]>([]);
  const [customers, setCustomers] = useState<CrmCustomerRow[]>([]);
  const [feedProducts, setFeedProducts] = useState<Array<{ id: string; code: string; name: string; sage_code: string | null }>>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Filters
  const [tabFilter, setTabFilter] = useState<'all' | 'mine' | 'approved' | 'converted' | 'pending_credit_approval'>('all');
  const [search, setSearch] = useState('');

  // Print Modal
  const [printQuote, setPrintQuote] = useState<PrintableQuotation | null>(null);
  // Delete Confirmation Modal
  const [deleteTarget, setDeleteTarget] = useState<QuotationRecord | null>(null);
  const [deletingQuote, setDeletingQuote] = useState(false);
  // Convert-to-Dispatch Confirmation Modal
  const [dispatchTarget, setDispatchTarget] = useState<QuotationRecord | null>(null);
  const [queueingSageQuoteId, setQueueingSageQuoteId] = useState<string | null>(null);

  // Create / Edit Modal
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [customerMode, setCustomerMode] = useState<'walkin' | 'account'>('walkin');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerVat, setCustomerVat] = useState('');
  const [customerBp, setCustomerBp] = useState('');
  const [shipTo, setShipTo] = useState('');
  const [accountCode, setAccountCode] = useState('GRA0001');
  const [quoteDate, setQuoteDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [validUntil, setValidUntil] = useState(() => new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
  const [currency, setCurrency] = useState<'USD' | 'ZWG'>('USD');
  const [usdToZwgRate, setUsdToZwgRate] = useState<number>(35.0);
  const [convertingQuoteId, setConvertingQuoteId] = useState<string | null>(null);
  const [sagePrices, setSagePrices] = useState<
    Array<{
      price_list_id: number;
      price_list_name: string;
      item_code: string;
      description: string | null;
      excl_price: number;
      incl_price: number;
      currency: string;
    }>
  >([]);
  const [selectedPriceListId, setSelectedPriceListId] = useState<number>(30); // Default: Sage 30 = USD
  const [orderRef, setOrderRef] = useState('');
  const [deliveryNoteRef, setDeliveryNoteRef] = useState('');
  const [invoiceRef, setInvoiceRef] = useState('');
  const [notes, setNotes] = useState('');
  const [showBankEditor, setShowBankEditor] = useState(false);
  const [banking, setBanking] = useState<QuotationBankingDetails>(DEFAULT_BANKING_DETAILS);

  const [draftLines, setDraftLines] = useState<DraftLine[]>(() => [makeEmptyDraftLine()]);
  const [openCatalogRowKey, setOpenCatalogRowKey] = useState<string | null>(null);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogCategory, setCatalogCategory] = useState<'All' | 'Finished Feeds' | 'Chicks' | 'Equipment & Vet Meds'>('All');
  const [catalogPricedOnly, setCatalogPricedOnly] = useState(true);

  // Persistent In-Progress Draft (survives tab close, refresh, and logout/login)
  const draftStorageKey = useMemo(() => {
    const identity = (activeMerchandiserLabel || user?.id || profile?.email || 'default')
      .toLowerCase()
      .replace(/[^a-z0-9@._-]+/g, '_');
    return `plantcontrol_quotation_in_progress_draft_v1:${identity}`;
  }, [activeMerchandiserLabel, user?.id, profile?.email]);

  const [inProgressDraft, setInProgressDraft] = useState<SavedInProgressQuotationDraft | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(draftStorageKey);
      if (!raw) {
        setInProgressDraft(null);
        return;
      }
      const parsed = JSON.parse(raw) as SavedInProgressQuotationDraft;
      if (parsed && Array.isArray(parsed.draftLines) && parsed.summary) {
        setInProgressDraft(parsed);
      } else {
        setInProgressDraft(null);
      }
    } catch {
      setInProgressDraft(null);
    }
  }, [draftStorageKey]);

  const clearInProgressDraft = useCallback(() => {
    try {
      localStorage.removeItem(draftStorageKey);
    } catch {
      /* ignore storage errors */
    }
    setInProgressDraft(null);
  }, [draftStorageKey]);

  const resumeInProgressDraft = useCallback(() => {
    if (!inProgressDraft) return;
    setEditingId(inProgressDraft.editingId || null);
    setCustomerMode(inProgressDraft.customerMode || 'walkin');
    setSelectedCustomerId(inProgressDraft.selectedCustomerId || '');
    setCustomerSearch(inProgressDraft.customerSearch || '');
    setCustomerName(inProgressDraft.customerName || '');
    setCustomerPhone(inProgressDraft.customerPhone || '');
    setCustomerVat(inProgressDraft.customerVat || '');
    setCustomerBp(inProgressDraft.customerBp || '');
    setShipTo(inProgressDraft.shipTo || '');
    setAccountCode(inProgressDraft.accountCode || 'GRA0001');
    setQuoteDate(inProgressDraft.quoteDate || new Date().toISOString().slice(0, 10));
    setValidUntil(inProgressDraft.validUntil || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
    setCurrency(normalizeQuotationCurrency(inProgressDraft.currency));
    setSelectedPriceListId(inProgressDraft.selectedPriceListId || (inProgressDraft.currency === 'ZWG' ? 29 : 30));
    setOrderRef(inProgressDraft.orderRef || '');
    setDeliveryNoteRef(inProgressDraft.deliveryNoteRef || '');
    setInvoiceRef(inProgressDraft.invoiceRef || '');
    setNotes(inProgressDraft.notes || '');
    setBanking({ ...DEFAULT_BANKING_DETAILS, ...(inProgressDraft.banking || {}) });
    setDraftLines(
      inProgressDraft.draftLines.length > 0
        ? inProgressDraft.draftLines.map((l) => ({
            rowKey: String(l?.rowKey || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
            formulation_id: l?.formulation_id ?? null,
            item_code: String(l?.item_code || ''),
            description: String(l?.description || ''),
            quantity_raw: String(l?.quantity_raw ?? ''),
            unit: String(l?.unit || ''),
            unit_price_raw: String(l?.unit_price_raw ?? ''),
            discount_amount_raw: String(l?.discount_amount_raw ?? ''),
            discount_pct_raw: String(l?.discount_pct_raw ?? '0'),
            vat_pct_raw: String(l?.vat_pct_raw ?? '0'),
            is_custom: Boolean(l?.is_custom),
          }))
        : [makeEmptyDraftLine()]
    );
    setShowForm(true);
  }, [inProgressDraft]);

  // Price memory map (code -> last unit price)
  const [priceMemory, setPriceMemory] = useState<Record<string, number>>(() => {
    try {
      const saved = localStorage.getItem(PRICE_MEMORY_STORAGE_KEY);
      return saved ? { ...SEED_PRICES, ...JSON.parse(saved) } : { ...SEED_PRICES };
    } catch {
      return { ...SEED_PRICES };
    }
  });

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [qRes, fRes, cRes, fxRes, sagePriceRes] = await Promise.all([
        supabase.from('crm_quotations').select('*').order('created_at', { ascending: false }).limit(400),
        supabase.from('formulations').select('id, code, name, sage_code').neq('status', 'archived').order('name'),
        supabase
          .from('crm_customers')
          .select('id, legal_name, trading_name, sage_customer_code, primary_phone, account_balance, credit_limit, on_hold')
          .order('legal_name')
          .limit(2000),
        supabase
          .from('usd_zig_rate_history')
          .select('rate')
          .order('effective_date', { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from('sage_selling_prices')
          .select('price_list_id, price_list_name, item_code, description, excl_price, incl_price, currency')
          .order('price_list_id', { ascending: true })
          .limit(5000),
      ]);

      let resolvedFxRate = 0;
      if (!fxRes.error && fxRes.data && Number((fxRes.data as any).rate) > 0) {
        resolvedFxRate = Number((fxRes.data as any).rate);
      }

      const sageRefPrices: Record<string, number> = {};
      if (!sagePriceRes.error && Array.isArray(sagePriceRes.data)) {
        const cleaned = (sagePriceRes.data as any[]).map((r) => ({
          price_list_id: Number(r.price_list_id),
          price_list_name: String(r.price_list_name || `List ${r.price_list_id}`),
          item_code: String(r.item_code || '').trim().toUpperCase(),
          description: r.description ? String(r.description) : null,
          excl_price: Number(r.excl_price || 0),
          incl_price: Number(r.incl_price || 0),
          currency: String(r.currency || 'USD').toUpperCase() === 'ZIG' ? 'ZWG' : String(r.currency || 'USD').toUpperCase(),
        }));
        setSagePrices(cleaned);
        const zwgByCode = new Map<string, number>();
        for (const row of cleaned) {
          if (row.price_list_id === 30 && row.incl_price > 0) {
            sageRefPrices[row.item_code] = row.incl_price;
          } else if (row.price_list_id === 29 && row.incl_price > 0) {
            zwgByCode.set(row.item_code, row.incl_price);
          }
        }
        // Derive live USD -> ZWG exchange rate from Sage price lists (29 / 30) if no manual FX row exists
        if (!(resolvedFxRate > 0)) {
          const ratios: number[] = [];
          for (const [code, usdVal] of Object.entries(sageRefPrices)) {
            const zwgVal = zwgByCode.get(code);
            if (zwgVal && usdVal > 0) {
              const r = zwgVal / usdVal;
              if (r >= 5 && r <= 200) ratios.push(r);
            }
          }
          if (ratios.length > 0) {
            ratios.sort((a, b) => a - b);
            const median = ratios[Math.floor(ratios.length / 2)];
            resolvedFxRate = Math.round(median * 100) / 100;
          }
        }
      }
      if (resolvedFxRate > 0) {
        setUsdToZwgRate(resolvedFxRate);
      }

      const custList = ((cRes.data || []) as CrmCustomerRow[]);
      setCustomers(custList);
      const custById = new Map(custList.map((c) => [c.id, c]));

      if (fRes.data) {
        // Deduplicate formulations by sage_code / code so each SKU appears cleanly once
        const seen = new Set<string>();
        const uniqueFeeds: Array<{ id: string; code: string; name: string; sage_code: string | null }> = [];
        for (const f of fRes.data as Array<{ id: string; code: string; name: string; sage_code: string | null }>) {
          const key = String(f.sage_code || f.code || f.id).trim().toUpperCase();
          if (seen.has(key)) continue;
          seen.add(key);
          uniqueFeeds.push(f);
        }
        setFeedProducts(uniqueFeeds);
      }

      if (qRes.data) {
        const recentPrices: Record<string, number> = {};
        const normalized = (qRes.data as any[]).map((raw): QuotationRecord => {
          const linkedCust = raw.customer_id ? custById.get(raw.customer_id) : undefined;
          const resolvedName =
            raw.customer_name ||
            linkedCust?.trading_name ||
            linkedCust?.legal_name ||
            'Walk-In Customer';
          const resolvedPhone = raw.customer_phone ?? linkedCust?.primary_phone ?? '';
          const resolvedAccount = raw.account_code || linkedCust?.sage_customer_code || 'GRA0001';
          const lines: QuotationLineItem[] = Array.isArray(raw.lines) ? raw.lines : [];
          for (const l of lines) {
            const codeKey = String(l.item_code || '').trim().toUpperCase();
            if (codeKey && Number(l.unit_price) > 0 && recentPrices[codeKey] === undefined) {
              recentPrices[codeKey] = Number(l.unit_price);
            }
          }
          return {
            id: raw.id,
            quote_number: raw.quote_number,
            revision: Number(raw.revision || 1),
            customer_id: raw.customer_id || null,
            customer_name: resolvedName,
            customer_phone: resolvedPhone,
            customer_vat_number: raw.customer_vat_number || '',
            customer_bp_number: raw.customer_bp_number || '',
            ship_to: raw.ship_to || resolvedName,
            account_code: resolvedAccount,
            quote_date: raw.quote_date || (raw.created_at ? String(raw.created_at).slice(0, 10) : null),
            order_reference: raw.order_reference || '',
            delivery_note_ref: raw.delivery_note_ref || '',
            invoice_ref: raw.invoice_ref || '',
            currency: normalizeQuotationCurrency(raw.currency),
            subtotal: Number(raw.subtotal || 0),
            tax_total: Number(raw.tax_total || 0),
            discount_amount: Number(raw.discount_amount || 0),
            discount_pct: Number(raw.discount_pct || 0),
            total_amount: Number(raw.total_amount || 0),
            rep_id: raw.rep_id || null,
            rep_name: raw.rep_name || 'Merchandiser',
            status: raw.status || 'approved',
            credit_check_status: raw.credit_check_status || 'passed',
            credit_override_reason: raw.credit_override_reason || null,
            valid_until: raw.valid_until || null,
            notes: raw.notes || '',
            lines,
            banking_details: raw.banking_details || DEFAULT_BANKING_DETAILS,
            created_at: raw.created_at,
            sage_quote_id: raw.sage_quote_id ?? null,
            sage_quote_number: raw.sage_quote_number || null,
            sage_sync_status: raw.sage_sync_status || 'not_queued',
            sage_sync_message: raw.sage_sync_message || null,
            sage_synced_at: raw.sage_synced_at || null,
          };
        });
        setQuotations(normalized);
        if (Object.keys(recentPrices).length > 0 || Object.keys(sageRefPrices).length > 0) {
          setPriceMemory((prev) => ({ ...sageRefPrices, ...SEED_PRICES, ...recentPrices, ...prev }));
        }
      }
    } catch (err: any) {
      toast.error(err?.message || 'Could not load quotations');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const hasPendingSage = quotations.some((q) => q.sage_sync_status === 'pending' && !q.sage_quote_number);
    if (!hasPendingSage) return;
    const timer = window.setInterval(() => {
      void loadData(true);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [quotations, loadData]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Official Sage selling-price descriptions keyed by uppercase SKU (preserves full pack sizes e.g. 50kg/25kg/10kg)
  const sageDescriptionByCode = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of sagePrices) {
      const code = String(p.item_code || '').trim().toUpperCase();
      const desc = String(p.description || '').trim();
      if (!code || !desc) continue;
      if (!map.has(code) || p.price_list_id === selectedPriceListId) {
        map.set(code, desc);
      }
    }
    return map;
  }, [sagePrices, selectedPriceListId]);

  // Unified catalog: Branch-sellable Chicks + Finished Feeds + Equipment & Vet Meds ONLY
  // (excludes internal raw materials, premixes, macro packs, maxipacks, farm-mix & free stocks).
  const unifiedCatalog = useMemo<CatalogItem[]>(() => {
    const EXCLUDED_NON_PRODUCTS = new Set([
      'DIS0001', 'DIS0002', 'CIF0001', 'SERVICE ITEM', 'BSC/50',
      'BFA P-30', 'GMP001', 'LMP002', 'MP-RRS50', 'BGF0001', 'DPR0001',
      'FFS0001', 'BFPMAX', 'BFP(FM)', 'ASHI-BH',
    ]);
    const isNonBranchSellable = (code: string, desc: string): boolean => {
      const upperCode = code.trim().toUpperCase();
      const lowerDesc = desc.toLowerCase();
      if (EXCLUDED_NON_PRODUCTS.has(upperCode)) return true;
      if (/\b(macro\s*pack|macropack|maxipack|premix|free\s*stocks?)\b/i.test(lowerDesc)) return true;
      if (/^(?:MP-|GMP|LMP)/i.test(upperCode) || /P-30$/i.test(upperCode) || /\(FM\)$/i.test(upperCode)) return true;
      // Internal raw material / premix 4-digit codes (e.g. FFS0001, MAW0001, BGF0001, DPR0001)
      if (/^[A-Z]{3}000\d$/i.test(upperCode) && !/^DOC000\d$/i.test(upperCode)) return true;
      return false;
    };
    const classifySageItem = (code: string, desc: string): CatalogItem['category'] => {
      const upperCode = code.toUpperCase();
      const lowerDesc = desc.toLowerCase();
      if (
        upperCode.startsWith('DOC') ||
        (lowerDesc.includes('day old') && lowerDesc.includes('chick'))
      ) {
        return 'Chicks';
      }
      const isVetOrEquip =
        /\b(ml|ds|tray|feeder|font|drinker|lamp|bulb|heater|crate|vaccine|oral|injection|disinfectant|clean|viracide|ashoxy|ashienro|ashiver|ashboost|ashivita|ashtyl|aliseryl|aminogrow|astrisul|bronchoheal|coliflox|coryza|cislin|dip|stress|nilzash|nobilis|limoxin|biopharm|bioprotect|bremamed|brema)\b/i.test(
          lowerDesc
        ) || /^(?:CT|TF|WF|LH|STR|STP|ASH|ALI|AMI|AST|BIO|BRO|CIS|CLE|COL|COR|DIP|IFR|LIM|NDC|NIL|VIR|BRE)/i.test(upperCode);
      if (!isVetOrEquip) {
        if (
          /\b(mash|pellets?|crumbs?|crumbls?|meal|concentrate|feed|starter|grower|finisher|layer|breeder|dairy|beef|calf|bull|cow|pig|sow|weaner|rabbit|goat|sheep|horse|duck|quail|road\s*runner|broiler|dog|scratch)\b/i.test(
            lowerDesc
          )
        ) {
          return 'Finished Feeds';
        }
      }
      return 'Equipment & Vet Meds';
    };

    const items: CatalogItem[] = [];
    const seenCodes = new Set<string>();
    const formulationByCode = new Map<string, { id: string; name: string }>();
    for (const f of feedProducts) {
      const code = String(f.sage_code || f.code).trim().toUpperCase();
      if (code && !isNonBranchSellable(code, f.name) && !formulationByCode.has(code)) {
        formulationByCode.set(code, { id: f.id, name: f.name });
      }
    }

    // 1. Chicks first
    for (const s of STATIC_SALES_ITEMS) {
      if (s.category === 'Chicks') {
        const code = s.item_code.toUpperCase();
        seenCodes.add(code);
        items.push({
          ...s,
          key: `static-${code}`,
          description: sageDescriptionByCode.get(code) || s.description,
        });
      }
    }

    // 2. Active Finished Feed formulations (excluding raw materials / premixes / macro packs)
    for (const f of feedProducts) {
      const code = String(f.sage_code || f.code).trim().toUpperCase();
      if (!code || seenCodes.has(code) || isNonBranchSellable(code, f.name)) continue;
      seenCodes.add(code);
      const fullDescription = ensurePackSizeInDescription(
        f.name,
        code,
        sageDescriptionByCode.get(code)
      );
      items.push({
        key: `feed-${f.id}`,
        item_code: code,
        description: fullDescription,
        category: 'Finished Feeds',
        unit: '',
        formulation_id: f.id,
        default_price: SEED_PRICES[code],
      });
    }

    // 3. ALL live Sage selling-price products (feeds, vet meds, chemicals, equipment)
    const sageItemEntries = Array.from(sageDescriptionByCode.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    for (const [code, sageDesc] of sageItemEntries) {
      if (!code || seenCodes.has(code) || isNonBranchSellable(code, sageDesc)) continue;
      seenCodes.add(code);
      const linkedFormulation = formulationByCode.get(code);
      const category = linkedFormulation ? 'Finished Feeds' : classifySageItem(code, sageDesc);
      const fullDescription =
        category === 'Finished Feeds'
          ? ensurePackSizeInDescription(sageDesc, code, sageDesc)
          : sageDesc;
      items.push({
        key: `sage-${code}`,
        item_code: code,
        description: fullDescription,
        category,
        unit: '',
        formulation_id: linkedFormulation?.id || null,
        default_price: SEED_PRICES[code],
      });
    }

    // 4. Remaining static fallback items if not yet in Sage price lists
    for (const s of STATIC_SALES_ITEMS) {
      if (s.category !== 'Chicks') {
        const code = s.item_code.toUpperCase();
        if (seenCodes.has(code) || isNonBranchSellable(code, s.description)) continue;
        seenCodes.add(code);
        items.push({ ...s, key: `static-${code}` });
      }
    }
    return items;
  }, [feedProducts, sageDescriptionByCode]);

  const catalogCategoryCounts = useMemo(() => {
    const counts = {
      All: unifiedCatalog.length,
      'Finished Feeds': 0,
      Chicks: 0,
      'Equipment & Vet Meds': 0,
    };
    for (const item of unifiedCatalog) {
      counts[item.category] += 1;
    }
    return counts;
  }, [unifiedCatalog]);

  const filteredCatalog = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase();
    const qNorm = stripLeadingZerosInCode(q);
    return unifiedCatalog
      .filter((c) => {
        if (catalogCategory !== 'All' && c.category !== catalogCategory) return false;
        if (!q) return true;
        return (
          c.item_code.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q) ||
          c.category.toLowerCase().includes(q) ||
          stripLeadingZerosInCode(c.item_code).includes(qNorm)
        );
      })
      .slice(0, 300);
  }, [unifiedCatalog, catalogQuery, catalogCategory]);

  const selectedCustomer = useMemo(
    () => (customerMode === 'account' && selectedCustomerId ? customers.find((c) => c.id === selectedCustomerId) || null : null),
    [customerMode, selectedCustomerId, customers]
  );

  // Live totals calculation (unit prices are VAT-inclusive "Price (In)", matching Sage 200 Evolution)
  const computedDraft = useMemo(() => {
    let subtotal = 0;
    let discountAmount = 0;
    let taxTotal = 0;
    let maxDiscPct = 0;

    const evaluated = draftLines.map((l) => {
      const qty = Math.max(0, Number(l.quantity_raw || 0));
      const price = Math.max(0, Number(l.unit_price_raw || 0));
      const rawDiscAmt = Number(l.discount_amount_raw || 0);
      const hasDiscAmt =
        String(l.discount_amount_raw || '').trim() !== '' &&
        Number.isFinite(rawDiscAmt) &&
        rawDiscAmt > 0;
      let discPerUnit = 0;
      let discPct = 0;
      if (hasDiscAmt && price > 0) {
        discPerUnit = Math.max(0, Math.min(price, rawDiscAmt));
        discPct = Math.round((discPerUnit / price) * 10000) / 100;
      } else {
        discPct = Math.max(0, Math.min(100, Number(l.discount_pct_raw || 0)));
        discPerUnit = price > 0 ? price * (discPct / 100) : 0;
      }
      const vatPct = Math.max(0, Math.min(100, Number(l.vat_pct_raw || 0)));
      const grossIncl = qty * price;
      const lineDisc = hasDiscAmt ? qty * discPerUnit : grossIncl * (discPct / 100);
      const lineTotal = Math.max(0, grossIncl - lineDisc);
      const lineExclAfterDisc = vatPct > 0 ? lineTotal / (1 + vatPct / 100) : lineTotal;
      const lineTax = lineTotal - lineExclAfterDisc;
      if (qty > 0 && (String(l.item_code || '').trim() || String(l.description || '').trim())) {
        subtotal += lineExclAfterDisc + lineDisc;
        discountAmount += lineDisc;
        taxTotal += lineTax;
        if (discPct > maxDiscPct) maxDiscPct = discPct;
      }
      return { ...l, qty, price, discPerUnit, discPct, lineDisc, vatPct, lineTotal };
    });

    const grandTotal = Math.max(0, subtotal + taxTotal - discountAmount);
    return {
      evaluated,
      subtotal: Math.round(subtotal * 100) / 100,
      discountAmount: Math.round(discountAmount * 100) / 100,
      taxTotal: Math.round(taxTotal * 100) / 100,
      grandTotal: Math.round(grandTotal * 100) / 100,
      maxDiscPct,
    };
  }, [draftLines]);

  const resetForm = () => {
    setEditingId(null);
    setCustomerMode('walkin');
    setSelectedCustomerId('');
    setCustomerSearch('');
    setCustomerName('');
    setCustomerPhone('');
    setCustomerVat('');
    setCustomerBp('');
    setShipTo('');
    setAccountCode('GRA0001');
    setQuoteDate(new Date().toISOString().slice(0, 10));
    setValidUntil(new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
    setCurrency('USD');
    setSelectedPriceListId(30);
    setOrderRef('');
    setDeliveryNoteRef('');
    setInvoiceRef('');
    setNotes('');
    setBanking(DEFAULT_BANKING_DETAILS);
    setShowBankEditor(false);
    setDraftLines([makeEmptyDraftLine()]);
    setOpenCatalogRowKey(null);
    setCatalogQuery('');
  };

  const openNewQuote = () => {
    resetForm();
    setShowForm(true);
  };

  const openEditOrDuplicate = (q: QuotationRecord, duplicate = false) => {
    setEditingId(duplicate ? null : q.id);
    if (q.customer_id) {
      setCustomerMode('account');
      setSelectedCustomerId(q.customer_id);
      setCustomerSearch(q.customer_name);
    } else {
      setCustomerMode('walkin');
      setSelectedCustomerId('');
      setCustomerSearch('');
    }
    setCustomerName(q.customer_name || '');
    setCustomerPhone(q.customer_phone || '');
    setCustomerVat(q.customer_vat_number || '');
    setCustomerBp(q.customer_bp_number || '');
    setShipTo(q.ship_to || q.customer_name || '');
    setAccountCode(q.account_code || 'GRA0001');
    setQuoteDate(duplicate ? new Date().toISOString().slice(0, 10) : q.quote_date || new Date().toISOString().slice(0, 10));
    setValidUntil(q.valid_until || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
    const normalizedCur = normalizeQuotationCurrency(q.currency);
    setCurrency(normalizedCur);
    setSelectedPriceListId(normalizedCur === 'ZWG' ? 29 : 30);
    setOrderRef(duplicate ? '' : q.order_reference || '');
    setDeliveryNoteRef(duplicate ? '' : q.delivery_note_ref || '');
    setInvoiceRef(duplicate ? '' : q.invoice_ref || '');
    setNotes(q.notes || '');
    setBanking({ ...DEFAULT_BANKING_DETAILS, ...(q.banking_details || {}) });
    setDraftLines(
      (q.lines || []).length > 0
        ? q.lines.map((l) => {
            const uPrice = Number(l.unit_price || 0);
            const dPct = Number(l.discount_pct || 0);
            const derivedDiscAmt =
              uPrice > 0 && dPct > 0
                ? String(Math.round(uPrice * (dPct / 100) * 100) / 100)
                : '';
            return {
              rowKey: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              formulation_id: l.formulation_id || null,
              item_code: l.item_code || '',
              description: l.description || '',
              quantity_raw: String(l.quantity ?? ''),
              unit: l.unit || '',
              unit_price_raw: String(l.unit_price ?? ''),
              discount_amount_raw: derivedDiscAmt,
              discount_pct_raw: String(l.discount_pct ?? 0),
              vat_pct_raw: String(l.vat_pct ?? 0),
              is_custom: Boolean(l.is_custom) || String(l.item_code || '').trim().toUpperCase() === 'CUSTOM',
            };
          })
        : [makeEmptyDraftLine()]
    );
    setShowForm(true);
  };

  // Available live Sage Price Lists + active lookup map for the selected price list
  const sagePriceListOptions = useMemo(() => {
    const byId = new Map<number, { id: number; name: string; currency: string; count: number }>();
    for (const p of sagePrices) {
      const existing = byId.get(p.price_list_id);
      if (existing) existing.count += 1;
      else byId.set(p.price_list_id, { id: p.price_list_id, name: p.price_list_name, currency: p.currency, count: 1 });
    }
    const preferredOrder = [30, 38, 29, 37, 52, 53, 43, 44, 32, 31, 33, 54];
    return Array.from(byId.values()).sort((a, b) => {
      const ia = preferredOrder.indexOf(a.id);
      const ib = preferredOrder.indexOf(b.id);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      return a.name.localeCompare(b.name);
    });
  }, [sagePrices]);

  const activeSagePriceMap = useMemo(() => {
    const map = new Map<string, { incl: number; excl: number; vatPct: number }>();
    for (const p of sagePrices) {
      if (p.price_list_id !== selectedPriceListId) continue;
      const incl = p.incl_price > 0 ? p.incl_price : p.excl_price;
      const excl = p.excl_price > 0 ? p.excl_price : incl;
      const vatPct = excl > 0 && incl > excl + 0.005 ? Math.round(((incl - excl) / excl) * 1000) / 10 : 0;
      map.set(p.item_code, { incl, excl, vatPct });
    }
    return map;
  }, [sagePrices, selectedPriceListId]);

  const applyCatalogItemToRow = (rowKey: string, item: CatalogItem) => {
    const codeKey = item.item_code.toUpperCase();
    const liveSage = activeSagePriceMap.get(codeKey);
    const baseUsd = priceMemory[codeKey] ?? item.default_price;
    const resolvedPrice =
      liveSage !== undefined
        ? liveSage.incl
        : baseUsd !== undefined
        ? currency === 'ZWG'
          ? Math.round(baseUsd * usdToZwgRate * 100) / 100
          : baseUsd
        : undefined;
    setDraftLines((prev) =>
      prev.map((row) =>
        row.rowKey !== rowKey
          ? row
          : {
              ...row,
              formulation_id: item.formulation_id,
              item_code: item.item_code,
              description: item.description,
              unit: item.unit,
              unit_price_raw: resolvedPrice !== undefined ? String(resolvedPrice) : '',
              vat_pct_raw: liveSage ? String(liveSage.vatPct) : '0',
              is_custom: false,
            }
      )
    );
    setOpenCatalogRowKey(null);
    setCatalogQuery('');
  };

  const syncBankingAccountLabelForCurrency = (nextCur: 'USD' | 'ZWG') => {
    setBanking((prev) => {
      const currentName = String(prev.account_name || '').trim();
      const isDefaultUsdName =
        currentName === DEFAULT_BANKING_DETAILS.account_name ||
        currentName === 'Hyperfeeds Animal Nutrition FCA' ||
        currentName === 'Hyperfeeds Animal Nutrition (USD)';
      const isDefaultZwgName = currentName === 'Hyperfeeds Animal Nutrition (ZWG)';
      if (nextCur === 'ZWG' && isDefaultUsdName) {
        return { ...prev, account_name: 'Hyperfeeds Animal Nutrition (ZWG)' };
      }
      if (nextCur === 'USD' && isDefaultZwgName) {
        return { ...prev, account_name: DEFAULT_BANKING_DETAILS.account_name };
      }
      return prev;
    });
  };

  const handlePriceListChange = (nextListId: number) => {
    const prevCur = currency;
    setSelectedPriceListId(nextListId);
    const meta = sagePriceListOptions.find((l) => l.id === nextListId);
    const nextCur: 'USD' | 'ZWG' = meta && normalizeQuotationCurrency(meta.currency) === 'ZWG' ? 'ZWG' : 'USD';
    setCurrency(nextCur);
    syncBankingAccountLabelForCurrency(nextCur);

    const nextMap = new Map<string, { incl: number; excl: number; vatPct: number }>();
    for (const p of sagePrices) {
      if (p.price_list_id !== nextListId) continue;
      const incl = p.incl_price > 0 ? p.incl_price : p.excl_price;
      const excl = p.excl_price > 0 ? p.excl_price : incl;
      const vatPct = excl > 0 && incl > excl + 0.005 ? Math.round(((incl - excl) / excl) * 1000) / 10 : 0;
      nextMap.set(p.item_code, { incl, excl, vatPct });
    }
    const rate = usdToZwgRate > 0 ? usdToZwgRate : 35;
    const fxFactor = nextCur === prevCur ? 1 : nextCur === 'ZWG' ? rate : 1 / rate;
    setDraftLines((prev) =>
      prev.map((row) => {
        const hit = nextMap.get(String(row.item_code || '').trim().toUpperCase());
        const oldDiscAmt = parseFloat(row.discount_amount_raw);
        const scaledDiscAmt =
          Number.isFinite(oldDiscAmt) && oldDiscAmt > 0
            ? Math.round(oldDiscAmt * fxFactor * 100) / 100
            : 0;
        if (hit) {
          const nextDiscPct =
            scaledDiscAmt > 0 && hit.incl > 0
              ? Math.min(100, Math.round((scaledDiscAmt / hit.incl) * 10000) / 100)
              : Number(row.discount_pct_raw || 0);
          return {
            ...row,
            unit_price_raw: String(hit.incl),
            vat_pct_raw: String(hit.vatPct),
            discount_amount_raw: scaledDiscAmt > 0 ? String(scaledDiscAmt) : row.discount_amount_raw,
            discount_pct_raw: String(nextDiscPct),
          };
        }
        // Convert custom/non-Sage items smoothly when crossing between USD and ZWG
        if (nextCur !== prevCur) {
          const currentPrice = parseFloat(row.unit_price_raw);
          if (Number.isFinite(currentPrice) && currentPrice > 0) {
            const nextPrice = Math.round(currentPrice * fxFactor * 100) / 100;
            return {
              ...row,
              unit_price_raw: String(nextPrice),
              discount_amount_raw: scaledDiscAmt > 0 ? String(scaledDiscAmt) : row.discount_amount_raw,
            };
          }
        }
        return row;
      })
    );
  };

  const handleCurrencySwitch = (nextCur: 'USD' | 'ZWG') => {
    if (nextCur === currency) return;
    // If live Sage has the matching default list (30 = USD, 29 = ZWG/ZiG), switch directly to that Sage list
    const targetListId = nextCur === 'ZWG' ? 29 : 30;
    if (sagePriceListOptions.some((l) => l.id === targetListId)) {
      handlePriceListChange(targetListId);
      return;
    }
    const rate = usdToZwgRate > 0 ? usdToZwgRate : 35;
    const factor = nextCur === 'ZWG' ? rate : 1 / rate;
    setDraftLines((prev) =>
      prev.map((row) => {
        const currentPrice = parseFloat(row.unit_price_raw);
        if (!Number.isFinite(currentPrice) || currentPrice <= 0) return row;
        return {
          ...row,
          unit_price_raw: String(Math.round(currentPrice * factor * 100) / 100),
        };
      })
    );
    setCurrency(nextCur);
    syncBankingAccountLabelForCurrency(nextCur);
  };

  const handleConvertToDispatch = async (q: QuotationRecord) => {
    if (q.status === 'converted') return;
    setConvertingQuoteId(q.id);
    try {
      const todayStr = new Date().toISOString().slice(0, 10);
      const dispatchNumber = `DN-${q.quote_number.replace(/^(HFQN|QTN-)/i, '')}`;
      // Estimate weight from feed lines (default 50kg bag if formulation_id present)
      const feedLines = (q.lines || []).filter((l) => Boolean(l.formulation_id));
      const totalWeightKg = feedLines.reduce((sum, l) => {
        const m = String(l.description || l.item_code || '').match(/(\d+)\s*kg/i) || String(l.item_code || '').match(/(\d+)$/);
        const bagKg = m ? Math.max(1, Number(m[1])) : 50;
        return sum + Number(l.quantity || 0) * bagKg;
      }, 0);

      const { data: createdDispatch, error: dispErr } = await supabase
        .from('dispatch_orders')
        .insert({
          dispatch_number: dispatchNumber,
          dispatch_type: 'customer_direct',
          dispatch_date: todayStr,
          customer_name: q.customer_name,
          customer_code: q.account_code || 'GRA0001',
          vat_number: q.customer_vat_number || null,
          order_number: q.quote_number,
          delivery_notes: [
            `Converted from Quotation ${q.quote_number}`,
            q.ship_to ? `Ship To: ${q.ship_to}` : '',
            q.customer_phone ? `Phone: ${q.customer_phone}` : '',
            q.notes || '',
          ]
            .filter(Boolean)
            .join(' | '),
          status: 'pending',
          total_weight: totalWeightKg,
          total_value: q.total_amount,
          prepared_by: profile?.id || null,
          ...(q.customer_id ? { crm_customer_id: q.customer_id } : {}),
        })
        .select('id, dispatch_number')
        .single();

      if (dispErr) throw dispErr;

      if (createdDispatch?.id && feedLines.length > 0) {
        const itemsPayload = feedLines.map((l) => {
          const m = String(l.description || l.item_code || '').match(/(\d+)\s*kg/i) || String(l.item_code || '').match(/(\d+)$/);
          const bagKg = m ? Math.max(1, Number(m[1])) : 50;
          const bags = Number(l.quantity || 0);
          return {
            dispatch_order_id: createdDispatch.id,
            formulation_id: l.formulation_id,
            batch_number: null,
            quantity: bags * bagKg,
            quantity_bags: bags,
            bag_size_kg: bagKg,
            unit: 'kg',
            unit_price: Number(l.unit_price || 0),
            line_total: Number(l.line_total || 0),
          };
        });
        await supabase.from('dispatch_items').insert(itemsPayload);
      }

      const { error: updErr } = await supabase
        .from('crm_quotations')
        .update({
          status: 'converted',
          delivery_note_ref: createdDispatch?.dispatch_number || dispatchNumber,
        })
        .eq('id', q.id);

      if (updErr) throw updErr;
      toast.success(`Converted ${q.quote_number} → Dispatch Order ${createdDispatch?.dispatch_number || dispatchNumber}!`);
      setDispatchTarget(null);
      void loadData(true);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to convert quotation to Dispatch Order');
    } finally {
      setConvertingQuoteId(null);
    }
  };

  const nextQuotationNumber = () => {
    const yy = String(new Date().getFullYear()).slice(-2);
    const prefix = `HFQN${yy}`;
    let maxSeq = 0;
    for (const q of quotations) {
      const code = String(q.quote_number || '').trim().toUpperCase();
      if (code.startsWith(prefix)) {
        const n = parseInt(code.slice(prefix.length), 10);
        if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
      }
    }
    return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
  };

  // Live auto-save of in-progress quotation whenever modal is open and has entered content
  useEffect(() => {
    if (!showForm) return;
    const meaningfulLines = draftLines.filter(
      (l) => String(l.item_code || '').trim() || String(l.description || '').trim() || Number(l.quantity_raw || 0) > 0
    );
    const hasContent = Boolean(
      String(customerName || '').trim() ||
      selectedCustomerId ||
      String(customerPhone || '').trim() ||
      String(orderRef || '').trim() ||
      String(invoiceRef || '').trim() ||
      String(notes || '').trim() ||
      meaningfulLines.length > 0
    );
    if (!hasContent) return;

    const timer = window.setTimeout(() => {
      const matchedCust = customers.find((c) => c.id === selectedCustomerId);
      const custLabel =
        String(
          customerMode === 'account'
            ? matchedCust?.trading_name || matchedCust?.legal_name || customerName || ''
            : customerName || ''
        ).trim() || 'Untitled Customer';

      const snapshot: SavedInProgressQuotationDraft = {
        editingId,
        customerMode,
        selectedCustomerId,
        customerSearch,
        customerName,
        customerPhone,
        customerVat,
        customerBp,
        shipTo,
        accountCode,
        quoteDate,
        validUntil,
        currency,
        selectedPriceListId,
        orderRef,
        deliveryNoteRef,
        invoiceRef,
        notes,
        banking,
        draftLines,
        savedAt: new Date().toISOString(),
        summary: {
          customerLabel: custLabel,
          lineCount: meaningfulLines.length,
          totalAmount: computedDraft.grandTotal,
        },
      };
      try {
        localStorage.setItem(draftStorageKey, JSON.stringify(snapshot));
        setInProgressDraft(snapshot);
      } catch {
        /* ignore quota errors */
      }
    }, 250);

    return () => window.clearTimeout(timer);
  }, [
    showForm,
    editingId,
    customerMode,
    selectedCustomerId,
    customerSearch,
    customerName,
    customerPhone,
    customerVat,
    customerBp,
    shipTo,
    accountCode,
    quoteDate,
    validUntil,
    currency,
    selectedPriceListId,
    orderRef,
    deliveryNoteRef,
    invoiceRef,
    notes,
    banking,
    draftLines,
    customers,
    computedDraft.grandTotal,
    draftStorageKey,
  ]);

  useEffect(() => {
    const anyModalOpen = Boolean(showForm || openCatalogRowKey || dispatchTarget || deleteTarget);
    if (!anyModalOpen) return;

    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (openCatalogRowKey) {
        setOpenCatalogRowKey(null);
      } else if (deleteTarget && !deletingQuote) {
        setDeleteTarget(null);
      } else if (dispatchTarget && !convertingQuoteId) {
        setDispatchTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showForm, openCatalogRowKey, dispatchTarget, deleteTarget, deletingQuote, convertingQuoteId]);

  const handleCloseFormModal = useCallback(() => {
    if (saving) return;
    setShowForm(false);
    if (inProgressDraft) {
      toast('Quotation draft kept in progress — resume anytime.', { icon: '💾' });
    }
  }, [saving, inProgressDraft]);

  const handleSaveQuotation = async (e: FormEvent, openPrintAfter = true) => {
    e.preventDefault();
    const finalCustomerName = (
      customerMode === 'account' && selectedCustomer
        ? selectedCustomer.trading_name || selectedCustomer.legal_name
        : customerName
    ).trim();

    if (!finalCustomerName) {
      toast.error('Enter or select the customer name.');
      return;
    }

    const validLines: QuotationLineItem[] = [];
    let finalSubtotal = 0;
    let finalDiscountAmount = 0;
    let finalTaxTotal = 0;
    let finalMaxDiscPct = 0;

    for (const l of computedDraft.evaluated) {
      const hasContent = l.item_code.trim() || l.description.trim() || l.quantity_raw.trim();
      if (!hasContent) continue;
      if (!l.description.trim() && !l.item_code.trim()) {
        toast.error('Every line must have an item selected or description entered.');
        return;
      }
      if (!(l.qty > 0)) {
        toast.error(`Enter a quantity greater than zero for ${l.description || l.item_code}.`);
        return;
      }
      const normalizedCode = l.item_code.trim().toUpperCase() || (l.is_custom ? 'CUSTOM' : 'ITEM');
      const liveSage = l.is_custom ? undefined : activeSagePriceMap.get(normalizedCode);
      const seedPrice = l.is_custom ? undefined : SEED_PRICES[normalizedCode];

      // Strictly lock selling prices for non-Finance/non-Admin users — never trust editable/DOM prices,
      // even for unpriced or custom items (Finance controls all prices).
      let effectivePrice = l.price;
      let effectiveVatPct = l.vatPct;
      if (!isFinanceOrAdmin) {
        if (liveSage !== undefined && liveSage.incl > 0) {
          effectivePrice = liveSage.incl;
          effectiveVatPct = liveSage.vatPct;
        } else if (seedPrice !== undefined && seedPrice > 0) {
          effectivePrice = currency === 'ZWG' ? Math.round(seedPrice * usdToZwgRate * 100) / 100 : seedPrice;
          effectiveVatPct = 0;
        } else {
          effectivePrice = 0;
          effectiveVatPct = 0;
        }
      } else if (effectivePrice < 0 || (!liveSage && l.unit_price_raw.trim() === '')) {
        toast.error(`Enter a unit price for ${l.description || l.item_code}.`);
        return;
      }

      const grossIncl = l.qty * effectivePrice;
      const rawDiscAmt = Number(l.discount_amount_raw || 0);
      const hasDiscAmt =
        String(l.discount_amount_raw || '').trim() !== '' &&
        Number.isFinite(rawDiscAmt) &&
        rawDiscAmt > 0;
      const effectiveDiscPerUnit = hasDiscAmt
        ? Math.max(0, Math.min(effectivePrice, rawDiscAmt))
        : effectivePrice * (l.discPct / 100);
      const effectiveDiscPct =
        hasDiscAmt && effectivePrice > 0
          ? Math.round((effectiveDiscPerUnit / effectivePrice) * 10000) / 100
          : l.discPct;
      const lineDisc = hasDiscAmt ? l.qty * effectiveDiscPerUnit : grossIncl * (effectiveDiscPct / 100);
      const lineTotal = Math.max(0, grossIncl - lineDisc);
      const lineExclAfterDisc = effectiveVatPct > 0 ? lineTotal / (1 + effectiveVatPct / 100) : lineTotal;
      const lineTax = lineTotal - lineExclAfterDisc;
      finalSubtotal += lineExclAfterDisc + lineDisc;
      finalDiscountAmount += lineDisc;
      finalTaxTotal += lineTax;
      if (effectiveDiscPct > finalMaxDiscPct) finalMaxDiscPct = effectiveDiscPct;

      const normalizedDescription = l.is_custom
        ? (l.description.trim() || normalizedCode)
        : ensurePackSizeInDescription(
            l.description.trim() || normalizedCode,
            normalizedCode,
            sageDescriptionByCode.get(normalizedCode)
          );
      validLines.push({
        formulation_id: l.is_custom ? null : l.formulation_id,
        item_code: normalizedCode,
        description: normalizedDescription,
        quantity: Math.round(l.qty * 100) / 100,
        unit: l.unit.trim(),
        unit_price: Math.round(effectivePrice * 100) / 100,
        discount_pct: effectiveDiscPct,
        vat_pct: effectiveVatPct,
        line_total: Math.round(lineTotal * 100) / 100,
        ...(l.is_custom ? { is_custom: true } : {}),
      });
    }

    if (validLines.length === 0) {
      toast.error('Add at least one item with quantity and price.');
      return;
    }

    const roundedSubtotal = Math.round(finalSubtotal * 100) / 100;
    const roundedDiscount = Math.round(finalDiscountAmount * 100) / 100;
    const roundedTax = Math.round(finalTaxTotal * 100) / 100;
    const roundedGrandTotal = Math.round(Math.max(0, roundedSubtotal + roundedTax - roundedDiscount) * 100) / 100;

    // Guardrail: prevent accidentally typing the final discounted price into the Disc ($/unit) box
    if (finalMaxDiscPct > 50 && !isFinanceOrAdmin) {
      toast.error(
        `Discount of ${finalMaxDiscPct.toFixed(1)}% looks unusually high. Enter the amount OFF per unit (e.g. 1.00 for $1 off), NOT the final selling price.`
      );
      return;
    }

    // Approval policy: Only send to Finance when a DISCOUNT is applied or the credit account is blocked.
    // Unpriced / custom items with NO discount do NOT require Finance approval (non-Finance users cannot set prices).
    const bal = Number(selectedCustomer?.account_balance || 0);
    const lim = selectedCustomer?.credit_limit != null ? Number(selectedCustomer.credit_limit) : null;
    const creditBlocked =
      customerMode === 'account' &&
      Boolean(selectedCustomer && (selectedCustomer.on_hold || (lim !== null && lim > 0 && bal + roundedGrandTotal > lim)));
    const discountNeedsReview = finalMaxDiscPct > 0 && !isFinanceOrAdmin;
    const needsApproval = creditBlocked || discountNeedsReview;

    setSaving(true);
    try {
      // Update local smart USD price memory (only for USD quotes so ZWG prices never overwrite USD memory)
      if (currency === 'USD') {
        const updatedMemory = { ...priceMemory };
        for (const vl of validLines) {
          if (vl.item_code && vl.unit_price > 0) {
            updatedMemory[vl.item_code.toUpperCase()] = vl.unit_price;
          }
        }
        setPriceMemory(updatedMemory);
        try {
          localStorage.setItem(PRICE_MEMORY_STORAGE_KEY, JSON.stringify(updatedMemory));
        } catch {
          /* ignore storage quota */
        }
      }

      const finalPhone = (
        customerPhone.trim() ||
        (selectedCustomer?.primary_phone ? String(selectedCustomer.primary_phone).trim() : '')
      );
      const finalAccount = (
        accountCode.trim() ||
        selectedCustomer?.sage_customer_code ||
        'GRA0001'
      ).toUpperCase();
      const repLabel = activeMerchandiserLabel || profile?.full_name || user?.email?.split('@')[0] || 'Merchandiser';

      const payload: Record<string, any> = {
        customer_id: customerMode === 'account' && selectedCustomerId ? selectedCustomerId : null,
        customer_name: finalCustomerName,
        customer_phone: finalPhone || null,
        customer_vat_number: customerVat.trim() || null,
        customer_bp_number: customerBp.trim() || null,
        ship_to: (shipTo.trim() || finalCustomerName),
        account_code: finalAccount,
        quote_date: quoteDate || new Date().toISOString().slice(0, 10),
        order_reference: orderRef.trim() || null,
        delivery_note_ref: deliveryNoteRef.trim() || null,
        invoice_ref: invoiceRef.trim() || null,
        currency,
        discount_pct: finalMaxDiscPct,
        subtotal: roundedSubtotal,
        tax_total: roundedTax,
        discount_amount: roundedDiscount,
        total_amount: roundedGrandTotal,
        valid_until: validUntil || null,
        notes: notes.trim() || null,
        lines: validLines,
        banking_details: banking,
        // Never let non-Finance users edit approved/converted quotations or swap banking details
        status: needsApproval ? 'pending_credit_approval' : 'approved',
        credit_check_status: creditBlocked ? 'blocked' : discountNeedsReview ? 'discount_review' : 'passed',
      };

      // Prevent non-Finance users from injecting invoice/delivery-note refs or custom bank details
      if (!isFinanceOrAdmin) {
        payload.delivery_note_ref = null;
        payload.invoice_ref = null;
        payload.banking_details =
          currency === 'ZWG'
            ? { ...DEFAULT_BANKING_DETAILS, account_name: 'Hyperfeeds Animal Nutrition (ZWG)' }
            : DEFAULT_BANKING_DETAILS;
      }

      let savedRow: any = null;
      if (editingId) {
        const existing = quotations.find((q) => q.id === editingId);
        if (!isFinanceOrAdmin && existing && existing.status !== 'pending_credit_approval') {
          toast.error('Approved quotations cannot be edited. Create a new quotation instead.');
          setSaving(false);
          return;
        }
        const { data, error } = await supabase
          .from('crm_quotations')
          .update({
            ...payload,
            revision: Number(existing?.revision || 1) + 1,
            updated_at: new Date().toISOString(),
          })
          .eq('id', editingId)
          .select('*')
          .single();
        if (error) throw error;
        savedRow = data;
        toast.success(`Updated Quotation ${savedRow.quote_number}`);
      } else {
        // Allocate a collision-free HFQN{YY}{0001} number (atomic DB RPC + live DB fallback + retry on 23505)
        const yy = String(new Date().getFullYear()).slice(-2);
        const prefix = `HFQN${yy}`;
        const fetchLiveNextQuoteNumber = async (minSeqOffset = 0): Promise<string> => {
          // 1. Prefer atomic server-side sequence RPC
          if (minSeqOffset === 0) {
            try {
              const { data: rpcNum, error: rpcErr } = await supabase.rpc('next_hyperfeeds_quote_number');
              if (!rpcErr && typeof rpcNum === 'string' && rpcNum.trim()) {
                return rpcNum.trim();
              }
            } catch {
              // Fall back to live DB max query
            }
          }
          // 2. Fallback: read latest quote_number directly from DB (never stale React state)
          const { data: existingNums } = await supabase
            .from('crm_quotations')
            .select('quote_number')
            .ilike('quote_number', `${prefix}%`)
            .order('quote_number', { ascending: false })
            .limit(20);
          let maxSeq = 0;
          for (const row of existingNums || []) {
            const m = String((row as any).quote_number || '').match(new RegExp(`^${prefix}(\\d+)$`, 'i'));
            if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
          }
          const fallbackLocal = nextQuotationNumber();
          const localMatch = fallbackLocal.match(new RegExp(`^${prefix}(\\d+)$`, 'i'));
          if (localMatch) maxSeq = Math.max(maxSeq, Number(localMatch[1]) - 1);
          return `${prefix}${String(maxSeq + 1 + minSeqOffset).padStart(4, '0')}`;
        };

        let quoteNumber = '';
        let lastInsertError: any = null;
        for (let attempt = 0; attempt < 8; attempt++) {
          quoteNumber = await fetchLiveNextQuoteNumber(attempt);
          const { data, error } = await supabase
            .from('crm_quotations')
            .insert({
              ...payload,
              quote_number: quoteNumber,
              rep_id: user?.id || null,
              rep_name: repLabel,
            })
            .select('*')
            .single();
          if (!error) {
            savedRow = data;
            lastInsertError = null;
            break;
          }
          const isDuplicateQuoteNo =
            error.code === '23505' ||
            String(error.message || '').toLowerCase().includes('crm_quotations_quote_number_key') ||
            String(error.message || '').toLowerCase().includes('duplicate key');
          if (!isDuplicateQuoteNo) {
            throw error;
          }
          lastInsertError = error;
        }
        if (lastInsertError || !savedRow) {
          throw lastInsertError || new Error('Could not allocate a unique quotation number. Please try again.');
        }
        toast.success(
          needsApproval
            ? `Quotation ${savedRow.quote_number} sent to Finance for approval. PDF & WhatsApp will unlock once Finance approves.`
            : `Quotation ${savedRow.quote_number} created!`
        );
      }

      if (!needsApproval && savedRow && !savedRow.sage_quote_number) {
        void enqueueSageQuotationSync(savedRow.id, savedRow.quote_number, true);
      }

      clearInProgressDraft();
      setShowForm(false);
      await loadData(true);

      if (openPrintAfter && savedRow && !needsApproval) {
        setPrintQuote({
          id: savedRow.id,
          quote_number: savedRow.quote_number,
          customer_name: finalCustomerName,
          customer_phone: finalPhone,
          customer_vat_number: customerVat.trim(),
          customer_bp_number: customerBp.trim(),
          ship_to: shipTo.trim() || finalCustomerName,
          account_code: finalAccount,
          quote_date: payload.quote_date,
          valid_until: payload.valid_until,
          order_reference: payload.order_reference,
          delivery_note_ref: payload.delivery_note_ref,
          invoice_ref: payload.invoice_ref,
          currency,
          subtotal: roundedSubtotal,
          tax_total: roundedTax,
          discount_amount: roundedDiscount,
          total_amount: roundedGrandTotal,
          rep_name: savedRow.rep_name || repLabel,
          notes: payload.notes,
          lines: validLines,
          banking_details: banking,
          created_at: savedRow.created_at,
        });
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save quotation');
    } finally {
      setSaving(false);
    }
  };

  const enqueueSageQuotationSync = async (quotationId: string, quoteNumber: string, silent = false) => {
    const current = quotations.find((q) => q.id === quotationId);
    if (current?.sage_quote_number || current?.sage_sync_status === 'pending' || queueingSageQuoteId === quotationId) {
      return;
    }

    setQueueingSageQuoteId(quotationId);
    // Optimistically grey out & lock the button immediately so users cannot double-click.
    setQuotations((prev) =>
      prev.map((q) =>
        q.id === quotationId
          ? { ...q, sage_sync_status: 'pending', sage_sync_message: 'Queued for Sage Evolution sync' }
          : q
      )
    );
    try {
      const { data: existingPending } = await supabase
        .from('sync_log')
        .select('id')
        .eq('event_type', 'quotation_sync_to_sage')
        .eq('reference_id', quotationId)
        .in('status', ['pending', 'processing', 'success'])
        .limit(1);

      if (existingPending && existingPending.length > 0) {
        if (!silent) {
          toast('Already queued or synced in Sage Evolution');
          void loadData(true);
        }
        return;
      }

      const { error: logError } = await supabase.from('sync_log').insert({
        event_type: 'quotation_sync_to_sage',
        reference_type: 'crm_quotations',
        reference_id: quotationId,
        status: 'pending',
        message: `Queued Quotation ${quoteNumber} for Sage Evolution (Unprocessed Quote)`,
        details: {
          quote_number: quoteNumber,
          requested_by: user?.id || null,
          requested_by_name: activeMerchandiserLabel || profile?.full_name || user?.email?.split('@')[0] || 'Merchandiser',
        },
      });
      if (logError) throw logError;

      await supabase
        .from('crm_quotations')
        .update({
          sage_sync_status: 'pending',
          sage_sync_message: 'Queued for Sage Evolution sync',
          updated_at: new Date().toISOString(),
        })
        .eq('id', quotationId);

      if (!silent) {
        toast.success(`Queued ${quoteNumber} to log in Sage Evolution`);
        void loadData(true);
      }
    } catch (err: any) {
      // Revert optimistic lock only if enqueue actually failed
      setQuotations((prev) =>
        prev.map((q) =>
          q.id === quotationId
            ? { ...q, sage_sync_status: current?.sage_sync_status || 'not_queued', sage_sync_message: err?.message || null }
            : q
        )
      );
      if (!silent) {
        toast.error(err?.message || `Could not queue ${quoteNumber} for Sage sync`);
      } else {
        toast.error(`Quote saved, but Sage queue failed: ${err?.message || 'unknown error'}`);
      }
    } finally {
      setQueueingSageQuoteId((prev) => (prev === quotationId ? null : prev));
    }
  };

  const handleFinanceApprove = async (q: QuotationRecord) => {
    if (!isFinanceOrAdmin) return;
    const { error } = await supabase
      .from('crm_quotations')
      .update({
        status: 'approved',
        credit_check_status: q.credit_check_status === 'blocked' ? 'override_approved' : 'passed',
        approved_by: user?.id || null,
        approved_at: new Date().toISOString(),
      })
      .eq('id', q.id);
    if (error) return toast.error(error.message);
    toast.success(`Approved ${q.quote_number} — queueing for Sage Evolution`);
    await enqueueSageQuotationSync(q.id, q.quote_number, true);
    void loadData(true);
  };

  const canDeleteQuotation = (q: QuotationRecord) => {
    if (isAdmin) return true;
    if (q.status === 'converted' || q.status === 'approved') return false;
    if (isFinanceOrAdmin) return true;
    if (requiresGate) {
      return Boolean(activeMerchandiserLabel) && q.rep_name === activeMerchandiserLabel;
    }
    return q.rep_id === user?.id;
  };

  const confirmDeleteQuotation = async () => {
    if (!deleteTarget || !canDeleteQuotation(deleteTarget)) return;
    setDeletingQuote(true);
    try {
      const { error } = await supabase.from('crm_quotations').delete().eq('id', deleteTarget.id);
      if (error) {
        toast.error(error.message || 'Failed to delete quotation');
        return;
      }
      toast.success(`Deleted quotation ${deleteTarget.quote_number}`);
      if (printQuote?.id === deleteTarget.id) setPrintQuote(null);
      setDeleteTarget(null);
      void loadData(true);
    } finally {
      setDeletingQuote(false);
    }
  };

  const openPrintPreview = (q: QuotationRecord) => {
    if (q.status === 'pending_credit_approval' && !isFinanceOrAdmin) {
      toast.error(`Quotation ${q.quote_number} is awaiting Finance approval before it can be completed or printed.`);
      return;
    }
    setPrintQuote(q);
  };

  const handleShareWhatsApp = (q: QuotationRecord) => {
    if (q.status === 'pending_credit_approval' && !isFinanceOrAdmin) {
      toast.error(`Quotation ${q.quote_number} must be approved by Finance before sharing with the customer.`);
      return;
    }
    void shareQuotationPdfOnWhatsApp(q);
  };

  // Merchandisers only ever see their own raised quotes (never other merchandisers' quotes)
  const scopedQuotations = useMemo(() => {
    if (!isMerchandiserOnly) return quotations;
    if (requiresGate) {
      if (!activeMerchandiserLabel) return [];
      return quotations.filter((q) => q.rep_name === activeMerchandiserLabel);
    }
    return quotations.filter((q) => q.rep_id === user?.id);
  }, [quotations, isMerchandiserOnly, requiresGate, activeMerchandiserLabel, user?.id]);

  const filteredQuotes = useMemo(() => {
    return scopedQuotations.filter((q) => {
      if (!isMerchandiserOnly && tabFilter === 'mine') {
        if (activeMerchandiserLabel) {
          if (q.rep_name !== activeMerchandiserLabel) return false;
        } else if (q.rep_id !== user?.id) {
          return false;
        }
      }
      if (tabFilter === 'approved' && q.status !== 'approved') return false;
      if (tabFilter === 'converted' && q.status !== 'converted') return false;
      if (tabFilter === 'pending_credit_approval' && q.status !== 'pending_credit_approval') return false;
      const s = search.trim().toLowerCase();
      if (!s) return true;
      const itemMatch = (q.lines || []).some(
        (l) => l.item_code?.toLowerCase().includes(s) || l.description?.toLowerCase().includes(s)
      );
      return (
        q.quote_number.toLowerCase().includes(s) ||
        (q.invoice_ref || '').toLowerCase().includes(s) ||
        (q.order_reference || '').toLowerCase().includes(s) ||
        q.customer_name.toLowerCase().includes(s) ||
        (q.customer_phone || '').toLowerCase().includes(s) ||
        (q.account_code || '').toLowerCase().includes(s) ||
        (q.rep_name || '').toLowerCase().includes(s) ||
        itemMatch
      );
    });
  }, [scopedQuotations, isMerchandiserOnly, tabFilter, search, user?.id, activeMerchandiserLabel]);

  const stats = useMemo(() => {
    const todayStr = new Date().toISOString().slice(0, 10);
    const todayCount = scopedQuotations.filter(
      (q) => (q.quote_date || String(q.created_at || '').slice(0, 10)) === todayStr
    ).length;
    const pendingCount = scopedQuotations.filter((q) => q.status === 'pending_credit_approval').length;
    const convertedCount = scopedQuotations.filter((q) => q.status === 'converted').length;
    const approvedCount = scopedQuotations.filter((q) => q.status === 'approved').length;
    const myCount = scopedQuotations.filter((q) =>
      activeMerchandiserLabel ? q.rep_name === activeMerchandiserLabel : q.rep_id === user?.id
    ).length;
    const totalUsd = scopedQuotations
      .filter((q) => normalizeQuotationCurrency(q.currency) === 'USD')
      .reduce((s, q) => s + Number(q.total_amount || 0), 0);
    const totalZwg = scopedQuotations
      .filter((q) => normalizeQuotationCurrency(q.currency) === 'ZWG')
      .reduce((s, q) => s + Number(q.total_amount || 0), 0);
    return { total: scopedQuotations.length, todayCount, pendingCount, convertedCount, approvedCount, myCount, totalUsd, totalZwg };
  }, [scopedQuotations, user?.id, activeMerchandiserLabel]);

  const filteredUsdTotal = useMemo(
    () =>
      filteredQuotes
        .filter((q) => (q.currency || 'USD') === 'USD')
        .reduce((s, q) => s + Number(q.total_amount || 0), 0),
    [filteredQuotes]
  );

  return (
    <div className="space-y-4 sm:space-y-5 p-2 sm:p-4 lg:p-6 max-w-[1600px] mx-auto">
      <MerchandiserIdentityGate />
      {/* Clean Executive Header */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-800/80 bg-gradient-to-r from-[#0a1829] via-[#0e223a] to-[#0a1d30] text-white shadow-lg shadow-slate-950/10">
        <div className="pointer-events-none absolute -right-20 -top-20 h-56 w-56 rounded-full bg-teal-500/12 blur-3xl" />
        <div className="pointer-events-none absolute -left-16 bottom-0 h-40 w-40 rounded-full bg-[#f39200]/10 blur-3xl" />

        <div className="relative flex flex-col gap-3.5 px-4 py-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-5 sm:py-5 lg:px-6">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[10.5px] sm:text-[11px] font-bold uppercase tracking-widest text-teal-300">
                <FileText className="h-3.5 w-3.5" /> Merchandiser &amp; Sales Desk
              </span>
              {sagePriceListOptions.length > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-200">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Sage Live Prices · {sagePriceListOptions.length} lists
                </span>
              )}
            </div>
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white">
              Customer Quotations
            </h1>
            <p className="max-w-xl text-[11.5px] sm:text-xs text-slate-300/90">
              Raise official Hyperfeeds quotations for Feeds, Day-Old Chicks, Vet Meds &amp; Equipment, share PDFs via WhatsApp, or convert to Dispatch in one click.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            {inProgressDraft && (
              <button
                type="button"
                onClick={resumeInProgressDraft}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-400/50 bg-emerald-500/20 px-3 py-2.5 text-xs font-extrabold text-emerald-200 transition hover:bg-emerald-500/30"
              >
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                Resume Draft
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3.5 py-2.5 text-xs font-bold text-white transition hover:bg-white/15 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={openNewQuote}
              className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#f39200] px-4 py-2.5 text-xs font-extrabold text-white shadow-md shadow-amber-950/30 transition hover:bg-[#dc8300]"
            >
              <Plus className="h-4 w-4" /> Raise Quotation
            </button>
          </div>
        </div>
      </section>

      {/* In-Progress Unsaved Quotation Recovery Banner */}
      {inProgressDraft && !showForm && (
        <section className="flex flex-col gap-3 rounded-2xl border-2 border-amber-300 bg-gradient-to-r from-amber-50 via-white to-teal-50/60 p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-white shadow-xs">
              <Clock className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-amber-800">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
                  Quotation In Progress
                </span>
                <span className="text-[11px] font-medium text-slate-500">
                  Auto-saved {(() => {
                    const d = new Date(inProgressDraft.savedAt);
                    return Number.isFinite(d.getTime()) ? format(d, 'dd MMM, HH:mm') : 'recently';
                  })()}
                </span>
              </div>
              <p className="mt-1 truncate text-sm font-extrabold text-slate-900">
                {inProgressDraft.summary.customerLabel}
              </p>
              <p className="mt-0.5 text-xs text-slate-600">
                <strong>{inProgressDraft.summary.lineCount}</strong> item line{inProgressDraft.summary.lineCount === 1 ? '' : 's'} ·{' '}
                <strong className="font-mono text-teal-800">
                  {fmtCurrency(inProgressDraft.summary.totalAmount, inProgressDraft.currency)}
                </strong>
                {inProgressDraft.invoiceRef ? ` · Ref: ${inProgressDraft.invoiceRef}` : ''}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={resumeInProgressDraft}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0a1829] px-4 py-2 text-xs font-extrabold text-white shadow-sm transition hover:bg-teal-700"
            >
              <FileText className="h-3.5 w-3.5 text-emerald-400" />
              Resume Quotation
            </button>
            <button
              type="button"
              onClick={() => {
                if (window.confirm('Discard this in-progress quotation draft?')) {
                  clearInProgressDraft();
                  toast.success('In-progress quotation draft discarded.');
                }
              }}
              className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-white px-3 py-2 text-xs font-bold text-rose-600 transition hover:bg-rose-50"
            >
              <Trash2 className="h-3.5 w-3.5" /> Discard
            </button>
          </div>
        </section>
      )}

      {/* Clean Elevated KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
        <div className="rounded-2xl border border-slate-200/90 bg-white p-3 sm:p-4 shadow-2xs flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-400 truncate">Total Quotations</p>
            <p className="mt-0.5 sm:mt-1 text-xl sm:text-2xl font-black tabular-nums text-slate-900">{stats.total}</p>
            <p className="mt-0.5 text-[10px] sm:text-[11px] font-medium text-slate-500 truncate">
              {stats.convertedCount} dispatched
            </p>
          </div>
          <div className="flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
            <FileText className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/90 bg-white p-3 sm:p-4 shadow-2xs flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-400 truncate">Raised Today</p>
            <p className="mt-0.5 sm:mt-1 text-xl sm:text-2xl font-black tabular-nums text-teal-700">{stats.todayCount}</p>
            <p className="mt-0.5 text-[10px] sm:text-[11px] font-medium text-slate-500 truncate">
              {format(new Date(), 'dd MMM yyyy')}
            </p>
          </div>
          <div className="flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-600">
            <Calendar className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/90 bg-white p-3 sm:p-4 shadow-2xs flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-400 truncate">Finance Review</p>
            <p className={`mt-0.5 sm:mt-1 text-xl sm:text-2xl font-black tabular-nums ${stats.pendingCount > 0 ? 'text-amber-600' : 'text-slate-900'}`}>
              {stats.pendingCount}
            </p>
            <p className="mt-0.5 text-[10px] sm:text-[11px] font-medium text-slate-500 truncate">
              {stats.pendingCount > 0 ? 'Awaiting approval' : 'All cleared'}
            </p>
          </div>
          <div className={`flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl ${stats.pendingCount > 0 ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-600'}`}>
            {stats.pendingCount > 0 ? <Clock className="h-4 w-4 sm:h-5 sm:w-5" /> : <CheckCircle2 className="h-4 w-4 sm:h-5 sm:w-5" />}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/90 bg-white p-3 sm:p-4 shadow-2xs flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-400 truncate">Value (USD)</p>
            <p className="mt-0.5 sm:mt-1 font-mono text-base sm:text-xl xl:text-2xl font-black tabular-nums text-emerald-700 truncate">
              ${stats.totalUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </p>
            <p className="mt-0.5 text-[10px] sm:text-[11px] font-medium text-slate-500 truncate">
              {stats.totalZwg > 0
                ? `+ ZWG ${stats.totalZwg.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                : 'Active pipeline'}
            </p>
          </div>
          <div className="flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
            <DollarSign className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>
      </div>

      {/* Filter & Search Toolbar — single scrollable chip row on phone/tablet */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 rounded-2xl border border-slate-200/90 bg-white p-2.5 sm:px-3.5 sm:py-2.5 shadow-2xs">
        <div className="flex flex-nowrap overflow-x-auto items-center gap-1 pb-0.5 md:pb-0 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {[
            ...(isMerchandiserOnly
              ? [{ k: 'all', l: 'My Quotes', count: scopedQuotations.length }]
              : [
                  { k: 'all', l: 'All', count: scopedQuotations.length },
                  { k: 'mine', l: 'My Quotes', count: stats.myCount },
                ]),
            { k: 'approved', l: 'Approved', count: stats.approvedCount },
            { k: 'converted', l: 'Dispatched', count: stats.convertedCount },
            { k: 'pending_credit_approval', l: 'Finance Review', count: stats.pendingCount },
          ].map((t) => {
            const active = tabFilter === t.k;
            return (
              <button
                key={t.k}
                type="button"
                onClick={() => setTabFilter(t.k as any)}
                className={`shrink-0 inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold whitespace-nowrap transition-all ${
                  active
                    ? 'bg-[#0a1829] text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span>{t.l}</span>
                <span
                  className={`rounded-full px-1.5 py-0.2 text-[10px] font-mono font-bold ${
                    active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full md:w-72 lg:w-80 shrink-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search HFQN#, customer, phone, SKU..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50/80 pl-9 pr-8 py-2.5 md:py-2 text-xs font-medium text-slate-800 placeholder:text-slate-400 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/15"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Quotations Table */}
      {loading && quotations.length === 0 ? (
        <div className="space-y-2.5">
          {[0, 1, 2].map((n) => (
            <div key={n} className="h-16 animate-pulse rounded-2xl border border-slate-200 bg-white p-4" />
          ))}
        </div>
      ) : filteredQuotes.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-14 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
            <FileText className="h-6 w-6" />
          </div>
          <p className="mt-3 text-sm font-extrabold text-slate-800">No quotations match this view</p>
          <p className="mt-1 text-xs text-slate-500">
            Click <strong>Raise Quotation</strong> to generate an official Hyperfeeds customer quote.
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Executive Table — 6 compact fixed columns so every row fits 100% with zero horizontal scroll */}
          <div className="hidden lg:block overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
            <table className="w-full table-fixed text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/90 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                  <th className="w-[16%] px-3 py-2.5">Quote # &amp; Ref</th>
                  <th className="w-[22%] px-2.5 py-2.5">Customer</th>
                  <th className="w-[13%] px-2 py-2.5">Items</th>
                  <th className="w-[14%] px-2 py-2.5 text-right">Total</th>
                  <th className="w-[14%] px-2.5 py-2.5">Status &amp; Rep</th>
                  <th className="w-[21%] px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredQuotes.map((q) => {
                  const canEdit = isFinanceOrAdmin || (q.status === 'pending_credit_approval' && q.rep_id === user?.id);
                  const repInitials = (q.rep_name || 'M')
                    .split(/\s+/)
                    .map((p) => p[0])
                    .join('')
                    .slice(0, 2)
                    .toUpperCase();
                  return (
                    <tr key={q.id} className="group transition-colors hover:bg-slate-50/80">
                      <td className="px-3 py-2.5 align-middle">
                        <button
                          type="button"
                          onClick={() => openPrintPreview(q)}
                          className="block max-w-full truncate font-mono text-[12px] font-extrabold tracking-tight text-[#0a1829] transition hover:text-teal-700 hover:underline"
                          title={q.quote_number}
                        >
                          {q.quote_number}
                        </button>
                        <p className="mt-0.5 text-[10px] font-medium text-slate-400">
                          {safeDateDisplay(q.quote_date || q.created_at)}
                          {safeTimeDisplay(q.created_at) && (
                            <span className="ml-1 font-mono text-slate-500">
                              · {safeTimeDisplay(q.created_at)}
                            </span>
                          )}
                          {q.revision > 1 && (
                            <span className="ml-1 rounded bg-slate-100 px-1 text-[9px] font-bold text-slate-500">
                              R{q.revision}
                            </span>
                          )}
                        </p>
                        {(q.invoice_ref || q.order_reference) && (
                          <div className="mt-0.5 flex flex-wrap items-center gap-1">
                            {q.invoice_ref && (
                              <span
                                title={`Ref: ${q.invoice_ref}`}
                                className="inline-block max-w-full truncate rounded border border-teal-200 bg-teal-50 px-1 py-0.2 font-mono text-[9.5px] font-bold text-teal-800"
                              >
                                {q.invoice_ref}
                              </span>
                            )}
                            {q.order_reference && (
                              <span
                                title={`Order: ${q.order_reference}`}
                                className="inline-block max-w-full truncate font-mono text-[9.5px] text-slate-500"
                              >
                                Ord: {q.order_reference}
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="px-2.5 py-2.5 align-middle">
                        <div className="flex items-center gap-1 min-w-0">
                          <span
                            title={q.customer_name}
                            className="font-bold text-slate-900 truncate text-[12px]"
                          >
                            {q.customer_name}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
                          <span className="shrink-0 rounded border border-slate-200 bg-slate-50 px-1 py-0.2 font-mono text-[9px] font-bold text-slate-600">
                            {q.account_code || 'GRA0001'}
                          </span>
                          {q.customer_phone ? (
                            <span className="inline-flex items-center gap-0.5 truncate font-mono text-[10px] text-slate-500">
                              <Phone className="h-2.5 w-2.5 shrink-0 text-slate-400" /> {q.customer_phone}
                            </span>
                          ) : (
                            <span className="text-[10px] text-slate-400 truncate">No phone</span>
                          )}
                        </div>
                      </td>

                      <td className="px-2 py-2.5 align-middle">
                        <button
                          type="button"
                          onClick={() => openPrintPreview(q)}
                          className="text-left group/items max-w-full"
                        >
                          <span className="font-bold text-slate-700 group-hover/items:text-teal-700 text-[11.5px]">
                            {q.lines.length} {q.lines.length === 1 ? 'item' : 'items'}
                          </span>
                          {q.lines.length > 0 && (
                            <div className="mt-0.5 flex flex-wrap items-center gap-1">
                              {q.lines.slice(0, 2).map((l, idx) => (
                                <span
                                  key={`${q.id}-sku-${idx}`}
                                  className="rounded bg-slate-100 px-1 py-0.2 font-mono text-[9px] font-semibold text-slate-600"
                                >
                                  {l.item_code}
                                </span>
                              ))}
                              {q.lines.length > 2 && (
                                <span className="text-[9px] font-bold text-slate-400">
                                  +{q.lines.length - 2}
                                </span>
                              )}
                            </div>
                          )}
                        </button>
                      </td>

                      <td className="px-2 py-2.5 align-middle text-right">
                        <span className="block font-mono text-[12px] font-black tabular-nums text-slate-900">
                          {fmtCurrency(q.total_amount, q.currency || 'USD')}
                        </span>
                        {q.discount_pct > 0 && (
                          <span className="block font-mono text-[9.5px] font-semibold text-amber-600">
                            -{q.discount_pct}% disc
                          </span>
                        )}
                      </td>

                      <td className="px-2.5 py-2.5 align-middle">
                        <div>
                          {q.status === 'pending_credit_approval' ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                              <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                              Review
                            </span>
                          ) : q.status === 'converted' ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                              <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
                              Dispatched
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                              Approved
                            </span>
                          )}
                          {(q.status === 'approved' || q.status === 'converted') && (
                            <div className="mt-1">
                              {q.sage_quote_number ? (
                                <span
                                  title={q.sage_sync_message || `Logged in Sage as ${q.sage_quote_number}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-1.5 py-0.5 font-mono text-[9px] font-bold text-teal-800"
                                >
                                  <ShieldCheck className="h-2.5 w-2.5 shrink-0" />
                                  Sage: {q.sage_quote_number}
                                </span>
                              ) : q.sage_sync_status === 'pending' || queueingSageQuoteId === q.id ? (
                                <button
                                  type="button"
                                  disabled
                                  title="Already queued for Sage Evolution — waiting for sync"
                                  className="inline-flex cursor-not-allowed items-center gap-1 rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold text-slate-400"
                                >
                                  <Clock className="h-2.5 w-2.5 shrink-0" />
                                  Queued in Sage
                                </button>
                              ) : q.sage_sync_status === 'failed' ? (
                                <button
                                  type="button"
                                  disabled={queueingSageQuoteId === q.id}
                                  onClick={() => void enqueueSageQuotationSync(q.id, q.quote_number)}
                                  title={q.sage_sync_message || 'Sage sync failed — click to retry'}
                                  className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[9px] font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-60"
                                >
                                  <RefreshCw className={`h-2.5 w-2.5 shrink-0 ${queueingSageQuoteId === q.id ? 'animate-spin' : ''}`} />
                                  Retry Sage
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={queueingSageQuoteId === q.id}
                                  onClick={() => void enqueueSageQuotationSync(q.id, q.quote_number)}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[9px] font-bold text-slate-600 hover:border-teal-300 hover:bg-teal-50 hover:text-teal-800 disabled:opacity-60"
                                >
                                  <RefreshCw className={`h-2.5 w-2.5 shrink-0 ${queueingSageQuoteId === q.id ? 'animate-spin' : ''}`} />
                                  Log in Sage
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="mt-1 inline-flex items-center gap-1 max-w-full" title={q.rep_name || 'Merchandiser'}>
                          <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[8.5px] font-extrabold text-slate-600">
                            {repInitials}
                          </span>
                          <span className="truncate font-medium text-slate-500 text-[10.5px]">
                            {q.rep_name || 'Merchandiser'}
                          </span>
                        </div>
                      </td>

                      <td className="px-3 py-2.5 align-middle text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1">
                          {q.status === 'pending_credit_approval' && isFinanceOrAdmin && (
                            <button
                              type="button"
                              onClick={() => void handleFinanceApprove(q)}
                              className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2 py-1 text-[10px] font-bold text-white transition hover:bg-sky-700"
                            >
                              <CheckCircle2 className="h-3 w-3" /> Approve
                            </button>
                          )}

                          {q.status === 'approved' && (
                            <button
                              type="button"
                              disabled={convertingQuoteId === q.id}
                              onClick={() => setDispatchTarget(q)}
                              className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2 py-1 text-[10px] font-bold text-teal-800 transition hover:bg-teal-600 hover:text-white hover:border-teal-600 disabled:opacity-60"
                              title="Convert Approved Quotation to Dispatch Order"
                            >
                              <Truck className="h-3 w-3" /> {convertingQuoteId === q.id ? '...' : 'Dispatch'}
                            </button>
                          )}

                          {q.status === 'pending_credit_approval' && !isFinanceOrAdmin ? (
                            <span
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-1.5 py-1 text-[10px] font-bold text-amber-800"
                              title="Awaiting Finance approval before PDF & WhatsApp release"
                            >
                              <Lock className="h-2.5 w-2.5" /> Finance
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => openPrintPreview(q)}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#0a1829] px-2 py-1 text-[10px] font-bold text-white transition hover:bg-[#162d47]"
                              title="Preview & Print Official Hyperfeeds Quotation"
                            >
                              <Printer className="h-3 w-3 text-amber-400" /> PDF
                            </button>
                          )}

                          <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white divide-x divide-slate-200 overflow-hidden">
                            {!(q.status === 'pending_credit_approval' && !isFinanceOrAdmin) && (
                              <button
                                type="button"
                                onClick={() => handleShareWhatsApp(q)}
                                className="p-1 text-emerald-600 transition hover:bg-emerald-50"
                                title="Send PDF on WhatsApp"
                              >
                                <MessageSquare className="h-3.5 w-3.5" />
                              </button>
                            )}

                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => openEditOrDuplicate(q, false)}
                                className="p-1 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
                                title="Edit quotation"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => openEditOrDuplicate(q, true)}
                              className="p-1 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
                              title="Duplicate quotation"
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </button>

                            {canDeleteQuotation(q) && (
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(q)}
                                className="p-1 text-rose-500 transition hover:bg-rose-50 hover:text-rose-700"
                                title="Delete quotation"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Table Summary Footer */}
            <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50/70 px-5 py-2.5 text-[11px] font-semibold text-slate-500">
              <span>
                Showing <strong className="text-slate-800">{filteredQuotes.length}</strong> of{' '}
                <strong className="text-slate-800">{scopedQuotations.length}</strong> quotations
              </span>
              <span className="font-mono">
                Filtered USD Total:{' '}
                <strong className="text-slate-900">
                  ${filteredUsdTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </strong>
              </span>
            </div>
          </div>

          {/* Responsive Cards for Phones (1-col) & Tablets (2-col) — every action & status visible */}
          <div className="lg:hidden grid grid-cols-1 md:grid-cols-2 gap-3">
            {filteredQuotes.map((q) => {
              const canEditMobile = isFinanceOrAdmin || (q.status === 'pending_credit_approval' && q.rep_id === user?.id);
              return (
              <div key={q.id} className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs flex flex-col justify-between gap-2.5">
                <div className="space-y-2">
                  {/* Top row: Quote # + Total */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => openPrintPreview(q)}
                        className="font-mono text-sm font-black text-[#0a1829] hover:text-teal-700"
                      >
                        {q.quote_number}
                      </button>
                      <p className="text-[10.5px] font-medium text-slate-400">
                        {safeDateDisplay(q.quote_date || q.created_at)}
                        {safeTimeDisplay(q.created_at) ? ` · ${safeTimeDisplay(q.created_at)}` : ''}
                        {q.revision > 1 && <span className="ml-1 rounded bg-slate-100 px-1 text-[9px] font-bold text-slate-500">R{q.revision}</span>}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono text-sm font-black text-teal-700 tabular-nums">
                        {fmtCurrency(q.total_amount, q.currency || 'USD')}
                      </p>
                      {q.discount_pct > 0 && (
                        <p className="font-mono text-[10px] font-bold text-amber-600">-{q.discount_pct}% disc</p>
                      )}
                    </div>
                  </div>

                  {/* Status + Sage Sync Pills */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {q.status === 'pending_credit_approval' ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                        Finance Review
                      </span>
                    ) : q.status === 'converted' ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                        <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
                        Dispatched
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                        Approved
                      </span>
                    )}

                    {q.sage_quote_number && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-teal-800">
                        <ShieldCheck className="h-3 w-3" /> Sage: {q.sage_quote_number}
                      </span>
                    )}
                    {!q.sage_quote_number && (q.status === 'approved' || q.status === 'converted') && (q.sage_sync_status === 'pending' || queueingSageQuoteId === q.id) && (
                      <button
                        type="button"
                        disabled
                        className="inline-flex cursor-not-allowed items-center gap-1 rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-400"
                      >
                        <Clock className="h-3 w-3" /> Queued in Sage
                      </button>
                    )}
                    {!q.sage_quote_number && (q.status === 'approved' || q.status === 'converted') && q.sage_sync_status !== 'pending' && queueingSageQuoteId !== q.id && (
                      <button
                        type="button"
                        onClick={() => void enqueueSageQuotationSync(q.id, q.quote_number)}
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                          q.sage_sync_status === 'failed'
                            ? 'border-rose-200 bg-rose-50 text-rose-700'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-teal-300 hover:bg-teal-50 hover:text-teal-800'
                        }`}
                      >
                        <RefreshCw className="h-3 w-3" />
                        {q.sage_sync_status === 'failed' ? 'Retry Sage' : 'Log in Sage'}
                      </button>
                    )}
                    {q.invoice_ref && (
                      <span className="rounded-md border border-teal-200 bg-teal-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-teal-800">
                        Ref: {q.invoice_ref}
                      </span>
                    )}
                  </div>

                  {/* Customer + Rep + Item summary */}
                  <div className="rounded-xl bg-slate-50/90 px-3 py-2 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-extrabold text-slate-900 truncate">{q.customer_name}</p>
                      <span className="shrink-0 rounded border border-slate-200 bg-white px-1.5 py-0.2 font-mono text-[9.5px] font-bold text-slate-600">
                        {q.account_code || 'GRA0001'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
                      {q.customer_phone && (
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Phone className="h-3 w-3 text-slate-400" /> {q.customer_phone}
                        </span>
                      )}
                      <span className="truncate">{q.rep_name || 'Merchandiser'}</span>
                      <span className="font-semibold text-slate-700">{q.lines.length} item(s)</span>
                    </div>
                    {q.lines.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {q.lines.slice(0, 3).map((l, i) => (
                          <span key={i} className="rounded bg-white border border-slate-200/80 px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-slate-600">
                            {l.item_code || 'ITEM'}
                          </span>
                        ))}
                        {q.lines.length > 3 && (
                          <span className="text-[9.5px] font-bold text-slate-400 px-1 py-0.5">+{q.lines.length - 3} more</span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Action Bar — generous tap targets on phone & tablet */}
                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-2 border-t border-slate-100">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {q.status === 'pending_credit_approval' && !isFinanceOrAdmin ? (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] font-bold text-amber-800">
                        <Lock className="h-3.5 w-3.5" /> Awaiting Finance
                      </span>
                    ) : (
                      <>
                        {q.status === 'pending_credit_approval' && isFinanceOrAdmin && (
                          <button
                            type="button"
                            onClick={() => void handleFinanceApprove(q)}
                            className="inline-flex items-center gap-1 rounded-xl bg-sky-600 px-3 py-2 text-[11px] font-bold text-white shadow-xs"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                          </button>
                        )}
                        {q.status === 'approved' && (
                          <button
                            type="button"
                            disabled={convertingQuoteId === q.id}
                            onClick={() => setDispatchTarget(q)}
                            className="inline-flex items-center gap-1 rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-[11px] font-bold text-teal-800 disabled:opacity-60"
                          >
                            <Truck className="h-3.5 w-3.5" /> Dispatch
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openPrintPreview(q)}
                          className="inline-flex items-center gap-1 rounded-xl bg-[#0a1829] px-3 py-2 text-[11px] font-bold text-white"
                        >
                          <Printer className="h-3.5 w-3.5 text-amber-400" /> PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => handleShareWhatsApp(q)}
                          className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-[11px] font-bold text-emerald-700"
                          title="Share PDF via WhatsApp"
                        >
                          <MessageSquare className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    {canEditMobile && (
                      <button
                        type="button"
                        onClick={() => openEditOrDuplicate(q, false)}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                        title="Edit quotation"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditOrDuplicate(q, true)}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                      title="Duplicate quotation"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    {canDeleteQuotation(q) && (
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(q)}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100"
                        title="Delete quotation"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
              );
            })}
          </div>
        </>
      )}

      {/* Raise / Edit Quotation Modal */}
      {showForm && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/65 sm:p-3 backdrop-blur-xs overflow-hidden overscroll-contain"
          role="dialog"
          aria-modal="true"
          onClick={handleCloseFormModal}
        >
          <div
            className="flex h-[100dvh] sm:h-auto sm:max-h-[94vh] w-full sm:max-w-[96vw] xl:max-w-6xl flex-col overflow-hidden bg-white sm:rounded-2xl border border-slate-200 shadow-2xl overscroll-contain"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="shrink-0 bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-4 sm:px-5 py-3 text-white border-b-2 border-[#f39200] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-extrabold tracking-tight truncate">
                  {editingId ? 'Edit Hyperfeeds Quotation' : 'Raise New Hyperfeeds Quotation'}
                </h2>
                <p className="text-[10.5px] sm:text-[11px] text-slate-300 truncate">
                  Tap any product row to pick materials easily with live pricing.
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={handleCloseFormModal}
                className="rounded-lg p-2 text-slate-300 hover:bg-white/10 hover:text-white shrink-0"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Scrollable Form Body */}
            <form
              id="merchandiser-quotation-form"
              onSubmit={(e) => void handleSaveQuotation(e, true)}
              className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 sm:p-5 space-y-3.5 sm:space-y-4 bg-slate-50/70"
            >
              {/* Section 1: Customer & Header Boxes */}
              <section className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4 shadow-2xs space-y-3">
                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 border-b border-slate-100 pb-2">
                  <div className="flex items-center gap-2">
                    <span className="flex h-5 w-5 items-center justify-center rounded-md bg-[#0a1829] text-[10px] font-extrabold text-amber-400">
                      1
                    </span>
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#0a1829]">
                      Customer &amp; Quotation Details
                    </h3>
                  </div>

                  {/* Mode Switch: Walk-in / Cash Farmer vs Registered Sage Account */}
                  <div className="grid grid-cols-2 sm:inline-flex rounded-xl bg-slate-100 p-1 text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => setCustomerMode('walkin')}
                      className={`inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-2 sm:py-1 transition-colors ${
                        customerMode === 'walkin' ? 'bg-[#0a1829] text-white' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <UserRound className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">Walk-In</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCustomerMode('account')}
                      className={`inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-2 sm:py-1 transition-colors ${
                        customerMode === 'account' ? 'bg-[#0a1829] text-white' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Users className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">Sage Account</span>
                    </button>
                  </div>
                </div>

                {customerMode === 'account' ? (
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                    <div className="sm:col-span-6 relative">
                      <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        Search Registered Sage Customer *
                      </label>
                      <input
                        type="text"
                        value={customerSearch}
                        onFocus={() => setShowCustomerDropdown(true)}
                        onBlur={() => setTimeout(() => setShowCustomerDropdown(false), 150)}
                        onChange={(e) => {
                          setCustomerSearch(e.target.value);
                          setShowCustomerDropdown(true);
                        }}
                        placeholder="Type customer name or Sage code..."
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-900 focus:border-teal-600 focus:outline-none"
                      />
                      {showCustomerDropdown && (
                        <div className="absolute left-0 top-full z-40 mt-1 w-full max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
                          {customers
                            .filter((c) => {
                              const q = customerSearch.trim().toLowerCase();
                              if (!q) return true;
                              return (
                                (c.trading_name || c.legal_name).toLowerCase().includes(q) ||
                                (c.sage_customer_code || '').toLowerCase().includes(q)
                              );
                            })
                            .slice(0, 40)
                            .map((c) => {
                              const disp = c.trading_name || c.legal_name;
                              return (
                                <button
                                  key={c.id}
                                  type="button"
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    setSelectedCustomerId(c.id);
                                    setCustomerSearch(disp);
                                    setCustomerName(disp);
                                    setCustomerPhone(c.primary_phone || '');
                                    setShipTo(disp);
                                    setAccountCode(c.sage_customer_code || 'GRA0001');
                                    setShowCustomerDropdown(false);
                                  }}
                                  className="w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-teal-50"
                                >
                                  <span className="font-bold text-slate-900 truncate">{disp}</span>
                                  <span className="font-mono text-[10.5px] font-semibold text-teal-700 ml-2 shrink-0">
                                    {c.sage_customer_code || '—'}
                                  </span>
                                </button>
                              );
                            })}
                        </div>
                      )}
                    </div>
                    <div className="sm:col-span-3">
                      <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        Customer Phone
                      </label>
                      <input
                        type="text"
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        placeholder="e.g. 0777550281"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono font-semibold"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        Account Code
                      </label>
                      <input
                        type="text"
                        value={accountCode}
                        onChange={(e) => setAccountCode(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono font-extrabold uppercase"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                    <div className="sm:col-span-5">
                      <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        Customer Full Name (To) *
                      </label>
                      <input
                        type="text"
                        required
                        value={customerName}
                        onChange={(e) => {
                          setCustomerName(e.target.value);
                          if (!shipTo || shipTo === customerName) setShipTo(e.target.value);
                        }}
                        placeholder="e.g. Wayne Musindo"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-900 focus:border-teal-600 focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        Phone / WhatsApp Number
                      </label>
                      <input
                        type="text"
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        placeholder="e.g. 0777550281"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono font-semibold text-slate-900 focus:border-teal-600 focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        Account Code
                      </label>
                      <input
                        type="text"
                        value={accountCode}
                        onChange={(e) => setAccountCode(e.target.value)}
                        placeholder="GRA0001"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono font-extrabold uppercase text-slate-900 focus:border-teal-600 focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                {selectedCustomer && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2 ${
                      selectedCustomer.on_hold
                        ? 'border-rose-300 bg-rose-50 text-rose-900'
                        : 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 font-bold">
                      {selectedCustomer.on_hold ? (
                        <ShieldAlert className="h-4 w-4 text-rose-600" />
                      ) : (
                        <ShieldCheck className="h-4 w-4 text-emerald-600" />
                      )}
                      {selectedCustomer.on_hold ? 'Account On Credit Hold (requires Finance approval)' : 'Account Active'}
                    </span>
                    <span className="font-mono text-[11px]">
                      Balance: ${Number(selectedCustomer.account_balance || 0).toLocaleString()} · Limit:{' '}
                      {selectedCustomer.credit_limit ? `$${Number(selectedCustomer.credit_limit).toLocaleString()}` : 'Cash / Unlimited'}
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                  <div>
                    <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">Date</label>
                    <input
                      type="date"
                      value={quoteDate}
                      onChange={(e) => setQuoteDate(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                  {sagePriceListOptions.length > 0 && (
                    <div>
                      <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-teal-700">
                        Sage Price List
                      </label>
                      <select
                        value={selectedPriceListId}
                        onChange={(e) => handlePriceListChange(Number(e.target.value))}
                        className="w-full rounded-lg border border-teal-300 bg-teal-50/50 px-2 py-1.5 text-xs font-bold text-slate-900"
                      >
                        {sagePriceListOptions.map((pl) => (
                          <option key={pl.id} value={pl.id}>
                            {pl.name} ({pl.currency})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      Currency {currency === 'ZWG' ? `(1:${usdToZwgRate})` : ''}
                    </label>
                    <select
                      value={currency}
                      onChange={(e) => handleCurrencySwitch(e.target.value as 'USD' | 'ZWG')}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold"
                    >
                      <option value="USD">USD</option>
                      <option value="ZWG">ZWG (ZiG)</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">Ship To</label>
                    <input
                      type="text"
                      value={shipTo}
                      onChange={(e) => setShipTo(e.target.value)}
                      placeholder="Same as customer"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">Customer VAT #</label>
                    <input
                      type="text"
                      value={customerVat}
                      onChange={(e) => setCustomerVat(e.target.value)}
                      placeholder="Optional"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">BP Number</label>
                    <input
                      type="text"
                      value={customerBp}
                      onChange={(e) => setCustomerBp(e.target.value)}
                      placeholder="Optional"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">Order No</label>
                    <input
                      type="text"
                      value={orderRef}
                      onChange={(e) => setOrderRef(e.target.value)}
                      placeholder="Optional"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-teal-700">
                      <span>Quotation Ref</span>
                      {!isFinanceOrAdmin && <Lock className="h-2.5 w-2.5 text-slate-400" />}
                    </label>
                    <input
                      type="text"
                      readOnly={!isFinanceOrAdmin}
                      value={isFinanceOrAdmin ? invoiceRef : (editingId ? (quotations.find((q) => q.id === editingId)?.quote_number || 'Auto HFQN') : 'Auto HFQN')}
                      onChange={(e) => {
                        if (!isFinanceOrAdmin) return;
                        setInvoiceRef(e.target.value);
                      }}
                      placeholder="Auto Quote # (HFQN)"
                      title={!isFinanceOrAdmin ? 'Auto-assigned Quotation number — prevents disguising a quotation as an invoice' : undefined}
                      className={`w-full rounded-lg border px-2.5 py-1.5 text-xs font-mono font-semibold focus:outline-none ${
                        isFinanceOrAdmin
                          ? 'border-teal-300 bg-white text-slate-900 focus:border-teal-600'
                          : 'border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed'
                      }`}
                    />
                  </div>
                </div>
              </section>

              {/* Section 2: Quotation Products (Chicks, Feeds, Equipment, Vet Meds & Custom) */}
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                  <div className="flex items-center gap-2">
                    <span className="flex h-5 w-5 items-center justify-center rounded-md bg-[#0a1829] text-[10px] font-extrabold text-amber-400">
                      2
                    </span>
                    <div>
                      <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#0a1829]">
                        Quoted Products &amp; Pricing
                      </h3>
                      <p className="text-[10.5px] text-slate-500">
                        Search Feeds (e.g. BSC50, RRG05), Chicks (DOC), Equipment (TF3, WF9), Vet Meds (ASHO100, STRINT100), or type any custom item.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDraftLines((prev) => [...prev, makeEmptyDraftLine(true)])}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-800 hover:bg-indigo-100"
                      title="Quote a material, service, or item not listed in the system catalog"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add Other / Custom Material
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraftLines((prev) => [...prev, makeEmptyDraftLine()])}
                      className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-bold text-teal-800 hover:bg-teal-100"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add Line
                    </button>
                  </div>
                </div>

                <div className="space-y-2.5">
                  {computedDraft.evaluated.map((line, idx) => {
                    const isCustomRow = Boolean(line.is_custom);
                    return (
                      <div
                        key={line.rowKey}
                        className={`rounded-xl border p-2.5 grid grid-cols-12 gap-2 items-end ${
                          isCustomRow
                            ? 'border-indigo-200 bg-indigo-50/40'
                            : 'border-slate-200 bg-slate-50/70'
                        }`}
                      >
                        {isCustomRow && (
                          <div className="col-span-12 flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-indigo-200/70">
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-100 px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-indigo-800">
                              Custom / Non-System Material
                            </span>
                            <div className="flex items-center gap-2 text-[10.5px]">
                              <label className="flex items-center gap-1 font-semibold text-slate-600">
                                <span>Unit:</span>
                                <input
                                  type="text"
                                  value={line.unit}
                                  onChange={(e) =>
                                    setDraftLines((prev) =>
                                      prev.map((r) => (r.rowKey === line.rowKey ? { ...r, unit: e.target.value } : r))
                                    )
                                  }
                                  placeholder="e.g. bags, kg, each"
                                  className="w-24 rounded-md border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-800 focus:border-indigo-500 focus:outline-none"
                                />
                              </label>
                              <label className="flex items-center gap-1 font-semibold text-slate-600">
                                <span>VAT %:</span>
                                <select
                                  value={String(Number(line.vat_pct_raw || 0))}
                                  onChange={(e) =>
                                    setDraftLines((prev) =>
                                      prev.map((r) => (r.rowKey === line.rowKey ? { ...r, vat_pct_raw: e.target.value } : r))
                                    )
                                  }
                                  className="rounded-md border border-indigo-200 bg-white px-1.5 py-0.5 text-[11px] font-mono font-bold text-slate-800 focus:border-indigo-500 focus:outline-none"
                                >
                                  <option value="0">0%</option>
                                  <option value="15">15%</option>
                                </select>
                              </label>
                            </div>
                          </div>
                        )}

                        {/* Easy Single-Tap Product / Material Picker Button */}
                        <div className="col-span-12 sm:col-span-6">
                          <label className="mb-1 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            <span>{isCustomRow ? `Custom Material #${idx + 1} *` : `Material / Product #${idx + 1} *`}</span>
                            {!isCustomRow && line.item_code && (
                              <button
                                type="button"
                                onClick={() => {
                                  setCatalogQuery('');
                                  setCatalogCategory('All');
                                  setOpenCatalogRowKey(line.rowKey);
                                }}
                                className="text-[10px] font-bold normal-case text-teal-700 hover:underline"
                              >
                                Change
                              </button>
                            )}
                          </label>
                          {isCustomRow ? (
                            <div className="grid grid-cols-12 gap-1.5">
                              <input
                                type="text"
                                value={line.item_code}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setDraftLines((prev) =>
                                    prev.map((r) => (r.rowKey === line.rowKey ? { ...r, item_code: val } : r))
                                  );
                                }}
                                placeholder="CUSTOM"
                                className="col-span-4 h-10 sm:h-9 rounded-xl border border-indigo-300 bg-white px-2.5 font-mono text-xs font-extrabold uppercase text-indigo-900 focus:border-indigo-600 focus:outline-none"
                              />
                              <input
                                type="text"
                                autoFocus={!line.description}
                                value={line.description}
                                onChange={(e) =>
                                  setDraftLines((prev) =>
                                    prev.map((r) => (r.rowKey === line.rowKey ? { ...r, description: e.target.value } : r))
                                  )
                                }
                                placeholder="Type material name, transport, packaging..."
                                className="col-span-8 h-10 sm:h-9 rounded-xl border border-indigo-300 bg-white px-3 text-xs font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
                              />
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setCatalogQuery('');
                                setCatalogCategory('All');
                                setOpenCatalogRowKey(line.rowKey);
                              }}
                              className={`group w-full min-h-[42px] sm:min-h-[38px] rounded-xl border px-3 py-2 text-left flex items-center justify-between gap-2 transition ${
                                line.item_code || line.description
                                  ? 'border-teal-300 bg-white hover:border-teal-500 hover:bg-teal-50/40'
                                  : 'border-dashed border-teal-400 bg-teal-50/40 hover:bg-teal-50'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${
                                  line.item_code || line.description
                                    ? 'bg-[#0a1829] text-amber-300'
                                    : 'bg-teal-600 text-white'
                                }`}>
                                  <Search className="h-3.5 w-3.5" />
                                </span>
                                {line.item_code || line.description ? (
                                  <div className="min-w-0 flex-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-black text-[#0a1829] shrink-0">
                                      {line.item_code || 'ITEM'}
                                    </span>
                                    <span className="text-xs font-bold text-slate-800 truncate">
                                      {line.description || 'Tap to select description'}
                                    </span>
                                  </div>
                                ) : (
                                  <span className="text-xs font-extrabold text-teal-800 truncate">
                                    Tap to pick a product (Feeds, Chicks, Equipment...)
                                  </span>
                                )}
                              </div>
                              <ChevronDown className="h-4 w-4 shrink-0 text-slate-400 group-hover:text-teal-700" />
                            </button>
                          )}
                        </div>

                        {/* Qty */}
                        <div className="col-span-5 sm:col-span-1">
                          <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            Qty *
                          </label>
                          <input
                            type="number"
                            inputMode="decimal"
                            min="0.01"
                            step="any"
                            value={line.quantity_raw}
                            onChange={(e) =>
                              setDraftLines((prev) =>
                                prev.map((r) => (r.rowKey === line.rowKey ? { ...r, quantity_raw: e.target.value } : r))
                              )
                            }
                            placeholder="10"
                            className="h-10 sm:h-9 w-full rounded-xl border border-slate-300 bg-white px-2 text-right font-mono text-xs font-bold text-slate-900 focus:border-teal-600 focus:outline-none"
                          />
                        </div>

                        {/* Price (Incl.) — ALWAYS locked for non-Finance/non-Admin users (even unpriced or custom items) */}
                        {(() => {
                          const isPriceLocked = !isFinanceOrAdmin;
                          const hasNoPriceYet = isPriceLocked && !(Number(line.unit_price_raw || 0) > 0);
                          return (
                            <div className="col-span-7 sm:col-span-2">
                              <label className="mb-1 flex items-center justify-between gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                                <span>Price ({currency})</span>
                                {isPriceLocked && (
                                  <span
                                    className="inline-flex items-center gap-0.5 text-[9.5px] font-bold text-slate-400"
                                    title="Prices are strictly controlled by Finance — cannot be entered or changed"
                                  >
                                    <Lock className="h-2.5 w-2.5" /> Locked
                                  </span>
                                )}
                              </label>
                              <input
                                type={hasNoPriceYet ? 'text' : 'number'}
                                min={hasNoPriceYet ? undefined : '0'}
                                step={hasNoPriceYet ? undefined : 'any'}
                                readOnly={isPriceLocked}
                                disabled={isPriceLocked}
                                tabIndex={isPriceLocked ? -1 : undefined}
                                value={hasNoPriceYet ? 'POA (Finance)' : line.unit_price_raw}
                                onChange={(e) => {
                                  if (isPriceLocked) return;
                                  setDraftLines((prev) =>
                                    prev.map((r) => (r.rowKey === line.rowKey ? { ...r, unit_price_raw: e.target.value } : r))
                                  );
                                }}
                                placeholder="0.00"
                                title={
                                  isPriceLocked
                                    ? 'Locked — only Finance/Admin can enter or change selling prices.'
                                    : undefined
                                }
                                className={`h-10 sm:h-9 w-full rounded-xl border px-2 text-right font-mono text-xs font-bold ${
                                  isPriceLocked
                                    ? 'border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed select-none'
                                    : 'border-slate-300 bg-white text-slate-900 focus:border-teal-600 focus:outline-none'
                                }`}
                              />
                            </div>
                          );
                        })()}

                        {/* Discount Figure (per unit) — system auto-calculates Disc % */}
                        <div className="col-span-10 sm:col-span-2">
                          <label className="mb-1 flex items-center justify-between gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            <span title="Amount OFF per unit (NOT the final price)">Disc Off ({currency}/u)</span>
                            {line.discPct > 0 && (
                              <span
                                className={`rounded px-1 py-0.2 font-mono text-[9.5px] font-extrabold ${
                                  line.discPct > 50
                                    ? 'bg-rose-100 text-rose-800'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {line.discPct.toFixed(2)}%
                              </span>
                            )}
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={line.discount_amount_raw}
                            disabled={!isFinanceOrAdmin && !(Number(line.unit_price_raw || 0) > 0)}
                            onChange={(e) => {
                              const rawVal = e.target.value;
                              const amt = Math.max(0, Number(rawVal || 0));
                              const unitPrice = Math.max(0, Number(line.unit_price_raw || 0));
                              const autoPct =
                                unitPrice > 0 && amt > 0
                                  ? Math.min(100, Math.round((amt / unitPrice) * 10000) / 100)
                                  : 0;
                              setDraftLines((prev) =>
                                prev.map((r) =>
                                  r.rowKey === line.rowKey
                                    ? {
                                        ...r,
                                        discount_amount_raw: rawVal,
                                        discount_pct_raw: String(autoPct),
                                      }
                                    : r
                                )
                              );
                            }}
                            placeholder="0.00 off"
                            title="Enter the dollar amount OFF per unit (e.g. 1.00 = $1 off), NOT the final price."
                            className={`h-10 sm:h-9 w-full rounded-xl border px-2 text-right font-mono text-xs font-bold focus:outline-none ${
                              !isFinanceOrAdmin && !(Number(line.unit_price_raw || 0) > 0)
                                ? 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                                : 'border-slate-300 bg-white text-slate-900 focus:border-teal-600'
                            }`}
                          />
                        </div>

                        {/* Line Total + Delete */}
                        <div className="col-span-2 sm:col-span-1 flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              setDraftLines((prev) =>
                                prev.length <= 1 ? [makeEmptyDraftLine()] : prev.filter((r) => r.rowKey !== line.rowKey)
                              )
                            }
                            className="flex h-10 w-full sm:h-9 sm:w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-400 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 shrink-0"
                            title="Remove line"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        {line.qty > 0 && line.price > 0 && (
                          <div className="col-span-12 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[11px] font-mono text-slate-600 pt-0.5">
                            {line.discPerUnit > 0 && (
                              <span className="text-amber-700 font-semibold">
                                Net: {fmtCurrency(Math.max(0, line.price - line.discPerUnit), currency)}/unit · Auto Disc:{' '}
                                <strong>{line.discPct.toFixed(2)}%</strong> (-{fmtCurrency(line.lineDisc, currency)})
                              </span>
                            )}
                            <span>
                              Line Total:{' '}
                              <strong className="text-teal-800">{fmtCurrency(line.lineTotal, currency)}</strong>
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Always-visible Add Line controls right below the last item */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const nextLine = makeEmptyDraftLine();
                        setDraftLines((prev) => [...prev, nextLine]);
                        setCatalogQuery('');
                        setCatalogCategory('All');
                        setOpenCatalogRowKey(nextLine.rowKey);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-3.5 py-2 text-xs font-extrabold text-white shadow-xs transition hover:bg-teal-700"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add Line &amp; Browse Products
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraftLines((prev) => [...prev, makeEmptyDraftLine(true)])}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-extrabold text-white shadow-xs transition hover:bg-indigo-700"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add Other / Custom Material
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraftLines((prev) => [...prev, makeEmptyDraftLine()])}
                      className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-100"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add Blank Line
                    </button>
                  </div>
                  <span className="text-[11px] font-medium text-slate-400">
                    {draftLines.length} {draftLines.length === 1 ? 'line' : 'lines'} · {unifiedCatalog.length} products in catalog
                  </span>
                </div>

                {!isFinanceOrAdmin && (
                  <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-medium text-slate-600 flex items-center gap-1.5">
                    <Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span>
                      All selling prices (including unpriced &amp; custom items) are strictly locked to <strong>Finance</strong>. No discount = instant official quotation.
                    </span>
                  </p>
                )}

                {computedDraft.maxDiscPct > 0 && !isFinanceOrAdmin && (
                  <p
                    className={`rounded-lg border px-3 py-2 text-xs font-semibold ${
                      computedDraft.maxDiscPct > 50
                        ? 'border-rose-300 bg-rose-50 text-rose-900'
                        : 'border-amber-300 bg-amber-50 text-amber-900'
                    }`}
                  >
                    {computedDraft.maxDiscPct > 50
                      ? `Discount (${computedDraft.maxDiscPct.toFixed(1)}%) looks too high — enter the amount OFF per unit (e.g. 1.00 = $1 off), NOT the final price.`
                      : `Discount applied (${computedDraft.maxDiscPct}%) — quotation will be sent to Finance for approval before PDF & WhatsApp release.`}
                  </p>
                )}
              </section>

              {/* Section 3: Notes, Banking Details & Totals Strip */}
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                  <div className="sm:col-span-7">
                    <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      Quotation Notes / Remarks (Optional)
                    </label>
                    <input
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="e.g. Prices valid for 7 days while stocks last."
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div className="sm:col-span-5 flex items-end justify-end">
                    {isFinanceOrAdmin ? (
                      <button
                        type="button"
                        onClick={() => setShowBankEditor((v) => !v)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                      >
                        <Landmark className="h-3.5 w-3.5 text-teal-600" />
                        {showBankEditor ? 'Hide Banking Details' : `Banking: ${banking.bank} (${banking.account_number})`}
                      </button>
                    ) : (
                      <span
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-500"
                        title="Company banking details are locked to Finance/Admin"
                      >
                        <Lock className="h-3 w-3 text-slate-400" />
                        Banking: {banking.bank} ({banking.account_number})
                      </span>
                    )}
                  </div>
                </div>

                {showBankEditor && isFinanceOrAdmin && (
                  <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    {currency === 'ZWG' && (
                      <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900">
                        ZWG quotation selected — confirm or update the ZWG bank account number below if different from the USD FCA account.
                      </p>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500">Account Name</label>
                      <input
                        value={banking.account_name}
                        onChange={(e) => setBanking({ ...banking, account_name: e.target.value })}
                        className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500">Account #</label>
                      <input
                        value={banking.account_number}
                        onChange={(e) => setBanking({ ...banking, account_number: e.target.value })}
                        className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500">Bank</label>
                      <input
                        value={banking.bank}
                        onChange={(e) => setBanking({ ...banking, bank: e.target.value })}
                        className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500">Branch</label>
                      <input
                        value={banking.branch}
                        onChange={(e) => setBanking({ ...banking, branch: e.target.value })}
                        className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500">Swift Code</label>
                      <input
                        value={banking.swift_code}
                        onChange={(e) => setBanking({ ...banking, swift_code: e.target.value })}
                        className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500">Branch Code</label>
                      <input
                        value={banking.branch_code}
                        onChange={(e) => setBanking({ ...banking, branch_code: e.target.value })}
                        className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono"
                      />
                    </div>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#0a1829] px-4 py-3 text-white">
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <span>
                      Subtotal: <strong className="font-mono">{fmtCurrency(computedDraft.subtotal, currency)}</strong>
                    </span>
                    {computedDraft.discountAmount > 0 && (
                      <span className="text-amber-300">
                        Discount: <strong className="font-mono">-{fmtCurrency(computedDraft.discountAmount, currency)}</strong>
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-base font-extrabold text-teal-300">
                    Grand Total: {fmtCurrency(computedDraft.grandTotal, currency)}
                  </div>
                </div>
              </section>
            </form>

            {/* Sticky Footer */}
            {(() => {
              const draftBal = Number(selectedCustomer?.account_balance || 0);
              const draftLim = selectedCustomer?.credit_limit != null ? Number(selectedCustomer.credit_limit) : null;
              const draftCreditBlocked =
                customerMode === 'account' &&
                Boolean(selectedCustomer && (selectedCustomer.on_hold || (draftLim !== null && draftLim > 0 && draftBal + computedDraft.grandTotal > draftLim)));
              const willRequireFinanceApproval =
                !isFinanceOrAdmin && (computedDraft.maxDiscPct > 0 || draftCreditBlocked);

              return (
                <div className="shrink-0 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-t border-slate-200 bg-white px-3.5 sm:px-5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                  <p className={`text-[11px] sm:text-xs ${willRequireFinanceApproval ? 'font-semibold text-amber-800' : 'hidden sm:block text-slate-500'}`}>
                    {willRequireFinanceApproval
                      ? draftCreditBlocked
                        ? 'Credit account on hold / over limit — sends to Finance first.'
                        : 'Discount applied — sends to Finance for approval first.'
                      : 'No discount — saves directly as Approved Quotation & opens PDF.'}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 sm:ml-auto w-full sm:w-auto">
                    {inProgressDraft && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => {
                          if (window.confirm('Discard this in-progress draft and close?')) {
                            clearInProgressDraft();
                            setShowForm(false);
                          }
                        }}
                        className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 sm:py-2 text-xs font-bold text-rose-700 hover:bg-rose-100"
                      >
                        Discard
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleCloseFormModal}
                      className="rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 sm:py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                    >
                      Save Draft
                    </button>
                    <button
                      type="submit"
                      form="merchandiser-quotation-form"
                      disabled={saving}
                      className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-xl px-4 sm:px-5 py-2.5 sm:py-2 text-xs font-extrabold text-white shadow-sm disabled:opacity-60 ${
                        willRequireFinanceApproval
                          ? 'bg-sky-700 hover:bg-sky-800'
                          : 'bg-[#f39200] hover:bg-[#d98100]'
                      }`}
                    >
                      {saving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : willRequireFinanceApproval ? (
                        <Lock className="h-3.5 w-3.5" />
                      ) : (
                        <Printer className="h-3.5 w-3.5" />
                      )}
                      {saving
                        ? 'Submitting...'
                        : willRequireFinanceApproval
                          ? 'Send to Finance'
                          : editingId
                            ? 'Update & Preview'
                            : 'Save & Preview Quote'}
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Signature Hyperfeeds Product Picker — matches GRNMaterialPicker aesthetic, compact on phone/tablet/desktop */}
      {openCatalogRowKey && (() => {
        const resolveDisplayPrice = (item: CatalogItem) => {
          const codeKey = item.item_code.toUpperCase();
          const liveSage = activeSagePriceMap.get(codeKey);
          const baseUsd = priceMemory[codeKey] ?? item.default_price;
          const price =
            liveSage !== undefined
              ? liveSage.incl
              : baseUsd !== undefined
                ? currency === 'ZWG'
                  ? Math.round(baseUsd * usdToZwgRate * 100) / 100
                  : baseUsd
                : undefined;
          return { price, vatPct: liveSage?.vatPct || 0 };
        };

        const groupOrder: Array<{
          cat: 'Finished Feeds' | 'Chicks' | 'Equipment & Vet Meds';
          label: string;
          Icon: typeof Wheat;
          iconWrap: string;
          headingColor: string;
        }> = [
          {
            cat: 'Finished Feeds',
            label: 'Finished Feeds',
            Icon: Wheat,
            iconWrap: 'bg-emerald-50 text-emerald-700 border border-emerald-200/80',
            headingColor: 'text-emerald-800',
          },
          {
            cat: 'Chicks',
            label: 'Day-Old Chicks',
            Icon: Sparkles,
            iconWrap: 'bg-amber-50 text-amber-700 border border-amber-200/80',
            headingColor: 'text-amber-800',
          },
          {
            cat: 'Equipment & Vet Meds',
            label: 'Equipment & Vet Meds',
            Icon: Package,
            iconWrap: 'bg-sky-50 text-sky-700 border border-sky-200/80',
            headingColor: 'text-sky-800',
          },
        ];

        const visibleFiltered = catalogPricedOnly
          ? filteredCatalog.filter((item) => {
              const p = resolveDisplayPrice(item).price;
              return p !== undefined && p > 0;
            })
          : filteredCatalog;

        const pricedCountTotal = filteredCatalog.filter((item) => {
          const p = resolveDisplayPrice(item).price;
          return p !== undefined && p > 0;
        }).length;

        const groupedItems = groupOrder
          .map((g) => {
            const rows = visibleFiltered
              .filter((item) => item.category === g.cat)
              .sort((a, b) => {
                const pa = resolveDisplayPrice(a).price ?? 0;
                const pb = resolveDisplayPrice(b).price ?? 0;
                const aPriced = pa > 0 ? 0 : 1;
                const bPriced = pb > 0 ? 0 : 1;
                if (aPriced !== bPriced) return aPriced - bPriced;
                return a.description.localeCompare(b.description);
              });
            return { ...g, rows };
          })
          .filter((g) => g.rows.length > 0);

        return (
        <div
          className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-slate-950/60 sm:p-4 backdrop-blur-[2px] overflow-hidden overscroll-contain"
          role="dialog"
          aria-modal="true"
          onClick={() => setOpenCatalogRowKey(null)}
        >
          <div
            className="flex h-[84dvh] sm:h-[min(600px,80vh)] w-full sm:w-[min(94vw,640px)] flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white shadow-2xl overscroll-contain"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Solid Glossy Header matching Hyperfeeds ERP Hero & GRNMaterialPicker */}
            <div className="shrink-0 bg-gradient-to-r from-[#061423] via-[#0b2339] to-[#083b46] px-4 py-3 text-white border-b border-teal-400/25">
              <div className="sm:hidden flex justify-center pb-2">
                <span className="h-1 w-10 rounded-full bg-white/25" />
              </div>
              <div className="flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange-500/20 border border-orange-400/35 text-orange-300">
                    <Package className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-sm font-extrabold tracking-tight truncate">
                      Product Catalogue
                    </h3>
                    <p className="text-[11px] text-slate-300 truncate">
                      Tap any product to add · Live <strong className="text-amber-300">{currency}</strong> prices
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="rounded-md bg-orange-400/15 border border-orange-400/30 px-2 py-0.5 font-mono text-[11px] font-bold text-orange-200">
                    {visibleFiltered.length} items
                  </span>
                  <button
                    type="button"
                    onClick={() => setOpenCatalogRowKey(null)}
                    className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
                    aria-label="Close product catalogue"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* Clean Search Bar */}
            <div className="shrink-0 border-b border-slate-200 bg-white px-3.5 sm:px-4 py-2.5">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                  placeholder="Search product name or SKU (e.g. Starter, BSC50, DOC)..."
                  className="h-10 sm:h-11 w-full rounded-xl border border-slate-300 bg-slate-50 pl-10 pr-9 text-xs sm:text-sm font-semibold text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-orange-500 focus:bg-white focus:ring-2 focus:ring-orange-500/20"
                />
                {catalogQuery && (
                  <button
                    type="button"
                    onClick={() => setCatalogQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    title="Clear search"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Warm Brand Category Filter Pills + Priced-Only Toggle */}
            <div className="shrink-0 flex flex-nowrap overflow-x-auto items-center gap-1.5 border-b border-orange-200 bg-[#fff7ed] px-3.5 sm:px-4 py-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {(
                [
                  { key: 'All', short: 'All', Icon: Layers },
                  { key: 'Finished Feeds', short: 'Feeds', Icon: Wheat },
                  { key: 'Chicks', short: 'Chicks', Icon: Sparkles },
                  { key: 'Equipment & Vet Meds', short: 'Equip & Vet', Icon: Package },
                ] as const
              ).map(({ key: cat, short, Icon }) => {
                const active = catalogCategory === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCatalogCategory(cat)}
                    className={`shrink-0 inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold whitespace-nowrap transition ${
                      active
                        ? 'border-[#f97316] bg-[#f97316] text-white shadow-xs'
                        : 'border-orange-200 bg-white text-[#09072c] hover:border-orange-400 hover:bg-orange-50'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{short}</span>
                    <span
                      className={`rounded-full px-1 font-mono text-[10px] ${
                        active ? 'bg-white/25 text-white' : 'bg-orange-50 text-orange-800'
                      }`}
                    >
                      {catalogCategoryCounts[cat]}
                    </span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setCatalogPricedOnly((v) => !v)}
                className={`ml-auto shrink-0 inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold whitespace-nowrap transition ${
                  catalogPricedOnly
                    ? 'border-emerald-600 bg-emerald-600 text-white shadow-xs'
                    : 'border-emerald-200 bg-white text-emerald-800 hover:bg-emerald-50'
                }`}
                title="Hide items without a live price"
              >
                <DollarSign className="h-3 w-3" />
                <span>Priced</span>
                <span
                  className={`rounded-full px-1 font-mono text-[10px] ${
                    catalogPricedOnly ? 'bg-white/25 text-white' : 'bg-emerald-50 text-emerald-700'
                  }`}
                >
                  {pricedCountTotal}
                </span>
              </button>
            </div>

            {/* Grouped, Icon-Led Product List (Product Name first, SKU badge below, Price pill right) */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-white p-2 sm:p-2.5">
              {groupedItems.length === 0 ? (
                <div className="py-10 px-4 text-center">
                  <p className="text-sm font-extrabold text-slate-800">
                    {catalogQuery.trim()
                      ? `No products matched "${catalogQuery.trim()}"`
                      : 'No priced products in this category'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {catalogPricedOnly
                      ? 'Turn off "Priced" to see all items, or add a custom material below.'
                      : isFinanceOrAdmin
                        ? 'Try another search term or add it as a custom material.'
                        : 'Try another search term or add it as a custom item (POA for Finance).'}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                    {catalogPricedOnly && (
                      <button
                        type="button"
                        onClick={() => setCatalogPricedOnly(false)}
                        className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                      >
                        Show All Items
                      </button>
                    )}
                    {catalogQuery.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          const raw = catalogQuery.trim();
                          setDraftLines((prev) =>
                            prev.map((r) =>
                              r.rowKey === openCatalogRowKey
                                ? {
                                    ...r,
                                    formulation_id: null,
                                    item_code: 'CUSTOM',
                                    description: raw,
                                    is_custom: true,
                                  }
                                : r
                            )
                          );
                          setOpenCatalogRowKey(null);
                          setCatalogQuery('');
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-indigo-700"
                      >
                        <Plus className="h-3.5 w-3.5" /> Add &ldquo;{catalogQuery.trim()}&rdquo; as Custom
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {groupedItems.map(({ cat, label, Icon, iconWrap, headingColor, rows }) => (
                    <div key={cat}>
                      <div className={`sticky top-0 z-10 flex items-center gap-2 rounded-lg bg-slate-50/95 px-3 py-1.5 text-[10.5px] font-extrabold uppercase tracking-wider backdrop-blur-xs border border-slate-100 ${headingColor}`}>
                        <Icon className="h-3.5 w-3.5" />
                        <span>{label}</span>
                        <span className="ml-auto font-mono text-[10px] text-slate-400">{rows.length}</span>
                      </div>

                      <div className="mt-1 divide-y divide-slate-100">
                        {rows.map((item) => {
                          const codeKey = item.item_code.toUpperCase();
                          const { price: displayPrice, vatPct } = resolveDisplayPrice(item);
                          const alreadyInQuote = draftLines.some(
                            (r) => String(r.item_code || '').trim().toUpperCase() === codeKey && r.rowKey !== openCatalogRowKey
                          );
                          const isCurrentRowItem = draftLines.some(
                            (r) => r.rowKey === openCatalogRowKey && String(r.item_code || '').trim().toUpperCase() === codeKey
                          );

                          return (
                            <button
                              key={item.key}
                              type="button"
                              onClick={() => applyCatalogItemToRow(openCatalogRowKey, item)}
                              className={`group flex w-full items-center gap-2.5 sm:gap-3 rounded-xl px-2.5 sm:px-3 py-2 text-left transition ${
                                isCurrentRowItem
                                  ? 'bg-orange-50 ring-1 ring-orange-300'
                                  : 'bg-white hover:bg-slate-50 active:bg-orange-50/60'
                              }`}
                            >
                              <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${iconWrap}`}>
                                <Icon className="h-4 w-4" />
                              </span>

                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[13px] font-bold text-slate-900 group-hover:text-[#0a1829]">
                                  {item.description}
                                </p>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                  <span className="rounded bg-slate-100 border border-slate-200/80 px-1.5 py-0.2 font-mono text-[10px] font-extrabold text-slate-600">
                                    {item.item_code}
                                  </span>
                                  {vatPct > 0 && (
                                    <span className="text-[9.5px] font-semibold text-slate-400">
                                      incl. {vatPct}% VAT
                                    </span>
                                  )}
                                  {(isCurrentRowItem || alreadyInQuote) && (
                                    <span className="inline-flex items-center gap-0.5 rounded bg-teal-600 px-1.5 py-0.2 text-[9px] font-extrabold text-white">
                                      <CheckCircle2 className="h-2.5 w-2.5" />
                                      {isCurrentRowItem ? 'Selected' : 'In quote'}
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="shrink-0 flex items-center gap-2">
                                {displayPrice !== undefined && displayPrice > 0 ? (
                                  <span className="rounded-lg bg-emerald-50 border border-emerald-200/80 px-2.5 py-1 font-mono text-xs font-extrabold text-emerald-800 tabular-nums">
                                    {currency === 'ZWG'
                                      ? `ZWG ${displayPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                      : `$${displayPrice.toFixed(2)}`}
                                  </span>
                                ) : (
                                  <span className="rounded-lg bg-slate-100 border border-slate-200/70 px-2 py-1 text-[10px] font-bold text-slate-400">
                                    {isFinanceOrAdmin ? 'Set price' : 'POA'}
                                  </span>
                                )}
                                <span
                                  className={`hidden sm:flex h-7 w-7 items-center justify-center rounded-lg border transition ${
                                    isCurrentRowItem
                                      ? 'border-orange-400 bg-orange-500 text-white'
                                      : 'border-slate-200 bg-white text-slate-400 group-hover:border-[#f97316] group-hover:bg-[#f97316] group-hover:text-white'
                                  }`}
                                >
                                  {isCurrentRowItem ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Clean Footer */}
            <div className="shrink-0 flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 sm:px-4 pt-2 pb-[max(0.6rem,env(safe-area-inset-bottom))] text-[11px] text-slate-500">
              <span className="truncate font-medium">
                {visibleFiltered.length} product{visibleFiltered.length === 1 ? '' : 's'}
                {catalogPricedOnly ? ' (priced)' : ''}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const typed = catalogQuery.trim();
                    setDraftLines((prev) =>
                      prev.map((r) =>
                        r.rowKey === openCatalogRowKey
                          ? {
                              ...r,
                              formulation_id: null,
                              item_code: 'CUSTOM',
                              description: typed || r.description,
                              is_custom: true,
                            }
                          : r
                      )
                    );
                    setOpenCatalogRowKey(null);
                    setCatalogQuery('');
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-indigo-700"
                >
                  <Plus className="h-3.5 w-3.5" /> Custom Material
                </button>
                <button
                  type="button"
                  onClick={() => setOpenCatalogRowKey(null)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Convert Quotation to Dispatch Confirmation Modal */}
      {dispatchTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs overflow-hidden overscroll-contain"
          onClick={() => !convertingQuoteId && setDispatchTarget(null)}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between bg-gradient-to-r from-[#0a1829] via-[#0d2238] to-[#0f3344] px-5 py-4 text-white border-b-2 border-teal-500">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-teal-500/20 border border-teal-400/35 text-teal-300">
                  <Truck className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="text-sm font-extrabold tracking-tight">Convert to Dispatch Order</h3>
                  <p className="text-[11px] text-slate-300">Create a pending Dispatch Order from this quotation</p>
                </div>
              </div>
              <button
                type="button"
                disabled={Boolean(convertingQuoteId)}
                onClick={() => setDispatchTarget(null)}
                className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-5 text-xs">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-black text-[#0a1829]">{dispatchTarget.quote_number}</span>
                    <span className="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-600">
                      {dispatchTarget.account_code || 'GRA0001'}
                    </span>
                  </div>
                  <span className="font-mono text-sm font-black text-teal-700">
                    {fmtCurrency(dispatchTarget.total_amount, dispatchTarget.currency || 'USD')}
                  </span>
                </div>

                <div>
                  <p className="font-bold text-slate-900">{dispatchTarget.customer_name}</p>
                  <p className="text-[11px] text-slate-500">
                    Prepared by <span className="font-semibold text-slate-700">{dispatchTarget.rep_name || 'Merchandiser'}</span> ·{' '}
                    {dispatchTarget.lines.length} line item(s)
                  </p>
                </div>

                {dispatchTarget.lines.length > 0 && (
                  <div className="border-t border-slate-200/80 pt-2 space-y-1 max-h-28 overflow-y-auto">
                    {dispatchTarget.lines.map((l, idx) => (
                      <div key={`disp-line-${idx}`} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="truncate text-slate-700">
                          <span className="font-mono font-bold text-slate-500 mr-1.5">{l.item_code}</span>
                          {l.description}
                        </span>
                        <span className="shrink-0 font-mono font-bold text-slate-900">× {l.quantity}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 rounded-xl border border-teal-200/80 bg-teal-50/70 px-3 py-2 text-[11px] text-teal-900">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-600" />
                <span>
                  Will generate pending Dispatch Order{' '}
                  <strong className="font-mono">
                    DN-{dispatchTarget.quote_number.replace(/^(HFQN|QTN-)/i, '')}
                  </strong>{' '}
                  and mark this quotation as <strong>Dispatched</strong>.
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/80 px-5 py-3">
              <button
                type="button"
                disabled={Boolean(convertingQuoteId)}
                onClick={() => setDispatchTarget(null)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(convertingQuoteId)}
                onClick={() => void handleConvertToDispatch(dispatchTarget)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-extrabold text-white shadow-xs hover:bg-teal-700 disabled:opacity-60"
              >
                {convertingQuoteId === dispatchTarget.id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Truck className="h-3.5 w-3.5" />
                )}
                {convertingQuoteId === dispatchTarget.id ? 'Creating Dispatch...' : 'Confirm & Create Dispatch'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Quotation Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs overflow-hidden overscroll-contain"
          onClick={() => !deletingQuote && setDeleteTarget(null)}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-rose-100 bg-rose-50/70 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-100 text-rose-600">
                  <Trash2 className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">Delete Quotation</h3>
                  <p className="text-[11px] text-slate-500">This action cannot be undone</p>
                </div>
              </div>
              <button
                type="button"
                disabled={deletingQuote}
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-100/60 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-5 text-xs">
              <p className="text-slate-600">
                Are you sure you want to permanently remove this quotation?
              </p>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-black text-[#0a1829]">{deleteTarget.quote_number}</span>
                  <span className="font-mono text-sm font-black text-slate-900">
                    {fmtCurrency(deleteTarget.total_amount, deleteTarget.currency || 'USD')}
                  </span>
                </div>
                <p className="font-bold text-slate-800">{deleteTarget.customer_name}</p>
                <p className="text-[11px] text-slate-500">
                  {safeDateDisplay(deleteTarget.quote_date || deleteTarget.created_at)}
                  {safeTimeDisplay(deleteTarget.created_at) ? ` · ${safeTimeDisplay(deleteTarget.created_at)}` : ''} · Prepared by{' '}
                  <span className="font-semibold text-slate-700">{deleteTarget.rep_name || 'Merchandiser'}</span> ·{' '}
                  {deleteTarget.lines.length} item(s)
                </p>
              </div>

              {deleteTarget.status === 'converted' && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-800">
                  Note: This quotation was already converted to a Dispatch ({deleteTarget.delivery_note_ref || 'linked'}). Deleting it only removes the quotation record.
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-5 py-3">
              <button
                type="button"
                disabled={deletingQuote}
                onClick={() => setDeleteTarget(null)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingQuote}
                onClick={() => void confirmDeleteQuotation()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-extrabold text-white shadow-xs hover:bg-rose-700 disabled:opacity-60"
              >
                {deletingQuote ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                {deletingQuote ? 'Deleting...' : 'Delete Quotation'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Official Hyperfeeds Quotation Preview & Print/PDF Modal */}
      <QuotationPrintModal
        quotation={printQuote}
        open={Boolean(printQuote)}
        onClose={() => setPrintQuote(null)}
      />
    </div>
  );
}
