-- The jobs mailbox can be read as the mailbox itself. A Global Administrator is not
-- required: the mailbox signs in once and the refresh token is kept here.
-- The token is never returned by the API.

ALTER TABLE mail_intake_state ADD COLUMN refresh_token TEXT;
ALTER TABLE mail_intake_state ADD COLUMN access_token TEXT;
ALTER TABLE mail_intake_state ADD COLUMN access_expires_at TEXT;
ALTER TABLE mail_intake_state ADD COLUMN signed_in_upn TEXT;

CREATE TABLE IF NOT EXISTS mail_intake_oauth_states (
  state TEXT PRIMARY KEY,
  org_tenant_id TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
