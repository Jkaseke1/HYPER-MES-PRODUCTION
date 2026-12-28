import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  KeyRound,
  Loader2,
  ShieldCheck,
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

const STORAGE_KEY = 'hyperfeeds_active_merchandiser_v1';
const LEGACY_DIRECTORY_CACHE_KEY = 'hyperfeeds_merchandiser_directory_v1';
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
    const raw = localStorage.getItem(STORAGE_KEY) || sessionStorage.getItem(STORAGE_KEY);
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
    localStorage.removeItem(LEGACY_DIRECTORY_CACHE_KEY);
    if (m) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(m));
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(m));
    } else {
      localStorage.removeItem(STORAGE_KEY);
      sessionStorage.removeItem(STORAGE_KEY);
    }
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

  const [saving, setSaving] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [mode, setMode] = useState<'create' | 'existing'>('create');

  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [phone, setPhone] = useState('');
  const [branch, setBranch] = useState('');
  const [existingUsername, setExistingUsername] = useState('');

  useEffect(() => {
    try {
      localStorage.removeItem(LEGACY_DIRECTORY_CACHE_KEY);
    } catch {
      // ignore
    }
  }, []);

  if (!requiresGate) return null;

  const isModalOpen = !activeMerchandiser || manualOpen;

  async function handleContinueWithExisting(e: React.FormEvent) {
    e.preventDefault();
    const cleanUser = existingUsername.trim().toLowerCase().replace(/^@+/, '').replace(/[^a-z0-9._-]/g, '');
    if (!cleanUser) {
      toast.error('Please enter your username');
      return;
    }

    setLookingUp(true);
    try {
      const { data, error } = await supabase
        .from('crm_merchandiser_identities')
        .select('id, username, full_name, phone, branch, last_active_at')
        .eq('is_active', true)
        .eq('username', cleanUser)
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        toast.error(`Username "@${cleanUser}" was not found. Switch to "Create Username" if this is your first time.`);
        return;
      }

      const found = data as ActiveMerchandiser;
      setActiveMerchandiser(found);
      setManualOpen(false);
      setExistingUsername('');
      toast.success(`Welcome back, ${found.full_name} (@${found.username})`);

      try {
        await supabase
          .from('crm_merchandiser_identities')
          .update({ last_active_at: new Date().toISOString() })
          .eq('id', found.id);
      } catch {
        // non-blocking
      }
    } catch (err: any) {
      toast.error(err?.message || 'Unable to verify username right now. Please try again.');
    } finally {
      setLookingUp(false);
    }
  }

  async function handleCreateIdentity(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = fullName.trim();
    const cleanUser = username.trim().toLowerCase().replace(/^@+/, '').replace(/[^a-z0-9._-]/g, '');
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
          toast.error(`Username "@${cleanUser}" is already registered — use "Already Registered?" to sign in with it, or pick another username.`);
          setSaving(false);
          return;
        }
        throw error;
      }

      const created = data as ActiveMerchandiser;
      setActiveMerchandiser(created);
      setManualOpen(false);
      setFullName('');
      setUsername('');
      setPhone('');
      setBranch('');
      toast.success(`Welcome ${created.full_name} (@${created.username}) — you're ready to raise quotations!`);
    } catch (err: any) {
      const fallback: ActiveMerchandiser = {
        id: `local-${Date.now()}`,
        username: cleanUser,
        full_name: cleanName,
        phone: phone.trim(),
        branch: branch.trim(),
        last_active_at: new Date().toISOString(),
      };
      setActiveMerchandiser(fallback);
      setManualOpen(false);
      toast.success(`Active as ${fallback.full_name} (@${fallback.username})`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {/* Slim Active Merchandiser Strip inside Quotations */}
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
                Active Sales Rep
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
              setMode('existing');
              setManualOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-teal-300 bg-white px-3 py-1.5 text-xs font-bold text-teal-800 transition hover:bg-teal-600 hover:text-white"
          >
            <Users className="h-3.5 w-3.5" /> Switch / Register Username
          </button>
        </div>
      )}

      {/* Merchandiser Username Registration Popup */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-labelledby="merchandiser-gate-title"
        >
          <div className="w-full max-w-lg overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
            {/* Clean Header */}
            <div className="relative overflow-hidden bg-gradient-to-r from-[#0a1829] via-[#0e223a] to-[#0a1d30] px-6 py-5 text-white">
              <div className="pointer-events-none absolute -right-16 -top-16 h-44 w-44 rounded-full bg-teal-500/15 blur-3xl" />
              <div className="relative flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-teal-400/30 bg-teal-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest text-teal-200">
                    <ShieldCheck className="h-3 w-3" /> Hyperfeeds Quotations
                  </div>
                  <h2 id="merchandiser-gate-title" className="mt-1.5 text-xl font-extrabold tracking-tight">
                    {mode === 'create' ? 'Register Your Username' : 'Enter Your Username'}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-300">
                    {mode === 'create'
                      ? 'Set up your personal username so all quotations you raise are linked to you.'
                      : 'Already registered? Type your personal username below to open your quotations.'}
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
            <div className="border-b border-slate-200 bg-slate-50 px-6 py-3 flex items-center justify-between gap-2">
              <div className="inline-flex rounded-xl bg-slate-200/70 p-1 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={() => setMode('create')}
                  className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                    mode === 'create' ? 'bg-teal-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <UserPlus className="h-3.5 w-3.5" /> Create Username
                </button>
                <button
                  type="button"
                  onClick={() => setMode('existing')}
                  className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                    mode === 'existing' ? 'bg-[#0a1829] text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <KeyRound className="h-3.5 w-3.5" /> Already Registered?
                </button>
              </div>
            </div>

            <div className="p-6">
              {mode === 'create' ? (
                <form onSubmit={handleCreateIdentity} className="space-y-4 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1.5">Full Name *</label>
                      <input
                        type="text"
                        required
                        autoFocus
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="e.g. Esnat Nzimba"
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/15"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1.5">Username *</label>
                      <input
                        type="text"
                        required
                        value={username}
                        onChange={(e) => setUsername(e.target.value.replace(/\s+/g, '').toLowerCase())}
                        placeholder="e.g. esnat.nzimba"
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
                      <label className="block font-bold text-slate-700 mb-1.5">Branch / Territory (Optional)</label>
                      <input
                        type="text"
                        value={branch}
                        onChange={(e) => setBranch(e.target.value)}
                        placeholder="e.g. Harare / Mutare / Bulawayo"
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-xs outline-none focus:border-teal-600"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end pt-2">
                    <button
                      type="submit"
                      disabled={saving}
                      className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-teal-600 px-5 py-2.5 text-xs font-extrabold text-white shadow-sm hover:bg-teal-700 disabled:opacity-60"
                    >
                      {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                      Save Username &amp; Open Quotations
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleContinueWithExisting} className="space-y-4 text-xs">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1.5">Your Registered Username *</label>
                    <input
                      type="text"
                      required
                      autoFocus
                      value={existingUsername}
                      onChange={(e) => setExistingUsername(e.target.value.replace(/\s+/g, '').toLowerCase())}
                      placeholder="e.g. esnat.nzimba"
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 font-mono text-sm font-bold text-teal-800 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/15"
                    />
                    <p className="mt-1.5 text-[11px] text-slate-500">
                      Enter the username you created earlier to access your quotations.
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={() => setMode('create')}
                      className="text-xs font-bold text-teal-700 hover:underline"
                    >
                      New here? Create username
                    </button>
                    <button
                      type="submit"
                      disabled={lookingUp}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#0a1829] px-5 py-2.5 text-xs font-extrabold text-white shadow-sm hover:bg-[#132944] disabled:opacity-60"
                    >
                      {lookingUp ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                      Continue to Quotations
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
