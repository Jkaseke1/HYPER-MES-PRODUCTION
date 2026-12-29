// Hyperfeeds Production Costs & Product Costing Engine
// Mirrors PRODUCT_COSTING_SHEET_1.xlsm formulas powered by live GRN costs,
// RM Cost Register, active Formulations (with version history), Packaging & Sage Selling Prices.

export type CostSourceKind = 'GRN' | 'COST_REGISTER' | 'EXCEL_REF' | 'UNPRICED';

export interface RawMaterialRow {
  id: string;
  code: string;
  sage_code?: string | null;
  name: string;
  unit?: string | null;
  category?: string | null;
  cost_per_unit?: number | null;
}

export interface ResolvedMaterialCost {
  raw_material_id: string;
  code: string;
  name: string;
  unit: string;
  category: string;
  is_packaging: boolean;
  /** USD per 1,000 kg for raw materials; USD per bag/unit for packaging */
  cost_per_tonne_usd: number;
  /** USD per kg for raw materials; USD per bag/unit for packaging */
  cost_per_unit_usd: number;
  source: CostSourceKind;
  source_label: string;
  effective_date: string | null;
  grn_number: string | null;
  supplier_name: string | null;
  previous_cost_per_tonne_usd: number | null;
  cost_change_pct: number | null;
}

export interface FormulationRow {
  id: string;
  code: string;
  sage_code?: string | null;
  name: string;
  version: number;
  status: string;
  category?: string | null;
  batch_size?: number | null;
  batch_unit?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
}

export interface FormulationIngredientRow {
  id: string;
  formulation_id: string;
  raw_material_id: string;
  quantity: number;
  unit?: string | null;
  percentage?: number | null;
  sort_order?: number | null;
}

export interface BomPackagingRow {
  id: string;
  formulation_id: string;
  item_code?: string | null;
  description?: string | null;
  expected_qty_per_tonne?: number | null;
}

export interface SageSellingPriceRow {
  price_list_id: number;
  price_list_name: string;
  item_code: string;
  description?: string | null;
  excl_price: number;
  incl_price: number;
  currency: string;
}

export interface FormulaNoticeRow {
  id: string;
  serial_number: string;
  formulation_id?: string | null;
  formulation_code?: string | null;
  formulation_name?: string | null;
  version?: number | null;
  previous_version?: number | null;
  is_formula_changed?: boolean | null;
  change_summary?: string | null;
  issued_by_name?: string | null;
  issued_at?: string | null;
}

export interface IngredientWorkingLine {
  raw_material_id: string;
  code: string;
  name: string;
  cost_source: CostSourceKind;
  source_label: string;
  grn_number: string | null;
  cost_per_tonne_usd: number;
  cost_per_kg_usd: number;
  /** Raw quantity entered in the formulation */
  formula_raw_qty: number;
  /** Normalized kg per 1,000 kg (1 tonne) of finished feed */
  kg_per_tonne: number;
  /** Inclusion percentage (0-100) */
  inclusion_pct: number;
  /** Cost per 1 tonne (USD) */
  cost_per_tonne_contribution: number;
  /** Cost per default pack size (USD) */
  cost_per_pack: number;
  /** Share of total RM cost (%) */
  cost_share_pct: number;
  /** Per-pack breakdown (kg and USD) for standard pack sizes */
  byPack: Record<number, { kg: number; cost: number }>;
}

