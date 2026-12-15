import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import bcrypt from 'bcryptjs';
import swaggerUi from 'swagger-ui-express';
import { Pool, PoolClient } from 'pg';
import fs from 'fs';
import path from 'path';
import { calculatePayoutSplit } from './splitMath';
import {
  requireAuth,
  requireRole,
  seedDemoUsers,
  signAuthToken,
  UserRole,
} from './middleware/auth';
import { AppError, globalErrorHandler, requestLogger } from './middleware/errorHandler';
import {
  createPayoutSchema,
  loginSchema,
  payoutIdParamSchema,
  validateBody,
  validateParams,
} from './validation/schemas';
import { swaggerSpec } from './swagger';

const app = express();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use(express.json({ limit: '100kb' }));
app.use(requestLogger);

const connectionString =
  (process.env.NODE_ENV === 'test' && process.env.TEST_DATABASE_URL) ||
  process.env.DATABASE_URL ||
  'postgresql://postgres:postgres@localhost:5432/payguard';

const pool = new Pool({
  connectionString,
  ssl:
    connectionString.includes('localhost') || connectionString.includes('127.0.0.1')
      ? false
      : { rejectUnauthorized: false },
});

function resolveSchemaSql(): string {
  const candidates = [
    path.join(__dirname, '../schema.sql'),
    path.join(process.cwd(), 'schema.sql'),
    path.join(process.cwd(), 'backend/schema.sql'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf-8');
    }
  }
  throw new Error('Unable to locate backend/schema.sql');
}

let dbReadyPromise: Promise<void> | null = null;

/**
 * Memoized one-time schema migration and demo user seeding, retrying on transient failures.
 */
function ensureDbReady(): Promise<void> {
  if (!dbReadyPromise) {
    dbReadyPromise = (async () => {
      const ddl = resolveSchemaSql();
      await pool.query(ddl);
      await seedDemoUsers(pool);
      if (process.env.NODE_ENV !== 'test') {
        console.log('[PayGuard] PostgreSQL schema and demo users initialized.');
      }
    })().catch((err) => {
      dbReadyPromise = null;
      throw err;
    });
  }
  return dbReadyPromise;
}

// Public OpenAPI documentation (no database required)
app.get('/api/docs.json', (_req: Request, res: Response) => {
  res.json(swaggerSpec);
});
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, { customSiteTitle: 'PayGuard API Docs' }));

