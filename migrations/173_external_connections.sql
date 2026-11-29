-- A live Xero or SenseHR link for one organisation. Separate from org_books_connections,
-- which is the Zoho Books link and holds one row per organisation. Tokens and API keys
-- stay in this table and are never returned by the API.

CREATE TABLE IF NOT EXISTS org_external_connections (
  org_tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  external_org_id TEXT,
  external_org_name TEXT,
  refresh_token TEXT,
  access_token TEXT,
  access_expires_at TEXT,
  api_key TEXT,
  employees_url TEXT,
  absences_url TEXT,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (org_tenant_id, provider)
);

CREATE TABLE IF NOT EXISTS org_external_oauth_states (
  state TEXT PRIMARY KEY,
  org_tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
