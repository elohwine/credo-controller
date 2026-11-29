-- SGK edition: bank accounts and imported statement lines, matched to the books (BankReconciliationService).

CREATE TABLE IF NOT EXISTS bank_accounts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  sort_code TEXT,
  account_last4 TEXT,
  currency TEXT NOT NULL,
  ledger_account_id TEXT NOT NULL REFERENCES ledger_accounts(id),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bank_accounts_tenant ON bank_accounts(tenant_id);

CREATE TABLE IF NOT EXISTS bank_statement_lines (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  bank_account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  line_date TEXT NOT NULL,
  description TEXT NOT NULL,
  reference TEXT,
  -- Signed: money in is positive, money out negative. Minor units.
  amount_minor INTEGER NOT NULL,
  balance_minor INTEGER,
  ref_hash TEXT NOT NULL,
  import_id TEXT,
  status TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'matched')),
  created_at TEXT NOT NULL,
  UNIQUE (bank_account_id, line_date, amount_minor, ref_hash)
);
CREATE INDEX IF NOT EXISTS idx_bank_lines_account ON bank_statement_lines(bank_account_id, line_date);

CREATE TABLE IF NOT EXISTS bank_matches (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  line_id TEXT NOT NULL UNIQUE REFERENCES bank_statement_lines(id),
  match_type TEXT NOT NULL CHECK (match_type IN ('allocation', 'journal')),
  target_id TEXT NOT NULL,
  journal_id TEXT,
  matched_by TEXT,
  matched_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bank_matches_target ON bank_matches(tenant_id, match_type, target_id);
