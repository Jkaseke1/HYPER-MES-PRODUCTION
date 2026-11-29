const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const reconciliation = require('../bridge/lib/manufacturingReconciliation');
const env = { SAGE_SDK_API_KEY: 'test', SAGE_NATIVE_MANUFACTURING_ENABLED: 'true',
  SAGE_NATIVE_MANUFACTURING_BATCHES: 'MFP019999,MFP010440', SUPABASE_URL: 'https://appyuqxetlphuxfybmus.supabase.co',
  SAGE_EXPECTED_ENVIRONMENT: 'UAT', SAGE_EXPECTED_COMPANY_DATABASE: 'Hyperfeeds 2026 UAT' };
const order = { id: '00000000-0000-4000-8000-000000000001', batch_number: 'MFP019999', planned_qty: 1000,
  actual_qty: 1000, rejected_qty: 0, status: 'in_progress', formulations: { id: 'f', name: 'UAT test', sage_code: 'UATBSG50' } };
const quantities = { MCP0001:7, MAW0001:455, WHB0001:218.2, SAS0001:3, BSP0001:2.5, LSN0001:.6, LIF0001:12, MET0001:1.4, SOS0001:250, FFS0001:50, SOD0001:.3 };
const materials = Object.entries(quantities).map(([code,actual_qty]) => ({ actual_qty, raw_materials:{code,sage_code:code,name:code} }));
const packaging = [{ item_code:'PASG0050', planned_qty:20 }];
let declaredBags = 20;
const reservations = [...Object.entries(quantities),['PASG0050',20]].map(([sage_code,quantity]) => ({
  sage_code, quantity, warehouse_id:19, company_database:'Hyperfeeds 2026 UAT',
}));
const state = { stage:'empty', drawPosts:0, completePosts:0, updates:[], failDocument:false, loseResponse:false,
  validationOverride:null, postOverride:null, postRequests:0 };
const db = { from(table) { const q = { select(columns){q.columns=columns;return q},eq(){return q},update(v){state.updates.push(v);q.updateValue=v;return q},
  async single(){const result={...order};if(!q.columns.includes('planned_qty'))delete result.planned_qty;return {data:result}}, then(resolve,reject){return Promise.resolve({data: table==='pd_warehouse_reservations'?reservations:table==='production_order_materials'?materials:table==='production_order_packaging'?packaging:table==='batch_packaging_used'?[{bags_used:declaredBags,packaging_skus:{sage_stock_code:'PASG0050'}}]:null,
    error:null}).then(resolve,reject)} };return q; } };
