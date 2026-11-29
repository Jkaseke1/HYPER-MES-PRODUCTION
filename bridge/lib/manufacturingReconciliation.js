function positive(value, label) {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) || Number(value) <= 0) {
    throw new Error(`Invalid ${label}.`);
  }
  return Number(value);
}

function addPackaging(lines, packaging) {
  if (!Array.isArray(packaging) || packaging.length === 0) {
    throw new Error('The order packaging snapshot is missing. Select packaging before issuing materials.');
  }
  const result = lines.map(line => ({ ...line, itemCode: line.itemCode.trim().toUpperCase() }));
  if (new Set(result.map(line => line.itemCode)).size !== result.length) throw new Error('Duplicate ingredient code in the order snapshot.');
  const seen = new Set();
  for (const bag of packaging) {
    const itemCode = String(bag.item_code || '').trim().toUpperCase();
    const quantity = positive(bag.planned_qty, 'packaging quantity');
    if (!itemCode || seen.has(itemCode)) throw new Error('Missing or duplicate packaging code.');
    seen.add(itemCode);
    const existing = result.find(line => line.itemCode === itemCode);
    if (existing) {
      if (Math.abs(existing.quantity - quantity) > 0.000001) throw new Error(`Conflicting ingredient/packaging quantities for ${itemCode}.`);
    } else {
      result.push({ itemCode, quantity, description: bag.description || itemCode });
    }
  }
  return result;
}

function reconcileIssues(expected, ledger, warehouse) {
  const physical = ledger.filter(line => Number(line.quantity) !== 0);
  const issues = physical.filter(line => Number(line.credit) > 0 && Number(line.debit) === 0);
  if (issues.length !== expected.length) throw new Error('Sage issue ledger is incomplete or duplicated. Do not repost; reconcile the original order.');
  return expected.map(line => {
    const matches = issues.filter(row => row.itemCode === line.itemCode && row.warehouse === warehouse);
    if (matches.length !== 1 || Math.abs(positive(matches[0].quantity, 'posted issue quantity') - positive(line.quantity, 'issue quantity')) > 0.000001) {
      throw new Error(`Sage issue does not match the order snapshot for ${line.itemCode}. Do not repost.`);
    }
    const row = matches[0];
    const amount = positive(row.credit, 'posted issue value');
    return { sageCode: row.itemCode, quantity: Number(row.quantity), unitCost: amount / Number(row.quantity),
      warehouseId: Number(row.warehouseId), description: line.description || row.itemCode };
  });
}

function calculateManufacturingCost(components, quantity) {
  if (!Array.isArray(components) || !components.length) throw new Error('Posted component costs are missing.');
  const units = positive(quantity, 'finished-good output units');
  const totalCost = positive(components.reduce((sum, component) => sum
    + positive(component.quantity, 'component quantity') * positive(component.unitCost, 'posted component unit cost'), 0), 'total posted component cost');
  // Preserve precision: rounding each bag's cost can leave a currency variance on larger batches.
  return { totalCost, unitCost: positive(totalCost / units, 'finished-good unit cost') };
}

function reconcileReceipt(itemCode, quantity, warehouse, ledger, expectedTotalCost) {
  const rows = ledger.filter(row => Number(row.quantity) !== 0 && Number(row.debit) > 0 && Number(row.credit) === 0);
  if (rows.length !== 1 || rows[0].itemCode !== itemCode || rows[0].warehouse !== warehouse ||
      Math.abs(positive(rows[0].quantity, 'posted receipt quantity') - positive(quantity, 'receipt quantity')) > 0.000001) {
    throw new Error('Sage finished-goods ledger is missing or does not match this order. Do not repost.');
  }
  const totalCost = positive(rows[0].debit, 'posted receipt value');
  if (expectedTotalCost !== undefined && Math.abs(totalCost - positive(expectedTotalCost, 'expected receipt value')) > 0.005000001) {
    throw new Error('Sage finished-goods receipt value differs from actual component issues. Reconcile the original posting; do not repost stock.');
  }
  return { unitCost: totalCost / quantity, totalCost, warehouseId: Number(rows[0].warehouseId) };
}

function reconcilePackagingDeclaration(packaging, declarations) {
  if (!Array.isArray(packaging) || !packaging.length || !Array.isArray(declarations) || !declarations.length) {
    throw new Error('Completion packaging declaration is missing. Record the actual packaging before completion.');
  }
  const issued = new Map();
  for (const line of packaging) {
    const code = String(line.item_code || '').trim().toUpperCase();
    if (!code || issued.has(code)) throw new Error('The issued packaging snapshot is missing or duplicated.');
    issued.set(code, positive(line.planned_qty, 'issued packaging quantity'));
  }
  const actual = new Map();
  for (const line of declarations) {
    const sku = Array.isArray(line.packaging_skus) ? line.packaging_skus[0] : line.packaging_skus;
    const code = String(sku?.sage_stock_code || '').trim().toUpperCase();
    const quantity = positive(line.bags_used, 'declared packaging quantity');
    if (!code || !Number.isInteger(quantity)) throw new Error('Actual packaging requires a Sage-linked SKU and whole bag quantities.');
    actual.set(code, (actual.get(code) || 0) + quantity);
  }
  if (actual.size !== issued.size || [...issued].some(([code, quantity]) => actual.get(code) !== quantity)) {
    throw new Error('Completion packaging differs from the packaging issued in Sage. Reconcile any changed bags before posting finished goods; no receipt was posted.');
  }
}

module.exports = { addPackaging, reconcileIssues, calculateManufacturingCost, reconcileReceipt, reconcilePackagingDeclaration };
