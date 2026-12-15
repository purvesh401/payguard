import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FlaskConical,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Zap,
  CopyCheck,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../api';
import { DashboardData, UserRole } from '../types';

interface LabLogEntry {
  id: string;
  timestamp: string;
  title: string;
  passed: boolean;
  summary: string;
  statuses: Array<{ label: string; tone: 'emerald' | 'amber' | 'rose' | 'blue' }>;
  latencyMs: number;
  details: string;
}

interface ReliabilityLabProps {
  token: string;
  userRole: UserRole;
  reserveBalancePaise: string;
  idempotencyKey: string;
  lastExecutedKey: string | null;
  onRegenerateKey: () => void;
  onReplayLastKey: () => void;
  onResetDemo: () => void;
  onRefreshDashboard: () => Promise<DashboardData | null>;
  onUnauthorized: () => void;
  generateUUID: () => string;
  globalLoading: boolean;
}

export function ReliabilityLab({
  token,
  userRole,
  reserveBalancePaise,
  idempotencyKey,
  lastExecutedKey,
  onRegenerateKey,
  onReplayLastKey,
  onResetDemo,
  onRefreshDashboard,
  onUnauthorized,
  generateUUID,
  globalLoading,
}: ReliabilityLabProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [labRunning, setLabRunning] = useState(false);
  const [logs, setLogs] = useState<LabLogEntry[]>([]);

  const isAdmin = userRole === 'ADMIN';

  const appendLog = (entry: LabLogEntry) => {
    setLogs((prev) => [entry, ...prev].slice(0, 8));
  };

  // Lab 1: Parallel Idempotency Retry (2x simultaneous POST /api/payouts)
  const runParallelIdempotencyTest = async () => {
    setLabRunning(true);
    const sharedKey = `lab-idem-${generateUUID()}`;
    const payload = {
      idempotencyKey: sharedKey,
      billReference: `LAB-IDEM-${Date.now().toString().slice(-4)}`,
      reserveAccountId: 1,
      vendorAccountId: 2,
      grossAmountPaise: 10003,
      tdsRatePercent: 2,
    };

    const start = performance.now();
    try {
      const [r1, r2] = await Promise.all([
        apiRequest('/api/payouts', { method: 'POST', body: payload, token, onUnauthorized }),
        apiRequest('/api/payouts', { method: 'POST', body: payload, token, onUnauthorized }),
      ]);
      const elapsedMs = Math.round(performance.now() - start);
      const responses = [r1, r2];
      const createdCount = responses.filter((r) => r.status === 201).length;
      const replayCount = responses.filter(
        (r) => r.status === 200 && r.data?.idempotentReplay === true
      ).length;
      const forbiddenCount = responses.filter((r) => r.status === 403).length;
      const error5xx = responses.filter((r) => r.status >= 500).length;

      const fresh = await onRefreshDashboard();
      const balanced = fresh?.audit?.net_ledger_sum_paise === '0';

      const passed = createdCount === 1 && replayCount === 1 && error5xx === 0 && balanced;
      appendLog({
        id: generateUUID(),
        timestamp: new Date().toLocaleTimeString(),
        title: 'Parallel Idempotency Retry (2x Simultaneous)',
        passed,
        summary:
          forbiddenCount > 0
            ? `Blocked by RBAC (HTTP 403) because current role is ${userRole}. Switch to ADMIN to execute writes.`
            : `${createdCount}x 201 Created, ${replayCount}x 200 Idempotent Replay — zero duplicate deduction. Ledger Σ = ${fresh?.audit?.net_ledger_sum_paise ?? '0'} paise.`,
        statuses: [
          { label: `${createdCount}x 201 Created`, tone: createdCount === 1 ? 'emerald' : 'amber' },
          { label: `${replayCount}x 200 Replay`, tone: replayCount === 1 ? 'blue' : 'amber' },
          ...(forbiddenCount > 0
            ? [{ label: `${forbiddenCount}x 403 Forbidden`, tone: 'amber' as const }]
            : []),
          { label: `${error5xx}x 5xx`, tone: error5xx === 0 ? 'emerald' : 'rose' },
          { label: balanced ? 'Σ = 0 Verified' : 'Σ ≠ 0', tone: balanced ? 'emerald' : 'rose' },
        ],
        latencyMs: elapsedMs,
        details: JSON.stringify(
          {
            idempotencyKey: sharedKey,
            amountPaise: 10003,
            responses: responses.map((r) => ({
              status: r.status,
              latencyMs: r.latencyMs,
              idempotentReplay: r.data?.idempotentReplay ?? null,
              error: r.data?.error ?? null,
            })),
            ledgerSumPaise: fresh?.audit?.net_ledger_sum_paise ?? null,
          },
          null,
          2
        ),
      });
    } finally {
      setLabRunning(false);
    }
  };

  // Lab 2: 10 Concurrent Payouts (Lock & Overdraft Stress)
  const runConcurrentStressTest = async () => {
    setLabRunning(true);
    const currentReserve = BigInt(reserveBalancePaise || '0');
    // Size each payout so ~6 settle and ~4 safely reject with 422 when reserve is healthy
    const perPayoutPaise =
      currentReserve >= 100000n ? Number(currentReserve / 6n) : 10003;

    const batchTag = Date.now().toString().slice(-5);
    const requests = Array.from({ length: 10 }, (_, idx) =>
      apiRequest('/api/payouts', {
        method: 'POST',
        token,
        onUnauthorized,
        body: {
          idempotencyKey: `lab-stress-${batchTag}-${idx}-${generateUUID().slice(0, 8)}`,
          billReference: `STRESS-${batchTag}-${idx + 1}`,
          reserveAccountId: 1,
          vendorAccountId: 2,
          grossAmountPaise: perPayoutPaise,
          tdsRatePercent: idx % 2 === 0 ? 2 : 10,
        },
      })
    );

    const start = performance.now();
    try {
      const results = await Promise.all(requests);
      const elapsedMs = Math.round(performance.now() - start);
      const settled = results.filter((r) => r.status === 201).length;
      const rejected422 = results.filter((r) => r.status === 422).length;
      const forbidden403 = results.filter((r) => r.status === 403).length;
      const errors5xx = results.filter((r) => r.status >= 500).length;

      const fresh = await onRefreshDashboard();
      const balanced = fresh?.audit?.net_ledger_sum_paise === '0';

      appendLog({
        id: generateUUID(),
        timestamp: new Date().toLocaleTimeString(),
        title: '10 Concurrent Payouts (Lock & Overdraft Stress)',
        passed: errors5xx === 0 && balanced && settled + rejected422 === 10,
        summary:
          forbidden403 > 0
            ? `All 10 parallel writes rejected with HTTP 403 (current role: ${userRole}). Switch to ADMIN to run lock stress.`
            : `${settled}x 201 Settled, ${rejected422}x 422 Safely Rejected, ${errors5xx}x 5xx Errors in ${elapsedMs}ms. Ledger SUM(amount_paise) === ${fresh?.audit?.net_ledger_sum_paise ?? '0'}.`,
        statuses: [
          { label: `${settled}x 201 Settled`, tone: 'emerald' },
          { label: `${rejected422}x 422 Rejected`, tone: 'amber' },
          { label: `${errors5xx}x 5xx`, tone: errors5xx === 0 ? 'emerald' : 'rose' },
          ...(forbidden403 > 0 ? [{ label: `${forbidden403}x 403`, tone: 'amber' as const }] : []),
          { label: balanced ? 'Σ = 0 Verified' : 'Σ ≠ 0', tone: balanced ? 'emerald' : 'rose' },
        ],
        latencyMs: elapsedMs,
        details: JSON.stringify(
          {
            perPayoutPaise,
            elapsedMs,
            counts: { settled, rejected422, forbidden403, errors5xx },
            ledgerSumPaise: fresh?.audit?.net_ledger_sum_paise ?? null,
            sampleStatuses: results.map((r) => r.status),
          },
          null,
          2
        ),
      });
    } finally {
      setLabRunning(false);
    }
  };

  // Lab 3: Live Server-Side RBAC Probe (remains enabled for both ADMIN and VIEWER)
  const runRbacProbe = async () => {
    setLabRunning(true);
    try {
      const res = await apiRequest('/api/payouts', {
        method: 'POST',
        token,
        onUnauthorized,
        body: {
          idempotencyKey: `rbac-probe-${generateUUID()}`,
          billReference: `RBAC-PROBE-${Date.now().toString().slice(-4)}`,
          reserveAccountId: 1,
          vendorAccountId: 2,
          grossAmountPaise: 10003,
          tdsRatePercent: 2,
        },
      });

      const fresh = await onRefreshDashboard();
      const expectedForViewer = userRole === 'VIEWER' && res.status === 403;
      const expectedForAdmin = userRole === 'ADMIN' && (res.status === 201 || res.status === 422);

      appendLog({
        id: generateUUID(),
        timestamp: new Date().toLocaleTimeString(),
        title: `Server-Side RBAC Probe (Current Role: ${userRole})`,
        passed: expectedForViewer || expectedForAdmin,
        summary:
          res.status === 403
            ? `Server returned HTTP 403 Forbidden for ${userRole} JWT — unauthorized writes blocked at Express RBAC middleware.`
            : `Server returned HTTP ${res.status} for ${userRole} JWT. Ledger Σ = ${fresh?.audit?.net_ledger_sum_paise ?? '0'}.`,
        statuses: [
          {
            label: `HTTP ${res.status}`,
            tone: res.status === 403 ? 'amber' : res.status === 201 ? 'emerald' : 'rose',
          },
          { label: `Role: ${userRole}`, tone: userRole === 'ADMIN' ? 'emerald' : 'blue' },
        ],
        latencyMs: res.latencyMs,
        details: JSON.stringify(res.data, null, 2),
      });
    } finally {
      setLabRunning(false);
    }
  };

  const badgeToneClasses: Record<'emerald' | 'amber' | 'rose' | 'blue', string> = {
    emerald: 'bg-emerald-950 text-emerald-300 border-emerald-700/60',
    amber: 'bg-amber-950 text-amber-300 border-amber-700/60',
    rose: 'bg-rose-950 text-rose-300 border-rose-700/60',
    blue: 'bg-blue-950 text-blue-300 border-blue-700/60',
  };

  return (
    <section className="bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden transition">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="w-full p-4 flex items-center justify-between text-left hover:bg-slate-800/40 transition"
      >
        <div className="flex items-center gap-2.5">
          <FlaskConical className="w-4 h-4 text-amber-400" />
          <div>
            <h3 className="text-xs font-bold text-slate-200 flex items-center gap-2">
              <span>Backend Reliability Lab (Live Concurrency, Idempotency & RBAC Probes)</span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-950/70 text-amber-300 border border-amber-700/50">
                3 Interactive Tests
              </span>
            </h3>
            <p className="text-[11px] text-slate-400">
              Fire live parallel requests against PostgreSQL row locks, test idempotent retry recovery, and verify server-side 403 RBAC.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-slate-400">
          <span className="hidden sm:inline text-[11px] font-mono bg-slate-950 border border-slate-800 px-2 py-0.5 rounded">
            Key: {idempotencyKey.slice(0, 8)}...
          </span>
          {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </div>
      </button>

      {isOpen && (
        <div className="p-4 pt-3 border-t border-slate-800/60 bg-slate-950/40 space-y-4">
          {/* 3 Live Interactive Reliability Probes */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={runParallelIdempotencyTest}
              disabled={labRunning || globalLoading}
              className="p-3.5 rounded-xl border border-amber-500/40 bg-amber-950/20 hover:bg-amber-950/40 disabled:opacity-40 text-left transition"
            >
              <div className="flex items-center justify-between text-xs font-bold text-amber-300">
                <span className="flex items-center gap-1.5">
                  <CopyCheck className="w-4 h-4" />
                  Test Parallel Idempotency Retry (2x)
                </span>
                <span className="text-[10px] font-mono bg-slate-950 px-1.5 py-0.5 rounded border border-amber-700/50">
                  201 + 200
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-1.5">
                Fires 2 simultaneous POSTs (₹100.03, 2% TDS) with one UUID key via Promise.all.
              </p>
            </button>

            <button
              type="button"
              onClick={runConcurrentStressTest}
              disabled={labRunning || globalLoading}
              className="p-3.5 rounded-xl border border-emerald-500/40 bg-emerald-950/20 hover:bg-emerald-950/40 disabled:opacity-40 text-left transition"
            >
              <div className="flex items-center justify-between text-xs font-bold text-emerald-300">
                <span className="flex items-center gap-1.5">
                  <Zap className="w-4 h-4" />
                  Fire 10 Concurrent Payouts
                </span>
                <span className="text-[10px] font-mono bg-slate-950 px-1.5 py-0.5 rounded border border-emerald-700/50">
                  FOR UPDATE
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-1.5">
                Lock & overdraft stress: verifies 201 Settled, 422 Rejected, 0x 5xx & Σ = 0.
              </p>
            </button>

            <button
              type="button"
              onClick={runRbacProbe}
              disabled={labRunning || globalLoading}
              className="p-3.5 rounded-xl border border-blue-500/40 bg-blue-950/20 hover:bg-blue-950/40 disabled:opacity-40 text-left transition"
            >
              <div className="flex items-center justify-between text-xs font-bold text-blue-300">
                <span className="flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4" />
                  Verify Server-Side RBAC (403 Probe)
                </span>
                <span className="text-[10px] font-mono bg-slate-950 px-1.5 py-0.5 rounded border border-blue-700/50">
                  {userRole}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-1.5">
                Attempts POST /api/payouts using active JWT (403 as Auditor vs 201 as Admin).
              </p>
            </button>
          </div>

          {/* Idempotency Key Inspector & Sandbox Reset */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="p-3 rounded-lg border border-slate-800 bg-slate-950">
              <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
                <span>Active Form Idempotency Key (UUID v4)</span>
                <button
                  type="button"
                  onClick={onRegenerateKey}
                  className="text-emerald-400 hover:text-emerald-300 text-[11px] flex items-center gap-1 font-mono"
                >
                  <RefreshCw className="w-3 h-3" /> Regenerate
                </button>
              </div>
              <div className="font-mono text-xs text-slate-200 break-all select-all">
                {idempotencyKey}
              </div>
            </div>

            <div className="p-3 rounded-lg border border-slate-800 bg-slate-950 flex flex-col justify-between gap-2">
              <div>
                <div className="text-xs text-slate-400 mb-1">Last Executed Key</div>
                <div className="font-mono text-xs text-slate-300 break-all">
                  {lastExecutedKey || 'No form payout executed yet in this session.'}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onReplayLastKey}
                  disabled={globalLoading || !lastExecutedKey || !isAdmin}
                  className="px-2.5 py-1 rounded border border-amber-500/40 bg-amber-950/30 hover:bg-amber-950/60 disabled:opacity-40 text-amber-300 text-[11px] font-medium transition"
                >
                  Replay Last Key
                </button>
                <button
                  type="button"
                  onClick={onResetDemo}
                  disabled={globalLoading || !isAdmin}
                  title={!isAdmin ? 'Admin role required to reset sandbox' : 'Reset payouts and restore ₹5,00,000 reserve'}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-[11px] text-slate-300 font-medium transition"
                >
                  <RotateCcw className="w-3 h-3" />
                  {isAdmin ? 'Reset Sandbox' : 'Reset Sandbox (ADMIN)'}
                </button>
              </div>
            </div>
          </div>

          {/* Structured Result Log */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="font-semibold uppercase tracking-wider text-[10px]">
                Live Verification Result Log
              </span>
              {logs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setLogs([])}
                  className="text-[11px] text-slate-500 hover:text-slate-300"
                >
                  Clear Log
                </button>
              )}
            </div>

            {logs.length === 0 ? (
              <div className="p-4 rounded-lg border border-dashed border-slate-800 text-center text-xs text-slate-500">
                Click any reliability test above to execute real HTTP probes against the PostgreSQL ledger.
              </div>
            ) : (
              <div className="space-y-2.5">
                {logs.map((log) => (
                  <div
                    key={log.id}
                    className="p-3.5 rounded-lg border border-slate-800 bg-slate-950 space-y-2"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-white">
                        {log.passed ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                        ) : (
                          <XCircle className="w-4 h-4 text-amber-400 flex-shrink-0" />
                        )}
                        <span>{log.title}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {log.statuses.map((s, idx) => (
                          <span
                            key={idx}
                            className={`text-[10px] font-mono px-2 py-0.5 rounded border ${badgeToneClasses[s.tone]}`}
                          >
                            {s.label}
                          </span>
                        ))}
                        <span className="text-[10px] font-mono text-slate-400 ml-1">
                          {log.latencyMs}ms · {log.timestamp}
                        </span>
                      </div>
                    </div>
                    <p className="text-xs text-slate-300">{log.summary}</p>
                    <pre className="text-[11px] font-mono text-slate-400 bg-slate-900/90 border border-slate-800/80 rounded p-2.5 overflow-x-auto max-h-40">
                      {log.details}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