async function requestJson(url,body) {
  assert.equal(body.finishedGoodCode,order.formulations.sage_code); assert.equal(body.quantity,order.planned_qty/50); assert.equal(body.components.length,12);
  assert.equal(body.components.find(c=>c.sageCode==='PASG0050').quantity,packaging[0].planned_qty);
  const issue=url.includes('/native/issue/');
  assert.match(url,/\/native\/(issue|complete)\/(validate|post)$/);
  if (!issue && state.stage==='empty') throw Error('Native WIP draw is missing');
  const result = {status:'validated',stage:state.stage,environment:'UAT',companyDatabase:'Hyperfeeds 2026 UAT',processReference:body.processReference,componentValue:454.66,
    components:body.components.map(c=>({...c,unitCost:1}))};
  if(url.endsWith('/validate')){
    assert.equal(body.confirmPost,false);
    result.stage=issue ? (state.stage==='completed'?'completed':'reserved') : 'completed';
    if((issue && state.stage!=='empty') || (!issue && state.stage==='completed'))result.status='already-posted';
    return {...result,...state.validationOverride};
  }
  assert.equal(body.confirmPost,true);
  state.postRequests++;
  if(issue){if(state.stage==='empty'){state.drawPosts++;state.stage='reserved';result.status='posted';}else result.status='already-posted';}
  else if(state.stage==='completed')result.status='already-posted';
  else { if(state.failDocument)throw Error('Document failed; completion rolled back'); state.completePosts++;state.stage='completed';result.status='posted';if(state.loseResponse){state.loseResponse=false;throw Error('Response lost after commit');} }
  result.stage=state.stage;
  return {...result,...state.postOverride};
}
const modules = new Map();
function load(relative) {
  if(modules.has(relative))return modules.get(relative);
  const exports = {exports:{}};
  const dir=path.posix.dirname(relative);
  vm.runInNewContext(fs.readFileSync(path.join(root,relative),'utf8'),{module:exports,exports:exports.exports,process:{env},Date,URL,Buffer,console,
    require(name){ const resolved=path.posix.normalize(path.posix.join(dir,name))+'.js';
      if(resolved==='bridge/lib/db.js')return {supabase:db,DRY_RUN:false};
      if(resolved==='bridge/lib/manufacturingSdk.js')return {requestJson};
      if(resolved==='bridge/lib/manufacturingReconciliation.js')return reconciliation;
      if(resolved==='bridge/lib/sageProductUnits.js')return {getSageProductUnitSettings:async()=>({kgPerSageUnit:50,postingCostMode:'sage_average'}),toSageUnits:(q,k)=>q/k};
      return load(resolved);
    }},{filename:relative});modules.set(relative,exports.exports);return exports.exports;
}
(async()=>{
 const endpoint=load('bridge/lib/manufacturingEndpoint.js');
 assert.equal(endpoint.isNativeManufacturingBatch('MFP019999'),true);
 assert.equal(endpoint.isNativeManufacturingBatch('MFP010440'),true);
 assert.equal(endpoint.isNativeManufacturingBatch('MFP010436'),false);
 env.SAGE_EXPECTED_ENVIRONMENT='Production';assert.throws(()=>endpoint.isNativeManufacturingBatch('MFP019999'),/UAT/);env.SAGE_EXPECTED_ENVIRONMENT='UAT';
 const native=load('bridge/lib/nativeManufacturing.js');
 const mfp010440Order={id:'844df5c9-362b-49af-8876-eab663d1358d',batch_number:'MFP010440',planned_qty:1500};
 const mfp010440Components=[
  ['MCP0001',10.5],['MAW0001',682.5],['WHB0001',327.3],['SAS0001',4.5],['BSP0001',3.75],
  ['LSN0001',0.9],['LIF0001',18],['MET0001',2.1],['SOS0001',375],['FFS0001',75],['SOD0001',0.45],['PASG0050',30],
 ].map(([itemCode,quantity])=>({itemCode,quantity}));
 env.SAGE_NATIVE_MANUFACTURING_ORDER_ID=mfp010440Order.id;
 const scopedBody=native.nativeBody(mfp010440Order,mfp010440Components,30,'BSG50');
 assert.equal(scopedBody.processReference,'MFP010440');
 assert.equal(scopedBody.externalReference,'MES-PO-'+mfp010440Order.id);
 assert.equal(scopedBody.quantity,30);
 assert.throws(()=>native.nativeBody({...mfp010440Order,id:'00000000-0000-4000-8000-000000000001'},mfp010440Components,30,'BSG50'),/exact authorized/i);
 assert.throws(()=>native.nativeBody(mfp010440Order,mfp010440Components,20,'BSG50'),/exact authorized/i);
 delete env.SAGE_NATIVE_MANUFACTURING_ORDER_ID;
 const issue=load('bridge/goodsIssueAuto.js').handleGoodsIssue;
 const complete=load('bridge/batchCompleteAuto.js').handleBatchComplete;
 const event={reference_id:order.id,reference_type:'production_orders'};
 state.validationOverride={companyDatabase:'wrong-company'};
 await assert.rejects(issue(event),/validation identity or stage/);
 assert.equal(state.postRequests,0,'A validation for the wrong database must not reach the post endpoint');
 state.validationOverride={processReference:'wrong-reference'};
 await assert.rejects(issue(event),/validation identity or stage/);
 assert.equal(state.postRequests,0,'A validation for another order must not reach the post endpoint');
 state.validationOverride={stage:'empty'};
 await assert.rejects(issue(event),/validation identity or stage/);
 assert.equal(state.postRequests,0,'An invalid issue stage must not reach the post endpoint');
 state.validationOverride=null;
 await assert.rejects(complete(event),/WIP draw/);
 const pdEvent={...event,details:{pdWarehouseIssue:true}};
 await assert.rejects(issue(pdEvent),/requires the scoped native/);
 env.SAGE_PD_WAREHOUSE_ISSUE_ENABLED='true';
 reservations[0].quantity+=1;
 await assert.rejects(issue(pdEvent),/differ from the verified PD reservations/);
 assert.equal(state.drawPosts,0);
 reservations[0].quantity-=1;
 await issue(pdEvent);await issue(pdEvent);assert.equal(state.drawPosts,1);
 assert.equal(state.postRequests,1,'A reconciled existing issue must not be sent to post again');
 state.failDocument=true;await assert.rejects(complete(event),/rolled back/);assert.equal(state.stage,'reserved');assert.equal(state.completePosts,0);
 state.failDocument=false;state.loseResponse=true;await assert.rejects(complete(event),/Response lost/);
 await complete(event);await complete(event);assert.equal(state.completePosts,1);
 assert.equal(state.postRequests,3,'A reconciled existing completion must not be sent to post again');
 assert.equal(state.updates.length,0,'Native MES finalization belongs to the worker atomic RPC');
 packaging[0].planned_qty=21;await assert.rejects(complete(event),/packaging differs/i);packaging[0].planned_qty=20;
 assert.equal(state.drawPosts,1);assert.equal(state.completePosts,1);
 Object.assign(order,mfp010440Order,{actual_qty:1500,actual_bags:30,rejected_qty:0,formulations:{id:'f',name:'BSG50',sage_code:'BSG50'}});
 env.SAGE_NATIVE_MANUFACTURING_ORDER_ID=order.id;
 for(const material of materials)material.actual_qty*=1.5;
 packaging[0].planned_qty=30;
 declaredBags=30;
 state.stage='reserved';
 await complete({reference_id:order.id,reference_type:'production_orders'});
 assert.equal(state.completePosts,2);
 order.actual_bags=29;
 await assert.rejects(complete({reference_id:order.id,reference_type:'production_orders'}),/exact authorized/i);
 state.stage='empty';
 state.postOverride={stage:'empty'};
 await assert.rejects(native.nativeRequest('http://127.0.0.1:5092','issue',scopedBody),/posting response was not verified/);
 console.log('PASS: UAT-only routing, native WIP issue/completion handlers, missing draw, atomic document failure, lost response, packaging mismatch and idempotent retries. No database or Sage calls.');
})().catch(e=>{console.error(e);process.exitCode=1});
