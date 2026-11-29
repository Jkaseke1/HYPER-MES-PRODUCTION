const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

async function run({
  type = 'grn_confirmed',
  successWrite = 'ok',
  duplicateError = false,
  completionError = null,
  completionMissing = false,
  handlerError = null,
  handlerResult = {},
  nativeFinalizationError = null,
  nativeFinalizationResult = null,
  manufacturingClaim = 'claimed',
} = {}) {
  const state = { status: 'pending', writes: [], posts: 0, orderUpdates: [], finalizationCalls: 0 };
  const event = { id: 'event-1', event_type: type, reference_id: 'order-1', retry_count: 0 };
  const db = { async rpc(name, args) {
    if (name === 'claim_sage_manufacturing_attempt') {
      assert.equal(args.p_event_id, event.id);
      assert.equal(args.p_order_id, event.reference_id);
      assert.equal(args.p_event_type, event.event_type);
      if (manufacturingClaim !== 'claimed') {
        return manufacturingClaim === 'error'
          ? { data: null, error: { message: 'claim unavailable' } }
          : { data: manufacturingClaim, error: null };
      }
      if (state.status !== 'pending') return { data: 'not_pending', error: null };
      state.status = 'processing';
      return { data: 'claimed', error: null };
    }
    assert.equal(name, 'finalize_sage_manufacturing_completion');
    assert.equal(args.p_order_id, event.reference_id);
    assert.equal(args.p_event_id, event.id);
    assert.equal(args.p_sage_result.status, 'posted');
    assert.equal(args.p_sage_result.sdkStatus, 'posted');
    state.finalizationCalls++;
    if (nativeFinalizationError) return { data: null, error: nativeFinalizationError };
    if (nativeFinalizationResult) return { data: nativeFinalizationResult, error: null };
    state.status = 'success';
    return { data: { id: event.id, status: 'success' }, error: null };
  }, from(table) {
    let update, duplicate = false, statusFilter;
    const q = {
      select() { return q; }, order() { return q; }, limit() { return q; }, in() { return q; },
      eq(key, value) { if (key === 'status') statusFilter = value; return q; },
      neq() { duplicate = true; return q; },
      update(value) { update = value; if (table === 'production_orders') state.orderUpdates.push(value); return q; },
      async maybeSingle() {
        if (table === 'production_orders') {
          return { data: completionMissing ? null : { id: event.reference_id }, error: completionError };
        }
        if (table !== 'sync_log') return { data: null, error: null };
        if (statusFilter && statusFilter !== state.status) return { data: null, error: null };
        if (update.status === 'success' && successWrite !== 'ok') {
          if (successWrite === 'committed') state.status = 'success';
          return { data: null, error: { message: 'connection lost' } };
        }
        state.status = update.status || state.status;
        state.writes.push(update);
        return { data: { id: event.id }, error: null };
      },
      then(resolve, reject) {
        if (duplicate) return Promise.resolve({ data: [], error: duplicateError ? { message: 'offline' } : null }).then(resolve, reject);
        if (update) {
          if (!statusFilter || statusFilter === state.status) {
            state.status = update.status || state.status;
            state.writes.push(update);
          }
          return Promise.resolve({ data: null, error: null }).then(resolve, reject);
        }
        return Promise.resolve({ data: state.status === 'pending' ? [event] : [], error: null }).then(resolve, reject);
      },
    };
    return q;
  } };
  const context = {
    module: { exports: {} }, Date, URL,
    console: { log() {}, warn() {}, error() {} },
    process: { env: {}, on() {} },
    require(name) {
      if (name === './lib/db') return { supabase: db, DRY_RUN: false };
      if (name === './sageStockSync') return { syncSageStock: async () => ({ failures: [] }) };
      return new Proxy({}, { get: () => async () => {
        state.posts++;
        if (handlerError) throw handlerError;
        return handlerResult;
      } });
    },
  };
  const source = fs.readFileSync('bridge/bridgeWorker.js', 'utf8')
    .replace(/startWorker\(\)\.catch\(\(error\) => \{[\s\S]*?\}\);\s*$/, 'module.exports = { processPendingEvents };');
  vm.runInNewContext(source, context);
  await context.module.exports.processPendingEvents();
  return state;
}

