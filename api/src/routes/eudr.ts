// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// EUDR (EU Deforestation Regulation) Compliance API Routes

import express from 'express';
import { FabricService } from '../services/fabricService';
import { logger } from '../utils/logger';
import { logAuditBestEffort } from '../utils/auditBestEffort';
import { validateRequest } from '../middleware/validation';
import { authMiddleware, requireRole } from '../middleware/auth';
import { body, param } from 'express-validator';
import { DatabaseService } from '../services/databaseService';

const router = express.Router();
const fabricService = FabricService.getInstance();
const postgresDb = DatabaseService.getInstance();
const ECTA_ROLES = ['ECTA', 'ECTA_ADMIN', 'ECTA_APPROVER', 'ECTA_OFFICER'];

function isEctaRole(role: unknown): boolean {
  return ECTA_ROLES.includes(String(role || '').toUpperCase()) || String(role || '').toUpperCase() === 'ADMIN';
}

/**
 * @swagger
 * /api/v1/eudr/due-diligence:
 *   post:
 *     summary: Submit EUDR due diligence statement
 *     tags: [EUDR]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - dueDiligenceID
 *               - shipmentID
 *               - exporterID
 */
router.post('/due-diligence',
  authMiddleware,
  requireRole('EXPORTER', ...ECTA_ROLES),
  [
    body('dueDiligenceID').notEmpty().withMessage('Due diligence ID is required'),
    body('shipmentID').notEmpty().withMessage('Shipment ID is required'),
    body('exporterID').notEmpty().withMessage('Exporter ID is required'),
    body('geoCoordinates').isArray().withMessage('Geo coordinates must be an array'),
    body('plotSize').isNumeric().withMessage('Plot size must be numeric'),
    body('farmName').notEmpty().withMessage('Farm name is required'),
    body('deforestationFree').isBoolean(),
    body('legalHarvest').isBoolean(),
  ],
  validateRequest,
  async (req, res) => {
    try {
      const {
        dueDiligenceID,
        shipmentID,
        exporterID,
        geoCoordinates,
        plotSize,
        farmName,
        farmLocation,
        deforestationFree,
        legalHarvest,
        harvestDate,
        landRights,
        documents,
      } = req.body;
      const user = (req as any).user;

      if (String(user?.role || '').toUpperCase() === 'EXPORTER') {
        const account = await postgresDb.get(
          `SELECT exporter_id, username
           FROM users
           WHERE id = $1 AND UPPER(role) = 'EXPORTER'`,
          [user?.userId]
        );
        const accountExporterId = String(account?.exporter_id || account?.username || '').trim();
        if (!accountExporterId || accountExporterId.toLowerCase() !== String(exporterID).trim().toLowerCase()) {
          return res.status(403).json({
            success: false,
            error: { code: 'EXPORTER_OWNERSHIP_REQUIRED', message: 'Exporters may submit due diligence only for their own exporter account' },
            timestamp: new Date().toISOString(),
          });
        }
      }

      logger.info(`[EUDR] Submitting due diligence: ${dueDiligenceID}`);

      // Validate geo-coordinates format (lat, lon pairs)
      if (!Array.isArray(geoCoordinates) || geoCoordinates.length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_GEO', message: 'At least one geo-coordinate pair required' },
          timestamp: new Date().toISOString(),
        });
      }

      if (documents !== undefined && !Array.isArray(documents)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DOCUMENTS', message: 'Documents must be an array of references or document objects' },
          timestamp: new Date().toISOString(),
        });
      }
      const documentReferences = (documents || []).map((document: any) => {
        if (typeof document === 'string') return document.trim();
        if (!document || typeof document !== 'object' || Array.isArray(document)) return '';

        const documentId = document.documentId || document.documentID || document.id;
        if (documentId) return String(documentId).trim();

        const type = document.documentType || document.type;
        const reference = document.reference || document.url || document.name;
        if (!reference) return '';
        return type ? String(type).trim() + ':' + String(reference).trim() : String(reference).trim();
      });
      if (documentReferences.some((reference: string) => !reference)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_DOCUMENTS',
            message: 'Each document must be a non-empty string or include a document ID or reference',
          },
          timestamp: new Date().toISOString(),
        });
      }

      const result = await fabricService.invokeChaincode('SubmitEUDRDueDiligence', [
        dueDiligenceID,
        shipmentID,
        exporterID,
        JSON.stringify(geoCoordinates),
        plotSize.toString(),
        farmName,
        farmLocation || '',
        deforestationFree.toString(),
        legalHarvest.toString(),
        harvestDate || new Date().toISOString().split('T')[0],
        landRights || 'DOCUMENTED',
        JSON.stringify(documentReferences),
      ]);

      if (result.success) {
        logger.info(`✅ EUDR due diligence submitted: ${dueDiligenceID}`);
        // Audit: this chain move never wrote an audit_trail row.
        // Best-effort — a failed audit write must not fail the move.
        await logAuditBestEffort(req, {
          entityType: 'EUDR',
          entityId: dueDiligenceID,
          action: 'SUBMIT_DUE_DILIGENCE',
          blockchainTxId: result.txId || undefined,
          metadata: { blockchainTxId: result.txId || null },
        }, `eudr ${dueDiligenceID} submit`);

        res.status(201).json({
          success: true,
          message: 'EUDR due diligence submitted successfully',
          data: result.data,
          txId: result.txId,
          timestamp: new Date().toISOString(),
        });
      } else {
        res.status(400).json({
          success: false,
          error: {
            code: 'SUBMISSION_FAILED',
            message: result.error || 'Failed to submit due diligence',
          },
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error: any) {
      logger.error('[EUDR] Error submitting due diligence:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: error.message },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/eudr/{dueDiligenceID}/verify:
 *   post:
 *     summary: Verify EUDR due diligence (ECTA)
 *     tags: [EUDR]
 */
router.post('/:dueDiligenceID/verify',
  authMiddleware,
  [
    param('dueDiligenceID').notEmpty(),
    body('verified').isBoolean().withMessage('Verification result must be boolean'),
  ],
  validateRequest,
  async (req, res) => {
    try {
      const { dueDiligenceID } = req.params;
      const { verified, verificationNotes } = req.body;

      const user = (req as any).user;
      if (!isEctaRole(user?.role)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Only ECTA can verify EUDR compliance' },
          timestamp: new Date().toISOString(),
        });
      }

      logger.info(`[EUDR] Verifying due diligence: ${dueDiligenceID}`);

      const result = await fabricService.invokeChaincode('VerifyEUDRCompliance', [
        dueDiligenceID,
        user.username || 'ECTA Officer',
        verified.toString(),
        verificationNotes || 'Verification completed',
      ]);

      if (result.success) {
        const recordResult = await fabricService.queryChaincode('ReadEUDRDueDiligence', [dueDiligenceID]);
        if (!recordResult.success || !recordResult.data) {
          logger.error(`[EUDR] Verification committed but linked record could not be read: ${dueDiligenceID}`);
          return res.status(503).json({
            success: false,
            error: {
              code: 'LEDGER_COMMITTED_READBACK_FAILED',
              message: 'EUDR verification was committed, but its linked shipment could not be synchronized',
            },
            timestamp: new Date().toISOString(),
          });
        }

        const shipmentID = recordResult.data.shipmentId || recordResult.data.shipmentID;
        if (shipmentID) {
          const existsResult = await fabricService.queryChaincode('ShipmentExists', [shipmentID]);
          if (!existsResult.success) {
            logger.error(`[EUDR] Verification committed but linked shipment existence could not be checked: ${shipmentID}`);
            return res.status(503).json({
              success: false,
              error: {
                code: 'LEDGER_COMMITTED_LINK_CHECK_FAILED',
                message: 'EUDR verification was committed, but its linked shipment could not be checked',
              },
              timestamp: new Date().toISOString(),
            });
          }

          if (existsResult.data === true) {
            const shipmentResult = await fabricService.queryChaincode('ReadShipment', [shipmentID]);
            if (!shipmentResult.success || !shipmentResult.data) {
              logger.error(`[EUDR] Verification committed but linked shipment could not be read: ${shipmentID}`);
              return res.status(503).json({
                success: false,
                error: {
                  code: 'LEDGER_COMMITTED_SHIPMENT_READBACK_FAILED',
                  message: 'EUDR verification was committed, but the linked shipment could not be read',
                },
                timestamp: new Date().toISOString(),
              });
            }

            try {
              await postgresDb.run(
                'UPDATE shipments SET eudr_compliant = $1, updated_at = NOW() WHERE shipment_id = $2',
                [Boolean(shipmentResult.data.eudrCompliant), shipmentID]
              );
            } catch (mirrorError: any) {
              logger.error(`[EUDR] Verification committed but shipment mirror sync failed for ${shipmentID}:`, mirrorError);
              return res.status(503).json({
                success: false,
                error: {
                  code: 'LEDGER_COMMITTED_MIRROR_SYNC_FAILED',
                  message: 'EUDR verification was committed, but the shipment database mirror could not be synchronized',
                },
                timestamp: new Date().toISOString(),
              });
            }

            const { CacheInvalidation } = await import('../services/blockchainCacheService');
            CacheInvalidation.shipment(shipmentID);
          }
        }

        logger.info(`✅ EUDR compliance verified: ${dueDiligenceID} - ${verified ? 'PASSED' : 'FAILED'}`);
        // Audit: this chain move never wrote an audit_trail row.
        // Best-effort — a failed audit write must not fail the move.
        await logAuditBestEffort(req, {
          entityType: 'EUDR',
          entityId: dueDiligenceID,
          action: 'VERIFY_COMPLIANCE',
          blockchainTxId: result.txId || undefined,
          metadata: { verified, blockchainTxId: result.txId || null },
        }, `eudr ${dueDiligenceID} verify`);

        res.json({
          success: true,
          message: `EUDR compliance ${verified ? 'verified' : 'rejected'}`,
          data: result.data,
          txId: result.txId,
          timestamp: new Date().toISOString(),
        });
      } else {
        res.status(400).json({
          success: false,
          error: { code: 'VERIFICATION_FAILED', message: result.error },
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error: any) {
      logger.error('[EUDR] Error verifying compliance:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: error.message },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/eudr:
 *   get:
 *     summary: Get all EUDR due diligence records
 *     tags: [EUDR]
 */
router.get('/',
  authMiddleware,
  async (req, res) => {
    try {
      logger.info('[EUDR] Fetching all due diligence records...');

      const result = await fabricService.queryChaincode('QueryAllEUDRRecords', []);
      if (!result.success) {
        logger.error('[EUDR] Ledger query failed:', result.error);
        return res.status(503).json({
          success: false,
          error: { code: 'LEDGER_QUERY_FAILED', message: 'EUDR records could not be retrieved from the ledger' },
          timestamp: new Date().toISOString(),
        });
      }

      res.json({
        success: true,
        data: result.data || [],
        count: Array.isArray(result.data) ? result.data.length : 0,
        timestamp: new Date().toISOString(),
      });
    } catch (error: any) {
      logger.error('[EUDR] Error fetching due diligence records:', error);
      res.status(503).json({
        success: false,
        error: { code: 'LEDGER_UNAVAILABLE', message: 'EUDR records could not be retrieved from the ledger' },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/eudr/statements:
 *   get:
 *     summary: Get all EUDR statements (alias for /)
 *     tags: [EUDR]
 */
router.get('/statements',
  authMiddleware,
  async (req, res) => {
    try {
      logger.info('[EUDR] Fetching EUDR statements...');

      const result = await fabricService.queryChaincode('QueryAllEUDRRecords', []);
      if (!result.success) {
        logger.error('[EUDR] Statement ledger query failed:', result.error);
        return res.status(503).json({
          success: false,
          error: { code: 'LEDGER_QUERY_FAILED', message: 'EUDR statements could not be retrieved from the ledger' },
          timestamp: new Date().toISOString(),
        });
      }

      res.json({
        success: true,
        data: result.data || [],
        count: Array.isArray(result.data) ? result.data.length : 0,
        timestamp: new Date().toISOString(),
      });
    } catch (error: any) {
      logger.error('[EUDR] Error fetching statements:', error);
      res.status(503).json({
        success: false,
        error: { code: 'LEDGER_UNAVAILABLE', message: 'EUDR statements could not be retrieved from the ledger' },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/eudr/geolocation:
 *   get:
 *     summary: Get all geolocation data from EUDR records
 *     tags: [EUDR]
 */
router.get('/geolocation',
  authMiddleware,
  async (req, res) => {
    try {
      logger.info('[EUDR] Fetching geolocation data...');

      const result = await fabricService.queryChaincode('QueryAllEUDRRecords', []);

      // Extract geolocation data from records
      let geoData: any[] = [];
      if (result.success && Array.isArray(result.data)) {
        geoData = result.data.map((record: any) => ({
          dueDiligenceId: record.dueDiligenceID || record.id,
          shipmentId: record.shipmentID,
          exporterId: record.exporterID,
          farmName: record.farmName,
          farmLocation: record.farmLocation,
          geoCoordinates: record.geoCoordinates || [],
          plotSize: record.plotSize,
          deforestationFree: record.deforestationFree,
          verified: record.verified || false,
          timestamp: record.timestamp
        }));
      }

      res.json({
        success: true,
        data: geoData,
        count: geoData.length,
        timestamp: new Date().toISOString(),
      });
    } catch (error: any) {
      logger.error('[EUDR] Error fetching geolocation data:', error);
      res.json({
        success: true,
        data: [],
        count: 0,
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/eudr/{dueDiligenceID}:
 *   get:
 *     summary: Get EUDR due diligence details
 *     tags: [EUDR]
 */
router.get('/:dueDiligenceID',
  authMiddleware,
  [param('dueDiligenceID').notEmpty()],
  validateRequest,
  async (req, res) => {
    try {
      const { dueDiligenceID } = req.params;

      const result = await fabricService.queryChaincode('ReadEUDRDueDiligence', [dueDiligenceID]);

      if (result.success) {
        res.json({
          success: true,
          data: result.data,
          timestamp: new Date().toISOString(),
        });
      } else {
        res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Due diligence record not found' },
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error: any) {
      logger.error('[EUDR] Error fetching due diligence:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: error.message },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/eudr/shipment/{shipmentID}:
 *   get:
 *     summary: Get EUDR compliance status for a shipment
 *     tags: [EUDR]
 */
router.get('/shipment/:shipmentID',
  authMiddleware,
  [param('shipmentID').notEmpty()],
  validateRequest,
  async (req, res) => {
    try {
      const { shipmentID } = req.params;

      const result = await fabricService.queryChaincode('QueryEUDRByShipment', [shipmentID]);

      // Always return success with empty array if no data
      res.json({
        success: true,
        data: result.success ? (result.data || []) : [],
        count: result.success ? (Array.isArray(result.data) ? result.data.length : 0) : 0,
        timestamp: new Date().toISOString(),
      });
    } catch (error: any) {
      logger.error('[EUDR] Error querying shipment compliance:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: error.message },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

export default router;
