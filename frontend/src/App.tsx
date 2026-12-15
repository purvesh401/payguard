import { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  RefreshCw,
  CheckCircle2,
  History,
  Building2,
  Landmark,
  Wallet,
  Percent,
  Download,
  Lock,
  Database,
  Info,
  FileSpreadsheet,
  LogOut,
  ArrowLeftRight,
  BookOpen,
  Eye,
} from 'lucide-react';
import {
  API_DOCS_URL,
  apiRequest,
  clearAuthSession,
  loadAuthSession,
  loginWithCredentials,
  saveAuthSession,
} from './api';
import {
  Account,
  Audit,
  AuthSession,
  DashboardData,
  LedgerEntry,
  Payout,
  VendorPreset,
} from './types';
import { LoginScreen } from './components/LoginScreen';
import { ReliabilityLab } from './components/ReliabilityLab';

const VENDOR_PRESETS: VendorPreset[] = [
  {
    id: 'apex',
    name: 'Apex Cloud Infrastructure Pvt Ltd',
    pan: 'AABCA1234F',
    gstin: '27AABCA1234F1Z5',
    category: 'Cloud Infrastructure & Managed Compute',
    tdsRate: 2,
    tdsSection: 'Sec 194C (Contractor)',
    defaultRef: 'INV-2026-APEX-104',
    defaultAmount: '100.03',
  },
  {
    id: 'khaitan',
    name: 'Khaitan & Co Legal Counsel',
    pan: 'KHTCO9876K',
    gstin: '27KHTCO9876K1Z9',
    category: 'Corporate Legal & Compliance Advisory',
    tdsRate: 10,
    tdsSection: 'Sec 194J (Professional / Technical)',
    defaultRef: 'INV-2026-KHT-882',
    defaultAmount: '50000.00',
  },
  {
    id: 'custom',
    name: 'Custom B2B Vendor Invoice',
    pan: 'CUSTOM9999P',
    gstin: '27CUSTOM9999P1Z1',
    category: 'General Corporate Expense',
    tdsRate: 2,
    tdsSection: 'Sec 194C (Contractor)',
    defaultRef: 'INV-2026-GEN-001',
    defaultAmount: '1250.75',
  },
];

function formatPaiseToINR(paiseStr: string | number): string {
  const num = typeof paiseStr === 'string' ? BigInt(paiseStr) : BigInt(paiseStr);
  const isNegative = num < 0n;
  const absNum = isNegative ? -num : num;
  const rupees = absNum / 100n;
  const remainder = absNum % 100n;
  const paddedRemainder = remainder.toString().padStart(2, '0');
  const formattedRupees = Number(rupees).toLocaleString('en-IN');
  return `${isNegative ? '-' : ''}₹${formattedRupees}.${paddedRemainder}`;
}

