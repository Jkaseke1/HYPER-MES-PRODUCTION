const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const helpers = require('../bridge/lib/manufacturingReconciliation');
const quantities = { MAW0001:520, SOS0001:275, WHB0001:105.25, FFS0001:70, BFP0001:2.5,
  MCP0001:6.5, LIF0001:12.5, SAS0001:3, MET0001:2.6, LSN0001:2.3, SOD0001:0.35 };
const materials = Object.entries(quantities).map(([code,actual_qty])=>({actual_qty,issued:true,raw_materials:{code,sage_code:code,name:code}}));
const bags = [{item_code:'PAGC0050',description:'Grower bags',planned_qty:20}];
const rawLines=materials.map(m=>({itemCode:m.raw_materials.code,quantity:m.actual_qty}));
assert.equal(Object.values(quantities).reduce((a,b)=>a+b,0),1000);
const expected=helpers.addPackaging(rawLines,bags);
assert.equal(expected.length,12);
assert.equal(expected.at(-1).quantity,20);
assert.equal(helpers.addPackaging(expected,bags).length,12);
assert.throws(()=>helpers.addPackaging(rawLines,[]),/snapshot/);
assert.throws(()=>helpers.addPackaging(rawLines,[...bags,...bags]),/duplicate/);
assert.throws(()=>helpers.addPackaging(rawLines,[{...bags[0],planned_qty:NaN}]),/quantity/);
assert.throws(()=>helpers.addPackaging(expected,[{...bags[0],planned_qty:19}]),/Conflicting/);
const actualBatchCost = helpers.calculateManufacturingCost([
  {quantity: 1000, unitCost: 475.86 / 1000},
  {quantity: 20, unitCost: 0.349},
], 20);
assert.ok(Math.abs(actualBatchCost.totalCost - 482.84) < 1e-9);
assert.ok(Math.abs(actualBatchCost.unitCost - 24.142) < 1e-9);
const largeBatchCost = helpers.calculateManufacturingCost([{quantity: 1, unitCost: 10309.249}], 500);
assert.ok(Math.abs(largeBatchCost.unitCost * 500 - 10309.249) < 1e-9, 'Do not round per-bag cost to four decimals');
assert.throws(()=>helpers.calculateManufacturingCost([],20),/missing/);
assert.throws(()=>helpers.calculateManufacturingCost([{quantity:1,unitCost:NaN}],20),/unit cost/);

