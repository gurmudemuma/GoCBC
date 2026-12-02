-- Keep the NBE exporter release and retention conversion as independent,
-- auditable actions. A single retention_status value cannot represent both.
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS retention_released BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS retention_converted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS retention_exchange_rate DECIMAL(10, 4),
  ADD COLUMN IF NOT EXISTS retention_amount_birr DECIMAL(15, 2);

ALTER TABLE payments
  ALTER COLUMN retention_rate TYPE DECIMAL(5, 2)
  USING retention_rate::DECIMAL(5, 2);

COMMENT ON COLUMN payments.retention_released IS 'Ledger-mirrored flag for the NBE non-retained proceeds release';
COMMENT ON COLUMN payments.retention_converted IS 'Ledger-mirrored flag for the NBE retained-funds conversion';
COMMENT ON COLUMN payments.retention_exchange_rate IS 'ETB/USD rate used only for converting retained funds';
COMMENT ON COLUMN payments.retention_amount_birr IS 'Birr value of the retained portion; separate from settlement amount_birr';
