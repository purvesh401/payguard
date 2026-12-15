import { Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import bcrypt from 'bcryptjs';
import jwt, { JwtPayload } from 'jsonwebtoken';

export type UserRole = 'ADMIN' | 'VIEWER';

export interface AuthUser {
  userId: number;
  email: string;
  name: string;
  role: UserRole;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const DEV_JWT_SECRET = 'payguard-local-dev-jwt-secret-change-in-prod';
const BCRYPT_ROUNDS = 10;

/**
 * Resolves the JWT signing secret, enforcing configuration in production.
 */
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.trim() === '') {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('JWT_SECRET environment variable must be configured in production');
    }
    return DEV_JWT_SECRET;
  }
  return secret;
}

/**
 * Signs a 24-hour JWT containing the authenticated user's identity and role.
 */
export function signAuthToken(user: AuthUser): string {
  return jwt.sign(user, getJwtSecret(), { expiresIn: '24h' });
}

interface DemoUserSeed {
  email: string;
  name: string;
  password: string;
  role: UserRole;
}

/**
 * Idempotently seeds the FinOps Admin and Compliance Auditor demo accounts.
 */
export async function seedDemoUsers(pool: Pool): Promise<void> {
  const demoUsers: DemoUserSeed[] = [
    {
      email: 'admin@payguard.dev',
      name: 'FinOps Admin',
      password: process.env.DEMO_ADMIN_PASSWORD || 'Admin@123',
      role: 'ADMIN',
    },
    {
      email: 'auditor@payguard.dev',
      name: 'Compliance Auditor',
      password: process.env.DEMO_AUDITOR_PASSWORD || 'Auditor@123',
      role: 'VIEWER',
    },
  ];

  const existingRes = await pool.query<{ email: string }>(
    'SELECT email FROM users WHERE email = ANY($1::text[])',
    [demoUsers.map((u) => u.email)]
  );
  const existingEmails = new Set(existingRes.rows.map((r) => r.email));

  for (const user of demoUsers) {
    if (existingEmails.has(user.email)) continue;
    const passwordHash = await bcrypt.hash(user.password, BCRYPT_ROUNDS);
    await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO NOTHING`,
      [user.email, user.name, passwordHash, user.role]
    );
  }
}

/**
 * Express middleware that verifies a Bearer JWT and populates `req.user`.
 */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      error: 'Authentication required: missing Bearer token',
      code: 'UNAUTHORIZED',
    });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({
      error: 'Authentication required: empty Bearer token',
      code: 'UNAUTHORIZED',
    });
    return;
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret()) as JwtPayload & Partial<AuthUser>;
    if (
      typeof decoded.userId !== 'number' ||
      typeof decoded.email !== 'string' ||
      typeof decoded.name !== 'string' ||
      (decoded.role !== 'ADMIN' && decoded.role !== 'VIEWER')
    ) {
      res.status(401).json({
        error: 'Invalid token payload',
        code: 'UNAUTHORIZED',
      });
      return;
    }

    req.user = {
      userId: decoded.userId,
      email: decoded.email,
      name: decoded.name,
      role: decoded.role,
    };
    next();
  } catch {
    res.status(401).json({
      error: 'Invalid or expired authentication token',
      code: 'UNAUTHORIZED',
    });
  }
}

/**
 * Express middleware restricting access to users holding one of the permitted roles.
 */
export function requireRole(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        error: 'Authentication required',
        code: 'UNAUTHORIZED',
      });
      return;
    }

    if (!roles.includes(req.user.role)) {
      res.status(403).json({
        error: `Forbidden: ${req.user.role} role cannot perform this action (requires ${roles.join(' or ')})`,
        code: 'FORBIDDEN',
      });
      return;
    }

    next();
  };
}
