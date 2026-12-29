// Hyperfeeds Production Costs & Product Costing Engine
// 100% Live PlantControl + Sage Data ONLY (zero hardcoded Excel prices):
//   - Raw material & packaging costs: Approved GRNs (grn_items) + RM Cost Register (rm_cost_register)
//   - Production formulas & changes: Active Formulations (formulations + formulation_ingredients + formula_production_notices)
//   - Selling prices: Live Sage Selling Prices (sage_selling_prices, Price List 30 USD)
// Follows the exact costing methodology from PRODUCT_COSTING_SHEET_1.xlsm:
//   1. Cost/kg = Cost/Tonne / 1,000
//   2. Ingredient kg per bag = (Formula kg / Total Formula kg) * Pack kg
//   3. Total Unit Cost = SUM(Ingredient kg/bag * Cost/kg) + Packaging Bag Cost
//   4. Gross Profit = Selling Price - Total Unit Cost
//   5. GP Margin % = (Selling Price - Total Unit Cost) / Selling Price * 100

export type CostSourceKind = 'GRN' | 'COST_REGISTER' | 'UNPRICED';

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
  formula_raw_qty: number;
  kg_per_tonne: number;
  inclusion_pct: number;
  cost_per_tonne_contribution: number;
  cost_per_pack: number;
  cost_share_pct: number;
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
  rm_cost_per_tonne: number;
  rm_cost_per_unit: number;
  packaging_cost_per_unit: number;
  packaging_label: string;
  packaging_source: CostSourceKind;
  total_cost_per_unit: number;
  total_cost_per_tonne: number;
  selling_price_usd: number | null;
  selling_price_source: 'SAGE_LIVE' | 'NONE';
  gross_profit_per_unit: number | null;
  gp_margin_pct: number | null;
  gross_profit_per_tonne: number | null;
  packMatrix: Array<{
    pack_kg: number;
    sku_hint: string;
    rm_cost: number;
    packaging_cost: number;
    packaging_source: CostSourceKind;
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

export function isPackagingMaterial(
  rm?: { code?: string | null; name?: string | null; unit?: string | null; category?: string | null } | null
): boolean {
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

  const explicitMatch = text.match(/\b(50|40|25|20|15|10|8|0?5)\s*kg\b/i);
  if (explicitMatch) {
    const n = Number(explicitMatch[1]);
    if (n > 0) return n;
  }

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
  if (
    t.includes('dairy') ||
    t.includes('cow') ||
    t.includes('calf') ||
    t.includes('bull') ||
    t.includes('beef') ||
    t.includes('goat') ||
    t.includes('sheep') ||
    t.includes('lamb') ||
    /^(?:dai|dcm|cal|bhm|bsum|bfam)/i.test(String(code || ''))
  ) {
    return 'Beef & Dairy';
  }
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

/** Match ONLY live PlantControl GRN / Cost Register packaging bag costs (zero hardcoded fallback) */
export function resolveLivePackagingCost(
  packKg: number,
  family: string,
  sku: string,
  formulaPackagingLine: { cost_per_unit_usd: number; name: string; source: CostSourceKind } | null,
  allMaterialCosts: ResolvedMaterialCost[]
): { cost: number; label: string; source: CostSourceKind } {
  if (formulaPackagingLine && formulaPackagingLine.cost_per_unit_usd > 0) {
    return {
      cost: formulaPackagingLine.cost_per_unit_usd,
      label: formulaPackagingLine.name,
      source: formulaPackagingLine.source,
    };
  }

  const pkgItems = allMaterialCosts.filter(
    (m) => m.is_packaging && m.source !== 'UNPRICED' && m.cost_per_unit_usd > 0
  );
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

  for (const kw of familyKeywords) {
    const exactHit = pkgItems.find(
      (p) => p.name.toLowerCase().includes(kw) && (sizeRe.test(p.name) || sizeRe.test(p.code))
    );
    if (exactHit) {
      return {
        cost: exactHit.cost_per_unit_usd,
        label: exactHit.name,
        source: exactHit.source,
      };
    }
  }

  const sizeHit = pkgItems.find((p) => sizeRe.test(p.name) || sizeRe.test(p.code));
  if (sizeHit) {
    return {
      cost: sizeHit.cost_per_unit_usd,
      label: sizeHit.name,
      source: sizeHit.source,
    };
  }

  return {
    cost: 0,
    label: `No GRN packaging cost (${packKg}kg)`,
    source: 'UNPRICED',
  };
}

/** Live Sage Selling Price lookup ONLY (List 30 USD) */
export function lookupLiveSageSellingPrice(
  sku: string,
  sagePriceMap: Map<string, number>
): { price: number | null; source: 'SAGE_LIVE' | 'NONE' } {
  const clean = sku.trim().toUpperCase();
  const candidates = [clean];
  if (/05$/.test(clean)) candidates.push(clean.replace(/05$/, '5'));
  else if (/[^0-9]5$/.test(clean)) candidates.push(clean.replace(/5$/, '05'));

  for (const c of candidates) {
    const live = sagePriceMap.get(c);
    if (live !== undefined && live > 0) {
      return { price: live, source: 'SAGE_LIVE' };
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

export function calculateFormulationCosting(params: {
  formulation: FormulationRow;
  ingredients: FormulationIngredientRow[];
  materialCostMap: Map<string, ResolvedMaterialCost>;
  allMaterialCosts: ResolvedMaterialCost[];
  sagePriceMap: Map<string, number>;
  versionCount: number;
  whatIfOverrides?: Record<string, { kgPerTonne?: number; costPerTonne?: number }>;
}): ProductCostingResult {
  const {
    formulation,
    ingredients,
    materialCostMap,
    allMaterialCosts,
    sagePriceMap,
    versionCount,
    whatIfOverrides,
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
        source_label: item.mat?.source_label || 'Pending GRN',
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
  const pkgInfo = resolveLivePackagingCost(packSizeKg, family, sku, formulaPkgLine, allMaterialCosts);
  const totalCostPerUnit = rmCostPerUnit + pkgInfo.cost;
  const bagsPerTonne = packSizeKg > 0 ? 1000 / packSizeKg : 20;
  const totalCostPerTonne = rmCostPerTonne + bagsPerTonne * pkgInfo.cost;

  const spLookup = lookupLiveSageSellingPrice(sku, sagePriceMap);
  const sellingPrice = spLookup.price;
  const grossProfitPerUnit = sellingPrice !== null ? sellingPrice - totalCostPerUnit : null;
  const gpMarginPct =
    sellingPrice !== null && sellingPrice > 0
      ? ((sellingPrice - totalCostPerUnit) / sellingPrice) * 100
      : null;
  const grossProfitPerTonne =
    grossProfitPerUnit !== null ? grossProfitPerUnit * bagsPerTonne : null;

  const packMatrix = standardPackSizes.map((pKg) => {
    const pSku = pKg === packSizeKg ? sku : buildSkuForPackSize(sku, pKg);
    const pRmCost = workingLines.reduce((s, l) => s + (l.byPack[pKg]?.cost ?? 0), 0);
    const pPkg = resolveLivePackagingCost(
      pKg,
      family,
      pSku,
      pKg === packSizeKg ? formulaPkgLine : null,
      allMaterialCosts
    );
    const pTotal = pRmCost + pPkg.cost;
    const pSp = lookupLiveSageSellingPrice(pSku, sagePriceMap).price;
    const pGp = pSp !== null ? pSp - pTotal : null;
    const pMargin = pSp !== null && pSp > 0 ? ((pSp - pTotal) / pSp) * 100 : null;
    return {
      pack_kg: pKg,
      sku_hint: pSku,
      rm_cost: pRmCost,
      packaging_cost: pPkg.cost,
      packaging_source: pPkg.source,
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
