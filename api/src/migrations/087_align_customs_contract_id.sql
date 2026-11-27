-- Customs declaration contract IDs use the same opaque string format as
-- contracts.contract_id. Older init-db.sql installs used an integer FK to
-- export_contracts(id), which rejected valid API declarations after the
-- Fabric transaction had already committed.
DO $$
DECLARE
    constraint_name TEXT;
    contract_id_type TEXT;
BEGIN
    FOR constraint_name IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'customs_declarations'::regclass
          AND c.contype = 'f'
          AND pg_get_constraintdef(c.oid) LIKE 'FOREIGN KEY (contract_id)%'
    LOOP
        EXECUTE format('ALTER TABLE customs_declarations DROP CONSTRAINT %I', constraint_name);
    END LOOP;

    SELECT data_type INTO contract_id_type
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'customs_declarations'
      AND column_name = 'contract_id';

    IF contract_id_type IS NOT NULL AND contract_id_type <> 'character varying' THEN
        ALTER TABLE customs_declarations
            ALTER COLUMN contract_id TYPE VARCHAR(100)
            USING contract_id::TEXT;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_customs_declarations_contract_id
    ON customs_declarations (contract_id);
