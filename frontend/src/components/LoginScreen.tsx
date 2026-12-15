import { useState, FormEvent } from 'react';
import { ShieldCheck, Lock, UserCheck, Eye, BookOpen, LogIn, AlertCircle } from 'lucide-react';
import { API_DOCS_URL } from '../api';

interface LoginScreenProps {
  onLogin: (email: string, password: string) => Promise<void>;
  loading: boolean;
  error: string | null;
}

export function LoginScreen({ onLogin, loading, error }: LoginScreenProps) {
  const [email, setEmail] = useState('admin@payguard.dev');
  const [password, setPassword] = useState('Admin@123');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await onLogin(email, password);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4 font-sans">
      <div className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-2xl p-6 md:p-8 shadow-2xl space-y-6">
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 pb-5">
          <div className="flex items-center gap-3">
            <div className="h-11 w-11 rounded-xl bg-gradient-to-br from-emerald-500/20 to-emerald-700/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-white tracking-tight">PayGuard FinOps Console</h1>
              <p className="text-xs text-slate-400 mt-0.5">
                JWT Role-Based Access & Double-Entry Settlement Engine
              </p>
            </div>
          </div>
          <a
            href={API_DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 text-xs text-slate-300 hover:text-white border border-slate-700 bg-slate-950 px-2.5 py-1.5 rounded-lg transition"
          >
            <BookOpen className="w-3.5 h-3.5 text-emerald-400" />
            API Docs
          </a>
        </div>

        {/* One-Click Demo Access */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">
              1-Click Demo Access (No Signup Required)
            </span>
            <span className="text-[11px] font-mono text-slate-500">Live JWT Auth</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={loading}
              onClick={() => onLogin('admin@payguard.dev', 'Admin@123')}
              className="p-3.5 rounded-xl border border-emerald-500/40 bg-emerald-950/30 hover:bg-emerald-950/60 text-left transition group disabled:opacity-50"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-white flex items-center gap-1.5">
                  <UserCheck className="w-4 h-4 text-emerald-400" />
                  Login as FinOps Admin
                </span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-900/70 text-emerald-300 border border-emerald-700/60">
                  ADMIN
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-1.5">
                Full settlement, credit-note reversal, reset & concurrency lab access.
              </p>
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={() => onLogin('auditor@payguard.dev', 'Auditor@123')}
              className="p-3.5 rounded-xl border border-blue-500/40 bg-blue-950/20 hover:bg-blue-950/40 text-left transition group disabled:opacity-50"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-white flex items-center gap-1.5">
                  <Eye className="w-4 h-4 text-blue-400" />
                  Login as Compliance Auditor
                </span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-blue-900/60 text-blue-300 border border-blue-700/60">
                  VIEWER
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-1.5">
                Read-only audit, CSV export & server-side HTTP 403 RBAC probe.
              </p>
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-xl border border-rose-500/50 bg-rose-950/40 text-rose-200 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Standard Email/Password Form */}
        <form onSubmit={handleSubmit} className="space-y-4 pt-2 border-t border-slate-800">
          <div className="text-xs font-semibold text-slate-400 flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-slate-500" />
            Or sign in with credentials
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs text-slate-400 font-medium mb-1">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 font-medium mb-1">Password</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-50 text-white font-semibold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-2 transition"
          >
            <LogIn className="w-4 h-4 text-emerald-400" />
            {loading ? 'Authenticating...' : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}
