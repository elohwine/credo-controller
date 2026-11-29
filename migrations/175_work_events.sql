-- One record of work, whether or not the organisation connects another system.
-- A step handed out, a step finished, money posted here, a file brought in, a send and a
-- read-back all use the same columns. A connection is not required: source is `credo` for
-- work that happened here. Writing a row never blocks the step that caused it.
-- The same step replayed (same organisation, activity, case and outside id) keeps one row.

CREATE TABLE IF NOT EXISTS work_events (
  id TEXT PRIMARY KEY,
  org_tenant_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  case_kind TEXT NOT NULL,
  activity TEXT NOT NULL,
  actor_id TEXT,
  at TEXT NOT NULL,
  source TEXT NOT NULL,
  outside_id TEXT NOT NULL DEFAULT '',
  detail TEXT,
  UNIQUE (org_tenant_id, activity, case_id, outside_id)
);

CREATE INDEX IF NOT EXISTS idx_work_events_case ON work_events(org_tenant_id, case_id, at);
CREATE INDEX IF NOT EXISTS idx_work_events_activity ON work_events(org_tenant_id, activity, at);
