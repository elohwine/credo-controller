-- Who keeps what: per organisation and per job (customer invoices, staff records, holiday...),
-- the system that holds the record. An organisation moves one job at a time, not one product.
CREATE TABLE IF NOT EXISTS org_capability_providers (
  org_tenant_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  provider TEXT NOT NULL,
  how TEXT NOT NULL CHECK (how IN ('here', 'file', 'api')),
  updated_by TEXT,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (org_tenant_id, capability)
);

-- Every record that came from another system keeps that system's id, what it became here, and
-- whether the last attempt worked. The same outside record is never brought in twice.
CREATE TABLE IF NOT EXISTS external_record_links (
  id TEXT PRIMARY KEY,
  org_tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  capability TEXT NOT NULL,
  external_type TEXT NOT NULL,
  external_id TEXT NOT NULL,
  local_type TEXT,
  local_id TEXT,
  sync_status TEXT NOT NULL CHECK (sync_status IN ('linked', 'failed')),
  last_error TEXT,
  error_count INTEGER NOT NULL DEFAULT 0,
  metadata TEXT,
  first_seen_at DATETIME NOT NULL,
  last_synced_at DATETIME NOT NULL,
  UNIQUE (org_tenant_id, provider, external_type, external_id)
);

CREATE INDEX IF NOT EXISTS idx_external_record_links_local ON external_record_links(org_tenant_id, local_type, local_id);
CREATE INDEX IF NOT EXISTS idx_external_record_links_capability ON external_record_links(org_tenant_id, capability, sync_status);

-- One row per file brought in or per live sync, for the history.
CREATE TABLE IF NOT EXISTS connected_sync_runs (
  id TEXT PRIMARY KEY,
  org_tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  capability TEXT NOT NULL,
  how TEXT NOT NULL,
  kind TEXT NOT NULL,
  added INTEGER NOT NULL DEFAULT 0,
  already_there INTEGER NOT NULL DEFAULT 0,
  problems INTEGER NOT NULL DEFAULT 0,
  run_by TEXT,
  finished_at DATETIME NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_connected_sync_runs_org ON connected_sync_runs(org_tenant_id, capability, finished_at);
