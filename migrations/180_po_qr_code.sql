-- The QR code printed on a purchase order PDF, read once when the file arrives.
-- qr_checked is 1 once the file was looked at, with or without a code, so it is never read again.
ALTER TABLE job_intake_attachments ADD COLUMN qr_text TEXT;
ALTER TABLE job_intake_attachments ADD COLUMN qr_checked INTEGER NOT NULL DEFAULT 0;
