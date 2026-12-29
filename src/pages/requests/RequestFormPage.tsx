import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { differenceInCalendarDays, format } from 'date-fns';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  CreditCard,
  Fuel,
  Loader2,
  Plus,
  Receipt,
  Save,
  Send,
  ShoppingCart,
  Trash2,
  Wrench,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import {
  fetchPlantControlLookups,
  fetchRequestDetail,
  fetchRequestTemplates,
  saveRequestDraft,
  submitOperationalRequest,
  validateFuelBenefitRequest,
  validateLeaveRequest,
  type PlantControlLookups,
} from '../../lib/requestsService';
import {
  FUEL_VEHICLE_CATEGORIES,
  PLANT_AREAS,
  REQUEST_TYPE_META,
  toUsdAmount,
  type FuelBenefitValidationResult,
  type FuelVehicleCategory,
  type LeaveValidationResult,
  type MaintenanceSpareItem,
  type ProcurementQuoteOption,
  type RequestAttachment,
  type RequestPriority,
  type RequestTemplate,
  type RequestType,
} from '../../types/requests';
import RequestsNavShell from '../../components/requests/RequestsNavShell';
import RequestAttachmentsPanel from '../../components/requests/RequestAttachmentsPanel';

const TYPE_TABS: Array<{ type: RequestType; icon: any }> = [
  { type: 'payment', icon: CreditCard },
  { type: 'leave', icon: CalendarDays },
  { type: 'maintenance', icon: Wrench },
  { type: 'fuel', icon: Fuel },
  { type: 'procurement', icon: ShoppingCart },
  { type: 'expense', icon: Receipt },
];

const COMPANY_TRUCK_OPTIONS = [
  'ABG 1234 — DAF XF 480 (30T Superlink)',
  'AES 5678 — Volvo FH16 (34T Interlink)',
  'AFG 9012 — Isuzu FVR 900 (10T Rigid)',
  'AHL 3456 — Scania R500 (30T Tri-Axle)',
  'AGE 7890 — Shacman F3000 (30T Hired)',
];

const COMPANY_SMALL_CAR_OPTIONS = [
  'AEZ 2104 — Toyota Hilux Single Cab (Pool Bakkie)',
  'AFD 7712 — Isuzu D-Max (Sales & Field)',
  'AFT 3390 — Nissan NP200 (Admin Pool)',
  'AGC 1188 — Toyota Corolla / Sedan (Management Pool)',
  'AGH 5502 — Honda Fit (Operations Runaround)',
];

const PLANT_EQUIPMENT_OPTIONS = [
  'FORK-01 — Plant Forklift #1 (Diesel)',
  'FORK-02 — Warehouse Forklift #2 (Diesel)',
  'GEN-01 — Standby Plant Generator 500kVA',
  'LOAD-01 — Raw Material Front-End Loader',
];

