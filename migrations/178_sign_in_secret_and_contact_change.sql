-- The secret a person signs in with is a PIN (4 to 6 digits) or a password (8 or more characters,
-- letters and digits). Both are stored the same way in pin_hash; this says which one they chose.
ALTER TABLE ssi_users ADD COLUMN secret_kind TEXT NOT NULL DEFAULT 'pin';

-- A person adding or changing their own sign-in phone or email. A code goes to the new contact,
-- and the change lands only when that code and their current PIN or password are given.
CREATE TABLE IF NOT EXISTS contact_change_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  contact_value TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  code_salt TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_contact_change_user ON contact_change_challenges (user_id, created_at);
