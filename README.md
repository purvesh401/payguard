# PayGuard 🛡️
### B2B Vendor Payout, TDS Tax-Split & Double-Entry Settlement Engine

[![Node](https://img.shields.io/badge/Node-v20%2B-green.svg)](https://nodejs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-blue.svg)](https://www.postgresql.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.5-blue.svg)](https://www.typescriptlang.org/)
[![Zero ORM](https://img.shields.io/badge/ORM-None%20(Raw%20pg)-red.svg)]()
[![Vitest](https://img.shields.io/badge/Tested%20with-Vitest-yellow.svg)](https://vitest.dev/)

> **Live Console**: [https://payguard-demo.vercel.app](https://payguard-demo.vercel.app)  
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

## 🌐 $0 Zero-Cost Production Deployment Guide

Deploy PayGuard live on the internet with 100% free tiers across industry-standard platforms:

```text
  ┌──────────────────────┐        ┌──────────────────────┐        ┌──────────────────────┐
  │   Vercel (Free)      │ ───►   │   Render (Free)      │ ───►   │   Neon (Free)        │
  │   React / Vite UI    │ HTTPS  │   Node / Express API │ SSL    │   Serverless Postgres│
  └──────────────────────┘        └──────────────────────┘        └──────────────────────┘
```

### Step 1: Managed PostgreSQL Database (Neon.tech - 100% Free)
1. Sign up on **[Neon.tech](https://neon.tech)** using GitHub.
2. Create a project named `payguard`.
3. Copy the pooled PostgreSQL connection string from your Neon dashboard:
   ```text
   postgresql://user:password@ep-sample-pool.neon.tech/payguard?sslmode=require
   ```
*(PayGuard automatically initializes the schema and seeds the accounts on first boot).*

### Step 2: Deploy Backend API (Render.com - 100% Free)
1. Push your repository to GitHub.
2. Sign in to **[Render.com](https://render.com)** with your GitHub account.
3. Click **New +** > **Web Service** and connect your `payguard` repository.
4. Configure the service:
   - **Name**: `payguard-api`
   - **Root Directory**: `backend`
   - **Environment**: `Node`
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm start`
   - **Instance Type**: `Free`
5. Under **Environment Variables**, add:
   - `DATABASE_URL` = *(Your Neon PostgreSQL connection string from Step 1)*
6. Click **Deploy Web Service**. Once deployed, copy your Render URL (e.g. `https://payguard-api.onrender.com`).

### Step 3: Deploy Frontend Dashboard (Vercel - 100% Free)
1. Sign in to **[Vercel](https://vercel.com)** with your GitHub account.
2. Click **Add New...** > **Project** and import your `payguard` repository.
3. Configure the project:
   - **Framework Preset**: `Vite`
   - **Root Directory**: click Edit and select `frontend`
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
4. Under **Environment Variables**, add:
   - `VITE_API_URL` = `https://payguard-api.onrender.com` *(Your Render URL from Step 2)*
5. Click **Deploy**. Vercel will build and assign you a global HTTPS domain (e.g. `https://payguard.vercel.app`).

Your live full-stack B2B settlement engine is now active with live public URLs ready to share with interviewers!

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