export interface ProductCostingResult {
  formulation: FormulationRow;
  sku: string;
  display_name: string;
  product_family: string;
  pack_size_kg: number;
  standard_pack_sizes: number[];
  total_formula_feed_kg: number;
  ingredients: IngredientWorkingLine[];
  unpriced_ingredients: string[];
  /** Raw material cost per 1,000 kg (1 tonne) */
  rm_cost_per_tonne: number;
  /** Raw material cost for this SKU's pack size */
  rm_cost_per_unit: number;
  /** Packaging bag cost per unit */
  packaging_cost_per_unit: number;
  packaging_label: string;
  packaging_source: CostSourceKind;
  /** Total unit cost = RM cost + Packaging cost */
  total_cost_per_unit: number;
  /** Total cost per tonne including bags = RM/tonne + (1000/packKg)*bagCost */
  total_cost_per_tonne: number;
  /** Selling price from Sage List 30 (USD) */
  selling_price_usd: number | null;
  selling_price_source: 'SAGE_LIVE' | 'EXCEL_REF' | 'NONE';
  /** Gross profit per unit = SP - Total Cost */
  gross_profit_per_unit: number | null;
  /** GP Margin % = (SP - Total Cost) / SP * 100 */
  gp_margin_pct: number | null;
  /** Gross profit per tonne */
  gross_profit_per_tonne: number | null;
  /** Pack matrix for 50kg, 25kg, 10kg, 5kg */
  packMatrix: Array<{
    pack_kg: number;
    sku_hint: string;
    rm_cost: number;
    packaging_cost: number;
    total_cost: number;
    selling_price_usd: number | null;
    gross_profit: number | null;
    gp_margin_pct: number | null;
  }>;
  version_count: number;
}

export interface FormulaDiffItem {
  raw_material_id: string;
  code: string;
  name: string;
  status: 'added' | 'removed' | 'changed' | 'unchanged';
  old_kg_per_tonne: number;
  new_kg_per_tonne: number;
  delta_kg_per_tonne: number;
  cost_per_kg: number;
  delta_cost_per_tonne: number;
  delta_cost_per_pack: number;
}

// Reference costs extracted directly from PRODUCT_COSTING_SHEET_1.xlsm ("RAW MATERIALS" sheet)
// Used ONLY as a clearly labeled fallback ("Sheet Ref") when a material has no approved GRN or RM Cost Register entry yet.
export const EXCEL_REF_RM_COST_PER_TONNE: Record<string, number> = {
  'maize yellow': 400,
  'maize white': 400,
  'cotton seed': 220,
  'maize germ': 270,
  'maize grit': 190,
  'mealie meal': 270,
  'wheat bran': 250,
  'clean sweepings': 200,
  'wheat straw': 170,
  'barley straw': 170,
  'rice bran': 200,
  'maize bran': 250,
  'full fat soya meal': 800,
  'low fat soya meal': 750,
  'solvent soya': 680,
  'broiler starter premix': 4000,
  'broiler grower premix': 4000,
  'broiler gower premix': 4000,
  'broiler finisher premix': 4000,
  'layer premix': 2800,
  'dairy premix': 4000,
  'sheep premix': 990,
  'bovo': 1520,
  'beef premix': 400,
  'feed grade sulphur': 300,
  'zeatin': 16000,
  'mono calcium phosphate': 1700,
  'chicken carcass meal': 800,
  'beef carcass meal': 800,
  'limestone flour': 100,
  'limestone grit': 100,
  'sugar': 1100,
  'salt fine': 230,
  'coarse salt': 190,
  'ammonium chloride': 1080,
  'methionine': 7480,
  'magnesium oxide': 470,
  'mangesium oxide': 470,
  'calcium oxide': 170,
  'choline chloride': 1200,
  'lysine': 2920,
  'cycostat': 5510,
  'sodium salinomycin': 4640,
  'congluten': 1170,
  'sorghum stover': 230,
  'soghurm stover': 230,
  'sorghum': 310,
  'cotton seed meal': 224,
  'barley': 330,
  'hipro cotton cake': 450,
  'cotton hulls': 230,
  'sunflower meal': 300,
  'maputi': 150,
  'carophyll': 6000,
  'molasses': 170,
  'mollases': 170,
  'roast chicken flavourant': 800,
  'lucerne pellets': 650,
  'kalorie 3000': 720,
  'urea': 820,
  'thincorn': 110,
  'broiler feed recycle': 500,
  'winter block recycle': 200,
  'dog feed recycle': 500,
  'rabbit recycle': 400,
  'sheep recycle': 200,
  'beef survival recycle': 300,
  'pig recycle': 400,
  'soya beans': 600,
  'millet': 300,
  'hay bales': 164.7,
  'malt culms': 60,
};

