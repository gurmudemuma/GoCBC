-- Standby LCs now have persisted request, checker, and issuer stages.
ALTER TABLE standby_letters_of_credit
  ALTER COLUMN issue_date DROP NOT NULL;

ALTER TABLE standby_letters_of_credit
  ADD COLUMN IF NOT EXISTS requested_by VARCHAR(100),
  ADD COLUMN IF NOT EXISTS requested_by_msp VARCHAR(80),
  ADD COLUMN IF NOT EXISTS approved_by VARCHAR(100),
  ADD COLUMN IF NOT EXISTS approved_by_msp VARCHAR(80),
  ADD COLUMN IF NOT EXISTS issued_by_msp VARCHAR(80);

CREATE INDEX IF NOT EXISTS idx_standby_lc_pending_control
  ON standby_letters_of_credit(status, created_at DESC)
  WHERE status IN ('REQUESTED', 'APPROVED');
