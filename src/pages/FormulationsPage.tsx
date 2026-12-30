import { useState, useEffect, useCallback, useRef } from 'react';
import { Plus, FlaskConical, CreditCard as Edit2, Trash2, Search, ChevronRight, GitCompare, X, CheckCircle2, FileText, Archive, AlertTriangle, ClipboardCheck, Loader2, Upload, Download, ArrowUp, ArrowDown, ArrowUpDown, GripVertical } from 'lucide-react';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { Formulation, FormulationIngredient, RawMaterial } from '../types/database';
import { supabase } from '../lib/supabase';
import Modal from '../components/ui/Modal';
import SearchableSelect, { SearchableOption } from '../components/ui/SearchableSelect';
import './formula-editor.css';
import './formulations-page.css';
import StatusBadge from '../components/ui/StatusBadge';
import { formulaMassFactor, isCountedBomLine, normalizeFormulaBom } from '../lib/formulaUnits';
import { useSearchParams } from 'react-router-dom';

const formatLabel = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** Strip trailing bag/pack sizes like "50kg", "25kg", "5kg", "(50kg)" so a Master Formula has one clean name across all pack variants. */
export function stripBagSizeFromFormulaName(raw: string): string {
  return String(raw || '')
    .replace(/\s*[-–(]*\b\d+(?:\.\d+)?\s*(?:kg|kgs|g|gm|gms|l|lt|ltr)\b\)?\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const PACK_SIZE_PRESETS = ['50kg', '25kg', '10kg', '5kg', '40kg', 'Bulk'];

function formatFormulaTimestamp(ts?: string | null): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).replace(',', ' ·');
}

type UnitSizeVariant = { size: string; batch_size: number };
const STANDARD_FORMULA_BATCH_KG = 1000;

type FormState = {
  name: string;
  code: string;
  sage_code: string;
  version: number;
  category: string;
  description: string;
  batch_size: string;
  batch_unit: string;
  unit_size_variants: UnitSizeVariant[];
  target_protein: string;
  target_fat: string;
  target_fiber: string;
  target_moisture: string;
  estimated_cost_per_unit: number;
  status: 'draft' | 'active' | 'archived';
};

const emptyForm: FormState = {
  name: '',
  code: '',
  sage_code: '',
  version: 1,
  category: '',
  description: '',
  batch_size: String(STANDARD_FORMULA_BATCH_KG),
  batch_unit: 'kg',
  unit_size_variants: [{ size: '', batch_size: STANDARD_FORMULA_BATCH_KG }],
  target_protein: '',
  target_fat: '',
  target_fiber: '',
  target_moisture: '',
  estimated_cost_per_unit: 0,
  status: 'draft',
};

type IngRow = { raw_material_id: string; quantity: number; unit: string; percentage: number; is_critical: boolean };
const emptyIng = (): IngRow => ({ raw_material_id: '', quantity: 0, unit: 'kg', percentage: 0, is_critical: false });
type FormulaStage = 'formula' | 'bom';
type LegacyBomNotice = { bomTotal: number; referenceBatch: number; variance: number };

type FormulaReadiness = {
  ingredientTotalKg: number;
  varianceKg: number;
  isBalanced: boolean;
};

type FormulaGroup = {
  key: string;
  current: Formulation;
  versions: Formulation[];
};

export function getFormulationCategory(name: string, existingCategory?: string | null): string {
  if (existingCategory && existingCategory.trim() !== '' && existingCategory.toLowerCase() !== 'null' && existingCategory.toLowerCase() !== 'other') {
    return existingCategory.trim();
  }
  const n = (name || '').toLowerCase();
  if (n.includes('beef')) return 'Beef Cattle';
  if (n.includes('dairy') || n.includes('heifer') || n.includes('calf') || n.includes('lactat')) return 'Dairy Cattle';
  if (n.includes('broiler')) return 'Broiler';
  if (n.includes('layer') || n.includes('pullet')) return 'Layer';
  if (n.includes('breeder')) return 'Breeder';
  if (n.includes('pig') || n.includes('sow') || n.includes('weaner') || n.includes('creep') || n.includes('finisher') || n.includes('porker') || n.includes('swine')) return 'Pig';
  if (n.includes('horse') || n.includes('equine') || n.includes('mare')) return 'Horse';
  if (n.includes('rabbit')) return 'Rabbit';
  if (n.includes('dog') || n.includes('canine') || n.includes('hound')) return 'Dog Food';
  if (n.includes('cat') || n.includes('feline')) return 'Cat Food';
  if (n.includes('fish') || n.includes('aqua') || n.includes('tilapia') || n.includes('trout')) return 'Fish';
  if (n.includes('game') || n.includes('bird') || n.includes('ostrich') || n.includes('quail') || n.includes('pheasant')) return 'Game Bird';
  return 'Broiler';
}

const DEFAULT_CATEGORIES = [
  { code: 'Broiler', name: 'Broiler' },
  { code: 'Layer', name: 'Layer' },
  { code: 'Breeder', name: 'Breeder' },
  { code: 'Beef Cattle', name: 'Beef Cattle' },
  { code: 'Dairy Cattle', name: 'Dairy Cattle' },
  { code: 'Pig', name: 'Pig' },
  { code: 'Horse', name: 'Horse' },
  { code: 'Rabbit', name: 'Rabbit' },
  { code: 'Dog Food', name: 'Dog Food' },
  { code: 'Cat Food', name: 'Cat Food' },
  { code: 'Fish', name: 'Fish' },
  { code: 'Game Bird', name: 'Game Bird' },
  { code: 'Other', name: 'Other' },
];

import { useAuth } from '../context/AuthContext';
import { Star, Lock, ShieldCheck } from 'lucide-react';
import { useRealtimeRefresh } from '../hooks/useRealtimeRefresh';

export function isMacropackMaterial(item?: { name?: string; code?: string; category?: string | null }) {
  if (!item) return false;
  const c = (item.category || '').toLowerCase();
  const n = (item.name || '').toLowerCase();
  const cd = (item.code || '').toLowerCase();
  return c === 'macropack' || c === 'premix' || n.includes('macropack') || n.includes('premix') || cd.startsWith('bsg') || cd.startsWith('bsf') || cd.startsWith('lss') || cd.startsWith('bss') || cd.includes('pack');
}

export function getIngredientTypeCode(name: string, code: string): { isPremix: boolean; typeCode: string; badgeLabel: string } {
  const n = (name || '').toLowerCase();
  const cd = (code || '').toLowerCase();

  if (n.includes('premix') || cd.includes('premix') || cd.startsWith('bsg') || cd.startsWith('bsf') || cd.startsWith('lss')) {
    return { isPremix: true, typeCode: 'M1', badgeLabel: '⭐️ Premix (M1)' };
  }
  if (n.includes('mcp') || cd.includes('mcp')) {
    return { isPremix: true, typeCode: 'M2', badgeLabel: '⭐️ Micro (M2 - MCP)' };
  }
  if (n.includes('methionine') || cd.includes('methionine')) {
    return { isPremix: true, typeCode: 'M3', badgeLabel: '⭐️ Micro (M3 - Methionine)' };
  }
  if (n.includes('lysine') || cd.includes('lysine')) {
    return { isPremix: true, typeCode: 'M4', badgeLabel: '⭐️ Micro (M4 - Lysine)' };
  }
  if (n.includes('salinomycin') || cd.includes('salinomycin')) {
    return { isPremix: true, typeCode: 'M5', badgeLabel: '⭐️ Micro (M5 - Salinomycin)' };
  }
  if (n.includes('choline') || cd.includes('choline')) {
    return { isPremix: true, typeCode: 'MC', badgeLabel: '⭐️ Micro (MC - Choline)' };
  }
  if (n.includes('micro') || cd.includes('micro')) {
    return { isPremix: true, typeCode: 'M', badgeLabel: '⭐️ Micro-Ingredient' };
  }

  return { isPremix: false, typeCode: 'B', badgeLabel: 'Bulk (B)' };
}

/** Classifies whether a formula ingredient is a Macro Pack / Premix / Micro-additive (placed below Bulk raw materials). */
function isMacroOrPremixForSort(item?: { name?: string; code?: string; category?: string | null }): boolean {
  if (!item) return false;
  if (isMacropackMaterial(item)) return true;
  if (getIngredientTypeCode(item.name || '', item.code || '').isPremix) return true;
  const n = (item.name || '').toLowerCase();
  const c = (item.category || '').toLowerCase();
  const cd = (item.code || '').toLowerCase();
  return (
    c.includes('micro') ||
    c.includes('additive') ||
    c.includes('vitamin') ||
    c.includes('mineral') ||
    c.includes('medication') ||
    n.includes('salt') ||
    n.includes('limestone') ||
    n.includes('calcium') ||
    n.includes('cycostat') ||
    n.includes('phytase') ||
    n.includes('toxin') ||
    n.includes('binder') ||
    n.includes('enzyme') ||
    n.includes('bicarb') ||
    n.includes('threonine') ||
    n.includes('tryptophan') ||
    n.includes('vitamin') ||
    n.includes('mineral') ||
    n.includes('dcp') ||
    n.includes('coccidiostat') ||
    cd.startsWith('bsp') ||
    cd.startsWith('bgp') ||
    cd.startsWith('bfp') ||
    cd.startsWith('mcp') ||
    cd.startsWith('lif') ||
    cd.startsWith('sas') ||
    cd.startsWith('sac') ||
    cd.startsWith('met') ||
    cd.startsWith('lsn') ||
    cd.startsWith('cyc') ||
    cd.startsWith('chl') ||
    cd.startsWith('sod')
  );
}

interface SavedMasterFormula {
  id: string;
  name: string;
  category: string;
  description: string;
  reference_batch_size: number;
  target_protein: number;
  target_fat: number;
  target_fiber: number;
  target_moisture: number;
  ingredients: IngRow[];
  stage: 'recipe_only' | 'bom_created';
  created_at: string;
  updated_at: string;
}

interface ProductionNoticeSnapshotItem {
  raw_material_id?: string | null;
  code?: string | null;
  name?: string | null;
  qty?: number | string | null;
  baseQty?: number | string | null;
  pct?: number | string | null;
  unit?: string | null;
  isPremix?: boolean;
  typeCode?: string | null;
}

interface ProductionNoticeLookupRow {
  id: string;
  serial_number: string;
  formulation_id: string | null;
  formulation_code: string | null;
  formulation_name: string | null;
  version: number | null;
  target_batch_qty: number | null;
  batch_unit: string | null;
  notes: string | null;
  ingredients_snapshot: ProductionNoticeSnapshotItem[] | null;
  issued_by_name: string | null;
  issued_at: string | null;
}

const LOCAL_SAVED_FORMULAS_KEY = 'plantcontrol_saved_master_formulas_v1';

