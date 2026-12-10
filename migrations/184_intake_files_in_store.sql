-- A job's purchase order and email files move to the file store once their code has been read.
-- The row keeps an empty content and the key of the stored file; readers fetch it from the store.
ALTER TABLE job_intake_attachments ADD COLUMN storage_key TEXT;
CREATE INDEX IF NOT EXISTS idx_job_intake_attachments_inline
  ON job_intake_attachments (created_at) WHERE storage_key IS NULL AND qr_checked = 1;
