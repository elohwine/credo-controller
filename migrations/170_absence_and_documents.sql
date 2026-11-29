-- Sickness and other absence the manager records on the person file (as opposed to leave the
-- person asked for). "Off sick" on the person's work file reads these and sick leave requests.
CREATE TABLE IF NOT EXISTS absence_records (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  -- sickness | other
  absence_type TEXT NOT NULL DEFAULT 'sickness',
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  days REAL NOT NULL DEFAULT 0,
  -- self_certified | fit_note | none
  evidence TEXT NOT NULL DEFAULT 'none',
  reason TEXT,
  return_to_work_note TEXT,
  recorded_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_absence_records_person ON absence_records (tenant_id, employee_id, start_date);

-- Contracts, policies and certificates given to staff. Stored like job intake attachments.
-- employee_id empty = for everyone on the team.
CREATE TABLE IF NOT EXISTS employee_documents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  employee_id TEXT,
  title TEXT NOT NULL,
  -- contract | policy | certificate | other
  doc_type TEXT NOT NULL DEFAULT 'policy',
  requires_signature INTEGER NOT NULL DEFAULT 0,
  filename TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  content BLOB NOT NULL,
  uploaded_by TEXT,
  created_at TEXT NOT NULL,
  withdrawn_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_employee_documents_owner ON employee_documents (tenant_id, employee_id);

-- One signature per person per document. The document's fingerprint is kept with it, so the
-- record shows exactly which file was signed.
CREATE TABLE IF NOT EXISTS document_acknowledgements (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  document_id TEXT NOT NULL REFERENCES employee_documents(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL,
  signed_name TEXT NOT NULL,
  signature_png TEXT NOT NULL,
  document_sha256 TEXT NOT NULL,
  signed_at TEXT NOT NULL,
  UNIQUE (document_id, employee_id)
);
