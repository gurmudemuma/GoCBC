import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { ExchangeRateService } from '../../src/services/exchangeRateService';
import { FabricService } from '../../src/services/fabricService';

describe('ExchangeRateService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does not substitute an unverified rate when the ledger has no active rate', async () => {
    const query = jest.spyOn(FabricService.getInstance(), 'queryChaincode')
      .mockRejectedValue(new Error('No active exchange rate is recorded for USD'));

    await expect(ExchangeRateService.getInstance().getCurrentRate('USD'))
      .rejects.toThrow('No active exchange rate is recorded for USD');
    expect(query).toHaveBeenCalledWith('QueryExchangeRate', ['USD']);
  });
});
