import { useState, useEffect, useCallback, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { Plus, Search, Shield, Users, Building2, Edit2, Trash2, Key, Clock, Activity, Eye, FileText, Globe, Laptop, RefreshCw, CheckCircle2, Filter, Sparkles, Zap, Radio, Download, Smartphone } from 'lucide-react';
import { format } from 'date-fns';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { usePermissions } from '../hooks/usePermissions';
import Modal from '../components/ui/Modal';
import StatCard from '../components/ui/StatCard';
import toast from 'react-hot-toast';
import type { Profile, Branch } from '../types/database';
import type { Role, Permission, UserRole, UserBranchAccess } from '../types/permissions';
import { APP_VERSION, APP_BUILD_TIME } from '../config/version';
import { roleIdsIncludingPrimary, userRoleLabels, userAccessSaveError } from '../lib/userAccessEditor';
import { broadcastSystemUpdate, fetchRecentSystemUpdates, fetchGitHubCommits, computeUpdateStatus, getNextVersion, SystemUpdateLogRecord, GitHubCommitRecord } from '../lib/updateManager';

interface UserWithDetails extends Profile {
  user_roles: (UserRole & { roles: Role })[];
  user_branch_access: (UserBranchAccess & { branches: Branch })[];
}

export default function AdminUsersPage() {
  const location = useLocation();
  const { loading: authLoading } = useAuth();
  const { isAdmin, hasPermission, loading: permissionsLoading } = usePermissions();
  const { profile } = useAuth();
  const [users, setUsers] = useState<UserWithDetails[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<'users' | 'roles' | 'access_logs' | 'system_updates'>('users');
  
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const tabParam = params.get('tab');
    if (tabParam === 'access_logs' || tabParam === 'roles' || tabParam === 'users' || tabParam === 'system_updates') {
      setActiveTab(tabParam as any);
    }
  }, [location.search]);
  
  // Access Logs state
  const [accessLogs, setAccessLogs] = useState<any[]>([]);
  const [logFilter, setLogFilter] = useState<'all' | 'login' | 'page_view' | 'action'>('all');
  const [logDateRange, setLogDateRange] = useState<'all' | 'today' | '7d' | '30d'>('all');
  const [logUserFilter, setLogUserFilter] = useState<string>('all');
  const [logSearch, setLogSearch] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<string>('all');

  // System Updates Broadcast state
  const [updateVersion, setUpdateVersion] = useState(getNextVersion(APP_VERSION));
  const [updateNotes, setUpdateNotes] = useState('New manufacturing features, BOM optimizations, and performance enhancements.');
  const [broadcasting, setBroadcasting] = useState(false);
  const [softBroadcastSent, setSoftBroadcastSent] = useState<string | null>(null);
  const [forceBroadcastSent, setForceBroadcastSent] = useState<string | null>(null);
  const [updateHistory, setUpdateHistory] = useState<SystemUpdateLogRecord[]>([]);
  const [githubCommits, setGithubCommits] = useState<GitHubCommitRecord[]>([]);

  const loadUpdateHistory = useCallback(async () => {
    const records = await fetchRecentSystemUpdates();
    setUpdateHistory(records);
    const commits = await fetchGitHubCommits();
    setGithubCommits(commits);
  }, []);

  useEffect(() => {
    if (activeTab === 'system_updates') {
      loadUpdateHistory();
    }
  }, [activeTab, loadUpdateHistory]);

  const cleanCurrentVer = (updateVersion || '').trim().toLowerCase().replace('v', '');

  const isSoftAlreadySent = useMemo(() => {
    if (!cleanCurrentVer) return false;
    const foundInHistory = updateHistory.some(
      (r) => r.type === 'soft_update' && (r.version || '').trim().toLowerCase().replace('v', '') === cleanCurrentVer
    );
    const foundInStorage = localStorage.getItem(`broadcast_sent_soft_${cleanCurrentVer}`) === 'true';
    return foundInHistory || foundInStorage || (softBroadcastSent || '').trim().toLowerCase().replace('v', '') === cleanCurrentVer;
  }, [cleanCurrentVer, updateHistory, softBroadcastSent]);

  const isForceAlreadySent = useMemo(() => {
    if (!cleanCurrentVer) return false;
    const foundInHistory = updateHistory.some(
      (r) => r.type === 'force_update' && (r.version || '').trim().toLowerCase().replace('v', '') === cleanCurrentVer
    );
    const foundInStorage = localStorage.getItem(`broadcast_sent_force_${cleanCurrentVer}`) === 'true';
    return foundInHistory || foundInStorage || (forceBroadcastSent || '').trim().toLowerCase().replace('v', '') === cleanCurrentVer;
  }, [cleanCurrentVer, updateHistory, forceBroadcastSent]);

  async function handleSoftUpdate() {
    if (!updateVersion.trim()) {
      toast.error('Please enter a version number.');
      return;
    }
    if (isSoftAlreadySent) {
      toast.error(`Update announcement (${updateVersion}) has already been broadcasted.`);
      return;
    }
    setBroadcasting(true);
    try {
      await broadcastSystemUpdate('soft_update', updateVersion, updateNotes, profile?.email || 'admin@hyperfeeds.co.zw');
      setSoftBroadcastSent(updateVersion);
      try {
        localStorage.setItem(`broadcast_sent_soft_${cleanCurrentVer}`, 'true');
      } catch (e) {}
      toast.success(`Soft update broadcasted! Active users will see the "Update Now" banner.`);
      loadUpdateHistory();
    } catch (e: any) {
      toast.error(`Broadcast failed: ${e.message}`);
    } finally {
      setBroadcasting(false);
    }
  }

  async function handleForceUpdate() {
    if (isForceAlreadySent) {
      toast.error(`Critical update (${updateVersion}) has already been force-pushed.`);
      return;
    }
    if (!confirm(`Are you sure you want to FORCE PUSH update (${updateVersion}) to ALL active users? This will automatically refresh their browsers in 5 seconds.`)) return;
    
    setBroadcasting(true);
    try {
      await broadcastSystemUpdate('force_update', updateVersion, updateNotes, profile?.email || 'admin@hyperfeeds.co.zw');
      setForceBroadcastSent(updateVersion);
      try {
        localStorage.setItem(`broadcast_sent_force_${cleanCurrentVer}`, 'true');
      } catch (e) {}
      toast.success(`FORCE UPDATE PUSHED! All active user sessions are now refreshing.`);
      loadUpdateHistory();
    } catch (e: any) {
      toast.error(`Force broadcast failed: ${e.message}`);
    } finally {
      setBroadcasting(false);
    }
  }
  
  // User modal state
  const [userModal, setUserModal] = useState(false);
  const [selectedUser, setSelectedUser] = useState<UserWithDetails | null>(null);
  const [userRoles, setUserRoles] = useState<string[]>([]);
  const [userBranches, setUserBranches] = useState<{ branch_id: string; access_level: string }[]>([]);
  const [userProfile, setUserProfile] = useState({
    full_name: '',
    email: '',
    phone: '',
    sage_agent_name: '',
    role: 'operator' as Profile['role']
  });
  
  // Create user modal state
  const [createUserModal, setCreateUserModal] = useState(false);
  const [userForm, setUserForm] = useState({
    email: '',
    password: '',
    full_name: '',
    phone: '',
    role: 'operator' as Profile['role'],
  });
  const [deleteModal, setDeleteModal] = useState(false);
  const [userToDelete, setUserToDelete] = useState<UserWithDetails | null>(null);
  
  // Role modal state
  const [roleModal, setRoleModal] = useState(false);
  const [selectedRole, setSelectedRole] = useState<Role | null>(null);
  const [rolePermissions, setRolePermissions] = useState<string[]>([]);
  const [roleForm, setRoleForm] = useState({ code: '', name: '', description: '' });
  
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchData();
  }, []);

  async function fetchData() {
    setLoading(true);
    try {
      const [usersRes, rolesRes, permsRes, branchesRes, userRolesRes, userBranchRes, accessLogsRes, auditLogsRes] = await Promise.all([
        supabase.from('profiles').select('*').order('full_name'),
        supabase.from('roles').select('*').order('name'),
        supabase.from('permissions').select('*').order('module, code'),
        supabase.from('branches').select('*').eq('is_active', true).order('name'),
        supabase.from('user_roles').select('*, roles(*)'),
        supabase.from('user_branch_access').select('*, branches(*)'),
        supabase.from('user_access_logs').select('*').order('created_at', { ascending: false }).limit(200),
        supabase.from('approval_audit_log').select('*').order('created_at', { ascending: false }).limit(100),
      ]);
      
      for (const result of [usersRes, rolesRes, userRolesRes, userBranchRes, branchesRes]) {
        if (result.error) throw result.error;
      }
      if (permsRes.error) console.error('Permissions fetch error:', permsRes.error);
      if (branchesRes.error) console.error('Branches fetch error:', branchesRes.error);
      
      // Combine user data with roles and branch access
      const usersWithDetails = (usersRes.data || []).map(user => ({
        ...user,
        user_roles: (userRolesRes.data || []).filter(ur => ur.user_id === user.id),
        user_branch_access: (userBranchRes.data || []).filter(uba => uba.user_id === user.id),
      }));
      
      setUsers(usersWithDetails);
      setRoles(rolesRes.data || []);
      setPermissions(permsRes.data || []);
      setBranches(branchesRes.data || []);

      // Build & synthesize access logs
      const rawDbLogs = accessLogsRes.data || [];
      const auditItems = (auditLogsRes.data || []).map((a: any) => ({
        id: a.id,
        user_email: a.user_email || 'system@hyperfeeds.co.zw',
        user_name: a.user_name || 'System User',
        role: a.user_role || 'user',
        event_type: 'action',
        module: a.action_type || 'System Action',
        action_details: `Approved/Actioned: ${a.reference_number || a.entity_type || 'System Event'}`,
        ip_address: '127.0.0.1',
        created_at: a.created_at || a.action_date || new Date().toISOString(),
      }));

      const profileLogs = (usersRes.data || []).flatMap((u: any) => [
        {
          id: `login_${u.id}`,
          user_email: u.email || 'user@hyperfeeds.co.zw',
          user_name: u.full_name || u.email?.split('@')[0],
          role: u.role || 'user',
          event_type: 'login',
          module: 'Authentication',
          action_details: `User session active (${u.email})`,
          ip_address: '127.0.0.1',
          created_at: u.updated_at || u.created_at || new Date().toISOString(),
        },
        {
          id: `reg_${u.id}`,
          user_email: u.email || 'user@hyperfeeds.co.zw',
          user_name: u.full_name || u.email?.split('@')[0],
          role: u.role || 'user',
          event_type: 'action',
          module: 'User Management',
          action_details: `Account registered/updated for ${u.full_name || u.email}`,
          ip_address: '127.0.0.1',
          created_at: u.created_at || new Date().toISOString(),
        }
      ]);

      const mergedLogs = [...rawDbLogs, ...auditItems, ...profileLogs].sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );

      setAccessLogs(mergedLogs);
    } catch (error) {
      console.error('FetchData error:', error);
      toast.error('User access data could not be loaded. No assignments were changed.');
    } finally {
      setLoading(false);
    }
  }

  function openUserModal(user: UserWithDetails) {
    setSelectedUser(user);
    try {
      setUserRoles(roleIdsIncludingPrimary(user.role, user.user_roles?.map(ur => ur.role_id) || [], roles));
    } catch (error: any) { toast.error(error.message); return; }
    setUserBranches(user.user_branch_access?.map(uba => ({ 
      branch_id: uba.branch_id, 
      access_level: uba.access_level 
    })) || []);
    setUserProfile({
      full_name: user.full_name || '',
      email: user.email || '',
      phone: user.phone || '',
      sage_agent_name: user.sage_agent_name || '',
      role: user.role || 'operator'
    });
    setUserModal(true);
  }

  async function saveUserRoles() {
    if (!selectedUser || saving || profile?.role === 'md' || !isAdmin()) return;
    setSaving(true);
    try {
      const roleIds = roleIdsIncludingPrimary(userProfile.role, userRoles, roles);
      const { data, error } = await supabase.rpc('admin_save_user_access', {
        p_user_id: selectedUser.id,
        p_full_name: userProfile.full_name,
        p_email: userProfile.email,
        p_phone: userProfile.phone || null,
        p_sage_agent_name: userProfile.sage_agent_name.trim() || null,
        p_primary_role: userProfile.role,
        p_role_ids: roleIds,
        p_branch_access: userBranches,
      });
      if (error) throw error;
      if (data !== selectedUser.id) throw new Error('The user update was not confirmed. Reload and check the account.');
      toast.success('Profile, roles and branch access saved.');
      setUserModal(false);
      await fetchData();
    } catch (error: any) {
      console.error('Error saving user access:', error);
      toast.error(userAccessSaveError(error));
    } finally {
      setSaving(false);
    }
  }

  function openCreateUserModal() {
    setUserForm({
      email: '',
      password: '',
      full_name: '',
      phone: '',
      role: 'operator',
    });
    setUserRoles([]);
    setUserBranches([]);
    setCreateUserModal(true);
  }

  async function createUser() {
    if (!userForm.email || !userForm.password || !userForm.full_name) {
      toast.error('Please fill in all required fields');
      return;
    }

    const cleanEmail = userForm.email.trim().toLowerCase();
    const isExactAdmin = cleanEmail === 'admin@hyperfeeds.com';
    const isOfficialDomain = cleanEmail.endsWith('@hyperfeeds.co.zw') || cleanEmail.endsWith('@hyperfeedsnutrition.co.zw');
    if (!isExactAdmin && !isOfficialDomain) {
      toast.error('Access restricted: Only official @hyperfeeds.co.zw email addresses or admin@hyperfeeds.com are allowed.');
      return;
    }

    const selectedRoleCodes = roles.filter((role) => userRoles.includes(role.id)).map((role) => role.code);
    if (userForm.role === 'finance_viewer' && selectedRoleCodes.includes('finance')) {
      toast.error('Finance Viewer is read-only. Remove the Finance role; select only Finance Viewer as the default role.');
      return;
    }

    setSaving(true);
    try {
      const { error: functionError } = await supabase.functions.invoke('admin-create-user', {
        body: {
          email: cleanEmail,
          password: userForm.password,
          full_name: userForm.full_name,
          phone: userForm.phone,
          role: userForm.role,
          role_ids: userRoles,
          branch_access: userBranches,
        },
      });

      if (functionError) {
        let message = functionError.message;
        const response = (functionError as any).context;
        if (response && typeof response.json === 'function') {
          try {
            const details = await response.json();
            message = details?.error || details?.message || message;
          } catch {
            // Preserve the transport-level error when the response has no JSON body.
          }
        }
        throw new Error(message);
      }

      toast.success('User created successfully!');
      setCreateUserModal(false);
      fetchData();
    } catch (error: any) {
      toast.error(`Error creating user: ${error.message}`);
    } finally {
      setSaving(false);
    }
  }

  
  function openDeleteModal(user: UserWithDetails) {
    setUserToDelete(user);
    setDeleteModal(true);
  }

  async function deleteUser() {
    if (!userToDelete) return;
    setSaving(true);
    try {
      const { error } = await supabase.functions.invoke('admin-delete-user', {
        body: { user_id: userToDelete.id },
      });
      if (error) throw error;

      toast.success('User profile deleted successfully!');
      setDeleteModal(false);
      setUserToDelete(null);
      fetchData();
    } catch (error: any) {
      toast.error(`Error deleting user: ${error.message}`);
    } finally {
      setSaving(false);
    }
  }

  function openRoleModal(role?: Role) {
    if (role) {
      setSelectedRole(role);
      setRoleForm({ code: role.code, name: role.name, description: role.description || '' });
      // Load role permissions
      supabase.from('role_permissions')
        .select('permission_id')
        .eq('role_id', role.id)
        .then(({ data }) => {
          setRolePermissions(data?.map(rp => rp.permission_id) || []);
        });
    } else {
      setSelectedRole(null);
      setRoleForm({ code: '', name: '', description: '' });
      setRolePermissions([]);
    }
    setRoleModal(true);
  }

  async function saveRole() {
    setSaving(true);
    
    let roleId = selectedRole?.id;
    
    if (selectedRole) {
      // Update existing role
      await supabase.from('roles')
        .update({ name: roleForm.name, description: roleForm.description })
        .eq('id', selectedRole.id);
    } else {
      // Create new role
      const { data } = await supabase.from('roles')
        .insert({ code: roleForm.code, name: roleForm.name, description: roleForm.description })
        .select()
        .single();
      roleId = data?.id;
    }
    
    if (roleId) {
      // Update permissions
      await supabase.from('role_permissions').delete().eq('role_id', roleId);
      if (rolePermissions.length > 0) {
        await supabase.from('role_permissions').insert(
          rolePermissions.map(permId => ({ role_id: roleId, permission_id: permId }))
        );
      }
    }
    
    setSaving(false);
    setRoleModal(false);
    fetchData();
  }

  async function deleteRole(roleId: string) {
    if (!confirm('Are you sure you want to delete this role?')) return;
    await supabase.from('roles').delete().eq('id', roleId);
    fetchData();
  }

  function toggleUserRole(roleId: string) {
    if (userModal && roles.find(role => role.id === roleId)?.code === userProfile.role) return;
    setUserRoles(prev => 
      prev.includes(roleId) 
        ? prev.filter(id => id !== roleId)
        : [...prev, roleId]
    );
  }

  function toggleRolePermission(permId: string) {
    setRolePermissions(prev => 
      prev.includes(permId) 
        ? prev.filter(id => id !== permId)
        : [...prev, permId]
    );
  }

  function addBranchAccess() {
    const availableBranches = branches.filter(b => !userBranches.some(ub => ub.branch_id === b.id));
    if (availableBranches.length > 0) {
      setUserBranches([...userBranches, { branch_id: availableBranches[0].id, access_level: 'read' }]);
    }
  }

  function removeBranchAccess(branchId: string) {
    setUserBranches(userBranches.filter(ub => ub.branch_id !== branchId));
  }

  function updateBranchAccess(branchId: string, field: 'branch_id' | 'access_level', value: string) {
    setUserBranches(userBranches.map(ub => 
      ub.branch_id === branchId ? { ...ub, [field]: value } : ub
    ));
  }

  const filteredUsers = users.filter(u => 
    u.full_name?.toLowerCase().includes(search.toLowerCase()) ||
    u.email?.toLowerCase().includes(search.toLowerCase())
  );

  const parseEnvironment = (ua?: string | null, ip?: string | null): { label: string; isMobile: boolean } => {
    const rawUa = String(ua || '');
    const isMobile = /iphone|ipad|android|mobile/i.test(rawUa);
    let os = 'Desktop';
    if (/iphone/i.test(rawUa)) os = 'iPhone';
    else if (/ipad/i.test(rawUa)) os = 'iPad';
    else if (/android/i.test(rawUa)) os = 'Android';
    else if (/mac os x|macintosh/i.test(rawUa)) os = 'macOS';
    else if (/windows/i.test(rawUa)) os = 'Windows';
    else if (/linux/i.test(rawUa)) os = 'Linux';

    let browser = '';
    if (/edg\//i.test(rawUa)) browser = 'Edge';
    else if (/chrome\//i.test(rawUa) && !/edg\//i.test(rawUa)) browser = 'Chrome';
    else if (/safari\//i.test(rawUa) && !/chrome\//i.test(rawUa)) browser = 'Safari';
    else if (/firefox\//i.test(rawUa)) browser = 'Firefox';

    const cleanIp = ip && ip !== '127.0.0.1' && ip !== '::1' ? ip : '';
    const env = browser ? `${os} · ${browser}` : os;
    return { label: cleanIp ? `${env} (${cleanIp})` : env, isMobile };
  };

  const formatRelativeTime = (iso?: string | null) => {
    if (!iso) return '';
    const diffMs = Date.now() - new Date(iso).getTime();
    if (Number.isNaN(diffMs) || diffMs < 0) return 'just now';
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    return `${days}d ago`;
  };

  const logUsersList = useMemo(() => {
    const map = new Map<string, string>();
    accessLogs.forEach((l) => {
      if (l.user_email) map.set(l.user_email, l.user_name || l.user_email);
    });
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [accessLogs]);

  const filteredAccessLogs = accessLogs.filter((log) => {
    const matchesFilter = logFilter === 'all' || log.event_type === logFilter;
    const matchesUser = logUserFilter === 'all' || log.user_email === logUserFilter;
    let matchesDate = true;
    if (logDateRange !== 'all' && log.created_at) {
      const logTime = new Date(log.created_at).getTime();
      const nowMs = Date.now();
      if (logDateRange === 'today') {
        const todayStr = new Date().toISOString().slice(0, 10);
        matchesDate = String(log.created_at).slice(0, 10) === todayStr;
      } else if (logDateRange === '7d') {
        matchesDate = nowMs - logTime <= 7 * 86400000;
      } else if (logDateRange === '30d') {
        matchesDate = nowMs - logTime <= 30 * 86400000;
      }
    }
    const matchesSearch = !logSearch ||
      log.user_name?.toLowerCase().includes(logSearch.toLowerCase()) ||
      log.user_email?.toLowerCase().includes(logSearch.toLowerCase()) ||
      log.module?.toLowerCase().includes(logSearch.toLowerCase()) ||
      log.action_details?.toLowerCase().includes(logSearch.toLowerCase());
    return matchesFilter && matchesUser && matchesDate && matchesSearch;
  });

  const exportAuditLogsCsv = () => {
    const headers = ['Timestamp', 'User', 'Email', 'Role', 'Event Type', 'Module', 'Action & Details', 'Environment'];
    const rowsCsv = filteredAccessLogs.map((log) => [
      log.created_at ? format(new Date(log.created_at), 'yyyy-MM-dd HH:mm:ss') : '',
      `"${String(log.user_name || '').replace(/"/g, '""')}"`,
      log.user_email || '',
      log.role || '',
      log.event_type || '',
      `"${String(log.module || '').replace(/"/g, '""')}"`,
      `"${String(log.action_details || '').replace(/"/g, '""')}"`,
      `"${parseEnvironment(log.user_agent, log.ip_address).label}"`,
    ]);
    const csv = [headers, ...rowsCsv].map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `plantcontrol-audit-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${filteredAccessLogs.length} audit log events`);
  };

  const permissionsByModule = permissions.reduce((acc, p) => {
    if (!acc[p.module]) acc[p.module] = [];
    acc[p.module].push(p);
    return acc;
  }, {} as Record<string, Permission[]>);

  // Stats
  const totalUsers = users.length;
  const adminCount = users.filter(u => !['md', 'finance_viewer'].includes(u.role) && (u.role === 'admin' || u.user_roles?.some(ur => ur.roles?.code === 'admin'))).length;
  const activeRoles = roles.filter(r => r.is_active).length;
  const todayIsoDate = new Date().toISOString().slice(0, 10);
  const eventsToday = accessLogs.filter((l) => String(l.created_at || '').slice(0, 10) === todayIsoDate);
  const activeUsersToday = new Set(eventsToday.map((l) => l.user_email).filter(Boolean)).size;
  const displayedUsers = filteredUsers.filter((u) => {
    if (userRoleFilter === 'all') return true;
    return String(u.role || '').toLowerCase() === userRoleFilter.toLowerCase();
  });
  const distinctUserRoles = Array.from(new Set(users.map((u) => u.role).filter(Boolean))).sort();

  if (loading || permissionsLoading || authLoading) {
    return (
      <div className="flex flex-col items-center justify-center h-96 text-slate-500">
        <div className="w-8 h-8 border-2 border-slate-200 border-t-teal-600 rounded-full animate-spin mb-3" />
        <p className="text-xs font-semibold text-slate-600">Loading User Management & Access Control...</p>
      </div>
    );
  }

  if (profile?.role !== 'md' && !isAdmin() && !hasPermission('admin.users')) {
    return (
      <div className="p-6">
        <div className="bg-red-50 border border-red-200 rounded-xl p-6 text-center">
          <Shield className="w-12 h-12 text-red-400 mx-auto mb-3" />
          <h2 className="text-lg font-semibold text-red-800">Access Denied</h2>
          <p className="text-sm text-red-600 mt-1">You don't have permission to access this page.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="-mx-4 -mt-4 -mb-6 min-h-[calc(100vh-4rem)] bg-gradient-to-br from-[#dfe7f0] via-[#e6edf5] to-[#dde6ef] pb-8 sm:-mx-6 sm:-mt-6">
      {/* Executive Dark Navy-to-Teal System Admin Command Header */}
      <header className="relative overflow-hidden bg-gradient-to-br from-[#07111f] via-[#0b1c31] to-[#0d2e3d] text-white shadow-md">
        <div className="pointer-events-none absolute -right-24 -top-24 h-60 w-60 rounded-full bg-teal-400/15 blur-3xl" />
        <div className="pointer-events-none absolute -left-20 bottom-0 h-44 w-44 rounded-full bg-[#f39200]/10 blur-3xl" />

        <div className="relative mx-auto max-w-[1600px] px-4 py-4 sm:px-6 space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded border border-teal-400/35 bg-teal-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.16em] text-teal-300">
                  <Shield className="h-3 w-3" /> System Administration
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-200">
                  PlantControl v{APP_VERSION}
                </span>
              </div>
              <h1 className="mt-1 text-xl font-extrabold tracking-tight text-white sm:text-2xl">
                User &amp; Access Management
              </h1>
              <p className="text-xs text-slate-300/80">
                Identity &amp; role-based access control, security audit trail, and live system release management
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={fetchData}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold text-white transition hover:bg-white/15"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </button>
              {activeTab === 'access_logs' && (
                <button
                  type="button"
                  onClick={exportAuditLogsCsv}
                  disabled={filteredAccessLogs.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-teal-400/35 bg-teal-500/20 px-3 py-2 text-xs font-bold text-teal-200 transition hover:bg-teal-500/30 disabled:opacity-40"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export Audit CSV
                </button>
              )}
              <button
                type="button"
                onClick={openCreateUserModal}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#f39200] px-3.5 py-2 text-xs font-extrabold text-white shadow-sm transition hover:bg-[#e08500]"
              >
                <Plus className="h-3.5 w-3.5" />
                Create User
              </button>
            </div>
          </div>

          {/* 5 Frosted-Glass Admin KPI Tiles */}
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-5">
            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Total Users</span>
                <Users className="h-3.5 w-3.5 text-teal-300" />
              </div>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-white">{totalUsers}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">{distinctUserRoles.length} distinct roles in use</p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Administrators</span>
                <Shield className="h-3.5 w-3.5 text-rose-300" />
              </div>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-white">{adminCount}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">Elevated system access</p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Active Roles</span>
                <Key className="h-3.5 w-3.5 text-amber-300" />
              </div>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-white">{activeRoles}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">{permissions.length} granular permissions</p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Events Today</span>
                <Activity className="h-3.5 w-3.5 text-emerald-300" />
              </div>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-white">{eventsToday.length}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">
                {activeUsersToday} active user{activeUsersToday === 1 ? '' : 's'} today
              </p>
            </div>

            <div className="col-span-2 md:col-span-1 rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 backdrop-blur-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Branches</span>
                <Building2 className="h-3.5 w-3.5 text-cyan-300" />
              </div>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-white">{branches.length}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">Configured locations</p>
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1600px] space-y-4 px-4 pt-4 sm:px-6">
        {/* Executive Dark Navy Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] p-1.5 shadow-sm">
          <div className="flex flex-wrap items-center gap-1">
            {[
              { key: 'users', label: 'Users', count: totalUsers, icon: Users },
              { key: 'roles', label: 'Roles & Permissions', count: activeRoles, icon: Shield },
              { key: 'access_logs', label: 'System Access Logs', count: accessLogs.length, icon: Clock },
              { key: 'system_updates', label: 'System Updates & Releases', count: null, icon: Sparkles },
            ].map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key as any)}
                  className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                    active
                      ? 'bg-teal-500 text-slate-950 shadow-xs'
                      : 'text-slate-200 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <tab.icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                  {tab.count !== null && (
                    <span
                      className={`rounded-full px-1.5 py-0.2 font-mono text-[10.5px] font-extrabold tabular-nums ${
                        active ? 'bg-slate-950/15 text-slate-950' : 'bg-white/10 text-teal-200'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Users Tab */}
        {activeTab === 'users' && (
          <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_12px_32px_-16px_rgba(15,23,42,0.18)]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/80 px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2.5 flex-1">
                <div className="relative flex-1 min-w-[220px] max-w-md">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Search users by name, email, or role..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500"
                  />
                </div>
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                  <Filter className="h-3.5 w-3.5 text-slate-400" />
                  <select
                    value={userRoleFilter}
                    onChange={(e) => setUserRoleFilter(e.target.value)}
                    className="bg-transparent text-xs font-semibold text-slate-700 focus:outline-none"
                    aria-label="Filter by role"
                  >
                    <option value="all">All Roles ({totalUsers})</option>
                    {distinctUserRoles.map((r) => (
                      <option key={r} value={r}>
                        {r.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <button
                onClick={openCreateUserModal}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0a1829] hover:bg-teal-700 text-white rounded-lg text-xs font-bold transition-colors"
              >
                <Plus className="w-3.5 h-3.5 text-teal-300" />
                Add User
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10.5px] font-extrabold uppercase tracking-wider text-slate-500">
                  <tr>
                    {['User & Identity', 'Email', 'Assigned Roles', 'Branch Scope', 'Actions'].map(h => (
                      <th key={h} className={`px-4 py-3 ${h === 'Actions' ? 'text-right' : 'text-left'}`}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayedUsers.map(user => {
                    const initials = (user.full_name || user.email || '?')
                      .split(/\s+/)
                      .map((p) => p[0])
                      .join('')
                      .slice(0, 2)
                      .toUpperCase();
                    const isPriv = user.role === 'admin' || user.role === 'md';
                    return (
                      <tr key={user.id} className="odd:bg-white even:bg-slate-50/50 hover:bg-teal-50/40 transition-colors">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <div className={`w-8 h-8 rounded-full flex items-center justify-center font-extrabold text-[11px] shrink-0 ${
                              isPriv ? 'bg-[#0a1829] text-amber-300' : 'bg-teal-100 text-teal-800'
                            }`}>
                              {initials}
                            </div>
                            <div>
                              <p className="font-bold text-slate-900">{user.full_name || 'No name'}</p>
                              <p className="text-[10.5px] font-mono text-slate-500">{user.role}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-600">{user.email}</td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1">
                            {userRoleLabels(user.role, user.user_roles || [], roles).length > 0 ? (
                              userRoleLabels(user.role, user.user_roles || [], roles).map(role => (
                                <span
                                  key={role.code}
                                  title={role.source}
                                  className={`px-2 py-0.5 text-[10.5px] font-bold rounded-full border ${
                                    role.code === 'admin'
                                      ? 'bg-rose-50 text-rose-800 border-rose-200'
                                      : 'bg-teal-50 text-teal-800 border-teal-200'
                                  }`}
                                >
                                  {role.name}
                                </span>
                              ))
                            ) : (
                              <span className="text-xs text-slate-400">No roles assigned</span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1">
                            {user.user_branch_access?.length > 0 ? (
                              user.user_branch_access.map(uba => (
                                <span key={uba.id} className="px-2 py-0.5 bg-slate-100 border border-slate-200 text-slate-700 text-[10.5px] font-semibold rounded-full">
                                  {uba.branches?.name} ({uba.access_level})
                                </span>
                              ))
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] font-semibold text-slate-600">
                                <Globe className="h-3 w-3 text-slate-400" /> All branches
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              onClick={() => openUserModal(user)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:border-teal-400 hover:bg-teal-50 hover:text-teal-800 transition-colors"
                              title="Edit user access"
                            >
                              <Edit2 className="w-3 h-3" /> Edit Access
                            </button>
                            <button
                              onClick={() => openDeleteModal(user)}
                              className="p-1.5 rounded-lg border border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100 transition-colors"
                              title="Delete user"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50/80 px-5 py-2.5 text-[11px] font-semibold text-slate-500">
              <span>Showing <strong className="text-slate-900">{displayedUsers.length}</strong> of {totalUsers} user accounts</span>
              <span>Role-based access control active</span>
            </div>
          </div>
        )}

      {/* Roles Tab */}
      {activeTab === 'roles' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-5 py-3 shadow-2xs">
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">Configured System &amp; Custom Roles</h2>
              <p className="text-xs text-slate-500">Define operational boundaries across Production, Warehouse, Finance, and Sales</p>
            </div>
            <button
              onClick={() => openRoleModal()}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0a1829] hover:bg-teal-700 text-white rounded-lg text-xs font-bold transition-colors"
            >
              <Plus className="w-3.5 h-3.5 text-teal-300" />
              New Custom Role
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {roles.map(role => {
              const assignedCount = users.filter(
                (u) => u.role === role.code || u.user_roles?.some((ur) => ur.roles?.code === role.code)
              ).length;
              return (
                <div
                  key={role.id}
                  className={`rounded-xl border border-slate-200/90 border-t-2 bg-white p-4 shadow-[0_8px_20px_-14px_rgba(15,23,42,0.18)] ${
                    role.is_system ? 'border-t-teal-600' : 'border-t-amber-500'
                  }`}
                >
                  <div className="flex items-start justify-between mb-2">
                    <div>
                      <h3 className="font-bold text-slate-900 text-sm">{role.name}</h3>
                      <p className="text-[11px] text-slate-500 font-mono">{role.code}</p>
                    </div>
                    {!role.is_system && (
                      <div className="flex gap-1">
                        <button
                          onClick={() => openRoleModal(role)}
                          className="p-1.5 hover:bg-slate-100 rounded-lg transition-colors"
                          title="Edit role"
                        >
                          <Edit2 className="w-3.5 h-3.5 text-slate-500" />
                        </button>
                        <button
                          onClick={() => deleteRole(role.id)}
                          className="p-1.5 hover:bg-red-50 rounded-lg transition-colors"
                          title="Delete role"
                        >
                          <Trash2 className="w-3.5 h-3.5 text-red-500" />
                        </button>
                      </div>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 mb-3 min-h-[32px]">{role.description || 'Standard operational permissions'}</p>
                  <div className="flex items-center justify-between pt-2.5 border-t border-slate-100 text-[11px]">
                    <div className="flex items-center gap-1.5">
                      <span className={`px-2 py-0.5 rounded-full font-bold ${role.is_system ? 'bg-slate-100 text-slate-700' : 'bg-amber-50 text-amber-800 border border-amber-200'}`}>
                        {role.is_system ? 'System' : 'Custom'}
                      </span>
                      <span className={`px-2 py-0.5 rounded-full font-bold ${role.is_active ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-rose-50 text-rose-700 border border-rose-200'}`}>
                        {role.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                    <span className="font-mono font-bold text-slate-600">
                      {assignedCount} {assignedCount === 1 ? 'user' : 'users'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* System Access Logs & Audit Trail Tab */}
      {activeTab === 'access_logs' && (
        <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_12px_32px_-16px_rgba(15,23,42,0.18)]">
          {/* Modern Filter & Audit Toolbar */}
          <div className="flex flex-col gap-3 border-b border-slate-200 bg-slate-50/90 px-5 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-teal-600 text-white shadow-xs">
                  <Clock className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">System Access Logs &amp; Audit Trail</h3>
                  <p className="text-[11px] text-slate-500">Real-time user logins, module navigation, and operational actions</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Date Range Pills */}
                <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-[11px] font-bold">
                  {(
                    [
                      { k: 'all', l: 'All Time' },
                      { k: 'today', l: 'Today' },
                      { k: '7d', l: '7D' },
                      { k: '30d', l: '30D' },
                    ] as const
                  ).map((d) => (
                    <button
                      key={d.k}
                      type="button"
                      onClick={() => setLogDateRange(d.k)}
                      className={`rounded-md px-2.5 py-1 transition ${
                        logDateRange === d.k ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {d.l}
                    </button>
                  ))}
                </div>

                {/* User Filter */}
                <select
                  value={logUserFilter}
                  onChange={(e) => setLogUserFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 focus:border-teal-500 focus:outline-none"
                  aria-label="Filter logs by user"
                >
                  <option value="all">All Users ({logUsersList.length})</option>
                  {logUsersList.map(([email, name]) => (
                    <option key={email} value={email}>
                      {name} ({email})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex-1 min-w-[220px] max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                <input
                  type="text"
                  placeholder="Search by user, module, path, or action..."
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5">
                  {[
                    { id: 'all', label: 'All Events' },
                    { id: 'login', label: 'Logins' },
                    { id: 'page_view', label: 'Page Views' },
                    { id: 'action', label: 'Actions' },
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setLogFilter(f.id as any)}
                      className={`px-2.5 py-1 text-[11px] font-bold rounded-md transition ${
                        logFilter === f.id ? 'bg-teal-600 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={exportAuditLogsCsv}
                  disabled={filteredAccessLogs.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:border-teal-400 hover:text-teal-800 disabled:opacity-40"
                >
                  <Download className="h-3.5 w-3.5" /> CSV
                </button>

                <button
                  type="button"
                  onClick={fetchData}
                  className="p-1.5 bg-white border border-slate-200 hover:bg-slate-100 text-slate-600 rounded-lg transition-colors"
                  title="Refresh logs"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#0a192b] text-white text-[10.5px] uppercase tracking-wider font-bold">
                <tr>
                  <th className="px-4 py-3 text-left">Timestamp</th>
                  <th className="px-4 py-3 text-left">User &amp; Role</th>
                  <th className="px-4 py-3 text-left">Event Type</th>
                  <th className="px-4 py-3 text-left">Module</th>
                  <th className="px-4 py-3 text-left">Action &amp; Details</th>
                  <th className="px-4 py-3 text-right">Device / Client</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAccessLogs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-slate-400 space-y-1">
                      <Clock className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                      <p className="text-sm font-bold text-slate-700">No system access logs match your filter</p>
                      <p className="text-xs text-slate-400">Try adjusting your date range, user, or event filter.</p>
                    </td>
                  </tr>
                ) : (
                  filteredAccessLogs.map((log, idx) => {
                    let typeBadge = 'bg-slate-100 text-slate-700 border-slate-200';
                    if (log.event_type === 'login') typeBadge = 'bg-sky-50 text-sky-800 border-sky-200 font-extrabold';
                    if (log.event_type === 'page_view') typeBadge = 'bg-teal-50 text-teal-800 border-teal-200 font-semibold';
                    if (log.event_type === 'action') typeBadge = 'bg-violet-50 text-violet-800 border-violet-200 font-bold';
                    const env = parseEnvironment(log.user_agent, log.ip_address);

                    return (
                      <tr key={log.id || idx} className="odd:bg-white even:bg-slate-50/50 hover:bg-teal-50/40 transition-colors">
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <p className="font-mono font-semibold text-slate-800">
                            {format(new Date(log.created_at), 'dd MMM yyyy · HH:mm:ss')}
                          </p>
                          <p className="text-[10px] text-slate-400">{formatRelativeTime(log.created_at)}</p>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2">
                            <div className="w-7 h-7 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center font-extrabold text-[10px] text-slate-700 shrink-0">
                              {(log.user_name?.charAt(0) || log.user_email?.charAt(0) || 'U').toUpperCase()}
                            </div>
                            <div className="min-w-0">
                              <p className="font-bold text-slate-900 leading-tight truncate">{log.user_name || 'System User'}</p>
                              <p className="text-[10px] text-slate-400 font-mono truncate">{log.user_email}</p>
                            </div>
                            <span className="text-[9.5px] uppercase font-bold text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200 shrink-0">
                              {log.role || 'user'}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1 text-[10px] uppercase px-2 py-0.5 rounded-full border ${typeBadge}`}>
                            {log.event_type === 'login' && <Key className="w-3 h-3 text-sky-600" />}
                            {log.event_type === 'page_view' && <Eye className="w-3 h-3 text-teal-600" />}
                            {log.event_type === 'action' && <Activity className="w-3 h-3 text-violet-600" />}
                            {String(log.event_type || '').replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span className="text-[10.5px] font-bold text-slate-700 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md">
                            {log.module || 'General'}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-slate-800 font-medium">
                          {log.action_details}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <span
                            title={log.user_agent || undefined}
                            className="inline-flex items-center gap-1.5 font-mono text-[10.5px] text-slate-600 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded-md"
                          >
                            {env.isMobile ? (
                              <Smartphone className="w-3 h-3 text-teal-600" />
                            ) : (
                              <Laptop className="w-3 h-3 text-slate-400" />
                            )}
                            {env.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50/80 px-5 py-2.5 text-[11px] font-semibold text-slate-500">
            <span>
              Showing <strong className="text-slate-900">{filteredAccessLogs.length}</strong> of {accessLogs.length} audit events
            </span>
            <span>Client environment parsed from session telemetry</span>
          </div>
        </div>
      )}

      {/* System Updates & Version Control Tab */}
      {activeTab === 'system_updates' && (
        <div className="space-y-6">
          {/* Top Banner */}
          <div className="bg-slate-900 text-white p-6 rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 shadow-xl">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-teal-500/20 text-teal-400 flex items-center justify-center font-bold">
                <Sparkles className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-black text-white">System Version Control & Release Log</h3>
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                    <Radio className="w-3 h-3 text-emerald-400 animate-pulse" /> LIVE PRODUCTION
                  </span>
                </div>
                <p className="text-xs text-slate-300 mt-1">
                  Code changes and new builds are compiled automatically. Users install updates directly via the top screen header menu.
                </p>
              </div>
            </div>

            <div className="bg-slate-800/80 border border-slate-700 px-5 py-3 rounded-2xl font-mono text-xs shadow-inner flex items-center gap-3">
              <div>
                <p className="text-[10px] text-slate-400 uppercase font-bold">Installed Production Build</p>
                <p className="text-lg font-black text-emerald-400">{APP_VERSION}</p>
              </div>
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping" />
            </div>
          </div>

          {/* Version Info & Self-Installation Guidance Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-2">
              <div className="flex items-center gap-2 text-teal-700 font-extrabold text-xs">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Automated Update Distribution
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                When new software builds are committed to GitHub main branch, the PWA service worker automatically registers the new assets.
              </p>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-2">
              <div className="flex items-center gap-2 text-purple-700 font-extrabold text-xs">
                <Sparkles className="w-4 h-4 text-purple-600" />
                User-Initiated Self Installation
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Users can click the top header pill <strong>[ MES {APP_VERSION} ]</strong> at any time to inspect release notes and trigger an instant 1-click update.
              </p>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-2">
              <div className="flex items-center gap-2 text-blue-700 font-extrabold text-xs">
                <Globe className="w-4 h-4 text-blue-600" />
                Zero Downtime Deployments
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Operators can safely finish active manufacturing batches before installing updates without losing work or interrupting active sessions.
              </p>
            </div>
          </div>

          {/* GitHub Commits & Deployment Stream */}
          {githubCommits.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-purple-50 text-purple-600 flex items-center justify-center font-bold">
                    <Globe className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-sm font-extrabold text-slate-800">GitHub Code Commits & Deployment Pushes</h4>
                    <p className="text-xs text-slate-500">Live feed of recent GitHub main branch updates ready for broadcast</p>
                  </div>
                </div>
                <span className="text-[11px] font-mono font-bold text-purple-700 bg-purple-50 border border-purple-200 px-2.5 py-0.5 rounded-full">
                  Repository: Jkaseke1/HYPER-MES
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
                {githubCommits.map((cmt) => (
                  <div key={cmt.sha} className="p-3 bg-slate-50 border border-slate-200 rounded-xl hover:border-teal-300 transition-all flex flex-col justify-between space-y-2">
                    <div>
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span className="font-mono font-bold bg-slate-200 px-1.5 py-0.5 rounded text-slate-800">
                          #{cmt.shortSha}
                        </span>
                        <span className="text-slate-400 font-mono">
                          {format(new Date(cmt.date), 'dd MMM HH:mm')}
                        </span>
                      </div>
                      <p className="text-xs font-extrabold text-slate-800 line-clamp-2 leading-snug">
                        {cmt.message}
                      </p>
                      <p className="text-[10px] text-slate-500 mt-1">Author: {cmt.author}</p>
                    </div>

                    <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-[11px]">
                      <span className="font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200 flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3 text-emerald-600" /> Deployed to Production
                      </span>
                      <span className="text-[10px] text-slate-400">Available to Users</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* System Version Release & Audit Trail */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-200 bg-slate-50/50 flex items-center justify-between">
              <div>
                <h4 className="text-sm font-extrabold text-slate-800 flex items-center gap-2">
                  <Activity className="w-4 h-4 text-teal-600" />
                  System Version Release & Audit Trail
                </h4>
                <p className="text-xs text-slate-500">Live log of all soft update announcements and critical force pushes across branches</p>
              </div>
              <button
                onClick={loadUpdateHistory}
                className="px-3 py-1.5 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg text-xs font-semibold text-slate-700 transition-colors flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5 text-slate-500" /> Refresh Log
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-100/70 text-slate-600 font-bold uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-3">Timestamp</th>
                    <th className="px-4 py-3">Version</th>
                    <th className="px-4 py-3">Push Mode State</th>
                    <th className="px-4 py-3">Admin</th>
                    <th className="px-4 py-3">Release Details / Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {updateHistory.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                        No update broadcasts recorded yet.
                      </td>
                    </tr>
                  ) : (
                    updateHistory.map((rec) => (
                      <tr key={rec.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-4 py-3 font-mono text-slate-500 whitespace-nowrap">
                          {format(new Date(rec.timestamp), 'dd MMM yyyy HH:mm:ss')}
                        </td>
                        <td className="px-4 py-3 font-black text-slate-800 font-mono">
                          v{rec.version}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2.5 py-1 text-[11px] rounded-full font-extrabold inline-flex items-center gap-1 border ${
                            rec.type === 'force_update'
                              ? 'bg-red-50 text-red-700 border-red-200'
                              : 'bg-teal-50 text-teal-700 border-teal-200'
                          }`}>
                            {rec.type === 'force_update' ? (
                              <>
                                <Zap className="w-3 h-3 text-red-600" /> Force Reload Pushed
                              </>
                            ) : (
                              <>
                                <Sparkles className="w-3 h-3 text-teal-600" /> Soft Update Banner
                              </>
                            )}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-700">
                          {rec.admin_email}
                        </td>
                        <td className="px-4 py-3 text-slate-800 font-medium">
                          {rec.message}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* User Edit Modal */}
      <Modal open={userModal} onClose={() => { if (!saving) setUserModal(false); }} title={`Edit User: ${selectedUser?.full_name}`} size="lg">
        <fieldset disabled={saving} className="space-y-6">
          {/* User Profile Section */}
          <div>
            <h3 className="text-sm font-semibold text-slate-700 mb-3 flex items-center gap-2">
              <Users className="w-4 h-4" />
              User Profile
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  value={userProfile.full_name}
                  onChange={(e) => setUserProfile({ ...userProfile, full_name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  value={userProfile.email}
                  onChange={(e) => setUserProfile({ ...userProfile, email: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Sage Agent Name</label>
                <input
                  type="text"
                  value={userProfile.sage_agent_name}
                  onChange={(e) => setUserProfile({ ...userProfile, sage_agent_name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500"
                  placeholder="Exact active Sage Agent name"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Phone</label>
                <input
                  type="tel"
                  value={userProfile.phone}
                  onChange={(e) => setUserProfile({ ...userProfile, phone: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Primary Role</label>
                <select
                  value={userProfile.role}
                  onChange={(e) => {
                    const nextRole = e.target.value as Profile['role'];
                    try {
                      const nextIds = roleIdsIncludingPrimary(nextRole, userRoles, roles);
                      setUserProfile({ ...userProfile, role: nextRole });
                      setUserRoles(nextIds);
                    } catch (error: any) { toast.error(error.message); }
                  }}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500"
                >
                  <option value="operator">Operator</option>
                  <option value="weighbridge">Weighbridge Operator</option>
                  <option value="supervisor">Supervisor</option>
                  <option value="production_manager">Production Manager</option>
                  <option value="production_officer">Production Officer (Production &amp; Formula Creation)</option>
                  <option value="warehouse_manager">Warehouse Manager</option>
                  <option value="warehouse_clerk">Warehouse Clerk</option>
                  <option value="raw_material_manager">Raw Materials Manager</option>
                  <option value="logistics">Logistics Officer</option>
                  <option value="sales_manager">Sales Manager</option>
                  <option value="merchandiser">Merchandiser (CRM &amp; Quotations)</option>
                  <option value="finance">Finance / Accountant</option>
                  <option value="finance_viewer">Finance Viewer (Read Only)</option>
                  <option value="md">Managing Director (MD)</option>
                  <option value="admin">Administrator</option>
                </select>
              </div>
            </div>
          </div>

          {/* Roles Section */}
          <div>
            <h3 className="text-sm font-semibold text-slate-700 mb-3 flex items-center gap-2">
              <Shield className="w-4 h-4" />
              Assign Roles
            </h3>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
              {roles.filter(r => r.is_active).map(role => (
                <label
                  key={role.id}
                  className={`flex items-center gap-2 p-3 rounded-lg border cursor-pointer transition-colors ${
                    userRoles.includes(role.id)
                      ? 'bg-teal-50 border-teal-300'
                      : 'bg-white border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={userRoles.includes(role.id)}
                    disabled={role.code === userProfile.role}
                    onChange={() => toggleUserRole(role.id)}
                    className="w-4 h-4 text-teal-600 rounded focus:ring-teal-500"
                  />
                  <div>
                    <p className="text-sm font-medium text-slate-700">{role.name}</p>
                    <p className="text-xs text-slate-500">{role.code}</p>
                  </div>
                </label>
              ))}
            </div>
          </div>

          {/* Branch Access Section */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-slate-700 flex items-center gap-2">
                <Building2 className="w-4 h-4" />
                Branch Access
              </h3>
              <button
                onClick={addBranchAccess}
                className="text-xs text-teal-600 hover:text-teal-700 font-medium"
              >
                + Add Branch
              </button>
            </div>
            {userBranches.length === 0 ? (
              <p className="text-sm text-slate-500 italic">No branch restrictions (access to all branches)</p>
            ) : (
              <div className="space-y-2">
                {userBranches.map((ub, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <select
                      value={ub.branch_id}
                      onChange={(e) => updateBranchAccess(ub.branch_id, 'branch_id', e.target.value)}
                      className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    >
                      {branches.map(b => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))}
                    </select>
                    <select
                      value={ub.access_level}
                      onChange={(e) => updateBranchAccess(ub.branch_id, 'access_level', e.target.value)}
                      className="w-32 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    >
                      <option value="read">Read</option>
                      <option value="write">Write</option>
                      <option value="admin">Admin</option>
                    </select>
                    <button
                      onClick={() => removeBranchAccess(ub.branch_id)}
                      className="p-2 hover:bg-red-50 rounded-lg transition-colors"
                    >
                      <Trash2 className="w-4 h-4 text-red-500" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t border-slate-200">
            <button
              onClick={() => setUserModal(false)}
              className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={saveUserRoles}
              disabled={saving}
              className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </fieldset>
      </Modal>

      {/* Role Edit Modal */}
      <Modal open={roleModal} onClose={() => setRoleModal(false)} title={selectedRole ? `Edit Role: ${selectedRole.name}` : 'Create New Role'} size="xl">
        <div className="space-y-6">
          {/* Role Details */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Role Code</label>
              <input
                type="text"
                value={roleForm.code}
                onChange={(e) => setRoleForm({ ...roleForm, code: e.target.value })}
                disabled={!!selectedRole}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20 disabled:bg-slate-50"
                placeholder="e.g., quality_manager"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Role Name</label>
              <input
                type="text"
                value={roleForm.name}
                onChange={(e) => setRoleForm({ ...roleForm, name: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                placeholder="e.g., Quality Manager"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-sm font-medium text-slate-700 mb-1">Description</label>
              <input
                type="text"
                value={roleForm.description}
                onChange={(e) => setRoleForm({ ...roleForm, description: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                placeholder="Brief description of this role"
              />
            </div>
          </div>

          {/* Permissions */}
          <div>
            <h3 className="text-sm font-semibold text-slate-700 mb-3">Permissions</h3>
            <div className="max-h-96 overflow-y-auto space-y-4 border border-slate-200 rounded-lg p-4">
              {Object.entries(permissionsByModule).map(([module, perms]) => (
                <div key={module}>
                  <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">
                    {module.replace('_', ' ')}
                  </h4>
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                    {perms.map(perm => (
                      <label
                        key={perm.id}
                        className={`flex items-center gap-2 p-2 rounded border cursor-pointer transition-colors text-sm ${
                          rolePermissions.includes(perm.id)
                            ? 'bg-teal-50 border-teal-300'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={rolePermissions.includes(perm.id)}
                          onChange={() => toggleRolePermission(perm.id)}
                          className="w-4 h-4 text-teal-600 rounded focus:ring-teal-500"
                        />
                        <span className="text-slate-700">{perm.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t border-slate-200">
            <button
              onClick={() => setRoleModal(false)}
              className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={saveRole}
              disabled={saving || !roleForm.code || !roleForm.name}
              className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
            >
              {saving ? 'Saving...' : selectedRole ? 'Update Role' : 'Create Role'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Create User Modal */}
      <Modal open={createUserModal} onClose={() => setCreateUserModal(false)} title="Create New User" size="lg">
        <div className="space-y-6">
          {/* User Details */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Full Name *</label>
              <input
                type="text"
                value={userForm.full_name}
                onChange={(e) => setUserForm({ ...userForm, full_name: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                placeholder="John Doe"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Email *</label>
              <input
                type="email"
                value={userForm.email}
                onChange={(e) => setUserForm({ ...userForm, email: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                placeholder="john@example.com"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Password *</label>
              <input
                type="password"
                value={userForm.password}
                onChange={(e) => setUserForm({ ...userForm, password: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                placeholder="••••••••"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Phone</label>
              <input
                type="tel"
                value={userForm.phone}
                onChange={(e) => setUserForm({ ...userForm, phone: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                placeholder="+1234567890"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-sm font-medium text-slate-700 mb-1">Default Role</label>
              <select
                value={userForm.role}
                onChange={(e) => setUserForm({ ...userForm, role: e.target.value as Profile['role'] })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              >
                <option value="md">Managing Director (MD)</option>
                <option value="production_manager">Production Manager</option>
                <option value="production_officer">Production Officer (Production &amp; Formula Creation)</option>
                <option value="warehouse_manager">Warehouse Manager</option>
                <option value="warehouse_clerk">Warehouse Clerk</option>
                <option value="logistics">Logistics Officer</option>
                <option value="sales_manager">Sales Manager</option>
                <option value="merchandiser">Merchandiser (CRM &amp; Quotations)</option>
                <option value="finance">Finance / Accountant (can approve GRNs)</option>
                <option value="finance_viewer">Finance Viewer (read-only)</option>
                <option value="supervisor">Supervisor</option>
                <option value="operator">Operator</option>
                <option value="weighbridge">Weighbridge Operator</option>
                <option value="admin">Administrator</option>
                <option value="raw_material_manager">Raw Materials Manager</option>
              </select>
            </div>
          </div>

          {/* Roles Section */}
          <div>
            <h3 className="text-sm font-semibold text-slate-700 mb-3 flex items-center gap-2">
              <Shield className="w-4 h-4" />
              Assign Additional Roles
            </h3>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
              {roles.filter(r => r.is_active).map(role => (
                <label
                  key={role.id}
                  className={`flex items-center gap-2 p-3 rounded-lg border cursor-pointer transition-colors ${
                    userRoles.includes(role.id)
                      ? 'bg-teal-50 border-teal-300'
                      : 'bg-white border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={userRoles.includes(role.id)}
                    onChange={() => toggleUserRole(role.id)}
                    className="w-4 h-4 text-teal-600 rounded focus:ring-teal-500"
                  />
                  <div>
                    <p className="text-sm font-medium text-slate-700">{role.name}</p>
                    <p className="text-xs text-slate-500">{role.code}</p>
                  </div>
                </label>
              ))}
            </div>
          </div>

          {/* Branch Access Section */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-slate-700 flex items-center gap-2">
                <Building2 className="w-4 h-4" />
                Branch Access
              </h3>
              <button
                onClick={addBranchAccess}
                className="text-xs text-teal-600 hover:text-teal-700 font-medium"
              >
                + Add Branch
              </button>
            </div>
            {userBranches.length === 0 ? (
              <p className="text-sm text-slate-500 italic">No branch restrictions (access to all branches)</p>
            ) : (
              <div className="space-y-2">
                {userBranches.map((ub, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <select
                      value={ub.branch_id}
                      onChange={(e) => updateBranchAccess(ub.branch_id, 'branch_id', e.target.value)}
                      className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    >
                      {branches.map(b => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))}
                    </select>
                    <select
                      value={ub.access_level}
                      onChange={(e) => updateBranchAccess(ub.branch_id, 'access_level', e.target.value)}
                      className="w-32 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    >
                      <option value="read">Read</option>
                      <option value="write">Write</option>
                      <option value="admin">Admin</option>
                    </select>
                    <button
                      onClick={() => removeBranchAccess(ub.branch_id)}
                      className="p-2 hover:bg-red-50 rounded-lg transition-colors"
                    >
                      <Trash2 className="w-4 h-4 text-red-500" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t border-slate-200">
            <button
              onClick={() => setCreateUserModal(false)}
              className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={createUser}
              disabled={saving || !userForm.email || !userForm.password || !userForm.full_name}
              className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
            >
              {saving ? 'Creating...' : 'Create User'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Delete User Modal */}
      <Modal open={deleteModal} onClose={() => setDeleteModal(false)} title="Delete User" size="sm">
        <div className="space-y-4">
          <div className="bg-red-50 border border-red-200 rounded-lg p-4">
            <p className="text-sm text-red-800">
              Are you sure you want to delete <strong>{userToDelete?.full_name}</strong>?
            </p>
            <p className="text-xs text-red-600 mt-2">
              This will remove the user profile and all associated roles and permissions. 
              The authentication account will remain in Supabase and needs to be deleted manually from the dashboard.
            </p>
          </div>
          
          <div className="flex justify-end gap-3">
            <button
              onClick={() => setDeleteModal(false)}
              className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={deleteUser}
              disabled={saving}
              className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
            >
              {saving ? 'Deleting...' : 'Delete User'}
            </button>
          </div>
        </div>
      </Modal>
      </div>
    </div>
  );
}
