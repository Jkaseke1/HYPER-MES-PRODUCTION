import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';

export interface ActiveMerchandiser {
  id: string;
  username: string;
  full_name: string;
  phone?: string;
  branch?: string;
  last_active_at?: string;
}

const SESSION_KEY = 'hyperfeeds_active_merchandiser_v1';
const DIRECTORY_CACHE_KEY = 'hyperfeeds_merchandiser_directory_v1';
const EVENT_NAME = 'hyperfeeds-merchandiser-changed';

export function isSharedCrmMerchandiserAccount(email?: string | null, role?: string | null): boolean {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanRole = String(role || '').trim().toLowerCase();
  return cleanEmail === 'crm@hyperfeeds.co.zw' || cleanRole === 'merchandiser';
}

export function formatMerchandiserLabel(m: ActiveMerchandiser | null): string | null {
  if (!m) return null;
  return `${m.full_name} (@${m.username})`;
}

export function getStoredMerchandiser(): ActiveMerchandiser | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.username && parsed?.full_name) return parsed as ActiveMerchandiser;
  } catch {
    // ignore storage errors
  }
  return null;
}

export function setStoredMerchandiser(m: ActiveMerchandiser | null): void {
  try {
    if (m) sessionStorage.setItem(SESSION_KEY, JSON.stringify(m));
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: m }));
}

export function useActiveMerchandiser() {
  const { user, profile } = useAuth();
  const requiresGate = isSharedCrmMerchandiserAccount(user?.email || profile?.email, profile?.role);
  const [active, setActive] = useState<ActiveMerchandiser | null>(() => getStoredMerchandiser());

  useEffect(() => {
    const handler = () => setActive(getStoredMerchandiser());
    window.addEventListener(EVENT_NAME, handler);
    return () => window.removeEventListener(EVENT_NAME, handler);
  }, []);

  return {
    requiresGate,
    activeMerchandiser: requiresGate ? active : null,
    activeMerchandiserLabel: requiresGate ? formatMerchandiserLabel(active) : null,
    setActiveMerchandiser: setStoredMerchandiser,
  };
}