function fixture(autoSetup = false) {
  const state={ledger:[],posts:[],updates:[],docFailure:false,bomMissing:false,bomSetups:0,packaging:bags,
    declarations:[{bags_used:20,packaging_skus:{sage_stock_code:'PAGC0050'}}]};
  const order={id:'test-order',batch_number:'UAT-TEST-BGC50',status:'in_progress',actual_qty:1000,rejected_qty:0,cost_per_unit:0.5161,
    formulations:{id:'test-formulation',name:'BGC50',sage_code:'BGC50'},sage_mfp_reference:null};
  const db={from(table){
    let updateValue;
    const q={select(){return q},eq(){return q},update(value){updateValue=value;state.updates.push({table,value});return q},
      async single(){return {data:order}},then(resolve,reject){
        if (updateValue?.sage_mfp_posting_status === 'warning' && state.warningFailure) {
          return Promise.resolve({data:null,error:{message:'MES unavailable'}}).then(resolve,reject);
        }
        const data=table==='production_order_materials'?materials:table==='production_order_packaging'?state.packaging:table==='batch_packaging_used'?state.declarations:null;
        return Promise.resolve({data,error:null}).then(resolve,reject);
      }};
    return q;
  }};
  async function requestJson(url,body){
    if(!body)return {environment:'UAT',companyDatabase:'Hyperfeeds 2026 UAT',lines:structuredClone(state.ledger)};
    if(url.endsWith('/bom/post')) {
      assert.equal(body.confirmPost,true);
      assert.equal(body.components.length,12);
      assert.equal(body.components.find(c=>c.sageCode==='PAGC0050').quantity,20);
      state.bomSetups++;state.bomMissing=false;return {status:'created'};
    }
    if(url.endsWith('/validate')) {
      assert.equal(body.confirmPost,false);
      if(state.bomMissing && url.includes('manufacturing-processes')) {
        const error = new Error('No Sage BOM exists for finished good BGC50.');
        error.statusCode = 400;
        error.response = { message: error.message };
        throw error;
      }
      return {status:'validated'};
    }
    state.posts.push({url,body});
    if(url.includes('material-issues/post')) {
      for(const l of body.lines)state.ledger.push({itemCode:l.itemCode,warehouse:'PD',warehouseId:19,quantity:l.quantity,
        credit:Math.round(l.quantity*0.32123883415760207*100)/100,debit:0,transactionDate:'2026-10-21T00:00:00'});
      return {status:'posted',sagePosting:'completed'};
    }
    if(url.includes('finished-goods-receipts/post')) {
      state.ledger.push({itemCode:'BGC50',warehouse:'PD',warehouseId:19,quantity:20,credit:0,debit:state.receiptValueOverride ?? body.quantity*body.unitCost,transactionDate:'2026-10-21T00:00:00'});
      return {status:'posted',sagePosting:'completed'};
    }
    if(state.docFailure)throw new Error('Document unavailable');
    if(state.docResponse)return state.docResponse;
    return {status:'posted',processReference:body.processReference,message:'Fixture document recorded'};
  }
  function load(file){
    const context={module:{exports:{}},exports:{},console:{log(){},warn(){},error(){}},process:{env:{SAGE_SDK_API_KEY:'fixture',SAGE_MANUFACTURING_BOM_SETUP_ENABLED:autoSetup?'true':'false'}},URL,Buffer,Date,
      require(name){
        if(name==='./lib/db')return {supabase:db,DRY_RUN:false};
        if(name==='./lib/manufacturingReconciliation')return helpers;
        if(name==='./lib/manufacturingSdk')return {requestJson};
        if(name==='./lib/manufacturingEndpoint')return {manufacturingEndpoint:()=> 'http://127.0.0.1:5092'};
        if(name==='./lib/sageProductUnits')return {getSageProductUnitSettings:async()=>({kgPerSageUnit:50,postingCostMode:'sage_average'}),toSageUnits:(q,k)=>q/k};
        return require(name);
      }};
    vm.runInNewContext(fs.readFileSync(path.join(root,'bridge',file),'utf8'),context,{filename:file});
    return context.module.exports;
  }
  return {state,order,issue:load('goodsIssueAuto.js').handleGoodsIssue,complete:load('batchCompleteAuto.js').handleBatchComplete,
    restartComplete:()=>load('batchCompleteAuto.js').handleBatchComplete};
}
const event={reference_id:'test-order',reference_type:'production_orders'};
(async()=>{
  let f=fixture();
  await f.issue(event);
  assert.equal(f.state.posts.length,1);
  assert.equal(f.state.posts[0].body.lines.length,12);
  await f.issue(event);
  assert.equal(f.state.posts.length,1,'Issue retry must not post stock again');
  await f.complete(event);
  assert.equal(f.state.posts.filter(p=>p.url.includes('finished-goods-receipts/post')).length,1);
  const doc=f.state.posts.at(-1).body;
  assert.equal(doc.quantity,20);
  assert.equal(doc.warehouseId,19);
  assert.equal(doc.components.length,12);
  assert.ok(doc.components.every(c=>c.warehouseId===19));
  assert.equal(doc.components.find(c=>c.sageCode==='PAGC0050').quantity,20);
  const issuedTotal = f.state.ledger.reduce((sum,line)=>sum+line.credit,0);
  const receiptBody = f.state.posts.find(p=>p.url.includes('finished-goods-receipts/post')).body;
  assert.ok(Math.abs(receiptBody.unitCost * 20 - issuedTotal) < 1e-9,'Receipt absorbs all posted issues including packaging');
  assert.ok(Math.abs(doc.unitCost * 20 - issuedTotal) < 1e-9,'Document uses balanced posted receipt cost');
  assert.notEqual(doc.unitCost,25.805);
  assert.ok(doc.components.every(c=>Math.abs(c.quantity*c.unitCost-f.state.ledger.find(l=>l.itemCode===c.sageCode).credit)<0.000001));
  await f.complete(event);
  assert.equal(f.state.posts.filter(p=>p.url.includes('finished-goods-receipts/post')).length,1,'Completion retry must not post receipt again');
  f=fixture();f.order.cost_per_unit=0;await f.issue(event);await f.complete(event);
  assert.equal(f.state.posts.filter(p=>p.url.includes('finished-goods-receipts/post')).length,1,'MES estimate does not gate actual-ledger costing');
  f=fixture();await f.issue(event);
  f.state.ledger.forEach(line=>{line.credit=0.01});
  f.state.ledger[0].credit=475.76;
  f.state.ledger.at(-1).credit=6.98;
  await f.complete(event);
  const correctedReceipt=f.state.posts.find(p=>p.url.includes('finished-goods-receipts/post')).body;
  assert.ok(Math.abs(correctedReceipt.unitCost-24.142)<1e-9,'482.84 of actual issues becomes 24.142 per bag for 20 bags');
  assert.ok(Math.abs(f.state.posts.at(-1).body.unitCost-24.142)<1e-9,'MFP carries the same actual cost');
  f=fixture();await f.issue(event);f.state.receiptValueOverride=397.91;
  await assert.rejects(f.complete(event), error =>
    error.postingOutcomeUnknown === true && /value differs/.test(error.message));
  assert.equal(f.state.posts.filter(p=>p.url.includes('manufacturing-processes/post')).length,0,'Unbalanced receipt must not create a completed MFP');
  await assert.rejects(f.complete(event),/value differs/);
  assert.equal(f.state.posts.filter(p=>p.url.includes('finished-goods-receipts/post')).length,1,'Unbalanced receipt must not be replayed');
  f=fixture();await f.issue(event);f.state.declarations=[{bags_used:20,packaging_skus:{sage_stock_code:'OTHER-BAG'}}];
  await assert.rejects(f.complete(event),/packaging differs/);
  assert.equal(f.state.posts.length,1,'Changed packaging must block before any receipt posting');
  f=fixture();await f.issue(event);f.state.declarations=[];
  await assert.rejects(f.complete(event),/declaration is missing/);
  f=fixture();await f.issue(event);f.state.declarations[0].bags_used=21;
  await assert.rejects(f.complete(event),/packaging differs/);
  f=fixture();await f.issue(event);f.state.ledger.pop();
  await assert.rejects(f.complete(event),/incomplete/);
  assert.equal(f.state.posts.length,1,'Missing bag issue blocks receipt');
  await assert.rejects(f.issue(event),/incomplete/);
  f=fixture();await f.issue(event);f.state.ledger.push({...f.state.ledger[0]});
  await assert.rejects(f.complete(event),/duplicated/);
  f=fixture();await f.issue(event);f.state.ledger[0].warehouse='RM';
  await assert.rejects(f.complete(event),/does not match/);
  f=fixture();f.state.packaging=[];
  await assert.rejects(f.issue(event),/snapshot/);
  assert.equal(f.state.posts.length,0);
  f=fixture();await f.issue(event);f.state.docFailure=true;
  await assert.rejects(f.complete(event), error =>
    error.postingOutcomeUnknown === true && /Document unavailable/.test(error.message));
  assert.equal(f.state.updates.at(-1).value.sage_mfp_posting_status,'warning');
  f.state.docFailure=false;await f.restartComplete()(event);
  assert.equal(f.state.posts.filter(p=>p.url.includes('finished-goods-receipts/post')).length,1,'Document recovery must not repeat stock');
  f=fixture();await f.issue(event);f.state.docFailure=true;f.state.warningFailure=true;
  await assert.rejects(f.complete(event), error => error.postingOutcomeUnknown === true &&
    /Document unavailable/.test(error.message) && /MES unavailable/.test(error.message));
  f=fixture();await f.issue(event);f.state.docResponse={status:'failed',processReference:f.order.batch_number};
  await assert.rejects(f.complete(event), error => error.postingOutcomeUnknown === true && /did not confirm/.test(error.message));
  f=fixture();await f.issue(event);f.state.docResponse={status:'already-posted',processReference:f.order.batch_number};
  await assert.rejects(f.complete(event), error => error.postingOutcomeUnknown === true && /did not confirm/.test(error.message),
    'An existing document without content verification requires reconciliation');
  f=fixture();await f.issue(event);f.state.docResponse={status:'posted',processReference:'OTHER'};
  await assert.rejects(f.complete(event), error => error.postingOutcomeUnknown === true && /did not confirm/.test(error.message));
  f=fixture();await f.issue(event);f.state.bomMissing=true;
  await assert.rejects(f.complete(event),/No Sage BOM/);
  assert.equal(f.state.posts.filter(p=>p.url.includes('finished-goods-receipts/post')).length,0,'Missing BOM must block BEFORE receipt posting');
  f=fixture(true);await f.issue(event);await f.complete(event);
  assert.equal(f.state.bomSetups,0,'Existing Sage BOM must be validated without attempting a BOM import');
  f=fixture(true);await f.issue(event);f.state.bomMissing=true;await f.complete(event);
  assert.equal(f.state.bomSetups,1);
  await f.complete(event);
  assert.equal(f.state.bomSetups,1,'Receipt retry must not repeat BOM setup');
  assert.equal(f.state.posts.filter(p=>p.url.includes('finished-goods-receipts/post')).length,1);
  f=fixture();await f.issue(event);await f.complete(event);
  const stock=f.state.ledger;
  assert.throws(()=>helpers.reconcileReceipt('BGC50',21,'PD',stock),/does not match/);
  assert.throws(()=>helpers.reconcileReceipt('BGC50',20,'RM',stock),/does not match/);
  console.log('PASS: BGC50 conversion, 12 issues including 20 bags, posted costs/PD warehouses, issue and receipt retries, partial/duplicate/mismatched ledgers, missing snapshots, document recovery. No database calls.');
})().catch(e=>{console.error(e);process.exitCode=1});
