// NBE Retention Policy API Routes
import express from 'express';
import { FabricService } from '../services/fabricService';
import { DatabaseService } from '../services/databaseService';
import { logger } from '../utils/logger';
import { logAuditBestEffort } from '../utils/auditBestEffort';
import { authMiddleware } from '../middleware/auth';
import { requireRole } from '../middleware/rbac';
import { body, param } from 'express-validator';
import { validateRequest } from '../middleware/validation';
import { validateBankAccount } from '../utils/fieldValidation';
import { successResponse, createdResponse } from '../utils/responseBuilder';
import { NotFoundError, AppError, ErrorCodes } from '../utils/errorHandler';

/** Field validation 2026-11-16: FCY account must be a 13-digit Ethiopian account. */
const bankAccountValidator = (value: unknown) => {
  const result = validateBankAccount(undefined, value);
  if (!result.valid) throw new Error(result.error || 'Invalid bank account number');
  return true;
};

const router = express.Router();
const fabricService = FabricService.getInstance();

// POST /api/v1/retention/policy - Set NBE retention policy (NBE only)
router.post('/policy',
  authMiddleware,
  requireRole(['NBE', 'NBE_ADMIN', 'NBE OFFICER']),
  [
    body('commodityType').notEmpty().isString(),
    body('retentionRate').isFloat({ min: 0, max: 100 }),
    body('setBy').notEmpty().isString(),
    body('justification').notEmpty().isString(),
  ],
  validateRequest,
  async (req, res, next) => {
    try {
      const { commodityType, retentionRate, setBy, justification } = req.body;
      
      // Generate policy ID
      const policyId = `POLICY-${commodityType}-${Date.now()}`;
      
      logger.info(`[NBE] Setting retention policy: ${commodityType} = ${retentionRate}% by ${setBy}`);
      
      // Connect as NBE
      await fabricService.connectAsOrg('NBEMSP');
      
      // Call SetRetentionPolicy chaincode
      const result = await fabricService.invokeChaincode('SetRetentionPolicy', [
        policyId,
        commodityType.toUpperCase(),
        retentionRate.toString(),
        setBy,
        justification,
      ]);
      
      if (!result.success) {
        throw new AppError(
          result.error || 'Failed to set retention policy on blockchain',
          400,
          'POLICY_SET_FAILED'
        );
      }
      
      logger.info(`✅ [NBE] Retention policy set: ${commodityType} = ${retentionRate}%`);
      
      // Audit: best-effort
      await logAuditBestEffort(req, {
        entityType: 'RETENTION_POLICY',
        entityId: commodityType,
        action: 'SET_RETENTION_POLICY',
        blockchainTxId: result.txId || undefined,
        metadata: { retentionRate, blockchainTxId: result.txId || null },
      }, `retention policy ${commodityType}`);

      const responseData = {
        policyId,
        commodityType: commodityType.toUpperCase(),
        retentionRate,
        surrenderRate: 100 - retentionRate,
        setBy,
        effectiveDate: new Date().toISOString(),
      };

      return createdResponse(res, { 
        message: 'Retention policy set successfully',
        ...responseData,
        txId: result.txId 
      });
    } catch (error: any) {
      logger.error('[NBE] Error setting retention policy:', error);
      next(error);
    }
  }
);

// GET /api/v1/retention/policy/:commodityType - Get active retention policy
router.get('/policy/:commodityType',
  authMiddleware,
  async (req, res, next) => {
    try {
      const commodityType = req.params.commodityType.toUpperCase();
      
      logger.info(`[NBE] Querying retention policy for ${commodityType}`);
      
      // Try blockchain first
      const result = await fabricService.queryChaincode('GetCurrentRetentionPolicy', [commodityType]);
      
      if (result.success && result.data) {
        // Parse blockchain response
        const policyData = typeof result.data === 'string' ? JSON.parse(result.data) : result.data;
        
        // Normalize field names (blockchain might use different casing)
        const normalizedData = {
          policyId: policyData.PolicyID || policyData.policyId || policyData.policyID,
          commodityType: policyData.CommodityType || policyData.commodityType || commodityType,
          retentionPercentage: parseFloat(policyData.RetentionRate || policyData.retentionRate || policyData.retentionPercentage || 0),
          surrenderRate: 100 - parseFloat(policyData.RetentionRate || policyData.retentionRate || policyData.retentionPercentage || 0),
          setBy: policyData.SetBy || policyData.setBy || 'NBE',
          effectiveDate: policyData.EffectiveDate || policyData.effectiveDate || policyData.setDate,
          justification: policyData.Justification || policyData.justification || 'NBE Policy'
        };
        
        logger.info(`[NBE] ✅ Found retention policy: ${commodityType} = ${normalizedData.retentionPercentage}%`);
        
        return successResponse(res, normalizedData, 200, { source: 'blockchain' });
      }
      
      // Fallback: Return default 40% for COFFEE (NBE standard policy)
      logger.warn(`[NBE] Blockchain query failed, using default policy for ${commodityType}`);
      
      if (commodityType === 'COFFEE') {
        const defaultPolicy = {
          policyId: 'DEFAULT-COFFEE-POLICY',
          commodityType: 'COFFEE',
          retentionPercentage: 40,
          surrenderRate: 60,
          setBy: 'NBE',
          effectiveDate: new Date().toISOString(),
          justification: 'NBE Coffee Export Retention Policy - 40% mandatory retention',
        };
        return successResponse(res, defaultPolicy, 200, { 
          source: 'default',
          message: 'Using default NBE policy (blockchain query unavailable)'
        });
      }
      
      // No policy found
      throw new NotFoundError(`No active retention policy found for ${commodityType}`);
      
    } catch (error: any) {
      logger.error('[NBE] Error getting retention policy:', error);
      
      // Fallback on error for COFFEE
      if (req.params.commodityType.toUpperCase() === 'COFFEE') {
        const defaultPolicy = {
          policyId: 'DEFAULT-COFFEE-POLICY',
          commodityType: 'COFFEE',
          retentionPercentage: 40,
          surrenderRate: 60,
          setBy: 'NBE',
          effectiveDate: new Date().toISOString(),
          justification: 'NBE Coffee Export Retention Policy - 40% mandatory retention',
        };
        return successResponse(res, defaultPolicy, 200, { 
          source: 'default',
          message: 'Using default NBE policy (error in blockchain query)'
        });
      }
      
      next(error);
    }
  }
);

