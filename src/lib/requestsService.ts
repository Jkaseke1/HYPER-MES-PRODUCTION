import { supabase } from './supabase';
import type {
  AttachmentCategory,
  FuelBenefitValidationResult,
  FuelIssueRecord,
  LeaveValidationResult,
  OperationalRequest,
  RequestActionType,
  RequestApprovalRule,
  RequestApprovalStep,
  RequestAttachment,
  RequestAuditLog,
  RequestComment,
  RequestDepartment,
  RequestNotification,
  RequestStatus,
  RequestTemplate,
  RequestType,
  SagePaymentStatus,
  SagePostingStatus,
} from '../types/requests';
import { toUsdAmount } from '../types/requests';

const REQUEST_SELECT = `
  *,
  requester:profiles!operational_requests_requester_id_fkey(id, full_name, email, role, department),
  employee:profiles!operational_requests_employee_id_fkey(id, full_name, email, role, department),
  handover_person:profiles!operational_requests_handover_person_id_fkey(id, full_name, email),
  supplier:suppliers(id, name, code, sage_code),
  machine:machines(id, name, code, status),
  linked_work_order:maintenance_work_orders(id, wo_number, status),
  linked_po:purchase_orders(id, po_number:sage_po_id, status, total_value),
  linked_grn:goods_received_notes(id, grn_number, status),
  linked_production_order:production_orders(id, batch_number, status),
  linked_dispatch_order:dispatch_orders(id, dispatch_number, status),
  branch:branches(id, name, code),
  matched_rule:request_approval_rules(id, name, allow_self_approval)
`;

export interface RequestListFilters {
  type?: RequestType | 'all';
  status?: RequestStatus | 'all';
  department?: string;
  search?: string;
  minAmount?: number | null;
  maxAmount?: number | null;
  fromDate?: string;
  toDate?: string;
  onlyMine?: boolean;
  requesterId?: string;
  limit?: number;
}

export async function fetchOperationalRequests(filters: RequestListFilters = {}): Promise<OperationalRequest[]> {
  let query = supabase
    .from('operational_requests')
    .select(REQUEST_SELECT)
    .order('created_at', { ascending: false })
    .limit(filters.limit ?? 250);

  if (filters.type && filters.type !== 'all') {
    query = query.eq('request_type', filters.type);
  }
  if (filters.status && filters.status !== 'all') {
    query = query.eq('status', filters.status);
  }
  if (filters.department && filters.department !== 'all') {
    query = query.eq('department', filters.department);
  }
  if (filters.onlyMine && filters.requesterId) {
    query = query.eq('requester_id', filters.requesterId);
  }
  if (filters.minAmount !== undefined && filters.minAmount !== null) {
    query = query.gte('amount_usd', filters.minAmount);
  }
  if (filters.maxAmount !== undefined && filters.maxAmount !== null) {
    query = query.lte('amount_usd', filters.maxAmount);
  }
  if (filters.fromDate) {
    query = query.gte('created_at', `${filters.fromDate}T00:00:00Z`);
  }
  if (filters.toDate) {
    query = query.lte('created_at', `${filters.toDate}T23:59:59Z`);
  }

  const { data, error } = await query;
  if (error) throw error;

  let rows = (data || []) as unknown as OperationalRequest[];
  if (filters.search && filters.search.trim()) {
    const q = filters.search.trim().toLowerCase();
    rows = rows.filter(
      (r) =>
        r.request_number.toLowerCase().includes(q) ||
        r.title.toLowerCase().includes(q) ||
        (r.description || '').toLowerCase().includes(q) ||
        (r.department || '').toLowerCase().includes(q) ||
        (r.supplier?.name || r.supplier_name || '').toLowerCase().includes(q) ||
        (r.requester?.full_name || '').toLowerCase().includes(q) ||
        (r.sage_document_id || '').toLowerCase().includes(q)
    );
  }
  return rows;
}

