// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Environment validation — runs at startup, before the server listens.
//
// This file was missing on the `features` branch even though
// `api/src/server.ts` imported it, so the API could not start from a
// clean checkout. It now exists and is the single place that decides
// whether the process may start.
//
// Security rule: there is NO fallback JWT secret anywhere in the
// codebase any more. A deployment without a strong JWT_SECRET must
// fail loudly at startup instead of silently signing tokens with a
// value anyone can read in the public repository.

import { logger } from '../utils/logger';
import {
  getDeploymentProfile,
  isLocalTestSimulationMode,
  isStrictWorkflowMode,
} from '../utils/runtimeProfile';

export interface EnvironmentConfig {
  nodeEnv: string;
  deploymentProfile: string;
  jwtSecret: string;
  jwtExpiry: string;
  fabricRequired: boolean;
  fabricMinOrdererConsenters: number;
  databaseUrl: string;
}

// Values that have appeared in the public repository or in example
// files. Any of them as JWT_SECRET is equivalent to no secret at all.
const KNOWN_WEAK_SECRETS = new Set([
  'cecbs-secret-key',
  'your-secret-key-change-in-production',
  'change-me',
  'changeme',
  'secret',
  'test-secret',
  'your-secret-key',
  'jwt-secret',
]);

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.trim().length === 0) {
    throw new Error(
      'JWT_SECRET is not set. Generate one with `openssl rand -base64 48` and set it in the environment. ' +
        'The server refuses to start without it — there is no default secret.'
    );
  }
  if (
    KNOWN_WEAK_SECRETS.has(secret) ||
    /replace_with|change.in.production|example|placeholder/i.test(secret)
  ) {
    throw new Error(
      'JWT_SECRET uses a value published in the repository. It must be replaced with a fresh random secret. ' +
        'Any token ever signed with the published value must be treated as compromised.'
    );
  }
  if (secret.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters long.');
  }
  return secret;
}

export function getJwtExpiry(): string {
  // Honour the configured value; default to 8h (previously the code
  // hard-coded 24h and ignored JWT_EXPIRY entirely).
  return process.env.JWT_EXPIRY || '8h';
}

