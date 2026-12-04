#!/usr/bin/env node
// Idempotently seed the supported CECBS development login accounts.

const path = require('path');

const apiModules = path.join(__dirname, '../api/node_modules');
require(path.join(apiModules, 'dotenv')).config({
  path: path.join(__dirname, '../api/.env'),
  override: false,
});

const { Client } = require(path.join(apiModules, 'pg'));

// bcrypt's native binding may not be installed on every developer machine.
// bcryptjs uses the same bcrypt hash format and keeps this script portable.
let bcrypt;
try {
  bcrypt = require(path.join(apiModules, 'bcrypt'));
} catch {
  bcrypt = require(path.join(apiModules, 'bcryptjs'));
}

const DEFAULT_DATABASE_URL = 'postgresql://cecbs:cecbs123@localhost:5432/cecbs';

// Seed the roles supported by the API and UI. Buyer accounts are intentionally
// omitted because the application does not define a BUYER role or portal.
const users = [
  {
    username: 'admin',
    password: 'admin123',
    email: 'admin@cecbs.et',
    fullName: 'System Administrator',
    organization: 'ADMIN',
    role: 'ADMIN',
  },
  {
    username: 'ecta_admin',
    password: 'password123',
    email: 'admin@ecta.gov.et',
    fullName: 'ECTA Administrator',
    organization: 'ECTA',
    role: 'ECTA_APPROVER',
  },
  {
    username: 'ecx_admin',
    password: 'password123',
    email: 'admin@ecx.com.et',
    fullName: 'ECX Administrator',
    organization: 'ECX',
    role: 'ECX_APPROVER',
  },
  {
    username: 'nbe_admin',
    password: 'password123',
    email: 'admin@nbe.gov.et',
    fullName: 'NBE Administrator',
    organization: 'NBE',
    role: 'NBE_APPROVER',
  },
  {
    username: 'bank_admin',
    password: 'password123',
    email: 'admin@cbe.com.et',
    fullName: 'CBE Administrator',
    organization: 'BANKS',
    role: 'BANK_APPROVER',
  },
  {
    username: 'customs_admin',
    password: 'password123',
    email: 'admin@customs.gov.et',
    fullName: 'Customs Administrator',
    organization: 'CUSTOMS',
    role: 'CUSTOMS_APPROVER',
  },
  {
    username: 'shipping_admin',
    password: 'password123',
    email: 'admin@shipping.com.et',
    fullName: 'Shipping Administrator',
    organization: 'SHIPPING',
    role: 'SHIPPING_APPROVER',
  },
  {
    // This is the exporter login used by the quick-start and portal guides.
    username: 'EXP1087072',
    password: 'password123',
    email: 'test@exporter.com',
    fullName: 'Test Coffee Exporter Ltd',
    phone: '+251-911-123456',
    organization: 'EXPORTER',
    role: 'EXPORTER',
    exporterId: 'EXP1087072',
    ectaLicense: 'ECTA/LIC/2024/001',
  },
];

async function seedUsers() {
  const client = new Client({
    connectionString: process.env.DATABASE_URL || DEFAULT_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });

  let transactionStarted = false;
  try {
    await client.connect();
    console.log('Connected to PostgreSQL.');

    await client.query('BEGIN');
    transactionStarted = true;

    const hashes = new Map();
    for (const user of users) {
      if (!hashes.has(user.password)) {
        hashes.set(user.password, await bcrypt.hash(user.password, 10));
      }
    }

    const values = [];
    const tuples = users.map((user) => {
      const row = [
        user.username,
        hashes.get(user.password),
        user.email,
        user.fullName,
        user.phone || null,
        user.organization,
        user.role,
        user.exporterId || null,
        user.ectaLicense || null,
        'active',
        true,
      ];
      const placeholders = row.map((value) => {
        values.push(value);
        return `$${values.length}`;
      });
      return `(${placeholders.join(', ')}, NOW())`;
    });

    const inserted = await client.query(
      `INSERT INTO users (
         username, password_hash, email, full_name, phone, organization, role,
         exporter_id, ecta_license, status, is_active, created_at
       ) VALUES ${tuples.join(', ')}
       ON CONFLICT DO NOTHING
       RETURNING username`,
      values
    );

    const usernames = users.map((user) => user.username);
    const existing = await client.query(
      `SELECT username, role, organization, status
       FROM users
       WHERE username = ANY($1::text[])
       ORDER BY username`,
      [usernames]
    );

    const foundUsernames = new Set(existing.rows.map((user) => user.username));
    const missing = usernames.filter((username) => !foundUsernames.has(username));
    if (missing.length > 0) {
      throw new Error(
        `Could not create ${missing.join(', ')}. Check whether one of their email addresses is already used by another account.`
      );
    }

    await client.query('COMMIT');
    transactionStarted = false;

    const insertedUsernames = new Set(inserted.rows.map((user) => user.username));
    console.log(
      `Seed complete: ${inserted.rows.length} created, ${existing.rows.length - inserted.rows.length} already present.`
    );
    console.table(
      existing.rows.map((user) => ({
        username: user.username,
        role: user.role,
        organization: user.organization,
        status: user.status,
        result: insertedUsernames.has(user.username) ? 'created' : 'kept existing account',
      }))
    );
    if (inserted.rows.length > 0) {
      console.log('New accounts use password123, except admin which uses admin123.');
    }
    console.log('Existing accounts and passwords were left unchanged.');
  } catch (error) {
    if (transactionStarted) {
      await client.query('ROLLBACK').catch(() => {});
    }
    console.error(`User seeding failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
}

seedUsers();
