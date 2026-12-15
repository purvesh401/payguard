import 'dotenv/config';
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import app, { pool, ensureDbReady } from './server';

process.env.NODE_ENV = 'test';

const testDbUrl = process.env.TEST_DATABASE_URL;
const effectiveDbUrl =
  testDbUrl || process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/payguard';
const isLocalDb =
  effectiveDbUrl.includes('localhost') || effectiveDbUrl.includes('127.0.0.1');

if (!testDbUrl && !isLocalDb && process.env.ALLOW_REMOTE_TEST_DB !== 'true') {
  throw new Error(
    [
      'SAFETY ABORT: Refusing to run destructive integration tests against a remote DATABASE_URL.',
      'Set TEST_DATABASE_URL to a dedicated PostgreSQL test database, use localhost/127.0.0.1,',
      'or set ALLOW_REMOTE_TEST_DB=true explicitly.',
    ].join(' ')
  );
}

const ADMIN_EMAIL = 'admin@payguard.dev';
const ADMIN_PASSWORD = process.env.DEMO_ADMIN_PASSWORD || 'Admin@123';
const AUDITOR_EMAIL = 'auditor@payguard.dev';
const AUDITOR_PASSWORD = process.env.DEMO_AUDITOR_PASSWORD || 'Auditor@123';

