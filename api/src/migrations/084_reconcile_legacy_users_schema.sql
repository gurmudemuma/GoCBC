-- Migration 084: reconcile legacy users tables with the API's user schema.
--
-- The initial schema uses CREATE TABLE IF NOT EXISTS, so databases created
-- by an older API keep their original users columns when migrations are
-- recorded as applied. The current login query requires these fields.
-- Every added column is nullable (except for defaults) so existing accounts
-- and password hashes remain intact.

ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS exporter_id VARCHAR(50);
ALTER TABLE users ADD COLUMN IF NOT EXISTS ecta_license VARCHAR(100);
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(50);
ALTER TABLE users ADD COLUMN IF NOT EXISTS bank_name VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS bank_account_number VARCHAR(100);
ALTER TABLE users ADD COLUMN IF NOT EXISTS bank_branch VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS bank_branch_code VARCHAR(50);
ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login TIMESTAMP;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS status VARCHAR(50);

-- Preserve existing active-state semantics when introducing status. Disabled
-- legacy accounts become suspended; active legacy accounts remain active.
UPDATE users
SET status = CASE WHEN COALESCE(is_active, TRUE) THEN 'active' ELSE 'suspended' END
WHERE status IS NULL OR BTRIM(status) = '';

ALTER TABLE users ALTER COLUMN status SET DEFAULT 'active';
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
