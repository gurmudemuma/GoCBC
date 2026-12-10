/**
 * Post-Delivery Workflow Routes
 * Professional API endpoints for managing post-delivery processes
 */

import express, { Request, Response } from 'express';
import { body, param, validationResult } from 'express-validator';
import PostDeliveryWorkflowService from '../services/postDeliveryWorkflowService';
import { authMiddleware, requireRole } from '../middleware/auth';
import { logger } from '../utils/logger';

const router = express.Router();
const workflowService = new PostDeliveryWorkflowService();

// Validation middleware
const validateRequest = (req: Request, res: Response, next: Function) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid input data',
        details: errors.array()
      },
      timestamp: new Date().toISOString()
    });
  }
  next();
};

// Map a service failure to its HTTP status: 'Post-delivery record not
// found' (no tracking row for this shipment) is a 404; any other failure
// (e.g. close refused for incomplete steps) stays a 400.
function failureResponse(result: { error?: string; status?: number; code?: string }, fallbackCode: string): { status: number; code: string } {
  if (result.error === 'Post-delivery record not found') return { status: 404, code: 'NOT_FOUND' };
  return { status: result.status ?? 400, code: result.code ?? fallbackCode };
}

/**
 * @swagger
 * /api/v1/post-delivery/{shipmentId}/status:
 *   get:
 *     summary: Get post-delivery workflow status
 *     tags: [Post-Delivery]
 *     parameters:
 *       - in: path
 *         name: shipmentId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Post-delivery status retrieved
 *       404:
 *         description: No post-delivery record found
 */
router.get('/:shipmentId/status',
  authMiddleware,
  requireRole(
    'EXPORTER',
    'BANKS', 'BANK', 'BANK_ADMIN', 'BANK_MAKER', 'BANK_CHECKER', 'BANK_APPROVER', 'BANK OFFICER',
    'NBE', 'NBE_ADMIN', 'NBE_OFFICER', 'NBE_APPROVER',
    'ECTA', 'ECTA_ADMIN', 'ECTA_OFFICER', 'ECTA_APPROVER', 'ECTA_SUPERVISOR', 'ECTA_INSPECTOR',
    'ADMIN'
  ),
  [param('shipmentId').notEmpty().withMessage('Shipment ID is required')],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { shipmentId } = req.params;

      const status = await workflowService.getPostDeliveryStatus(shipmentId);

      if (!status) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'NOT_FOUND',
            message: 'Post-delivery record not found for this shipment'
          },
          timestamp: new Date().toISOString()
        });
      }
      const user = (req as any).user || {};
      const role = String(user.role || '').toUpperCase();
      if (role === 'EXPORTER') {
        const requesterExporterId = String(user.exporterId || user.username || '').trim().toLowerCase();
        const statusExporterId = String((status as any).exporterId || '').trim().toLowerCase();
        if (!requesterExporterId || !statusExporterId || requesterExporterId !== statusExporterId) {
          return res.status(403).json({
            success: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Exporters can only view post-delivery workflow for their own shipments',
            },
            timestamp: new Date().toISOString(),
          });
        }
      }

      res.json({
        success: true,
        data: status,
        timestamp: new Date().toISOString()
      });
    } catch (error: any) {
      logger.error('Error getting post-delivery status:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Failed to retrieve post-delivery status'
        },
        timestamp: new Date().toISOString()
      });
    }
  }
);

/**
 * Retired shipment-level payment/forex/LC mutations. The canonical payment
 * ledger routes own those transitions; these aliases remain only to return
 * an explicit migration response to stale clients and bookmarks.
 */
router.post('/:shipmentId/payment', authMiddleware, requireRole('BANKS', 'BANK_ADMIN'), (_req: Request, res: Response) =>
  res.status(410).json({
    success: false,
    error: {
      code: 'LEGACY_WORKFLOW_PATH_RETIRED',
      message: 'Shipment-level payment recording is retired. Settle the canonical PAY-<shipmentId> payment through Bank Payment Operations at POST /api/v1/payments/:paymentID/settle after its linked MT103 is SETTLED.',
    },
    timestamp: new Date().toISOString(),
  })
);

router.post('/:shipmentId/forex', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'NBE', 'NBE_ADMIN'), (_req: Request, res: Response) =>
  res.status(410).json({
    success: false,
    error: {
      code: 'LEGACY_WORKFLOW_PATH_RETIRED',
      message: 'Shipment-level forex recording is retired. NBE must use the canonical payment workflow in order: PUT /api/v1/payments/:paymentID/confirm, POST /api/v1/payments/:paymentID/release, POST /api/v1/payments/:paymentID/convert-retention, then POST /api/v1/payments/:paymentID/forex-repatriation.',
    },
    timestamp: new Date().toISOString(),
  })
);