export async function fetchRequestDetail(requestId: string): Promise<{
  request: OperationalRequest;
  steps: RequestApprovalStep[];
  comments: RequestComment[];
  attachments: RequestAttachment[];
  auditLogs: RequestAuditLog[];
  fuelIssues: FuelIssueRecord[];
  childRequests: OperationalRequest[];
}> {
  const [reqRes, stepsRes, commentsRes, attRes, auditRes, fuelRes, childRes] = await Promise.all([
    supabase.from('operational_requests').select(REQUEST_SELECT).eq('id', requestId).single(),
    supabase
      .from('request_approval_steps')
      .select(
        '*, assigned_profile:profiles!request_approval_steps_assigned_to_fkey(full_name, email, role), acted_profile:profiles!request_approval_steps_acted_by_fkey(full_name, email, role)'
      )
      .eq('request_id', requestId)
      .order('step_order', { ascending: true }),
    supabase
      .from('request_comments')
      .select('*, author:profiles!request_comments_author_id_fkey(full_name, email, role)')
      .eq('request_id', requestId)
      .order('created_at', { ascending: true }),
    supabase
      .from('request_attachments')
      .select('*, uploader:profiles!request_attachments_uploaded_by_fkey(full_name)')
      .eq('request_id', requestId)
      .order('created_at', { ascending: false }),
    supabase
      .from('request_audit_logs')
      .select('*')
      .eq('request_id', requestId)
      .order('created_at', { ascending: false }),
    supabase
      .from('fuel_issue_records')
      .select('*')
      .eq('request_id', requestId)
      .order('issued_at', { ascending: false }),
    supabase
      .from('operational_requests')
      .select('id, request_number, request_type, title, status, amount, currency, created_at')
      .eq('parent_request_id', requestId)
      .order('created_at', { ascending: false }),
  ]);

  if (reqRes.error) throw reqRes.error;
  return {
    request: reqRes.data as unknown as OperationalRequest,
    steps: (stepsRes.data || []) as unknown as RequestApprovalStep[],
    comments: (commentsRes.data || []) as unknown as RequestComment[],
    attachments: (attRes.data || []) as unknown as RequestAttachment[],
    auditLogs: (auditRes.data || []) as unknown as RequestAuditLog[],
    fuelIssues: (fuelRes.data || []) as unknown as FuelIssueRecord[],
    childRequests: (childRes.data || []) as unknown as OperationalRequest[],
  };
}

export interface SaveRequestInput {
  id?: string;
  request_type: RequestType;
  priority: 'low' | 'medium' | 'high' | 'critical';
  title: string;
  description?: string | null;
  department: string;
  cost_centre?: string | null;
  plant_area?: string | null;
  gl_account?: string | null;
  branch_id?: string | null;
  requester_id: string;
  employee_id?: string | null;
  employee_name?: string | null;
  handover_person_id?: string | null;
  amount: number;
  currency: string;
  quantity?: number | null;
  unit?: string | null;
  required_by_date?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  supplier_id?: string | null;
  supplier_name?: string | null;
  machine_id?: string | null;
  linked_work_order_id?: string | null;
  linked_po_id?: string | null;
  linked_grn_id?: string | null;
  linked_production_order_id?: string | null;
  linked_dispatch_order_id?: string | null;
  parent_request_id?: string | null;
  sage_supplier_code?: string | null;
  sage_supplier_name?: string | null;
  sage_transaction_type?: string | null;
  idempotency_key?: string | null;
  details: Record<string, any>;
}

