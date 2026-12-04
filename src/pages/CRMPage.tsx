import { DragEvent, FormEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CustomerHealthDashboard from '../components/crm/CustomerHealthDashboard';
import { buildRhythms, internationalPhone, reorderMessage, reorderReminders, smsLink, whatsappLink, type ReorderReminder, type Rhythm } from '../lib/crmReorder';
import { Activity, AlertTriangle, CalendarDays, GripVertical, ListChecks, Mail, MapPin, Phone, Plus, RefreshCw, Search, Target, TrendingUp, Truck, UserRound, Users, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';

type Tab = 'pipeline' | 'overview' | 'customers' | 'activities' | 'issues';
type Customer = { id:string; legal_name:string; trading_name:string|null; sage_customer_code:string|null; segment:string; status:string; health_status:string; area:string|null; primary_contact_name:string|null; primary_email:string|null; primary_phone:string|null; account_balance:number|null; on_hold:boolean; next_action:string|null; physical_address:string|null; delivery_address:string|null; account_owner:string|null };
type CustomerSale = { invoice_date:string; sage_customer_code:string; sage_customer_name:string; sales_channel:'hq_invoiced'|'branch_pos'; document_count:number; total_sales_amount:number };
type Stage = { id:string; name:string; stage_order:number; probability:number; stage_type:string };
type Opportunity = { id:string; customer_id:string|null; title:string; product_interest:string|null; stage_id:string|null; estimated_value:number|null; expected_close_date:string|null; status:string; probability:number|null };
type CrmActivity = { id:string; customer_id:string; activity_type:string; subject:string; activity_date:string; due_date:string|null; completed_at:string|null; assigned_to:string|null };
type DealOrder = { id:string; dispatch_number:string; status:string; crm_opportunity_id:string };
type Issue = { id:string; customer_id:string|null; issue_type:string; severity:string; status:string; subject:string; reference_number:string|null; due_date:string|null };
const label=(v:string)=>v.replaceAll('_',' ').replace(/\b\w/g,(c)=>c.toUpperCase());
const amount=(v:number|null|undefined)=>v==null?'—':v.toLocaleString(undefined,{maximumFractionDigits:0});
const date=(v:string|null)=>v?new Date(`${v}T00:00:00`).toLocaleDateString(undefined,{day:'numeric',month:'short'}):'No close date';
const dayKey=(v:string|Date)=>{const d=new Date(v);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
const activityTypes=['call','visit','email','meeting','follow_up','note'];

async function loadAllCustomers(){
 const pageSize=500; const records:Customer[]=[];
 for(let from=0;;from+=pageSize){
  const {data,error}=await supabase.from('crm_customers').select('*').order('legal_name').order('id').range(from,from+pageSize-1);
  if(error) throw error;
  const page=(data||[]) as Customer[];
  records.push(...page);
  if(page.length<pageSize) return records;
 }
}

async function loadAllCustomerSales(){
 const pageSize=1000; const records:CustomerSale[]=[];
 for(let from=0;;from+=pageSize){
  const {data,error}=await supabase.from('crm_customer_sales_daily').select('invoice_date,sage_customer_code,sage_customer_name,sales_channel,document_count,total_sales_amount').order('invoice_date',{ascending:false}).order('sage_customer_code').order('sales_channel').range(from,from+pageSize-1);
  if(error) throw error;
  const page=(data||[]) as CustomerSale[];
  records.push(...page);
  if(page.length<pageSize) return records;
 }
}

export default function CRMPage(){
 const {user}=useAuth(); const [tab,setTab]=useState<Tab>('overview'); const [customers,setCustomers]=useState<Customer[]>([]); const [sales,setSales]=useState<CustomerSale[]>([]); const [stages,setStages]=useState<Stage[]>([]); const [opportunities,setOpportunities]=useState<Opportunity[]>([]); const [activities,setActivities]=useState<CrmActivity[]>([]); const [issues,setIssues]=useState<Issue[]>([]); const [loading,setLoading]=useState(true); const [query,setQuery]=useState(''); const [selected,setSelected]=useState<Customer|null>(null); const [modal,setModal]=useState<'deal'|'customer'|'issue'|null>(null); const [editingCustomerId,setEditingCustomerId]=useState<string|null>(null); const [deal,setDeal]=useState({title:'',customer_id:'',product_interest:'feed',stage_id:'',estimated_value:'',expected_close_date:''}); const [customer,setCustomer]=useState({legal_name:'',trading_name:'',sage_customer_code:'',segment:'commercial',primary_contact_name:'',primary_email:'',primary_phone:'',area:''}); const [issue,setIssue]=useState({customer_id:'',subject:'',issue_type:'complaint',severity:'medium',reference_number:'',due_date:''}); const [dealOrders,setDealOrders]=useState<DealOrder[]>([]); const [activityText,setActivityText]=useState(''); const [activityType,setActivityType]=useState('call'); const [activityDue,setActivityDue]=useState('');
 const [salesStatus,setSalesStatus]=useState<'loading'|'ready'|'error'>('loading');
 const [recordsError,setRecordsError]=useState(false);
 const recordsRequest=useRef(0);
 const salesRequest=useRef(0);

 const load=useCallback(async()=>{
   const request=++recordsRequest.current;
   setLoading(true);
   setRecordsError(false);
   try {
     const [customerRows,stageRows,dealRows,activityRows,issueRows,orderRows]=await Promise.all([
       loadAllCustomers(),
       supabase.from('crm_pipeline_stages').select('*').eq('is_active',true).order('stage_order'),
       supabase.from('crm_opportunities').select('*').order('updated_at',{ascending:false}),
       supabase.from('crm_activities').select('*').or(`completed_at.is.null,completed_at.gte.${new Date(Date.now()-30*86400000).toISOString()}`).order('activity_date',{ascending:false}).limit(1000),
       supabase.from('crm_issues').select('*').order('created_at',{ascending:false}),
       supabase.from('dispatch_orders').select('id,dispatch_number,status,crm_opportunity_id').not('crm_opportunity_id','is',null),
     ]);
     if(request!==recordsRequest.current)return;
     const error=[stageRows,dealRows,activityRows,issueRows].find(result=>result.error)?.error;
     if(error)throw error;
     setCustomers(customerRows);
     setStages((stageRows.data||[]) as Stage[]);
     setOpportunities((dealRows.data||[]) as Opportunity[]);
     setActivities((activityRows.data||[]) as CrmActivity[]);
     setIssues((issueRows.data||[]) as Issue[]);
     if(!orderRows.error)setDealOrders((orderRows.data||[]) as DealOrder[]);
   } catch {
     if(request===recordsRequest.current)setRecordsError(true);
   } finally {
     if(request===recordsRequest.current)setLoading(false);
   }
 },[]);

 const loadSales=useCallback(async()=>{
   const request=++salesRequest.current;
   setSalesStatus('loading');
   try {
     const rows=await loadAllCustomerSales();
     if(request!==salesRequest.current)return;
     setSales(rows);
     setSalesStatus('ready');
   } catch {
     if(request===salesRequest.current)setSalesStatus('error');
   }
 },[]);

 useEffect(()=>{
   void load();
   void loadSales();
   return ()=>{ recordsRequest.current++; salesRequest.current++; };
 },[load,loadSales]);

 const refresh=()=>{void load();void loadSales();};
 const customerNames=useMemo(()=>new Map(customers.map(c=>[c.id,c.trading_name||c.legal_name])),[customers]);
 const name=(id:string|null)=>(id && customerNames.get(id))||'Unlinked customer';
 const open=opportunities.filter(opportunity=>opportunity.status==='open');
 const actionCount=activities.filter(activity=>!activity.completed_at&&activity.due_date&&new Date(activity.due_date)<=new Date()).length
   +issues.filter(issue=>!['resolved','closed'].includes(issue.status)).length;
 const {activeBuyers,sales30}=useMemo(()=>{
   const cutoff=Date.now()-30*86400000;
   const buyers=new Set<string>();
   let total=0;
   for(const sale of sales){
     if(new Date(sale.invoice_date).getTime()<cutoff)continue;
     buyers.add(sale.sage_customer_code);
     total+=Number(sale.total_sales_amount);
   }
   return {activeBuyers:buyers.size,sales30:total};
 },[sales]);
 const saveDeal=async(e:FormEvent)=>{e.preventDefault();const {error}=await supabase.from('crm_opportunities').insert({...deal,customer_id:deal.customer_id||null,stage_id:deal.stage_id||stages[0]?.id||null,estimated_value:deal.estimated_value?Number(deal.estimated_value):null,created_by:user?.id});if(error)return toast.error(error.message);toast.success('Opportunity added');setModal(null);setDeal({title:'',customer_id:'',product_interest:'feed',stage_id:'',estimated_value:'',expected_close_date:''});load()};
 const startCustomer=(existing?:Customer)=>{setEditingCustomerId(existing?.id||null);setCustomer({legal_name:existing?.legal_name||'',trading_name:existing?.trading_name||'',sage_customer_code:existing?.sage_customer_code||'',segment:existing?.segment||'commercial',primary_contact_name:existing?.primary_contact_name||'',primary_email:existing?.primary_email||'',primary_phone:existing?.primary_phone||'',area:existing?.area||''});setModal('customer')};
 const saveCustomer=async(e:FormEvent)=>{e.preventDefault();const query=editingCustomerId?supabase.from('crm_customers').update(customer).eq('id',editingCustomerId):supabase.from('crm_customers').insert({...customer,created_by:user?.id});const {error}=await query;if(error)return toast.error(error.message);toast.success(editingCustomerId?'Customer updated':'Customer created');setModal(null);setEditingCustomerId(null);load()};
 const saveIssue=async(e:FormEvent)=>{e.preventDefault();const {error}=await supabase.from('crm_issues').insert({...issue,customer_id:issue.customer_id||null,created_by:user?.id});if(error)return toast.error(error.message);toast.success('Issue logged');setModal(null);load()};
 const move=async(o:Opportunity,s:Stage)=>{const status=s.stage_type==='won'?'won':s.stage_type==='lost'?'lost':'open';const {error}=await supabase.from('crm_opportunities').update({stage_id:s.id,status,probability:s.probability}).eq('id',o.id);if(error)toast.error(error.message);else{toast.success(`Moved to ${s.name}`);load()}};
 const resolve=async(i:Issue)=>{const {error}=await supabase.from('crm_issues').update({status:'resolved',resolved_at:new Date().toISOString()}).eq('id',i.id);if(error)toast.error(error.message);else load()};
 const addActivity=async(e:FormEvent)=>{e.preventDefault();if(!selected||!activityText.trim())return;const now=new Date().toISOString();const due=activityDue?new Date(`${activityDue}T09:00:00`).toISOString():null;const {error}=await supabase.from('crm_activities').insert({customer_id:selected.id,activity_type:activityType,subject:activityText.trim(),due_date:due,completed_at:due?null:now,assigned_to:user?.id,created_by:user?.id});if(error)return toast.error(error.message);const {error:customerError}=await supabase.from('crm_customers').update(due?{last_activity_at:now,next_action:activityText.trim(),next_contact_at:due}:{last_activity_at:now}).eq('id',selected.id);if(customerError)toast.error(customerError.message);else if(due)setSelected({...selected,next_action:activityText.trim()});toast.success(due?`Follow-up set for ${date(activityDue)}`:'Activity logged');setActivityText('');setActivityDue('');load()};
 const completeActivity=async(a:CrmActivity)=>{const {error}=await supabase.from('crm_activities').update({completed_at:new Date().toISOString()}).eq('id',a.id);if(error)toast.error(error.message);else{toast.success('Follow-up done');load()}};
 const today=dayKey(new Date());
 const rhythms=useMemo(()=>buildRhythms(sales),[sales]); const reminders=useMemo(()=>reorderReminders(customers,rhythms,activities),[customers,rhythms,activities]); const myReminders=reminders.filter(r=>!r.customer.account_owner||r.customer.account_owner===user?.id);
 const rhythmFor=(c:Customer)=>rhythms.get(c.sage_customer_code?.trim().toUpperCase()||'');
 const handleReminder=async(c:Customer,channel:'whatsapp'|'sms'|'done')=>{const rhythm=rhythmFor(c);const phone=internationalPhone(c.primary_phone);if(channel!=='done'){if(!phone||!rhythm)return toast.error('This customer has no usable phone number in CRM.');const message=reorderMessage(c.trading_name||c.legal_name,rhythm);window.open(channel==='whatsapp'?whatsappLink(phone,message):smsLink(phone,message),'_blank','noopener')}const now=new Date().toISOString();const {error}=await supabase.from('crm_activities').insert({customer_id:c.id,activity_type:channel==='done'?'call':'note',subject:channel==='done'?'Reorder reminder handled':`Reorder reminder sent by ${channel==='whatsapp'?'WhatsApp':'SMS'}`,completed_at:now,assigned_to:user?.id,created_by:user?.id});if(error)return toast.error(error.message);await supabase.from('crm_customers').update({last_activity_at:now}).eq('id',c.id);load()};
 const myDue=activities.filter(a=>!a.completed_at&&a.due_date&&a.assigned_to===user?.id&&dayKey(a.due_date)<=today).length+myReminders.length;
 const nav=(key:Tab,title:string,icon:ReactNode,badge?:number)=><button onClick={()=>setTab(key)} className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs sm:text-sm font-semibold transition-colors ${tab===key?'bg-[#0c1b2a] text-white shadow-2xs':'text-slate-600 hover:bg-white hover:text-slate-900'}`}>{icon}<span>{title}</span>{badge? <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${tab===key?'bg-white/15 text-teal-200':'bg-amber-100 text-amber-800'}`}>{badge}</span>:null}</button>;
 const openPipelineValue=open.reduce((sum,o)=>sum+Number(o.estimated_value||0),0);
 const selectedSales=useMemo(()=>{
   if(!selected?.sage_customer_code)return null;
   const code=selected.sage_customer_code.trim().toUpperCase();
   const now=Date.now();
   let s30=0,s90=0,docs90=0,lastDate='';
   for(const row of sales){
     if(row.sage_customer_code.trim().toUpperCase()!==code)continue;
     const ts=new Date(`${row.invoice_date}T00:00:00`).getTime();
     if(row.invoice_date>lastDate)lastDate=row.invoice_date;
     if(ts>=now-30*86400000)s30+=Number(row.total_sales_amount||0);
     if(ts>=now-90*86400000){s90+=Number(row.total_sales_amount||0);docs90+=Number(row.document_count||0);}
   }
   return lastDate?{s30,s90,docs90,lastDate}:null;
 },[selected,sales]);
 return <div className="space-y-5 p-1 sm:p-4 lg:p-6 max-w-[1600px] mx-auto">
 <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0a1829] via-[#0d2137] to-[#0b2336] text-white shadow-xl shadow-slate-950/15">
   <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-500/10 blur-3xl"/>
   <div className="pointer-events-none absolute -left-16 bottom-0 h-48 w-48 rounded-full bg-[#f39200]/10 blur-3xl"/>
   <div className="relative flex flex-wrap items-start justify-between gap-4 px-5 py-5 lg:px-6">
     <div>
       <div className="flex flex-wrap items-center gap-2">
         <span className="border border-[#f39200]/70 bg-[#f39200]/10 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-[#ffc36b]">Customer Relationship</span>
         <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300"><span className="h-2 w-2 rounded-full bg-emerald-400"/>Sage sales connected</span>
       </div>
       <h1 className="mt-2 text-2xl font-extrabold tracking-tight text-white">CRM Workspace</h1>
       <p className="mt-1 max-w-2xl text-xs sm:text-sm text-slate-300">Track customer buying health, sales pipeline, reorder follow-ups, and service recovery.</p>
     </div>
     <div className="flex flex-wrap gap-2">
       <button onClick={refresh} disabled={loading || salesStatus==='loading'} className="inline-flex disabled:opacity-60 items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-white/10 transition-colors"><RefreshCw className={`h-4 w-4 ${loading||salesStatus==='loading'?'animate-spin':''}`}/>Refresh</button>
       <button onClick={()=>setModal('deal')} className="inline-flex items-center gap-2 rounded-lg bg-teal-500 px-3.5 py-2 text-xs sm:text-sm font-bold text-slate-950 hover:bg-teal-400 transition-colors shadow-sm"><Plus className="h-4 w-4"/>New opportunity</button>
       <button onClick={()=>startCustomer()} className="inline-flex items-center gap-2 rounded-lg bg-[#f39200] px-3.5 py-2 text-xs sm:text-sm font-bold text-white hover:bg-[#e08500] transition-colors shadow-sm"><Users className="h-4 w-4"/>New customer</button>
     </div>
   </div>
   <div className="relative grid border-t border-white/10 bg-black/15 sm:grid-cols-2 lg:grid-cols-4">
     <HeaderMetric title="Active buyers · 30 days" value={salesStatus==='ready'?activeBuyers:'—'} sub={`${customers.length.toLocaleString()} registered accounts`}/>
     <HeaderMetric title="Sales · 30 days" value={salesStatus==='ready'?amount(sales30):'—'} sub="HQ invoices & branch POS"/>
     <HeaderMetric title="Open pipeline" value={loading||recordsError?'—':`${open.length} · ${amount(openPipelineValue)}`} sub="Active deal opportunities"/>
     <HeaderMetric title="Actions due" value={loading||recordsError?'—':actionCount} sub={`${myDue} assigned / reorder due`}/>
   </div>
 </section>
 <div className="flex items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/90 bg-slate-100/80 p-1.5">{nav('overview','Customer health',<TrendingUp className="h-4 w-4"/>)}{nav('pipeline','Pipeline',<Target className="h-4 w-4"/>,open.length)}{nav('customers','Customers',<Users className="h-4 w-4"/>,customers.length)}{nav('activities','Follow-ups',<ListChecks className="h-4 w-4"/>,myDue)}{nav('issues','Issues & service',<AlertTriangle className="h-4 w-4"/>,actionCount)}</div>
 {recordsError&&<div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"><span>CRM records could not be refreshed.</span><button onClick={load} className="font-semibold underline">Retry records</button></div>}
 {salesStatus==='error'&&<div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"><span>Sales history could not be refreshed.</span><button onClick={loadSales} className="font-semibold underline">Retry sales</button></div>}
 {tab==='pipeline'&&<PipelineBoard stages={stages} opportunities={opportunities} dealOrders={dealOrders} query={query} setQuery={setQuery} name={name} loading={loading} onMove={move} onAdd={()=>setModal('deal')}/>} {tab==='overview'&&(salesStatus==='loading'&&!sales.length
   ? <section aria-busy="true" className="rounded-xl border border-slate-200 bg-white p-5"><p role="status" className="text-sm font-semibold text-slate-700">Loading sales history…</p><div aria-hidden="true" className="mt-4 grid gap-3 sm:grid-cols-3">{[0,1,2].map(i=><div key={i} className="h-20 rounded-lg bg-slate-100 motion-safe:animate-pulse"/>)}</div></section>
   : (salesStatus!=='error'||sales.length>0)&&<CustomerHealthDashboard customers={customers} sales={sales} onSelect={setSelected}/>)} {tab==='customers'&&<Customers customers={customers} onSelect={setSelected}/>} {tab==='activities'&&<ActivityList activities={activities} customers={customers} reminders={reminders} myReminders={myReminders} userId={user?.id} today={today} onSelect={setSelected} onDone={completeActivity} onReminder={handleReminder}/>} {tab==='issues'&&<Issues issues={issues} name={name} onResolve={resolve} onAdd={()=>setModal('issue')}/>}
 {selected&&<Drawer customer={selected} salesSummary={selectedSales} opportunities={opportunities.filter(x=>x.customer_id===selected.id)} activities={activities.filter(x=>x.customer_id===selected.id)} issues={issues.filter(x=>x.customer_id===selected.id&&!['resolved','closed'].includes(x.status))} onClose={()=>setSelected(null)} onEdit={()=>startCustomer(selected)} activityText={activityText} setActivityText={setActivityText} activityType={activityType} setActivityType={setActivityType} activityDue={activityDue} setActivityDue={setActivityDue} onActivity={addActivity} onDone={completeActivity} rhythm={rhythmFor(selected)} onReminder={handleReminder}/>}
 {modal==='deal'&&<Modal title="New opportunity" close={()=>setModal(null)}><form onSubmit={saveDeal} className="space-y-4"><Input title="Opportunity title *" value={deal.title} set={v=>setDeal({...deal,title:v})}/><Select title="Customer" value={deal.customer_id} set={v=>setDeal({...deal,customer_id:v})} options={[['','Select customer'],...customers.map(c=>[c.id,c.trading_name||c.legal_name])]} required/><div className="grid gap-4 md:grid-cols-2"><Select title="Product interest" value={deal.product_interest} set={v=>setDeal({...deal,product_interest:v})} options={[['feed','Feed'],['chicks','Chicks'],['feed_and_chicks','Feed + chicks'],['other','Other']]}/><Select title="Pipeline stage" value={deal.stage_id||stages[0]?.id||''} set={v=>setDeal({...deal,stage_id:v})} options={stages.map(s=>[s.id,s.name])}/><Input title="Estimated value" value={deal.estimated_value} set={v=>setDeal({...deal,estimated_value:v})} type="number"/><Input title="Expected close" value={deal.expected_close_date} set={v=>setDeal({...deal,expected_close_date:v})} type="date"/></div><Actions cancel={()=>setModal(null)}/></form></Modal>}
 {modal==='customer'&&<Modal title={editingCustomerId?'Edit customer':'New customer'} close={()=>setModal(null)}><form onSubmit={saveCustomer} className="grid gap-4 md:grid-cols-2"><Input title="Legal / registered name *" value={customer.legal_name} set={v=>setCustomer({...customer,legal_name:v})}/><Input title="Trading name" value={customer.trading_name} set={v=>setCustomer({...customer,trading_name:v})}/><Input title="Sage customer code" value={customer.sage_customer_code} set={v=>setCustomer({...customer,sage_customer_code:v})}/><Input title="Primary contact" value={customer.primary_contact_name} set={v=>setCustomer({...customer,primary_contact_name:v})}/><Input title="Email" value={customer.primary_email} set={v=>setCustomer({...customer,primary_email:v})} type="email"/><Input title="Phone" value={customer.primary_phone} set={v=>setCustomer({...customer,primary_phone:v})}/><Input title="Territory / area" value={customer.area} set={v=>setCustomer({...customer,area:v})}/><Select title="Segment" value={customer.segment} set={v=>setCustomer({...customer,segment:v})} options={['commercial','small_scale','dealer','prospect','institutional','other'].map(v=>[v,label(v)])}/><div className="md:col-span-2"><Actions cancel={()=>setModal(null)}/></div></form></Modal>}
 {modal==='issue'&&<Modal title="Log customer issue" close={()=>setModal(null)}><form onSubmit={saveIssue} className="space-y-4"><Select title="Customer" value={issue.customer_id} set={v=>setIssue({...issue,customer_id:v})} options={[['','Select customer'],...customers.map(c=>[c.id,c.trading_name||c.legal_name])]} required/><Input title="Subject *" value={issue.subject} set={v=>setIssue({...issue,subject:v})}/><div className="grid gap-4 md:grid-cols-2"><Select title="Issue type" value={issue.issue_type} set={v=>setIssue({...issue,issue_type:v})} options={['complaint','delivery_failure','quality','credit','billing','stock_availability','other'].map(v=>[v,label(v)])}/><Select title="Severity" value={issue.severity} set={v=>setIssue({...issue,severity:v})} options={['low','medium','high','critical'].map(v=>[v,label(v)])}/><Input title="Reference number" value={issue.reference_number} set={v=>setIssue({...issue,reference_number:v})}/><Input title="Due date" value={issue.due_date} set={v=>setIssue({...issue,due_date:v})} type="date"/></div><Actions cancel={()=>setModal(null)}/></form></Modal>}
 </div>;
}

function PipelineBoard({stages,opportunities,dealOrders,query,setQuery,name,loading,onMove,onAdd}:{stages:Stage[];opportunities:Opportunity[];dealOrders:DealOrder[];query:string;setQuery:(v:string)=>void;name:(id:string|null)=>string;loading:boolean;onMove:(o:Opportunity,s:Stage)=>void;onAdd:()=>void}){
 const [drag,setDrag]=useState<string|null>(null);
 const match=(o:Opportunity)=>[o.title,name(o.customer_id),o.product_interest].join(' ').toLowerCase().includes(query.toLowerCase());
 const drop=(e:DragEvent<HTMLDivElement>,s:Stage)=>{e.preventDefault();const o=opportunities.find(x=>x.id===(e.dataTransfer.getData('text/plain')||drag));if(o&&o.stage_id!==s.id)onMove(o,s);setDrag(null)};
 const totalPipeline=opportunities.filter(o=>o.status==='open').reduce((s,o)=>s+Number(o.estimated_value||0),0);
 const weightedPipeline=opportunities.filter(o=>o.status==='open').reduce((s,o)=>s+Number(o.estimated_value||0)*(Number(o.probability||0)/100),0);
 return <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
  <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
   <div>
    <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-teal-700"><TrendingUp className="h-3.5 w-3.5"/>Sales Pipeline</div>
    <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Move deals from interest to order</h2>
    <p className="mt-0.5 text-xs text-slate-500">Open value: <strong className="font-mono text-slate-800">{amount(totalPipeline)}</strong> · Weighted forecast: <strong className="font-mono text-teal-700">{amount(weightedPipeline)}</strong></p>
   </div>
   <div className="flex w-full gap-2 sm:w-auto">
    <div className="relative flex-1 sm:w-64">
     <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/>
     <input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search deals or customers..." className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-9 pr-3 text-xs sm:text-sm outline-none focus:border-teal-600 focus:bg-white"/>
    </div>
    <button onClick={onAdd} className="inline-flex items-center gap-1.5 rounded-lg bg-[#0c1b2a] hover:bg-[#13293f] px-3.5 py-2 text-xs sm:text-sm font-bold text-white shadow-xs"><Plus className="h-4 w-4"/>Add deal</button>
   </div>
  </div>
  <div className="overflow-x-auto bg-slate-100/60 p-4">
   <div className="grid min-w-max grid-flow-col auto-cols-[300px] gap-4">
    {stages.map((s,i)=>{
     const items=opportunities.filter(o=>o.stage_id===s.id&&match(o));
     const total=items.reduce((sum,o)=>sum+(o.estimated_value||0),0);
     const color=s.stage_type==='won'?'border-t-emerald-500':s.stage_type==='lost'?'border-t-rose-500':['border-t-teal-500','border-t-cyan-500','border-t-blue-500','border-t-indigo-500','border-t-amber-500'][i%5];
     return <div key={s.id} onDragOver={e=>e.preventDefault()} onDrop={e=>drop(e,s)} className={`min-h-[500px] rounded-xl border border-slate-200/90 border-t-4 bg-slate-50/90 p-3.5 ${color}`}>
      <div className="flex items-start justify-between">
       <div><p className="text-sm font-extrabold text-slate-900">{s.name}</p><p className="mt-0.5 text-[11px] font-medium text-slate-500">{s.probability}% likelihood</p></div>
       <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-xs font-bold text-slate-700 tabular-nums">{items.length}</span>
      </div>
      <div className="mt-3 flex items-center justify-between border-b border-slate-200/80 pb-2.5 text-xs">
       <span className="text-slate-400 font-semibold uppercase tracking-wider text-[10px]">Stage Total</span>
       <span className="font-mono font-bold text-slate-900 tabular-nums">{amount(total)}</span>
      </div>
      <div className="mt-3 space-y-2.5">
       {items.map(o=><DealCard key={o.id} o={o} orders={dealOrders.filter(d=>d.crm_opportunity_id===o.id)} stage={s} stages={stages} customer={name(o.customer_id)} move={onMove} start={e=>{e.dataTransfer.setData('text/plain',o.id);setDrag(o.id)}} end={()=>setDrag(null)}/>)}
       {!loading&&!items.length&&<div className="rounded-lg border border-dashed border-slate-300 bg-white/70 px-3 py-8 text-center text-xs text-slate-400">Drop a deal here</div>}
       {loading&&<div className="h-24 animate-pulse rounded-lg bg-slate-200"/>}
      </div>
     </div>;
    })}
   </div>
  </div>
 </section>;
}
function DealCard({o,orders,stage,stages,customer,move,start,end}:{o:Opportunity;orders:DealOrder[];stage:Stage;stages:Stage[];customer:string;move:(o:Opportunity,s:Stage)=>void;start:(e:DragEvent<HTMLDivElement>)=>void;end:()=>void}){
 return <div draggable onDragStart={start} onDragEnd={end} className="cursor-grab rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-2xs transition hover:border-teal-400 hover:shadow-md active:cursor-grabbing">
  <div className="flex gap-2">
   <GripVertical className="mt-0.5 h-4 w-4 text-slate-300 shrink-0"/>
   <div className="min-w-0 flex-1">
    <p className="truncate text-sm font-bold text-slate-900">{o.title}</p>
    <p className="mt-0.5 truncate text-xs text-slate-500">{customer}</p>
   </div>
  </div>
  <div className="mt-3 flex items-center justify-between">
   <span className="font-mono text-sm font-extrabold text-teal-700 tabular-nums">{amount(o.estimated_value)}</span>
   <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600 tabular-nums">{o.probability??stage.probability}%</span>
  </div>
  <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-slate-500">
   <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-600">{label(o.product_interest||'other')}</span>
   <span className="inline-flex items-center gap-1"><CalendarDays className="h-3 w-3"/>{date(o.expected_close_date)}</span>
  </div>
  {stage.stage_type==='won'&&(orders.length?orders.map(d=><p key={d.id} className="mt-2 flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800"><Truck className="h-3.5 w-3.5"/>{d.dispatch_number} · {label(d.status)}</p>):<p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-800">Awaiting dispatch order from Logistics</p>)}
  <select value={o.stage_id||''} onChange={e=>{const s=stages.find(x=>x.id===e.target.value);if(s)move(o,s)}} className="mt-3 w-full rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs font-semibold text-slate-700 focus:border-teal-600 focus:bg-white focus:outline-none">
   <option value={stage.id}>{stage.name}</option>
   {stages.filter(s=>s.id!==stage.id).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
  </select>
 </div>;
}
function Customers({customers,onSelect}:{customers:Customer[];onSelect:(c:Customer)=>void}){
 const [q,setQ]=useState(''); const [segmentFilter,setSegmentFilter]=useState('all'); const [healthFilter,setHealthFilter]=useState('all'); const [page,setPage]=useState(1); const pageSize=50;
 const segments=useMemo(()=>Array.from(new Set(customers.map(c=>c.segment).filter(Boolean))).sort(),[customers]);
 const visible=customers.filter(c=>{
   if(segmentFilter!=='all'&&c.segment!==segmentFilter)return false;
   if(healthFilter==='on_hold'&&!c.on_hold)return false;
   if(healthFilter!=='all'&&healthFilter!=='on_hold'&&c.health_status!==healthFilter)return false;
   const term=q.trim().toLowerCase();
   if(!term)return true;
   return [c.legal_name,c.trading_name,c.sage_customer_code,c.area,c.primary_contact_name,c.primary_phone].join(' ').toLowerCase().includes(term);
 });
 const pageCount=Math.max(1,Math.ceil(visible.length/pageSize)); const activePage=Math.min(page,pageCount); const start=(activePage-1)*pageSize; const rows=visible.slice(start,start+pageSize);
 const search=(value:string)=>{setQ(value);setPage(1)};
 const healthTone=(c:Customer)=>c.on_hold?'bg-rose-50 text-rose-700 border-rose-200':c.health_status==='active'||c.health_status==='healthy'?'bg-emerald-50 text-emerald-700 border-emerald-200':c.health_status==='watch'||c.health_status==='at_risk'?'bg-amber-50 text-amber-800 border-amber-200':'bg-slate-100 text-slate-600 border-slate-200';
 return <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xs">
  <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 px-5 py-4">
   <div>
    <p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Sage customer register</p>
    <h2 className="mt-1 text-lg font-extrabold text-slate-900">Customers</h2>
    <p className="mt-0.5 text-xs sm:text-sm text-slate-500">{customers.length.toLocaleString()} customers synced from Sage & PlantControl</p>
   </div>
   <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
    <select aria-label="Filter by segment" value={segmentFilter} onChange={e=>{setSegmentFilter(e.target.value);setPage(1)}} className="h-9 rounded-lg border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700 focus:border-teal-600 focus:bg-white focus:outline-none">
     <option value="all">All segments</option>
     {segments.map(s=><option key={s} value={s}>{label(s)}</option>)}
    </select>
    <select aria-label="Filter by health" value={healthFilter} onChange={e=>{setHealthFilter(e.target.value);setPage(1)}} className="h-9 rounded-lg border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700 focus:border-teal-600 focus:bg-white focus:outline-none">
     <option value="all">All statuses</option>
     <option value="healthy">Healthy</option>
     <option value="watch">Watch</option>
     <option value="dormant">Dormant</option>
     <option value="on_hold">On Hold</option>
    </select>
    <div className="relative flex-1 sm:w-72">
     <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/>
     <input value={q} onChange={e=>search(e.target.value)} placeholder="Search name, Sage code, territory, phone..." className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-9 pr-3 text-xs sm:text-sm outline-none focus:border-teal-600 focus:bg-white"/>
    </div>
   </div>
  </div>
  <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50/80 px-5 py-2.5 text-xs text-slate-500 border-b border-slate-100">
   <span>{visible.length===customers.length?`Showing all ${customers.length.toLocaleString()} customers`:`Showing ${visible.length.toLocaleString()} of ${customers.length.toLocaleString()} customers`}</span>
   {visible.length>0&&<span className="tabular-nums">Rows {start+1}–{Math.min(start+pageSize,visible.length)} of {visible.length.toLocaleString()}</span>}
  </div>
  <div className="hidden md:block overflow-x-auto">
   <table className="w-full text-sm">
    <thead className="border-b border-slate-200/80 bg-slate-50/60 text-[11px] uppercase tracking-wider text-slate-500">
     <tr>{['Customer','Sage code','Segment','Territory','Contact','Balance','Health','Next action'].map(h=><th key={h} className={`px-4 py-2.5 font-semibold ${h==='Balance'?'text-right':'text-left'}`}>{h}</th>)}</tr>
    </thead>
    <tbody className="divide-y divide-slate-100">
     {rows.map(c=><tr key={c.id} onClick={()=>onSelect(c)} className="cursor-pointer transition-colors hover:bg-slate-50/85">
      <td className="px-4 py-2.5"><p className="font-semibold text-slate-900">{c.trading_name||c.legal_name}</p>{c.trading_name&&c.trading_name!==c.legal_name&&<p className="text-xs text-slate-500">{c.legal_name}</p>}</td>
      <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{c.sage_customer_code||'—'}</td>
      <td className="px-4 py-2.5"><span className="rounded-md border border-teal-200/80 bg-teal-50/70 px-2 py-0.5 text-xs font-medium text-teal-800">{label(c.segment)}</span></td>
      <td className="px-4 py-2.5 text-xs text-slate-600">{c.area||'—'}</td>
      <td className="px-4 py-2.5 text-xs text-slate-700"><p>{c.primary_contact_name||'No contact'}</p>{c.primary_phone&&<p className="text-[11px] text-slate-400 font-mono">{c.primary_phone}</p>}</td>
      <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold tabular-nums text-slate-800">{amount(c.account_balance)}</td>
      <td className="px-4 py-2.5"><span className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-medium ${healthTone(c)}`}>{c.on_hold?'On Hold':label(c.health_status)}</span></td>
      <td className="px-4 py-2.5 text-xs text-slate-600 max-w-[200px] truncate">{c.next_action||'—'}</td>
     </tr>)}
     {!rows.length&&<tr><td colSpan={8} className="p-10 text-center text-slate-500">No customer records match this filter.</td></tr>}
    </tbody>
   </table>
  </div>
  <div className="block md:hidden divide-y divide-slate-100">
   {rows.map(c=><button key={c.id} type="button" onClick={()=>onSelect(c)} className="w-full text-left p-4 space-y-2 hover:bg-slate-50/80 transition-colors">
    <div className="flex items-start justify-between gap-2">
     <div className="min-w-0">
      <p className="font-semibold text-sm text-slate-900 truncate">{c.trading_name||c.legal_name}</p>
      <p className="text-xs font-mono text-slate-500">{c.sage_customer_code||'No Sage code'} · {c.area||'No area'}</p>
     </div>
     <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${healthTone(c)}`}>{c.on_hold?'On Hold':label(c.health_status)}</span>
    </div>
    <div className="flex items-center justify-between text-xs text-slate-600">
     <span>{label(c.segment)}{c.primary_phone?` · ${c.primary_phone}`:''}</span>
     <span className="font-mono font-bold text-slate-900 tabular-nums">{amount(c.account_balance)}</span>
    </div>
   </button>)}
   {!rows.length&&<div className="p-8 text-center text-xs text-slate-500">No customer records match this filter.</div>}
  </div>
  {pageCount>1&&<div className="flex items-center justify-between border-t border-slate-200 px-5 py-3"><button onClick={()=>setPage(activePage-1)} disabled={activePage===1} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-40">Previous</button><span className="text-xs text-slate-600 tabular-nums">Page {activePage} of {pageCount}</span><button onClick={()=>setPage(activePage+1)} disabled={activePage===pageCount} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-40">Next</button></div>}
 </section>;
}
function ReminderActions({customer,onReminder}:{customer:Customer;onReminder:(c:Customer,channel:'whatsapp'|'sms'|'done')=>void}){const reachable=Boolean(internationalPhone(customer.primary_phone));return <div className="flex shrink-0 gap-1.5">{reachable&&<button onClick={()=>onReminder(customer,'whatsapp')} title="Open a pre-written WhatsApp reminder" className="rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-800 hover:bg-emerald-100">WhatsApp</button>}{reachable&&<button onClick={()=>onReminder(customer,'sms')} title="Open a pre-written SMS reminder" className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-50">SMS</button>}<button onClick={()=>onReminder(customer,'done')} title="Called or otherwise handled" className="rounded-md border border-teal-200 px-2.5 py-1 text-xs font-bold text-teal-700 hover:bg-teal-50">Done</button></div>}
const rhythmText=(r:Rhythm)=>`Usually orders every ${r.typicalGapDays} days · last bought ${r.daysSince} days ago`;
function ActivityList({activities,customers,reminders,myReminders,userId,today,onSelect,onDone,onReminder}:{activities:CrmActivity[];customers:Customer[];reminders:ReorderReminder<Customer>[];myReminders:ReorderReminder<Customer>[];userId?:string;today:string;onSelect:(c:Customer|null)=>void;onDone:(a:CrmActivity)=>void;onReminder:(c:Customer,channel:'whatsapp'|'sms'|'done')=>void}){
 const [mine,setMine]=useState(true);
 const reorder=mine?myReminders:reminders;
 const scoped=activities.filter(a=>!mine||a.assigned_to===userId);
 const open=scoped.filter(a=>!a.completed_at&&a.due_date).sort((a,b)=>a.due_date!.localeCompare(b.due_date!));
 const week=dayKey(new Date(Date.now()+7*86400000));
 const overdueItems=open.filter(a=>dayKey(a.due_date!)<today);
 const todayItems=open.filter(a=>dayKey(a.due_date!)===today);
 const groups:[string,string,CrmActivity[]][]=[['Overdue','text-rose-700',overdueItems],['Today','text-amber-700',todayItems],['Next 7 days','text-teal-700',open.filter(a=>dayKey(a.due_date!)>today&&dayKey(a.due_date!)<=week)],['Later','text-slate-600',open.filter(a=>dayKey(a.due_date!)>week)]];
 const done=scoped.filter(a=>a.completed_at).sort((a,b)=>b.completed_at!.localeCompare(a.completed_at!)).slice(0,15);
 const customer=(id:string)=>customers.find(c=>c.id===id);
 const row=(a:CrmActivity,showDone:boolean)=>{const c=customer(a.customer_id);return <div key={a.id} className="flex items-center gap-3 py-3"><button onClick={()=>onSelect(c||null)} className="flex min-w-0 flex-1 items-center gap-3 text-left"><div className={`rounded-lg p-2 ${a.completed_at?'bg-emerald-50':'bg-amber-50'}`}><Activity className={`h-4 w-4 ${a.completed_at?'text-emerald-600':'text-amber-600'}`}/></div><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-slate-900">{a.subject}</p><p className="truncate text-xs text-slate-500">{c?.trading_name||c?.legal_name||'Unknown customer'} · {label(a.activity_type||'note')}{c?.primary_phone?` · ${c.primary_phone}`:''}</p></div></button><span className="shrink-0 text-xs font-medium text-slate-500 tabular-nums">{a.completed_at?`Done ${new Date(a.completed_at).toLocaleDateString(undefined,{day:'numeric',month:'short'})}`:`Due ${new Date(a.due_date!).toLocaleDateString(undefined,{day:'numeric',month:'short'})}`}</span>{showDone&&<button onClick={()=>onDone(a)} className="shrink-0 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-100">Done</button>}</div>};
 return <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
  <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 px-5 py-4">
   <div>
    <p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Action queue</p>
    <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Daily follow-ups & reorder reminders</h2>
    <p className="mt-0.5 text-xs sm:text-sm text-slate-500">Scheduled customer follow-ups and automated Sage buying-rhythm alerts.</p>
   </div>
   <div className="flex rounded-lg border border-slate-200 bg-slate-100/80 p-1 text-xs font-bold">
    {[[true,'My follow-ups'],[false,'Everyone']].map(([v,t])=><button key={String(v)} onClick={()=>setMine(v as boolean)} className={`rounded-md px-3 py-1.5 transition-colors ${mine===v?'bg-[#0c1b2a] text-white':'text-slate-600 hover:text-slate-900'}`}>{t as string}</button>)}
   </div>
  </div>
  <div className="grid grid-cols-2 sm:grid-cols-4 border-b border-slate-200 bg-slate-50/70 divide-x divide-slate-200/80">
   <div className="px-4 py-3"><span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Reorder Due</span><p className="mt-0.5 text-lg font-extrabold text-emerald-700 tabular-nums">{reorder.length}</p></div>
   <div className="px-4 py-3"><span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Overdue</span><p className="mt-0.5 text-lg font-extrabold text-rose-700 tabular-nums">{overdueItems.length}</p></div>
   <div className="px-4 py-3"><span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Due Today</span><p className="mt-0.5 text-lg font-extrabold text-amber-700 tabular-nums">{todayItems.length}</p></div>
   <div className="px-4 py-3"><span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Completed (30d)</span><p className="mt-0.5 text-lg font-extrabold text-slate-700 tabular-nums">{done.length}</p></div>
  </div>
  <div className="p-5">
   {reorder.length>0&&<div className="rounded-xl border border-emerald-200 bg-emerald-50/50 px-4"><p className="pt-3 text-xs font-extrabold uppercase tracking-wider text-emerald-800">Reorder due · {reorder.length}</p><p className="text-[11px] text-emerald-900/70">Customers past their usual buying rhythm from Sage invoices.</p><div className="divide-y divide-emerald-100">{reorder.map(({customer:c,rhythm:r})=><div key={c.id} className="flex flex-wrap items-center gap-3 py-3"><button onClick={()=>onSelect(c)} className="min-w-0 flex-1 text-left"><p className="truncate text-sm font-semibold text-slate-900">{c.trading_name||c.legal_name}</p><p className="truncate text-xs text-slate-600">{rhythmText(r)}{r.daysOverdue>0?` · ${r.daysOverdue} days late`:' · due today'}{c.primary_phone?` · ${c.primary_phone}`:' · no phone in CRM'}</p></button><ReminderActions customer={c} onReminder={onReminder}/></div>)}</div></div>}
   {groups.map(([title,color,items])=>items.length>0&&<div key={title} className="mt-5"><p className={`text-xs font-extrabold uppercase tracking-wider ${color}`}>{title} · {items.length}</p><div className="divide-y divide-slate-100">{items.map(a=>row(a,true))}</div></div>)}
   {!open.length&&!reorder.length&&<p className="mt-2 rounded-xl border border-dashed border-slate-300 px-4 py-10 text-center text-sm text-slate-500">No open follow-ups. Open a customer and log an activity with a follow-up date.</p>}
   {done.length>0&&<div className="mt-6 border-t border-slate-200 pt-4"><p className="text-xs font-extrabold uppercase tracking-wider text-slate-400">Recently completed</p><div className="divide-y divide-slate-100">{done.map(a=>row(a,false))}</div></div>}
  </div>
 </section>;
}
function Issues({issues,name,onResolve,onAdd}:{issues:Issue[];name:(id:string|null)=>string;onResolve:(i:Issue)=>void;onAdd:()=>void}){
 const [statusFilter,setStatusFilter]=useState<'open'|'resolved'|'all'>('open');
 const filtered=issues.filter(i=>{
   const isClosed=['resolved','closed'].includes(i.status);
   if(statusFilter==='open')return !isClosed;
   if(statusFilter==='resolved')return isClosed;
   return true;
 });
 const sevTone=(s:string)=>s==='critical'?'bg-rose-50 text-rose-700 border-rose-200':s==='high'?'bg-amber-50 text-amber-800 border-amber-200':s==='medium'?'bg-sky-50 text-sky-700 border-sky-200':'bg-slate-100 text-slate-600 border-slate-200';
 return <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xs">
  <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 px-5 py-4">
   <div>
    <p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Service recovery</p>
    <h2 className="mt-1 text-lg font-extrabold text-slate-900">Issues & service recovery</h2>
    <p className="mt-0.5 text-xs sm:text-sm text-slate-500">Complaints, delivery, quality, credit, and billing actions.</p>
   </div>
   <div className="flex flex-wrap items-center gap-2">
    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 text-xs font-semibold">
     {([['open','Open'],['resolved','Resolved'],['all','All']] as const).map(([k,lbl])=><button key={k} type="button" onClick={()=>setStatusFilter(k)} className={`rounded-md px-2.5 py-1.5 ${statusFilter===k?'bg-[#0c1b2a] text-white':'text-slate-600 hover:text-slate-900'}`}>{lbl}</button>)}
    </div>
    <button onClick={onAdd} className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 px-3.5 py-2 text-xs font-bold text-white shadow-xs"><Plus className="h-4 w-4"/>Log issue</button>
   </div>
  </div>
  <div className="hidden md:block overflow-x-auto">
   <table className="w-full text-sm">
    <thead className="border-b border-slate-200/80 bg-slate-50/70 text-[11px] uppercase tracking-wider text-slate-500"><tr>{['Issue','Customer','Type','Severity','Status','Due','Action'].map(h=><th key={h} className="px-4 py-2.5 text-left font-semibold">{h}</th>)}</tr></thead>
    <tbody className="divide-y divide-slate-100">
     {filtered.map(i=><tr key={i.id} className="hover:bg-slate-50/80"><td className="px-4 py-3"><p className="font-semibold text-slate-900">{i.subject}</p><p className="text-xs font-mono text-slate-500">{i.reference_number||'No reference'}</p></td><td className="px-4 py-3 text-slate-700">{name(i.customer_id)}</td><td className="px-4 py-3 text-xs text-slate-600">{label(i.issue_type)}</td><td className="px-4 py-3"><span className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-semibold ${sevTone(i.severity)}`}>{label(i.severity)}</span></td><td className="px-4 py-3 text-xs font-medium text-slate-700">{label(i.status)}</td><td className="px-4 py-3 text-xs text-slate-500 tabular-nums">{i.due_date||'—'}</td><td className="px-4 py-3">{!['resolved','closed'].includes(i.status)&&<button onClick={()=>onResolve(i)} className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-100">Resolve</button>}</td></tr>)}
     {!filtered.length&&<tr><td colSpan={7} className="p-10 text-center text-sm text-slate-500">No {statusFilter==='all'?'':statusFilter} issues found.</td></tr>}
    </tbody>
   </table>
  </div>
  <div className="block md:hidden divide-y divide-slate-100">
   {filtered.map(i=><div key={i.id} className="p-4 space-y-2">
    <div className="flex items-start justify-between gap-2">
     <div className="min-w-0"><p className="font-semibold text-sm text-slate-900">{i.subject}</p><p className="text-xs text-slate-500">{name(i.customer_id)} · {label(i.issue_type)}</p></div>
     <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${sevTone(i.severity)}`}>{label(i.severity)}</span>
    </div>
    <div className="flex items-center justify-between text-xs text-slate-500">
     <span>{label(i.status)}{i.due_date?` · Due ${i.due_date}`:''}</span>
     {!['resolved','closed'].includes(i.status)&&<button onClick={()=>onResolve(i)} className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-bold text-emerald-700">Resolve</button>}
    </div>
   </div>)}
   {!filtered.length&&<div className="p-8 text-center text-xs text-slate-500">No {statusFilter==='all'?'':statusFilter} issues found.</div>}
  </div>
 </section>;
}
function Drawer({customer,salesSummary,opportunities,activities,issues,onClose,onEdit,activityText,setActivityText,activityType,setActivityType,activityDue,setActivityDue,onActivity,onDone,rhythm,onReminder}:{customer:Customer;salesSummary:{s30:number;s90:number;docs90:number;lastDate:string}|null;opportunities:Opportunity[];activities:CrmActivity[];issues:Issue[];onClose:()=>void;onEdit:()=>void;activityText:string;setActivityText:(v:string)=>void;activityType:string;setActivityType:(v:string)=>void;activityDue:string;setActivityDue:(v:string)=>void;onActivity:(e:FormEvent)=>void;onDone:(a:CrmActivity)=>void;rhythm?:Rhythm;onReminder:(c:Customer,channel:'whatsapp'|'sms'|'done')=>void}){return <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/45" onClick={onClose}><aside className="h-full w-full max-w-xl overflow-y-auto bg-white shadow-2xl" onClick={e=>e.stopPropagation()}>
 <div className="bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-5 text-white">
  <div className="flex items-start justify-between gap-3">
   <div className="min-w-0">
    <div className="flex flex-wrap items-center gap-2">
     <span className="border border-[#f39200]/70 bg-[#f39200]/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#ffc36b]">Customer 360</span>
     {customer.on_hold&&<span className="rounded-full bg-rose-500/20 border border-rose-400/30 px-2 py-0.5 text-[10px] font-bold text-rose-200">On Hold</span>}
    </div>
    <h2 className="mt-1.5 text-xl font-extrabold text-white truncate">{customer.trading_name||customer.legal_name}</h2>
    <p className="text-xs text-slate-300 mt-0.5">{customer.sage_customer_code||'No Sage account mapped'} · {label(customer.segment)}{customer.area?` · ${customer.area}`:''}</p>
   </div>
   <div className="flex gap-2 shrink-0">
    <button onClick={onEdit} className="rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-bold text-white hover:bg-white/20">Edit</button>
    <button onClick={onClose} className="rounded-lg bg-white/10 p-1.5 hover:bg-rose-500/80 transition-colors"><X className="h-4 w-4 text-white"/></button>
   </div>
  </div>
  {(customer.primary_phone||customer.primary_email)&&<div className="mt-3 flex flex-wrap gap-2">
   {customer.primary_phone&&<a href={`tel:${customer.primary_phone.replace(/[^+\d]/g,'')}`} className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500/20 border border-teal-400/30 px-2.5 py-1 text-xs font-semibold text-teal-200 hover:bg-teal-500/30"><Phone className="h-3.5 w-3.5"/>Call {customer.primary_phone}</a>}
   {customer.primary_email&&<a href={`mailto:${customer.primary_email}`} className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 border border-white/15 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:bg-white/20"><Mail className="h-3.5 w-3.5"/>Email</a>}
  </div>}
 </div>
 <div className="p-6">
 <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
  <Mini title="Health" value={customer.on_hold?'On Hold':label(customer.health_status)}/>
  <Mini title="Sage balance" value={amount(customer.account_balance)}/>
  <Mini title="Sales · 30d" value={salesSummary?amount(salesSummary.s30):'—'}/>
  <Mini title="Sales · 90d" value={salesSummary?amount(salesSummary.s90):'—'}/>
 </div>
 {salesSummary&&<p className="mt-2 text-[11px] text-slate-500">Sage history: {salesSummary.docs90} invoice(s) in last 90 days · Last purchase {date(salesSummary.lastDate)}</p>}
 <div className="mt-5 space-y-2 text-sm text-slate-600">{customer.primary_contact_name&&<p className="flex gap-2"><UserRound className="h-4 w-4 text-slate-400"/>{customer.primary_contact_name}</p>}{customer.primary_phone&&<p className="flex gap-2"><Phone className="h-4 w-4 text-slate-400"/>{customer.primary_phone}</p>}{customer.primary_email&&<p className="flex gap-2"><Mail className="h-4 w-4 text-slate-400"/>{customer.primary_email}</p>}{customer.physical_address&&<p className="flex gap-2"><MapPin className="h-4 w-4 text-slate-400"/>{customer.physical_address}</p>}{customer.delivery_address&&<p className="flex gap-2"><Truck className="h-4 w-4 text-slate-400"/>Delivery: {customer.delivery_address}</p>}</div><Section title="Buying rhythm">{rhythm?<div className="flex flex-wrap items-center gap-3"><div className="min-w-0 flex-1"><p className="text-sm text-slate-700">{rhythmText(rhythm)}</p><p className={`mt-1 text-xs font-semibold ${rhythm.daysOverdue>=0?'text-emerald-700':'text-slate-500'}`}>{rhythm.daysOverdue>=0?`Reorder due${rhythm.daysOverdue>0?` · ${rhythm.daysOverdue} days late`:' today'}`:`Next order expected ${date(rhythm.expectedDate)}`} · {rhythm.purchases} purchases in Sage history</p></div><ReminderActions customer={customer} onReminder={onReminder}/></div>:<p className="text-sm text-slate-500">Not enough Sage invoice history to estimate a buying rhythm (needs 3 or more purchase days).</p>}</Section><Section title="Next action"><p className="text-sm text-slate-600">{customer.next_action||'No next action recorded.'}</p></Section><Section title="Opportunities">{opportunities.map(o=><div key={o.id} className="mt-2 border-l-2 border-teal-500 bg-slate-50 p-3"><div className="flex justify-between"><p className="text-sm font-semibold">{o.title}</p><span className="font-mono text-sm font-bold text-teal-700">{amount(o.estimated_value)}</span></div></div>)}{!opportunities.length&&<p className="text-sm text-slate-500">No opportunities.</p>}</Section><Section title="Log relationship activity"><form onSubmit={onActivity} className="space-y-2"><div className="flex gap-2"><select value={activityType} onChange={e=>setActivityType(e.target.value)} className="rounded-md border border-slate-200 bg-white px-2 py-2 text-sm">{activityTypes.map(t=><option key={t} value={t}>{label(t)}</option>)}</select><input value={activityText} onChange={e=>setActivityText(e.target.value)} placeholder="What happened or what to do next" className="min-w-0 flex-1 rounded-md border border-slate-200 px-3 py-2 text-sm"/></div><div className="flex items-center gap-2"><label className="flex flex-1 items-center gap-2 text-xs font-medium text-slate-500">Follow up on<input type="date" min={dayKey(new Date())} value={activityDue} onChange={e=>setActivityDue(e.target.value)} className="rounded-md border border-slate-200 px-2 py-1.5 text-sm text-slate-700"/></label><button className="rounded-md bg-[#0B1F36] px-3 py-2 text-sm font-bold text-white">{activityDue?'Set follow-up':'Log'}</button></div></form>{activities.slice(0,8).map(a=><div key={a.id} className="mt-2 flex gap-3 border-b border-slate-100 py-2"><Activity className={`mt-0.5 h-4 w-4 ${!a.completed_at&&a.due_date?'text-amber-600':'text-teal-600'}`}/><div className="min-w-0 flex-1"><p className="text-sm text-slate-800">{a.subject}</p><p className="text-xs text-slate-500">{label(a.activity_type||'note')} · {new Date(a.activity_date).toLocaleString()}{!a.completed_at&&a.due_date?` · due ${new Date(a.due_date).toLocaleDateString(undefined,{day:'numeric',month:'short'})}`:''}</p></div>{!a.completed_at&&a.due_date&&<button onClick={()=>onDone(a)} className="h-fit rounded-md border border-emerald-200 px-2 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-50">Done</button>}</div>)}</Section><Section title="Open issues">{issues.map(i=><div key={i.id} className="mt-2 border-l-2 border-amber-400 bg-amber-50/50 p-3 text-sm"><p className="font-semibold">{i.subject}</p><p className="mt-1 text-xs text-slate-500">{label(i.issue_type)} · {label(i.status)}</p></div>)}{!issues.length&&<p className="text-sm text-slate-500">No open issues.</p>}</Section></div></aside></div>}
function HeaderMetric({title,value,sub}:{title:string;value:string|number;sub?:string}){return <div className="border-b border-white/10 px-5 py-4 last:border-b-0 sm:border-r lg:border-b-0 lg:last:border-r-0"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{title}</p><p className="mt-1.5 text-2xl font-extrabold tabular-nums text-white">{value}</p>{sub&&<p className="mt-0.5 text-xs text-slate-400">{sub}</p>}</div>}
function Mini({title,value}:{title:string;value:string}){return <div className="rounded-lg border border-slate-200 bg-slate-50 p-3"><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{title}</p><p className="mt-1 font-bold text-sm text-slate-900 tabular-nums">{value}</p></div>}
function Section({title,children}:{title:string;children:ReactNode}){return <section className="mt-7 border-t border-slate-200 pt-5"><h3 className="font-bold text-slate-900">{title}</h3><div className="mt-3">{children}</div></section>}
function Input({title,value,set,type='text'}:{title:string;value:string;set:(v:string)=>void;type?:string}){return <label className="block text-sm"><span className="font-medium text-slate-600">{title}</span><input required={title.includes('*')} type={type} value={value} onChange={e=>set(e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"/></label>}
function Select({title,value,set,options,required=false}:{title:string;value:string;set:(v:string)=>void;options:string[][];required?:boolean}){return <label className="block text-sm"><span className="font-medium text-slate-600">{title}</span><select required={required} value={value} onChange={e=>set(e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm">{options.map(([key,text])=><option key={key} value={key}>{text}</option>)}</select></label>}
function Modal({title,close,children}:{title:string;close:()=>void;children:ReactNode}){return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onClick={close}><div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-800 bg-white shadow-2xl" onClick={e=>e.stopPropagation()}><div className="flex items-center justify-between bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-4 text-white"><h2 className="text-lg font-extrabold tracking-tight text-white">{title}</h2><button type="button" onClick={close} className="rounded-lg bg-white/10 p-1.5 hover:bg-rose-500/80 transition-colors"><X className="h-4 w-4 text-white"/></button></div><div className="p-6">{children}</div></div></div>}
function Actions({cancel}:{cancel:()=>void}){return <div className="mt-6 flex justify-end gap-2"><button type="button" onClick={cancel} className="rounded-md border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700">Cancel</button><button className="rounded-md bg-teal-600 px-4 py-2 text-sm font-bold text-white">Save</button></div>}