// Reference bag/packaging costs from PRODUCT_COSTING_SHEET_1.xlsm ("RAW MATERIALS" rows 71-91)
export const EXCEL_REF_PACKAGING_BY_SIZE: Record<string, number> = {
  '50': 0.36,
  '40': 0.36,
  '25': 0.25,
  '20': 0.68,
  '15': 0.68,
  '10': 0.15,
  '8': 0.25,
  '5': 0.10,
  'pig_50': 0.45,
  'assorted_50': 0.45,
  'dog_25': 0.36,
  'dog_10': 0.33,
  'winter_block': 0.80,
  'game_block': 0.68,
};

// Reference selling prices from PRODUCT_COSTING_SHEET_1.xlsm ("FINISHED PRODUCTS" sheet)
// Only used as fallback if SKU is absent from live Sage Price List 30.
export const EXCEL_REF_SELLING_PRICES: Record<string, number> = {
  BCON50: 45, BGCON50: 43,
  BFP50: 34, BFP25: 18, BFP10: 8, BFP05: 5,
  BGP50: 35, BGP25: 18, BGP10: 8, BGP5: 5, BGP05: 5,
  BSC50: 36, BSC25: 19, BSC10: 8, BSC5: 5, BSC05: 5,
  BSG50: 30, BSG25: 17, BGF50: 29, BGF25: 17,
  BSUM50: 17, BFAM50: 19,
  LDM50: 30, LDC50: 37, LSM50: 31, LPCON50: 38, LPM50: 29, LPM25: 15,
  HDM50: 50, HDC25: 26, HDC10: 11, HDC8: 9,
  RRL05: 4, RRL10: 7, RRL25: 15, RRL50: 29,
  RRS05: 4, RRS10: 7, RRS25: 17, RRS50: 32,
  RRG05: 4, RRG10: 7, RRG25: 17, RRG50: 31,
  RBP05: 3.5, RBP10: 6, RBP25: 14, RBP50: 26,
  PCWM50: 34, PDBSM50: 29, PBSC50KG: 30, PGM50: 29, PGFM50: 29, PGFC50: 35, PBLSC50: 35,
  PHB15: 35, WIB15: 11, GB20: 11, WIB20: 11,
  CALGRO: 25, CALSTAT: 26, BHM50: 21, 'DCM-F': 21, 'DCM-C': 25, DAI50: 23,
};

export function isPackagingMaterial(rm?: { code?: string | null; name?: string | null; unit?: string | null; category?: string | null } | null): boolean {
  if (!rm) return false;
  const code = String(rm.code || '').trim().toUpperCase();
  const name = String(rm.name || '').trim().toLowerCase();
  const unit = String(rm.unit || '').trim().toLowerCase();
  const cat = String(rm.category || '').trim().toLowerCase();
  if (cat === 'packaging') return true;
  if (unit === 'units' || unit === 'unit' || unit === 'bags' || unit === 'bag' || unit === 'each') {
    if (name.includes('packag') || name.includes('bag') || /^PA|^PL|^PK|^PB/i.test(code)) return true;
  }
  if (name.includes('packaging') || name.includes('packadging')) return true;
  if (/^(?:PA[A-Z]|PLD|PLP|PLC|PLM|PKB|PBG)/i.test(code)) return true;
  return false;
}

export function detectPackSizeKg(code?: string | null, name?: string | null, batchSize?: number | null): number {
  const upperCode = String(code || '').trim().toUpperCase();
  const text = `${upperCode} ${String(name || '')}`;

  // Explicit kg pattern in name or code (e.g. "50kg", "25KG", "10kg", "5kg", "8kg", "20kg", "40kg")
  const explicitMatch = text.match(/\b(50|40|25|20|15|10|8|0?5)\s*kg\b/i);
  if (explicitMatch) {
    const n = Number(explicitMatch[1]);
    if (n > 0) return n;
  }

  // Trailing digits on SKU code (e.g. BSC50, BGP25, RRS05, HDC8, GB20, BSUM40)
  const codeMatch = upperCode.match(/^[A-Z-]+?(50|40|25|20|15|10|8|05|5)(?:KG)?$/);
  if (codeMatch) {
    const n = Number(codeMatch[1]);
    if (n > 0) return n;
  }

  if (batchSize && [5, 8, 10, 15, 20, 25, 40, 50].includes(Number(batchSize))) {
    return Number(batchSize);
  }
  return 50;
}

