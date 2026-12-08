-- Upgrade pre-existing mock-attempt tables created before phone numbers were
-- stored only in masked form. New attempts must never persist the full number.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'service_charge_cbe_birr_attempts'
      AND column_name = 'phone_number_masked'
  ) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'service_charge_cbe_birr_attempts'
      AND column_name = 'phone_number'
  ) THEN
    UPDATE service_charge_cbe_birr_attempts
    SET phone_number = CASE
      WHEN phone_number::text LIKE '%*%' THEN LEFT(phone_number::text, 20)
      ELSE LEFT(phone_number::text, 6) || '****' || RIGHT(phone_number::text, 2)
    END
    WHERE phone_number IS NOT NULL;

    ALTER TABLE service_charge_cbe_birr_attempts
      RENAME COLUMN phone_number TO phone_number_masked;
  ELSE
    ALTER TABLE service_charge_cbe_birr_attempts
      ADD COLUMN phone_number_masked VARCHAR(20);

    UPDATE service_charge_cbe_birr_attempts
    SET phone_number_masked = '********'
    WHERE phone_number_masked IS NULL;

    ALTER TABLE service_charge_cbe_birr_attempts
      ALTER COLUMN phone_number_masked SET NOT NULL;
  END IF;
END
$$;
