-- One person, two accounts (one opened with a phone, one with an email) joined into one.
-- The account that is not kept stays as a record pointing at the kept one; it cannot sign in.
ALTER TABLE ssi_users ADD COLUMN merged_into TEXT;
ALTER TABLE ssi_users ADD COLUMN merged_at TEXT;

-- The other account that owns the phone or email being added, when there is one.
ALTER TABLE contact_change_challenges ADD COLUMN other_user_id TEXT;