router.post('/:shipmentId/lc-settlement', authMiddleware, requireRole('BANKS', 'BANK_ADMIN'), (_req: Request, res: Response) =>
  res.status(410).json({
    success: false,
    error: {
      code: 'LEGACY_WORKFLOW_PATH_RETIRED',
      message: 'There is no separate shipment-level LC settlement action. Settle the canonical PAY-<shipmentId> payment at POST /api/v1/payments/:paymentID/settle; that ledger transaction settles its linked LC atomically after the linked MT103 is SETTLED.',
    },
    timestamp: new Date().toISOString(),
  })
);
router.post('/:shipmentId/ecta-audit',
  authMiddleware,
  requireRole('ECTA', 'ECTA_ADMIN', 'ECTA_APPROVER', 'ECTA_OFFICER'),
  [
    param('shipmentId').notEmpty().withMessage('Shipment ID is required'),
    body('auditResult').isIn(['PASSED', 'FAILED']).withMessage('Audit result must be PASSED or FAILED'),
    body('auditNotes').optional().isString()
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { shipmentId } = req.params;
      const { auditResult, auditNotes } = req.body;
      const userId = (req as any).user.userId;

      const result = await workflowService.recordECTAAudit(
        shipmentId,
        auditResult,
        auditNotes || '',
        userId
      );

      if (result.success) {
        res.json({
          success: true,
          message: 'ECTA audit recorded successfully',
          timestamp: new Date().toISOString()
        });
      } else {
        const failure = failureResponse(result, 'AUDIT_RECORD_FAILED');
        res.status(failure.status).json({
          success: false,
          error: {
            code: failure.code,
            message: result.error || 'Failed to record ECTA audit'
          },
          timestamp: new Date().toISOString()
        });
      }
    } catch (error: any) {
      logger.error('Error recording ECTA audit:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Failed to record ECTA audit'
        },
        timestamp: new Date().toISOString()
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/post-delivery/{shipmentId}/close-contract:
 *   post:
 *     summary: Close export contract
 *     tags: [Post-Delivery]
 */
router.post('/:shipmentId/close-contract',
  authMiddleware,
  requireRole('ECTA', 'ECTA_ADMIN', 'ECTA_APPROVER', 'ECTA_OFFICER'),
  [param('shipmentId').notEmpty().withMessage('Shipment ID is required')],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { shipmentId } = req.params;
      const userId = (req as any).user.userId;

      const result = await workflowService.closeContract(shipmentId, userId);

      if (result.success) {
        res.json({
          success: true,
          message: 'Contract closed successfully',
          data: {
            shipmentId,
            blockchainSynced: result.blockchainSynced ?? false,
            blockchainWarning: result.blockchainWarning ?? null,
            alreadyClosed: result.alreadyClosed ?? false,
            // 'pg-mirror' (ledger was already COMPLETED, PG lagged) or
            // 'chain-close' (ledger still APPROVED, close re-run) when
            // a re-close healed a legacy divergence; null otherwise.
            healed: result.healed ?? null,
          },
          timestamp: new Date().toISOString()
        });
      } else {
        const failure = failureResponse(result, 'CONTRACT_CLOSURE_FAILED');
        res.status(failure.status).json({
          success: false,
          error: {
            code: failure.code,
            message: result.error || 'Failed to close contract'
          },
          timestamp: new Date().toISOString()
        });
      }
    } catch (error: any) {
      logger.error('Error closing contract:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Failed to close contract'
        },
        timestamp: new Date().toISOString()
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/post-delivery/dashboard:
 *   get:
 *     summary: Retired post-delivery dashboard (410)
 *     tags: [Post-Delivery]
 */
router.get('/dashboard', authMiddleware, (_req: Request, res: Response) =>
  res.status(410).json({
    success: false,
    error: {
      code: 'LEGACY_WORKFLOW_PATH_RETIRED',
      message: 'The former post-delivery aggregate dashboard is retired. Read each shipment from GET /api/v1/post-delivery/:shipmentId/status and use the Bank, NBE, and ECTA portal queues for their current actions.',
    },
    timestamp: new Date().toISOString(),
  })
);
export default router;