export async function saveRequestDraft(input: SaveRequestInput): Promise<OperationalRequest> {
  const amountNum = Number(input.amount || 0);
  const amountUsd = toUsdAmount(amountNum, input.currency || 'USD');

  const payload = {
    request_type: input.request_type,
    priority: input.priority,
    title: input.title.trim(),
    description: input.description?.trim() || null,
    department: input.department,
    cost_centre: input.cost_centre?.trim() || null,
    plant_area: input.plant_area || null,
    gl_account: input.gl_account?.trim() || null,
    branch_id: input.branch_id || null,
    requester_id: input.requester_id,
    employee_id: input.employee_id || null,
    employee_name: input.employee_name?.trim() || null,
    handover_person_id: input.handover_person_id || null,
    amount: amountNum,
    currency: input.currency || 'USD',
    amount_usd: amountUsd,
    quantity: input.quantity ?? null,
    unit: input.unit || null,
    required_by_date: input.required_by_date || null,
    start_date: input.start_date || null,
    end_date: input.end_date || null,
    supplier_id: input.supplier_id || null,
    supplier_name: input.supplier_name?.trim() || null,
    machine_id: input.machine_id || null,
    linked_work_order_id: input.linked_work_order_id || null,
    linked_po_id: input.linked_po_id || null,
    linked_grn_id: input.linked_grn_id || null,
    linked_production_order_id: input.linked_production_order_id || null,
    linked_dispatch_order_id: input.linked_dispatch_order_id || null,
    parent_request_id: input.parent_request_id || null,
    sage_supplier_code: input.sage_supplier_code || null,
    sage_supplier_name: input.sage_supplier_name || input.supplier_name || null,
    sage_amount: amountNum > 0 ? amountNum : null,
    sage_currency: input.currency || 'USD',
    sage_transaction_type:
      input.sage_transaction_type ||
      (input.request_type === 'payment'
        ? 'SUPPLIER_PAYMENT'
        : input.request_type === 'procurement'
        ? 'PURCHASE_ORDER'
        : input.request_type === 'expense'
        ? 'EXPENSE_CLAIM'
        : null),
    idempotency_key: input.idempotency_key || null,
    details: input.details || {},
  };

  if (input.id) {
    const { data, error } = await supabase
      .from('operational_requests')
      .update(payload)
      .eq('id', input.id)
      .select(REQUEST_SELECT)
      .single();
    if (error) throw error;
    return data as unknown as OperationalRequest;
  }

  const { data, error } = await supabase
    .from('operational_requests')
    .insert({ ...payload, status: 'draft' })
    .select(REQUEST_SELECT)
    .single();
  if (error) throw error;

  // Log draft creation in immutable audit history
  await supabase.from('request_audit_logs').insert({
    request_id: data.id,
    actor_id: input.requester_id,
    action: 'created_draft',
    from_status: null,
    to_status: 'draft',
    comment: `Draft ${input.request_type} request created`,
  });

  return data as unknown as OperationalRequest;
}

export async function submitOperationalRequest(requestId: string) {
  const { data, error } = await supabase.rpc('submit_operational_request', {
    p_request_id: requestId,
  });
  if (error) throw error;
  return data;
}

export async function actOnOperationalRequest(
  requestId: string,
  action: RequestActionType,
  comment?: string,
  reassignTo?: string | null
) {
  const { data, error } = await supabase.rpc('act_on_operational_request', {
    p_request_id: requestId,
    p_action: action,
    p_comment: comment?.trim() || null,
    p_reassign_to: reassignTo || null,
  });
  if (error) throw error;
  return data;
}

export async function updateRequestSageStatus(params: {
  requestId: string;
  sageDocumentId?: string | null;
  sageTransactionType?: string | null;
  sagePostingStatus?: SagePostingStatus | null;
  sagePaymentStatus?: SagePaymentStatus | null;
  sageErrorMessage?: string | null;
}) {
  const { data, error } = await supabase.rpc('update_request_sage_status', {
    p_request_id: params.requestId,
    p_sage_document_id: params.sageDocumentId ?? null,
    p_sage_transaction_type: params.sageTransactionType ?? null,
    p_sage_posting_status: params.sagePostingStatus ?? null,
    p_sage_payment_status: params.sagePaymentStatus ?? null,
    p_sage_error_message: params.sageErrorMessage ?? null,
  });
  if (error) throw error;
  return data;
}

