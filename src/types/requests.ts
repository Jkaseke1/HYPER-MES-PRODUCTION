// PlantControl Requests & Approvals Platform — Core Types

export type RequestType =
  | 'leave'
  | 'payment'
  | 'fuel'
  | 'maintenance'
  | 'procurement'
  | 'expense';

export type FuelVehicleCategory =
  | 'company_truck'
  | 'company_small_car'
  | 'personal_car_benefit'
  | 'plant_equipment';

export const FUEL_VEHICLE_CATEGORIES: Record<
  FuelVehicleCategory,
  {
    label: string;
    shortLabel: string;
    description: string;
    routingSummary: string;
    badge: string;
  }
> = {
  company_truck: {
    label: 'Company Truck',
    shortLabel: 'Company Truck',
    description: 'Heavy haulage & delivery trucks (Superlinks, Interlinks, Rigid trucks)',
    routingSummary: 'Routes to: Logistics / Fleet Supervisor → Fuel Dispensing',
    badge: 'bg-orange-100 text-orange-800 border-orange-200',
  },
  company_small_car: {
    label: 'Company Small Car (Cash)',
    shortLabel: 'Small Car',
    description: 'Company pool, sales & admin small cars — cash fuel disbursement (varies per car/trip)',
    routingSummary: 'Routes to: Department Manager → Finance Cash Release',
    badge: 'bg-sky-100 text-sky-800 border-sky-200',
  },
  personal_car_benefit: {
    label: 'Personal Car (Fuel Cash Benefit)',
    shortLabel: 'Personal Car',
    description: 'Staff personal car monthly fuel cash allowance (individual entitlement per employee)',
    routingSummary: 'Routes to: HR Benefit Verification → Finance Cash Payout',
    badge: 'bg-teal-100 text-teal-800 border-teal-200',
  },
  plant_equipment: {
    label: 'Plant Equipment / Generator',
    shortLabel: 'Plant / Gen',
    description: 'Forklifts, loaders, standby plant generators & site machinery',
    routingSummary: 'Routes to: Maintenance / Plant Lead → Fuel Issue',
    badge: 'bg-amber-100 text-amber-800 border-amber-200',
  },
};

export interface FuelBenefitValidationResult {
  has_configured_allowance: boolean;
  benefit_period: string;
  vehicle_registration: string | null;
  vehicle_make_model: string | null;
  fuel_type: string;
  monthly_limit_litres: number;
  used_litres: number;
  pending_litres: number;
  remaining_litres: number;
  exceeds_allowance: boolean;
  warnings: string[];
}

export type RequestStatus =
  | 'draft'
  | 'submitted'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'returned_for_changes'
  | 'processing'
  | 'partially_completed'
  | 'completed'
  | 'cancelled';

export type RequestPriority = 'low' | 'medium' | 'high' | 'critical';

export type SagePostingStatus =
  | 'not_applicable'
  | 'not_ready'
  | 'pending_review'
  | 'queued'
  | 'posted'
  | 'failed'
  | 'exception';

export type SagePaymentStatus =
  | 'not_applicable'
  | 'unpaid'
  | 'scheduled'
  | 'processing'
  | 'partially_paid'
  | 'paid'
  | 'failed'
  | 'cancelled';

export type AttachmentCategory =
  | 'quote'
  | 'invoice'
  | 'proof_of_payment'
  | 'receipt'
  | 'medical_note'
  | 'photo'
  | 'supporting_doc'
  | 'work_order_doc';

export type RequestActionType =
  | 'approve'
  | 'reject'
  | 'return_for_changes'
  | 'reassign'
  | 'escalate'
  | 'mark_processing'
  | 'mark_partially_completed'
  | 'mark_completed'
  | 'cancel';

export interface RequestDepartment {
  id: string;
  code: string;
  name: string;
  cost_centre: string;
  default_gl_prefix: string | null;
  manager_id: string | null;
  is_active: boolean;
}

export interface RequestTemplate {
  id: string;
  request_type: RequestType;
  name: string;
  description: string;
  category: string;
  icon: string;
  default_sla_hours: number;
  requires_attachment: boolean;
  attachment_required_above_usd: number | null;
  required_document_labels: string[];
  sage_connected: boolean;
  default_currency: string;
  field_config: Record<string, any>;
  is_active: boolean;
  updated_at: string;
}

export interface ApprovalRuleStepConfig {
  step_order: number;
  step_name: string;
  approver_role: string;
  approver_user_id?: string | null;
  min_authority_limit_usd?: number;
  sla_hours: number;
  escalation_role?: string | null;
}

