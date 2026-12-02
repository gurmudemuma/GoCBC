-- 092 was applied in some local databases before the UETR column was added
-- to its source file. Since applied migration files are immutable, repair
-- that schema drift with a new idempotent migration.
ALTER TABLE swift_network_transmissions
  ADD COLUMN IF NOT EXISTS uetr UUID;

CREATE UNIQUE INDEX IF NOT EXISTS idx_swift_network_transmissions_uetr
  ON swift_network_transmissions (uetr)
  WHERE uetr IS NOT NULL;
