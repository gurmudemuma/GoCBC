import crypto from 'crypto';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Pool } from 'pg';
import { openSecureFabricWallet } from '../utils/fabricWalletStorage';
import { getFabricCertificateTrustStatus } from '../utils/fabricCertificateTrust';

const MSP_CONFIG = {
  ECTA: { mspId: 'ECTAMSP', domain: 'ecta.cecbs.et' },
  EXPORTER: { mspId: 'ECTAMSP', domain: 'ecta.cecbs.et' },
  ECX: { mspId: 'ECXMSP', domain: 'ecx.cecbs.et' },
  BANKS: { mspId: 'BanksMSP', domain: 'banks.cecbs.et' },
  NBE: { mspId: 'NBEMSP', domain: 'nbe.cecbs.et' },
  CUSTOMS: { mspId: 'CustomsMSP', domain: 'customs.cecbs.et' },
  SHIPPING: { mspId: 'ShippingMSP', domain: 'shipping.cecbs.et' },
} as const;

type PortalOrganization = keyof typeof MSP_CONFIG;

interface PortalUser {
  id: number;
  username: string;
  role: string;
  organization: PortalOrganization;
}

function requireLocalDevelopment(): void {
  if (process.env.NODE_ENV === 'production' ||
      process.env.FABRIC_DEV_LOCAL_MSP_IDENTITIES !== 'true') {
    throw new Error(
      'Local MSP identity provisioning requires NODE_ENV=development and FABRIC_DEV_LOCAL_MSP_IDENTITIES=true'
    );
  }
}

function runOpenSsl(args: string[]): void {
  execFileSync('openssl', args, { stdio: 'pipe' });
}

function safeCommonName(username: string, userId: number): string {
  const normalized = username.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 48);
  return normalized || `portal-user-${userId}`;
}

