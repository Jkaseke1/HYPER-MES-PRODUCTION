import { useMemo, useState } from 'react';
import { Activity, AlertTriangle, ArrowDownRight, ArrowUpRight, Award, ChevronLeft, ChevronRight, Layers, Phone, Search, TrendingUp, UserCheck, Users } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

type Account = { id:string; legal_name:string; trading_name:string|null; sage_customer_code:string|null; segment:string; primary_phone:string|null };
type Sale = { invoice_date:string; sage_customer_code:string; sales_channel:string; document_count:number; total_sales_amount:number };
type Props<T extends Account> = { customers:T[]; sales:Sale[]; onSelect:(customer:T)=>void };
const money = (value:number) => value.toLocaleString(undefined,{maximumFractionDigits:0});
const dayMs = 86400000;
const shortDate = (value:string) => new Date(`${value}T00:00:00`).toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'});
const accountName = (account:Account) => account.trading_name || account.legal_name;
const formatSeg = (s:string) => (s || 'other').replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase());

export default function CustomerHealthDashboard<T extends Account>({customers,sales,onSelect}:Props<T>) {
  const [period,setPeriod] = useState(30);
  const [filter,setFilter] = useState('watch');
  const [query,setQuery] = useState('');
  const [page,setPage] = useState(1);
  const analysis = useMemo(() => {
    const today = new Date(); today.setHours(0,0,0,0);
    const cutoff = today.getTime() - (period-1)*dayMs;
    const previousCutoff = cutoff-period*dayMs;
    const buckets = new Map<string,{last:string; value:number; prior:number; value90:number; documents:number}>();
    const trend = new Map<string,{date:string; label:string; hq:number; pos:number}>();
    for(let index=0;index<period;index++) {
      const date = new Date(cutoff+index*dayMs);
      const key = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
      trend.set(key,{date:key,label:date.toLocaleDateString(undefined,{day:'numeric',month:'short'}),hq:0,pos:0});
    }
    let hq=0,pos=0,prior=0;
    for(const sale of sales) {
      const timestamp = new Date(`${sale.invoice_date}T00:00:00`).getTime();
      if(timestamp>today.getTime()) continue;
      const value = Number(sale.total_sales_amount);
      const isHq = sale.sales_channel==='hq_invoiced';
      if(timestamp>=cutoff) {
        if(isHq) hq+=value; else pos+=value;
        const point=trend.get(sale.invoice_date);
        if(point) { if(isHq) point.hq+=value; else point.pos+=value; }
      } else if(timestamp>=previousCutoff) prior+=value;
      if(!isHq) continue;
      const code = sale.sage_customer_code.trim().toUpperCase();
      const bucket=buckets.get(code)||{last:sale.invoice_date,value:0,prior:0,value90:0,documents:0};
      if(sale.invoice_date>bucket.last) bucket.last=sale.invoice_date;
      if(timestamp>=cutoff) {bucket.value+=value;bucket.documents+=sale.document_count;}
      else if(timestamp>=previousCutoff) bucket.prior+=value;
      if(timestamp>=today.getTime()-89*dayMs) bucket.value90+=value;
      buckets.set(code,bucket);
    }
    const accounts=customers.flatMap(customer=>{
      const bucket=buckets.get(customer.sage_customer_code?.trim().toUpperCase()||'');
      if(!bucket) return [];
      const days=Math.floor((today.getTime()-new Date(`${bucket.last}T00:00:00`).getTime())/dayMs);
      return [{customer,...bucket,days,health:days<30?'active':days<90?'watch':'dormant'}];
    });
    const segMap = new Map<string,{segment:string; value:number; count:number}>();
    for(const acc of accounts){
      const seg = acc.customer.segment || 'other';
      const entry = segMap.get(seg) || {segment:seg,value:0,count:0};
      entry.value += acc.value;
      entry.count += 1;
      segMap.set(seg, entry);
    }
    const segments = [...segMap.values()].sort((a,b)=>b.value-a.value);
    return {accounts,segments,trend:[...trend.values()],hq,pos,prior,total:hq+pos,latest:sales.reduce((latest,sale)=>sale.invoice_date>latest?sale.invoice_date:latest,''),top:[...accounts].filter(a=>a.value>0).sort((a,b)=>b.value-a.value).slice(0,6)};
  },[customers,sales,period]);
  const filtered=analysis.accounts.filter(a=>(filter==='all'||a.health===filter||(filter==='small_scale'&&a.customer.segment==='small_scale'&&a.health!=='active'))&&[accountName(a.customer),a.customer.sage_customer_code].join(' ').toLowerCase().includes(query.trim().toLowerCase())).sort((a,b)=>b.value90-a.value90||b.days-a.days);
  const pageCount=Math.max(1,Math.ceil(filtered.length/6));
  const activePage=Math.min(page,pageCount);
  const rows=filtered.slice((activePage-1)*6,activePage*6);
  const change=analysis.prior>0?(analysis.total-analysis.prior)/analysis.prior*100:null;
  const totalAccounts=analysis.accounts.length;
  const activeCount=analysis.accounts.filter(a=>a.health==='active').length;
  const watchCount=analysis.accounts.filter(a=>a.health==='watch').length;
  const dormantCount=analysis.accounts.filter(a=>a.health==='dormant').length;
  const healthPie=[
    {name:'Active (<30d)',value:activeCount,color:'#0d9488'},
    {name:'Watch (30–89d)',value:watchCount,color:'#f59e0b'},
    {name:'Dormant (90d+)',value:dormantCount,color:'#e11d48'},
  ].filter(d=>d.value>0);
  const resetFilter=(value:string)=>{setFilter(value);setPage(1)};
  if(!sales.length) return <div className="rounded-xl border border-slate-200 bg-white py-16 text-center text-sm text-slate-500">No purchase history is available yet.</div>;

  return <div className="space-y-5">
    {/* Period Controls Bar */}
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/90 bg-white px-5 py-3.5 shadow-2xs">
      <div className="flex items-center gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-50 text-teal-700 border border-teal-200/80">
          <TrendingUp className="h-4 w-4"/>
        </div>
        <div>
          <h2 className="text-base sm:text-lg font-extrabold text-[#0B1F36]">Customer Intelligence & Sales Analytics</h2>
          <p className="text-xs text-slate-500">Latest Sage invoice sync: <strong className="font-semibold text-slate-700">{shortDate(analysis.latest)}</strong> · Values incl. VAT · Credits excluded</p>
        </div>
      </div>
      <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-1" aria-label="Sales period">
        {[30,60,90].map(days=><button key={days} aria-pressed={period===days} onClick={()=>setPeriod(days)} className={`rounded-md px-3 py-1.5 text-xs font-bold transition-colors ${period===days?'bg-[#0c1b2a] text-white shadow-2xs':'text-slate-600 hover:text-slate-900'}`}>{days} days</button>)}
      </div>
    </div>

    {/* 4 Analytics KPI Cards */}
    <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <div className="rounded-xl border border-slate-200/90 bg-white p-5 shadow-2xs">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-400">Sales · {period}d</span>
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0c1b2a]/5 text-[#0c1b2a]"><Activity className="h-4 w-4"/></span>
        </div>
        <p className="mt-2.5 text-2xl font-extrabold tabular-nums text-[#0B1F36]">{money(analysis.total)}</p>
        <p className={`mt-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${change!==null&&change<0?'bg-rose-50 text-rose-700':'bg-emerald-50 text-emerald-700'}`}>
          {change!==null?(<>{change<0?<ArrowDownRight size={13}/>:<ArrowUpRight size={13}/>} {Math.abs(change).toFixed(1)}% vs prior {period}d</>):'No prior-period baseline'}
        </p>
      </div>

      {([
        {key:'active',title:'Active Accounts',count:activeCount,hint:'Purchased within 30 days',tone:'text-teal-700',bg:'bg-teal-50 border-teal-200/80',icon:<UserCheck className="h-4 w-4 text-teal-700"/>},
        {key:'watch',title:'Retention Watch',count:watchCount,hint:'Last purchase 30–89 days ago',tone:'text-amber-700',bg:'bg-amber-50 border-amber-200/80',icon:<AlertTriangle className="h-4 w-4 text-amber-700"/>},
        {key:'dormant',title:'Dormant Accounts',count:dormantCount,hint:'Last purchase 90+ days ago',tone:'text-rose-700',bg:'bg-rose-50 border-rose-200/80',icon:<Users className="h-4 w-4 text-rose-700"/>}
      ]).map(metric=><button key={metric.key} onClick={()=>resetFilter(metric.key)} className={`rounded-xl border bg-white p-5 text-left shadow-2xs transition-all hover:border-teal-300 hover:shadow-sm ${filter===metric.key?'ring-2 ring-teal-600/30 border-teal-400':'border-slate-200/90'}`}>
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-400">{metric.title}</span>
          <span className={`flex h-8 w-8 items-center justify-center rounded-lg border ${metric.bg}`}>{metric.icon}</span>
        </div>
        <p className={`mt-2.5 text-2xl font-extrabold tabular-nums ${metric.tone}`}>{metric.count}</p>
        <p className="mt-2 text-xs text-slate-500">{metric.hint}</p>
      </button>)}
    </section>

    {/* Charts Row: Purchase Activity Trend + Account Health Donut & Channel Mix */}
    <section className="grid gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
      <div className="min-w-0 rounded-xl border border-slate-200/90 bg-white p-5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
          <div>
            <h3 className="text-sm font-extrabold text-[#0B1F36]">Daily Purchase Activity</h3>
            <p className="text-xs text-slate-500">HQ Invoiced vs Branch POS revenue over {period} days</p>
          </div>
          <div className="flex gap-4 text-xs font-semibold text-slate-600">
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-teal-500"/>HQ invoices</span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#0B1F36]"/>Branch POS</span>
          </div>
        </div>
        <div className="mt-4 h-[250px] w-full" aria-label="Daily invoice sales trend">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={analysis.trend} margin={{top:8,right:8,left:0,bottom:0}}>
              <defs>
                <linearGradient id="crmHqGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#0d9488" stopOpacity={0.28}/>
                  <stop offset="95%" stopColor="#0d9488" stopOpacity={0.01}/>
                </linearGradient>
                <linearGradient id="crmPosGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#0B1F36" stopOpacity={0.18}/>
                  <stop offset="95%" stopColor="#0B1F36" stopOpacity={0.01}/>
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#e8edf2" strokeDasharray="3 3" vertical={false}/>
              <XAxis dataKey="label" tick={{fontSize:11,fill:'#64748b'}} minTickGap={40} axisLine={false} tickLine={false}/>
              <YAxis width={48} tick={{fontSize:11,fill:'#64748b'}} tickFormatter={value=>`${Math.round(Number(value)/1000)}k`} axisLine={false} tickLine={false}/>
              <Tooltip formatter={(value)=>money(Number(value))} contentStyle={{borderRadius:10,borderColor:'#e2e8f0',fontSize:12,boxShadow:'0 4px 12px rgba(15,23,42,0.08)'}}/>
              <Area name="HQ invoices" dataKey="hq" stroke="#0d9488" fill="url(#crmHqGrad)" strokeWidth={2.2} type="monotone"/>
              <Area name="Branch POS" dataKey="pos" stroke="#0B1F36" fill="url(#crmPosGrad)" strokeWidth={2} type="monotone"/>
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200/90 bg-white p-5 shadow-2xs flex flex-col justify-between space-y-5">
        <div>
          <h3 className="text-sm font-extrabold text-[#0B1F36]">Account Health & Channel Mix</h3>
          <p className="text-xs text-slate-500">{totalAccounts} named buying accounts</p>
          <div className="mt-3 grid grid-cols-[120px_1fr] items-center gap-3">
            <div className="h-[115px] w-[120px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={healthPie} dataKey="value" nameKey="name" innerRadius={32} outerRadius={50} paddingAngle={3}>
                    {healthPie.map((entry)=><Cell key={entry.name} fill={entry.color}/>)}
                  </Pie>
                  <Tooltip contentStyle={{borderRadius:8,fontSize:11}}/>
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="space-y-2 text-xs">
              {healthPie.map(item=><div key={item.name} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-slate-600"><span className="h-2.5 w-2.5 rounded-full" style={{backgroundColor:item.color}}/>{item.name}</span>
                <strong className="font-bold text-slate-900 tabular-nums">{item.value}</strong>
              </div>)}
            </div>
          </div>
        </div>

        <div className="border-t border-slate-100 pt-4 space-y-3.5">
          {[{title:'HQ invoices',value:analysis.hq,color:'bg-teal-500'},{title:'Branch POS',value:analysis.pos,color:'bg-[#0B1F36]'}].map(channel=><div key={channel.title}>
            <div className="flex justify-between gap-3 text-xs font-semibold">
              <span className="text-slate-600">{channel.title}</span>
              <span className="font-bold tabular-nums text-[#0B1F36]">{money(channel.value)} ({analysis.total>0?Math.round(channel.value/analysis.total*100):0}%)</span>
            </div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100">
              <div className={`h-full rounded-full ${channel.color}`} style={{width:`${analysis.total>0?Math.max(0,Math.min(100,channel.value/analysis.total*100)):0}%`}}/>
            </div>
          </div>)}
        </div>
      </div>
    </section>

    {/* Segments & Leading Customer Accounts */}
    <section className="grid gap-5 lg:grid-cols-2">
      <div className="rounded-xl border border-slate-200/90 bg-white p-5 shadow-2xs">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <div>
            <h3 className="text-sm font-extrabold text-[#0B1F36] flex items-center gap-2"><Layers className="h-4 w-4 text-teal-700"/>Sales by Customer Segment</h3>
            <p className="text-xs text-slate-500">HQ invoice revenue · Last {period} days</p>
          </div>
        </div>
        <div className="mt-4 space-y-3.5">
          {analysis.segments.slice(0,5).map(seg=>{
            const maxVal = analysis.segments[0]?.value || 1;
            const pct = Math.max(4, Math.round((seg.value / maxVal) * 100));
            return <div key={seg.segment}>
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800">{formatSeg(seg.segment)} <span className="text-slate-400 font-normal">({seg.count} accts)</span></span>
                <span className="font-mono font-bold text-[#0B1F36] tabular-nums">{money(seg.value)}</span>
              </div>
              <div className="mt-1.5 h-2 rounded-full bg-slate-100 overflow-hidden">
                <div className="h-full rounded-full bg-gradient-to-r from-[#0c1b2a] to-teal-500" style={{width:`${pct}%`}}/>
              </div>
            </div>;
          })}
          {!analysis.segments.length&&<p className="py-6 text-center text-xs text-slate-400">No segmented invoice data for this period.</p>}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200/90 bg-white p-5 shadow-2xs">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <div>
            <h3 className="text-sm font-extrabold text-[#0B1F36] flex items-center gap-2"><Award className="h-4 w-4 text-[#f39200]"/>Leading Customer Accounts</h3>
            <p className="text-xs text-slate-500">Top HQ invoice buyers · Last {period} days</p>
          </div>
        </div>
        <div className="mt-3 divide-y divide-slate-100">
          {analysis.top.map((row,index)=><button key={row.customer.id} onClick={()=>onSelect(row.customer)} className="flex w-full min-w-0 items-center gap-3 py-2.5 text-left hover:bg-slate-50/80 rounded-lg px-2 transition-colors">
            <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[11px] font-extrabold ${index===0?'bg-[#f39200]/15 text-[#b86e00]':'bg-slate-100 text-slate-600'}`}>{index+1}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs sm:text-sm font-semibold text-[#0B1F36]" title={accountName(row.customer)}>{accountName(row.customer)}</p>
              <div className="mt-1.5 h-1.5 rounded-full bg-slate-100"><div className="h-1.5 rounded-full bg-teal-500" style={{width:`${row.value/(analysis.top[0]?.value||1)*100}%`}}/></div>
            </div>
            <span className="shrink-0 font-mono text-xs sm:text-sm font-bold tabular-nums text-teal-700">{money(row.value)}</span>
          </button>)}
          {!analysis.top.length&&<p className="py-6 text-center text-xs text-slate-400">No HQ invoice activity in this period.</p>}
        </div>
      </div>
    </section>

    {/* Relationship Priorities */}
    <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div>
          <h3 className="text-base font-extrabold text-[#0B1F36]">Relationship Priorities</h3>
          <p className="mt-0.5 text-xs text-slate-500">{filtered.length} accounts · Ranked by 90-day invoice value</p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <select aria-label="Customer health filter" value={filter} onChange={event=>resetFilter(event.target.value)} className="h-9 rounded-lg border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700 focus:border-teal-600 focus:bg-white focus:outline-none">
            <option value="watch">Retention watch</option>
            <option value="dormant">Dormant</option>
            <option value="active">Active</option>
            <option value="small_scale">Small-scale follow-up</option>
            <option value="all">All buying accounts</option>
          </select>
          <label className="relative flex-1 sm:w-60">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400"/>
            <input aria-label="Search buying accounts" value={query} onChange={event=>{setQuery(event.target.value);setPage(1)}} placeholder="Customer or Sage code..." className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/70 py-1.5 pl-8 pr-3 text-xs focus:border-teal-600 focus:bg-white focus:outline-none"/>
          </label>
        </div>
      </div>
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200/80 bg-slate-50/70 text-[11px] uppercase tracking-wider text-slate-500">
            <tr>{['Customer','Last purchase','Days inactive','90-day value','Contact'].map(title=><th key={title} className={`px-4 py-2.5 font-semibold ${title==='90-day value'?'text-right':''}`}>{title}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map(row=><tr key={row.customer.id} className="hover:bg-slate-50/85 transition-colors">
              <td className="min-w-[220px] max-w-[400px] px-4 py-2.5">
                <button onClick={()=>onSelect(row.customer)} className="text-left font-semibold text-[#0B1F36] hover:text-teal-700">{accountName(row.customer)}</button>
                <p className="mt-0.5 text-[11px] font-mono text-slate-500">{row.customer.sage_customer_code} · {row.customer.segment.replace(/_/g,' ')}</p>
              </td>
              <td className="whitespace-nowrap px-4 py-2.5 text-xs text-slate-600">{shortDate(row.last)}</td>
              <td className="px-4 py-2.5"><span className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-semibold ${row.health==='active'?'border-emerald-200 bg-emerald-50 text-emerald-700':row.health==='watch'?'border-amber-200 bg-amber-50 text-amber-800':'border-rose-200 bg-rose-50 text-rose-700'}`}>{row.days} days</span></td>
              <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono font-bold tabular-nums text-[#0B1F36]">{money(row.value90)}</td>
              <td className="px-4 py-2.5">{row.customer.primary_phone?<a href={`tel:${row.customer.primary_phone.replace(/[^+\d]/g,'')}`} title={`Call ${row.customer.primary_phone}`} className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-teal-700 hover:bg-teal-50"><Phone size={14}/></a>:<button onClick={()=>onSelect(row.customer)} className="text-xs font-semibold text-teal-700 hover:underline">Open</button>}</td>
            </tr>)}
            {!rows.length&&<tr><td colSpan={5} className="py-10 text-center text-sm text-slate-500">No accounts match this filter.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="block md:hidden divide-y divide-slate-100">
        {rows.map(row=><div key={row.customer.id} className="p-4 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <button type="button" onClick={()=>onSelect(row.customer)} className="text-left min-w-0">
              <p className="font-semibold text-sm text-[#0B1F36] truncate">{accountName(row.customer)}</p>
              <p className="text-xs font-mono text-slate-500">{row.customer.sage_customer_code} · {shortDate(row.last)}</p>
            </button>
            <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${row.health==='active'?'border-emerald-200 bg-emerald-50 text-emerald-700':row.health==='watch'?'border-amber-200 bg-amber-50 text-amber-800':'border-rose-200 bg-rose-50 text-rose-700'}`}>{row.days}d</span>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="font-mono font-bold text-slate-800 tabular-nums">90d: {money(row.value90)}</span>
            {row.customer.primary_phone?<a href={`tel:${row.customer.primary_phone.replace(/[^+\d]/g,'')}`} className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 font-semibold text-teal-700"><Phone size={12}/>Call</a>:<button onClick={()=>onSelect(row.customer)} className="font-semibold text-teal-700">Open</button>}
          </div>
        </div>)}
        {!rows.length&&<div className="py-8 text-center text-xs text-slate-500">No accounts match this filter.</div>}
      </div>
      <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3 text-xs text-slate-500">
        <span className="tabular-nums">Page {activePage} of {pageCount}</span>
        <div className="flex gap-2">
          <button title="Previous page" aria-label="Previous page" disabled={activePage===1} onClick={()=>setPage(activePage-1)} className="rounded-lg border border-slate-200 p-1.5 disabled:opacity-30 hover:bg-slate-50"><ChevronLeft size={16}/></button>
          <button title="Next page" aria-label="Next page" disabled={activePage===pageCount} onClick={()=>setPage(activePage+1)} className="rounded-lg border border-slate-200 p-1.5 disabled:opacity-30 hover:bg-slate-50"><ChevronRight size={16}/></button>
        </div>
      </div>
    </section>
  </div>;
}