function generateUUID(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(() => loadAuthSession());
  const [checkingSession, setCheckingSession] = useState<boolean>(() => Boolean(loadAuthSession()));
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [ledgerEntries, setLedgerEntries] = useState<LedgerEntry[]>([]);
  const [audit, setAudit] = useState<Audit>({
    net_ledger_sum_paise: '0',
    total_entries: 0,
    is_balanced: true,
  });
  const [loading, setLoading] = useState(false);
  const [notification, setNotification] = useState<{
    type: 'success' | 'warn' | 'error';
    message: string;
  } | null>(null);

  // Vendor Preset & Form State
  const [selectedVendorId, setSelectedVendorId] = useState<string>('apex');
  const [billReference, setBillReference] = useState(VENDOR_PRESETS[0].defaultRef);
  const [grossRupees, setGrossRupees] = useState(VENDOR_PRESETS[0].defaultAmount);
  const [tdsRate, setTdsRate] = useState<2 | 10>(VENDOR_PRESETS[0].tdsRate);

  // Idempotency State
  const [idempotencyKey, setIdempotencyKey] = useState(generateUUID());
  const [lastExecutedKey, setLastExecutedKey] = useState<string | null>(null);

  const activeVendor = VENDOR_PRESETS.find((v) => v.id === selectedVendorId) || VENDOR_PRESETS[0];

  const handleUnauthorized = useCallback(() => {
    clearAuthSession();
    setSession(null);
    setAuthError('Your session expired or is invalid. Please sign in again.');
  }, []);

  // Verify existing localStorage token on boot via GET /api/auth/me
  useEffect(() => {
    const existing = loadAuthSession();
    if (!existing) {
      setCheckingSession(false);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const res = await apiRequest<{ user?: AuthSession['user'] }>('/api/auth/me', {
          token: existing.token,
          onUnauthorized: handleUnauthorized,
        });
        if (cancelled) return;
        if (res.ok && res.data?.user) {
          const updated: AuthSession = { token: existing.token, user: res.data.user };
          saveAuthSession(updated);
          setSession(updated);
        } else if (res.status !== 401) {
          // Non-auth transient failure: keep current stored session
          setSession(existing);
        }
      } finally {
        if (!cancelled) setCheckingSession(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [handleUnauthorized]);

  const handleLogin = async (email: string, password: string) => {
    setAuthLoading(true);
    setAuthError(null);
    try {
      const nextSession = await loginWithCredentials(email, password);
      saveAuthSession(nextSession);
      setSession(nextSession);
      setNotification(null);
    } catch (err: any) {
      setAuthError(err.message || 'Sign in failed');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = () => {
    clearAuthSession();
    setSession(null);
    setAccounts([]);
    setPayouts([]);
    setLedgerEntries([]);
    setNotification(null);
    setAuthError(null);
  };

  const handleSwitchRole = async () => {
    if (!session) return;
    const targetIsAdmin = session.user.role === 'VIEWER';
    const nextEmail = targetIsAdmin ? 'admin@payguard.dev' : 'auditor@payguard.dev';
    const nextPass = targetIsAdmin ? 'Admin@123' : 'Auditor@123';

    setAuthLoading(true);
    try {
      const nextSession = await loginWithCredentials(nextEmail, nextPass);
      saveAuthSession(nextSession);
      setSession(nextSession);
      setNotification({
        type: 'success',
        message: `Switched active session to ${nextSession.user.name} (${nextSession.user.role}).`,
      });
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message || 'Failed to switch role' });
    } finally {
      setAuthLoading(false);
    }
  };

  const handleVendorSelect = (vendorId: string) => {
    setSelectedVendorId(vendorId);
    const vendor = VENDOR_PRESETS.find((v) => v.id === vendorId);
    if (vendor) {
      setBillReference(vendor.defaultRef);
      setGrossRupees(vendor.defaultAmount);
      setTdsRate(vendor.tdsRate);
    }
  };

  const fetchDashboard = useCallback(async (): Promise<DashboardData | null> => {
    if (!session?.token) return null;
    try {
      const res = await apiRequest<DashboardData>('/api/dashboard', {
        token: session.token,
        onUnauthorized: handleUnauthorized,
      });
      if (!res.ok || !res.data) return null;
      setAccounts(res.data.accounts || []);
      setPayouts(res.data.payouts || []);
      setLedgerEntries(res.data.ledger_entries || []);
      setAudit(
        res.data.audit || { net_ledger_sum_paise: '0', total_entries: 0, is_balanced: true }
      );
      return res.data;
    } catch (err) {
      console.error(err);
      return null;
    }
  }, [session?.token, handleUnauthorized]);

  useEffect(() => {
    if (!session?.token || checkingSession) return;
    void fetchDashboard();
    const interval = setInterval(() => {
      void fetchDashboard();
    }, 4000);
    return () => clearInterval(interval);
  }, [session?.token, checkingSession, fetchDashboard]);

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center font-mono text-xs">
        Verifying FinOps session...
      </div>
    );
  }

  if (!session) {
    return <LoginScreen onLogin={handleLogin} loading={authLoading} error={authError} />;
  }

  const isAdmin = session.user.role === 'ADMIN';
  const reserveAccount = accounts.find((a) => a.account_type === 'OPERATING_RESERVE');

  // Compute live pre-settlement breakdown preview
  const grossPaisePreview = Math.round(parseFloat(grossRupees || '0') * 100);
  const tdsPaisePreview = Math.floor((grossPaisePreview * tdsRate) / 100);
  const feePaisePreview = Math.floor((grossPaisePreview * 1) / 100);
  const vendorNetPaisePreview = grossPaisePreview - tdsPaisePreview - feePaisePreview;

  const handleExecutePayout = async (reuseLastKey = false) => {
    const keyToUse = reuseLastKey && lastExecutedKey ? lastExecutedKey : idempotencyKey;
    setLoading(true);
    setNotification(null);

    try {
      const res = await apiRequest('/api/payouts', {
        method: 'POST',
        token: session.token,
        onUnauthorized: handleUnauthorized,
        body: {
          idempotencyKey: keyToUse,
          billReference,
          reserveAccountId: 1,
          vendorAccountId: 2,
          grossAmountPaise: grossPaisePreview,
          tdsRatePercent: tdsRate,
        },
      });

      if (!res.ok) {
        throw new Error(res.data?.error || 'Payout execution failed');
      }

      if (res.data?.idempotentReplay) {
        setNotification({
          type: 'warn',
          message: `Idempotent Replay Verified: Duplicate submission intercepted by UNIQUE(idempotency_key). Returned original settled payload for ${res.data.payout.bill_reference} without secondary reserve deduction.`,
        });
      } else {
        setNotification({
          type: 'success',
          message: `Settlement Disbursed: Bill ${res.data.payout.bill_reference} atomically settled. 4 balanced ledger entries appended.`,
        });
        setLastExecutedKey(keyToUse);
        setIdempotencyKey(generateUUID());
      }
      await fetchDashboard();
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message });
    } finally {
      setLoading(false);
    }
  };

  const handleReversePayout = async (id: number) => {
    setLoading(true);
    try {
      const res = await apiRequest(`/api/payouts/${id}/reverse`, {
        method: 'POST',
        token: session.token,
        onUnauthorized: handleUnauthorized,
      });
      if (!res.ok) throw new Error(res.data?.error || 'Reversal failed');
      setNotification({
        type: 'success',
        message: `Compensating Credit Note Issued: Payout #${id} reversed. 4 opposing ledger entries posted without mutating audit history.`,
      });
      await fetchDashboard();
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message });
    } finally {
      setLoading(false);
    }
  };

  const handleResetDemo = async () => {
    if (!confirm('Reset sandbox ledger and restore initial ₹5,00,000 corporate reserve?')) return;
    setLoading(true);
    try {
      const res = await apiRequest('/api/reset-demo', {
        method: 'POST',
        token: session.token,
        onUnauthorized: handleUnauthorized,
      });
      if (!res.ok) throw new Error(res.data?.error || 'Failed to reset sandbox');
      setNotification({
        type: 'success',
        message: 'Sandbox environment restored to baseline seed state.',
      });
      setLastExecutedKey(null);
      setIdempotencyKey(generateUUID());
      await fetchDashboard();
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message });
    } finally {
      setLoading(false);
    }
  };

  const exportLedgerToCSV = () => {
    if (ledgerEntries.length === 0) return;
    const headers = [
      'Entry ID',
      'Payout ID',
      'Account ID',
      'Account Name',
      'Type',
      'Amount (Paise)',
      'Amount (INR)',
      'Description',
      'Timestamp',
    ];
    const rows = ledgerEntries.map((e) => [
      e.id,
      e.payout_id,
      e.account_id,
      `"${(e.account_name || `Account #${e.account_id}`).replace(/"/g, '""')}"`,
      e.entry_type,
      e.amount_paise,
      `"${formatPaiseToINR(e.amount_paise).replace('₹', 'INR ')}"`,
      `"${e.description.replace(/"/g, '""')}"`,
      `"${e.created_at}"`,
    ]);
    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `PayGuard_Ledger_Audit_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8 font-sans">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Enterprise FinOps Header */}
        <header className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 border-b border-slate-800 pb-5">
          <div className="flex items-center gap-3.5">
            <div className="h-11 w-11 rounded-xl bg-gradient-to-br from-emerald-500/20 to-emerald-700/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 font-black text-2xl shadow-inner">
              🛡️
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-xl md:text-2xl font-bold tracking-tight text-white">
                  PayGuard Treasury Operations Console
                </h1>
                <span className="text-[10px] font-mono uppercase bg-emerald-950/80 text-emerald-400 border border-emerald-800 px-2 py-0.5 rounded font-semibold tracking-wider">
                  Enterprise FinOps Core
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Statutory B2B Vendor Settlement, Indian TDS Withholding & Double-Entry Ledger Engine
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Active User Role Badge */}
            <span
              className={`text-[11px] font-mono px-2.5 py-1.5 rounded-lg border font-semibold ${
                isAdmin
                  ? 'bg-emerald-950/60 text-emerald-300 border-emerald-700/60'
                  : 'bg-blue-950/60 text-blue-300 border-blue-700/60'
              }`}
            >
              {session.user.name} • {session.user.role}
            </span>

            {/* 1-Click Switch Role */}
            <button
              type="button"
              onClick={handleSwitchRole}
              disabled={authLoading}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-200 font-medium transition disabled:opacity-40"
              title="Instantly switch between Admin and Auditor demo sessions"
            >
              <ArrowLeftRight className="w-3.5 h-3.5 text-amber-400" />
              Switch to {isAdmin ? 'Auditor' : 'Admin'}
            </button>

            {/* OpenAPI Swagger Docs */}
            <a
              href={API_DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-200 font-medium transition"
            >
              <BookOpen className="w-3.5 h-3.5 text-blue-400" />
              API Docs
            </a>

            <button
              onClick={exportLedgerToCSV}
              disabled={ledgerEntries.length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-200 font-medium transition shadow-sm disabled:opacity-40"
              title="Download immutable ledger records as CSV for financial audit"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
              Export CSV
            </button>

            <button
              onClick={() => void fetchDashboard()}
              className="p-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300 transition"
              title="Refresh Telemetry"
            >
              <RefreshCw className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handleLogout}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-rose-950/60 hover:border-rose-700/60 text-xs text-slate-300 hover:text-rose-200 transition"
              title="Sign Out"
            >
              <LogOut className="w-3.5 h-3.5" />
              Logout
            </button>
          </div>
        </header>

        {/* Read-Only Compliance Auditor Banner */}
        {!isAdmin && (
          <div className="p-3.5 rounded-xl border border-blue-500/40 bg-blue-950/30 text-blue-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-start sm:items-center gap-2.5">
              <Eye className="w-4 h-4 text-blue-400 flex-shrink-0 mt-0.5 sm:mt-0" />
              <span>
                <strong>Compliance Auditor (VIEWER) Read-Only Mode:</strong> Write endpoints (
                <code className="font-mono text-blue-100">POST /api/payouts</code>,{' '}
                <code className="font-mono text-blue-100">/reverse</code>,{' '}
                <code className="font-mono text-blue-100">/reset-demo</code>) are enforced
                server-side with HTTP <code className="font-mono text-blue-100">403 Forbidden</code>.
                CSV export, live audit inspection, and the Reliability Lab RBAC probe remain enabled.
              </span>
            </div>
            <button
              type="button"
              onClick={handleSwitchRole}
              className="self-start sm:self-auto flex-shrink-0 px-3 py-1 rounded-lg bg-blue-600/30 hover:bg-blue-600/50 border border-blue-400/40 text-xs font-semibold text-white transition"
            >
              Switch to Admin
            </button>
          </div>
        )}

        {/* System Invariant & Ledger Health Ribbon */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* Invariant 1: Double-Entry Zero Sum */}
          <div
            className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
              audit.is_balanced
                ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-300'
                : 'bg-rose-950/40 border-rose-500 text-rose-300'
            }`}
          >
            <div className="flex items-center gap-3">
              {audit.is_balanced ? (
                <ShieldCheck className="w-5 h-5 text-emerald-400 flex-shrink-0" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-rose-400 flex-shrink-0" />
              )}
              <div>
                <div className="text-xs font-semibold flex items-center gap-1.5">
                  <span>Ledger Integrity: {audit.is_balanced ? 'BALANCED' : 'UNBALANCED'}</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-emerald-900/60 text-emerald-200 border border-emerald-700/50">
                    Σ = 0
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  Net Ledger Sum:{' '}
                  <span className="font-mono font-bold text-white">
                    {formatPaiseToINR(audit.net_ledger_sum_paise)}
                  </span>{' '}
                  ({audit.total_entries} entries)
                </p>
              </div>
            </div>
            <span title="Mathematical proof that total historical debits match credits exactly">
              <Info className="w-4 h-4 text-slate-500" />
            </span>
          </div>

          {/* Invariant 2: Integer Minor Unit Engine */}
          <div className="p-3.5 rounded-xl border bg-slate-900/80 border-slate-800 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Database className="w-5 h-5 text-blue-400 flex-shrink-0" />
              <div>
                <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <span>Storage Engine: BIGINT Minor Units</span>
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Integer paise math. Zero IEEE-754 binary floating drift.
                </p>
              </div>
            </div>
            <span title="Monetary values are stored in whole paise (₹1.00 = 100 paise), preventing IEEE-754 decimal rounding errors">
              <Info className="w-4 h-4 text-slate-500" />
            </span>
          </div>

          {/* Invariant 3: Concurrency Row Lock */}
          <div className="p-3.5 rounded-xl border bg-slate-900/80 border-slate-800 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Lock className="w-5 h-5 text-purple-400 flex-shrink-0" />
              <div>
                <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <span>Deterministic Pessimistic Locking</span>
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  `SELECT ... ORDER BY id ASC FOR UPDATE` (No Deadlocks)
                </p>
              </div>
            </div>
            <span title="Account rows are locked in strictly ascending order before evaluation, completely eliminating circular deadlocks and race conditions">
              <Info className="w-4 h-4 text-slate-500" />
            </span>
          </div>
        </div>

        {/* Notifications */}
        {notification && (
          <div
            className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-2 shadow-sm ${
              notification.type === 'success'
                ? 'bg-emerald-950/50 border-emerald-500/60 text-emerald-200'
                : notification.type === 'warn'
                ? 'bg-amber-950/50 border-amber-500/60 text-amber-200'
                : 'bg-rose-950/50 border-rose-500/60 text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
              <span>{notification.message}</span>
            </div>
            <button onClick={() => setNotification(null)} className="text-slate-400 hover:text-white ml-2">
              ✕
            </button>
          </div>
        )}

        {/* Treasury Reserve & Statutory Tax Vault Cards */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <span>Treasury Vaults & Working Capital Pools</span>
            </h2>
            <span className="text-[11px] text-slate-500 font-mono">
              Real-time PostgreSQL Settlement State
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {accounts.map((acc) => {
              const isReserve = acc.account_type === 'OPERATING_RESERVE';
              const isVendor = acc.account_type === 'VENDOR';
              const isTds = acc.account_type === 'TDS_TAX_VAULT';
              const isFee = acc.account_type === 'PLATFORM_FEE';

              return (
                <div
                  key={acc.id}
                  className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col justify-between hover:border-slate-700 transition shadow-sm"
                >
                  <div>
                    <div className="flex items-start justify-between">
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-semibold">
                        VAULT #{acc.id}
                      </span>
                      <div className="p-2 rounded-lg bg-slate-800/80 text-slate-300">
                        {isReserve && <Building2 className="w-4 h-4 text-blue-400" />}
                        {isVendor && <Wallet className="w-4 h-4 text-emerald-400" />}
                        {isTds && <Landmark className="w-4 h-4 text-amber-400" />}
                        {isFee && <Percent className="w-4 h-4 text-purple-400" />}
                      </div>
                    </div>
                    <h3 className="font-bold text-sm text-white mt-2 line-clamp-1">{acc.name}</h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {isReserve && 'Corporate Working Capital Pool'}
                      {isVendor && 'Disbursed Vendor Receivables'}
                      {isTds && 'Govt Treasury (Sec 194C / 194J Withholding)'}
                      {isFee && 'PayGuard Revenue (1.00% Margin)'}
                    </p>
                  </div>

                  <div className="mt-4 pt-3 border-t border-slate-800/80">
                    <div className="text-xl font-bold font-mono text-white">
                      {formatPaiseToINR(acc.balance_paise)}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400 flex items-center justify-between mt-1">
                      <span>{Number(acc.balance_paise).toLocaleString()} paise</span>
                      <span className="text-[10px] uppercase font-semibold text-slate-500">
                        {acc.account_type.replace('_', ' ')}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Enterprise B2B Vendor Settlement Form */}
        <section className="bg-slate-900 border border-slate-800 rounded-xl p-5 shadow-sm">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-800">
            <div>
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <Landmark className="w-4 h-4 text-emerald-400" />
                Statutory B2B Vendor Settlement Execution
                {!isAdmin && (
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-blue-950 text-blue-300 border border-blue-800">
                    READ-ONLY (ADMIN REQUIRED)
                  </span>
                )}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Atomic 3-way split transaction: Gross Invoice → TDS Statutory Vault + Platform Fee +
                Vendor Net (Penny-Remainder Protected).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-mono text-slate-400 bg-slate-950 border border-slate-800 px-2.5 py-1 rounded-md">
                Sec 194C (2%) | Sec 194J (10%)
              </span>
            </div>
          </div>

          {/* Vendor Preset Selector */}
          <div className="mb-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 mb-1.5">
              <label className="text-xs font-semibold text-slate-300">
                Select B2B Vendor Profile (Indian Corporate Entity)
              </label>
              <span className="text-[11px] text-emerald-400 font-medium">
                Category: {activeVendor.category} (GSTIN: {activeVendor.gstin})
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {VENDOR_PRESETS.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => handleVendorSelect(v.id)}
                  className={`text-left p-3 rounded-lg border text-xs transition ${
                    selectedVendorId === v.id
                      ? 'bg-emerald-950/40 border-emerald-500 text-white shadow-sm'
                      : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="font-semibold line-clamp-1">{v.name}</div>
                  <div className="text-[11px] text-slate-400 mt-1 flex items-center justify-between">
                    <span>
                      PAN: <span className="font-mono text-slate-300">{v.pan}</span>
                    </span>
                    <span className="font-mono text-emerald-400 font-medium">{v.tdsSection}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Input Fields */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">
                Bill Reference ID
              </label>
              <input
                type="text"
                value={billReference}
                onChange={(e) => setBillReference(e.target.value)}
                disabled={!isAdmin}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-emerald-500 disabled:opacity-50"
              />
            </div>

            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">
                Gross Invoice Amount (₹){' '}
                <span className="text-emerald-400 text-[10px]">(Try odd primes e.g. 100.03)</span>
              </label>
              <input
                type="number"
                step="0.01"
                value={grossRupees}
                onChange={(e) => setGrossRupees(e.target.value)}
                disabled={!isAdmin}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-emerald-500 disabled:opacity-50"
              />
            </div>

            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">
                Statutory TDS Category
              </label>
              <select
                value={tdsRate}
                onChange={(e) => setTdsRate(Number(e.target.value) as 2 | 10)}
                disabled={!isAdmin}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-emerald-500 disabled:opacity-50"
              >
                <option value={2}>2% — Sec 194C (Contractor & Cloud Compute)</option>
                <option value={10}>10% — Sec 194J (Professional & Legal Retainer)</option>
              </select>
            </div>

            <div className="flex flex-col justify-end">
              <button
                onClick={() => void handleExecutePayout(false)}
                disabled={loading || !isAdmin}
                title={
                  !isAdmin
                    ? 'Disbursement blocked for VIEWER role (use Reliability Lab RBAC probe to inspect server 403)'
                    : 'Execute atomic 3-way split settlement'
                }
                className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 transition shadow-lg shadow-emerald-950"
              >
                <CheckCircle2 className="w-4 h-4" />
                {isAdmin ? 'Approve & Disburse Settlement' : 'Read-Only (ADMIN Required)'}
              </button>
            </div>
          </div>

          {/* Live Mathematical 3-Way Split Breakdown */}
          <div className="mt-4 pt-3 border-t border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
            <div className="p-3 rounded-lg bg-slate-950/80 border border-slate-800">
              <span className="text-slate-400 block text-[10px] font-semibold">
                1. GROSS INVOICE DEBIT
              </span>
              <span className="text-white font-bold text-sm">
                {formatPaiseToINR(grossPaisePreview)}
              </span>
              <span className="text-slate-500 block text-[10px]">{grossPaisePreview} paise</span>
            </div>
            <div className="p-3 rounded-lg bg-slate-950/80 border border-slate-800">
              <span className="text-amber-400 block text-[10px] font-semibold">
                2. LESS TDS WITHHELD ({tdsRate}%)
              </span>
              <span className="text-white font-bold text-sm">
                {formatPaiseToINR(tdsPaisePreview)}
              </span>
              <span className="text-slate-500 block text-[10px]">{tdsPaisePreview} paise</span>
            </div>
            <div className="p-3 rounded-lg bg-slate-950/80 border border-slate-800">
              <span className="text-purple-400 block text-[10px] font-semibold">
                3. LESS PLATFORM FEE (1.00%)
              </span>
              <span className="text-white font-bold text-sm">
                {formatPaiseToINR(feePaisePreview)}
              </span>
              <span className="text-slate-500 block text-[10px]">{feePaisePreview} paise</span>
            </div>
            <div className="p-3 rounded-lg bg-slate-950/80 border border-emerald-900/50 bg-emerald-950/10">
              <span className="text-emerald-400 block text-[10px] font-semibold">
                4. NET VENDOR CREDIT (REMAINDER)
              </span>
              <span className="text-emerald-300 font-bold text-sm">
                {formatPaiseToINR(vendorNetPaisePreview)}
              </span>
              <span className="text-slate-500 block text-[10px]">
                {vendorNetPaisePreview} paise
              </span>
            </div>
          </div>
          <div className="mt-2 text-right text-[11px] font-mono text-slate-500">
            Invariant: (-{grossPaisePreview}) + {vendorNetPaisePreview} + {tdsPaisePreview} +{' '}
            {feePaisePreview} = 0 paise (Zero-Loss Guarantee)
          </div>
        </section>

        {/* Collapsible Backend Reliability Lab */}
        <ReliabilityLab
          token={session.token}
          userRole={session.user.role}
          reserveBalancePaise={reserveAccount?.balance_paise || '0'}
          idempotencyKey={idempotencyKey}
          lastExecutedKey={lastExecutedKey}
          onRegenerateKey={() => setIdempotencyKey(generateUUID())}
          onReplayLastKey={() => void handleExecutePayout(true)}
          onResetDemo={() => void handleResetDemo()}
          onRefreshDashboard={fetchDashboard}
          onUnauthorized={handleUnauthorized}
          generateUUID={generateUUID}
          globalLoading={loading}
        />

        {/* Settled Payouts Table */}
        <section className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-sm">
          <div className="p-4 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <History className="w-4 h-4 text-blue-400" />
              Settled Vendor Payouts & Compensating Reversals
            </h2>
            <span className="text-xs text-slate-400 font-mono">{payouts.length} Transactions</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-4">ID</th>
                  <th className="py-2.5 px-4">Bill Ref</th>
                  <th className="py-2.5 px-4">Gross Invoice</th>
                  <th className="py-2.5 px-4">Vendor Net</th>
                  <th className="py-2.5 px-4">TDS Withheld</th>
                  <th className="py-2.5 px-4">Platform Margin</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Actor / Audit</th>
                  <th className="py-2.5 px-4 text-right">Audit Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-300">
                {payouts.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-slate-500">
                      No vendor settlements recorded. Execute a settlement above.
                    </td>
                  </tr>
                ) : (
                  payouts.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-800/30 transition">
                      <td className="py-2.5 px-4 font-bold text-white">#{p.id}</td>
                      <td className="py-2.5 px-4 text-slate-200">{p.bill_reference}</td>
                      <td className="py-2.5 px-4 font-bold text-white">
                        {formatPaiseToINR(p.gross_amount_paise)}
                      </td>
                      <td className="py-2.5 px-4 text-emerald-400 font-bold">
                        {formatPaiseToINR(p.vendor_net_paise)}
                      </td>
                      <td className="py-2.5 px-4 text-amber-400">
                        {formatPaiseToINR(p.tds_paise)}{' '}
                        <span className="text-[10px] text-slate-500">({p.tds_rate_percent}%)</span>
                      </td>
                      <td className="py-2.5 px-4 text-purple-400">
                        {formatPaiseToINR(p.fee_paise)}
                      </td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            p.status === 'SETTLED'
                              ? 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                              : 'bg-rose-950 text-rose-400 border border-rose-800'
                          }`}
                        >
                          {p.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-[11px] font-sans">
                        <div className="text-slate-300">
                          Init:{' '}
                          <span className="text-white font-medium">
                            {p.initiated_by_name || 'System'}
                          </span>
                        </div>
                        {p.status === 'REVERSED' && (
                          <div className="text-rose-400 mt-0.5">
                            Rev:{' '}
                            <span className="font-medium">{p.reversed_by_name || 'System'}</span>
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        {p.status === 'SETTLED' ? (
                          <button
                            onClick={() => void handleReversePayout(p.id)}
                            disabled={loading || !isAdmin}
                            className="px-2.5 py-1 rounded bg-rose-950/80 hover:bg-rose-900 disabled:opacity-40 border border-rose-800 text-rose-300 text-[11px] transition"
                            title={
                              !isAdmin
                                ? 'Admin role required to issue compensating credit note'
                                : 'Issues 4 opposing compensating entries without deleting historical rows'
                            }
                          >
                            {isAdmin ? 'Issue Credit Note' : 'ADMIN Only'}
                          </button>
                        ) : (
                          <span className="text-[10px] text-slate-500 italic">
                            Reversed via Credit Note
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Immutable Double-Entry Ledger Audit Trail */}
        <section className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-sm">
          <div className="p-4 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <Landmark className="w-4 h-4 text-emerald-400" />
                Immutable Double-Entry Ledger Audit Trail
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Append-only financial journal. Signed values: DEBIT (-paise), CREDIT (+paise).
                Guaranteed Σ = 0.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-xs font-mono text-emerald-400 bg-emerald-950/60 border border-emerald-800 px-2.5 py-1 rounded">
                Net Balance: {audit.net_ledger_sum_paise} paise
              </span>
              <button
                onClick={exportLedgerToCSV}
                disabled={ledgerEntries.length === 0}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-xs text-slate-200 transition disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5 text-emerald-400" />
                Export CSV
              </button>
            </div>
          </div>

          <div className="overflow-x-auto max-h-96">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800 sticky top-0 z-10">
                <tr>
                  <th className="py-2.5 px-4">Entry ID</th>
                  <th className="py-2.5 px-4">Payout Ref</th>
                  <th className="py-2.5 px-4">Account Name</th>
                  <th className="py-2.5 px-4">Entry Type</th>
                  <th className="py-2.5 px-4">Amount (Paise)</th>
                  <th className="py-2.5 px-4">Amount (INR)</th>
                  <th className="py-2.5 px-4">Audit Description</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-300">
                {ledgerEntries.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500">
                      No ledger journal entries recorded yet.
                    </td>
                  </tr>
                ) : (
                  ledgerEntries.map((e) => {
                    const isDebit = e.entry_type === 'DEBIT';
                    return (
                      <tr key={e.id} className="hover:bg-slate-800/30 transition">
                        <td className="py-2 px-4 text-slate-500 font-bold">#{e.id}</td>
                        <td className="py-2 px-4 text-blue-400 font-medium">
                          Payout #{e.payout_id}
                        </td>
                        <td className="py-2 px-4 text-white font-medium">
                          {e.account_name || `Vault #${e.account_id}`}
                        </td>
                        <td className="py-2 px-4">
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              isDebit
                                ? 'bg-rose-950 text-rose-400 border border-rose-800'
                                : 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                            }`}
                          >
                            {isDebit ? (
                              <ArrowDownRight className="w-3 h-3" />
                            ) : (
                              <ArrowUpRight className="w-3 h-3" />
                            )}
                            {e.entry_type}
                          </span>
                        </td>
                        <td
                          className={`py-2 px-4 font-bold ${
                            isDebit ? 'text-rose-400' : 'text-emerald-400'
                          }`}
                        >
                          {e.amount_paise}
                        </td>
                        <td
                          className={`py-2 px-4 font-bold ${
                            isDebit ? 'text-rose-400' : 'text-emerald-400'
                          }`}
                        >
                          {formatPaiseToINR(e.amount_paise)}
                        </td>
                        <td className="py-2 px-4 text-slate-400">{e.description}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
