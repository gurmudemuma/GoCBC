-- Quality routes and Fabric store coffee screen-size labels (for example,
-- "Screen 17"). An integer column rejected that valid API/ledger value.
DO $$
DECLARE
    screen_size_type TEXT;
BEGIN
    SELECT data_type INTO screen_size_type
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'quality_inspections'
      AND column_name = 'screen_size';

    IF screen_size_type IS NOT NULL AND screen_size_type <> 'character varying' THEN
        ALTER TABLE quality_inspections
            ALTER COLUMN screen_size TYPE VARCHAR(50)
            USING screen_size::TEXT;
    END IF;
END $$;