export function detectProductFamily(code?: string | null, name?: string | null): string {
  const t = `${String(code || '')} ${String(name || '')}`.toLowerCase();
  if (t.includes('broiler') || /^b(?:sc|gp|gc|fp|fm|sg|gf|con|gcon|fcon)/i.test(String(code || ''))) return 'Broiler';
  if (t.includes('layer') || t.includes('lyr') || /^l(?:dm|dc|sm|pm|pcon)/i.test(String(code || ''))) return 'Layer';
  if (t.includes('road runner') || /^rr[slg]/i.test(String(code || ''))) return 'Road Runner';
  if (t.includes('pig') || t.includes('sow') || t.includes('weaner') || /^p(?:gm|gfm|gfc|cwm|dbsm|bsc|blsc)/i.test(String(code || ''))) return 'Pig';
  if (t.includes('dog') || /^hd[mc]/i.test(String(code || ''))) return 'Dog Food';
  if (t.includes('rabbit') || /^rbp/i.test(String(code || ''))) return 'Rabbit';
  if (t.includes('block') || /^(?:wib|gb|phb)/i.test(String(code || ''))) return 'Blocks';
  if (t.includes('dairy') || t.includes('cow') || t.includes('calf') || t.includes('bull') || t.includes('beef') || t.includes('goat') || t.includes('sheep') || t.includes('lamb') || /^(?:dai|dcm|cal|bhm|bsum|bfam)/i.test(String(code || ''))) return 'Ruminant / Beef & Dairy';
  return 'Other Feeds';
}

export function isFinishedFeedFormulation(f: FormulationRow): boolean {
  const code = String(f.sage_code || f.code || '').trim().toUpperCase();
  const name = String(f.name || '').trim().toLowerCase();
  if (!code) return false;
  if (code.includes('MACRO') || name.includes('macro pack') || name.includes('macropack') || code.includes('MAX')) return false;
  if (name.includes('premix') || /^(?:BFP|BGP|BSP|BGF|LAP|DAP|SHP|BEP)0001$/i.test(code)) return false;
  if (code === 'FFS0001' || name.includes('full fat soya')) return false;
  return true;
}

