-- Persist mock-attempt expiry values as absolute instants. Older API versions
-- inserted JavaScript dates into timestamp-without-time-zone columns using the
-- Ethiopian local timezone.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'service_charge_cbe_birr_attempts'
      AND column_name = 'expires_at'
      AND data_type = 'timestamp without time zone'
  ) THEN
    ALTER TABLE service_charge_cbe_birr_attempts
      ALTER COLUMN expires_at TYPE TIMESTAMPTZ
      USING expires_at AT TIME ZONE 'Africa/Addis_Ababa';
  END IF;
END
$$;
