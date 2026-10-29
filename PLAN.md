# PayGuard: B2B Vendor Payout, TDS Tax-Split & Double-Entry Settlement Engine

## 1. System Architecture & Problem Statement

### 1.1 The Floating-Point Vulnerability in Financial Systems
Binary floating-point arithmetic (IEEE 754 standard, used by `FLOAT`, `DOUBLE`, and standard JavaScript `Number`) cannot precisely represent base-10 fractional numbers such as `0.1` or `0.2`. For example, in JavaScript:
```typescript
0.1 + 0.2 === 0.30000000000000004 // true
```
In high-throughput fintech platforms handling millions of vendor payments, micro-cent rounding errors accumulate exponentially, resulting in ledger drift, reconciliation mismatches, and compliance audit failures.

**PayGuard Architectural Decision:**
All monetary amounts are strictly represented as **integer minor units** (`BIGINT` paise in PostgreSQL, `bigint` in TypeScript).
$$\text{₹1.00} = 100\text{ paise}$$
$$\text{₹100.00} = 10,000\text{ paise}$$
$$\text{₹5,00,000.00} = 50,000,000\text{ paise}$$
This eliminates floating-point representation errors and guarantees exact arithmetic across calculations, persistence, and reconciliation.

---

### 1.2 The 3-Way Split & Penny-Remainder Allocation Rule
Every B2B vendor payout executes a 3-way split:
1. **Government TDS Tax Vault**: Deducted based on statutory tax law (e.g., Section 194C for contractors at 2%, or Section 194J for technical/professional fees at 10%).
2. **PayGuard Platform Payout Fee**: 1% flat platform processing revenue.
3. **Vendor Net Payout**: Remainder allocated to the vendor account.

When calculating percentage deductions on odd or fractional amounts, integer division truncates fractions. If fees and taxes were rounded independently without remainder reconciliation, paise would be lost or created from thin air.

**The Penny-Remainder Rule:**
$$\text{tdsPaise} = \left\lfloor \frac{\text{grossAmountPaise} \times \text{tdsRatePercent}}{100} \right\rfloor$$
$$\text{feePaise} = \left\lfloor \frac{\text{grossAmountPaise} \times 1}{100} \right\rfloor$$
$$\text{vendorNetPaise} = \text{grossAmountPaise} - \text{tdsPaise} - \text{feePaise}$$

By deriving `vendorNetPaise` as the residual difference, the conservation of money invariant is guaranteed to hold for every transaction:
$$(-\text{grossAmountPaise}) + \text{vendorNetPaise} + \text{tdsPaise} + \text{feePaise} \equiv 0$$

#### Example: Odd Prime Bill of ₹100.03 (10,003 paise) at 2% TDS
- Gross Amount: `10003` paise
- TDS (2%): `(10003 * 2) / 100 = 200` paise (₹2.00)
- Platform Fee (1%): `(10003 * 1) / 100 = 100` paise (₹1.00)
- Vendor Net: `10003 - 200 - 100 = 9703` paise (₹97.03)
- Ledger Check: `-10003 + 9703 + 200 + 100 = 0` (Zero paise lost).

---

### 1.3 Sorted Pessimistic Row Locking (`FOR UPDATE`) & Concurrency
Under concurrent traffic (e.g. multiple payout requests executing simultaneously or network retries), two failure modes threaten settlement systems:
1. **Read-Modify-Write Race Condition (Double-Spending)**: Two threads read balance ₹5,00,000 simultaneously; both approve a payout of ₹4,00,000; both commit, leaving the reserve overdrawn at negative balance.
2. **Circular Deadlocks**: Transaction A locks Account 1 then attempts to lock Account 2. Concurrently, Transaction B locks Account 2 then attempts to lock Account 1. The PostgreSQL transaction manager detects a deadlock cycle and aborts one transaction.

**PayGuard Solution:**
Inside an atomic transaction (`BEGIN ... COMMIT`), we collect all account IDs participating in the transfer:
$$\text{Account IDs} = [\text{reserveAccountId}, \text{vendorAccountId}, \text{TDS\_VAULT\_ID (3)}, \text{PLATFORM\_FEE\_ID (4)}]$$
We sort these IDs in strictly ascending numerical order (`ORDER BY id ASC`) and acquire row-level locks before evaluating balances or performing balance updates:
```sql
SELECT id, balance_paise 
FROM accounts 
WHERE id = ANY($1::int[]) 
ORDER BY id ASC 
FOR UPDATE;
```
Because every transaction locks accounts in the exact same deterministic sequence, circular wait dependencies are mathematically impossible, completely preventing deadlocks. Furthermore, row-level locks force concurrent payouts to serialize, ensuring liquidity checks run against current balances.

---

