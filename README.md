# PayGuard 🛡️
### B2B Vendor Payout, TDS Tax-Split & Double-Entry Settlement Engine

[![Node](https://img.shields.io/badge/Node-v20%2B-green.svg)](https://nodejs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-blue.svg)](https://www.postgresql.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.5-blue.svg)](https://www.typescriptlang.org/)
[![Zero ORM](https://img.shields.io/badge/ORM-None%20(Raw%20pg)-red.svg)]()
[![Vitest](https://img.shields.io/badge/Tested%20with-Vitest-yellow.svg)](https://vitest.dev/)

> **Live FinOps Console**: [https://payguard-beryl.vercel.app/](https://payguard-beryl.vercel.app/)  
> **API Health**: `GET /api/dashboard`

PayGuard is a production-grade B2B vendor payout and double-entry settlement engine designed for maximum backend engineering depth, strict financial correctness, and 100% code readability.

---

## 🏛️ System Architecture

```text
[ Client / Webhook / Dashboard ]
               │
               ▼
   POST /api/payouts { idempotencyKey, grossAmountPaise, tdsRatePercent }
               │
   ┌───────────┴──────────────────────────────────────────────┐
   │ ACID TRANSACTION (PostgreSQL)                           │
   │                                                          │
   │ 1. Idempotency Check                                     │
   │    SELECT * FROM payouts WHERE idempotency_key = $1      │
   │    -> Match? ROLLBACK & Replay HTTP 200 payload.         │
   │                                                          │
   │ 2. Sorted Pessimistic Row Locking                        │
   │    SELECT id, balance_paise FROM accounts                │
   │    WHERE id = ANY($1) ORDER BY id ASC FOR UPDATE;        │
   │                                                          │
   │ 3. Liquidity Verification                                │
   │    Reserve.balance_paise >= grossAmountPaise             │
   │                                                          │
   │ 4. Pure BigInt 3-Way Split (Penny-Remainder Rule)        │
   │    vendorNet = gross - tds - fee                         │
   │    Invariant: (-gross) + vendorNet + tds + fee === 0     │
   │                                                          │
   │ 5. Insert Settled Payout & 4 Ledger Rows                 │
   │    - Reserve Account:      DEBIT  (-gross)               │
   │    + Vendor Account:       CREDIT (+vendorNet)           │
   │    + TDS Tax Vault:        CREDIT (+tds)                 │
   │    + Platform Fee Revenue: CREDIT (+fee)                 │
   │                                                          │
   │ 6. Update Vault Balances & COMMIT                        │
   └──────────────────────────┬───────────────────────────────┘
                              ▼
        Audited Invariant: SUM(amount_paise) === 0
```

---

## ⚖️ Naive Implementation vs. PayGuard Production Architecture

| Production Failure Mode | Naive Implementation | PayGuard Production Architecture |
|---|---|---|
| **Ledger Drift** | `FLOAT / DOUBLE` in DB (`0.1 + 0.2 !== 0.3`) | Integer minor units (`BIGINT` paise in PostgreSQL, `bigint` in TypeScript) |
| **Penny Truncation** | Independent rounding of tax and platform fees | Penny-Remainder derivation allocating residual difference to the vendor |
| **Double-Spending** | Unsynchronized `UPDATE balance` checks | Sorted Pessimistic Row Locking (`ORDER BY id ASC FOR UPDATE`) |
| **Circular Deadlocks** | Random row locking order across concurrent payouts | Deterministic ascending ID lock acquisition |
| **Network Retries** | Duplicate payout deductions and double disbursements | Unique database constraint on `idempotency_key` with HTTP 200 replay |
| **Audit Tampering** | Mutating historical ledger rows (`UPDATE / DELETE`) | Append-only immutable double-entry journal with compensating credit notes |

---

## 🇮🇳 Statutory Indian TDS Withholding Framework

In corporate Accounts Payable workflows across India, vendor payouts must withhold statutory **Tax Deducted at Source (TDS)** before disbursing net funds to vendor bank accounts:

* **Section 194C (Contractors & Subcontractors — 2%)**: Applies to contracts for infrastructure, cloud compute hosting, catering, logistics, and advertisement.
* **Section 194J (Professional & Technical Services — 10%)**: Applies to professional legal advisory, audit retainers, architectural consulting, and technical design retainers.

PayGuard computes TDS withholding atomically and transfers tax amounts directly into the dedicated **Government TDS Tax Vault (ID 3)**, ensuring readiness for Form 26Q quarterly filings while routing platform margins to the Platform Fee Vault (ID 4).

---

## 💡 Key Engineering Invariants

### 1. Zero Floating-Point Precision Loss
Binary IEEE 754 floating-point arithmetic causes precision drift (`0.1 + 0.2 === 0.30000000000000004`). PayGuard stores all monetary amounts in **integer minor units** (`BIGINT` paise in PostgreSQL, `bigint` in TypeScript).
$$\text{₹100.00} = 10,000 \text{ paise}$$
$$\text{₹5,00,000.00} = 50,000,000 \text{ paise}$$

### 2. The 3-Way Split & Penny-Remainder Rule
Vendor bill payouts deduct statutory **TDS Tax** (2% Sec 194C or 10% Sec 194J) and a **1% Platform Fee**. To eliminate fractional truncation errors on odd prime amounts (e.g. ₹100.03 = 10,003 paise):
$$\text{tdsPaise} = \lfloor (\text{gross} \times \text{tdsRate}) / 100 \rfloor$$
$$\text{feePaise} = \lfloor (\text{gross} \times 1) / 100 \rfloor$$
$$\text{vendorNetPaise} = \text{gross} - \text{tdsPaise} - \text{feePaise}$$
$$\therefore (-\text{gross}) + \text{vendorNet} + \text{tds} + \text{fee} \equiv 0$$

### 3. Sorted Pessimistic Row Locking (`FOR UPDATE`)
To prevent both **double-spending** and **circular deadlocks** under concurrent payouts, all participating account IDs are locked in strictly ascending ID order:
```sql
SELECT id, balance_paise FROM accounts WHERE id = ANY($1::int[]) ORDER BY id ASC FOR UPDATE;
```

### 4. Database-Level Idempotency Protection
A unique constraint on `idempotency_key` ensures network retry requests return a safe `idempotentReplay: true` HTTP 200 response without duplicate ledger entries or fund deductions.

### 5. Immutable Double-Entry Ledger & Credit-Note Reversals
Ledger entries are append-only. Cancellations do not modify or delete historical rows; instead, they append 4 compensating credit-note entries, preserving the permanent audit trail.

---

## ⚡ Quick Start & Database Setup

### 1. Prerequisites
- Node.js 20+
- A running PostgreSQL database (local or cloud)

### 2. Configure Database Connection
PayGuard connects directly to PostgreSQL via the `DATABASE_URL` environment variable. By default, it connects to:
```text
postgresql://postgres:postgres@localhost:5432/payguard
```

You can connect to:
- **Local PostgreSQL**: Create a database named `payguard` (`createdb payguard`).
- **Managed Cloud PostgreSQL (e.g., [Neon.tech](https://neon.tech))**: Create a free Postgres instance and set `DATABASE_URL`:
  ```bash
  # Windows PowerShell
  $env:DATABASE_URL="postgresql://user:password@ep-sample-pool.neon.tech/payguard?sslmode=require"
  
  # Linux / macOS
  export DATABASE_URL="postgresql://user:password@ep-sample-pool.neon.tech/payguard?sslmode=require"
  ```
The database tables and seed accounts are automatically initialized on server startup via `backend/schema.sql`.

### 3. Start Backend
```bash
cd backend
npm install
npm test       # Run Vitest financial math unit tests (7 tests)
npm run dev    # Starts Express server on port 3001
```

### 4. Start Frontend
```bash
cd frontend
npm install
npm run dev    # Starts Vite UI on http://localhost:5173
```

---

## ⚙️ Environment Configuration

PayGuard uses environment variables to configure database connectivity and client routing across local and production environments:

### Backend (`backend/.env`)
| Variable | Description | Default |
|---|---|---|
| `DATABASE_URL` | PostgreSQL connection string (supports SSL parameters for managed databases) | `postgresql://postgres:postgres@localhost:5432/payguard` |
| `PORT` | HTTP server listener port | `3001` |

### Frontend (`frontend/.env`)
| Variable | Description | Default |
|---|---|---|
| `VITE_API_URL` | Base URL of the backend API service | `""` (proxies to `/api` locally) |

---

## 📡 REST API & cURL Examples

### 1. Get Live Audit Dashboard
```bash
curl -X GET http://localhost:3001/api/dashboard
```

### 2. Execute Atomic Payout (₹100.03 at 2% TDS)
```bash
curl -X POST http://localhost:3001/api/payouts \
  -H "Content-Type: application/json" \
  -d '{
    "idempotencyKey": "a1b2c3d4-e5f6-4a7b-8c9d-0123456789ab",
    "billReference": "INV-2026-104",
    "reserveAccountId": 1,
    "vendorAccountId": 2,
    "grossAmountPaise": 10003,
    "tdsRatePercent": 2
  }'
```

### 3. Test Idempotency Replay (Send identical key again)
```bash
curl -X POST http://localhost:3001/api/payouts \
  -H "Content-Type: application/json" \
  -d '{
    "idempotencyKey": "a1b2c3d4-e5f6-4a7b-8c9d-0123456789ab",
    "billReference": "INV-2026-104",
    "grossAmountPaise": 10003,
    "tdsRatePercent": 2
  }'
```
*Response returns HTTP 200 with `idempotentReplay: true` and blocks duplicate deductions.*

### 4. Issue Compensating Credit-Note Reversal
```bash
curl -X POST http://localhost:3001/api/payouts/1/reverse
```

### 5. Reset Demo Environment
```bash
curl -X POST http://localhost:3001/api/reset-demo
```

---

## 🧪 Verification & Testing

```bash
# Run backend financial split math tests (Vitest)
cd backend && npm test

# Typecheck backend code
cd backend && npx tsc --noEmit

# Build production frontend bundle
cd frontend && npm run build
```