export default function RequestFormPage() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, profile } = useAuth();

  const initialType = (searchParams.get('type') as RequestType) || 'payment';
  const parentRequestId = searchParams.get('parentId') || null;
  const linkedWorkOrderParam = searchParams.get('workOrderId') || null;

  const [requestId, setRequestId] = useState<string | undefined>(id);
  const [requestNumber, setRequestNumber] = useState<string | null>(null);
  const [requestStatus, setRequestStatus] = useState<string>('draft');
  const [returnReason, setReturnReason] = useState<string | null>(null);
  const [idempotencyKey] = useState<string>(() => `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

  const [lookups, setLookups] = useState<PlantControlLookups | null>(null);
  const [templates, setTemplates] = useState<RequestTemplate[]>([]);
  const [attachments, setAttachments] = useState<RequestAttachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Common fields
  const [requestType, setRequestType] = useState<RequestType>(initialType);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<RequestPriority>('medium');
  const [department, setDepartment] = useState(profile?.department || 'Operations');
  const [costCentre, setCostCentre] = useState(profile?.cost_centre || 'CC-OPS-001');
  const [plantArea, setPlantArea] = useState('');
  const [glAccount, setGlAccount] = useState('');
  const [branchId, setBranchId] = useState('');
  const [amount, setAmount] = useState<string>('0');
  const [currency, setCurrency] = useState('USD');
  const [requiredByDate, setRequiredByDate] = useState(format(new Date(), 'yyyy-MM-dd'));

  // Leave fields
  const [employeeId, setEmployeeId] = useState<string>(user?.id || '');
  const [leaveType, setLeaveType] = useState('annual');
  const [startDate, setStartDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [endDate, setEndDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [leaveDays, setLeaveDays] = useState<string>('1');
  const [handoverPersonId, setHandoverPersonId] = useState('');
  const [leaveValidation, setLeaveValidation] = useState<LeaveValidationResult | null>(null);
  const [validatingLeave, setValidatingLeave] = useState(false);

  // Payment / Supplier fields
  const [supplierId, setSupplierId] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [quoteNumber, setQuoteNumber] = useState('');
  const [paymentPurpose, setPaymentPurpose] = useState('');
  const [bankOrPaymentMethod, setBankOrPaymentMethod] = useState('Bank Transfer (EFT)');

  // Fuel fields
  const [fuelVehicleCategory, setFuelVehicleCategory] = useState<FuelVehicleCategory>('company_truck');
  const [vehicleOrEquipment, setVehicleOrEquipment] = useState(COMPANY_TRUCK_OPTIONS[0]);
  const [customVehicleReg, setCustomVehicleReg] = useState('');
  const [fuelPeriodType, setFuelPeriodType] = useState<'weekly' | 'daily' | 'monthly'>('weekly');
  const [fuelPeriodDate, setFuelPeriodDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [benefitPeriod, setBenefitPeriod] = useState(format(new Date(), 'yyyy-MM'));
  const [fuelBenefitValidation, setFuelBenefitValidation] = useState<FuelBenefitValidationResult | null>(null);
  const [validatingFuelBenefit, setValidatingFuelBenefit] = useState(false);
  const [driverOrOperator, setDriverOrOperator] = useState(profile?.full_name || '');
  const [fuelType, setFuelType] = useState('diesel');
  const [fuelLitres, setFuelLitres] = useState('100');
  const [odometerReading, setOdometerReading] = useState('');
  const [previousOdometer, setPreviousOdometer] = useState('');
  const [expectedKml, setExpectedKml] = useState('2.5');
  const [fuelDestination, setFuelDestination] = useState('');
  const [linkedDispatchOrderId, setLinkedDispatchOrderId] = useState('');

  // Maintenance fields
  const [machineId, setMachineId] = useState('');
  const [workCategory, setWorkCategory] = useState<'breakdown' | 'planned'>('breakdown');
  const [safetyImpact, setSafetyImpact] = useState(false);
  const [productionImpact, setProductionImpact] = useState(true);
  const [impactNotes, setImpactNotes] = useState('');
  const [estimatedDowntimeHours, setEstimatedDowntimeHours] = useState('2');
  const [sparesRequired, setSparesRequired] = useState<MaintenanceSpareItem[]>([]);
  const [selectedSpareId, setSelectedSpareId] = useState('');
  const [selectedSpareQty, setSelectedSpareQty] = useState('1');
  const [linkedProductionOrderId, setLinkedProductionOrderId] = useState('');

  // Procurement fields
  const [procItemSummary, setProcItemSummary] = useState('');
  const [procQuantity, setProcQuantity] = useState('1');
  const [procUnit, setProcUnit] = useState('units');
  const [budgetStatus, setBudgetStatus] = useState('within_budget');
  const [linkedPoId, setLinkedPoId] = useState('');
  const [linkedGrnId, setLinkedGrnId] = useState('');
  const [goodsReceivedStatus, setGoodsReceivedStatus] = useState('not_received');
  const [quotes, setQuotes] = useState<ProcurementQuoteOption[]>([
    { supplier_name: '', unit_price: 0, total_price: 0, lead_time_days: 7, notes: '', selected: true },
  ]);

  // Expense Claim fields
  const [expenseDate, setExpenseDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [expenseCategory, setExpenseCategory] = useState('travel');
  const [expenseProject, setExpenseProject] = useState('');

  const activeTemplate = useMemo(
    () => templates.find((t) => t.request_type === requestType) || null,
    [templates, requestType]
  );

  const refreshAttachments = useCallback(async (rid: string) => {
    const detail = await fetchRequestDetail(rid);
    setAttachments(detail.attachments);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      try {
        const [lk, tpls] = await Promise.all([fetchPlantControlLookups(), fetchRequestTemplates()]);
        if (!active) return;
        setLookups(lk);
        setTemplates(tpls);

        if (id) {
          const detail = await fetchRequestDetail(id);
          if (!active) return;
          const r = detail.request;
          setRequestId(r.id);
          setRequestNumber(r.request_number);
          setRequestStatus(r.status);
          setReturnReason(r.return_reason);
          setRequestType(r.request_type);
          setTitle(r.title);
          setDescription(r.description || '');
          setPriority(r.priority);
          setDepartment(r.department);
          setCostCentre(r.cost_centre || '');
          setPlantArea(r.plant_area || '');
          setGlAccount(r.gl_account || '');
          setBranchId(r.branch_id || '');
          setAmount(String(r.amount || 0));
          setCurrency(r.currency || 'USD');
          setRequiredByDate(r.required_by_date || format(new Date(), 'yyyy-MM-dd'));
          setSupplierId(r.supplier_id || '');
          setSupplierName(r.supplier_name || '');
          setMachineId(r.machine_id || '');
          setEmployeeId(r.employee_id || user?.id || '');
          setHandoverPersonId(r.handover_person_id || '');
          setStartDate(r.start_date || format(new Date(), 'yyyy-MM-dd'));
          setEndDate(r.end_date || format(new Date(), 'yyyy-MM-dd'));
          setLinkedPoId(r.linked_po_id || '');
          setLinkedGrnId(r.linked_grn_id || '');
          setLinkedProductionOrderId(r.linked_production_order_id || '');
          setLinkedDispatchOrderId(r.linked_dispatch_order_id || '');
          setAttachments(detail.attachments);

          const d = r.details || {};
          if (r.request_type === 'leave') {
            setLeaveType(d.leave_type || 'annual');
            setLeaveDays(String(d.days ?? r.quantity ?? 1));
          } else if (r.request_type === 'payment') {
            setInvoiceNumber(d.invoice_number || '');
            setQuoteNumber(d.quote_number || '');
            setPaymentPurpose(d.purpose || '');
            setBankOrPaymentMethod(d.payment_method || 'Bank Transfer (EFT)');
          } else if (r.request_type === 'fuel') {
            const cat = (d.vehicle_category as FuelVehicleCategory) || 'company_truck';
            setFuelVehicleCategory(cat);
            setVehicleOrEquipment(d.vehicle_or_equipment || COMPANY_TRUCK_OPTIONS[0]);
            setCustomVehicleReg(d.custom_vehicle_reg || '');
            setFuelPeriodType(
              d.fuel_period_type === 'daily' || d.fuel_period_type === 'monthly' ? d.fuel_period_type : 'weekly'
            );
            setFuelPeriodDate(d.fuel_period_date || format(new Date(), 'yyyy-MM-dd'));
            setBenefitPeriod(d.benefit_period || format(new Date(), 'yyyy-MM'));
            setDriverOrOperator(d.driver_or_operator || '');
            setFuelType(d.fuel_type || 'diesel');
            setFuelLitres(String(d.quantity_litres ?? r.quantity ?? 100));
            setOdometerReading(String(d.odometer_reading ?? ''));
            setPreviousOdometer(String(d.previous_odometer ?? ''));
            setExpectedKml(String(d.expected_kml ?? '2.5'));
            setFuelDestination(d.destination || '');
          } else if (r.request_type === 'maintenance') {
            setWorkCategory(d.work_category || 'breakdown');
            setSafetyImpact(Boolean(d.safety_impact));
            setProductionImpact(Boolean(d.production_impact));
            setImpactNotes(d.impact_notes || '');
            setEstimatedDowntimeHours(String(d.estimated_downtime_hours ?? '2'));
            setSparesRequired(Array.isArray(d.spares_required) ? d.spares_required : []);
          } else if (r.request_type === 'procurement') {
            setProcItemSummary(d.item_or_service || '');
            setProcQuantity(String(d.quantity ?? r.quantity ?? 1));
            setProcUnit(d.unit || r.unit || 'units');
            setBudgetStatus(d.budget_status || 'within_budget');
            setGoodsReceivedStatus(d.goods_received_status || 'not_received');
            if (Array.isArray(d.quotes) && d.quotes.length > 0) setQuotes(d.quotes);
          } else if (r.request_type === 'expense') {
            setExpenseDate(d.expense_date || format(new Date(), 'yyyy-MM-dd'));
            setExpenseCategory(d.category || 'travel');
            setExpenseProject(d.project || '');
          }
        }
      } catch (err: any) {
        toast.error(err?.message || 'Unable to load form options.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [id, user?.id]);

  // Auto-calculate leave days when dates change
  useEffect(() => {
    if (requestType !== 'leave' || !startDate || !endDate) return;
    const diff = differenceInCalendarDays(new Date(endDate), new Date(startDate)) + 1;
    if (diff > 0) setLeaveDays(String(diff));
  }, [requestType, startDate, endDate]);

  // Live leave balance & overlap validation
  useEffect(() => {
    if (requestType !== 'leave' || !employeeId || !startDate || !endDate || Number(leaveDays) <= 0) {
      setLeaveValidation(null);
      return;
    }
    let active = true;
    const timer = window.setTimeout(async () => {
      setValidatingLeave(true);
      try {
        const res = await validateLeaveRequest({
          employeeId,
          leaveType,
          startDate,
          endDate,
          days: Number(leaveDays),
          excludeRequestId: requestId || null,
        });
        if (active) setLeaveValidation(res);
      } catch {
        // Ignore transient validation error until submit
      } finally {
        if (active) setValidatingLeave(false);
      }
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [requestType, employeeId, leaveType, startDate, endDate, leaveDays, requestId]);

  // Live personal-car fuel benefit allowance check
  useEffect(() => {
    if (requestType !== 'fuel' || fuelVehicleCategory !== 'personal_car_benefit' || !employeeId) {
      setFuelBenefitValidation(null);
      return;
    }
    let active = true;
    const timer = window.setTimeout(async () => {
      setValidatingFuelBenefit(true);
      try {
        const res = await validateFuelBenefitRequest({
          employeeId,
          benefitPeriod,
          requestedLitres: Number(fuelLitres || 0),
          excludeRequestId: requestId || null,
        });
        if (active) {
          setFuelBenefitValidation(res);
          if (res.vehicle_registration && !customVehicleReg) {
            setCustomVehicleReg(
              `${res.vehicle_registration}${res.vehicle_make_model ? ` — ${res.vehicle_make_model}` : ''}`
            );
          }
          if (res.fuel_type && !id) {
            setFuelType(res.fuel_type);
          }
        }
      } catch {
        // Ignore transient validation error
      } finally {
        if (active) setValidatingFuelBenefit(false);
      }
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [requestType, fuelVehicleCategory, employeeId, benefitPeriod, fuelLitres, requestId, id]);

  function handleFuelCategoryChange(cat: FuelVehicleCategory) {
    setFuelVehicleCategory(cat);
    if (cat === 'company_truck') {
      setVehicleOrEquipment(COMPANY_TRUCK_OPTIONS[0]);
      setFuelType('diesel');
      setExpectedKml('2.2');
    } else if (cat === 'company_small_car') {
      setVehicleOrEquipment(COMPANY_SMALL_CAR_OPTIONS[0]);
      setFuelType('petrol');
      setExpectedKml('11.5');
    } else if (cat === 'personal_car_benefit') {
      setVehicleOrEquipment('CUSTOM');
      setFuelType('petrol');
      setExpectedKml('10.0');
      if (!employeeId && user?.id) setEmployeeId(user.id);
    } else {
      setVehicleOrEquipment(PLANT_EQUIPMENT_OPTIONS[0]);
      setFuelType('diesel');
      setExpectedKml('');
    }
  }

  function handleDepartmentChange(deptName: string) {
    setDepartment(deptName);
    const matched = lookups?.departments.find((d) => d.name === deptName);
    if (matched) {
      setCostCentre(matched.cost_centre);
      if (!glAccount && matched.default_gl_prefix) {
        setGlAccount(`${matched.default_gl_prefix}-001`);
      }
    }
  }

  function handleAddSpare() {
    if (!selectedSpareId) return;
    const spare = lookups?.spares.find((s) => s.id === selectedSpareId);
    if (!spare) return;
    const qty = Math.max(1, Number(selectedSpareQty || 1));
    setSparesRequired((prev) => [
      ...prev,
      {
        spare_id: spare.id,
        part_code: spare.part_code,
        part_name: spare.part_name,
        quantity: qty,
        unit_cost: spare.unit_cost,
        in_stock_qty: spare.current_stock,
      },
    ]);
    setSelectedSpareId('');
    setSelectedSpareQty('1');
  }

  const [showRoutingOptions, setShowRoutingOptions] = useState<boolean>(false);
  const [showProcAccountingRefs, setShowProcAccountingRefs] = useState<boolean>(false);
  const isCashFuelCategory =
    fuelVehicleCategory === 'company_small_car' || fuelVehicleCategory === 'personal_car_benefit';

  function buildPayload() {
    if (!user?.id) throw new Error('You must be signed in.');
    const selectedSupplier = lookups?.suppliers.find((s) => s.id === supplierId);
    const selectedEmp = lookups?.profiles.find((p) => p.id === employeeId);
    const selectedMachine = lookups?.machines.find((m) => m.id === machineId);

    const numericAmount =
      requestType === 'leave'
        ? 0
        : Number(amount || 0);

    let details: Record<string, any> = {};
    let qtyVal: number | null = null;
    let unitVal: string | null = null;
    let autoTitle = `${REQUEST_TYPE_META[requestType].label} — ${department}`;

    if (requestType === 'leave') {
      qtyVal = Number(leaveDays || 1);
      unitVal = 'days';
      autoTitle = `${leaveType.replace(/_/g, ' ')} Leave — ${selectedEmp?.full_name || profile?.full_name || 'Staff'} (${qtyVal}d)`;
      details = {
        leave_type: leaveType,
        days: Number(leaveDays || 1),
        handover_person_name: lookups?.profiles.find((p) => p.id === handoverPersonId)?.full_name || null,
        reason: description,
      };
    } else if (requestType === 'payment') {
      autoTitle = `Payment — ${selectedSupplier?.name || supplierName || department} (${currency} ${numericAmount.toLocaleString()})`;
      details = {
        purpose: paymentPurpose || description,
        invoice_number: invoiceNumber || null,
        quote_number: quoteNumber || null,
        payment_method: bankOrPaymentMethod,
      };
    } else if (requestType === 'fuel') {
      const resolvedVehicle =
        fuelVehicleCategory === 'personal_car_benefit'
          ? customVehicleReg.trim() || `${selectedEmp?.full_name || 'Staff'} Personal Car`
          : vehicleOrEquipment === 'CUSTOM'
          ? customVehicleReg.trim() || 'Company Vehicle'
          : vehicleOrEquipment;

      const resolvedPeriodLabel =
        fuelPeriodType === 'weekly'
          ? `Week of ${fuelPeriodDate}`
          : fuelPeriodType === 'daily'
          ? `Day/Trip · ${fuelPeriodDate}`
          : benefitPeriod;

      if (fuelVehicleCategory === 'personal_car_benefit') {
        qtyVal = null;
        unitVal = null;
        autoTitle = `Personal Car Fuel Cash (${resolvedPeriodLabel}) — ${selectedEmp?.full_name || 'Staff'} · ${currency} ${numericAmount.toLocaleString()}`;
        details = {
          vehicle_category: fuelVehicleCategory,
          vehicle_category_label: FUEL_VEHICLE_CATEGORIES[fuelVehicleCategory].label,
          disbursement_mode: 'cash',
          cash_amount: numericAmount,
          fuel_period_type: fuelPeriodType,
          fuel_period_date: fuelPeriodType === 'monthly' ? null : fuelPeriodDate,
          vehicle_or_equipment: resolvedVehicle,
          custom_vehicle_reg: customVehicleReg.trim() || null,
          benefit_period: resolvedPeriodLabel,
          driver_or_operator: selectedEmp?.full_name || profile?.full_name || '',
          fuel_type: null,
          quantity_litres: null,
          odometer_reading: null,
          previous_odometer: null,
          expected_kml: null,
          destination: fuelDestination || `Personal Car Fuel Cash (${resolvedPeriodLabel})`,
        };
      } else if (fuelVehicleCategory === 'company_small_car') {
        qtyVal = null;
        unitVal = null;
        autoTitle = `Small Car Fuel Cash (${resolvedPeriodLabel}) — ${resolvedVehicle} · ${currency} ${numericAmount.toLocaleString()}`;
        details = {
          vehicle_category: fuelVehicleCategory,
          vehicle_category_label: FUEL_VEHICLE_CATEGORIES[fuelVehicleCategory].label,
          disbursement_mode: 'cash',
          cash_amount: numericAmount,
          fuel_period_type: fuelPeriodType,
          fuel_period_date: fuelPeriodType === 'monthly' ? null : fuelPeriodDate,
          vehicle_or_equipment: resolvedVehicle,
          custom_vehicle_reg: customVehicleReg.trim() || null,
          benefit_period: resolvedPeriodLabel,
          driver_or_operator: driverOrOperator || profile?.full_name || '',
          fuel_type: null,
          quantity_litres: null,
          odometer_reading: odometerReading ? Number(odometerReading) : null,
          previous_odometer: previousOdometer ? Number(previousOdometer) : null,
          expected_kml: null,
          destination: fuelDestination || `Company Small Car Fuel Cash (${resolvedPeriodLabel})`,
        };
      } else {
        qtyVal = Number(fuelLitres || 0);
        unitVal = 'L';
        autoTitle = `${FUEL_VEHICLE_CATEGORIES[fuelVehicleCategory].shortLabel} Fuel — ${resolvedVehicle} (${qtyVal} L)`;
        details = {
          vehicle_category: fuelVehicleCategory,
          vehicle_category_label: FUEL_VEHICLE_CATEGORIES[fuelVehicleCategory].label,
          disbursement_mode: 'litres',
          vehicle_or_equipment: resolvedVehicle,
          custom_vehicle_reg: customVehicleReg.trim() || null,
          benefit_period: null,
          driver_or_operator: driverOrOperator,
          fuel_type: fuelType,
          quantity_litres: Number(fuelLitres || 0),
          odometer_reading: odometerReading ? Number(odometerReading) : null,
          previous_odometer: previousOdometer ? Number(previousOdometer) : null,
          expected_kml: expectedKml ? Number(expectedKml) : null,
          destination: fuelDestination || '',
        };
      }
    } else if (requestType === 'maintenance') {
      autoTitle = `Maintenance (${workCategory}) — ${selectedMachine?.name || plantArea || department}`;
      details = {
        work_category: workCategory,
        safety_impact: safetyImpact,
        production_impact: productionImpact,
        impact_notes: impactNotes,
        estimated_downtime_hours: Number(estimatedDowntimeHours || 0),
        spares_required: sparesRequired,
      };
    } else if (requestType === 'procurement') {
      qtyVal = Number(procQuantity || 1);
      unitVal = procUnit || 'units';
      autoTitle = procItemSummary.trim() || `Procurement — ${department}`;
      details = {
        item_or_service: procItemSummary || title || autoTitle,
        quantity: Number(procQuantity || 1),
        unit: procUnit || 'units',
        budget_status: budgetStatus,
        goods_received_status: goodsReceivedStatus,
        quotes,
      };
    } else if (requestType === 'expense') {
      autoTitle = `Expense (${expenseCategory.replace(/_/g, ' ')}) — ${currency} ${numericAmount.toLocaleString()}`;
      details = {
        expense_date: expenseDate,
        category: expenseCategory,
        project: expenseProject || plantArea || null,
        reimbursement_status: 'pending',
      };
    }

    return {
      id: requestId,
      request_type: requestType,
      priority,
      title: title.trim() || autoTitle,
      description,
      department,
      cost_centre: costCentre,
      plant_area: plantArea || null,
      gl_account: glAccount || null,
      branch_id: branchId || null,
      requester_id: user.id,
      employee_id:
        requestType === 'leave' ||
        requestType === 'expense' ||
        (requestType === 'fuel' && fuelVehicleCategory === 'personal_car_benefit')
          ? employeeId || user.id
          : null,
      employee_name: selectedEmp?.full_name || profile?.full_name || null,
      handover_person_id: requestType === 'leave' ? handoverPersonId || null : null,
      amount: numericAmount,
      currency,
      quantity: qtyVal,
      unit: unitVal,
      required_by_date: requiredByDate || null,
      start_date: requestType === 'leave' ? startDate : null,
      end_date: requestType === 'leave' ? endDate : null,
      supplier_id: supplierId || null,
      supplier_name: selectedSupplier?.name || supplierName || null,
      machine_id: requestType === 'maintenance' || requestType === 'procurement' ? machineId || null : null,
      linked_work_order_id: linkedWorkOrderParam,
      linked_po_id: linkedPoId || null,
      linked_grn_id: linkedGrnId || null,
      linked_production_order_id: linkedProductionOrderId || null,
      linked_dispatch_order_id: linkedDispatchOrderId || null,
      parent_request_id: parentRequestId,
      sage_supplier_code: selectedSupplier?.sage_code || null,
      sage_supplier_name: selectedSupplier?.name || supplierName || null,
      idempotency_key: requestId ? null : idempotencyKey,
      details,
    };
  }

  async function handleSaveDraft(): Promise<string | null> {
    setSaving(true);
    try {
      const saved = await saveRequestDraft(buildPayload());
      setRequestId(saved.id);
      setRequestNumber(saved.request_number);
      setRequestStatus(saved.status);
      toast.success(`Saved draft ${saved.request_number}`);
      return saved.id;
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save draft.');
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit() {
    if (requestType === 'payment' && Number(amount) <= 0) {
      toast.error('Payment request amount must be greater than zero.');
      return;
    }
    if (requestType === 'expense' && Number(amount) <= 0) {
      toast.error('Expense claim amount must be greater than zero.');
      return;
    }
    if (requestType === 'fuel') {
      if (isCashFuelCategory) {
        if (Number(amount) <= 0) {
          toast.error('Please enter the cash fuel amount requested.');
          return;
        }
      } else if (Number(fuelLitres) <= 0) {
        toast.error('Fuel quantity in litres must be greater than zero.');
        return;
      }
    }
    if (requestType === 'leave' && leaveValidation && !leaveValidation.valid) {
      toast.error(leaveValidation.errors[0] || 'Please fix leave validation errors before submitting.');
      return;
    }

    setSubmitting(true);
    try {
      const saved = await saveRequestDraft(buildPayload());
      setRequestId(saved.id);
      setRequestNumber(saved.request_number);
      await submitOperationalRequest(saved.id);
      toast.success(`Submitted ${saved.request_number} for approval!`);
      navigate(`/requests/${saved.id}`);
    } catch (err: any) {
      const msg = err?.message || 'Unable to submit request.';
      toast.error(msg, { duration: 7000 });
    } finally {
      setSubmitting(false);
    }
  }

  const usdEquivalent = toUsdAmount(Number(amount || 0), currency);
  const needsAttachmentNow =
    Boolean(activeTemplate?.requires_attachment) ||
    (activeTemplate?.attachment_required_above_usd !== null &&
      activeTemplate?.attachment_required_above_usd !== undefined &&
      usdEquivalent >= Number(activeTemplate.attachment_required_above_usd)) ||
    (requestType === 'leave' && leaveType === 'sick' && Number(leaveDays) > 2);

  if (loading) {
    return (
      <RequestsNavShell title="Request Builder" subtitle="Loading PlantControl master data...">
        <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white py-20 text-slate-400">
          <Loader2 className="mr-2 h-6 w-6 animate-spin text-teal-600" /> Loading form lookups...
        </div>
      </RequestsNavShell>
    );
  }

  return (
    <RequestsNavShell
      title={requestNumber ? `Edit Request · ${requestNumber}` : 'New Operational Request'}
      subtitle="Complete the request form, attach supporting evidence, save as draft or submit directly into the PlantControl approval workflow."
      actions={
        <button
          type="button"
          onClick={() => navigate('/requests')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold text-white hover:bg-white/20"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back
        </button>
      }
    >
      {returnReason && (
        <div className="flex items-start gap-3 rounded-xl border border-orange-300 bg-orange-50 p-4 text-sm text-orange-900">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-orange-600" />
          <div>
            <p className="font-bold">Returned for Changes</p>
            <p className="mt-0.5 text-xs">{returnReason}</p>
          </div>
        </div>
      )}

      {/* Request Type Selector (locked once saved) */}
      {!requestId && (
        <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {TYPE_TABS.map(({ type, icon: Icon }) => {
            const meta = REQUEST_TYPE_META[type];
            const active = requestType === type;
            return (
              <button
                key={type}
                type="button"
                onClick={() => setRequestType(type)}
                className={`flex flex-col items-start gap-2 rounded-xl border p-3.5 text-left transition-all ${
                  active
                    ? 'border-[#0c1f2e] bg-[#0c1f2e] text-white shadow-md'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-teal-400'
                }`}
              >
                <div className={`rounded-lg p-2 ${active ? 'bg-[#00d4aa]/20 text-[#00d4aa]' : `${meta.accentBg} ${meta.accentText}`}`}>
                  <Icon className="h-4 w-4" />
                </div>
                <div>
                  <p className="text-xs font-bold">{meta.shortLabel}</p>
                  <p className={`mt-0.5 text-[10px] ${active ? 'text-white/70' : 'text-slate-400'}`}>
                    {active ? 'Selected' : 'Select type'}
                  </p>
                </div>
              </button>
            );
          })}
        </section>
      )}

      <div className="request-form-surface grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Main Form Column */}
        <div className="space-y-5 xl:col-span-8">
          {/* Compact Collapsible Routing Bar (Replaces bloated Request Summary section) */}
          <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span className="rounded-md bg-slate-100 px-2 py-0.5 font-bold text-slate-800">{department}</span>
                {costCentre && <span className="font-mono text-[11px] text-slate-500">{costCentre}</span>}
                <span className="text-slate-300">·</span>
                <span className="capitalize font-medium">{priority} priority</span>
                {title.trim() && (
                  <>
                    <span className="text-slate-300">·</span>
                    <span className="max-w-[240px] truncate font-semibold text-slate-800">{title}</span>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowRoutingOptions((prev) => !prev)}
                className="text-xs font-semibold text-teal-700 hover:text-teal-900"
              >
                {showRoutingOptions ? 'Hide routing options' : 'Optional routing & notes'}
              </button>
            </div>
            {showRoutingOptions && (
              <div className="grid grid-cols-1 gap-3.5 border-t border-slate-100 bg-slate-50/50 p-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Custom Subject / Title (auto-generated if blank)</label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Leave blank to auto-generate from request details"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Department</label>
                  <select
                    value={department}
                    onChange={(e) => handleDepartmentChange(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
                  >
                    {(lookups?.departments || []).map((d) => (
                      <option key={d.id} value={d.name}>
                        {d.name} ({d.cost_centre})
                      </option>
                    ))}
                    {!(lookups?.departments || []).some((d) => d.name === department) && (
                      <option value={department}>{department}</option>
                    )}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Cost Centre</label>
                  <input
                    type="text"
                    value={costCentre}
                    onChange={(e) => setCostCentre(e.target.value)}
                    placeholder="CC-PRD-001"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Plant Area / Project</label>
                  <select
                    value={plantArea}
                    onChange={(e) => setPlantArea(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
                  >
                    <option value="">— Select plant area —</option>
                    {PLANT_AREAS.map((area) => (
                      <option key={area} value={area}>
                        {area}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Branch / Site</label>
                  <select
                    value={branchId}
                    onChange={(e) => setBranchId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
                  >
                    <option value="">— Head Office / Plant —</option>
                    {(lookups?.branches || []).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Priority</label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as RequestPriority)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="critical">Critical / Urgent</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    {requestType === 'payment' ? 'Required Payment Date' : 'Required-by Date'}
                  </label>
                  <input
                    type="date"
                    value={requiredByDate}
                    onChange={(e) => setRequiredByDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    {requestType === 'leave' ? 'Leave Reason & Notes' : 'Additional Notes (Optional)'}
                  </label>
                  <textarea
                    rows={2}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Optional notes for approvers..."
                    className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>
              </div>
            )}
          </section>

          {/* Type-Specific Section — Glossy Executive Form Card */}
          <section className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-900/[0.06] shadow-[0_1px_2px_rgba(15,23,42,0.04),0_12px_32px_-16px_rgba(15,23,42,0.12)]">
            <div className="relative overflow-hidden bg-gradient-to-r from-[#071929] via-[#0c2940] to-[#0a3c47] px-5 py-3.5 text-white">
              <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/30 to-transparent" />
              <div className="relative flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-emerald-400/20 text-[11px] font-extrabold text-emerald-300 ring-1 ring-inset ring-emerald-400/35">
                    1
                  </span>
                  <h2 className="text-sm font-bold tracking-tight text-white">
                    {REQUEST_TYPE_META[requestType].label} Details
                  </h2>
                </div>
                {requestType !== 'leave' && (
                  <span className="rounded-full bg-white/10 px-3 py-1 font-mono text-xs font-bold text-emerald-300 ring-1 ring-inset ring-white/15 backdrop-blur-sm">
                    {currency} {Number(amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                )}
              </div>
            </div>
            <div className="p-5">

            {/* ── LEAVE REQUEST ── */}
            {requestType === 'leave' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Employee *</label>
                    <select
                      value={employeeId}
                      onChange={(e) => setEmployeeId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      {(lookups?.profiles || []).map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.full_name} ({p.role.replace(/_/g, ' ')})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Leave Type *</label>
                    <select
                      value={leaveType}
                      onChange={(e) => setLeaveType(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="annual">Annual Leave</option>
                      <option value="sick">Sick Leave</option>
                      <option value="family_responsibility">Family Responsibility</option>
                      <option value="study">Study Leave</option>
                      <option value="compassionate">Compassionate Leave</option>
                      <option value="maternity_paternity">Maternity / Paternity</option>
                      <option value="unpaid">Unpaid Leave</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Start Date *</label>
                    <input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">End Date *</label>
                    <input
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Number of Days *</label>
                    <input
                      type="number"
                      min="0.5"
                      step="0.5"
                      value={leaveDays}
                      onChange={(e) => setLeaveDays(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Handover Person</label>
                    <select
                      value={handoverPersonId}
                      onChange={(e) => setHandoverPersonId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="">— Select colleague covering duties —</option>
                      {(lookups?.profiles || [])
                        .filter((p) => p.id !== employeeId)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.full_name} ({p.department || p.role})
                          </option>
                        ))}
                    </select>
                  </div>
                </div>

                {/* Live Balance & Overlap Validation Panel */}
                <div
                  className={`rounded-xl border p-4 text-xs ${
                    leaveValidation && !leaveValidation.valid
                      ? 'border-rose-300 bg-rose-50 text-rose-900'
                      : 'border-teal-200 bg-teal-50/70 text-teal-900'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold uppercase tracking-wide">Live Leave Balance & Overlap Check</span>
                    {validatingLeave && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  </div>
                  {leaveValidation ? (
                    <div className="mt-2 space-y-2">
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <div className="rounded-lg bg-white/80 p-2">
                          <p className="text-[10px] text-slate-500">Entitled ({leaveValidation.leave_year})</p>
                          <p className="font-mono text-sm font-bold text-slate-900">{leaveValidation.entitled_days} d</p>
                        </div>
                        <div className="rounded-lg bg-white/80 p-2">
                          <p className="text-[10px] text-slate-500">Taken</p>
                          <p className="font-mono text-sm font-bold text-slate-900">{leaveValidation.taken_days} d</p>
                        </div>
                        <div className="rounded-lg bg-white/80 p-2">
                          <p className="text-[10px] text-slate-500">Pending</p>
                          <p className="font-mono text-sm font-bold text-amber-700">{leaveValidation.pending_days} d</p>
                        </div>
                        <div className="rounded-lg bg-white/80 p-2">
                          <p className="text-[10px] text-slate-500">Available</p>
                          <p className="font-mono text-sm font-bold text-emerald-700">{leaveValidation.available_days} d</p>
                        </div>
                      </div>
                      {leaveValidation.errors.map((err, i) => (
                        <p key={i} className="flex items-center gap-1.5 font-semibold text-rose-700">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {err}
                        </p>
                      ))}
                      {leaveValidation.warnings.map((w, i) => (
                        <p key={i} className="flex items-center gap-1.5 font-semibold text-amber-800">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {w}
                        </p>
                      ))}
                      {leaveValidation.valid && (
                        <p className="flex items-center gap-1.5 font-semibold text-emerald-700">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Balance sufficient and no overlapping leave dates found.
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="mt-1 text-slate-600">Select dates to check live leave entitlement and overlaps.</p>
                  )}
                </div>
              </div>
            )}

            {/* ── PAYMENT REQUEST ── */}
            {requestType === 'payment' && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Sage-Synced Supplier (or enter Payee below)
                  </label>
                  <select
                    value={supplierId}
                    onChange={(e) => {
                      setSupplierId(e.target.value);
                      const sup = lookups?.suppliers.find((s) => s.id === e.target.value);
                      if (sup) setSupplierName(sup.name);
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">— Select existing Hyperfeeds supplier —</option>
                    {(lookups?.suppliers || []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} {s.sage_code ? `[Sage: ${s.sage_code}]` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Payee / Supplier Name *</label>
                  <input
                    type="text"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    placeholder="Supplier or payee legal name"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">GL Account *</label>
                  <input
                    type="text"
                    value={glAccount}
                    onChange={(e) => setGlAccount(e.target.value)}
                    placeholder="e.g. 5200-GRA-010 (Repairs & Maintenance)"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Amount *</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-semibold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Currency *</label>
                  <select
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    {(lookups?.currencies || [{ code: 'USD', name: 'US Dollar', symbol: '$' }]).map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code} — {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Supplier Invoice #</label>
                  <input
                    type="text"
                    value={invoiceNumber}
                    onChange={(e) => setInvoiceNumber(e.target.value)}
                    placeholder="INV-2026-..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Quote / PO Reference</label>
                  <input
                    type="text"
                    value={quoteNumber}
                    onChange={(e) => setQuoteNumber(e.target.value)}
                    placeholder="QT- / PO-"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Payment Method</label>
                  <select
                    value={bankOrPaymentMethod}
                    onChange={(e) => setBankOrPaymentMethod(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="Bank Transfer (EFT)">Bank Transfer (EFT / RTGS)</option>
                    <option value="USD Nostro Transfer">USD Nostro Transfer</option>
                    <option value="EcoCash / Mobile Money">EcoCash / Mobile Money</option>
                    <option value="Petty Cash">Petty Cash Voucher</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Linked Sage PO (Optional)</label>
                  <select
                    value={linkedPoId}
                    onChange={(e) => setLinkedPoId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">— None —</option>
                    {(lookups?.purchaseOrders || []).map((po) => (
                      <option key={po.id} value={po.id}>
                        {po.po_number} — {po.supplier_name || 'Supplier'} (${Number(po.total_value || 0).toLocaleString()})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Payment Purpose</label>
                  <input
                    type="text"
                    value={paymentPurpose}
                    onChange={(e) => setPaymentPurpose(e.target.value)}
                    placeholder="Concise remittance narration for Finance & Sage"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
            )}

            {/* ── FUEL REQUEST ── */}
            {requestType === 'fuel' && (
              <div className="space-y-4">
                {/* 4-Card Vehicle / Fuel Benefit Category Selector */}
                <div>
                  <label className="mb-2 block text-xs font-bold uppercase tracking-wide text-slate-600">
                    Vehicle / Fuel Benefit Category *
                  </label>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {(Object.keys(FUEL_VEHICLE_CATEGORIES) as FuelVehicleCategory[]).map((cat) => {
                      const meta = FUEL_VEHICLE_CATEGORIES[cat];
                      const active = fuelVehicleCategory === cat;
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => handleFuelCategoryChange(cat)}
                          className={`rounded-xl border p-3 text-left transition-all ${
                            active
                              ? 'border-[#0c1f2e] bg-[#0c1f2e] text-white shadow-sm'
                              : 'border-slate-200 bg-slate-50/70 text-slate-700 hover:border-teal-400 hover:bg-white'
                          }`}
                        >
                          <p className="text-xs font-bold">{meta.label}</p>
                          <p className={`mt-0.5 text-[11px] ${active ? 'text-white/75' : 'text-slate-500'}`}>
                            {meta.description}
                          </p>
                          <p className={`mt-1.5 text-[10px] font-semibold ${active ? 'text-[#00d4aa]' : 'text-teal-700'}`}>
                            {meta.routingSummary}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* ── PERSONAL CAR (CASH FUEL — WEEKLY / DAILY-TRIP / MONTHLY) ── */}
                {fuelVehicleCategory === 'personal_car_benefit' && (
                  <div className="space-y-4 rounded-xl border border-teal-200 bg-teal-50/40 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wide text-teal-900">
                        Personal Car Cash Fuel Request
                      </span>
                      <span className="rounded-full bg-teal-100 px-2.5 py-0.5 text-[11px] font-semibold text-teal-800">
                        Cash Disbursement · By Department &amp; Person
                      </span>
                    </div>

                    {/* Period Cadence Selector: Weekly (default) | Daily / Trip | Monthly */}
                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                      <div>
                        <label className="mb-1.5 block text-xs font-semibold text-slate-700">Fuel Period / Cadence *</label>
                        <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-white p-1 ring-1 ring-slate-200">
                          {([
                            { key: 'weekly', label: 'Weekly' },
                            { key: 'daily', label: 'Daily / Trip' },
                            { key: 'monthly', label: 'Monthly' },
                          ] as const).map((opt) => (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => setFuelPeriodType(opt.key)}
                              className={`rounded-lg py-1.5 text-xs font-bold transition-all ${
                                fuelPeriodType === opt.key
                                  ? 'bg-[#0c1f2e] text-white shadow-xs'
                                  : 'text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                          {fuelPeriodType === 'weekly'
                            ? 'Week Starting Date *'
                            : fuelPeriodType === 'daily'
                            ? 'Trip / Fuel Date *'
                            : 'Fuel Month *'}
                        </label>
                        {fuelPeriodType === 'monthly' ? (
                          <input
                            type="month"
                            value={benefitPeriod}
                            onChange={(e) => setBenefitPeriod(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                          />
                        ) : (
                          <input
                            type="date"
                            value={fuelPeriodDate}
                            onChange={(e) => setFuelPeriodDate(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                          />
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Employee / Recipient *</label>
                        <select
                          value={employeeId}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            setEmployeeId(nextId);
                            setCustomVehicleReg('');
                            const picked = lookups?.profiles.find((p) => p.id === nextId);
                            if (picked?.department) handleDepartmentChange(picked.department);
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          {(lookups?.profiles || []).map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.full_name} ({p.department || p.role})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Department *</label>
                        <select
                          value={department}
                          onChange={(e) => handleDepartmentChange(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          {(lookups?.departments || []).map((d) => (
                            <option key={d.id} value={d.name}>
                              {d.name} ({d.cost_centre})
                            </option>
                          ))}
                          {!(lookups?.departments || []).some((d) => d.name === department) && (
                            <option value={department}>{department}</option>
                          )}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Cash Amount Requested ({currency}) *</label>
                        <input
                          type="number"
                          min="1"
                          step="0.01"
                          value={amount}
                          onChange={(e) => setAmount(e.target.value)}
                          placeholder="Enter fuel cash amount"
                          className="w-full rounded-lg border border-teal-300 bg-white px-3 py-2 font-mono text-sm font-bold text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Currency *</label>
                        <select
                          value={currency}
                          onChange={(e) => setCurrency(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold"
                        >
                          {(lookups?.currencies || [{ code: 'USD', name: 'US Dollar', symbol: '$' }]).map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.code} — {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Personal Vehicle Registration (Optional)</label>
                        <input
                          type="text"
                          value={customVehicleReg}
                          onChange={(e) => setCustomVehicleReg(e.target.value)}
                          placeholder="e.g. AFK 4821 — Toyota Hilux"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Purpose / Trip / Delivery Note</label>
                        <input
                          type="text"
                          value={fuelDestination}
                          onChange={(e) => setFuelDestination(e.target.value)}
                          placeholder={
                            fuelPeriodType === 'daily'
                              ? 'e.g. Client delivery / field trip to Chinhoyi'
                              : fuelPeriodType === 'weekly'
                              ? `e.g. Weekly fuel allocation (week of ${fuelPeriodDate})`
                              : `e.g. Monthly fuel allocation (${benefitPeriod})`
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* ── COMPANY SMALL CAR (CASH FUEL — WEEKLY / DAILY-TRIP / MONTHLY) ── */}
                {fuelVehicleCategory === 'company_small_car' && (
                  <div className="space-y-4 rounded-xl border border-sky-200 bg-sky-50/40 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wide text-sky-900">
                        Company Small Car Fuel Cash Request
                      </span>
                      <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-semibold text-sky-800">
                        Cash Disbursement · Pool / Sales / Delivery
                      </span>
                    </div>

                    {/* Period Cadence Selector: Weekly (default) | Daily / Trip | Monthly */}
                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                      <div>
                        <label className="mb-1.5 block text-xs font-semibold text-slate-700">Fuel Period / Cadence *</label>
                        <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-white p-1 ring-1 ring-slate-200">
                          {([
                            { key: 'weekly', label: 'Weekly' },
                            { key: 'daily', label: 'Daily / Trip' },
                            { key: 'monthly', label: 'Monthly' },
                          ] as const).map((opt) => (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => setFuelPeriodType(opt.key)}
                              className={`rounded-lg py-1.5 text-xs font-bold transition-all ${
                                fuelPeriodType === opt.key
                                  ? 'bg-[#0c1f2e] text-white shadow-xs'
                                  : 'text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                          {fuelPeriodType === 'weekly'
                            ? 'Week Starting Date *'
                            : fuelPeriodType === 'daily'
                            ? 'Trip / Delivery Date *'
                            : 'Fuel Month *'}
                        </label>
                        {fuelPeriodType === 'monthly' ? (
                          <input
                            type="month"
                            value={benefitPeriod}
                            onChange={(e) => setBenefitPeriod(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                          />
                        ) : (
                          <input
                            type="date"
                            value={fuelPeriodDate}
                            onChange={(e) => setFuelPeriodDate(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                          />
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Company Small Car *</label>
                        <select
                          value={vehicleOrEquipment}
                          onChange={(e) => setVehicleOrEquipment(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          {COMPANY_SMALL_CAR_OPTIONS.map((v) => (
                            <option key={v} value={v}>
                              {v}
                            </option>
                          ))}
                          <option value="CUSTOM">Other / Enter Registration Manually...</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Department *</label>
                        <select
                          value={department}
                          onChange={(e) => handleDepartmentChange(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          {(lookups?.departments || []).map((d) => (
                            <option key={d.id} value={d.name}>
                              {d.name} ({d.cost_centre})
                            </option>
                          ))}
                          {!(lookups?.departments || []).some((d) => d.name === department) && (
                            <option value={department}>{department}</option>
                          )}
                        </select>
                      </div>
                      {vehicleOrEquipment === 'CUSTOM' && (
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-xs font-semibold text-slate-700">Vehicle Registration &amp; Make/Model *</label>
                          <input
                            type="text"
                            value={customVehicleReg}
                            onChange={(e) => setCustomVehicleReg(e.target.value)}
                            placeholder="e.g. AFK 1234 — Nissan NP200"
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                          />
                        </div>
                      )}
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Driver / Staff Member *</label>
                        <input
                          type="text"
                          value={driverOrOperator}
                          onChange={(e) => setDriverOrOperator(e.target.value)}
                          placeholder="Driver full name"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Trip / Delivery / Purpose *</label>
                        <input
                          type="text"
                          value={fuelDestination}
                          onChange={(e) => setFuelDestination(e.target.value)}
                          placeholder="e.g. Client visits / delivery — Harare & Marondera"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Cash Amount Requested ({currency}) *</label>
                        <input
                          type="number"
                          min="1"
                          step="0.01"
                          value={amount}
                          onChange={(e) => setAmount(e.target.value)}
                          placeholder="Enter fuel cash amount"
                          className="w-full rounded-lg border border-sky-300 bg-white px-3 py-2 font-mono text-sm font-bold text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Currency *</label>
                        <select
                          value={currency}
                          onChange={(e) => setCurrency(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold"
                        >
                          {(lookups?.currencies || [{ code: 'USD', name: 'US Dollar', symbol: '$' }]).map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.code} — {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Current Odometer (km) (Optional)</label>
                        <input
                          type="number"
                          value={odometerReading}
                          onChange={(e) => setOdometerReading(e.target.value)}
                          placeholder="e.g. 84200"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* ── COMPANY TRUCK & PLANT EQUIPMENT (BULK LITRES DISPENSING) ── */}
                {(fuelVehicleCategory === 'company_truck' || fuelVehicleCategory === 'plant_equipment') && (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        {fuelVehicleCategory === 'company_truck' ? 'Company Truck *' : 'Plant Equipment / Generator *'}
                      </label>
                      <select
                        value={vehicleOrEquipment}
                        onChange={(e) => setVehicleOrEquipment(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                      >
                        {(fuelVehicleCategory === 'company_truck'
                          ? COMPANY_TRUCK_OPTIONS
                          : PLANT_EQUIPMENT_OPTIONS
                        ).map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))}
                        {fuelVehicleCategory === 'plant_equipment' &&
                          (lookups?.machines || []).map((m) => (
                            <option key={m.id} value={`${m.code} — ${m.name}`}>
                              Plant Asset: {m.code} — {m.name}
                            </option>
                          ))}
                        <option value="CUSTOM">Other / Enter Registration Manually...</option>
                      </select>
                    </div>

                    {vehicleOrEquipment === 'CUSTOM' && (
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Vehicle / Equipment Registration *</label>
                        <input
                          type="text"
                          value={customVehicleReg}
                          onChange={(e) => setCustomVehicleReg(e.target.value)}
                          placeholder="e.g. AFK 4821 — Superlink Horse"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                    )}

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Driver or Operator *</label>
                      <input
                        type="text"
                        value={driverOrOperator}
                        onChange={(e) => setDriverOrOperator(e.target.value)}
                        placeholder="Driver / operator full name"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Fuel Type *</label>
                      <select
                        value={fuelType}
                        onChange={(e) => setFuelType(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                      >
                        <option value="diesel">Diesel (D50)</option>
                        <option value="petrol">Petrol (Blend / Unleaded)</option>
                        <option value="lp_gas">LP Gas</option>
                        <option value="lubricant">Hydraulic / Engine Oil</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Quantity Requested (Litres) *</label>
                      <input
                        type="number"
                        min="1"
                        step="0.5"
                        value={fuelLitres}
                        onChange={(e) => setFuelLitres(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-semibold"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Estimated Cost ({currency})</label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        {fuelVehicleCategory === 'plant_equipment' ? 'Previous Engine Hours' : 'Previous Odometer (km)'}
                      </label>
                      <input
                        type="number"
                        value={previousOdometer}
                        onChange={(e) => setPreviousOdometer(e.target.value)}
                        placeholder="e.g. 142100"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        {fuelVehicleCategory === 'plant_equipment' ? 'Current Engine Hours *' : 'Current Odometer (km) *'}
                      </label>
                      <input
                        type="number"
                        value={odometerReading}
                        onChange={(e) => setOdometerReading(e.target.value)}
                        placeholder="e.g. 142500"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Destination or Job *</label>
                      <input
                        type="text"
                        value={fuelDestination}
                        onChange={(e) => setFuelDestination(e.target.value)}
                        placeholder="e.g. Bulawayo Depot Delivery"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                    {fuelVehicleCategory === 'company_truck' && (
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Linked Dispatch Order (Optional)</label>
                        <select
                          value={linkedDispatchOrderId}
                          onChange={(e) => setLinkedDispatchOrderId(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          <option value="">— None —</option>
                          {(lookups?.dispatchOrders || []).map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.dispatch_number} ({d.status})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ── MAINTENANCE REQUEST ── */}
            {requestType === 'maintenance' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Asset / Machine *</label>
                    <select
                      value={machineId}
                      onChange={(e) => setMachineId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="">— Select PlantControl machine/asset —</option>
                      {(lookups?.machines || []).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({m.code}) {m.status ? `· ${m.status}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Work Category *</label>
                    <div className="grid grid-cols-2 gap-2">
                      {(['breakdown', 'planned'] as const).map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setWorkCategory(cat)}
                          className={`rounded-lg border px-3 py-2 text-xs font-bold capitalize ${
                            workCategory === cat
                              ? cat === 'breakdown'
                                ? 'border-rose-600 bg-rose-50 text-rose-800'
                                : 'border-teal-600 bg-teal-50 text-teal-800'
                              : 'border-slate-300 bg-white text-slate-600'
                          }`}
                        >
                          {cat === 'breakdown' ? 'Breakdown (Unplanned)' : 'Planned Work'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Estimated Cost ({currency})</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-semibold"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Estimated Downtime (Hours)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      value={estimatedDowntimeHours}
                      onChange={(e) => setEstimatedDowntimeHours(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Supplier / Contractor</label>
                    <select
                      value={supplierId}
                      onChange={(e) => {
                        setSupplierId(e.target.value);
                        const s = lookups?.suppliers.find((x) => x.id === e.target.value);
                        if (s) setSupplierName(s.name);
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="">— Internal Maintenance Team —</option>
                      {(lookups?.suppliers || []).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Affected Production Order (Optional)</label>
                    <select
                      value={linkedProductionOrderId}
                      onChange={(e) => setLinkedProductionOrderId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="">— None —</option>
                      {(lookups?.productionOrders || []).map((po) => (
                        <option key={po.id} value={po.id}>
                          {po.batch_number} ({po.status})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap gap-5 rounded-lg border border-amber-200 bg-amber-50/60 p-3.5 text-xs">
                  <label className="flex cursor-pointer items-center gap-2 font-semibold text-slate-800">
                    <input
                      type="checkbox"
                      checked={safetyImpact}
                      onChange={(e) => setSafetyImpact(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-rose-600"
                    />
                    Safety / HSE Impact
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 font-semibold text-slate-800">
                    <input
                      type="checkbox"
                      checked={productionImpact}
                      onChange={(e) => setProductionImpact(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-amber-600"
                    />
                    Production Line Impact
                  </label>
                  <input
                    type="text"
                    value={impactNotes}
                    onChange={(e) => setImpactNotes(e.target.value)}
                    placeholder="Describe safety hazard or tonnage impact..."
                    className="min-w-[220px] flex-1 rounded-md border border-amber-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>

                {/* Spare Parts Picker linked to public.maintenance_spares */}
                <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                  <p className="text-xs font-bold text-slate-800">Spare Parts Required (Live PlantControl Spares Inventory)</p>
                  <div className="flex flex-wrap gap-2">
                    <select
                      value={selectedSpareId}
                      onChange={(e) => setSelectedSpareId(e.target.value)}
                      className="min-w-[220px] flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="">— Select spare part —</option>
                      {(lookups?.spares || []).map((sp) => (
                        <option key={sp.id} value={sp.id}>
                          {sp.part_code} · {sp.part_name} (In stock: {sp.current_stock})
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min="1"
                      value={selectedSpareQty}
                      onChange={(e) => setSelectedSpareQty(e.target.value)}
                      className="w-20 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={handleAddSpare}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0c1f2e] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#173952]"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add Spare
                    </button>
                  </div>
                  {sparesRequired.length > 0 && (
                    <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                      {sparesRequired.map((sp, idx) => (
                        <div key={idx} className="flex items-center justify-between px-3 py-2 text-xs">
                          <div>
                            <span className="font-mono font-bold text-slate-800">{sp.part_code}</span> · {sp.part_name}
                            <span className="ml-2 text-slate-500">Qty: {sp.quantity}</span>
                            {sp.in_stock_qty !== undefined && (
                              <span
                                className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                  sp.in_stock_qty >= sp.quantity
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : 'bg-rose-50 text-rose-700'
                                }`}
                              >
                                {sp.in_stock_qty >= sp.quantity ? `In Stock (${sp.in_stock_qty})` : `Low Stock (${sp.in_stock_qty})`}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => setSparesRequired((p) => p.filter((_, i) => i !== idx))}
                            className="text-slate-400 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ── PROCUREMENT REQUEST ── */}
            {requestType === 'procurement' && (
              <div className="space-y-5">
                {/* Item Specification & Value Grid */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
                  <div className="sm:col-span-12">
                    <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Item or Service Specification *
                    </label>
                    <input
                      type="text"
                      value={procItemSummary}
                      onChange={(e) => setProcItemSummary(e.target.value)}
                      placeholder="e.g. 50kg Woven Polypropylene Feed Bags — 20,000 units"
                      className="w-full px-3.5 py-2.5 text-sm font-medium text-slate-900"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Quantity *
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={procQuantity}
                      onChange={(e) => setProcQuantity(e.target.value)}
                      className="w-full px-3.5 py-2.5 font-mono text-sm font-bold text-slate-900"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Unit of Measure
                    </label>
                    <input
                      type="text"
                      value={procUnit}
                      onChange={(e) => setProcUnit(e.target.value)}
                      placeholder="units / kg / bags"
                      className="w-full px-3.5 py-2.5 text-sm text-slate-900"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Currency
                    </label>
                    <select
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value)}
                      className="w-full px-3 py-2.5 text-sm font-semibold text-slate-900"
                    >
                      {(lookups?.currencies || [{ code: 'USD', name: 'US Dollar', symbol: '$' }]).map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code} — {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-3">
                    <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-teal-700">
                      Selected Total ({currency}) *
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="w-full px-3.5 py-2.5 font-mono text-sm font-extrabold text-teal-900 !bg-teal-50/60 !border-teal-300"
                    />
                  </div>
                </div>

                {/* Budget Status Segmented Pills */}
                <div>
                  <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Budget Status
                  </label>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      { value: 'within_budget', label: 'Within Budget', activeCls: 'bg-emerald-600 text-white ring-emerald-600 shadow-sm' },
                      { value: 'capex_approved', label: 'CAPEX Approved', activeCls: 'bg-sky-600 text-white ring-sky-600 shadow-sm' },
                      { value: 'over_budget', label: 'Over Budget', activeCls: 'bg-amber-500 text-white ring-amber-500 shadow-sm' },
                      { value: 'unbudgeted', label: 'Emergency', activeCls: 'bg-rose-600 text-white ring-rose-600 shadow-sm' },
                    ].map((opt) => {
                      const active = budgetStatus === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setBudgetStatus(opt.value)}
                          className={`rounded-xl px-3 py-2 text-xs font-bold ring-1 ring-inset transition-all ${
                            active
                              ? opt.activeCls
                              : 'bg-slate-50 text-slate-600 ring-slate-200 hover:bg-white hover:text-slate-900'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Modern Supplier Quote Comparison Matrix with Column Headers */}
                <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-slate-50/60">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-white px-4 py-3">
                    <div>
                      <p className="text-xs font-bold text-slate-900">Supplier Quote Comparison</p>
                      <p className="text-[11px] text-slate-500">Compare supplier bids — selecting Preferred updates the request total automatically</p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setQuotes((q) => [
                          ...q,
                          { supplier_name: '', unit_price: 0, total_price: 0, lead_time_days: 7, notes: '', selected: false },
                        ])
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-slate-950 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-all hover:bg-slate-800"
                    >
                      <Plus className="h-3.5 w-3.5 text-emerald-400" /> Add Quote
                    </button>
                  </div>

                  {/* Column Labels */}
                  <div className="hidden grid-cols-12 gap-2.5 border-b border-slate-200/70 bg-slate-100/70 px-4 py-2 text-[10.5px] font-bold uppercase tracking-wider text-slate-500 sm:grid">
                    <span className="col-span-4">Supplier Name</span>
                    <span className="col-span-2">Unit Price ({currency})</span>
                    <span className="col-span-2">Total ({currency})</span>
                    <span className="col-span-2">Lead Time (Days)</span>
                    <span className="col-span-2 text-right">Choice</span>
                  </div>

                  <div className="divide-y divide-slate-200/70 p-2.5 space-y-2">
                    {(() => {
                      const pricedTotals = quotes.map((x) => Number(x.total_price || 0)).filter((v) => v > 0);
                      const lowestTotal = pricedTotals.length > 1 ? Math.min(...pricedTotals) : null;
                      return quotes.map((q, idx) => {
                        const isLowest = lowestTotal !== null && Number(q.total_price || 0) === lowestTotal;
                        return (
                          <div
                            key={idx}
                            className={`grid grid-cols-1 items-center gap-2.5 rounded-xl p-2.5 transition-all sm:grid-cols-12 ${
                              q.selected
                                ? 'bg-white ring-2 ring-teal-500/40 shadow-xs'
                                : 'bg-white ring-1 ring-slate-200/80'
                            }`}
                          >
                            <div className="sm:col-span-4">
                              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-400 sm:hidden">Supplier</label>
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  placeholder="Supplier name..."
                                  value={q.supplier_name}
                                  onChange={(e) =>
                                    setQuotes((prev) =>
                                      prev.map((item, i) => (i === idx ? { ...item, supplier_name: e.target.value } : item))
                                    )
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs font-medium"
                                />
                                {isLowest && (
                                  <span className="shrink-0 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-emerald-200">
                                    Lowest
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="sm:col-span-2">
                              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-400 sm:hidden">Unit Price</label>
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                placeholder="0.00"
                                value={q.unit_price || ''}
                                onChange={(e) => {
                                  const up = Number(e.target.value || 0);
                                  const tot = up * Math.max(1, Number(procQuantity || 1));
                                  setQuotes((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, unit_price: up, total_price: tot } : item))
                                  );
                                  if (q.selected) setAmount(String(tot));
                                }}
                                className="w-full px-2.5 py-1.5 font-mono text-xs font-semibold"
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-400 sm:hidden">Total</label>
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                placeholder="0.00"
                                value={q.total_price || ''}
                                onChange={(e) => {
                                  const tot = Number(e.target.value || 0);
                                  setQuotes((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, total_price: tot } : item))
                                  );
                                  if (q.selected) setAmount(String(tot));
                                }}
                                className="w-full px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900"
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-400 sm:hidden">Lead Time (Days)</label>
                              <div className="relative">
                                <input
                                  type="number"
                                  min="0"
                                  placeholder="7"
                                  value={q.lead_time_days || ''}
                                  onChange={(e) =>
                                    setQuotes((prev) =>
                                      prev.map((item, i) =>
                                        i === idx ? { ...item, lead_time_days: Number(e.target.value || 0) } : item
                                      )
                                    )
                                  }
                                  className="w-full px-2.5 py-1.5 pr-11 font-mono text-xs"
                                />
                                <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-semibold text-slate-400">
                                  days
                                </span>
                              </div>
                            </div>
                            <div className="flex items-center justify-end gap-1.5 sm:col-span-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setQuotes((prev) => prev.map((item, i) => ({ ...item, selected: i === idx })));
                                  if (q.supplier_name) setSupplierName(q.supplier_name);
                                  if (q.total_price > 0) setAmount(String(q.total_price));
                                }}
                                className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition-all ${
                                  q.selected
                                    ? 'bg-teal-600 text-white shadow-xs'
                                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                                }`}
                              >
                                {q.selected ? '✓ Preferred' : 'Select'}
                              </button>
                              {quotes.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => setQuotes((prev) => prev.filter((_, i) => i !== idx))}
                                  className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                  title="Remove quote"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>

                {/* Collapsible Sage PO / GL / GRN Accounting References */}
                <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-slate-50/50">
                  <button
                    type="button"
                    onClick={() => setShowProcAccountingRefs((p) => !p)}
                    className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-semibold text-slate-600 hover:bg-slate-100/60"
                  >
                    <span>Optional Finance &amp; Sage References (GL Account, PO Link, GRN Status)</span>
                    <span className="text-teal-700 font-bold">{showProcAccountingRefs ? 'Hide' : 'Expand'}</span>
                  </button>
                  {showProcAccountingRefs && (
                    <div className="grid grid-cols-1 gap-3.5 border-t border-slate-200/70 bg-white p-4 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500">GL Account</label>
                        <input
                          type="text"
                          value={glAccount}
                          onChange={(e) => setGlAccount(e.target.value)}
                          placeholder="e.g. 5500-PRC-100"
                          className="w-full px-3 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500">Linked Sage PO</label>
                        <select
                          value={linkedPoId}
                          onChange={(e) => setLinkedPoId(e.target.value)}
                          className="w-full px-3 py-2 text-xs"
                        >
                          <option value="">— Pending PO Creation —</option>
                          {(lookups?.purchaseOrders || []).map((po) => (
                            <option key={po.id} value={po.id}>
                              {po.po_number} · {po.supplier_name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500">Goods Received</label>
                        <select
                          value={goodsReceivedStatus}
                          onChange={(e) => setGoodsReceivedStatus(e.target.value)}
                          className="w-full px-3 py-2 text-xs"
                        >
                          <option value="not_received">Not Yet Received</option>
                          <option value="partially_received">Partially Received</option>
                          <option value="received">Fully Received (GRN Logged)</option>
                        </select>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ── GENERAL EXPENSE CLAIM ── */}
            {requestType === 'expense' && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Employee *</label>
                  <select
                    value={employeeId}
                    onChange={(e) => setEmployeeId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    {(lookups?.profiles || []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Expense Date *</label>
                  <input
                    type="date"
                    value={expenseDate}
                    onChange={(e) => setExpenseDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Expense Category *</label>
                  <select
                    value={expenseCategory}
                    onChange={(e) => setExpenseCategory(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="travel">Travel & Transport</option>
                    <option value="accommodation">Accommodation</option>
                    <option value="meals">Business Meals & Subsistence</option>
                    <option value="fuel_reimbursement">Emergency Fuel Reimbursement</option>
                    <option value="office_supplies">Office & Plant Stationery</option>
                    <option value="repairs_petty">Petty Spares / Sundry Repairs</option>
                    <option value="communication">Airtime / Data / Comms</option>
                    <option value="other">Other Approved Expense</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Project / Plant Area</label>
                  <input
                    type="text"
                    value={expenseProject}
                    onChange={(e) => setExpenseProject(e.target.value)}
                    placeholder="e.g. Bulawayo Depot Audit"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Amount *</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-semibold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Currency *</label>
                  <select
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    {(lookups?.currencies || [{ code: 'USD', name: 'US Dollar', symbol: '$' }]).map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code} — {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
            </div>
          </section>

          {/* Supporting Attachments Section */}
          <section className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-900/[0.06] shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.08)]">
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-5 py-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-slate-900 text-[11px] font-extrabold text-emerald-400">
                  2
                </span>
                <h2 className="text-sm font-bold text-slate-900">Supporting Documents &amp; Evidence</h2>
              </div>
              <span className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-bold ${needsAttachmentNow ? 'bg-amber-100 text-amber-800' : 'bg-slate-200/70 text-slate-600'}`}>
                {needsAttachmentNow ? 'Required' : 'Optional'}
              </span>
            </div>
            <div className="p-5">
            {!requestId ? (
              <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50/60 p-4 text-xs text-amber-900">
                <p className="font-bold">
                  {needsAttachmentNow
                    ? 'Supporting document required before submission'
                    : 'Optional supporting documents'}
                </p>
                <p className="mt-1 text-amber-800/90">
                  Save this request as a draft first to unlock encrypted private file uploads ({activeTemplate?.required_document_labels?.join(', ') || 'PDF, JPG, PNG, Excel'}).
                </p>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSaveDraft}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-slate-950 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  Save Draft &amp; Enable Uploads
                </button>
              </div>
            ) : (
              <RequestAttachmentsPanel
                requestId={requestId}
                attachments={attachments}
                canUpload
                canDelete={requestStatus === 'draft' || requestStatus === 'returned_for_changes'}
                defaultCategory={
                  requestType === 'payment'
                    ? 'invoice'
                    : requestType === 'expense'
                    ? 'receipt'
                    : requestType === 'leave'
                    ? 'medical_note'
                    : requestType === 'maintenance'
                    ? 'photo'
                    : requestType === 'procurement'
                    ? 'quote'
                    : 'supporting_doc'
                }
                requiredLabels={activeTemplate?.required_document_labels || []}
                onChanged={() => refreshAttachments(requestId)}
              />
            )}
            </div>
          </section>
        </div>

        {/* Glossy Sticky Executive Governance Sidebar */}
        <aside className="space-y-4 xl:col-span-4">
          <div className="sticky top-20 relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#061423] via-[#0b2339] to-[#083b46] p-5 text-white ring-1 ring-inset ring-white/15 shadow-[0_20px_50px_-20px_rgba(6,20,35,0.65)] space-y-4">
            <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-white/[0.12] via-white/[0.03] to-transparent" />
            <div className="pointer-events-none absolute -right-12 -top-12 h-36 w-36 rounded-full bg-emerald-400/15 blur-2xl" />

            <div className="relative">
              <span className="inline-flex items-center rounded-full bg-emerald-400/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300 ring-1 ring-inset ring-emerald-400/30">
                Workflow Governance
              </span>
              <h3 className="mt-2 text-lg font-extrabold tracking-tight text-white">
                {REQUEST_TYPE_META[requestType].label}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-300/85">{activeTemplate?.description}</p>
            </div>

            <div className="relative space-y-2.5 rounded-xl bg-white/[0.07] p-4 text-xs ring-1 ring-inset ring-white/[0.12] backdrop-blur-md">
              <div className="flex justify-between gap-2">
                <span className="text-slate-300/80">Department</span>
                <span className="font-semibold text-white">{department}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-300/80">Cost Centre</span>
                <span className="font-mono font-semibold text-slate-100">{costCentre || '—'}</span>
              </div>
              {requestType !== 'leave' && (
                <div className="flex justify-between gap-2 border-t border-white/10 pt-2">
                  <span className="text-slate-300/80">Estimated Value</span>
                  <span className="font-mono text-sm font-extrabold text-emerald-300">
                    {currency} {Number(amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </span>
                </div>
              )}
              {currency !== 'USD' && Number(amount || 0) > 0 && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-300/80">USD Authority Basis</span>
                  <span className="font-mono font-semibold text-slate-200">USD {usdEquivalent.toLocaleString()}</span>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-slate-300/80">Target SLA</span>
                <span className="font-semibold text-white">{activeTemplate?.default_sla_hours || 48} hours</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-300/80">Supporting Docs</span>
                <span className={`font-bold ${needsAttachmentNow && attachments.length === 0 ? 'text-amber-300' : 'text-emerald-300'}`}>
                  {attachments.length} attached {needsAttachmentNow && attachments.length === 0 ? '(Required)' : ''}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-300/80">Sage Posting</span>
                <span className="font-semibold text-slate-200 text-right">
                  {activeTemplate?.sage_connected ? 'Manual Review Gate' : 'Not Applicable'}
                </span>
              </div>
            </div>

            {needsAttachmentNow && attachments.length === 0 && (
              <div className="relative rounded-xl bg-amber-400/15 p-3 text-xs text-amber-200 ring-1 ring-inset ring-amber-400/30">
                <strong>Document gate active:</strong> Save draft and upload at least one supporting document before submitting.
              </div>
            )}

            <div className="relative space-y-2.5 pt-1">
              <button
                type="button"
                disabled={submitting || saving || (needsAttachmentNow && attachments.length === 0)}
                onClick={handleSubmit}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-300 px-4 py-2.5 text-sm font-bold text-slate-950 shadow-[0_8px_24px_-6px_rgba(52,211,153,0.6)] transition-all hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {requestStatus === 'returned_for_changes' ? 'Resubmit for Approval' : 'Submit for Approval'}
              </button>

              <button
                type="button"
                disabled={saving || submitting}
                onClick={handleSaveDraft}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-white/10 px-4 py-2.5 text-sm font-semibold text-white ring-1 ring-inset ring-white/15 backdrop-blur-sm transition-all hover:bg-white/20 disabled:opacity-50"
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Save as Draft
              </button>
            </div>

            <p className="relative text-[11px] leading-relaxed text-slate-300/70">
              Duplicate submission protection, role-based routing, self-approval prevention and immutable audit logging are enforced server-side.
            </p>
          </div>
        </aside>
      </div>
    </RequestsNavShell>
  );
}
