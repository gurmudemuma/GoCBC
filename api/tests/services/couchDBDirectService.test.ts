import { afterEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('axios', () => ({ get: jest.fn() }));

const originalEnv = {
  couchDbUrl: process.env.COUCHDB_URL,
  couchDbUsername: process.env.COUCHDB_USERNAME,
  couchDbPassword: process.env.COUCHDB_PASSWORD,
  fabricChannel: process.env.FABRIC_CHANNEL,
  fabricChaincode: process.env.FABRIC_CHAINCODE,
  nodeEnv: process.env.NODE_ENV,
  deploymentProfile: process.env.CECBS_DEPLOYMENT_PROFILE,
};

afterEach(() => {
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  };
  restore('COUCHDB_URL', originalEnv.couchDbUrl);
  restore('COUCHDB_USERNAME', originalEnv.couchDbUsername);
  restore('COUCHDB_PASSWORD', originalEnv.couchDbPassword);
  restore('FABRIC_CHANNEL', originalEnv.fabricChannel);
  restore('FABRIC_CHAINCODE', originalEnv.fabricChaincode);
  restore('NODE_ENV', originalEnv.nodeEnv);
  restore('CECBS_DEPLOYMENT_PROFILE', originalEnv.deploymentProfile);
  jest.resetModules();
  jest.clearAllMocks();
});

describe('CouchDBDirectService local connection defaults', () => {
  it('uses the host-mapped CouchDB endpoint and admin user when only the shared password is supplied', async () => {
    process.env.NODE_ENV = 'development';
    process.env.CECBS_DEPLOYMENT_PROFILE = 'dev-mirror';
    delete process.env.COUCHDB_URL;
    delete process.env.COUCHDB_USERNAME;
    process.env.COUCHDB_PASSWORD = 'test-password';
    process.env.FABRIC_CHANNEL = 'coffeechannel';
    process.env.FABRIC_CHAINCODE = 'coffee';

    jest.resetModules();
    const axios = require('axios') as {
      get: jest.MockedFunction<
        (url: string, config: Record<string, unknown>) => Promise<{ data: { rows: unknown[] } }>
      >;
    };
    axios.get.mockResolvedValue({ data: { rows: [] } });
    const { CouchDBDirectService } = require('../../src/services/couchDBDirectService');

    await new CouchDBDirectService().queryAllLCs();

    expect(axios.get).toHaveBeenCalledWith(
      'http://127.0.0.1:5985/coffeechannel_coffee/_all_docs',
      expect.objectContaining({
        auth: { username: 'admin', password: 'test-password' },
      })
    );
  });

  it('requires explicit CouchDB configuration instead of local admin defaults in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.CECBS_DEPLOYMENT_PROFILE = 'production';
    delete process.env.COUCHDB_URL;
    delete process.env.COUCHDB_USERNAME;
    process.env.COUCHDB_PASSWORD = 'test-password';

    jest.resetModules();
    expect(() => require('../../src/services/couchDBDirectService'))
      .toThrow('COUCHDB_URL is required for direct CouchDB queries in production');
  });
});
