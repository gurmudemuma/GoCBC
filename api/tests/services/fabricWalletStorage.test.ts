import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Identity } from 'fabric-network';
import { openSecureFabricWallet } from '../../src/utils/fabricWalletStorage';

const VALID_KEY = Buffer.alloc(32, 7).toString('base64');
type CredentialIdentity = Identity & {
  credentials?: { certificate?: string; privateKey?: string };
};

describe('secure Fabric wallet storage', () => {
  let directory: string;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalEncryptionKey = process.env.FABRIC_WALLET_ENCRYPTION_KEY;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fabric-wallet-test-'));
    process.env.NODE_ENV = 'test';
    delete process.env.FABRIC_WALLET_ENCRYPTION_KEY;
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalEncryptionKey === undefined) delete process.env.FABRIC_WALLET_ENCRYPTION_KEY;
    else process.env.FABRIC_WALLET_ENCRYPTION_KEY = originalEncryptionKey;
  });

  it('encrypts wallet entries and reads them using the configured key', async () => {
    process.env.FABRIC_WALLET_ENCRYPTION_KEY = VALID_KEY;
    const wallet = await openSecureFabricWallet(directory);
    const identity = {
      type: 'X.509',
      mspId: 'ECTAMSP',
      credentials: { certificate: 'test-certificate', privateKey: 'test-private-key' },
    } as Identity;

    await wallet.put('user-ECTAMSP-1', identity);
    const stored = fs.readFileSync(path.join(directory, 'user-ECTAMSP-1.id'));
    expect(stored.includes(Buffer.from('test-private-key'))).toBe(false);
    expect((await wallet.get('user-ECTAMSP-1') as CredentialIdentity | undefined)?.credentials)
      .toEqual((identity as CredentialIdentity).credentials);
  });

  it('rejects wallet entries encrypted with a different key', async () => {
    process.env.FABRIC_WALLET_ENCRYPTION_KEY = VALID_KEY;
    const wallet = await openSecureFabricWallet(directory);
    await wallet.put('user-ECTAMSP-1', {
      type: 'X.509',
      mspId: 'ECTAMSP',
      credentials: { certificate: 'test-certificate', privateKey: 'test-private-key' },
    } as Identity);

    process.env.FABRIC_WALLET_ENCRYPTION_KEY = Buffer.alloc(32, 8).toString('base64');
    const wrongKeyWallet = await openSecureFabricWallet(directory);
    await expect(wrongKeyWallet.get('user-ECTAMSP-1')).rejects.toThrow(
      'could not be decrypted with the configured key'
    );
  });

  it('rejects encrypted entries copied under a different wallet label', async () => {
    process.env.FABRIC_WALLET_ENCRYPTION_KEY = VALID_KEY;
    const wallet = await openSecureFabricWallet(directory);
    await wallet.put('user-ECTAMSP-1', {
      type: 'X.509',
      mspId: 'ECTAMSP',
      credentials: { certificate: 'test-certificate', privateKey: 'test-private-key' },
    } as Identity);
    fs.copyFileSync(
      path.join(directory, 'user-ECTAMSP-1.id'),
      path.join(directory, 'user-ECTAMSP-2.id')
    );

    await expect(wallet.get('user-ECTAMSP-2')).rejects.toThrow(
      'could not be decrypted with the configured key'
    );
  });

  it('requires an encryption key in production', async () => {
    process.env.NODE_ENV = 'production';
    await expect(openSecureFabricWallet(directory)).rejects.toThrow(
      'FABRIC_WALLET_ENCRYPTION_KEY is required for production Fabric wallets'
    );
  });

  it('rejects plaintext entries when production encryption is enabled', async () => {
    const developmentWallet = await openSecureFabricWallet(directory);
    await developmentWallet.put('user-ECTAMSP-1', {
      type: 'X.509',
      mspId: 'ECTAMSP',
      credentials: { certificate: 'test-certificate', privateKey: 'test-private-key' },
    } as Identity);

    process.env.NODE_ENV = 'production';
    process.env.FABRIC_WALLET_ENCRYPTION_KEY = VALID_KEY;
    const productionWallet = await openSecureFabricWallet(directory);
    await expect(productionWallet.get('user-ECTAMSP-1')).rejects.toThrow(
      'is not encrypted with the configured wallet key'
    );
  });

  it('rejects malformed encryption keys', async () => {
    process.env.FABRIC_WALLET_ENCRYPTION_KEY = 'not-a-key';
    await expect(openSecureFabricWallet(directory)).rejects.toThrow(
      'canonical base64-encoded 32-byte key'
    );
  });
});
