import { DragEvent, FormEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import CustomerHealthDashboard from '../components/crm/CustomerHealthDashboard';
import MerchandiserIdentityGate, { useActiveMerchandiser } from '../components/crm/MerchandiserIdentityGate';
import { buildRhythms, internationalPhone, reorderMessage, reorderReminders, smsLink, whatsappLink, type ReorderReminder, type Rhythm } from '../lib/crmReorder';
import { Activity, AlertTriangle, ArrowRight, BadgeDollarSign, CalendarDays, CheckCircle2, FileText, GripVertical, ListChecks, Mail, MapPin, MessageSquare, Phone, Plus, RefreshCw, Search, ShieldAlert, ShieldCheck, Target, Trash2, TrendingUp, Truck, UserRound, Users, X } from 'lucide-react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';

type Tab = 'overview' | 'quotations' | 'pipeline' | 'customers' | 'debtors' | 'activities' | 'issues';
type Customer = { id:string; legal_name:string; trading_name:string|null; sage_customer_code:string|null; segment:string; lifecycle_stage:string|null; status:string; health_status:string; area:string|null; primary_contact_name:string|null; primary_email:string|null; primary_phone:string|null; account_balance:number|null; credit_limit:number|null; payment_terms:string|null; on_hold:boolean; next_action:string|null; physical_address:string|null; delivery_address:string|null; account_owner:string|null; sage_rep_name:string|null; last_purchase_at:string|null };
type QuoteLine = { formulation_id:string|null; item_code:string; description:string; quantity:number; unit_price:number; discount_pct:number; line_total:number };
type Quotation = { id:string; quote_number:string; revision:number; customer_id:string; rep_id:string|null; rep_name:string|null; status:string; credit_check_status:string; credit_override_reason:string|null; discount_pct:number; subtotal:number; discount_amount:number; total_amount:number; valid_until:string|null; notes:string|null; lines:QuoteLine[]; opportunity_id:string|null; created_at:string };
type ProductOption = { id:string; code:string; name:string; sage_code:string|null };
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

const CRM_CACHE_KEY = 'plantcontrol_crm_cache_v1';

async function loadAllCustomers(){
 const pageSize=1000; const records:Customer[]=[];
 const cols='id,legal_name,trading_name,sage_customer_code,segment,lifecycle_stage,status,health_status,area,primary_contact_name,primary_email,primary_phone,account_balance,credit_limit,payment_terms,on_hold,next_action,physical_address,delivery_address,account_owner,sage_rep_name,last_purchase_at';
 for(let from=0;;from+=pageSize){
  const {data,error}=await supabase.from('crm_customers').select(cols).order('legal_name').order('id').range(from,from+pageSize-1);
  if(error) throw error;
  const page=(data||[]) as Customer[];
  records.push(...page);
  if(page.length<pageSize) return records;
 }
}

async function loadAllCustomerSales(){
 const pageSize=1000; const records:CustomerSale[]=[];
 const cutoff180=new Date(Date.now()-180*86400000).toISOString().slice(0,10);
 for(let from=0;;from+=pageSize){
  const {data,error}=await supabase.from('crm_customer_sales_daily').select('invoice_date,sage_customer_code,sage_customer_name,sales_channel,document_count,total_sales_amount').gte('invoice_date',cutoff180).order('invoice_date',{ascending:false}).order('sage_customer_code').order('sales_channel').range(from,from+pageSize-1);
  if(error) throw error;
  const page=(data||[]) as CustomerSale[];
  records.push(...page);
  if(page.length<pageSize) return records;
 }
}

 export default function CRMPage(){
 const {user,profile}=useAuth(); const {activeMerchandiserLabel}=useActiveMerchandiser(); const [tab,setTab]=useState<Tab>('overview'); const [customers,setCustomers]=useState<Customer[]>([]); const [sales,setSales]=useState<CustomerSale[]>([]); const [stages,setStages]=useState<Stage[]>([]); const [opportunities,setOpportunities]=useState<Opportunity[]>([]); const [activities,setActivities]=useState<CrmActivity[]>([]); const [issues,setIssues]=useState<Issue[]>([]); const [quotations,setQuotations]=useState<Quotation[]>([]); const [products,setProducts]=useState<ProductOption[]>([]); const [loading,setLoading]=useState(true); const [query,setQuery]=useState(''); const [selected,setSelected]=useState<Customer|null>(null); const [modal,setModal]=useState<'deal'|'customer'|'issue'|'quote'|null>(null); const [editingCustomerId,setEditingCustomerId]=useState<string|null>(null); const [deal,setDeal]=useState({title:'',customer_id:'',product_interest:'feed',stage_id:'',estimated_value:'',expected_close_date:''}); const [customer,setCustomer]=useState({legal_name:'',trading_name:'',sage_customer_code:'',segment:'commercial',primary_contact_name:'',primary_email:'',primary_phone:'',area:'',credit_limit:'',payment_terms:'',on_hold:false}); const [issue,setIssue]=useState({customer_id:'',subject:'',issue_type:'complaint',severity:'medium',reference_number:'',due_date:''}); const [quoteForm,setQuoteForm]=useState({customer_id:'',valid_until:dayKey(new Date(Date.now()+7*86400000)),notes:'',override_reason:'',lines:[{formulation_id:'',item_code:'',description:'',quantity:1,unit_price:0,discount_pct:0}]}); const [dealOrders,setDealOrders]=useState<DealOrder[]>([]); const [activityText,setActivityText]=useState(''); const [activityType,setActivityType]=useState('call'); const [activityDue,setActivityDue]=useState('');
 const [salesStatus,setSalesStatus]=useState<'loading'|'ready'|'error'>('loading');
 const [recordsError,setRecordsError]=useState(false);
 const recordsRequest=useRef(0);
 const salesRequest=useRef(0);
 const isFinanceOrAdmin=['admin','finance','accountant'].includes((profile?.role||'').toLowerCase());

 const load=useCallback(async(silent=false)=>{
   const request=++recordsRequest.current;
   if(!silent)setLoading(true);
   setRecordsError(false);
   try {
     const [customerRows,stageRows,dealRows,activityRows,issueRows,orderRows,quoteRows,productRows]=await Promise.all([
       loadAllCustomers(),
       supabase.from('crm_pipeline_stages').select('*').eq('is_active',true).order('stage_order'),
       supabase.from('crm_opportunities').select('*').order('updated_at',{ascending:false}),
       supabase.from('crm_activities').select('*').or(`completed_at.is.null,completed_at.gte.${new Date(Date.now()-30*86400000).toISOString()}`).order('activity_date',{ascending:false}).limit(1000),
       supabase.from('crm_issues').select('*').order('created_at',{ascending:false}),
       supabase.from('dispatch_orders').select('id,dispatch_number,status,crm_opportunity_id').not('crm_opportunity_id','is',null),
       supabase.from('crm_quotations').select('*').order('created_at',{ascending:false}),
       supabase.from('formulations').select('id,code,name,sage_code').eq('status','active').order('name'),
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
     if(!quoteRows.error)setQuotations((quoteRows.data||[]) as Quotation[]);
     if(!productRows.error)setProducts((productRows.data||[]) as ProductOption[]);
     try {
       sessionStorage.setItem(CRM_CACHE_KEY, JSON.stringify({
         customers: customerRows,
         stages: stageRows.data || [],
         opportunities: dealRows.data || [],
         activities: activityRows.data || [],
         issues: issueRows.data || [],
         dealOrders: orderRows.error ? [] : (orderRows.data || []),
         quotations: quoteRows.error ? [] : (quoteRows.data || []),
         products: productRows.error ? [] : (productRows.data || []),
       }));
     } catch { /* ignore storage quota */ }
   } catch {
     if(request===recordsRequest.current)setRecordsError(true);
   } finally {
     if(request===recordsRequest.current)setLoading(false);
   }
 },[]);

 const loadSales=useCallback(async(silent=false)=>{
   const request=++salesRequest.current;
   if(!silent)setSalesStatus('loading');
   try {
     const rows=await loadAllCustomerSales();
     if(request!==salesRequest.current)return;
     setSales(rows);
     setSalesStatus('ready');
     try {
       sessionStorage.setItem(`${CRM_CACHE_KEY}_sales`, JSON.stringify(rows));
     } catch { /* ignore storage quota */ }
   } catch {
     if(request===salesRequest.current)setSalesStatus('error');
   }
 },[]);

 useEffect(()=>{
   let hasCached=false;
   try {
     const raw=sessionStorage.getItem(CRM_CACHE_KEY);
     if(raw){
       const cached=JSON.parse(raw);
       if(Array.isArray(cached.customers)&&cached.customers.length){
         setCustomers(cached.customers);
         setStages(cached.stages||[]);
         setOpportunities(cached.opportunities||[]);
         setActivities(cached.activities||[]);
         setIssues(cached.issues||[]);
         setDealOrders(cached.dealOrders||[]);
         setQuotations(cached.quotations||[]);
         setProducts(cached.products||[]);
         setLoading(false);
         hasCached=true;
       }
     }
     const rawSales=sessionStorage.getItem(`${CRM_CACHE_KEY}_sales`);
     if(rawSales){
       const cachedSales=JSON.parse(rawSales);
       if(Array.isArray(cachedSales)&&cachedSales.length){
         setSales(cachedSales);
         setSalesStatus('ready');
       }
     }
   } catch { /* ignore parse errors */ }
   void load(hasCached);
   void loadSales(hasCached);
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
 const startCustomer=(existing?:Customer)=>{setEditingCustomerId(existing?.id||null);setCustomer({legal_name:existing?.legal_name||'',trading_name:existing?.trading_name||'',sage_customer_code:existing?.sage_customer_code||'',segment:existing?.segment||'commercial',primary_contact_name:existing?.primary_contact_name||'',primary_email:existing?.primary_email||'',primary_phone:existing?.primary_phone||'',area:existing?.area||'',credit_limit:existing?.credit_limit!=null?String(existing.credit_limit):'',payment_terms:existing?.payment_terms||'',on_hold:Boolean(existing?.on_hold)});setModal('customer')};
 const saveCustomer=async(e:FormEvent)=>{e.preventDefault();const payload={legal_name:customer.legal_name,trading_name:customer.trading_name||null,sage_customer_code:customer.sage_customer_code||null,segment:customer.segment,primary_contact_name:customer.primary_contact_name||null,primary_email:customer.primary_email||null,primary_phone:customer.primary_phone||null,area:customer.area||null,...(isFinanceOrAdmin?{credit_limit:customer.credit_limit!==''?Number(customer.credit_limit):null,payment_terms:customer.payment_terms||null,on_hold:customer.on_hold}:{})};const query=editingCustomerId?supabase.from('crm_customers').update(payload).eq('id',editingCustomerId):supabase.from('crm_customers').insert({...payload,created_by:user?.id});const {error}=await query;if(error)return toast.error(error.message);toast.success(editingCustomerId?'Customer updated':'Customer created');setModal(null);setEditingCustomerId(null);load()};
 const openQuoteModal=()=>{setQuoteForm({customer_id:'',valid_until:dayKey(new Date(Date.now()+7*86400000)),notes:'',override_reason:'',lines:[{formulation_id:'',item_code:'',description:'',quantity:1,unit_price:0,discount_pct:0}]});setModal('quote')};
 const saveQuote=async(e:FormEvent)=>{
   e.preventDefault();
   if(!quoteForm.customer_id)return toast.error('Select a customer');
   const validLines=quoteForm.lines.filter(l=>(l.formulation_id||l.description.trim())&&Number(l.quantity)>0&&Number(l.unit_price)>0).map(l=>{
     const gross=Number(l.quantity)*Number(l.unit_price);
     const disc=Math.max(0,Math.min(100,Number(l.discount_pct||0)));
     return {...l,formulation_id:l.formulation_id||null,quantity:Number(l.quantity),unit_price:Number(l.unit_price),discount_pct:disc,line_total:Math.round(gross*(1-disc/100)*100)/100};
   });
   if(!validLines.length)return toast.error('Add at least one product line with quantity and unit price');
   const cust=customers.find(c=>c.id===quoteForm.customer_id);
   const subtotal=validLines.reduce((s,l)=>s+l.quantity*l.unit_price,0);
   const totalAmount=validLines.reduce((s,l)=>s+l.line_total,0);
   const discountAmount=Math.round((subtotal-totalAmount)*100)/100;
   const maxDiscPct=Math.max(...validLines.map(l=>l.discount_pct),0);
   const bal=Number(cust?.account_balance||0);
   const lim=cust?.credit_limit!=null?Number(cust.credit_limit):null;
   const creditBlocked=Boolean(cust?.on_hold)||(lim!==null&&lim>0&&(bal+totalAmount)>lim);
   const needsApproval=creditBlocked||maxDiscPct>5;
   const quoteNumber=`QT-${new Date().toISOString().slice(2,10).replaceAll('-','')}-${String(Math.floor(100+Math.random()*900))}`;
   const {error}=await supabase.from('crm_quotations').insert({
     quote_number:quoteNumber,
     customer_id:quoteForm.customer_id,
     rep_id:user?.id||null,
     rep_name:profile?.full_name||user?.email?.split('@')[0]||'Rep',
     status:needsApproval?'pending_credit_approval':'approved',
     credit_check_status:creditBlocked?'blocked':maxDiscPct>5?'discount_review':'passed',
     credit_override_reason:quoteForm.override_reason.trim()||null,
     discount_pct:maxDiscPct,
     subtotal:Math.round(subtotal*100)/100,
     discount_amount:discountAmount,
     total_amount:Math.round(totalAmount*100)/100,
     valid_until:quoteForm.valid_until||null,
     notes:quoteForm.notes.trim()||null,
     lines:validLines,
   });
   if(error)return toast.error(error.message);
   toast.success(needsApproval?`Quotation ${quoteNumber} saved — flagged for Finance/Credit approval`:`Quotation ${quoteNumber} approved`);
   setModal(null);load();
 };
 const approveQuote=async(q:Quotation,withOverride=false)=>{
   if(!isFinanceOrAdmin)return toast.error('Only Finance or Admin can approve credit/discount exceptions');
   const reason=withOverride?(window.prompt('Enter Finance credit override reason (logged in audit trail):')||'').trim():null;
   if(withOverride&&!reason)return;
   const {error}=await supabase.from('crm_quotations').update({
     status:'approved',
     credit_check_status:withOverride?'override_approved':'passed',
     credit_override_by:withOverride?user?.id||null:null,
     credit_override_reason:reason||q.credit_override_reason,
     approved_by:user?.id||null,
     approved_at:new Date().toISOString(),
   }).eq('id',q.id);
   if(error)return toast.error(error.message);
   toast.success(`Quotation ${q.quote_number} approved`);
   load();
 };
 const convertQuoteToOrder=async(q:Quotation)=>{
   const cust=customers.find(c=>c.id===q.customer_id);
   if(cust?.on_hold)return toast.error('Account is On Hold — Finance override required before converting to order');
   const wonStage=stages.find(s=>s.stage_type==='won')||stages[stages.length-1];
   const {data:opp,error:oppErr}=await supabase.from('crm_opportunities').insert({
     title:`${q.quote_number} · ${cust?.trading_name||cust?.legal_name||'Order'}`,
     customer_id:q.customer_id,
     product_interest:'feed',
     stage_id:wonStage?.id||null,
     estimated_value:q.total_amount,
     status:wonStage?.stage_type==='won'?'won':'open',
     probability:wonStage?.probability??100,
     created_by:user?.id,
   }).select('id').single();
   if(oppErr)return toast.error(oppErr.message);
   const {error:qErr}=await supabase.from('crm_quotations').update({status:'converted',opportunity_id:opp?.id||null}).eq('id',q.id);
   if(qErr)return toast.error(qErr.message);
   toast.success(`Converted ${q.quote_number} to Sales Order / Pipeline`);
   load();
 };
 const notifyManagement=(c:Customer,message:string,channel:'whatsapp'|'sms')=>{
   const phone=internationalPhone(c.primary_phone)||'';
   const url=channel==='whatsapp'?`https://wa.me/${phone.replace(/[^\d]/g,'')}?text=${encodeURIComponent(message)}`:`sms:${phone}?body=${encodeURIComponent(message)}`;
   window.open(url,'_blank','noopener');
 };
 const saveIssue=async(e:FormEvent)=>{e.preventDefault();const {error}=await supabase.from('crm_issues').insert({...issue,customer_id:issue.customer_id||null,created_by:user?.id});if(error)return toast.error(error.message);toast.success('Issue logged');setModal(null);load()};
 const move=async(o:Opportunity,s:Stage)=>{const status=s.stage_type==='won'?'won':s.stage_type==='lost'?'lost':'open';const {error}=await supabase.from('crm_opportunities').update({stage_id:s.id,status,probability:s.probability}).eq('id',o.id);if(error)toast.error(error.message);else{toast.success(`Moved to ${s.name}`);load()}};
 const resolve=async(i:Issue)=>{const {error}=await supabase.from('crm_issues').update({status:'resolved',resolved_at:new Date().toISOString()}).eq('id',i.id);if(error)toast.error(error.message);else load()};
 const addActivity=async(e:FormEvent)=>{e.preventDefault();if(!selected||!activityText.trim())return;const now=new Date().toISOString();const due=activityDue?new Date(`${activityDue}T09:00:00`).toISOString():null;const taggedSubject=activeMerchandiserLabel?`[${activeMerchandiserLabel}] ${activityText.trim()}`:activityText.trim();const {error}=await supabase.from('crm_activities').insert({customer_id:selected.id,activity_type:activityType,subject:taggedSubject,due_date:due,completed_at:due?null:now,assigned_to:user?.id,created_by:user?.id});if(error)return toast.error(error.message);const {error:customerError}=await supabase.from('crm_customers').update(due?{last_activity_at:now,next_action:taggedSubject,next_contact_at:due}:{last_activity_at:now}).eq('id',selected.id);if(customerError)toast.error(customerError.message);else if(due)setSelected({...selected,next_action:taggedSubject});toast.success(due?`Follow-up set for ${date(activityDue)}`:'Activity logged');setActivityText('');setActivityDue('');load()};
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
 <MerchandiserIdentityGate />
 <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0a1829] via-[#0d2137] to-[#0b2336] text-white shadow-xl shadow-slate-950/15">
   <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-500/10 blur-3xl"/>
   <div className="pointer-events-none absolute -left-16 bottom-0 h-48 w-48 rounded-full bg-[#f39200]/10 blur-3xl"/>
   <div className="relative flex flex-wrap items-start justify-between gap-4 px-5 py-5 lg:px-6">
     <div>
       <div className="flex flex-wrap items-center gap-2">
         <span className="border border-[#f39200]/70 bg-[#f39200]/10 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-[#ffc36b]">Order-to-Cash CRM</span>
         <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300"><span className="h-2 w-2 rounded-full bg-emerald-400"/>Sage sales & credit connected</span>
       </div>
       <h1 className="mt-2 text-2xl font-extrabold tracking-tight text-white">CRM & Order-to-Cash Workspace</h1>
       <p className="mt-1 max-w-2xl text-xs sm:text-sm text-slate-300">Manage leads, quotations, credit control, sales orders, dispatch tracking, and real-time debtors.</p>
     </div>
     <div className="flex flex-wrap gap-2">
       <button onClick={refresh} disabled={loading || salesStatus==='loading'} className="inline-flex disabled:opacity-60 items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-white/10 transition-colors"><RefreshCw className={`h-4 w-4 ${loading||salesStatus==='loading'?'animate-spin':''}`}/>Refresh</button>
       <button onClick={openQuoteModal} className="inline-flex items-center gap-2 rounded-lg bg-teal-500 px-3.5 py-2 text-xs sm:text-sm font-bold text-slate-950 hover:bg-teal-400 transition-colors shadow-sm"><FileText className="h-4 w-4"/>New quotation</button>
       <button onClick={()=>setModal('deal')} className="inline-flex items-center gap-2 rounded-lg border border-white/20 bg-white/10 px-3.5 py-2 text-xs sm:text-sm font-bold text-white hover:bg-white/15 transition-colors"><Plus className="h-4 w-4"/>New deal</button>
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
 <div className="flex items-center gap-1.5 overflow-x-auto rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-[11px] font-semibold text-slate-600 shadow-2xs">
   {([
     ['Lead / Prospect', customers.filter(c=>['lead','prospect'].includes((c.lifecycle_stage||'').toLowerCase())||c.segment==='prospect').length, 'customers'],
     ['Customers', customers.length, 'customers'],
     ['Quotations', quotations.length, 'quotations'],
     ['Sales Orders', opportunities.filter(o=>o.status==='won'||o.status==='open').length, 'pipeline'],
     ['Dispatched', dealOrders.length, 'pipeline'],
     ['Debtors', customers.filter(c=>Number(c.account_balance||0)>0).length, 'debtors'],
   ] as [string,number,Tab][]).map(([lbl,cnt,targetTab],idx,arr)=><span key={lbl} className="inline-flex items-center gap-1.5 shrink-0">
     <button type="button" onClick={()=>setTab(targetTab)} className={`rounded-md px-2.5 py-1 font-bold tabular-nums transition-colors ${tab===targetTab?'bg-[#0c1b2a] text-white':'bg-slate-100 text-slate-800 hover:bg-teal-50 hover:text-teal-900'}`}>{lbl} <span className={tab===targetTab?'text-teal-300':'text-teal-700'}>({cnt})</span></button>
     {idx<arr.length-1&&<ArrowRight className="h-3 w-3 text-slate-300 shrink-0"/>}
   </span>)}
 </div>
 <div className="flex items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/90 bg-slate-100/80 p-1.5">{nav('overview','Customer health',<TrendingUp className="h-4 w-4"/>)}{nav('quotations','Quotations',<FileText className="h-4 w-4"/>,quotations.filter(q=>q.status==='pending_credit_approval').length||quotations.length)}{nav('pipeline','Pipeline',<Target className="h-4 w-4"/>,open.length)}{nav('customers','Customers',<Users className="h-4 w-4"/>,customers.length)}{nav('debtors','Debtors & credit',<BadgeDollarSign className="h-4 w-4"/>,customers.filter(c=>c.on_hold||(c.credit_limit&&Number(c.account_balance||0)>Number(c.credit_limit))).length)}{nav('activities','Follow-ups',<ListChecks className="h-4 w-4"/>,myDue)}{nav('issues','Issues & service',<AlertTriangle className="h-4 w-4"/>,actionCount)}</div>
 {recordsError&&<div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"><span>CRM records could not be refreshed.</span><button onClick={load} className="font-semibold underline">Retry records</button></div>}
 {salesStatus==='error'&&<div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"><span>Sales history could not be refreshed.</span><button onClick={loadSales} className="font-semibold underline">Retry sales</button></div>}
 {tab==='quotations'&&<QuotationsBoard quotations={quotations} customers={customers} name={name} isFinanceOrAdmin={isFinanceOrAdmin} onNew={openQuoteModal} onApprove={approveQuote} onConvert={convertQuoteToOrder} onSelectCustomer={setSelected} onNotify={notifyManagement}/>}
 {tab==='debtors'&&<DebtorsMonitor customers={customers} onSelect={setSelected} onNotify={notifyManagement}/>}
 {tab==='pipeline'&&<PipelineBoard stages={stages} opportunities={opportunities} dealOrders={dealOrders} query={query} setQuery={setQuery} name={name} loading={loading} onMove={move} onAdd={()=>setModal('deal')}/>} {tab==='overview'&&(salesStatus==='loading'&&!sales.length
   ? <section aria-busy="true" className="rounded-xl border border-slate-200 bg-white p-5"><p role="status" className="text-sm font-semibold text-slate-700">Loading sales history…</p><div aria-hidden="true" className="mt-4 grid gap-3 sm:grid-cols-3">{[0,1,2].map(i=><div key={i} className="h-20 rounded-lg bg-slate-100 motion-safe:animate-pulse"/>)}</div></section>
   : (salesStatus!=='error'||sales.length>0)&&<CustomerHealthDashboard customers={customers} sales={sales} onSelect={setSelected}/>)} {tab==='customers'&&<Customers customers={customers} onSelect={setSelected}/>} {tab==='activities'&&<ActivityList activities={activities} customers={customers} reminders={reminders} myReminders={myReminders} userId={user?.id} today={today} onSelect={setSelected} onDone={completeActivity} onReminder={handleReminder}/>} {tab==='issues'&&<Issues issues={issues} name={name} onResolve={resolve} onAdd={()=>setModal('issue')}/>}
 {selected&&<Drawer customer={selected} salesSummary={selectedSales} opportunities={opportunities.filter(x=>x.customer_id===selected.id)} activities={activities.filter(x=>x.customer_id===selected.id)} issues={issues.filter(x=>x.customer_id===selected.id&&!['resolved','closed'].includes(x.status))} onClose={()=>setSelected(null)} onEdit={()=>startCustomer(selected)} activityText={activityText} setActivityText={setActivityText} activityType={activityType} setActivityType={setActivityType} activityDue={activityDue} setActivityDue={setActivityDue} onActivity={addActivity} onDone={completeActivity} rhythm={rhythmFor(selected)} onReminder={handleReminder}/>}
 {modal==='deal'&&<Modal title="New opportunity" close={()=>setModal(null)}><form onSubmit={saveDeal} className="space-y-4"><Input title="Opportunity title *" value={deal.title} set={v=>setDeal({...deal,title:v})}/><Select title="Customer" value={deal.customer_id} set={v=>setDeal({...deal,customer_id:v})} options={[['','Select customer'],...customers.map(c=>[c.id,c.trading_name||c.legal_name])]} required/><div className="grid gap-4 md:grid-cols-2"><Select title="Product interest" value={deal.product_interest} set={v=>setDeal({...deal,product_interest:v})} options={[['feed','Feed'],['chicks','Chicks'],['feed_and_chicks','Feed + chicks'],['other','Other']]}/><Select title="Pipeline stage" value={deal.stage_id||stages[0]?.id||''} set={v=>setDeal({...deal,stage_id:v})} options={stages.map(s=>[s.id,s.name])}/><Input title="Estimated value" value={deal.estimated_value} set={v=>setDeal({...deal,estimated_value:v})} type="number"/><Input title="Expected close" value={deal.expected_close_date} set={v=>setDeal({...deal,expected_close_date:v})} type="date"/></div><Actions cancel={()=>setModal(null)}/></form></Modal>}
 {modal==='customer'&&<Modal title={editingCustomerId?'Edit customer':'New customer'} close={()=>setModal(null)}><form onSubmit={saveCustomer} className="grid gap-4 md:grid-cols-2"><Input title="Legal / registered name *" value={customer.legal_name} set={v=>setCustomer({...customer,legal_name:v})}/><Input title="Trading name" value={customer.trading_name} set={v=>setCustomer({...customer,trading_name:v})}/><Input title="Sage customer code" value={customer.sage_customer_code} set={v=>setCustomer({...customer,sage_customer_code:v})}/><Input title="Primary contact" value={customer.primary_contact_name} set={v=>setCustomer({...customer,primary_contact_name:v})}/><Input title="Email" value={customer.primary_email} set={v=>setCustomer({...customer,primary_email:v})} type="email"/><Input title="Phone" value={customer.primary_phone} set={v=>setCustomer({...customer,primary_phone:v})}/><Input title="Territory / area" value={customer.area} set={v=>setCustomer({...customer,area:v})}/><Select title="Segment" value={customer.segment} set={v=>setCustomer({...customer,segment:v})} options={['commercial','small_scale','dealer','prospect','institutional','other'].map(v=>[v,label(v)])}/>{isFinanceOrAdmin&&<><Input title="Credit limit" value={customer.credit_limit} set={v=>setCustomer({...customer,credit_limit:v})} type="number"/><Input title="Payment terms" value={customer.payment_terms} set={v=>setCustomer({...customer,payment_terms:v})}/><label className="md:col-span-2 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-xs font-bold text-rose-900 cursor-pointer"><input type="checkbox" checked={customer.on_hold} onChange={e=>setCustomer({...customer,on_hold:e.target.checked})}/>Account On Hold (blocks order conversion until Finance override)</label></>}<div className="md:col-span-2"><Actions cancel={()=>setModal(null)}/></div></form></Modal>}
 {modal==='quote'&&(()=>{
   const selectedCust=customers.find(c=>c.id===quoteForm.customer_id);
   const subtotal=quoteForm.lines.reduce((s,l)=>s+Number(l.quantity||0)*Number(l.unit_price||0),0);
   const total=quoteForm.lines.reduce((s,l)=>s+Number(l.quantity||0)*Number(l.unit_price||0)*(1-Math.max(0,Math.min(100,Number(l.discount_pct||0)))/100),0);
   const maxDisc=Math.max(...quoteForm.lines.map(l=>Number(l.discount_pct||0)),0);
   const bal=Number(selectedCust?.account_balance||0);
   const lim=selectedCust?.credit_limit!=null?Number(selectedCust.credit_limit):null;
   const overLimit=Boolean(selectedCust&&(selectedCust.on_hold||(lim!==null&&lim>0&&(bal+total)>lim)));
   return <Modal title="New Sales Quotation" close={()=>setModal(null)}>
     <form onSubmit={saveQuote} className="space-y-4">
       <div className="grid gap-4 sm:grid-cols-2">
         <Select title="Customer *" value={quoteForm.customer_id} set={v=>setQuoteForm({...quoteForm,customer_id:v})} options={[['','Select customer'],...customers.map(c=>[c.id,`${c.trading_name||c.legal_name}${c.sage_customer_code?` (${c.sage_customer_code})`:''}`])]} required/>
         <Input title="Valid until" value={quoteForm.valid_until} set={v=>setQuoteForm({...quoteForm,valid_until:v})} type="date"/>
       </div>
       {selectedCust&&<div className={`rounded-xl border p-3 text-xs ${overLimit?'border-rose-300 bg-rose-50 text-rose-900':'border-emerald-200 bg-emerald-50/70 text-emerald-900'}`}>
         <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
           <span className="inline-flex items-center gap-1.5">{overLimit?<ShieldAlert className="h-4 w-4 text-rose-600"/>:<ShieldCheck className="h-4 w-4 text-emerald-600"/>}Credit Control Validation</span>
           <span>Balance: {amount(bal)} · Limit: {lim!=null?amount(lim):'Unlimited'}</span>
         </div>
         {overLimit&&<p className="mt-1">Flagged: {selectedCust.on_hold?'Customer is currently On Hold.':'Balance + Quote exceeds approved credit limit.'} Saving will queue for Finance approval.</p>}
       </div>}
       <div className="space-y-2">
         <div className="flex items-center justify-between">
           <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Product Lines (Standardized Pricing)</span>
           <button type="button" onClick={()=>setQuoteForm({...quoteForm,lines:[...quoteForm.lines,{formulation_id:'',item_code:'',description:'',quantity:1,unit_price:0,discount_pct:0}]})} className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-bold text-teal-800 hover:bg-teal-100"><Plus className="h-3.5 w-3.5"/>Add line</button>
         </div>
         {quoteForm.lines.map((line,idx)=><div key={idx} className="grid grid-cols-12 gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 items-end">
           <div className="col-span-12 sm:col-span-5">
             <label className="block text-[11px] font-semibold text-slate-500">Product</label>
             <select value={line.formulation_id} onChange={e=>{const p=products.find(x=>x.id===e.target.value);const next=[...quoteForm.lines];next[idx]={...line,formulation_id:e.target.value,item_code:p?.sage_code||p?.code||'',description:p?.name||''};setQuoteForm({...quoteForm,lines:next})}} className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs">
               <option value="">Select product...</option>
               {products.map(p=><option key={p.id} value={p.id}>{p.name} ({p.sage_code||p.code})</option>)}
             </select>
           </div>
           <div className="col-span-4 sm:col-span-2">
             <label className="block text-[11px] font-semibold text-slate-500">Qty</label>
             <input type="number" min="0.01" step="0.01" value={line.quantity} onChange={e=>{const next=[...quoteForm.lines];next[idx]={...line,quantity:Number(e.target.value)};setQuoteForm({...quoteForm,lines:next})}} className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-mono"/>
           </div>
           <div className="col-span-4 sm:col-span-2">
             <label className="block text-[11px] font-semibold text-slate-500">Unit Price</label>
             <input type="number" min="0" step="0.01" value={line.unit_price} onChange={e=>{const next=[...quoteForm.lines];next[idx]={...line,unit_price:Number(e.target.value)};setQuoteForm({...quoteForm,lines:next})}} className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-mono"/>
           </div>
           <div className="col-span-3 sm:col-span-2">
             <label className="block text-[11px] font-semibold text-slate-500">Disc %</label>
             <input type="number" min="0" max="100" step="0.5" value={line.discount_pct} onChange={e=>{const next=[...quoteForm.lines];next[idx]={...line,discount_pct:Number(e.target.value)};setQuoteForm({...quoteForm,lines:next})}} className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-mono"/>
           </div>
           <div className="col-span-1 flex justify-end">
             <button type="button" disabled={quoteForm.lines.length===1} onClick={()=>setQuoteForm({...quoteForm,lines:quoteForm.lines.filter((_,i)=>i!==idx)})} className="rounded p-1.5 text-rose-600 hover:bg-rose-50 disabled:opacity-30"><Trash2 className="h-3.5 w-3.5"/></button>
           </div>
         </div>)}
       </div>
       {maxDisc>5&&<p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">Discount exceeds 5% policy limit ({maxDisc}%) — Finance approval will be required.</p>}
       <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#0c1b2a] px-4 py-3 text-white text-xs">
         <span>Subtotal: <strong className="font-mono">{amount(subtotal)}</strong></span>
         <span className="text-sm font-extrabold text-teal-300 font-mono">Quote Total: {amount(total)}</span>
       </div>
       <Input title="Notes / Override Justification" value={quoteForm.notes} set={v=>setQuoteForm({...quoteForm,notes:v})}/>
       <Actions cancel={()=>setModal(null)}/>
     </form>
   </Modal>;
 })()}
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
const initials=(name:string)=>name.trim().split(/\s+/).slice(0,2).map(w=>w[0]?.toUpperCase()||'').join('')||'CU';
function Customers({customers,onSelect}:{customers:Customer[];onSelect:(c:Customer)=>void}){
 const [q,setQ]=useState(''); const [segmentFilter,setSegmentFilter]=useState('all'); const [healthFilter,setHealthFilter]=useState('all'); const [page,setPage]=useState(1); const pageSize=50;
 const segments=useMemo(()=>Array.from(new Set(customers.map(c=>c.segment).filter(Boolean))).sort(),[customers]);
 const healthyCount=customers.filter(c=>!c.on_hold&&['active','healthy'].includes(c.health_status)).length;
 const watchCount=customers.filter(c=>!c.on_hold&&['watch','at_risk','dormant'].includes(c.health_status)).length;
 const holdCount=customers.filter(c=>c.on_hold).length;
 const creditMsg=(c:Customer,bal:number,lim:number)=>[
   `👋 Good day ${c.trading_name||c.legal_name},`,
   ``,
   `🏦 This is a friendly reminder regarding your *Hyperfeeds* account (${c.sage_customer_code||'Account'}), which currently reflects:`,
   `💳 *Outstanding Balance:* ${amount(bal)}${lim>0?`\n📊 *Approved Credit Limit:* ${amount(lim)}`:''}`,
   ``,
   `✅ Kindly arrange settlement at your earliest convenience so we can keep your deliveries and new orders flowing without interruption. If payment has already been made, please share your proof of payment.`,
   ``,
   `Thank you for your partnership.`,
   `*Hyperfeeds Accounts & Credit Control*`,
 ].join('\n');
 const visible=customers.filter(c=>{
   if(segmentFilter!=='all'&&c.segment!==segmentFilter)return false;
   if(healthFilter==='on_hold'&&!c.on_hold)return false;
   if(healthFilter==='watch_dormant'&&(c.on_hold||!['watch','at_risk','dormant'].includes(c.health_status)))return false;
   if(!['all','on_hold','watch_dormant'].includes(healthFilter)&&c.health_status!==healthFilter)return false;
   const term=q.trim().toLowerCase();
   if(!term)return true;
   return [c.legal_name,c.trading_name,c.sage_customer_code,c.area,c.primary_contact_name,c.primary_phone,c.sage_rep_name].join(' ').toLowerCase().includes(term);
 });
 const pageCount=Math.max(1,Math.ceil(visible.length/pageSize)); const activePage=Math.min(page,pageCount); const start=(activePage-1)*pageSize; const rows=visible.slice(start,start+pageSize);
 const search=(value:string)=>{setQ(value);setPage(1)};
 const healthTone=(c:Customer)=>c.on_hold?'bg-rose-50 text-rose-700 border-rose-200':c.health_status==='active'||c.health_status==='healthy'?'bg-emerald-50 text-emerald-700 border-emerald-200':c.health_status==='watch'||c.health_status==='at_risk'?'bg-amber-50 text-amber-800 border-amber-200':'bg-slate-100 text-slate-600 border-slate-200';
 return <div className="space-y-4">
  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
   {[
     {key:'all',lbl:'Registered Accounts',val:customers.length,sub:'Synced with Sage',tone:'text-[#0c1b2a]'},
     {key:'healthy',lbl:'Healthy / Active',val:healthyCount,sub:'In good standing',tone:'text-emerald-700'},
     {key:'watch_dormant',lbl:'Watch & Dormant',val:watchCount,sub:'Needs rep outreach',tone:'text-amber-700'},
     {key:'on_hold',lbl:'On Hold',val:holdCount,sub:'Credit / account hold',tone:'text-rose-700'},
   ].map(card=><button key={card.key} type="button" onClick={()=>{setHealthFilter(card.key);setPage(1)}} className={`rounded-xl border bg-white p-4 text-left shadow-2xs transition-all hover:border-teal-300 ${healthFilter===card.key?'border-teal-500 ring-2 ring-teal-500/20':'border-slate-200/90'}`}>
    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{card.lbl}</p>
    <p className={`mt-1.5 text-2xl font-extrabold tabular-nums ${card.tone}`}>{card.val.toLocaleString()}</p>
    <p className="mt-0.5 text-xs text-slate-500">{card.sub}</p>
   </button>)}
  </div>
  <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
   <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 px-5 py-4">
    <div>
     <p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Sage customer register</p>
     <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Customers</h2>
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
      <option value="watch_dormant">Watch & Dormant</option>
      <option value="on_hold">On Hold</option>
     </select>
     <div className="relative flex-1 sm:w-72">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/>
      <input value={q} onChange={e=>search(e.target.value)} placeholder="Search name, Sage code, rep, phone..." className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-9 pr-3 text-xs sm:text-sm outline-none focus:border-teal-600 focus:bg-white"/>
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
      <tr>{['Customer','Sage code','Segment','Territory / Rep','Contact','Balance','Health','Quick Actions'].map(h=><th key={h} className={`px-4 py-2.5 font-semibold ${h==='Balance'?'text-right':h==='Quick Actions'?'text-right':'text-left'}`}>{h}</th>)}</tr>
     </thead>
     <tbody className="divide-y divide-slate-100">
      {rows.map(c=>{
        const displayName=c.trading_name||c.legal_name;
        const phone=internationalPhone(c.primary_phone);
        return <tr key={c.id} onClick={()=>onSelect(c)} className="cursor-pointer transition-colors hover:bg-slate-50/85">
         <td className="px-4 py-2.5">
          <div className="flex items-center gap-3">
           <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#0c1b2a]/5 border border-slate-200 font-mono text-[11px] font-extrabold text-[#0c1b2a]">{initials(displayName)}</span>
           <div className="min-w-0">
            <p className="font-semibold text-slate-900 truncate max-w-[240px]">{displayName}</p>
            {c.trading_name&&c.trading_name!==c.legal_name&&<p className="text-[11px] text-slate-500 truncate max-w-[240px]">{c.legal_name}</p>}
           </div>
          </div>
         </td>
         <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{c.sage_customer_code||'—'}</td>
         <td className="px-4 py-2.5"><span className="rounded-md border border-teal-200/80 bg-teal-50/70 px-2 py-0.5 text-xs font-medium text-teal-800">{label(c.segment)}</span></td>
         <td className="px-4 py-2.5 text-xs text-slate-600">{c.area||'—'}{c.sage_rep_name&&<span className="block text-[11px] text-slate-400">{c.sage_rep_name}</span>}</td>
         <td className="px-4 py-2.5 text-xs text-slate-700"><p>{c.primary_contact_name||'No contact'}</p>{c.primary_phone&&<p className="text-[11px] text-slate-400 font-mono">{c.primary_phone}</p>}</td>
         <td className="px-4 py-2.5 text-right font-mono text-xs font-bold tabular-nums text-slate-900">{amount(c.account_balance)}</td>
         <td className="px-4 py-2.5"><span className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-medium ${healthTone(c)}`}>{c.on_hold?'On Hold':label(c.health_status)}</span></td>
         <td className="px-4 py-2.5 text-right" onClick={e=>e.stopPropagation()}>
          <div className="inline-flex items-center gap-1.5">
           {phone&&<a href={`tel:${c.primary_phone?.replace(/[^+\d]/g,'')}`} className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-teal-700 hover:bg-teal-50" title={`Call ${c.primary_phone}`}><Phone className="h-3.5 w-3.5"/></a>}
           {phone&&<a href={`https://wa.me/${phone.replace(/[^\d]/g,'')}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100" title="WhatsApp"><MessageSquare className="h-3.5 w-3.5"/></a>}
           <button type="button" onClick={()=>onSelect(c)} className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:border-teal-300 hover:bg-teal-50/70 hover:text-teal-900">360°</button>
          </div>
         </td>
        </tr>;
      })}
      {!rows.length&&<tr><td colSpan={8} className="p-10 text-center text-slate-500">No customer records match this filter.</td></tr>}
     </tbody>
    </table>
   </div>
   <div className="block md:hidden divide-y divide-slate-100">
    {rows.map(c=><button key={c.id} type="button" onClick={()=>onSelect(c)} className="w-full text-left p-4 space-y-2 hover:bg-slate-50/80 transition-colors">
     <div className="flex items-start justify-between gap-2">
      <div className="flex items-center gap-2.5 min-w-0">
       <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#0c1b2a]/5 border border-slate-200 font-mono text-[11px] font-extrabold text-[#0c1b2a]">{initials(c.trading_name||c.legal_name)}</span>
       <div className="min-w-0">
        <p className="font-semibold text-sm text-slate-900 truncate">{c.trading_name||c.legal_name}</p>
        <p className="text-xs font-mono text-slate-500">{c.sage_customer_code||'No Sage code'} · {c.area||'No area'}</p>
       </div>
      </div>
      <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${healthTone(c)}`}>{c.on_hold?'On Hold':label(c.health_status)}</span>
     </div>
     <div className="flex items-center justify-between text-xs text-slate-600 pl-10">
      <span>{label(c.segment)}{c.primary_phone?` · ${c.primary_phone}`:''}</span>
      <span className="font-mono font-bold text-slate-900 tabular-nums">{amount(c.account_balance)}</span>
     </div>
    </button>)}
    {!rows.length&&<div className="p-8 text-center text-xs text-slate-500">No customer records match this filter.</div>}
   </div>
   {pageCount>1&&<div className="flex items-center justify-between border-t border-slate-200 px-5 py-3"><button onClick={()=>setPage(activePage-1)} disabled={activePage===1} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-40">Previous</button><span className="text-xs text-slate-600 tabular-nums">Page {activePage} of {pageCount}</span><button onClick={()=>setPage(activePage+1)} disabled={activePage===pageCount} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-40">Next</button></div>}
  </section>
 </div>;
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
 const groups:[string,string,string,CrmActivity[]][]=[['Overdue','text-rose-700','border-l-rose-500',overdueItems],['Today','text-amber-700','border-l-amber-500',todayItems],['Next 7 days','text-teal-700','border-l-teal-500',open.filter(a=>dayKey(a.due_date!)>today&&dayKey(a.due_date!)<=week)],['Later','text-slate-600','border-l-slate-300',open.filter(a=>dayKey(a.due_date!)>week)]];
 const done=scoped.filter(a=>a.completed_at).sort((a,b)=>b.completed_at!.localeCompare(a.completed_at!)).slice(0,12);
 const customer=(id:string)=>customers.find(c=>c.id===id);
 const row=(a:CrmActivity,showDone:boolean,accent='border-l-slate-200')=>{const c=customer(a.customer_id);return <div key={a.id} className={`flex flex-wrap sm:flex-nowrap items-center gap-3 rounded-xl border border-slate-200/80 border-l-4 ${accent} bg-white px-3.5 py-3 shadow-2xs transition-colors hover:border-teal-300`}>
  <button onClick={()=>onSelect(c||null)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
   <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-extrabold ${a.completed_at?'bg-emerald-50 text-emerald-700':'bg-[#0c1b2a]/5 text-[#0c1b2a]'}`}>{initials(c?.trading_name||c?.legal_name||'CU')}</span>
   <div className="min-w-0 flex-1">
    <p className="truncate text-sm font-bold text-slate-900">{a.subject}</p>
    <p className="truncate text-xs text-slate-500">{c?.trading_name||c?.legal_name||'Unknown customer'} · <span className="font-semibold text-slate-600">{label(a.activity_type||'note')}</span>{c?.primary_phone?` · ${c.primary_phone}`:''}</p>
   </div>
  </button>
  <div className="flex items-center gap-2 ml-auto shrink-0">
   <span className="text-xs font-semibold text-slate-500 tabular-nums">{a.completed_at?`Done ${new Date(a.completed_at).toLocaleDateString(undefined,{day:'numeric',month:'short'})}`:`Due ${new Date(a.due_date!).toLocaleDateString(undefined,{day:'numeric',month:'short'})}`}</span>
   {c?.primary_phone&&showDone&&<a href={`tel:${c.primary_phone.replace(/[^+\d]/g,'')}`} className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-teal-700 hover:bg-teal-50" title={`Call ${c.primary_phone}`}><Phone className="h-3.5 w-3.5"/></a>}
   {showDone&&<button onClick={()=>onDone(a)} className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-100">Done</button>}
  </div>
 </div>};
 return <div className="space-y-5">
  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
   <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Reorder Due</p><p className="mt-1 text-2xl font-extrabold text-emerald-700 tabular-nums">{reorder.length}</p><p className="text-xs text-slate-500">Sage rhythm alerts</p></div>
   <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Overdue</p><p className="mt-1 text-2xl font-extrabold text-rose-700 tabular-nums">{overdueItems.length}</p><p className="text-xs text-slate-500">Needs immediate action</p></div>
   <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Due Today</p><p className="mt-1 text-2xl font-extrabold text-amber-700 tabular-nums">{todayItems.length}</p><p className="text-xs text-slate-500">Scheduled for today</p></div>
   <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Completed (30d)</p><p className="mt-1 text-2xl font-extrabold text-slate-700 tabular-nums">{done.length}</p><p className="text-xs text-slate-500">Closed follow-ups</p></div>
  </div>
  <div className="grid gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.85fr)]">
   <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
     <div><p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Action queue</p><h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Scheduled Follow-ups</h2></div>
     <div className="flex rounded-lg border border-slate-200 bg-slate-100/80 p-1 text-xs font-bold">
      {[[true,'My follow-ups'],[false,'Everyone']].map(([v,t])=><button key={String(v)} onClick={()=>setMine(v as boolean)} className={`rounded-md px-3 py-1.5 transition-colors ${mine===v?'bg-[#0c1b2a] text-white':'text-slate-600 hover:text-slate-900'}`}>{t as string}</button>)}
     </div>
    </div>
    <div className="p-4 sm:p-5 space-y-5 bg-slate-50/50">
     {groups.map(([title,color,accent,items])=>items.length>0&&<div key={title} className="space-y-2">
      <p className={`text-xs font-extrabold uppercase tracking-wider ${color}`}>{title} · {items.length}</p>
      <div className="space-y-2">{items.map(a=>row(a,true,accent))}</div>
     </div>)}
     {!open.length&&<p className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-10 text-center text-sm text-slate-500">No open follow-ups. Open a customer and log an activity with a follow-up date.</p>}
     {done.length>0&&<div className="border-t border-slate-200 pt-4 space-y-2">
      <p className="text-xs font-extrabold uppercase tracking-wider text-slate-400">Recently completed</p>
      <div className="space-y-2">{done.map(a=>row(a,false,'border-l-emerald-400'))}</div>
     </div>}
    </div>
   </section>

   <section className="overflow-hidden rounded-xl border border-emerald-200/90 bg-white shadow-2xs h-fit">
    <div className="border-b border-emerald-100 bg-gradient-to-r from-emerald-50/90 to-teal-50/60 px-5 py-4">
     <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">Automated Sage Alerts</p>
     <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Reorder Due · {reorder.length}</h2>
     <p className="mt-0.5 text-xs text-slate-600">Customers past their usual buying rhythm — reach out before they buy elsewhere.</p>
    </div>
    <div className="divide-y divide-slate-100 max-h-[600px] overflow-y-auto">
     {reorder.map(({customer:c,rhythm:r})=><div key={c.id} className="p-4 space-y-2.5 hover:bg-slate-50/70 transition-colors">
      <div className="flex items-start justify-between gap-2">
       <button onClick={()=>onSelect(c)} className="text-left min-w-0 flex-1">
        <p className="truncate text-sm font-bold text-slate-900 hover:text-teal-700">{c.trading_name||c.legal_name}</p>
        <p className="mt-0.5 text-xs text-slate-500">{rhythmText(r)}</p>
       </button>
       <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-bold ${r.daysOverdue>0?'border-amber-200 bg-amber-50 text-amber-800':'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>{r.daysOverdue>0?`${r.daysOverdue}d late`:'Due today'}</span>
      </div>
      <div className="flex items-center justify-between gap-2">
       {c.primary_phone?<span className="text-[11px] font-mono text-slate-500">{c.primary_phone}</span>:<button type="button" onClick={()=>onSelect(c)} className="text-[11px] font-semibold text-teal-700 hover:underline">+ Add phone in CRM</button>}
       <ReminderActions customer={c} onReminder={onReminder}/>
      </div>
     </div>)}
     {!reorder.length&&<p className="p-8 text-center text-xs text-slate-500">All buying accounts are within their normal reorder cadence.</p>}
    </div>
   </section>
  </div>
 </div>;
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
function QuotationsBoard({quotations,customers,name,isFinanceOrAdmin,onNew,onApprove,onConvert,onSelectCustomer,onNotify}:{quotations:Quotation[];customers:Customer[];name:(id:string|null)=>string;isFinanceOrAdmin:boolean;onNew:()=>void;onApprove:(q:Quotation,withOverride?:boolean)=>void;onConvert:(q:Quotation)=>void;onSelectCustomer:(c:Customer)=>void;onNotify:(c:Customer,msg:string,ch:'whatsapp'|'sms')=>void}){
 const [statusFilter,setStatusFilter]=useState('all');
 const [qSearch,setQSearch]=useState('');
 const total=quotations.length;
 const converted=quotations.filter(q=>q.status==='converted').length;
 const pendingCredit=quotations.filter(q=>q.status==='pending_credit_approval').length;
 const convRate=total>0?Math.round((converted/total)*100):0;
 const totalValue=quotations.reduce((s,q)=>s+Number(q.total_amount||0),0);
 const repStats=useMemo(()=>{
   const map=new Map<string,{rep:string;total:number;converted:number;value:number}>();
   for(const q of quotations){
     const rep=q.rep_name||'Unassigned';
     const cur=map.get(rep)||{rep,total:0,converted:0,value:0};
     cur.total+=1;
     if(q.status==='converted')cur.converted+=1;
     cur.value+=Number(q.total_amount||0);
     map.set(rep,cur);
   }
   return [...map.values()].sort((a,b)=>b.value-a.value);
 },[quotations]);
 const filtered=quotations.filter(q=>{
   if(statusFilter!=='all'&&q.status!==statusFilter)return false;
   const term=qSearch.trim().toLowerCase();
   if(!term)return true;
   return [q.quote_number,name(q.customer_id),q.rep_name].join(' ').toLowerCase().includes(term);
 });
 const quoteMsg=(q:Quotation,cust:Customer)=>{
   const itemSummary=(q.lines||[]).slice(0,3).map(l=>`• ${l.description||l.item_code} × ${l.quantity}`).join('\n');
   return [
     `👋 Good day ${cust.trading_name||cust.legal_name},`,
     ``,
     `📄 Please find your *Hyperfeeds* quotation *${q.quote_number}* (Rev ${q.revision}):`,
     itemSummary||`• ${q.lines?.length||0} product line(s)`,
     `💰 *Total:* ${amount(q.total_amount)}${q.valid_until?`\n📅 *Valid until:* ${date(q.valid_until)}`:''}`,
     ``,
     `🚚 Once you confirm, we will process your sales order and schedule dispatch immediately.`,
     ``,
     `Kind regards,`,
     `*${q.rep_name||'Hyperfeeds Sales Team'}*`,
   ].join('\n');
 };
 const statusTone=(s:string)=>s==='converted'?'border-emerald-200 bg-emerald-50 text-emerald-700':s==='approved'?'border-teal-200 bg-teal-50 text-teal-800':s==='pending_credit_approval'?'border-rose-200 bg-rose-50 text-rose-700':'border-slate-200 bg-slate-100 text-slate-700';
 return <div className="space-y-5">
  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
   <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total Quotations</p><p className="mt-1.5 text-2xl font-extrabold text-[#0c1b2a] tabular-nums">{total}</p><p className="mt-1 text-xs text-slate-500">Value: {amount(totalValue)}</p></div>
   <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Converted to Order</p><p className="mt-1.5 text-2xl font-extrabold text-emerald-700 tabular-nums">{converted}</p><p className="mt-1 text-xs text-slate-500">Direct quote-to-order</p></div>
   <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Conversion Rate</p><p className="mt-1.5 text-2xl font-extrabold text-teal-700 tabular-nums">{convRate}%</p><p className="mt-1 text-xs text-slate-500">Quotes won vs issued</p></div>
   <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Credit / Discount Hold</p><p className="mt-1.5 text-2xl font-extrabold text-rose-700 tabular-nums">{pendingCredit}</p><p className="mt-1 text-xs text-slate-500">Awaiting Finance review</p></div>
  </div>
  {repStats.length>0&&<section className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs">
   <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 mb-3">Merchandiser & Rep Quotation Activity</h3>
   <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    {repStats.map(r=><div key={r.rep} className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3">
     <p className="text-sm font-bold text-slate-900 truncate">{r.rep}</p>
     <div className="mt-1.5 flex items-center justify-between text-xs text-slate-600">
      <span>{r.total} quote{r.total===1?'':'s'} · {r.converted} won</span>
      <span className="font-mono font-bold text-teal-700">{amount(r.value)}</span>
     </div>
    </div>)}
   </div>
  </section>}
  <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
   <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 px-5 py-4">
    <div><p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Single source of truth</p><h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Sales Quotations</h2></div>
    <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
     <select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)} className="h-9 rounded-lg border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700">
      <option value="all">All statuses</option>
      <option value="pending_credit_approval">Credit / Discount Hold</option>
      <option value="approved">Approved</option>
      <option value="converted">Converted to Order</option>
     </select>
     <div className="relative flex-1 sm:w-56"><Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"/><input value={qSearch} onChange={e=>setQSearch(e.target.value)} placeholder="Search quote # or rep..." className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-8 pr-3 text-xs outline-none focus:border-teal-600 focus:bg-white"/></div>
     <button onClick={onNew} className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 px-3.5 py-2 text-xs font-bold text-white"><Plus className="h-4 w-4"/>Quick quote</button>
     <Link to="/quotations" className="inline-flex items-center gap-1.5 rounded-lg bg-[#f39200] hover:bg-[#d98100] px-3.5 py-2 text-xs font-extrabold text-white"><FileText className="h-4 w-4"/>Official Print &amp; Merchandiser Hub</Link>
    </div>
   </div>
   <div className="hidden md:block overflow-x-auto">
    <table className="w-full text-sm">
     <thead className="border-b border-slate-200/80 bg-slate-50/70 text-[11px] uppercase tracking-wider text-slate-500"><tr>{['Quote #','Customer','Rep','Total','Credit / Policy','Status','Actions'].map(h=><th key={h} className={`px-4 py-2.5 font-semibold ${h==='Total'?'text-right':'text-left'}`}>{h}</th>)}</tr></thead>
     <tbody className="divide-y divide-slate-100">
      {filtered.map(q=>{
        const cust=customers.find(c=>c.id===q.customer_id);
        return <tr key={q.id} className="hover:bg-slate-50/80">
         <td className="px-4 py-2.5 font-mono text-xs font-bold text-slate-900">{q.quote_number}<span className="block text-[10px] font-normal text-slate-400">Rev {q.revision} · {q.lines?.length||0} line(s)</span></td>
         <td className="px-4 py-2.5">{cust?<button onClick={()=>onSelectCustomer(cust)} className="font-semibold text-[#0B1F36] hover:text-teal-700 text-left">{name(q.customer_id)}</button>:name(q.customer_id)}</td>
         <td className="px-4 py-2.5 text-xs text-slate-600">{q.rep_name||'Rep'}</td>
         <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">{amount(q.total_amount)}{q.discount_pct>0&&<span className="block text-[10px] font-normal text-amber-700">-{q.discount_pct}% disc</span>}</td>
         <td className="px-4 py-2.5 text-xs">{q.credit_check_status==='blocked'?<span className="text-rose-700 font-semibold">Credit Hold / Over Limit</span>:q.credit_check_status==='discount_review'?<span className="text-amber-700 font-semibold">Discount &gt;5%</span>:<span className="text-emerald-700 font-semibold">{label(q.credit_check_status||'passed')}</span>}</td>
         <td className="px-4 py-2.5"><span className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-semibold ${statusTone(q.status)}`}>{label(q.status)}</span></td>
         <td className="px-4 py-2.5"><div className="flex flex-wrap gap-1.5">
           {q.status==='pending_credit_approval'&&isFinanceOrAdmin&&<button onClick={()=>onApprove(q,q.credit_check_status==='blocked')} className="rounded-md bg-[#0c1b2a] px-2.5 py-1 text-xs font-bold text-white hover:bg-[#16304b]">{q.credit_check_status==='blocked'?'Override & Approve':'Approve'}</button>}
           {q.status==='approved'&&<button onClick={()=>onConvert(q)} className="rounded-md bg-teal-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-teal-700">Convert to Order</button>}
           {cust&&<button onClick={()=>onNotify(cust,quoteMsg(q,cust),'whatsapp')} className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-100" title="Send formatted quote via WhatsApp"><MessageSquare className="h-3.5 w-3.5"/></button>}
         </div></td>
        </tr>;
      })}
      {!filtered.length&&<tr><td colSpan={7} className="py-10 text-center text-sm text-slate-500">No quotations yet — click <strong>New quotation</strong> to create one.</td></tr>}
     </tbody>
    </table>
   </div>
   <div className="block md:hidden divide-y divide-slate-100">
    {filtered.map(q=><div key={q.id} className="p-4 space-y-2">
     <div className="flex items-start justify-between gap-2">
      <div><p className="font-mono text-sm font-bold text-slate-900">{q.quote_number}</p><p className="text-xs text-slate-600">{name(q.customer_id)} · {q.rep_name||'Rep'}</p></div>
      <div className="text-right"><p className="font-mono text-sm font-extrabold text-slate-900">{amount(q.total_amount)}</p><span className={`inline-flex rounded-md border px-2 py-0.5 text-[10px] font-semibold ${statusTone(q.status)}`}>{label(q.status)}</span></div>
     </div>
     <div className="flex flex-wrap gap-2 pt-1">
      {q.status==='pending_credit_approval'&&isFinanceOrAdmin&&<button onClick={()=>onApprove(q,q.credit_check_status==='blocked')} className="rounded-md bg-[#0c1b2a] px-2.5 py-1 text-xs font-bold text-white">{q.credit_check_status==='blocked'?'Override & Approve':'Approve'}</button>}
      {q.status==='approved'&&<button onClick={()=>onConvert(q)} className="rounded-md bg-teal-600 px-2.5 py-1 text-xs font-bold text-white">Convert to Order</button>}
      {(()=>{const cust=customers.find(c=>c.id===q.customer_id);return cust?<button onClick={()=>onNotify(cust,quoteMsg(q,cust),'whatsapp')} className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700"><MessageSquare className="h-3.5 w-3.5"/>WhatsApp</button>:null;})()}
     </div>
    </div>)}
    {!filtered.length&&<div className="p-8 text-center text-xs text-slate-500">No quotations yet.</div>}
   </div>
  </section>
 </div>;
}

function DebtorsMonitor({customers,onSelect,onNotify}:{customers:Customer[];onSelect:(c:Customer)=>void;onNotify:(c:Customer,msg:string,ch:'whatsapp'|'sms')=>void}){
 const [filter,setFilter]=useState<'with_balance'|'over_limit'|'on_hold'|'all'>('with_balance');
 const [q,setQ]=useState('');
 const totalReceivables=customers.reduce((s,c)=>s+Math.max(0,Number(c.account_balance||0)),0);
 const overLimitAccounts=customers.filter(c=>c.credit_limit!=null&&Number(c.credit_limit)>0&&Number(c.account_balance||0)>Number(c.credit_limit));
 const onHoldAccounts=customers.filter(c=>c.on_hold);
 const nearLimitAccounts=customers.filter(c=>!c.on_hold&&c.credit_limit!=null&&Number(c.credit_limit)>0&&Number(c.account_balance||0)<=Number(c.credit_limit)&&(Number(c.account_balance||0)/Number(c.credit_limit))>=0.8);
 const withinLimitAccounts=customers.filter(c=>!c.on_hold&&Number(c.account_balance||0)>0&&(c.credit_limit==null||Number(c.credit_limit)===0||(Number(c.account_balance||0)/Number(c.credit_limit))<0.8));
 const totalLimit=customers.reduce((s,c)=>s+Math.max(0,Number(c.credit_limit||0)),0);
 const utilization=totalLimit>0?Math.round((totalReceivables/totalLimit)*100):0;
 const riskPie=[
   {name:'Within Limit',value:withinLimitAccounts.length,color:'#0d9488'},
   {name:'Near Limit (80%+)',value:nearLimitAccounts.length,color:'#f59e0b'},
   {name:'Over Limit',value:overLimitAccounts.length,color:'#e11d48'},
   {name:'On Hold',value:onHoldAccounts.length,color:'#64748b'},
 ].filter(d=>d.value>0);
 const topDebtors=useMemo(()=>[...customers].filter(c=>Number(c.account_balance||0)>0).sort((a,b)=>Number(b.account_balance||0)-Number(a.account_balance||0)).slice(0,6),[customers]);
 const creditMsg=(c:Customer,bal:number,lim:number)=>[
   `👋 Good day ${c.trading_name||c.legal_name},`,
   ``,
   `🏦 This is a friendly reminder regarding your *Hyperfeeds* account (${c.sage_customer_code||'Account'}), which currently reflects:`,
   `💳 *Outstanding Balance:* ${amount(bal)}${lim>0?`\n📊 *Approved Credit Limit:* ${amount(lim)}`:''}`,
   ``,
   `✅ Kindly arrange settlement at your earliest convenience so we can keep your deliveries and new orders flowing without interruption. If payment has already been made, please share your proof of payment.`,
   ``,
   `Thank you for your partnership.`,
   `*Hyperfeeds Accounts & Credit Control*`,
 ].join('\n');
 const visible=customers.filter(c=>{
   const bal=Number(c.account_balance||0);
   const lim=c.credit_limit!=null?Number(c.credit_limit):0;
   if(filter==='with_balance'&&bal<=0)return false;
   if(filter==='over_limit'&&!(lim>0&&bal>lim))return false;
   if(filter==='on_hold'&&!c.on_hold)return false;
   const term=q.trim().toLowerCase();
   if(!term)return true;
   return [c.legal_name,c.trading_name,c.sage_customer_code,c.sage_rep_name].join(' ').toLowerCase().includes(term);
 }).sort((a,b)=>Number(b.account_balance||0)-Number(a.account_balance||0));
 return <div className="space-y-5">
  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
   <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total Receivables</p><p className="mt-1.5 text-2xl font-extrabold text-[#0c1b2a] tabular-nums">{amount(totalReceivables)}</p><p className="mt-1 text-xs text-slate-500">Live Sage account balances</p></div>
   <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Over Credit Limit</p><p className="mt-1.5 text-2xl font-extrabold text-rose-700 tabular-nums">{overLimitAccounts.length}</p><p className="mt-1 text-xs text-slate-500">Flagged for Finance review</p></div>
   <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Accounts On Hold</p><p className="mt-1.5 text-2xl font-extrabold text-amber-700 tabular-nums">{onHoldAccounts.length}</p><p className="mt-1 text-xs text-slate-500">Blocked from new orders</p></div>
   <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Credit Utilization</p><p className="mt-1.5 text-2xl font-extrabold text-teal-700 tabular-nums">{utilization}%</p><p className="mt-1 text-xs text-slate-500">Of {amount(totalLimit)} approved limits</p></div>
  </div>
  <div className="grid gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
   <section className="rounded-xl border border-slate-200/90 bg-white p-5 shadow-2xs">
    <h3 className="text-sm font-extrabold text-[#0B1F36]">Top Debtors Exposure</h3>
    <p className="text-xs text-slate-500">Highest open balances vs approved credit limits (click to open 360°)</p>
    <div className="mt-4 space-y-3">
     {topDebtors.map(c=>{
       const bal=Number(c.account_balance||0);
       const maxBal=Number(topDebtors[0]?.account_balance||1);
       const lim=c.credit_limit!=null?Number(c.credit_limit):0;
       const isOver=lim>0&&bal>lim;
       return <button key={c.id} type="button" onClick={()=>onSelect(c)} className="w-full text-left group">
        <div className="flex items-center justify-between text-xs">
         <span className="font-semibold text-slate-800 group-hover:text-teal-700 truncate max-w-[260px]">{c.trading_name||c.legal_name}</span>
         <span className={`font-mono font-bold tabular-nums ${isOver?'text-rose-700':'text-slate-900'}`}>{amount(bal)}{lim>0?` / ${amount(lim)}`:''}</span>
        </div>
        <div className="mt-1.5 h-2 rounded-full bg-slate-100 overflow-hidden"><div className={`h-full rounded-full ${c.on_hold||isOver?'bg-rose-500':'bg-teal-500'}`} style={{width:`${Math.max(4,Math.round((bal/maxBal)*100))}%`}}/></div>
       </button>;
     })}
     {!topDebtors.length&&<p className="py-6 text-center text-xs text-slate-400">No open debtor balances recorded.</p>}
    </div>
   </section>
   <section className="rounded-xl border border-slate-200/90 bg-white p-5 shadow-2xs">
    <h3 className="text-sm font-extrabold text-[#0B1F36]">Credit Risk Breakdown</h3>
    <p className="text-xs text-slate-500">Active debtor accounts by credit status</p>
    <div className="mt-4 grid grid-cols-[130px_1fr] items-center gap-4">
     <div className="h-[130px] w-[130px]">
      <ResponsiveContainer width="100%" height="100%">
       <PieChart>
        <Pie data={riskPie} dataKey="value" nameKey="name" innerRadius={36} outerRadius={56} paddingAngle={3}>
         {riskPie.map(entry=><Cell key={entry.name} fill={entry.color}/>)}
        </Pie>
        <Tooltip contentStyle={{borderRadius:8,fontSize:11}}/>
       </PieChart>
      </ResponsiveContainer>
     </div>
     <div className="space-y-2 text-xs">
      {riskPie.map(item=><div key={item.name} className="flex items-center justify-between gap-2">
       <span className="flex items-center gap-1.5 text-slate-600"><span className="h-2.5 w-2.5 rounded-full" style={{backgroundColor:item.color}}/>{item.name}</span>
       <strong className="font-bold text-slate-900 tabular-nums">{item.value}</strong>
      </div>)}
     </div>
    </div>
   </section>
  </div>
  <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
   <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 px-5 py-4">
    <div><p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Real-time debtors & credit control</p><h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Debtors Ledger & Credit Limits</h2></div>
    <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
     <select value={filter} onChange={e=>setFilter(e.target.value as any)} className="h-9 rounded-lg border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700">
      <option value="with_balance">With Balance ({customers.filter(c=>Number(c.account_balance||0)>0).length})</option>
      <option value="over_limit">Over Credit Limit ({overLimitAccounts.length})</option>
      <option value="on_hold">On Hold ({onHoldAccounts.length})</option>
      <option value="all">All Accounts ({customers.length})</option>
     </select>
     <div className="relative flex-1 sm:w-56"><Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"/><input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search debtor, code, rep..." className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-9 pr-3 text-xs outline-none focus:border-teal-600 focus:bg-white"/></div>
    </div>
   </div>
   <div className="hidden md:block overflow-x-auto">
    <table className="w-full text-sm">
     <thead className="border-b border-slate-200/80 bg-slate-50/70 text-[11px] uppercase tracking-wider text-slate-500"><tr>{['Account','Terms / Rep','Balance','Credit Limit','Utilization','Status','Alert'].map(h=><th key={h} className={`px-4 py-2.5 font-semibold ${h==='Balance'||h==='Credit Limit'?'text-right':'text-left'}`}>{h}</th>)}</tr></thead>
     <tbody className="divide-y divide-slate-100">
      {visible.slice(0,100).map(c=>{
        const bal=Number(c.account_balance||0);
        const lim=c.credit_limit!=null?Number(c.credit_limit):0;
        const pct=lim>0?Math.min(100,Math.round((bal/lim)*100)):0;
        const isOver=lim>0&&bal>lim;
        return <tr key={c.id} className="hover:bg-slate-50/80">
         <td className="px-4 py-2.5"><div className="flex items-center gap-2.5"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#0c1b2a]/5 font-mono text-[10px] font-extrabold text-[#0c1b2a]">{initials(c.trading_name||c.legal_name)}</span><div><button onClick={()=>onSelect(c)} className="font-semibold text-[#0B1F36] hover:text-teal-700 text-left">{c.trading_name||c.legal_name}</button><span className="block font-mono text-[11px] text-slate-500">{c.sage_customer_code||'—'}</span></div></div></td>
         <td className="px-4 py-2.5 text-xs text-slate-600">{c.payment_terms||'—'}<span className="block text-[11px] text-slate-400">{c.sage_rep_name||'No rep'}</span></td>
         <td className={`px-4 py-2.5 text-right font-mono font-bold tabular-nums ${isOver?'text-rose-700':'text-slate-900'}`}>{amount(bal)}</td>
         <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-600 tabular-nums">{lim>0?amount(lim):'—'}</td>
         <td className="px-4 py-2.5 w-36">{lim>0?<div className="space-y-1"><div className="h-1.5 rounded-full bg-slate-100 overflow-hidden"><div className={`h-full rounded-full ${isOver?'bg-rose-500':pct>80?'bg-amber-500':'bg-teal-500'}`} style={{width:`${pct}%`}}/></div><span className="text-[10px] font-semibold text-slate-500 tabular-nums">{pct}%</span></div>:<span className="text-xs text-slate-400">No limit</span>}</td>
         <td className="px-4 py-2.5">{c.on_hold?<span className="rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700">On Hold</span>:isOver?<span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">Over Limit</span>:<span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">Active</span>}</td>
         <td className="px-4 py-2.5"><div className="flex gap-1.5">
           <button onClick={()=>onNotify(c,creditMsg(c,bal,lim),'whatsapp')} className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-100" title="Send WhatsApp Reminder">WA</button>
           <button onClick={()=>onNotify(c,creditMsg(c,bal,lim),'sms')} className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-bold text-slate-700 hover:bg-slate-50" title="Send SMS Reminder">SMS</button>
         </div></td>
        </tr>;
      })}
      {!visible.length&&<tr><td colSpan={7} className="py-10 text-center text-sm text-slate-500">No debtor accounts match this filter.</td></tr>}
     </tbody>
    </table>
   </div>
   <div className="block md:hidden divide-y divide-slate-100">
    {visible.slice(0,50).map(c=>{const bal=Number(c.account_balance||0);const lim=c.credit_limit!=null?Number(c.credit_limit):0;return <div key={c.id} className="p-4 space-y-2">
     <div className="flex items-start justify-between gap-2">
      <button onClick={()=>onSelect(c)} className="text-left min-w-0"><p className="font-semibold text-sm text-slate-900 truncate">{c.trading_name||c.legal_name}</p><p className="text-xs font-mono text-slate-500">{c.sage_customer_code||'—'}</p></button>
      <span className="font-mono text-sm font-extrabold text-slate-900 tabular-nums">{amount(c.account_balance)}</span>
     </div>
     <div className="flex gap-1.5 pt-1">
      <button onClick={()=>onNotify(c,creditMsg(c,bal,lim),'whatsapp')} className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700">WhatsApp</button>
      <button onClick={()=>onNotify(c,creditMsg(c,bal,lim),'sms')} className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-700">SMS</button>
     </div>
    </div>})}
   </div>
  </section>
 </div>;
}

function HeaderMetric({title,value,sub}:{title:string;value:string|number;sub?:string}){return <div className="border-b border-white/10 px-5 py-4 last:border-b-0 sm:border-r lg:border-b-0 lg:last:border-r-0"><p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{title}</p><p className="mt-1.5 text-2xl font-extrabold tabular-nums text-white">{value}</p>{sub&&<p className="mt-0.5 text-xs text-slate-400">{sub}</p>}</div>}
function Mini({title,value}:{title:string;value:string}){return <div className="rounded-lg border border-slate-200 bg-slate-50 p-3"><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{title}</p><p className="mt-1 font-bold text-sm text-slate-900 tabular-nums">{value}</p></div>}
function Section({title,children}:{title:string;children:ReactNode}){return <section className="mt-7 border-t border-slate-200 pt-5"><h3 className="font-bold text-slate-900">{title}</h3><div className="mt-3">{children}</div></section>}
function Input({title,value,set,type='text'}:{title:string;value:string;set:(v:string)=>void;type?:string}){return <label className="block text-sm"><span className="font-medium text-slate-600">{title}</span><input required={title.includes('*')} type={type} value={value} onChange={e=>set(e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"/></label>}
function Select({title,value,set,options,required=false}:{title:string;value:string;set:(v:string)=>void;options:string[][];required?:boolean}){return <label className="block text-sm"><span className="font-medium text-slate-600">{title}</span><select required={required} value={value} onChange={e=>set(e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm">{options.map(([key,text])=><option key={key} value={key}>{text}</option>)}</select></label>}
function Modal({title,close,children}:{title:string;close:()=>void;children:ReactNode}){return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onClick={close}><div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-800 bg-white shadow-2xl" onClick={e=>e.stopPropagation()}><div className="flex items-center justify-between bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-4 text-white"><h2 className="text-lg font-extrabold tracking-tight text-white">{title}</h2><button type="button" onClick={close} className="rounded-lg bg-white/10 p-1.5 hover:bg-rose-500/80 transition-colors"><X className="h-4 w-4 text-white"/></button></div><div className="p-6">{children}</div></div></div>}
function Actions({cancel}:{cancel:()=>void}){return <div className="mt-6 flex justify-end gap-2"><button type="button" onClick={cancel} className="rounded-md border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700">Cancel</button><button className="rounded-md bg-teal-600 px-4 py-2 text-sm font-bold text-white">Save</button></div>}