/** Match the best live packaging bag cost for a given product family & pack size */
export function resolvePackagingCost(
  packKg: number,
  family: string,
  sku: string,
  formulaPackagingLine: { cost_per_unit_usd: number; name: string; source: CostSourceKind } | null,
  allMaterialCosts: ResolvedMaterialCost[]
): { cost: number; label: string; source: CostSourceKind } {
  // 1. If the formula itself explicitly lists a packaging bag line with a real cost, use it
  if (formulaPackagingLine && formulaPackagingLine.cost_per_unit_usd > 0) {
    return {
      cost: formulaPackagingLine.cost_per_unit_usd,
      label: formulaPackagingLine.name,
      source: formulaPackagingLine.source,
    };
  }

  // 2. Match against live GRN / Cost Register packaging items by family + bag size
  const pkgItems = allMaterialCosts.filter((m) => m.is_packaging && m.cost_per_unit_usd > 0);
  const sizeRe = new RegExp(`(?:^|\\D)0?${packKg}(?:\\s*kg|\\b)`, 'i');
  const famLower = family.toLowerCase();
  const skuUpper = sku.toUpperCase();

  const familyKeywords: string[] =
    famLower === 'broiler'
      ? skuUpper.startsWith('BCON') || skuUpper.startsWith('BGCON')
        ? ['concentrate', 'broiler']
        : skuUpper.startsWith('BFP')
          ? ['finisher', 'broiler']
          : skuUpper.startsWith('BGP') || skuUpper.startsWith('BGC')
            ? ['grower', 'broiler']
            : ['starter', 'broiler']
      : famLower === 'layer'
        ? ['layer']
        : famLower === 'road runner'
          ? ['road runner', 'roadrunner']
          : famLower === 'pig'
            ? ['pig']
            : famLower === 'dog food'
              ? ['dog']
              : famLower === 'blocks'
                ? skuUpper.startsWith('WIB')
                  ? ['winter']
                  : ['block', 'game']
                : ['assorted'];

  // Prefer GRN > COST_REGISTER > EXCEL_REF matching both keyword & bag size
  for (const kw of familyKeywords) {
    const exactHit = pkgItems.find(
      (p) =>
        p.name.toLowerCase().includes(kw) &&
        (sizeRe.test(p.name) || sizeRe.test(p.code))
    );
    if (exactHit) {
      return {
        cost: exactHit.cost_per_unit_usd,
        label: exactHit.name,
        source: exactHit.source,
      };
    }
  }

  // Any packaging bag matching the exact kg size
  const sizeHit = pkgItems.find((p) => sizeRe.test(p.name) || sizeRe.test(p.code));
  if (sizeHit) {
    return {
      cost: sizeHit.cost_per_unit_usd,
      label: sizeHit.name,
      source: sizeHit.source,
    };
  }

  // 3. Fallback to official Excel workbook bag cost
  if (famLower === 'pig' && packKg === 50) {
    return { cost: EXCEL_REF_PACKAGING_BY_SIZE.pig_50, label: 'Packaging Pig 50kg (Sheet Ref)', source: 'EXCEL_REF' };
  }
  if (famLower === 'dog food' && packKg === 25) {
    return { cost: EXCEL_REF_PACKAGING_BY_SIZE.dog_25, label: 'Packaging Dog 25kg (Sheet Ref)', source: 'EXCEL_REF' };
  }
  if (famLower === 'dog food' && packKg === 10) {
    return { cost: EXCEL_REF_PACKAGING_BY_SIZE.dog_10, label: 'Packaging Dog 10kg (Sheet Ref)', source: 'EXCEL_REF' };
  }
  if (famLower === 'blocks') {
    const isWinter = skuUpper.startsWith('WIB');
    return {
      cost: isWinter ? EXCEL_REF_PACKAGING_BY_SIZE.winter_block : EXCEL_REF_PACKAGING_BY_SIZE.game_block,
      label: isWinter ? 'Packaging Winter Block (Sheet Ref)' : 'Packaging Block (Sheet Ref)',
      source: 'EXCEL_REF',
    };
  }
  const refCost = EXCEL_REF_PACKAGING_BY_SIZE[String(packKg)] ?? 0.36;
  return {
    cost: refCost,
    label: `Packaging ${family} ${packKg}kg (Sheet Ref)`,
    source: 'EXCEL_REF',
  };
}

/** Resolve selling price for a SKU (or sibling pack size SKU like BSC50 -> BSC25) */
export function lookupSellingPrice(
  sku: string,
  sagePriceMap: Map<string, number>
): { price: number | null; source: 'SAGE_LIVE' | 'EXCEL_REF' | 'NONE' } {
  const clean = sku.trim().toUpperCase();
  const candidates = [clean];
  // Handle zero-padded 5kg variants: BSC5 <-> BSC05, BFP05 <-> BFP5
  if (/05$/.test(clean)) candidates.push(clean.replace(/05$/, '5'));
  else if (/[^0-9]5$/.test(clean)) candidates.push(clean.replace(/5$/, '05'));

  for (const c of candidates) {
    const live = sagePriceMap.get(c);
    if (live !== undefined && live > 0) {
      return { price: live, source: 'SAGE_LIVE' };
    }
  }
  for (const c of candidates) {
    const ref = EXCEL_REF_SELLING_PRICES[c];
    if (ref !== undefined && ref > 0) {
      return { price: ref, source: 'EXCEL_REF' };
    }
  }
  return { price: null, source: 'NONE' };
}

