import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { Wallet, WalletStore } from 'fabric-network';

const ENCRYPTED_ENTRY_PREFIX = Buffer.from('CECBS-FABRIC-WALLET-V1:');
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;

/** Filesystem wallet store that writes Fabric identities with private file modes. */
class SecureFabricWalletStore implements WalletStore {
  private readonly directory: string;
  private readonly encryptionKey: Buffer | null;

  constructor(walletPath: string) {
    const configuredKey = process.env.FABRIC_WALLET_ENCRYPTION_KEY;
    if (process.env.NODE_ENV === 'production' && !configuredKey) {
      throw new Error('FABRIC_WALLET_ENCRYPTION_KEY is required for production Fabric wallets');
    }
    this.encryptionKey = configuredKey ? this.parseEncryptionKey(configuredKey) : null;
    this.directory = path.resolve(walletPath);
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(this.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('Fabric wallet path must be a real directory, not a symbolic link');
    }
    try {
      fs.chmodSync(this.directory, 0o700);
    } catch (error: any) {
      // Ignore EPERM errors - permissions may already be correct
      if (error.code !== 'EPERM') throw error;
    }
  }

  async get(label: string): Promise<Buffer | undefined> {
    const filePath = this.toPath(label);
    try {
      const stat = await fs.promises.lstat(filePath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error(`Refusing to read a non-regular Fabric wallet entry: ${label}`);
      }
      try {
        await fs.promises.chmod(filePath, 0o600);
      } catch (error: any) {
        // Ignore EPERM errors - permissions may already be correct
        if (error.code !== 'EPERM') throw error;
      }
      const contents = await fs.promises.readFile(filePath);
      const isEncrypted = contents.subarray(0, ENCRYPTED_ENTRY_PREFIX.length)
        .equals(ENCRYPTED_ENTRY_PREFIX);
      if (!this.encryptionKey) {
        if (isEncrypted) {
          throw new Error(`Fabric wallet entry "${label}" is encrypted but no encryption key is configured`);
        }
        if (process.env.NODE_ENV === 'production') {
          throw new Error(`Production Fabric wallet entry "${label}" is not encrypted`);
        }
        return contents;
      }
      if (!isEncrypted) {
        throw new Error(`Fabric wallet entry "${label}" is not encrypted with the configured wallet key`);
      }
      return this.decrypt(contents, label);
    } catch (error: any) {
      if (error?.code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async list(): Promise<string[]> {
    const entries = await fs.promises.readdir(this.directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.id'))
      .map((entry) => entry.name.slice(0, -3));
  }

  async put(label: string, data: Buffer): Promise<void> {
    const filePath = this.toPath(label);
    const existing = await fs.promises.lstat(filePath).catch((error: any) => {
      if (error?.code === 'ENOENT') return null;
      throw error;
    });
    if (existing?.isSymbolicLink() || (existing && !existing.isFile())) {
      throw new Error(`Refusing to write a non-regular Fabric wallet entry: ${label}`);
    }
    await fs.promises.writeFile(
      filePath,
      this.encryptionKey ? this.encrypt(data, label) : data,
      { mode: 0o600 }
    );
    try {
      await fs.promises.chmod(filePath, 0o600);
    } catch (error: any) {
      // Ignore EPERM errors - permissions may already be correct
      if (error.code !== 'EPERM') throw error;
    }
  }

  async remove(label: string): Promise<void> {
    const filePath = this.toPath(label);
    const existing = await fs.promises.lstat(filePath);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`Refusing to remove a non-regular Fabric wallet entry: ${label}`);
    }
    await fs.promises.unlink(filePath);
  }

  private toPath(label: string): string {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(label)) {
      throw new Error('Invalid Fabric wallet identity label');
    }
    return path.join(this.directory, `${label}.id`);
  }

  private parseEncryptionKey(value: string): Buffer {
    const key = Buffer.from(value, 'base64');
    if (key.length !== 32 || key.toString('base64') !== value) {
      throw new Error('FABRIC_WALLET_ENCRYPTION_KEY must be a canonical base64-encoded 32-byte key');
    }
    return key;
  }

  private encrypt(contents: Buffer, label: string): Buffer {
    const key = this.encryptionKey;
    if (!key) throw new Error('Fabric wallet encryption key is unavailable');
    const nonce = crypto.randomBytes(NONCE_LENGTH);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(label));
    const ciphertext = Buffer.concat([cipher.update(contents), cipher.final()]);
    return Buffer.concat([
      ENCRYPTED_ENTRY_PREFIX,
      nonce,
      cipher.getAuthTag(),
      ciphertext,
    ]);
  }

  private decrypt(contents: Buffer, label: string): Buffer {
    const key = this.encryptionKey;
    if (!key) throw new Error('Fabric wallet encryption key is unavailable');
    const headerLength = ENCRYPTED_ENTRY_PREFIX.length + NONCE_LENGTH + TAG_LENGTH;
    if (contents.length < headerLength ||
        !contents.subarray(0, ENCRYPTED_ENTRY_PREFIX.length).equals(ENCRYPTED_ENTRY_PREFIX)) {
      throw new Error(`Fabric wallet entry "${label}" has an invalid encrypted format`);
    }
    const nonceStart = ENCRYPTED_ENTRY_PREFIX.length;
    const tagStart = nonceStart + NONCE_LENGTH;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      contents.subarray(nonceStart, tagStart)
    );
    decipher.setAAD(Buffer.from(label));
    decipher.setAuthTag(contents.subarray(tagStart, headerLength));
    try {
      return Buffer.concat([decipher.update(contents.subarray(headerLength)), decipher.final()]);
    } catch (error) {
      throw new Error(`Fabric wallet entry "${label}" could not be decrypted with the configured key`);
    }
  }
}

export async function openSecureFabricWallet(walletPath: string): Promise<Wallet> {
  return new Wallet(new SecureFabricWalletStore(walletPath));
}
