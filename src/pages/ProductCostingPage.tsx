import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Beaker,
  Calculator,
  CheckCircle2,
  Download,
  Edit3,
  FileSpreadsheet,
  GitCompare,
  Layers,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import {
  calculateFormulationCosting,
  compareFormulationVersions,
  EXCEL_REF_PACKAGING_BY_SIZE,
  EXCEL_REF_RM_COST_PER_TONNE,
  isFinishedFeedFormulation,
  isPackagingMaterial,
  type CostSourceKind,
  type FormulationIngredientRow,
  type FormulationRow,
  type FormulaNoticeRow,
  type ProductCostingResult,
  type RawMaterialRow,
  type ResolvedMaterialCost,
  type SageSellingPriceRow,
} from '../lib/productCostingEngine';

type CostingTab = 'summary' | 'workings' | 'materials' | 'changes';

function fmtUsd(val: number | null | undefined, decimals = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `$${val.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function fmtNum(val: number | null | undefined, decimals = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function marginTone(pct: number | null): {
  pill: string;
  bar: string;
  text: string;
  label: string;
} {
  if (pct === null) {
    return {
      pill: 'border-slate-200 bg-slate-100 text-slate-600',
      bar: 'bg-slate-300',
      text: 'text-slate-500',
      label: 'No SP',
    };
  }
  if (pct >= 25) {
    return {
      pill: 'border-emerald-200 bg-emerald-50 text-emerald-700',
      bar: 'bg-emerald-500',
      text: 'text-emerald-700',
      label: 'Strong',
    };
  }
  if (pct >= 18) {
    return {
      pill: 'border-teal-200 bg-teal-50 text-teal-700',
      bar: 'bg-teal-500',
      text: 'text-teal-700',
      label: 'Healthy',
    };
  }
  if (pct >= 12) {
    return {
      pill: 'border-amber-200 bg-amber-50 text-amber-800',
      bar: 'bg-amber-500',
      text: 'text-amber-700',
      label: 'Tight',
    };
  }
  return {
    pill: 'border-rose-200 bg-rose-50 text-rose-700',
    bar: 'bg-rose-500',
    text: 'text-rose-700',
    label: 'Low Margin',
  };
}

function sourceBadge(source: CostSourceKind): string {
  switch (source) {
    case 'GRN':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700';
    case 'COST_REGISTER':
      return 'border-sky-200 bg-sky-50 text-sky-700';
    case 'EXCEL_REF':
      return 'border-indigo-200 bg-indigo-50 text-indigo-700';
    default:
      return 'border-rose-200 bg-rose-50 text-rose-700';
  }
}

export default function ProductCostingPage() {
  const { user, profile } = useAuth();
  const role = String(profile?.role || '').toLowerCase();
  const canEditCosts = ['admin', 'administrator', 'finance', 'accountant'].includes(role);

  const [activeTab, setActiveTab] = useState<CostingTab>('summary');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Raw live datasets
  const [materialCosts, setMaterialCosts] = useState<ResolvedMaterialCost[]>([]);
  const [formulations, setFormulations] = useState<FormulationRow[]>([]);
  const [ingredientsByFormulation, setIngredientsByFormulation] = useState<
    Map<string, FormulationIngredientRow[]>
  >(new Map());
  const [sagePriceMap, setSagePriceMap] = useState<Map<string, number>>(new Map());
  const [formulaNotices, setFormulaNotices] = useState<FormulaNoticeRow[]>([]);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string>('');

  // Tab 1: Summary filters
  const [summarySearch, setSummarySearch] = useState('');
  const [familyFilter, setFamilyFilter] = useState<string>('All');
  const [packFilter, setPackFilter] = useState<string>('All');
  const [onlyLowMargin, setOnlyLowMargin] = useState(false);
  const [spTestOverrides, setSpTestOverrides] = useState<Record<string, number>>({});

  // Tab 2: Unit Cost Workings state
  const [selectedSku, setSelectedSku] = useState<string>('');
  const [selectedFormulationId, setSelectedFormulationId] = useState<string>('');
  const [workingsDisplayMode, setWorkingsDisplayMode] = useState<'cost' | 'kg' | 'both'>('both');
  const [whatIfEnabled, setWhatIfEnabled] = useState(false);
  const [whatIfOverrides, setWhatIfOverrides] = useState<
    Record<string, { kgPerTonne?: number; costPerTonne?: number }>
  >({});

  // Tab 3: GRN & Material Costs state
  const [matSearch, setMatSearch] = useState('');
  const [matTypeFilter, setMatTypeFilter] = useState<'all' | 'raw' | 'packaging' | 'unpriced'>('all');
  const [editCostTarget, setEditCostTarget] = useState<ResolvedMaterialCost | null>(null);
  const [editCostValue, setEditCostValue] = useState('');
  const [editCostDate, setEditCostDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [savingCost, setSavingCost] = useState(false);

  // Tab 4: Formula Changes Impact state
  const [compareSku, setCompareSku] = useState<string>('');
  const [compareOldId, setCompareOldId] = useState<string>('');
  const [compareNewId, setCompareNewId] = useState<string>('');

  const loadAllCostingData = useCallback(async (silent = false) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const [rmRes, grnRes, rcrRes, formRes, ingRes, spRes, noticeRes] = await Promise.all([
        supabase
          .from('raw_materials')
          .select('id, code, sage_code, name, unit, category, cost_per_unit')
          .eq('is_active', true)
          .order('name')
          .limit(1000),
        supabase
          .from('grn_items')
          .select(
            'raw_material_id, unit_cost, received_qty, created_at, grn:goods_received_notes!inner(id, grn_number, received_date, status, supplier:suppliers(name))'
          )
          .gt('unit_cost', 0)
          .in('grn.status', ['approved', 'synced', 'completed'])
          .order('created_at', { ascending: false })
          .limit(2000),
        supabase
          .from('rm_cost_register')
          .select('id, raw_material_id, effective_date, cost_per_tonne_usd, source, grn_id, created_at')
          .order('effective_date', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(2000),
        supabase
          .from('formulations')
          .select('id, code, sage_code, name, version, status, category, batch_size, batch_unit, updated_at, created_at')
          .neq('status', 'archived')
          .order('code')
          .order('version', { ascending: false })
          .limit(1000),
        supabase
          .from('formulation_ingredients')
          .select('id, formulation_id, raw_material_id, quantity, unit, percentage, sort_order')
          .order('sort_order', { ascending: true })
          .limit(10000),
        supabase
          .from('sage_selling_prices')
          .select('price_list_id, price_list_name, item_code, description, excl_price, incl_price, currency')
          .eq('price_list_id', 30)
          .limit(2000),
        supabase
          .from('formula_production_notices')
          .select(
            'id, serial_number, formulation_id, formulation_code, formulation_name, version, previous_version, is_formula_changed, change_summary, issued_by_name, issued_at'
          )
          .order('issued_at', { ascending: false })
          .limit(100),
      ]);

      const rms = (rmRes.data || []) as RawMaterialRow[];

      // Organize GRN history per material (sorted newest received_date first)
      const grnHistoryByMat = new Map<
        string,
        Array<{ unitCost: number; date: string; grnNumber: string; supplierName: string }>
      >();
      const rawGrnItems = (grnRes.data || []) as any[];
      rawGrnItems.sort((a, b) => {
        const da = String(a?.grn?.received_date || a?.created_at || '');
        const db = String(b?.grn?.received_date || b?.created_at || '');
        return db.localeCompare(da);
      });
      for (const item of rawGrnItems) {
        const rmId = item.raw_material_id;
        const uc = Number(item.unit_cost || 0);
        if (!rmId || !(uc > 0)) continue;
        const list = grnHistoryByMat.get(rmId) || [];
        list.push({
          unitCost: uc,
          date: String(item?.grn?.received_date || item?.created_at || '').slice(0, 10),
          grnNumber: String(item?.grn?.grn_number || 'GRN'),
          supplierName: String(item?.grn?.supplier?.name || ''),
        });
        grnHistoryByMat.set(rmId, list);
      }

      // Organize RM Cost Register history per material
      const rcrHistoryByMat = new Map<
        string,
        Array<{ costPerTonne: number; date: string; source: string }>
      >();
      for (const row of (rcrRes.data || []) as any[]) {
        const rmId = row.raw_material_id;
        const cpt = Number(row.cost_per_tonne_usd || 0);
        if (!rmId || !(cpt > 0)) continue;
        const list = rcrHistoryByMat.get(rmId) || [];
        list.push({
          costPerTonne: cpt,
          date: String(row.effective_date || row.created_at || '').slice(0, 10),
          source: String(row.source || 'MANUAL').toUpperCase(),
        });
        rcrHistoryByMat.set(rmId, list);
      }

      // Resolve master cost per material (Priority: Latest GRN vs Latest Manual Register by date -> Excel Ref)
      const resolvedCosts: ResolvedMaterialCost[] = rms.map((rm) => {
        const isPkg = isPackagingMaterial(rm);
        const grns = grnHistoryByMat.get(rm.id) || [];
        const rcrs = rcrHistoryByMat.get(rm.id) || [];
        const latestGrn = grns[0] || null;
        const prevGrn = grns.find((g) => Math.abs(g.unitCost - (latestGrn?.unitCost || 0)) > 0.0001) || null;
        const latestRcr = rcrs[0] || null;
        const prevRcr = rcrs.find((r) => Math.abs(r.costPerTonne - (latestRcr?.costPerTonne || 0)) > 0.01) || null;

        // If a manual Cost Register entry is strictly newer than the latest GRN, honour the manual update
        const preferRcr =
          latestRcr &&
          (!latestGrn || (latestRcr.source === 'MANUAL' && latestRcr.date >= latestGrn.date));

        if (preferRcr && latestRcr) {
          const perUnit = latestRcr.costPerTonne / 1000;
          const prevCpt = prevRcr ? prevRcr.costPerTonne : latestGrn ? latestGrn.unitCost * 1000 : null;
          const pct = prevCpt && prevCpt > 0 ? ((latestRcr.costPerTonne - prevCpt) / prevCpt) * 100 : null;
          return {
            raw_material_id: rm.id,
            code: rm.code,
            name: rm.name,
            unit: rm.unit || (isPkg ? 'units' : 'kg'),
            category: rm.category || (isPkg ? 'packaging' : 'raw'),
            is_packaging: isPkg,
            cost_per_tonne_usd: isPkg ? perUnit : latestRcr.costPerTonne,
            cost_per_unit_usd: perUnit,
            source: latestRcr.source === 'GRN' ? 'GRN' : 'COST_REGISTER',
            source_label: latestRcr.source === 'GRN' ? 'GRN Register' : 'Cost Register',
            effective_date: latestRcr.date || null,
            grn_number: latestGrn?.grnNumber || null,
            supplier_name: latestGrn?.supplierName || null,
            previous_cost_per_tonne_usd: prevCpt ? (isPkg ? prevCpt / 1000 : prevCpt) : null,
            cost_change_pct: pct,
          };
        }

        if (latestGrn) {
          const perUnit = latestGrn.unitCost;
          const perTonne = isPkg ? perUnit : perUnit * 1000;
          const prevVal = prevGrn ? (isPkg ? prevGrn.unitCost : prevGrn.unitCost * 1000) : null;
          const pct = prevVal && prevVal > 0 ? ((perTonne - prevVal) / prevVal) * 100 : null;
          return {
            raw_material_id: rm.id,
            code: rm.code,
            name: rm.name,
            unit: rm.unit || (isPkg ? 'units' : 'kg'),
            category: rm.category || (isPkg ? 'packaging' : 'raw'),
            is_packaging: isPkg,
            cost_per_tonne_usd: perTonne,
            cost_per_unit_usd: perUnit,
            source: 'GRN',
            source_label: latestGrn.grnNumber,
            effective_date: latestGrn.date || null,
            grn_number: latestGrn.grnNumber,
            supplier_name: latestGrn.supplierName || null,
            previous_cost_per_tonne_usd: prevVal,
            cost_change_pct: pct,
          };
        }

        // Fallback to PRODUCT_COSTING_SHEET_1.xlsm reference table (clearly labeled "Sheet Ref")
        const normName = String(rm.name || '').trim().toLowerCase();
        if (!isPkg) {
          const exactRef = EXCEL_REF_RM_COST_PER_TONNE[normName];
          const fuzzyRef =
            exactRef ??
            Object.entries(EXCEL_REF_RM_COST_PER_TONNE).find(
              ([k]) => normName.includes(k) || k.includes(normName)
            )?.[1];
          if (fuzzyRef !== undefined && fuzzyRef > 0) {
            return {
              raw_material_id: rm.id,
              code: rm.code,
              name: rm.name,
              unit: rm.unit || 'kg',
              category: rm.category || 'raw',
              is_packaging: false,
              cost_per_tonne_usd: fuzzyRef,
              cost_per_unit_usd: fuzzyRef / 1000,
              source: 'EXCEL_REF',
              source_label: 'Sheet Ref',
              effective_date: null,
              grn_number: null,
              supplier_name: null,
              previous_cost_per_tonne_usd: null,
              cost_change_pct: null,
            };
          }
        } else {
          const m = `${rm.code} ${rm.name}`.match(/\b(50|25|20|15|10|8|0?5)\s*(?:kg)?\b/i);
          const refBag = m ? EXCEL_REF_PACKAGING_BY_SIZE[String(Number(m[1]))] : undefined;
          if (refBag) {
            return {
              raw_material_id: rm.id,
              code: rm.code,
              name: rm.name,
              unit: rm.unit || 'units',
              category: 'packaging',
              is_packaging: true,
              cost_per_tonne_usd: refBag,
              cost_per_unit_usd: refBag,
              source: 'EXCEL_REF',
              source_label: 'Sheet Ref',
              effective_date: null,
              grn_number: null,
              supplier_name: null,
              previous_cost_per_tonne_usd: null,
              cost_change_pct: null,
            };
          }
        }

        return {
          raw_material_id: rm.id,
          code: rm.code,
          name: rm.name,
          unit: rm.unit || (isPkg ? 'units' : 'kg'),
          category: rm.category || (isPkg ? 'packaging' : 'raw'),
          is_packaging: isPkg,
          cost_per_tonne_usd: 0,
          cost_per_unit_usd: 0,
          source: 'UNPRICED',
          source_label: 'No GRN Cost',
          effective_date: null,
          grn_number: null,
          supplier_name: null,
          previous_cost_per_tonne_usd: null,
          cost_change_pct: null,
        };
      });

      setMaterialCosts(resolvedCosts);

      const forms = ((formRes.data || []) as FormulationRow[]).filter((f) =>
        isFinishedFeedFormulation(f)
      );
      setFormulations(forms);

      const ingMap = new Map<string, FormulationIngredientRow[]>();
      for (const ing of (ingRes.data || []) as FormulationIngredientRow[]) {
        const list = ingMap.get(ing.formulation_id) || [];
        list.push(ing);
        ingMap.set(ing.formulation_id, list);
      }
      setIngredientsByFormulation(ingMap);

      const spMap = new Map<string, number>();
      for (const sp of (spRes.data || []) as SageSellingPriceRow[]) {
        const code = String(sp.item_code || '').trim().toUpperCase();
        const price = Number(sp.incl_price || sp.excl_price || 0);
        if (code && price > 0) spMap.set(code, price);
      }
      setSagePriceMap(spMap);
      setFormulaNotices((noticeRes.data || []) as FormulaNoticeRow[]);
      setLastUpdatedAt(format(new Date(), 'dd MMM yyyy, HH:mm'));
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load live Product Costing data');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAllCostingData();
  }, [loadAllCostingData]);

  const materialCostMap = useMemo(
    () => new Map(materialCosts.map((m) => [m.raw_material_id, m])),
    [materialCosts]
  );

  // Group all non-archived formulations by SKU (sorted newest active version first)
  const versionsBySku = useMemo(() => {
    const grouped = new Map<string, FormulationRow[]>();
    for (const f of formulations) {
      const ings = ingredientsByFormulation.get(f.id) || [];
      if (ings.length === 0) continue;
      const sku = String(f.sage_code || f.code || '').trim().toUpperCase();
      if (!sku) continue;
      const list = grouped.get(sku) || [];
      list.push(f);
      grouped.set(sku, list);
    }
    for (const [, list] of grouped.entries()) {
      list.sort((a, b) => {
        const aActive = a.status === 'active' ? 1 : 0;
        const bActive = b.status === 'active' ? 1 : 0;
        if (bActive !== aActive) return bActive - aActive;
        return Number(b.version || 1) - Number(a.version || 1);
      });
    }
    return grouped;
  }, [formulations, ingredientsByFormulation]);

  // Master Executive Finished Products Summary (latest active formulation per SKU)
  const finishedProductsCosting = useMemo<ProductCostingResult[]>(() => {
    const rows: ProductCostingResult[] = [];
    for (const [sku, list] of versionsBySku.entries()) {
      const primary = list[0];
      const ings = ingredientsByFormulation.get(primary.id) || [];
      const result = calculateFormulationCosting({
        formulation: primary,
        ingredients: ings,
        materialCostMap,
        allMaterialCosts: materialCosts,
        sagePriceMap,
        versionCount: list.length,
        sellingPriceOverride: spTestOverrides[sku] ?? null,
      });
      if (result.total_formula_feed_kg > 0) {
        rows.push(result);
      }
    }
    return rows.sort((a, b) => {
      if (a.product_family !== b.product_family) {
        return a.product_family.localeCompare(b.product_family);
      }
      return a.sku.localeCompare(b.sku);
    });
  }, [versionsBySku, ingredientsByFormulation, materialCostMap, materialCosts, sagePriceMap, spTestOverrides]);

  // Default selected product for Tab 2 & Tab 4 once data loads
  useEffect(() => {
    if (!selectedSku && finishedProductsCosting.length > 0) {
      const preferred =
        finishedProductsCosting.find((p) => p.sku === 'BSC50') ||
        finishedProductsCosting.find((p) => p.sku === 'BFP50') ||
        finishedProductsCosting[0];
      setSelectedSku(preferred.sku);
      setSelectedFormulationId(preferred.formulation.id);
    }
  }, [selectedSku, finishedProductsCosting]);

  const multiVersionSkus = useMemo(() => {
    return Array.from(versionsBySku.entries())
      .filter(([, list]) => list.length > 1)
      .map(([sku, list]) => ({ sku, versions: list }))
      .sort((a, b) => b.versions.length - a.versions.length || a.sku.localeCompare(b.sku));
  }, [versionsBySku]);

  useEffect(() => {
    if (!compareSku && multiVersionSkus.length > 0) {
      const first = multiVersionSkus[0];
      setCompareSku(first.sku);
      setCompareNewId(first.versions[0].id);
      setCompareOldId(first.versions[1].id);
    }
  }, [compareSku, multiVersionSkus]);

  // Active Tab 2: Selected Product & Version (plus What-If simulation)
  const selectedSkuVersions = useMemo(
    () => (selectedSku ? versionsBySku.get(selectedSku) || [] : []),
    [selectedSku, versionsBySku]
  );

  const activeWorkingsFormulation = useMemo(() => {
    if (!selectedSkuVersions.length) return null;
    return (
      selectedSkuVersions.find((v) => v.id === selectedFormulationId) || selectedSkuVersions[0]
    );
  }, [selectedSkuVersions, selectedFormulationId]);

  const baseWorkings = useMemo(() => {
    if (!activeWorkingsFormulation) return null;
    const ings = ingredientsByFormulation.get(activeWorkingsFormulation.id) || [];
    return calculateFormulationCosting({
      formulation: activeWorkingsFormulation,
      ingredients: ings,
      materialCostMap,
      allMaterialCosts: materialCosts,
      sagePriceMap,
      versionCount: selectedSkuVersions.length,
    });
  }, [activeWorkingsFormulation, ingredientsByFormulation, materialCostMap, materialCosts, sagePriceMap, selectedSkuVersions.length]);

  const simulatedWorkings = useMemo(() => {
    if (!activeWorkingsFormulation || !whatIfEnabled || Object.keys(whatIfOverrides).length === 0) {
      return baseWorkings;
    }
    const ings = ingredientsByFormulation.get(activeWorkingsFormulation.id) || [];
    return calculateFormulationCosting({
      formulation: activeWorkingsFormulation,
      ingredients: ings,
      materialCostMap,
      allMaterialCosts: materialCosts,
      sagePriceMap,
      versionCount: selectedSkuVersions.length,
      whatIfOverrides,
    });
  }, [
    activeWorkingsFormulation,
    whatIfEnabled,
    whatIfOverrides,
    baseWorkings,
    ingredientsByFormulation,
    materialCostMap,
    materialCosts,
    sagePriceMap,
    selectedSkuVersions.length,
  ]);

  // Formula usage count per raw material (for Tab 3)
  const formulasUsingMaterial = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const p of finishedProductsCosting) {
      for (const ing of p.ingredients) {
        const list = map.get(ing.raw_material_id) || [];
        list.push(p.sku);
        map.set(ing.raw_material_id, list);
      }
    }
    return map;
  }, [finishedProductsCosting]);

  // Executive KPIs for the glossy header
  const executiveKpis = useMemo(() => {
    const withSp = finishedProductsCosting.filter((p) => p.gp_margin_pct !== null);
    const avgMargin =
      withSp.length > 0
        ? withSp.reduce((s, p) => s + Number(p.gp_margin_pct || 0), 0) / withSp.length
        : 0;
    const lowMarginCount = withSp.filter((p) => Number(p.gp_margin_pct || 0) < 20).length;
    const usedMatIds = new Set(formulasUsingMaterial.keys());
    const grnPricedCount = materialCosts.filter(
      (m) => (m.source === 'GRN' || m.source === 'COST_REGISTER') && (usedMatIds.has(m.raw_material_id) || m.is_packaging)
    ).length;
    const latestGrnDate =
      materialCosts
        .filter((m) => m.source === 'GRN' && m.effective_date)
        .map((m) => m.effective_date!)
        .sort()
        .pop() || null;
    const changedNotices = formulaNotices.filter((n) => n.is_formula_changed).length;
    return {
      productCount: finishedProductsCosting.length,
      withSpCount: withSp.length,
      avgMargin,
      lowMarginCount,
      grnPricedCount,
      latestGrnDate,
      multiVersionCount: multiVersionSkus.length,
      changedNotices,
    };
  }, [finishedProductsCosting, materialCosts, formulasUsingMaterial, multiVersionSkus.length, formulaNotices]);

  // Filtered Summary table
  const families = useMemo(() => {
    const s = new Set(finishedProductsCosting.map((p) => p.product_family));
    return ['All', ...Array.from(s).sort()];
  }, [finishedProductsCosting]);

  const filteredSummary = useMemo(() => {
    const q = summarySearch.trim().toLowerCase();
    return finishedProductsCosting.filter((p) => {
      if (familyFilter !== 'All' && p.product_family !== familyFilter) return false;
      if (packFilter !== 'All' && String(p.pack_size_kg) !== packFilter) return false;
      if (onlyLowMargin && (p.gp_margin_pct === null || p.gp_margin_pct >= 20)) return false;
      if (!q) return true;
      return (
        p.sku.toLowerCase().includes(q) ||
        p.display_name.toLowerCase().includes(q) ||
        p.product_family.toLowerCase().includes(q)
      );
    });
  }, [finishedProductsCosting, summarySearch, familyFilter, packFilter, onlyLowMargin]);

  // Filtered Materials table (Tab 3)
  const filteredMaterials = useMemo(() => {
    const q = matSearch.trim().toLowerCase();
    const usedIds = new Set(formulasUsingMaterial.keys());
    return materialCosts
      .filter((m) => {
        // Show materials used in active formulas OR priced via GRN/Cost Register OR packaging
        if (!usedIds.has(m.raw_material_id) && m.source === 'UNPRICED' && !m.is_packaging) {
          return false;
        }
        if (matTypeFilter === 'raw' && m.is_packaging) return false;
        if (matTypeFilter === 'packaging' && !m.is_packaging) return false;
        if (matTypeFilter === 'unpriced' && m.source !== 'UNPRICED' && m.source !== 'EXCEL_REF') return false;
        if (!q) return true;
        return (
          m.code.toLowerCase().includes(q) ||
          m.name.toLowerCase().includes(q) ||
          (m.grn_number || '').toLowerCase().includes(q) ||
          (m.supplier_name || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aUsed = formulasUsingMaterial.get(a.raw_material_id)?.length || 0;
        const bUsed = formulasUsingMaterial.get(b.raw_material_id)?.length || 0;
        if (bUsed !== aUsed) return bUsed - aUsed;
        return a.name.localeCompare(b.name);
      });
  }, [materialCosts, formulasUsingMaterial, matSearch, matTypeFilter]);

  // Tab 4: Formula Version Comparison calculation
  const formulaComparison = useMemo(() => {
    if (!compareSku) return null;
    const versions = versionsBySku.get(compareSku) || [];
    if (versions.length < 2) return null;
    const newerForm = versions.find((v) => v.id === compareNewId) || versions[0];
    const olderForm = versions.find((v) => v.id === compareOldId) || versions[1];
    if (!newerForm || !olderForm || newerForm.id === olderForm.id) return null;

    const olderCost = calculateFormulationCosting({
      formulation: olderForm,
      ingredients: ingredientsByFormulation.get(olderForm.id) || [],
      materialCostMap,
      allMaterialCosts: materialCosts,
      sagePriceMap,
      versionCount: versions.length,
    });
    const newerCost = calculateFormulationCosting({
      formulation: newerForm,
      ingredients: ingredientsByFormulation.get(newerForm.id) || [],
      materialCostMap,
      allMaterialCosts: materialCosts,
      sagePriceMap,
      versionCount: versions.length,
    });
    return {
      older: olderCost,
      newer: newerCost,
      diff: compareFormulationVersions(olderCost, newerCost),
    };
  }, [compareSku, compareOldId, compareNewId, versionsBySku, ingredientsByFormulation, materialCostMap, materialCosts, sagePriceMap]);

  // Actions
  const openProductWorkings = (p: ProductCostingResult) => {
    setSelectedSku(p.sku);
    setSelectedFormulationId(p.formulation.id);
    setWhatIfEnabled(false);
    setWhatIfOverrides({});
    setActiveTab('workings');
  };

  const handleSaveManualCost = async () => {
    if (!editCostTarget || !canEditCosts) return;
    const num = Number(editCostValue);
    if (!Number.isFinite(num) || num <= 0) {
      toast.error('Enter a valid positive USD cost.');
      return;
    }
    setSavingCost(true);
    try {
      // rm_cost_register stores cost_per_tonne_usd (for packaging bags stored as per_bag * 1000 matching existing GRN sync convention)
      const costPerTonne = editCostTarget.is_packaging ? num * 1000 : num;
      const { error } = await supabase.from('rm_cost_register').insert({
        raw_material_id: editCostTarget.raw_material_id,
        effective_date: editCostDate || new Date().toISOString().slice(0, 10),
        cost_per_tonne_usd: Math.round(costPerTonne * 10000) / 10000,
        source: 'MANUAL',
        created_by: user?.id || null,
      });
      if (error) throw error;
      toast.success(`Updated cost for ${editCostTarget.name} — margins recalculated!`);
      setEditCostTarget(null);
      await loadAllCostingData(true);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save material cost');
    } finally {
      setSavingCost(false);
    }
  };

  const exportFinishedProductsCsv = () => {
    const headers = [
      'SKU',
      'Finished Product',
      'Category',
      'Pack (kg)',
      'Formula Version',
      'RM Cost / Unit ($)',
      'Packaging / Unit ($)',
      'Total Cost / Unit ($)',
      'Selling Price ($)',
      'Gross Profit ($)',
      'GP Margin (%)',
      'Cost / Tonne ($)',
      'GP / Tonne ($)',
    ];
    const rows = filteredSummary.map((p) => [
      p.sku,
      `"${p.display_name.replace(/"/g, '""')}"`,
      p.product_family,
      p.pack_size_kg,
      `v${p.formulation.version}`,
      p.rm_cost_per_unit.toFixed(4),
      p.packaging_cost_per_unit.toFixed(4),
      p.total_cost_per_unit.toFixed(4),
      p.selling_price_usd !== null ? p.selling_price_usd.toFixed(2) : '',
      p.gross_profit_per_unit !== null ? p.gross_profit_per_unit.toFixed(4) : '',
      p.gp_margin_pct !== null ? p.gp_margin_pct.toFixed(2) : '',
      p.total_cost_per_tonne.toFixed(2),
      p.gross_profit_per_tonne !== null ? p.gross_profit_per_tonne.toFixed(2) : '',
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Hyperfeeds-Product-Costing-Margins-${format(new Date(), 'yyyy-MM-dd')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Exported Finished Goods Costing & GP Margin CSV');
  };

  return (
    <div className="space-y-5 p-1 sm:p-4 lg:p-6 max-w-[1620px] mx-auto">
      {/* Glossy Glassmorphic Executive Hero Header */}
      <section className="relative overflow-hidden rounded-3xl border border-teal-400/20 bg-gradient-to-br from-[#061423] via-[#0b2339] to-[#083b46] text-white shadow-xl shadow-slate-950/20">
        {/* Specular Top Sheen & Ambient Glows */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal-300/60 to-transparent" />
        <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-emerald-400/15 blur-3xl" />
        <div className="pointer-events-none absolute -left-20 bottom-0 h-56 w-56 rounded-full bg-cyan-400/10 blur-3xl" />

        <div className="relative px-5 py-5 lg:px-7 lg:py-6 space-y-5">
          {/* Top Bar */}
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[10.5px] font-extrabold uppercase tracking-widest text-emerald-200">
                  <Calculator className="h-3 w-3" /> Production Costs &amp; Profitability
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 text-[10.5px] font-semibold text-cyan-100">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Live GRN · Formulas · Sage Selling Prices
                </span>
                {lastUpdatedAt && (
                  <span className="text-[10.5px] font-medium text-slate-300/80">
                    Synced {lastUpdatedAt}
                  </span>
                )}
              </div>
              <h1 className="text-2xl sm:text-[26px] font-black tracking-tight text-white">
                Product Costing &amp; Gross Profit Margins
              </h1>
              <p className="max-w-2xl text-xs sm:text-[13px] text-slate-200/85">
                Live material costs from GRNs, formula-driven BOM unit cost workings across 50kg / 25kg / 10kg / 5kg packs, formula-change cost impact, and executive Gross Profit Margin per finished product.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={exportFinishedProductsCsv}
                disabled={filteredSummary.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-3.5 py-2 text-xs font-bold text-white backdrop-blur-md transition hover:bg-white/20 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5 text-emerald-300" /> Export CSV
              </button>
              <button
                type="button"
                onClick={() => void loadAllCostingData(true)}
                disabled={refreshing || loading}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-extrabold text-slate-950 shadow-md shadow-emerald-950/30 transition hover:bg-emerald-400 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing || loading ? 'animate-spin' : ''}`} />
                Refresh Live Costs
              </button>
            </div>
          </div>

          {/* 4 Embedded Frosted-Glass Live KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/85">
                  Finished Products Costed
                </span>
                <Package className="h-4 w-4 text-emerald-300" />
              </div>
              <p className="mt-1.5 font-mono text-2xl font-black tabular-nums text-white">
                {executiveKpis.productCount}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-300/85">
                {executiveKpis.withSpCount} matched to live Sage SP
              </p>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/85">
                  Avg Gross Profit Margin
                </span>
                <TrendingUp className="h-4 w-4 text-emerald-300" />
              </div>
              <p className="mt-1.5 font-mono text-2xl font-black tabular-nums text-emerald-300">
                {executiveKpis.avgMargin.toFixed(1)}%
              </p>
              <p className="mt-0.5 text-[11px] text-slate-300/85">
                {executiveKpis.lowMarginCount > 0 ? (
                  <span className="text-amber-300 font-semibold">
                    {executiveKpis.lowMarginCount} SKU(s) under 20% margin
                  </span>
                ) : (
                  'All priced SKUs ≥ 20% GP'
                )}
              </p>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/85">
                  Live GRN / Cost Register
                </span>
                <FileSpreadsheet className="h-4 w-4 text-cyan-300" />
              </div>
              <p className="mt-1.5 font-mono text-2xl font-black tabular-nums text-white">
                {executiveKpis.grnPricedCount}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-300/85">
                {executiveKpis.latestGrnDate
                  ? `Latest GRN: ${executiveKpis.latestGrnDate}`
                  : 'Materials & bags priced'}
              </p>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/85">
                  Formula Changes Tracked
                </span>
                <GitCompare className="h-4 w-4 text-amber-300" />
              </div>
              <p className="mt-1.5 font-mono text-2xl font-black tabular-nums text-white">
                {executiveKpis.multiVersionCount}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-300/85">
                Multi-version formulas · {executiveKpis.changedNotices} notices
              </p>
            </div>
          </div>

          {/* Frosted-Glass Pill Navigation Dock */}
          <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-white/12 bg-slate-950/35 p-1.5 backdrop-blur-md">
            {(
              [
                { id: 'summary', label: 'Finished Goods & GP Margin', icon: TrendingUp, badge: finishedProductsCosting.length },
                { id: 'workings', label: 'Unit Cost Workings (BOM)', icon: Calculator },
                { id: 'materials', label: 'GRN & Material Costs', icon: Layers, badge: executiveKpis.grnPricedCount },
                { id: 'changes', label: 'Formula Changes Impact', icon: GitCompare, badge: executiveKpis.multiVersionCount },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-extrabold transition-all ${
                    active
                      ? 'bg-white text-[#061423] shadow-md'
                      : 'text-slate-200/90 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 ${active ? 'text-teal-700' : 'text-emerald-300'}`} />
                  <span>{tab.label}</span>
                  {'badge' in tab && tab.badge !== undefined && (
                    <span
                      className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] font-bold ${
                        active ? 'bg-teal-100 text-teal-900' : 'bg-white/15 text-white'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {loading ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white py-20 text-slate-500">
          <Loader2 className="h-7 w-7 animate-spin text-teal-600" />
          <p className="text-xs font-semibold">Calculating live product costs from GRNs, formulas &amp; Sage prices...</p>
        </div>
      ) : (
        <>
          {/* ===================================================================== */}
          {/* TAB 1: FINISHED GOODS & GROSS PROFIT MARGIN SUMMARY                   */}
          {/* ===================================================================== */}
          {activeTab === 'summary' && (
            <div className="space-y-4">
              {/* Filter Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-4 py-3 shadow-2xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  {families.map((fam) => {
                    const active = familyFilter === fam;
                    return (
                      <button
                        key={fam}
                        type="button"
                        onClick={() => setFamilyFilter(fam)}
                        className={`rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
                          active
                            ? 'bg-[#061423] text-white shadow-xs'
                            : 'bg-slate-100/80 text-slate-600 hover:bg-slate-200/80 hover:text-slate-900'
                        }`}
                      >
                        {fam}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={packFilter}
                    onChange={(e) => setPackFilter(e.target.value)}
                    className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-700 outline-none focus:border-teal-600"
                  >
                    <option value="All">All Packs</option>
                    <option value="50">50 kg</option>
                    <option value="25">25 kg</option>
                    <option value="20">20 kg</option>
                    <option value="10">10 kg</option>
                    <option value="5">5 kg</option>
                  </select>

                  <button
                    type="button"
                    onClick={() => setOnlyLowMargin((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                      onlyLowMargin
                        ? 'border-rose-300 bg-rose-50 text-rose-700'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Margin &lt; 20%
                  </button>

                  <div className="relative w-60">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      value={summarySearch}
                      onChange={(e) => setSummarySearch(e.target.value)}
                      placeholder="Search SKU or product..."
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-teal-600 focus:bg-white"
                    />
                  </div>
                </div>
              </div>

              {/* Formula Legend Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200/70 bg-gradient-to-r from-teal-50/80 via-white to-emerald-50/60 px-4 py-2 text-[11px] text-slate-700">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>
                    <strong className="text-teal-900">Unit Cost Formula:</strong>{' '}
                    <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-teal-800 border border-teal-200">
                      Total Cost = SUM(Ingredient kg/bag × GRN $/kg) + Bag Cost
                    </code>
                  </span>
                  <span>
                    <strong className="text-emerald-900">GP Margin %:</strong>{' '}
                    <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-emerald-800 border border-emerald-200">
                      (Selling Price − Total Cost) ÷ Selling Price × 100
                    </code>
                  </span>
                </div>
                <span className="text-slate-500 font-medium">
                  Click any finished product to inspect full BOM workings &amp; What-If simulator →
                </span>
              </div>

              {/* Finished Goods Summary Table */}
              <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/90 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                        <th className="px-4 py-3">Finished Product &amp; Formula</th>
                        <th className="px-3 py-3 text-right">RM / Unit</th>
                        <th className="px-3 py-3 text-right">Bag / Unit</th>
                        <th className="px-3 py-3 text-right">Total Cost / Unit</th>
                        <th className="px-3 py-3 text-right">Selling Price ($)</th>
                        <th className="px-3 py-3 text-right">Gross Profit ($)</th>
                        <th className="px-3 py-3">GP Margin %</th>
                        <th className="px-3 py-3 text-right">Cost / MT</th>
                        <th className="px-4 py-3 text-right">Workings</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredSummary.map((p) => {
                        const tone = marginTone(p.gp_margin_pct);
                        const hasTestSp = spTestOverrides[p.sku] !== undefined;
                        return (
                          <tr
                            key={p.formulation.id}
                            className="group transition-colors hover:bg-teal-50/40"
                          >
                            <td className="px-4 py-3 align-middle">
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => openProductWorkings(p)}
                                  className="rounded-lg bg-[#061423] px-2 py-0.5 font-mono text-[11px] font-extrabold text-emerald-300 hover:bg-teal-800"
                                >
                                  {p.sku}
                                </button>
                                <div className="min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => openProductWorkings(p)}
                                    className="font-bold text-slate-900 hover:text-teal-700 text-left truncate block max-w-[260px]"
                                    title={p.display_name}
                                  >
                                    {p.display_name}
                                  </button>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                                    <span className="rounded bg-slate-100 px-1.5 py-0.2 font-semibold text-slate-600">
                                      {p.product_family}
                                    </span>
                                    <span className="font-mono font-bold text-teal-700">
                                      Formula v{p.formulation.version}
                                    </span>
                                    <span>· {p.ingredients.length} RMs</span>
                                    {p.version_count > 1 && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const vs = versionsBySku.get(p.sku) || [];
                                          if (vs.length >= 2) {
                                            setCompareSku(p.sku);
                                            setCompareNewId(vs[0].id);
                                            setCompareOldId(vs[1].id);
                                            setActiveTab('changes');
                                          }
                                        }}
                                        className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.2 font-bold text-amber-800 hover:bg-amber-100"
                                      >
                                        {p.version_count} versions
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </td>

                            <td className="px-3 py-3 align-middle text-right font-mono text-slate-700">
                              {fmtUsd(p.rm_cost_per_unit)}
                            </td>

                            <td className="px-3 py-3 align-middle text-right font-mono text-slate-500">
                              <span title={p.packaging_label}>{fmtUsd(p.packaging_cost_per_unit)}</span>
                            </td>

                            <td className="px-3 py-3 align-middle text-right">
                              <span className="font-mono text-[13px] font-black text-slate-900">
                                {fmtUsd(p.total_cost_per_unit)}
                              </span>
                              {p.unpriced_ingredients.length > 0 && (
                                <span
                                  title={`Missing price: ${p.unpriced_ingredients.join(', ')}`}
                                  className="block text-[9.5px] font-bold text-rose-600"
                                >
                                  {p.unpriced_ingredients.length} unpriced RM
                                </span>
                              )}
                            </td>

                            <td className="px-3 py-3 align-middle text-right">
                              <div className="inline-flex flex-col items-end">
                                <div className="inline-flex items-center gap-1">
                                  <input
                                    type="number"
                                    step="0.5"
                                    min="0"
                                    value={
                                      spTestOverrides[p.sku] !== undefined
                                        ? spTestOverrides[p.sku]
                                        : p.selling_price_usd ?? ''
                                    }
                                    onChange={(e) => {
                                      const v = e.target.value;
                                      if (!v) {
                                        setSpTestOverrides((prev) => {
                                          const copy = { ...prev };
                                          delete copy[p.sku];
                                          return copy;
                                        });
                                      } else {
                                        setSpTestOverrides((prev) => ({
                                          ...prev,
                                          [p.sku]: Number(v),
                                        }));
                                      }
                                    }}
                                    placeholder="Set SP"
                                    className={`w-20 rounded-lg border px-2 py-1 text-right font-mono text-xs font-extrabold outline-none transition ${
                                      hasTestSp
                                        ? 'border-amber-400 bg-amber-50 text-amber-900'
                                        : 'border-slate-200 bg-slate-50/70 text-slate-900 focus:border-teal-600 focus:bg-white'
                                    }`}
                                  />
                                  {hasTestSp && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setSpTestOverrides((prev) => {
                                          const copy = { ...prev };
                                          delete copy[p.sku];
                                          return copy;
                                        })
                                      }
                                      title="Reset to live Sage Selling Price"
                                      className="text-slate-400 hover:text-slate-700"
                                    >
                                      <RotateCcw className="h-3 w-3" />
                                    </button>
                                  )}
                                </div>
                                <span className="mt-0.5 text-[9.5px] font-semibold text-slate-400">
                                  {hasTestSp
                                    ? 'What-If SP'
                                    : p.selling_price_source === 'SAGE_LIVE'
                                      ? 'Sage Live'
                                      : p.selling_price_source === 'EXCEL_REF'
                                        ? 'Sheet Ref'
                                        : 'Not in Sage'}
                                </span>
                              </div>
                            </td>

                            <td className="px-3 py-3 align-middle text-right font-mono font-extrabold">
                              <span
                                className={
                                  p.gross_profit_per_unit === null
                                    ? 'text-slate-400'
                                    : p.gross_profit_per_unit >= 0
                                      ? 'text-emerald-700'
                                      : 'text-rose-600'
                                }
                              >
                                {fmtUsd(p.gross_profit_per_unit)}
                              </span>
                            </td>

                            <td className="px-3 py-3 align-middle min-w-[135px]">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[11px] font-extrabold ${tone.pill}`}
                                >
                                  {p.gp_margin_pct !== null ? `${p.gp_margin_pct.toFixed(1)}%` : '—'}
                                </span>
                                {p.gp_margin_pct !== null && (
                                  <div className="hidden sm:block h-1.5 flex-1 max-w-[64px] rounded-full bg-slate-100 overflow-hidden">
                                    <div
                                      className={`h-full rounded-full ${tone.bar}`}
                                      style={{ width: `${Math.max(4, Math.min(100, p.gp_margin_pct * 1.5))}%` }}
                                    />
                                  </div>
                                )}
                              </div>
                            </td>

                            <td className="px-3 py-3 align-middle text-right font-mono text-slate-700">
                              <span className="font-bold">{fmtUsd(p.total_cost_per_tonne, 0)}</span>
                              {p.gross_profit_per_tonne !== null && (
                                <span className="block text-[10px] font-semibold text-emerald-700">
                                  GP {fmtUsd(p.gross_profit_per_tonne, 0)}/t
                                </span>
                              )}
                            </td>

                            <td className="px-4 py-3 align-middle text-right">
                              <button
                                type="button"
                                onClick={() => openProductWorkings(p)}
                                className="inline-flex items-center gap-1 rounded-xl border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-[11px] font-extrabold text-teal-800 transition hover:bg-teal-700 hover:text-white hover:border-teal-700"
                              >
                                <Calculator className="h-3 w-3" /> Workings
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {filteredSummary.length === 0 && (
                  <div className="py-12 text-center text-xs text-slate-500">
                    No finished products match your current filter.
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/80 px-4 py-2.5 text-[11px] text-slate-500">
                  <span>
                    Showing <strong className="text-slate-800">{filteredSummary.length}</strong> finished product(s)
                  </span>
                  <span>
                    Live prices pull from <strong>Approved GRNs</strong> → <strong>RM Cost Register</strong> → <strong>Sheet Ref</strong> fallback
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* ===================================================================== */}
          {/* TAB 2: UNIT COST WORKINGS (BOM COST SHEET + WHAT-IF SIMULATOR)        */}
          {/* ===================================================================== */}
          {activeTab === 'workings' && simulatedWorkings && baseWorkings && (
            <div className="space-y-4">
              {/* Product + Formula Version Selector Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
                <div className="flex flex-wrap items-center gap-3">
                  <div>
                    <label className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">
                      Finished Product
                    </label>
                    <select
                      value={selectedSku}
                      onChange={(e) => {
                        const nextSku = e.target.value;
                        setSelectedSku(nextSku);
                        const vs = versionsBySku.get(nextSku) || [];
                        setSelectedFormulationId(vs[0]?.id || '');
                        setWhatIfEnabled(false);
                        setWhatIfOverrides({});
                      }}
                      className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-extrabold text-slate-900 outline-none focus:border-teal-600 min-w-[260px]"
                    >
                      {finishedProductsCosting.map((p) => (
                        <option key={p.sku} value={p.sku}>
                          {p.sku} — {p.display_name} ({p.product_family})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">
                      Formula Version ({selectedSkuVersions.length})
                    </label>
                    <select
                      value={activeWorkingsFormulation?.id || ''}
                      onChange={(e) => {
                        setSelectedFormulationId(e.target.value);
                        setWhatIfOverrides({});
                      }}
                      className="rounded-xl border border-teal-300 bg-teal-50/50 px-3 py-2 text-xs font-extrabold text-teal-900 outline-none focus:border-teal-600"
                    >
                      {selectedSkuVersions.map((v, idx) => (
                        <option key={v.id} value={v.id}>
                          v{v.version} ({v.status}){idx === 0 ? ' · Current Active' : ''} — {v.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">
                      Pack Columns Display
                    </label>
                    <div className="inline-flex rounded-xl bg-slate-100 p-0.5 text-[11px] font-bold">
                      {(['both', 'cost', 'kg'] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setWorkingsDisplayMode(m)}
                          className={`rounded-lg px-2.5 py-1.5 transition ${
                            workingsDisplayMode === m ? 'bg-[#061423] text-white' : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {m === 'both' ? 'kg & $' : m === 'cost' ? '$ Cost' : 'kg Usage'}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (whatIfEnabled) {
                        setWhatIfEnabled(false);
                        setWhatIfOverrides({});
                      } else {
                        setWhatIfEnabled(true);
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-extrabold transition ${
                      whatIfEnabled
                        ? 'bg-amber-500 text-slate-950 shadow-sm hover:bg-amber-400'
                        : 'border border-teal-300 bg-teal-50 text-teal-800 hover:bg-teal-100'
                    }`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    {whatIfEnabled ? 'Exit What-If Simulator' : 'Simulate Formula / GRN Price'}
                  </button>
                  {whatIfEnabled && Object.keys(whatIfOverrides).length > 0 && (
                    <button
                      type="button"
                      onClick={() => setWhatIfOverrides({})}
                      className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Reset
                    </button>
                  )}
                </div>
              </div>

              {/* What-If Simulation Live Delta Banner */}
              {whatIfEnabled && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-amber-300 bg-gradient-to-r from-amber-50 via-white to-teal-50/70 px-4 py-3 text-xs">
                  <div className="flex items-center gap-2.5">
                    <Sparkles className="h-4 w-4 text-amber-600 shrink-0" />
                    <div>
                      <p className="font-extrabold text-slate-900">
                        What-If Formula &amp; Cost Simulator Active (Safe — does not modify live formulas)
                      </p>
                      <p className="text-[11px] text-slate-600">
                        Edit any ingredient&apos;s <strong>kg/Tonne</strong> or <strong>$/Tonne</strong> in the table below to test formula changes or supplier price hikes.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 font-mono">
                    <div>
                      <span className="text-[10px] uppercase text-slate-400 block">Cost / {simulatedWorkings.pack_size_kg}kg</span>
                      <span className="font-black text-slate-900">
                        {fmtUsd(baseWorkings.total_cost_per_unit)} →{' '}
                        <span className={simulatedWorkings.total_cost_per_unit <= baseWorkings.total_cost_per_unit ? 'text-emerald-700' : 'text-rose-600'}>
                          {fmtUsd(simulatedWorkings.total_cost_per_unit)}
                        </span>
                      </span>
                    </div>
                    {baseWorkings.gp_margin_pct !== null && simulatedWorkings.gp_margin_pct !== null && (
                      <div>
                        <span className="text-[10px] uppercase text-slate-400 block">GP Margin %</span>
                        <span className="font-black text-slate-900">
                          {baseWorkings.gp_margin_pct.toFixed(1)}% →{' '}
                          <span className={simulatedWorkings.gp_margin_pct >= baseWorkings.gp_margin_pct ? 'text-emerald-700' : 'text-rose-600'}>
                            {simulatedWorkings.gp_margin_pct.toFixed(1)}%
                          </span>
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Pack Size Executive Summary Strip (50kg / 25kg / 10kg / 5kg) */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {simulatedWorkings.packMatrix.map((pm) => {
                  const tone = marginTone(pm.gp_margin_pct);
                  const isCurrentPack = pm.pack_kg === simulatedWorkings.pack_size_kg;
                  return (
                    <div
                      key={pm.pack_kg}
                      className={`rounded-2xl border p-4 shadow-2xs transition ${
                        isCurrentPack
                          ? 'border-teal-400 bg-gradient-to-br from-[#061423] via-[#0b2339] to-[#0a3340] text-white'
                          : 'border-slate-200 bg-white text-slate-900'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`rounded-lg px-2 py-0.5 font-mono text-xs font-black ${
                            isCurrentPack ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30' : 'bg-slate-100 text-slate-800'
                          }`}
                        >
                          {pm.pack_kg}kg Pack · {pm.sku_hint}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-extrabold ${tone.pill}`}
                        >
                          {pm.gp_margin_pct !== null ? `${pm.gp_margin_pct.toFixed(1)}% GP` : 'No SP'}
                        </span>
                      </div>

                      <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                        <div>
                          <span className={`text-[10px] uppercase font-bold block ${isCurrentPack ? 'text-cyan-200/80' : 'text-slate-400'}`}>
                            Total Unit Cost
                          </span>
                          <span className="font-mono text-lg font-black">{fmtUsd(pm.total_cost)}</span>
                          <span className={`block font-mono text-[10px] ${isCurrentPack ? 'text-slate-300' : 'text-slate-500'}`}>
                            RM {fmtUsd(pm.rm_cost)} + Bag {fmtUsd(pm.packaging_cost)}
                          </span>
                        </div>
                        <div className="text-right">
                          <span className={`text-[10px] uppercase font-bold block ${isCurrentPack ? 'text-cyan-200/80' : 'text-slate-400'}`}>
                            Selling Price
                          </span>
                          <span className="font-mono text-lg font-black">{fmtUsd(pm.selling_price_usd)}</span>
                          <span
                            className={`block font-mono text-[10px] font-bold ${
                              pm.gross_profit !== null && pm.gross_profit >= 0
                                ? isCurrentPack
                                  ? 'text-emerald-300'
                                  : 'text-emerald-700'
                                : 'text-rose-400'
                            }`}
                          >
                            GP: {fmtUsd(pm.gross_profit)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Exact Excel-Style Bill of Materials & Unit Cost Workings Table */}
              <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-[#061423] px-4 py-3 text-white">
                  <div className="flex items-center gap-2">
                    <Beaker className="h-4 w-4 text-emerald-400" />
                    <h3 className="text-xs sm:text-sm font-extrabold">
                      Bill of Materials &amp; Unit Cost Workings — {simulatedWorkings.display_name} (v{simulatedWorkings.formulation.version})
                    </h3>
                  </div>
                  <span className="font-mono text-xs font-bold text-emerald-300">
                    1,000 kg Formula RM Cost: {fmtUsd(simulatedWorkings.rm_cost_per_tonne)} / MT
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                        <th className="px-4 py-2.5">Material &amp; Cost Source</th>
                        <th className="px-2.5 py-2.5 text-right">$/Tonne</th>
                        <th className="px-2.5 py-2.5 text-right">$/kg</th>
                        <th className="px-2.5 py-2.5 text-right">Formula (kg/t)</th>
                        <th className="px-2.5 py-2.5 text-right">% Mix</th>
                        {simulatedWorkings.standard_pack_sizes.map((pKg) => (
                          <th key={pKg} className="px-2.5 py-2.5 text-right bg-teal-50/50 text-teal-900">
                            {pKg}kg Bag
                          </th>
                        ))}
                        <th className="px-4 py-2.5 text-right">Cost Share</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {simulatedWorkings.ingredients.map((ing) => (
                        <tr key={ing.raw_material_id} className="hover:bg-slate-50/80">
                          <td className="px-4 py-2.5 align-middle">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[10.5px] font-bold text-slate-500">{ing.code}</span>
                              <span className="font-bold text-slate-900">{ing.name}</span>
                              <span
                                className={`rounded-md border px-1.5 py-0.2 text-[9.5px] font-bold ${sourceBadge(ing.cost_source)}`}
                              >
                                {ing.source_label}
                              </span>
                            </div>
                          </td>

                          <td className="px-2.5 py-2.5 align-middle text-right font-mono">
                            {whatIfEnabled ? (
                              <input
                                type="number"
                                step="5"
                                min="0"
                                value={
                                  whatIfOverrides[ing.raw_material_id]?.costPerTonne ??
                                  Number(ing.cost_per_tonne_usd.toFixed(2))
                                }
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setWhatIfOverrides((prev) => ({
                                    ...prev,
                                    [ing.raw_material_id]: {
                                      ...prev[ing.raw_material_id],
                                      costPerTonne: Number.isFinite(val) ? val : 0,
                                    },
                                  }));
                                }}
                                className="w-20 rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 text-right font-mono text-xs font-bold text-amber-950"
                              />
                            ) : (
                              <span className="font-semibold text-slate-800">{fmtUsd(ing.cost_per_tonne_usd, 2)}</span>
                            )}
                          </td>

                          <td className="px-2.5 py-2.5 align-middle text-right font-mono text-slate-500">
                            {fmtUsd(ing.cost_per_kg_usd, 4)}
                          </td>

                          <td className="px-2.5 py-2.5 align-middle text-right font-mono">
                            {whatIfEnabled ? (
                              <input
                                type="number"
                                step="0.5"
                                min="0"
                                value={
                                  whatIfOverrides[ing.raw_material_id]?.kgPerTonne ??
                                  Number(ing.kg_per_tonne.toFixed(2))
                                }
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setWhatIfOverrides((prev) => ({
                                    ...prev,
                                    [ing.raw_material_id]: {
                                      ...prev[ing.raw_material_id],
                                      kgPerTonne: Number.isFinite(val) ? val : 0,
                                    },
                                  }));
                                }}
                                className="w-20 rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 text-right font-mono text-xs font-bold text-amber-950"
                              />
                            ) : (
                              <span className="font-bold text-slate-900">{fmtNum(ing.kg_per_tonne, 2)}</span>
                            )}
                          </td>

                          <td className="px-2.5 py-2.5 align-middle text-right font-mono text-slate-500">
                            {ing.inclusion_pct.toFixed(2)}%
                          </td>

                          {simulatedWorkings.standard_pack_sizes.map((pKg) => {
                            const cell = ing.byPack[pKg] || { kg: 0, cost: 0 };
                            return (
                              <td key={pKg} className="px-2.5 py-2.5 align-middle text-right font-mono bg-teal-50/20">
                                {workingsDisplayMode !== 'kg' && (
                                  <span className="block font-bold text-slate-900">{fmtUsd(cell.cost, 3)}</span>
                                )}
                                {workingsDisplayMode !== 'cost' && (
                                  <span className="block text-[10px] text-slate-500">{fmtNum(cell.kg, 3)} kg</span>
                                )}
                              </td>
                            );
                          })}

                          <td className="px-4 py-2.5 align-middle text-right">
                            <div className="inline-flex items-center gap-2">
                              <div className="hidden md:block h-1.5 w-16 rounded-full bg-slate-100 overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-teal-600"
                                  style={{ width: `${Math.min(100, ing.cost_share_pct)}%` }}
                                />
                              </div>
                              <span className="font-mono text-[11px] font-bold text-slate-700 w-10 text-right">
                                {ing.cost_share_pct.toFixed(1)}%
                              </span>
                            </div>
                          </td>
                        </tr>
                      ))}

                      {/* Packaging Bag Row */}
                      <tr className="bg-amber-50/40 font-semibold">
                        <td className="px-4 py-2.5 align-middle">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[10.5px] font-bold text-amber-700">PKG</span>
                            <span className="font-bold text-slate-900">Packaging Bag (1 bag / unit)</span>
                            <span className={`rounded-md border px-1.5 py-0.2 text-[9.5px] font-bold ${sourceBadge(simulatedWorkings.packaging_source)}`}>
                              {simulatedWorkings.packaging_source === 'GRN' ? 'GRN Bag' : simulatedWorkings.packaging_source === 'COST_REGISTER' ? 'Cost Register' : 'Sheet Ref'}
                            </span>
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 text-right font-mono text-slate-400">—</td>
                        <td className="px-2.5 py-2.5 text-right font-mono text-slate-500">per bag</td>
                        <td className="px-2.5 py-2.5 text-right font-mono text-slate-500">1 bag</td>
                        <td className="px-2.5 py-2.5 text-right font-mono text-slate-400">—</td>
                        {simulatedWorkings.packMatrix.map((pm) => (
                          <td key={pm.pack_kg} className="px-2.5 py-2.5 text-right font-mono font-bold text-amber-900 bg-amber-50/60">
                            {fmtUsd(pm.packaging_cost, 2)}
                          </td>
                        ))}
                        <td className="px-4 py-2.5 text-right font-mono text-[11px] text-slate-500">100% / bag</td>
                      </tr>
                    </tbody>

                    {/* Executive Totals Footer */}
                    <tfoot>
                      <tr className="border-t-2 border-slate-300 bg-[#061423] text-white font-mono">
                        <td colSpan={3} className="px-4 py-3 font-sans text-xs font-extrabold uppercase tracking-wider text-emerald-300">
                          Total Cost per Unit (RM + Bag)
                        </td>
                        <td className="px-2.5 py-3 text-right font-bold">
                          {fmtNum(
                            simulatedWorkings.ingredients.reduce((s, i) => s + i.kg_per_tonne, 0),
                            1
                          )}{' '}
                          kg
                        </td>
                        <td className="px-2.5 py-3 text-right font-bold">100%</td>
                        {simulatedWorkings.packMatrix.map((pm) => (
                          <td key={pm.pack_kg} className="px-2.5 py-3 text-right">
                            <span className="block text-sm font-black text-emerald-300">{fmtUsd(pm.total_cost, 2)}</span>
                            <span className="block text-[10px] text-slate-300">
                              SP: {fmtUsd(pm.selling_price_usd, 2)}
                            </span>
                            <span className="block text-[10px] font-bold text-amber-300">
                              GP: {pm.gp_margin_pct !== null ? `${pm.gp_margin_pct.toFixed(1)}%` : '—'}
                            </span>
                          </td>
                        ))}
                        <td className="px-4 py-3 text-right text-xs font-extrabold text-cyan-200">
                          {fmtUsd(simulatedWorkings.total_cost_per_tonne, 0)}/MT
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ===================================================================== */}
          {/* TAB 3: GRN & RAW MATERIAL / PACKAGING COSTS                           */}
          {/* ===================================================================== */}
          {activeTab === 'materials' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-4 py-3 shadow-2xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { k: 'all', l: 'All Active Materials' },
                      { k: 'raw', l: 'Raw Materials ($/Tonne)' },
                      { k: 'packaging', l: 'Packaging Bags ($/Bag)' },
                      { k: 'unpriced', l: 'Needs Live GRN / Price' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.k}
                      type="button"
                      onClick={() => setMatTypeFilter(f.k)}
                      className={`rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                        matTypeFilter === f.k
                          ? 'bg-[#061423] text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {f.l}
                    </button>
                  ))}
                </div>

                <div className="relative w-72">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    value={matSearch}
                    onChange={(e) => setMatSearch(e.target.value)}
                    placeholder="Search material, code, GRN #, supplier..."
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-teal-600 focus:bg-white"
                  />
                </div>
              </div>

              <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                        <th className="px-4 py-3">Material / Packaging</th>
                        <th className="px-3 py-3">Source (GRN / Register)</th>
                        <th className="px-3 py-3 text-right">Cost / Tonne (or Bag)</th>
                        <th className="px-3 py-3 text-right">Cost / kg (Unit)</th>
                        <th className="px-3 py-3 text-right">GRN Trend</th>
                        <th className="px-3 py-3">Used In Products</th>
                        {canEditCosts && <th className="px-4 py-3 text-right">Action</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredMaterials.map((m) => {
                        const usedIn = formulasUsingMaterial.get(m.raw_material_id) || [];
                        return (
                          <tr key={m.raw_material_id} className="hover:bg-slate-50/80">
                            <td className="px-4 py-2.5 align-middle">
                              <div className="flex items-center gap-2">
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-extrabold text-slate-700">
                                  {m.code}
                                </span>
                                <div>
                                  <p className="font-bold text-slate-900">{m.name}</p>
                                  <p className="text-[10px] text-slate-400">
                                    {m.is_packaging ? 'Packaging Bag' : m.category || 'Raw Material'} · {m.unit}
                                  </p>
                                </div>
                              </div>
                            </td>

                            <td className="px-3 py-2.5 align-middle">
                              <span
                                className={`inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-[10.5px] font-bold ${sourceBadge(m.source)}`}
                              >
                                {m.source_label}
                              </span>
                              {(m.supplier_name || m.effective_date) && (
                                <p className="mt-0.5 text-[10px] text-slate-500 truncate max-w-[200px]">
                                  {[m.effective_date, m.supplier_name].filter(Boolean).join(' · ')}
                                </p>
                              )}
                            </td>

                            <td className="px-3 py-2.5 align-middle text-right font-mono font-extrabold text-slate-900">
                              {m.cost_per_tonne_usd > 0
                                ? m.is_packaging
                                  ? `${fmtUsd(m.cost_per_unit_usd, 3)} / bag`
                                  : `${fmtUsd(m.cost_per_tonne_usd, 2)} / t`
                                : '—'}
                            </td>

                            <td className="px-3 py-2.5 align-middle text-right font-mono text-teal-800 font-bold">
                              {m.cost_per_unit_usd > 0
                                ? `${fmtUsd(m.cost_per_unit_usd, 4)} / ${m.is_packaging ? 'bag' : 'kg'}`
                                : '—'}
                            </td>

                            <td className="px-3 py-2.5 align-middle text-right font-mono">
                              {m.cost_change_pct !== null && Math.abs(m.cost_change_pct) >= 0.1 ? (
                                <span
                                  className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10.5px] font-extrabold ${
                                    m.cost_change_pct > 0
                                      ? 'bg-rose-50 text-rose-700'
                                      : 'bg-emerald-50 text-emerald-700'
                                  }`}
                                >
                                  {m.cost_change_pct > 0 ? (
                                    <ArrowUpRight className="h-3 w-3" />
                                  ) : (
                                    <ArrowDownRight className="h-3 w-3" />
                                  )}
                                  {m.cost_change_pct > 0 ? '+' : ''}
                                  {m.cost_change_pct.toFixed(1)}%
                                </span>
                              ) : (
                                <span className="text-[11px] text-slate-400">Stable</span>
                              )}
                            </td>

                            <td className="px-3 py-2.5 align-middle">
                              {usedIn.length > 0 ? (
                                <div className="flex flex-wrap items-center gap-1 max-w-[240px]">
                                  {usedIn.slice(0, 4).map((sku) => (
                                    <span
                                      key={sku}
                                      className="rounded bg-slate-100 px-1.5 py-0.2 font-mono text-[9.5px] font-bold text-slate-600"
                                    >
                                      {sku}
                                    </span>
                                  ))}
                                  {usedIn.length > 4 && (
                                    <span className="text-[10px] font-bold text-slate-400">
                                      +{usedIn.length - 4} more
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span className="text-[10.5px] text-slate-400">—</span>
                              )}
                            </td>

                            {canEditCosts && (
                              <td className="px-4 py-2.5 align-middle text-right">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditCostTarget(m);
                                    setEditCostValue(
                                      m.cost_per_tonne_usd > 0
                                        ? String(m.is_packaging ? m.cost_per_unit_usd : m.cost_per_tonne_usd)
                                        : ''
                                    );
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:border-teal-400 hover:bg-teal-50 hover:text-teal-800"
                                >
                                  <Edit3 className="h-3 w-3" /> Update
                                </button>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ===================================================================== */}
          {/* TAB 4: FORMULA CHANGES IMPACT (VERSION DIFF + PRODUCTION NOTICES)     */}
          {/* ===================================================================== */}
          {activeTab === 'changes' && (
            <div className="space-y-4">
              {/* Selector Card */}
              <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <label className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">
                      Product with Formula Versions ({multiVersionSkus.length})
                    </label>
                    <select
                      value={compareSku}
                      onChange={(e) => {
                        const sku = e.target.value;
                        setCompareSku(sku);
                        const vs = versionsBySku.get(sku) || [];
                        setCompareNewId(vs[0]?.id || '');
                        setCompareOldId(vs[1]?.id || '');
                      }}
                      className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-extrabold text-slate-900 min-w-[240px]"
                    >
                      {multiVersionSkus.map(({ sku, versions }) => (
                        <option key={sku} value={sku}>
                          {sku} — {versions[0].name} ({versions.length} versions)
                        </option>
                      ))}
                    </select>
                  </div>

                  {compareSku && (versionsBySku.get(compareSku)?.length || 0) >= 2 && (
                    <>
                      <div>
                        <label className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">
                          Previous Formula
                        </label>
                        <select
                          value={compareOldId}
                          onChange={(e) => setCompareOldId(e.target.value)}
                          className="rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-800"
                        >
                          {(versionsBySku.get(compareSku) || []).map((v) => (
                            <option key={v.id} value={v.id}>
                              v{v.version} ({v.status}) — {v.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10px] font-extrabold uppercase tracking-wider text-teal-700 mb-1">
                          New / Active Formula
                        </label>
                        <select
                          value={compareNewId}
                          onChange={(e) => setCompareNewId(e.target.value)}
                          className="rounded-xl border border-teal-300 bg-teal-50/60 px-3 py-2 text-xs font-extrabold text-teal-900"
                        >
                          {(versionsBySku.get(compareSku) || []).map((v) => (
                            <option key={v.id} value={v.id}>
                              v{v.version} ({v.status}) — {v.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {formulaComparison ? (
                <>
                  {/* Net Cost & Margin Shift Executive Cards */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
                      <p className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                        Unit Cost Impact ({formulaComparison.newer.pack_size_kg}kg Bag)
                      </p>
                      <div className="mt-1.5 flex items-baseline gap-2 font-mono">
                        <span className="text-sm text-slate-500">
                          {fmtUsd(formulaComparison.older.total_cost_per_unit)}
                        </span>
                        <span className="text-slate-400">→</span>
                        <span className="text-xl font-black text-slate-900">
                          {fmtUsd(formulaComparison.newer.total_cost_per_unit)}
                        </span>
                        <span
                          className={`ml-auto rounded-full px-2 py-0.5 text-xs font-extrabold ${
                            formulaComparison.diff.deltaCostPerPack <= 0
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {formulaComparison.diff.deltaCostPerPack > 0 ? '+' : ''}
                          {fmtUsd(formulaComparison.diff.deltaCostPerPack)}
                        </span>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
                      <p className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                        RM Cost Impact (Per 1,000 kg Tonne)
                      </p>
                      <div className="mt-1.5 flex items-baseline gap-2 font-mono">
                        <span className="text-sm text-slate-500">
                          {fmtUsd(formulaComparison.older.rm_cost_per_tonne, 0)}
                        </span>
                        <span className="text-slate-400">→</span>
                        <span className="text-xl font-black text-slate-900">
                          {fmtUsd(formulaComparison.newer.rm_cost_per_tonne, 0)}
                        </span>
                        <span
                          className={`ml-auto rounded-full px-2 py-0.5 text-xs font-extrabold ${
                            formulaComparison.diff.deltaCostPerTonne <= 0
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {formulaComparison.diff.deltaCostPerTonne > 0 ? '+' : ''}
                          {fmtUsd(formulaComparison.diff.deltaCostPerTonne)}/t
                        </span>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
                      <p className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                        Gross Profit Margin Impact
                      </p>
                      <div className="mt-1.5 flex items-baseline gap-2 font-mono">
                        <span className="text-sm text-slate-500">
                          {formulaComparison.older.gp_margin_pct !== null
                            ? `${formulaComparison.older.gp_margin_pct.toFixed(1)}%`
                            : '—'}
                        </span>
                        <span className="text-slate-400">→</span>
                        <span className="text-xl font-black text-slate-900">
                          {formulaComparison.newer.gp_margin_pct !== null
                            ? `${formulaComparison.newer.gp_margin_pct.toFixed(1)}%`
                            : '—'}
                        </span>
                        {formulaComparison.diff.deltaGpMarginPts !== null && (
                          <span
                            className={`ml-auto rounded-full px-2 py-0.5 text-xs font-extrabold ${
                              formulaComparison.diff.deltaGpMarginPts >= 0
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-rose-50 text-rose-700'
                            }`}
                          >
                            {formulaComparison.diff.deltaGpMarginPts > 0 ? '+' : ''}
                            {formulaComparison.diff.deltaGpMarginPts.toFixed(2)} pts
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Ingredient-by-Ingredient Formula Diff Table */}
                  <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                    <div className="bg-[#061423] px-4 py-3 text-white flex items-center justify-between">
                      <h3 className="text-xs font-extrabold">
                        Formula Change Breakdown — {compareSku} (v{formulaComparison.older.formulation.version} → v{formulaComparison.newer.formulation.version})
                      </h3>
                      <span className="text-[11px] text-cyan-200">Evaluated at current live GRN prices</span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                            <th className="px-4 py-2.5">Ingredient</th>
                            <th className="px-3 py-2.5">Change</th>
                            <th className="px-3 py-2.5 text-right">Old (kg/t)</th>
                            <th className="px-3 py-2.5 text-right">New (kg/t)</th>
                            <th className="px-3 py-2.5 text-right">Qty Diff</th>
                            <th className="px-3 py-2.5 text-right">Live $/kg</th>
                            <th className="px-3 py-2.5 text-right">$/Bag Impact</th>
                            <th className="px-4 py-2.5 text-right">$/Tonne Impact</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-xs">
                          {formulaComparison.diff.items.map((item) => (
                            <tr
                              key={item.raw_material_id}
                              className={
                                item.status === 'added'
                                  ? 'bg-emerald-50/40'
                                  : item.status === 'removed'
                                    ? 'bg-rose-50/40'
                                    : item.status === 'changed'
                                      ? 'bg-amber-50/40'
                                      : ''
                              }
                            >
                              <td className="px-4 py-2.5 font-bold text-slate-900">
                                <span className="mr-2 font-mono text-[10.5px] text-slate-500">{item.code}</span>
                                {item.name}
                              </td>
                              <td className="px-3 py-2.5">
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                                    item.status === 'added'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : item.status === 'removed'
                                        ? 'bg-rose-100 text-rose-800'
                                        : item.status === 'changed'
                                          ? 'bg-amber-100 text-amber-800'
                                          : 'bg-slate-100 text-slate-500'
                                  }`}
                                >
                                  {item.status}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-slate-600">
                                {fmtNum(item.old_kg_per_tonne, 2)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900">
                                {fmtNum(item.new_kg_per_tonne, 2)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-bold">
                                {item.delta_kg_per_tonne > 0 ? '+' : ''}
                                {fmtNum(item.delta_kg_per_tonne, 2)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-slate-500">
                                {fmtUsd(item.cost_per_kg, 4)}
                              </td>
                              <td
                                className={`px-3 py-2.5 text-right font-mono font-extrabold ${
                                  item.delta_cost_per_pack < 0
                                    ? 'text-emerald-700'
                                    : item.delta_cost_per_pack > 0
                                      ? 'text-rose-600'
                                      : 'text-slate-400'
                                }`}
                              >
                                {item.delta_cost_per_pack > 0 ? '+' : ''}
                                {fmtUsd(item.delta_cost_per_pack, 3)}
                              </td>
                              <td
                                className={`px-4 py-2.5 text-right font-mono font-extrabold ${
                                  item.delta_cost_per_tonne < 0
                                    ? 'text-emerald-700'
                                    : item.delta_cost_per_tonne > 0
                                      ? 'text-rose-600'
                                      : 'text-slate-400'
                                }`}
                              >
                                {item.delta_cost_per_tonne > 0 ? '+' : ''}
                                {fmtUsd(item.delta_cost_per_tonne, 2)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              ) : (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-slate-500">
                  Select a product with two different formula versions above to compare cost impact.
                </div>
              )}

              {/* Recent Formula Change Production Notices */}
              {formulaNotices.length > 0 && (
                <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                  <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 flex items-center justify-between">
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                      Recent Formula Production Notices
                    </h3>
                    <span className="text-[11px] text-slate-500">{formulaNotices.length} recent notice(s)</span>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {formulaNotices.slice(0, 12).map((n) => (
                      <div key={n.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
                        <div className="flex items-center gap-2.5">
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-extrabold text-[#061423]">
                            {n.serial_number}
                          </span>
                          <div>
                            <p className="font-bold text-slate-900">
                              {n.formulation_code} — {n.formulation_name}
                              {n.version ? ` (v${n.version})` : ''}
                            </p>
                            {n.change_summary && (
                              <p className="text-[11px] text-slate-500">{n.change_summary}</p>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {n.is_formula_changed && (
                            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-extrabold text-amber-800">
                              Formula Changed
                            </span>
                          )}
                          <span className="text-[11px] text-slate-400">
                            {n.issued_by_name || 'Production'} ·{' '}
                            {n.issued_at ? format(new Date(n.issued_at), 'dd MMM yyyy') : ''}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Update Material Cost Modal (Finance / Admin) */}
      {editCostTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs"
          onClick={() => !savingCost && setEditCostTarget(null)}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between bg-[#061423] px-5 py-4 text-white border-b-2 border-emerald-400">
              <div>
                <h3 className="text-sm font-extrabold">Update Material Cost</h3>
                <p className="text-[11px] text-slate-300">
                  {editCostTarget.code} — {editCostTarget.name}
                </p>
              </div>
              <button
                type="button"
                disabled={savingCost}
                onClick={() => setEditCostTarget(null)}
                className="rounded-lg p-1 text-slate-300 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  {editCostTarget.is_packaging ? 'Cost per Bag (USD) *' : 'Cost per Tonne — 1,000 kg (USD) *'}
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  autoFocus
                  value={editCostValue}
                  onChange={(e) => setEditCostValue(e.target.value)}
                  placeholder={editCostTarget.is_packaging ? 'e.g. 0.36' : 'e.g. 400.00'}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm font-extrabold text-slate-900 outline-none focus:border-teal-600"
                />
                {!editCostTarget.is_packaging && Number(editCostValue) > 0 && (
                  <p className="mt-1 font-mono text-[11px] text-teal-700">
                    = {fmtUsd(Number(editCostValue) / 1000, 4)} / kg
                  </p>
                )}
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Effective Date *</label>
                <input
                  type="date"
                  value={editCostDate}
                  onChange={(e) => setEditCostDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs font-bold"
                />
              </div>

              <div className="rounded-xl border border-teal-200 bg-teal-50/70 px-3 py-2 text-[11px] text-teal-900">
                Saves to <strong>RM Cost Register</strong> and immediately recalculates all affected Finished Product costs &amp; GP margins.
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3">
              <button
                type="button"
                disabled={savingCost}
                onClick={() => setEditCostTarget(null)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingCost}
                onClick={() => void handleSaveManualCost()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-teal-700 disabled:opacity-60"
              >
                {savingCost ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                Save &amp; Recalculate
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
