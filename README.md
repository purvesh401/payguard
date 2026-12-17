# PayGuard 🛡️
### B2B Vendor Payout, TDS Tax-Split & Double-Entry Settlement Engine

[![Node](https://img.shields.io/badge/Node-v20%2B-green.svg)](https://nodejs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-blue.svg)](https://www.postgresql.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.5-blue.svg)](https://www.typescriptlang.org/)
[![Zero ORM](https://img.shields.io/badge/ORM-None%20(Raw%20pg)-red.svg)]()
[![Vitest](https://img.shields.io/badge/Tested%20with-Vitest-yellow.svg)](https://vitest.dev/)

> **Live FinOps Console**: [https://payguard-beryl.vercel.app/](https://payguard-beryl.vercel.app/)  
> *Hosted on Render free tier—the first API request after idle periods may take ~30–50 seconds to wake up.*  
> **API Health**: [https://payguard-f97d.onrender.com/api/health](https://payguard-f97d.onrender.com/api/health) (`GET /api/health`)  
> **Interactive OpenAPI Docs**: [https://payguard-f97d.onrender.com/api/docs](https://payguard-f97d.onrender.com/api/docs) (Swagger UI with Bearer JWT auth)

PayGuard is a production-grade B2B vendor payout and double-entry settlement engine designed for maximum backend engineering depth, strict financial correctness, and 100% code readability.

---

## 🏛️ System Architecture

```text
[ Client / FinOps Console / Reliability Lab ]
               │
               ▼
   JWT Auth + RBAC (ADMIN / VIEWER) ──► Zod Validation (400 fieldErrors)
               │
               ▼
   POST /api/payouts { idempotencyKey, billReference, grossAmountPaise, tdsRatePercent }
               │
   ┌───────────┴─────────────────────────────────────────────────────────────────┐
   │ ACID TRANSACTION (PostgreSQL)                                               │
   │                                                                             │
   │ 1. Idempotency & 23505 Race Recovery                                        │
   │    SELECT * FROM payouts WHERE idempotency_key = $1 (pre-lock & post-lock)  │
   │    + catch 23505 unique_violation -> verify payload -> 200 Replay or 409    │
   │                                                                             │
   │ 2. Sorted Pessimistic Row Locking                                           │
   │    SELECT id, balance_paise FROM accounts                                   │
   │    WHERE id = ANY($1) ORDER BY id ASC FOR UPDATE;                           │
   │                                                                             │
   │ 3. Liquidity Verification                                                   │
   │    Reserve.balance_paise >= grossAmountPaise (else 422 INSUFFICIENT_FUNDS)  │
   │                                                                             │
   │ 4. Pure BigInt 3-Way Split (Penny-Remainder Rule)                           │
   │    vendorNet = gross - tds - fee                                            │
   │    Invariant: (-gross) + vendorNet + tds + fee === 0                        │
   │                                                                             │
   │ 5. Insert Payout (Audit Attribution) & 4 Ledger Rows                        │
   │    payouts.initiated_by = req.user.userId (reversed_by on credit note)      │
   │    - Reserve Account:      DEBIT  (-gross)                                  │
   │    + Vendor Account:       CREDIT (+vendorNet)                              │
   │    + TDS Tax Vault:        CREDIT (+tds)                                    │
   │    + Platform Fee Revenue: CREDIT (+fee)                                    │
   │                                                                             │
   │ 6. Update Vault Balances & COMMIT                                           │
   └──────────────────────────┬──────────────────────────────────────────────────┘
                              ▼
        Audited Invariant: SUM(amount_paise) === 0
```

---

## 🔐 Role-Based Access Control (Demo Credentials)

PayGuard provides **1-click Demo Login** buttons on the sign-in screen (zero signup wall) plus a **1-click Switch Role** toggle in the console navbar so reviewers can verify server-side RBAC live:

| Persona | Email | Password | Role | Permitted Operations |
|---|---|---|---|---|
| **FinOps Admin** | `admin@payguard.dev` | `Admin@123` | `ADMIN` | Full access: `GET /api/dashboard`, `POST /api/payouts`, `/reverse`, `/reset-demo`, and Reliability Lab probes |
| **Compliance Auditor** | `auditor@payguard.dev` | `Auditor@123` | `VIEWER` | Read-only audit: `GET /api/dashboard`, CSV export, and live `403 Forbidden` RBAC probe on write endpoints |

*Note: Demo credentials can be overridden via `DEMO_ADMIN_PASSWORD` and `DEMO_AUDITOR_PASSWORD`. Users are seeded idempotently on cold start (`ON CONFLICT (email) DO NOTHING`) using `bcryptjs` (10 rounds).*

---

## ⚖️ Naive Implementation vs. PayGuard Production Architecture

| Production Failure Mode | Naive Implementation | PayGuard Production Architecture |
|---|---|---|
| **Ledger Drift** | `FLOAT / DOUBLE` in DB (`0.1 + 0.2 !== 0.3`) | Integer minor units (`BIGINT` paise in PostgreSQL, `bigint` in TypeScript) |
| **Penny Truncation** | Independent rounding of tax and platform fees | Penny-Remainder derivation allocating residual difference to the vendor |
| **Double-Spending** | Unsynchronized `UPDATE balance` checks | Sorted Pessimistic Row Locking (`ORDER BY id ASC FOR UPDATE`) |
| **Circular Deadlocks** | Random row locking order across concurrent payouts | Deterministic deduplicated ascending ID lock acquisition |
| **Network Retries & Races** | Duplicate payout deductions under simultaneous requests | `UNIQUE(idempotency_key)` + `23505` recovery (`200` replay vs. `409` mismatch) |
| **Audit Tampering** | Mutating historical ledger rows (`UPDATE / DELETE`) | Append-only immutable double-entry journal with actor-attributed credit notes |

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
To prevent both **double-spending** and **circular deadlocks** under concurrent payouts, all participating account IDs are deduplicated and locked in strictly ascending ID order:
```sql
SELECT id, balance_paise FROM accounts WHERE id = ANY($1::int[]) ORDER BY id ASC FOR UPDATE;
```

### 4. Race-Safe Database Idempotency Protection
A unique constraint on `idempotency_key`, combined with pre-lock/post-lock checks and PostgreSQL `23505` exception recovery, guarantees simultaneous retries return `idempotentReplay: true` (`200`) when payloads match—or `409 IDEMPOTENCY_PAYLOAD_MISMATCH` if reused with altered parameters.

### 5. Immutable Double-Entry Ledger & Credit-Note Reversals
Ledger entries are append-only. Cancellations do not modify or delete historical rows; instead, they append 4 compensating credit-note entries and record `reversed_by` attribution, preserving the permanent audit trail.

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

The database schema (`backend/schema.sql`) and demo RBAC users are initialized idempotently via memoized `ensureDbReady()` middleware on first `/api` request.

### 3. Start Backend
```bash
cd backend
npm install
npm test       # Run fast Vitest financial math unit tests (7 tests)
npm run dev    # Starts Express server on port 3001 (Swagger UI at /api/docs)
```

### 4. Start Frontend
```bash
cd frontend
npm install
npm run dev    # Starts Vite UI on http://localhost:5173
```

---

## ⚙️ Environment Configuration

### Backend (`backend/.env`)
| Variable | Description | Default / Requirement |
|---|---|---|
| `DATABASE_URL` | PostgreSQL connection string (supports SSL parameters for managed databases) | `postgresql://postgres:postgres@localhost:5432/payguard` |
| `PORT` | HTTP server listener port | `3001` |
| `JWT_SECRET` | Secret key used to sign/verify 24h Bearer JWTs | Required in `NODE_ENV=production`; safe dev fallback locally |

### Frontend (`frontend/.env`)
| Variable | Description | Default |
|---|---|---|
| `VITE_API_URL` | Base URL of the backend API service | `""` (proxies `/api` locally) |

---

## 📡 REST API & cURL Examples

### 1. Authenticate & Export Bearer Token
```bash
TOKEN=$(curl -s -X POST http://localhost:3001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@payguard.dev","password":"Admin@123"}' | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.token)")
```

### 2. Check Service Health & OpenAPI Docs
```bash
curl -s http://localhost:3001/api/health
# Interactive Swagger UI: http://localhost:3001/api/docs
```

### 3. Get Live Audit Dashboard
```bash
curl -X GET http://localhost:3001/api/dashboard \
  -H "Authorization: Bearer $TOKEN"
```

### 4. Execute Atomic Payout (₹100.03 at 2% TDS)
```bash
curl -X POST http://localhost:3001/api/payouts \
  -H "Authorization: Bearer $TOKEN" \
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

### 5. Test Idempotency Replay (Send identical key again)
```bash
curl -X POST http://localhost:3001/api/payouts \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "idempotencyKey": "a1b2c3d4-e5f6-4a7b-8c9d-0123456789ab",
    "billReference": "INV-2026-104",
    "grossAmountPaise": 10003,
    "tdsRatePercent": 2
  }'
```
*Returns HTTP `200` with `idempotentReplay: true` when parameters match, or HTTP `409 IDEMPOTENCY_PAYLOAD_MISMATCH` if altered.*

### 6. Issue Compensating Credit-Note Reversal & Reset Demo
```bash
curl -X POST http://localhost:3001/api/payouts/1/reverse \
  -H "Authorization: Bearer $TOKEN"

curl -X POST http://localhost:3001/api/reset-demo \
  -H "Authorization: Bearer $TOKEN"
```

---

## 🧪 Concurrency & Integration Verification

PayGuard separates fast pure-math unit tests (`npm test`) from destructive PostgreSQL concurrency integration tests (`npm run test:integration`, guarded so remote production databases are never truncated accidentally without `TEST_DATABASE_URL` or `ALLOW_REMOTE_TEST_DB=true`).

```bash
# 1. Pure financial math unit tests (7 tests — no database required)
cd backend && npm test

# 2. TypeScript typechecking & frontend production build
cd backend && npx tsc --noEmit
cd frontend && npm run build

# 3. Supertest + PostgreSQL concurrency & RBAC integration suite (requires local or dedicated test DB)
cd backend && TEST_DATABASE_URL="postgresql://postgres:postgres@localhost:5432/payguard_test" npm run test:integration
```

### Integration Suite Coverage (`backend/src/payouts.integration.test.ts`)
- **Health & RBAC Guards**: Verifies `200` health probe, `401` on missing/invalid auth, and `403 Forbidden` enforcement for `VIEWER` across `POST /api/payouts`, `/reverse`, and `/reset-demo`.
- **Zod Boundary Validation**: Verifies `400 fieldErrors` on negative/float paise, unsupported TDS rates (`5`), and identical reserve/vendor accounts.
- **Simultaneous Idempotency Race (`1x 201 / 4x 200`)**: Fires 5 parallel requests with an identical `idempotencyKey`, asserting zero `500` errors, single deduction (`50000000 - 10003`), `SUM(amount_paise) === 0`, and `409 IDEMPOTENCY_PAYLOAD_MISMATCH` on parameter tampering.
- **20-Payout Overdraft Hammer (`10x 201 / 10x 422`)**: Fires 20 parallel `₹50,000` payouts against the `₹5,00,000` reserve, asserting zero deadlocks/`500`s, exact `10x 201` + `10x 422 INSUFFICIENT_RESERVE_FUNDS`, non-negative reserve balance (`0`), and `SUM(amount_paise) === 0`.
- **Reversal & Pool Leak Safety**: Verifies `404` on missing payouts rolls back cleanly with zero leaked transactions, and settled payout reversal appends 4 compensating entries with `reversed_by` attribution and `409 PAYOUT_ALREADY_REVERSED` on replay.

*(You can also trigger the live parallel idempotency retry, 10-payout lock/overdraft stress, and `403` RBAC probes directly from the UI inside the collapsible **Backend Reliability Lab**.)*

---

## 🏗️ Known Production Trade-Offs & Next Evolution

- **Stateless JWTs vs. Revocable Sessions**: Current 24h stateless JWTs optimize horizontal serverless scaling with zero DB lookups on standard route authorization; multi-tenant enterprise rollout would introduce short-lived access tokens paired with an HTTP-only refresh-token revocation store.
- **Synchronous Settlement vs. Transactional Outbox**: Settlement currently commits inside a single PostgreSQL ACID transaction; integrating external banking rails (NEFT/IMPS/RTGS webhooks) would add an `outbox_events` table written inside the same DB transaction and drained asynchronously by idempotent workers.
- **Offset `LIMIT` Queries vs. Keyset Cursor Pagination**: Dashboard queries currently return the latest 25 payouts and 50 ledger entries; scaling to million-row ledgers would replace `LIMIT` views with indexed keyset cursor pagination (`(created_at, id) < ($1, $2)`).
