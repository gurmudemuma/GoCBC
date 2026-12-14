// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// SWIFT Message Management API Routes
import express from 'express';
import { FabricService } from '../services/fabricService';
import { logger } from '../utils/logger';
import { logAuditBestEffort } from '../utils/auditBestEffort';
import notificationService from '../services/notificationService';
import { validateRequest } from '../middleware/validation';
import { authMiddleware, requireRole } from '../middleware/auth';
import { body, param } from 'express-validator';
import { BIC_RE } from '../utils/fieldValidation';
import { requireServiceCharge } from '../services/serviceChargeService';
import {
    acknowledgeAllianceCloudDistribution,
    fetchTransmissionReport,
    getAllianceCloudFinDistribution,
    getSwiftTransportConfiguration,
    getTransmissionRecord,
    getTransmissionRecords,
    listAllianceCloudFinInbox,
    SwiftAllianceCloudError,
    transmitMt103ToAllianceCloud,
} from '../services/swiftAllianceCloudService';
import { getBankBICByName, normalizeBankNameForComparison } from '../utils/bankDirectory';
import { isLocalTestSimulationMode, isStrictWorkflowMode } from '../utils/runtimeProfile';

const router = express.Router();
const fabricService = FabricService.getInstance();
const unwrapChaincodeData = (result) => {
    const raw = result?.data;
    if (typeof raw === 'string') {
        try {
            return JSON.parse(raw);
        }
        catch {
            return null;
        }
    }
    return raw;
};

async function getSwiftServiceChargePayerId(messageID: string): Promise<string> {
    const messageResult = await fabricService.queryChaincode('ReadSWIFTMessage', [messageID]);
    if (!messageResult.success) {
        throw new Error(messageResult.error || `Could not read SWIFT message ${messageID}`);
    }

    const message = unwrapChaincodeData(messageResult);
    const paymentID = String(message?.linkedPaymentId || message?.LinkedPaymentID || message?.linkedPaymentID || '').trim();
    const lcID = String(message?.linkedLcId || message?.LinkedLCID || message?.linkedLCID || '').trim();

    if (paymentID) {
        const paymentResult = await fabricService.queryChaincode('ReadPayment', [paymentID]);
        if (!paymentResult.success) {
            throw new Error(paymentResult.error || `Could not read linked payment ${paymentID}`);
        }
        const payment = unwrapChaincodeData(paymentResult);
        const exporterID = String(payment?.exporterId || payment?.ExporterID || payment?.exporterID || '').trim();
        if (exporterID) return exporterID;
    }

    if (lcID) {
        const lcResult = await fabricService.queryChaincode('ReadLC', [lcID]);
        if (!lcResult.success) {
            throw new Error(lcResult.error || `Could not read linked letter of credit ${lcID}`);
        }
        const lc = unwrapChaincodeData(lcResult);
        const exporterID = String(lc?.exporterId || lc?.ExporterID || lc?.exporterID || '').trim();
        if (exporterID) return exporterID;
    }

    return '';
}

// BIC format (ISO 9362): 6 letters (bank + country) + 2 alphanumerics
// (location) + optional 3 alphanumerics (branch). The chaincode's
// ValidateBIC is only called by some paths, and CreateSWIFTMessage /
// CreateMT103_Payment store whatever BIC they are given — a 3-letter
// receiver BIC sailed through POST /swift/messages with 201. The compose
// dialog already enforces this shape; enforce it here on every create
// route so a bad BIC 400s at the API, never reaching the ledger.
// (BIC_RE lives in utils/fieldValidation.ts so every route shares it.)
const bicValidator = (field, label) => body(field)
    .notEmpty().withMessage(`${label} is required`)
    .matches(BIC_RE).withMessage(`${label} must be a valid BIC (8 or 11 characters, e.g. CBETETAA)`);
/**
 * @swagger
 * /api/v1/swift/messages:
 *   post:
 *     summary: Create a SWIFT message
 *     tags: [SWIFT]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - messageID
 *               - messageType
 *               - swiftReference
 *               - senderBIC
 *               - receiverBIC
 *               - amount
 *               - currency
 *             properties:
 *               messageID:
 *                 type: string
 *               messageType:
 *                 type: string
 *                 enum: [MT103, MT700, MT707, MT750, MT752]
 *               swiftReference:
 *                 type: string
 *               senderBIC:
 *                 type: string
 *               receiverBIC:
 *                 type: string
 *               amount:
 *                 type: string
 *               currency:
 *                 type: string
 *               valueDate:
 *                 type: string
 *               beneficiary:
 *                 type: string
 *               remittanceInfo:
 *                 type: string
 */
