import { supabase } from './supabase';

/**
 * Generates auto-incrementing batch numbers with audit trail
 * Format: PREFIX-YYYY-NNNNNN (e.g., DSP-2026-000001, BATCH-2026-000001)
 */

/**
 * Preview the next batch number WITHOUT incrementing the sequence in database.
 * This is used when opening modal forms so opening and closing forms without submitting
 * does NOT consume or skip sequence numbers.
 */
export async function peekBatchNumber(prefix: string): Promise<string> {
  const year = new Date().getFullYear();
  try {
    const { data } = await supabase
      .from('batch_sequences')
      .select('next_sequence')
      .eq('prefix', prefix)
      .eq('year', year)
      .maybeSingle();

    const nextSeq = data?.next_sequence || 1;
    const sequenceNumber = String(nextSeq).padStart(6, '0');
    return `${prefix}-${year}-${sequenceNumber}`;
  } catch (err) {
    console.error(`Error peeking batch number for ${prefix}:`, err);
    return `${prefix}-${year}-000001`;
  }
}

/**
 * Get the next sequential batch number for a given prefix.
 * This should ONLY be called when ACTUALLY SUBMITTING / SAVING a record into the database!
 */
export async function generateBatchNumber(prefix: string): Promise<string> {
  const year = new Date().getFullYear();

  try {
    // 1. Prefer the atomic Postgres sequence RPC so concurrent users never receive the same number
    const { data: rpcSeq, error: rpcError } = await supabase.rpc('get_next_batch_sequence', {
      p_prefix: prefix,
      p_year: year,
    });
    if (!rpcError && Number.isInteger(rpcSeq) && rpcSeq >= 2) {
      const reserved = rpcSeq - 1;
      return `${prefix}-${year}-${String(reserved).padStart(6, '0')}`;
    }

    // 2. Fallback if RPC is unavailable
    const { data } = await supabase
      .from('batch_sequences')
      .select('id, next_sequence')
      .eq('prefix', prefix)
      .eq('year', year)
      .maybeSingle();

    const currentSeq = data?.next_sequence || 1;

    if (data?.id) {
      await supabase
        .from('batch_sequences')
        .update({ next_sequence: currentSeq + 1, updated_at: new Date().toISOString() })
        .eq('id', data.id);
    } else {
      await supabase
        .from('batch_sequences')
        .insert({ prefix, year, next_sequence: currentSeq + 1 });
    }

    const sequenceNumber = String(currentSeq).padStart(6, '0');
    return `${prefix}-${year}-${sequenceNumber}`;
  } catch (err) {
    console.error('Batch number generation failed:', err);
    return `${prefix}-${year}-${Date.now().toString(36).toUpperCase()}`;
  }
}

export async function peekProductionBatchNumber(): Promise<string> {
  return peekMfpNumber();
}

export async function generateProductionBatchNumber(): Promise<string> {
  return generateMfpNumber();
}

async function getHighestUsedMfpSeq(): Promise<number> {
  try {
    const { data } = await supabase
      .from('production_orders')
      .select('batch_number')
      .ilike('batch_number', 'MFP%')
      .order('batch_number', { ascending: false })
      .limit(20);
    let maxSeq = 0;
    for (const row of data || []) {
      const m = String((row as any).batch_number || '').match(/^MFP(\d+)$/i);
      if (m) {
        const n = parseInt(m[1], 10);
        if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
      }
    }
    return maxSeq;
  } catch {
    return 0;
  }
}

async function peekMfpNumber(): Promise<string> {
  try {
    const [{ data }, highestUsed] = await Promise.all([
      supabase
        .from('batch_sequences')
        .select('next_sequence')
        .eq('prefix', 'MFP')
        .eq('year', 0)
        .maybeSingle(),
      getHighestUsedMfpSeq(),
    ]);

    const nextSeq = Math.max(Number(data?.next_sequence || 10403), highestUsed + 1);
    return `MFP${String(nextSeq).padStart(6, '0')}`;
  } catch (err) {
    console.error('Error peeking Sage MFP number:', err);
    return 'MFP010403';
  }
}

async function generateMfpNumber(): Promise<string> {
  try {
    // Reserve atomically via Postgres RPC; if batch_sequences ever lags behind an already-used
    // MFP number in production_orders, keep advancing atomically until we get an unused slot.
    for (let attempt = 0; attempt < 12; attempt++) {
      const { data, error } = await supabase.rpc('get_next_batch_sequence', { p_prefix: 'MFP', p_year: 0 });
      if (error || !Number.isInteger(data)) throw error || new Error('MFP sequence did not return a number.');
      const reservedSequence = data - 1;
      if (reservedSequence < 10403) throw new Error('Sage MFP sequence is below the verified UAT starting point.');
      const candidate = `MFP${String(reservedSequence).padStart(6, '0')}`;

      const { data: existing } = await supabase
        .from('production_orders')
        .select('id')
        .eq('batch_number', candidate)
        .maybeSingle();

      if (!existing) return candidate;
    }

    // Final safety fallback: jump directly above the highest existing MFP number
    const highestUsed = await getHighestUsedMfpSeq();
    return `MFP${String(Math.max(highestUsed + 1, 10403)).padStart(6, '0')}`;
  } catch (err) {
    console.error('Sage MFP number generation failed:', err);
    throw new Error('Could not reserve the next Sage MFP production number. Please try again.');
  }
}

export async function peekDispatchNumber(): Promise<string> {
  return peekBatchNumber('DSP');
}

export async function generateDispatchNumber(): Promise<string> {
  return generateBatchNumber('DSP');
}

export async function peekGRNNumber(): Promise<string> {
  return peekBatchNumber('GRN');
}

export async function generateGRNNumber(): Promise<string> {
  return generateBatchNumber('GRN');
}

export async function generatePONumber(): Promise<string> {
  return generateBatchNumber('PO');
}