async function main(): Promise<void> {
  requireLocalDevelopment();
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');

  const rotateExisting = process.argv.includes('--rotate-existing-local-identities');
  const userIdArgument = process.argv.find((argument) => argument.startsWith('--user-id='));
  const targetUserId = userIdArgument ? Number(userIdArgument.slice('--user-id='.length)) : null;
  if (userIdArgument && (!Number.isSafeInteger(targetUserId) || (targetUserId as number) <= 0)) {
    throw new Error('--user-id must be a positive safe integer');
  }
  if (userIdArgument && !rotateExisting) {
    throw new Error('--user-id can only be used with --rotate-existing-local-identities');
  }

  const repoRoot = path.resolve(__dirname, '../../../');
  const wallet = await openSecureFabricWallet(process.env.FABRIC_WALLET_PATH || './wallet');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cecbs-local-msp-'));
  fs.chmodSync(tempRoot, 0o700);
  let provisioned = 0;
  let alreadyProvisioned = 0;

  try {
    const { rows } = await pool.query<PortalUser>(
      `SELECT id, username, role, UPPER(organization) AS organization
       FROM users
       WHERE is_active IS TRUE
         AND COALESCE(status, 'active') = 'active'
         AND UPPER(organization) = ANY($1::text[])
         AND ($2::integer IS NULL OR id = $2)
       ORDER BY UPPER(organization), id`,
      [Object.keys(MSP_CONFIG), targetUserId]
    );

    for (const user of rows) {
      const { mspId, domain } = MSP_CONFIG[user.organization];
      const walletLabel = `user-${mspId}-${user.id}`;
      const current = await pool.query(
        `SELECT enrollment_id, msp_id, certificate, certificate_hash, certified_role,
                certified_organization, status
         FROM blockchain_identities WHERE user_id = $1`,
        [user.id]
      );
      const existingWalletIdentity = await wallet.get(walletLabel);
      let priorWalletIdentity: Awaited<ReturnType<typeof wallet.get>>;
      const currentWalletCredentials = existingWalletIdentity as typeof existingWalletIdentity & {
        credentials?: { certificate?: string };
      };
      if (current.rowCount || existingWalletIdentity) {
        if (current.rowCount !== 1 || !existingWalletIdentity ||
            current.rows[0].status !== 'active' ||
            current.rows[0].msp_id !== mspId ||
            current.rows[0].certified_role !== user.role ||
            current.rows[0].certified_organization !== user.organization ||
            current.rows[0].enrollment_id?.startsWith('cecbs-local-user-') !== true ||
            existingWalletIdentity.mspId !== mspId ||
            existingWalletIdentity.type !== 'X.509' ||
            currentWalletCredentials.credentials?.certificate !== current.rows[0].certificate ||
            crypto.createHash('sha256').update(current.rows[0].certificate).digest('hex') !==
              current.rows[0].certificate_hash) {
          throw new Error(`User ${user.username} has a partial or conflicting identity; refusing to replace it`);
        }
        if (!rotateExisting) {
          alreadyProvisioned += 1;
          continue;
        }
        priorWalletIdentity = existingWalletIdentity;
      }

      const orgDirectory = path.join(
        repoRoot,
        'blockchain/organizations/peerOrganizations',
        domain
      );
      const caDirectory = path.join(orgDirectory, 'ca');
      const caCertificatePath = path.join(caDirectory, `ca.${domain}-cert.pem`);
      const caKeyPath = path.join(caDirectory, 'priv_sk');
      if (!fs.existsSync(caCertificatePath) || !fs.existsSync(caKeyPath)) {
        throw new Error(`Local ${mspId} signing CA material is unavailable`);
      }

      const userTemp = fs.mkdtempSync(path.join(tempRoot, `${user.id}-`));
      fs.chmodSync(userTemp, 0o700);
      const keyPath = path.join(userTemp, 'private-key.pem');
      const csrPath = path.join(userTemp, 'identity.csr');
      const certificatePath = path.join(userTemp, 'certificate.pem');
      const extensionsPath = path.join(userTemp, 'extensions.cnf');
      const commonName = safeCommonName(user.username, user.id);
      const serial = crypto.randomBytes(16).toString('hex');
      const enrollmentId = `cecbs-local-user-${user.id}-${serial}`;

      try {
        fs.writeFileSync(extensionsPath, [
          'basicConstraints=critical,CA:FALSE',
          'keyUsage=critical,digitalSignature',
          // Fabric peers reject clientAuth-only creator certs during X.509 validation.
          'subjectKeyIdentifier=hash',
          'authorityKeyIdentifier=keyid,issuer',
        ].join('\n'), { mode: 0o600 });
        runOpenSsl([
          'genpkey', '-algorithm', 'EC',
          '-pkeyopt', 'ec_paramgen_curve:prime256v1',
          '-out', keyPath,
        ]);
        fs.chmodSync(keyPath, 0o600);
        runOpenSsl([
          'req', '-new', '-key', keyPath, '-out', csrPath,
          '-subj', `/C=ET/O=${domain}/OU=client/CN=${commonName}`,
        ]);
        runOpenSsl([
          'x509', '-req', '-in', csrPath,
          '-CA', caCertificatePath, '-CAkey', caKeyPath,
          '-set_serial', `0x${serial}`,
          '-days', '3650', '-sha256',
          '-extfile', extensionsPath,
          '-out', certificatePath,
        ]);

        const certificatePem = fs.readFileSync(certificatePath, 'utf8');
        const certificate = new crypto.X509Certificate(certificatePem);
        const trustStatus = getFabricCertificateTrustStatus(certificatePem, mspId);
        if (trustStatus !== 'TRUSTED_BY_CONFIGURED_MSP_ROOT') {
          throw new Error(`Generated ${mspId} identity is not trusted by the local MSP (${trustStatus})`);
        }

        const privateKey = fs.readFileSync(keyPath, 'utf8');
        const publicKey = certificate.publicKey.export({ type: 'spki', format: 'pem' }).toString();
        const certificateHash = crypto.createHash('sha256').update(certificatePem).digest('hex');
        const walletIdentity: import('fabric-network').Identity & {
          credentials: { certificate: string; privateKey: string };
        } = {
          type: 'X.509',
          mspId,
          credentials: { certificate: certificatePem, privateKey },
        };
        await wallet.put(walletLabel, walletIdentity);

        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(
            `INSERT INTO blockchain_identities
              (user_id, username, msp_id, public_key, certificate, certificate_hash,
               enrollment_id, certified_role, certified_organization, created_at,
               expires_at, revoked_at, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP,
                     $10, NULL, 'active')
             ON CONFLICT (user_id) DO UPDATE SET
               username = EXCLUDED.username,
               msp_id = EXCLUDED.msp_id,
               public_key = EXCLUDED.public_key,
               certificate = EXCLUDED.certificate,
               certificate_hash = EXCLUDED.certificate_hash,
               enrollment_id = EXCLUDED.enrollment_id,
               certified_role = EXCLUDED.certified_role,
               certified_organization = EXCLUDED.certified_organization,
               created_at = CURRENT_TIMESTAMP,
               expires_at = EXCLUDED.expires_at,
               revoked_at = NULL,
               status = 'active'`,
            [
              user.id, user.username, mspId, publicKey, certificatePem, certificateHash,
              enrollmentId, user.role, user.organization, new Date(certificate.validTo),
            ]
          );
          await client.query('COMMIT');
        } catch (error) {
          const cleanupErrors: unknown[] = [];
          try {
            await client.query('ROLLBACK');
          } catch (rollbackError) {
            cleanupErrors.push(rollbackError);
          }
          try {
            if (priorWalletIdentity) {
              await wallet.put(walletLabel, priorWalletIdentity);
            } else {
              await wallet.remove(walletLabel);
            }
          } catch (walletCleanupError) {
            cleanupErrors.push(walletCleanupError);
          }
          if (cleanupErrors.length > 0) {
            const originalMessage = error instanceof Error ? error.message : String(error);
            const cleanupMessages = cleanupErrors.map((cleanupError) =>
              cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
            );
            throw new Error(
              `Failed to persist ${user.username}'s identity (${originalMessage}); cleanup also failed: ${cleanupMessages.join('; ')}`
            );
          }
          throw error;
        } finally {
          client.release();
        }

        provisioned += 1;
        console.log(`Provisioned distinct local MSP identity for ${user.username} (${mspId})`);
      } finally {
        fs.rmSync(userTemp, { recursive: true, force: true });
      }
    }

    console.log(`Local portal identities ready: ${provisioned} provisioned, ${alreadyProvisioned} already provisioned`);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Local MSP identity provisioning failed');
  process.exitCode = 1;
});
