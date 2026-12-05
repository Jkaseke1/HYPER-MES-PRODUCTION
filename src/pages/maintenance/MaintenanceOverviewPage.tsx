import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ArrowRightLeft, Calendar, ClipboardList, FileSpreadsheet, PackagePlus, AlertTriangle, Wrench } from 'lucide-react';
import type { readMaintenanceWorkbook } from '../../lib/maintenanceWorkbook';

const sections = [
  { to: '/maintenance-schedules', title: 'PM Schedules', detail: 'Plan preventive checks and create work orders.', icon: Calendar },
  { to: '/maintenance-work-orders', title: 'Work Orders', detail: 'Assign jobs and record maintenance work.', icon: Wrench },
  { to: '/spare-parts', title: 'Spares Inventory', detail: 'Browse the live spare parts register.', icon: PackagePlus },
  { to: '/maintenance-transactions', title: 'Issue / Receive History', detail: 'Review recorded spare movements.', icon: ArrowRightLeft },
  { to: '/maintenance-low-stock', title: 'Low Stock', detail: 'Review parts that need replenishment.', icon: AlertTriangle },
  { to: '/maintenance-procurement', title: 'Procurement', detail: 'Track requests for maintenance purchases.', icon: ClipboardList },
];
type Preview = ReturnType<typeof readMaintenanceWorkbook>;
type View = keyof Preview;
const views: { key: View; title: string }[] = [
  { key: 'tasks', title: 'PM tasks' },
  { key: 'spares', title: 'Spare list' },
  { key: 'countRows', title: 'Stock count' },
];

export default function MaintenanceOverviewPage() {
  const [preview, setPreview] = useState<Preview>();
  const [filename, setFilename] = useState('');
  const [view, setView] = useState<View>('tasks');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(30);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function openWorkbook(file: File) {
    setLoading(true);
    setError('');
    setPreview(undefined);
    try {
      const { readMaintenanceWorkbook } = await import('../../lib/maintenanceWorkbook');
      const data = readMaintenanceWorkbook(await file.arrayBuffer());
      const initialView = views.find(({ key }) => data[key].length);
      if (!initialView) throw new Error('No maintenance register or PM schedule rows were found.');
      setPreview(data);
      setFilename(file.name);
      setView(initialView.key);
      setQuery('');
      setLimit(30);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read this workbook.');
    } finally {
      setLoading(false);
    }
  }

  const rows = (preview?.[view] ?? []).filter(row =>
    [row.machine, row.sheet, 'task' in row ? row.task : row.part, 'code' in row ? row.code : '']
      .some(value => value.toLowerCase().includes(query.trim().toLowerCase())),
  );

  return (
    <main className="mx-auto max-w-[1480px] space-y-6 p-4 lg:p-6">
      <header className="rounded-2xl bg-gradient-to-br from-slate-950 via-[#102b40] to-teal-900 px-6 py-8 text-white shadow-lg">
        <Wrench aria-hidden="true" className="mb-4 h-6 w-6 text-teal-300" />
        <h1 className="text-3xl font-bold tracking-tight">Maintenance</h1>
        <p className="mt-2 text-sm text-slate-200">Preventive schedules, work orders and engineering spares.</p>
      </header>

      <nav aria-label="Maintenance tools" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {sections.map(({ to, title, detail, icon: Icon }) => (
          <Link key={to} to={to} className="group flex items-center gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm hover:border-teal-400">
            <Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-teal-700" />
            <div className="flex-1">
              <h2 className="font-semibold text-slate-900">{title}</h2>
              <p className="mt-1 text-sm text-slate-600">{detail}</p>
            </div>
            <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500 group-hover:text-teal-700" />
          </Link>
        ))}
      </nav>

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 p-5">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
              <FileSpreadsheet aria-hidden="true" className="h-5 w-5 text-teal-700" /> Workbook review
            </h2>
            <p className="mt-1 text-sm text-slate-600">Preview the preventive maintenance plan or engineering spares workbook in this browser.</p>
          </div>
          <label className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-700">
            <span className="sr-only">Open maintenance workbook</span>
            <input type="file" accept=".xlsx" disabled={loading} onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void openWorkbook(file);
            }} />
          </label>
        </div>
        {loading && <p role="status" className="p-5 text-sm text-slate-700">Reading workbook…</p>}
        {error && <p role="alert" className="p-5 text-sm text-rose-700">{error}</p>}
        {preview && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 p-5">
              <div>
                <p className="break-words text-sm font-medium text-slate-800">{filename}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {views.filter(({ key }) => preview[key].length > 0).map(({ key, title }) => (
                    <button key={key} type="button" aria-pressed={view === key}
                      className={`rounded-lg border px-3 py-1.5 text-sm font-medium ${view === key ? 'border-teal-700 bg-teal-700 text-white' : 'border-slate-200 text-slate-700'}`}
                      onClick={() => { setView(key); setLimit(30); }}>{title} · {preview[key].length}</button>
                  ))}
                </div>
              </div>
              <input aria-label="Search workbook rows" placeholder="Search equipment or task"
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm" value={query}
                onChange={event => { setQuery(event.target.value); setLimit(30); }} />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[650px] text-left text-sm text-slate-700">
                <thead className="bg-slate-100 text-xs font-semibold uppercase text-slate-600">
                  <tr>
                    {(view === 'tasks' ? ['Equipment', 'Task', 'Marked weeks', 'Source'] : view === 'spares'
                      ? ['Part', 'Equipment', 'Workbook quantity', 'Minimum', 'Source']
                      : ['Part', 'Equipment', 'Physical', 'Issues', 'System', 'Source']).map(label => <th key={label} scope="col" className="px-4 py-3">{label}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.slice(0, limit).map(row => (
                    <tr key={`${row.sheet}:${row.row}`} className="hover:bg-teal-50/60">
                      {'task' in row ? <>
                        <td className="px-4 py-3 font-medium">{row.machine || row.code}<div className="text-xs text-slate-500">{row.machine && row.code}</div></td>
                        <td className="px-4 py-3">{row.task}</td>
                        <td className="px-4 py-3">{row.weeks.join(', ') || '—'}</td>
                      </> : <>
                        <td className="px-4 py-3 font-medium">{row.part}</td>
                        <td className="px-4 py-3">{row.machine || '—'}</td>
                        <td className="px-4 py-3 tabular-nums">{row.quantity ?? '—'}</td>
                        {view === 'spares' ? <td className="px-4 py-3 tabular-nums">{row.minimum ?? '—'}</td> : <>
                          <td className="px-4 py-3 tabular-nums">{row.issues ?? '—'}</td>
                          <td className="px-4 py-3 tabular-nums">{row.system ?? '—'}</td>
                        </>}
                      </>}
                      <td className="px-4 py-3 text-xs text-slate-500">{row.sheet} · Row {row.row}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <footer className="flex items-center justify-between gap-3 p-5 text-sm text-slate-600">
              <span>{rows.length ? `Showing ${Math.min(limit, rows.length)} of ${rows.length}` : 'No matching rows'}</span>
              {rows.length > limit && <button className="font-semibold text-teal-700" onClick={() => setLimit(limit + 30)}>Show more</button>}
            </footer>
          </>
        )}
      </section>
    </main>
  );
}
