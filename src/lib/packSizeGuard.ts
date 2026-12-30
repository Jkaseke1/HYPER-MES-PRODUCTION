/**
 * Hard pre-write guardrails ensuring Finished Good SKU code, Bag Unit Size (kg),
 * Packaging Bag SKU, and bag count all match BEFORE creating a Production Order
 * or issuing any material to Sage 200 Evolution WIP.
 */

const VALID_PACK_SIZES = new Set([5, 10, 15, 20, 25, 40, 50]);

/**
 * Infer expected pack size (kg/bag) from a Finished Good Sage code / code / name.
 * Examples:
 *   RRS25 -> 25, BFP50 -> 50, BSC05 -> 5, HDC10 -> 10, BFAM40 -> 40,
 *   PHB20 -> 20, CALGR050 -> 50, DCM-F50 -> 50, "Broiler Finisher 25kg" -> 25.
 */
export function inferExpectedPackSizeKg(
  code?: string | null,
  name?: string | null,
  sageKgPerUnit?: number | null
): number | null {
  if (sageKgPerUnit != null && Number.isFinite(Number(sageKgPerUnit)) && Number(sageKgPerUnit) > 1) {
    return Number(sageKgPerUnit);
  }

  const rawCode = String(code || '').trim().toUpperCase();
  if (rawCode) {
    // Explicit "50KG", "25KG", "20KG", "10KG", "5KG" in code
    const explicitKg = rawCode.match(/(?:^|[^0-9])0*(50|40|25|20|15|10|5)\s*KG\b/);
    if (explicitKg) {
      const n = Number(explicitKg[1]);
      if (VALID_PACK_SIZES.has(n)) return n;
    }
    // Trailing pack digits on SKU code (e.g. RRS25, BFP50, BSC05, CALGR050, DCM-F50)
    const trailing = rawCode.match(/[A-Z\-\s]0*(50|40|25|20|15|10|5)(?:\s*\([^)]*\))?$/);
    if (trailing) {
      const n = Number(trailing[1]);
      if (VALID_PACK_SIZES.has(n)) return n;
    }
  }

  const rawName = String(name || '').trim().toUpperCase();
  if (rawName) {
    const nameMatch = rawName.match(/(?:^|[^0-9])0*(50|40|25|20|15|10|5)\s*KG\b/);
    if (nameMatch) {
      const n = Number(nameMatch[1]);
      if (VALID_PACK_SIZES.has(n)) return n;
    }
  }

  return null;
}

/**
 * Infer bag size (kg) from a Packaging SKU code or description.
 * Examples:
 *   PARR0025 -> 25, PAF0025 -> 25, PASG0050 -> 50, "PACKAGING BROILER FINISHER 25KG" -> 25.
 */
export function inferPackagingPackSizeKg(
  pkgCode?: string | null,
  pkgDescription?: string | null
): number | null {
  const desc = String(pkgDescription || '').trim().toUpperCase();
  if (desc) {
    const m = desc.match(/(?:^|[^0-9])0*(50|40|25|20|15|10|5)\s*KG\b/);
    if (m) {
      const n = Number(m[1]);
      if (VALID_PACK_SIZES.has(n)) return n;
    }
  }

  const code = String(pkgCode || '').trim().toUpperCase();
  if (code) {
    const explicit = code.match(/(?:^|[^0-9])0*(50|40|25|20|15|10|5)\s*KG\b/);
    if (explicit) {
      const n = Number(explicit[1]);
      if (VALID_PACK_SIZES.has(n)) return n;
    }
    const trailing = code.match(/[A-Z\-]0*(50|40|25|20|15|10|5)$/);
    if (trailing) {
      const n = Number(trailing[1]);
      if (VALID_PACK_SIZES.has(n)) return n;
    }
  }

  return null;
}

export interface PackIntegrityInput {
  productCode?: string | null;
  productName?: string | null;
  unitSizeKg?: number | string | null;
  plannedQtyKg?: number | null;
  bagCount?: number | null;
  sageKgPerUnit?: number | null;
  packagingItems?: Array<{ code?: string | null; description?: string | null }>;
}

export function validateOrderPackIntegrity(input: PackIntegrityInput): string[] {
  const errors: string[] = [];
  const productCode = String(input.productCode || '').trim().toUpperCase();
  const unitSize = Number(input.unitSizeKg || 0);
  const expectedPackKg = inferExpectedPackSizeKg(productCode, input.productName, input.sageKgPerUnit);

  // 1. SKU pack size vs selected Bag Unit Size (kg)
  if (expectedPackKg && unitSize > 0 && Math.abs(expectedPackKg - unitSize) > 0.001) {
    errors.push(
      `SKU mismatch: ${productCode || input.productName || 'This product'} is a ${expectedPackKg}kg product, but Bag Unit Size is set to ${unitSize}kg. Set Bag Unit Size to ${expectedPackKg}kg or choose the matching ${unitSize}kg product SKU.`
    );
  }

  // 2. Packaging SKU pack size vs Product SKU / Bag Unit Size
  const targetKg = expectedPackKg || (unitSize > 0 ? unitSize : null);
  if (targetKg && Array.isArray(input.packagingItems)) {
    for (const pkg of input.packagingItems) {
      const pkgKg = inferPackagingPackSizeKg(pkg.code, pkg.description);
      if (pkgKg && Math.abs(pkgKg - targetKg) > 0.001) {
        errors.push(
          `Packaging mismatch: ${pkg.code || pkg.description || 'Selected bag'} is a ${pkgKg}kg bag, which does not match ${productCode || 'this product'} (${targetKg}kg). Select a ${targetKg}kg packaging SKU.`
        );
      }
    }
  }

  // 3. Bag count vs total kg at expected pack size
  const qtyKg = Number(input.plannedQtyKg || 0);
  const bags = Number(input.bagCount || 0);
  if (expectedPackKg && qtyKg > 0 && bags > 0) {
    const exactExpectedBags = qtyKg / expectedPackKg;
    if (Math.abs(exactExpectedBags - bags) > 0.01) {
      errors.push(
        `Bag count mismatch: ${qtyKg.toLocaleString()} kg of ${productCode || 'this product'} (${expectedPackKg}kg/bag) equals ${Number(exactExpectedBags.toFixed(2)).toLocaleString()} bags, not ${bags.toLocaleString()} bags.`
      );
    }
  }

  return errors;
}
