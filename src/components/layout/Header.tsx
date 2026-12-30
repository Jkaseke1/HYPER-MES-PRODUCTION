import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Loader2, Search, Menu, Sparkles, RefreshCw, AlertTriangle, CheckCircle2, Radio, Info, Clock, ArrowRightLeft, PackageCheck, ChevronRight, CheckCheck, Inbox } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { canAccessPath, canAccessRequestsHub } from '../../lib/roleAccess';
import { supabase } from '../../lib/supabase';
import { fetchRequestNotifications, markAllNotificationsRead, markNotificationRead } from '../../lib/requestsService';
import type { RequestNotification } from '../../types/requests';
import NetworkStatusBadge from '../ui/NetworkStatusBadge';
import { UPDATE_CHANNEL_NAME, UPDATE_EVENT_NAME, SystemUpdatePayload, fetchRecentSystemUpdates, fetchPendingUpdates, SystemUpdateLogRecord } from '../../lib/updateManager';
import { APP_VERSION } from '../../config/version';
import { toast } from 'react-hot-toast';
import { useNavigate } from 'react-router-dom';

interface NotificationItem {
  id: string;
  section: string;
  observation: string;
  severity: 'info' | 'warning' | 'critical';
  created_at: string;
}

interface SageQueueItem {
  id: string;
  event_type: string;
  reference_id: string | null;
  status: 'pending' | 'processing' | 'failed' | 'success';
  message: string | null;
  updated_at: string;
  last_failure_message?: string | null;
  retried_at?: string | null;
  resolved_at?: string | null;
}

interface IncomingProductionTransfer {
  id: string;
  transfer_number: string;
  quantity: number;
  unit: string;
  created_at: string;
  raw_materials?: { name?: string | null; code?: string | null } | null;
}

const sageEventLabels: Record<string, string> = {
  grn_confirmed: 'Goods receipt / GRV',
  material_transfer_to_production: 'Material transfer to Production',
  materials_issued: 'Material issue to Production',
  production_completed: 'Production completion',
  finished_goods_transfer_to_dispatch: 'Finished-goods transfer to Dispatch',
  dispatch_delivered: 'Dispatch delivery',
};

interface HeaderProps {
  title: string;
  onMobileMenuToggle?: () => void;
}

