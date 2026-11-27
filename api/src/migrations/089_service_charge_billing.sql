-- Configurable service charges with manual bank-transfer reconciliation.
-- Fees ship disabled until each agency enters its approved amount and payee details.

CREATE TABLE IF NOT EXISTS service_charge_catalog (
  service_code VARCHAR(80) PRIMARY KEY,
  portal VARCHAR(20) NOT NULL CHECK (portal IN ('ECTA', 'ECX', 'BANKS')),
  title VARCHAR(160) NOT NULL,
  description TEXT,
  amount DECIMAL(15,2),
  currency VARCHAR(3) NOT NULL DEFAULT 'ETB',
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  payee_name VARCHAR(160),
  bank_name VARCHAR(160),
  bank_account VARCHAR(80),
  bank_branch VARCHAR(160),
  payment_instructions TEXT,
  updated_by VARCHAR(160),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (amount IS NULL OR amount >= 0),
  CHECK (NOT enabled OR (amount IS NOT NULL AND amount > 0 AND bank_name IS NOT NULL AND bank_account IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS service_charge_invoices (
  invoice_id VARCHAR(80) PRIMARY KEY,
  invoice_key VARCHAR(128) NOT NULL UNIQUE,
  service_code VARCHAR(80) NOT NULL REFERENCES service_charge_catalog(service_code),
  reference_id VARCHAR(200) NOT NULL,
  payer_id VARCHAR(120),
  payer_email VARCHAR(255),
  amount DECIMAL(15,2) NOT NULL CHECK (amount > 0),
  currency VARCHAR(3) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING_PAYMENT'
    CHECK (status IN ('PENDING_PAYMENT', 'PAYMENT_SUBMITTED', 'PAID', 'REJECTED', 'CANCELLED')),
  payment_method VARCHAR(32),
  payment_reference VARCHAR(160),
  payment_submitted_at TIMESTAMP,
  verification_notes TEXT,
  verified_by VARCHAR(160),
  verified_by_org VARCHAR(40),
  verified_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (payer_id IS NOT NULL OR payer_email IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_service_charge_invoice_payer
  ON service_charge_invoices(payer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_service_charge_invoice_email
  ON service_charge_invoices(LOWER(payer_email), created_at DESC);
CREATE INDEX IF NOT EXISTS idx_service_charge_invoice_queue
  ON service_charge_invoices(status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_service_charge_payment_reference
  ON service_charge_invoices(LOWER(payment_reference))
  WHERE payment_reference IS NOT NULL;

INSERT INTO service_charge_catalog (service_code, portal, title, description, currency)
VALUES
  ('EXPORTER_APPLICATION', 'ECTA', 'Exporter registration application', 'Exporter registration application processing fee', 'ETB'),
  ('EXPORTER_LICENSE_RENEWAL', 'ECTA', 'Exporter license renewal', 'Annual exporter license renewal processing fee', 'ETB'),
  ('ECX_LOT_INTAKE', 'ECX', 'Coffee lot intake', 'ECX warehouse intake and receipt service', 'ETB'),
  ('ECX_GRADING', 'ECX', 'Coffee lot grading', 'ECX lot sampling and grading service', 'ETB'),
  ('ECX_CONTRACT_ASSIGNMENT', 'ECX', 'Lot contract assignment', 'ECX lot-to-contract assignment service', 'ETB'),
  ('ECX_LOT_RELEASE', 'ECX', 'Coffee lot release', 'ECX warehouse lot release service', 'ETB'),
  ('ECTA_QUALITY_INSPECTION', 'ECTA', 'Quality inspection', 'ECTA quality inspection and sampling service', 'ETB'),
  ('ECTA_PRE_SHIPMENT_INSPECTION', 'ECTA', 'Pre-shipment inspection', 'Pre-shipment inspection and certificate service', 'ETB'),
  ('ECTA_EXPORT_PERMIT', 'ECTA', 'Export permit issuance', 'ECTA export permit processing and issuance', 'ETB'),
  ('ECTA_PHYTO_CERTIFICATE', 'ECTA', 'Phytosanitary certificate', 'Phytosanitary inspection and certificate service', 'ETB'),
  ('ECTA_ORIGIN_CERTIFICATE', 'ECTA', 'Certificate of origin', 'Certificate of origin processing and issuance', 'ETB'),
  ('BANK_LC_ISSUANCE', 'BANKS', 'Letter of credit issuance', 'Bank LC issuance processing charge', 'ETB'),
  ('BANK_LC_AMENDMENT', 'BANKS', 'Letter of credit amendment', 'Bank LC amendment processing charge', 'ETB'),
  ('BANK_DOCUMENT_EXAMINATION', 'BANKS', 'Export document examination', 'Bank documentary examination service', 'ETB'),
  ('BANK_SWIFT_PROCESSING', 'BANKS', 'SWIFT processing', 'Bank SWIFT transfer processing charge', 'ETB')
ON CONFLICT (service_code) DO NOTHING;
