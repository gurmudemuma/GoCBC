import { isCompatibleFabricExtendedKeyUsage } from '../../src/utils/fabricCertificateTrust';

describe('Fabric certificate extended key usage', () => {
  it('accepts certificates without an Extended Key Usage restriction', () => {
    expect(isCompatibleFabricExtendedKeyUsage(undefined)).toBe(true);
  });

  it('accepts server-auth and any-purpose certificates', () => {
    expect(isCompatibleFabricExtendedKeyUsage(['1.3.6.1.5.5.7.3.1'])).toBe(true);
    expect(isCompatibleFabricExtendedKeyUsage(['2.5.29.37.0'])).toBe(true);
  });

  it('rejects client-auth-only certificates that Fabric peers reject as creators', () => {
    expect(isCompatibleFabricExtendedKeyUsage(['1.3.6.1.5.5.7.3.2'])).toBe(false);
    expect(isCompatibleFabricExtendedKeyUsage([
      '1.3.6.1.5.5.7.3.2',
      '1.3.6.1.5.5.7.3.3',
    ])).toBe(false);
  });
});
