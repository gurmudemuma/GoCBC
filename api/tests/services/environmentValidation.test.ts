import { getJwtSecret, validateEnvironment } from '../../src/config/env.validation';
import {
  isCbeBirrMockEnabled,
  isLocalTestSimulationMode,
  isMobileBankingMockEnabled,
} from '../../src/utils/runtimeProfile';
import { getSwiftTransportConfiguration } from '../../src/services/swiftAllianceCloudService';

describe('production environment validation', () => {
  const originalEnvironment = { ...process.env };

  beforeEach(() => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'production-test-secret-that-is-long-enough-123';
    process.env.FABRIC_REQUIRED = 'true';
    process.env.FABRIC_REQUIRE_USER_IDENTITIES = 'true';
    process.env.FABRIC_DEV_LOCAL_MSP_IDENTITIES = 'false';
    process.env.KEY_PASSPHRASE = 'production-test-passphrase-that-is-long-enough';
    process.env.DOCUMENT_ENCRYPTION_KEY = 'a'.repeat(64);
    process.env.DATABASE_URL = 'postgresql://test:test@db.example.test:5432/cecbs?sslmode=verify-full';
    process.env.ALLOWED_ORIGINS = 'https://app.example.test';
    delete process.env.FABRIC_MIN_ORDERER_CONSENTERS;
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnvironment)) delete process.env[key];
    }
    Object.assign(process.env, originalEnvironment);
  });

  it('requires Fabric and defaults production to a three-consenter minimum', () => {
    expect(validateEnvironment()).toMatchObject({
      fabricRequired: true,
      fabricMinOrdererConsenters: 3,
    });
  });

  it('rejects production configurations that permit a single orderer', () => {
    process.env.FABRIC_MIN_ORDERER_CONSENTERS = '1';
    expect(() => validateEnvironment()).toThrow(
      'Production requires FABRIC_MIN_ORDERER_CONSENTERS to be at least 3.'
    );
  });

  it('rejects production without Fabric being required', () => {
    process.env.FABRIC_REQUIRED = 'false';
    expect(() => validateEnvironment()).toThrow('FABRIC_REQUIRED=true is mandatory in production.');
  });

  it('rejects production template JWT secrets', () => {
    process.env.JWT_SECRET = 'REPLACE_WITH_SECURE_SECRET_32_CHARS';
    expect(() => getJwtSecret()).toThrow('JWT_SECRET uses a value published in the repository.');
  });

  it('rejects production without per-user Fabric identities', () => {
    process.env.FABRIC_REQUIRE_USER_IDENTITIES = 'false';
    expect(() => validateEnvironment()).toThrow(
      'FABRIC_REQUIRE_USER_IDENTITIES=true is mandatory in production.'
    );
  });

  it('rejects local cryptogen identities in production', () => {
    process.env.FABRIC_DEV_LOCAL_MSP_IDENTITIES = 'true';
    expect(() => validateEnvironment()).toThrow(
      'FABRIC_DEV_LOCAL_MSP_IDENTITIES must not be enabled in production.'
    );
  });

  it('allows payment simulations in explicitly opted-in local dev-mirror mode', () => {
    process.env.NODE_ENV = 'development';
    process.env.CECBS_DEPLOYMENT_PROFILE = 'dev-mirror';
    process.env.CECBS_LOCAL_TEST_SIMULATIONS_ENABLED = 'true';
    process.env.FABRIC_REQUIRED = 'true';
    process.env.SKIP_SERVICE_CHARGES = 'false';
    process.env.CBE_BIRR_MOCK_ENABLED = 'true';
    process.env.SWIFT_TRANSPORT_MODE = 'mock';
    process.env.SWIFT_MOCK_SEND_ENABLED = 'true';
    process.env.SWIFT_SIMULATION_ENABLED = 'true';
    process.env.FABRIC_MIN_ORDERER_CONSENTERS = '3';
    process.env.FABRIC_REQUIRE_USER_IDENTITIES = 'true';

    expect(validateEnvironment().deploymentProfile).toBe('dev-mirror');
    expect(isLocalTestSimulationMode()).toBe(true);
    expect(isCbeBirrMockEnabled()).toBe(true);
    expect(isMobileBankingMockEnabled()).toBe(true);
    expect(getSwiftTransportConfiguration()).toMatchObject({
      mode: 'mock',
      configured: true,
      missingSettings: [],
    });
  });

  it('requires a three-consenter minimum in dev-mirror mode', () => {
    process.env.NODE_ENV = 'development';
    process.env.CECBS_DEPLOYMENT_PROFILE = 'dev-mirror';
    process.env.FABRIC_MIN_ORDERER_CONSENTERS = '1';

    expect(() => validateEnvironment()).toThrow(
      'dev-mirror requires FABRIC_MIN_ORDERER_CONSENTERS to be at least 3.'
    );
  });

  it('defaults dev-mirror to a three-consenter minimum', () => {
    process.env.NODE_ENV = 'development';
    process.env.CECBS_DEPLOYMENT_PROFILE = 'dev-mirror';
    process.env.FABRIC_REQUIRE_USER_IDENTITIES = 'true';
    delete process.env.FABRIC_MIN_ORDERER_CONSENTERS;

    expect(validateEnvironment().fabricMinOrdererConsenters).toBe(3);
  });

  it('requires per-user Fabric identities in dev-mirror mode', () => {
    process.env.NODE_ENV = 'development';
    process.env.CECBS_DEPLOYMENT_PROFILE = 'dev-mirror';
    process.env.FABRIC_REQUIRE_USER_IDENTITIES = 'false';

    expect(() => validateEnvironment()).toThrow(
      'dev-mirror requires FABRIC_REQUIRE_USER_IDENTITIES=true.'
    );
  });

  it('rejects local simulation opt-in in production', () => {
    process.env.CECBS_DEPLOYMENT_PROFILE = 'production';
    process.env.CECBS_LOCAL_TEST_SIMULATIONS_ENABLED = 'true';

    expect(() => validateEnvironment()).toThrow(
      'CECBS_LOCAL_TEST_SIMULATIONS_ENABLED=true is only allowed in dev-mirror mode with NODE_ENV=development.'
    );
    expect(isLocalTestSimulationMode()).toBe(false);
    expect(isMobileBankingMockEnabled()).toBe(false);
  });

  it('rejects missing production document encryption key', () => {
    delete process.env.DOCUMENT_ENCRYPTION_KEY;
    expect(() => validateEnvironment()).toThrow(
      'Production requires DOCUMENT_ENCRYPTION_KEY to be 64 hexadecimal characters.'
    );
  });

  it('rejects missing production key passphrases', () => {
    delete process.env.KEY_PASSPHRASE;
    expect(() => validateEnvironment()).toThrow(
      'Production requires a fresh KEY_PASSPHRASE of at least 32 characters.'
    );
  });

  it('rejects local development databases in production', () => {
    process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/cecbs';
    expect(() => validateEnvironment()).toThrow(
      'Production DATABASE_URL must not point to localhost.'
    );
  });

  it('rejects non-PostgreSQL production database URLs', () => {
    process.env.DATABASE_URL = 'mysql://test:test@db.example.test:3306/cecbs';
    expect(() => validateEnvironment()).toThrow(
      'Production DATABASE_URL must be a valid PostgreSQL connection URL.'
    );
  });

  it('requires verified TLS for the production PostgreSQL connection', () => {
    process.env.DATABASE_URL = 'postgresql://test:test@db.example.test:5432/cecbs';
    expect(() => validateEnvironment()).toThrow(
      'Production DATABASE_URL must require PostgreSQL TLS with sslmode=verify-full.'
    );
  });

  it('requires explicit public HTTPS origins in production', () => {
    delete process.env.ALLOWED_ORIGINS;
    expect(() => validateEnvironment()).toThrow(
      'Production ALLOWED_ORIGINS must explicitly list the HTTPS application origins.'
    );

    process.env.ALLOWED_ORIGINS = 'http://app.example.test';
    expect(() => validateEnvironment()).toThrow(
      'Production ALLOWED_ORIGINS must contain only explicit HTTPS origins without localhost.'
    );
  });
});
