import express from 'express';
import { FabricService } from '../services/fabricService';
import { logger } from '../utils/logger';
import { authMiddleware } from '../middleware/auth';
import { requireRole } from '../middleware/rbac';

const router = express.Router();
const fabricService = FabricService.getInstance();

const submitAsBank = async (functionName: string, args: string[]) => {
  const result = await fabricService.invokeChaincode(functionName, args, 'BanksMSP');
  if (!result.success) {
    const error: any = new Error(result.error || `${functionName} failed`);
    error.statusCode = 400;
    throw error;
  }
  return result;
};

// Issue consignment permit
router.post('/issue-permit', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const {
      consignmentId,
      permitId,
      permitNumber,
      exporterId,
      commodityType,
      description,
      destination,
      buyerName,
      buyerAddress,
      permitAmount,
      currency,
      bankBranch
    } = req.body;

    await submitAsBank(
      'IssueConsignmentPermit',
      [consignmentId, permitId, permitNumber, exporterId, commodityType, description,
        destination, buyerName, buyerAddress, permitAmount.toString(), currency, bankBranch]
    );

    res.json({ success: true, message: 'Consignment permit issued successfully' });
  } catch (error: any) {
    logger.error('Issue consignment permit error:', error);
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});

// Record consignment shipment
router.post('/record-shipment', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const { consignmentId, shippedValue } = req.body;

    await submitAsBank(
      'RecordConsignmentShipment',
      [consignmentId, shippedValue.toString()]
    );

    res.json({ success: true, message: 'Consignment shipment recorded successfully' });
  } catch (error: any) {
    logger.error('Record consignment shipment error:', error);
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});

// Record partial payment
router.post('/partial-payment', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const { consignmentId, amount, swiftReference, receivedBy } = req.body;

    await submitAsBank(
      'RecordPartialPayment',
      [consignmentId, amount.toString(), swiftReference, receivedBy]
    );

    res.json({ success: true, message: 'Partial payment recorded successfully' });
  } catch (error: any) {
    logger.error('Record partial payment error:', error);
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});

// Get consignment by ID
router.get('/:consignmentId', authMiddleware, async (req, res) => {
  try {
    const { consignmentId } = req.params;
    const result = await fabricService.evaluateTransaction('ReadConsignmentPayment', consignmentId);
    res.json(JSON.parse(result.toString()));
  } catch (error: any) {
    logger.error('Read consignment error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Query consignments by exporter
router.get('/exporter/:exporterId', authMiddleware, async (req, res) => {
  try {
    const { exporterId } = req.params;
    const result = await fabricService.evaluateTransaction('QueryConsignmentsByExporter', exporterId);
    res.json(JSON.parse(result.toString()));
  } catch (error: any) {
    logger.error('Query consignments error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Query outstanding consignments
router.get('/outstanding/all', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const result = await fabricService.evaluateTransaction('QueryOutstandingConsignments');
    res.json(JSON.parse(result.toString()));
  } catch (error: any) {
    logger.error('Query outstanding consignments error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Query all consignments
router.get('/', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const result = await fabricService.evaluateTransaction('QueryAllConsignments');
    res.json(JSON.parse(result.toString()));
  } catch (error: any) {
    logger.error('Query all consignments error:', error);
    res.status(500).json({ error: error.message });
  }
});

export default router;
