const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const exported = {};
vm.runInNewContext(
  ts.transpileModule(
    fs.readFileSync(path.resolve(__dirname, '../src/lib/sageTransportRefClassification.ts'), 'utf8'),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
      },
    },
  ).outputText,
  { exports: exported },
);

const { classifySageTransportRefGroups, sageTransportRefKey } = exported;

const rows = [
  // 1. Legitimate split invoice in same AP batch (LUL0001 / F2812)
  { id: '1', supplier_account: 'LUL0001', transaction_date: '2026-11-19', transaction_type: 'APTx', reference: 'F2812', batch_reference: 'APBR832', audit_number: '231316.0001', description: "ZIMGOLD S'MEAL FREIGHT GRV10535", debit: 0, credit: 300 },
  { id: '2', supplier_account: 'LUL0001', transaction_date: '2026-11-19', transaction_type: 'APTx', reference: 'F2812', batch_reference: 'APBR832', audit_number: '231316.0002', description: "ZIMGOLD S'MEAL FREIGHT GRV10533", debit: 0, credit: 300 },
  { id: '3', supplier_account: 'LUL0001', transaction_date: '2026-11-19', transaction_type: 'APTx', reference: 'F2812', batch_reference: 'APBR832', audit_number: '231316.0003', description: 'ZIMGOLD F/FAT FREIGHT GRV10460', debit: 0, credit: 270 },

  // 2. Posted, reversed, reposted payment (LUBL0001 / HFPR24595 -> net 1 payment)
  { id: '4', supplier_account: 'LUBL0001', transaction_date: '2026-10-12', transaction_type: 'CBAP', reference: 'HFPR24595', batch_reference: 'CBR10698', audit_number: '229761.0027', description: 'LUBLINE F/FAT FREIGHT GRV10396', debit: 300, credit: 0 },
  { id: '5', supplier_account: 'LUBL0001', transaction_date: '2026-10-12', transaction_type: 'CBAP', reference: 'HFPR24595', batch_reference: 'CBR10718', audit_number: '229918.0027', description: 'LUBLINE F/FAT FREIGHT GRV10396', debit: 0, credit: 300 },
  { id: '6', supplier_account: 'LUBL0001', transaction_date: '2026-10-12', transaction_type: 'CBAP', reference: 'HFPR24595', batch_reference: 'CBR10719', audit_number: '229919.0027', description: 'LUBLINE F/FAT FREIGHT GRV10396', debit: 300, credit: 0 },

  // 3. Potential duplicate payment (PAR0001 / HFPR24456 -> same date & amount twice)
  { id: '7', supplier_account: 'PAR0001', transaction_date: '2026-09-23', transaction_type: 'CBAP', reference: 'HFPR24456', batch_reference: 'CBR10103', audit_number: '223765.0002', description: 'PARACLETE FREIGHT', debit: 620, credit: 0 },
  { id: '8', supplier_account: 'PAR0001', transaction_date: '2026-09-23', transaction_type: 'CBAP', reference: 'HFPR24456', batch_reference: 'CBR10281', audit_number: '225321.0101', description: 'PARACLETE FREIGHT', debit: 620, credit: 0 },

  // 4. Reused payment voucher ref across different dates & amounts (SEAR0001 / HFPR23453)
  { id: '9', supplier_account: 'SEAR0001', transaction_date: '2026-09-03', transaction_type: 'CBAP', reference: 'HFPR23453', batch_reference: 'CBR09848', audit_number: '221672.0158', description: 'SEARCHCRAFT 11056/66', debit: 520, credit: 0 },
  { id: '10', supplier_account: 'SEAR0001', transaction_date: '2026-09-09', transaction_type: 'CBAP', reference: 'HFPR23453', batch_reference: 'CBR09985', audit_number: '222597.0029', description: 'SEARCHCRAFT GRV11067', debit: 260, credit: 0 },

  // 5. Repeated charge across different AP batches (LUBL0001 / 0012)
  { id: '11', supplier_account: 'LUBL0001', transaction_date: '2026-08-14', transaction_type: 'APTx', reference: '0012', batch_reference: 'APBR784', audit_number: '221638.0001', description: 'TARMOOD GRV11013/19', debit: 0, credit: 400 },
  { id: '12', supplier_account: 'LUBL0001', transaction_date: '2026-08-18', transaction_type: 'APTx', reference: '0012', batch_reference: 'APBR773', audit_number: '220933.0013', description: 'ZIMGOLD GRV11027', debit: 0, credit: 300 },

  // 6. Fully reversed payment (net 0)
  { id: '13', supplier_account: 'LUL0001', transaction_date: '2026-11-01', transaction_type: 'CBAP', reference: 'HFPR99999', batch_reference: 'CBR1', audit_number: '1.0001', description: 'TEST', debit: 150, credit: 0 },
  { id: '14', supplier_account: 'LUL0001', transaction_date: '2026-11-01', transaction_type: 'CBAP', reference: 'HFPR99999', batch_reference: 'CBR2', audit_number: '2.0001', description: 'TEST', debit: 0, credit: 150 },

  // 7. Identical description repeated inside same AP batch -> MUST stay flagged as repeated_charge!
  { id: '15', supplier_account: 'LUL0001', transaction_date: '2026-11-20', transaction_type: 'APTx', reference: 'DUP99', batch_reference: 'APBR900', audit_number: '9.0001', description: 'SAME GRV10999', debit: 0, credit: 300 },
  { id: '16', supplier_account: 'LUL0001', transaction_date: '2026-11-20', transaction_type: 'APTx', reference: 'DUP99', batch_reference: 'APBR900', audit_number: '9.0002', description: 'SAME GRV10999', debit: 0, credit: 300 },
];

const map = classifySageTransportRefGroups(rows);

const f2812 = map.get(sageTransportRefKey(rows[0]));
assert.equal(f2812.kind, 'split_invoice');
assert.equal(f2812.label, 'Split invoice (3 lines)');
assert.equal(f2812.isAlert, false);

const hfpr24595 = map.get(sageTransportRefKey(rows[3]));
assert.equal(hfpr24595.kind, 'reversed_reposted');
assert.equal(hfpr24595.isAlert, false);

const hfpr24456 = map.get(sageTransportRefKey(rows[6]));
assert.equal(hfpr24456.kind, 'duplicate_payment');
assert.equal(hfpr24456.tone, 'rose');
assert.equal(hfpr24456.isAlert, true);

const hfpr23453 = map.get(sageTransportRefKey(rows[8]));
assert.equal(hfpr23453.kind, 'reused_voucher_ref');
assert.equal(hfpr23453.tone, 'amber');
assert.equal(hfpr23453.isAlert, true);

const ref0012 = map.get(sageTransportRefKey(rows[10]));
assert.equal(ref0012.kind, 'repeated_charge');
assert.equal(ref0012.isAlert, true);

const netZero = map.get(sageTransportRefKey(rows[12]));
assert.equal(netZero.kind, 'reversed_net_zero');
assert.equal(netZero.isAlert, false);

const dupSameBatch = map.get(sageTransportRefKey(rows[14]));
assert.equal(dupSameBatch.kind, 'repeated_charge');
assert.equal(dupSameBatch.isAlert, true);

console.log('PASS: Sage transport reference classification handles split invoices, reversal/repost triples, duplicate payments, and reused refs accurately.');
