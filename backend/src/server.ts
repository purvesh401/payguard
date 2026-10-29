import 'dotenv/config';
import express, { Request, Response } from 'express';
import cors from 'cors';
import { Pool, PoolClient } from 'pg';
import fs from 'fs';
import path from 'path';
import { calculatePayoutSplit } from './splitMath';

const app = express();
app.use(cors());
app.use(express.json());

const connectionString = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/payguard';
const pool = new Pool({
  connectionString,
  ssl: connectionString.includes('localhost') || connectionString.includes('127.0.0.1')
    ? false
    : { rejectUnauthorized: false }
});

async function initDb() {
  try {
    const ddl = fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf-8');
    await pool.query(ddl);
    console.log('[PayGuard] PostgreSQL schema initialized successfully.');
  } catch (err: any) {
    console.error('[PayGuard] DB init warning:', err.message);
  }
}

app.get('/api/dashboard', async (_req: Request, res: Response) => {
  try {
    const accounts = await pool.query('SELECT * FROM accounts ORDER BY id ASC');
    const payouts = await pool.query('SELECT * FROM payouts ORDER BY created_at DESC LIMIT 25');
    const entries = await pool.query(`
      SELECT l.*, a.name as account_name 
      FROM ledger_entries l JOIN accounts a ON l.account_id = a.id 
      ORDER BY l.created_at DESC, l.id DESC LIMIT 50
    `);
    const audit = await pool.query(`
      SELECT COALESCE(SUM(amount_paise), 0)::TEXT AS net_ledger_sum_paise, COUNT(*)::INT AS total_entries 
      FROM ledger_entries
    `);
    res.json({
      accounts: accounts.rows,
      payouts: payouts.rows,
      ledger_entries: entries.rows,
      audit: { ...audit.rows[0], is_balanced: audit.rows[0].net_ledger_sum_paise === '0' }
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/payouts', async (req: Request, res: Response) => {
  const { idempotencyKey, billReference, reserveAccountId = 1, vendorAccountId = 2, grossAmountPaise, tdsRatePercent } = req.body;
  if (!idempotencyKey || !billReference || !grossAmountPaise || !tdsRatePercent) {
    return res.status(400).json({ error: 'Missing required payout fields' });
  }

  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query('SELECT * FROM payouts WHERE idempotency_key = $1', [idempotencyKey]);
    if (existing.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.json({ idempotentReplay: true, message: 'Duplicate request blocked by idempotency_key', payout: existing.rows[0] });
    }

    const accountIds = [Number(reserveAccountId), Number(vendorAccountId), 3, 4].sort((a, b) => a - b);
    const locked = await client.query('SELECT id, balance_paise FROM accounts WHERE id = ANY($1::int[]) ORDER BY id ASC FOR UPDATE', [accountIds]);
    const reserve = locked.rows.find(r => r.id === Number(reserveAccountId));
    const gross = BigInt(grossAmountPaise);

    if (!reserve || BigInt(reserve.balance_paise) < gross) {
      throw new Error('INSUFFICIENT_RESERVE_FUNDS');
    }

    const split = calculatePayoutSplit(gross, tdsRatePercent);
    const pRes = await client.query(
      `INSERT INTO payouts (idempotency_key, bill_reference, reserve_account_id, vendor_account_id, gross_amount_paise, tds_paise, fee_paise, vendor_net_paise, tds_rate_percent, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'SETTLED') RETURNING *`,
      [idempotencyKey, billReference, reserveAccountId, vendorAccountId, split.grossAmountPaise.toString(), split.tdsPaise.toString(), split.feePaise.toString(), split.vendorNetPaise.toString(), tdsRatePercent]
    );
    const payout = pRes.rows[0];

    const entries = [
      [payout.id, reserveAccountId, 'DEBIT', (-split.grossAmountPaise).toString(), `Reserve deduction for ${billReference}`],
      [payout.id, vendorAccountId, 'CREDIT', split.vendorNetPaise.toString(), `Net vendor payout for ${billReference}`],
      [payout.id, 3, 'CREDIT', split.tdsPaise.toString(), `TDS ${tdsRatePercent}% withholding for ${billReference}`],
      [payout.id, 4, 'CREDIT', split.feePaise.toString(), `Platform 1% fee for ${billReference}`]
    ];
    for (const [pid, aid, type, amt, desc] of entries) {
      await client.query('INSERT INTO ledger_entries (payout_id, account_id, entry_type, amount_paise, description) VALUES ($1, $2, $3, $4, $5)', [pid, aid, type, amt, desc]);
    }

    await client.query('UPDATE accounts SET balance_paise = balance_paise - $1 WHERE id = $2', [split.grossAmountPaise.toString(), reserveAccountId]);
    await client.query('UPDATE accounts SET balance_paise = balance_paise + $1 WHERE id = $2', [split.vendorNetPaise.toString(), vendorAccountId]);
    await client.query('UPDATE accounts SET balance_paise = balance_paise + $1 WHERE id = 3', [split.tdsPaise.toString()]);
    await client.query('UPDATE accounts SET balance_paise = balance_paise + $1 WHERE id = 4', [split.feePaise.toString()]);

    await client.query('COMMIT');
    res.status(201).json({ success: true, idempotentReplay: false, payout });
  } catch (err: any) {
    await client.query('ROLLBACK');
    res.status(err.message === 'INSUFFICIENT_RESERVE_FUNDS' ? 422 : 500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post('/api/payouts/:id/reverse', async (req: Request, res: Response) => {
  const payoutId = parseInt(req.params.id, 10);
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');
    const pRes = await client.query('SELECT * FROM payouts WHERE id = $1 FOR UPDATE', [payoutId]);
    if (pRes.rows.length === 0) return res.status(404).json({ error: 'Payout not found' });
    const payout = pRes.rows[0];
    if (payout.status === 'REVERSED') throw new Error('PAYOUT_ALREADY_REVERSED');

    const accountIds = [payout.reserve_account_id, payout.vendor_account_id, 3, 4].sort((a, b) => a - b);
    await client.query('SELECT id, balance_paise FROM accounts WHERE id = ANY($1::int[]) ORDER BY id ASC FOR UPDATE', [accountIds]);

    await client.query("UPDATE payouts SET status = 'REVERSED' WHERE id = $1", [payoutId]);

    const compEntries = [
      [payout.id, payout.reserve_account_id, 'CREDIT', payout.gross_amount_paise, `Reversal credit to reserve for ${payout.bill_reference}`],
      [payout.id, payout.vendor_account_id, 'DEBIT', (-BigInt(payout.vendor_net_paise)).toString(), `Reversal debit from vendor for ${payout.bill_reference}`],
      [payout.id, 3, 'DEBIT', (-BigInt(payout.tds_paise)).toString(), `Reversal debit from TDS vault for ${payout.bill_reference}`],
      [payout.id, 4, 'DEBIT', (-BigInt(payout.fee_paise)).toString(), `Reversal debit from fee vault for ${payout.bill_reference}`]
    ];
    for (const [pid, aid, type, amt, desc] of compEntries) {
      await client.query('INSERT INTO ledger_entries (payout_id, account_id, entry_type, amount_paise, description) VALUES ($1, $2, $3, $4, $5)', [pid, aid, type, amt, desc]);
    }

    await client.query('UPDATE accounts SET balance_paise = balance_paise + $1 WHERE id = $2', [payout.gross_amount_paise, payout.reserve_account_id]);
    await client.query('UPDATE accounts SET balance_paise = balance_paise - $1 WHERE id = $2', [payout.vendor_net_paise, payout.vendor_account_id]);
    await client.query('UPDATE accounts SET balance_paise = balance_paise - $1 WHERE id = 3', [payout.tds_paise]);
    await client.query('UPDATE accounts SET balance_paise = balance_paise - $1 WHERE id = 4', [payout.fee_paise]);

    await client.query('COMMIT');
    res.json({ success: true, message: 'Compensating credit-note reversal executed', payoutId });
  } catch (err: any) {
    await client.query('ROLLBACK');
    res.status(err.message === 'PAYOUT_ALREADY_REVERSED' ? 409 : 500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post('/api/reset-demo', async (_req: Request, res: Response) => {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('TRUNCATE TABLE ledger_entries, payouts RESTART IDENTITY CASCADE');
    await client.query('UPDATE accounts SET balance_paise = 0');
    await client.query('UPDATE accounts SET balance_paise = 50000000 WHERE id = 1');
    await client.query('COMMIT');
    res.json({ success: true, message: 'Demo data reset successfully' });
  } catch (err: any) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, async () => {
  console.log(`[PayGuard] Server running on port ${PORT}`);
  await initDb();
});
export default app;
