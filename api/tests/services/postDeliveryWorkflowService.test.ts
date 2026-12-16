import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { FabricService } from '../../src/services/fabricService';
import { PostDeliveryWorkflowService } from '../../src/services/postDeliveryWorkflowService';

jest.mock('../../src/services/notificationService', () => ({
  NotificationService: { getInstance: () => ({}) },
}));
jest.mock('../../src/services/auditService', () => ({
  AuditService: { getInstance: () => ({}) },
}));

describe('PostDeliveryWorkflowService payment reconciliation', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does not probe a nonexistent canonical payment when contract query has no payments', async () => {
    const fabric = FabricService.getInstance();
    const shipment = {
      contractId: 'CONTRACT-001',
      exporterId: 'EXP-001',
      valueUsd: 125,
      status: 'DELIVERED',
    };
    const read = jest.spyOn(fabric, 'queryChaincode').mockResolvedValue({
      success: true,
      data: shipment,
    });
    const payments = jest.spyOn(fabric, 'getPaymentsByContract').mockResolvedValue({
      success: true,
      data: [],
    });
    const service = Object.create(PostDeliveryWorkflowService.prototype) as PostDeliveryWorkflowService;
    Reflect.set(service, 'fabricService', fabric);
    const reconcile = Reflect.get(service, 'reconcilePaymentMilestonesFromLedger') as (
      shipmentId: string,
      record: Record<string, unknown>
    ) => Promise<void>;

    await reconcile.call(service, 'SHIP-001', {});

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('ReadShipment', ['SHIP-001']);
    expect(payments).toHaveBeenCalledWith('CONTRACT-001');
  });
});
