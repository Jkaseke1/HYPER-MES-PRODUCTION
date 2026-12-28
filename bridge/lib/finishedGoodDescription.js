const HAS_WEIGHT_OR_PACK_UNIT_RE = /\b\d+(?:\.\d+)?\s*(?:kg|g|l|ml|ds)\b/i;
const NON_FEED_CODE_PREFIX_RE = /^(?:DOC|TF|WF|LH|STR|ASHO|ASH|NIL|BIO|CLE|VIR|BRE|LIM|NDC|IFR|CRA|PA[A-Z])/i;
const FEED_PACK_KG_FROM_CODE_RE = /^[A-Z]{2,8}?(0?5|10|20|25|40|50)(?:-[A-Z0-9]+)?$/;

function extractPackSizeLabelFromCode(itemCode) {
  const code = String(itemCode || '').trim().toUpperCase();
  if (!code || NON_FEED_CODE_PREFIX_RE.test(code)) return null;
  const match = code.match(FEED_PACK_KG_FROM_CODE_RE);
  if (!match) return null;
  const kg = Number(match[1]);
  if (!Number.isFinite(kg) || kg <= 0) return null;
  return `${kg}kg`;
}

function fitWithSuffix(baseText, suffix, maxLength) {
  const limit = Number(maxLength) > 0 ? Number(maxLength) : 50;
  const cleanBase = String(baseText || '').trim();
  const cleanSuffix = String(suffix || '').trim();
  if (!cleanSuffix) return cleanBase.slice(0, limit).trim();
  const combined = cleanBase ? `${cleanBase} ${cleanSuffix}` : cleanSuffix;
  if (combined.length <= limit) return combined;
  const roomForBase = Math.max(0, limit - cleanSuffix.length - 1);
  if (roomForBase === 0) return cleanSuffix.slice(0, limit);
  return `${cleanBase.slice(0, roomForBase).trimEnd()} ${cleanSuffix}`;
}

function formatFinishedGoodDescription(rawDescription, itemCode, kgPerSageUnit = null, maxLength = 50) {
  const cleanRaw = String(rawDescription || '').trim();
  const code = String(itemCode || '').trim().toUpperCase();
  const limit = Number(maxLength) > 0 ? Number(maxLength) : 50;

  if (cleanRaw && HAS_WEIGHT_OR_PACK_UNIT_RE.test(cleanRaw)) {
    return cleanRaw.slice(0, limit).trim();
  }

  const numericKg = Number(kgPerSageUnit);
  const packLabel =
    Number.isFinite(numericKg) && numericKg > 1
      ? `${Number.isInteger(numericKg) ? numericKg : numericKg}kg`
      : extractPackSizeLabelFromCode(code);

  const base = cleanRaw || code;
  if (!packLabel) return base.slice(0, limit).trim();
  return fitWithSuffix(base, packLabel, limit);
}

module.exports = {
  extractPackSizeLabelFromCode,
  formatFinishedGoodDescription,
};
