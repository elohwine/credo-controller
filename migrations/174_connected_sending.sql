-- Sending records to the system that keeps the books (Xero first). Nothing is sent until an owner
-- or admin turns sending on and says where records land; organisations that never do keep today's
-- import-only link.

-- Where invoices, bills and payments land in the other system, and the first day to send from.
CREATE TABLE IF NOT EXISTS connected_sending_settings (
  org_tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  sales_account TEXT,
  purchase_account TEXT,
  sales_tax_type TEXT,
  purchase_tax_type TEXT,
  payment_account TEXT,
  send_from TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (org_tenant_id, provider)
);

-- What the organisation approved when it connected, and how far the changes read has got.
CREATE TABLE IF NOT EXISTS connected_link_state (
  org_tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  scopes TEXT,
  changes_since TEXT,
  reconciled_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (org_tenant_id, provider)
);

-- One row per record sent (or waiting to be sent). The idempotency key is the outbox dedupe key,
-- so a retry never makes a second invoice, bill or payment.
CREATE TABLE IF NOT EXISTS connected_send_items (
  id TEXT PRIMARY KEY,
  org_tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  capability TEXT NOT NULL,
  event_kind TEXT NOT NULL CHECK (event_kind IN ('obligation', 'allocation', 'cancel')),
  local_id TEXT NOT NULL,
  obligation_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('waiting', 'sent', 'failed', 'skipped')),
  external_id TEXT,
  external_number TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (org_tenant_id, provider, event_kind, local_id)
);

CREATE INDEX IF NOT EXISTS idx_connected_send_items_status ON connected_send_items(org_tenant_id, provider, status);
CREATE INDEX IF NOT EXISTS idx_connected_send_items_obligation ON connected_send_items(org_tenant_id, obligation_id);
