export const NON_STOCK_SAGE_CODES = new Set(['SERVICE ITEM', 'CIF0001', 'DIS0001']);

// Raw material categories that must remain visible on the Production Warehouse
// floor even if the same item is also manufactured in-house via a formulation
// (e.g. FFS0001 Full Fat Soya Meal, BGF0001 / DPR0001 premixes).
export const RAW_MATERIAL_CATEGORIES = new Set([
  'grain',
  'protein',
  'mineral',
  'vitamin',
  'additive',
]);

export interface FormulationCodeRow {
  code?: string | null;
  sage_code?: string | null;
}

export interface SagePdBalanceRow {
  raw_material_id?: string | null;
  formulation_id?: string | null;
  sage_code?: string | null;
  quantity?: number | string | null;
  last_synced_at?: string | null;
  formulations?: { name?: string | null; code?: string | null } | Array<{ name?: string | null; code?: string | null }> | null;
}

export interface ProductionRawMaterialCandidate {
  id?: string | null;
  code?: string | null;
  sage_code?: string | null;
  category?: string | null;
  hasFloorActivity?: boolean;
}

export function normalizeMaterialCode(value?: string | null): string {
  return String(value || '').trim().toUpperCase();
}

export function buildFinishedGoodExclusionSets(
  formulations: FormulationCodeRow[] | null | undefined,
  sagePdRows: SagePdBalanceRow[] | null | undefined,
): {
  finishedGoodCodes: Set<string>;
  finishedGoodRawMaterialIds: Set<string>;
} {
  const finishedGoodCodes = new Set<string>();
  const finishedGoodRawMaterialIds = new Set<string>();

  for (const formulation of formulations || []) {
    const code = normalizeMaterialCode(formulation.code);
    const sageCode = normalizeMaterialCode(formulation.sage_code);
    if (code) finishedGoodCodes.add(code);
    if (sageCode) finishedGoodCodes.add(sageCode);
  }

  for (const row of sagePdRows || []) {
    if (!row.formulation_id) continue;
    const sageCode = normalizeMaterialCode(row.sage_code);
    if (sageCode) finishedGoodCodes.add(sageCode);

    const linkedFormulation = Array.isArray(row.formulations)
      ? row.formulations[0]
      : row.formulations;
    const formCode = normalizeMaterialCode(linkedFormulation?.code);
    if (formCode) finishedGoodCodes.add(formCode);

    if (row.raw_material_id) {
      finishedGoodRawMaterialIds.add(row.raw_material_id);
    }
  }

  return { finishedGoodCodes, finishedGoodRawMaterialIds };
}

export function isExcludedFromProductionRawMaterials(
  candidate: ProductionRawMaterialCandidate,
  finishedGoodCodes: Set<string>,
  finishedGoodRawMaterialIds: Set<string>,
): boolean {
  const code = normalizeMaterialCode(candidate.code);
  const sageCode = normalizeMaterialCode(candidate.sage_code);

  if ((code && NON_STOCK_SAGE_CODES.has(code)) || (sageCode && NON_STOCK_SAGE_CODES.has(sageCode))) {
    return true;
  }

  const category = String(candidate.category || '').trim().toLowerCase();
  if (category === 'finished_good' || category === 'finished_goods') {
    return true;
  }

  // Dual-role manufactured intermediates (e.g. FFS0001 Full Fat Soya Meal) are
  // genuine raw-material ingredients and must stay visible on the PD floor.
  if (RAW_MATERIAL_CATEGORIES.has(category) || candidate.hasFloorActivity) {
    return false;
  }

  if (candidate.id && finishedGoodRawMaterialIds.has(candidate.id)) {
    return true;
  }

  if ((code && finishedGoodCodes.has(code)) || (sageCode && finishedGoodCodes.has(sageCode))) {
    return true;
  }

  return false;
}
