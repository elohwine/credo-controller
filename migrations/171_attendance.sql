-- Clocking in and out. One open entry per person at a time; arriving at a job can start the day.
CREATE TABLE IF NOT EXISTS attendance_entries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  clock_in_at TEXT NOT NULL,
  clock_out_at TEXT,
  break_minutes INTEGER NOT NULL DEFAULT 0,
  -- phone | job_arrival | manager
  source TEXT NOT NULL DEFAULT 'phone',
  job_run_id TEXT,
  in_lat REAL,
  in_lng REAL,
  out_lat REAL,
  out_lng REAL,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attendance_person ON attendance_entries (tenant_id, employee_id, clock_in_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_one_open
  ON attendance_entries (tenant_id, employee_id) WHERE clock_out_at IS NULL;

-- A week of entries sent for approval as an hr.timesheet request. Sent again after a decline.
CREATE TABLE IF NOT EXISTS timesheets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  week_start TEXT NOT NULL,
  minutes INTEGER NOT NULL DEFAULT 0,
  overtime_minutes INTEGER NOT NULL DEFAULT 0,
  request_id TEXT,
  -- submitted | approved | rejected
  status TEXT NOT NULL DEFAULT 'submitted',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, employee_id, week_start)
);

CREATE INDEX IF NOT EXISTS idx_timesheets_request ON timesheets (request_id);
