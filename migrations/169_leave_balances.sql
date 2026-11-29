-- Holiday allowance per organisation, what each person may take each year, and the days booked
-- against it. Bank holidays are the GOV.UK England and Wales list; an organisation can add its own days.
CREATE TABLE IF NOT EXISTS leave_policies (
  tenant_id TEXT PRIMARY KEY,
  -- 1 = the holiday year starts in January, 4 = April, and so on.
  year_start_month INTEGER NOT NULL DEFAULT 1,
  -- Days a year for someone working full time. The UK minimum is 28 including bank holidays.
  annual_days REAL NOT NULL DEFAULT 28,
  includes_bank_holidays INTEGER NOT NULL DEFAULT 1,
  full_time_hours REAL NOT NULL DEFAULT 37.5,
  carry_over_days REAL NOT NULL DEFAULT 0,
  region TEXT NOT NULL DEFAULT 'england-and-wales',
  updated_at TEXT NOT NULL
);

-- Set by hand for one person and one holiday year: a different allowance, or days carried over.
CREATE TABLE IF NOT EXISTS leave_entitlements (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  year_start TEXT NOT NULL,
  entitled_days REAL,
  carried_days REAL NOT NULL DEFAULT 0,
  note TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, employee_id, year_start)
);

-- One row per approved leave request. Cancelling the request releases the days.
CREATE TABLE IF NOT EXISTS leave_bookings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  leave_type TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  days REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_leave_bookings_employee ON leave_bookings(tenant_id, employee_id, start_date);

CREATE TABLE IF NOT EXISTS bank_holidays (
  region TEXT NOT NULL,
  holiday_date TEXT NOT NULL,
  name TEXT NOT NULL,
  -- NULL for the national list; an organisation's own closure days carry its tenant id.
  tenant_id TEXT,
  PRIMARY KEY (region, holiday_date, name)
);

INSERT OR IGNORE INTO bank_holidays (region, holiday_date, name) VALUES
  ('england-and-wales', '2025-01-01', 'New Year''s Day'),
  ('england-and-wales', '2025-04-18', 'Good Friday'),
  ('england-and-wales', '2025-04-21', 'Easter Monday'),
  ('england-and-wales', '2025-05-05', 'Early May bank holiday'),
  ('england-and-wales', '2025-05-26', 'Spring bank holiday'),
  ('england-and-wales', '2025-08-25', 'Summer bank holiday'),
  ('england-and-wales', '2025-12-25', 'Christmas Day'),
  ('england-and-wales', '2025-12-26', 'Boxing Day'),
  ('england-and-wales', '2026-01-01', 'New Year''s Day'),
  ('england-and-wales', '2026-04-03', 'Good Friday'),
  ('england-and-wales', '2026-04-06', 'Easter Monday'),
  ('england-and-wales', '2026-05-04', 'Early May bank holiday'),
  ('england-and-wales', '2026-05-25', 'Spring bank holiday'),
  ('england-and-wales', '2026-08-31', 'Summer bank holiday'),
  ('england-and-wales', '2026-12-25', 'Christmas Day'),
  ('england-and-wales', '2026-12-28', 'Boxing Day (substitute day)'),
  ('england-and-wales', '2027-01-01', 'New Year''s Day'),
  ('england-and-wales', '2027-03-26', 'Good Friday'),
  ('england-and-wales', '2027-03-29', 'Easter Monday'),
  ('england-and-wales', '2027-05-03', 'Early May bank holiday'),
  ('england-and-wales', '2027-05-31', 'Spring bank holiday'),
  ('england-and-wales', '2027-08-30', 'Summer bank holiday'),
  ('england-and-wales', '2027-12-27', 'Christmas Day (substitute day)'),
  ('england-and-wales', '2027-12-28', 'Boxing Day (substitute day)'),
  ('england-and-wales', '2028-01-03', 'New Year''s Day (substitute day)'),
  ('england-and-wales', '2028-04-14', 'Good Friday'),
  ('england-and-wales', '2028-04-17', 'Easter Monday'),
  ('england-and-wales', '2028-05-01', 'Early May bank holiday'),
  ('england-and-wales', '2028-05-29', 'Spring bank holiday'),
  ('england-and-wales', '2028-08-28', 'Summer bank holiday'),
  ('england-and-wales', '2028-12-25', 'Christmas Day'),
  ('england-and-wales', '2028-12-26', 'Boxing Day');
