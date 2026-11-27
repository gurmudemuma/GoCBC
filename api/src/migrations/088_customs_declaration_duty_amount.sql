-- Duty calculations are recorded in duty_calculations and their payable
-- total is mirrored on the declaration for customs portal read models.
ALTER TABLE customs_declarations
    ADD COLUMN IF NOT EXISTS duty_amount DECIMAL(15, 2);