export interface RequestApprovalRule {
  id: string;
  name: string;
  description: string | null;
  request_type: RequestType;
  sub_category?: string | null;
  department: string | null;
  cost_centre: string | null;
  plant_area: string | null;
  requester_role: string | null;
  supplier_id: string | null;
  min_amount_usd: number;
  max_amount_usd: number | null;
  priority_order: number;
  allow_self_approval: boolean;
  is_active: boolean;
  steps: ApprovalRuleStepConfig[];
  created_at: string;
  updated_at: string;
}

export interface RequestApprovalStep {
  id: string;
  request_id: string;
  step_order: number;
  step_name: string;
  approver_role: string;
  assigned_to: string | null;
  reassigned_from: string | null;
  min_authority_limit_usd: number;
  status: 'waiting' | 'pending' | 'approved' | 'rejected' | 'returned' | 'skipped' | 'cancelled';
  acted_by: string | null;
  acted_at: string | null;
  decision_comment: string | null;
  sla_hours: number;
  sla_due_at: string | null;
  escalated: boolean;
  created_at: string;
  assigned_profile?: { full_name: string; email: string; role: string } | null;
  acted_profile?: { full_name: string; email: string; role: string } | null;
}

export interface RequestComment {
  id: string;
  request_id: string;
  author_id: string;
  body: string;
  is_internal: boolean;
  created_at: string;
  author?: { full_name: string; email: string; role: string } | null;
}

export interface RequestAttachment {
  id: string;
  request_id: string;
  category: AttachmentCategory;
  file_name: string;
  storage_path: string;
  mime_type: string | null;
  file_size: number;
  uploaded_by: string;
  created_at: string;
  uploader?: { full_name: string } | null;
}

export interface RequestAuditLog {
  id: string;
  request_id: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  action: string;
  from_status: string | null;
  to_status: string | null;
  comment: string | null;
  metadata: Record<string, any>;
  created_at: string;
  request?: { request_number: string; title: string; request_type: RequestType; department: string } | null;
}

