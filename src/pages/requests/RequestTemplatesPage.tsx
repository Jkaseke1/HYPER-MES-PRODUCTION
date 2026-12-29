import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, Clock, FileSpreadsheet, Loader2, Paperclip, Save, ShieldCheck } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { fetchRequestTemplates, updateRequestTemplate } from '../../lib/requestsService';
import type { RequestTemplate } from '../../types/requests';
import RequestsNavShell from '../../components/requests/RequestsNavShell';
import { RequestTypeBadge } from '../../components/requests/RequestBadges';

export default function RequestTemplatesPage() {
  const { profile } = useAuth();
  const navigate = useNavigate();
  const isAdmin = ['admin', 'md'].includes(profile?.role || '');

  const [templates, setTemplates] = useState<RequestTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Partial<RequestTemplate>>>({});

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchRequestTemplates();
      setTemplates(data);
      const map: Record<string, Partial<RequestTemplate>> = {};
      data.forEach((t) => {
        map[t.id] = {
          default_sla_hours: t.default_sla_hours,
          requires_attachment: t.requires_attachment,
          attachment_required_above_usd: t.attachment_required_above_usd,
          is_active: t.is_active,
        };
      });
      setDrafts(map);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load templates.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleSave(tpl: RequestTemplate) {
    setSavingId(tpl.id);
    try {
      await updateRequestTemplate(tpl.id, drafts[tpl.id] || {});
      toast.success(`Updated template: ${tpl.name}`);
      await loadData();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update template.');
    } finally {
      setSavingId(null);
    }
  }

  const activeTemplatesCount = templates.filter((t) => (drafts[t.id]?.is_active ?? t.is_active)).length;
  const attachmentGatedCount = templates.filter((t) => (drafts[t.id]?.requires_attachment ?? t.requires_attachment)).length;
  const sageConnectedCount = templates.filter((t) => (drafts[t.id]?.sage_connected ?? t.sage_connected)).length;
  const avgSlaHours = templates.length
    ? Math.round(templates.reduce((s, t) => s + Number(drafts[t.id]?.default_sla_hours ?? t.default_sla_hours ?? 24), 0) / templates.length)
    : 0;

  return (
    <RequestsNavShell
      title="Request Templates"
      subtitle="Configure SLA windows, mandatory supporting document gates, and Sage connectivity across all six Hyperfeeds operational request types."
      onRefresh={loadData}
      refreshing={loading}
      summaryMetrics={[
        { label: 'Active Templates', value: `${activeTemplatesCount} / ${templates.length}`, sublabel: 'Live request types', tone: 'emerald' },
        { label: 'Document Gated', value: attachmentGatedCount, sublabel: 'Require attachment proof', tone: 'amber' },
        { label: 'Sage Connected', value: sageConnectedCount, sublabel: 'Finance review enabled', tone: 'sky' },
        { label: 'Avg SLA Window', value: `${avgSlaHours} hrs`, sublabel: 'Target approval turnaround', tone: 'violet' },
      ]}
    >
      {loading ? (
        <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white py-20 text-slate-400">
          <Loader2 className="mr-2 h-6 w-6 animate-spin text-teal-600" /> Loading templates...
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {templates.map((tpl) => {
            const draft = drafts[tpl.id] || tpl;
            return (
              <div key={tpl.id} className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <RequestTypeBadge type={tpl.request_type} />
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          {tpl.category}
                        </span>
                      </div>
                      <h2 className="mt-1.5 text-base font-bold text-[#0c1f2e]">{tpl.name}</h2>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                        draft.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {draft.is_active ? 'Active' : 'Disabled'}
                    </span>
                  </div>

                  <p className="text-xs leading-relaxed text-slate-600">{tpl.description}</p>

                  <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs">
                    <div>
                      <label className="flex items-center gap-1 font-semibold text-slate-600">
                        <Clock className="h-3.5 w-3.5 text-teal-600" /> Default SLA (Hours)
                      </label>
                      <input
                        type="number"
                        min="1"
                        disabled={!isAdmin}
                        value={draft.default_sla_hours ?? tpl.default_sla_hours}
                        onChange={(e) =>
                          setDrafts((p) => ({
                            ...p,
                            [tpl.id]: { ...p[tpl.id], default_sla_hours: Number(e.target.value || 24) },
                          }))
                        }
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="flex items-center gap-1 font-semibold text-slate-600">
                        <Paperclip className="h-3.5 w-3.5 text-amber-600" /> Doc Required ≥ USD
                      </label>
                      <input
                        type="number"
                        min="0"
                        disabled={!isAdmin}
                        placeholder="None"
                        value={draft.attachment_required_above_usd ?? ''}
                        onChange={(e) =>
                          setDrafts((p) => ({
                            ...p,
                            [tpl.id]: {
                              ...p[tpl.id],
                              attachment_required_above_usd: e.target.value === '' ? null : Number(e.target.value),
                            },
                          }))
                        }
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-100"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                    <label className="flex items-center gap-2 font-medium text-slate-700">
                      <input
                        type="checkbox"
                        disabled={!isAdmin}
                        checked={Boolean(draft.requires_attachment)}
                        onChange={(e) =>
                          setDrafts((p) => ({
                            ...p,
                            [tpl.id]: { ...p[tpl.id], requires_attachment: e.target.checked },
                          }))
                        }
                        className="rounded border-slate-300"
                      />
                      Always require supporting document
                    </label>
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-600">
                      <ShieldCheck className={`h-3.5 w-3.5 ${tpl.sage_connected ? 'text-teal-600' : 'text-slate-300'}`} />
                      {tpl.sage_connected ? 'Sage-Tracked (Manual Gate)' : 'Internal Operational'}
                    </span>
                  </div>

                  {tpl.required_document_labels.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {tpl.required_document_labels.map((lbl, idx) => (
                        <span key={idx} className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                          <FileSpreadsheet className="mr-1 inline h-3 w-3 text-slate-400" />
                          {lbl}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
                  <button
                    type="button"
                    onClick={() => navigate(`/requests/new?type=${tpl.request_type}`)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3 py-1.5 text-xs font-bold text-teal-800 hover:bg-teal-100"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Use Template
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      disabled={savingId === tpl.id}
                      onClick={() => handleSave(tpl)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0c1f2e] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#173952] disabled:opacity-50"
                    >
                      {savingId === tpl.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                      Save Changes
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </RequestsNavShell>
  );
}
