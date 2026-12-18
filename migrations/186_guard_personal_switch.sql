-- Credentis Guard: a person may require their enrolled phone at every PIN sign-in. Off by default.
ALTER TABLE ssi_users ADD COLUMN require_device_signin INTEGER NOT NULL DEFAULT 0;
