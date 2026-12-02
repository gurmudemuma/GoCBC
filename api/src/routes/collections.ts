import express from 'express';
import { FabricService } from '../services/fabricService';
import { logger } from '../utils/logger';
import { authMiddleware } from '../middleware/auth';
import { requireRole } from '../middleware/rbac';

const router = express.Router();
const fabricService = FabricService.getInstance();

const submitBankTransaction = async (functionName: string, ...args: string[]) => {
  const result = await fabricService.invokeChaincode(functionName, args, 'BanksMSP');
  if (!result.success) {
    const error: any = new Error(result.error || `${functionName} failed`);
    error.statusCode = 400;
    throw error;
  }
  return result;
};

// Send documentary collection
router.post('/send', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const {
      collectionId,
      contractId,
      exporterId,
      permitId,
      drawerName,
      draweeName,
      draweeAddress,
      paymentTerm,
      acceptanceDays,
      amount,
      currency,
      collectingBank,
      collectingBankBIC,
      remittingBank,
      remittingBankBIC,
      instructions,
      chargesAccount,
      documents
    } = req.body;

    await submitBankTransaction(
      'SendDocumentaryCollection',
      collectionId,
      contractId,
      exporterId,
      permitId,
      drawerName,
      draweeName,
      draweeAddress,
      paymentTerm,
      acceptanceDays?.toString() || '0',
      amount.toString(),
      currency,
      collectingBank,
      collectingBankBIC,
      remittingBank,
      remittingBankBIC,
      instructions,
      chargesAccount,
      JSON.stringify(documents)
    );

    res.json({ success: true, message: 'Documentary collection sent successfully' });
  } catch (error: any) {
    logger.error('Send collection error:', error);
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});

// Present documentary collection
router.post('/present', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const { collectionId } = req.body;

    await submitBankTransaction('PresentDocumentaryCollection', collectionId);

    res.json({ success: true, message: 'Documentary collection presented successfully' });
  } catch (error: any) {
    logger.error('Present collection error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Accept documentary collection
router.post('/accept', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const { collectionId } = req.body;

    await submitBankTransaction('AcceptDocumentaryCollection', collectionId);

    res.json({ success: true, message: 'Documentary collection accepted successfully' });
  } catch (error: any) {
    logger.error('Accept collection error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Settle documentary collection
router.post('/settle', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const { collectionId, charges } = req.body;

    return res.status(410).json({
      success: false,
      error: {
        code: 'CAD_PAYMENT_REFERENCE_REQUIRED',
        message: 'This settlement endpoint is retired. Record the verified payment reference and full received amount through POST /api/v1/banking/cad/:collectionID/payment.',
      },
    });
  } catch (error: any) {
    logger.error('Settle collection error:', error);
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});

// Return documentary collection
router.post('/return', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const { collectionId, returnReason } = req.body;

    await submitBankTransaction(
      'ReturnDocumentaryCollection',
      collectionId,
      returnReason
    );

    res.json({ success: true, message: 'Documentary collection returned successfully' });
  } catch (error: any) {
    logger.error('Return collection error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Send reminder
router.post('/reminder', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const { collectionId } = req.body;

    await submitBankTransaction('SendCollectionReminder', collectionId);

    res.json({ success: true, message: 'Reminder sent successfully' });
  } catch (error: any) {
    logger.error('Send reminder error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get collection by ID
router.get('/:collectionId', authMiddleware, async (req, res) => {
  try {
    const { collectionId } = req.params;
    const result = await fabricService.evaluateTransaction('ReadDocumentaryCollection', collectionId);
    res.json(JSON.parse(result.toString()));
  } catch (error: any) {
    logger.error('Read collection error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Query collections by exporter
router.get('/exporter/:exporterId', authMiddleware, async (req, res) => {
  try {
    const { exporterId } = req.params;
    const result = await fabricService.evaluateTransaction('QueryCollectionsByExporter', exporterId);
    res.json(JSON.parse(result.toString()));
  } catch (error: any) {
    logger.error('Query collections error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Query outstanding collections
router.get('/outstanding/all', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const result = await fabricService.evaluateTransaction('QueryOutstandingCollections');
    res.json(JSON.parse(result.toString()));
  } catch (error: any) {
    logger.error('Query outstanding collections error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Query all collections
router.get('/', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN']), async (req, res) => {
  try {
    const result = await fabricService.evaluateTransaction('QueryAllCollections');
    res.json(JSON.parse(result.toString()));
  } catch (error: any) {
    logger.error('Query all collections error:', error);
    res.status(500).json({ error: error.message });
  }
});

export default router;