// Public health check endpoint (explicit 503 if PostgreSQL is unreachable)
app.get('/api/health', async (_req: Request, res: Response) => {
  const startNs = process.hrtime.bigint();
  try {
    await pool.query('SELECT 1');
    const latencyMs = Number((Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(2));
    res.status(200).json({
      status: 'ok',
      db: 'connected',
      latencyMs,
      uptimeSec: Math.round(process.uptime()),
    });
  } catch {
    const latencyMs = Number((Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(2));
    res.status(503).json({
      status: 'error',
      db: 'disconnected',
      latencyMs,
      uptimeSec: Math.round(process.uptime()),
    });
  }
});

// Ensure database schema & demo users are initialized before API operations (skip /api/docs & /api/health)
app.use('/api', async (req: Request, _res: Response, next: NextFunction) => {
  if (
    req.path === '/docs' ||
    req.path.startsWith('/docs/') ||
    req.path === '/docs.json' ||
    req.path === '/health'
  ) {
    next();
    return;
  }
  try {
    await ensureDbReady();
    next();
  } catch (err) {
    next(err);
  }
});

// Authentication routes
app.post('/api/auth/login', validateBody(loginSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const email = (req.body.email as string).toLowerCase();
    const password = req.body.password as string;

    const userRes = await pool.query<{
      id: number;
      email: string;
      name: string;
      password_hash: string;
      role: UserRole;
    }>('SELECT id, email, name, password_hash, role FROM users WHERE email = $1', [email]);

    if (userRes.rows.length === 0) {
      next(new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS'));
      return;
    }

    const user = userRes.rows[0];
    const passwordMatches = await bcrypt.compare(password, user.password_hash);
    if (!passwordMatches) {
      next(new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS'));
      return;
    }

    const token = signAuthToken({
      userId: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    });

    res.status(200).json({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/auth/me', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userRes = await pool.query<{ id: number; email: string; name: string; role: UserRole }>(
      'SELECT id, email, name, role FROM users WHERE id = $1',
      [req.user!.userId]
    );
    if (userRes.rows.length === 0) {
      next(new AppError(401, 'Authenticated user no longer exists', 'UNAUTHORIZED'));
      return;
    }
    res.status(200).json({ user: userRes.rows[0] });
  } catch (err) {
    next(err);
  }
});

// Read-only dashboard telemetry (accessible to both ADMIN and VIEWER)
app.get('/api/dashboard', requireAuth, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [accounts, payouts, entries, audit] = await Promise.all([
      pool.query('SELECT * FROM accounts ORDER BY id ASC'),
      pool.query(`
        SELECT p.*,
               u_init.name AS initiated_by_name,
               u_rev.name AS reversed_by_name
        FROM payouts p
        LEFT JOIN users u_init ON p.initiated_by = u_init.id
        LEFT JOIN users u_rev ON p.reversed_by = u_rev.id
        ORDER BY p.created_at DESC, p.id DESC
        LIMIT 25
      `),
      pool.query(`
        SELECT l.*, a.name AS account_name
        FROM ledger_entries l
        JOIN accounts a ON l.account_id = a.id
        ORDER BY l.created_at DESC, l.id DESC
        LIMIT 50
      `),
      pool.query(`
        SELECT COALESCE(SUM(amount_paise), 0)::TEXT AS net_ledger_sum_paise,
               COUNT(*)::INT AS total_entries
        FROM ledger_entries
      `),
    ]);

    res.json({
      accounts: accounts.rows,
      payouts: payouts.rows,
      ledger_entries: entries.rows,
      audit: {
        ...audit.rows[0],
        is_balanced: audit.rows[0].net_ledger_sum_paise === '0',
      },
    });
  } catch (err) {
    next(err);
  }
});

interface PayoutRow {
  id: number;
  idempotency_key: string;
  bill_reference: string;
  reserve_account_id: number;
  vendor_account_id: number;
  gross_amount_paise: string;
  tds_paise: string;
  fee_paise: string;
  vendor_net_paise: string;
  tds_rate_percent: number;
  status: string;
  initiated_by: number | null;
  reversed_by: number | null;
}

function isMatchingPayoutPayload(
  existing: PayoutRow,
  grossAmountPaise: number,
  tdsRatePercent: number,
  vendorAccountId: number
): boolean {
  return (
    BigInt(existing.gross_amount_paise) === BigInt(grossAmountPaise) &&
    Number(existing.tds_rate_percent) === Number(tdsRatePercent) &&
    Number(existing.vendor_account_id) === Number(vendorAccountId)
  );
}

// ACID vendor payout settlement (ADMIN only)
app.post(
  '/api/payouts',
  requireAuth,
  requireRole('ADMIN'),
  validateBody(createPayoutSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    const {
      idempotencyKey,
      billReference,
      reserveAccountId,
      vendorAccountId,
      grossAmountPaise,
      tdsRatePercent,
    } = req.body as {
      idempotencyKey: string;
      billReference: string;
      reserveAccountId: number;
      vendorAccountId: number;
      grossAmountPaise: number;
      tdsRatePercent: 2 | 10;
    };

    let client: PoolClient | null = null;
    let inTx = false;

    try {
      client = await pool.connect();
      await client.query('BEGIN');
      inTx = true;

      // Fast-path idempotency check
      const existing = await client.query<PayoutRow>(
        'SELECT * FROM payouts WHERE idempotency_key = $1',
        [idempotencyKey]
      );
      if (existing.rows.length > 0) {
        await client.query('ROLLBACK');
        inTx = false;
        const stored = existing.rows[0];
        if (!isMatchingPayoutPayload(stored, grossAmountPaise, tdsRatePercent, vendorAccountId)) {
          throw new AppError(
            409,
            'Idempotency key reused with mismatched payout parameters',
            'IDEMPOTENCY_PAYLOAD_MISMATCH'
          );
        }
        res.status(200).json({
          idempotentReplay: true,
          message: 'Duplicate request blocked by idempotency_key',
          payout: stored,
        });
        return;
      }

      // Deduplicated ascending account ID lock acquisition prevents circular deadlocks
      const accountIds = Array.from(new Set([reserveAccountId, vendorAccountId, 3, 4])).sort(
        (a, b) => a - b
      );
      const locked = await client.query<{ id: number; balance_paise: string }>(
        'SELECT id, balance_paise FROM accounts WHERE id = ANY($1::int[]) ORDER BY id ASC FOR UPDATE',
        [accountIds]
      );
      if (locked.rows.length !== accountIds.length) {
        throw new AppError(400, 'One or more specified accounts do not exist', 'ACCOUNT_NOT_FOUND');
      }

      // Re-check idempotency after acquiring locks so simultaneous exact-balance retries replay instead of hitting 422
      const postLockExisting = await client.query<PayoutRow>(
        'SELECT * FROM payouts WHERE idempotency_key = $1',
        [idempotencyKey]
      );
      if (postLockExisting.rows.length > 0) {
        await client.query('ROLLBACK');
        inTx = false;
        const stored = postLockExisting.rows[0];
        if (!isMatchingPayoutPayload(stored, grossAmountPaise, tdsRatePercent, vendorAccountId)) {
          throw new AppError(
            409,
            'Idempotency key reused with mismatched payout parameters',
            'IDEMPOTENCY_PAYLOAD_MISMATCH'
          );
        }
        res.status(200).json({
          idempotentReplay: true,
          message: 'Duplicate request blocked by idempotency_key',
          payout: stored,
        });
        return;
      }

      const reserve = locked.rows.find((r) => r.id === reserveAccountId);
      const gross = BigInt(grossAmountPaise);
      if (!reserve || BigInt(reserve.balance_paise) < gross) {
        throw new AppError(422, 'INSUFFICIENT_RESERVE_FUNDS', 'INSUFFICIENT_RESERVE_FUNDS');
      }

      const split = calculatePayoutSplit(gross, tdsRatePercent);
      const pRes = await client.query<PayoutRow>(
        `INSERT INTO payouts (
           idempotency_key, bill_reference, reserve_account_id, vendor_account_id,
           gross_amount_paise, tds_paise, fee_paise, vendor_net_paise, tds_rate_percent,
           status, initiated_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'SETTLED', $10)
         RETURNING *`,
        [
          idempotencyKey,
          billReference,
          reserveAccountId,
          vendorAccountId,
          split.grossAmountPaise.toString(),
          split.tdsPaise.toString(),
          split.feePaise.toString(),
          split.vendorNetPaise.toString(),
          tdsRatePercent,
          req.user!.userId,
        ]
      );
      const payout = pRes.rows[0];

      const entries: Array<[number, number, string, string, string]> = [
        [payout.id, reserveAccountId, 'DEBIT', (-split.grossAmountPaise).toString(), `Reserve deduction for ${billReference}`],
        [payout.id, vendorAccountId, 'CREDIT', split.vendorNetPaise.toString(), `Net vendor payout for ${billReference}`],
        [payout.id, 3, 'CREDIT', split.tdsPaise.toString(), `TDS ${tdsRatePercent}% withholding for ${billReference}`],
        [payout.id, 4, 'CREDIT', split.feePaise.toString(), `Platform 1% fee for ${billReference}`],
      ];
      for (const [pid, aid, type, amt, desc] of entries) {
        await client.query(
          'INSERT INTO ledger_entries (payout_id, account_id, entry_type, amount_paise, description) VALUES ($1, $2, $3, $4, $5)',
          [pid, aid, type, amt, desc]
        );
      }

      await client.query('UPDATE accounts SET balance_paise = balance_paise - $1 WHERE id = $2', [
        split.grossAmountPaise.toString(),
        reserveAccountId,
      ]);
      await client.query('UPDATE accounts SET balance_paise = balance_paise + $1 WHERE id = $2', [
        split.vendorNetPaise.toString(),
        vendorAccountId,
      ]);
      await client.query('UPDATE accounts SET balance_paise = balance_paise + $1 WHERE id = 3', [
        split.tdsPaise.toString(),
      ]);
      await client.query('UPDATE accounts SET balance_paise = balance_paise + $1 WHERE id = 4', [
        split.feePaise.toString(),
      ]);

      await client.query('COMMIT');
      inTx = false;
      res.status(201).json({ success: true, idempotentReplay: false, payout });
    } catch (err: any) {
      if (client && inTx) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure so original error surfaces
        }
        inTx = false;
      }

      // Handle simultaneous 23505 race condition on idempotency_key
      if (err?.code === '23505' && client) {
        try {
          const replay = await client.query<PayoutRow>(
            'SELECT * FROM payouts WHERE idempotency_key = $1',
            [idempotencyKey]
          );
          if (replay.rows.length > 0) {
            const stored = replay.rows[0];
            if (!isMatchingPayoutPayload(stored, grossAmountPaise, tdsRatePercent, vendorAccountId)) {
              next(
                new AppError(
                  409,
                  'Idempotency key reused with mismatched payout parameters',
                  'IDEMPOTENCY_PAYLOAD_MISMATCH'
                )
              );
              return;
            }
            res.status(200).json({
              idempotentReplay: true,
              message: 'Duplicate request blocked by idempotency_key',
              payout: stored,
            });
            return;
          }
        } catch (lookupErr) {
          next(lookupErr);
          return;
        }
      }

      next(err);
    } finally {
      client?.release();
    }
  }
);

