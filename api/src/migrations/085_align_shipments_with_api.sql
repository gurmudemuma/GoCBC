-- The standalone database initializer predates the API's string contract IDs
-- and shipment mirror. Bring databases created from that schema in line with
-- the canonical shipments model used by the API.

-- Legacy installs used an integer FK to export_contracts(id). API contract IDs
-- are opaque strings, so preserve the old values as text and remove that FK.
DO $$
DECLARE
    constraint_name TEXT;
    contract_id_type TEXT;
BEGIN
    FOR constraint_name IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'shipments'::regclass
          AND c.contype = 'f'
          AND pg_get_constraintdef(c.oid) LIKE 'FOREIGN KEY (contract_id)%'
    LOOP
        EXECUTE format('ALTER TABLE shipments DROP CONSTRAINT %I', constraint_name);
    END LOOP;

    SELECT data_type INTO contract_id_type
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'shipments'
      AND column_name = 'contract_id';

    IF contract_id_type IS NOT NULL AND contract_id_type <> 'character varying' THEN
        ALTER TABLE shipments
            ALTER COLUMN contract_id TYPE VARCHAR(100)
            USING contract_id::TEXT;
    END IF;
END $$;

ALTER TABLE shipments
    ADD COLUMN IF NOT EXISTS shipment_number VARCHAR(100),
    ADD COLUMN IF NOT EXISTS shipping_line VARCHAR(100);

-- Preserve old shipment numbers as the canonical ID when migrating records
-- that predate shipment_id. The API relies on a stable, unique shipment_id.
UPDATE shipments
SET shipment_id = COALESCE(NULLIF(BTRIM(shipment_number), ''), 'LEGACY-SHIPMENT-' || id::TEXT)
WHERE shipment_id IS NULL OR BTRIM(shipment_id) = '';

ALTER TABLE shipments
    ALTER COLUMN shipment_id SET NOT NULL,
    ALTER COLUMN shipment_number DROP NOT NULL,
    ALTER COLUMN shipping_line DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_shipments_shipment_id
    ON shipments (shipment_id);

-- Columns written by /shipments and read by quality, customs, shipping,
-- banking, and portal routes. Existing migration 025 already adds the ICO,
-- ECX, channel, forex, value, EUDR, and blockchain columns.
ALTER TABLE shipments
    ADD COLUMN IF NOT EXISTS buyer_id VARCHAR(100),
    ADD COLUMN IF NOT EXISTS origin VARCHAR(100),
    ADD COLUMN IF NOT EXISTS destination VARCHAR(100),
    ADD COLUMN IF NOT EXISTS quantity DECIMAL(12, 2),
    ADD COLUMN IF NOT EXISTS grade VARCHAR(100);

CREATE INDEX IF NOT EXISTS idx_shipments_contract_id
    ON shipments (contract_id);
CREATE INDEX IF NOT EXISTS idx_shipments_exporter_id
    ON shipments (exporter_id);
