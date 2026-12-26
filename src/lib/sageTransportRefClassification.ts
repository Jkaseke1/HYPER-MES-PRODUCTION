export interface SageTransportRefRow {
  id: string;
  supplier_account: string;
  transaction_date: string;
  transaction_type: 'APTx' | 'CBAP' | string;
  description: string;
  reference: string;
  batch_reference?: string | null;
  audit_number: string;
  debit: number;
  credit: number;
}

export type SageRefBadgeKind =
  | 'split_invoice'
  | 'reversed_reposted'
  | 'reversed_net_zero'
  | 'duplicate_payment'
  | 'reused_voucher_ref'
  | 'repeated_charge';

export interface SageRefClassification {
  kind: SageRefBadgeKind;
  label: string;
  detail: string;
  tone: 'slate' | 'sky' | 'amber' | 'rose';
  isAlert: boolean;
  count: number;
}

export function sageTransportRefKey(
  row: Pick<SageTransportRefRow, 'supplier_account' | 'transaction_type' | 'reference'>,
): string {
  return `${String(row.supplier_account || '').trim().toUpperCase()}|${row.transaction_type}|${String(row.reference || '').trim().toUpperCase()}`;
}

function signedAmount(row: Pick<SageTransportRefRow, 'transaction_type' | 'debit' | 'credit'>): number {
  const debit = Number(row.debit || 0);
  const credit = Number(row.credit || 0);
  return row.transaction_type === 'CBAP' ? debit - credit : credit - debit;
}

/**
 * Cancels exact offsetting positive/negative pairs (e.g. +300 and -300 from a
 * Sage cashbook reversal) and returns the remaining active (uncancelled) rows.
 */
export function filterUncancelledRows<T extends Pick<SageTransportRefRow, 'transaction_type' | 'debit' | 'credit' | 'audit_number'>>(
  group: T[],
): { activeRows: T[]; cancelledPairCount: number } {
  const sorted = [...group].sort((a, b) => String(a.audit_number || '').localeCompare(String(b.audit_number || '')));
  const positives = new Map<string, T[]>();
  const negatives = new Map<string, T[]>();
  const zeros: T[] = [];

  for (const row of sorted) {
    const net = signedAmount(row);
    const absKey = Math.abs(net).toFixed(2);
    if (Math.abs(net) <= 0.005) {
      zeros.push(row);
    } else if (net > 0) {
      positives.set(absKey, [...(positives.get(absKey) || []), row]);
    } else {
      negatives.set(absKey, [...(negatives.get(absKey) || []), row]);
    }
  }

  let cancelledPairCount = 0;
  const activeRows: T[] = [...zeros];
  const allKeys = new Set([...positives.keys(), ...negatives.keys()]);

  for (const key of allKeys) {
    const pos = positives.get(key) || [];
    const neg = negatives.get(key) || [];
    const pairs = Math.min(pos.length, neg.length);
    cancelledPairCount += pairs;
    activeRows.push(...pos.slice(pairs), ...neg.slice(pairs));
  }

  return { activeRows, cancelledPairCount };
}

export function classifySageTransportRefGroups(
  rows: SageTransportRefRow[],
): Map<string, SageRefClassification> {
  const groups = new Map<string, SageTransportRefRow[]>();
  for (const row of rows) {
    if (!String(row.reference || '').trim()) continue;
    const key = sageTransportRefKey(row);
    groups.set(key, [...(groups.get(key) || []), row]);
  }

  const classifications = new Map<string, SageRefClassification>();

  for (const [key, group] of groups.entries()) {
    if (group.length <= 1) continue;

    const type = group[0].transaction_type;
    const { activeRows, cancelledPairCount } = filterUncancelledRows(group);

    // 1. Exact Sage reversal / repost sequences (e.g. +300, -300, +300 -> 1 net row)
    if (cancelledPairCount > 0 && activeRows.length === 0) {
      classifications.set(key, {
        kind: 'reversed_net_zero',
        label: 'Reversed (net 0)',
        detail: `${group.length} Sage lines cancel out (${cancelledPairCount} reversal pair${cancelledPairCount === 1 ? '' : 's'}). Net impact is 0.00.`,
        tone: 'slate',
        isAlert: false,
        count: group.length,
      });
      continue;
    }

    if (cancelledPairCount > 0 && activeRows.length === 1) {
      const net = signedAmount(activeRows[0]);
      classifications.set(key, {
        kind: 'reversed_reposted',
        label: 'Reversed & reposted',
        detail: `Posted, reversed, and reposted in Sage (${group.length} lines; net ${net.toFixed(2)}). Not double-paid.`,
        tone: 'sky',
        isAlert: false,
        count: group.length,
      });
      continue;
    }

    // 2. Payments (CBAP) with >= 2 uncancelled net entries -> genuine review alert
    if (type === 'CBAP') {
      const amounts = new Set(activeRows.map((r) => signedAmount(r).toFixed(2)));
      const dates = new Set(activeRows.map((r) => r.transaction_date));
      const sameDateAndAmount = amounts.size === 1 && dates.size === 1;

      if (sameDateAndAmount) {
        classifications.set(key, {
          kind: 'duplicate_payment',
          label: `Duplicate payment? (${activeRows.length}×)`,
          detail: `Same date, amount, and payment reference posted ${activeRows.length} times without a reversal. Verify voucher and bank statement immediately.`,
          tone: 'rose',
          isAlert: true,
          count: activeRows.length,
        });
      } else {
        classifications.set(key, {
          kind: 'reused_voucher_ref',
          label: `Reused voucher ref (${activeRows.length}×)`,
          detail: `Payment reference appears on ${activeRows.length} separate net payments across different dates/amounts. Verify against voucher book.`,
          tone: 'amber',
          isAlert: true,
          count: activeRows.length,
        });
      }
      continue;
    }

    // 3. Supplier Charges (APTx): check if legitimate multi-GRV split invoice in one AP batch
    const batches = new Set(activeRows.map((r) => String(r.batch_reference || '').trim().toUpperCase()).filter(Boolean));
    const dates = new Set(activeRows.map((r) => r.transaction_date));
    const descriptions = new Set(
      activeRows.map((r) => String(r.description || '').trim().toUpperCase()).filter(Boolean),
    );
    const isSingleBatchDistinctLines =
      batches.size === 1 &&
      dates.size === 1 &&
      descriptions.size === activeRows.length;

    if (isSingleBatchDistinctLines) {
      classifications.set(key, {
        kind: 'split_invoice',
        label: `Split invoice (${activeRows.length} lines)`,
        detail: `Single supplier invoice split across ${activeRows.length} distinct GRV/trip lines in AP batch ${[...batches][0]}.`,
        tone: 'slate',
        isAlert: false,
        count: activeRows.length,
      });
      continue;
    }

    // 4. Repeated charge across different dates/batches or identical descriptions -> flag for review
    classifications.set(key, {
      kind: 'repeated_charge',
      label: `Repeated ref (${activeRows.length}×)`,
      detail: 'Supplier invoice reference appears across multiple AP batches or identical descriptions — verify against source invoices.',
      tone: 'amber',
      isAlert: true,
      count: activeRows.length,
    });
  }

  return classifications;
}
