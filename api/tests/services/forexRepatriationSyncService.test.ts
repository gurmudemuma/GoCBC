import { syncForexRepatriationToChain } from '../../src/services/forexRepatriationSyncService';

const allocation = {
  contract_id: 'CONTRACT-1',
  exporter_id: 'EXPORTER-1',
  shipment_id: 'SHIPMENT-1',
  currency: 'USD',
  allocated_amount: 100,
  fcy_account_number: '1000000123456',
  fcy_bank: 'CBE',
  fcy_bank_bic: 'CBETETAA',
};

function setup() {
  const db = { get: jest.fn().mockResolvedValue({ payment_id: 'PAYMENT-1', currency: 'USD' }) };
  const fabric = {
    evaluateTransaction: jest.fn(),
    invokeChaincode: jest.fn().mockResolvedValue({ success: true, txId: 'TX-RECORD' }),
  };
  fabric.evaluateTransaction.mockImplementation(async (functionName: string) => {
    switch (functionName) {
      case 'ReadPayment':
        return { success: true, data: { status: 'SETTLED', contractId: 'CONTRACT-1', exporterId: 'EXPORTER-1', currency: 'USD' } };
      case 'QueryRepatriationsByPayment':
        return { success: true, data: [] };
      case 'ReadShipment':
        return { success: true, data: { departureFromAddis: '2026-10-01' } };
      case 'ReadRepatriation':
        return {
          success: true,
          data: {
            retentionPercentage: 40,
            requiredRetention: 40,
            requiredConversion: 60,
            repatriatedAmount: 0,
            convertedAmount: 0,
            repatriationEntries: [],
          },
        };
      case 'GetCurrentExchangeRate':
        return { success: true, data: { midRate: 150 } };
      default:
        throw new Error(`Unexpected query ${functionName}`);
    }
  });
  return { db, fabric };
}

describe('syncForexRepatriationToChain', () => {
  it('submits bank actions with the authenticated request identity and records the ledger split', async () => {
    const { db, fabric } = setup();
    const result = await syncForexRepatriationToChain(fabric, db, allocation, {
      forexId: 'FOREX-1',
      repatriationId: 'REP-FOREX-1',
      repatriationAmount: 25,
      bankReference: 'SWIFT-1',
      bankCertificate: 'CERT-1',
    });

    expect(result).toMatchObject({ synced: true, repatriationId: 'REP-FOREX-1', txId: 'TX-RECORD' });
    expect(fabric.invokeChaincode).toHaveBeenNthCalledWith(1, 'InitiateRepatriation', expect.any(Array));
    expect(fabric.invokeChaincode).toHaveBeenNthCalledWith(2, 'RecordRepatriation', [
      'REP-FOREX-1', '10', '15', '150', 'SWIFT-1', 'CERT-1',
    ]);
  });

  it('does not write when authoritative ledger reads fail', async () => {
    const { db, fabric } = setup();
    fabric.evaluateTransaction.mockRejectedValueOnce(new Error('peer unavailable'));

    const result = await syncForexRepatriationToChain(fabric, db, allocation, {
      forexId: 'FOREX-1',
      repatriationId: 'REP-FOREX-1',
      repatriationAmount: 25,
      bankReference: 'SWIFT-1',
      bankCertificate: 'CERT-1',
    });

    expect(result.synced).toBe(false);
    expect(result.warning).toContain('peer unavailable');
    expect(fabric.invokeChaincode).not.toHaveBeenCalled();
  });

  it('reuses an initiated ledger record on retry after a transient rate-query failure', async () => {
    const { db, fabric } = setup();
    fabric.evaluateTransaction.mockImplementation(async (functionName: string) => {
      if (functionName === 'ReadPayment') {
        return { success: true, data: { status: 'SETTLED', contractId: 'CONTRACT-1', exporterId: 'EXPORTER-1', currency: 'USD' } };
      }
      if (functionName === 'QueryRepatriationsByPayment') {
        return { success: true, data: [{ repatriationId: 'REP-FOREX-1' }] };
      }
      if (functionName === 'ReadRepatriation') {
        return {
          success: true,
          data: {
            retentionPercentage: 40,
            requiredRetention: 40,
            requiredConversion: 60,
            repatriatedAmount: 0,
            convertedAmount: 0,
            repatriationEntries: [],
          },
        };
      }
      if (functionName === 'GetCurrentExchangeRate') throw new Error('rate service unavailable');
      throw new Error(`Unexpected query ${functionName}`);
    });

    const result = await syncForexRepatriationToChain(fabric, db, allocation, {
      forexId: 'FOREX-1',
      repatriationId: 'REP-FOREX-1',
      repatriationAmount: 25,
      bankReference: 'SWIFT-1',
      bankCertificate: 'CERT-1',
    });

    expect(result).toMatchObject({ synced: false, repatriationId: 'REP-FOREX-1' });
    expect(result.warning).toContain('can be retried');
    expect(fabric.invokeChaincode).not.toHaveBeenCalled();
  });

  it('does not duplicate a ledger entry when the same bank evidence is retried', async () => {
    const { db, fabric } = setup();
    fabric.evaluateTransaction.mockImplementation(async (functionName: string) => {
      if (functionName === 'ReadPayment') {
        return { success: true, data: { status: 'SETTLED', contractId: 'CONTRACT-1', exporterId: 'EXPORTER-1', currency: 'USD' } };
      }
      if (functionName === 'QueryRepatriationsByPayment') {
        return { success: true, data: [{ repatriationId: 'REP-EXISTING' }] };
      }
      if (functionName === 'ReadRepatriation') {
        return {
          success: true,
          data: {
            retentionPercentage: 40,
            requiredRetention: 40,
            requiredConversion: 60,
            repatriatedAmount: 10,
            convertedAmount: 15,
            repatriationEntries: [{ swiftReference: 'SWIFT-1', bankCertificate: 'CERT-1', repatriatedAmount: 10, convertedAmount: 15 }],
          },
        };
      }
      throw new Error(`Unexpected query ${functionName}`);
    });

    const result = await syncForexRepatriationToChain(fabric, db, allocation, {
      forexId: 'FOREX-1',
      repatriationId: 'REP-FOREX-1',
      repatriationAmount: 25,
      bankReference: 'SWIFT-1',
      bankCertificate: 'CERT-1',
    });

    expect(result).toMatchObject({ synced: true, repatriationId: 'REP-EXISTING' });
    expect(fabric.invokeChaincode).not.toHaveBeenCalled();
  });
});
