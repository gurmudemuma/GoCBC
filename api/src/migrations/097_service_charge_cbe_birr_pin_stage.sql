-- Add the customer PIN-verification stage to any database where migration 096
-- has already been applied.

ALTER TABLE service_charge_cbe_birr_attempts
  ADD COLUMN IF NOT EXISTS pin_attempts SMALLINT NOT NULL DEFAULT 0
    CHECK (pin_attempts BETWEEN 0 AND 3);

ALTER TABLE service_charge_cbe_birr_attempts
  DROP CONSTRAINT IF EXISTS service_charge_cbe_birr_attempts_status_check;

ALTER TABLE service_charge_cbe_birr_attempts
  ADD CONSTRAINT service_charge_cbe_birr_attempts_status_check
    CHECK (status IN ('PUSH_SENT', 'PIN_REQUIRED', 'CONFIRMED', 'DECLINED', 'EXPIRED'));

DROP INDEX IF EXISTS idx_service_charge_cbe_birr_pending_invoice;
CREATE UNIQUE INDEX idx_service_charge_cbe_birr_pending_invoice
  ON service_charge_cbe_birr_attempts(invoice_id)
  WHERE status IN ('PUSH_SENT', 'PIN_REQUIRED');
