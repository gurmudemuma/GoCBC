jest.mock('../../src/services/databaseService', () => ({
  DatabaseService: {
    getInstance: jest.fn(() => ({ all: jest.fn() })),
  },
}));

import { DualSourceDataService } from '../../src/services/dualSourceDataService';

describe('DualSourceDataService ledger authority', () => {
  const service = DualSourceDataService.getInstance();

  function setSources(queryChaincode: jest.Mock, all: jest.Mock) {
    Object.defineProperty(service, 'fabricService', {
      configurable: true,
      value: { queryChaincode },
    });
    Object.defineProperty(service, 'dbService', {
      configurable: true,
      value: { all },
    });
  }

  it('keeps ledger values authoritative and excludes mirror-only records from consortium results', async () => {
    setSources(
      jest.fn().mockResolvedValue({
        success: true,
        data: [{ lcId: 'LC-1', status: 'ISSUED', amount: 100 }],
      }),
      jest.fn().mockResolvedValue([
        { lc_id: 'LC-1', status: 'REQUESTED', amount: 1 },
        { lc_id: 'LC-POSTGRES-ONLY', status: 'ISSUED', amount: 500 },
      ]),
    );

    const result = await service.getLettersOfCredit();

    expect(result).toMatchObject({
      authoritativeSource: 'fabric',
      ledgerAvailable: true,
      couchdbCount: 1,
      postgresCount: 2,
      totalCount: 1,
      mirrorOnlyCount: 1,
    });
    expect(result.mergedData).toEqual([
      { lcId: 'LC-1', status: 'ISSUED', amount: 100, _source: 'both' },
    ]);
  });

  it('fails the stats query instead of returning PostgreSQL rows as ledger state', async () => {
    setSources(
      jest.fn().mockResolvedValue({ success: false, error: 'peer unavailable' }),
      jest.fn().mockResolvedValue([{ lc_id: 'LC-POSTGRES-ONLY', status: 'ISSUED' }]),
    );

    await expect(service.getLettersOfCredit())
      .rejects.toThrow('Could not fetch authoritative letters of credit from Fabric: peer unavailable');
  });
});
