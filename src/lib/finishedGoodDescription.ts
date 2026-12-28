const HAS_WEIGHT_OR_PACK_UNIT_RE = /\b\d+(?:\.\d+)?\s*(?:kg|g|l|ml|ds)\b/i;

// Equipment, vet meds, and chick codes whose trailing digits are NOT bag kg weights
const NON_FEED_CODE_PREFIX_RE = /^(?:DOC|TF|WF|LH|STR|ASHO|ASH|NIL|BIO|CLE|VIR|BRE|LIM|NDC|IFR|CRA|PA[A-Z])/i;

// Standard Hyperfeeds finished-feed pack sizes at the end of SKU codes (e.g. BSC50, BGP25, BFP10, RRG05, BSUM40)
const FEED_PACK_KG_FROM_CODE_RE = /^[A-Z]{2,8}?(0?5|10|20|25|40|50)(?:-[A-Z0-9]+)?$/;

export function extractPackSizeLabelFromCode(itemCode?: string | null): string | null {
  const code = String(itemCode || '').trim().toUpperCase();
  if (!code || NON_FEED_CODE_PREFIX_RE.test(code)) return null;
  const match = code.match(FEED_PACK_KG_FROM_CODE_RE);
  if (!match) return null;
  const kg = Number(match[1]);
  if (!Number.isFinite(kg) || kg <= 0) return null;
  return `${kg}kg`;
}

export function ensurePackSizeInDescription(
  description?: string | null,
  itemCode?: string | null,
  preferredSageDescription?: string | null,
  explicitKgPerUnit?: number | null
): string {
  const cleanDesc = String(description || '').trim();
  const cleanSage = String(preferredSageDescription || '').trim();

  if (cleanDesc && HAS_WEIGHT_OR_PACK_UNIT_RE.test(cleanDesc)) {
    return cleanDesc;
  }

  if (cleanSage && HAS_WEIGHT_OR_PACK_UNIT_RE.test(cleanSage)) {
    return cleanSage;
  }

  const packLabel =
    explicitKgPerUnit && Number.isFinite(explicitKgPerUnit) && explicitKgPerUnit > 1
      ? `${Number(explicitKgPerUnit)}kg`
      : extractPackSizeLabelFromCode(itemCode);

  const base = cleanDesc || cleanSage || String(itemCode || '').trim().toUpperCase();
  if (!packLabel || !base) return base;
  if (HAS_WEIGHT_OR_PACK_UNIT_RE.test(base)) return base;
  return `${base} ${packLabel}`;
}
