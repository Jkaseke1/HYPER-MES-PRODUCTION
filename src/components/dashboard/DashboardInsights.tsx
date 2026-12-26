import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowDownRight, ArrowUpRight, Factory, Scale, Target, TrendingUp, Trophy } from 'lucide-react';
import { format, startOfMonth, subDays, subMonths } from 'date-fns';
import { supabase } from '../../lib/supabase';

interface Props {
  showProduction: boolean;
  showIntake: boolean;
  refreshKey?: number;
}

interface OrderRow {
  planned_start: string | null;
  actual_end: string | null;
  planned_qty: number | null;
  actual_qty: number | null;
  formulations: { name: string | null } | { name: string | null }[] | null;
}

interface TicketRow {
  created_at: string;
  nett_mass: number | null;
  status: string | null;
}

const toT = (kg: number) => kg / 1000;
const fmtT = (kg: number, d = 1) => `${toT(kg).toLocaleString(undefined, { maximumFractionDigits: d })} t`;
const dayKey = (d: Date) => format(d, 'yyyy-MM-dd');

function formulaName(row: OrderRow): string {
  const f = Array.isArray(row.formulations) ? row.formulations[0] : row.formulations;
  return (f?.name || 'Unassigned').trim();
}

function Delta({ current, previous }: { current: number; previous: number }) {
  if (!previous) return <span className="text-[10px] text-slate-400">no prior</span>;
  const pct = ((current - previous) / previous) * 100;
  const up = pct >= 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`inline-flex items-center gap-0.5 text-[10px] font-bold ${up ? 'text-emerald-600' : 'text-rose-600'}`}>
      <Icon className="h-3 w-3" />
      {Math.abs(pct).toFixed(0)}%
    </span>
  );
}

