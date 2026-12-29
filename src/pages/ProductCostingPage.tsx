import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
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
import SearchableSelect, { type SearchableOption } from '../components/ui/SearchableSelect';
import {
  calculateFormulationCosting,
  compareFormulationVersions,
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

type CostingTab = 'summary' | 'workings' | 'materials';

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

function marginTone(pct: number | null) {
  if (pct === null) {
    return {
      pill: 'border-slate-200 bg-slate-100 text-slate-500',
      bar: 'bg-slate-300',
    };
  }
  if (pct >= 25) {
    return {
      pill: 'border-emerald-200 bg-emerald-50 text-emerald-700',
      bar: 'bg-emerald-500',
    };
  }
  if (pct >= 18) {
    return {
      pill: 'border-teal-200 bg-teal-50 text-teal-700',
      bar: 'bg-teal-500',
    };
  }
  if (pct >= 12) {
    return {
      pill: 'border-amber-200 bg-amber-50 text-amber-800',
      bar: 'bg-amber-500',
    };
  }
  return {
    pill: 'border-rose-200 bg-rose-50 text-rose-700',
    bar: 'bg-rose-500',
  };
}

function sourceBadge(source: CostSourceKind): string {
  switch (source) {
    case 'GRN':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700';
    case 'COST_REGISTER':
      return 'border-sky-200 bg-sky-50 text-sky-700';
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

  // 100% live PlantControl + Sage datasets
  const [materialCosts, setMaterialCosts] = useState<ResolvedMaterialCost[]>([]);
  const [formulations, setFormulations] = useState<FormulationRow[]>([]);
  const [ingredientsByFormulation, setIngredientsByFormulation] = useState<
    Map<string, FormulationIngredientRow[]>
  >(new Map());
  const [sagePriceMap, setSagePriceMap] = useState<Map<string, number>>(new Map());
  const [formulaNotices, setFormulaNotices] = useState<FormulaNoticeRow[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState('');

  // Tab 1: Finished Goods filters
  const [summarySearch, setSummarySearch] = useState('');
  const [familyFilter, setFamilyFilter] = useState('All');
  const [onlyLowMargin, setOnlyLowMargin] = useState(false);

  // Tab 2: Formula & Unit Cost Workings state
  const [selectedSku, setSelectedSku] = useState('');
  const [selectedFormulationId, setSelectedFormulationId] = useState('');
  const [workingsView, setWorkingsView] = useState<'bom' | 'diff'>('bom');
  const [compareOldId, setCompareOldId] = useState('');
  const [whatIfEnabled, setWhatIfEnabled] = useState(false);
  const [whatIfOverrides, setWhatIfOverrides] = useState<
    Record<string, { kgPerTonne?: number; costPerTonne?: number }>
  >({});

  // Tab 3: GRN Material Costs state
  const [matSearch, setMatSearch] = useState('');
  const [matFilter, setMatFilter] = useState<'all' | 'raw' | 'packaging' | 'unpriced'>('all');
  const [editCostTarget, setEditCostTarget] = useState<ResolvedMaterialCost | null>(null);
  const [editCostValue, setEditCostValue] = useState('');
  const [editCostDate, setEditCostDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [savingCost, setSavingCost] = useState(false);

  const loadLiveData = useCallback(async (silent = false) => {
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
          .limit(60),
      ]);

      const rms = (rmRes.data || []) as RawMaterialRow[];

      const grnHistoryByMat = new Map<
        string,
        Array<{ unitCost: number; date: string; grnNumber: string; supplierName: string }>
      >();
      const rawGrns = (grnRes.data || []) as any[];
      rawGrns.sort((a, b) => {
        const da = String(a?.grn?.received_date || a?.created_at || '');
        const db = String(b?.grn?.received_date || b?.created_at || '');
        return db.localeCompare(da);
      });
      for (const item of rawGrns) {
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

      // 100% live PlantControl GRN & Cost Register pricing only — zero hardcoded Excel numbers
      const resolved: ResolvedMaterialCost[] = rms.map((rm) => {
        const isPkg = isPackagingMaterial(rm);
        const grns = grnHistoryByMat.get(rm.id) || [];
        const rcrs = rcrHistoryByMat.get(rm.id) || [];
        const latestGrn = grns[0] || null;
        const prevGrn = grns.find((g) => Math.abs(g.unitCost - (latestGrn?.unitCost || 0)) > 0.0001) || null;
        const latestRcr = rcrs[0] || null;
        const prevRcr = rcrs.find((r) => Math.abs(r.costPerTonne - (latestRcr?.costPerTonne || 0)) > 0.01) || null;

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
          source_label: 'Pending GRN',
          effective_date: null,
          grn_number: null,
          supplier_name: null,
          previous_cost_per_tonne_usd: null,
          cost_change_pct: null,
        };
      });

      setMaterialCosts(resolved);
      setFormulations(((formRes.data || []) as FormulationRow[]).filter((f) => isFinishedFeedFormulation(f)));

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
      setLastSyncedAt(format(new Date(), 'dd MMM yyyy · HH:mm'));
    } catch (err: any) {
      toast.error(err?.message || 'Could not load live costing data');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadLiveData();
  }, [loadLiveData]);

  const materialCostMap = useMemo(
    () => new Map(materialCosts.map((m) => [m.raw_material_id, m])),
    [materialCosts]
  );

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

  const finishedProducts = useMemo<ProductCostingResult[]>(() => {
    const rows: ProductCostingResult[] = [];
    for (const [, list] of versionsBySku.entries()) {
      const primary = list[0];
      const ings = ingredientsByFormulation.get(primary.id) || [];
      const res = calculateFormulationCosting({
        formulation: primary,
        ingredients: ings,
        materialCostMap,
        allMaterialCosts: materialCosts,
        sagePriceMap,
        versionCount: list.length,
      });
      if (res.total_formula_feed_kg > 0) rows.push(res);
    }
    return rows.sort((a, b) => {
      // Put products with live Sage Selling Prices first, then group cleanly by family & SKU
      const aHasSp = a.selling_price_usd !== null ? 1 : 0;
      const bHasSp = b.selling_price_usd !== null ? 1 : 0;
      if (bHasSp !== aHasSp) return bHasSp - aHasSp;
      if (a.product_family !== b.product_family) return a.product_family.localeCompare(b.product_family);
      return a.sku.localeCompare(b.sku);
    });
  }, [versionsBySku, ingredientsByFormulation, materialCostMap, materialCosts, sagePriceMap]);

  useEffect(() => {
    if (!selectedSku && finishedProducts.length > 0) {
      const first =
        finishedProducts.find((p) => p.sku === 'BSC50') ||
        finishedProducts.find((p) => p.sku === 'BFP50') ||
        finishedProducts[0];
      setSelectedSku(first.sku);
      setSelectedFormulationId(first.formulation.id);
      const vs = versionsBySku.get(first.sku) || [];
      if (vs.length > 1) setCompareOldId(vs[1].id);
    }
  }, [selectedSku, finishedProducts, versionsBySku]);

  const selectedSkuVersions = useMemo(
    () => (selectedSku ? versionsBySku.get(selectedSku) || [] : []),
    [selectedSku, versionsBySku]
  );

  const activeFormulation = useMemo(() => {
    if (!selectedSkuVersions.length) return null;
    return selectedSkuVersions.find((v) => v.id === selectedFormulationId) || selectedSkuVersions[0];
  }, [selectedSkuVersions, selectedFormulationId]);

  const baseWorkings = useMemo(() => {
    if (!activeFormulation) return null;
    return calculateFormulationCosting({
      formulation: activeFormulation,
      ingredients: ingredientsByFormulation.get(activeFormulation.id) || [],
      materialCostMap,
      allMaterialCosts: materialCosts,
      sagePriceMap,
      versionCount: selectedSkuVersions.length,
    });
  }, [activeFormulation, ingredientsByFormulation, materialCostMap, materialCosts, sagePriceMap, selectedSkuVersions.length]);

  const liveWorkings = useMemo(() => {
    if (!activeFormulation || !whatIfEnabled || Object.keys(whatIfOverrides).length === 0) {
      return baseWorkings;
    }
    return calculateFormulationCosting({
      formulation: activeFormulation,
      ingredients: ingredientsByFormulation.get(activeFormulation.id) || [],
      materialCostMap,
      allMaterialCosts: materialCosts,
      sagePriceMap,
      versionCount: selectedSkuVersions.length,
      whatIfOverrides,
    });
  }, [activeFormulation, whatIfEnabled, whatIfOverrides, baseWorkings, ingredientsByFormulation, materialCostMap, materialCosts, sagePriceMap, selectedSkuVersions.length]);

  const versionDiff = useMemo(() => {
    if (!activeFormulation || selectedSkuVersions.length < 2) return null;
    const oldForm =
      selectedSkuVersions.find((v) => v.id === compareOldId && v.id !== activeFormulation.id) ||
      selectedSkuVersions.find((v) => v.id !== activeFormulation.id);
    if (!oldForm || !baseWorkings) return null;
    const oldCosting = calculateFormulationCosting({
      formulation: oldForm,
      ingredients: ingredientsByFormulation.get(oldForm.id) || [],
      materialCostMap,
      allMaterialCosts: materialCosts,
      sagePriceMap,
      versionCount: selectedSkuVersions.length,
    });
    return {
      older: oldCosting,
      newer: baseWorkings,
      diff: compareFormulationVersions(oldCosting, baseWorkings),
    };
  }, [activeFormulation, selectedSkuVersions, compareOldId, baseWorkings, ingredientsByFormulation, materialCostMap, materialCosts, sagePriceMap]);

  const formulasUsingMaterial = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const p of finishedProducts) {
      for (const ing of p.ingredients) {
        const list = map.get(ing.raw_material_id) || [];
        list.push(p.sku);
        map.set(ing.raw_material_id, list);
      }
    }
    return map;
  }, [finishedProducts]);

  const kpis = useMemo(() => {
    const pricedProducts = finishedProducts.filter((p) => p.gp_margin_pct !== null);
    const avgMargin =
      pricedProducts.length > 0
        ? pricedProducts.reduce((s, p) => s + Number(p.gp_margin_pct || 0), 0) / pricedProducts.length
        : 0;
    const lowMarginCount = pricedProducts.filter((p) => Number(p.gp_margin_pct || 0) < 20).length;
    const usedIds = new Set(formulasUsingMaterial.keys());
    const liveGrnMaterials = materialCosts.filter(
      (m) => m.source !== 'UNPRICED' && (usedIds.has(m.raw_material_id) || m.is_packaging)
    ).length;
    const unpricedUsed = materialCosts.filter(
      (m) => m.source === 'UNPRICED' && usedIds.has(m.raw_material_id)
    ).length;
    const multiVersionCount = Array.from(versionsBySku.values()).filter((v) => v.length > 1).length;
    return {
      totalProducts: finishedProducts.length,
      pricedProducts: pricedProducts.length,
      avgMargin,
      lowMarginCount,
      liveGrnMaterials,
      unpricedUsed,
      multiVersionCount,
    };
  }, [finishedProducts, materialCosts, formulasUsingMaterial, versionsBySku]);

  const families = useMemo(
    () => ['All', ...Array.from(new Set(finishedProducts.map((p) => p.product_family))).sort()],
    [finishedProducts]
  );

  const filteredSummary = useMemo(() => {
    const q = summarySearch.trim().toLowerCase();
    return finishedProducts.filter((p) => {
      if (familyFilter !== 'All' && p.product_family !== familyFilter) return false;
      if (onlyLowMargin && (p.gp_margin_pct === null || p.gp_margin_pct >= 20)) return false;
      if (!q) return true;
      return (
        p.sku.toLowerCase().includes(q) ||
        p.display_name.toLowerCase().includes(q) ||
        p.product_family.toLowerCase().includes(q)
      );
    });
  }, [finishedProducts, summarySearch, familyFilter, onlyLowMargin]);

  const filteredMaterials = useMemo(() => {
    const q = matSearch.trim().toLowerCase();
    const usedIds = new Set(formulasUsingMaterial.keys());
    return materialCosts
      .filter((m) => {
        if (!usedIds.has(m.raw_material_id) && m.source === 'UNPRICED' && !m.is_packaging) return false;
        if (matFilter === 'raw' && m.is_packaging) return false;
        if (matFilter === 'packaging' && !m.is_packaging) return false;
        if (matFilter === 'unpriced' && m.source !== 'UNPRICED') return false;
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
  }, [materialCosts, formulasUsingMaterial, matSearch, matFilter]);

  const openWorkingsForProduct = (p: ProductCostingResult, startDiff = false) => {
    setSelectedSku(p.sku);
    setSelectedFormulationId(p.formulation.id);
    const vs = versionsBySku.get(p.sku) || [];
    setCompareOldId(vs[1]?.id || '');
    setWorkingsView(startDiff && vs.length > 1 ? 'diff' : 'bom');
    setWhatIfEnabled(false);
    setWhatIfOverrides({});
    setActiveTab('workings');
  };

  const productSelectOptions = useMemo<SearchableOption[]>(
    () =>
      finishedProducts.map((p) => ({
        value: p.sku,
        code: p.sku,
        label: p.display_name,
        group: p.product_family,
        unit: `${p.pack_size_kg}kg`,
        sublabel: [
          `Cost ${fmtUsd(p.total_cost_per_unit)}`,
          p.selling_price_usd !== null ? `SP ${fmtUsd(p.selling_price_usd)}` : 'No Sage SP',
          p.gp_margin_pct !== null ? `${p.gp_margin_pct.toFixed(1)}% GP` : null,
          `v${p.formulation.version}`,
        ]
          .filter(Boolean)
          .join(' · '),
        keywords: `${p.sku} ${p.display_name} ${p.product_family}`,
      })),
    [finishedProducts]
  );

  const versionSelectOptions = useMemo<SearchableOption[]>(
    () =>
      selectedSkuVersions.map((v, i) => ({
        value: v.id,
        code: `v${v.version}`,
        label: `${v.name}${i === 0 ? ' (Current Active)' : ''}`,
        group: v.status === 'active' ? 'Active' : 'Draft / Older',
        sublabel: `${v.status.toUpperCase()} · Batch ${v.batch_size || 50} ${v.batch_unit || 'kg'}`,
      })),
    [selectedSkuVersions]
  );

  const compareVersionOptions = useMemo<SearchableOption[]>(
    () =>
      selectedSkuVersions
        .filter((v) => v.id !== activeFormulation?.id)
        .map((v) => ({
          value: v.id,
          code: `v${v.version}`,
          label: v.name,
          group: v.status === 'active' ? 'Active' : 'Draft / Older',
          sublabel: `${v.status.toUpperCase()} · Batch ${v.batch_size || 50} ${v.batch_unit || 'kg'}`,
        })),
    [selectedSkuVersions, activeFormulation?.id]
  );

  const handleSaveManualCost = async () => {
    if (!editCostTarget || !canEditCosts) return;
    const num = Number(editCostValue);
    if (!Number.isFinite(num) || num <= 0) {
      toast.error('Enter a valid positive USD cost.');
      return;
    }
    setSavingCost(true);
    try {
      const costPerTonne = editCostTarget.is_packaging ? num * 1000 : num;
      const { error } = await supabase.from('rm_cost_register').insert({
        raw_material_id: editCostTarget.raw_material_id,
        effective_date: editCostDate || new Date().toISOString().slice(0, 10),
        cost_per_tonne_usd: Math.round(costPerTonne * 10000) / 10000,
        source: 'MANUAL',
        created_by: user?.id || null,
      });
      if (error) throw error;
      toast.success(`Saved live cost for ${editCostTarget.name}`);
      setEditCostTarget(null);
      await loadLiveData(true);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save material cost');
    } finally {
      setSavingCost(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'SKU',
      'Finished Product',
      'Category',
      'Pack (kg)',
      'Formula Version',
      'RM Cost ($)',
      'Bag Cost ($)',
      'Total Cost ($)',
      'Sage Selling Price ($)',
      'Gross Profit ($)',
      'GP Margin (%)',
      'Cost / Tonne ($)',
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
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Hyperfeeds-Product-Costing-${format(new Date(), 'yyyy-MM-dd')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Exported live Product Costing & Margins CSV');
  };

  return (
    <div className="space-y-5 p-1 sm:p-4 lg:p-6 max-w-[1520px] mx-auto">
      {/* Glossy Glassmorphic Executive Header */}
      <section className="relative overflow-hidden rounded-3xl border border-teal-400/20 bg-gradient-to-br from-[#061423] via-[#0b2339] to-[#083b46] text-white shadow-xl shadow-slate-950/20">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal-300/60 to-transparent" />
        <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-emerald-400/15 blur-3xl" />
        <div className="pointer-events-none absolute -left-20 bottom-0 h-56 w-56 rounded-full bg-cyan-400/10 blur-3xl" />

        <div className="relative px-5 py-5 lg:px-7 lg:py-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[10.5px] font-extrabold uppercase tracking-widest text-emerald-200">
                  <Calculator className="h-3 w-3" /> Production Costs
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 text-[10.5px] font-semibold text-cyan-100">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  100% Live PlantControl GRN + Formulas + Sage Prices
                </span>
                {lastSyncedAt && (
                  <span className="text-[10.5px] text-slate-300/80">{lastSyncedAt}</span>
                )}
              </div>
              <h1 className="text-2xl sm:text-[26px] font-black tracking-tight text-white">
                Product Costing &amp; Gross Margin
              </h1>
              <p className="max-w-2xl text-xs sm:text-[13px] text-slate-200/85">
                Live unit costs calculated directly from your active formulas, approved GRN prices, and live Sage selling prices.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={filteredSummary.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-3.5 py-2 text-xs font-bold text-white backdrop-blur-md transition hover:bg-white/20 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5 text-emerald-300" /> Export
              </button>
              <button
                type="button"
                onClick={() => void loadLiveData(true)}
                disabled={refreshing || loading}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-extrabold text-slate-950 shadow-md transition hover:bg-emerald-400 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing || loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
          </div>

          {/* 4 Embedded Frosted-Glass Live KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/85">
                  Finished Products
                </span>
                <Package className="h-4 w-4 text-emerald-300" />
              </div>
              <p className="mt-1.5 font-mono text-2xl font-black text-white">{kpis.totalProducts}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/85">
                {kpis.pricedProducts} with live Sage selling price
              </p>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/85">
                  Avg Gross Profit Margin
                </span>
                <TrendingUp className="h-4 w-4 text-emerald-300" />
              </div>
              <p className="mt-1.5 font-mono text-2xl font-black text-emerald-300">
                {kpis.avgMargin.toFixed(1)}%
              </p>
              <p className="mt-0.5 text-[11px] text-slate-300/85">
                {kpis.lowMarginCount > 0 ? (
                  <span className="text-amber-300 font-semibold">{kpis.lowMarginCount} SKU(s) below 20%</span>
                ) : (
                  'All priced products ≥ 20%'
                )}
              </p>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/85">
                  Live GRN Material Costs
                </span>
                <FileSpreadsheet className="h-4 w-4 text-cyan-300" />
              </div>
              <p className="mt-1.5 font-mono text-2xl font-black text-white">{kpis.liveGrnMaterials}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/85">
                {kpis.unpricedUsed > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setMatFilter('unpriced');
                      setActiveTab('materials');
                    }}
                    className="text-amber-300 font-semibold hover:underline"
                  >
                    {kpis.unpricedUsed} formula RM(s) awaiting GRN
                  </button>
                ) : (
                  '100% of formula RMs priced'
                )}
              </p>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/85">
                  Formula Versions
                </span>
                <GitCompare className="h-4 w-4 text-amber-300" />
              </div>
              <p className="mt-1.5 font-mono text-2xl font-black text-white">{kpis.multiVersionCount}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/85">
                Products with formula change history
              </p>
            </div>
          </div>

          {/* Clean 3-Tab Glass Navigation Dock (Matches Excel's 3 core views) */}
          <div className="inline-flex flex-wrap items-center gap-1.5 rounded-2xl border border-white/12 bg-slate-950/35 p-1.5 backdrop-blur-md">
            {(
              [
                { id: 'summary', label: 'Finished Products & GP Margin', icon: TrendingUp },
                { id: 'workings', label: 'Formula & Unit Cost Workings', icon: Calculator },
                { id: 'materials', label: 'GRN Material Costs', icon: Layers },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-extrabold transition-all ${
                    active
                      ? 'bg-white text-[#061423] shadow-md'
                      : 'text-slate-200/90 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 ${active ? 'text-teal-700' : 'text-emerald-300'}`} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {loading ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white py-20 text-slate-500">
          <Loader2 className="h-7 w-7 animate-spin text-teal-600" />
          <p className="text-xs font-semibold">Loading live GRN costs, formulas &amp; Sage prices...</p>
        </div>
      ) : (
        <>
          {/* ================================================================= */}
          {/* TAB 1: FINISHED PRODUCTS & GROSS PROFIT MARGIN (BOSS SUMMARY)     */}
          {/* ================================================================= */}
          {activeTab === 'summary' && (
            <div className="space-y-4">
              {/* Simple Clean Filter Strip */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-4 py-3 shadow-2xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  {families.map((fam) => (
                    <button
                      key={fam}
                      type="button"
                      onClick={() => setFamilyFilter(fam)}
                      className={`rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                        familyFilter === fam
                          ? 'bg-[#061423] text-white shadow-xs'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                      }`}
                    >
                      {fam}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setOnlyLowMargin((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                      onlyLowMargin
                        ? 'border-rose-300 bg-rose-50 text-rose-700'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <AlertTriangle className="h-3.5 w-3.5" /> Below 20% GP
                  </button>
                  <div className="relative w-60">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      value={summarySearch}
                      onChange={(e) => setSummarySearch(e.target.value)}
                      placeholder="Search product or SKU..."
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-teal-600 focus:bg-white"
                    />
                  </div>
                </div>
              </div>

              {/* Clean Executive Finished Products Table (Zero clutter, zero horizontal scroll) */}
              <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                <table className="w-full table-fixed text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/90 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                      <th className="w-[30%] px-4 py-3">Finished Product &amp; Formula</th>
                      <th className="w-[12%] px-3 py-3 text-right">RM + Bag</th>
                      <th className="w-[12%] px-3 py-3 text-right">Cost / Unit</th>
                      <th className="w-[12%] px-3 py-3 text-right">Sage SP ($)</th>
                      <th className="w-[11%] px-3 py-3 text-right">Gross Profit</th>
                      <th className="w-[13%] px-3 py-3">GP Margin %</th>
                      <th className="w-[10%] px-4 py-3 text-right">Workings</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {filteredSummary.map((p) => {
                      const tone = marginTone(p.gp_margin_pct);
                      return (
                        <tr
                          key={p.formulation.id}
                          onClick={() => openWorkingsForProduct(p)}
                          className="group cursor-pointer transition-colors hover:bg-teal-50/45"
                        >
                          <td className="px-4 py-3 align-middle">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="shrink-0 rounded-lg bg-[#061423] px-2 py-1 font-mono text-[11px] font-extrabold text-emerald-300">
                                {p.sku}
                              </span>
                              <div className="min-w-0">
                                <p className="font-bold text-slate-900 truncate group-hover:text-teal-800">
                                  {p.display_name}
                                </p>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-500">
                                  <span>{p.product_family}</span>
                                  <span>·</span>
                                  <span className="font-mono font-semibold text-teal-700">
                                    Formula v{p.formulation.version}
                                  </span>
                                  {p.version_count > 1 && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openWorkingsForProduct(p, true);
                                      }}
                                      className="rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.2 text-[9.5px] font-bold text-amber-800 hover:bg-amber-100"
                                    >
                                      {p.version_count} versions
                                    </button>
                                  )}
                                  {p.unpriced_ingredients.length > 0 && (
                                    <span
                                      title={`Awaiting GRN cost: ${p.unpriced_ingredients.join(', ')}`}
                                      className="rounded-md bg-rose-50 px-1.5 py-0.2 text-[9.5px] font-bold text-rose-600"
                                    >
                                      {p.unpriced_ingredients.length} RM pending GRN
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="px-3 py-3 align-middle text-right font-mono text-[11px] text-slate-500">
                            <span className="block text-slate-700 font-semibold">{fmtUsd(p.rm_cost_per_unit)}</span>
                            <span className="block text-[10px]">
                              + {p.packaging_cost_per_unit > 0 ? fmtUsd(p.packaging_cost_per_unit) : '—'} bag
                            </span>
                          </td>

                          <td className="px-3 py-3 align-middle text-right font-mono">
                            <span className="text-[13px] font-black text-slate-900">
                              {fmtUsd(p.total_cost_per_unit)}
                            </span>
                            <span className="block text-[10px] text-slate-400">
                              {fmtUsd(p.total_cost_per_tonne, 0)}/MT
                            </span>
                          </td>

                          <td className="px-3 py-3 align-middle text-right font-mono">
                            {p.selling_price_usd !== null ? (
                              <span className="text-[13px] font-extrabold text-slate-900">
                                {fmtUsd(p.selling_price_usd)}
                              </span>
                            ) : (
                              <span className="text-[11px] font-sans text-slate-400">No Sage SP</span>
                            )}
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

                          <td className="px-3 py-3 align-middle">
                            <div className="flex items-center gap-2">
                              <span
                                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-extrabold ${tone.pill}`}
                              >
                                {p.gp_margin_pct !== null ? `${p.gp_margin_pct.toFixed(1)}%` : '—'}
                              </span>
                              {p.gp_margin_pct !== null && (
                                <div className="hidden xl:block h-1.5 flex-1 rounded-full bg-slate-100 overflow-hidden">
                                  <div
                                    className={`h-full rounded-full ${tone.bar}`}
                                    style={{ width: `${Math.max(4, Math.min(100, p.gp_margin_pct * 1.6))}%` }}
                                  />
                                </div>
                              )}
                            </div>
                          </td>

                          <td className="px-4 py-3 align-middle text-right">
                            <span className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 transition group-hover:border-teal-600 group-hover:bg-teal-600 group-hover:text-white">
                              Open <ArrowRight className="h-3 w-3" />
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                {filteredSummary.length === 0 && (
                  <div className="py-12 text-center text-xs text-slate-500">
                    No finished products match your filter.
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/70 px-4 py-2.5 text-[11px] text-slate-500">
                  <span>
                    Showing <strong className="text-slate-800">{filteredSummary.length}</strong> finished product(s)
                  </span>
                  <span>
                    Formula: <strong>GP Margin % = (Sage SP − Unit Cost) ÷ Sage SP × 100</strong>
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* ================================================================= */}
          {/* TAB 2: FORMULA & UNIT COST WORKINGS (+ FORMULA CHANGES & WHAT-IF) */}
          {/* ================================================================= */}
          {activeTab === 'workings' && liveWorkings && baseWorkings && (
            <div className="space-y-4">
              {/* Clean Selector Bar */}
              <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
                <div className="flex flex-wrap items-end gap-3 flex-1 min-w-0">
                  <div className="w-full sm:w-[320px]">
                    <label className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">
                      Finished Product ({finishedProducts.length})
                    </label>
                    <SearchableSelect
                      value={selectedSku}
                      onChange={(sku) => {
                        if (!sku) return;
                        setSelectedSku(sku);
                        const vs = versionsBySku.get(sku) || [];
                        setSelectedFormulationId(vs[0]?.id || '');
                        setCompareOldId(vs[1]?.id || '');
                        setWorkingsView('bom');
                        setWhatIfEnabled(false);
                        setWhatIfOverrides({});
                      }}
                      options={productSelectOptions}
                      title="Select Finished Product"
                      placeholder="Search product or SKU..."
                      searchPlaceholder="Search SKU (e.g. BSC50, BFP50), product name, or category..."
                      emptyMessage="No matching finished products found"
                    />
                  </div>

                  <div className="w-full sm:w-[240px]">
                    <label className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">
                      Formula Version ({selectedSkuVersions.length})
                    </label>
                    <SearchableSelect
                      value={activeFormulation?.id || ''}
                      onChange={(id) => {
                        if (!id) return;
                        setSelectedFormulationId(id);
                        setWhatIfOverrides({});
                      }}
                      options={versionSelectOptions}
                      title={`Select Formula Version — ${selectedSku}`}
                      placeholder="Select formula version..."
                      searchPlaceholder="Filter formula version..."
                    />
                  </div>

                  {selectedSkuVersions.length > 1 && (
                    <div className="inline-flex rounded-xl bg-slate-100 p-0.5 text-xs font-bold">
                      <button
                        type="button"
                        onClick={() => setWorkingsView('bom')}
                        className={`rounded-lg px-3 py-1.5 transition ${
                          workingsView === 'bom' ? 'bg-[#061423] text-white' : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Unit Cost Workings
                      </button>
                      <button
                        type="button"
                        onClick={() => setWorkingsView('diff')}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition ${
                          workingsView === 'diff' ? 'bg-[#061423] text-white' : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <GitCompare className="h-3.5 w-3.5" /> Formula Changes ({selectedSkuVersions.length})
                      </button>
                    </div>
                  )}
                </div>

                {workingsView === 'bom' && (
                  <div className="flex items-center gap-2">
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
                      {whatIfEnabled ? 'Close What-If' : 'What-If Simulator'}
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
                )}
              </div>

              {/* Pack Size Cards (50kg | 25kg | 10kg | 5kg) — Mirrors Excel Pack Summary */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {liveWorkings.packMatrix.map((pm) => {
                  const tone = marginTone(pm.gp_margin_pct);
                  const isPrimary = pm.pack_kg === liveWorkings.pack_size_kg;
                  return (
                    <div
                      key={pm.pack_kg}
                      className={`rounded-2xl border p-4 shadow-2xs ${
                        isPrimary
                          ? 'border-teal-400 bg-gradient-to-br from-[#061423] via-[#0b2339] to-[#083b46] text-white'
                          : 'border-slate-200 bg-white text-slate-900'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`rounded-lg px-2 py-0.5 font-mono text-[11px] font-black ${
                            isPrimary
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                              : 'bg-slate-100 text-slate-800'
                          }`}
                        >
                          {pm.pack_kg}kg · {pm.sku_hint}
                        </span>
                        <span className={`rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-extrabold ${tone.pill}`}>
                          {pm.gp_margin_pct !== null ? `${pm.gp_margin_pct.toFixed(1)}% GP` : 'No SP'}
                        </span>
                      </div>

                      <div className="mt-3 flex items-end justify-between gap-2">
                        <div>
                          <span className={`text-[10px] font-bold uppercase block ${isPrimary ? 'text-cyan-200/80' : 'text-slate-400'}`}>
                            Unit Cost
                          </span>
                          <span className="font-mono text-xl font-black">{fmtUsd(pm.total_cost)}</span>
                          <span className={`block font-mono text-[10px] ${isPrimary ? 'text-slate-300' : 'text-slate-500'}`}>
                            RM {fmtUsd(pm.rm_cost)} + Bag {pm.packaging_cost > 0 ? fmtUsd(pm.packaging_cost) : '—'}
                          </span>
                        </div>
                        <div className="text-right">
                          <span className={`text-[10px] font-bold uppercase block ${isPrimary ? 'text-cyan-200/80' : 'text-slate-400'}`}>
                            Sage SP
                          </span>
                          <span className="font-mono text-xl font-black">{fmtUsd(pm.selling_price_usd)}</span>
                          <span
                            className={`block font-mono text-[10px] font-bold ${
                              pm.gross_profit !== null && pm.gross_profit >= 0
                                ? isPrimary
                                  ? 'text-emerald-300'
                                  : 'text-emerald-700'
                                : 'text-slate-400'
                            }`}
                          >
                            GP {fmtUsd(pm.gross_profit)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {whatIfEnabled && workingsView === 'bom' && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-amber-300 bg-amber-50/70 px-4 py-3 text-xs">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-amber-600" />
                    <span className="font-bold text-slate-900">
                      What-If Mode: edit any $/Tonne or Formula kg below to preview margin impact (live data is untouched).
                    </span>
                  </div>
                  <span className="font-mono font-black text-slate-900">
                    {fmtUsd(baseWorkings.total_cost_per_unit)} →{' '}
                    <span className={liveWorkings.total_cost_per_unit <= baseWorkings.total_cost_per_unit ? 'text-emerald-700' : 'text-rose-600'}>
                      {fmtUsd(liveWorkings.total_cost_per_unit)}
                    </span>
                    {baseWorkings.gp_margin_pct !== null && liveWorkings.gp_margin_pct !== null && (
                      <span className="ml-3">
                        GP: {baseWorkings.gp_margin_pct.toFixed(1)}% → {liveWorkings.gp_margin_pct.toFixed(1)}%
                      </span>
                    )}
                  </span>
                </div>
              )}

              {workingsView === 'bom' ? (
                /* Exact Clean Unit Cost Workings Table */
                <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-[#061423] px-4 py-3 text-white">
                    <div className="flex items-center gap-2">
                      <Beaker className="h-4 w-4 text-emerald-400" />
                      <h3 className="text-xs sm:text-sm font-extrabold">
                        {liveWorkings.display_name} — Formula v{liveWorkings.formulation.version} Unit Cost Workings
                      </h3>
                    </div>
                    <span className="font-mono text-xs font-bold text-emerald-300">
                      1,000 kg Formula Cost: {fmtUsd(liveWorkings.rm_cost_per_tonne)} / Tonne
                    </span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                          <th className="px-4 py-2.5">Material &amp; GRN Source</th>
                          <th className="px-3 py-2.5 text-right">$/Tonne</th>
                          <th className="px-3 py-2.5 text-right">$/kg</th>
                          <th className="px-3 py-2.5 text-right">Formula (kg/t)</th>
                          {liveWorkings.standard_pack_sizes.map((pKg) => (
                            <th key={pKg} className="px-3 py-2.5 text-right bg-teal-50/50 text-teal-900">
                              {pKg}kg Pack
                            </th>
                          ))}
                          <th className="px-4 py-2.5 text-right">Cost Share</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {liveWorkings.ingredients.map((ing) => (
                          <tr key={ing.raw_material_id} className="hover:bg-slate-50/80">
                            <td className="px-4 py-2.5 align-middle">
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-[10.5px] font-bold text-slate-400">{ing.code}</span>
                                <span className="font-bold text-slate-900">{ing.name}</span>
                                <span className={`rounded-md border px-1.5 py-0.2 text-[9.5px] font-bold ${sourceBadge(ing.cost_source)}`}>
                                  {ing.source_label}
                                </span>
                              </div>
                            </td>

                            <td className="px-3 py-2.5 align-middle text-right font-mono">
                              {whatIfEnabled ? (
                                <input
                                  type="number"
                                  step="5"
                                  min="0"
                                  value={whatIfOverrides[ing.raw_material_id]?.costPerTonne ?? Number(ing.cost_per_tonne_usd.toFixed(2))}
                                  onChange={(e) =>
                                    setWhatIfOverrides((prev) => ({
                                      ...prev,
                                      [ing.raw_material_id]: {
                                        ...prev[ing.raw_material_id],
                                        costPerTonne: Number(e.target.value) || 0,
                                      },
                                    }))
                                  }
                                  className="w-20 rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 text-right font-mono text-xs font-bold"
                                />
                              ) : (
                                <span className="font-semibold text-slate-800">
                                  {ing.cost_per_tonne_usd > 0 ? fmtUsd(ing.cost_per_tonne_usd) : '—'}
                                </span>
                              )}
                            </td>

                            <td className="px-3 py-2.5 align-middle text-right font-mono text-slate-500">
                              {ing.cost_per_kg_usd > 0 ? fmtUsd(ing.cost_per_kg_usd, 4) : '—'}
                            </td>

                            <td className="px-3 py-2.5 align-middle text-right font-mono">
                              {whatIfEnabled ? (
                                <input
                                  type="number"
                                  step="0.5"
                                  min="0"
                                  value={whatIfOverrides[ing.raw_material_id]?.kgPerTonne ?? Number(ing.kg_per_tonne.toFixed(2))}
                                  onChange={(e) =>
                                    setWhatIfOverrides((prev) => ({
                                      ...prev,
                                      [ing.raw_material_id]: {
                                        ...prev[ing.raw_material_id],
                                        kgPerTonne: Number(e.target.value) || 0,
                                      },
                                    }))
                                  }
                                  className="w-20 rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 text-right font-mono text-xs font-bold"
                                />
                              ) : (
                                <>
                                  <span className="font-bold text-slate-900">{fmtNum(ing.kg_per_tonne, 2)}</span>
                                  <span className="block text-[10px] text-slate-400">{ing.inclusion_pct.toFixed(1)}%</span>
                                </>
                              )}
                            </td>

                            {liveWorkings.standard_pack_sizes.map((pKg) => {
                              const cell = ing.byPack[pKg] || { kg: 0, cost: 0 };
                              return (
                                <td key={pKg} className="px-3 py-2.5 align-middle text-right font-mono bg-teal-50/20">
                                  <span className="block font-bold text-slate-900">
                                    {ing.cost_per_kg_usd > 0 ? fmtUsd(cell.cost, 2) : '—'}
                                  </span>
                                  <span className="block text-[10px] text-slate-400">{fmtNum(cell.kg, 2)} kg</span>
                                </td>
                              );
                            })}

                            <td className="px-4 py-2.5 align-middle text-right">
                              <div className="inline-flex items-center gap-2">
                                <div className="hidden md:block h-1.5 w-14 rounded-full bg-slate-100 overflow-hidden">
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

                        {/* Packaging Bag Line */}
                        <tr className="bg-amber-50/40">
                          <td className="px-4 py-2.5 align-middle">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[10.5px] font-bold text-amber-700">BAG</span>
                              <span className="font-bold text-slate-900">Packaging Bag (1 bag / unit)</span>
                              <span className={`rounded-md border px-1.5 py-0.2 text-[9.5px] font-bold ${sourceBadge(liveWorkings.packaging_source)}`}>
                                {liveWorkings.packaging_source === 'UNPRICED' ? 'Pending GRN' : 'GRN Bag'}
                              </span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-slate-400">—</td>
                          <td className="px-3 py-2.5 text-right font-mono text-slate-400">per bag</td>
                          <td className="px-3 py-2.5 text-right font-mono text-slate-600">1 bag</td>
                          {liveWorkings.packMatrix.map((pm) => (
                            <td key={pm.pack_kg} className="px-3 py-2.5 text-right font-mono font-bold text-amber-900 bg-amber-50/60">
                              {pm.packaging_cost > 0 ? fmtUsd(pm.packaging_cost, 2) : '—'}
                            </td>
                          ))}
                          <td className="px-4 py-2.5 text-right font-mono text-[10.5px] text-slate-400">incl.</td>
                        </tr>
                      </tbody>

                      <tfoot>
                        <tr className="border-t-2 border-slate-300 bg-[#061423] text-white font-mono">
                          <td colSpan={3} className="px-4 py-3 font-sans text-xs font-extrabold uppercase tracking-wider text-emerald-300">
                            Total Cost per Unit (RM + Bag)
                          </td>
                          <td className="px-3 py-3 text-right font-bold">
                            {fmtNum(liveWorkings.ingredients.reduce((s, i) => s + i.kg_per_tonne, 0), 1)} kg
                          </td>
                          {liveWorkings.packMatrix.map((pm) => (
                            <td key={pm.pack_kg} className="px-3 py-3 text-right">
                              <span className="block text-sm font-black text-emerald-300">{fmtUsd(pm.total_cost, 2)}</span>
                              <span className="block text-[10px] text-slate-300">SP {fmtUsd(pm.selling_price_usd, 2)}</span>
                              <span className="block text-[10px] font-bold text-amber-300">
                                {pm.gp_margin_pct !== null ? `${pm.gp_margin_pct.toFixed(1)}% GP` : '—'}
                              </span>
                            </td>
                          ))}
                          <td className="px-4 py-3 text-right text-xs font-extrabold text-cyan-200">
                            {fmtUsd(liveWorkings.total_cost_per_tonne, 0)}/t
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              ) : (
                /* Inline Formula Version Diff View */
                versionDiff && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2.5 text-xs">
                        <span className="font-bold text-slate-500">Comparing against:</span>
                        <div className="w-64">
                          <SearchableSelect
                            value={versionDiff.older.formulation.id}
                            onChange={(id) => {
                              if (id) setCompareOldId(id);
                            }}
                            options={compareVersionOptions}
                            title={`Compare Previous Formula — ${selectedSku}`}
                            placeholder="Select previous version..."
                            searchPlaceholder="Search formula version..."
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-4 font-mono text-xs">
                        <span>
                          Unit Cost:{' '}
                          <strong className={versionDiff.diff.deltaCostPerPack <= 0 ? 'text-emerald-700' : 'text-rose-600'}>
                            {versionDiff.diff.deltaCostPerPack > 0 ? '+' : ''}
                            {fmtUsd(versionDiff.diff.deltaCostPerPack)}/bag
                          </strong>
                        </span>
                        <span>
                          Per Tonne:{' '}
                          <strong className={versionDiff.diff.deltaCostPerTonne <= 0 ? 'text-emerald-700' : 'text-rose-600'}>
                            {versionDiff.diff.deltaCostPerTonne > 0 ? '+' : ''}
                            {fmtUsd(versionDiff.diff.deltaCostPerTonne)}/t
                          </strong>
                        </span>
                        {versionDiff.diff.deltaGpMarginPts !== null && (
                          <span>
                            GP Margin:{' '}
                            <strong className={versionDiff.diff.deltaGpMarginPts >= 0 ? 'text-emerald-700' : 'text-rose-600'}>
                              {versionDiff.diff.deltaGpMarginPts > 0 ? '+' : ''}
                              {versionDiff.diff.deltaGpMarginPts.toFixed(2)} pts
                            </strong>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                            <th className="px-4 py-2.5">Ingredient</th>
                            <th className="px-3 py-2.5">Change</th>
                            <th className="px-3 py-2.5 text-right">v{versionDiff.older.formulation.version} (kg/t)</th>
                            <th className="px-3 py-2.5 text-right">v{versionDiff.newer.formulation.version} (kg/t)</th>
                            <th className="px-3 py-2.5 text-right">$/Bag Impact</th>
                            <th className="px-4 py-2.5 text-right">$/Tonne Impact</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {versionDiff.diff.items.map((item) => (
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
                                <span className="mr-2 font-mono text-[10.5px] text-slate-400">{item.code}</span>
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
                )
              )}

              {/* Recent Formula Notices for This Product */}
              {formulaNotices.some((n) => String(n.formulation_code || '').toUpperCase() === selectedSku) && (
                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs space-y-2">
                  <h4 className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                    Formula Production Notices — {selectedSku}
                  </h4>
                  <div className="divide-y divide-slate-100">
                    {formulaNotices
                      .filter((n) => String(n.formulation_code || '').toUpperCase() === selectedSku)
                      .slice(0, 5)
                      .map((n) => (
                        <div key={n.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                          <div className="flex items-center gap-2">
                            <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-[#061423]">
                              {n.serial_number}
                            </span>
                            <span className="font-semibold text-slate-800">
                              {n.change_summary || `Version ${n.version || ''}`}
                            </span>
                          </div>
                          <span className="text-[11px] text-slate-400">
                            {n.issued_by_name || 'Production'} · {n.issued_at ? format(new Date(n.issued_at), 'dd MMM yyyy') : ''}
                          </span>
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ================================================================= */}
          {/* TAB 3: GRN MATERIAL & PACKAGING COSTS (100% LIVE)                 */}
          {/* ================================================================= */}
          {activeTab === 'materials' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-4 py-3 shadow-2xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { k: 'all', l: 'All Active Materials' },
                      { k: 'raw', l: 'Raw Materials ($/Tonne)' },
                      { k: 'packaging', l: 'Packaging ($/Bag)' },
                      { k: 'unpriced', l: `Pending GRN Cost (${kpis.unpricedUsed})` },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.k}
                      type="button"
                      onClick={() => setMatFilter(f.k)}
                      className={`rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                        matFilter === f.k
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
                    placeholder="Search material, GRN #, supplier..."
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-teal-600 focus:bg-white"
                  />
                </div>
              </div>

              <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                      <th className="px-4 py-3">Material / Packaging</th>
                      <th className="px-3 py-3">GRN / Cost Source</th>
                      <th className="px-3 py-3 text-right">Cost / Tonne (or Bag)</th>
                      <th className="px-3 py-3 text-right">Cost / kg</th>
                      <th className="px-3 py-3 text-right">GRN Trend</th>
                      <th className="px-3 py-3">Used In</th>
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
                                  {m.is_packaging ? 'Packaging' : m.category || 'Raw Material'}
                                </p>
                              </div>
                            </div>
                          </td>

                          <td className="px-3 py-2.5 align-middle">
                            <span className={`inline-flex rounded-md border px-2 py-0.5 font-mono text-[10.5px] font-bold ${sourceBadge(m.source)}`}>
                              {m.source_label}
                            </span>
                            {(m.effective_date || m.supplier_name) && (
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

                          <td className="px-3 py-2.5 align-middle text-right font-mono font-bold text-teal-800">
                            {m.cost_per_unit_usd > 0 ? fmtUsd(m.cost_per_unit_usd, 4) : '—'}
                          </td>

                          <td className="px-3 py-2.5 align-middle text-right font-mono">
                            {m.cost_change_pct !== null && Math.abs(m.cost_change_pct) >= 0.1 ? (
                              <span
                                className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10.5px] font-extrabold ${
                                  m.cost_change_pct > 0 ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'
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
                              <span className="text-[11px] text-slate-400">—</span>
                            )}
                          </td>

                          <td className="px-3 py-2.5 align-middle">
                            {usedIn.length > 0 ? (
                              <span className="font-mono text-[11px] font-semibold text-slate-600">
                                {usedIn.length} product{usedIn.length === 1 ? '' : 's'}
                              </span>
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
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:border-teal-500 hover:bg-teal-50 hover:text-teal-800"
                              >
                                <Edit3 className="h-3 w-3" /> Set Cost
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
                <h3 className="text-sm font-extrabold">Set Live Material Cost</h3>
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
                  placeholder={editCostTarget.is_packaging ? 'e.g. 0.36' : 'e.g. 390.00'}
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
