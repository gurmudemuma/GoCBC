import express from 'express';
import { body, param } from 'express-validator';
import { validateRequest } from '../middleware/validation';
import { authMiddleware } from '../middleware/auth';
import { requireRole } from '../middleware/rbac';
import { FabricService } from '../services/fabricService';
import { logger } from '../utils/logger';
import { validateBIC, validateBankAccount } from '../utils/fieldValidation';

const router = express.Router();
const fabricService = FabricService.getInstance();

// Record advance payment
router.post('/record',
  authMiddleware,
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER']),
  [
    body('paymentId').notEmpty().trim().withMessage('Payment ID is required'),
    body('contractId').notEmpty().trim().withMessage('Contract ID is required'),
    body('exporterId').notEmpty().trim().withMessage('Exporter ID is required'),
    body('amount').isFloat({ min: 0.01 }).withMessage('Amount must be a positive number'),
    body('currency').isIn(['USD', 'EUR', 'ETB']).withMessage('Invalid currency'),
    body('creditAdviceNumber').notEmpty().trim().withMessage('Credit advice number is required'),
    body('receivingBank').notEmpty().trim().withMessage('Receiving bank is required'),
    body('receivingBankBIC')
      .custom((value) => validateBIC(value).valid)
      .withMessage('Invalid receiving bank BIC'),
    body('payingBank').notEmpty().trim().withMessage('Paying bank is required'),
    body('payingBankBIC')
      .custom((value) => validateBIC(value).valid)
      .withMessage('Invalid paying bank BIC'),
    body('swiftReference').notEmpty().trim().withMessage('SWIFT reference is required'),
    body('beneficiaryName').notEmpty().trim().withMessage('Beneficiary name is required'),
    body('beneficiaryAccount')
      .custom((value, { req }) => validateBankAccount(req.body.receivingBank, value).valid)
      .withMessage('Invalid beneficiary account')
  ],
  validateRequest,
  async (req, res) => {
  try {
    const {
      paymentId,
      contractId,
      exporterId,
      amount,
      currency,
      creditAdviceNumber,
      receivingBank,
      receivingBankBIC,
      payingBank,
      payingBankBIC,
      swiftReference,
      beneficiaryName,
      beneficiaryAccount
    } = req.body;

    await fabricService.submitTransaction(
      'RecordAdvancePayment',
      paymentId,
      contractId,
      exporterId,
      amount.toString(),
      currency,
      creditAdviceNumber,
      receivingBank,
      receivingBankBIC,
      payingBank,
      payingBankBIC,
      swiftReference,
      beneficiaryName,
      beneficiaryAccount
    );

    res.json({ success: true, message: 'Advance payment recorded successfully' });
  } catch (error: any) {
    logger.error('Record advance payment error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Issue permit for advance
router.post('/issue-permit',
  authMiddleware,
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER']),
  [
    body('paymentId').notEmpty().trim().withMessage('Payment ID is required'),
    body('permitId').notEmpty().trim().withMessage('Permit ID is required'),
    body('permitNumber').notEmpty().trim().withMessage('Permit number is required')
  ],
  validateRequest,
  async (req, res) => {
  try {
    const { paymentId, permitId, permitNumber } = req.body;

    await fabricService.submitTransaction(
      'IssuePermitForAdvance',
      paymentId,
      permitId,
      permitNumber
    );

    res.json({ success: true, message: 'Permit issued for advance payment successfully' });
  } catch (error: any) {
    logger.error('Issue permit for advance error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Link shipment to advance
router.post('/link-shipment',
  authMiddleware,
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER', 'SHIPPING', 'SHIPPING_ADMIN']),
  [
    body('paymentId').notEmpty().trim().withMessage('Payment ID is required'),
    body('shipmentId').notEmpty().trim().withMessage('Shipment ID is required')
  ],
  validateRequest,
  async (req, res) => {
  try {
    const { paymentId, shipmentId } = req.body;

    await fabricService.submitTransaction('LinkShipmentToAdvance', paymentId, shipmentId);

    res.json({ success: true, message: 'Shipment linked to advance payment successfully' });
  } catch (error: any) {
    logger.error('Link shipment error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Settle advance payment
router.post('/settle',
  authMiddleware,
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER']),
  [
    body('paymentId').notEmpty().trim().withMessage('Payment ID is required')
  ],
  validateRequest,
  async (req, res) => {
  try {
    const { paymentId } = req.body;

    await fabricService.submitTransaction('SettleAdvancePayment', paymentId);

    res.json({ success: true, message: 'Advance payment settled successfully' });
  } catch (error: any) {
    logger.error('Settle advance payment error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get advance payment by ID
router.get('/:paymentId',
  authMiddleware,
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER', 'EXPORTER', 'ECTA', 'ECTA_ADMIN']),
  [
    param('paymentId').notEmpty().trim().withMessage('Payment ID is required')
  ],
  validateRequest,
  async (req, res) => {
  try {
    const { paymentId } = req.params;
    const result = await fabricService.evaluateTransaction('ReadAdvancePayment', paymentId);
    res.json(JSON.parse(result.toString()));
  } catch (error: any) {
    logger.error('Read advance payment error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Query advance payments by exporter
router.get('/exporter/:exporterId',
  authMiddleware,
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER', 'EXPORTER', 'ECTA', 'ECTA_ADMIN']),
  [
    param('exporterId').notEmpty().trim().withMessage('Exporter ID is required')
  ],
  validateRequest,
  async (req, res) => {
  try {
    const { exporterId } = req.params;
    const result = await fabricService.evaluateTransaction('QueryAdvancePaymentsByExporter', exporterId);
    res.json(JSON.parse(result.toString()));
  } catch (error: any) {
    logger.error('Query advance payments error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Query all advance payments
router.get('/', authMiddleware, async (req, res) => {
  try {
    const result = await fabricService.evaluateTransaction('QueryAllAdvancePayments');
    res.json(JSON.parse(result.toString()));
  } catch (error: any) {
    logger.error('Query all advance payments error:', error);
    res.status(500).json({ error: error.message });
  }
});

export default router;