export default function DashboardInsights({ showProduction, showIntake, refreshKey = 0 }: Props) {
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [tickets, setTickets] = useState<TicketRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const since = dayKey(subMonths(startOfMonth(new Date()), 1));
        const tasks: Promise<void>[] = [];
        if (showProduction) {
          tasks.push((async () => {
            const { data, error: err } = await supabase
              .from('production_orders')
              .select('planned_start, actual_end, planned_qty, actual_qty, formulations(name)')
              .eq('status', 'completed')
              .gte('planned_start', since)
              .limit(2000);
            if (err) throw err;
            if (!cancelled) setOrders((data as unknown as OrderRow[]) || []);
          })());
        }
        if (showIntake) {
          tasks.push((async () => {
            const { data, error: err } = await supabase
              .from('weigh_bridge_tickets')
              .select('created_at, nett_mass, status')
              .neq('status', 'cancelled')
              .gte('created_at', subDays(new Date(), 30).toISOString())
              .limit(3000);
            if (err) throw err;
            if (!cancelled) setTickets((data as TicketRow[]) || []);
          })());
        }
        await Promise.all(tasks);
      } catch (e: any) {
        if (!cancelled) setError(e?.message || 'Could not load insights');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [showProduction, showIntake, refreshKey]);

  const production = useMemo(() => {
    const now = new Date();
    const monthStart = startOfMonth(now);
    const lastMonthStart = startOfMonth(subMonths(now, 1));
    let mtd = 0, prev = 0, planned = 0, actual = 0, batches = 0;
    const byDay = new Map<string, number>();
    const byFormula = new Map<string, number>();
    for (const o of orders) {
      const date = o.planned_start ? new Date(o.planned_start) : null;
      const qty = Number(o.actual_qty || 0);
      if (!date || Number.isNaN(date.getTime())) continue;
      if (date >= monthStart) {
        mtd += qty;
        batches += 1;
        planned += Number(o.planned_qty || 0);
        actual += qty;
        byFormula.set(formulaName(o), (byFormula.get(formulaName(o)) || 0) + qty);
      } else if (date >= lastMonthStart) {
        prev += qty;
      }
      const key = dayKey(date);
      byDay.set(key, (byDay.get(key) || 0) + qty);
    }
    const days = Array.from({ length: 14 }, (_, i) => {
      const d = subDays(now, 13 - i);
      return { label: format(d, 'd MMM'), tonnes: Math.round(toT(byDay.get(dayKey(d)) || 0) * 100) / 100 };
    });
    const top = Array.from(byFormula.entries())
      .map(([name, kg]) => ({ name, kg }))
      .sort((a, b) => b.kg - a.kg)
      .slice(0, 5);
    const attainment = planned > 0 ? (actual / planned) * 100 : null;
    return { mtd, prev, batches, days, top, attainment, hasDays: days.some((d) => d.tonnes > 0) };
  }, [orders]);

  const intake = useMemo(() => {
    const now = new Date();
    const todayKey = dayKey(now);
    const byDay = new Map<string, number>();
    let todayTrucks = 0, todayKg = 0, weekKg = 0;
    const weekAgo = subDays(now, 7);
    for (const t of tickets) {
      const d = new Date(t.created_at);
      const kg = Number(t.nett_mass || 0);
      const key = dayKey(d);
      byDay.set(key, (byDay.get(key) || 0) + kg);
      if (key === todayKey) { todayTrucks += 1; todayKg += kg; }
      if (d >= weekAgo) weekKg += kg;
    }
    const days = Array.from({ length: 14 }, (_, i) => {
      const d = subDays(now, 13 - i);
      return { label: format(d, 'd MMM'), tonnes: Math.round(toT(byDay.get(dayKey(d)) || 0) * 100) / 100 };
    });
    return { todayTrucks, todayKg, weekKg, days, hasDays: days.some((d) => d.tonnes > 0) };
  }, [tickets]);

  if (!showProduction && !showIntake) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-xs text-slate-400">
        No performance insights available for this role.
      </div>
    );
  }

  const maxTop = Math.max(...production.top.map((t) => t.kg), 1);
  const panelCount = (showProduction ? 2 : 0) + (showIntake ? 1 : 0);
  const gridCols = panelCount === 3 ? 'lg:grid-cols-3' : panelCount === 2 ? 'lg:grid-cols-2' : 'lg:grid-cols-1';

  return (
    <div className="flex flex-1 min-h-0 flex-col bg-[#f7fafd]">
      {error && (
        <div className="border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] font-semibold text-amber-800">
          Insights unavailable: {error}
        </div>
      )}

      {/* Compact single-row KPI strip */}
      <div className="grid shrink-0 grid-cols-2 divide-x divide-y divide-slate-200/80 border-b border-slate-200/90 bg-white sm:grid-cols-4 sm:divide-y-0">
        {showProduction && (
          <>
            <div className="flex items-center justify-between gap-2 px-3 py-1.5">
              <div className="min-w-0">
                <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                  <Factory className="h-3 w-3 text-teal-600" /> Output MTD
                </div>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-sm font-extrabold tabular-nums text-slate-900">{loading ? '…' : fmtT(production.mtd)}</span>
                  {!loading && <Delta current={production.mtd} previous={production.prev} />}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 px-3 py-1.5">
              <div className="min-w-0">
                <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                  <Target className="h-3 w-3 text-sky-600" /> Plan Attainment
                </div>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-sm font-extrabold tabular-nums text-slate-900">
                    {loading ? '…' : production.attainment === null ? '—' : `${production.attainment.toFixed(1)}%`}
                  </span>
                  <span className="text-[10px] text-slate-400">{production.batches} batches</span>
                </div>
              </div>
            </div>
          </>
        )}
        {showIntake && (
          <>
            <div className="flex items-center justify-between gap-2 px-3 py-1.5">
              <div className="min-w-0">
                <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                  <Scale className="h-3 w-3 text-emerald-600" /> Weighed Today
                </div>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-sm font-extrabold tabular-nums text-slate-900">{loading ? '…' : intake.todayTrucks}</span>
                  <span className="text-[10px] text-slate-400">{fmtT(intake.todayKg)} net</span>
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 px-3 py-1.5">
              <div className="min-w-0">
                <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                  <TrendingUp className="h-3 w-3 text-violet-600" /> Weighbridge 7d
                </div>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-sm font-extrabold tabular-nums text-slate-900">{loading ? '…' : fmtT(intake.weekKg)}</span>
                  <span className="text-[10px] text-slate-400">net mass</span>
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {/* 3 side-by-side compact analytics panels filling the remaining card height */}
      <div className={`grid flex-1 min-h-0 grid-cols-1 divide-y divide-slate-200/80 ${gridCols} lg:divide-x lg:divide-y-0`}>
        {showProduction && (
          <div className="flex min-h-[145px] flex-col p-2.5">
            <div className="mb-1 flex shrink-0 items-center justify-between">
              <span className="text-[11px] font-bold text-slate-800">Daily Output (14d)</span>
              <Link to="/production-orders" className="text-[10px] font-semibold text-teal-700 hover:underline">Orders →</Link>
            </div>
            <div className="flex-1 min-h-[115px]">
              {!loading && !production.hasDays ? (
                <p className="flex h-full items-center justify-center text-[11px] text-slate-400">No completed batches in 14d</p>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={production.days} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 9, fill: '#64748b' }} interval={2} tickLine={false} />
                    <YAxis tick={{ fontSize: 9, fill: '#64748b' }} tickLine={false} axisLine={false} />
                    <Tooltip formatter={(v: number) => [`${v} t`, 'Output']} contentStyle={{ fontSize: 11, borderRadius: 8 }} />
                    <Bar dataKey="tonnes" fill="#0d9488" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>
        )}

        {showProduction && (
          <div className="flex min-h-[145px] flex-col p-2.5">
            <div className="mb-1 flex shrink-0 items-center justify-between">
              <span className="flex items-center gap-1 text-[11px] font-bold text-slate-800">
                <Trophy className="h-3 w-3 text-amber-500" /> Top Products (MTD)
              </span>
              <span className="text-[10px] text-slate-400">tonnes</span>
            </div>
            <div className="flex-1 min-h-0 space-y-1.5 overflow-y-auto pr-0.5">
              {!loading && production.top.length === 0 && (
                <p className="flex h-full items-center justify-center text-[11px] text-slate-400">No completed batches this month</p>
              )}
              {production.top.map((t, i) => (
                <div key={t.name}>
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="truncate font-semibold text-slate-800">{i + 1}. {t.name}</span>
                    <span className="shrink-0 font-mono font-bold tabular-nums text-slate-700">{fmtT(t.kg)}</span>
                  </div>
                  <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-slate-200/70">
                    <div className="h-full rounded-full bg-gradient-to-r from-teal-500 to-sky-500" style={{ width: `${Math.max(4, (t.kg / maxTop) * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {showIntake && (
          <div className="flex min-h-[145px] flex-col p-2.5">
            <div className="mb-1 flex shrink-0 items-center justify-between">
              <span className="text-[11px] font-bold text-slate-800">Weighbridge Intake (14d)</span>
              <Link to="/weigh-bridge" className="text-[10px] font-semibold text-teal-700 hover:underline">Weighbridge →</Link>
            </div>
            <div className="flex-1 min-h-[115px]">
              {!loading && !intake.hasDays ? (
                <p className="flex h-full items-center justify-center text-[11px] text-slate-400">No weighbridge tickets in 14d</p>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={intake.days} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 9, fill: '#64748b' }} interval={2} tickLine={false} />
                    <YAxis tick={{ fontSize: 9, fill: '#64748b' }} tickLine={false} axisLine={false} />
                    <Tooltip formatter={(v: number) => [`${v} t`, 'Net mass']} contentStyle={{ fontSize: 11, borderRadius: 8 }} />
                    <Bar dataKey="tonnes" fill="#0284c7" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