### 1.4 Database-Level Idempotency
Network timeouts often lead clients or automated webhooks to retry requests. Without idempotency, retries can duplicate debits.

**PayGuard Implementation:**
- The `payouts` table enforces `idempotency_key VARCHAR(100) UNIQUE NOT NULL`.
- Step 1 of the settlement transaction queries:
  ```sql
  SELECT * FROM payouts WHERE idempotency_key = $1;
  ```
- If a record with the key exists, the backend rolls back the transaction and immediately returns `HTTP 200` with:
  ```json
  {
    "idempotentReplay": true,
    "message": "Duplicate request blocked by idempotency_key",
    "payout": { ... }
  }
  ```
- No duplicate ledger entries or balance deductions can occur.

---

### 1.5 Immutable Double-Entry Ledger & Compensating Credit Notes
Financial ledgers must maintain an immutable audit trail. In PayGuard:
- Ledger rows are **insert-only**. `UPDATE` or `DELETE` statements are strictly prohibited on `ledger_entries`.
- Every payout creates 4 ledger entries:
  1. `DEBIT (-gross)` on Corporate Operating Reserve
  2. `CREDIT (+vendorNet)` on Vendor Account
  3. `CREDIT (+tds)` on TDS Tax Vault
  4. `CREDIT (+fee)` on Platform Fee Vault
- **Reversal via Compensating Credit Notes**:
  When a payout is reversed (`SETTLED -> REVERSED`), rather than modifying existing entries, 4 new compensating entries are appended in the opposite direction:
  1. `CREDIT (+gross)` on Corporate Operating Reserve
  2. `DEBIT (-vendorNet)` on Vendor Account
  3. `DEBIT (-tds)` on TDS Tax Vault
  4. `DEBIT (-fee)` on Platform Fee Vault
- **Global Invariant**:
  $$\sum \text{amount\_paise} \equiv 0 \quad \text{across all historical ledger entries}$$

---

## 2. File Tree & Line-Count Budgets

```text
payguard/
├── PLAN.md                        # Architecture blueprint & live progress tracker
├── README.md                      # Documentation, architecture diagrams & curl examples
├── backend/
│   ├── package.json               # Express, pg, cors, tsx, typescript, vitest
│   ├── tsconfig.json              # Strict TypeScript config
│   ├── schema.sql                 # DDL for accounts, payouts, ledger_entries + seed data
│   └── src/
│       ├── splitMath.ts           # Pure BigInt penny-remainder calculation function
│       ├── server.ts              # Express server & ACID SQL transactions (MAX 190 LINES)
│       └── splitMath.test.ts      # Vitest unit tests for financial math
└── frontend/
    ├── package.json               # Vite + React + TypeScript + Lucide + Tailwind CSS
    ├── index.html                 # App shell
    └── src/
        └── App.tsx                # Single-page B2B Payout Console & Reconciliation Dashboard
```

| File | Target Budget | Purpose |
|---|---|---|
| `backend/src/server.ts` | **< 190 lines** | Minimalist, zero-bloat Express + raw `pg` server |
| `backend/src/splitMath.ts` | **< 40 lines** | Pure financial split computation & invariants |
| `backend/schema.sql` | **< 80 lines** | Strict DDL, check constraints & seed accounts |
| `frontend/src/App.tsx` | **< 350 lines** | Interactive B2B console & real-time reconciliation |

---

## 3. Database Schema & Invariants Specification

### 3.1 `accounts` Table
```sql
CREATE TABLE accounts (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  account_type VARCHAR(30) NOT NULL CHECK (account_type IN ('OPERATING_RESERVE', 'VENDOR', 'TDS_TAX_VAULT', 'PLATFORM_FEE')),
  balance_paise BIGINT NOT NULL DEFAULT 0 CHECK (balance_paise >= 0)
);
```