export function validateEnvironment(): EnvironmentConfig {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const deploymentProfile = getDeploymentProfile();

  // Fail fast on a missing/weak JWT secret — this is the gate that
  // makes the forgeable-token finding impossible to deploy by accident.
  const jwtSecret = getJwtSecret();
  const jwtExpiry = getJwtExpiry();

  const isProduction = nodeEnv === 'production' || deploymentProfile === 'production';
  const requiresProductionTopology = isProduction || deploymentProfile === 'dev-mirror';
  const strictWorkflowMode = isStrictWorkflowMode();
  const localSimulationsRequested = process.env.CECBS_LOCAL_TEST_SIMULATIONS_ENABLED === 'true';
  const localTestSimulationsEnabled = isLocalTestSimulationMode();
  if (localSimulationsRequested && !localTestSimulationsEnabled) {
    throw new Error(
      'CECBS_LOCAL_TEST_SIMULATIONS_ENABLED=true is only allowed in dev-mirror mode with NODE_ENV=development.'
    );
  }
  const fabricRequired = process.env.FABRIC_REQUIRED === 'true';
  if (isProduction && !fabricRequired) {
    throw new Error('FABRIC_REQUIRED=true is mandatory in production.');
  }

  const minConsentersRaw = process.env.FABRIC_MIN_ORDERER_CONSENTERS;
  const fabricMinOrdererConsenters = minConsentersRaw
    ? parseInt(minConsentersRaw, 10)
    : requiresProductionTopology ? 3 : 1;
  if (!Number.isInteger(fabricMinOrdererConsenters) || fabricMinOrdererConsenters < 1) {
    throw new Error(
      'FABRIC_MIN_ORDERER_CONSENTERS must be a positive integer.'
    );
  }
  if (isProduction && fabricMinOrdererConsenters < 3) {
    throw new Error(
      'Production requires FABRIC_MIN_ORDERER_CONSENTERS to be at least 3.'
    );
  }
  if (deploymentProfile === 'dev-mirror' && fabricMinOrdererConsenters < 3) {
    throw new Error(
      'dev-mirror requires FABRIC_MIN_ORDERER_CONSENTERS to be at least 3.'
    );
  }
  if (isProduction && process.env.FABRIC_REQUIRE_USER_IDENTITIES !== 'true') {
    throw new Error('FABRIC_REQUIRE_USER_IDENTITIES=true is mandatory in production.');
  }
  if (deploymentProfile === 'dev-mirror' && process.env.FABRIC_REQUIRE_USER_IDENTITIES !== 'true') {
    throw new Error('dev-mirror requires FABRIC_REQUIRE_USER_IDENTITIES=true.');
  }
  if (isProduction && process.env.FABRIC_DEV_LOCAL_MSP_IDENTITIES === 'true') {
    throw new Error('FABRIC_DEV_LOCAL_MSP_IDENTITIES must not be enabled in production.');
  }
  if (strictWorkflowMode && !fabricRequired) {
    throw new Error('Strict workflow mode requires FABRIC_REQUIRED=true.');
  }
  if (strictWorkflowMode && process.env.SKIP_SERVICE_CHARGES === 'true') {
    throw new Error('Strict workflow mode requires SKIP_SERVICE_CHARGES=false.');
  }
  if (strictWorkflowMode && !localTestSimulationsEnabled && process.env.CBE_BIRR_MOCK_ENABLED === 'true') {
    throw new Error('Strict workflow mode requires CBE_BIRR_MOCK_ENABLED=false.');
  }
  if (strictWorkflowMode && !localTestSimulationsEnabled && process.env.SWIFT_MOCK_SEND_ENABLED === 'true') {
    throw new Error('Strict workflow mode requires SWIFT_MOCK_SEND_ENABLED=false.');
  }
  if (strictWorkflowMode && !localTestSimulationsEnabled && process.env.SWIFT_SIMULATION_ENABLED === 'true') {
    throw new Error('Strict workflow mode requires SWIFT_SIMULATION_ENABLED=false.');
  }

  const databaseUrl =
    process.env.DATABASE_URL ||
    'postgresql://cecbs:cecbs123@localhost:5432/cecbs';

  if (isProduction) {
    const keyPassphrase = process.env.KEY_PASSPHRASE || '';
    if (
      keyPassphrase.length < 32 ||
      /change.in.production|replace_with|cecbs-secure-passphrase|placeholder|example/i.test(keyPassphrase)
    ) {
      throw new Error('Production requires a fresh KEY_PASSPHRASE of at least 32 characters.');
    }

    const documentEncryptionKey = process.env.DOCUMENT_ENCRYPTION_KEY || '';
    if (!/^[0-9a-f]{64}$/i.test(documentEncryptionKey)) {
      throw new Error('Production requires DOCUMENT_ENCRYPTION_KEY to be 64 hexadecimal characters.');
    }
    if (/cecbs_document_encryption_key|change.in.production|replace_with/i.test(documentEncryptionKey)) {
      throw new Error('DOCUMENT_ENCRYPTION_KEY must be a fresh production key, not an example value.');
    }

    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL must be explicitly configured in production.');
    }
    let databaseHost: string;
    try {
      const database = new URL(databaseUrl);
      if (!['postgres:', 'postgresql:'].includes(database.protocol)) {
        throw new Error('unsupported protocol');
      }
      databaseHost = database.hostname.toLowerCase();
    } catch {
      throw new Error('Production DATABASE_URL must be a valid PostgreSQL connection URL.');
    }
    if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(databaseHost)) {
      throw new Error('Production DATABASE_URL must not point to localhost.');
    }
    const database = new URL(databaseUrl);
    if (!database.username || !database.password) {
      throw new Error('Production DATABASE_URL must include a database username and password.');
    }
    if (database.searchParams.get('sslmode') !== 'verify-full') {
      throw new Error('Production DATABASE_URL must require PostgreSQL TLS with sslmode=verify-full.');
    }

    const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
    if (allowedOrigins.length === 0) {
      throw new Error('Production ALLOWED_ORIGINS must explicitly list the HTTPS application origins.');
    }
    for (const origin of allowedOrigins) {
      let parsedOrigin: URL;
      try {
        parsedOrigin = new URL(origin);
      } catch {
        throw new Error(`Production ALLOWED_ORIGINS contains an invalid origin: ${origin}`);
      }
      if (
        parsedOrigin.protocol !== 'https:' ||
        parsedOrigin.origin !== origin ||
        ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsedOrigin.hostname.toLowerCase())
      ) {
        throw new Error('Production ALLOWED_ORIGINS must contain only explicit HTTPS origins without localhost.');
      }
    }
  }

  logger.info(
    `Environment validated (NODE_ENV=${nodeEnv}, DEPLOYMENT_PROFILE=${deploymentProfile}, ` +
      `JWT_EXPIRY=${jwtExpiry}, FABRIC_REQUIRED=${fabricRequired}, ` +
      `FABRIC_MIN_ORDERER_CONSENTERS=${fabricMinOrdererConsenters}, STRICT_WORKFLOW=${strictWorkflowMode})`
  );

  return {
    nodeEnv,
    deploymentProfile,
    jwtSecret,
    jwtExpiry,
    fabricRequired,
    fabricMinOrdererConsenters,
    databaseUrl,
  };
}