export async function createWorkOrderFromRequest(requestId: string) {
  const { data, error } = await supabase.rpc('create_work_order_from_request', {
    p_request_id: requestId,
  });
  if (error) throw error;
  return data as { work_order_id: string; wo_number?: string; already_exists: boolean };
}

export async function recordFuelIssue(params: {
  requestId: string;
  issuedLitres: number;
  unitPrice?: number;
  currentOdometer?: number | null;
  previousOdometer?: number | null;
  voucherNumber?: string | null;
  pumpStation?: string | null;
  notes?: string | null;
}) {
  const { data, error } = await supabase.rpc('record_fuel_issue', {
    p_request_id: params.requestId,
    p_issued_litres: params.issuedLitres,
    p_unit_price: params.unitPrice ?? 0,
    p_current_odometer: params.currentOdometer ?? null,
    p_previous_odometer: params.previousOdometer ?? null,
    p_voucher_number: params.voucherNumber ?? null,
    p_pump_station: params.pumpStation ?? null,
    p_notes: params.notes ?? null,
  });
  if (error) throw error;
  return data;
}

export async function validateLeaveRequest(params: {
  employeeId: string;
  leaveType: string;
  startDate: string;
  endDate: string;
  days: number;
  excludeRequestId?: string | null;
}): Promise<LeaveValidationResult> {
  const { data, error } = await supabase.rpc('validate_leave_request', {
    p_employee_id: params.employeeId,
    p_leave_type: params.leaveType,
    p_start_date: params.startDate,
    p_end_date: params.endDate,
    p_days: params.days,
    p_exclude_request_id: params.excludeRequestId ?? null,
  });
  if (error) throw error;
  return data as LeaveValidationResult;
}

export async function validateFuelBenefitRequest(params: {
  employeeId: string;
  benefitPeriod: string;
  requestedLitres: number;
  excludeRequestId?: string | null;
}): Promise<FuelBenefitValidationResult> {
  const { data, error } = await supabase.rpc('validate_fuel_benefit_request', {
    p_employee_id: params.employeeId,
    p_benefit_period: params.benefitPeriod,
    p_requested_litres: params.requestedLitres,
    p_exclude_request_id: params.excludeRequestId ?? null,
  });
  if (error) throw error;
  return data as FuelBenefitValidationResult;
}

export async function uploadRequestAttachment(
  requestId: string,
  file: File,
  category: AttachmentCategory,
  userId: string
): Promise<RequestAttachment> {
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const storagePath = `${requestId}/${Date.now()}_${safeName}`;

  const { error: uploadError } = await supabase.storage
    .from('request-attachments')
    .upload(storagePath, file, { upsert: false });
  if (uploadError) throw uploadError;

  const { data, error: insertError } = await supabase
    .from('request_attachments')
    .insert({
      request_id: requestId,
      category,
      file_name: file.name,
      storage_path: storagePath,
      mime_type: file.type || 'application/octet-stream',
      file_size: file.size,
      uploaded_by: userId,
    })
    .select('*, uploader:profiles!request_attachments_uploaded_by_fkey(full_name)')
    .single();

  if (insertError) {
    await supabase.storage.from('request-attachments').remove([storagePath]);
    throw insertError;
  }

  await supabase.from('request_audit_logs').insert({
    request_id: requestId,
    actor_id: userId,
    action: 'attachment_uploaded',
    comment: `Uploaded ${category.replace(/_/g, ' ')}: ${file.name}`,
    metadata: { file_name: file.name, category, file_size: file.size },
  });

  return data as unknown as RequestAttachment;
}

export async function getSignedAttachmentUrl(storagePath: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from('request-attachments')
    .createSignedUrl(storagePath, 3600);
  if (error) throw error;
  return data.signedUrl;
}

export async function deleteRequestAttachment(att: RequestAttachment): Promise<void> {
  await supabase.storage.from('request-attachments').remove([att.storage_path]);
  const { error } = await supabase.from('request_attachments').delete().eq('id', att.id);
  if (error) throw error;
}

