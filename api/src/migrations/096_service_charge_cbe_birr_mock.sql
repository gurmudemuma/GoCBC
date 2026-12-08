-- Store explicitly simulated CBE Birr USSD push attempts for service charges.
-- Confirmed attempts submit a payment for staff reconciliation; they never mark
-- an invoice as paid.

CREATE TABLE IF NOT EXISTS service_charge_cbe_birr_attempts (
  attempt_id VARCHAR(80) PRIMARY KEY,
  invoice_id VARCHAR(80) NOT NULL REFERENCES service_charge_invoices(invoice_id) ON DELETE CASCADE,
  phone_number_masked VARCHAR(20) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'PUSH_SENT'
    CHECK (status IN ('PUSH_SENT', 'PIN_REQUIRED', 'CONFIRMED', 'DECLINED', 'EXPIRED')),
  pin_attempts SMALLINT NOT NULL DEFAULT 0 CHECK (pin_attempts BETWEEN 0 AND 3),
  payment_reference VARCHAR(160) UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMPTZ,
  CHECK ((status = 'CONFIRMED') = (payment_reference IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_service_charge_cbe_birr_pending_invoice
  ON service_charge_cbe_birr_attempts(invoice_id)
  WHERE status IN ('PUSH_SENT', 'PIN_REQUIRED');

CREATE INDEX IF NOT EXISTS idx_service_charge_cbe_birr_invoice_created
  ON service_charge_cbe_birr_attempts(invoice_id, created_at DESC);