router.post('/messages', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [
    body('messageID').notEmpty().withMessage('Message ID is required'),
    body('messageType').notEmpty().isIn(['MT103', 'MT700', 'MT707', 'MT750', 'MT752', 'MT710', 'MT730', 'MT910'])
        .withMessage('Valid message type is required'),
    body('swiftReference').notEmpty().withMessage('SWIFT reference is required'),
    bicValidator('senderBIC', 'Sender BIC'),
    bicValidator('receiverBIC', 'Receiver BIC'),
    // The ledger rejects non-positive amounts (CreateSWIFTMessage /
    // ValidateAmount); a negative or zero amount must 400 here, not
    // reach the chaincode. Optional: MT750 carries no amount.
    body('amount').optional().isFloat({ gt: 0 }).withMessage('Amount must be greater than 0'),
], validateRequest, async (req, res) => {
    try {
        const { messageID, messageType, swiftReference, senderBIC, receiverBIC, amount, currency, valueDate, beneficiary, remittanceInfo,
        // Additional fields
        linkedLcId, linkedPaymentId, orderingCustomer, beneficiaryAccount, chargeCode,
        // LC fields
        lcNumber, applicant, lcExpiryDate, loadingPort, dischargePort, latestShipDate, documents,
        // Discrepancy fields
        discrepancyDetails, discrepancyList, } = req.body;
        logger.info('[SWIFT] Creating message:', { messageID, messageType, senderBIC, receiverBIC });
        // MT750 through this generic route used to accept an empty
        // discrepancyDetails and store a content-free discrepancy message —
        // the dedicated /messages/mt750 route requires it, and the compose
        // dialog now collects it. Reject it here too, before the chaincode.
        if (messageType === 'MT750' && !String(discrepancyDetails || '').trim()) {
            return res.status(400).json({
                success: false,
                error: { code: 'VALIDATION_ERROR', message: 'Discrepancy details are required for MT750' },
                timestamp: new Date().toISOString(),
            });
        }
        // Route to specialized chaincode function based on message type
        let result;
        switch (messageType) {
            case 'MT700':
                result = await fabricService.invokeChaincode('CreateMT700_IssueLC', [
                    messageID,
                    linkedLcId || '',
                    swiftReference,
                    senderBIC,
                    receiverBIC,
                    applicant || '',
                    beneficiary || '',
                    amount?.toString() || '0',
                    currency || 'USD',
                    lcExpiryDate || '',
                    loadingPort || '',
                    dischargePort || '',
                    latestShipDate || '',
                ]);
                // Add documents and linkedLcId if provided
                if (result.success && (documents || linkedLcId)) {
                    if (documents && Array.isArray(documents)) {
                        await fabricService.invokeChaincode('AddSWIFTDocuments', [
                            messageID,
                            JSON.stringify(documents),
                        ]);
                    }
                    if (linkedLcId) {
                        await fabricService.invokeChaincode('LinkSWIFTMessageToLC', [
                            messageID,
                            linkedLcId,
                        ]);
                    }
                }
                break;
            case 'MT103':
                result = await fabricService.invokeChaincode('CreateMT103_Payment', [
                    messageID,
                    swiftReference,
                    senderBIC,
                    receiverBIC,
                    linkedPaymentId || '',
                    orderingCustomer || '',
                    beneficiary || '',
                    beneficiaryAccount || '',
                    amount?.toString() || '0',
                    currency || 'USD',
                    valueDate || '',
                    remittanceInfo || '',
                    chargeCode || 'SHA',
                ]);
                // Link to LC if provided
                if (result.success && linkedLcId) {
                    await fabricService.invokeChaincode('LinkSWIFTMessageToLC', [
                        messageID,
                        linkedLcId,
                    ]);
                }
                break;
            case 'MT750':
                result = await fabricService.invokeChaincode('CreateMT750_Discrepancy', [
                    messageID,
                    linkedLcId || lcNumber || '',
                    swiftReference,
                    senderBIC,
                    receiverBIC,
                    discrepancyDetails || '',
                    JSON.stringify(discrepancyList || []),
                ]);
                break;
            default:
                // Use generic CreateSWIFTMessage for other types
                result = await fabricService.invokeChaincode('CreateSWIFTMessage', [
                    messageID,
                    messageType,
                    swiftReference,
                    senderBIC,
                    receiverBIC,
                    currency || 'USD',
                    amount?.toString() || '0',
                    valueDate || '',
                    beneficiary || '',
                    remittanceInfo || '',
                ]);
                // Add additional fields if provided
                if (result.success) {
                    if (linkedLcId) {
                        await fabricService.invokeChaincode('LinkSWIFTMessageToLC', [
                            messageID,
                            linkedLcId,
                        ]);
                    }
                    if (linkedPaymentId) {
                        await fabricService.invokeChaincode('LinkSWIFTMessageToPayment', [
                            messageID,
                            linkedPaymentId,
                        ]);
                    }
                    if (orderingCustomer) {
                        await fabricService.invokeChaincode('UpdateSWIFTMessageField', [
                            messageID,
                            'orderingCustomer',
                            orderingCustomer,
                        ]);
                    }
                    if (beneficiaryAccount) {
                        await fabricService.invokeChaincode('UpdateSWIFTMessageField', [
                            messageID,
                            'beneficiaryAccount',
                            beneficiaryAccount,
                        ]);
                    }
                }
        }
        if (result.success) {
            logger.info(`✅ SWIFT message created: ${messageID} (${messageType})`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'CREATE',
                blockchainTxId: result.txId || undefined,
                metadata: { messageType, swiftReference, linkedLcId, linkedPaymentId, blockchainTxId: result.txId || null },
            }, `swift message ${messageID} create ${messageType}`);
            // In-app notification (persisted feed + live WS broadcast).
            // The linked LC / payment ids resolve the exporter audience
            // (notificationService.resolveExporterIdForEntity, 'swift'):
            // without them the row is BANKS/NBE-only and the exporter
            // never sees their own SWIFT message.
            await notificationService.emitWorkflowEvent({
                type: 'swift_message_created',
                title: `SWIFT ${messageType} message ${messageID} created`,
                message: `SWIFT message ${messageID} (${messageType}, ref ${swiftReference}) was created.`,
                entityType: 'swift', entityId: messageID, severity: 'info',
                roles: ['BANKS', 'NBE'], lcId: linkedLcId, paymentId: linkedPaymentId,
                actionUrl: '/portals/banks?tab=swift-messages',
                actionUrls: { BANKS: '/portals/banks?tab=swift-messages', NBE: '/portals/nbe?tab=contracts', EXPORTER: '/portals/exporter?tab=5' },
            });
            res.status(201).json({
                success: true,
                data: { messageID, messageType, swiftReference },
                txId: result.txId,
                timestamp: new Date().toISOString(),
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: {
                    code: 'SWIFT_MESSAGE_CREATE_FAILED',
                    message: result.error || 'Failed to create SWIFT message',
                },
                timestamp: new Date().toISOString(),
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error creating message:', error);
        res.status(500).json({
            success: false,
            error: {
                code: 'INTERNAL_ERROR',
                message: error.message || 'Internal server error',
            },
            timestamp: new Date().toISOString(),
        });
    }
});
/**
 * POST /api/v1/swift/messages/mt700
 * Create MT700 (LC Issuance) message
 */
router.post('/messages/mt700', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [
    body('messageID').notEmpty(),
    body('lcID').notEmpty(),
    body('swiftReference').notEmpty(),
    bicValidator('senderBIC', 'Sender BIC'),
    bicValidator('receiverBIC', 'Receiver BIC'),
    body('applicant').notEmpty(),
    body('beneficiary').notEmpty(),
    body('amount').isFloat({ gt: 0 }).withMessage('Amount must be greater than 0'),
    body('currency').notEmpty(),
    body('expiryDate').notEmpty(),
], validateRequest, async (req, res) => {
    try {
        const { messageID, lcID, swiftReference, senderBIC, receiverBIC, applicant, beneficiary, amount, currency, expiryDate, loadingPort, dischargePort, latestShipDate, } = req.body;
        logger.info('[SWIFT] Creating MT700 for LC:', lcID);
        const result = await fabricService.invokeChaincode('CreateMT700_IssueLC', [
            messageID, lcID, swiftReference, senderBIC, receiverBIC,
            applicant, beneficiary, amount.toString(), currency, expiryDate,
            loadingPort || '', dischargePort || '', latestShipDate || '',
        ]);
        if (result.success) {
            logger.info(`✅ MT700 created for LC: ${lcID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'CREATE',
                blockchainTxId: result.txId || undefined,
                metadata: { messageType: 'MT700', lcID, swiftReference, blockchainTxId: result.txId || null },
            }, `swift message ${messageID} create MT700`);
            // In-app notification (persisted feed + live WS broadcast).
            // This route previously emitted nothing, so an MT700 created
            // here notified nobody; lcId resolves the exporter audience.
            await notificationService.emitWorkflowEvent({
                type: 'swift_message_created',
                title: `SWIFT MT700 message ${messageID} created`,
                message: `SWIFT message ${messageID} (MT700, ref ${swiftReference}) was created for LC ${lcID}.`,
                entityType: 'swift', entityId: messageID, severity: 'info',
                roles: ['BANKS', 'NBE'], lcId: lcID,
                actionUrl: '/portals/banks?tab=swift-messages',
                actionUrls: { BANKS: '/portals/banks?tab=swift-messages', NBE: '/portals/nbe?tab=contracts', EXPORTER: '/portals/exporter?tab=5' },
            });
            res.status(201).json({
                success: true,
                data: { messageID, lcID, messageType: 'MT700' },
                txId: result.txId,
                timestamp: new Date().toISOString(),
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: {
                    code: 'MT700_CREATE_FAILED',
                    message: result.error || 'Failed to create MT700',
                },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error creating MT700:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * POST /api/v1/swift/messages/mt707
 * Create MT707 (LC Amendment) message
 */
router.post('/messages/mt707', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [
    body('messageID').notEmpty(),
    body('lcID').notEmpty(),
    body('swiftReference').notEmpty(),
    body('amendmentReason').notEmpty(),
], validateRequest, async (req, res) => {
    try {
        const { messageID, lcID, swiftReference, senderBIC, receiverBIC, amendmentReason, newAmount, newExpiryDate, amendmentNumber, } = req.body;
        logger.info('[SWIFT] Creating MT707 for LC:', lcID);
        const result = await fabricService.invokeChaincode('CreateMT707_AmendLC', [
            messageID, lcID, swiftReference, senderBIC, receiverBIC,
            amendmentReason, newAmount?.toString() || '', newExpiryDate || '',
            amendmentNumber || 1,
        ]);
        if (result.success) {
            logger.info(`✅ MT707 created for LC: ${lcID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'CREATE',
                blockchainTxId: result.txId || undefined,
                metadata: { messageType: 'MT707', lcID, swiftReference, blockchainTxId: result.txId || null },
            }, `swift message ${messageID} create MT707`);
            res.status(201).json({
                success: true,
                data: { messageID, lcID, messageType: 'MT707' },
                txId: result.txId,
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: { code: 'MT707_CREATE_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error creating MT707:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * POST /api/v1/swift/messages/mt103
 * Create MT103 (Customer Payment) message
 */
router.post('/messages/mt103', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [
    body('messageID').notEmpty(),
    body('swiftReference').notEmpty(),
    bicValidator('senderBIC', 'Sender BIC'),
    bicValidator('receiverBIC', 'Receiver BIC'),
    body('amount').isFloat({ gt: 0 }).withMessage('Amount must be greater than 0'),
], validateRequest, async (req, res) => {
    try {
        const { messageID, swiftReference, senderBIC, receiverBIC, paymentID, orderingCustomer, beneficiary, beneficiaryAccount, amount, currency, valueDate, remittanceInfo, chargeCode, } = req.body;
        logger.info('[SWIFT] Creating MT103 for payment:', paymentID);
        const result = await fabricService.invokeChaincode('CreateMT103_Payment', [
            messageID, swiftReference, senderBIC, receiverBIC, paymentID || '',
            orderingCustomer || '', beneficiary || '', beneficiaryAccount || '',
            amount.toString(), currency || 'USD', valueDate || '',
            remittanceInfo || '', chargeCode || 'SHA',
        ]);
        if (result.success) {
            logger.info(`✅ MT103 created for payment: ${paymentID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'CREATE',
                blockchainTxId: result.txId || undefined,
                metadata: { messageType: 'MT103', paymentID, swiftReference, blockchainTxId: result.txId || null },
            }, `swift message ${messageID} create MT103`);
            res.status(201).json({
                success: true,
                data: { messageID, paymentID, messageType: 'MT103' },
                txId: result.txId,
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: { code: 'MT103_CREATE_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error creating MT103:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * POST /api/v1/swift/messages/mt750
 * Create MT750 (Discrepancy Report) message
 */
router.post('/messages/mt750', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [
    body('messageID').notEmpty(),
    body('lcID').notEmpty(),
    body('swiftReference').notEmpty(),
    body('discrepancyDetails').notEmpty(),
], validateRequest, async (req, res) => {
    try {
        const { messageID, lcID, swiftReference, senderBIC, receiverBIC, discrepancyDetails, discrepancyList, } = req.body;
        logger.info('[SWIFT] Creating MT750 for LC:', lcID);
        const result = await fabricService.invokeChaincode('CreateMT750_Discrepancy', [
            messageID, lcID, swiftReference, senderBIC, receiverBIC,
            discrepancyDetails, JSON.stringify(discrepancyList || []),
        ]);
        if (result.success) {
            logger.info(`✅ MT750 created for LC: ${lcID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'CREATE',
                blockchainTxId: result.txId || undefined,
                metadata: { messageType: 'MT750', lcID, swiftReference, blockchainTxId: result.txId || null },
            }, `swift message ${messageID} create MT750`);
            res.status(201).json({
                success: true,
                data: { messageID, lcID, messageType: 'MT750' },
                txId: result.txId,
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: { code: 'MT750_CREATE_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error creating MT750:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * POST /api/v1/swift/messages/mt752
 * Create MT752 (Authorization to Pay) message
 */
router.post('/messages/mt752', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [
    body('messageID').notEmpty(),
    body('lcID').notEmpty(),
    bicValidator('senderBIC', 'Sender BIC'),
    bicValidator('receiverBIC', 'Receiver BIC'),
    body('amount').isFloat({ gt: 0 }).withMessage('Amount must be greater than 0'),
], validateRequest, async (req, res) => {
    try {
        const { messageID, lcID, swiftReference, senderBIC, receiverBIC, amount, currency, } = req.body;
        logger.info('[SWIFT] Creating MT752 for LC:', lcID);
        const result = await fabricService.invokeChaincode('CreateMT752_AuthPayment', [
            messageID, lcID, swiftReference, senderBIC, receiverBIC,
            amount.toString(), currency || 'USD',
        ]);
        if (result.success) {
            logger.info(`✅ MT752 created for LC: ${lcID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'CREATE',
                blockchainTxId: result.txId || undefined,
                metadata: { messageType: 'MT752', lcID, swiftReference, blockchainTxId: result.txId || null },
            }, `swift message ${messageID} create MT752`);
            res.status(201).json({
                success: true,
                data: { messageID, lcID, messageType: 'MT752' },
                txId: result.txId,
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: { code: 'MT752_CREATE_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error creating MT752:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * POST /api/v1/swift/messages/:messageID/approve
 * Approve a SWIFT message for sending
 */
router.post('/messages/:messageID/approve', authMiddleware,
// LEG3 M-1: the NBE_APPROVED -> APPROVED step is the completion of the
// NBE approval flow (chaincode ApproveSWIFTMessage accepts DRAFT or
// NBE_APPROVED and performs no MSP check — the API role is the gate),
// so the NBE user who did the nbe-approve must be able to do it. The
// NBE portal's approve button 403'd for its own user until now.
requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER', 'NBE', 'NBE_ADMIN'), [param('messageID').notEmpty()], validateRequest, async (req, res) => {
    try {
        const { messageID } = req.params;
        const user = req.user;
        const approvedBy = user?.sub || user?.userId || 'SYSTEM';
        logger.info('[SWIFT] Approving message:', messageID);
        const result = await fabricService.invokeChaincode('ApproveSWIFTMessage', [
            messageID,
            approvedBy,
        ]);
        if (result.success) {
            logger.info(`✅ SWIFT message approved: ${messageID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'APPROVE',
                newValue: 'APPROVED',
                blockchainTxId: result.txId || undefined,
                metadata: { approvedBy, blockchainTxId: result.txId || null },
            }, `swift message ${messageID} approve`);
            // In-app notification (persisted feed + live WS broadcast).
            // SWIFT lifecycle moves previously emitted nothing (only
            // receive did), so another bank/NBE user never heard about
            // them live. Role-only rows, like swift_message_created:
            // SWIFT messages have no PG mirror, so without a linked LC /
            // payment id there is no exporter to resolve — and the
            // exporter portal loads no SWIFT list.
            await notificationService.emitWorkflowEvent({
                type: 'swift_approved',
                title: `SWIFT message ${messageID} approved`,
                message: `SWIFT message ${messageID} was approved.`,
                entityType: 'swift', entityId: messageID, severity: 'success',
                roles: ['BANKS', 'NBE'],
                actionUrl: '/portals/banks?tab=swift-messages',
                actionUrls: { BANKS: '/portals/banks?tab=swift-messages', NBE: '/portals/nbe?tab=contracts' },
            });
            res.json({
                success: true,
                data: { messageID, status: 'APPROVED' },
                txId: result.txId,
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: { code: 'APPROVE_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error approving message:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * POST /api/v1/swift/messages/:messageID/documents
 * LEG3 M-2: attach documents to an existing SWIFT message. There was no
 * attach path at all — the compose dialog had no documents field and the
 * only AddSWIFTDocuments call rode along with message creation
 * (swift.ts create route). The chaincode accepts a JSON array of bare
 * strings (document names) or objects {id, name, hash}, and only for
 * DRAFT or NBE_APPROVED messages.
 */
router.post('/messages/:messageID/documents', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [
    param('messageID').notEmpty().withMessage('Message ID is required'),
    body('documents').isArray({ min: 1 }).withMessage('documents must be a non-empty array'),
], validateRequest, async (req, res) => {
    try {
        const { messageID } = req.params;
        const { documents } = req.body;
        logger.info(`[SWIFT] Attaching ${documents.length} document(s) to message: ${messageID}`);
        const result = await fabricService.invokeChaincode('AddSWIFTDocuments', [
            messageID,
            JSON.stringify(documents),
        ]);
        if (result.success) {
            logger.info(`✅ SWIFT documents attached to message: ${messageID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'ADD_DOCUMENTS',
                blockchainTxId: result.txId || undefined,
                metadata: { attachedCount: documents.length, blockchainTxId: result.txId || null },
            }, `swift message ${messageID} add-documents`);
            res.status(201).json({
                success: true,
                data: { messageID, attachedCount: documents.length },
                txId: result.txId,
                timestamp: new Date().toISOString(),
            });
        }
        else {
            const message = result.error || 'Failed to attach documents';
            // F-8: a missing message is a client error (404); a message in
            // the wrong state (already APPROVED/SENT) is a conflict (409).
            const status = /not found/i.test(message) ? 404
                : /can only be added to/i.test(message) ? 409 : 400;
            res.status(status).json({
                success: false,
                error: { code: 'ATTACH_DOCUMENTS_FAILED', message },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error attaching documents:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * POST /api/v1/swift/messages/:messageID/nbe-approve
 * NBE (National Bank of Ethiopia) approval for SWIFT messages
 * Additional regulatory approval layer for high-value transactions
 */
router.post('/messages/:messageID/nbe-approve', authMiddleware, [
    param('messageID').notEmpty(),
    body('approvedBy').notEmpty().withMessage('NBE approver required'),
    body('amlCheck').notEmpty().isIn(['PASS', 'FAIL']).withMessage('AML check result required'),
    body('sanctionScreening').notEmpty().isIn(['PASS', 'FAIL']).withMessage('Sanction screening result required'),
], validateRequest, async (req, res) => {
    try {
        const { messageID } = req.params;
        const { approvedBy, amlCheck, sanctionScreening, comments } = req.body;
        const user = req.user;
        logger.info(`[SWIFT] NBE approving message: ${messageID}`);
        // Verify user has NBE role
        if (user?.org !== 'NBE' && user?.organization !== 'NBE') {
            return res.status(403).json({
                success: false,
                error: { code: 'UNAUTHORIZED', message: 'Only NBE users can approve SWIFT messages' },
            });
        }
        // Check compliance requirements
        if (amlCheck === 'FAIL' || sanctionScreening === 'FAIL') {
            logger.warn(`[SWIFT] ⚠️ Compliance check failed for message: ${messageID}`);
            return res.status(400).json({
                success: false,
                error: {
                    code: 'COMPLIANCE_FAILURE',
                    message: 'Message failed AML or sanctions screening',
                    details: { amlCheck, sanctionScreening }
                },
            });
        }
        // Submit NBE approval to blockchain, pinned to NBEMSP: the chaincode
        // enforces "only NBE can approve SWIFT messages" (swift.go) and the
        // shared gateway otherwise signs as whatever org the previous
        // concurrent request connected as (cb12f0b4 precedent).
        const result = await fabricService.invokeChaincode('NBEApproveSWIFTMessage', [
            messageID,
            approvedBy,
            amlCheck,
            sanctionScreening,
            comments || 'NBE approved after compliance review',
            new Date().toISOString(),
        ], 'NBEMSP');
        if (result.success) {
            logger.info(`✅ NBE approved SWIFT message: ${messageID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'NBE_APPROVE',
                newValue: 'NBE_APPROVED',
                blockchainTxId: result.txId || undefined,
                metadata: { approvedBy, amlCheck, sanctionScreening, blockchainTxId: result.txId || null },
            }, `swift message ${messageID} nbe-approve`);
            // In-app notification (persisted feed + live WS broadcast).
            // NBE approval previously emitted nothing (only receive did).
            // Role-only, like the other SWIFT lifecycle emits above.
            await notificationService.emitWorkflowEvent({
                type: 'swift_nbe_approved',
                title: `SWIFT message ${messageID} NBE-approved`,
                message: `SWIFT message ${messageID} was approved by NBE after compliance review.`,
                entityType: 'swift', entityId: messageID, severity: 'success',
                roles: ['BANKS', 'NBE'],
                actionUrl: '/portals/banks?tab=swift-messages',
                actionUrls: { BANKS: '/portals/banks?tab=swift-messages', NBE: '/portals/nbe?tab=contracts' },
            });
            res.json({
                success: true,
                data: {
                    messageID,
                    status: 'NBE_APPROVED',
                    approvedBy,
                    approvalDate: new Date().toISOString(),
                    compliance: { amlCheck, sanctionScreening }
                },
                txId: result.txId,
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: { code: 'NBE_APPROVE_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error in NBE approval:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/** Report the active send transport without exposing credentials or keys. */
router.get('/transport/configuration', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), (_req, res) => {
    try {
        res.json({ success: true, data: getSwiftTransportConfiguration() });
    }
    catch (error: any) {
        res.status(503).json({
            success: false,
            error: { code: error.code || 'SWIFT_CONFIGURATION_INVALID', message: error.message || 'SWIFT transport configuration is invalid.' },
        });
    }
});
/** Read real inbound FIN messages without acknowledging/removing them. */
router.get('/transport/inbox', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), async (req, res) => {
    try {
        const limit = Number((req.query as any).limit || 25);
        const offset = Number((req.query as any).offset || 0);
        const messages = await listAllianceCloudFinInbox(limit, offset);
        res.json({ success: true, data: messages, count: messages.length, source: 'SWIFT_ALLIANCE_CLOUD', acknowledged: false });
    }
    catch (error: any) {
        const status = error instanceof SwiftAllianceCloudError ? error.httpStatus : 500;
        res.status(status).json({
            success: false,
            error: { code: error.code || 'SWIFT_INBOX_FETCH_FAILED', message: error.message || 'Could not read the Alliance Cloud FIN inbox.' },
        });
    }
});
/** Fetch the network submission record and optional Alliance Cloud report. */
router.get('/messages/:messageID/transport', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [param('messageID').notEmpty()], validateRequest, async (req, res) => {
    try {
        const messageID = String(req.params.messageID).trim();
        const record = await getTransmissionRecord(messageID);
        if (!record) {
            return res.status(404).json({
                success: false,
                error: { code: 'SWIFT_TRANSMISSION_NOT_FOUND', message: `No Alliance Cloud transmission exists for ${messageID}.` },
            });
        }
        const refresh = String((req.query as any).refresh || '').toLowerCase() === 'true';
        const data = refresh && record.state === 'SUBMITTED'
            ? await fetchTransmissionReport(messageID)
            : { record, report: record.transmission_report || null, reportFetched: false };
        res.json({ success: true, data });
    }
    catch (error: any) {
        const status = error instanceof SwiftAllianceCloudError ? error.httpStatus : 500;
        res.status(status).json({
            success: false,
            error: { code: error.code || 'SWIFT_TRANSMISSION_QUERY_FAILED', message: error.message || 'Could not load SWIFT transmission evidence.' },
        });
    }
});
/**
 * POST /api/v1/swift/messages/:messageID/send
 * Use the configured manual, mock, or real Alliance Cloud transport.
 */
router.post('/messages/:messageID/send', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [param('messageID').notEmpty()], validateRequest, requireServiceCharge(async (req) => ({
    serviceCode: 'BANK_SWIFT_PROCESSING',
    referenceId: String(req.params.messageID),
    payerId: await getSwiftServiceChargePayerId(String(req.params.messageID)),
})), async (req, res) => {
    try {
        const { messageID } = req.params;
        const user = req.user;
        const actor = user?.sub || user?.userId || 'SYSTEM';
        const transport = getSwiftTransportConfiguration();
        let message: any = null;
        let networkSubmission: any = null;
        if (transport.mode === 'alliance-cloud' || transport.mode === 'mock') {
            if (transport.mode === 'mock' && process.env.SWIFT_MOCK_SEND_ENABLED !== 'true') {
                return res.status(403).json({ success: false, error: { code: 'SWIFT_MOCK_SEND_DISABLED', message: 'Mock outbound transmission is disabled. Set SWIFT_MOCK_SEND_ENABLED=true to enable the explicitly simulated path.' } });
            }
            if (transport.mode === 'mock' && isStrictWorkflowMode() &&
                !isLocalTestSimulationMode() && process.env.SWIFT_ALLOW_MOCK_IN_PRODUCTION !== 'true') {
                return res.status(403).json({ success: false, error: { code: 'SWIFT_MOCK_SEND_DISABLED', message: 'Mock outbound transmission is disabled in strict workflow mode unless local test simulations are explicitly enabled.' } });
            }
            const ledgerResult = await fabricService.queryChaincode('ReadSWIFTMessage', [messageID]);
            if (!ledgerResult.success) {
                return res.status(404).json({ success: false, error: { code: 'SWIFT_MESSAGE_NOT_FOUND', message: ledgerResult.error || `SWIFT message ${messageID} could not be read from Fabric.` } });
            }
            message = unwrapChaincodeData(ledgerResult);
            const ledgerMessageID = String(message?.messageId || message?.MessageID || message?.messageID || '').trim();
            const messageType = String(message?.messageType || message?.MessageType || '').trim().toUpperCase();
            const messageStatus = String(message?.status || message?.Status || '').trim().toUpperCase();
            if (!message || ledgerMessageID !== messageID) {
                return res.status(502).json({ success: false, error: { code: 'SWIFT_MESSAGE_UNREADABLE', message: 'Fabric returned an unreadable SWIFT record; no send action was recorded.' } });
            }
            if (transport.mode === 'alliance-cloud' && messageStatus === 'SENT') {
                const priorSubmission = await getTransmissionRecord(messageID);
                if (priorSubmission?.provider === 'SWIFT_ALLIANCE_CLOUD' && priorSubmission.state === 'SUBMITTED') {
                    return res.json({
                        success: true,
                        data: {
                            messageID,
                            status: 'SENT',
                            transportMode: 'alliance-cloud',
                            simulated: false,
                            externalTransmissionRecorded: false,
                            networkTransmissionInitiatedByPortal: true,
                            networkAcceptedByAllianceCloud: true,
                            alreadyRecorded: true,
                            transmission: {
                                messageID,
                                senderReference: priorSubmission.sender_reference,
                                distributionId: priorSubmission.distribution_id || undefined,
                                provider: priorSubmission.provider,
                                environment: priorSubmission.environment,
                                uetr: priorSubmission.uetr || undefined,
                                state: priorSubmission.state,
                                httpStatus: Number(priorSubmission.response_status) || 201,
                                alreadySubmitted: true,
                            },
                        },
                    });
                }
            }
            if (messageStatus !== 'APPROVED') {
                return res.status(409).json({ success: false, error: { code: 'SWIFT_MESSAGE_NOT_APPROVED', message: `Fabric reports ${messageID} as ${messageStatus || 'UNKNOWN'}. Only APPROVED messages can be sent.` } });
            }
            if (transport.mode === 'alliance-cloud' && messageType !== 'MT103') {
                return res.status(501).json({ success: false, error: { code: 'SWIFT_MESSAGE_TYPE_UNSUPPORTED', message: 'The Alliance Cloud adapter currently transmits MT103 payment messages only. This message remains APPROVED on Fabric.' } });
            }
            if (messageType === 'MT103') {
                const validationResult = await fabricService.queryChaincode('ValidateSWIFTMessageComplete', [messageID]);
                if (!validationResult.success) {
                    return res.status(503).json({ success: false, error: { code: 'SWIFT_VALIDATION_UNAVAILABLE', message: validationResult.error || 'Could not validate the MT103 and its canonical payment link.' } });
                }
                const validation = unwrapChaincodeData(validationResult);
                if (validation?.isValid !== true) {
                    const errors = Array.isArray(validation?.errors) ? validation.errors.filter((item) => typeof item === 'string') : [];
                    return res.status(400).json({ success: false, error: { code: 'SWIFT_MESSAGE_INVALID', message: errors.join('; ') || 'The approved MT103 is not complete for transmission.', details: errors } });
                }
            }
            if (transport.mode === 'alliance-cloud') {
                networkSubmission = await transmitMt103ToAllianceCloud(message, actor);
            }
        }
        const simulated = transport.mode === 'mock';
        const sentBy = simulated
            ? `SIMULATED_SENDING_BANK:${String(message?.senderBic || message?.SenderBIC || 'BANKS')}`
            : actor;
        logger.info('[SWIFT] Sending approved message using configured transport:', { messageID, mode: transport.mode });
        let result;
        try {
            result = await fabricService.invokeChaincode('SendSWIFTMessage', [messageID, sentBy]);
        }
        catch (ledgerError) {
            if (networkSubmission) {
                return res.status(502).json({
                    success: false,
                    error: {
                        code: 'SWIFT_NETWORK_ACCEPTED_LEDGER_FAILED',
                        message: 'Alliance Cloud accepted the FIN message, but Fabric did not confirm SENT. The network submission is saved and will not be repeated; retry this action to complete or confirm the Fabric transition safely.',
                        details: { distributionId: networkSubmission.distributionId || null, senderReference: networkSubmission.senderReference },
                    },
                });
            }
            throw ledgerError;
        }
        if (!result.success && networkSubmission) {
            return res.status(502).json({
                success: false,
                error: {
                    code: 'SWIFT_NETWORK_ACCEPTED_LEDGER_FAILED',
                    message: 'Alliance Cloud accepted the FIN message, but Fabric did not record SENT. The network submission is saved and will not be repeated; retry this action to finish the Fabric transition safely.',
                    details: { distributionId: networkSubmission.distributionId || null, senderReference: networkSubmission.senderReference },
                },
            });
        }
        if (result.success) {
            logger.info(`✅ SWIFT message status recorded as SENT: ${messageID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'SEND',
                newValue: 'SENT',
                blockchainTxId: result.txId || undefined,
                metadata: {
                    sentBy,
                    transportMode: transport.mode,
                    simulated,
                    externalTransmissionConfirmed: transport.mode === 'manual',
                    networkTransmissionInitiatedByPortal: transport.mode === 'alliance-cloud',
                    networkAcceptedByAllianceCloud: transport.mode === 'alliance-cloud',
                    networkProvider: networkSubmission?.provider || null,
                    networkEnvironment: networkSubmission?.environment || null,
                    senderReference: networkSubmission?.senderReference || null,
                    uetr: networkSubmission?.uetr || null,
                    distributionId: networkSubmission?.distributionId || null,
                    requestSha256: networkSubmission?.requestSha256 || null,
                    blockchainTxId: result.txId || null,
                },
            }, `swift message ${messageID} send`);
            // In-app notification (persisted feed + live WS broadcast).
            // SWIFT send previously emitted nothing (only receive did).
            // Role-only, like the other SWIFT lifecycle emits.
            try {
                await notificationService.emitWorkflowEvent({
                    type: 'swift_sent',
                    title: `SWIFT message ${messageID} marked SENT`,
                    message: transport.mode === 'alliance-cloud'
                        ? `Alliance Cloud accepted the FIN message for ${messageID}; Fabric recorded SENT. This is not a buyer-bank acknowledgement or settlement.`
                        : simulated
                            ? `A mock sending-bank action recorded ${messageID} as SENT on Fabric. No SWIFT network was contacted.`
                            : `The bank recorded ${messageID} as SENT on Fabric after confirming external transmission.`,
                    entityType: 'swift', entityId: messageID, severity: 'success',
                    roles: ['BANKS', 'NBE'],
                    actionUrl: '/portals/banks?tab=swift-messages',
                    actionUrls: { BANKS: '/portals/banks?tab=swift-messages', NBE: '/portals/nbe?tab=contracts' },
                });
            }
            catch (notificationError) {
                logger.error('[SWIFT] SENT was recorded but workflow notification failed:', notificationError);
            }
            res.json({
                success: true,
                data: {
                    messageID,
                    status: 'SENT',
                    transportMode: transport.mode,
                    simulated,
                    externalTransmissionRecorded: transport.mode === 'manual',
                    networkTransmissionInitiatedByPortal: transport.mode === 'alliance-cloud',
                    networkAcceptedByAllianceCloud: transport.mode === 'alliance-cloud',
                    transmission: networkSubmission || null,
                },
                txId: result.txId,
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: { code: 'SEND_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error sending message:', error);
        const status = error instanceof SwiftAllianceCloudError ? error.httpStatus : 500;
        res.status(status).json({
            success: false,
            error: { code: error.code || 'INTERNAL_ERROR', message: error.message, uncertain: error.uncertain === true },
        });
    }
});
/**
 * Record a real, correlated MT910 response from the Alliance Cloud inbox.
 * The remote distribution is ACKed only after Fabric has recorded RECEIVED.
 */
router.post('/messages/:messageID/receive-from-alliance-cloud', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [param('messageID').notEmpty(), body('distributionId').notEmpty().withMessage('Alliance Cloud distribution ID is required')], validateRequest, async (req, res) => {
    try {
        const messageID = String(req.params.messageID).trim();
        const distributionID = String(req.body.distributionId).trim();
        const user = req.user;
        const actor = user?.sub || user?.userId || 'SYSTEM';
        const networkActor = `SWIFT_ALLIANCE_CLOUD:${distributionID}`;
        const ledgerResult = await fabricService.queryChaincode('ReadSWIFTMessage', [messageID]);
        if (!ledgerResult.success) {
            return res.status(404).json({ success: false, error: { code: 'SWIFT_MESSAGE_NOT_FOUND', message: ledgerResult.error || `Message ${messageID} was not found in Fabric.` } });
        }
        const message = unwrapChaincodeData(ledgerResult);
        const actualMessageID = String(message?.messageId || message?.MessageID || message?.messageID || '').trim();
        const currentStatus = String(message?.status || message?.Status || '').trim().toUpperCase();
        if (!message || actualMessageID !== messageID) {
            return res.status(502).json({ success: false, error: { code: 'SWIFT_MESSAGE_UNREADABLE', message: 'Fabric returned an unreadable message; no receipt was recorded.' } });
        }
        // This route is deliberately restricted to messages submitted by this
        // Alliance Cloud integration. Manual and mock messages use their own
        // explicitly named receipt actions.
        const transmission = await getTransmissionRecord(messageID);
        if (!transmission || transmission.provider !== 'SWIFT_ALLIANCE_CLOUD' || transmission.state !== 'SUBMITTED') {
            return res.status(409).json({ success: false, error: { code: 'REAL_SWIFT_SUBMISSION_REQUIRED', message: 'A real Alliance Cloud submission record is required before recording a receiving-bank credit advice.' } });
        }
        const alreadyRecordedForThisDistribution = currentStatus === 'RECEIVED' &&
            String(message.receivedBy || message.ReceivedBy || '') === networkActor;
        if (!alreadyRecordedForThisDistribution && currentStatus !== 'SENT') {
            return res.status(409).json({ success: false, error: { code: 'SWIFT_MESSAGE_NOT_SENT', message: `Only a SENT MT103 can receive a real bank response. Current status: ${currentStatus || 'UNKNOWN'}.` } });
        }
        if (!alreadyRecordedForThisDistribution) {
            const messageType = String(message.messageType || message.MessageType || '').trim().toUpperCase();
            if (messageType !== 'MT103') {
                return res.status(400).json({ success: false, error: { code: 'MT103_REQUIRED', message: 'Only an MT103 payment can be matched to an MT910 credit advice.' } });
            }
            const fin = await getAllianceCloudFinDistribution(distributionID);
            const incomingType = String(fin.messageType || '').toLowerCase();
            if (!incomingType.endsWith('.910')) {
                return res.status(400).json({ success: false, error: { code: 'MT910_REQUIRED', message: `Distribution ${distributionID} is ${incomingType || 'an unknown FIN type'}; this automatic receipt path accepts only MT910 credit advice.` } });
            }
            const swiftReference = String(message.swiftReference || message.SWIFTReference || '').trim();
            const relatedReference = String(fin.fields?.relatedReference || '').trim();
            const expectedSenderBic = String(message.receiverBic || message.receiverBIC || message.ReceiverBIC || '').trim().toUpperCase();
            const incomingSenderBic = String(fin.senderBic || '').trim().toUpperCase();
            const localReceiverBic12 = getSwiftTransportConfiguration().senderBic12;
            const incomingReceiverBic = String(fin.receiverBic || '').trim().toUpperCase();
            if (!swiftReference || relatedReference !== swiftReference || !BIC_RE.test(expectedSenderBic) ||
                !/^[A-Z0-9]{11}X$/.test(incomingSenderBic) || !incomingSenderBic.startsWith(expectedSenderBic) ||
                !/^[A-Z0-9]{11}X$/.test(localReceiverBic12) || incomingReceiverBic !== localReceiverBic12) {
                return res.status(400).json({ success: false, error: { code: 'SWIFT_RESPONSE_CORRELATION_FAILED', message: 'The MT910 reference, sending bank, or receiving BIC does not match this approved MT103 and this bank’s Alliance Cloud channel. No receipt was recorded and the distribution remains unacknowledged.' } });
            }
            const paymentID = String(message.linkedPaymentId || message.LinkedPaymentID || message.linkedPaymentID || '').trim();
            const paymentResult = paymentID
                ? await fabricService.queryChaincode('ReadPayment', [paymentID])
                : { success: false, error: 'MT103 has no canonical payment link.' };
            if (!paymentResult.success) {
                return res.status(400).json({ success: false, error: { code: 'CANONICAL_PAYMENT_REQUIRED', message: paymentResult.error || 'The MT103 has no readable canonical payment.' } });
            }
            const payment = unwrapChaincodeData(paymentResult);
            const exporterId = String(payment?.exporterId || payment?.ExporterID || payment?.exporterID || '').trim();
            const lcID = String(message.linkedLcId || message.LinkedLCID || message.linkedLCID || '').trim();
            const expectedAmount = Number(payment?.amount ?? payment?.Amount);
            const incomingAmount = Number(fin.fields?.amount);
            const expectedCurrency = String(payment?.currency || payment?.Currency || '').trim().toUpperCase();
            const incomingCurrency = String(fin.fields?.currency || '').trim().toUpperCase();
            if (!Number.isFinite(expectedAmount) || !Number.isFinite(incomingAmount) || Math.abs(expectedAmount - incomingAmount) > 0.01 ||
                !expectedCurrency || incomingCurrency !== expectedCurrency) {
                return res.status(400).json({ success: false, error: { code: 'SWIFT_RESPONSE_AMOUNT_MISMATCH', message: 'The MT910 credited amount or currency does not match the canonical payment. No receipt was recorded and the distribution remains unacknowledged.' } });
            }
            const receiveResult = await fabricService.invokeChaincode('ReceiveSWIFTMessage', [messageID, networkActor]);
            if (!receiveResult.success) {
                return res.status(400).json({ success: false, error: { code: 'SWIFT_RECEIVE_FAILED', message: receiveResult.error || 'Fabric rejected the real bank response.' } });
            }
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'RECEIVE_FROM_ALLIANCE_CLOUD',
                oldValue: 'SENT',
                newValue: 'RECEIVED',
                blockchainTxId: receiveResult.txId || undefined,
                metadata: {
                    provider: 'SWIFT_ALLIANCE_CLOUD',
                    distributionId: distributionID,
                    responseMessageType: incomingType,
                    responseSenderBic: incomingSenderBic,
                    responseReference: fin.fields?.reference || null,
                    relatedReference,
                    amount: incomingAmount,
                    currency: incomingCurrency,
                    receivedBy: actor,
                    blockchainTxId: receiveResult.txId || null,
                },
            }, `swift message ${messageID} real receiving-bank credit advice`);
            try {
                await notificationService.emitWorkflowEvent({
                    type: 'swift_received',
                    title: `Real SWIFT credit advice received for ${messageID}`,
                    message: `A real Alliance Cloud MT910 from ${incomingSenderBic} matched MT103 ${swiftReference} and the canonical payment. The bank recorded RECEIVED on Fabric; payment settlement remains a separate action.`,
                    entityType: 'swift',
                    entityId: messageID,
                    severity: 'success',
                    roles: ['BANKS', 'NBE', 'EXPORTER'],
                    exporterId: exporterId || undefined,
                    lcId: lcID || undefined,
                    paymentId: paymentID,
                    actionUrl: '/portals/banks?tab=swift-messages',
                    actionUrls: { BANKS: '/portals/banks?tab=swift-messages', NBE: '/portals/nbe?tab=contracts', EXPORTER: '/portals/exporter?tab=5' },
                });
            }
            catch (notificationError) {
                logger.error('[SWIFT] Real credit advice was recorded but notification delivery failed:', notificationError);
            }
        }
        try {
            await acknowledgeAllianceCloudDistribution(distributionID);
        }
        catch (ackError) {
            return res.status(502).json({
                success: false,
                error: {
                    code: 'SWIFT_RECEIVED_ACK_PENDING',
                    message: 'Fabric has recorded the correlated MT910 as RECEIVED, but Alliance Cloud has not confirmed its distribution ACK. Retry this same action; it will not create a second ledger receipt.',
                    details: { messageID, distributionId: distributionID, receivedBy: networkActor },
                },
            });
        }
        res.json({
            success: true,
            data: {
                messageID,
                status: 'RECEIVED',
                provider: 'SWIFT_ALLIANCE_CLOUD',
                distributionId: distributionID,
                responseMessageType: 'fin.910',
                distributionAcknowledged: true,
                receivedBy: networkActor,
                alreadyRecorded: alreadyRecordedForThisDistribution,
            },
        });
    }
    catch (error: any) {
        const status = error instanceof SwiftAllianceCloudError ? error.httpStatus : 500;
        res.status(status).json({ success: false, error: { code: error.code || 'SWIFT_REAL_RECEIPT_FAILED', message: error.message || 'Could not process the real Alliance Cloud response.' } });
    }
});
/**
 * POST /api/v1/swift/messages/:messageID/receive
 * Mark a message as received
 */
router.post('/messages/:messageID/receive', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [param('messageID').notEmpty()], validateRequest, async (req, res) => {
    try {
        const { messageID } = req.params;
        const user = req.user;
        const receivedBy = user?.sub || user?.userId || 'SYSTEM';
        logger.info('[SWIFT] Receiving message:', messageID);
        const result = await fabricService.invokeChaincode('ReceiveSWIFTMessage', [
            messageID,
            receivedBy,
        ]);
        if (result.success) {
            logger.info(`✅ SWIFT message received: ${messageID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'RECEIVE',
                newValue: 'RECEIVED',
                blockchainTxId: result.txId || undefined,
                metadata: { receivedBy, blockchainTxId: result.txId || null },
            }, `swift message ${messageID} receive`);
            // In-app notification (persisted feed + live WS broadcast).
            // SWIFT rows are not mirrored in Postgres, so resolve the
            // exporter audience from the ledger message itself (its
            // linkedLcId / linkedPaymentId, swift.go). Best-effort: a
            // failed ledger read falls back to the role-only rows and
            // never fails the receive.
            let swiftLcId;
            let swiftPaymentId;
            try {
                const msgResult = await fabricService.queryChaincode('ReadSWIFTMessage', [messageID]);
                const raw = msgResult?.data;
                const doc = typeof raw === 'string'
                    ? JSON.parse(raw)
                    : (raw?.data ?? raw);
                swiftLcId = doc?.linkedLcId || doc?.linkedLCID || undefined;
                swiftPaymentId = doc?.linkedPaymentId || doc?.linkedPaymentID || undefined;
            }
            catch (lookupError) {
                logger.warn(`[SWIFT] Could not read message ${messageID} for notification audience (role-only notification):`, lookupError);
            }
            await notificationService.emitWorkflowEvent({
                type: 'swift_received',
                title: `SWIFT receipt recorded for ${messageID}`,
                message: `The bank recorded receipt of ${messageID} on Fabric after receiving the external bank acknowledgment.`,
                entityType: 'swift', entityId: messageID, severity: 'info',
                roles: ['BANKS', 'NBE'], lcId: swiftLcId, paymentId: swiftPaymentId,
                actionUrl: '/portals/banks?tab=swift-messages',
                actionUrls: { BANKS: '/portals/banks?tab=swift-messages', NBE: '/portals/nbe?tab=contracts', EXPORTER: '/portals/exporter?tab=5' },
            });
            res.json({
                success: true,
                data: { messageID, status: 'RECEIVED' },
                txId: result.txId,
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: { code: 'RECEIVE_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error receiving message:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * POST /api/v1/swift/messages/:messageID/process
 * Process a received message
 */
router.post('/messages/:messageID/process', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [param('messageID').notEmpty()], validateRequest, async (req, res) => {
    try {
        const { messageID } = req.params;
        const user = req.user;
        const processedBy = user?.sub || user?.userId || 'SYSTEM';
        const result = await fabricService.invokeChaincode('ProcessSWIFTMessage', [
            messageID,
            processedBy,
        ]);
        if (result.success) {
            logger.info(`✅ SWIFT message processed: ${messageID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'PROCESS',
                newValue: 'PROCESSING',
                blockchainTxId: result.txId || undefined,
                metadata: { processedBy, blockchainTxId: result.txId || null },
            }, `swift message ${messageID} process`);
            // In-app notification (persisted feed + live WS broadcast).
            // SWIFT processing previously emitted nothing (only receive
            // did). Role-only, like the other SWIFT lifecycle emits.
            await notificationService.emitWorkflowEvent({
                type: 'swift_processed',
                title: `SWIFT message ${messageID} processing`,
                message: `SWIFT message ${messageID} moved to processing.`,
                entityType: 'swift', entityId: messageID, severity: 'info',
                roles: ['BANKS', 'NBE'],
                actionUrl: '/portals/banks?tab=swift-messages',
                actionUrls: { BANKS: '/portals/banks?tab=swift-messages', NBE: '/portals/nbe?tab=contracts' },
            });
            res.json({
                success: true,
                data: { messageID, status: 'PROCESSING' },
                txId: result.txId,
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: { code: 'PROCESS_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error processing message:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * POST /api/v1/swift/messages/:messageID/settle
 * Mark a message as settled
 */
router.post('/messages/:messageID/settle', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [param('messageID').notEmpty()], validateRequest, async (req, res) => {
    try {
        const { messageID } = req.params;
        const result = await fabricService.invokeChaincode('SettleSWIFTMessage', [messageID]);
        if (result.success) {
            logger.info(`✅ SWIFT message settled: ${messageID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'SETTLE',
                newValue: 'SETTLED',
                blockchainTxId: result.txId || undefined,
                metadata: { blockchainTxId: result.txId || null },
            }, `swift message ${messageID} settle`);
            // In-app notification (persisted feed + live WS broadcast).
            // SWIFT settlement previously emitted nothing (only receive
            // did). Role-only, like the other SWIFT lifecycle emits.
            await notificationService.emitWorkflowEvent({
                type: 'swift_settled',
                title: `SWIFT settlement recorded for ${messageID}`,
                message: `The bank recorded ${messageID} as settled. The linked payment and LC settlement is a separate Payment Release action.`,
                entityType: 'swift', entityId: messageID, severity: 'success',
                roles: ['BANKS', 'NBE'],
                actionUrl: '/portals/banks?tab=swift-messages',
                actionUrls: { BANKS: '/portals/banks?tab=swift-messages', NBE: '/portals/nbe?tab=contracts' },
            });
            res.json({
                success: true,
                data: { messageID, status: 'SETTLED' },
                txId: result.txId,
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: { code: 'SETTLE_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error settling message:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * POST /api/v1/swift/messages/:messageID/reject
 * Reject a message with reason
 */
router.post('/messages/:messageID/reject', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [
    param('messageID').notEmpty(),
    body('reason').notEmpty().withMessage('Rejection reason is required'),
], validateRequest, async (req, res) => {
    try {
        const { messageID } = req.params;
        const { reason, errorCode } = req.body;
        const result = await fabricService.invokeChaincode('RejectSWIFTMessage', [
            messageID,
            reason,
            errorCode || 'G99',
        ]);
        if (result.success) {
            logger.info(`✅ SWIFT message rejected: ${messageID}`);
            // Audit: no SWIFT route wrote an audit_trail row — the
            // messages live on the ledger only (no PG mirror).
            // Best-effort — a failed audit write must not fail the move.
            await logAuditBestEffort(req, {
                entityType: 'SWIFT_MESSAGE',
                entityId: messageID,
                action: 'REJECT',
                newValue: 'REJECTED',
                blockchainTxId: result.txId || undefined,
                metadata: { reason, errorCode, blockchainTxId: result.txId || null },
            }, `swift message ${messageID} reject`);
            // In-app notification (persisted feed + live WS broadcast).
            // SWIFT rejection previously emitted nothing (only receive
            // did). Role-only, like the other SWIFT lifecycle emits.
            await notificationService.emitWorkflowEvent({
                type: 'swift_rejected',
                title: `SWIFT message ${messageID} rejected`,
                message: `SWIFT message ${messageID} was rejected: ${reason}`,
                entityType: 'swift', entityId: messageID, severity: 'warning',
                roles: ['BANKS', 'NBE'],
                actionUrl: '/portals/banks?tab=swift-messages',
                actionUrls: { BANKS: '/portals/banks?tab=swift-messages', NBE: '/portals/nbe?tab=contracts' },
            });
            res.json({
                success: true,
                data: { messageID, status: 'REJECTED', reason },
                txId: result.txId,
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: { code: 'REJECT_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error rejecting message:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * GET /api/v1/swift/messages/:messageID
 * Get SWIFT message details
 */
router.get('/messages/:messageID', authMiddleware, [param('messageID').notEmpty()], validateRequest, async (req, res) => {
    try {
        const { messageID } = req.params;
        const result = await fabricService.queryChaincode('ReadSWIFTMessage', [messageID]);
        if (result.success) {
            res.json({
                success: true,
                data: result.data,
                timestamp: new Date().toISOString(),
            });
        }
        else {
            res.status(404).json({
                success: false,
                error: { code: 'MESSAGE_NOT_FOUND', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error reading message:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/** Read the real Fabric history and QSCC proof for a SWIFT message key. */
router.get('/messages/:messageID/ledger-proof', authMiddleware, [param('messageID').notEmpty()], validateRequest, async (req, res) => {
    try {
        const messageID = String(req.params.messageID).trim();
        const historyKeys = Array.from(new Set([
            messageID.startsWith('SWIFT_') ? messageID : `SWIFT_${messageID}`,
            messageID,
        ]));
        let historyResult: any = null;
        for (const historyKey of historyKeys) {
            historyResult = await fabricService.queryChaincode('GetHistory', [historyKey]);
            if (historyResult.success && Array.isArray(historyResult.data) && historyResult.data.length > 0)
                break;
        }
        if (!historyResult.success) {
            return res.status(503).json({
                success: false,
                error: { code: 'LEDGER_HISTORY_UNAVAILABLE', message: historyResult.error || 'Could not read Fabric history' },
            });
        }
        const entries = Array.isArray(historyResult.data) ? historyResult.data : [];
        const events = await Promise.all(entries.map(async (entry) => {
            const txId = entry.TxId || entry.txId;
            const transaction = txId ? await fabricService.getTransactionDetails(txId).catch(() => null) : null;
            const cryptographicallyVerified = !!transaction &&
                transaction.validationStatus === 'VALID' &&
                transaction.creator?.signatureValid === true &&
                transaction.creator?.certificateTrustStatus === 'TRUSTED_BY_CONFIGURED_MSP_ROOT' &&
                transaction.endorsers?.length > 0 &&
                transaction.endorsers.every((endorser) => endorser.signatureValid === true &&
                    endorser.certificateTrustStatus === 'TRUSTED_BY_CONFIGURED_MSP_ROOT');
            return {
                txId: txId || null,
                timestamp: entry.Timestamp || entry.timestamp || transaction?.timestamp || null,
                isDelete: Boolean(entry.IsDelete ?? entry.isDelete),
                state: entry.Value ?? entry.value ?? null,
                transaction,
                cryptographicallyVerified,
            };
        }));
        return res.json({
            success: true,
            data: {
                channelId: process.env.FABRIC_CHANNEL_NAME || 'coffeechannel',
                messageId: req.params.messageID,
                events,
                verified: events.length > 0 && events.every((event) => event.cryptographicallyVerified),
            },
            timestamp: new Date().toISOString(),
        });
    }
    catch (error: any) {
        logger.error('[SWIFT] Error retrieving Fabric ledger proof:', error);
        return res.status(500).json({
            success: false,
            error: { code: 'LEDGER_PROOF_ERROR', message: error.message || 'Failed to retrieve ledger proof' },
        });
    }
});
/**
 * GET /api/v1/swift/messages
 * Get all SWIFT messages or filter by query parameters
 */
router.get('/messages', authMiddleware, async (req, res) => {
    try {
        // LEG3 M-9: startDate/endDate were accepted by the NBE
        // SWIFTMonitoring UI (YYYY-MM-DD) but never read here — the
        // date-range filter was dead server-side.
        const { type, status, lcId, paymentId, reference, bic, direction, startDate, endDate } = (req.query as any);
        let result;
        if (type) {
            result = await fabricService.queryChaincode('QuerySWIFTMessagesByType', [type]);
        }
        else if (status) {
            result = await fabricService.queryChaincode('QuerySWIFTMessagesByStatus', [status]);
        }
        else if (lcId) {
            result = await fabricService.queryChaincode('QuerySWIFTMessagesByLC', [lcId]);
        }
        else if (paymentId) {
            result = await fabricService.queryChaincode('QuerySWIFTMessagesByPayment', [paymentId]);
        }
        else if (reference) {
            result = await fabricService.queryChaincode('QuerySWIFTMessagesByReference', [reference]);
        }
        else if (bic) {
            result = await fabricService.queryChaincode('QuerySWIFTMessagesByBIC', [
                bic,
                direction || 'ALL',
            ]);
        }
        else {
            // Use CouchDB direct query (instant, no Fabric SDK timeout)
            const { CouchDBDirectService } = require('../services/couchDBDirectService');
            const couchDBService = new CouchDBDirectService();
            try {
                const messages = await couchDBService.queryAllSWIFTMessages();
                result = { success: true, data: messages };
                logger.info(`[SWIFT] ✅ Fetched ${messages.length} SWIFT messages from CouchDB (direct query)`);
            }
            catch (couchErr) {
                logger.warn('[SWIFT] CouchDB direct query failed, trying Fabric SDK...', couchErr);
                result = await fabricService.queryChaincode('QueryAllSWIFTMessages', []);
            }
        }
        if (result.success) {
            // LEG3 M-9: apply the NBE date-range filter server-side. The
            // filter is inclusive on both ends (a bare YYYY-MM-DD covers
            // the whole day); rows without a parseable createdAt are kept
            // when no range is given and dropped when a range is given.
            let messages = Array.isArray(result.data) ? result.data : [];
            if (startDate || endDate) {
                const start = startDate ? new Date(`${startDate}T00:00:00.000Z`).getTime() : NaN;
                const end = endDate ? new Date(`${endDate}T23:59:59.999Z`).getTime() : NaN;
                messages = messages.filter((m) => {
                    const created = new Date(m.createdAt || m.CreatedAt || m.created_at || '').getTime();
                    if (Number.isNaN(created))
                        return false;
                    if (!Number.isNaN(start) && created < start)
                        return false;
                    if (!Number.isNaN(end) && created > end)
                        return false;
                    return true;
                });
            }
            // Enrich the ledger list with explicit transport evidence. If the
            // optional DB mirror is unavailable, keep the canonical Fabric list
            // available and show an honest unknown/manual classification.
            try {
                const ids = messages.map((item) => String(item.messageId || item.MessageID || item.messageID || '').trim()).filter(Boolean);
                const transmissionRows = await getTransmissionRecords(ids);
                const transmissionById = new Map<string, any>(transmissionRows.map((row) => [String(row.message_id), row]));
                messages = messages.map((item) => {
                    const id = String(item.messageId || item.MessageID || item.messageID || '').trim();
                    const record = transmissionById.get(id);
                    const sentBy = String(item.sentBy || item.SentBy || '');
                    const simulated = sentBy.startsWith('SIMULATED_SENDING_BANK:') || String(item.receivedBy || item.ReceivedBy || '').startsWith('SIMULATED_BUYER_BANK:');
                    return {
                        ...item,
                        transportMode: record ? 'alliance-cloud' : simulated ? 'mock' : 'manual',
                        networkTransmission: record ? {
                            provider: record.provider,
                            environment: record.environment,
                            senderReference: record.sender_reference,
                            uetr: record.uetr || undefined,
                            distributionId: record.distribution_id,
                            state: record.state,
                            responseStatus: record.response_status,
                            responseSummary: record.response_summary,
                            submittedAt: record.submitted_at,
                        } : null,
                        simulatedTransport: simulated,
                    };
                });
            }
            catch (mirrorError: any) {
                logger.warn('[SWIFT] Network transport evidence could not be joined to the ledger list:', mirrorError?.message || mirrorError);
            }
            res.json({
                success: true,
                data: messages,
                count: messages.length,
                timestamp: new Date().toISOString(),
            });
        }
        else {
            res.status(500).json({
                success: false,
                error: { code: 'QUERY_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error querying messages:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * GET /api/v1/swift/statistics
 * Get SWIFT message statistics
 */
router.get('/statistics', authMiddleware, async (req, res) => {
    try {
        const result = await fabricService.queryChaincode('GetSWIFTMessageStatistics', []);
        if (result.success) {
            res.json({
                success: true,
                data: result.data,
                timestamp: new Date().toISOString(),
            });
        }
        else {
            res.status(500).json({
                success: false,
                error: { code: 'STATISTICS_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error getting statistics:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * POST /api/v1/swift/messages/:messageID/validate
 * Validate message before sending
 */
router.post('/messages/:messageID/validate', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [param('messageID').notEmpty()], validateRequest, async (req, res) => {
    try {
        const { messageID } = req.params;
        const result = await fabricService.queryChaincode('ValidateSWIFTMessageComplete', [messageID]);
        if (result.success) {
            // Fabric returns the Go struct as {isValid, errors}; older chaincode
            // packages returned a tuple, so keep compatibility while treating an
            // unrecognised payload as a validation failure instead of false success.
            const raw = result.data?.data ?? result.data;
            const validation = Array.isArray(raw)
                ? { isValid: raw[0], errors: raw[1] }
                : raw;
            const isValid = validation?.isValid === true;
            const errors = Array.isArray(validation?.errors)
                ? validation.errors.filter((error) => typeof error === 'string')
                : isValid ? [] : ['The ledger returned an unreadable validation result. Refresh and try again.'];
            res.json({
                success: true,
                data: {
                    messageID,
                    isValid,
                    errors,
                    validated: new Date().toISOString(),
                },
            });
        }
        else {
            res.status(400).json({
                success: false,
                error: { code: 'VALIDATION_FAILED', message: result.error },
            });
        }
    }
    catch (error: any) {
        logger.error('[SWIFT] Error validating message:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * POST /api/v1/swift/messages/:messageID/simulate-buyer-bank-response
 * Simulate only the external buyer-bank acknowledgement after a real send.
 * Processing, MT103 settlement, and canonical payment settlement remain
 * separate bank actions.
 */
router.post('/messages/:messageID/simulate-buyer-bank-response', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [param('messageID').notEmpty()], validateRequest, async (req, res) => {
    try {
        if (process.env.NODE_ENV === 'production' && process.env.SWIFT_SIMULATION_ENABLED !== 'true') {
            return res.status(403).json({
                success: false,
                error: { code: 'SWIFT_SIMULATION_DISABLED', message: 'Buyer-bank response simulation is disabled in production.' },
            });
        }
        const messageID = String(req.params.messageID).trim();
        const messageResult = await fabricService.queryChaincode('ReadSWIFTMessage', [messageID]);
        if (!messageResult.success) {
            return res.status(404).json({
                success: false,
                error: { code: 'SWIFT_MESSAGE_NOT_FOUND', message: messageResult.error || `SWIFT message ${messageID} was not found on Fabric.` },
            });
        }
        const message = unwrapChaincodeData(messageResult);
        const ledgerMessageID = String(message?.messageId || message?.MessageID || message?.messageID || '').trim();
        if (!message || ledgerMessageID !== messageID) {
            return res.status(502).json({
                success: false,
                error: { code: 'SWIFT_MESSAGE_UNREADABLE', message: 'Fabric returned an unreadable MT103 record. No response was simulated.' },
            });
        }
        const messageType = String(message.messageType || message.MessageType || '').trim().toUpperCase();
        const messageStatus = String(message.status || message.Status || '').trim().toUpperCase();
        if (messageType !== 'MT103') {
            return res.status(400).json({
                success: false,
                error: { code: 'MT103_REQUIRED', message: 'Only MT103 payment messages can receive a simulated buyer-bank response.' },
            });
        }
        if (messageStatus !== 'SENT') {
            return res.status(409).json({
                success: false,
                error: { code: 'SWIFT_MESSAGE_NOT_SENT', message: `A buyer-bank response can be recorded only after the bank records SENT. Current status: ${messageStatus || 'UNKNOWN'}.` },
            });
        }
        // Use the ledger's full MT103 validation so the simulated counterparty
        // never positively acknowledges an incomplete or mislinked payment.
        const validationResult = await fabricService.queryChaincode('ValidateSWIFTMessageComplete', [messageID]);
        if (!validationResult.success) {
            return res.status(503).json({
                success: false,
                error: { code: 'SWIFT_VALIDATION_UNAVAILABLE', message: validationResult.error || 'Could not validate the MT103 and its linked payment.' },
            });
        }
        const validation = unwrapChaincodeData(validationResult);
        if (validation?.isValid !== true) {
            const errors = Array.isArray(validation?.errors) ? validation.errors.filter((value) => typeof value === 'string') : [];
            return res.status(400).json({
                success: false,
                error: { code: 'SWIFT_MESSAGE_INVALID', message: errors.length ? errors.join('; ') : 'The ledger could not validate this MT103.', details: errors },
            });
        }
        const paymentID = String(message.linkedPaymentId || message.LinkedPaymentID || message.linkedPaymentID || '').trim();
        const lcID = String(message.linkedLcId || message.LinkedLCID || message.linkedLCID || '').trim();
        const paymentResult = paymentID
            ? await fabricService.queryChaincode('ReadPayment', [paymentID])
            : { success: false, error: 'The MT103 has no canonical payment link.' };
        if (!paymentResult.success) {
            return res.status(400).json({
                success: false,
                error: { code: 'CANONICAL_PAYMENT_REQUIRED', message: paymentResult.error || 'The MT103 must link to its canonical payment.' },
            });
        }
        const payment = unwrapChaincodeData(paymentResult);
        const canonicalPaymentID = String(payment?.paymentId || payment?.PaymentID || payment?.paymentID || '').trim();
        const paymentExporterId = String(payment?.exporterId || payment?.ExporterID || payment?.exporterID || '').trim();
        const paymentLCID = String(payment?.lcId || payment?.LCID || payment?.lcID || '').trim();
        const paymentCurrency = String(payment?.currency || payment?.Currency || '').trim().toUpperCase();
        const messageCurrency = String(message.currency || message.Currency || '').trim().toUpperCase();
        const paymentAmount = Number(payment?.amount ?? payment?.Amount);
        const messageAmount = Number(message.amount ?? message.Amount);
        const paymentBeneficiary = String(payment?.beneficiaryName || payment?.BeneficiaryName || paymentExporterId).trim();
        const messageBeneficiary = String(message.beneficiary || message.Beneficiary || '').trim();
        const paymentAccount = String(payment?.beneficiaryAccount || payment?.BeneficiaryAccount || '').trim();
        const messageAccount = String(message.beneficiaryAccount || message.BeneficiaryAccount || '').trim();
        const paymentReceiverBIC = String(payment?.receivingBankBic || payment?.ReceivingBankBIC || '').trim().toUpperCase();
        const paymentSenderBIC = String(payment?.payingBankBic || payment?.PayingBankBIC || '').trim().toUpperCase();
        const receiverBIC = String(message.receiverBic || message.ReceiverBIC || message.receiverBIC || '').trim().toUpperCase();
        const senderBIC = String(message.senderBic || message.SenderBIC || '').trim().toUpperCase();
        if (!paymentExporterId || canonicalPaymentID !== paymentID || paymentLCID !== lcID ||
            !Number.isFinite(messageAmount) || !Number.isFinite(paymentAmount) || Math.abs(messageAmount - paymentAmount) > 0.01 ||
            messageCurrency !== paymentCurrency || !paymentReceiverBIC || receiverBIC !== paymentReceiverBIC ||
            !paymentBeneficiary || messageBeneficiary.toLowerCase() !== paymentBeneficiary.toLowerCase() ||
            !paymentAccount || messageAccount !== paymentAccount || !BIC_RE.test(senderBIC) ||
            (paymentSenderBIC !== '' && senderBIC !== paymentSenderBIC) || !BIC_RE.test(receiverBIC)) {
            return res.status(400).json({
                success: false,
                error: { code: 'MT103_COUNTERPARTY_DATA_MISMATCH', message: 'The buyer bank will not acknowledge this message because its payment, LC, amount, currency, beneficiary, account, or BIC details do not match the canonical ledger records.' },
            });
        }
        const simulatedActor = `SIMULATED_BUYER_BANK:${receiverBIC}`;
        const swiftReference = String(message.swiftReference || message.SWIFTReference || '').trim();
        const result = await fabricService.invokeChaincode('ReceiveSWIFTMessage', [messageID, simulatedActor]);
        if (!result.success) {
            return res.status(400).json({
                success: false,
                error: { code: 'SIMULATED_RESPONSE_FAILED', message: result.error || 'The ledger rejected the simulated buyer-bank acknowledgement.' },
            });
        }
        await logAuditBestEffort(req, {
            entityType: 'SWIFT_MESSAGE',
            entityId: messageID,
            action: 'SIMULATE_BUYER_BANK_RESPONSE',
            oldValue: 'SENT',
            newValue: 'RECEIVED',
            blockchainTxId: result.txId || undefined,
            metadata: { simulated: true, response: 'ACKNOWLEDGED', simulatedBuyerBankBIC: receiverBIC, paymentID, lcID, swiftReference, blockchainTxId: result.txId || null },
        }, `swift message ${messageID} buyer-bank acknowledgement simulated`);
        let notificationRows: any[] = [];
        try {
            notificationRows = await notificationService.emitWorkflowEvent({
                type: 'swift_buyer_bank_response_simulated',
                title: `Simulated buyer-bank acknowledgement for ${messageID}`,
                message: `Buyer bank ${receiverBIC} returned a simulated positive acknowledgement for MT103 ${swiftReference}, payment ${paymentID} (${messageCurrency} ${messageAmount.toLocaleString()}). The message is now RECEIVED. This is not a SWIFT network receipt or proof that funds have settled.`,
                entityType: 'swift',
                entityId: messageID,
                severity: 'warning',
                roles: ['BANKS', 'NBE', 'EXPORTER'],
                exporterId: paymentExporterId,
                lcId: lcID || undefined,
                paymentId: paymentID,
                actionUrl: '/portals/banks?tab=4',
                actionUrls: { BANKS: '/portals/banks?tab=4', NBE: '/portals/nbe?tab=contracts', EXPORTER: '/portals/exporter?tab=5' },
            });
        }
        catch (notificationError) {
            logger.error('[SWIFT] Buyer-bank acknowledgement recorded but workflow notification failed:', notificationError);
        }
        const exporterNotified = Array.isArray(notificationRows) && notificationRows.some((row) => row.role === 'EXPORTER' && row.exporterId === paymentExporterId);
        res.json({
            success: true,
            data: {
                messageID, paymentID, lcID, status: 'RECEIVED', previousStatus: 'SENT',
                simulated: true, response: 'ACKNOWLEDGED', simulatedBuyerBankBIC: receiverBIC,
                receivedBy: simulatedActor, swiftReference, amount: messageAmount, currency: messageCurrency,
                exporterNotified, txId: result.txId,
            },
        });
    }
    catch (error: any) {
        logger.error('[SWIFT] Error simulating buyer-bank response:', error);
        res.status(500).json({
            success: false,
            error: { code: 'SIMULATED_RESPONSE_FAILED', message: error.message || 'Could not record the simulated buyer-bank acknowledgement.' },
        });
    }
});
/**
 * GET /api/v1/swift
 * Base SWIFT route - Get overview/dashboard
 */
router.get('/', authMiddleware, async (req, res) => {
    try {
        // Get SWIFT statistics and recent messages
        const statsResult = await fabricService.queryChaincode('GetSWIFTMessageStatistics', []);
        // Get recent messages (limit to 10)
        const { CouchDBDirectService } = require('../services/couchDBDirectService');
        const couchDBService = new CouchDBDirectService();
        let recentMessages: any[] = [];
        try {
            const allMessages = await couchDBService.queryAllSWIFTMessages();
            recentMessages = allMessages.slice(0, 10);
        }
        catch (couchErr) {
            logger.warn('[SWIFT] CouchDB query failed for recent messages, using Fabric...', couchErr);
            const messagesResult = await fabricService.queryChaincode('QueryAllSWIFTMessages', []);
            if (messagesResult.success) {
                recentMessages = (messagesResult.data || []).slice(0, 10);
            }
        }
        res.json({
            success: true,
            data: {
                statistics: statsResult.success ? statsResult.data : {},
                recentMessages,
                overview: {
                    totalMessages: statsResult.data?.total || 0,
                    pendingApproval: statsResult.data?.pendingApproval || 0,
                    sent: statsResult.data?.sent || 0,
                    received: statsResult.data?.received || 0,
                }
            },
            timestamp: new Date().toISOString(),
        });
    }
    catch (error: any) {
        logger.error('[SWIFT] Error fetching overview:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * GET /api/v1/swift/analytics
 * Get SWIFT analytics data
 */
router.get('/analytics', authMiddleware, async (req, res) => {
    try {
        const { dateFrom, dateTo, messageType, bic } = (req.query as any);
        // Get all messages for analytics
        const { CouchDBDirectService } = require('../services/couchDBDirectService');
        const couchDBService = new CouchDBDirectService();
        let messages: any[] = [];
        try {
            messages = await couchDBService.queryAllSWIFTMessages();
        }
        catch (couchErr) {
            logger.warn('[SWIFT] CouchDB query failed for analytics, using Fabric...', couchErr);
            const result = await fabricService.queryChaincode('QueryAllSWIFTMessages', []);
            if (result.success) {
                messages = result.data || [];
            }
        }
        // Filter by date range if provided
        if (dateFrom || dateTo) {
            messages = messages.filter((msg) => {
                const msgDate = new Date(msg.createdAt || msg.timestamp);
                if (dateFrom && msgDate < new Date(dateFrom))
                    return false;
                if (dateTo && msgDate > new Date(dateTo))
                    return false;
                return true;
            });
        }
        // Filter by message type if provided
        if (messageType) {
            messages = messages.filter((msg) => msg.messageType === messageType);
        }
        // Filter by BIC if provided
        if (bic) {
            messages = messages.filter((msg) => msg.senderBIC === bic || msg.receiverBIC === bic);
        }
        // Calculate analytics
        const byType = messages.reduce((acc, msg) => {
            const type = msg.messageType || 'UNKNOWN';
            acc[type] = (acc[type] || 0) + 1;
            return acc;
        }, {});
        const byStatus = messages.reduce((acc, msg) => {
            const status = msg.status || 'UNKNOWN';
            acc[status] = (acc[status] || 0) + 1;
            return acc;
        }, {});
        const byCurrency = messages.reduce((acc, msg) => {
            const currency = msg.currency || 'USD';
            const amount = parseFloat(msg.amount || '0');
            if (!acc[currency])
                acc[currency] = { count: 0, total: 0 };
            acc[currency].count++;
            acc[currency].total += amount;
            return acc;
        }, {});
        res.json({
            success: true,
            data: {
                total: messages.length,
                byType,
                byStatus,
                byCurrency,
                filters: { dateFrom, dateTo, messageType, bic }
            },
            timestamp: new Date().toISOString(),
        });
    }
    catch (error: any) {
        logger.error('[SWIFT] Error fetching analytics:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * GET /api/v1/swift/compliance
 * Get SWIFT compliance dashboard data
 */
router.get('/compliance', authMiddleware, async (req, res) => {
    try {
        const { status, dateFrom, dateTo } = (req.query as any);
        // Get all messages for compliance review
        const { CouchDBDirectService } = require('../services/couchDBDirectService');
        const couchDBService = new CouchDBDirectService();
        let messages: any[] = [];
        try {
            messages = await couchDBService.queryAllSWIFTMessages();
        }
        catch (couchErr) {
            logger.warn('[SWIFT] CouchDB query failed for compliance, using Fabric...', couchErr);
            const result = await fabricService.queryChaincode('QueryAllSWIFTMessages', []);
            if (result.success) {
                messages = result.data || [];
            }
        }
        // Filter by status if provided
        if (status) {
            messages = messages.filter((msg) => msg.status === status);
        }
        // Filter by date range if provided
        if (dateFrom || dateTo) {
            messages = messages.filter((msg) => {
                const msgDate = new Date(msg.createdAt || msg.timestamp);
                if (dateFrom && msgDate < new Date(dateFrom))
                    return false;
                if (dateTo && msgDate > new Date(dateTo))
                    return false;
                return true;
            });
        }
        // Calculate compliance metrics
        const pendingApproval = messages.filter((msg) => msg.status === 'PENDING_NBE_APPROVAL').length;
        const nbeApproved = messages.filter((msg) => msg.status === 'NBE_APPROVED').length;
        const rejected = messages.filter((msg) => msg.status === 'REJECTED').length;
        const flagged = messages.filter((msg) => msg.amlCheck === 'FLAGGED' || msg.sanctionScreening === 'FLAGGED').length;
        // High-value transactions (>$100k)
        const highValue = messages.filter((msg) => parseFloat(msg.amount || '0') > 100000).length;
        res.json({
            success: true,
            data: {
                total: messages.length,
                pendingApproval,
                nbeApproved,
                rejected,
                flagged,
                highValue,
                complianceRate: messages.length > 0
                    ? ((nbeApproved / messages.length) * 100).toFixed(2) + '%'
                    : '0%',
                messages: messages.slice(0, 50), // Return first 50 for display
                filters: { status, dateFrom, dateTo }
            },
            timestamp: new Date().toISOString(),
        });
    }
    catch (error: any) {
        logger.error('[SWIFT] Error fetching compliance data:', error);
        res.status(500).json({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: error.message },
        });
    }
});
/**
 * Correct a mismatched MT103 sender against the canonical buyer-bank details.
 * Mock records may be corrected directly; manual records require an officer's
 * attestation that no external transmission occurred. Fabric records an
 * auditable local transaction; this route never sends a SWIFT message.
 */
router.post('/messages/:messageID/correct-simulated-sender-bic', authMiddleware, requireRole('BANKS', 'BANK_ADMIN', 'BANK_APPROVER'), [
    param('messageID').notEmpty(),
    body('reason').isString().trim().isLength({ min: 10, max: 500 }),
], validateRequest, async (req, res) => {
    try {
        if (process.env.NODE_ENV === 'production' && process.env.SWIFT_SIMULATION_ENABLED !== 'true') {
            return res.status(403).json({ success: false, error: { code: 'SWIFT_SIMULATION_DISABLED', message: 'Mock-only MT103 correction is disabled in production.' } });
        }
        const messageID = String(req.params.messageID).trim();
        const messageResult = await fabricService.queryChaincode('ReadSWIFTMessage', [messageID]);
        if (!messageResult.success) {
            return res.status(404).json({ success: false, error: { code: 'SWIFT_MESSAGE_NOT_FOUND', message: messageResult.error || `MT103 ${messageID} was not found.` } });
        }
        const message = unwrapChaincodeData(messageResult);
        const status = String(message?.status || message?.Status || '').toUpperCase();
        const type = String(message?.messageType || message?.MessageType || '').toUpperCase();
        const sentBy = String(message?.sentBy || message?.SentBy || '');
        const receivedBy = String(message?.receivedBy || message?.ReceivedBy || '');
        const processedBy = String(message?.processedBy || message?.ProcessedBy || '');
        const mockSend = sentBy.startsWith('SIMULATED_SENDING_BANK:');
        const legacyFullSimulation = receivedBy.startsWith('SIMULATED_BUYER_BANK:') &&
            processedBy.startsWith('SIMULATED_BANK_PROCESSOR:');
        const noExternalTransmissionAttested = req.body?.noExternalTransmissionAttested === true;
        if (type !== 'MT103' || status !== 'SETTLED' ||
            (!mockSend && !legacyFullSimulation && !noExternalTransmissionAttested)) {
            return res.status(409).json({ success: false, error: { code: 'SIMULATED_MT103_CORRECTION_NOT_ALLOWED', message: 'Only a mock MT103 or a manually recorded MT103 with an authorized bank officer’s explicit no-external-transmission attestation can be corrected.' } });
        }
        // Never alter the sender after a real Alliance Cloud submission. For
        // legacy full simulations, the explicit Fabric simulation actors are
        // required above; an external transmission mirror is an additional
        // hard stop. If that mirror cannot be checked, fail closed.
        let transmission: any;
        try {
            transmission = await getTransmissionRecord(messageID);
        } catch (lookupError: any) {
            logger.error('[SWIFT] Could not confirm transmission history before mock correction:', lookupError);
            return res.status(503).json({ success: false, error: { code: 'SWIFT_TRANSMISSION_LOOKUP_FAILED', message: 'Could not verify whether this MT103 was transmitted through Alliance Cloud. No correction was made.' } });
        }
        if (transmission) {
            return res.status(409).json({ success: false, error: { code: 'EXTERNAL_TRANSMISSION_EXISTS', message: 'An Alliance Cloud transmission exists for this MT103. Correct it through the bank SWIFT amendment or cancellation process.' } });
        }
        const paymentID = String(message.linkedPaymentId || message.LinkedPaymentID || message.linkedPaymentID || '').trim();
        const lcID = String(message.linkedLcId || message.LinkedLCID || message.linkedLCID || '').trim();
        const paymentResult = paymentID ? await fabricService.queryChaincode('ReadPayment', [paymentID]) : null;
        if (!paymentResult?.success || !paymentResult.data) {
            return res.status(409).json({ success: false, error: { code: 'CANONICAL_PAYMENT_REQUIRED', message: 'The MT103 must link to its canonical payment before correction.' } });
        }
        const payment = unwrapChaincodeData(paymentResult);
        const paymentLCID = String(payment?.lcId || payment?.LCID || payment?.lcID || '').trim();
        const paymentStatus = String(payment?.status || payment?.Status || '').toUpperCase();
        const backLink = String(payment?.linkedSwiftMessageId || payment?.LinkedSWIFTMessageID || payment?.linkedSWIFTMessageID || '').trim();
        if (paymentLCID !== lcID || backLink !== messageID || !['VERIFIED', 'SWIFT_RECEIVED'].includes(paymentStatus)) {
            return res.status(409).json({ success: false, error: { code: 'PAYMENT_LINK_MISMATCH', message: 'The payment must remain linked to this MT103 and LC and await canonical settlement.' } });
        }
        const contractID = String(payment?.contractId || payment?.ContractID || '').trim();
        const contractResult = contractID ? await fabricService.queryChaincode('ReadSalesContract', [contractID]) : null;
        const lcResult = lcID ? await fabricService.queryChaincode('ReadLC', [lcID]) : null;
        if (!contractResult?.success || !contractResult.data || !lcResult?.success || !lcResult.data) {
            return res.status(503).json({ success: false, error: { code: 'BANK_TERMS_UNAVAILABLE', message: 'The linked contract and LC bank details could not be read from Fabric.' } });
        }
        const contract = unwrapChaincodeData(contractResult);
        const lc = unwrapChaincodeData(lcResult);
        const buyerBank = String(contract?.buyerBank || contract?.BuyerBank || '').trim();
        const issuingBank = String(lc?.issuingBank || lc?.IssuingBank || '').trim();
        const receivingBank = String(payment?.receivingBank || payment?.ReceivingBank || '').trim();
        const payingBank = buyerBank || issuingBank;
        if (!payingBank || (buyerBank && issuingBank && normalizeBankNameForComparison(buyerBank) !== normalizeBankNameForComparison(issuingBank)) ||
            !receivingBank || normalizeBankNameForComparison(payingBank) === normalizeBankNameForComparison(receivingBank)) {
            return res.status(409).json({ success: false, error: { code: 'BANK_COUNTERPARTIES_INVALID', message: 'The linked contract and LC must identify different buyer paying and exporter receiving banks.' } });
        }
        const expectedSenderBIC = getBankBICByName(payingBank);
        if (!expectedSenderBIC) {
            return res.status(409).json({ success: false, error: { code: 'PAYING_BANK_BIC_UNAVAILABLE', message: `No verified BIC is configured for buyer bank ${payingBank}.` } });
        }
        const receiverBIC = String(message.receiverBic || message.ReceiverBIC || '').trim().toUpperCase();
        const paymentReceiverBIC = String(payment?.receivingBankBic || payment?.ReceivingBankBIC || '').trim().toUpperCase();
        if (!receiverBIC || receiverBIC !== paymentReceiverBIC || !BIC_RE.test(expectedSenderBIC)) {
            return res.status(409).json({ success: false, error: { code: 'MT103_COUNTERPARTY_MISMATCH', message: 'The MT103 receiver or buyer-bank BIC does not match the canonical payment and contract.' } });
        }
        const reason = String(req.body.reason).trim();
        const correction = await fabricService.invokeChaincode('CorrectSimulatedMT103SenderBIC', [messageID, expectedSenderBIC, reason, String(noExternalTransmissionAttested)], 'BanksMSP');
        if (!correction.success) {
            return res.status(409).json({ success: false, error: { code: 'SIMULATED_MT103_CORRECTION_FAILED', message: correction.error || 'Fabric rejected the simulated MT103 correction.' } });
        }
        await logAuditBestEffort(req, {
            entityType: 'SWIFT_MESSAGE', entityId: messageID,
            action: 'CORRECT_SIMULATED_MT103_COUNTERPARTY',
            oldValue: String(message.senderBic || message.SenderBIC || ''), newValue: expectedSenderBIC,
            blockchainTxId: correction.txId || undefined,
            metadata: { paymentID, lcID, buyerBank: payingBank, receivingBank, simulatedOnly: mockSend || legacyFullSimulation, noExternalTransmissionAttested, blockchainTxId: correction.txId || null },
        }, `simulated MT103 ${messageID} sender correction`);
        return res.json({
            success: true,
            data: { messageID, paymentID, lcID, payingBank, senderBIC: expectedSenderBIC, previousSenderBIC: String(message.senderBic || message.SenderBIC || ''), simulatedOnly: mockSend || legacyFullSimulation, localLedgerOnly: true, noExternalTransmissionAttested, txId: correction.txId || null },
            message: `MT103 ${messageID} now records ${payingBank} (${expectedSenderBIC}) as sender. Fabric recorded this local correction; no network message was sent.${noExternalTransmissionAttested ? ' The no-external-transmission attestation was recorded.' : ''}`,
            txId: correction.txId || null,
        });
    }
    catch (error: any) {
        logger.error('[SWIFT] Error correcting a simulated MT103 sender:', error);
        return res.status(500).json({ success: false, error: { code: 'SIMULATED_MT103_CORRECTION_FAILED', message: error.message || 'Could not correct the mock MT103 sender.' } });
    }
});
export default router;