describe('PayGuard PostgreSQL Integration, Concurrency & RBAC Suite', () => {
  let adminToken = '';
  let adminUserId = 0;
  let viewerToken = '';

  beforeAll(async () => {
    await ensureDbReady();

    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
      .expect(200);
    adminToken = adminLogin.body.token;
    adminUserId = adminLogin.body.user.id;

    const viewerLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: AUDITOR_EMAIL, password: AUDITOR_PASSWORD })
      .expect(200);
    viewerToken = viewerLogin.body.token;
  }, 15000);

  beforeEach(async () => {
    await request(app)
      .post('/api/reset-demo')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
  });

  afterAll(async () => {
    await pool.end();
  });

  describe('1. Health & Auth Guards', () => {
    it('returns 200 ok with database connected status on GET /api/health', async () => {
      const res = await request(app).get('/api/health').expect(200);
      expect(res.body.status).toBe('ok');
      expect(res.body.db).toBe('connected');
      expect(typeof res.body.latencyMs).toBe('number');
    });

    it('rejects unauthenticated access to GET /api/dashboard with 401', async () => {
      const res = await request(app).get('/api/dashboard').expect(401);
      expect(res.body.code).toBe('UNAUTHORIZED');
    });

    it('rejects invalid credentials on POST /api/auth/login with 401', async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: ADMIN_EMAIL, password: 'WrongPassword!' })
        .expect(401);
      expect(res.body.code).toBe('INVALID_CREDENTIALS');
    });

    it('allows VIEWER on GET /api/dashboard and blocks all write endpoints with 403 Forbidden', async () => {
      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: AUDITOR_EMAIL, password: AUDITOR_PASSWORD })
        .expect(200);
      expect(loginRes.body.user.role).toBe('VIEWER');

      const dashRes = await request(app)
        .get('/api/dashboard')
        .set('Authorization', `Bearer ${viewerToken}`)
        .expect(200);
      expect(Array.isArray(dashRes.body.accounts)).toBe(true);

      const createRes = await request(app)
        .post('/api/payouts')
        .set('Authorization', `Bearer ${viewerToken}`)
        .send({
          idempotencyKey: 'viewer-rbac-probe-0001',
          billReference: 'INV-RBAC-01',
          reserveAccountId: 1,
          vendorAccountId: 2,
          grossAmountPaise: 10003,
          tdsRatePercent: 2,
        })
        .expect(403);
      expect(createRes.body.code).toBe('FORBIDDEN');

      const reverseRes = await request(app)
        .post('/api/payouts/1/reverse')
        .set('Authorization', `Bearer ${viewerToken}`)
        .expect(403);
      expect(reverseRes.body.code).toBe('FORBIDDEN');

      const resetRes = await request(app)
        .post('/api/reset-demo')
        .set('Authorization', `Bearer ${viewerToken}`)
        .expect(403);
      expect(resetRes.body.code).toBe('FORBIDDEN');
    });
  });

  describe('2. Input Validation (Zod)', () => {
    it('rejects negative, float, invalid TDS rate, and identical reserve/vendor accounts with 400 fieldErrors', async () => {
      const negRes = await request(app)
        .post('/api/payouts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          idempotencyKey: 'zod-neg-0001',
          billReference: 'INV-NEG',
          reserveAccountId: 1,
          vendorAccountId: 2,
          grossAmountPaise: -1000,
          tdsRatePercent: 2,
        })
        .expect(400);
      expect(negRes.body.fieldErrors?.grossAmountPaise).toBeDefined();

      const floatRes = await request(app)
        .post('/api/payouts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          idempotencyKey: 'zod-float-0001',
          billReference: 'INV-FLOAT',
          reserveAccountId: 1,
          vendorAccountId: 2,
          grossAmountPaise: 100.5,
          tdsRatePercent: 2,
        })
        .expect(400);
      expect(floatRes.body.fieldErrors?.grossAmountPaise).toBeDefined();

      const tdsRes = await request(app)
        .post('/api/payouts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          idempotencyKey: 'zod-tds-0001',
          billReference: 'INV-TDS',
          reserveAccountId: 1,
          vendorAccountId: 2,
          grossAmountPaise: 10000,
          tdsRatePercent: 5,
        })
        .expect(400);
      expect(tdsRes.body.fieldErrors?.tdsRatePercent).toBeDefined();

      const sameAccRes = await request(app)
        .post('/api/payouts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          idempotencyKey: 'zod-same-acc-0001',
          billReference: 'INV-SAME',
          reserveAccountId: 1,
          vendorAccountId: 1,
          grossAmountPaise: 10000,
          tdsRatePercent: 2,
        })
        .expect(400);
      expect(sameAccRes.body.fieldErrors?.vendorAccountId).toBeDefined();
    });
  });

  describe('3. Simultaneous Duplicate Idempotency Race Condition', () => {
    it('processes 5 parallel identical requests as 1x 201 and 4x 200 replay, deducting once and rejecting payload mismatch with 409', async () => {
      const sharedKey = `race-idem-${Date.now()}`;
      const payload = {
        idempotencyKey: sharedKey,
        billReference: 'INV-RACE-10003',
        reserveAccountId: 1,
        vendorAccountId: 2,
        grossAmountPaise: 10003,
        tdsRatePercent: 2,
      };

      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(app)
            .post('/api/payouts')
            .set('Authorization', `Bearer ${adminToken}`)
            .send(payload)
        )
      );

      expect(responses.filter((r) => r.status >= 500)).toHaveLength(0);
      expect(responses.filter((r) => r.status === 201)).toHaveLength(1);

      const replays = responses.filter((r) => r.status === 200);
      expect(replays).toHaveLength(4);
      for (const replay of replays) {
        expect(replay.body.idempotentReplay).toBe(true);
      }

      const dash = await request(app)
        .get('/api/dashboard')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      const reserve = dash.body.accounts.find((a: { id: number }) => a.id === 1);
      expect(reserve.balance_paise).toBe(String(50000000 - 10003));
      expect(dash.body.audit.net_ledger_sum_paise).toBe('0');
      expect(dash.body.audit.is_balanced).toBe(true);

      const mismatchRes = await request(app)
        .post('/api/payouts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ ...payload, grossAmountPaise: 20000 })
        .expect(409);
      expect(mismatchRes.body.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
    }, 15000);
  });

  describe('4. Concurrent Overdraft & Deadlock Stress Test (20-Payout Hammer)', () => {
    it('handles 20 parallel ₹50,000 payouts against ₹5,00,000 reserve with 10x 201, 10x 422, 0x 500, and SUM(amount_paise) === 0', async () => {
      const batch = Date.now();
      const responses = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          request(app)
            .post('/api/payouts')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({
              idempotencyKey: `hammer-${batch}-${i}`,
              billReference: `HAMMER-${i + 1}`,
              reserveAccountId: 1,
              vendorAccountId: 2,
              grossAmountPaise: 5000000, // ₹50,000.00
              tdsRatePercent: 2,
            })
        )
      );

      const created = responses.filter((r) => r.status === 201);
      const rejected = responses.filter((r) => r.status === 422);
      const serverErrors = responses.filter((r) => r.status >= 500);

      expect(serverErrors).toHaveLength(0);
      expect(created).toHaveLength(10);
      expect(rejected).toHaveLength(10);
      for (const rej of rejected) {
        expect(rej.body.code).toBe('INSUFFICIENT_RESERVE_FUNDS');
      }

      const dash = await request(app)
        .get('/api/dashboard')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      const reserve = dash.body.accounts.find((a: { id: number }) => a.id === 1);
      expect(BigInt(reserve.balance_paise)).toBeGreaterThanOrEqual(0n);
      expect(reserve.balance_paise).toBe('0');
      expect(dash.body.audit.net_ledger_sum_paise).toBe('0');
      expect(dash.body.audit.is_balanced).toBe(true);

      const ledgerCheck = await pool.query<{ sum: string }>(
        'SELECT COALESCE(SUM(amount_paise), 0)::TEXT AS sum FROM ledger_entries'
      );
      expect(ledgerCheck.rows[0].sum).toBe('0');
    }, 20000);
  });

  describe('5. Immutable Reversal & Pool Leak Safety', () => {
    it('returns 404 without leaking transactions on missing payout reversal, and cleanly executes & guards credit-note reversals', async () => {
      // Trigger multiple 404 reversals to verify rollback + pool client release
      for (let i = 0; i < 3; i++) {
        const missing = await request(app)
          .post('/api/payouts/99999/reverse')
          .set('Authorization', `Bearer ${adminToken}`)
          .expect(404);
        expect(missing.body.code).toBe('PAYOUT_NOT_FOUND');
      }

      // Subsequent request succeeds cleanly
      const createRes = await request(app)
        .post('/api/payouts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          idempotencyKey: `rev-test-${Date.now()}`,
          billReference: 'INV-REV-1000',
          reserveAccountId: 1,
          vendorAccountId: 2,
          grossAmountPaise: 100000,
          tdsRatePercent: 10,
        })
        .expect(201);

      const payoutId = createRes.body.payout.id as number;
      expect(createRes.body.payout.initiated_by).toBe(adminUserId);

      // Reverse the settled payout
      await request(app)
        .post(`/api/payouts/${payoutId}/reverse`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      // Verify 4 compensating entries, exact restored balances, and reversed_by audit
      const entriesRes = await pool.query<{ count: string; sum: string }>(
        'SELECT COUNT(*)::TEXT AS count, SUM(amount_paise)::TEXT AS sum FROM ledger_entries WHERE payout_id = $1',
        [payoutId]
      );
      expect(entriesRes.rows[0].count).toBe('8'); // 4 original + 4 compensating
      expect(entriesRes.rows[0].sum).toBe('0');

      const dash = await request(app)
        .get('/api/dashboard')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      const reserve = dash.body.accounts.find((a: { id: number }) => a.id === 1);
      const vendor = dash.body.accounts.find((a: { id: number }) => a.id === 2);
      const tds = dash.body.accounts.find((a: { id: number }) => a.id === 3);
      const fee = dash.body.accounts.find((a: { id: number }) => a.id === 4);

      expect(reserve.balance_paise).toBe('50000000');
      expect(vendor.balance_paise).toBe('0');
      expect(tds.balance_paise).toBe('0');
      expect(fee.balance_paise).toBe('0');

      const reversedPayout = dash.body.payouts.find((p: { id: number }) => p.id === payoutId);
      expect(reversedPayout.status).toBe('REVERSED');
      expect(reversedPayout.reversed_by).toBe(adminUserId);
      expect(reversedPayout.reversed_by_name).toBe('FinOps Admin');

      // Second reversal attempt must return 409 PAYOUT_ALREADY_REVERSED
      const dupReverse = await request(app)
        .post(`/api/payouts/${payoutId}/reverse`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(409);
      expect(dupReverse.body.code).toBe('PAYOUT_ALREADY_REVERSED');
    }, 15000);
  });
});
