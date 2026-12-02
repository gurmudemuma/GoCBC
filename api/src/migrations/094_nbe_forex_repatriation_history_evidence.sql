-- Preserve the bank evidence and honest ledger-sync state for each NBE
-- forex-repatriation action. Existing rows are retained as historical data;
-- their prior status is not rewritten by this migration.
ALTER TABLE forex_repatriations
  ADD COLUMN IF NOT EXISTS bank_certificate TEXT,
  ADD COLUMN IF NOT EXISTS blockchain_warning TEXT;

CREATE INDEX IF NOT EXISTS idx_forex_repatriations_created_at
  ON forex_repatriations(created_at DESC);
