import {
  isMissingActiveExchangeRate,
  isMissingActiveRetentionPolicy,
} from '../../src/utils/forexLedgerErrors';

describe('active forex ledger error classification', () => {
  it('recognizes the chaincode response for a missing active rate', () => {
    expect(isMissingActiveExchangeRate(
      'No valid responses from peers: no active rate found for currency: USD',
      'USD',
    )).toBe(true);
  });

  it('does not classify a Fabric transport failure as a missing rate', () => {
    expect(isMissingActiveExchangeRate(
      'Query failed. Errors: Broadcast Client peer0.nbe.cecbs.et is not connected',
      'USD',
    )).toBe(false);
  });

  it('recognizes the chaincode response for a missing active retention policy', () => {
    expect(isMissingActiveRetentionPolicy(
      'no active retention policy found for: COFFEE',
      'COFFEE',
    )).toBe(true);
  });

  it('does not classify a Fabric transport failure as a missing retention policy', () => {
    expect(isMissingActiveRetentionPolicy(
      'Query failed. Errors: Broadcast Client peer0.nbe.cecbs.et is not connected',
      'COFFEE',
    )).toBe(false);
  });
});