### 3.2 `payouts` Table
```sql
CREATE TABLE payouts (
  id SERIAL PRIMARY KEY,
  idempotency_key VARCHAR(100) UNIQUE NOT NULL,
  bill_reference VARCHAR(50) NOT NULL,
  reserve_account_id INT NOT NULL REFERENCES accounts(id),
  vendor_account_id INT NOT NULL REFERENCES accounts(id),
  gross_amount_paise BIGINT NOT NULL CHECK (gross_amount_paise > 0),
  tds_paise BIGINT NOT NULL,
  fee_paise BIGINT NOT NULL,
  vendor_net_paise BIGINT NOT NULL,
  tds_rate_percent INT NOT NULL CHECK (tds_rate_percent IN (2, 10)),
  status VARCHAR(20) NOT NULL DEFAULT 'SETTLED' CHECK (status IN ('SETTLED', 'REVERSED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### 3.3 `ledger_entries` Table
```sql
CREATE TABLE ledger_entries (
  id SERIAL PRIMARY KEY,
  payout_id INT NOT NULL REFERENCES payouts(id),
  account_id INT NOT NULL REFERENCES accounts(id),
  entry_type VARCHAR(10) NOT NULL CHECK (entry_type IN ('DEBIT', 'CREDIT')),
  amount_paise BIGINT NOT NULL,
  description VARCHAR(120) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### 3.4 Seed Accounts
- **ID 1**: `Corporate Operating Reserve` (`OPERATING_RESERVE`, 50,000,000 paise = ₹5,00,000.00)
- **ID 2**: `Apex Cloud Infrastructure Pvt Ltd` (`VENDOR`, 0 paise)
- **ID 3**: `Government TDS Tax Vault (Sec 194C/194J)` (`TDS_TAX_VAULT`, 0 paise)
- **ID 4**: `PayGuard Platform Fee Revenue` (`PLATFORM_FEE`, 0 paise)

---

## 4. REST API Contract Specification

### 4.1 `GET /api/dashboard`
Returns live state of accounts, recent payouts, recent ledger records, and audit reconciliation sum.
- **Response**:
```json
{
  "accounts": [
    { "id": 1, "name": "Corporate Operating Reserve", "account_type": "OPERATING_RESERVE", "balance_paise": "49989997" }
  ],
  "payouts": [...],
  "ledger_entries": [...],
  "audit": {
    "net_ledger_sum_paise": "0",
    "total_entries": 8,
    "is_balanced": true
  }
}
```

### 4.2 `POST /api/payouts`
Executes an atomic payout split and ledger settlement.
- **Request Body**:
```json
{
  "idempotencyKey": "a9010072-a0b7-4f6c-8fe8-eb70624838bc",
  "billReference": "INV-2026-104",
  "reserveAccountId": 1,
  "vendorAccountId": 2,
  "grossAmountPaise": 10003,
  "tdsRatePercent": 2
}
```
- **Success Response (200 OK)**:
```json
{
  "success": true,
  "idempotentReplay": false,
  "payout": { ... }
}
```
- **Duplicate Request (200 OK - Replay)**:
```json
{
  "success": true,
  "idempotentReplay": true,
  "message": "Duplicate request blocked by idempotency_key",
  "payout": { ... }
}
```

### 4.3 `POST /api/payouts/:id/reverse`
Executes a compensating credit-note reversal on a settled payout.
- **Success Response (200 OK)**:
```json
{
  "success": true,
  "message": "Compensating credit-note reversal executed",
  "payoutId": 1
}
```

### 4.4 `POST /api/reset-demo`
Restores seed account balances and clears transactions for interactive demo reset.

---

## 5. Step-by-Step Implementation Checklist

- [x] **Phase 1: Database Setup & Infrastructure**
  - [x] Configure PostgreSQL connection (local or managed cloud via DATABASE_URL)
  - [x] Implement `backend/schema.sql` with check constraints and seed accounts
  - [x] Create `backend/package.json` and `backend/tsconfig.json`

- [x] **Phase 2: Pure Split Math & Unit Tests**
  - [x] Implement `backend/src/splitMath.ts` with `calculatePayoutSplit` and zero-sum invariant check
  - [x] Implement `backend/src/splitMath.test.ts` with Vitest (standard amounts, prime amounts, rejections)
  - [x] Run and pass all unit tests via `npm test`

- [x] **Phase 3: Express Backend with ACID SQL Transactions**
  - [x] Implement `backend/src/server.ts` (< 190 lines) with raw `pg` client
  - [x] Implement `GET /api/dashboard` with live reconciliation sum
  - [x] Implement `POST /api/payouts` with idempotency, sorted row locking (`ORDER BY id ASC FOR UPDATE`), liquidity check, split calculation, ledger entry creation, and balance updates
  - [x] Implement `POST /api/payouts/:id/reverse` with compensating credit notes
  - [x] Implement `POST /api/reset-demo`

- [x] **Phase 4: Single-Page Operational Console (Frontend)**
  - [x] Scaffold Vite + React + Tailwind frontend in `frontend/`
  - [x] Implement `frontend/src/App.tsx`:
    - [x] Live reconciliation banner (Emerald / Rose)
    - [x] 4 Account balance cards (₹ and paise)
    - [x] Execution and chaos testing panel (New Key vs Reuse Key duplicate retry)
    - [x] Settled payouts list with credit-note reversal button
    - [x] Color-coded double-entry ledger table

- [x] **Phase 5: Documentation & Final Verification**
  - [x] Create `README.md` with architecture diagrams, curl commands, and 4-commit git workflow
  - [x] Run full typecheck (`npx tsc --noEmit`) and tests (`npm test`) to verify 0 errors
  - [x] Update all checklist items to `[x]`