export default function FormulationsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const autoEditHandled = useRef(false);
  const activationInFlight = useRef(new Set<string>());
  const [formulations, setFormulations] = useState<Formulation[]>([]);
  const [materials, setMaterials] = useState<Pick<RawMaterial, 'id' | 'name' | 'code' | 'unit'>[]>([]);
  const [categories, setCategories] = useState<{ code: string; name: string }[]>(DEFAULT_CATEGORIES);
  const [formulationIngredientCounts, setFormulationIngredientCounts] = useState<Record<string, number>>({});
  const [formulaReadiness, setFormulaReadiness] = useState<Record<string, FormulaReadiness>>({});
  const [filter, setFilter] = useState<string>('All');
  const [ingredientFilter, setIngredientFilter] = useState<'all' | 'with' | 'without'>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState('');
  const [registerView, setRegisterView] = useState<'formulas' | 'saved' | 'review' | 'imported'>('formulas');
  const [savedMasterFormulas, setSavedMasterFormulas] = useState<SavedMasterFormula[]>([]);
  const [activeSavedFormulaId, setActiveSavedFormulaId] = useState<string | null>(null);
  const [savingRecipeOnly, setSavingRecipeOnly] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importingExcel, setImportingExcel] = useState(false);
  const [importPreview, setImportPreview] = useState<Array<{
    code: string;
    name: string;
    batchSize: number;
    lines: Array<{ raw_material_id: string | null; code: string; name: string; qty: number; matched: boolean }>;
  }>>([]);
  const [loading, setLoading] = useState(true);
  const [detailOpen, setDetailOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [formulaStage, setFormulaStage] = useState<FormulaStage>('formula');
  const [formulaSaveFeedback, setFormulaSaveFeedback] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [editorError, setEditorError] = useState<string | null>(null);
  const [dragIngIdx, setDragIngIdx] = useState<number | null>(null);
  const [legacyBomNotice, setLegacyBomNotice] = useState<LegacyBomNotice | null>(null);
  const [selected, setSelected] = useState<Formulation | null>(null);
  const [detailIngs, setDetailIngs] = useState<FormulationIngredient[]>([]);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [ings, setIngs] = useState<IngRow[]>([emptyIng()]);
  const [countedBomLines, setCountedBomLines] = useState<IngRow[]>([]);
  const [editingIngredientQuantity, setEditingIngredientQuantity] = useState<number | null>(null);
  const [editingQtyRaw, setEditingQtyRaw] = useState<string>('');
  const [editId, setEditId] = useState<string | null>(null);
  const [sourceFormulaId, setSourceFormulaId] = useState('');
  const [sourceFormulaSearch, setSourceFormulaSearch] = useState('');
  const [productionNotices, setProductionNotices] = useState<ProductionNoticeLookupRow[]>([]);
  const [noticeSearch, setNoticeSearch] = useState('');
  const [noticeLoading, setNoticeLoading] = useState(false);
  const [noticeLookupResults, setNoticeLookupResults] = useState<ProductionNoticeLookupRow[] | null>(null);
  const [loadedNoticeBanner, setLoadedNoticeBanner] = useState<{
    serial: string;
    name: string;
    count: number;
    skippedCount: number;
    batchSize: number;
  } | null>(null);
  const [highlightedIngIdx, setHighlightedIngIdx] = useState<number | null>(null);
  const [highlightedBomIdx, setHighlightedBomIdx] = useState<number | null>(null);
  const [copiedBatchSize, setCopiedBatchSize] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  const [compareSelected, setCompareSelected] = useState<Formulation[]>([]);
  const [compareIngs, setCompareIngs] = useState<[FormulationIngredient[], FormulationIngredient[]]>([[], []]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [bomEditMode, setBomEditMode] = useState(false);
  const [bomEditIngs, setBomEditIngs] = useState<FormulationIngredient[]>([]);
  const [detailTab, setDetailTab] = useState<'ingredients' | 'packaging'>('ingredients');
  const [detailPkgItems, setDetailPkgItems] = useState<{ id: string; item_code: string; description: string; unit: string; expected_qty_per_tonne: number }[]>([]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [activatingFormulationId, setActivatingFormulationId] = useState<string | null>(null);
  const currentFormulaMaterialIds = new Set(detailIngs.map((ingredient) => ingredient.raw_material_id));
  const draftFormulaMaterialIds = new Set(ings.map((ingredient) => ingredient.raw_material_id).filter(Boolean));

  function categoryLabel(formula: Formulation) {
    const label = getFormulationCategory(formula.name, formula.category);
    return categories.find(category =>
      category.code.toLowerCase() === label.toLowerCase() ||
      category.name.toLowerCase() === label.toLowerCase()
    )?.name ?? label;
  }

  const registerCategories = [...new Map(
    formulations.map(formula => {
      const label = categoryLabel(formula);
      return [label.toLowerCase(), label] as const;
    }),
  ).values()].sort((a, b) => a.localeCompare(b));

  const filtered = formulations.filter(f => {
    if (!showArchived && f.status === 'archived') return false;
    if (filter !== 'All' && categoryLabel(f).toLowerCase() !== filter.toLowerCase()) return false;
    if (search && !f.name.toLowerCase().includes(search.toLowerCase()) && !f.code.toLowerCase().includes(search.toLowerCase())) return false;
    
    // Filter by ingredient status
    const hasIngredients = (formulationIngredientCounts[f.id] || 0) > 0;
    if (ingredientFilter === 'with' && !hasIngredients) return false;
    if (ingredientFilter === 'without' && hasIngredients) return false;
    
    return true;
  });

  const fetchSavedMasterFormulas = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('saved_master_formulas')
        .select('*')
        .order('updated_at', { ascending: false });
      if (error) throw error;
      const rows = ((data as any[]) || []).map((r) => ({
        ...r,
        reference_batch_size: Number(r.reference_batch_size || STANDARD_FORMULA_BATCH_KG),
        target_protein: Number(r.target_protein || 0),
        target_fat: Number(r.target_fat || 0),
        target_fiber: Number(r.target_fiber || 0),
        target_moisture: Number(r.target_moisture || 0),
        ingredients: Array.isArray(r.ingredients) ? r.ingredients : [],
        stage: r.stage === 'bom_created' ? 'bom_created' : 'recipe_only',
      })) as SavedMasterFormula[];
      setSavedMasterFormulas(rows);
    } catch {
      try {
        const raw = localStorage.getItem(LOCAL_SAVED_FORMULAS_KEY);
        setSavedMasterFormulas(raw ? JSON.parse(raw) : []);
      } catch {
        setSavedMasterFormulas([]);
      }
    }
  }, []);

  const fetchFormulations = useCallback(async (showLoading = false) => {
    if (showLoading) setLoading(true);
    try {
    void fetchSavedMasterFormulas();
    const { data, error: formulationsError } = await supabase.from('formulations').select('*').order('name');
    if (formulationsError) throw formulationsError;
    setFormulations(data || []);
    
    // Fetch ingredient counts for each formulation
    if (data && data.length > 0) {
      // PostgREST returns at most 1,000 rows by default. A live Sage BOM import
      // can exceed that easily, so aggregate every page before showing a formula
      // as having or lacking ingredients.
      const ingredientData: Array<{ formulation_id: string; raw_material_id: string; quantity: number; unit: string; is_active: boolean; raw_materials?: { name: string; category: string; unit: string } | { name: string; category: string; unit: string }[] }> = [];
      const pageSize = 1000;
      for (let start = 0; ; start += pageSize) {
        const { data: page, error } = await supabase
          .from('formulation_ingredients')
          .select('formulation_id, raw_material_id, quantity, unit, is_active, raw_materials(name, category, unit)')
          .range(start, start + pageSize - 1);
        if (error) {
          console.error('Failed to load formulation ingredients:', error);
          break;
        }
        ingredientData.push(...(page || []));
        if (!page || page.length < pageSize) break;
      }
      
      const counts: Record<string, number> = {};
      const totals: Record<string, number> = {};
      const nonKgFormulas = new Set<string>();
      ingredientData.forEach(ing => {
        counts[ing.formulation_id] = (counts[ing.formulation_id] || 0) + 1;
        if (ing.is_active !== false && !isCountedBomLine(ing)) {
          const factor = formulaMassFactor(ing.unit);
          if (ing.unit !== 'kg') nonKgFormulas.add(ing.formulation_id);
          if (factor !== null) totals[ing.formulation_id] = (totals[ing.formulation_id] || 0) + (Number(ing.quantity) || 0) * factor;
        }
      });
      setFormulationIngredientCounts(counts);
      const readiness: Record<string, FormulaReadiness> = {};
      data.forEach((formula) => {
        const ingredientTotalKg = totals[formula.id] || 0;
        const varianceKg = ingredientTotalKg - Number(formula.batch_size || 0);
        readiness[formula.id] = {
          ingredientTotalKg,
          varianceKg,
          isBalanced: Number(formula.batch_size) > 0 && formula.batch_unit === 'kg'
            && !nonKgFormulas.has(formula.id) && ingredientTotalKg > 0 && Math.abs(varianceKg) <= 0.01,
        };
      });
      setFormulaReadiness(readiness);
    } else {
      setFormulationIngredientCounts({});
      setFormulaReadiness({});
    }
    
    } catch (error) {
      console.error('Failed to refresh formulations:', error);
    } finally {
      if (showLoading) setLoading(false);
    }
  }, []);

  const fetchMaterials = useCallback(async () => {
    const { data } = await supabase.from('raw_materials').select('id, name, code, unit, category').eq('is_active', true);
    setMaterials(data || []);
  }, []);

  const fetchCategories = useCallback(async () => {
    const { data, error } = await supabase
      .from('formulation_categories')
      .select('code, name')
      .eq('is_active', true)
      .order('display_order', { ascending: true });
    if (error) {
      console.error('Failed to load formulation categories:', error);
      setCategories([]);
      return;
    }
    setCategories((data as { code: string; name: string }[]) || []);
  }, []);

  const fetchProductionNotices = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('formula_production_notices')
        .select('id, serial_number, formulation_id, formulation_code, formulation_name, version, target_batch_qty, batch_unit, notes, ingredients_snapshot, issued_by_name, issued_at')
        .order('issued_at', { ascending: false })
        .limit(150);
      if (error) throw error;
      setProductionNotices((data as ProductionNoticeLookupRow[]) || []);
    } catch (err) {
      console.error('Failed to load production notices for formula import:', err);
    }
  }, []);

  useEffect(() => { fetchFormulations(true); fetchMaterials(); fetchCategories(); }, [fetchFormulations, fetchMaterials, fetchCategories]);

  useEffect(() => {
    if (editOpen && formulaStage === 'formula') {
      void fetchProductionNotices();
    }
  }, [editOpen, formulaStage, fetchProductionNotices]);

  useEffect(() => {
    const targetId = searchParams.get('editId');
    if (!targetId || loading || autoEditHandled.current) return;
    const target = formulations.find((formula) => formula.id === targetId);
    if (!target) {
      autoEditHandled.current = true;
      toast.error('That formula could not be found or you do not have access to it.');
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        next.delete('editId');
        return next;
      }, { replace: true });
      return;
    }
    autoEditHandled.current = true;
    void openEdit(target);
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('editId');
      return next;
    }, { replace: true });
  }, [formulations, loading, openEdit, searchParams, setSearchParams]);
  useRealtimeRefresh(
    'formulations-page-live-refresh',
    ['formulations', 'formulation_ingredients', 'formula_specs', 'formula_spec_lines', 'production_bom_packaging'],
    () => fetchFormulations(),
    500,
    1200,
  );
  
  const formulaGroups: FormulaGroup[] = Array.from(
    filtered.reduce((groups, formulation) => {
      const key = formulation.code || formulation.name;
      const group = groups.get(key) || { key, current: formulation, versions: [] };
      group.versions.push(formulation);
      groups.set(key, group);
      return groups;
    }, new Map<string, FormulaGroup>()).values(),
  ).map(group => {
    const versions = [...group.versions].sort((a, b) => {
      const versionDifference = Number(b.version || 0) - Number(a.version || 0);
      return versionDifference || new Date(b.updated_at || b.created_at).getTime() - new Date(a.updated_at || a.created_at).getTime();
    });
    return { ...group, current: versions[0], versions };
  }).sort((a, b) => new Date(b.current.updated_at || b.current.created_at).getTime() - new Date(a.current.updated_at || a.current.created_at).getTime());

  // The version picker should show one product/formula entry at a time. Older
  // versions remain available from the history control after a formula is
  // opened, instead of making the initial list difficult to use.
  const allFormulaGroups: FormulaGroup[] = Array.from(
    formulations.reduce((groups, formulation) => {
      const key = formulation.code || formulation.name;
      const group = groups.get(key) || { key, current: formulation, versions: [] };
      group.versions.push(formulation);
      groups.set(key, group);
      return groups;
    }, new Map<string, FormulaGroup>()).values(),
  ).map(group => {
    const versions = [...group.versions].sort((a, b) => {
      const versionDifference = Number(b.version || 0) - Number(a.version || 0);
      return versionDifference || new Date(b.updated_at || b.created_at).getTime() - new Date(a.updated_at || a.created_at).getTime();
    });
    return { ...group, current: versions[0], versions };
  }).sort((a, b) => new Date(b.current.updated_at || b.current.created_at).getTime() - new Date(a.current.updated_at || a.current.created_at).getTime());

  const withIngredients = formulaGroups.filter(group => (formulationIngredientCounts[group.current.id] || 0) > 0);
  const withoutIngredients = formulaGroups.filter(group => (formulationIngredientCounts[group.current.id] || 0) === 0);

  function groupByCategory(groups: FormulaGroup[]) {
    const sections = new Map<string, { label: string; formulas: FormulaGroup[]; latestTs: number }>();
    for (const group of groups) {
      const label = categoryLabel(group.current);
      const key = label.toLowerCase();
      const ts = new Date(group.current.updated_at || group.current.created_at).getTime() || 0;
      const section = sections.get(key) ?? { label, formulas: [], latestTs: 0 };
      section.formulas.push(group);
      if (ts > section.latestTs) section.latestTs = ts;
      sections.set(key, section);
    }
    // Most recently edited/created formula's category appears first so edited formulas always surface at the top.
    return [...sections.values()].sort((a, b) => b.latestTs - a.latestTs || a.label.localeCompare(b.label));
  }

  // Deduplicated Master Formula list (one clean name without 50kg/25kg/5kg across all pack variants
  // AND includes any pre-BOM formulas saved in saved_master_formulas so they are always searchable)
  const uniqueMasterFormulas = (() => {
    const map = allFormulaGroups.reduce((acc, group) => {
      const cleanName = stripBagSizeFromFormulaName(group.current.name) || group.current.name;
      const key = cleanName.toLowerCase();
      const existing = acc.get(key);
      const existingIngs = existing ? (formulationIngredientCounts[existing.id] || 0) : -1;
      const currentIngs = formulationIngredientCounts[group.current.id] || 0;
      if (!existing || currentIngs > existingIngs) {
        acc.set(key, { id: group.current.id, cleanName, vaultRecord: undefined as SavedMasterFormula | undefined });
      }
      return acc;
    }, new Map<string, { id: string; cleanName: string; vaultRecord?: SavedMasterFormula }>());

    for (const sf of savedMasterFormulas) {
      const cleanName = stripBagSizeFromFormulaName(sf.name) || sf.name;
      const key = cleanName.toLowerCase();
      if (!map.has(key)) {
        map.set(key, { id: `vault:${sf.id}`, cleanName, vaultRecord: sf });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.cleanName.localeCompare(b.cleanName));
  })();

  function toggleCompareSelect(f: Formulation) {
    setCompareSelected(prev => {
      if (prev.find(p => p.id === f.id)) return prev.filter(p => p.id !== f.id);
      if (prev.length >= 2) return [prev[1], f];
      return [...prev, f];
    });
  }

  async function openCompare() {
    if (compareSelected.length !== 2) return;
    const [a, b] = compareSelected;
    const [ra, rb] = await Promise.all([
      supabase.from('formulation_ingredients').select('*, raw_materials(*)').eq('formulation_id', a.id).order('sort_order'),
      supabase.from('formulation_ingredients').select('*, raw_materials(*)').eq('formulation_id', b.id).order('sort_order'),
    ]);
    setCompareIngs([ra.data || [], rb.data || []]);
    setCompareOpen(true);
  }

  async function openDetail(f: Formulation) {
    setSelected(f);
    setDetailTab('ingredients');
    const [ingsRes, pkgRes] = await Promise.all([
      supabase.from('formulation_ingredients').select('*, raw_materials(*)').eq('formulation_id', f.id).order('sort_order'),
      supabase.from('production_bom_packaging').select('*').eq('formulation_id', f.id),
    ]);
    setDetailIngs(ingsRes.data || []);
    setDetailPkgItems(pkgRes.data || []);
    setDetailOpen(true);
  }

  function openNew() {
    setCountedBomLines([]);
    setEditId(null);
    setSourceFormulaId('');
    setSourceFormulaSearch('');
    setNoticeSearch('');
    setNoticeLookupResults(null);
    setLoadedNoticeBanner(null);
    setEditorError(null);
    setForm({ ...emptyForm });
    setIngs([emptyIng()]);
    setFormulaStage('formula');
    setLegacyBomNotice(null);
    setCopiedBatchSize(null);
    setEditOpen(true);
  }

  function addIngredientRow() {
    const nextIdx = ings.length;
    setIngs((prev) => [...prev, emptyIng()]);
    setHighlightedIngIdx(nextIdx);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const row = document.querySelector<HTMLTableRowElement>(`tr[data-formula-ing-row="${nextIdx}"]`);
        if (row) {
          row.scrollIntoView({ behavior: 'smooth', block: 'center' });
          const trigger = row.querySelector<HTMLButtonElement>('button[aria-expanded], button[aria-haspopup]');
          trigger?.focus({ preventScroll: true });
        }
      });
    });
    window.setTimeout(() => {
      setHighlightedIngIdx((curr) => (curr === nextIdx ? null : curr));
    }, 1800);
  }

  function addDetailBomRow() {
    if (!selected) return;
    const nextIdx = bomEditIngs.length;
    const newIng: FormulationIngredient = {
      id: crypto.randomUUID(),
      formulation_id: selected.id,
      raw_material_id: '',
      quantity: 0,
      unit: 'kg',
      percentage: 0,
      is_critical: false,
      sort_order: nextIdx + 1,
    };
    setBomEditIngs((prev) => [...prev, newIng]);
    setHighlightedBomIdx(nextIdx);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const row = document.querySelector<HTMLTableRowElement>(`tr[data-bom-edit-row="${nextIdx}"]`);
        if (row) {
          row.scrollIntoView({ behavior: 'smooth', block: 'center' });
          const selectEl = row.querySelector<HTMLSelectElement>('select');
          selectEl?.focus({ preventScroll: true });
        }
      });
    });
    window.setTimeout(() => {
      setHighlightedBomIdx((curr) => (curr === nextIdx ? null : curr));
    }, 1800);
  }

  async function searchProductionNoticeLive(rawQuery?: string) {
    const q = (rawQuery ?? noticeSearch).trim();
    if (!q) {
      setNoticeLookupResults(null);
      return;
    }
    setNoticeLoading(true);
    try {
      const sanitized = q.replace(/[%_,]/g, '');
      const isDigitsOnly = /^\d{1,6}$/.test(sanitized);
      const padded4 = isDigitsOnly ? sanitized.padStart(4, '0') : '';
      const orFilter = isDigitsOnly
        ? `serial_number.ilike.%-${padded4},serial_number.ilike.%${sanitized}%`
        : `serial_number.ilike.%${sanitized}%,formulation_name.ilike.%${sanitized}%,formulation_code.ilike.%${sanitized}%`;

      const { data, error } = await supabase
        .from('formula_production_notices')
        .select('id, serial_number, formulation_id, formulation_code, formulation_name, version, target_batch_qty, batch_unit, notes, ingredients_snapshot, issued_by_name, issued_at')
        .or(orFilter)
        .order('issued_at', { ascending: false })
        .limit(20);
      if (error) throw error;
      const rows = (data as ProductionNoticeLookupRow[]) || [];
      setNoticeLookupResults(rows);
      const exactSerial =
        rows.find((r) => r.serial_number.toLowerCase() === q.toLowerCase()) ||
        (isDigitsOnly && rows.length === 1 ? rows[0] : undefined) ||
        (isDigitsOnly
          ? (() => {
              const suffixMatches = rows.filter((r) => r.serial_number.toLowerCase().endsWith(`-${padded4}`));
              return suffixMatches.length === 1 ? suffixMatches[0] : undefined;
            })()
          : undefined);
      if (exactSerial) {
        await applyProductionNotice(exactSerial);
      } else if (rows.length === 0) {
        toast.error(`No Production Notice found matching "${q}".`);
      }
    } catch (err: any) {
      console.error('Production Notice search error:', err);
      toast.error(err?.message || 'Could not search Production Notices.');
    } finally {
      setNoticeLoading(false);
    }
  }

  async function applyProductionNotice(notice: ProductionNoticeLookupRow) {
    setEditorError(null);
    let snapshotItems: ProductionNoticeSnapshotItem[] = Array.isArray(notice.ingredients_snapshot)
      ? notice.ingredients_snapshot
      : [];

    // Fallback to the linked formulation's live ingredients if an older notice has an empty snapshot
    if (snapshotItems.length === 0 && notice.formulation_id) {
      try {
        const { data: fallbackIngs } = await supabase
          .from('formulation_ingredients')
          .select('raw_material_id, quantity, unit, percentage, raw_materials(code, name)')
          .eq('formulation_id', notice.formulation_id)
          .order('sort_order');
        if (fallbackIngs && fallbackIngs.length > 0) {
          snapshotItems = fallbackIngs.map((row: any) => ({
            raw_material_id: row.raw_material_id,
            code: row.raw_materials?.code || null,
            name: row.raw_materials?.name || null,
            qty: Number(row.quantity || 0),
            baseQty: Number(row.quantity || 0),
            unit: row.unit || 'kg',
          }));
        }
      } catch (err) {
        console.error('Fallback notice ingredients lookup failed:', err);
      }
    }

    if (snapshotItems.length === 0) {
      toast.error(`Production Notice ${notice.serial_number} does not contain any formula materials.`);
      return;
    }

    const byId = new Map(materials.map((m) => [m.id, m]));
    const byCode = new Map(materials.map((m) => [String(m.code || '').trim().toUpperCase(), m]));
    const byName = new Map(materials.map((m) => [String(m.name || '').trim().toLowerCase(), m]));

    // Prefer baseQty (standard 1000kg recipe quantities) when available; otherwise use qty
    const hasBaseQty = snapshotItems.some((item) => Number(item.baseQty) > 0);
    const mergedByMaterial = new Map<string, IngRow>();
    let skippedCount = 0;

    for (const item of snapshotItems) {
      const rawUnit = String(item.unit || 'kg').trim().toLowerCase();
      if (rawUnit === 'units' || rawUnit === 'unit' || rawUnit === 'pcs' || rawUnit === 'ea' || rawUnit === 'each' || rawUnit === 'bags') {
        skippedCount += 1;
        continue;
      }

      const resolvedMat =
        (item.raw_material_id ? byId.get(String(item.raw_material_id)) : undefined) ||
        (item.code ? byCode.get(String(item.code).trim().toUpperCase()) : undefined) ||
        (item.name ? byName.get(String(item.name).trim().toLowerCase()) : undefined);

      if (!resolvedMat) {
        skippedCount += 1;
        continue;
      }

      const rawQty = hasBaseQty && Number(item.baseQty) > 0
        ? Number(item.baseQty)
        : Number(item.qty ?? item.baseQty ?? 0);
      if (!Number.isFinite(rawQty) || rawQty <= 0) {
        skippedCount += 1;
        continue;
      }

      const factor = formulaMassFactor(rawUnit || 'kg') ?? 1;
      const qtyKg = Math.round(rawQty * factor * 10000) / 10000;

      const existing = mergedByMaterial.get(resolvedMat.id);
      if (existing) {
        existing.quantity = Math.round((existing.quantity + qtyKg) * 10000) / 10000;
      } else {
        mergedByMaterial.set(resolvedMat.id, {
          raw_material_id: resolvedMat.id,
          quantity: qtyKg,
          unit: 'kg',
          percentage: 0,
          is_critical: Boolean(item.isPremix),
        });
      }
    }

    const mappedRows = Array.from(mergedByMaterial.values());
    if (mappedRows.length === 0) {
      toast.error(`None of the materials on ${notice.serial_number} matched active raw materials.`);
      return;
    }

    const summedKg = Math.round(mappedRows.reduce((s, r) => s + (Number(r.quantity) || 0), 0) * 100) / 100;
    const noticeBatch = Number(notice.target_batch_qty || 0);
    const resolvedBatch = hasBaseQty
      ? (summedKg > 0 ? summedKg : STANDARD_FORMULA_BATCH_KG)
      : (noticeBatch > 0 && Math.abs(summedKg - noticeBatch) <= 1 ? noticeBatch : (summedKg > 0 ? summedKg : STANDARD_FORMULA_BATCH_KG));

    const sortedRows = sortBulkFirstThenMacro(mappedRows);
    const balancedRows = recalculatePercentages(sortedRows, resolvedBatch);

    const rawNoticeName = notice.formulation_name || notice.formulation_code || '';
    const cleanName = stripBagSizeFromFormulaName(rawNoticeName) || rawNoticeName;
    const resolvedCategory = getFormulationCategory(cleanName, form.category);

    setForm((prev) => ({
      ...prev,
      name: cleanName || prev.name,
      category: resolvedCategory,
      batch_size: String(resolvedBatch),
      batch_unit: 'kg',
      unit_size_variants: [{ size: '', batch_size: resolvedBatch }],
      description: '',
      status: prev.status || 'draft',
    }));
    setIngs(balancedRows);
    setCountedBomLines([]);
    setLegacyBomNotice(null);
    setCopiedBatchSize(resolvedBatch);
    setSourceFormulaId('');
    setSourceFormulaSearch('');
    setNoticeSearch('');
    setNoticeLookupResults(null);
    setLoadedNoticeBanner({
      serial: notice.serial_number,
      name: cleanName || notice.serial_number,
      count: balancedRows.length,
      skippedCount,
      batchSize: resolvedBatch,
    });
    toast.success(
      `Loaded ${balancedRows.length} material${balancedRows.length === 1 ? '' : 's'} from ${notice.serial_number} (${resolvedBatch.toLocaleString()} kg)`
    );
  }

  const matchingProductionNotices = (() => {
    const q = noticeSearch.trim().toLowerCase();
    if (!q) return [];
    const pool = noticeLookupResults ?? productionNotices;
    const isDigitsOnly = /^\d{1,6}$/.test(q);
    const padded4 = isDigitsOnly ? q.padStart(4, '0') : '';
    const tokens = q.split(/\s+/).filter(Boolean);
    return pool
      .filter((n) => {
        const serial = String(n.serial_number || '').toLowerCase();
        if (isDigitsOnly) {
          return serial.includes(q) || serial.endsWith(`-${padded4}`);
        }
        const hay = `${serial} ${n.formulation_code || ''} ${n.formulation_name || ''} ${n.issued_by_name || ''}`.toLowerCase();
        return tokens.every((t) => hay.includes(t));
      })
      .slice(0, 6);
  })();

  // Start a new draft version from an existing formula, prefilling its
  // metadata and existing BOM ingredients so small ingredient swaps are fast.
  async function prefillFromFormulation(sourceId: string) {
    setCountedBomLines([]);
    setSourceFormulaId(sourceId);
    if (!sourceId) {
      // Reset to blank
      setForm({ ...emptyForm });
      setIngs([emptyIng()]);
      setCopiedBatchSize(null);
      setLegacyBomNotice(null);
      return;
    }
    const src = formulations.find(f => f.id === sourceId);
    if (!src) return;
    const variants = (src as any).unit_size_variants;
    // Keep editId = null (always New mode)
    const nextVersion = formulations
      .filter(f => f.code === src.code)
      .reduce((max, f) => Math.max(max, Number(f.version) || 0), 0) + 1;

    const [specRes, bomRes] = await Promise.all([
      supabase.from('formula_specs').select('id, reference_batch_size').eq('formulation_id', src.id).maybeSingle(),
      supabase.from('formulation_ingredients').select('*, raw_materials(name, category, unit)').eq('formulation_id', src.id).order('sort_order'),
    ]);
    let formulaLines: any[] = [];
    if (!specRes.error && specRes.data?.id) {
      const { data: specLines } = await supabase
        .from('formula_spec_lines')
        .select('raw_material_id, quantity, unit, raw_materials(name, category, unit)')
        .eq('formula_spec_id', specRes.data.id)
        .order('sort_order');
      formulaLines = specLines || [];
    }
    const sourceLines = formulaLines.length > 0 ? formulaLines : (bomRes.data || []);
    const referenceBatch = Number(specRes.data?.reference_batch_size) || Number(src.batch_size) || STANDARD_FORMULA_BATCH_KG;

    const copiedVariants: UnitSizeVariant[] = [{ size: '', batch_size: referenceBatch }];
    const cleanBaseName = stripBagSizeFromFormulaName(src.name) || src.name;
    const resolvedCategory = getFormulationCategory(cleanBaseName, src.category);
    setForm({
      name: cleanBaseName,
      code: '',
      sage_code: '',
      version: 1,
      category: resolvedCategory,
      description: '',
      batch_size: String(referenceBatch),
      batch_unit: 'kg',
      unit_size_variants: copiedVariants,
      target_protein: src.target_protein.toString(),
      target_fat: src.target_fat.toString(),
      target_fiber: src.target_fiber.toString(),
      target_moisture: src.target_moisture.toString(),
      estimated_cost_per_unit: 0,
      status: 'draft',
    });
    setCopiedBatchSize(referenceBatch);
    // Phase 1 is recipe ingredients only — never inherit a previous variant's bag/packaging line (e.g. 25kg bag)
    setCountedBomLines([]);

    try {
      if (bomRes.error) throw bomRes.error;
      const normalized = normalizeFormulaBom(sourceLines, materials, referenceBatch);
      const loadedIngredients = normalized.mass.map(i => ({
        raw_material_id: i.raw_material_id,
        quantity: Number(i.quantity) || 0,
        unit: 'kg',
        percentage: referenceBatch > 0 ? Math.round(((Number(i.quantity) || 0) / referenceBatch) * 1000000) / 10000 : 0,
        is_critical: !!(bomRes.data || []).find(line => line.raw_material_id === i.raw_material_id)?.is_critical,
      }));
      const sortedLoaded = sortBulkFirstThenMacro(loadedIngredients);
      setIngs(sortedLoaded.length > 0 ? sortedLoaded : [emptyIng()]);
    } catch {
      setIngs([emptyIng()]);
    }
    setLegacyBomNotice(null);
  }

  function sortBulkFirstThenMacro(rows: IngRow[]): IngRow[] {
    const byId = new Map(materials.map(m => [m.id, m]));
    return [...rows].sort((a, b) => {
      if (!a.raw_material_id && !b.raw_material_id) return 0;
      if (!a.raw_material_id) return 1;
      if (!b.raw_material_id) return -1;
      const aMacro = isMacroOrPremixForSort(byId.get(a.raw_material_id)) ? 1 : 0;
      const bMacro = isMacroOrPremixForSort(byId.get(b.raw_material_id)) ? 1 : 0;
      if (aMacro !== bMacro) return aMacro - bMacro;
      return (Number(b.quantity) || 0) - (Number(a.quantity) || 0);
    });
  }

  function moveIngredientRow(fromIdx: number, toIdx: number) {
    if (toIdx < 0 || toIdx >= ings.length || fromIdx === toIdx) return;
    const next = [...ings];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setIngs(next);
  }

  function handleSourceFormulaChange(sourceId: string) {
    // An empty source always means a genuinely independent, blank formula.
    // Keeping this as an explicit state transition prevents stale metadata or
    // ingredients from a previously selected source leaking into a new draft.
    if (!sourceId) {
      setSourceFormulaId('');
      setSourceFormulaSearch('');
    }
    void prefillFromFormulation(sourceId);
  }

  async function openEdit(f: Formulation) {
    setEditId(f.id);
    setCopiedBatchSize(null);
    setNoticeSearch('');
    setNoticeLookupResults(null);
    setLoadedNoticeBanner(null);
    setEditorError(null);
    const variants = (f as any).unit_size_variants;
    console.log('Loading formulation variants:', variants);
    setForm({
      name: f.name,
      code: f.code,
      sage_code: (f as any).sage_code || '',
      version: f.version,
      category: f.category,
      description: f.description,
      batch_size: f.batch_size.toString(),
      batch_unit: 'kg',
      unit_size_variants: Array.isArray(variants) ? variants : [],
      target_protein: f.target_protein.toString(),
      target_fat: f.target_fat.toString(),
      target_fiber: f.target_fiber.toString(),
      target_moisture: f.target_moisture.toString(),
      estimated_cost_per_unit: f.estimated_cost_per_unit,
      status: f.status,
    });
    setCountedBomLines([]);
    const [specRes, bomRes] = await Promise.all([
      supabase.from('formula_specs').select('id, reference_batch_size').eq('formulation_id', f.id).maybeSingle(),
      supabase.from('formulation_ingredients').select('*, raw_materials(name, category, unit)').eq('formulation_id', f.id).order('sort_order'),
    ]);
    let formulaLines: any[] = [];
    if (!specRes.error && specRes.data?.id) {
      const { data: specLines } = await supabase
        .from('formula_spec_lines')
        .select('raw_material_id, quantity, unit, raw_materials(name, category, unit)')
        .eq('formula_spec_id', specRes.data.id)
        .order('sort_order');
      formulaLines = specLines || [];
    }
    const sourceLines = formulaLines.length > 0 ? formulaLines : (bomRes.data || []);
    const referenceBatch = Number(specRes.data?.reference_batch_size) || Number(f.batch_size) || STANDARD_FORMULA_BATCH_KG;
    let normalizedLines: any[];
    try {
      if (bomRes.error) throw bomRes.error;
      normalizedLines = normalizeFormulaBom(sourceLines, materials, referenceBatch).mass;
      const counted = (bomRes.data || []).length
        ? normalizeFormulaBom(bomRes.data || [], materials, referenceBatch).counted
        : [];
      setCountedBomLines(counted.map(line => ({ ...line, percentage: 0, is_critical: !!line.is_critical })));
    } catch (error: any) {
      alert(`Could not prepare formula: ${error.message || error}`);
      return;
    }

    // Preserve the stored reference batch after mass-unit conversion.
    setForm(current => ({
      ...current,
      batch_size: String(referenceBatch),
      unit_size_variants: (current.unit_size_variants?.length
        ? current.unit_size_variants
        : [{ size: '', batch_size: referenceBatch }]).map((variant, index) => index === 0
          ? { ...variant, batch_size: referenceBatch }
          : variant),
    }));
    setLegacyBomNotice(null);
    const loadedIngredients = normalizedLines.map(i => ({
      raw_material_id: i.raw_material_id,
      quantity: Number(i.quantity) || 0,
      unit: 'kg',
      percentage: referenceBatch > 0 ? Math.round(((Number(i.quantity) || 0) / referenceBatch) * 1000000) / 10000 : 0,
      is_critical: !!(bomRes.data || []).find(line => line.raw_material_id === i.raw_material_id)?.is_critical,
    }));
    setIngs(loadedIngredients);
    setFormulaStage('formula');
    setDetailOpen(false);
    setEditOpen(true);
  }

  function createVersion(source: Formulation) {
    // Do not insert a database version just because the user opened the
    // version workflow. The draft is created only after a changed formula is
    // actually saved, so cancelling leaves history untouched.
    setDetailOpen(false);
    setBomEditMode(false);
    setEditId(null);
    setSourceFormulaSearch(`${source.name} (${source.code}) · v${source.version} · ${(formulationIngredientCounts[source.id] || 0)} BOM items · ${source.status}`);
    void prefillFromFormulation(source.id).then(() => {
      setFormulaStage('formula');
      setEditOpen(true);
    });
  }

  const findDuplicateMaterialNames = (rows: Array<{ raw_material_id: string }>): string[] => {
    const seen = new Set<string>();
    const dupes = new Set<string>();
    for (const row of rows) {
      const id = String(row.raw_material_id || '').trim();
      if (!id) continue;
      if (seen.has(id)) {
        const mat = materials.find((m) => m.id === id);
        dupes.add(mat ? `${mat.name}${mat.code ? ` (${mat.code})` : ''}` : id);
      } else {
        seen.add(id);
      }
    }
    return Array.from(dupes);
  };

  async function handleSave() {
    setEditorError(null);
    const notifyEditorError = (msg: string) => {
      setEditorError(msg);
      toast.error(msg);
    };

    const duplicateNames = findDuplicateMaterialNames(ings);
    if (duplicateNames.length > 0) {
      notifyEditorError(`Duplicate raw material not allowed: ${duplicateNames.join(', ')}. Combine or remove the duplicate row before saving.`);
      return;
    }

    if (ings.some(i => i.raw_material_id && i.unit !== 'kg')) {
      notifyEditorError('Formula mass ingredients must be entered in kg. Reopen the formula to convert imported units.');
      return;
    }
    if (!form.name.trim() || !form.code.trim()) {
      notifyEditorError('Formula Name and BOM Code are required.');
      return;
    }

    // Keep the reference batch in kg and mirror it into the first legacy variant.
    const firstVariantBatch = form.unit_size_variants?.[0]?.batch_size || 0;
    const resolvedBatchSize = Number(form.batch_size) || firstVariantBatch;
    if (!Number.isFinite(resolvedBatchSize) || resolvedBatchSize <= 0) {
      notifyEditorError('Enter a valid batch size greater than zero kg.');
      return;
    }

    if (ings.every(i => !i.raw_material_id)) {
      notifyEditorError('Add at least one ingredient before saving.');
      return;
    }

    const entered = ings.filter(i => i.raw_material_id && Number.isFinite(i.quantity) && i.quantity > 0);
    if (!entered.length) {
      notifyEditorError('Add at least one ingredient with a positive quantity before saving.');
      return;
    }
    const ingredientTotal = entered.reduce((sum, ingredient) => sum + (Number(ingredient.quantity) || 0), 0);
    if (entered.some(i => !Number.isFinite(i.percentage) || i.percentage < 0 || i.percentage > 100)) {
      notifyEditorError('Each ingredient needs a valid percentage between 0 and 100.');
      return;
    }
    if (Math.abs(entered.reduce((sum, i) => sum + i.percentage, 0) - 100) > 0.01) {
      notifyEditorError('Ingredient percentages must total 100% before saving the formula and BOM.');
      return;
    }
    if (Math.abs(ingredientTotal - resolvedBatchSize) > 0.01) {
      notifyEditorError(`Formula mass balance must equal the batch size. Ingredients total ${ingredientTotal.toFixed(2)} kg; batch size is ${resolvedBatchSize.toFixed(2)} kg.`);
      return;
    }

    setSaving(true);
    try {
      // Filter out empty unit_size_variants and validate
      const validVariants = form.unit_size_variants
        .map((variant, index) => index === 0 ? { ...variant, batch_size: resolvedBatchSize } : variant)
        .filter(v => v.size && v.batch_size > 0);

      const normalizedCode = form.code.trim().toUpperCase();
      // If this BOM Code already exists (e.g. BGP25), automatically link to its latest revision
      // so save_formula_revision cleanly creates the next version instead of rejecting with an error.
      let matchingExistingByCode = formulations
        .filter(f => String(f.code || '').trim().toUpperCase() === normalizedCode)
        .sort((a, b) => (Number(b.version) || 0) - (Number(a.version) || 0))[0] || null;

      if (!editId && !matchingExistingByCode) {
        const { data: dbMatch } = await supabase
          .from('formulations')
          .select('id, code, version')
          .ilike('code', form.code.trim())
          .order('version', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (dbMatch?.id) {
          matchingExistingByCode = dbMatch as any;
        }
      }

      const resolvedSourceId = editId || matchingExistingByCode?.id || null;

      const cleanBaseForSave = stripBagSizeFromFormulaName(form.name) || form.name.trim();
      const selectedPackLabel = String(form.unit_size_variants?.[0]?.size || '').trim();
      const resolvedDescription = form.description.trim()
        || (selectedPackLabel ? `${cleanBaseForSave} ${selectedPackLabel}`.trim() : cleanBaseForSave);

      const payload = {
        ...form,
        name: cleanBaseForSave,
        description: resolvedDescription,
        code: form.code.trim(),
        sage_code: (form.sage_code || '').trim(),
        version: resolvedSourceId ? (Number(matchingExistingByCode?.version || form.version) || 1) : 1,
        batch_unit: 'kg',
        unit_size_variants: validVariants.length > 0 ? validVariants : null,
        batch_size: resolvedBatchSize,
        target_protein: Number(form.target_protein) || 0,
        target_fat: Number(form.target_fat) || 0,
        target_fiber: Number(form.target_fiber) || 0,
        target_moisture: Number(form.target_moisture) || 0,
        updated_at: new Date().toISOString(),
      };
      
      console.log('Saving formulation with variants:', payload.unit_size_variants);

      const rows = [...entered, ...countedBomLines]
        .filter(i => i.raw_material_id)
        .map((i, idx) => ({
          raw_material_id: i.raw_material_id,
          quantity: i.quantity,
          unit: i.unit,
          percentage: countedBomLines.some(line => line.raw_material_id === i.raw_material_id) ? 0 : Math.round((i.quantity / resolvedBatchSize) * 100000000) / 1000000,
          is_critical: i.is_critical,
          notes: '',
          sort_order: idx,
        }));
      const { data: saved, error } = await supabase.rpc('save_formula_revision', {
        p_source_id: resolvedSourceId,
        p_formula: payload,
        p_bom: rows,
      });
      if (error) throw error;
      const savedFormula = (Array.isArray(saved) ? saved[0] : saved) as Formulation;
      if (!savedFormula?.id) throw new Error('Formula revision was not returned after save.');

      if (activeSavedFormulaId) {
        try {
          await supabase
            .from('saved_master_formulas')
            .update({ stage: 'bom_created', updated_at: new Date().toISOString() })
            .eq('id', activeSavedFormulaId);
        } catch {
          // Local fallback update below
        }
        setSavedMasterFormulas((prev) => {
          const next = prev.map((sf) =>
            sf.id === activeSavedFormulaId ? { ...sf, stage: 'bom_created' as const, updated_at: new Date().toISOString() } : sf
          );
          try { localStorage.setItem(LOCAL_SAVED_FORMULAS_KEY, JSON.stringify(next)); } catch {}
          return next;
        });
        setActiveSavedFormulaId(null);
      }

      const successMsg = savedFormula.id === editId
        ? `BOM ${form.code} is unchanged; v${savedFormula.version} preserved.`
        : `Production BOM ${form.code} v${savedFormula.version} saved as draft.`;
      setEditOpen(false);
      setEditorError(null);
      setToastMessage(successMsg);
      toast.success(successMsg);
      fetchFormulations();
    } catch (error: any) {
      console.error('Error saving formulation:', error);
      // Modern toast + inline modal banner (no native browser alert)
      if (error?.code === '23505' && /formulations_code_key/.test(error?.message || '')) {
        notifyEditorError(`A BOM with code "${form.code}" already exists. Use a different BOM Code or edit the existing one.`);
      } else if (error?.code === '23505') {
        notifyEditorError(`Duplicate value: ${error.details || error.message}`);
      } else if (error?.code === 'PGRST202') {
        notifyEditorError('Apply the formula revision migration (20261012120000_atomic_formula_versions.sql) in Supabase, then refresh.');
      } else if (error?.code === 'PGRST204' && /unit_size_variants/.test(error?.message || '')) {
        notifyEditorError('Supabase needs the formula metadata migration (20261009090000_add_formulation_unit_size_variants.sql).');
      } else {
        notifyEditorError(error?.message || String(error) || 'Failed to save Production BOM.');
      }
    } finally {
      setSaving(false);
    }
  }

  async function persistMasterFormulaToVault(
    cleanBaseName: string,
    batchKg: number,
    preparedIngs: IngRow[],
  ): Promise<SavedMasterFormula | null> {
    const nowIso = new Date().toISOString();
    const recordPayload = {
      name: cleanBaseName,
      category: form.category || getFormulationCategory(cleanBaseName, form.category),
      description: cleanBaseName,
      reference_batch_size: batchKg,
      target_protein: Number(form.target_protein) || 0,
      target_fat: Number(form.target_fat) || 0,
      target_fiber: Number(form.target_fiber) || 0,
      target_moisture: Number(form.target_moisture) || 0,
      ingredients: preparedIngs,
      stage: 'recipe_only' as const,
      updated_at: nowIso,
    };

    const existingVaultMatch = activeSavedFormulaId
      ? savedMasterFormulas.find((sf) => sf.id === activeSavedFormulaId)
      : savedMasterFormulas.find(
          (sf) => (stripBagSizeFromFormulaName(sf.name) || sf.name).toLowerCase() === cleanBaseName.toLowerCase(),
        );
    const targetVaultId = activeSavedFormulaId || existingVaultMatch?.id || null;

    setSavingRecipeOnly(true);
    try {
      let savedRow: SavedMasterFormula | null = null;
      if (targetVaultId) {
        const { data, error } = await supabase
          .from('saved_master_formulas')
          .update(recordPayload)
          .eq('id', targetVaultId)
          .select('*')
          .single();
        if (error) throw error;
        savedRow = data as SavedMasterFormula;
      } else {
        const { data: userData } = await supabase.auth.getUser();
        const { data, error } = await supabase
          .from('saved_master_formulas')
          .insert({ ...recordPayload, created_by: userData?.user?.id || null })
          .select('*')
          .single();
        if (error) throw error;
        savedRow = data as SavedMasterFormula;
      }
      if (savedRow) {
        setActiveSavedFormulaId(savedRow.id);
        await fetchSavedMasterFormulas();
      }
      return savedRow;
    } catch {
      // Fallback to localStorage if saved_master_formulas migration hasn't been applied in Supabase yet
      const fallbackRow: SavedMasterFormula = {
        id: targetVaultId || (crypto.randomUUID ? crypto.randomUUID() : `sf-${Date.now()}`),
        ...recordPayload,
        created_at: existingVaultMatch?.created_at || nowIso,
      };
      setActiveSavedFormulaId(fallbackRow.id);
      setSavedMasterFormulas((prev) => {
        const next = targetVaultId
          ? prev.map((r) => (r.id === targetVaultId ? fallbackRow : r))
          : [fallbackRow, ...prev];
        try { localStorage.setItem(LOCAL_SAVED_FORMULAS_KEY, JSON.stringify(next)); } catch {}
        return next;
      });
      return fallbackRow;
    } finally {
      setSavingRecipeOnly(false);
    }
  }

  function openSavedMasterFormula(sf: SavedMasterFormula, targetStage: FormulaStage) {
    setEditId(null);
    setActiveSavedFormulaId(sf.id);
    setSourceFormulaId('');
    setSourceFormulaSearch('');
    setCopiedBatchSize(sf.reference_batch_size);
    setCountedBomLines([]);
    setLegacyBomNotice(null);
    setNoticeSearch('');
    setNoticeLookupResults(null);
    setLoadedNoticeBanner(null);
    setEditorError(null);
    setForm({
      name: sf.name,
      code: '',
      sage_code: '',
      version: 1,
      category: sf.category || getFormulationCategory(sf.name),
      description: '',
      batch_size: String(sf.reference_batch_size || STANDARD_FORMULA_BATCH_KG),
      batch_unit: 'kg',
      unit_size_variants: [{ size: '', batch_size: sf.reference_batch_size || STANDARD_FORMULA_BATCH_KG }],
      target_protein: String(sf.target_protein || 0),
      target_fat: String(sf.target_fat || 0),
      target_fiber: String(sf.target_fiber || 0),
      target_moisture: String(sf.target_moisture || 0),
      estimated_cost_per_unit: 0,
      status: 'draft',
    });
    setIngs(sf.ingredients.length > 0 ? sf.ingredients : [emptyIng()]);
    setFormulaStage(targetStage);
    setEditOpen(true);
  }

  async function deleteSavedMasterFormula(sf: SavedMasterFormula) {
    if (!window.confirm(`Delete saved formula "${sf.name}"?`)) return;
    try {
      await supabase.from('saved_master_formulas').delete().eq('id', sf.id);
    } catch {
      // local fallback handled below
    }
    setSavedMasterFormulas((prev) => {
      const next = prev.filter((r) => r.id !== sf.id);
      try { localStorage.setItem(LOCAL_SAVED_FORMULAS_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
    toast.success(`Removed saved formula "${sf.name}"`);
  }

  async function handleDelete(id: string) {
    if (!confirm('Delete this formulation and all its ingredients?')) return;
    await supabase.from('formulation_ingredients').delete().eq('formulation_id', id);
    await supabase.from('formulations').delete().eq('id', id);
    setDetailOpen(false);
    fetchFormulations();
  }

  async function saveBomEdits() {
    if (!selected) return;
    setSaving(true);
    try {
      const referenceBatch = Number(selected.batch_size);
      if (!(referenceBatch > 0) || selected.batch_unit !== 'kg') {
        throw new Error('This formula needs a positive batch size in kg before its BOM can be edited.');
      }
      const duplicateEditNames = findDuplicateMaterialNames(bomEditIngs);
      if (duplicateEditNames.length > 0) {
        toast.error(`Duplicate raw material not allowed: ${duplicateEditNames.join(', ')}. Combine or remove the duplicate row.`);
        return;
      }
      // Filter valid ingredients and auto-normalize percentages to exact 100%
      const normalized = normalizeFormulaBom(bomEditIngs.filter(i => i.raw_material_id), materials);
      const validIngs = [...normalized.mass, ...normalized.counted.map(line => ({ ...line, percentage: 0 }))];
      const totalWeight = normalized.totalKg;
      if (validIngs.some(line => !(line.quantity > 0)) || !(totalWeight > 0)) {
        throw new Error('Enter positive quantities for every BOM line and at least one mass ingredient.');
      }

      if (validIngs.length > 0 && totalWeight > 0) {
        let sumPct = 0;
        normalized.mass.forEach(i => {
          const rawPct = (Number(i.quantity) / totalWeight) * 100;
          i.percentage = Math.round(rawPct * 1000) / 1000;
          sumPct += i.percentage;
        });

        // Adjust rounding on largest ingredient to ensure exact 100% total
        const diff = Math.round((100 - sumPct) * 1000) / 1000;
        if (Math.abs(diff) > 0 && normalized.mass.length > 0) {
          let maxIdx = 0;
          let maxQty = -1;
          normalized.mass.forEach((ing, idx) => {
            if (Number(ing.quantity) > maxQty) {
              maxQty = Number(ing.quantity);
              maxIdx = idx;
            }
          });
          normalized.mass[maxIdx].percentage = Math.round((normalized.mass[maxIdx].percentage + diff) * 1000) / 1000;
        }
      }

      if (Math.abs(totalWeight - referenceBatch) > 0.01) {
        throw new Error(`BOM ingredient mass must total ${referenceBatch.toLocaleString()} kg, excluding packaging.`);
      }
      const rows = validIngs.map((i, idx) => ({
        raw_material_id: i.raw_material_id,
        quantity: i.quantity,
        unit: i.unit,
        percentage: i.percentage,
        is_critical: !!i.is_critical,
        notes: i.notes || '',
        sort_order: idx,
      }));
      const { data: saved, error } = await supabase.rpc('save_formula_revision', {
        p_source_id: selected.id,
        p_formula: {
          name: selected.name, code: selected.code, sage_code: (selected as any).sage_code || '',
          category: selected.category, description: selected.description,
          batch_size: referenceBatch, batch_unit: 'kg', unit_size_variants: (selected as any).unit_size_variants || null,
          target_protein: selected.target_protein, target_fat: selected.target_fat,
          target_fiber: selected.target_fiber, target_moisture: selected.target_moisture,
          estimated_cost_per_unit: selected.estimated_cost_per_unit,
        },
        p_bom: rows,
      });
      if (error) throw error;
      const revision = (Array.isArray(saved) ? saved[0] : saved) as Formulation;
      if (!revision?.id) throw new Error('Formula revision was not returned after save.');
      setBomEditMode(false);
      await openDetail(revision);
      setToastMessage(revision.id === selected.id ? `BOM unchanged; v${revision.version} preserved.` : `BOM saved as draft v${revision.version}. Click Activate to enable for today's production.`);
      setTimeout(() => setToastMessage(null), 4000);
      fetchFormulations();
    } catch (error: any) {
      console.error('Error saving BOM:', error);
      alert(`Failed to save BOM: ${error.message || error}`);
    } finally {
      setSaving(false);
    }
  }

  const recalculatePercentages = (updatedIngs: IngRow[], batchSize = Number(form.batch_size) || 0) => {
    if (batchSize <= 0) return updatedIngs;
    return updatedIngs.map(i => ({
      ...i,
      percentage: i.raw_material_id ? Math.round((Number(i.quantity) / batchSize) * 100000000) / 1000000 : 0,
    }));
  };

  const recalculateFromFormula = (updatedIngs: IngRow[], batchSize: number) => {
    const formulaTotal = updatedIngs
      .filter(i => i.raw_material_id)
      .reduce((sum, i) => sum + (Number(i.quantity) || 0), 0);
    if (formulaTotal <= 0 || batchSize <= 0) return updatedIngs;

    // Put any tiny rounding remainder on the largest bulk ingredient so micro-premixes stay accurate & > 0
    let largestIndex = -1;
    let largestQty = -1;
    updatedIngs.forEach((item, index) => {
      if (item.raw_material_id && (Number(item.quantity) || 0) > largestQty) {
        largestQty = Number(item.quantity) || 0;
        largestIndex = index;
      }
    });

    const prelim = updatedIngs.map((item, index) => {
      if (!item.raw_material_id) return { ...item, quantity: 0, percentage: 0 };
      const rawQty = ((Number(item.quantity) || 0) / formulaTotal) * batchSize;
      const rounded = Math.round(rawQty * 10000) / 10000;
      const quantity = (Number(item.quantity) || 0) > 0 && index !== largestIndex ? Math.max(0.0001, rounded) : rounded;
      return { ...item, quantity };
    });

    const otherSum = prelim.reduce(
      (sum, item, idx) => (item.raw_material_id && idx !== largestIndex ? sum + item.quantity : sum),
      0
    );

    return prelim.map((item, index) => {
      if (!item.raw_material_id) return { ...item, quantity: 0, percentage: 0 };
      const quantity = index === largestIndex
        ? Math.round((batchSize - otherSum) * 10000) / 10000
        : item.quantity;
      return {
        ...item,
        quantity,
        percentage: Math.round((quantity / batchSize) * 1000000) / 10000,
      };
    });
  };

  const totalPct = ings.reduce((s, i) => s + (Number(i.percentage) || 0), 0);
  const formulaMaterials = materials.filter(material => formulaMassFactor(material.unit) !== null
    && !isCountedBomLine({ raw_material_id: material.id, quantity: 0, unit: material.unit }, material));
  const toggleBomEdit = () => {
    if (bomEditMode) { setBomEditMode(false); return; }
    try {
      const normalized = normalizeFormulaBom(detailIngs, materials);
      setBomEditIngs([...normalized.mass, ...normalized.counted.map(line => ({ ...line, percentage: 0 }))]);
      setBomEditMode(true);
    } catch (error: any) {
      alert(`Could not prepare BOM: ${error.message || error}`);
    }
  };
  const formulaIngredientTotal = ings.filter((ingredient) => ingredient.raw_material_id).reduce((sum, ingredient) => sum + (Number(ingredient.quantity) || 0), 0);
  const formulaBatchSize = Number(form.batch_size) || Number(form.unit_size_variants?.[0]?.batch_size) || 0;
  const formulaBalanceDifference = formulaIngredientTotal - formulaBatchSize;

  const parsePackSizeKg = (packSize: string): number | null => {
    const trimmed = String(packSize || '').trim();
    if (!trimmed) return null;
    if (/^bulk$/i.test(trimmed)) return STANDARD_FORMULA_BATCH_KG;
    const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*(?:kg)?$/i);
    if (!match) return null;
    const parsed = Number(match[1]);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  };

  const updateReferenceBatch = (value: string) => {
    const previousBatch = Number(form.batch_size) || Number(form.unit_size_variants?.[0]?.batch_size) || formulaIngredientTotal;
    const nextBatch = Number(value);
    const variants = form.unit_size_variants.length
      ? [...form.unit_size_variants]
      : [{ size: '', batch_size: nextBatch || 0 }];
    variants[0] = { ...variants[0], batch_size: nextBatch || 0 };
    setForm({ ...form, batch_size: value, unit_size_variants: variants });
    if (Number.isFinite(nextBatch) && nextBatch > 0 && previousBatch > 0) {
      setIngs(recalculateFromFormula(ings, nextBatch));
      const scale = nextBatch / previousBatch;
      setCountedBomLines(lines => lines.map(line => ({ ...line, quantity: line.quantity * scale })));
    }
  };

  const applyPackSizeSelection = (size: string) => {
    const previousBatch = Number(form.batch_size) || Number(form.unit_size_variants?.[0]?.batch_size) || formulaIngredientTotal;
    const packKg = parsePackSizeKg(size);
    const nextBatch = packKg ?? (previousBatch || STANDARD_FORMULA_BATCH_KG);
    const variants = form.unit_size_variants.length
      ? [...form.unit_size_variants]
      : [{ size, batch_size: nextBatch }];
    variants[0] = { size, batch_size: nextBatch };
    const suggested = suggestBomCodesForPackSize(form.name, size);
    const cleanBase = (stripBagSizeFromFormulaName(form.name) || form.name).trim();
    const trimmedSize = String(size || '').trim();
    const autoDescription = cleanBase && trimmedSize ? `${cleanBase} ${trimmedSize}` : cleanBase;
    setForm({
      ...form,
      unit_size_variants: variants,
      code: suggested.code || form.code,
      sage_code: suggested.sage_code || form.sage_code,
      batch_size: packKg ? String(packKg) : form.batch_size,
      description: autoDescription,
    });
    if (packKg && packKg > 0 && previousBatch > 0 && Math.abs(packKg - previousBatch) > 0.0001) {
      setIngs(recalculateFromFormula(ings, packKg));
      const scale = packKg / previousBatch;
      setCountedBomLines(lines => lines.map(line => ({ ...line, quantity: line.quantity * scale })));
    }
  };

  const suggestBomCodesForPackSize = (formulaName: string, packSize: string): { code: string; sage_code: string } => {
    const cleanBase = (stripBagSizeFromFormulaName(formulaName) || formulaName).trim();
    const normBase = cleanBase.toLowerCase();
    const digitsMatch = String(packSize || '').match(/(\d+)/);
    const numVal = digitsMatch ? parseInt(digitsMatch[1], 10) : null;
    const isBulk = /^bulk$/i.test(String(packSize || '').trim());

    // Compute smart acronym from formula name first (e.g., "Broiler Grower Pellets" -> "BGP", "Broiler Grower Crumbs" -> "BGC")
    const acronymPrefix = (() => {
      const words = cleanBase
        .replace(/[^a-zA-Z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(Boolean);
      if (words.length >= 3) {
        return (words[0][0] + words[1][0] + words[2][0]).toUpperCase();
      }
      if (words.length === 2) {
        const w1 = words[0].toUpperCase();
        const w2 = words[1].toUpperCase();
        const secondChar = (w1.slice(1).match(/[BCDFGHJKLMNPQRSTVWXYZ]/) || [w1[1] || ''])[0];
        return `${w1[0]}${secondChar}${w2[0]}`.toUpperCase();
      }
      if (words.length === 1) {
        return words[0].slice(0, 3).toUpperCase();
      }
      return '';
    })();

    const extractCodePrefix = (f: Formulation): string => {
      const rawCode = String((f as any).sage_code || f.code || '').trim().toUpperCase();
      const m = rawCode.match(/^([A-Z]{2,8})(?:\d+|BLK)?$/);
      return m ? m[1] : '';
    };

    // Guard against misnamed legacy rows mixing feed form letters (Pellets vs Crumbs vs Mash)
    const isFormLetterConflict = (codePrefix: string): boolean => {
      if (!codePrefix) return false;
      const lastChar = codePrefix[codePrefix.length - 1];
      if (/\bpellets?\b/i.test(cleanBase) && !/\bcrumbs?\b/i.test(cleanBase) && lastChar === 'C') return true;
      if (/\bcrumbs?\b/i.test(cleanBase) && !/\bpellets?\b/i.test(cleanBase) && lastChar === 'P') return true;
      if (/\bmash\b/i.test(cleanBase) && !/\bpellets?\b|\bcrumbs?\b/i.test(cleanBase) && (lastChar === 'P' || lastChar === 'C')) return true;
      return false;
    };

    // 1. Check all existing formulations with the same Master Formula name, preferring acronym-consistent & active rows
    const siblings = formulations
      .filter((f) => {
        if ((stripBagSizeFromFormulaName(f.name) || f.name).trim().toLowerCase() !== normBase) return false;
        return !isFormLetterConflict(extractCodePrefix(f));
      })
      .sort((a, b) => {
        const aAcronym = acronymPrefix && extractCodePrefix(a) === acronymPrefix ? 1 : 0;
        const bAcronym = acronymPrefix && extractCodePrefix(b) === acronymPrefix ? 1 : 0;
        if (bAcronym !== aAcronym) return bAcronym - aAcronym;
        const aActive = a.status === 'active' ? 1 : 0;
        const bActive = b.status === 'active' ? 1 : 0;
        if (bActive !== aActive) return bActive - aActive;
        return (Number(b.version) || 0) - (Number(a.version) || 0);
      });

    // 1a. Exact pack-size match in existing BOMs (e.g., Broiler Grower Pellets + 50kg -> existing BGP50)
    if (numVal !== null) {
      const exactSibling = siblings.find((f) => {
        const codeDigits = String(f.code || '').match(/(\d+)$/);
        const sageDigits = String((f as any).sage_code || '').match(/(\d+)$/);
        const varMatch = Array.isArray((f as any).unit_size_variants) &&
          (f as any).unit_size_variants.some((v: any) => String(v?.size || '').toLowerCase() === packSize.toLowerCase());
        return (
          varMatch ||
          (codeDigits && parseInt(codeDigits[1], 10) === numVal) ||
          (sageDigits && parseInt(sageDigits[1], 10) === numVal)
        );
      });
      if (exactSibling) {
        const resolvedCode = String(exactSibling.code || '').trim().toUpperCase();
        const resolvedSage = String((exactSibling as any).sage_code || exactSibling.code || '').trim().toUpperCase();
        if (resolvedCode) return { code: resolvedCode, sage_code: resolvedSage || resolvedCode };
      }
    }

    // 1b. Derive letter prefix from any sibling variant (e.g., RBP10 / RBP05 -> prefix "RBP")
    let prefix = '';
    let usesTwoDigitSingle = false;
    for (const s of siblings) {
      const rawCode = String((s as any).sage_code || s.code || '').trim().toUpperCase();
      const m = rawCode.match(/^([A-Z]{2,8})(\d+)$/);
      if (m) {
        prefix = m[1];
        if (m[2].length === 2 && m[2].startsWith('0')) usesTwoDigitSingle = true;
        break;
      }
    }

    // 2. Fallback: smart acronym from formula name
    if (!prefix) {
      prefix = acronymPrefix;
    }

    const suffix = isBulk
      ? 'BLK'
      : numVal !== null
        ? numVal < 10 && (usesTwoDigitSingle || prefix.length === 3)
          ? String(numVal).padStart(2, '0')
          : String(numVal)
        : '';

    const suggested = `${prefix}${suffix}`.toUpperCase();
    return { code: suggested, sage_code: suggested };
  };

  const continueToBom = async () => {
    setEditorError(null);
    const notifyPhase1Error = (msg: string) => {
      setEditorError(msg);
      toast.error(msg);
    };

    const cleanBaseName = stripBagSizeFromFormulaName(form.name) || form.name.trim();
    if (!cleanBaseName) {
      notifyPhase1Error('Formula Name is required.');
      return;
    }
    if (!formulaBatchSize || formulaBatchSize <= 0) {
      notifyPhase1Error('Enter a batch size before continuing to BOM.');
      return;
    }
    const entered = ings.filter(i => i.raw_material_id);
    const duplicatePhase1Names = findDuplicateMaterialNames(entered);
    if (duplicatePhase1Names.length > 0) {
      notifyPhase1Error(`Duplicate raw material not allowed: ${duplicatePhase1Names.join(', ')}. Remove or combine the duplicate row before continuing.`);
      return;
    }
    const positiveEntered = entered.filter(i => Number.isFinite(i.quantity) && i.quantity > 0);
    const zeroRemovedCount = entered.length - positiveEntered.length;

    if (!positiveEntered.length) {
      notifyPhase1Error('Add at least one ingredient with a positive quantity before continuing to BOM.');
      return;
    }

    if (zeroRemovedCount > 0) {
      toast.success(`Removed ${zeroRemovedCount} zero-quantity ingredient${zeroRemovedCount === 1 ? '' : 's'}.`);
    }

    const positiveTotal = positiveEntered.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0);
    let preparedIngs: IngRow[];
    if (Math.abs(positiveTotal - formulaBatchSize) > 0.01) {
      if (!legacyBomNotice) {
        notifyPhase1Error(`The formula total must equal the batch size before continuing. Current total: ${positiveTotal.toFixed(2)} kg; batch size: ${formulaBatchSize.toFixed(2)} kg.`);
        return;
      }
      preparedIngs = recalculateFromFormula(positiveEntered, formulaBatchSize);
    } else {
      preparedIngs = recalculatePercentages(positiveEntered, formulaBatchSize);
    }
    setIngs(preparedIngs);
    if (cleanBaseName !== form.name) {
      setForm((prev) => ({ ...prev, name: cleanBaseName }));
    }

    // For a new formula (!editId), ALWAYS save the Phase 1 Master Formula first so it is
    // immediately persisted & searchable in Saved Formulas even if the user closes Phase 2 (BOM).
    if (!editId) {
      const existingPack = String(form.unit_size_variants?.[0]?.size || '').trim();
      setForm((prev) => ({
        ...prev,
        name: cleanBaseName,
        description: existingPack ? `${cleanBaseName} ${existingPack}` : '',
      }));
      setFormulaSaveFeedback('saving');
      await persistMasterFormulaToVault(cleanBaseName, formulaBatchSize, preparedIngs);
      setFormulaSaveFeedback('saved');
      toast.success(`Formula "${cleanBaseName}" saved — now configure Pack Size & BOM.`);
      await new Promise((resolve) => window.setTimeout(resolve, 450));
      setFormulaSaveFeedback('idle');
      setFormulaStage('bom');
      return;
    }

    // Existing formula revision with a code: persist Stage 1 immediately, then open Phase 2 (BOM).
    setSaving(true);
    setFormulaSaveFeedback('saving');
    try {
      const validVariants = form.unit_size_variants
        .map((variant, index) => index === 0 ? { ...variant, batch_size: formulaBatchSize } : variant)
        .filter(v => v.size && v.batch_size > 0);

      const sourceFormula = !editId && sourceFormulaId
        ? formulations.find(f => f.id === sourceFormulaId)
        : null;
      const isNewProductFromTemplate = Boolean(
        !editId && sourceFormula && form.code.trim().toUpperCase() !== String(sourceFormula.code || '').trim().toUpperCase()
      );
      const resolvedSourceId = editId || (isNewProductFromTemplate ? null : (sourceFormulaId || null));

      const payload = {
        ...form,
        name: cleanBaseName,
        version: isNewProductFromTemplate ? 1 : form.version,
        batch_unit: 'kg',
        unit_size_variants: validVariants.length > 0 ? validVariants : null,
        batch_size: formulaBatchSize,
        target_protein: Number(form.target_protein) || 0,
        target_fat: Number(form.target_fat) || 0,
        target_fiber: Number(form.target_fiber) || 0,
        target_moisture: Number(form.target_moisture) || 0,
        updated_at: new Date().toISOString(),
      };

      const rows = [...preparedIngs, ...countedBomLines]
        .filter(i => i.raw_material_id)
        .map((i, idx) => ({
          raw_material_id: i.raw_material_id,
          quantity: i.quantity,
          unit: i.unit,
          percentage: countedBomLines.some(line => line.raw_material_id === i.raw_material_id)
            ? 0
            : Math.round((i.quantity / formulaBatchSize) * 100000000) / 1000000,
          is_critical: i.is_critical,
          notes: '',
          sort_order: idx,
        }));

      const { data: saved, error } = await supabase.rpc('save_formula_revision', {
        p_source_id: resolvedSourceId,
        p_formula: payload,
        p_bom: rows,
      });
      if (error) throw error;
      const savedFormula = (Array.isArray(saved) ? saved[0] : saved) as Formulation;
      if (!savedFormula?.id) throw new Error('Formula revision was not returned after save.');

      setEditId(savedFormula.id);
      setForm((prev) => ({ ...prev, version: savedFormula.version }));
      setLegacyBomNotice(null);
      void fetchFormulations();

      setFormulaSaveFeedback('saved');
      await new Promise((resolve) => window.setTimeout(resolve, 900));
      setFormulaSaveFeedback('idle');
      setFormulaStage('bom');
    } catch (error: any) {
      setFormulaSaveFeedback('idle');
      console.error('Error saving formula on formula stage:', error);
      notifyEditorError(error?.message || String(error) || 'Failed to save formula.');
    } finally {
      setSaving(false);
    }
  };


  const totalFormulas = formulations.length;
  const activeCount = formulations.filter(f => f.status === 'active').length;
  const draftCount = formulations.filter(f => f.status === 'draft').length;
  const archivedCount = formulations.filter(f => f.status === 'archived').length;
  const financeReviewQueue = formulations.filter((formula) => {
    const readiness = formulaReadiness[formula.id];
    return !readiness?.isBalanced || formula.status !== 'active';
  });

  const importedFormulas = formulations.filter((f) => (f.description || '').toLowerCase().includes('[imported from excel]'));

  const downloadExcelTemplate = () => {
    const sample = [
      { FormulaCode: 'HDC', FormulaName: 'High Density Concentrate', BatchSizeKg: 1000, IngredientCode: 'ZY', IngredientName: 'Maize Yellow', QtyKg: 335 },
      { FormulaCode: 'HDC', FormulaName: 'High Density Concentrate', BatchSizeKg: 1000, IngredientCode: 'SGM', IngredientName: 'Soya Bean Meal', QtyKg: 220 },
      { FormulaCode: 'HDC', FormulaName: 'High Density Concentrate', BatchSizeKg: 1000, IngredientCode: 'WB', IngredientName: 'Wheat Bran', QtyKg: 271.57 },
    ];
    const ws = XLSX.utils.json_to_sheet(sample);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Formulas');
    XLSX.writeFile(wb, 'Hyperfeeds-Formula-Import-Template.xlsx');
  };

  const handleExcelFileChange = async (file: File | undefined) => {
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<Record<string, any>>(ws, { defval: '' });
      if (!rows.length) return toast.error('The Excel sheet is empty');

      const grouped = new Map<string, { code: string; name: string; batchSize: number; lines: any[] }>();
      for (const r of rows) {
        const fCode = String(r.FormulaCode || r.Code || r.formula_code || r.Specification || file.name.replace(/\.[^.]+$/, '')).trim().toUpperCase();
        const fName = String(r.FormulaName || r.Name || r.formula_name || fCode).trim();
        const batchSize = Number(r.BatchSizeKg || r.BatchSize || r.batch_size || 1000) || 1000;
        const ingCode = String(r.IngredientCode || r.MaterialCode || r.Code_1 || r.ing_code || '').trim();
        const ingName = String(r.IngredientName || r.Ingredient || r.MaterialName || r.INGREDIENT || '').trim();
        const qty = Number(r.QtyKg || r.Quantity || r.KG || r.kg || 0);
        if (!ingCode && !ingName) continue;
        if (!(qty > 0)) continue;

        const mat = materials.find(
          (m) =>
            (ingCode && m.code.trim().toUpperCase() === ingCode.toUpperCase()) ||
            (ingName && m.name.trim().toUpperCase() === ingName.toUpperCase())
        );

        const cur = grouped.get(fCode) || { code: fCode, name: fName, batchSize, lines: [] };
        cur.lines.push({
          raw_material_id: mat?.id || null,
          code: mat?.code || ingCode || '—',
          name: mat?.name || ingName,
          qty,
          matched: Boolean(mat),
        });
        grouped.set(fCode, cur);
      }

      const parsed = Array.from(grouped.values());
      if (!parsed.length) return toast.error('No valid formula rows found. Check column headers (FormulaCode, FormulaName, IngredientName, QtyKg).');
      setImportPreview(parsed);
    } catch (err: any) {
      toast.error(`Could not read Excel file: ${err?.message || err}`);
    }
  };

  const confirmExcelImport = async () => {
    if (!importPreview.length) return;
    setImportingExcel(true);
    let importedCount = 0;
    try {
      for (const item of importPreview) {
        const matchedLines = item.lines.filter((l) => l.matched && l.raw_material_id);
        if (!matchedLines.length) continue;
        const totalKg = matchedLines.reduce((s, l) => s + l.qty, 0);
        const existingVersions = formulations.filter((f) => f.code.toUpperCase() === item.code.toUpperCase());
        const nextVersion = existingVersions.length ? Math.max(...existingVersions.map((v) => Number(v.version || 1))) + 1 : 1;

        const { data: created, error: fErr } = await supabase
          .from('formulations')
          .insert({
            name: item.name,
            code: item.code,
            sage_code: item.code,
            version: nextVersion,
            category: getFormulationCategory(item.name),
            description: `[Imported from Excel] Imported ${new Date().toLocaleDateString()}`,
            batch_size: totalKg > 0 ? totalKg : item.batchSize,
            batch_unit: 'kg',
            target_protein: 0,
            target_fat: 0,
            target_fiber: 0,
            target_moisture: 0,
            estimated_cost_per_unit: 0,
            status: 'draft',
          })
          .select('id')
          .single();
        if (fErr || !created) throw fErr || new Error('Failed to create formula');

        const bomPayload = matchedLines.map((l, idx) => ({
          formulation_id: created.id,
          raw_material_id: l.raw_material_id,
          quantity: l.qty,
          unit: 'kg',
          percentage: totalKg > 0 ? Math.round((l.qty / totalKg) * 10000) / 100 : 0,
          is_critical: false,
          sort_order: idx,
        }));
        const { error: ingErr } = await supabase.from('formulation_ingredients').insert(bomPayload);
        if (ingErr) throw ingErr;
        importedCount += 1;
      }

      toast.success(`Imported ${importedCount} formula(s) into Imported Formulas`);
      setImportModalOpen(false);
      setImportPreview([]);
      setRegisterView('imported');
      await fetchFormulations();
    } catch (err: any) {
      toast.error(`Import failed: ${err?.message || err}`);
    } finally {
      setImportingExcel(false);
    }
  };

  const { profile } = useAuth();
  const userRole = (profile?.role || '').toLowerCase();
  const userEmail = (profile?.email || '').toLowerCase();
  const isFinanceUser = userRole.includes('admin') || userRole.includes('finance') || userRole === 'finance_manager' || userRole.includes('md') || userRole.includes('managing_director') || userRole.includes('director') || userRole.includes('accountant') || userEmail.includes('jonga') || userRole === 'administrator';
  const canCreateFormula = isFinanceUser || userRole === 'production_officer' || userRole === 'production_manager';

  // Unified Saved Formulas list: combines Phase-1 pre-BOM recipes + all existing Master Formulas
  // grouped cleanly by base name (without bag kgs), ordered newest-first by date created/updated.
  const combinedSavedFormulas = (() => {
    type CombinedRow = {
      key: string;
      source: 'vault' | 'bom';
      name: string;
      category: string;
      ingredientCount: number;
      referenceBatchKg: number;
      stage: 'recipe_only' | 'bom_created';
      dateIso: string;
      linkedBoms: Formulation[];
      vaultRecord?: SavedMasterFormula;
      primaryFormulation?: Formulation;
    };

    const rows: CombinedRow[] = [];
    const seenNames = new Set<string>();

    // 1. Pre-BOM Phase-1 recipes from saved_master_formulas
    for (const sf of savedMasterFormulas) {
      const norm = stripBagSizeFromFormulaName(sf.name).toLowerCase() || sf.name.toLowerCase();
      seenNames.add(norm);
      const linkedBoms = formulations.filter(
        (f) => stripBagSizeFromFormulaName(f.name).toLowerCase() === norm && f.status !== 'archived'
      );
      rows.push({
        key: `vault-${sf.id}`,
        source: 'vault',
        name: stripBagSizeFromFormulaName(sf.name) || sf.name,
        category: sf.category || getFormulationCategory(sf.name),
        ingredientCount: sf.ingredients.length,
        referenceBatchKg: sf.reference_batch_size,
        stage: sf.stage === 'bom_created' || linkedBoms.length > 0 ? 'bom_created' : 'recipe_only',
        dateIso: sf.updated_at || sf.created_at,
        linkedBoms,
        vaultRecord: sf,
      });
    }

    // 2. Existing Master Formulas already saved in public.formulations (grouped by clean name)
    const groupedByName = new Map<string, Formulation[]>();
    for (const f of formulations) {
      if (f.status === 'archived') continue;
      const cleanName = stripBagSizeFromFormulaName(f.name) || f.name;
      const norm = cleanName.toLowerCase();
      if (seenNames.has(norm)) continue;
      const bucket = groupedByName.get(norm) || [];
      bucket.push(f);
      groupedByName.set(norm, bucket);
    }

    for (const [norm, group] of groupedByName.entries()) {
      const sortedGroup = [...group].sort((a, b) => {
        const ta = new Date(a.created_at || a.updated_at || 0).getTime();
        const tb = new Date(b.created_at || b.updated_at || 0).getTime();
        return tb - ta;
      });
      const latest = sortedGroup[0];
      const cleanName = stripBagSizeFromFormulaName(latest.name) || latest.name;
      const bestWithIngs = sortedGroup.find((g) => (formulationIngredientCounts[g.id] || 0) > 0) || latest;
      rows.push({
        key: `bom-${norm}`,
        source: 'bom',
        name: cleanName,
        category: categoryLabel(latest),
        ingredientCount: formulationIngredientCounts[bestWithIngs.id] || 0,
        referenceBatchKg: Number(bestWithIngs.batch_size || STANDARD_FORMULA_BATCH_KG),
        stage: 'bom_created',
        dateIso: latest.created_at || latest.updated_at || '',
        linkedBoms: sortedGroup,
        primaryFormulation: bestWithIngs,
      });
    }

    // Sort strictly newest-first by date created/updated (pre-BOM & new formulas rise right to the top)
    return rows.sort((a, b) => new Date(b.dateIso || 0).getTime() - new Date(a.dateIso || 0).getTime());
  })();
  const awaitingBomCount = combinedSavedFormulas.filter((r) => r.stage === 'recipe_only').length;

  return (
    <div className="formula-page p-4 sm:p-6 space-y-4">
      {toastMessage && (
        <div className="fixed top-5 right-5 z-50 p-4 bg-emerald-600 text-white rounded-xl shadow-2xl flex items-center gap-3 border border-emerald-500 animate-bounce">
          <CheckCircle2 className="w-5 h-5 text-emerald-200" />
          <span className="text-sm font-extrabold">{toastMessage}</span>
        </div>
      )}
      {!canCreateFormula && (
        <div className="bg-slate-900 border border-slate-700 text-slate-200 rounded-2xl p-4 flex items-center justify-between shadow-sm">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h4 className="font-extrabold text-xs uppercase tracking-wider text-amber-300">
                🔒 Finance Controlled BOM Mode (View Only for Production)
              </h4>
              <p className="text-xs text-slate-300 mt-0.5">
                Formulations & BOMs are exclusively created, edited, and approved by Finance (Jonga). Production (Chamunorwa) uses Finance-approved active versions.
              </p>
            </div>
          </div>
          <span className="text-[10px] font-extrabold bg-slate-800 text-slate-300 px-3 py-1.5 rounded-xl border border-slate-700">
            Role: {profile?.role || 'Production'}
          </span>
        </div>
      )}

      <section className="formula-hero overflow-hidden rounded-2xl bg-[#0c2035] text-white shadow-lg">
      <div className="flex flex-wrap items-center justify-between gap-5 px-6 py-6">
        <div>
          <span className="inline-block border border-amber-500/50 bg-amber-400/10 px-2.5 py-1 text-xs font-bold text-amber-300">FORMULA CONTROL</span>
          <h1 className="mt-3 text-2xl font-bold text-white">Formulations & BOM</h1>
          <p className="mt-1 text-sm text-slate-300">Master recipes, batch quantities and approved versions</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => { setCompareMode(m => !m); setCompareSelected([]); }}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold transition-colors border ${
              compareMode ? 'bg-amber-50 text-amber-700 border-amber-300' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <GitCompare className="w-4 h-4" />
            {compareMode ? `Compare (${compareSelected.length}/2)` : 'Compare'}
          </button>
          {compareMode && compareSelected.length === 2 && (
            <button onClick={openCompare} className="flex items-center gap-2 px-4 py-2.5 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-sm font-semibold transition-colors">
              <GitCompare className="w-4 h-4" /> View Comparison
            </button>
          )}
          {canCreateFormula && (
            <div className="flex flex-wrap items-center gap-2">
              {isFinanceUser && (
                <button onClick={() => setImportModalOpen(true)} className="flex items-center gap-2 px-4 py-3 bg-teal-600 hover:bg-teal-700 text-white text-sm font-bold transition-colors whitespace-nowrap rounded-lg">
                  <Upload className="w-4 h-4" /> Import Excel
                </button>
              )}
              <button onClick={openNew} className="flex items-center gap-2 px-5 py-3 bg-amber-500 hover:bg-amber-600 text-white text-sm font-bold transition-colors whitespace-nowrap rounded-lg">
                <Plus className="w-4 h-4" /> New Formula
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="formula-stat-grid grid grid-cols-2 lg:grid-cols-4 border-t border-white/10">
        {[
          { label: 'Total formulas', value: totalFormulas, color: 'text-white', icon: FlaskConical },
          { label: 'Active', value: activeCount, color: 'text-emerald-300', icon: CheckCircle2 },
          { label: 'Draft', value: draftCount, color: 'text-amber-300', icon: FileText },
          { label: 'Archived', value: archivedCount, color: 'text-cyan-300', icon: Archive },
        ].map(stat => <div key={stat.label} className="formula-stat px-6 py-4 border-r border-white/10 last:border-0"><div className="flex items-center justify-between"><p className="text-xs font-semibold uppercase text-slate-400">{stat.label}</p><stat.icon className={`h-4 w-4 ${stat.color}`} /></div><p className={`mt-2 text-3xl font-semibold tabular-nums ${stat.color}`}>{stat.value}</p></div>)}
      </div>
      </section>

      <div role="tablist" aria-label="Formula views" className="formula-tabs flex flex-wrap gap-5 border-b border-slate-200">
        <button role="tab" aria-selected={registerView === 'formulas'} onClick={() => setRegisterView('formulas')} className={`py-3 text-sm font-semibold border-b-2 ${registerView === 'formulas' ? 'border-teal-600 text-teal-700' : 'border-transparent text-slate-500'}`}>All formulas (BOMs) <span className="ml-2 text-xs tabular-nums">{totalFormulas}</span></button>
        <button role="tab" aria-selected={registerView === 'saved'} onClick={() => setRegisterView('saved')} className={`py-3 text-sm font-semibold border-b-2 ${registerView === 'saved' ? 'border-teal-600 text-teal-700' : 'border-transparent text-slate-500'}`}>Saved Formulas <span className={`ml-2 rounded-full px-2 py-0.5 text-xs tabular-nums ${awaitingBomCount > 0 ? 'bg-amber-100 text-amber-800 font-bold' : 'bg-teal-50 text-teal-700 font-bold'}`}>{combinedSavedFormulas.length}</span></button>
        {isFinanceUser && <button role="tab" aria-selected={registerView === 'imported'} onClick={() => setRegisterView('imported')} className={`py-3 text-sm font-semibold border-b-2 ${registerView === 'imported' ? 'border-teal-600 text-teal-700' : 'border-transparent text-slate-500'}`}>Imported Formulas <span className="ml-2 text-xs tabular-nums text-teal-700">{importedFormulas.length}</span></button>}
        {isFinanceUser && <button role="tab" aria-selected={registerView === 'review'} onClick={() => setRegisterView('review')} className={`py-3 text-sm font-semibold border-b-2 ${registerView === 'review' ? 'border-teal-600 text-teal-700' : 'border-transparent text-slate-500'}`}>Finance review <span className="ml-2 text-xs tabular-nums text-amber-700">{financeReviewQueue.length}</span></button>}
      </div>

      {registerView === 'saved' && !loading && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-gradient-to-r from-slate-50 via-teal-50/40 to-white px-5 py-4">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Phase 1 · Master Formula Library</p>
              <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Saved Formulas (Pre-BOM &amp; Recipe Vault)</h2>
              <p className="text-xs text-slate-500">
                Formulas saved in Phase 1 before BOM pack size &amp; Sage code assignment. Click <strong>Create BOM →</strong> anytime to generate 50kg, 25kg, 10kg or 5kg production BOMs.
              </p>
            </div>
            <button
              type="button"
              onClick={() => { setActiveSavedFormulaId(null); openNew(); }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-teal-700"
            >
              <Plus className="h-3.5 w-3.5" /> New Master Formula
            </button>
          </div>

          {combinedSavedFormulas.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500 space-y-2">
              <p className="font-semibold text-slate-700">No saved formulas yet.</p>
              <p className="text-xs text-slate-500">
                Click <strong>New Master Formula</strong> to create a recipe — you can save in Phase 1 before BOM or complete Phase 2 right away.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 text-left">Master Formula</th>
                    <th className="px-4 py-2.5 text-left">Category</th>
                    <th className="px-4 py-2.5 text-center">Ingredients</th>
                    <th className="px-4 py-2.5 text-right">Batch Size</th>
                    <th className="px-4 py-2.5 text-center">Stage</th>
                    <th className="px-4 py-2.5 text-left">Date Created</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {combinedSavedFormulas.map((row) => (
                    <tr key={row.key} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <p className="font-bold text-slate-900">{row.name}</p>
                        {row.linkedBoms.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {row.linkedBoms.slice(0, 5).map((b) => (
                              <span key={b.id} className="rounded bg-teal-50 border border-teal-200 px-1.5 py-0.5 font-mono text-[10px] font-bold text-teal-800">
                                {b.code}
                              </span>
                            ))}
                            {row.linkedBoms.length > 5 && (
                              <span className="text-[10px] font-semibold text-slate-400">+{row.linkedBoms.length - 5}</span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">{row.category || '—'}</td>
                      <td className="px-4 py-3 text-center font-mono text-xs font-semibold text-slate-700">
                        {row.ingredientCount}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs font-semibold text-slate-800">
                        {row.referenceBatchKg.toLocaleString()} kg
                      </td>
                      <td className="px-4 py-3 text-center">
                        {row.stage === 'bom_created' ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                            <CheckCircle2 className="h-3 w-3" /> BOM Ready ({row.linkedBoms.length})
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                            Recipe Only · Awaiting BOM
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500 font-mono whitespace-nowrap">
                        {row.dateIso
                          ? new Date(row.dateIso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (row.vaultRecord) {
                                openSavedMasterFormula(row.vaultRecord, 'formula');
                              } else if (row.primaryFormulation) {
                                setEditId(null);
                                setActiveSavedFormulaId(null);
                                setSourceFormulaId(row.primaryFormulation.id);
                                setSourceFormulaSearch(row.name);
                                void prefillFromFormulation(row.primaryFormulation.id).then(() => {
                                  setFormulaStage('formula');
                                  setEditOpen(true);
                                });
                              }
                            }}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            Edit Recipe
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (row.vaultRecord) {
                                openSavedMasterFormula(row.vaultRecord, 'bom');
                              } else if (row.primaryFormulation) {
                                setEditId(null);
                                setActiveSavedFormulaId(null);
                                setSourceFormulaId(row.primaryFormulation.id);
                                setSourceFormulaSearch(row.name);
                                void prefillFromFormulation(row.primaryFormulation.id).then(() => {
                                  setFormulaStage('bom');
                                  setEditOpen(true);
                                });
                              }
                            }}
                            className="rounded-lg bg-amber-600 px-3 py-1 text-xs font-bold text-white hover:bg-amber-700"
                          >
                            Create BOM →
                          </button>
                          {row.vaultRecord && (
                            <button
                              type="button"
                              onClick={() => void deleteSavedMasterFormula(row.vaultRecord!)}
                              className="rounded-lg border border-rose-200 bg-rose-50 p-1.5 text-rose-600 hover:bg-rose-100"
                              title="Delete saved formula"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {isFinanceUser && registerView === 'imported' && !loading && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Excel Formula Library</p>
              <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Imported Formulas</h2>
              <p className="text-xs text-slate-500">Formulas imported from Excel spreadsheets — review ingredients, activate for production, or print Production Notices.</p>
            </div>
            <button type="button" onClick={() => setImportModalOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-teal-700">
              <Upload className="h-3.5 w-3.5" /> Import More from Excel
            </button>
          </div>
          {importedFormulas.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No Excel-imported formulas yet — click <strong>Import Excel</strong> to upload your first formula sheet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 text-left">Formula</th>
                    <th className="px-4 py-2.5 text-left">Code</th>
                    <th className="px-4 py-2.5 text-center">Version</th>
                    <th className="px-4 py-2.5 text-right">Batch Size</th>
                    <th className="px-4 py-2.5 text-center">Status</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {importedFormulas.map((f) => (
                    <tr key={f.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-semibold text-slate-900">{f.name}</td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{f.code}</td>
                      <td className="px-4 py-2.5 text-center font-mono text-xs">v{f.version}</td>
                      <td className="px-4 py-2.5 text-right font-mono">{Number(f.batch_size).toLocaleString()} {f.batch_unit}</td>
                      <td className="px-4 py-2.5 text-center"><StatusBadge status={f.status} /></td>
                      <td className="px-4 py-2.5 text-right">
                        <button type="button" onClick={() => openDetail(f)} className="rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                          Open &amp; Print
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {isFinanceUser && registerView === 'notices' && !loading && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Finance &amp; MD Controlled Register</p>
              <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Issued Production Notices</h2>
              <p className="text-xs text-slate-500">Incremental serial log of printed floor formulas, scaled quantities, and formula change alerts.</p>
            </div>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-700">{notices.length} notice(s)</span>
          </div>
          {notices.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No Production Notices issued yet — open any formula and click <strong>Print Production Notice</strong>.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 text-left">Serial #</th>
                    <th className="px-4 py-2.5 text-left">Formula</th>
                    <th className="px-4 py-2.5 text-center">Ver</th>
                    <th className="px-4 py-2.5 text-right">Batch Qty</th>
                    <th className="px-4 py-2.5 text-right">Est. Cost</th>
                    <th className="px-4 py-2.5 text-left">Formula Change</th>
                    <th className="px-4 py-2.5 text-left">Issued By</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {notices.map((n) => (
                    <tr key={n.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono font-bold text-slate-900">{n.serial_number}</td>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-800">{n.formulation_name}</div>
                        <div className="font-mono text-[11px] text-slate-400">{n.formulation_code}</div>
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono text-xs">v{n.version}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900">{Number(n.target_batch_qty).toLocaleString()} {n.batch_unit}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-teal-700">${Number(n.estimated_batch_cost || 0).toFixed(2)}</td>
                      <td className="px-4 py-2.5 text-xs">
                        {n.is_formula_changed ? (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 font-bold text-amber-800">
                            <AlertTriangle className="h-3 w-3" /> Changed
                          </span>
                        ) : (
                          <span className="text-slate-400">Standard</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">
                        <div>{n.issued_by_name || 'Finance / MD'}</div>
                        <div className="text-[11px] text-slate-400">{new Date(n.issued_at).toLocaleString()}</div>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => printProductionNoticeWindow(n)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          <Printer className="h-3.5 w-3.5" /> Reprint
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {isFinanceUser && registerView === 'review' && !loading && (
        <section className="border-y border-slate-200 bg-white">
          <div className="flex flex-col gap-3 px-5 py-4 border-b border-amber-200 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-amber-100 text-amber-700">
                <ClipboardCheck className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-semibold text-slate-800">Finance Formula Review</h2>
              </div>
            </div>
            <span className={`self-start rounded-md px-3 py-1 text-sm font-semibold sm:self-auto ${financeReviewQueue.length ? 'bg-amber-200 text-amber-900' : 'bg-emerald-100 text-emerald-800'}`}>
              {financeReviewQueue.length} requiring review
            </span>
          </div>
          {financeReviewQueue.length > 0 ? (
            <div className="overflow-x-auto bg-white">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-5 py-3">Formula</th>
                    <th className="px-4 py-3 text-right">Reference kg</th>
                    <th className="px-4 py-3 text-right">BOM kg</th>
                    <th className="px-4 py-3 text-right">Variance</th>
                    <th className="px-4 py-3">Readiness</th>
                    <th className="px-5 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {financeReviewQueue.map((formula) => {
                    const readiness = formulaReadiness[formula.id];
                    const balanced = readiness?.isBalanced;
                    return (
                      <tr key={formula.id}>
                        <td className="px-5 py-3">
                          <p className="font-medium text-slate-800">{formula.name}</p>
                          <p className="font-mono text-xs text-slate-500">{formula.code} | Sage: {formula.sage_code || 'Not mapped'}</p>
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">{Number(formula.batch_size || 0).toLocaleString()}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{Number(readiness?.ingredientTotalKg || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                        <td className={`px-4 py-3 text-right font-medium tabular-nums ${balanced ? 'text-emerald-700' : 'text-red-700'}`}>{Number(readiness?.varianceKg || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                        <td className="px-4 py-3">
                          {balanced ? (
                            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700">Balanced; awaiting activation</span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-md bg-red-50 px-2 py-1 text-xs font-medium text-red-700"><AlertTriangle className="h-3.5 w-3.5" /> BOM review required</span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-right">
                          <button onClick={() => openEdit(formula)} className="rounded-md border border-teal-300 px-3 py-1.5 text-xs font-semibold text-teal-700 hover:bg-teal-50">Review formula</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="bg-white px-5 py-4 text-sm text-emerald-700">All formulas are balanced and active.</div>
          )}
        </section>
      )}

      {registerView === 'formulas' && <>
      <div className="formula-toolbar flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
              <div className="formula-category-filter w-full sm:w-60">
            <select aria-label="Formula category" value={filter} onChange={e => setFilter(e.target.value)} className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
              <option value="All">All categories</option>
              {registerCategories.map(label => <option key={label} value={label}>{label}</option>)}
            </select>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input aria-label="Search formulas" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search formulas..." className="formula-search pl-9 pr-4 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 w-full" />
          </div>
        </div>
        
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setIngredientFilter('all')}
            className={`formula-filter-pill px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${ingredientFilter === 'all' ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'}`}
          >
            Any BOM status
          </button>
          <button
            onClick={() => setIngredientFilter('with')}
            className={`formula-filter-pill px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${ingredientFilter === 'with' ? 'bg-emerald-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'}`}
          >
            With ingredients
          </button>
          <button
            onClick={() => setIngredientFilter('without')}
            className={`formula-filter-pill px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${ingredientFilter === 'without' ? 'bg-amber-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'}`}
          >
            Missing ingredients
          </button>
          <button
            type="button"
            onClick={() => setShowArchived(current => !current)}
            className={`formula-filter-pill px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${showArchived ? 'bg-slate-700 text-white' : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'}`}
          >
            {showArchived ? 'Hide Archived' : 'Show Archived'} ({archivedCount})
          </button>
        </div>
      </div>

      {loading ? (
        <div className="text-center py-20 text-slate-400">Loading formulations...</div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-20">
          <FlaskConical className="w-12 h-12 text-slate-300 mx-auto mb-3" />
          <p className="text-slate-500">No formulations found</p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Formulations WITH Ingredients */}
          {(ingredientFilter === 'all' || ingredientFilter === 'with') && withIngredients.length > 0 && (
            <div>
              <div className="formula-section-heading flex items-center gap-2 mb-3">
                <div className="w-3 h-3 bg-emerald-500 rounded-full"></div>
                <h3 className="text-sm font-semibold text-slate-700">Formulas ({withIngredients.length})</h3>
              </div>
              <div className="formula-table-card bg-white rounded-xl border border-slate-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm [&_th]:whitespace-nowrap [&_td]:align-middle">
                    <thead className="bg-slate-50 border-b border-slate-200 [&_th]:text-slate-600 [&_th]:tracking-normal [&_th]:normal-case">
                      <tr>
                        {compareMode && <th className="px-2.5 py-2.5 text-left w-9"><input type="checkbox" className="rounded border-slate-300" disabled /></th>}
                        <th className="px-3 py-2.5 text-left text-xs font-semibold text-emerald-700">Formula &amp; Code</th>
                        <th className="px-2.5 py-2.5 text-center text-xs font-semibold text-emerald-700">Items &amp; Ver</th>
                        <th className="px-2.5 py-2.5 text-right text-xs font-semibold text-emerald-700">Batch &amp; Cost</th>
                        <th className="px-2.5 py-2.5 text-center text-xs font-semibold text-emerald-700">Today</th>
                        <th className="px-2.5 py-2.5 text-center text-xs font-semibold text-emerald-700">Status</th>
                        <th className="px-3 py-2.5 text-right text-xs font-semibold text-emerald-700">Action</th>
                      </tr>
                    </thead>
                    {groupByCategory(withIngredients).map(section => (
                      <tbody key={section.label} className="divide-y divide-slate-100">
                        <tr className="formula-category-row">
                          <th scope="rowgroup" colSpan={6 + Number(compareMode)}>
                            {section.label} <span>{section.formulas.length} {section.formulas.length === 1 ? 'formula' : 'formulas'}</span>
                          </th>
                        </tr>
                        {section.formulas.map(group => {
                        const f = group.current;
                        return (
                        <tr 
                          key={f.id}
                          className={`group hover:bg-emerald-50 transition-colors ${
                            compareSelected.find(c => c.id === f.id)
                              ? 'bg-amber-50'
                              : ''
                          }`}
                        >
                          {compareMode && (
                            <td className="px-2.5 py-2.5 text-center">
                              <input 
                                type="checkbox" 
                                checked={!!compareSelected.find(c => c.id === f.id)}
                                onChange={() => toggleCompareSelect(f)}
                                className="rounded border-slate-300 text-amber-500 focus:ring-amber-500" 
                              />
                            </td>
                          )}
                          <td className="px-3 py-2.5">
                            <button
                              onClick={() => compareMode ? toggleCompareSelect(f) : openDetail(f)}
                              className="flex items-start gap-2 text-left hover:text-emerald-600 transition-colors w-full"
                            >
                              <div className="hidden 2xl:flex w-7 h-7 rounded-lg bg-emerald-50 items-center justify-center flex-shrink-0 mt-0.5">
                                <FlaskConical className="w-3.5 h-3.5 text-emerald-600" />
                              </div>
                              <div className="min-w-0">
                                <span className="block font-semibold text-slate-800 hover:underline leading-snug">{f.name}</span>
                                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                  <code className="text-[11px] bg-slate-100 px-1.5 py-0.5 rounded text-slate-700 font-semibold">{f.code}</code>
                                  <span className="font-mono text-[10px] text-slate-400">
                                    {formatFormulaTimestamp(f.updated_at || f.created_at)}
                                  </span>
                                </div>
                              </div>
                            </button>
                          </td>
                          <td className="px-2.5 py-2.5 text-center whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <span
                                className="inline-flex items-center justify-center min-w-[24px] px-1.5 py-0.5 bg-emerald-100 text-emerald-700 rounded-full text-xs font-semibold"
                                title={`${formulationIngredientCounts[f.id] || 0} ingredients`}
                              >
                                {formulationIngredientCounts[f.id] || 0}
                              </span>
                              <select
                                value={f.id}
                                onChange={e => {
                                  const version = group.versions.find(item => item.id === e.target.value);
                                  if (version) openDetail(version);
                                }}
                                className="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-xs font-semibold text-slate-700"
                                aria-label={`Version history for ${f.name}`}
                              >
                                {group.versions.map(version => (
                                  <option key={version.id} value={version.id}>
                                    v{version.version}{version.id === f.id ? ' •' : ''}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </td>
                          <td className="px-2.5 py-2.5 text-right whitespace-nowrap">
                            <div className="leading-tight">
                              <span className="block text-xs font-semibold text-slate-800 tabular-nums">{f.batch_size.toLocaleString()} {f.batch_unit}</span>
                              <span className="block text-[11px] font-semibold text-teal-700 tabular-nums">${f.estimated_cost_per_unit.toFixed(2)}</span>
                            </div>
                          </td>
                          <td className="px-2.5 py-2.5 text-center whitespace-nowrap">
                            {(() => {
                              const isActiveToday = f.status === 'active' && !!f.approved_by && (f as any).is_daily_active === true;

                              if (isActiveToday) {
                                return (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-emerald-600 text-white rounded-full text-[11px] font-bold shadow-sm">
                                    Active
                                  </span>
                                );
                              }
                              return (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-slate-100 text-slate-500 rounded-full text-[10px] font-bold">
                                  Inactive
                                </span>
                              );
                            })()}
                          </td>
                          <td className="px-2.5 py-2.5 text-center whitespace-nowrap">
                            <StatusBadge status={f.status} />
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {canCreateFormula && (() => {
                                const activeIds: string[] = JSON.parse(localStorage.getItem('daily_active_formulations') || '[]');
                                const isActiveToday = f.status === 'active' && !!f.approved_by && (f as any).is_daily_active === true;

                                if (isActiveToday) {
                                  return (
                                    <button
                                      onClick={async () => {
                                        try {
                                          const updatedActiveIds = activeIds.filter(id => id !== f.id);
                                          const { error } = await supabase
                                            .from('formulations')
                                            .update({ status: 'draft', is_daily_active: false, updated_at: new Date().toISOString() })
                                            .eq('id', f.id);
                                          if (error) throw error;
                                          localStorage.setItem('daily_active_formulations', JSON.stringify(updatedActiveIds));

                                          setToastMessage(`Formulation "${f.name}" deactivated.`);
                                          setTimeout(() => setToastMessage(null), 3000);
                                          await fetchFormulations();
                                        } catch (err: any) {
                                          console.error('Deactivate error:', err);
                                          toast.error(`Could not deactivate formula: ${err.message || err}`);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 rounded-md transition-colors"
                                      title="Deactivate Formulation for Today"
                                    >
                                      Deactivate
                                    </button>
                                  );
                                }

                                return (
                                  <button
                                    onClick={async () => {
                                      if (activationInFlight.current.has(f.id)) return;
                                      activationInFlight.current.add(f.id);
                                      const notificationId = `formula-activation-${f.id}`;
                                      try {
                                        if (!canCreateFormula) {
                                          toast.error('Only Finance or authorized Production staff can activate a formula for production.', { id: notificationId });
                                          return;
                                        }
                                        setActivatingFormulationId(f.id);
                                        toast.loading(`Activating ${f.code} v${f.version}…`, { id: notificationId });
                                        const { error: updateErr } = await supabase.rpc('activate_formula_revision', { p_id: f.id });
                                        if (updateErr) throw updateErr;

                                        // Track daily active formulation in storage
                                        if (!activeIds.includes(f.id)) {
                                          activeIds.push(f.id);
                                          localStorage.setItem('daily_active_formulations', JSON.stringify(activeIds));
                                        }

                                        toast.success(`${f.name} v${f.version} is active and available to Production.`, {
                                          id: notificationId,
                                          duration: 5000,
                                        });
                                        void fetchFormulations();
                                      } catch (err: any) {
                                        console.error('Set active error:', err);
                                        toast.error(`Could not activate formula: ${err.message || err}`, {
                                          id: notificationId,
                                          duration: 6000,
                                        });
                                      } finally {
                                        activationInFlight.current.delete(f.id);
                                        setActivatingFormulationId(null);
                                      }
                                    }}
                                    disabled={activatingFormulationId !== null}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold border border-teal-200 bg-teal-50 hover:bg-teal-100 text-teal-700 rounded-md transition-colors whitespace-nowrap disabled:cursor-wait disabled:opacity-70"
                                    title="Activate Formulation for Today's Production"
                                  >
                                    {activatingFormulationId === f.id
                                      ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Activating…</>
                                      : <><CheckCircle2 className="h-3.5 w-3.5" /> Activate</>}
                                  </button>
                                );
                              })()}
                              <button
                                onClick={() => openDetail(f)}
                                className="inline-flex items-center gap-0.5 px-2 py-1 text-xs font-semibold text-emerald-700 bg-emerald-50/70 hover:bg-emerald-100 rounded-md transition-colors"
                              >
                                <ChevronRight className="w-3.5 h-3.5" />
                                View
                              </button>
                            </div>
                          </td>
                        </tr>
                        );
                        })}
                      </tbody>
                    ))}
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Formulations WITHOUT Ingredients */}
          {(ingredientFilter === 'all' || ingredientFilter === 'without') && withoutIngredients.length > 0 && (
            <div>
              <div className="formula-section-heading flex items-center gap-2 mb-3">
                <div className="w-3 h-3 bg-amber-500 rounded-full"></div>
                <h3 className="text-sm font-semibold text-slate-700">Missing ingredients ({withoutIngredients.length})</h3>
              </div>
              <div className="formula-table-card bg-white rounded-xl border border-slate-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm [&_th]:whitespace-nowrap [&_td]:align-middle">
                    <thead className="bg-amber-50 border-b border-amber-200">
                      <tr>
                        {compareMode && <th className="px-2.5 py-2.5 text-left w-9"><input type="checkbox" className="rounded border-slate-300" disabled /></th>}
                        <th className="px-3 py-2.5 text-left text-xs font-semibold text-amber-700">Formula &amp; Code</th>
                        <th className="px-2.5 py-2.5 text-center text-xs font-semibold text-amber-700">Ver</th>
                        <th className="px-2.5 py-2.5 text-right text-xs font-semibold text-amber-700">Batch &amp; Cost</th>
                        <th className="px-2.5 py-2.5 text-center text-xs font-semibold text-amber-700">Status</th>
                        <th className="px-3 py-2.5 text-right text-xs font-semibold text-amber-700">Action</th>
                      </tr>
                    </thead>
                    {groupByCategory(withoutIngredients).map(section => (
                      <tbody key={section.label} className="divide-y divide-slate-100">
                        <tr className="formula-category-row">
                          <th scope="rowgroup" colSpan={5 + Number(compareMode)}>
                            {section.label} <span>{section.formulas.length} {section.formulas.length === 1 ? 'formula' : 'formulas'}</span>
                          </th>
                        </tr>
                        {section.formulas.map(group => {
                        const f = group.current;
                        return (
                        <tr 
                          key={f.id}
                          className={`group hover:bg-amber-50 transition-colors ${
                            compareSelected.find(c => c.id === f.id)
                              ? 'bg-amber-100'
                              : ''
                          }`}
                        >
                          {compareMode && (
                            <td className="px-2.5 py-2.5 text-center">
                              <input 
                                type="checkbox" 
                                checked={!!compareSelected.find(c => c.id === f.id)}
                                onChange={() => toggleCompareSelect(f)}
                                className="rounded border-slate-300 text-amber-500 focus:ring-amber-500" 
                              />
                            </td>
                          )}
                          <td className="px-3 py-2.5">
                            <button
                              onClick={() => compareMode ? toggleCompareSelect(f) : openDetail(f)}
                              className="flex items-start gap-2 hover:text-amber-600 transition-colors w-full text-left"
                            >
                              <div className="hidden 2xl:flex w-7 h-7 rounded-lg bg-amber-50 items-center justify-center flex-shrink-0 mt-0.5">
                                <FlaskConical className="w-3.5 h-3.5 text-amber-600" />
                              </div>
                              <div className="min-w-0">
                                <span className="block font-semibold text-slate-800 hover:underline leading-snug">{f.name}</span>
                                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                  <code className="text-[11px] bg-slate-100 px-1.5 py-0.5 rounded text-slate-700 font-semibold">{f.code}</code>
                                  <span className="font-mono text-[10px] text-slate-400">
                                    {formatFormulaTimestamp(f.updated_at || f.created_at)}
                                  </span>
                                </div>
                              </div>
                            </button>
                          </td>
                          <td className="px-2.5 py-2.5 text-center whitespace-nowrap">
                            <select
                              value={f.id}
                              onChange={e => {
                                const version = group.versions.find(item => item.id === e.target.value);
                                if (version) openDetail(version);
                              }}
                              className="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-xs font-semibold text-slate-700"
                              aria-label={`Version history for ${f.name}`}
                            >
                              {group.versions.map(version => (
                                <option key={version.id} value={version.id}>
                                  v{version.version}{version.id === f.id ? ' •' : ''}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-2.5 py-2.5 text-right whitespace-nowrap">
                            <div className="leading-tight">
                              <span className="block text-xs font-semibold text-slate-800 tabular-nums">{f.batch_size.toLocaleString()} {f.batch_unit}</span>
                              <span className="block text-[11px] font-semibold text-teal-700 tabular-nums">${f.estimated_cost_per_unit.toFixed(2)}</span>
                            </div>
                          </td>
                          <td className="px-2.5 py-2.5 text-center whitespace-nowrap">
                            <StatusBadge status={f.status} />
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            <button
                              onClick={() => openDetail(f)}
                              className="inline-flex items-center gap-0.5 px-2 py-1 text-xs font-semibold text-amber-700 bg-amber-50 hover:bg-amber-100 rounded-md transition-colors"
                            >
                              <ChevronRight className="w-3.5 h-3.5" />
                              View
                            </button>
                          </td>
                        </tr>
                        );
                        })}
                      </tbody>
                    ))}
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      </>}
      {/* BOM Comparison Modal */}
      <Modal open={compareOpen} onClose={() => setCompareOpen(false)} title="BOM Comparison" size="xl">
        {compareSelected.length === 2 && (
          <div className="space-y-5">
            {/* Header row */}
            <div className="grid grid-cols-2 gap-4">
              {compareSelected.map((f, idx) => (
                <div key={f.id} className={`rounded-xl border-2 p-4 ${idx === 0 ? 'border-teal-300 bg-teal-50/40' : 'border-amber-300 bg-amber-50/40'}`}>
                  <div className="flex items-center gap-2 mb-2">
                    <span className={`w-5 h-5 rounded-full text-xs font-bold flex items-center justify-center text-white ${idx === 0 ? 'bg-teal-500' : 'bg-amber-500'}`}>{idx + 1}</span>
                    <p className="font-semibold text-slate-800">{f.name}</p>
                    <span className="text-xs text-slate-500 ml-auto">{f.code}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    {[['Batch', `${f.batch_size} ${f.batch_unit}`], ['Cost/Unit', `$${f.estimated_cost_per_unit.toFixed(2)}`], ['Protein', `${f.target_protein}%`], ['Fat', `${f.target_fat}%`]].map(([l, v]) => (
                      <div key={l} className="bg-white/70 rounded px-2 py-1"><span className="text-slate-400">{l}: </span><span className="font-medium text-slate-700">{v}</span></div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Ingredient comparison table */}
            <div>
              <h4 className="text-sm font-semibold text-slate-700 mb-2">Ingredient Comparison</h4>
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="text-left px-4 py-2 font-medium text-slate-600">Material</th>
                      <th className="text-center px-4 py-2 font-medium text-teal-600">{compareSelected[0].code} %</th>
                      <th className="text-center px-4 py-2 font-medium text-amber-600">{compareSelected[1].code} %</th>
                      <th className="text-center px-4 py-2 font-medium text-slate-500">Δ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {Array.from(new Set([
                      ...compareIngs[0].map((i: any) => i.raw_materials?.name || i.raw_material_id),
                      ...compareIngs[1].map((i: any) => i.raw_materials?.name || i.raw_material_id),
                    ])).map(name => {
                      const a = compareIngs[0].find((i: any) => (i.raw_materials?.name || i.raw_material_id) === name);
                      const b = compareIngs[1].find((i: any) => (i.raw_materials?.name || i.raw_material_id) === name);
                      const pctA = a ? Number(a.percentage) : 0;
                      const pctB = b ? Number(b.percentage) : 0;
                      const diff = pctB - pctA;
                      return (
                        <tr key={name} className="hover:bg-slate-50">
                          <td className="px-4 py-2 text-slate-700">{name}</td>
                          <td className="px-4 py-2 text-center">
                            {pctA > 0 ? <span className="px-2 py-0.5 bg-teal-50 text-teal-700 rounded text-xs font-medium">{pctA.toFixed(1)}%</span> : <span className="text-slate-300">—</span>}
                          </td>
                          <td className="px-4 py-2 text-center">
                            {pctB > 0 ? <span className="px-2 py-0.5 bg-amber-50 text-amber-700 rounded text-xs font-medium">{pctB.toFixed(1)}%</span> : <span className="text-slate-300">—</span>}
                          </td>
                          <td className="px-4 py-2 text-center text-xs font-medium">
                            {diff === 0 ? <span className="text-slate-400">0</span>
                              : diff > 0 ? <span className="text-emerald-600">+{diff.toFixed(1)}%</span>
                              : <span className="text-red-500">{diff.toFixed(1)}%</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex justify-end">
              <button onClick={() => setCompareOpen(false)} className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors">
                <X className="w-4 h-4" /> Close
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={detailOpen} onClose={() => { setDetailOpen(false); setBomEditMode(false); }} title={selected?.name || ''} size="2xl" className="max-h-[96vh]">
        {selected && (
          <div className="space-y-4">
            {canCreateFormula && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-sm">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span className="font-mono font-bold text-slate-700">{selected.code}</span>
                  <span className="h-1 w-1 rounded-full bg-slate-300" />
                  <span>Formula control</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                <button onClick={() => createVersion(selected)} disabled={saving} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-teal-600 text-white rounded-lg hover:bg-teal-700 transition-colors disabled:opacity-50"><GitCompare className="w-3.5 h-3.5" /> New Version</button>
                {selected.status !== 'active' && (
                  <button onClick={() => openEdit(selected)} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-100 text-slate-700 rounded-lg hover:bg-slate-200 transition-colors"><Edit2 className="w-3.5 h-3.5" /> Edit Formula</button>
                )}
                <button onClick={() => selected.status === 'active' ? createVersion(selected) : toggleBomEdit()} disabled={saving} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-100 text-slate-700 rounded-lg hover:bg-slate-200 transition-colors disabled:opacity-50"><Edit2 className="w-3.5 h-3.5" /> {selected.status === 'active' ? 'Edit BOM in New Version' : (bomEditMode ? 'Cancel BOM Edit' : 'Edit BOM')}</button>
                {isFinanceUser && (
                  <button onClick={() => handleDelete(selected.id)} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-700 bg-red-50 rounded-lg hover:bg-red-100 transition-colors"><Trash2 className="w-3.5 h-3.5" /> Delete</button>
                )}
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {[['Code', selected.code], ['Category', selected.category], ['Version', `v${selected.version}`], ['Status', selected.status], ['Batch Size', `${selected.batch_size} ${selected.batch_unit}`], ['Cost/Unit', `$${selected.estimated_cost_per_unit.toFixed(2)}`], ['Protein', `${selected.target_protein}%`], ['Fat', `${selected.target_fat}%`]].map(([l, v]) => (
                <div key={l as string} className="rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-sm"><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{l}</p><p className={`mt-0.5 text-sm font-bold ${l === 'Status' ? (v === 'active' ? 'text-emerald-600' : v === 'draft' ? 'text-amber-600' : 'text-slate-600') : 'text-slate-800'}`}>{v}</p></div>
              ))}
            </div>
            {selected.description && <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600"><span className="font-bold text-slate-700">Notes:</span> {selected.description}</p>}
            <div>
              {/* Tab switcher */}
              <div className="flex items-center justify-between mb-2">
                <div className="flex gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1 w-full">
                  {(['ingredients', 'packaging'] as const).map(t => (
                    <button key={t} onClick={() => { setDetailTab(t); setBomEditMode(false); }}
                      className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors ${
                        detailTab === t ? 'bg-white text-teal-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                      }`}>
                      {t === 'ingredients' ? `Ingredients (${detailIngs.length})` : `Packaging (${detailPkgItems.length})`}
                    </button>
                  ))}
                  <div className="ml-auto">
                    {detailTab === 'ingredients' && bomEditMode && <span className="text-xs font-medium text-blue-600 bg-blue-50 px-2 py-1 rounded">Editing Mode</span>}
                  </div>
                </div>
              </div>
              {detailTab === 'ingredients' && detailIngs.length === 0 && <p className="text-sm text-slate-400">No ingredients added</p>}
              {detailTab === 'ingredients' && detailIngs.length > 0 && (
                <div className="overflow-hidden border border-slate-200 rounded-lg">
                  <table className="w-full text-[11px] leading-tight">
                    <thead><tr className="border-b border-slate-200 text-left bg-slate-50">
                      <th className="px-2 py-1.5 font-medium text-slate-600">Material Name</th>
                      <th className="px-2 py-1.5 font-medium text-slate-600 text-center">Type</th>
                      <th className="px-2 py-1.5 font-medium text-slate-600 text-right">Qty</th>
                      <th className="px-2 py-1.5 font-medium text-slate-600">Unit</th>
                      <th className="px-2 py-1.5 font-medium text-slate-600 text-right">%</th>
                      <th className="px-2 py-1.5 font-medium text-slate-600 text-right">Unit Cost</th>
                      <th className="px-2 py-1.5 font-medium text-slate-600 text-right">Total Cost</th>
                      <th className="px-2 py-1.5 font-medium text-slate-600 text-right">Stock</th>
                      <th className="px-2 py-1.5 font-medium text-slate-600 text-center">Critical</th>
                      {bomEditMode && <th className="px-3 py-2 font-medium text-red-400 text-center">Remove</th>}
                    </tr></thead>
                    <tbody>{(bomEditMode ? bomEditIngs : detailIngs).map((i, idx) => {
                      const unitCost = i.raw_materials?.cost_per_unit || 0;
                      const totalCost = i.quantity * unitCost;
                      const currentStock = i.raw_materials?.current_stock || 0;
                      const stockStatus = currentStock >= i.quantity ? 'text-emerald-600' : currentStock > 0 ? 'text-amber-600' : 'text-red-600';
                      const typeInfo = getIngredientTypeCode(i.raw_materials?.name || '', i.raw_materials?.code || '');
                      
                      return (
                        <tr
                          key={i.id}
                          data-bom-edit-row={idx}
                          className={`border-b border-slate-100 transition-colors ${
                            highlightedBomIdx === idx
                              ? 'bg-teal-100/80 ring-1 ring-inset ring-teal-400'
                              : typeInfo.isPremix
                                ? 'bg-amber-50/60 hover:bg-amber-100/60'
                                : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="px-3 py-2">
                            {bomEditMode ? (
                              <select
                                value={i.raw_material_id}
                                onChange={e => {
                                  const nextMatId = e.target.value;
                                  if (nextMatId && bomEditIngs.some((row, rowIdx) => rowIdx !== idx && row.raw_material_id === nextMatId)) {
                                    const dupMat = materials.find(m => m.id === nextMatId);
                                    const existingRowNum = bomEditIngs.findIndex((row, rowIdx) => rowIdx !== idx && row.raw_material_id === nextMatId) + 1;
                                    toast.error(`${dupMat ? `${dupMat.name} (${dupMat.code})` : 'This material'} is already in this BOM on row ${existingRowNum}. Edit its existing quantity instead.`);
                                    return;
                                  }
                                  const selected_mat = materials.find(m => m.id === nextMatId);
                                  const u = [...bomEditIngs];
                                  u[idx] = { ...u[idx], raw_material_id: nextMatId, raw_materials: selected_mat as any };
                                  setBomEditIngs(u);
                                }}
                                className="w-full px-2 py-1 border border-teal-200 rounded text-xs focus:outline-none focus:border-teal-500 bg-teal-50/50 font-medium"
                              >
                                <option value="">Select component / material...</option>
                                <optgroup label="✓ Materials in this formula / BOM (shown first)">
                                  {materials.filter(m => currentFormulaMaterialIds.has(m.id)).map(m => (
                                    <option key={m.id} value={m.id}>{m.code} — {m.name}</option>
                                  ))}
                                </optgroup>
                                <optgroup label="📦 Other premixes / macropacks">
                                  {materials.filter(m => !currentFormulaMaterialIds.has(m.id) && isMacropackMaterial(m)).map(m => (
                                    <option key={m.id} value={m.id}>📦 {m.code} — {m.name}</option>
                                  ))}
                                </optgroup>
                                <optgroup label="🌾 All other raw materials">
                                  {materials.filter(m => !currentFormulaMaterialIds.has(m.id) && !isMacropackMaterial(m)).map(m => (
                                    <option key={m.id} value={m.id}>{m.code} — {m.name}</option>
                                  ))}
                                </optgroup>
                              </select>
                            ) : (
                              <div className="flex items-center gap-1 whitespace-nowrap">
                                <span className="text-slate-800 font-bold">{i.raw_materials?.name || 'Unknown'}</span>
                                <span className="font-mono text-[9px] text-slate-500 bg-slate-100 px-1 py-0.5 rounded">({i.raw_materials?.code})</span>
                                {typeInfo.isPremix && (
                                  <span className="inline-flex items-center gap-0.5 text-[9px] font-black text-amber-900 bg-amber-200/80 border border-amber-300 px-1.5 py-0.5 rounded-full">
                                    {typeInfo.badgeLabel}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-center">
                            <span className={`font-mono text-xs font-bold px-2 py-0.5 rounded ${
                              typeInfo.isPremix ? 'bg-amber-200 text-amber-900 font-black' : 'bg-slate-100 text-slate-700'
                            }`}>
                              {typeInfo.typeCode}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right">
                            {bomEditMode ? (
                              <input
                                type="number"
                                step="0.01"
                                value={i.quantity}
                                onChange={e => {
                                  const val = parseFloat(e.target.value) || 0;
                                  const u = [...bomEditIngs];
                                  u[idx] = { ...u[idx], quantity: val };
                                  
                                  const totalWeight = u.reduce((s, row) => s + (Number(row.quantity) || 0), 0);
                                  if (totalWeight > 0) {
                                    u.forEach(row => {
                                      row.percentage = Math.round(((Number(row.quantity) / totalWeight) * 100) * 1000) / 1000;
                                    });
                                  }
                                  setBomEditIngs(u);
                                }}
                                className="w-20 px-2 py-1 border border-slate-200 rounded text-sm focus:outline-none focus:border-blue-500 font-bold"
                              />
                            ) : (
                              <span>{i.quantity.toFixed(2)}</span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {bomEditMode ? (
                              <input type="text" value={i.unit} readOnly className="w-16 px-2 py-1 border border-slate-200 rounded text-sm focus:outline-none focus:border-blue-500" />
                            ) : (
                              <span>{i.unit}</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">
                            {bomEditMode ? (
                              <input type="number" min="0" max="100" step="0.1" value={i.percentage} onChange={e => { const u = [...bomEditIngs]; const percentage = parseFloat(e.target.value) || 0; u[idx] = { ...u[idx], percentage, quantity: Math.round((percentage / 100) * Number(selected.batch_size || 0) * 10000) / 10000 }; setBomEditIngs(u); }} className="w-16 px-2 py-1 border border-teal-200 bg-teal-50/40 rounded text-sm focus:outline-none focus:border-teal-500" title="Enter percentage; quantity recalculates from the formula batch size" />
                            ) : (
                              <span>{i.percentage.toFixed(1)}%</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right text-slate-700 font-medium">${unitCost.toFixed(4)}</td>
                          <td className="px-3 py-2 text-right text-slate-700 font-semibold">${totalCost.toFixed(4)}</td>
                          <td className={`px-3 py-2 text-right font-medium ${stockStatus}`}>{currentStock.toLocaleString()}</td>
                          <td className="px-3 py-2 text-center">
                            {bomEditMode ? (
                              <input type="checkbox" checked={i.is_critical} onChange={e => { const u = [...bomEditIngs]; u[idx] = { ...u[idx], is_critical: e.target.checked }; setBomEditIngs(u); }} className="rounded border-slate-300 text-teal-600 focus:ring-teal-500" />
                            ) : (
                              <span>{i.is_critical ? <span className="text-xs font-medium text-red-600">●</span> : <span className="text-xs text-slate-300">○</span>}</span>
                            )}
                          </td>
                          {bomEditMode && (
                            <td className="px-3 py-2 text-center">
                              <button onClick={() => setBomEditIngs(bomEditIngs.filter((_, i2) => i2 !== idx))} className="p-1 text-red-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors" title="Remove ingredient">
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })}</tbody>
                  </table>
                </div>
              )}
              {detailTab === 'ingredients' && bomEditMode && (
                <div className="space-y-3 mt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-amber-50/80 border border-amber-200 rounded-xl">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={addDetailBomRow}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-white rounded-lg text-xs font-extrabold shadow-sm transition-all active:scale-95"
                      >
                        <Plus className="w-3.5 h-3.5" /> ⭐️ Add Premix / Micro-Ingredient
                      </button>
                      <button
                        onClick={addDetailBomRow}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-xs font-extrabold shadow-sm transition-all active:scale-95"
                      >
                        <Plus className="w-3.5 h-3.5" /> + Add Ingredient Line
                      </button>
                      
                      {/* Separate 100% Matrix Buttons */}
                      <button
                        type="button"
                        onClick={() => {
                          // 100% Bulk Raw Material Matrix Distribution
                          const copy = [...bomEditIngs];
                          const bulkItems = copy.filter(i => {
                            const typeInfo = getIngredientTypeCode(i.raw_materials?.name || '', i.raw_materials?.code || '');
                            return !typeInfo.isPremix && i.raw_material_id;
                          });
                          const totalBulkQty = bulkItems.reduce((s, i) => s + (Number(i.quantity) || 0), 0);

                          if (totalBulkQty > 0) {
                            let sumBulkPct = 0;
                            copy.forEach(i => {
                              const typeInfo = getIngredientTypeCode(i.raw_materials?.name || '', i.raw_materials?.code || '');
                              if (!typeInfo.isPremix && i.raw_material_id) {
                                const p = Math.round(((Number(i.quantity) / totalBulkQty) * 100) * 1000) / 1000;
                                i.percentage = p;
                                sumBulkPct += p;
                              }
                            });
                            // Rounding adjust on largest bulk item
                            const diff = Math.round((100 - sumBulkPct) * 1000) / 1000;
                            if (Math.abs(diff) > 0 && bulkItems.length > 0) {
                              let maxIdx = 0;
                              let maxQty = -1;
                              copy.forEach((ing, idx) => {
                                const typeInfo = getIngredientTypeCode(ing.raw_materials?.name || '', ing.raw_materials?.code || '');
                                if (!typeInfo.isPremix && Number(ing.quantity) > maxQty) {
                                  maxQty = Number(ing.quantity);
                                  maxIdx = idx;
                                }
                              });
                              copy[maxIdx].percentage = Math.round((copy[maxIdx].percentage + diff) * 1000) / 1000;
                            }
                            setBomEditIngs(copy);
                            setToastMessage("📦 Bulk Raw Materials normalized to 100% Bulk Matrix!");
                            setTimeout(() => setToastMessage(null), 3000);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-emerald-100 hover:bg-emerald-200 text-emerald-800 border border-emerald-300 rounded-lg text-xs font-bold transition-all active:scale-95"
                        title="Calculate Bulk Ingredients Matrix to sum to 100%"
                      >
                        📦 100% Bulk Matrix
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          // 100% Total Batch Matrix Distribution (Bulk + Premix)
                          const copy = [...bomEditIngs];
                          const totalQty = copy.reduce((s, i) => s + (Number(i.quantity) || 0), 0);

                          if (totalQty > 0) {
                            let sumPct = 0;
                            copy.forEach(i => {
                              if (i.raw_material_id) {
                                const p = Math.round(((Number(i.quantity) / totalQty) * 100) * 1000) / 1000;
                                i.percentage = p;
                                sumPct += p;
                              }
                            });
                            const diff = Math.round((100 - sumPct) * 1000) / 1000;
                            if (Math.abs(diff) > 0 && copy.length > 0) {
                              let maxIdx = 0;
                              let maxQty = -1;
                              copy.forEach((ing, idx) => {
                                if (Number(ing.quantity) > maxQty) {
                                  maxQty = Number(ing.quantity);
                                  maxIdx = idx;
                                }
                              });
                              copy[maxIdx].percentage = Math.round((copy[maxIdx].percentage + diff) * 1000) / 1000;
                            }
                            setBomEditIngs(copy);
                            setToastMessage("⚡ All ingredients (Bulk + Premix) normalized to 100% Total Matrix!");
                            setTimeout(() => setToastMessage(null), 3000);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-sky-100 hover:bg-sky-200 text-sky-800 border border-sky-300 rounded-lg text-xs font-bold transition-all active:scale-95"
                        title="Calculate All Ingredients (Bulk + Premix) to sum to 100%"
                      >
                        ⚡ 100% Total Matrix
                      </button>
                    </div>
                    <div className="text-xs text-amber-900 font-bold">
                      BOM Lines: {bomEditIngs.length} | Total Weight: {bomEditIngs.reduce((s, i) => s + (Number(i.quantity) || 0), 0).toLocaleString()} kg
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                    <button onClick={() => setBomEditMode(false)} className="px-3 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors">Cancel</button>
                    <button onClick={saveBomEdits} disabled={saving} className="px-4 py-2 text-xs font-extrabold text-white bg-teal-600 hover:bg-teal-700 rounded-lg transition-all shadow-md disabled:opacity-50">{saving ? 'Saving...' : 'Save BOM Changes'}</button>
                  </div>
                </div>
              )}

              {/* Packaging Tab */}
              {detailTab === 'packaging' && (
                <div className="space-y-3">
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <strong>Linked product:</strong> {selected.code} — {selected.name}. Packaging below belongs only to this formula and is calculated from its standard {selected.batch_size.toLocaleString()} {selected.batch_unit} batch.
                  </div>
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200">
                        <tr>
                          <th className="px-3 py-2 text-left font-medium text-slate-600">Item Code</th>
                          <th className="px-3 py-2 text-left font-medium text-slate-600">Description</th>
                          <th className="px-3 py-2 text-right font-medium text-slate-600">Qty / Tonne</th>
                          <th className="px-3 py-2 text-right font-medium text-slate-600">Expected / Formula Batch</th>
                          <th className="px-3 py-2 text-left font-medium text-slate-600">Unit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {detailPkgItems.length === 0 ? (
                          <tr><td colSpan={5} className="px-3 py-4 text-center text-slate-400">No packaging items defined for this formulation</td></tr>
                        ) : detailPkgItems.map(item => (
                          <tr key={item.id} className="hover:bg-slate-50">
                            <td className="px-3 py-2 font-mono text-slate-700">{item.item_code}</td>
                            <td className="px-3 py-2 text-slate-600">{item.description}</td>
                            <td className="px-3 py-2 text-right tabular-nums text-slate-800">{Number(item.expected_qty_per_tonne).toFixed(4)}</td>
                            <td className="px-3 py-2 text-right tabular-nums font-semibold text-teal-700">{((Number(item.expected_qty_per_tonne || 0) / 1000) * Number(selected.batch_size || 0)).toFixed(4)}</td>
                            <td className="px-3 py-2 text-slate-500">{item.unit}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-slate-600">Add Packaging Item</p>
                    <select
                      defaultValue=""
                      onChange={(e) => {
                        const selectedMat = materials.find((m) => m.code.toUpperCase() === e.target.value.toUpperCase());
                        if (!selectedMat) return;
                        const codeEl = document.getElementById('fpkg-code') as HTMLInputElement | null;
                        const descEl = document.getElementById('fpkg-desc') as HTMLInputElement | null;
                        const qtyEl = document.getElementById('fpkg-qty') as HTMLInputElement | null;
                        const unitEl = document.getElementById('fpkg-unit') as HTMLInputElement | null;
                        if (codeEl) codeEl.value = selectedMat.code;
                        if (descEl) descEl.value = selectedMat.name;
                        const kgMatch = `${selectedMat.name} ${selectedMat.code}`.match(/\b(90|50|40|25|20|10|8|5)\s*kg\b|(90|50|40|25|20|10|0?5)$/i);
                        const bagKg = kgMatch ? Number(kgMatch[1] || kgMatch[2]) : 0;
                        if (qtyEl && bagKg > 0) qtyEl.value = String(Math.round((1000 / bagKg) * 100) / 100);
                        if (unitEl) unitEl.value = 'units';
                      }}
                      className="w-full border border-teal-300 bg-teal-50/40 rounded px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                    >
                      <option value="">Quick pick Sage packaging SKU (e.g. PLD0050, PAL0050, PAS0050)...</option>
                      {materials
                        .filter((m) => {
                          const code = String(m.code || '').trim().toUpperCase();
                          const name = String(m.name || '').toLowerCase();
                          return code !== 'PARA500' && (m.category === 'packaging' || name.includes('packaging') || name.includes('packadging') || /^(?:PA|PLD|PGC|PIP|GEP)/.test(code));
                        })
                        .sort((a, b) => a.code.localeCompare(b.code))
                        .map((m) => (
                          <option key={m.id} value={m.code}>
                            {m.code} — {m.name}
                          </option>
                        ))}
                    </select>
                    <div className="flex items-center gap-2">
                      <input placeholder="Code" className="w-24 border border-slate-300 rounded px-2 py-1 text-xs" id="fpkg-code" />
                      <input placeholder="Description" className="flex-1 border border-slate-300 rounded px-2 py-1 text-xs" id="fpkg-desc" />
                      <input placeholder="Qty/tonne" type="number" className="w-24 border border-slate-300 rounded px-2 py-1 text-xs text-right" id="fpkg-qty" />
                      <input placeholder="Unit" className="w-16 border border-slate-300 rounded px-2 py-1 text-xs" id="fpkg-unit" defaultValue="units" />
                      <button type="button" onClick={async () => {
                        const code = (document.getElementById('fpkg-code') as HTMLInputElement)?.value.trim();
                        const desc = (document.getElementById('fpkg-desc') as HTMLInputElement)?.value.trim();
                        const qty = parseFloat((document.getElementById('fpkg-qty') as HTMLInputElement)?.value || '0');
                        const unit = (document.getElementById('fpkg-unit') as HTMLInputElement)?.value.trim() || 'units';
                        if (!code || !desc || !qty) { alert('Fill in Code, Description and Qty/tonne'); return; }
                        const { error } = await supabase.from('production_bom_packaging').insert({ formulation_id: selected!.id, item_code: code, description: desc, unit, expected_qty_per_tonne: qty });
                        if (error) { alert(error.message); return; }
                        const { data } = await supabase.from('production_bom_packaging').select('*').eq('formulation_id', selected!.id);
                        setDetailPkgItems(data || []);
                      }} className="px-3 py-1 bg-teal-600 text-white rounded text-xs hover:bg-teal-700">Add</button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      <Modal open={editOpen} onClose={() => setEditOpen(false)} title={editId ? `Formula ${form.code} / Version ${form.version}` : formulaStage === 'formula' ? 'Phase 1 · Create Master Formula' : 'Phase 2 · Configure Production BOM'} size="4xl" className="formula-editor" footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <button onClick={() => setEditOpen(false)} className="formula-editor-secondary-action px-3 py-2 text-sm font-medium text-slate-600 rounded-md hover:bg-slate-100">Cancel</button>
          {formulaStage === 'bom' && <button type="button" onClick={() => setFormulaStage('formula')} className="formula-editor-secondary-action px-3 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-md">← Back to Phase 1 (Formula)</button>}
          {formulaStage === 'formula' ? (
            <button
              type="button"
              onClick={() => void continueToBom()}
              disabled={saving || savingRecipeOnly || !form.name.trim()}
              className="formula-editor-primary-action inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-teal-600 rounded-md hover:bg-teal-700 disabled:opacity-50"
            >
              {(formulaSaveFeedback === 'saving' || savingRecipeOnly) && <Loader2 className="h-4 w-4 animate-spin" />}
              {formulaSaveFeedback === 'saved' && <CheckCircle2 className="h-4 w-4" />}
              {formulaSaveFeedback === 'saving' || savingRecipeOnly
                ? 'Saving Formula...'
                : formulaSaveFeedback === 'saved'
                  ? 'Formula Saved!'
                  : 'Save Formula & Continue to BOM →'}
            </button>
          ) : (
            <button onClick={handleSave} disabled={saving || !form.name.trim() || !form.code.trim()} className="formula-editor-primary-action px-4 py-2 text-sm font-semibold text-white bg-amber-600 rounded-md hover:bg-amber-700 disabled:opacity-50">{saving ? 'Saving BOM...' : 'Save Production BOM'}</button>
          )}
        </div>
      }>
        {editorError && (
          <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-900 shadow-xs">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>{editorError}</span>
            </div>
            <button
              type="button"
              onClick={() => setEditorError(null)}
              className="rounded-md p-1 text-rose-500 hover:bg-rose-100 hover:text-rose-800"
              aria-label="Dismiss error"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {formulaSaveFeedback !== 'idle' && (
          <div className={`mb-4 flex items-center gap-3 rounded-xl border px-4 py-3 text-sm font-bold shadow-xs ${
            formulaSaveFeedback === 'saved'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
              : 'border-teal-300 bg-teal-50 text-teal-900'
          }`}>
            {formulaSaveFeedback === 'saving' ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin text-teal-600 shrink-0" />
                <span>Saving formula specification...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                <span>Formula saved! Opening BOM section...</span>
              </>
            )}
          </div>
        )}
        <div className={`formula-editor-stepper rounded-xl border px-4 py-3 mb-4 ${
          formulaStage === 'formula'
            ? 'border-teal-200 bg-teal-50/60'
            : 'border-amber-300 bg-amber-50/70'
        }`}>
          <div className="formula-editor-stepper-copy">
            <span className={`inline-block rounded-full px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider mb-1 ${
              formulaStage === 'formula' ? 'bg-teal-700 text-white' : 'bg-amber-600 text-white'
            }`}>
              {formulaStage === 'formula' ? 'Phase 1 · Master Formula (Recipe Only)' : 'Phase 2 · Production BOM (Pack Size & Sage Code)'}
            </span>
            <p className="formula-editor-stepper-title">
              {formulaStage === 'formula'
                ? 'Define the base Formula Name (no kg) & Ingredient Recipe'
                : `Assign Pack Size, BOM Code & Sage Code for "${stripBagSizeFromFormulaName(form.name) || form.name}"`}
            </p>
            <p className="formula-editor-stepper-subtitle">
              {formulaStage === 'formula'
                ? 'Pick one unified formula name without bag size (e.g. Broiler Starter Crumbs). Clicking Save & Continue saves the formula first, then opens BOM.'
                : '✓ Master Formula is already saved & searchable. Pick Pack Size (50kg / 25kg / 5kg), BOM Code & Sage Code — or close safely anytime.'}
            </p>
          </div>
          <div className="formula-editor-stepper-badges" aria-label="Formula workflow progress">
            <span className={`formula-editor-step ${formulaStage === 'formula' ? 'active' : 'done'}`}>1&nbsp; Formula</span>
            <span className="formula-editor-step-arrow">›</span>
            <span className={`formula-editor-step ${formulaStage === 'bom' ? 'active' : ''}`}>2&nbsp; BOM &amp; Codes</span>
          </div>
        </div>
        {legacyBomNotice && formulaStage === 'formula' && (
          <div className="mb-5 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div>
              <p className="text-xs font-extrabold uppercase tracking-wide">Legacy BOM needs formula confirmation</p>
              <p className="mt-1 text-xs leading-5 text-amber-800">
                This existing BOM totals <strong>{legacyBomNotice.bomTotal.toFixed(2)} kg</strong>, while its batch size is <strong>{legacyBomNotice.referenceBatch.toFixed(2)} kg</strong>.
                Review the ingredient ratios above, then use <strong>Recalculate BOM from Formula</strong>. The system will scale those ratios to the batch size; the existing BOM is not changed until you save the generated result.
              </p>
            </div>
          </div>
        )}
        <div className="formula-editor-layout">
          <aside className="formula-editor-details">
          <div>
            <h4 className="formula-editor-section-title">
              {formulaStage === 'formula' ? 'Phase 1 · Formula Identity' : 'Phase 2 · BOM Variant & Sage Mapping'}
            </h4>
            <p className="formula-editor-section-help">
              {formulaStage === 'formula'
                ? 'Use one clean name without bag size (e.g. Broiler Starter Crumbs). Pack size & Sage code are configured next.'
                : 'Select the bag size (50kg, 25kg, 5kg) and set the Code & Sage Code that identify this BOM in manufacturing.'}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {formulaStage === 'formula' && (
              <div className="col-span-2 rounded-xl border border-teal-200 bg-teal-50/60 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-teal-900">
                    <FileText className="h-3.5 w-3.5 text-teal-700" />
                    Pull from Production Notice (Serial #)
                  </label>
                  {productionNotices.length > 0 && (
                    <span className="text-[10px] font-semibold text-teal-700">
                      {productionNotices.length} recent notices
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={noticeSearch}
                      onChange={(e) => {
                        setNoticeSearch(e.target.value);
                        if (!e.target.value.trim()) setNoticeLookupResults(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void searchProductionNoticeLive();
                        }
                      }}
                      placeholder="Type last 4 digits (e.g. 0061) or PN #..."
                      aria-label="Search Production Notice serial number"
                      className="w-full !pl-8 pr-3 py-2 border border-teal-300 rounded-lg text-xs font-medium bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={noticeLoading || !noticeSearch.trim()}
                    onClick={() => void searchProductionNoticeLive()}
                    className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-3 py-2 text-xs font-bold text-white hover:bg-teal-800 disabled:opacity-50 shrink-0"
                    title="Search all Production Notices in the database"
                  >
                    {noticeLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                    Find
                  </button>
                </div>

                {noticeSearch.trim().length > 0 && (
                  <div className="max-h-48 overflow-y-auto rounded-lg border border-teal-200 bg-white divide-y divide-slate-100 shadow-sm">
                    {matchingProductionNotices.length > 0 ? (
                      matchingProductionNotices.map((notice) => {
                        const itemCount = Array.isArray(notice.ingredients_snapshot) ? notice.ingredients_snapshot.length : 0;
                        return (
                          <button
                            key={notice.id}
                            type="button"
                            onClick={() => void applyProductionNotice(notice)}
                            className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left hover:bg-teal-50 transition-colors"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-teal-300">
                                  {notice.serial_number}
                                </span>
                                {notice.formulation_code && (
                                  <span className="font-mono text-[10px] font-bold text-slate-500">
                                    {notice.formulation_code}
                                  </span>
                                )}
                                <span className="text-[10px] font-semibold text-slate-400">
                                  {Number(notice.target_batch_qty || 0).toLocaleString()} kg · {itemCount} items
                                </span>
                              </div>
                              <p className="mt-0.5 truncate text-xs font-bold text-slate-800">
                                {stripBagSizeFromFormulaName(notice.formulation_name || '') || notice.formulation_name || 'Untitled Formula'}
                              </p>
                            </div>
                            <span className="shrink-0 rounded-md bg-teal-600 px-2 py-1 text-[10px] font-extrabold text-white">
                              Pull
                            </span>
                          </button>
                        );
                      })
                    ) : (
                      <div className="px-3 py-2.5 text-center text-[11px] text-slate-500">
                        {noticeLoading ? 'Searching notices...' : 'No recent match — click Find or press Enter to search full history.'}
                      </div>
                    )}
                  </div>
                )}

                {loadedNoticeBanner && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] text-emerald-900">
                    <span className="flex items-center gap-1.5 font-semibold min-w-0">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      <span className="truncate">
                        Pulled <strong>{loadedNoticeBanner.count}</strong> materials from <strong>{loadedNoticeBanner.serial}</strong> ({loadedNoticeBanner.batchSize.toLocaleString()} kg)
                        {loadedNoticeBanner.skippedCount > 0 ? ` · ${loadedNoticeBanner.skippedCount} non-RM skipped` : ''}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setLoadedNoticeBanner(null)}
                      className="rounded p-0.5 text-emerald-700 hover:bg-emerald-100"
                      aria-label="Dismiss notice banner"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {formulaStage === 'formula' && !editId && <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-600 mb-1">Pick an existing Master Formula (unified name without kg)</label>
              <input
                list="existing-formula-options"
                value={sourceFormulaSearch}
                onChange={e => {
                  const value = e.target.value;
                  setSourceFormulaSearch(value);
                  const selectedMaster = uniqueMasterFormulas.find(m => m.cleanName === value);
                  if (selectedMaster) {
                    if (selectedMaster.vaultRecord) {
                      openSavedMasterFormula(selectedMaster.vaultRecord, 'formula');
                      setSourceFormulaSearch(selectedMaster.cleanName);
                    } else {
                      handleSourceFormulaChange(selectedMaster.id);
                    }
                  } else if (!value) {
                    handleSourceFormulaChange('');
                  }
                }}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 bg-white"
                placeholder="Search unified formula (e.g. Broiler Starter Crumbs)..."
                aria-label="Search unified master formula"
              />
              <datalist id="existing-formula-options">
                {uniqueMasterFormulas.map(m => (
                  <option key={m.id} value={m.cleanName} />
                ))}
              </datalist>
              <button
                type="button"
                onClick={() => handleSourceFormulaChange('')}
                className="mt-1.5 text-left text-xs font-semibold text-slate-600 hover:text-teal-700"
              >
                Start brand-new formula
              </button>
              {sourceFormulaId && !form.name && (
                <p className="text-[11px] text-amber-700 mt-1">Loading the selected formula and its ingredient specification...</p>
              )}
            </div>}

            <div className="col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Formula Name (without bag kgs) *
              </label>
              <input
                type="text"
                value={form.name}
                onChange={e => setForm({ ...form, name: e.target.value })}
                onBlur={() => {
                  const cleaned = stripBagSizeFromFormulaName(form.name);
                  if (cleaned && cleaned !== form.name) setForm(prev => ({ ...prev, name: cleaned }));
                }}
                readOnly={formulaStage === 'bom'}
                className={`w-full px-3 py-2 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 ${
                  formulaStage === 'bom' ? 'border-slate-200 bg-slate-50 font-bold text-slate-800' : 'border-slate-200 bg-white'
                }`}
                placeholder="e.g., Broiler Starter Crumbs"
              />
            </div>

            {formulaStage === 'bom' && (
              <>
                <div className="col-span-2 rounded-xl border border-amber-200 bg-amber-50/70 p-3 space-y-2.5">
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-amber-900 mb-1.5">
                      Select Pack Size / Variant
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {PACK_SIZE_PRESETS.map(size => {
                        const active = (form.unit_size_variants[0]?.size || '').toLowerCase() === size.toLowerCase();
                        return (
                          <button
                            key={size}
                            type="button"
                            onClick={() => applyPackSizeSelection(size)}
                            className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
                              active
                                ? 'border-amber-600 bg-amber-600 text-white shadow-xs'
                                : 'border-amber-200 bg-white text-amber-900 hover:bg-amber-100'
                            }`}
                          >
                            {size}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">BOM Code *</label>
                      <input
                        type="text"
                        value={form.code}
                        onChange={e => setForm({ ...form, code: e.target.value.toUpperCase() })}
                        className="w-full px-3 py-2 border border-amber-300 bg-white rounded-lg text-sm font-mono font-bold focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-600"
                        placeholder="e.g., BSC50 or BSC25"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">Sage Code *</label>
                      <input
                        type="text"
                        value={form.sage_code}
                        onChange={e => setForm({ ...form, sage_code: e.target.value.toUpperCase() })}
                        className="w-full px-3 py-2 border border-amber-300 bg-white rounded-lg text-sm font-mono font-bold focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-600"
                        placeholder="e.g., BSC50"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Custom Bag Size (if other)</label>
                    <input
                      type="text"
                      value={form.unit_size_variants[0]?.size || ''}
                      onChange={e => {
                        const val = e.target.value;
                        if (/^\s*(\d+(?:\.\d+)?\s*kg|bulk)\s*$/i.test(val)) {
                          applyPackSizeSelection(val.trim());
                        } else {
                          const v = [...form.unit_size_variants];
                          v[0] = { ...v[0], size: val };
                          const cleanBase = (stripBagSizeFromFormulaName(form.name) || form.name).trim();
                          const trimmedVal = val.trim();
                          setForm({
                            ...form,
                            unit_size_variants: v,
                            description: cleanBase && trimmedVal ? `${cleanBase} ${trimmedVal}` : '',
                          });
                        }
                      }}
                      onBlur={e => {
                        const val = e.target.value.trim();
                        if (val && parsePackSizeKg(val)) {
                          const normalized = /^bulk$/i.test(val) ? 'Bulk' : (/kg$/i.test(val) ? val : `${val}kg`);
                          applyPackSizeSelection(normalized);
                        }
                      }}
                      className="w-full px-3 py-1.5 border border-slate-200 bg-white rounded-lg text-xs focus:outline-none focus:border-amber-600"
                      placeholder="e.g., 50kg, 25kg, 5kg"
                    />
                  </div>
                </div>
              </>
            )}
            <div><label className="block text-xs font-medium text-slate-600 mb-1">Batch Unit</label>
              <input type="text" aria-label="Batch unit" value="kg" readOnly className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500" /></div>
            <div><label className="block text-xs font-medium text-slate-600 mb-1">Batch Size (kg) *</label>
              <input type="number" aria-label="Batch Size (kg)" min="0.01" step="0.01" value={form.batch_size} onChange={e => updateReferenceBatch(e.target.value)} className="w-full px-3 py-2 border border-teal-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 bg-white" placeholder="e.g., 50 or 1000" />
              </div>
            <div><label className="block text-xs font-medium text-slate-600 mb-1">Category</label>
              <select
                value={form.category}
                onChange={e => setForm({ ...form, category: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 bg-white"
              >
                <option value="">Select a category...</option>
                {categories.map((c) => (
                  <option key={c.code} value={c.code}>{c.name}</option>
                ))}
              </select></div>
            <div><label className="block text-xs font-medium text-slate-600 mb-1">Status</label>
              <select value={form.status} onChange={e => setForm({ ...form, status: e.target.value as any })} className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 bg-white">
                <option value="draft">Draft</option><option value="active">Active</option><option value="archived">Archived</option>
              </select></div>
            {formulaStage === 'bom' && (
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-600 mb-1">Description</label>
                <input
                  type="text"
                  value={form.description}
                  onChange={e => setForm({ ...form, description: e.target.value })}
                  placeholder="Auto-fills after selecting pack size (e.g., Broiler Grower Pellets 50kg)"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500"
                />
              </div>
            )}
          </div>

          <div>
            <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Nutritional Targets</h4>
            <div className="grid grid-cols-2 gap-2">
              {[['Protein %', 'target_protein'], ['Fat %', 'target_fat'], ['Fiber %', 'target_fiber'], ['Moisture %', 'target_moisture']].map(([l, k]) => (
                <div key={k}><label className="block text-xs font-medium text-slate-600 mb-1">{l}</label>
                  <input type="number" step="0.1" value={(form as any)[k]} onChange={e => setForm({ ...form, [k]: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500" /></div>
              ))}
            </div>
          </div>
          </aside>
          <section className="formula-editor-ingredients">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h4 className="formula-editor-section-title">{formulaStage === 'formula' ? 'Formula ingredients' : 'Generated BOM'} <span className="ml-1 text-slate-400">({ings.length})</span></h4>
                <p className="formula-editor-section-help">{formulaStage === 'formula' ? 'Use the full raw-material names from the master list. The initials on the paper sheet are only shorthand.' : 'Review and adjust materials or quantities before saving the production BOM. The mass balance must still equal the batch size.'}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className={`formula-editor-metric ${formulaBatchSize > 0 && Math.abs(formulaBalanceDifference) <= 0.01 ? 'is-valid' : 'is-warning'}`}>Mass balance: {formulaIngredientTotal.toFixed(2)} / {formulaBatchSize.toFixed(2)} kg</span>
                <span className={`formula-editor-metric ${Math.abs(totalPct - 100) < 0.01 ? 'is-valid' : 'is-warning'}`}>Total: {totalPct.toFixed(1)}%</span>
                <button
                  type="button"
                  onClick={() => setIngs(prev => sortBulkFirstThenMacro(prev))}
                  className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-200 transition-colors"
                  title="Sort Bulk raw materials on top and Macro Packs / Premixes below"
                >
                  <ArrowUpDown className="w-3.5 h-3.5" /> Bulk → Macro
                </button>
                <button type="button" onClick={addIngredientRow} className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-teal-50 text-teal-700 rounded-lg hover:bg-teal-100 transition-colors"><Plus className="w-3.5 h-3.5" /> Add material</button>
              </div>
            </div>
            {countedBomLines.length > 0 && <div className="mb-3 border-l-2 border-teal-400 bg-teal-50 px-3 py-2 text-xs text-slate-700">
              <p className="font-semibold">Packaging / counted BOM lines</p>
              {countedBomLines.map((line, index) => <p key={`${line.raw_material_id}-${index}`} className="mt-1">{materials.find(material => material.id === line.raw_material_id)?.name || line.raw_material_id}: {line.quantity.toLocaleString()} {line.unit}</p>)}
            </div>}
            <div className="formula-editor-table">
            <table className="w-full text-sm table-fixed">
              <thead><tr className="border-b border-slate-200 text-left">
                <th className="pb-2 font-medium text-slate-500 text-xs w-16">Order</th><th className="pb-2 font-medium text-slate-500 text-xs">Raw Material</th><th className="pb-2 font-medium text-slate-500 text-xs w-24">Qty</th><th className="pb-2 font-medium text-slate-500 text-xs w-16">Unit</th><th className="pb-2 font-medium text-slate-500 text-xs w-20">%</th><th className="pb-2 font-medium text-slate-500 text-xs w-14">Critical</th><th className="pb-2 w-9"></th>
              </tr></thead>
              <tbody>{ings.map((ing, idx) => (
                <tr
                  key={idx}
                  data-formula-ing-row={idx}
                  draggable
                  onDragStart={() => setDragIngIdx(idx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (dragIngIdx !== null && dragIngIdx !== idx) moveIngredientRow(dragIngIdx, idx);
                    setDragIngIdx(null);
                  }}
                  onDragEnd={() => setDragIngIdx(null)}
                  className={`border-b border-slate-50 transition-colors ${
                    dragIngIdx === idx
                      ? 'bg-teal-50/70 opacity-70'
                      : highlightedIngIdx === idx
                        ? 'bg-teal-100/80 ring-1 ring-inset ring-teal-400'
                        : ''
                  }`}
                >
                  <td className="py-1.5 pr-1">
                    <div className="flex items-center gap-0.5">
                      <span className="cursor-grab text-slate-300 hover:text-slate-500" title="Drag row to reorder">
                        <GripVertical className="w-3.5 h-3.5" />
                      </span>
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveIngredientRow(idx, idx - 1)}
                        className="p-0.5 rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-25"
                        title="Move up"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === ings.length - 1}
                        onClick={() => moveIngredientRow(idx, idx + 1)}
                        className="p-0.5 rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-25"
                        title="Move down"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </div>
                  </td>
                  <td className="py-1.5 pr-2">
                    <SearchableSelect
                      value={ing.raw_material_id}
                      onChange={(val) => {
                        if (val && ings.some((row, rowIdx) => rowIdx !== idx && row.raw_material_id === val)) {
                          const dupMat = materials.find((m) => m.id === val);
                          const existingRowNum = ings.findIndex((row, rowIdx) => rowIdx !== idx && row.raw_material_id === val) + 1;
                          const msg = `${dupMat ? `${dupMat.name} (${dupMat.code})` : 'This material'} is already in this formula on row ${existingRowNum}. Update its existing quantity instead.`;
                          setEditorError(msg);
                          toast.error(msg);
                          return;
                        }
                        setEditorError(null);
                        const u = [...ings];
                        u[idx] = { ...u[idx], raw_material_id: val, unit: 'kg' };
                        setIngs(u);
                      }}
                      title="Formula Ingredient Catalogue"
                      placeholder="Search & select material..."
                      searchPlaceholder="Search material name, item code or Sage code..."
                      options={([
                        ...(draftFormulaMaterialIds.size > 0
                          ? formulaMaterials
                              .filter((m) => draftFormulaMaterialIds.has(m.id))
                              .map((m): SearchableOption => ({
                                value: m.id,
                                code: m.code,
                                label: m.name,
                                unit: m.unit || 'kg',
                                group: 'In this formula',
                              }))
                          : []),
                        ...formulaMaterials
                          .filter((m) => !draftFormulaMaterialIds.has(m.id) && !isMacropackMaterial(m))
                          .map((m): SearchableOption => ({
                            value: m.id,
                            code: m.code,
                            label: m.name,
                            unit: m.unit || 'kg',
                            group: 'Raw materials',
                          })),
                        ...formulaMaterials
                          .filter((m) => !draftFormulaMaterialIds.has(m.id) && isMacropackMaterial(m))
                          .map((m): SearchableOption => ({
                            value: m.id,
                            code: m.code,
                            label: m.name,
                            unit: m.unit || 'kg',
                            group: 'Premixes & Macro Packs',
                          })),
                      ])}
                    />
                  </td>
                  <td className="py-1.5 pr-2">
                    <input
                      type="text"
                      inputMode="decimal"
                      data-formula-qty-idx={idx}
                      value={editingIngredientQuantity === idx ? editingQtyRaw : Number(ing.quantity || 0).toFixed(2)}
                      onFocus={(e) => {
                        setEditingIngredientQuantity(idx);
                        setEditingQtyRaw(ing.quantity ? String(ing.quantity) : '');
                        const el = e.currentTarget;
                        window.requestAnimationFrame(() => el.select());
                      }}
                      onBlur={() => {
                        setEditingIngredientQuantity(null);
                        setEditingQtyRaw('');
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey) || e.key === 'ArrowDown') {
                          const next = document.querySelector<HTMLInputElement>(`input[data-formula-qty-idx="${idx + 1}"]`);
                          if (next) {
                            e.preventDefault();
                            next.focus();
                          } else if (e.key === 'Enter') {
                            e.preventDefault();
                            e.currentTarget.blur();
                          }
                        } else if ((e.key === 'Tab' && e.shiftKey) || e.key === 'ArrowUp') {
                          const prev = document.querySelector<HTMLInputElement>(`input[data-formula-qty-idx="${idx - 1}"]`);
                          if (prev) {
                            e.preventDefault();
                            prev.focus();
                          }
                        }
                      }}
                      onChange={e => {
                        const cleaned = e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
                        setEditingQtyRaw(cleaned);
                        const parsed = cleaned === '' || cleaned === '.' ? 0 : parseFloat(cleaned);
                        const u = [...ings];
                        u[idx] = { ...u[idx], quantity: Number.isFinite(parsed) ? parsed : 0 };
                        setIngs(recalculatePercentages(u, formulaBatchSize));
                      }}
                      className="w-full min-w-[84px] px-2.5 py-1.5 border border-slate-200 rounded-lg text-sm text-right font-mono font-semibold tabular-nums focus:outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
                    />
                  </td>
                  <td className="py-1.5 pr-2"><input type="text" aria-label="Ingredient unit" value="kg" readOnly className="w-full px-2 py-1.5 border border-slate-200 rounded text-sm focus:outline-none focus:border-teal-500" /></td>
                  <td className="py-1.5 pr-2"><span className="block rounded border border-slate-200 bg-slate-50 px-2 py-1.5 text-sm text-slate-700">{Number(ing.percentage || 0).toFixed(3)}%</span></td>
                  <td className="py-1.5 pr-2 text-center"><input type="checkbox" checked={ing.is_critical} onChange={e => { const u = [...ings]; u[idx] = { ...u[idx], is_critical: e.target.checked }; setIngs(u); }} className="rounded border-slate-300 text-teal-600 focus:ring-teal-500" /></td>
                  <td className="py-1.5"><button onClick={() => setIngs(ings.filter((_, i) => i !== idx))} className="p-1 text-slate-400 hover:text-red-600 transition-colors" title="Remove material"><Trash2 className="w-3.5 h-3.5" /></button></td>
                </tr>
              ))}</tbody>
            </table>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-teal-300 bg-teal-50/40 px-3 py-2.5">
              <span className="text-xs font-semibold text-slate-600">
                {ings.length} material line{ings.length === 1 ? '' : 's'} · Mass balance:{' '}
                <strong className={formulaBatchSize > 0 && Math.abs(formulaBalanceDifference) <= 0.01 ? 'text-teal-700' : 'text-amber-700'}>
                  {formulaIngredientTotal.toFixed(2)} / {formulaBatchSize.toFixed(2)} kg
                </strong>
              </span>
              <button
                type="button"
                onClick={addIngredientRow}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-teal-700 transition-colors"
              >
                <Plus className="w-4 h-4" /> Add material line
              </button>
            </div>
          </section>
        </div>
      </Modal>

      {/* Excel Formula Import Modal */}
      <Modal
        open={importModalOpen}
        onClose={() => { setImportModalOpen(false); setImportPreview([]); }}
        title="Import Formulas from Excel"
        size="xl"
        footer={
          <>
            <button type="button" onClick={downloadExcelTemplate} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 mr-auto">
              <Download className="h-3.5 w-3.5" /> Download Template
            </button>
            <button type="button" onClick={() => { setImportModalOpen(false); setImportPreview([]); }} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">
              Cancel
            </button>
            <button
              type="button"
              disabled={!importPreview.length || importingExcel}
              onClick={confirmExcelImport}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-4 py-2 text-xs font-bold text-white hover:bg-teal-700 disabled:opacity-50"
            >
              {importingExcel ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              {importingExcel ? 'Importing...' : `Import ${importPreview.length} Formula(s)`}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-4 text-xs text-teal-900">
            Upload an <code>.xlsx</code>, <code>.xls</code>, or <code>.csv</code> file with columns: <strong>FormulaCode, FormulaName, BatchSizeKg, IngredientCode, IngredientName, QtyKg</strong>. Imported formulas are saved into the <strong>Imported Formulas</strong> tab as drafts for Finance review.
          </div>
          <input
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={(e) => void handleExcelFileChange(e.target.files?.[0])}
            className="block w-full rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-700 file:mr-4 file:rounded-lg file:border-0 file:bg-slate-900 file:px-4 file:py-2 file:text-xs file:font-bold file:text-white hover:file:bg-slate-800"
          />
          {importPreview.length > 0 && (
            <div className="space-y-3 max-h-80 overflow-y-auto">
              {importPreview.map((item) => {
                const matchedCount = item.lines.filter((l) => l.matched).length;
                return (
                  <div key={item.code} className="rounded-xl border border-slate-200 p-3.5">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="font-mono text-xs font-bold text-teal-700">{item.code}</span>
                        <span className="ml-2 font-bold text-slate-900">{item.name}</span>
                      </div>
                      <span className="text-xs font-semibold text-slate-600">
                        {matchedCount}/{item.lines.length} ingredients matched
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {item.lines.map((l, idx) => (
                        <span key={idx} className={`rounded px-2 py-0.5 text-[11px] font-medium ${l.matched ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-rose-50 text-rose-700 border border-rose-200'}`}>
                          {l.name} ({l.qty} kg){!l.matched ? ' · unmatched' : ''}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
