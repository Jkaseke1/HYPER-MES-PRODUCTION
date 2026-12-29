import { useCallback, useEffect, useState } from 'react';
import { Edit2, GitBranch, Loader2, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import {
  deleteApprovalRule,
  fetchApprovalRules,
  fetchPlantControlLookups,
  saveApprovalRule,
  type PlantControlLookups,
} from '../../lib/requestsService';
import {
  FUEL_VEHICLE_CATEGORIES,
  PLANT_AREAS,
  REQUEST_TYPE_META,
  type ApprovalRuleStepConfig,
  type FuelVehicleCategory,
  type RequestApprovalRule,
  type RequestType,
} from '../../types/requests';
import RequestsNavShell from '../../components/requests/RequestsNavShell';
import { RequestTypeBadge } from '../../components/requests/RequestBadges';
import Modal from '../../components/ui/Modal';

const APPROVER_ROLES = [
  'department_manager',
  'finance',
  'hr',
  'maintenance',
  'logistics',
  'procurement',
  'production_manager',
  'warehouse_manager',
  'supervisor',
  'md',
  'admin',
];

const EMPTY_STEP: ApprovalRuleStepConfig = {
  step_order: 1,
  step_name: 'Manager Review',
  approver_role: 'department_manager',
  min_authority_limit_usd: 0,
  sla_hours: 24,
};

export default function ApprovalRulesPage() {
  const { profile } = useAuth();
  const isAdmin = ['admin', 'md'].includes(profile?.role || '');

  const [rules, setRules] = useState<RequestApprovalRule[]>([]);
  const [lookups, setLookups] = useState<PlantControlLookups | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterType, setFilterType] = useState<RequestType | 'all'>('all');

  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editId, setEditId] = useState<string | undefined>(undefined);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [requestType, setRequestType] = useState<RequestType>('payment');
  const [subCategory, setSubCategory] = useState('');
  const [department, setDepartment] = useState('');
  const [costCentre, setCostCentre] = useState('');
  const [plantArea, setPlantArea] = useState('');
  const [requesterRole, setRequesterRole] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [minAmount, setMinAmount] = useState('0');
  const [maxAmount, setMaxAmount] = useState('');
  const [priorityOrder, setPriorityOrder] = useState('10');
  const [allowSelfApproval, setAllowSelfApproval] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [steps, setSteps] = useState<ApprovalRuleStepConfig[]>([EMPTY_STEP]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [r, lk] = await Promise.all([fetchApprovalRules(), fetchPlantControlLookups()]);
      setRules(r);
      setLookups(lk);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load approval rules.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  function openNew() {
    setEditId(undefined);
    setName('');
    setDescription('');
    setRequestType('payment');
    setSubCategory('');
    setDepartment('');
    setCostCentre('');
    setPlantArea('');
    setRequesterRole('');
    setSupplierId('');
    setMinAmount('0');
    setMaxAmount('');
    setPriorityOrder('10');
    setAllowSelfApproval(false);
    setIsActive(true);
    setSteps([{ ...EMPTY_STEP }]);
    setModalOpen(true);
  }

  function openEdit(rule: RequestApprovalRule) {
    setEditId(rule.id);
    setName(rule.name);
    setDescription(rule.description || '');
    setRequestType(rule.request_type);
    setSubCategory(rule.sub_category || '');
    setDepartment(rule.department || '');
    setCostCentre(rule.cost_centre || '');
    setPlantArea(rule.plant_area || '');
    setRequesterRole(rule.requester_role || '');
    setSupplierId(rule.supplier_id || '');
    setMinAmount(String(rule.min_amount_usd ?? 0));
    setMaxAmount(rule.max_amount_usd !== null && rule.max_amount_usd !== undefined ? String(rule.max_amount_usd) : '');
    setPriorityOrder(String(rule.priority_order ?? 10));
    setAllowSelfApproval(Boolean(rule.allow_self_approval));
    setIsActive(Boolean(rule.is_active));
    setSteps(rule.steps?.length ? rule.steps : [{ ...EMPTY_STEP }]);
    setModalOpen(true);
  }

  async function handleSave() {
    if (!name.trim()) {
      toast.error('Rule name is required.');
      return;
    }
    if (steps.length === 0) {
      toast.error('Add at least one approval step.');
      return;
    }
    setSaving(true);
    try {
      await saveApprovalRule({
        id: editId,
        name: name.trim(),
        description: description.trim() || null,
        request_type: requestType,
        sub_category: subCategory || null,
        department: department || null,
        cost_centre: costCentre.trim() || null,
        plant_area: plantArea || null,
        requester_role: requesterRole || null,
        supplier_id: supplierId || null,
        min_amount_usd: Number(minAmount || 0),
        max_amount_usd: maxAmount === '' ? null : Number(maxAmount),
        priority_order: Number(priorityOrder || 10),
        allow_self_approval: allowSelfApproval,
        is_active: isActive,
        steps: steps.map((s, idx) => ({ ...s, step_order: idx + 1 })),
      });
      toast.success(editId ? 'Approval rule updated.' : 'Approval rule created.');
      setModalOpen(false);
      await loadData();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save approval rule.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(rule: RequestApprovalRule) {
    if (!window.confirm(`Delete approval rule "${rule.name}"?`)) return;
    try {
      await deleteApprovalRule(rule.id);
      toast.success('Rule deleted.');
      await loadData();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete rule.');
    }
  }

  const visibleRules = filterType === 'all' ? rules : rules.filter((r) => r.request_type === filterType);

  const activeRulesCount = rules.filter((r) => r.is_active).length;
  const multiStepCount = rules.filter((r) => Array.isArray(r.steps) && r.steps.length >= 2).length;
  const fuelRulesCount = rules.filter((r) => r.request_type === 'fuel').length;
  const strictSeparationCount = rules.filter((r) => !r.allow_self_approval).length;

  return (
    <RequestsNavShell
      title="Approval Rules Engine"
      subtitle="Configurable multi-step routing matrix matching Department, Amount, Cost Centre, Request Type, Employee Role, Plant Area, and Supplier."
      onRefresh={loadData}
      refreshing={loading}
      summaryMetrics={[
        { label: 'Active Rules', value: `${activeRulesCount} / ${rules.length}`, sublabel: 'Routing policies live', tone: 'emerald' },
        { label: 'Multi-Step Chains', value: multiStepCount, sublabel: '2+ approval gates', tone: 'sky' },
        { label: 'Fuel Category Rules', value: fuelRulesCount, sublabel: 'Fleet, plant & benefit', tone: 'amber' },
        { label: 'Self-Approval Blocked', value: strictSeparationCount, sublabel: 'Segregation of duties', tone: 'violet' },
      ]}
      actions={
        isAdmin ? (
          <button
            type="button"
            onClick={openNew}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/15 px-3.5 py-2 text-xs font-bold text-white hover:bg-white/25"
          >
            <Plus className="h-4 w-4" /> Add Rule
          </button>
        ) : undefined
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setFilterType('all')}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
              filterType === 'all' ? 'border-[#0c1f2e] bg-[#0c1f2e] text-white' : 'border-slate-200 bg-white text-slate-600'
            }`}
          >
            All ({rules.length})
          </button>
          {(Object.keys(REQUEST_TYPE_META) as RequestType[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setFilterType(t)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                filterType === t ? 'border-[#0c1f2e] bg-[#0c1f2e] text-white' : 'border-slate-200 bg-white text-slate-600'
              }`}
            >
              {REQUEST_TYPE_META[t].shortLabel} ({rules.filter((r) => r.request_type === t).length})
            </button>
          ))}
        </div>
        {!isAdmin && (
          <span className="text-xs text-slate-500">Read-only view · Only Administrators / MD can edit routing rules.</span>
        )}
      </div>

      {loading ? (
        <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white py-20 text-slate-400">
          <Loader2 className="mr-2 h-6 w-6 animate-spin text-teal-600" /> Loading rules...
        </div>
      ) : (
        <div className="space-y-3">
          {visibleRules.map((rule) => (
            <div key={rule.id} className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <RequestTypeBadge type={rule.request_type} />
                    {rule.sub_category && (
                      <span className="rounded bg-teal-50 px-2 py-0.5 text-[11px] font-bold text-teal-800 border border-teal-200">
                        Category: {FUEL_VEHICLE_CATEGORIES[rule.sub_category as FuelVehicleCategory]?.label || rule.sub_category.replace(/_/g, ' ')}
                      </span>
                    )}
                    <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                      USD {Number(rule.min_amount_usd).toLocaleString()} →{' '}
                      {rule.max_amount_usd !== null ? `USD ${Number(rule.max_amount_usd).toLocaleString()}` : 'Unlimited'}
                    </span>
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                      Dept: {rule.department || 'All'}
                    </span>
                    {rule.cost_centre && (
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                        CC: {rule.cost_centre}
                      </span>
                    )}
                    {rule.plant_area && (
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                        Area: {rule.plant_area}
                      </span>
                    )}
                    {rule.allow_self_approval ? (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                        <ShieldAlert className="h-3 w-3" /> Self-Approval Allowed
                      </span>
                    ) : (
                      <span className="rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                        No Self-Approval
                      </span>
                    )}
                  </div>
                  <h3 className="mt-2 text-base font-bold text-[#0c1f2e]">{rule.name}</h3>
                  {rule.description && <p className="mt-0.5 text-xs text-slate-500">{rule.description}</p>}
                </div>

                {isAdmin && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEdit(rule)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:border-teal-500 hover:text-teal-700"
                    >
                      <Edit2 className="h-3.5 w-3.5" /> Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(rule)}
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-400 hover:border-rose-300 hover:text-rose-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {/* Steps Visualization */}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {(rule.steps || []).map((step, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                      <p className="font-bold text-slate-800">
                        {step.step_order}. {step.step_name}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Role: <span className="font-semibold capitalize">{step.approver_role.replace(/_/g, ' ')}</span> · SLA {step.sla_hours}h
                      </p>
                    </div>
                    {idx < rule.steps.length - 1 && <GitBranch className="h-3.5 w-3.5 rotate-90 text-teal-600" />}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {modalOpen && (
        <Modal open={modalOpen} onClose={() => !saving && setModalOpen(false)} title={editId ? 'Edit Approval Rule' : 'New Approval Rule'} size="xl">
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block font-bold text-slate-700">Rule Name *</label>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block font-bold text-slate-700">Description</label>
                <input type="text" value={description} onChange={(e) => setDescription(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Request Type *</label>
                <select value={requestType} onChange={(e) => setRequestType(e.target.value as RequestType)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  {(Object.keys(REQUEST_TYPE_META) as RequestType[]).map((t) => (
                    <option key={t} value={t}>{REQUEST_TYPE_META[t].label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Sub-Category Condition (e.g. Fuel Vehicle Type)</label>
                <select value={subCategory} onChange={(e) => setSubCategory(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  <option value="">All Sub-Categories</option>
                  {requestType === 'fuel' &&
                    (Object.keys(FUEL_VEHICLE_CATEGORIES) as FuelVehicleCategory[]).map((cat) => (
                      <option key={cat} value={cat}>{FUEL_VEHICLE_CATEGORIES[cat].label}</option>
                    ))}
                  {requestType === 'maintenance' && (
                    <>
                      <option value="breakdown">Breakdown</option>
                      <option value="planned">Planned Maintenance</option>
                    </>
                  )}
                  {requestType === 'leave' && (
                    <>
                      <option value="annual">Annual Leave</option>
                      <option value="sick">Sick Leave</option>
                      <option value="study">Study Leave</option>
                    </>
                  )}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Department Condition</label>
                <select value={department} onChange={(e) => setDepartment(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  <option value="">All Departments</option>
                  {(lookups?.departments || []).map((d) => <option key={d.id} value={d.name}>{d.name}</option>)}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Min Amount (USD)</label>
                <input type="number" min="0" step="0.01" value={minAmount} onChange={(e) => setMinAmount(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm" />
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Max Amount (USD, blank = unlimited)</label>
                <input type="number" min="0" step="0.01" value={maxAmount} onChange={(e) => setMaxAmount(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm" />
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Cost Centre Condition</label>
                <input type="text" value={costCentre} onChange={(e) => setCostCentre(e.target.value)} placeholder="Any" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Plant Area Condition</label>
                <select value={plantArea} onChange={(e) => setPlantArea(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  <option value="">All Plant Areas</option>
                  {PLANT_AREAS.map((a) => <option key={a} value={a}>{a}</option>)}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Requester Role Condition</label>
                <select value={requesterRole} onChange={(e) => setRequesterRole(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  <option value="">All Roles</option>
                  {APPROVER_ROLES.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Supplier Condition (Optional)</label>
                <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  <option value="">All Suppliers</option>
                  {(lookups?.suppliers || []).slice(0, 150).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <label className="flex items-center gap-2 font-semibold text-slate-800">
                <input type="checkbox" checked={allowSelfApproval} onChange={(e) => setAllowSelfApproval(e.target.checked)} />
                Explicitly Allow Self-Approval (Admin Override)
              </label>
              <label className="flex items-center gap-2 font-semibold text-slate-800">
                <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
                Rule Active
              </label>
            </div>

            {/* Ordered Approval Steps Builder */}
            <div className="space-y-2 rounded-lg border border-slate-200 p-3">
              <div className="flex items-center justify-between">
                <p className="font-bold text-slate-800">Ordered Approval Steps</p>
                <button
                  type="button"
                  onClick={() =>
                    setSteps((prev) => [
                      ...prev,
                      { ...EMPTY_STEP, step_order: prev.length + 1, step_name: `Approval Step ${prev.length + 1}` },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded bg-[#0c1f2e] px-2.5 py-1 text-[11px] font-bold text-white"
                >
                  <Plus className="h-3 w-3" /> Add Step
                </button>
              </div>
              {steps.map((st, idx) => (
                <div key={idx} className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 sm:grid-cols-12">
                  <div className="sm:col-span-4">
                    <input
                      type="text"
                      value={st.step_name}
                      onChange={(e) => setSteps((p) => p.map((x, i) => (i === idx ? { ...x, step_name: e.target.value } : x)))}
                      placeholder="Step label"
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1.5"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <select
                      value={st.approver_role}
                      onChange={(e) => setSteps((p) => p.map((x, i) => (i === idx ? { ...x, approver_role: e.target.value } : x)))}
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1.5"
                    >
                      {APPROVER_ROLES.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      type="number"
                      min="1"
                      value={st.sla_hours}
                      onChange={(e) => setSteps((p) => p.map((x, i) => (i === idx ? { ...x, sla_hours: Number(e.target.value || 24) } : x)))}
                      placeholder="SLA hrs"
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      type="number"
                      min="0"
                      value={st.min_authority_limit_usd ?? 0}
                      onChange={(e) => setSteps((p) => p.map((x, i) => (i === idx ? { ...x, min_authority_limit_usd: Number(e.target.value || 0) } : x)))}
                      placeholder="Min limit $"
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono"
                    />
                  </div>
                  <div className="flex items-center justify-end sm:col-span-1">
                    {steps.length > 1 && (
                      <button type="button" onClick={() => setSteps((p) => p.filter((_, i) => i !== idx))} className="text-slate-400 hover:text-rose-600">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setModalOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700">
                Cancel
              </button>
              <button type="button" disabled={saving} onClick={handleSave} className="inline-flex items-center gap-2 rounded-lg bg-teal-600 px-4 py-2 font-bold text-white hover:bg-teal-700 disabled:opacity-50">
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Rule
              </button>
            </div>
          </div>
        </Modal>
      )}
    </RequestsNavShell>
  );
}