// Calculate and enforce retention
router.post('/:forexId/retention',
  authMiddleware,
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK OFFICER', 'FOREX OFFICER', 'NBE', 'NBE_ADMIN', 'NBE OFFICER']),
  [
    param('forexId').notEmpty(),
    body('fcyAccountNumber').notEmpty().withMessage('FCY account number is required').bail()
      .custom(bankAccountValidator),
    body('retentionPercentage').isFloat({ min: 0, max: 100 }),
  ],
  validateRequest,
  async (req, res, next) => {
    try {
      const { forexId } = req.params;
      const { fcyAccountNumber, retentionPercentage } = req.body;

      // Get forex allocation
      const forexResult = await fabricService.queryChaincode('ReadForex', [forexId]);
      if (!forexResult.success || !forexResult.data) {
        throw new NotFoundError('Forex allocation');
      }

      const forex = forexResult.data;
      const role = String((req as any).user?.role || '').toUpperCase();
      await fabricService.connectAsOrg(role.startsWith('NBE') ? 'NBEMSP' : 'BanksMSP');
      
      const result = await fabricService.invokeChaincode('RecordForexRetention', [
        forexId,
        String(retentionPercentage),
        String(fcyAccountNumber).trim(),
      ]);
      
      if (!result.success) {
        throw new AppError(
          result.error || 'Failed to record retention on the ledger',
          400,
          'RETENTION_RECORD_FAILED'
        );
      }

      const ledgerResult = await fabricService.queryChaincode('ReadForex', [forexId]);
      if (!ledgerResult.success || !ledgerResult.data) {
        throw new AppError(
          'Retention was committed but its ledger state could not be re-read',
          502,
          ErrorCodes.LEDGER_READ_FAILED
        );
      }
      
      const updatedForex = ledgerResult.data;
      const retentionAmount = Number(updatedForex.RetentionAmountUsd ?? updatedForex.retentionAmountUsd ?? 0);
      const complianceStatus = String(updatedForex.RetentionStatus || updatedForex.retentionStatus || 'PENDING');

      // Update forex with retention info in PostgreSQL
      const db = DatabaseService.getInstance();
      await db.run(
        `UPDATE forex_allocations 
         SET retention_percentage = $1, retention_amount_usd = $2, fcy_account_number = $3, 
             retention_status = $4, retention_date = $5
         WHERE allocation_id = $6`,
        [retentionPercentage, retentionAmount, fcyAccountNumber, complianceStatus, updatedForex.RetentionDate || updatedForex.retentionDate || new Date().toISOString(), forexId]
      );

      logger.info(`Retention enforced: ${forexId}, ${retentionPercentage}%, ${retentionAmount} USD`);
      
      // Audit: best-effort
      await logAuditBestEffort(req, {
        entityType: 'FOREX',
        entityId: forexId,
        action: 'RECORD_FOREX_RETENTION',
        blockchainTxId: result.txId || undefined,
        metadata: { retentionPercentage, retentionAmount, fcyAccountNumber, complianceStatus, blockchainTxId: result.txId || null },
      }, `forex ${forexId} retention`);

      return successResponse(res, {
        forexId,
        retentionPercentage,
        retentionAmount,
        fcyAccountNumber,
        status: complianceStatus,
        txId: result.txId,
      });
    } catch (error: any) {
      logger.error('Error enforcing retention:', error);
      next(error);
    }
  }
);

// Get retention compliance status
router.get('/:forexId/retention',
  authMiddleware,
  async (req, res, next) => {
    try {
      const { forexId } = req.params;

      const result = await fabricService.queryChaincode('ReadForex', [forexId]);
      if (!result.success || !result.data) {
        throw new NotFoundError('Forex allocation');
      }

      const forex = result.data;
      const retentionInfo = {
        forexId,
        allocatedAmount: forex.allocatedAmount,
        retentionPercentage: forex.retentionPercentage || 0,
        retentionAmount: forex.retentionAmountUSD || 0,
        fcyAccountNumber: forex.fcyAccountNumber,
        status: forex.retentionStatus || 'PENDING',
        compliantWithNBE: forex.retentionStatus === 'COMPLIED',
      };

      return successResponse(res, retentionInfo);
    } catch (error: any) {
      logger.error('Error getting retention status:', error);
      next(error);
    }
  }
);

export default router;