export interface RequestNotification {
  id: string;
  recipient_id: string;
  request_id: string | null;
  event_type:
    | 'approval_assigned'
    | 'returned_for_changes'
    | 'request_approved'
    | 'request_rejected'
    | 'request_overdue'
    | 'sage_posting_failed'
    | 'payment_completed'
    | 'maintenance_escalated'
    | 'comment_added';
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

export interface LeaveValidationResult {
  valid: boolean;
  leave_year: number;
  leave_type: string;
  entitled_days: number;
  carried_over_days: number;
  taken_days: number;
  pending_days: number;
  available_days: number;
  overlapping_requests: Array<{
    id: string;
    request_number: string;
    status: string;
    start_date: string;
    end_date: string;
  }>;
  errors: string[];
  warnings: string[];
}

export interface FuelIssueRecord {
  id: string;
  request_id: string;
  voucher_number: string;
  vehicle_category?: FuelVehicleCategory;
  benefit_period?: string | null;
  vehicle_or_equipment: string;
  driver_or_operator: string | null;
  fuel_type: string;
  requested_litres: number;
  issued_litres: number;
  variance_litres: number;
  variance_pct: number;
  unit_price: number;
  total_cost: number;
  currency: string;
  previous_odometer: number | null;
  current_odometer: number | null;
  distance_or_hours: number | null;
  expected_kml: number | null;
  actual_kml: number | null;
  pump_station: string | null;
  issued_by: string | null;
  issued_at: string;
  notes: string | null;
}

export interface ProcurementQuoteOption {
  supplier_name: string;
  supplier_id?: string | null;
  unit_price: number;
  total_price: number;
  lead_time_days: number;
  notes?: string;
  selected?: boolean;
}

export interface MaintenanceSpareItem {
  spare_id?: string | null;
  part_code: string;
  part_name: string;
  quantity: number;
  unit_cost?: number;
  in_stock_qty?: number;
}

export interface OperationalRequest {
  id: string;
  request_number: string;
  request_type: RequestType;
  template_id: string | null;
  matched_rule_id: string | null;
  status: RequestStatus;
  priority: RequestPriority;
  title: string;
  description: string | null;
  department: string;
  cost_centre: string | null;
  plant_area: string | null;
  gl_account: string | null;
  branch_id: string | null;
  requester_id: string;
  employee_id: string | null;
  employee_name: string | null;
  handover_person_id: string | null;
  amount: number;
  currency: string;
  amount_usd: number;
  quantity: number | null;
  unit: string | null;
  required_by_date: string | null;
  start_date: string | null;
  end_date: string | null;
  due_at: string | null;
  submitted_at: string | null;
  approved_at: string | null;
  completed_at: string | null;
  current_step_order: number;
  total_steps: number;
  current_approver_role: string | null;
  current_approver_id: string | null;
  rejection_reason: string | null;
  return_reason: string | null;
  idempotency_key: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  machine_id: string | null;
  linked_work_order_id: string | null;
  linked_po_id: string | null;
  linked_grn_id: string | null;
  linked_production_order_id: string | null;
  linked_dispatch_order_id: string | null;
  parent_request_id: string | null;
  sage_document_id: string | null;
  sage_transaction_type: string | null;
  sage_supplier_code: string | null;
  sage_supplier_name: string | null;
  sage_amount: number | null;
  sage_currency: string | null;
  sage_posting_status: SagePostingStatus;
  sage_payment_status: SagePaymentStatus;
  sage_last_sync_at: string | null;
  sage_error_message: string | null;
  details: Record<string, any>;
  created_at: string;
  updated_at: string;
  // Joined relations
  requester?: { id: string; full_name: string; email: string; role: string; department?: string | null } | null;
  employee?: { id: string; full_name: string; email: string; role: string; department?: string | null } | null;
  handover_person?: { id: string; full_name: string; email: string } | null;
  supplier?: { id: string; name: string; code: string | null; sage_code: string | null } | null;
  machine?: { id: string; name: string; code: string; status?: string } | null;
  linked_work_order?: { id: string; wo_number: string; status: string } | null;
  linked_po?: { id: string; po_number: string; status: string; total_value: number } | null;
  linked_grn?: { id: string; grn_number: string; status: string } | null;
  linked_production_order?: { id: string; batch_number: string; status: string } | null;
  linked_dispatch_order?: { id: string; dispatch_number: string; status: string } | null;
  branch?: { id: string; name: string; code: string } | null;
  matched_rule?: { id: string; name: string; allow_self_approval: boolean } | null;
  steps?: RequestApprovalStep[];
}

export const REQUEST_TYPE_META: Record<
  RequestType,
  {
    label: string;
    shortLabel: string;
    description: string;
    accentBg: string;
    accentText: string;
    accentBorder: string;
    badge: string;
  }
> = {
  payment: {
    label: 'Payment Request',
    shortLabel: 'Payment',
    description: 'Supplier invoices, contractor disbursements & Sage payment tracking',
    accentBg: 'bg-teal-50',
    accentText: 'text-teal-700',
    accentBorder: 'border-teal-200',
    badge: 'bg-teal-100 text-teal-800 border-teal-200',
  },
  leave: {
    label: 'Leave Request',
    shortLabel: 'Leave',
    description: 'Annual, sick, study & family leave with balance and overlap checks',
    accentBg: 'bg-sky-50',
    accentText: 'text-sky-700',
    accentBorder: 'border-sky-200',
    badge: 'bg-sky-100 text-sky-800 border-sky-200',
  },
  maintenance: {
    label: 'Maintenance Request',
    shortLabel: 'Maintenance',
    description: 'Plant breakdowns, planned maintenance, spares & work order creation',
    accentBg: 'bg-amber-50',
    accentText: 'text-amber-700',
    accentBorder: 'border-amber-200',
    badge: 'bg-amber-100 text-amber-800 border-amber-200',
  },
  fuel: {
    label: 'Fuel Request',
    shortLabel: 'Fuel',
    description: 'Fleet & equipment fuel requisitions, pump issues & consumption variance',
    accentBg: 'bg-orange-50',
    accentText: 'text-orange-700',
    accentBorder: 'border-orange-200',
    badge: 'bg-orange-100 text-orange-800 border-orange-200',
  },
  procurement: {
    label: 'Procurement Request',
    shortLabel: 'Procurement',
    description: 'Goods & services with quote comparisons, budget status, PO & GRN links',
    accentBg: 'bg-indigo-50',
    accentText: 'text-indigo-700',
    accentBorder: 'border-indigo-200',
    badge: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  },
  expense: {
    label: 'General Expense Claim',
    shortLabel: 'Expense',
    description: 'Employee travel, meals & operational reimbursements with receipts',
    accentBg: 'bg-emerald-50',
    accentText: 'text-emerald-700',
    accentBorder: 'border-emerald-200',
    badge: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  },
};

export const REQUEST_STATUS_META: Record<
  RequestStatus,
  { label: string; className: string; dot: string }
> = {
  draft: { label: 'Draft', className: 'bg-slate-100 text-slate-700 border-slate-200', dot: 'bg-slate-400' },
  submitted: { label: 'Submitted', className: 'bg-sky-50 text-sky-700 border-sky-200', dot: 'bg-sky-500' },
  under_review: { label: 'Under Review', className: 'bg-amber-50 text-amber-800 border-amber-200', dot: 'bg-amber-500' },
  approved: { label: 'Approved', className: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
  rejected: { label: 'Rejected', className: 'bg-rose-50 text-rose-700 border-rose-200', dot: 'bg-rose-500' },
  returned_for_changes: { label: 'Returned for Changes', className: 'bg-orange-50 text-orange-800 border-orange-200', dot: 'bg-orange-500' },
  processing: { label: 'Processing', className: 'bg-teal-50 text-teal-800 border-teal-200', dot: 'bg-teal-500' },
  partially_completed: { label: 'Partially Completed', className: 'bg-cyan-50 text-cyan-800 border-cyan-200', dot: 'bg-cyan-500' },
  completed: { label: 'Completed', className: 'bg-emerald-100 text-emerald-900 border-emerald-300', dot: 'bg-emerald-600' },
  cancelled: { label: 'Cancelled', className: 'bg-slate-100 text-slate-500 border-slate-200', dot: 'bg-slate-400' },
};

export const SAGE_POSTING_META: Record<
  SagePostingStatus,
  { label: string; className: string }
> = {
  not_applicable: { label: 'N/A', className: 'bg-slate-50 text-slate-500 border-slate-200' },
  not_ready: { label: 'Awaiting Approval', className: 'bg-slate-100 text-slate-600 border-slate-200' },
  pending_review: { label: 'Pending Sage Review', className: 'bg-amber-50 text-amber-800 border-amber-200' },
  queued: { label: 'Queued (Manual Gate)', className: 'bg-sky-50 text-sky-700 border-sky-200' },
  posted: { label: 'Posted in Sage', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  failed: { label: 'Sage Posting Failed', className: 'bg-rose-50 text-rose-700 border-rose-200' },
  exception: { label: 'Reconciliation Exception', className: 'bg-rose-100 text-rose-800 border-rose-300' },
};

export const PLANT_AREAS = [
  'Milling & Grinding',
  'Mixing & Batching',
  'Pelleting Line',
  'Packing & Bagging',
  'Raw Materials Warehouse',
  'Production Warehouse (PD)',
  'Finished Goods Warehouse',
  'Weighbridge & Intake',
  'Dispatch & Loading Bay',
  'Boiler & Utilities',
  'Workshop & Engineering',
  'Fleet & Transport Yard',
  'Head Office & Admin',
] as const;

export const CURRENCY_RATES_TO_USD: Record<string, number> = {
  USD: 1,
  ZWG: 0.038,
  ZAR: 0.055,
  GBP: 1.27,
};

export function toUsdAmount(amount: number, currency: string): number {
  const rate = CURRENCY_RATES_TO_USD[currency?.toUpperCase()] ?? 1;
  return Math.round(Number(amount || 0) * rate * 100) / 100;
}

export function isRequestOverdue(req: Pick<OperationalRequest, 'status' | 'due_at'>): boolean {
  if (!req.due_at) return false;
  if (!['submitted', 'under_review'].includes(req.status)) return false;
  return new Date(req.due_at).getTime() < Date.now();
}

export function canUserActOnRequest(
  req: OperationalRequest,
  userId?: string | null,
  userRole?: string | null,
  userDepartment?: string | null
): { canAct: boolean; isSelfBlocked: boolean; reason?: string } {
  if (!userId || !userRole) return { canAct: false, isSelfBlocked: false };
  if (!['submitted', 'under_review'].includes(req.status)) {
    return { canAct: false, isSelfBlocked: false };
  }

  const allowSelf = Boolean(req.matched_rule?.allow_self_approval);
  const isRequester = req.requester_id === userId;

  const isRoleMatch =
    ['admin', 'md'].includes(userRole) ||
    (req.current_approver_id ? req.current_approver_id === userId : false) ||
    (!req.current_approver_id && (
      req.current_approver_role === userRole ||
      (req.current_approver_role === 'finance' && userRole === 'accountant') ||
      (req.current_approver_role === 'department_manager' &&
        ['production_manager', 'warehouse_manager', 'supervisor'].includes(userRole) &&
        userDepartment === req.department) ||
      (req.current_approver_role === 'maintenance' && userRole === 'maintenance_tech')
    ));

  if (!isRoleMatch) return { canAct: false, isSelfBlocked: false };

  if (isRequester && !allowSelf) {
    return {
      canAct: false,
      isSelfBlocked: true,
      reason: 'Self-approval is disabled by policy. Another authorized approver must review this request.',
    };
  }

  return { canAct: true, isSelfBlocked: false };
}
