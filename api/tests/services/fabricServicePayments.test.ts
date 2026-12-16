import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { FabricService } from '../../src/services/fabricService';

describe('FabricService payment queries', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('excludes repatriation and other non-payment rows from contract payment results', async () => {
    const payment = {
      paymentId: 'PAY-001',
      contractId: 'CONTRACT-001',
      exporterId: 'EXP-001',
      lcId: 'LC-001',
      amount: 125,
    };
    const repatriation = {
      paymentId: 'PAY-001',
      contractId: 'CONTRACT-001',
      exporterId: 'EXP-001',
      lcId: 'LC-001',
      shipmentId: 'SHIP-001',
      repatriationId: 'REP-001',
    };
    const query = jest.spyOn(FabricService.getInstance(), 'queryChaincode').mockResolvedValue({
      success: true,
      data: [payment, repatriation, { paymentId: 'LINKED-PAYMENT-002' }],
    });

    await expect(FabricService.getInstance().getPaymentsByContract('CONTRACT-001'))
      .resolves.toMatchObject({ success: true, data: [payment] });
    expect(query).toHaveBeenCalledWith('QueryPaymentsByContract', ['CONTRACT-001']);
  });
});