export default function MerchandiserIdentityGate() {
  const { user, profile } = useAuth();
  const { requiresGate, activeMerchandiser, setActiveMerchandiser } = useActiveMerchandiser();

  const [directory, setDirectory] = useState<ActiveMerchandiser[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(DIRECTORY_CACHE_KEY) || '[]');
    } catch {
      return [];
    }
  });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [mode, setMode] = useState<'select' | 'create'>('select');
  const [search, setSearch] = useState('');

  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [phone, setPhone] = useState('');
  const [branch, setBranch] = useState('');

  const loadDirectory = useCallback(async () => {
    if (!requiresGate) return;
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('crm_merchandiser_identities')
        .select('id, username, full_name, phone, branch, last_active_at')
        .eq('is_active', true)
        .order('full_name', { ascending: true });
      if (!error && data) {
        const list = data as ActiveMerchandiser[];
        setDirectory(list);
        try {
          localStorage.setItem(DIRECTORY_CACHE_KEY, JSON.stringify(list));
        } catch {
          // ignore
        }
        if (list.length === 0) setMode('create');
      }
    } catch {
      // keep cached directory
    } finally {
      setLoading(false);
    }
  }, [requiresGate]);

  useEffect(() => {
    if (requiresGate) void loadDirectory();
  }, [requiresGate, loadDirectory]);

  const filteredDirectory = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return directory;
    return directory.filter(
      (d) =>
        d.full_name.toLowerCase().includes(q) ||
        d.username.toLowerCase().includes(q) ||
        String(d.branch || '').toLowerCase().includes(q)
    );
  }, [directory, search]);

  if (!requiresGate) return null;

  const isModalOpen = !activeMerchandiser || manualOpen;

  async function handleSelectIdentity(item: ActiveMerchandiser) {
    setActiveMerchandiser(item);
    setManualOpen(false);
    toast.success(`Signed in as ${item.full_name} (@${item.username})`);
    try {
      await supabase
        .from('crm_merchandiser_identities')
        .update({ last_active_at: new Date().toISOString() })
        .eq('id', item.id);
    } catch {
      // non-blocking
    }
  }

  async function handleCreateIdentity(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = fullName.trim();
    const cleanUser = username.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
    if (cleanName.length < 2) {
      toast.error('Please enter your Full Name');
      return;
    }
    if (!/^[a-z0-9._-]{3,24}$/.test(cleanUser)) {
      toast.error('Username must be 3–24 characters (letters, numbers, dots, hyphens, or underscores)');
      return;
    }

    setSaving(true);
    try {
      const { data, error } = await supabase
        .from('crm_merchandiser_identities')
        .insert({
          username: cleanUser,
          full_name: cleanName,
          phone: phone.trim(),
          branch: branch.trim(),
          shared_email: String(user?.email || profile?.email || 'crm@hyperfeeds.co.zw').toLowerCase(),
          is_active: true,
          last_active_at: new Date().toISOString(),
        })
        .select('id, username, full_name, phone, branch, last_active_at')
        .single();

      if (error) {
        if (error.message.toLowerCase().includes('duplicate') || error.code === '23505') {
          toast.error(`Username "@${cleanUser}" already exists — select it under "Select Your Username" or pick another.`);
          setSaving(false);
          return;
        }
        throw error;
      }

      const created = data as ActiveMerchandiser;
      const nextDir = [...directory, created].sort((a, b) => a.full_name.localeCompare(b.full_name));
      setDirectory(nextDir);
      try {
        localStorage.setItem(DIRECTORY_CACHE_KEY, JSON.stringify(nextDir));
      } catch {
        // ignore
      }
      setActiveMerchandiser(created);
      setManualOpen(false);
      setFullName('');
      setUsername('');
      setPhone('');
      setBranch('');
      toast.success(`Welcome ${created.full_name} (@${created.username}) — your CRM & Quotations are now tracked under your name!`);
    } catch (err: any) {
      // Fallback to local identity if migration hasn't been executed yet
      const fallback: ActiveMerchandiser = {
        id: `local-${Date.now()}`,
        username: cleanUser,
        full_name: cleanName,
        phone: phone.trim(),
        branch: branch.trim(),
        last_active_at: new Date().toISOString(),
      };
      const nextDir = [...directory.filter((d) => d.username !== cleanUser), fallback];
      setDirectory(nextDir);
      try {
        localStorage.setItem(DIRECTORY_CACHE_KEY, JSON.stringify(nextDir));
      } catch {
        // ignore
      }
      setActiveMerchandiser(fallback);
      setManualOpen(false);
      toast.success(`Active as ${fallback.full_name} (@${fallback.username}) (local fallback — run SQL migration for cloud sync)`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {/* Slim Active Merchandiser Strip inside CRM & Quotations */}
      {activeMerchandiser && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-teal-200 bg-gradient-to-r from-teal-50 via-white to-slate-50 px-4 py-2.5 shadow-2xs">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-teal-600 text-xs font-black text-white">
              {activeMerchandiser.full_name
                .split(/\s+/)
                .map((p) => p[0])
                .join('')
                .slice(0, 2)
                .toUpperCase()}
            </span>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-teal-700">
                Active Merchandiser · Shared CRM Account ({user?.email || 'crm@hyperfeeds.co.zw'})
              </p>
              <p className="text-xs font-extrabold text-slate-900">
                {activeMerchandiser.full_name}{' '}
                <span className="font-mono text-teal-700">@{activeMerchandiser.username}</span>
                {activeMerchandiser.branch ? (
                  <span className="ml-2 text-[11px] font-medium text-slate-500">· {activeMerchandiser.branch}</span>
                ) : null}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setMode('select');
              setManualOpen(true);
              void loadDirectory();
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-teal-300 bg-white px-3 py-1.5 text-xs font-bold text-teal-800 transition hover:bg-teal-600 hover:text-white"
          >
            <Users className="h-3.5 w-3.5" /> Switch / New Username
          </button>
        </div>
      )}

      {/* Merchandiser Identity Popup Dashboard */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-labelledby="merchandiser-gate-title"
        >
          <div className="w-full max-w-2xl overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
            {/* Sleek Executive Header */}
            <div className="relative overflow-hidden bg-gradient-to-r from-[#0a1829] via-[#0e223a] to-[#0a1d30] px-6 py-5 text-white">
              <div className="pointer-events-none absolute -right-16 -top-16 h-44 w-44 rounded-full bg-teal-500/15 blur-3xl" />
              <div className="relative flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-teal-400/30 bg-teal-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest text-teal-200">
                    <ShieldCheck className="h-3 w-3" /> Hyperfeeds CRM · Merchandiser Identification
                  </div>
                  <h2 id="merchandiser-gate-title" className="mt-1.5 text-xl font-extrabold tracking-tight">
                    Who is using CRM right now?
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-300">
                    Select your Merchandiser Username or create yours below so every quotation &amp; CRM record under{' '}
                    <span className="font-mono text-teal-200">{user?.email || 'crm@hyperfeeds.co.zw'}</span> is traced to you.
                  </p>
                </div>
                {activeMerchandiser && (
                  <button
                    type="button"
                    onClick={() => setManualOpen(false)}
                    className="rounded-xl border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-bold text-white hover:bg-white/20"
                  >
                    Close
                  </button>
                )}
              </div>
            </div>

            {/* Mode Switcher */}
            <div className="border-b border-slate-200 bg-slate-50 px-6 py-3 flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-xl bg-slate-200/70 p-1">
                <button
                  type="button"
                  onClick={() => setMode('select')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                    mode === 'select' ? 'bg-[#0a1829] text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <UserCheck className="h-3.5 w-3.5" /> Select Your Username ({directory.length})
                </button>
                <button
                  type="button"
                  onClick={() => setMode('create')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                    mode === 'create' ? 'bg-teal-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <UserPlus className="h-3.5 w-3.5" /> Create New Username
                </button>
              </div>

              {mode === 'select' && (
                <button
                  type="button"
                  onClick={() => void loadDirectory()}
                  disabled={loading}
                  className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-teal-700"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
                </button>
              )}
            </div>

            <div className="p-6">
              {mode === 'select' ? (
                <div className="space-y-4">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search your name, @username, or branch..."
                      className="w-full rounded-xl border border-slate-200 bg-slate-50/80 pl-10 pr-3 py-2.5 text-xs font-medium outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/15"
                    />
                  </div>

                  {filteredDirectory.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/60 p-8 text-center">
                      <UserPlus className="mx-auto h-8 w-8 text-teal-600" />
                      <p className="mt-2 text-sm font-extrabold text-slate-800">No Merchandiser Username found</p>
                      <p className="mt-1 text-xs text-slate-500">
                        First time here? Create your personal Merchandiser Username with your Full Name.
                      </p>
                      <button
                        type="button"
                        onClick={() => setMode('create')}
                        className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-teal-700"
                      >
                        <UserPlus className="h-3.5 w-3.5" /> Create My Username
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-72 overflow-y-auto pr-1">
                      {filteredDirectory.map((item) => {
                        const isCurrent = activeMerchandiser?.username === item.username;
                        const initials = item.full_name
                          .split(/\s+/)
                          .map((p) => p[0])
                          .join('')
                          .slice(0, 2)
                          .toUpperCase();
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => void handleSelectIdentity(item)}
                            className={`flex items-center justify-between gap-3 rounded-2xl border p-3.5 text-left transition ${
                              isCurrent
                                ? 'border-teal-500 bg-teal-50/80 ring-2 ring-teal-500/20'
                                : 'border-slate-200 bg-white hover:border-teal-400 hover:bg-slate-50'
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0a1829] text-xs font-black text-teal-300">
                                {initials}
                              </span>
                              <div className="min-w-0">
                                <p className="truncate text-sm font-extrabold text-slate-900">{item.full_name}</p>
                                <p className="truncate font-mono text-xs font-bold text-teal-700">@{item.username}</p>
                                {item.branch && (
                                  <p className="truncate text-[11px] text-slate-400">{item.branch}</p>
                                )}
                              </div>
                            </div>
                            <CheckCircle2
                              className={`h-5 w-5 shrink-0 ${isCurrent ? 'text-teal-600' : 'text-slate-300'}`}
                            />
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <form onSubmit={handleCreateIdentity} className="space-y-4 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1.5">Full Name *</label>
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="e.g. Tawanda Moyo"
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/15"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1.5">Personal Username *</label>
                      <input
                        type="text"
                        required
                        value={username}
                        onChange={(e) => setUsername(e.target.value.replace(/\s+/g, '').toLowerCase())}
                        placeholder="e.g. tawanda.moyo"
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 font-mono text-sm font-bold text-teal-800 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/15"
                      />
                      <p className="mt-1 text-[11px] text-slate-400">3–24 chars, lowercase, no spaces</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1.5">Phone (Optional)</label>
                      <input
                        type="text"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="e.g. 0772 123 456"
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-xs outline-none focus:border-teal-600"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1.5">Territory / Branch (Optional)</label>
                      <input
                        type="text"
                        value={branch}
                        onChange={(e) => setBranch(e.target.value)}
                        placeholder="e.g. Harare / Mutare / Bulawayo"
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-xs outline-none focus:border-teal-600"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2.5 pt-2">
                    {directory.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setMode('select')}
                        className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                      >
                        Back to List
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-5 py-2.5 text-xs font-extrabold text-white shadow-sm hover:bg-teal-700 disabled:opacity-60"
                    >
                      {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                      Save Username &amp; Enter CRM
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
