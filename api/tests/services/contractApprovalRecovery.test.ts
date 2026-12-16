import { AuditService } from '../../src/services/auditService';
import { ContractService } from '../../src/services/contractService';
import { DatabaseService } from '../../src/services/databaseService';
import { FabricService } from '../../src/services/fabricService';

jest.mock('../../src/services/databaseService', () => {
  const service = { get: jest.fn(), run: jest.fn(), close: jest.fn() };
  return { DatabaseService: { getInstance: () => service } };
});

jest.mock('../../src/services/fabricService', () => {
  const service = { invokeChaincode: jest.fn(), getSalesContract: jest.fn() };
  return { FabricService: { getInstance: () => service } };
});

jest.mock('../../src/services/auditService', () => {
  const service = { log: jest.fn() };
  return { AuditService: { getInstance: () => service } };
});

describe('ContractService approval recovery', () => {
  const service = ContractService.getInstance();
  const db = DatabaseService.getInstance();
  const fabric = FabricService.getInstance();
  const audit = AuditService.getInstance();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reports a pending projection when Fabric approval committed but PostgreSQL failed', async () => {
    jest.spyOn(db, 'get').mockResolvedValue({
      status: 'REGISTERED',
      exporter_id: 'EXP-1',
      total_value: 100,
    });
    jest.spyOn(fabric, 'invokeChaincode').mockResolvedValue({ success: true, txId: 'tx-1' });
    jest.spyOn(db, 'run').mockRejectedValue(new Error('PostgreSQL unavailable'));
    jest.spyOn(audit, 'log').mockResolvedValue(null);

    const result = await service.approveContract({
      contractID: 'CONTRACT-1',
      approvedBy: 'ecta-user',
      approverOrg: 'ECTAMSP',
    });

    expect(result.success).toBe(true);
    expect(result.databaseSyncPending).toBe(true);
  });

  it('reconciles an already-approved ledger contract and retries its projection update', async () => {
    jest.spyOn(fabric, 'getSalesContract').mockResolvedValue({
      success: true,
      data: { contractStatus: 'APPROVED' },
    });
    jest.spyOn(db, 'get').mockResolvedValue({ blockchain_tx_id: 'tx-1' });
    jest.spyOn(db, 'run').mockResolvedValue({
      command: 'UPDATE',
      rowCount: 1,
      oid: 0,
      rows: [],
      fields: [],
    });

    const result = await service.reconcileApprovedContract({
      contractID: 'CONTRACT-1',
      approvedBy: 'ecta-user',
    });

    expect(result.alreadyApproved).toBe(true);
    expect(result.databaseSyncPending).toBe(false);
    expect(db.run).toHaveBeenCalledTimes(1);
  });

  it('recovers when the PostgreSQL status is stale and Fabric rejects a duplicate approval', async () => {
    jest.spyOn(db, 'get')
      .mockResolvedValueOnce({
        status: 'REGISTERED',
        exporter_id: 'EXP-1',
        total_value: 100,
      })
      .mockResolvedValueOnce({ blockchain_tx_id: null });
    jest.spyOn(fabric, 'invokeChaincode').mockResolvedValue({
      success: false,
      error: 'Contract already approved',
    });
    jest.spyOn(fabric, 'getSalesContract').mockResolvedValue({
      success: true,
      data: { contractStatus: 'APPROVED' },
    });
    jest.spyOn(db, 'run').mockResolvedValue({
      command: 'UPDATE',
      rowCount: 1,
      oid: 0,
      rows: [],
      fields: [],
    });

    const result = await service.approveContract({
      contractID: 'CONTRACT-1',
      approvedBy: 'ecta-user',
      approverOrg: 'ECTAMSP',
    });

    expect(result.alreadyApproved).toBe(true);
    expect(result.databaseSyncPending).toBe(false);
    expect(db.run).toHaveBeenCalledTimes(1);
  });
});