// Immutable compensating credit-note reversal (ADMIN only)
app.post(
  '/api/payouts/:id/reverse',
  requireAuth,
  requireRole('ADMIN'),
  validateParams(payoutIdParamSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    const payoutId = Number(req.params.id);
    let client: PoolClient | null = null;
    let inTx = false;

    try {
      client = await pool.connect();
      await client.query('BEGIN');
      inTx = true;

      const pRes = await client.query<PayoutRow>('SELECT * FROM payouts WHERE id = $1 FOR UPDATE', [
        payoutId,
      ]);
      if (pRes.rows.length === 0) {
        throw new AppError(404, 'Payout not found', 'PAYOUT_NOT_FOUND');
      }

      const payout = pRes.rows[0];
      if (payout.status === 'REVERSED') {
        throw new AppError(409, 'PAYOUT_ALREADY_REVERSED', 'PAYOUT_ALREADY_REVERSED');
      }

      const accountIds = Array.from(
        new Set([payout.reserve_account_id, payout.vendor_account_id, 3, 4])
      ).sort((a, b) => a - b);
      await client.query(
        'SELECT id, balance_paise FROM accounts WHERE id = ANY($1::int[]) ORDER BY id ASC FOR UPDATE',
        [accountIds]
      );

      await client.query(
        "UPDATE payouts SET status = 'REVERSED', reversed_by = $2 WHERE id = $1",
        [payoutId, req.user!.userId]
      );

      const compEntries: Array<[number, number, string, string, string]> = [
        [
          payout.id,
          payout.reserve_account_id,
          'CREDIT',
          payout.gross_amount_paise,
          `Reversal credit to reserve for ${payout.bill_reference}`,
        ],
        [
          payout.id,
          payout.vendor_account_id,
          'DEBIT',
          (-BigInt(payout.vendor_net_paise)).toString(),
          `Reversal debit from vendor for ${payout.bill_reference}`,
        ],
        [
          payout.id,
          3,
          'DEBIT',
          (-BigInt(payout.tds_paise)).toString(),
          `Reversal debit from TDS vault for ${payout.bill_reference}`,
        ],
        [
          payout.id,
          4,
          'DEBIT',
          (-BigInt(payout.fee_paise)).toString(),
          `Reversal debit from fee vault for ${payout.bill_reference}`,
        ],
      ];
      for (const [pid, aid, type, amt, desc] of compEntries) {
        await client.query(
          'INSERT INTO ledger_entries (payout_id, account_id, entry_type, amount_paise, description) VALUES ($1, $2, $3, $4, $5)',
          [pid, aid, type, amt, desc]
        );
      }

      await client.query('UPDATE accounts SET balance_paise = balance_paise + $1 WHERE id = $2', [
        payout.gross_amount_paise,
        payout.reserve_account_id,
      ]);
      await client.query('UPDATE accounts SET balance_paise = balance_paise - $1 WHERE id = $2', [
        payout.vendor_net_paise,
        payout.vendor_account_id,
      ]);
      await client.query('UPDATE accounts SET balance_paise = balance_paise - $1 WHERE id = 3', [
        payout.tds_paise,
      ]);
      await client.query('UPDATE accounts SET balance_paise = balance_paise - $1 WHERE id = 4', [
        payout.fee_paise,
      ]);

      await client.query('COMMIT');
      inTx = false;
      res.json({ success: true, message: 'Compensating credit-note reversal executed', payoutId });
    } catch (err) {
      if (client && inTx) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure so original error surfaces
        }
        inTx = false;
      }
      next(err);
    } finally {
      client?.release();
    }
  }
);

