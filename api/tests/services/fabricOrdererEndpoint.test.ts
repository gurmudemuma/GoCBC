import { describe, expect, it } from '@jest/globals';
import { matchesFabricConsenter } from '../../src/utils/fabricOrdererEndpoint';

describe('matchesFabricConsenter', () => {
  it('matches a host-published endpoint through its TLS server name', () => {
    expect(matchesFabricConsenter(
      {
        url: 'grpcs://localhost:17050',
        serverName: 'orderer-main-ha-1.cecbs.et',
      },
      { host: 'orderer-main-ha-1.cecbs.et', port: 7050 }
    )).toBe(true);
  });

  it('matches a direct endpoint by its committed host and port', () => {
    expect(matchesFabricConsenter(
      { url: 'grpcs://orderer.cecbs.et:7050' },
      { host: 'orderer.cecbs.et', port: 7050 }
    )).toBe(true);
  });

  it('does not match an endpoint with a different TLS server name', () => {
    expect(matchesFabricConsenter(
      {
        url: 'grpcs://localhost:17050',
        serverName: 'orderer-main-ha-2.cecbs.et',
      },
      { host: 'orderer-main-ha-1.cecbs.et', port: 7050 }
    )).toBe(false);
  });
});