export async function addRequestComment(
  requestId: string,
  authorId: string,
  body: string,
  isInternal = false
): Promise<RequestComment> {
  const { data, error } = await supabase
    .from('request_comments')
    .insert({ request_id: requestId, author_id: authorId, body: body.trim(), is_internal: isInternal })
    .select('*, author:profiles!request_comments_author_id_fkey(full_name, email, role)')
    .single();
  if (error) throw error;

  await supabase.from('request_audit_logs').insert({
    request_id: requestId,
    actor_id: authorId,
    action: 'comment_added',
    comment: body.trim(),
    metadata: { is_internal: isInternal },
  });

  return data as unknown as RequestComment;
}

export async function fetchRequestTemplates(): Promise<RequestTemplate[]> {
  const { data, error } = await supabase
    .from('request_templates')
    .select('*')
    .order('name', { ascending: true });
  if (error) throw error;
  return (data || []) as RequestTemplate[];
}

export async function updateRequestTemplate(id: string, patch: Partial<RequestTemplate>) {
  const { data, error } = await supabase
    .from('request_templates')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('*')
    .single();
  if (error) throw error;
  return data as RequestTemplate;
}

export async function fetchApprovalRules(): Promise<RequestApprovalRule[]> {
  const { data, error } = await supabase
    .from('request_approval_rules')
    .select('*')
    .order('request_type', { ascending: true })
    .order('priority_order', { ascending: true });
  if (error) throw error;
  return (data || []) as RequestApprovalRule[];
}

export async function saveApprovalRule(rule: Partial<RequestApprovalRule> & { name: string; request_type: RequestType }) {
  if (rule.id) {
    const { data, error } = await supabase
      .from('request_approval_rules')
      .update({ ...rule, updated_at: new Date().toISOString() })
      .eq('id', rule.id)
      .select('*')
      .single();
    if (error) throw error;
    return data as RequestApprovalRule;
  }
  const { data, error } = await supabase
    .from('request_approval_rules')
    .insert(rule)
    .select('*')
    .single();
  if (error) throw error;
  return data as RequestApprovalRule;
}

export async function deleteApprovalRule(id: string) {
  const { error } = await supabase.from('request_approval_rules').delete().eq('id', id);
  if (error) throw error;
}

export async function fetchDepartments(): Promise<RequestDepartment[]> {
  const { data, error } = await supabase
    .from('request_departments')
    .select('*')
    .eq('is_active', true)
    .order('name', { ascending: true });
  if (error) throw error;
  return (data || []) as RequestDepartment[];
}

export async function fetchRequestNotifications(limit = 30): Promise<RequestNotification[]> {
  const { data, error } = await supabase
    .from('request_notifications')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data || []) as RequestNotification[];
}

export async function markNotificationRead(id: string) {
  await supabase
    .from('request_notifications')
    .update({ is_read: true, read_at: new Date().toISOString() })
    .eq('id', id);
}

export async function markAllNotificationsRead(userId: string) {
  await supabase
    .from('request_notifications')
    .update({ is_read: true, read_at: new Date().toISOString() })
    .eq('recipient_id', userId)
    .eq('is_read', false);
}

export async function fetchRecentAuditActivity(limit = 40): Promise<RequestAuditLog[]> {
  const { data, error } = await supabase
    .from('request_audit_logs')
    .select('*, request:operational_requests(request_number, title, request_type, department)')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data || []) as unknown as RequestAuditLog[];
}

