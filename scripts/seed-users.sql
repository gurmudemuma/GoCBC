-- Development seed for the supported CECBS login accounts.
-- Keep this list and scripts/seed-users.js in sync.
-- Passwords: admin uses admin123; the other seeded accounts use password123.
-- Existing usernames or email addresses are left unchanged.

BEGIN;

INSERT INTO users (
  username, password_hash, email, full_name, phone, organization, role,
  exporter_id, ecta_license, status, is_active, created_at
)
VALUES
  ('admin', '$2b$10$J.AqDmlY/UDwJ7I0NLy.luiD1wz206RpyZS.kRlinaihsaf8Cj1Ji', 'admin@cecbs.et', 'System Administrator', NULL, 'ADMIN', 'ADMIN', NULL, NULL, 'active', TRUE, NOW()),
  ('ecta_admin', '$2b$10$mT3L7OdzIFd1AlxJiFQBh.fZIJj/rT71oNcN7ki2TvQ/5ptkZWDIu', 'admin@ecta.gov.et', 'ECTA Administrator', NULL, 'ECTA', 'ECTA_APPROVER', NULL, NULL, 'active', TRUE, NOW()),
  ('ecx_admin', '$2b$10$mT3L7OdzIFd1AlxJiFQBh.fZIJj/rT71oNcN7ki2TvQ/5ptkZWDIu', 'admin@ecx.com.et', 'ECX Administrator', NULL, 'ECX', 'ECX_APPROVER', NULL, NULL, 'active', TRUE, NOW()),
  ('nbe_admin', '$2b$10$mT3L7OdzIFd1AlxJiFQBh.fZIJj/rT71oNcN7ki2TvQ/5ptkZWDIu', 'admin@nbe.gov.et', 'NBE Administrator', NULL, 'NBE', 'NBE_APPROVER', NULL, NULL, 'active', TRUE, NOW()),
  ('bank_admin', '$2b$10$mT3L7OdzIFd1AlxJiFQBh.fZIJj/rT71oNcN7ki2TvQ/5ptkZWDIu', 'admin@cbe.com.et', 'CBE Administrator', NULL, 'BANKS', 'BANK_APPROVER', NULL, NULL, 'active', TRUE, NOW()),
  ('customs_admin', '$2b$10$mT3L7OdzIFd1AlxJiFQBh.fZIJj/rT71oNcN7ki2TvQ/5ptkZWDIu', 'admin@customs.gov.et', 'Customs Administrator', NULL, 'CUSTOMS', 'CUSTOMS_APPROVER', NULL, NULL, 'active', TRUE, NOW()),
  ('shipping_admin', '$2b$10$mT3L7OdzIFd1AlxJiFQBh.fZIJj/rT71oNcN7ki2TvQ/5ptkZWDIu', 'admin@shipping.com.et', 'Shipping Administrator', NULL, 'SHIPPING', 'SHIPPING_APPROVER', NULL, NULL, 'active', TRUE, NOW()),
  ('EXP1087072', '$2b$10$mT3L7OdzIFd1AlxJiFQBh.fZIJj/rT71oNcN7ki2TvQ/5ptkZWDIu', 'test@exporter.com', 'Test Coffee Exporter Ltd', '+251-911-123456', 'EXPORTER', 'EXPORTER', 'EXP1087072', 'ECTA/LIC/2024/001', 'active', TRUE, NOW())
ON CONFLICT DO NOTHING;

SELECT username, role, organization, status
FROM users
WHERE username IN (
  'admin', 'ecta_admin', 'ecx_admin', 'nbe_admin', 'bank_admin',
  'customs_admin', 'shipping_admin', 'EXP1087072'
)
ORDER BY username;

COMMIT;