export function buildSkuForPackSize(baseSku: string, targetPackKg: number): string {
  const clean = baseSku.trim().toUpperCase();
  const stripped = clean.replace(/(?:50|40|25|20|15|10|8|05|5)(?:KG)?$/, '');
  if (!stripped || stripped === clean) return clean;
  if (targetPackKg === 5 && /^(?:BFP|RRL|RRS|RRG|RBP)/.test(stripped)) {
    return `${stripped}05`;
  }
  return `${stripped}${targetPackKg}`;
}

/** Calculate full Excel-equivalent product costing & GP margin workings for a single formulation */
export function calculateFormulationCosting(params: {
  formulation: FormulationRow;
  ingredients: FormulationIngredientRow[];
  materialCostMap: Map<string, ResolvedMaterialCost>;
  allMaterialCosts: ResolvedMaterialCost[];
  sagePriceMap: Map<string, number>;
  versionCount: number;
  /** Optional what-if overrides: raw_material_id -> { kgPerTonne?, costPerTonne? } */
  whatIfOverrides?: Record<string, { kgPerTonne?: number; costPerTonne?: number }>;
  /** Optional selling price override for this SKU */
  sellingPriceOverride?: number | null;
}): ProductCostingResult {
  const {
    formulation,
    ingredients,
    materialCostMap,
    allMaterialCosts,
    sagePriceMap,
    versionCount,
    whatIfOverrides,
    sellingPriceOverride,
  } = params;

  const sku = String(formulation.sage_code || formulation.code || '').trim().toUpperCase();
  const packSizeKg = detectPackSizeKg(sku, formulation.name, formulation.batch_size);
  const family = detectProductFamily(sku, formulation.name);
  const standardPackSizes =
    packSizeKg === 20 || packSizeKg === 15
      ? [packSizeKg]
      : packSizeKg === 8
        ? [50, 25, 10, 8]
        : [50, 25, 10, 5];

  // Separate feed ingredients from any embedded packaging rows
  let formulaPkgLine: { cost_per_unit_usd: number; name: string; source: CostSourceKind } | null = null;
  const feedRows: Array<{ row: FormulationIngredientRow; mat: ResolvedMaterialCost | undefined }> = [];

  for (const ing of ingredients) {
    const qty = Number(ing.quantity || 0);
    if (!(qty > 0)) continue;
    const mat = materialCostMap.get(ing.raw_material_id);
    if (mat?.is_packaging) {
      if (!formulaPkgLine && mat.cost_per_unit_usd > 0) {
        formulaPkgLine = {
          cost_per_unit_usd: mat.cost_per_unit_usd,
          name: mat.name,
          source: mat.source,
        };
      }
      continue;
    }
    feedRows.push({ row: ing, mat });
  }

  const rawTotalFeedKg = feedRows.reduce((s, r) => s + Number(r.row.quantity || 0), 0);
  const unpricedSet = new Set<string>();

  // First pass: normalize to 1,000 kg (1 tonne) and apply any what-if overrides
  const normalizedPre = feedRows.map(({ row, mat }) => {
    const rawQty = Number(row.quantity || 0);
    const baseKgPerTonne = rawTotalFeedKg > 0 ? (rawQty / rawTotalFeedKg) * 1000 : 0;
    const override = whatIfOverrides?.[row.raw_material_id];
    const kgPerTonne = override?.kgPerTonne !== undefined ? Math.max(0, override.kgPerTonne) : baseKgPerTonne;
    const baseCostPerTonne = mat?.cost_per_tonne_usd ?? 0;
    const costPerTonne = override?.costPerTonne !== undefined ? Math.max(0, override.costPerTonne) : baseCostPerTonne;
    const costPerKg = costPerTonne / 1000;
    if (!(costPerTonne > 0)) {
      unpricedSet.add(mat?.name || row.raw_material_id);
    }
    return { row, mat, rawQty, kgPerTonne, costPerTonne, costPerKg };
  });

  const effectiveTonneMass = normalizedPre.reduce((s, x) => s + x.kgPerTonne, 0) || 1000;
  const rmCostPerTonne = normalizedPre.reduce((s, x) => s + x.kgPerTonne * x.costPerKg, 0);

  const workingLines: IngredientWorkingLine[] = normalizedPre
    .map((item) => {
      const inclusionPct = effectiveTonneMass > 0 ? (item.kgPerTonne / effectiveTonneMass) * 100 : 0;
      const costPerTonneContrib = item.kgPerTonne * item.costPerKg;
      const byPack: Record<number, { kg: number; cost: number }> = {};
      for (const p of Array.from(new Set([...standardPackSizes, packSizeKg]))) {
        const kg = (item.kgPerTonne / effectiveTonneMass) * p;
        byPack[p] = { kg, cost: kg * item.costPerKg };
      }
      const costPerPack = byPack[packSizeKg]?.cost ?? 0;
      const costSharePct = rmCostPerTonne > 0 ? (costPerTonneContrib / rmCostPerTonne) * 100 : 0;

      return {
        raw_material_id: item.row.raw_material_id,
        code: item.mat?.code || 'RM',
        name: item.mat?.name || 'Unknown Material',
        cost_source: item.mat?.source || 'UNPRICED',
        source_label: item.mat?.source_label || 'Unpriced',
        grn_number: item.mat?.grn_number || null,
        cost_per_tonne_usd: item.costPerTonne,
        cost_per_kg_usd: item.costPerKg,
        formula_raw_qty: item.rawQty,
        kg_per_tonne: item.kgPerTonne,
        inclusion_pct: inclusionPct,
        cost_per_tonne_contribution: costPerTonneContrib,
        cost_per_pack: costPerPack,
        cost_share_pct: costSharePct,
        byPack,
      };
    })
    .sort((a, b) => b.cost_per_tonne_contribution - a.cost_per_tonne_contribution);

  const rmCostPerUnit = workingLines.reduce((s, l) => s + l.cost_per_pack, 0);
  const pkgInfo = resolvePackagingCost(packSizeKg, family, sku, formulaPkgLine, allMaterialCosts);
  const totalCostPerUnit = rmCostPerUnit + pkgInfo.cost;
  const bagsPerTonne = packSizeKg > 0 ? 1000 / packSizeKg : 20;
  const totalCostPerTonne = rmCostPerTonne + bagsPerTonne * pkgInfo.cost;

  const spLookup = lookupSellingPrice(sku, sagePriceMap);
  const sellingPrice =
    sellingPriceOverride !== undefined && sellingPriceOverride !== null && sellingPriceOverride > 0
      ? sellingPriceOverride
      : spLookup.price;
  const grossProfitPerUnit = sellingPrice !== null ? sellingPrice - totalCostPerUnit : null;
  const gpMarginPct =
    sellingPrice !== null && sellingPrice > 0
      ? ((sellingPrice - totalCostPerUnit) / sellingPrice) * 100
      : null;
  const grossProfitPerTonne =
    grossProfitPerUnit !== null ? grossProfitPerUnit * bagsPerTonne : null;

  // Multi-pack matrix (50kg, 25kg, 10kg, 5kg) exactly like BROILER STARTER columns O, P, Q, R
  const packMatrix = standardPackSizes.map((pKg) => {
    const pSku = pKg === packSizeKg ? sku : buildSkuForPackSize(sku, pKg);
    const pRmCost = workingLines.reduce((s, l) => s + (l.byPack[pKg]?.cost ?? 0), 0);
    const pPkg = resolvePackagingCost(
      pKg,
      family,
      pSku,
      pKg === packSizeKg ? formulaPkgLine : null,
      allMaterialCosts
    );
    const pTotal = pRmCost + pPkg.cost;
    const pSp = lookupSellingPrice(pSku, sagePriceMap).price;
    const pGp = pSp !== null ? pSp - pTotal : null;
    const pMargin = pSp !== null && pSp > 0 ? ((pSp - pTotal) / pSp) * 100 : null;
    return {
      pack_kg: pKg,
      sku_hint: pSku,
      rm_cost: pRmCost,
      packaging_cost: pPkg.cost,
      total_cost: pTotal,
      selling_price_usd: pSp,
      gross_profit: pGp,
      gp_margin_pct: pMargin,
    };
  });

  const cleanName = String(formulation.name || sku).trim();
  const hasPackInName = /\b\d+\s*kg\b/i.test(cleanName);
  const displayName = hasPackInName ? cleanName : `${cleanName} ${packSizeKg}kg`;

  return {
    formulation,
    sku,
    display_name: displayName,
    product_family: family,
    pack_size_kg: packSizeKg,
    standard_pack_sizes: standardPackSizes,
    total_formula_feed_kg: rawTotalFeedKg,
    ingredients: workingLines,
    unpriced_ingredients: Array.from(unpricedSet),
    rm_cost_per_tonne: rmCostPerTonne,
    rm_cost_per_unit: rmCostPerUnit,
    packaging_cost_per_unit: pkgInfo.cost,
    packaging_label: pkgInfo.label,
    packaging_source: pkgInfo.source,
    total_cost_per_unit: totalCostPerUnit,
    total_cost_per_tonne: totalCostPerTonne,
    selling_price_usd: sellingPrice,
    selling_price_source: spLookup.source,
    gross_profit_per_unit: grossProfitPerUnit,
    gp_margin_pct: gpMarginPct,
    gross_profit_per_tonne: grossProfitPerTonne,
    packMatrix,
    version_count: versionCount,
  };
}

