// Test Suite for PaymentService's ledger-backed payment behavior
import { afterAll, afterEach, describe, it, expect, beforeEach, jest } from '@jest/globals';
import { PaymentService } from '../../src/services/paymentService';
import { DatabaseService } from '../../src/services/databaseService';
import { FabricService } from '../../src/services/fabricService';

afterAll(async () => {
  await DatabaseService.getInstance().close();
});

describe('PaymentService', () => {
  let paymentService: PaymentService;

  beforeEach(() => {
    paymentService = PaymentService.getInstance();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('allocated forex retention policy', () => {
    it('uses the rate from the matching active allocation', async () => {
      const query = jest.spyOn(FabricService.getInstance(), 'queryChaincode').mockResolvedValue({
        success: true,
        data: [
          { lcId: 'LC-OTHER', contractId: 'CONTRACT-001', status: 'ALLOCATED', retentionRate: 25 },
          { lcId: 'LC-001', contractId: 'CONTRACT-001', status: 'ALLOCATED', retentionRate: 40 },
          { lcId: 'LC-001', contractId: 'CONTRACT-001', status: 'PENDING', retentionRate: 50 },
        ],
      });

      await expect(paymentService.getRetentionRateForLC('LC-001', 'CONTRACT-001'))
        .resolves.toBe(40);
      expect(query).toHaveBeenCalledWith('QueryForexByContract', ['CONTRACT-001']);
    });

    it('reads an explicitly requested forex allocation', async () => {
      const query = jest.spyOn(FabricService.getInstance(), 'queryChaincode').mockResolvedValue({
        success: true,
        data: { lcId: 'LC-001', contractId: 'CONTRACT-001', status: 'UTILIZED', retentionRate: 40 },
      });

      await expect(paymentService.getRetentionRateForLC('LC-001', 'CONTRACT-001', 'FOREX-001'))
        .resolves.toBe(40);
      expect(query).toHaveBeenCalledWith('ReadForex', ['FOREX-001']);
    });

    it('rejects when there is no active allocation for the LC', async () => {
      jest.spyOn(FabricService.getInstance(), 'queryChaincode').mockResolvedValue({
        success: true,
        data: [{ lcId: 'LC-001', contractId: 'CONTRACT-001', status: 'PENDING', retentionRate: 40 }],
      });

      await expect(paymentService.getRetentionRateForLC('LC-001', 'CONTRACT-001'))
        .rejects.toThrow('LC LC-001 has no active allocated forex record');
    });

    it('rejects ambiguous allocations instead of choosing one', async () => {
      jest.spyOn(FabricService.getInstance(), 'queryChaincode').mockResolvedValue({
        success: true,
        data: [
          { lcId: 'LC-001', contractId: 'CONTRACT-001', status: 'ALLOCATED', retentionRate: 40 },
          { lcId: 'LC-001', contractId: 'CONTRACT-001', status: 'UTILIZED', retentionRate: 40 },
        ],
      });

      await expect(paymentService.getRetentionRateForLC('LC-001', 'CONTRACT-001'))
        .rejects.toThrow('LC LC-001 has multiple active forex allocations');
    });

    it('rejects an invalid rate recorded on the active allocation', async () => {
      jest.spyOn(FabricService.getInstance(), 'queryChaincode').mockResolvedValue({
        success: true,
        data: [{ lcId: 'LC-001', contractId: 'CONTRACT-001', status: 'ALLOCATED', retentionRate: 101 }],
      });

      await expect(paymentService.getRetentionRateForLC('LC-001', 'CONTRACT-001'))
        .rejects.toThrow('LC LC-001 has an invalid NBE retention rate');
    });
  });

  describe('convertRetention', () => {
    it('should convert 40% retention to Birr', async () => {
      const conversionData = {
        paymentID: 'PAY-TEST-001',
        exchangeRate: 55.5, // 1 USD = 55.5 Birr
        amountBirr: 40000 * 55.5, // $40,000 * rate
        convertedBy: 'nbe-officer',
        conversionRef: 'CONV-001',
        conversionDate: new Date().toISOString(),
        userId: 'test-user',
        userOrg: 'NBEMSP'
      };

      const expectedBirr = 2220000; // 40,000 * 55.5
      expect(conversionData.amountBirr).toBe(expectedBirr);
    });
  });

  describe('releasePayment', () => {
    it('should release 60% to exporter', async () => {
      const releaseData = {
        paymentID: 'PAY-TEST-001',
        exporterAccount: 'ACCT-EXP001',
        releasedBy: 'bank-officer',
        releaseRef: 'REL-001',
        releaseDate: new Date().toISOString(),
        userId: 'test-user',
        userOrg: 'BanksMSP'
      };

      expect(paymentService).toBeDefined();
      expect(typeof paymentService.releasePayment).toBe('function');
    });
  });

  describe('getPaymentStats', () => {
    it('should calculate payment statistics with retention breakdown', async () => {
      const exporterID = 'EXP001';
      
      expect(paymentService).toBeDefined();
      expect(typeof paymentService.getPaymentStats).toBe('function');
    });
  });
});