// Reset demo ledger state while preserving users (ADMIN only)
app.post(
  '/api/reset-demo',
  requireAuth,
  requireRole('ADMIN'),
  async (_req: Request, res: Response, next: NextFunction) => {
    let client: PoolClient | null = null;
    let inTx = false;

    try {
      client = await pool.connect();
      await client.query('BEGIN');
      inTx = true;
      await client.query('TRUNCATE TABLE ledger_entries, payouts RESTART IDENTITY CASCADE');
      await client.query('UPDATE accounts SET balance_paise = 0');
      await client.query('UPDATE accounts SET balance_paise = 50000000 WHERE id = 1');
      await client.query('COMMIT');
      inTx = false;
      res.json({ success: true, message: 'Demo data reset successfully' });
    } catch (err) {
      if (client && inTx) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure so original error surfaces
        }
        inTx = false;
      }
      next(err);
    } finally {
      client?.release();
    }
  }
);

app.use(globalErrorHandler);

const PORT = process.env.PORT || 3001;
if (process.env.NODE_ENV !== 'test' && !process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`[PayGuard] Server running on port ${PORT}`);
    void ensureDbReady().catch((err: Error) => {
      console.error('[PayGuard] Deferred DB initialization warning:', err.message);
    });
  });
}

export { pool, ensureDbReady };
export default app;
