import { AuthSession, AuthUser } from './types';

export const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
export const API_DOCS_URL = `${API_BASE}/api/docs`;

const AUTH_STORAGE_KEY = 'payguard_auth_session';

export function loadAuthSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthSession>;
    if (
      typeof parsed?.token === 'string' &&
      parsed.token.length > 0 &&
      parsed.user &&
      typeof parsed.user.id === 'number' &&
      typeof parsed.user.email === 'string' &&
      typeof parsed.user.name === 'string' &&
      (parsed.user.role === 'ADMIN' || parsed.user.role === 'VIEWER')
    ) {
      return { token: parsed.token, user: parsed.user };
    }
    localStorage.removeItem(AUTH_STORAGE_KEY);
    return null;
  } catch {
    localStorage.removeItem(AUTH_STORAGE_KEY);
    return null;
  }
}

export function saveAuthSession(session: AuthSession): void {
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
}

export function clearAuthSession(): void {
  localStorage.removeItem(AUTH_STORAGE_KEY);
}

export interface ApiResult<T = any> {
  status: number;
  ok: boolean;
  data: T;
  latencyMs: number;
}

interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  token?: string | null;
  onUnauthorized?: () => void;
  skipAuthRedirect?: boolean;
}

export async function apiRequest<T = any>(
  path: string,
  options: ApiRequestOptions = {}
): Promise<ApiResult<T>> {
  const { method = 'GET', body, token, onUnauthorized, skipAuthRedirect = false } = options;
  const headers: Record<string, string> = {};

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const start = performance.now();
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const latencyMs = Math.round(performance.now() - start);

  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (res.status === 401 && !skipAuthRedirect && onUnauthorized) {
    onUnauthorized();
  }

  return {
    status: res.status,
    ok: res.ok,
    data,
    latencyMs,
  };
}

export async function loginWithCredentials(
  email: string,
  password: string
): Promise<{ token: string; user: AuthUser }> {
  const res = await apiRequest<{ token: string; user: AuthUser; error?: string }>('/api/auth/login', {
    method: 'POST',
    body: { email, password },
    skipAuthRedirect: true,
  });

  if (!res.ok || !res.data?.token || !res.data?.user) {
    throw new Error(res.data?.error || 'Authentication failed');
  }

  return { token: res.data.token, user: res.data.user };
}
