// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// National Bank of Ethiopia (NBE) Routes - Forex Management

import { Router, Request, Response } from 'express';
import { body, param } from 'express-validator';
import { validateRequest } from '../middleware/validation';
import { authMiddleware, requireRole } from '../middleware/auth';
import { DatabaseService } from '../services/databaseService';
import { FabricService } from '../services/fabricService';
import { logger } from '../utils/logger';
import { logAuditBestEffort } from '../utils/auditBestEffort';
import { validateBankAccount } from '../utils/fieldValidation';
import notificationService from '../services/notificationService';
import { assertConsortiumChainSuccess, chainTxId } from '../utils/consortiumLedger';

const router = Router();
const postgresDb = DatabaseService.getInstance();
const fabricService = FabricService.getInstance();
const NBE_ROLE_FAMILY = ['NBE', 'NBE_ADMIN', 'NBE_APPROVER', 'NBE OFFICER'];

/** Repatriation IDs must pass the chaincode ValidateID rule (alphanumerics, '-' and '_' only, max 100 chars). */
function sanitizeChainId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  return (cleaned || 'REP').slice(0, 100);
}

/**
 * GET /api/v1/nbe/forex
 * Get all forex allocations
 */
router.get('/forex', authMiddleware, async (req: Request, res: Response) => {
  try {
    const { status } = req.query;
    
    let query = 'SELECT * FROM forex_allocations WHERE 1=1';
    const params: any[] = [];
    let paramIndex = 1;
    
    if (status) {
      query += ` AND status = $${paramIndex}`;
      params.push(status);
      paramIndex++;
    }
    
    query += ' ORDER BY created_at DESC';
    
    const allocations = await postgresDb.all(query, params);
    
    res.json({
      success: true,
      data: allocations,
      count: allocations.length,
      timestamp: new Date().toISOString()
    });
    
  } catch (error: any) {
    logger.error('[NBE] Error fetching forex allocations:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to fetch forex allocations'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * GET /api/v1/nbe/forex/repatriations
 * NBE's submitted forex-repatriation history, including local records
 * awaiting a successful ledger write. This is deliberately separate from
 * GET /repatriation, which remains the authoritative ledger compliance view.
 */
router.get('/forex/repatriations', authMiddleware, requireRole(...NBE_ROLE_FAMILY), async (_req: Request, res: Response) => {
  try {
    const records = await postgresDb.all(`
      SELECT
        r.id,
        r.repatriation_id AS "repatriationId",
        r.forex_allocation_id AS "forexAllocationId",
        f.contract_id AS "contractId",
        f.exporter_id AS "exporterId",
        f.lc_number AS "lcId",
        COALESCE(f.currency, 'USD') AS currency,
        r.repatriation_amount AS "repatriationAmount",
        r.repatriation_date::text AS "repatriationDate",
        r.bank_reference AS "bankReference",
        r.bank_certificate AS "bankCertificate",
        r.repatriation_method AS "repatriationMethod",
        r.status,
        r.blockchain_synced AS "blockchainSynced",
        (NOT r.blockchain_synced) AS "bankActionRequired",
        r.blockchain_tx_id AS "blockchainTxId",
        r.blockchain_warning AS "blockchainWarning",
        r.created_at AS "createdAt"
      FROM forex_repatriations r
      LEFT JOIN forex_allocations f
        ON f.allocation_id = r.forex_allocation_id
        OR f.forex_id = r.forex_allocation_id
        OR CAST(f.id AS TEXT) = r.forex_allocation_id
      ORDER BY r.created_at DESC, r.id DESC
    `);
    return res.json({ success: true, data: records, count: records.length, timestamp: new Date().toISOString() });
  } catch (error: any) {
    logger.error('[NBE] Error fetching forex repatriation history:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: error.message || 'Failed to fetch forex repatriation history' },
      timestamp: new Date().toISOString(),
    });
  }
});

/**
 * POST /api/v1/nbe/forex/:forexId/approve
 * Approve forex allocation
 */
router.post('/forex/:forexId/approve', authMiddleware, requireRole(...NBE_ROLE_FAMILY), async (req: Request, res: Response) => {
  try {
    const { forexId } = req.params;
    const { approvalNotes } = req.body;
    const user = (req as any).user;
    
    logger.info(`[NBE] Approving forex allocation: ${forexId}`);
    
    // Get database instance
    const { DatabaseService } = await import('../services/databaseService');
    const db = DatabaseService.getInstance();
    
    // Get user_id for approved_by (it's an INTEGER column)
    const userRecord = await db.get('SELECT id FROM users WHERE username = $1', [user?.username || 'nbe_admin']);
    const userId = userRecord?.id || null;

    // The allocation must exist. This handler previously UPDATE'd
    // unconditionally and returned 200 APPROVED for a forexId with no
    // matching row (0 rows updated, phantom success).
    // Callers pass whichever identifier they hold: the allocation_id,
    // the forex_id, or the numeric row id. allocation_id and forex_id
    // are both UNIQUE on forex_allocations, so matching all three
    // cannot match two different rows.
    const allocation = await db.get(
      `SELECT id, status FROM forex_allocations
       WHERE allocation_id = $1 OR forex_id = $1 OR CAST(id AS TEXT) = $1`,
      [forexId]
    );
    if (!allocation) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Forex allocation not found' },
        timestamp: new Date().toISOString()
      });
    }
    // The chaincode state machine (forex.go) has no APPROVED state: a
    // forex request is confirmed by NBE (REQUESTED → CONFIRMED via
    // ConfirmForex) and then allocated. The old handler wrote a Postgres-
    // only 'APPROVED' that the chaincode, the statusManager FOREX table
    // and the confirm route never produce, so the same allocation read
    // as APPROVED in Postgres and REQUESTED on the ledger. Reject if it
    // is already past the confirm step (CONFIRMED/ALLOCATED/UTILIZED/
    // REPATRIATED, plus APPROVED rows written by the old handler).
    if (['CONFIRMED', 'ALLOCATED', 'UTILIZED', 'REPATRIATED', 'APPROVED'].includes(String(allocation.status).toUpperCase())) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_STATUS',
          message: `Cannot approve forex allocation. Current status: ${allocation.status}.`
        },
        timestamp: new Date().toISOString()
      });
    }

    // Ledger-first chain confirmation: ConfirmForex (REQUESTED → CONFIRMED,
    // NBE only). A chain failure fails the approval — the Postgres record
    // must never claim a ledger state that does not exist (see the guard
    // below). ConfirmForex enforces the caller MSP (NBE only), so connect as
    // NBEMSP first: the gateway is otherwise still on the org of the
    // previous call (BanksMSP after a forex request) and the chaincode
    // rejects with "only NBE can confirm forex (caller: BanksMSP)".
    let blockchainSynced = false;
    let blockchainWarning: string | null = null;
    // E2E leg 1 (F11): keep the chaincode transaction id — the confirm
    // used to return no txId and write no signature/audit row, so the
    // signer was only provable by scanning blocks.
    let confirmTxId: string | undefined;
    try {
      await fabricService.connectAsOrg('NBEMSP');
      const chainResult = await fabricService.invokeChaincode('ConfirmForex', [
        forexId,
        user?.username || 'NBE Officer',
        new Date().toISOString()
      ], 'NBEMSP');
      if (chainResult.success) {
        blockchainSynced = true;
        confirmTxId = (chainResult as any)?.txId || undefined;
      } else {
        blockchainWarning = `Chaincode ConfirmForex did not confirm ${forexId}: ${chainResult.error || 'unknown error'}`;
        logger.warn(`[NBE] ${blockchainWarning}`);
      }
    } catch (chainError: any) {
      blockchainWarning = `Could not confirm ${forexId} on the ledger (no Fabric here?): ${chainError.message}`;
      logger.warn(`[NBE] ${blockchainWarning}`);
    }
    
    // Ledger-first: if the chaincode explicitly refused the confirmation
    // (e.g. the forex is REJECTED — ConfirmForex only accepts REQUESTED),
    // fail honestly and mirror nothing. The old best-effort behaviour
    // wrote PG CONFIRMED and returned success:true with status CONFIRMED
    // while the ledger stayed REJECTED (W2 run 3, step 3j) — a phantom
    // the NBE portal then shows as confirmed. A Fabric outage is the
    // only case where the old fallback could still apply, and it is not
    // distinguishable here from an explicit chaincode rejection, so a
    // failed confirmation always fails the request now.
    if (!blockchainSynced) {
      return res.status(503).json({
        success: false,
        error: {
          code: 'FOREX_CONFIRM_FAILED',
          message: `Forex ${forexId} could not be confirmed on the ledger: ${blockchainWarning || 'chaincode confirmation failed'}. No status change was recorded.`
        },
        data: { forexId, blockchainSynced: false, blockchainWarning },
        timestamp: new Date().toISOString()
      });
    }

    // Update forex allocation status to confirmed (the chaincode state)
    await db.run(`
      UPDATE forex_allocations
      SET status = 'CONFIRMED',
          approved_by = $1,
          approval_date = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE allocation_id = $2 OR forex_id = $2 OR CAST(id AS TEXT) = $2
    `, [userId, forexId]);

    // E2E leg 1 (F11): record the confirmation where it can be found
    // without a block scan — a blockchain_signatures row (the signer
    // and tx) and an audit_trail row (the state change). Best-effort:
    // the ledger confirmation already committed, so a failed audit
    // write must not turn a confirmed forex into a 500.
    try {
      const signatureId = `SIG-${Date.now()}-${require('crypto').randomBytes(8).toString('hex')}`;
      await db.run(
        `INSERT INTO blockchain_signatures (
          signature_id, blockchain_tx_id, entity_type, entity_id,
          chaincode_function, signer_org, signer_username,
          blockchain_timestamp, action_type, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), $8, NOW())
        ON CONFLICT (signature_id) DO NOTHING`,
        [
          signatureId,
          confirmTxId || null,
          // fix/forex-signature-trail: was 'FOREX', but the portal's
          // BlockchainSignatureVerification queries FOREX_ALLOCATION, so
          // every ConfirmForex row was invisible there. The audit_trail
          // row below keeps 'FOREX' (its own convention, read by
          // analyticsService) — only the signatures table is unified.
          'FOREX_ALLOCATION',
          forexId,
          'ConfirmForex',
          'NBEMSP',
          user?.username || 'NBE Officer',
          'CONFIRMED'
        ]
      );
    } catch (sigErr: any) {
      logger.warn(`[NBE] Failed to store forex-confirm signature for ${forexId}: ${sigErr?.message}`);
    }
    try {
      await db.run(
        `INSERT INTO audit_trail (
          entity_type, entity_id, action, performed_by, performed_by_org,
          old_value, new_value, reason, metadata, ip_address, blockchain_tx_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          'FOREX',
          forexId,
          'CONFIRM',
          user?.username || 'NBE Officer',
          'NBEMSP',
          JSON.stringify({ status: allocation.status }),
          JSON.stringify({ status: 'CONFIRMED' }),
          'Forex allocation confirmed by NBE',
          JSON.stringify({
            forexId,
            approvedBy: user?.username,
            transactionId: confirmTxId || null,
            action: 'Forex Confirmation',
            timestamp: new Date().toISOString()
          }),
          req.ip || 'unknown',
          confirmTxId || null
        ]
      );
    } catch (auditErr: any) {
      logger.warn(`[NBE] Failed to store forex-confirm audit row for ${forexId}: ${auditErr?.message}`);
    }

    logger.info(`[NBE] ✅ Forex allocation confirmed: ${forexId} (blockchainSynced: ${blockchainSynced})`);

    res.json({
      success: true,
      data: {
        forexId,
        status: 'CONFIRMED',
        approvedBy: user?.username || 'NBE Officer',
        approvalNotes,
        blockchainSynced,
        blockchainWarning,
        txId: confirmTxId || null
      },
      txId: confirmTxId || null,
      timestamp: new Date().toISOString()
    });
    
  } catch (error: any) {
    logger.error('[NBE] Error approving forex allocation:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to approve forex allocation'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * POST /api/v1/nbe/forex/:forexId/repatriation
 * Record an NBE repatriation request for a bank member to submit on-ledger.
 */
router.post('/forex/:forexId/repatriation', authMiddleware, requireRole(...NBE_ROLE_FAMILY), [
  // LEG3 M-5: this route had zero validation — an empty body reached the
  // chain sync and failed as a 500. Reject bad input up front.
  param('forexId').notEmpty().withMessage('Forex allocation ID is required'),
  body('repatriationAmount').isFloat({ gt: 0 }).withMessage('Repatriation amount must be greater than 0'),
  body('repatriationDate').optional().isISO8601().withMessage('Repatriation date must be a valid date'),
  // RecordRepatriation requires both SWIFT and bank-certificate evidence.
  // Reject incomplete evidence before creating a local history row.
  body('bankReference').isString().trim().notEmpty().withMessage('SWIFT bank reference is required'),
  body('bankCertificate').isString().trim().notEmpty().withMessage('Bank certificate reference is required'),
  body('repatriationMethod').optional().isString(),
], validateRequest, async (req: Request, res: Response) => {
  try {
    const { forexId } = req.params;
    const { repatriationAmount, repatriationDate, bankReference, bankCertificate, repatriationMethod } = req.body;
    
    logger.info(`[NBE] Recording forex repatriation for: ${forexId}`);
    
    // Get database instance
    const { DatabaseService } = await import('../services/databaseService');
    const db = DatabaseService.getInstance();

    // The allocation must exist: without this check the handler
    // returned 200 COMPLETED for a forexId with no matching row
    // (phantom success, same class as the approve handler above).
    // Fetch the full row: the chain sync below needs the linked
    // contract/exporter/shipment, amounts and retention columns.
    const allocation = await db.get(
      `SELECT * FROM forex_allocations
       WHERE allocation_id = $1 OR forex_id = $1 OR CAST(id AS TEXT) = $1`,
      [forexId]
    );
    if (!allocation) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Forex allocation not found' },
        timestamp: new Date().toISOString()
      });
    }
    
    // NBE records the regulatory request, not the bank's ledger action.
    // Keep this pending until a bank member submits and confirms the
    // corresponding chaincode transactions with their own Fabric identity.
    const bankActionWarning = 'Awaiting a bank member to submit and confirm this repatriation on the consortium ledger';
    const historyRow = await db.get(`
      INSERT INTO forex_repatriations (
        forex_allocation_id, repatriation_amount, repatriation_date,
        bank_reference, bank_certificate, repatriation_method, status,
        blockchain_synced, blockchain_warning, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', FALSE, $7, CURRENT_TIMESTAMP)
      RETURNING id
    `, [
      forexId,
      repatriationAmount,
      repatriationDate || new Date().toISOString().split('T')[0],
      bankReference || null,
      String(bankCertificate).trim(),
      repatriationMethod || 'Wire Transfer',
      bankActionWarning,
    ]);
    if (!historyRow?.id) {
      throw new Error('Could not persist the forex-repatriation submission history');
    }
    
    logger.info(`[NBE] ✅ Forex repatriation recorded: ${forexId}, Amount: ${repatriationAmount}`);

    await logAuditBestEffort(req, {
      entityType: 'REPATRIATION',
      entityId: forexId,
      action: 'REQUEST_FOREX_REPATRIATION',
      metadata: { forexId, historyId: historyRow.id, repatriationAmount, bankCertificate: bankCertificate || null, blockchainSynced: false },
    }, `forex ${forexId} repatriation`);


    // In-app notification (persisted feed + live WS broadcast).
    // Recording a forex repatriation previously emitted nothing, so
    // another NBE/bank user never heard about it live. The exporter
    // audience resolves from the allocation row.
    await notificationService.emitWorkflowEvent({
      type: 'repatriation_recorded',
      title: `Forex repatriation awaits bank submission for ${forexId}`,
      message: `NBE recorded a repatriation request for ${repatriationAmount}. A bank member must submit it to the consortium ledger${bankReference ? ` (ref ${bankReference})` : ''}.`,
      entityType: 'forex', entityId: forexId, severity: 'warning',
      roles: ['NBE', 'BANKS'], exporterId: (allocation as any)?.exporter_id || undefined,
      actionUrl: '/portals/exporter?tab=contracts',
      actionUrls: { BANKS: '/portals/banks?tab=contracts', NBE: '/portals/nbe?tab=contracts' },
    });

    res.status(202).json({
      success: true,
      data: {
        id: historyRow.id,
        forexId,
        repatriationAmount,
        repatriationDate,
        bankReference,
        repatriationMethod,
        status: 'PENDING',
        blockchainSynced: false,
        blockchainWarning: bankActionWarning,
        bankActionRequired: true,
      },
      timestamp: new Date().toISOString()
    });
    
  } catch (error: any) {
    logger.error('[NBE] Error recording forex repatriation:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to record forex repatriation'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * GET /api/v1/nbe/lc-monitoring
 * Monitor all LCs for NBE oversight
 */
router.get('/lc-monitoring', authMiddleware, async (req: Request, res: Response) => {
  try {
    logger.info('[NBE] Fetching LC monitoring data');
    
    const lcs = await postgresDb.all(`
      SELECT * FROM letters_of_credit
      ORDER BY created_at DESC
    `);
    
    res.json({
      success: true,
      data: lcs,
      count: lcs.length,
      timestamp: new Date().toISOString()
    });
    
  } catch (error: any) {
    logger.error('[NBE] Error fetching LC monitoring data:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to fetch LC monitoring data'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * POST /api/v1/nbe/retention-accounts
 * Create or update retention account for an exporter
 * Retention accounts hold the mandatory forex percentage that exporters must retain
 */
router.post('/retention-accounts', authMiddleware, requireRole(...NBE_ROLE_FAMILY), async (req: Request, res: Response) => {
  try {
    const {
      exporterId,
      accountNumber,
      accountType,
      currency,
      retentionPercentage,
      minimumBalance,
      holdsPolicy,
      notes
    } = req.body;
    
    // Validation
    if (!exporterId || !accountNumber || !currency) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'exporterId, accountNumber, and currency are required'
        },
        timestamp: new Date().toISOString()
      });
    }

    // Field validation 2026-11-16: a retention account is an Ethiopian
    // bank account — exactly 13 digits (CBE: starting with 1000).
    const accountCheck = validateBankAccount(undefined, accountNumber);
    if (!accountCheck.valid) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: accountCheck.error || 'Invalid bank account number'
        },
        timestamp: new Date().toISOString()
      });
    }
    
    const retentionPct = Number(retentionPercentage || 40);
    if (!Number.isFinite(retentionPct) || retentionPct < 0 || retentionPct > 100) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'retentionPercentage must be between 0 and 100'
        },
        timestamp: new Date().toISOString()
      });
    }
    
    logger.info(`[NBE] Creating/updating retention account for exporter: ${exporterId}`);
    
    const { DatabaseService } = await import('../services/databaseService');
    const db = DatabaseService.getInstance();
    const user = (req as any).user;
    const accountRef = sanitizeChainId(`${exporterId}-${accountNumber}`);
    const recordedBy = user?.username || 'nbe_admin';
    const recordedAt = new Date().toISOString();

    await fabricService.connectAsOrg('NBEMSP');
    const chainResult = await fabricService.invokeChaincode('RecordRetentionAccount', [
      accountRef,
      exporterId,
      accountNumber,
      accountType || 'FOREX_RETENTION',
      currency,
      String(retentionPct),
      String(minimumBalance || 0),
      holdsPolicy || 'STANDARD',
      'ACTIVE',
      recordedBy,
      recordedAt,
    ]);
    if (!assertConsortiumChainSuccess(res, chainResult, 'Retention account registration')) {
      return;
    }
    const blockchainTxId = chainTxId(chainResult);
    
    // Get user_id for created_by
    const userRecord = await db.get('SELECT id FROM users WHERE username = $1', [user?.username || 'nbe_admin']);
    const userId = userRecord?.id || null;
    
    // Check if account already exists
    const existingAccount = await db.get(
      'SELECT * FROM retention_accounts WHERE exporter_id = $1 AND account_number = $2',
      [exporterId, accountNumber]
    );
    
    let accountId: number;
    let operation: string;
    
    if (existingAccount) {
      // Update existing account
      await db.run(`
        UPDATE retention_accounts
        SET account_type = $1,
            currency = $2,
            retention_percentage = $3,
            minimum_balance = $4,
            holds_policy = $5,
            notes = $6,
            updated_by = $7,
            updated_at = CURRENT_TIMESTAMP
        WHERE exporter_id = $8 AND account_number = $9
      `, [
        accountType || existingAccount.account_type,
        currency,
        retentionPct,
        minimumBalance || existingAccount.minimum_balance,
        holdsPolicy || existingAccount.holds_policy,
        notes || existingAccount.notes,
        userId,
        exporterId,
        accountNumber
      ]);
      
      accountId = existingAccount.account_id;
      operation = 'updated';
      logger.info(`[NBE] ✅ Retention account updated: ${accountId}`);
    } else {
      // Create new account
      const result = await db.run(`
        INSERT INTO retention_accounts (
          exporter_id, account_number, account_type, currency,
          retention_percentage, current_balance, minimum_balance,
          holds_policy, status, notes, created_by, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CURRENT_TIMESTAMP)
        RETURNING account_id
      `, [
        exporterId,
        accountNumber,
        accountType || 'FOREX_RETENTION',
        currency,
        retentionPct,
        0, // Initial balance
        minimumBalance || 0,
        holdsPolicy || 'STANDARD',
        'ACTIVE',
        notes,
        userId
      ]);
      
      accountId = result?.lastID || result?.account_id;
      operation = 'created';
      logger.info(`[NBE] ✅ Retention account created: ${accountId}`);
    }
    
    // Audit: this chain move never wrote an audit_trail row.
    // Best-effort — a failed audit write must not fail the move.
    await logAuditBestEffort(req, {
      entityType: 'RETENTION_ACCOUNT',
      entityId: String(accountId),
      action: 'RECORD_RETENTION_ACCOUNT',
      blockchainTxId: blockchainTxId || undefined,
      metadata: { exporterId, accountNumber, operation, accountRef, blockchainSynced: true, blockchainTxId: blockchainTxId || null },
    }, `retention account ${accountId} record`);

    
    res.json({
      success: true,
      data: {
        accountId,
        exporterId,
        accountNumber,
        accountType: accountType || 'FOREX_RETENTION',
        currency,
        retentionPercentage: retentionPct,
        status: 'ACTIVE',
        operation,
        accountRef,
        blockchainSynced: true,
        blockchainTxId,
      },
      timestamp: new Date().toISOString()
    });
    
  } catch (error: any) {
    logger.error('[NBE] Error managing retention account:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to manage retention account'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * POST /api/v1/nbe/retention-accounts/:accountId/calculate-penalty
 * Calculate penalty for non-compliance with retention requirements
 */
router.post('/retention-accounts/:accountId/calculate-penalty', authMiddleware, requireRole(...NBE_ROLE_FAMILY), async (req: Request, res: Response) => {
  try {
    const { accountId } = req.params;
    const {
      violationType,
      requiredAmount,
      actualAmount,
      violationStartDate,
      violationEndDate,
      notes
    } = req.body;
    
    // Validation
    if (!violationType || requiredAmount === undefined || actualAmount === undefined) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'violationType, requiredAmount, and actualAmount are required'
        },
        timestamp: new Date().toISOString()
      });
    }
    
    logger.info(`[NBE] Calculating penalty for retention account: ${accountId}`);
    
    const { DatabaseService } = await import('../services/databaseService');
    const db = DatabaseService.getInstance();
    const user = (req as any).user;
    
    // Get user_id for calculated_by
    const userRecord = await db.get('SELECT id FROM users WHERE username = $1', [user?.username || 'nbe_admin']);
    const userId = userRecord?.id || null;
    
    // Verify retention account exists
    const account = await db.get(
      'SELECT * FROM retention_accounts WHERE account_id = $1',
      [accountId]
    );
    
    if (!account) {
      return res.status(404).json({
        success: false,
        error: {
          code: 'NOT_FOUND',
          message: 'Retention account not found'
        },
        timestamp: new Date().toISOString()
      });
    }
    
    // Calculate penalty based on violation type and NBE regulations
    const required = Number(requiredAmount);
    const actual = Number(actualAmount);
    const shortfall = Math.max(0, required - actual);
    
    // Penalty calculation logic (based on NBE regulations)
    let penaltyRate = 0;
    let penaltyDescription = '';
    
    switch (violationType) {
      case 'UNDER_RETENTION':
        // Penalty: 2% per month on the shortfall amount
        penaltyRate = 0.02; // 2% monthly
        penaltyDescription = 'Under-retention penalty: 2% per month on shortfall amount';
        break;
      case 'LATE_REPATRIATION':
        // Penalty: 1.5% per month on late amount
        penaltyRate = 0.015; // 1.5% monthly
        penaltyDescription = 'Late repatriation penalty: 1.5% per month';
        break;
      case 'UNAUTHORIZED_WITHDRAWAL':
        // Penalty: 5% of withdrawn amount
        penaltyRate = 0.05; // 5% one-time
        penaltyDescription = 'Unauthorized withdrawal penalty: 5% of amount';
        break;
      case 'POLICY_VIOLATION':
        // Penalty: 3% of violation amount
        penaltyRate = 0.03; // 3% one-time
        penaltyDescription = 'Policy violation penalty: 3% of amount';
        break;
      default:
        penaltyRate = 0.01; // 1% default
        penaltyDescription = 'General non-compliance penalty: 1%';
    }
    
    // Calculate number of months for time-based penalties
    let months = 1;
    if (violationStartDate && violationEndDate) {
      const start = new Date(violationStartDate);
      const end = new Date(violationEndDate);
      const daysDiff = (end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000);
      months = Math.max(1, Math.round(daysDiff / 30)); // Use Math.round instead of Math.ceil for more accurate month calculation
    }
    
    const baseAmount = violationType === 'UNDER_RETENTION' ? shortfall : required;
    const penaltyAmount = +(baseAmount * penaltyRate * months).toFixed(2);
    const totalOwed = +(shortfall + penaltyAmount).toFixed(2);
    const accountRef = sanitizeChainId(`${account.exporter_id}-${account.account_number}`);
    const penaltyRef = sanitizeChainId(`RPEN-${accountId}-${Date.now()}`);
    const calculatedAt = new Date().toISOString();

    await fabricService.connectAsOrg('NBEMSP');
    const chainResult = await fabricService.invokeChaincode('RecordRetentionPenalty', [
      penaltyRef,
      accountRef,
      account.exporter_id,
      violationType,
      String(penaltyAmount),
      account.currency,
      user?.username || 'NBE Officer',
      calculatedAt,
    ]);
    if (!assertConsortiumChainSuccess(res, chainResult, 'Retention penalty calculation')) {
      return;
    }
    const blockchainTxId = chainTxId(chainResult);
    
    // Record penalty in database (mirror of ledger anchor)
    const result = await db.run(`
      INSERT INTO retention_penalties (
        account_id, violation_type, required_amount, actual_amount,
        shortfall_amount, penalty_rate, penalty_amount, total_owed,
        violation_start_date, violation_end_date, violation_duration_months,
        penalty_description, notes, calculated_by, status, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, CURRENT_TIMESTAMP)
      RETURNING penalty_id
    `, [
      accountId,
      violationType,
      required,
      actual,
      shortfall,
      penaltyRate,
      penaltyAmount,
      totalOwed,
      violationStartDate || null,
      violationEndDate || null,
      months,
      penaltyDescription,
      notes,
      userId,
      'CALCULATED'
    ]);
    
    const penaltyId = result?.lastID || result?.penalty_id;
    
    logger.info(`[NBE] ✅ Penalty calculated: ${penaltyId}, Amount: ${penaltyAmount}`);
    
    // Audit: this chain move never wrote an audit_trail row.
    // Best-effort — a failed audit write must not fail the move.
    await logAuditBestEffort(req, {
      entityType: 'RETENTION_PENALTY',
      entityId: String(penaltyId),
      action: 'RECORD_RETENTION_PENALTY',
      blockchainTxId: blockchainTxId || undefined,
      metadata: { accountId, violationType, penaltyAmount, penaltyRef, blockchainSynced: true, blockchainTxId: blockchainTxId || null },
    }, `penalty ${penaltyId} record`);

    
    res.json({
      success: true,
      data: {
        penaltyId,
        penaltyRef,
        accountId,
        exporterId: account.exporter_id,
        violationType,
        requiredAmount: required,
        actualAmount: actual,
        shortfallAmount: shortfall,
        penaltyRate,
        penaltyAmount,
        totalOwed,
        violationDurationMonths: months,
        penaltyDescription,
        currency: account.currency,
        status: 'CALCULATED',
        blockchainSynced: true,
        blockchainTxId,
      },
      timestamp: new Date().toISOString()
    });
    
  } catch (error: any) {
    logger.error('[NBE] Error calculating penalty:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to calculate penalty'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * POST /api/v1/nbe/waiver-requests
 * Submit a waiver request for penalty or retention requirement
 */
router.post('/waiver-requests', authMiddleware, async (req: Request, res: Response) => {
  try {
    const {
      requestType,
      exporterId,
      accountId,
      penaltyId,
      waiverAmount,
      justification,
      supportingDocuments
    } = req.body;
    
    // Validation
    if (!requestType || !exporterId || !justification) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'requestType, exporterId, and justification are required'
        },
        timestamp: new Date().toISOString()
      });
    }
    
    if (!['PENALTY_WAIVER', 'RETENTION_REDUCTION', 'COMPLIANCE_EXTENSION'].includes(requestType)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'requestType must be PENALTY_WAIVER, RETENTION_REDUCTION, or COMPLIANCE_EXTENSION'
        },
        timestamp: new Date().toISOString()
      });
    }
    
    logger.info(`[NBE] Submitting waiver request for exporter: ${exporterId}`);
    
    const { DatabaseService } = await import('../services/databaseService');
    const db = DatabaseService.getInstance();
    const user = (req as any).user;
    
    // Get user_id for requested_by
    const userRecord = await db.get('SELECT id FROM users WHERE username = $1', [user?.username]);
    const userId = userRecord?.id || null;
    
    // Verify exporter exists
    const exporter = await db.get(
      'SELECT * FROM users WHERE id = $1 AND role = $2',
      [exporterId, 'EXPORTER']
    );
    
    if (!exporter) {
      return res.status(404).json({
        success: false,
        error: {
          code: 'NOT_FOUND',
          message: 'Exporter not found'
        },
        timestamp: new Date().toISOString()
      });
    }
    
    // If penalty waiver, verify penalty exists
    if (requestType === 'PENALTY_WAIVER' && penaltyId) {
      const penalty = await db.get(
        'SELECT * FROM retention_penalties WHERE penalty_id = $1',
        [penaltyId]
      );
      
      if (!penalty) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'NOT_FOUND',
            message: 'Penalty not found'
          },
          timestamp: new Date().toISOString()
        });
      }
    }
    
    const waiverRef = sanitizeChainId(`RWAIVER-${exporterId}-${Date.now()}`);
    let accountRef = '';
    if (accountId) {
      const acct = await db.get(
        'SELECT exporter_id, account_number FROM retention_accounts WHERE account_id = $1',
        [accountId]
      );
      if (acct?.exporter_id && acct?.account_number) {
        accountRef = sanitizeChainId(`${acct.exporter_id}-${acct.account_number}`);
      }
    }
    const penaltyRef = penaltyId ? sanitizeChainId(`RPEN-DB-${penaltyId}`) : '';
    const requestedAt = new Date().toISOString();

    const submitterOrg =
      user?.role === 'NBE' || user?.organization === 'NBE' ? 'NBEMSP' : 'ECTAMSP';
    await fabricService.connectAsOrg(submitterOrg);
    const chainResult = await fabricService.invokeChaincode('RecordRetentionWaiverRequest', [
      waiverRef,
      requestType,
      exporterId,
      accountRef,
      penaltyRef,
      justification.substring(0, 500),
      user?.username || 'Exporter',
      requestedAt,
    ]);
    if (!assertConsortiumChainSuccess(res, chainResult, 'Retention waiver request')) {
      return;
    }
    const blockchainTxId = chainTxId(chainResult);

    // Create waiver request (Postgres mirror)
    const result = await db.run(`
      INSERT INTO retention_waivers (
        request_type, exporter_id, account_id, penalty_id,
        waiver_amount, justification, supporting_documents,
        requested_by, request_status, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)
      RETURNING waiver_id
    `, [
      requestType,
      exporterId,
      accountId || null,
      penaltyId || null,
      waiverAmount || null,
      justification,
      supportingDocuments ? JSON.stringify(supportingDocuments) : null,
      userId,
      'PENDING'
    ]);
    
    const waiverId = result?.lastID || result?.waiver_id;
    
    logger.info(`[NBE] ✅ Waiver request submitted: ${waiverId}`);
    // Audit: this chain move never wrote an audit_trail row.
    // Best-effort — a failed audit write must not fail the move.
    await logAuditBestEffort(req, {
      entityType: 'WAIVER_REQUEST',
      entityId: String(waiverId),
      action: 'RECORD_WAIVER_REQUEST',
      blockchainTxId: blockchainTxId || undefined,
      metadata: { requestType, exporterId, waiverRef, blockchainSynced: true, blockchainTxId: blockchainTxId || null },
    }, `waiver ${waiverId} record`);

    
    res.json({
      success: true,
      data: {
        waiverId,
        waiverRef,
        requestType,
        exporterId,
        accountId,
        penaltyId,
        waiverAmount,
        requestStatus: 'PENDING',
        submittedBy: user?.username,
        submittedAt: requestedAt,
        blockchainSynced: true,
        blockchainTxId,
      },
      timestamp: new Date().toISOString()
    });
    
  } catch (error: any) {
    logger.error('[NBE] Error submitting waiver request:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to submit waiver request'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * GET /api/v1/nbe/compliance-tracking
 * Track overall compliance with retention requirements across all exporters
 */
router.get('/compliance-tracking', authMiddleware, requireRole(...NBE_ROLE_FAMILY), async (req: Request, res: Response) => {
  try {
    const { exporterId, status, startDate, endDate } = req.query;
    
    logger.info('[NBE] Fetching compliance tracking data');
    
    const { DatabaseService } = await import('../services/databaseService');
    const db = DatabaseService.getInstance();
    
    // Build compliance tracking query
    let query = `
      SELECT 
        ra.account_id,
        ra.exporter_id,
        u.username as exporter_name,
        u.full_name,
        ra.account_number,
        ra.currency,
        ra.retention_percentage,
        ra.current_balance,
        ra.minimum_balance,
        ra.status as account_status,
        COUNT(DISTINCT rp.penalty_id) as total_penalties,
        COALESCE(SUM(rp.penalty_amount), 0) as total_penalty_amount,
        COUNT(DISTINCT CASE WHEN rp.status = 'UNPAID' THEN rp.penalty_id END) as unpaid_penalties,
        COALESCE(SUM(CASE WHEN rp.status = 'UNPAID' THEN rp.penalty_amount ELSE 0 END), 0) as unpaid_penalty_amount,
        COUNT(DISTINCT rw.waiver_id) as total_waiver_requests,
        COUNT(DISTINCT CASE WHEN rw.request_status = 'PENDING' THEN rw.waiver_id END) as pending_waivers,
        CASE 
          WHEN ra.current_balance >= (ra.minimum_balance) THEN 'COMPLIANT'
          WHEN ra.current_balance >= (ra.minimum_balance * 0.8) THEN 'AT_RISK'
          ELSE 'NON_COMPLIANT'
        END as compliance_status,
        ra.created_at,
        ra.updated_at
      FROM retention_accounts ra
      LEFT JOIN users u ON ra.exporter_id = u.id
      LEFT JOIN retention_penalties rp ON ra.account_id = rp.account_id
      LEFT JOIN retention_waivers rw ON ra.account_id = rw.account_id
      WHERE 1=1
    `;
    
    const params: any[] = [];
    let paramIndex = 1;
    
    if (exporterId) {
      query += ` AND ra.exporter_id = $${paramIndex}`;
      params.push(exporterId);
      paramIndex++;
    }
    
    if (status) {
      query += ` AND ra.status = $${paramIndex}`;
      params.push(status);
      paramIndex++;
    }
    
    if (startDate) {
      query += ` AND ra.created_at >= $${paramIndex}`;
      params.push(startDate);
      paramIndex++;
    }
    
    if (endDate) {
      query += ` AND ra.created_at <= $${paramIndex}`;
      params.push(endDate);
      paramIndex++;
    }
    
    query += `
      GROUP BY ra.account_id, ra.exporter_id, u.username, u.full_name, 
               ra.account_number, ra.currency, ra.retention_percentage,
               ra.current_balance, ra.minimum_balance, ra.status,
               ra.created_at, ra.updated_at
      ORDER BY 
        CASE 
          WHEN ra.current_balance < ra.minimum_balance THEN 1
          WHEN ra.current_balance < (ra.minimum_balance * 0.8) THEN 2
          ELSE 3
        END,
        ra.updated_at DESC
    `;
    
    const complianceData = await db.all(query, params);
    
    // Calculate summary statistics
    const summary = {
      totalAccounts: complianceData.length,
      compliantAccounts: complianceData.filter((a: any) => a.compliance_status === 'COMPLIANT').length,
      atRiskAccounts: complianceData.filter((a: any) => a.compliance_status === 'AT_RISK').length,
      nonCompliantAccounts: complianceData.filter((a: any) => a.compliance_status === 'NON_COMPLIANT').length,
      totalPenalties: complianceData.reduce((sum: number, a: any) => sum + Number(a.total_penalties || 0), 0),
      totalPenaltyAmount: complianceData.reduce((sum: number, a: any) => sum + Number(a.total_penalty_amount || 0), 0),
      unpaidPenalties: complianceData.reduce((sum: number, a: any) => sum + Number(a.unpaid_penalties || 0), 0),
      unpaidPenaltyAmount: complianceData.reduce((sum: number, a: any) => sum + Number(a.unpaid_penalty_amount || 0), 0),
      pendingWaivers: complianceData.reduce((sum: number, a: any) => sum + Number(a.pending_waivers || 0), 0)
    };
    
    logger.info(`[NBE] ✅ Compliance tracking data fetched: ${complianceData.length} accounts`);
    
    res.json({
      success: true,
      data: {
        accounts: complianceData,
        summary
      },
      count: complianceData.length,
      timestamp: new Date().toISOString()
    });
    
  } catch (error: any) {
    logger.error('[NBE] Error fetching compliance tracking data:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to fetch compliance tracking data'
      },
      timestamp: new Date().toISOString()
    });
  }
});

export default router;
