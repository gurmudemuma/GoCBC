-- Optional transfer evidence and explicit staff reconciliation checks.
-- Receipt bytes stay in PostgreSQL and are only served through the
-- invoice-owner / service-reviewer authorization route.

ALTER TABLE service_charge_invoices
  ADD COLUMN IF NOT EXISTS payment_date DATE,
  ADD COLUMN IF NOT EXISTS receipt_file_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS receipt_mime_type VARCHAR(100),
  ADD COLUMN IF NOT EXISTS receipt_file_data BYTEA,
  ADD COLUMN IF NOT EXISTS receipt_sha256 VARCHAR(64),
  ADD COLUMN IF NOT EXISTS receipt_uploaded_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS verification_reference_match BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS verification_amount_match BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS verification_date_match BOOLEAN NOT NULL DEFAULT FALSE;
