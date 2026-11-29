-- SGK edition: a small double-entry ledger fed from business_transactions (LedgerService).
-- Amounts are stored in minor units (pence) so a journal balances exactly.

CREATE TABLE IF NOT EXISTS ledger_accounts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
  system_key TEXT,
  -- Where the account sits on the reports: cost_of_sales, overheads, current_asset, fixed_asset,
  -- current_liability, long_term_liability. Equity and income need none.
  report_group TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, code)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_accounts_system
  ON ledger_accounts(tenant_id, system_key) WHERE system_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS ledger_journals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  journal_date TEXT NOT NULL,
  period TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'post',
  memo TEXT,
  currency TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  reverses_journal_id TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, source_type, source_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_ledger_journals_period ON ledger_journals(tenant_id, period);
CREATE INDEX IF NOT EXISTS idx_ledger_journals_date ON ledger_journals(tenant_id, journal_date);

CREATE TABLE IF NOT EXISTS ledger_lines (
  id TEXT PRIMARY KEY,
  journal_id TEXT NOT NULL REFERENCES ledger_journals(id),
  tenant_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES ledger_accounts(id),
  debit_minor INTEGER NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor INTEGER NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  currency TEXT NOT NULL,
  vat_code TEXT,
  description TEXT
);
CREATE INDEX IF NOT EXISTS idx_ledger_lines_journal ON ledger_lines(journal_id);
CREATE INDEX IF NOT EXISTS idx_ledger_lines_account ON ledger_lines(tenant_id, account_id);

CREATE TABLE IF NOT EXISTS ledger_periods (
  tenant_id TEXT NOT NULL,
  period TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'locked')),
  locked_by TEXT,
  locked_at TEXT,
  PRIMARY KEY (tenant_id, period)
);
