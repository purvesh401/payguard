import { useState, useEffect } from 'react';
import { 
  ShieldCheck, AlertTriangle, ArrowDownRight, ArrowUpRight, 
  RotateCcw, RefreshCw, Send, CheckCircle2, History,
  Building2, Landmark, Wallet, Percent
} from 'lucide-react';

interface Account {
  id: number;
  name: string;
  account_type: string;
  balance_paise: string;
}

interface Payout {
  id: number;
  idempotency_key: string;
  bill_reference: string;
  gross_amount_paise: string;
  vendor_net_paise: string;
  tds_paise: string;
  fee_paise: string;
  tds_rate_percent: number;
  status: 'SETTLED' | 'REVERSED';
  created_at: string;
}

interface LedgerEntry {
  id: number;
  payout_id: number;
  account_id: number;
  account_name?: string;
  entry_type: 'DEBIT' | 'CREDIT';
  amount_paise: string;
  description: string;
  created_at: string;
}

interface Audit {
  net_ledger_sum_paise: string;
  total_entries: number;
  is_balanced: boolean;
}

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

function formatPaiseToINR(paiseStr: string | number): string {
  const num = typeof paiseStr === 'string' ? BigInt(paiseStr) : BigInt(paiseStr);
  const isNegative = num < 0n;
  const absNum = isNegative ? -num : num;
  const rupees = absNum / 100n;
  const remainder = absNum % 100n;
  const paddedRemainder = remainder.toString().padStart(2, '0');
  
  // Format with Indian numbering system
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
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [ledgerEntries, setLedgerEntries] = useState<LedgerEntry[]>([]);
  const [audit, setAudit] = useState<Audit>({ net_ledger_sum_paise: '0', total_entries: 0, is_balanced: true });
  const [loading, setLoading] = useState(false);
  const [notification, setNotification] = useState<{ type: 'success' | 'warn' | 'error'; message: string } | null>(null);

  // Form State
  const [billReference, setBillReference] = useState('INV-2026-104');
  const [grossRupees, setGrossRupees] = useState('100.03');
  const [tdsRate, setTdsRate] = useState<2 | 10>(2);
  const [idempotencyKey, setIdempotencyKey] = useState(generateUUID());
  const [lastExecutedKey, setLastExecutedKey] = useState<string | null>(null);

  const fetchDashboard = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/dashboard`);
      if (!res.ok) throw new Error('Failed to load dashboard');
      const data = await res.json();
      setAccounts(data.accounts || []);
      setPayouts(data.payouts || []);
      setLedgerEntries(data.ledger_entries || []);
      setAudit(data.audit || { net_ledger_sum_paise: '0', total_entries: 0, is_balanced: true });
    } catch (err: any) {
      console.error(err);
    }
  };

  useEffect(() => {
    fetchDashboard();
    const interval = setInterval(fetchDashboard, 4000);
    return () => clearInterval(interval);
  }, []);

  // Compute live breakdown preview
  const grossPaisePreview = Math.round(parseFloat(grossRupees || '0') * 100);
  const tdsPaisePreview = Math.floor((grossPaisePreview * tdsRate) / 100);
  const feePaisePreview = Math.floor((grossPaisePreview * 1) / 100);
  const vendorNetPaisePreview = grossPaisePreview - tdsPaisePreview - feePaisePreview;

  const handleExecutePayout = async (reuseLastKey = false) => {
    const keyToUse = reuseLastKey && lastExecutedKey ? lastExecutedKey : idempotencyKey;
    setLoading(true);
    setNotification(null);

    try {
      const res = await fetch(`${API_BASE}/api/payouts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: keyToUse,
          billReference,
          reserveAccountId: 1,
          vendorAccountId: 2,
          grossAmountPaise: grossPaisePreview,
          tdsRatePercent: tdsRate
        })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Payout execution failed');

      if (data.idempotentReplay) {
        setNotification({
          type: 'warn',
          message: `Idempotent Replay: Duplicate request blocked! Replayed settled payout for Bill ${data.payout.bill_reference} without deducting funds.`
        });
      } else {
        setNotification({
          type: 'success',
          message: `Payout Settled: Bill ${data.payout.bill_reference} processed atomically. 4 ledger rows balanced.`
        });
        setLastExecutedKey(keyToUse);
        setIdempotencyKey(generateUUID());
      }
      fetchDashboard();
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message });
    } finally {
      setLoading(false);
    }
  };

  const handleReversePayout = async (id: number) => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/payouts/${id}/reverse`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Reversal failed');
      setNotification({
        type: 'success',
        message: `Payout #${id} reversed via Compensating Credit Note. 4 ledger rows balanced.`
      });
      fetchDashboard();
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message });
    } finally {
      setLoading(false);
    }
  };

  const handleResetDemo = async () => {
    if (!confirm('Reset ledger demo and restore initial ₹5,00,000 reserve?')) return;
    setLoading(true);
    try {
      await fetch(`${API_BASE}/api/reset-demo`, { method: 'POST' });
      setNotification({ type: 'success', message: 'Demo environment reset successfully.' });
      setLastExecutedKey(null);
      setIdempotencyKey(generateUUID());
      fetchDashboard();
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8">
      <div className="max-w-7xl mx-auto space-y-6">
        
        {/* Header */}
        <header className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 border-b border-slate-800 pb-5">
          <div>
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 font-black text-xl">
                🛡️
              </div>
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-white flex items-center gap-2">
                  PayGuard
                  <span className="text-xs font-mono uppercase bg-emerald-950 text-emerald-400 border border-emerald-800 px-2 py-0.5 rounded">
                    Fintech Core
                  </span>
                </h1>
                <p className="text-xs text-slate-400">
                  B2B Vendor Payout, TDS Tax-Split & Double-Entry Settlement Engine
                </p>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={handleResetDemo}
              disabled={loading}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-300 font-medium transition"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Demo
            </button>
            <button
              onClick={fetchDashboard}
              className="p-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300 transition"
              title="Refresh Data"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Live Reconciliation Banner */}
        <div className={`p-4 rounded-xl border flex flex-col md:flex-row items-start md:items-center justify-between gap-4 transition-all ${
          audit.is_balanced 
            ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-300' 
            : 'bg-rose-950/40 border-rose-500 text-rose-300'
        }`}>
          <div className="flex items-center gap-3">
            {audit.is_balanced ? (
              <ShieldCheck className="w-6 h-6 text-emerald-400 flex-shrink-0" />
            ) : (
              <AlertTriangle className="w-6 h-6 text-rose-400 flex-shrink-0" />
            )}
            <div>
              <div className="font-semibold text-sm flex items-center gap-2">
                <span>Ledger Integrity: {audit.is_balanced ? 'BALANCED' : 'UNBALANCED DISCREPANCY'}</span>
                <span className="text-xs font-mono px-2 py-0.5 rounded bg-emerald-900/50 text-emerald-200 border border-emerald-700/50">
                  Zero-Sum Invariant
                </span>
              </div>
              <p className="text-xs opacity-90 mt-0.5">
                Exact mathematical proof: Net ledger sum = <span className="font-mono font-bold">{audit.net_ledger_sum_paise} paise ({formatPaiseToINR(audit.net_ledger_sum_paise)})</span> across <span className="font-mono font-bold">{audit.total_entries}</span> immutable entries.
              </p>
            </div>
          </div>
          <div className="text-xs font-mono px-3 py-1.5 rounded-lg bg-slate-900/80 border border-slate-700 text-slate-300">
            SUM(amount_paise) === 0
          </div>
        </div>

        {/* Notifications */}
        {notification && (
          <div className={`p-3.5 rounded-lg border text-xs flex items-center justify-between gap-2 ${
            notification.type === 'success' ? 'bg-emerald-950/40 border-emerald-500 text-emerald-300' :
            notification.type === 'warn' ? 'bg-amber-950/40 border-amber-500 text-amber-300' :
            'bg-rose-950/40 border-rose-500 text-rose-300'
          }`}>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
              <span>{notification.message}</span>
            </div>
            <button onClick={() => setNotification(null)} className="text-slate-400 hover:text-white">✕</button>
          </div>
        )}

        {/* 4 Account Balance Cards */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Live Vault Balances (Pessimistic Row Lock Protected)
            </h2>
            <span className="text-xs text-slate-500">Integer Paise Storage</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {accounts.map((acc) => {
              const isReserve = acc.account_type === 'OPERATING_RESERVE';
              const isVendor = acc.account_type === 'VENDOR';
              const isTds = acc.account_type === 'TDS_TAX_VAULT';
              const isFee = acc.account_type === 'PLATFORM_FEE';

              return (
                <div key={acc.id} className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col justify-between hover:border-slate-700 transition">
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                        ID: {acc.id}
                      </span>
                      <h3 className="font-semibold text-sm text-slate-200 mt-1 line-clamp-1">
                        {acc.name}
                      </h3>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-800/60 text-slate-300">
                      {isReserve && <Building2 className="w-4 h-4 text-blue-400" />}
                      {isVendor && <Wallet className="w-4 h-4 text-emerald-400" />}
                      {isTds && <Landmark className="w-4 h-4 text-amber-400" />}
                      {isFee && <Percent className="w-4 h-4 text-purple-400" />}
                    </div>
                  </div>
                  <div className="mt-4 pt-3 border-t border-slate-800/80">
                    <div className="text-xl font-bold font-mono text-white">
                      {formatPaiseToINR(acc.balance_paise)}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400 flex items-center justify-between mt-1">
                      <span>{Number(acc.balance_paise).toLocaleString()} paise</span>
                      <span className="text-[10px] uppercase tracking-wider text-slate-500">
                        {acc.account_type.replace('_', ' ')}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Execution & Chaos Testing Panel */}
        <section className="bg-slate-900 border border-slate-800 rounded-xl p-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <Send className="w-4 h-4 text-emerald-400" />
                Atomic Payout & Concurrency Chaos Panel
              </h2>
              <p className="text-xs text-slate-400">
                Pessimistic row locking (`FOR UPDATE`) + Penny-Remainder allocation + Idempotent replay guarantee.
              </p>
            </div>
            <div className="text-xs font-mono bg-slate-950 border border-slate-800 px-3 py-1.5 rounded-lg flex items-center gap-2 text-slate-400">
              <span>Active Key:</span>
              <span className="text-emerald-400 font-bold">{idempotencyKey.slice(0, 13)}...</span>
              <button 
                onClick={() => setIdempotencyKey(generateUUID())} 
                className="text-slate-400 hover:text-white"
                title="Generate fresh idempotency key"
              >
                <RefreshCw className="w-3 h-3" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">Bill Reference</label>
              <input
                type="text"
                value={billReference}
                onChange={(e) => setBillReference(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">
                Gross Amount (₹) <span className="text-emerald-400 text-[10px]">(Odd Prime Test)</span>
              </label>
              <input
                type="number"
                step="0.01"
                value={grossRupees}
                onChange={(e) => setGrossRupees(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">TDS Tax Section</label>
              <select
                value={tdsRate}
                onChange={(e) => setTdsRate(Number(e.target.value) as 2 | 10)}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-emerald-500"
              >
                <option value={2}>2% — Sec 194C (Contractor)</option>
                <option value={10}>10% — Sec 194J (Professional)</option>
              </select>
            </div>
            <div className="flex flex-col justify-end gap-2">
              <button
                onClick={() => handleExecutePayout(false)}
                disabled={loading}
                className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-medium text-xs py-2 px-3 rounded-lg flex items-center justify-center gap-1.5 transition shadow-lg shadow-emerald-950"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Execute Atomic Payout (New Key)
              </button>
              <button
                onClick={() => handleExecutePayout(true)}
                disabled={loading || !lastExecutedKey}
                className="w-full bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/50 disabled:opacity-40 text-amber-300 font-medium text-xs py-2 px-3 rounded-lg flex items-center justify-center gap-1.5 transition"
                title={lastExecutedKey ? 'Simulate network retry using the last idempotency key' : 'Execute at least one payout first'}
              >
                <History className="w-3.5 h-3.5" />
                Simulate Duplicate Network Retry
              </button>
            </div>
          </div>

          {/* Live Mathematical Split Breakdown */}
          <div className="mt-4 pt-3 border-t border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
            <div className="p-2.5 rounded bg-slate-950/60 border border-slate-800">
              <span className="text-slate-400 block text-[10px]">GROSS BILL</span>
              <span className="text-white font-bold">{formatPaiseToINR(grossPaisePreview)}</span>
              <span className="text-slate-500 block text-[10px]">{grossPaisePreview} paise</span>
            </div>
            <div className="p-2.5 rounded bg-slate-950/60 border border-slate-800">
              <span className="text-amber-400 block text-[10px]">TDS TAX ({tdsRate}%)</span>
              <span className="text-white font-bold">{formatPaiseToINR(tdsPaisePreview)}</span>
              <span className="text-slate-500 block text-[10px]">{tdsPaisePreview} paise</span>
            </div>
            <div className="p-2.5 rounded bg-slate-950/60 border border-slate-800">
              <span className="text-purple-400 block text-[10px]">PLATFORM FEE (1%)</span>
              <span className="text-white font-bold">{formatPaiseToINR(feePaisePreview)}</span>
              <span className="text-slate-500 block text-[10px]">{feePaisePreview} paise</span>
            </div>
            <div className="p-2.5 rounded bg-slate-950/60 border border-emerald-900/40">
              <span className="text-emerald-400 block text-[10px]">VENDOR NET (REMAINDER)</span>
              <span className="text-emerald-300 font-bold">{formatPaiseToINR(vendorNetPaisePreview)}</span>
              <span className="text-slate-500 block text-[10px]">{vendorNetPaisePreview} paise</span>
            </div>
          </div>
        </section>

        {/* Payouts Table */}
        <section className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <History className="w-4 h-4 text-blue-400" />
              Settled Payouts & Compensating Reversals
            </h2>
            <span className="text-xs text-slate-400 font-mono">{payouts.length} Payouts</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-4">ID</th>
                  <th className="py-2.5 px-4">Bill Ref</th>
                  <th className="py-2.5 px-4">Gross</th>
                  <th className="py-2.5 px-4">Vendor Net</th>
                  <th className="py-2.5 px-4">TDS Tax</th>
                  <th className="py-2.5 px-4">Platform Fee</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-300">
                {payouts.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500">
                      No payouts executed yet. Run an atomic payout above.
                    </td>
                  </tr>
                ) : (
                  payouts.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-800/30 transition">
                      <td className="py-2.5 px-4 font-bold text-white">#{p.id}</td>
                      <td className="py-2.5 px-4 text-slate-200">{p.bill_reference}</td>
                      <td className="py-2.5 px-4 font-bold text-white">{formatPaiseToINR(p.gross_amount_paise)}</td>
                      <td className="py-2.5 px-4 text-emerald-400">{formatPaiseToINR(p.vendor_net_paise)}</td>
                      <td className="py-2.5 px-4 text-amber-400">
                        {formatPaiseToINR(p.tds_paise)} <span className="text-[10px] text-slate-500">({p.tds_rate_percent}%)</span>
                      </td>
                      <td className="py-2.5 px-4 text-purple-400">{formatPaiseToINR(p.fee_paise)}</td>
                      <td className="py-2.5 px-4">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          p.status === 'SETTLED' 
                            ? 'bg-emerald-950 text-emerald-400 border border-emerald-800' 
                            : 'bg-rose-950 text-rose-400 border border-rose-800'
                        }`}>
                          {p.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        {p.status === 'SETTLED' ? (
                          <button
                            onClick={() => handleReversePayout(p.id)}
                            disabled={loading}
                            className="px-2.5 py-1 rounded bg-rose-950 hover:bg-rose-900 border border-rose-800 text-rose-300 text-[11px] transition"
                          >
                            Reverse (Credit Note)
                          </button>
                        ) : (
                          <span className="text-[10px] text-slate-500 italic">Reversed via Ledger</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Double-Entry Ledger Audit Log */}
        <section className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <Landmark className="w-4 h-4 text-emerald-400" />
                Immutable Double-Entry Ledger Log
              </h2>
              <p className="text-xs text-slate-400">
                Append-only table. Negative amounts for DEBIT, positive for CREDIT.
              </p>
            </div>
            <span className="text-xs font-mono text-emerald-400 bg-emerald-950/60 border border-emerald-800 px-2 py-1 rounded">
              SUM = {audit.net_ledger_sum_paise} paise
            </span>
          </div>

          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800 sticky top-0">
                <tr>
                  <th className="py-2 px-4">ID</th>
                  <th className="py-2 px-4">Payout</th>
                  <th className="py-2 px-4">Account</th>
                  <th className="py-2 px-4">Type</th>
                  <th className="py-2 px-4">Amount (Paise)</th>
                  <th className="py-2 px-4">Amount (₹)</th>
                  <th className="py-2 px-4">Description</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-300">
                {ledgerEntries.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500">
                      No ledger entries yet. Execute a payout to inspect double-entry rows.
                    </td>
                  </tr>
                ) : (
                  ledgerEntries.map((e) => {
                    const isDebit = e.entry_type === 'DEBIT';
                    return (
                      <tr key={e.id} className="hover:bg-slate-800/30 transition">
                        <td className="py-2 px-4 text-slate-500 font-bold">#{e.id}</td>
                        <td className="py-2 px-4 text-blue-400">#{e.payout_id}</td>
                        <td className="py-2 px-4 text-white font-medium">{e.account_name || `Account #${e.account_id}`}</td>
                        <td className="py-2 px-4">
                          <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            isDebit 
                              ? 'bg-rose-950 text-rose-400 border border-rose-800' 
                              : 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                          }`}>
                            {isDebit ? <ArrowDownRight className="w-3 h-3" /> : <ArrowUpRight className="w-3 h-3" />}
                            {e.entry_type}
                          </span>
                        </td>
                        <td className={`py-2 px-4 font-bold ${isDebit ? 'text-rose-400' : 'text-emerald-400'}`}>
                          {e.amount_paise}
                        </td>
                        <td className={`py-2 px-4 font-bold ${isDebit ? 'text-rose-400' : 'text-emerald-400'}`}>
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