/** Compare two formulation versions using the same current GRN/material prices */
export function compareFormulationVersions(
  older: ProductCostingResult,
  newer: ProductCostingResult
): {
  items: FormulaDiffItem[];
  deltaCostPerTonne: number;
  deltaCostPerPack: number;
  deltaGpMarginPts: number | null;
} {
  const oldMap = new Map(older.ingredients.map((i) => [i.raw_material_id, i]));
  const newMap = new Map(newer.ingredients.map((i) => [i.raw_material_id, i]));
  const allIds = Array.from(new Set([...oldMap.keys(), ...newMap.keys()]));
  const packKg = newer.pack_size_kg || 50;

  const items: FormulaDiffItem[] = allIds
    .map((id) => {
      const o = oldMap.get(id);
      const n = newMap.get(id);
      const oldKg = o?.kg_per_tonne ?? 0;
      const newKg = n?.kg_per_tonne ?? 0;
      const deltaKg = newKg - oldKg;
      const costPerKg = n?.cost_per_kg_usd ?? o?.cost_per_kg_usd ?? 0;
      const deltaCostPerTonne = deltaKg * costPerKg;
      const deltaCostPerPack = (deltaKg / 1000) * packKg * costPerKg;

      let status: FormulaDiffItem['status'] = 'unchanged';
      if (!o && n) status = 'added';
      else if (o && !n) status = 'removed';
      else if (Math.abs(deltaKg) > 0.05) status = 'changed';

      return {
        raw_material_id: id,
        code: n?.code || o?.code || 'RM',
        name: n?.name || o?.name || 'Material',
        status,
        old_kg_per_tonne: oldKg,
        new_kg_per_tonne: newKg,
        delta_kg_per_tonne: deltaKg,
        cost_per_kg: costPerKg,
        delta_cost_per_tonne: deltaCostPerTonne,
        delta_cost_per_pack: deltaCostPerPack,
      };
    })
    .sort((a, b) => Math.abs(b.delta_cost_per_tonne) - Math.abs(a.delta_cost_per_tonne));

  const deltaCostPerTonne = newer.rm_cost_per_tonne - older.rm_cost_per_tonne;
  const deltaCostPerPack = newer.total_cost_per_unit - older.total_cost_per_unit;
  const deltaGpMarginPts =
    newer.gp_margin_pct !== null && older.gp_margin_pct !== null
      ? newer.gp_margin_pct - older.gp_margin_pct
      : null;

  return { items, deltaCostPerTonne, deltaCostPerPack, deltaGpMarginPts };
}
