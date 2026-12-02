-- Durable idempotency and audit record for messages submitted to SWIFT.
-- A SUBMITTING/UNKNOWN row is intentionally not retried automatically: the
-- remote network may have accepted a message even if our HTTP response was lost.
CREATE TABLE IF NOT EXISTS swift_network_transmissions (
  message_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  environment TEXT NOT NULL,
  sender_reference VARCHAR(70) NOT NULL UNIQUE,
  uetr UUID,
  distribution_id VARCHAR(128),
  state VARCHAR(24) NOT NULL CHECK (state IN ('SUBMITTING', 'SUBMITTED', 'UNKNOWN', 'REJECTED')),
  request_sha256 CHAR(64) NOT NULL,
  response_status INTEGER,
  response_summary TEXT,
  transmission_report JSONB,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ
);

-- Keep this migration safe if the initial table was created by an earlier
-- development build before UETR persistence was added.
ALTER TABLE swift_network_transmissions ADD COLUMN IF NOT EXISTS uetr UUID;
CREATE UNIQUE INDEX IF NOT EXISTS idx_swift_network_transmissions_uetr
  ON swift_network_transmissions (uetr) WHERE uetr IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_swift_network_transmissions_state
  ON swift_network_transmissions (state, updated_at DESC);

COMMENT ON TABLE swift_network_transmissions IS
  'Idempotency and network evidence for outbound SWIFT Alliance Cloud FIN submissions; does not represent payment settlement.';
