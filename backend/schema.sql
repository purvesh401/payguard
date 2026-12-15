CREATE TABLE IF NOT EXISTS accounts (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  account_type VARCHAR(30) NOT NULL CHECK (account_type IN ('OPERATING_RESERVE', 'VENDOR', 'TDS_TAX_VAULT', 'PLATFORM_FEE')),
  balance_paise BIGINT NOT NULL DEFAULT 0 CHECK (balance_paise >= 0)
);

CREATE TABLE IF NOT EXISTS payouts (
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

CREATE TABLE IF NOT EXISTS ledger_entries (
  id SERIAL PRIMARY KEY,
  payout_id INT NOT NULL REFERENCES payouts(id),
  account_id INT NOT NULL REFERENCES accounts(id),
  entry_type VARCHAR(10) NOT NULL CHECK (entry_type IN ('DEBIT', 'CREDIT')),
  amount_paise BIGINT NOT NULL,
  description VARCHAR(120) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO accounts (id, name, account_type, balance_paise) VALUES
  (1, 'Corporate Operating Reserve', 'OPERATING_RESERVE', 50000000),
  (2, 'Apex Cloud Infrastructure Pvt Ltd', 'VENDOR', 0),
  (3, 'Government TDS Tax Vault (Sec 194C/194J)', 'TDS_TAX_VAULT', 0),
  (4, 'PayGuard Platform Fee Revenue', 'PLATFORM_FEE', 0)
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('accounts', 'id'), COALESCE(MAX(id), 1)) FROM accounts;

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(120) UNIQUE NOT NULL,
  name VARCHAR(100) NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(20) NOT NULL CHECK (role IN ('ADMIN', 'VIEWER')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE payouts ADD COLUMN IF NOT EXISTS initiated_by INT REFERENCES users(id);
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS reversed_by INT REFERENCES users(id);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_payout_id ON ledger_entries(payout_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_account_id ON ledger_entries(account_id);
CREATE INDEX IF NOT EXISTS idx_payouts_created_at ON payouts(created_at DESC);
