-- Files that arrived with a purchase, such as the supplier invoice PDF on an HSS email.
-- The bytes stay here. The request detail lists the name and type, and opens one file at a time.

CREATE TABLE IF NOT EXISTS request_files (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  content BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_request_files_owner
  ON request_files (tenant_id, request_id);