export default function Header({ title, onMobileMenuToggle }: HeaderProps) {
  const { profile, user } = useAuth();
  const navigate = useNavigate();
  const normalizedRole = String(profile?.role || '').trim().toLowerCase();
  const normalizedEmail = String(user?.email || profile?.email || '').trim().toLowerCase();
  const isSalesOrMerchandiserOnly =
    normalizedRole === 'merchandiser' ||
    normalizedRole === 'sales_rep' ||
    normalizedRole === 'sales_manager' ||
    normalizedEmail === 'crm@hyperfeeds.co.zw';
  const canAccessRequests = canAccessRequestsHub(profile);
  const canViewPlantSageNotifications =
    !isSalesOrMerchandiserOnly &&
    [
      'admin',
      'administrator',
      'md',
      'managing_director',
      'finance',
      'accountant',
      'production_manager',
      'production_officer',
      'supervisor',
      'warehouse_manager',
      'warehouse_clerk',
      'raw_material_manager',
      'rm_manager',
      'logistics',
      'production_receiver',
    ].includes(normalizedRole);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [loadingNotifications, setLoadingNotifications] = useState(true);
  const [sageQueue, setSageQueue] = useState<SageQueueItem[]>([]);
  const [loadingSageQueue, setLoadingSageQueue] = useState(true);
  const [incomingProductionTransfers, setIncomingProductionTransfers] = useState<IncomingProductionTransfer[]>([]);
  const [requestNotifications, setRequestNotifications] = useState<RequestNotification[]>([]);
  const [open, setOpen] = useState(false);
  const [quickSearch, setQuickSearch] = useState('');
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const quickSearchRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const updateRef = useRef<HTMLDivElement>(null);
  const incomingTransfersLoadedRef = useRef(false);
  const knownIncomingTransferIdsRef = useRef<Set<string>>(new Set());
  const transferGroupByReferenceRef = useRef<Map<string, { batchKey: string | null; label: string | null }>>(new Map());

  // System Update state
  const [softUpdate, setSoftUpdate] = useState<SystemUpdatePayload | null>(null);
  const [pendingUpdates, setPendingUpdates] = useState<SystemUpdateLogRecord[]>([]);
  const [forceUpdateModal, setForceUpdateModal] = useState<SystemUpdatePayload | null>(null);
  const [countdown, setCountdown] = useState<number>(5);
  const [updateMenuOpen, setUpdateMenuOpen] = useState(false);

  async function handleApplyAllUpdates() {
    try {
      toast.success('Installing latest MES update & refreshing application...');
    } catch (e) {}

    try {
      pendingUpdates.forEach((up) => {
        const cleanVer = (up.version || '').trim().toLowerCase().replace('v', '');
        localStorage.setItem(`hyper_mes_applied_${cleanVer}`, 'true');
        if (up.id) {
          localStorage.setItem(`hyper_mes_applied_${up.id}`, 'true');
          localStorage.setItem('hyper_mes_installed_sha', up.id);
        }
        if (up.version && up.version.includes('-')) {
          const shaPart = up.version.split('-').pop();
          if (shaPart) {
            localStorage.setItem(`hyper_mes_applied_${shaPart}`, 'true');
          }
        }
      });
      if (softUpdate) {
        const cleanVer = (softUpdate.version || '').trim().toLowerCase().replace('v', '');
        localStorage.setItem(`hyper_mes_applied_${cleanVer}`, 'true');
        if (softUpdate.version && softUpdate.version.includes('-')) {
          const shaPart = softUpdate.version.split('-').pop();
          if (shaPart) {
            localStorage.setItem(`hyper_mes_applied_${shaPart}`, 'true');
          }
        }
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    } catch (e) {
      console.warn('Error clearing caches on update apply:', e);
    } finally {
      const cleanUrl = window.location.origin + window.location.pathname;
      window.location.href = `${cleanUrl}?v=${Date.now()}${window.location.hash}`;
    }
  }

  // Background Sage sync toast popups for manufacturing/GRN/transfer processes are intentionally
  // suppressed so they never interrupt users (especially Sales/Quotations); plant/finance roles
  // can view Sage queue status anytime via the Notifications bell or /sync-log.

  useEffect(() => {
    async function checkForUpdates() {
      try {
        const pending = await fetchPendingUpdates();
        setPendingUpdates(pending);
        if (pending && pending.length > 0) {
          const latest = pending[0];
          setSoftUpdate({
            type: 'soft_update',
            version: latest.version,
            message: latest.message,
            timestamp: latest.timestamp,
            admin_email: latest.admin_email,
          });
        } else {
          setSoftUpdate(null);
        }
      } catch (e) {
        console.warn('Error checking initial updates in Header:', e);
      }
    }

    checkForUpdates();

    const channel = supabase
      .channel(UPDATE_CHANNEL_NAME)
      .on('broadcast', { event: UPDATE_EVENT_NAME }, (response) => {
        const payload: SystemUpdatePayload = response.payload;
        if (payload.type === 'soft_update') {
          checkForUpdates();
        } else if (payload.type === 'force_update') {
          setForceUpdateModal(payload);
          setCountdown(5);
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  useEffect(() => {
    const receivingRoles = ['admin', 'production_manager', 'supervisor', 'operator', 'logistics', 'finance', 'accountant', 'production_receiver'];
    if (!receivingRoles.includes(profile?.role || '')) {
      setIncomingProductionTransfers([]);
      return;
    }

    let isMounted = true;
    async function loadIncomingTransfers() {
      const { data, error } = await supabase
        .from('material_transfers')
        .select('id, transfer_number, quantity, unit, created_at, raw_materials(name, code)')
        .eq('status', 'in_buffer')
        .order('created_at', { ascending: false });

      if (error) {
        console.warn('Unable to load incoming Production transfers:', error.message);
        return;
      }
      if (!isMounted) return;

      const nextTransfers = (data || []) as IncomingProductionTransfer[];
      const nextIds = new Set(nextTransfers.map((transfer) => transfer.id));
      const newTransfers = nextTransfers.filter((transfer) => !knownIncomingTransferIdsRef.current.has(transfer.id));
      const isInitialLoad = !incomingTransfersLoadedRef.current;
      knownIncomingTransferIdsRef.current = nextIds;
      incomingTransfersLoadedRef.current = true;
      setIncomingProductionTransfers(nextTransfers);

      if (!isInitialLoad && newTransfers.length > 0) {
        const transfer = newTransfers[0];
        toast.custom((notification) => (
          <div className="w-[390px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-2xl">
            <div className="h-1 bg-teal-500" />
            <div className="p-4">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-teal-50 text-teal-700 ring-1 ring-inset ring-teal-200">
                  <PackageCheck className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-3">
                    <p className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-teal-700">
                      <span className="h-1.5 w-1.5 rounded-full bg-teal-500" /> Incoming to Production
                    </p>
                    <button type="button" onClick={() => toast.dismiss(notification.id)} className="text-xs font-medium text-slate-400 hover:text-slate-700">Dismiss</button>
                  </div>
                  <p className="mt-1 truncate text-sm font-bold text-slate-900">{transfer.raw_materials?.name || 'Raw material ready'}</p>
                  <p className="mt-0.5 font-mono text-xs text-slate-500">{transfer.transfer_number}{transfer.raw_materials?.code ? ` · ${transfer.raw_materials.code}` : ''}</p>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">From</p>
                  <p className="mt-0.5 text-xs font-semibold text-slate-700">Raw Materials</p>
                </div>
                <ArrowRightLeft className="h-4 w-4 text-teal-600" />
                <div className="text-right">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Ready to receive</p>
                  <p className="mt-0.5 font-mono text-sm font-bold text-slate-900">{Number(transfer.quantity).toLocaleString()} {transfer.unit}</p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  toast.dismiss(notification.id);
                  navigate('/incoming-materials');
                }}
                className="mt-3 flex w-full items-center justify-between rounded-md bg-slate-900 px-3 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800"
              >
                Open receiving <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        ), { duration: 9000 });
      }
    }

    loadIncomingTransfers();
    const channel = supabase
      .channel('header-production-incoming-transfers')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'material_transfers' }, loadIncomingTransfers)
      .subscribe();

    return () => {
      isMounted = false;
      incomingTransfersLoadedRef.current = false;
      knownIncomingTransferIdsRef.current = new Set();
      supabase.removeChannel(channel);
    };
  }, [navigate, profile?.role]);

  useEffect(() => {
    if (!canViewPlantSageNotifications) {
      setSageQueue([]);
      setLoadingSageQueue(false);
      return;
    }
    let isMounted = true;
    let sageQueueRefreshTimer: number | null = null;

    async function loadSageQueue() {
      const { data, error } = await supabase
        .from('sync_log')
        .select('id, event_type, reference_id, status, message, updated_at, last_failure_message, retried_at, resolved_at')
        .in('status', ['pending', 'processing', 'failed', 'success'])
        .order('updated_at', { ascending: false })
        .limit(60);

      if (error) {
        console.warn('Unable to load Sage posting queue:', error.message);
        return;
      }
      if (!isMounted) return;
      const recentSuccessCutoff = Date.now() - 24 * 60 * 60 * 1000;
      const visibleQueue = (data || [])
        .filter((item: SageQueueItem) =>
          item.status !== 'success' ||
          new Date(item.updated_at).getTime() >= recentSuccessCutoff
        )
        .slice(0, 12) as SageQueueItem[];

      setSageQueue(visibleQueue);
      setLoadingSageQueue(false);
    }

    loadSageQueue();
    const scheduleQueueRefresh = () => {
      if (sageQueueRefreshTimer !== null) window.clearTimeout(sageQueueRefreshTimer);
      sageQueueRefreshTimer = window.setTimeout(() => {
        sageQueueRefreshTimer = null;
        void loadSageQueue();
      }, 350);
    };
    const channel = supabase
      .channel('header-sage-posting-queue')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sync_log' }, () => {
        scheduleQueueRefresh();
      })
      .subscribe();

    return () => {
      isMounted = false;
      if (sageQueueRefreshTimer !== null) window.clearTimeout(sageQueueRefreshTimer);
      transferGroupByReferenceRef.current = new Map();
      supabase.removeChannel(channel);
    };
  }, [canViewPlantSageNotifications]);

  useEffect(() => {
    if (!forceUpdateModal) return;
    if (countdown <= 0) {
      handleApplyAllUpdates();
      return;
    }
    const timer = setInterval(() => {
      setCountdown((prev) => prev - 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [forceUpdateModal, countdown]);

  const roleLabels: Record<string, string> = {
    admin: 'Administrator',
    md: 'Managing Director',
    production_manager: 'Production Manager',
    supervisor: 'Supervisor',
    warehouse_manager: 'Warehouse Manager',
    warehouse_clerk: 'Warehouse Clerk',
    raw_material_manager: 'Raw Material Manager',
    weighbridge: 'Weighbridge Operator',
    logistics: 'Logistics Officer',
    sales_manager: 'Sales Manager',
    operator: 'Operator',
    finance: 'Finance / Accountant',
    finance_viewer: 'Finance Viewer (Read Only)',
    accountant: 'Accountant',
    hr: 'Human Resources',
    maintenance: 'Maintenance Manager',
    department_manager: 'Department Manager',
  };

  useEffect(() => {
    if (!user?.id || !canAccessRequests) {
      setRequestNotifications([]);
      return;
    }
    let mounted = true;
    const loadReqNotifs = async () => {
      try {
        const list = await fetchRequestNotifications(15);
        if (mounted) setRequestNotifications(list);
      } catch {
        // Ignore gracefully if offline
      }
    };
    loadReqNotifs();
    const channel = supabase
      .channel(`header-req-notifs-${user.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'request_notifications', filter: `recipient_id=eq.${user.id}` },
        () => {
          void loadReqNotifs();
        }
      )
      .subscribe();
    return () => {
      mounted = false;
      supabase.removeChannel(channel);
    };
  }, [user?.id, canAccessRequests]);

  const unreadRequestCount = requestNotifications.filter((n) => !n.is_read).length;

  async function handleOpenRequestNotification(item: RequestNotification) {
    if (!item.is_read) {
      setRequestNotifications((prev) => prev.map((n) => (n.id === item.id ? { ...n, is_read: true } : n)));
      void markNotificationRead(item.id);
    }
    setOpen(false);
    navigate(item.request_id ? `/requests/${item.request_id}` : '/requests');
  }

  async function handleMarkAllRequestNotifsRead() {
    if (!user?.id) return;
    setRequestNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    await markAllNotificationsRead(user.id);
  }

  useEffect(() => {
    if (!canViewPlantSageNotifications) {
      setNotifications([]);
      setLoadingNotifications(false);
      return;
    }
    let isMounted = true;
    async function loadNotifications() {
      setLoadingNotifications(true);
      const { data } = await supabase
        .from('recon_observations')
        .select('id, section, observation, severity, created_at')
        .order('created_at', { ascending: false })
        .limit(8);
      if (!isMounted) return;
      setNotifications(data ?? []);
      setLoadingNotifications(false);
    }
    loadNotifications();
    return () => {
      isMounted = false;
    };
  }, [canViewPlantSageNotifications]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (open && dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
      if (updateMenuOpen && updateRef.current && !updateRef.current.contains(event.target as Node)) {
        setUpdateMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open, updateMenuOpen]);

  function formatDate(value: string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-GB', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  }

  const severityStyles: Record<string, string> = {
    critical: 'text-red-600 bg-red-50',
    warning: 'text-amber-600 bg-amber-50',
    info: 'text-slate-600 bg-slate-50',
  };

  const quickJumpTargets = [
    { label: 'Dashboard', to: '/', group: 'Overview' },
    { label: 'Requests & Approvals Hub', to: '/requests', group: 'Requests' },
    { label: 'New Operational Request', to: '/requests/new', group: 'Requests' },
    { label: 'My Requests', to: '/requests/my-requests', group: 'Requests' },
    { label: 'My Approvals Queue', to: '/requests/approvals', group: 'Requests' },
    { label: 'Department Queues', to: '/requests/departments', group: 'Requests' },
    { label: 'Requests Reports & Audit', to: '/requests/reports', group: 'Requests' },
    { label: 'Weigh Bridge', to: '/weigh-bridge', group: 'Inventory' },
    { label: 'Goods Received (GRN)', to: '/goods-received', group: 'Inventory' },
    { label: 'RM Warehouse', to: '/warehouse', group: 'Inventory' },
    { label: 'Stock Take', to: '/stock-take', group: 'Inventory' },
    { label: 'Material Transfer', to: '/material-transfer', group: 'Inventory' },
    { label: 'Formulations (BOM)', to: '/formulations', group: 'Production' },
    { label: 'Production Orders', to: '/production-orders', group: 'Production' },
    { label: 'Production Warehouse (PD)', to: '/production-warehouse', group: 'Production' },
    { label: 'Incoming Materials', to: '/incoming-materials', group: 'Production' },
    { label: 'Macropack Manufacturing', to: '/macropack', group: 'Production' },
    { label: 'Finished Goods Warehouse', to: '/finished-goods', group: 'Production' },
    { label: 'Dispatch Orders', to: '/dispatch', group: 'Dispatch' },
    { label: 'Quotations', to: '/quotations', group: 'Sales & CRM' },
    { label: 'CRM & Sales', to: '/crm', group: 'Sales & CRM' },
    { label: 'Production Report', to: '/production-report', group: 'Reports' },
    { label: 'Maintenance Work Orders', to: '/maintenance-work-orders', group: 'Maintenance' },
    { label: 'User Management', to: '/admin/users', group: 'Admin' },
  ].filter((t) => canAccessPath(profile?.role, t.to, profile));

  const filteredQuickJump = quickSearch.trim()
    ? quickJumpTargets
        .filter((t) => `${t.label} ${t.group}`.toLowerCase().includes(quickSearch.trim().toLowerCase()))
        .slice(0, 8)
    : quickJumpTargets.slice(0, 6);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (quickSearchRef.current && !quickSearchRef.current.contains(e.target as Node)) {
        setQuickSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  return (
    <header
      className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-slate-200/75 bg-white/85 backdrop-blur-xl px-4 sm:px-7"
    >
      {/* Mobile menu button & breadcrumb title */}
      <div className="flex min-w-0 flex-1 items-center gap-3 mr-3">
        <button
          onClick={onMobileMenuToggle}
          className="lg:hidden shrink-0 p-2 rounded-lg hover:bg-slate-100 transition-colors"
          aria-label="Toggle menu"
        >
          <Menu className="w-5 h-5 text-slate-600" />
        </button>
        {title === 'Dashboard' ? (
          <div className="flex items-center gap-2.5 min-w-0 flex-1 max-w-xl">
            <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0 shadow-[0_0_8px_rgba(16,185,129,0.75)]" />
            <div
              className="relative flex-1 min-w-0 overflow-hidden py-0.5 [mask-image:linear-gradient(to_right,transparent,black_6%,black_94%,transparent)]"
              title="HYPERFEEDS PLANT CONTROL SYSTEM"
            >
              <span className="animate-header-marquee text-[13.5px] sm:text-[14px] font-extrabold uppercase tracking-[0.14em] text-[#061423]">
                HYPERFEEDS PLANT CONTROL SYSTEM
              </span>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-[13px] min-w-0">
            <span className="hidden sm:inline font-medium text-slate-400">PlantControl</span>
            <ChevronRight className="hidden sm:inline w-3.5 h-3.5 text-slate-300 shrink-0" />
            <h2 className="font-semibold text-slate-900 truncate">{title}</h2>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 sm:gap-3">
        {/* User System Version & Update Status Tab */}
        <div className="relative" ref={updateRef}>
          <button
            onClick={() => setUpdateMenuOpen((prev) => !prev)}
            aria-expanded={updateMenuOpen}
            aria-label="Software updates"
            title={`Installed version ${APP_VERSION}. ${pendingUpdates.length ? 'Update available' : 'View software updates'}`}
            className={`flex h-9 shrink-0 items-center gap-2 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600 ${
              pendingUpdates.length > 0
                ? 'bg-amber-50 text-amber-800 hover:bg-amber-100'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {pendingUpdates.length > 0 ? (
              <>
                <RefreshCw className="w-4 h-4" />
                <span className="hidden sm:inline">
                  {pendingUpdates.length === 1
                    ? 'Update ready'
                    : `${pendingUpdates.length} updates`}
                </span>
              </>
            ) : (
              <>
                <RefreshCw className="w-4 h-4 text-slate-400" />
                <span className="hidden sm:inline">{APP_VERSION}</span>
              </>
            )}
          </button>

          {/* System Update Details Popover Card */}
          {updateMenuOpen && (
            <div className="fixed left-3 right-3 top-16 sm:absolute sm:left-auto sm:top-auto sm:right-0 mt-2 sm:w-64 overflow-hidden bg-white rounded-md border border-slate-200 shadow-lg z-50">
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <h4 className="text-xs font-semibold text-slate-800">Software</h4>
                <span className="text-xs tabular-nums text-slate-500">{APP_VERSION}</span>
              </div>

              {pendingUpdates.length > 0 ? (
                <div className="space-y-3">
                  <div className="border-t border-slate-100 px-4 py-3 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-slate-700 font-medium text-xs">
                        <RefreshCw className="w-4 h-4 shrink-0 text-amber-600" />
                        <span>
                          {pendingUpdates.length === 1
                            ? 'Update available'
                            : `${pendingUpdates.length} updates available`}
                        </span>
                      </div>
                    </div>

                    <div className="max-h-48 overflow-y-auto divide-y divide-amber-100 space-y-2 pt-1">
                      {pendingUpdates.map((up) => (
                        <div key={up.id || up.version} className="pt-2 first:pt-0">
                          <div className="flex items-center justify-between text-[11px] font-bold text-slate-800">
                            <span className="text-xs font-medium text-slate-700">
                              {up.version}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {up.timestamp ? new Date(up.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-600 mt-1 leading-snug">
                            {up.message || 'Software update available.'}
                          </p>
                        </div>
                      ))}
                    </div>

                    <button
                      onClick={handleApplyAllUpdates}
                      className="w-full mt-2 py-2.5 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-md text-xs transition-colors flex items-center justify-center gap-2"
                    >
                      <RefreshCw className="w-4 h-4" />
                      {pendingUpdates.length === 1 ? 'Update and reload' : 'Apply all and reload'}
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  <div className="flex items-center gap-2 px-4 pb-4 text-xs font-normal text-slate-600">
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                    <span>No updates pending</span>
                  </div>
                  <button
                    onClick={handleApplyAllUpdates}
                    className="w-full border-t border-slate-100 px-4 py-3 hover:bg-slate-50 text-slate-700 font-medium text-xs transition-colors flex items-center gap-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600 focus-visible:-outline-offset-2"
                  >
                    <RefreshCw className="w-4 h-4 text-slate-500" /> Reload application
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* LIVE ONLINE/OFFLINE STATUS LIGHT BADGE */}
        <NetworkStatusBadge />

        <div className="relative hidden md:block" ref={quickSearchRef}>
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input
            type="text"
            value={quickSearch}
            onFocus={() => setQuickSearchOpen(true)}
            onChange={(e) => {
              setQuickSearch(e.target.value);
              setQuickSearchOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setQuickSearchOpen(false);
              } else if (e.key === 'Enter' && filteredQuickJump[0]) {
                navigate(filteredQuickJump[0].to);
                setQuickSearch('');
                setQuickSearchOpen(false);
              }
            }}
            placeholder="Quick jump to page..."
            className="pl-9 pr-3 py-1.5 bg-slate-50/90 border border-slate-200/90 rounded-xl text-xs font-medium text-slate-700 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 w-52 lg:w-64 transition-all"
          />
          {quickSearchOpen && (
            <div className="absolute right-0 mt-2 w-72 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl z-50">
              <div className="border-b border-slate-100 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                {quickSearch.trim() ? 'Matching Modules' : 'Quick Navigation'}
              </div>
              <div className="max-h-72 overflow-y-auto p-1.5">
                {filteredQuickJump.length === 0 ? (
                  <p className="px-3 py-4 text-center text-xs text-slate-400">No matching module found</p>
                ) : (
                  filteredQuickJump.map((item) => (
                    <button
                      key={item.to}
                      type="button"
                      onClick={() => {
                        navigate(item.to);
                        setQuickSearch('');
                        setQuickSearchOpen(false);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-teal-50 hover:text-teal-900 transition-colors"
                    >
                      <span className="truncate">{item.label}</span>
                      <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                        {item.group}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {(canViewPlantSageNotifications || (canAccessRequests && requestNotifications.length > 0)) && (
        <div className="relative" ref={dropdownRef}>
          <button
            className="relative p-2 rounded-lg hover:bg-slate-100 transition-colors"
            onClick={() => setOpen((prev) => !prev)}
            aria-label="View notifications"
          >
            <Bell className="w-5 h-5 text-slate-500" />
            {unreadRequestCount > 0 ? (
              <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500 text-white text-[10px] font-bold flex items-center justify-center">
                {unreadRequestCount > 99 ? '99+' : unreadRequestCount}
              </span>
            ) : (notifications.length > 0 || sageQueue.length > 0 || incomingProductionTransfers.length > 0) ? (
              <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-amber-500 rounded-full" />
            ) : null}
          </button>
          {open && (
            <div className="absolute right-0 z-50 mt-2 w-[380px] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl">
              <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-slate-900">Notifications</p>
                  <p className="text-xs text-slate-500">Requests, approvals & operational alerts</p>
                </div>
                <div className="flex items-center gap-2">
                  {unreadRequestCount > 0 && (
                    <button
                      type="button"
                      onClick={handleMarkAllRequestNotifsRead}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 hover:text-teal-900"
                    >
                      <CheckCheck className="w-3.5 h-3.5" /> Mark read
                    </button>
                  )}
                  <span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-600">{unreadRequestCount + notifications.length + sageQueue.length + incomingProductionTransfers.length}</span>
                </div>
              </div>
              <div className="max-h-[420px] space-y-2 overflow-y-auto p-3">
                {canAccessRequests && requestNotifications.length > 0 && (
                  <div className="space-y-1.5 pb-2 border-b border-slate-100">
                    <div className="flex items-center justify-between px-1">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0c1f2e]">
                        <Inbox className="w-3.5 h-3.5 text-teal-600" /> Requests &amp; Approvals ({unreadRequestCount} unread)
                      </span>
                      <button
                        type="button"
                        onClick={() => { setOpen(false); navigate('/requests/approvals'); }}
                        className="text-[11px] font-semibold text-teal-700 hover:underline"
                      >
                        Open queue
                      </button>
                    </div>
                    {requestNotifications.slice(0, 6).map((rn) => (
                      <button
                        key={rn.id}
                        type="button"
                        onClick={() => handleOpenRequestNotification(rn)}
                        className={`w-full rounded-lg border p-2.5 text-left transition-colors ${
                          rn.is_read
                            ? 'border-slate-100 bg-white hover:bg-slate-50'
                            : rn.severity === 'critical'
                              ? 'border-rose-200 bg-rose-50/70 hover:bg-rose-50'
                              : rn.severity === 'warning'
                                ? 'border-amber-200 bg-amber-50/70 hover:bg-amber-50'
                                : 'border-teal-200 bg-teal-50/60 hover:bg-teal-50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] mb-0.5">
                          <span className={`font-semibold ${rn.is_read ? 'text-slate-600' : 'text-[#0c1f2e]'}`}>
                            {!rn.is_read && <span className="inline-block w-1.5 h-1.5 rounded-full bg-teal-600 mr-1.5 align-middle" />}
                            {rn.title}
                          </span>
                          <span className="text-slate-400 shrink-0">{formatDate(rn.created_at)}</span>
                        </div>
                        <p className="text-xs text-slate-600 line-clamp-2">{rn.message}</p>
                      </button>
                    ))}
                  </div>
                )}
                {incomingProductionTransfers.map((transfer) => (
                  <button
                    key={transfer.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      navigate('/incoming-materials');
                    }}
                    className="w-full rounded-md border border-teal-200 bg-teal-50 p-3 text-left transition-colors hover:border-teal-300 hover:bg-teal-100"
                  >
                    <div className="flex items-start gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-white text-teal-700 ring-1 ring-inset ring-teal-200"><PackageCheck className="h-4 w-4" /></div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-teal-800"><span className="h-1.5 w-1.5 rounded-full bg-teal-500" /> Ready to receive</span>
                          <span className="font-mono text-[11px] text-teal-700">{transfer.transfer_number}</span>
                        </div>
                        <p className="mt-1 truncate text-sm font-semibold text-slate-900">{transfer.raw_materials?.name || 'Raw material'}</p>
                        <div className="mt-2 flex items-end justify-between gap-3">
                          <p className="text-xs text-slate-600">Raw Materials <ArrowRightLeft className="mx-1 inline h-3.5 w-3.5 text-teal-600" /> Holding Bay</p>
                          <p className="font-mono text-sm font-bold text-slate-900">{Number(transfer.quantity).toLocaleString()} {transfer.unit}</p>
                        </div>
                      </div>
                    </div>
                  </button>
                ))}
                {loadingSageQueue && (
                  <div className="flex items-center justify-center py-2 text-slate-400 text-xs">
                    <Loader2 className="w-3 h-3 mr-2 animate-spin" /> Checking Sage queue...
                  </div>
                )}
                {sageQueue.map((item) => {
                  const isPosting = item.status === 'processing';
                  const isFailed = item.status === 'failed';
                  const isResolvedRetry = item.status === 'success' && !!item.retried_at && !!item.resolved_at;
                  const isPosted = item.status === 'success';
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        navigate('/sync-log');
                      }}
                      className={`w-full rounded-lg border p-2 text-left transition-colors ${
                        isFailed ? 'border-rose-200 bg-rose-50 hover:bg-rose-100' : isPosted ? 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100' : isPosting ? 'border-blue-200 bg-blue-50 hover:bg-blue-100' : 'border-amber-200 bg-amber-50 hover:bg-amber-100'
                      }`}>
                      <div className="flex items-center justify-between gap-2 text-xs mb-1">
                        <span className={`inline-flex items-center gap-1 font-semibold ${
                          isFailed ? 'text-rose-700' : isPosted ? 'text-emerald-700' : isPosting ? 'text-blue-700' : 'text-amber-700'
                        }`}>
                          {isPosting ? <Loader2 className="h-3 w-3 animate-spin" /> : isFailed ? <AlertTriangle className="h-3 w-3" /> : isPosted ? <CheckCircle2 className="h-3 w-3" /> : <Clock className="h-3 w-3" />}
                          {isPosting ? 'PROCESSING IN SAGE' : isFailed ? 'SAGE FAILED' : isResolvedRetry ? 'RETRY SUCCEEDED' : isPosted ? 'POSTED TO SAGE' : 'QUEUED FOR SAGE'}
                        </span>
                        <span className="text-slate-400">{formatDate(item.updated_at)}</span>
                      </div>
                      <p className="text-sm font-medium text-slate-700">{sageEventLabels[item.event_type] || item.event_type.replace(/_/g, ' ')}</p>
                      <p className="text-xs text-slate-600 line-clamp-2">{isResolvedRetry ? `Resolved after retry. Previous issue: ${item.last_failure_message || 'Sage failure recorded.'}` : item.message || 'Waiting for Sage bridge.'}</p>
                    </button>
                  );
                })}
                {loadingNotifications && (
                  <div className="flex items-center justify-center py-6 text-slate-400 text-sm">
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Loading alerts...
                  </div>
                )}
                {!loadingNotifications && !loadingSageQueue && notifications.length === 0 && sageQueue.length === 0 && incomingProductionTransfers.length === 0 && (
                  <p className="text-xs text-slate-400 text-center py-4">No alerts logged yet.</p>
                )}
                {notifications.map((notification) => (
                  <div key={notification.id} className="border border-slate-100 rounded-lg p-2 hover:border-slate-200">
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className={`px-2 py-0.5 rounded-full font-medium ${severityStyles[notification.severity] || severityStyles.info}`}>
                        {notification.severity.toUpperCase()}
                      </span>
                      <span className="text-slate-400">{formatDate(notification.created_at)}</span>
                    </div>
                    <p className="text-sm font-medium text-slate-700">{notification.section}</p>
                    <p className="text-xs text-slate-500 line-clamp-2">{notification.observation}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        )}

        <div
          className="flex items-center gap-2 pl-2.5 border-l border-slate-200/80"
          title={`${profile?.full_name || 'User'} (${roleLabels[profile?.role || ''] || profile?.role})`}
        >
          <div className="w-7 h-7 rounded-full bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-white text-xs font-bold shadow-2xs">
            {profile?.full_name?.charAt(0)?.toUpperCase() || 'U'}
          </div>
          <span className="hidden lg:inline text-xs font-semibold text-slate-700 max-w-[120px] truncate">
            {profile?.full_name || 'User'}
          </span>
        </div>
      </div>

      {/* FORCE UPDATE MODAL OVERLAY */}
      {forceUpdateModal && (
        <div className="fixed inset-0 bg-slate-900/80 backdrop-blur-md z-[9999] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl p-8 max-w-md w-full text-center border-2 border-red-500 animate-in zoom-in-95">
            <div className="w-16 h-16 bg-red-100 rounded-2xl flex items-center justify-center mx-auto mb-4 text-red-600">
              <AlertTriangle className="w-8 h-8 animate-bounce" />
            </div>
            <h3 className="text-xl font-black text-slate-900 mb-2">Critical System Update Pushed</h3>
            <p className="text-sm text-slate-600 mb-4">
              An administrator has pushed a critical system update ({forceUpdateModal.version}). Your active session will automatically refresh in:
            </p>
            
            <div className="w-20 h-20 bg-red-50 text-red-600 font-mono font-black text-3xl rounded-full flex items-center justify-center mx-auto mb-6 border-4 border-red-200 shadow-inner">
              {countdown}s
            </div>

            <button
              onClick={() => window.location.reload()}
              className="w-full py-3 bg-red-600 hover:bg-red-700 text-white rounded-xl text-sm font-bold transition-all shadow-lg flex items-center justify-center gap-2"
            >
              <RefreshCw className="w-4 h-4 animate-spin" /> Refresh Now
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
