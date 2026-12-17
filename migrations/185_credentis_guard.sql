-- Credentis Guard: org MFA policy, second-factor factor tracking, dual-admin recovery.

CREATE TABLE IF NOT EXISTS org_guard_policies (
  org_tenant_id TEXT PRIMARY KEY,
  min_level TEXT NOT NULL DEFAULT 'G1' CHECK (min_level IN ('G1', 'G2', 'G3')),
  allow_otp_recovery INTEGER NOT NULL DEFAULT 1,
  dual_admin_recovery INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE login_second_factor_challenges ADD COLUMN mode TEXT NOT NULL DEFAULT 'step_up';
ALTER TABLE login_second_factor_challenges ADD COLUMN require_device INTEGER NOT NULL DEFAULT 0;
ALTER TABLE login_second_factor_challenges ADD COLUMN require_card INTEGER NOT NULL DEFAULT 0;
ALTER TABLE login_second_factor_challenges ADD COLUMN allow_otp INTEGER NOT NULL DEFAULT 0;
ALTER TABLE login_second_factor_challenges ADD COLUMN device_ok_at TEXT;
ALTER TABLE login_second_factor_challenges ADD COLUMN card_ok_at TEXT;
ALTER TABLE login_second_factor_challenges ADD COLUMN required_level TEXT NOT NULL DEFAULT 'G1';

CREATE TABLE IF NOT EXISTS guard_recovery_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  org_tenant_id TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  confirmed_by TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled', 'used')),
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  used_at TEXT,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_guard_recovery_user ON guard_recovery_requests(user_id, status);