export interface PlantControlLookups {
  departments: RequestDepartment[];
  profiles: Array<{ id: string; full_name: string; email: string; role: string; department: string | null; approval_limit_usd?: number }>;
  suppliers: Array<{ id: string; name: string; code: string | null; sage_code: string | null }>;
  machines: Array<{ id: string; name: string; code: string; status: string | null }>;
  spares: Array<{ id: string; part_code: string; part_name: string; current_stock: number; unit_cost: number }>;
  branches: Array<{ id: string; name: string; code: string }>;
  currencies: Array<{ code: string; name: string; symbol: string }>;
  purchaseOrders: Array<{ id: string; po_number: string; supplier_name: string | null; total_value: number; status: string }>;
  productionOrders: Array<{ id: string; batch_number: string; status: string }>;
  dispatchOrders: Array<{ id: string; dispatch_number: string; status: string }>;
  grns: Array<{ id: string; grn_number: string; status: string }>;
}

export async function fetchPlantControlLookups(): Promise<PlantControlLookups> {
  const [
    deptRes,
    profRes,
    supRes,
    machRes,
    sparePartsRes,
    maintSparesRes,
    branchRes,
    currRes,
    poRes,
    prodRes,
    dispRes,
    grnRes,
  ] = await Promise.all([
    supabase.from('request_departments').select('*').eq('is_active', true).order('name'),
    supabase.from('profiles').select('id, full_name, email, role, department, approval_limit_usd').order('full_name'),
    supabase.from('suppliers').select('id, name, code, sage_code').order('name').limit(700),
    supabase.from('machines').select('id, name, code, status').order('name'),
    supabase.from('spare_parts').select('id, code, name, current_stock, unit_cost').eq('is_active', true).order('name').limit(200),
    supabase.from('maintenance_spares').select('id, item_no, description, qty_on_hand').order('description').limit(200),
    supabase.from('branches').select('id, name, code').order('name'),
    supabase.from('currencies').select('code, name, symbol').eq('is_active', true).order('code'),
    supabase.from('purchase_orders').select('id, sage_po_id, total_value, status, supplier:suppliers(name)').order('created_at', { ascending: false }).limit(100),
    supabase.from('production_orders').select('id, batch_number, status').order('created_at', { ascending: false }).limit(80),
    supabase.from('dispatch_orders').select('id, dispatch_number, status').order('created_at', { ascending: false }).limit(80),
    supabase.from('goods_received_notes').select('id, grn_number, status').order('created_at', { ascending: false }).limit(80),
  ]);

  const normalizedSpares = [
    ...((sparePartsRes.data || []) as any[]).map((sp) => ({
      id: sp.id,
      part_code: sp.code || sp.id.slice(0, 8),
      part_name: sp.name || sp.code || 'Spare Part',
      current_stock: Number(sp.current_stock || 0),
      unit_cost: Number(sp.unit_cost || 0),
    })),
    ...((maintSparesRes.data || []) as any[]).map((sp) => ({
      id: sp.id,
      part_code: sp.item_no || sp.id.slice(0, 8),
      part_name: sp.description || sp.item_no || 'Maintenance Spare',
      current_stock: Number(sp.qty_on_hand || 0),
      unit_cost: 0,
    })),
  ];

  const normalizedPOs = ((poRes.data || []) as any[]).map((po) => ({
    id: po.id,
    po_number: po.sage_po_id || `PO-${String(po.id).slice(0, 8).toUpperCase()}`,
    supplier_name: Array.isArray(po.supplier) ? (po.supplier[0]?.name || null) : (po.supplier?.name || null),
    total_value: Number(po.total_value || 0),
    status: po.status || '',
  }));

  return {
    departments: (deptRes.data || []) as RequestDepartment[],
    profiles: (profRes.data || []) as any[],
    suppliers: (supRes.data || []) as any[],
    machines: (machRes.data || []) as any[],
    spares: normalizedSpares,
    branches: (branchRes.data || []) as any[],
    currencies: ((currRes.data && currRes.data.length > 0) ? currRes.data : [{ code: 'USD', name: 'US Dollar', symbol: '$' }]) as any[],
    purchaseOrders: normalizedPOs,
    productionOrders: (prodRes.data || []) as any[],
    dispatchOrders: (dispRes.data || []) as any[],
    grns: (grnRes.data || []) as any[],
  };
}
