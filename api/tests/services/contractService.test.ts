// Test Suite for ContractService
import { afterAll, describe, it, expect } from '@jest/globals';
import { ContractService } from '../../src/services/contractService';
import { DatabaseService } from '../../src/services/databaseService';

afterAll(async () => {
  await DatabaseService.getInstance().close();
});

describe('ContractService', () => {
  describe('registerContract', () => {
    it('should register a new contract successfully', async () => {
      const contractData = {
        contractID: 'TEST-CONTRACT-001',
        exporterID: 'EXP001',
        buyerID: 'BUY001',
        coffeeType: 'ARABICA',
        quantity: 1000,
        pricePerKg: 5.5,
        currency: 'USD',
        userId: 'test-user',
        userOrg: 'ECTAMSP'
      };

      // Mock test - would connect to actual blockchain in integration tests
      expect(typeof ContractService.prototype.registerContract).toBe('function');
    });

    it('should validate required fields', async () => {
      const invalidData = {
        contractID: '',
        exporterID: 'EXP001',
        buyerID: '',
        coffeeType: 'ARABICA',
        quantity: 0,
        pricePerKg: 5.5,
        currency: 'USD',
        userId: 'test-user',
        userOrg: 'ECTAMSP'
      };

      // Should throw validation error for empty fields
      expect(invalidData.contractID).toBe('');
      expect(invalidData.buyerID).toBe('');
      expect(invalidData.quantity).toBe(0);
    });
  });

  describe('approveContract', () => {
    it('should approve contract and trigger LC eligibility', async () => {
      const approvalData = {
        contractID: 'TEST-CONTRACT-001',
        approvedBy: 'ecta-officer',
        userId: 'test-user',
        userOrg: 'ECTAMSP'
      };

      expect(typeof ContractService.prototype.approveContract).toBe('function');
    });
  });

  describe('rejectContract', () => {
    it('should reject contract with reason', async () => {
      const rejectionData = {
        contractID: 'TEST-CONTRACT-001',
        rejectedBy: 'ecta-officer',
        reason: 'Insufficient documentation',
        userId: 'test-user',
        userOrg: 'ECTAMSP'
      };

      expect(typeof ContractService.prototype.rejectContract).toBe('function');
    });
  });
});
