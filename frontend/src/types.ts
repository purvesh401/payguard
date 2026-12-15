export type UserRole = 'ADMIN' | 'VIEWER';

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: UserRole;
}

export interface AuthSession {
  token: string;
  user: AuthUser;
}

export interface Account {
  id: number;
  name: string;
  account_type: string;
  balance_paise: string;
}

export interface Payout {
  id: number;
  idempotency_key: string;
  bill_reference: string;
  gross_amount_paise: string;
  vendor_net_paise: string;
  tds_paise: string;
  fee_paise: string;
  tds_rate_percent: number;
  status: 'SETTLED' | 'REVERSED';
  initiated_by?: number | null;
  reversed_by?: number | null;
  initiated_by_name?: string | null;
  reversed_by_name?: string | null;
  created_at: string;
}

export interface LedgerEntry {
  id: number;
  payout_id: number;
  account_id: number;
  account_name?: string;
  entry_type: 'DEBIT' | 'CREDIT';
  amount_paise: string;
  description: string;
  created_at: string;
}

export interface Audit {
  net_ledger_sum_paise: string;
  total_entries: number;
  is_balanced: boolean;
}

export interface DashboardData {
  accounts: Account[];
  payouts: Payout[];
  ledger_entries: LedgerEntry[];
  audit: Audit;
}

export interface VendorPreset {
  id: string;
  name: string;
  pan: string;
  gstin: string;
  category: string;
  tdsRate: 2 | 10;
  tdsSection: string;
  defaultRef: string;
  defaultAmount: string;
}
