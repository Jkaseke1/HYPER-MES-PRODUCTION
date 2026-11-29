import { formulaMassFactor } from './formulaUnits';

type CostMaterial = {
  unit?: string | null;
  cost_per_unit?: number | null;
  cost_per_unit_usd?: number | null;
};

export function resolveProductionUnitCost({
  lineUnit,
  material,
  costPerTonneUsd,
  counted = false,
}: {
  lineUnit?: string | null;
  material?: CostMaterial | null;
  costPerTonneUsd?: number | null;
  counted?: boolean;
}): number {
  const lineFactor = formulaMassFactor(lineUnit);
  const registeredRate = Number(costPerTonneUsd) || 0;
  if (!counted && registeredRate > 0 && lineFactor !== null) {
    return registeredRate * lineFactor / 1000;
  }

  const nativeCost = Number(material?.cost_per_unit_usd) > 0
    ? Number(material?.cost_per_unit_usd)
    : Number(material?.cost_per_unit) || 0;
  if (nativeCost <= 0) return 0;
  if (counted) return nativeCost;

  const nativeFactor = formulaMassFactor(material?.unit);
  if (lineFactor === null || nativeFactor === null) {
    return (lineUnit || 'kg').trim().toLowerCase() === (material?.unit || 'kg').trim().toLowerCase()
      ? nativeCost
      : 0;
  }
  return nativeCost * lineFactor / nativeFactor;
}

export interface SagePdCostEntry {
  averageUnitCost: number | null;
  costSyncedAt: string | null;
  costCurrency: string | null;
}

export interface PostedComponentCost {
  sageCode: string;
  description: string;
  quantity: number;
  unitCost: number;
  totalCost: number;
  warehouseId?: number | null;
}

export interface PostedSageReceiptSummary {
  companyCurrency: string | null;
  finishedGoodCode: string | null;
  quantity: number | null;
  finishedGoodsReceiptValue: number | null;
  unitCost: number | null;
  componentCostDrawn: number | null;
  documentNumber: string | null;
  documentId: number | null;
  postedAt: string | null;
}

export function normalizeVerifiedCurrency(currency?: string | null): string | null {
  const code = String(currency || '').trim().toUpperCase();
  if (!code || code === 'UNKNOWN' || code === 'UNVERIFIED') return null;
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

export function formatVerifiedCurrency(
  amount: number | null | undefined,
  currency?: string | null,
  decimals = 2
): string {
  if (amount == null || !Number.isFinite(Number(amount))) return '—';
  const num = Number(amount);
  const formatted = num.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  const verified = normalizeVerifiedCurrency(currency);
  return verified ? `${verified} ${formatted}` : `${formatted} (currency unverified)`;
}

export function extractPostedSageComponents(
  issueSyncLog?: { sage_response?: any; error_details?: any } | null,
  completionSyncLog?: { sage_response?: any; error_details?: any } | null
): { currency: string | null; components: PostedComponentCost[] } {
  const issueResp = issueSyncLog?.sage_response;
  const compResp = completionSyncLog?.sage_response;
  const rawList: any[] =
    (Array.isArray(issueResp?.components) && issueResp.components.length ? issueResp.components : null)
    || (Array.isArray(issueSyncLog?.error_details?.postedComponents) && issueSyncLog.error_details.postedComponents.length ? issueSyncLog.error_details.postedComponents : null)
    || (Array.isArray(compResp?.postedComponents) && compResp.postedComponents.length ? compResp.postedComponents : null)
    || (Array.isArray(completionSyncLog?.error_details?.postedComponents) && completionSyncLog.error_details.postedComponents.length ? completionSyncLog.error_details.postedComponents : null)
    || [];

  const currency = normalizeVerifiedCurrency(
    issueResp?.companyCurrency || compResp?.companyCurrency || null
  );

  const components: PostedComponentCost[] = rawList
    .map((c: any) => {
      const sageCode = String(c?.sageCode ?? c?.SageCode ?? c?.code ?? '').trim();
      const quantity = Number(c?.quantity ?? c?.Quantity ?? 0);
      const unitCost = Number(c?.unitCost ?? c?.UnitCost ?? 0);
      const totalCost = c?.totalCost != null
        ? Number(c.totalCost)
        : (c?.TotalCost != null ? Number(c.TotalCost) : quantity * unitCost);
      return {
        sageCode,
        description: String(c?.description ?? c?.Description ?? sageCode).trim(),
        quantity: Number.isFinite(quantity) ? quantity : 0,
        unitCost: Number.isFinite(unitCost) ? unitCost : 0,
        totalCost: Number.isFinite(totalCost) ? totalCost : 0,
        warehouseId: c?.warehouseId ?? c?.WarehouseId ?? null,
      };
    })
    .filter((c) => Boolean(c.sageCode));

  return { currency, components };
}

export function extractPostedSageReceipt(
  completionSyncLog?: { status?: string; sage_response?: any; updated_at?: string | null } | null
): PostedSageReceiptSummary | null {
  if (!completionSyncLog || completionSyncLog.status !== 'success') return null;
  const resp = completionSyncLog.sage_response;
  if (!resp || resp.finishedGoodsReceiptValue == null) return null;

  return {
    companyCurrency: normalizeVerifiedCurrency(resp.companyCurrency),
    finishedGoodCode: resp.finishedGoodCode ? String(resp.finishedGoodCode) : null,
    quantity: resp.quantity != null && Number.isFinite(Number(resp.quantity)) ? Number(resp.quantity) : null,
    finishedGoodsReceiptValue: Number.isFinite(Number(resp.finishedGoodsReceiptValue))
      ? Number(resp.finishedGoodsReceiptValue)
      : null,
    unitCost: resp.unitCost != null && Number.isFinite(Number(resp.unitCost)) ? Number(resp.unitCost) : null,
    componentCostDrawn: resp.componentCostDrawn != null && Number.isFinite(Number(resp.componentCostDrawn))
      ? Number(resp.componentCostDrawn)
      : (resp.componentValue != null && Number.isFinite(Number(resp.componentValue)) ? Number(resp.componentValue) : null),
    documentNumber: resp.document?.documentNumber ? String(resp.document.documentNumber) : null,
    documentId: resp.document?.documentId != null && Number.isFinite(Number(resp.document.documentId))
      ? Number(resp.document.documentId)
      : null,
    postedAt: completionSyncLog.updated_at || null,
  };
}