(async () => {
  let state = await run({ successWrite: 'committed' });
  assert.equal(state.status, 'success', 'A lost response must not overwrite committed success');
  assert.equal(state.posts, 1);
  state = await run({ successWrite: 'not-committed' });
  assert.equal(state.status, 'failed');
  assert.equal(state.writes.at(-1).next_retry_at, null, 'A confirmed post must not be automatically retried');
  assert.equal(state.writes.at(-1).error_details.postingOutcomeUnknown, true);
  state = await run({ duplicateError: true });
  assert.equal(state.posts, 0, 'A failed duplicate lookup must not reach Sage');
  assert.equal(state.status, 'failed');
  state = await run({ type: 'materials_issued', handlerError: new Error('SDK unavailable') });
  assert.equal(state.writes.at(-1).next_retry_at, null, 'Manufacturing failure requires reconciliation');
  state = await run({ type: 'materials_issued', manufacturingClaim: 'reconciliation_required' });
  assert.equal(state.posts, 0, 'A blocked manufacturing claim must not reach Sage');
  state = await run({ type: 'production_completed', manufacturingClaim: 'error' });
  assert.equal(state.posts, 0, 'A missing or unavailable claim RPC must fail closed');
  state = await run({ type: 'materials_issued', manufacturingClaim: 'unexpected' });
  assert.equal(state.posts, 0, 'An unexpected claim result must fail closed');
  const documentFailure = new Error('Sage receipt may exist, but the manufacturing document requires reconciliation');
  documentFailure.postingOutcomeUnknown = true;
  state = await run({ type: 'production_completed', handlerError: documentFailure });
  assert.equal(state.status, 'failed');
  assert.equal(state.orderUpdates.length, 0, 'Document failure must not finalize the order');
  assert.equal(state.writes.at(-1).next_retry_at, null, 'Document failure must not automatically replay the receipt');
  state = await run({ type: 'production_completed', completionError: { message: 'MES unavailable' } });
  assert.equal(state.status, 'failed', 'MES completion failure must not leave the event falsely successful');
  assert.equal(state.writes.at(-1).next_retry_at, null, 'A posted completion must require reconciliation');
  state = await run({ type: 'production_completed', completionMissing: true });
  assert.equal(state.status, 'failed', 'An order outside in-progress must not be recorded as completed');
  assert.equal(state.writes.at(-1).next_retry_at, null);
  const nativeResult = { details: { nativeManufacturing: true }, sage_response: { status: 'posted' } };
  state = await run({ type: 'production_completed', handlerResult: nativeResult,
    nativeFinalizationError: { message: 'MES unavailable' } });
  assert.equal(state.finalizationCalls, 1);
  assert.equal(state.status, 'failed', 'Native MES finalization failure must require reconciliation');
  assert.equal(state.writes.at(-1).next_retry_at, null);
  state = await run({ type: 'production_completed', handlerResult: nativeResult,
    nativeFinalizationResult: { id: 'other-event', status: 'success' } });
  assert.equal(state.finalizationCalls, 1);
  assert.equal(state.status, 'failed', 'Unconfirmed native finalization event ID must require reconciliation');
  assert.equal(state.writes.at(-1).next_retry_at, null);
  state = await run({ type: 'production_completed', handlerResult: nativeResult });
  assert.equal(state.finalizationCalls, 1);
  assert.equal(state.status, 'success');
  assert.equal(state.orderUpdates.length, 0, 'Native order and event are finalized atomically by the RPC');
  const uncertain = new Error('connection lost');
  uncertain.postingOutcomeUnknown = true;
  state = await run({ type: 'grn_confirmed', handlerError: uncertain });
  assert.equal(state.writes.at(-1).next_retry_at, null, 'Uncertain GRN posting must not be automatically retried');
  assert.equal(state.writes.at(-1).error_details.postingOutcomeUnknown, true);
  state = await run({ type: 'finished_goods_transfer_to_dispatch', handlerError: uncertain });
  assert.equal(state.writes.at(-1).next_retry_at, null);
  assert.equal(state.writes.some(write => write.sage_response?.status === 'failed'), false);
  console.log('PASS: lost-success responses, duplicate lookup failures and uncertain posting outcomes. No database calls.');
})().catch(error => { console.error(error); process.exitCode = 1; });
