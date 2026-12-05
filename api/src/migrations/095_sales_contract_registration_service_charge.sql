INSERT INTO service_charge_catalog (service_code, portal, title, description, currency)
VALUES (
  'ECTA_SALES_CONTRACT_REGISTRATION',
  'ECTA',
  'Sales contract registration',
  'ECTA sales contract registration processing fee',
  'ETB'
)
ON CONFLICT (service_code) DO NOTHING;
