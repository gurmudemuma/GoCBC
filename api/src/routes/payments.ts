// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Payment Settlement & Verification API Routes

import express, { Request, Response } from 'express';
import { FabricService } from '../services/fabricService';
import { DatabaseService } from '../services/databaseService';
import { PaymentService } from '../services/paymentService';
import { mirrorLinkedPaymentWorkflowState } from '../utils/paymentSettlementMirror';
import { logger } from '../utils/logger';
import { logAuditBestEffort } from '../utils/auditBestEffort';
import notificationService from '../services/notificationService';
import { validateRequest } from '../middleware/validation';
import { body, param } from 'express-validator';
import { statusManager } from '../utils/statusManager';
import { authMiddleware } from '../middleware/auth';
import { requireRole } from '../middleware/rbac';
import { fetchLedgerPaymentMap, healPaymentRow } from '../utils/healLedger';
import { blockchainCache, CacheKeys, CacheInvalidation } from '../services/blockchainCacheService';
import { validateBankAccount, validateBIC } from '../utils/fieldValidation';
import { requireServiceCharge } from '../services/serviceChargeService';
import { getRequiredDocuments } from '../config/lcDocumentRequirements';
import { guardPaymentSwiftSettlement, PaymentSwiftSettlementGuard } from '../utils/paymentSwiftSettlementGuard';

/** Field validation 2026-11-16: BIC must be 8/11 chars (ISO 9362). */
const bicValidator = (field: string, label: string) =>
  body(field)
    .notEmpty().withMessage(`${label} is required`).bail()
    .custom((value) => {
      const result = validateBIC(value, label);
      if (!result.valid) throw new Error(result.error || 'Invalid BIC');
      return true;
    });

/** Field validation 2026-11-16: account must fit the named bank (CBE: 13 digits, 1000…). */
const bankAccountValidator = (bankField: string) => (value: unknown, { req }: any) => {
  const result = validateBankAccount(req?.body?.[bankField], value);
  if (!result.valid) throw new Error(result.error || 'Invalid bank account number');
  return true;
};

const router = express.Router();
const fabricService = FabricService.getInstance();
const postgresDb = DatabaseService.getInstance();
const paymentService = PaymentService.getInstance();

// txId placement (release-endpoint pattern): every payment response
// carries the chain txId BOTH top-level and under data.txId, so a
// caller reading either place can verify the chain write. The
// chaincode payload is returned as data; when it is an object the
// txId is merged into it, otherwise data is left untouched and the
// top-level txId still carries the proof.
function withTxId(data: any, txId: string | null | undefined): any {
  if (data && typeof data === 'object' && !Array.isArray(data)) return { ...data, txId: txId || null };
  return data;
}

/**
 * Best-effort PG mirror of a payment's settlement-machine status.
 * Ledger-first: only called after the chaincode call succeeded, and a
 * PG failure never fails the response (same pattern as the initiate
 * mirror at POST /initiate and the settle mirror below). A no-op when
 * the payment has no PG row yet — historical LC-only release records
 * were ledger-only, so their mirrors affect 0 rows until a PG row exists.
 */
async function mirrorPaymentStatus(
  paymentID: string,
  status: string,
  swiftReference?: string,
): Promise<void> {
  try {
    if (swiftReference !== undefined) {
      await postgresDb.run(
        `UPDATE payments SET status = $1, swift_reference = $2 WHERE payment_id = $3`,
        [status, swiftReference, paymentID],
      );
    } else {
      await postgresDb.run(
        `UPDATE payments SET status = $1 WHERE payment_id = $2`,
        [status, paymentID],
      );
    }
  } catch (mirrorErr) {
    logger.warn(`[PAYMENT] Could not mirror ${status} of ${paymentID} to Postgres:`, mirrorErr);
  }
}

/** Best-effort exporter audience lookup from the canonical payment record.
 *  Workflow notifications must remain correctly scoped when the PostgreSQL
 *  mirror is behind or unavailable. */
async function getLedgerPaymentExporterId(paymentID: string): Promise<string | undefined> {
  try {
    const read = await fabricService.queryChaincode('ReadPayment', [paymentID]);
    if (!read.success || !read.data) return undefined;
    const payment = read.data as any;
    const exporterId = payment.exporterId || payment.ExporterID || payment.ExporterId;
    return typeof exporterId === 'string' && exporterId.trim() ? exporterId.trim() : undefined;
  } catch (error: any) {
    logger.warn(`[PAYMENT] Could not resolve exporter for workflow notification ${paymentID}:`, error?.message || error);
    return undefined;
  }
}

type SwiftSettleGuard = PaymentSwiftSettlementGuard;

/**
 * Preflight the SWIFT tab's ledger records and return actionable portal
 * errors before a settlement invoke. SettlePayment repeats the decisive
 * checks on-ledger, including linked message identity, MT103 type, status,
 * amount, currency and LC release linkage.
 *
 * Exact rule:
 * - Any collected message with status REJECTED → 400 SWIFT_MESSAGE_REJECTED.
 * - SWIFT_RECEIVED payments must be corroborated: the reference has to
 *   resolve to a SWIFT message (by reference or by payment link) OR match
 *   the reference the SWIFT flow itself recorded on the payment
 *   (payment.swiftDetails.swiftReference — InitiateSWIFTTransfer writes
 *   it there and creates no SWIFT message doc, so "no doc" alone must
 *   NOT block that flow; the missing-steps suite settles SWIFT_RECEIVED
 *   payments this way with SWIFT-$TS). Otherwise → 400
 *   SWIFT_MESSAGE_NOT_FOUND: the payment claims SWIFT was received yet
 *   the reference matches nothing the ledger knows.
 * - A linked SWIFT message must be SETTLED before the payment can settle.
 *   LC-backed VERIFIED payments also require a linked, settled MT103;
 *   older SWIFT_RECEIVED payments may rely on the reference recorded on
 *   the payment when no separate SWIFT message entity exists.
 * - A failed SWIFT lookup itself (ledger error, not "no message") →
 *   503 SWIFT_LOOKUP_FAILED: fail closed, do not settle blind.
 */
async function checkSwiftForSettle(
  paymentID: string,
  swiftReference: string,
  paymentStatus: string,
  payment: any,
): Promise<SwiftSettleGuard> {
  return guardPaymentSwiftSettlement(fabricService, paymentID, swiftReference, paymentStatus, payment || {});
}

type PaymentDocumentReviewGate =
  | { ok: true }
  | { ok: false; status: number; code: string; message: string };

/**
 * Recheck the exact evidence on the ledger immediately before bank approval.
 * Exporter submission validates this set too, but the review gate must also
 * protect legacy bank submission routes and files deactivated after upload.
 */
async function checkPaymentDocumentsForReview(paymentID: string): Promise<PaymentDocumentReviewGate> {
  const paymentResult = await fabricService.queryChaincode('ReadPayment', [paymentID]);
  if (!paymentResult.success || !paymentResult.data) {
    return {
      ok: false,
      status: paymentResult.success ? 404 : 503,
      code: paymentResult.success ? 'PAYMENT_NOT_FOUND' : 'PAYMENT_STATUS_UNAVAILABLE',
      message: paymentResult.success
        ? `Payment ${paymentID} was not found on the ledger.`
        : `Could not verify payment ${paymentID} on the ledger: ${paymentResult.error || 'query failed'}`,
    };
  }

  const payment: any = paymentResult.data;
  const rawDocuments = payment.documents || payment.Documents || [];
  const submittedIds = (Array.isArray(rawDocuments) ? rawDocuments : [])
    .map((entry: any) => {
      if (typeof entry === 'string') {
        try {
          const parsed = JSON.parse(entry);
          if (parsed && typeof parsed === 'object') {
            return String(parsed.documentId || parsed.documentID || parsed.document_id || parsed.id || '').trim();
          }
        } catch { /* a plain document ID */ }
        return entry.trim();
      }
      return String(entry?.documentId || entry?.documentID || entry?.document_id || entry?.id || '').trim();
    })
    .filter((id: string, index: number, ids: string[]) => id && ids.indexOf(id) === index);
  if (submittedIds.length === 0) {
    return { ok: false, status: 409, code: 'PAYMENT_DOCUMENTS_EMPTY', message: 'This payment has no submitted document IDs to examine.' };
  }

  const ledgerShipmentId = String(payment.shipmentId || payment.ShipmentID || payment.shipmentID || '').trim();
  const ledgerContractId = String(payment.contractId || payment.ContractID || '').trim();
  let paymentContext: any = null;
  try {
    paymentContext = await postgresDb.get(
      `SELECT p.shipment_id, p.contract_id, c.buyer_country, c.incoterm
       FROM payments p LEFT JOIN contracts c ON c.contract_id = p.contract_id
       WHERE p.payment_id = $1`,
      [paymentID],
    );
  } catch (error: any) {
    logger.warn(`[PAYMENT] Could not read payment document context for ${paymentID}:`, error?.message);
  }
  const shipmentId = ledgerShipmentId || String(
    paymentContext?.shipment_id || (paymentID.startsWith('PAY-') ? paymentID.slice(4) : ''),
  ).trim();
  const contractId = ledgerContractId || String(paymentContext?.contract_id || '').trim();
  const linkedLC = String(payment.lcId || payment.LCID || payment.lcID || '').trim();
  if (linkedLC && !paymentContext) {
    return {
      ok: false,
      status: 503,
      code: 'PAYMENT_CONTEXT_UNAVAILABLE',
      message: 'Could not load this LC payment’s shipment and contract context to verify its required documents.',
    };
  }

  let linkedFiles: any[] = [];
  let inspectionRecords: any[] = [];
  let clearedDeclarations: any[] = [];
  try {
    linkedFiles = await postgresDb.all(`
      SELECT document_id, document_type
      FROM documents
      WHERE document_id = ANY($1::varchar[])
        AND LOWER(COALESCE(status, '')) IN ('active', 'approved', 'uploaded')
        AND (
          (UPPER(COALESCE(entity_type, '')) = 'SHIPMENT' AND entity_id = $2)
          OR (UPPER(COALESCE(entity_type, '')) = 'CONTRACT' AND entity_id = $3)
          OR (UPPER(COALESCE(entity_type, '')) = 'CUSTOMS_DECLARATION' AND (
            entity_id = $2 OR entity_id IN (
              SELECT declaration_number FROM customs_declarations WHERE shipment_id = $2
              UNION SELECT declaration_id FROM customs_declarations WHERE shipment_id = $2
            )
          ))
          OR shipment_id = $2 OR contract_id = $3
        )`, [submittedIds, shipmentId, contractId]);
    if (shipmentId) {
      [inspectionRecords, clearedDeclarations] = await Promise.all([
        postgresDb.all(`
          SELECT certification_number, export_permit_no
          FROM quality_inspections
          WHERE shipment_id = $1 AND (
            certification_number = ANY($2::varchar[]) OR export_permit_no = ANY($2::varchar[])
          ) AND (passed IS TRUE OR UPPER(COALESCE(status, '')) IN ('INSPECTED', 'CERTIFICATE_ISSUED', 'PERMIT_ISSUED', 'COMPLETED'))`,
        [shipmentId, submittedIds]),
        postgresDb.all(`
          SELECT declaration_id, declaration_number
          FROM customs_declarations
          WHERE shipment_id = $1 AND UPPER(COALESCE(status, '')) IN ('CLEARED', 'RELEASED')
            AND (declaration_id = ANY($2::varchar[]) OR declaration_number = ANY($2::varchar[]))`,
        [shipmentId, submittedIds]),
      ]);
    }
  } catch (error: any) {
    logger.warn(`[PAYMENT] Could not validate linked document records for ${paymentID}:`, error?.message);
    return { ok: false, status: 503, code: 'DOCUMENT_LOOKUP_FAILED', message: 'Could not verify that every submitted document is still active and linked to this shipment.' };
  }

  const issuedIds = [
    ...inspectionRecords.flatMap((record: any) => [record.certification_number, record.export_permit_no]),
    ...clearedDeclarations.flatMap((record: any) => [record.declaration_id, record.declaration_number]),
  ].filter(Boolean).map(String);
  const validIds = new Set([...linkedFiles.map((file: any) => String(file.document_id)), ...issuedIds]);
  const invalidIds = submittedIds.filter((id: string) => !validIds.has(id));
  if (invalidIds.length > 0) {
    return { ok: false, status: 409, code: 'DOCUMENTS_NOT_LINKED', message: `Submitted evidence is inactive, unissued, or not linked to this shipment or contract: ${invalidIds.join(', ')}.` };
  }

  const normalizeType = (value: unknown): string => {
    const type = String(value || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
    if (type === 'ICO_CERTIFICATE') return 'CERTIFICATE_OF_ORIGIN';
    if (type === 'AIR_WAYBILL' || type === 'WAYBILL') return 'BILL_OF_LADING';
    if (type === 'CUSTOMS_CLEARANCE_CERTIFICATE') return 'CUSTOMS_DECLARATION';
    return type;
  };
  const selected = new Set(submittedIds);
  const availableTypes = new Set<string>([
    ...linkedFiles.map((file: any) => normalizeType(file.document_type)),
    ...inspectionRecords.flatMap((record: any) => [
      ...(selected.has(String(record.certification_number || '')) ? ['INSPECTION_CERTIFICATE'] : []),
      ...(selected.has(String(record.export_permit_no || '')) ? ['EXPORT_PERMIT'] : []),
    ]),
    ...clearedDeclarations.map(() => 'CUSTOMS_DECLARATION'),
  ]);
  const requiredTypes = linkedLC
    ? getRequiredDocuments('PAYMENT_RELEASE').filter((document) => document.required).map((document) => document.documentType)
    : [];
  const incoterm = String(paymentContext?.incoterm || '').trim().toUpperCase();
  if (!/\b(CIF|CIP)\b/.test(incoterm)) {
    const insuranceIndex = requiredTypes.indexOf('INSURANCE_CERTIFICATE');
    if (insuranceIndex >= 0) requiredTypes.splice(insuranceIndex, 1);
  }
  const buyerCountry = String(paymentContext?.buyer_country || '').trim().toUpperCase();
  const euCountries = new Set([
    'AUSTRIA', 'BELGIUM', 'BULGARIA', 'CROATIA', 'CYPRUS', 'CZECHIA', 'CZECH REPUBLIC',
    'DENMARK', 'ESTONIA', 'FINLAND', 'FRANCE', 'GERMANY', 'GREECE', 'HUNGARY', 'IRELAND',
    'ITALY', 'LATVIA', 'LITHUANIA', 'LUXEMBOURG', 'MALTA', 'NETHERLANDS', 'POLAND',
    'PORTUGAL', 'ROMANIA', 'SLOVAKIA', 'SLOVENIA', 'SPAIN', 'SWEDEN',
  ]);
  if (euCountries.has(buyerCountry)) requiredTypes.push('EUDR_STATEMENT');
  const missingTypes = requiredTypes.filter((type) => !availableTypes.has(type));
  if (missingTypes.length > 0) {
    return { ok: false, status: 409, code: 'MISSING_REQUIRED_DOCUMENTS', message: `Bank review cannot approve this payment yet. Missing required evidence: ${missingTypes.join(', ')}.` };
  }
  return { ok: true };
}

/**
 * Link pre-migration exporter payments to their canonical delivered shipment
 * before bank review. The chaincode operation only adds the link after it
 * validates the immutable payment terms against the shipment and LC.
 */
async function ensurePaymentShipmentLink(paymentID: string): Promise<PaymentDocumentReviewGate> {
  const ledgerResult = await fabricService.queryChaincode('ReadPayment', [paymentID]);
  if (!ledgerResult.success || !ledgerResult.data) {
    return {
      ok: false,
      status: ledgerResult.success ? 404 : 503,
      code: ledgerResult.success ? 'PAYMENT_NOT_FOUND' : 'PAYMENT_STATUS_UNAVAILABLE',
      message: ledgerResult.success
        ? `Payment ${paymentID} was not found on the ledger.`
        : 'Could not read this payment from the ledger to confirm its shipment link.',
    };
  }

  const ledgerPayment: any = ledgerResult.data;
  const ledgerShipmentId = String(ledgerPayment.shipmentId || ledgerPayment.ShipmentID || ledgerPayment.shipmentID || '').trim();
  if (ledgerShipmentId) {
    if (paymentID !== `PAY-${ledgerShipmentId}`) {
      return { ok: false, status: 409, code: 'PAYMENT_SHIPMENT_MISMATCH', message: 'The payment ledger link does not match the canonical payment ID.' };
    }
    return { ok: true };
  }

  let paymentContext: any;
  try {
    paymentContext = await postgresDb.get(
      `SELECT shipment_id, contract_id FROM payments WHERE payment_id = $1`,
      [paymentID],
    );
  } catch (error: any) {
    logger.warn(`[PAYMENT] Could not load legacy shipment link for ${paymentID}:`, error?.message);
    return { ok: false, status: 503, code: 'PAYMENT_CONTEXT_UNAVAILABLE', message: 'Could not load the payment shipment link needed for bank review.' };
  }

  // Legacy mirrors occasionally lost shipment_id even though the original
  // exporter payment ID is canonical. Its suffix is only a candidate here;
  // the chaincode rechecks the actual shipment, exporter, contract and value.
  const shipmentId = String(paymentContext?.shipment_id || (paymentID.startsWith('PAY-') ? paymentID.slice(4) : '')).trim();
  if (!shipmentId || paymentID !== `PAY-${shipmentId}`) {
    return { ok: false, status: 409, code: 'PAYMENT_SHIPMENT_LINK_MISSING', message: 'This payment has no verified canonical shipment link. The exporter must correct the payment record before bank review.' };
  }

  const linkResult = await fabricService.invokeChaincode('LinkExistingPaymentToShipment', [paymentID, shipmentId], 'BanksMSP');
  if (!linkResult.success) {
    logger.warn(`[PAYMENT] Could not reconcile legacy shipment link for ${paymentID}: ${linkResult.error}`);
    return {
      ok: false,
      status: 409,
      code: 'PAYMENT_SHIPMENT_LINK_INVALID',
      message: linkResult.error || 'The existing payment does not match its delivered shipment and LC terms.',
    };
  }

  try {
    await postgresDb.run(
      `UPDATE payments SET shipment_id = COALESCE(shipment_id, $2) WHERE payment_id = $1`,
      [paymentID, shipmentId],
    );
  } catch (error: any) {
    // The Fabric write is authoritative; a failed Postgres mirror is logged
    // and the subsequent review gate still reads the newly linked ledger row.
    logger.warn(`[PAYMENT] Could not mirror reconciled shipment link for ${paymentID}:`, error?.message);
  }
  return { ok: true };
}

/**
 * @swagger
 * /api/v1/payments/initiate:
 *   post:
 *     summary: Initiate payment process
 *     tags: [Payments]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - paymentID
 *               - contractID
 *               - exporterID
 *               - lcID
 *               - amount
 *               - currency
 *               - receivingBank
 *               - receivingBankBIC
 *               - beneficiaryName
 *               - beneficiaryAccount
 *               - paymentMethod
 *             properties:
 *               paymentID:
 *                 type: string
 *               shipmentID:
 *                 type: string
 *                 description: Required for exporter initiated payments; the shipment must be delivered and have a freight booking.
 *               contractID:
 *                 type: string
 *               exporterID:
 *                 type: string
 *               lcID:
 *                 type: string
 *               amount:
 *                 type: string
 *               currency:
 *                 type: string
 *               receivingBank:
 *                 type: string
 *               receivingBankBIC:
 *                 type: string
 *               beneficiaryName:
 *                 type: string
 *               beneficiaryAccount:
 *                 type: string
 *               paymentMethod:
 *                 type: string
 *     responses:
 *       201:
 *         description: Payment initiated successfully
 *       400:
 *         description: Invalid input data
 *       500:
 *         description: Internal server error
 */
router.post('/initiate',
  requireRole(['EXPORTER']),
  [
    body('paymentID').notEmpty().withMessage('Payment ID is required'),
    body('contractID').notEmpty().withMessage('Contract ID is required'),
    body('exporterID').notEmpty().withMessage('Exporter ID is required'),
    body('lcID').notEmpty().withMessage('LC ID is required'),
    body('amount').notEmpty().withMessage('Amount is required'),
    body('currency').notEmpty().withMessage('Currency is required'),
    body('receivingBank').notEmpty().withMessage('Receiving bank is required'),
    bicValidator('receivingBankBIC', 'Receiving bank BIC'),
    body('beneficiaryName').notEmpty().withMessage('Beneficiary name is required'),
    body('beneficiaryAccount').notEmpty().withMessage('Beneficiary account is required').bail()
      .custom(bankAccountValidator('receivingBank')),
    body('paymentMethod').custom((value) => String(value || '').toUpperCase() === 'LC')
      .withMessage('Shipment-linked payment initiation is for LC payments; use the dedicated workflow for other payment methods.'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const {
        paymentID,
        contractID,
        exporterID,
        lcID,
        amount,
        currency,
        receivingBank,
        receivingBankBIC,
        beneficiaryName,
        beneficiaryAccount,
        paymentMethod,
      } = req.body;

      // The canonical shipment payment is initiated only by its exporter,
      // after delivery and freight booking. Banks cannot create a parallel
      // LC payment through this route or the legacy banking alias.
      const authenticatedUser = (req as any).user || {};
      const shipmentID = String((req.body as any).shipmentID || '').trim();
      if (!shipmentID) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'SHIPMENT_REQUIRED',
              message: 'Shipment ID is required to initiate payment from the exporter portal.',
            },
            timestamp: new Date().toISOString(),
          });
      }
      if (String(paymentID || '') !== `PAY-${shipmentID}`) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'PAYMENT_SHIPMENT_MISMATCH',
              message: 'Exporter payment IDs must match the shipment (PAY-<shipmentID>).',
            },
            timestamp: new Date().toISOString(),
          });
      }

        const shipment = await postgresDb.get(`
          SELECT s.shipment_id, s.status AS shipment_status, s.contract_id, c.exporter_id
          FROM shipments s
          LEFT JOIN contracts c ON c.contract_id = s.contract_id
          WHERE s.shipment_id = $1
        `, [shipmentID]);
      if (!shipment) {
          return res.status(404).json({
            success: false,
            error: { code: 'SHIPMENT_NOT_FOUND', message: `Shipment ${shipmentID} was not found.` },
            timestamp: new Date().toISOString(),
          });
      }

        const ownerId = String((shipment as any).exporter_id || '').trim().toLowerCase();
        const tokenExporterId = String(authenticatedUser.exporterId || '').trim().toLowerCase();
        const requestedExporterId = String(exporterID || '').trim().toLowerCase();
      if (!ownerId || ownerId !== tokenExporterId || ownerId !== requestedExporterId) {
          return res.status(403).json({
            success: false,
            error: { code: 'SHIPMENT_ACCESS_DENIED', message: 'This shipment does not belong to the authenticated exporter.' },
            timestamp: new Date().toISOString(),
          });
      }
      if (String((shipment as any).contract_id || '') !== String(contractID || '')) {
          return res.status(400).json({
            success: false,
            error: { code: 'SHIPMENT_CONTRACT_MISMATCH', message: 'The shipment and contract do not match.' },
            timestamp: new Date().toISOString(),
          });
      }
      if (String((shipment as any).shipment_status || '').toUpperCase() !== 'DELIVERED') {
          return res.status(409).json({
            success: false,
            error: {
              code: 'SHIPMENT_NOT_DELIVERED',
              message: 'Payment can be initiated after the shipment is marked DELIVERED.',
            },
            timestamp: new Date().toISOString(),
          });
      }

        const freightBooking = await postgresDb.get(`
          SELECT booking_id
          FROM shipping_bookings
          WHERE shipment_id = $1
            AND COALESCE(UPPER(status), '') NOT IN ('CANCELLED', 'REJECTED')
          ORDER BY created_at DESC
          LIMIT 1
        `, [shipmentID]);
      if (!freightBooking) {
          return res.status(409).json({
            success: false,
            error: {
              code: 'FREIGHT_BOOKING_REQUIRED',
              message: 'Book freight for this delivered shipment before initiating payment.',
            },
            timestamp: new Date().toISOString(),
          });
      }

      logger.info(`[PAYMENT] Initiating payment: ${paymentID} with method: ${paymentMethod}`);

      // The ledger initiation is submitted under ECTA's exporter-payment flow.
      await fabricService.connectAsOrg('ECTAMSP');

      // AUTO-MAPPING: Fetch LC, Contract, and Forex data to auto-populate payment fields
      let autoMappedData: any = {};
      try {
        // Get LC details
        const lcResult = await fabricService.queryChaincode('ReadLC', [lcID]);
        if (lcResult.success && lcResult.data) {
          const lc = lcResult.data;
          autoMappedData.amount = lc.Amount || lc.amount || '0';
          autoMappedData.currency = lc.Currency || lc.currency || 'USD';
          autoMappedData.contractID = lc.ContractID || lc.contractID || contractID;
          autoMappedData.issuingBank = lc.IssuingBank || lc.issuingBank || '';
          logger.info(`[PAYMENT] Auto-mapped from LC: amount=${autoMappedData.amount}, currency=${autoMappedData.currency}`);
        }
        
        // Get Contract details for exporter info
        const contractResult = await fabricService.queryChaincode('ReadSalesContract', [contractID || autoMappedData.contractID]);
        if (contractResult.success && contractResult.data) {
          const contract = contractResult.data;
          autoMappedData.exporterID = contract.ExporterID || contract.exporterID || exporterID;
          autoMappedData.exporterBank = contract.ExporterBank || contract.exporterBank || '';
          logger.info(`[PAYMENT] Auto-mapped from contract: exporterID=${autoMappedData.exporterID}, exporterBank=${autoMappedData.exporterBank}`);
        }
      } catch (error) {
        logger.warn('[PAYMENT] Could not fetch LC/Contract for auto-mapping:', error);
      }

      // Use provided values or auto-mapped values with smart defaults
      const finalContractID = contractID || autoMappedData.contractID || '';
      const finalExporterID = exporterID || autoMappedData.exporterID || '';
      const finalAmount = amount || autoMappedData.amount || '0';
      const finalCurrency = currency || autoMappedData.currency || 'USD';
      const finalReceivingBank = receivingBank || autoMappedData.exporterBank || 'Commercial Bank of Ethiopia';
      const finalReceivingBankBIC = receivingBankBIC || 'CBETETAA';
      const finalBeneficiaryName = beneficiaryName || finalExporterID;
      const finalBeneficiaryAccount = beneficiaryAccount || `${finalExporterID}-001`;
      const finalPaymentMethod = 'LC';

      // LEG3 M-8a: do not trust the client-computed amount. Recompute it
      // server-side as shipment quantity x contract pricePerKg — the exact
      // formula the Exporter portal uses — and reject a provable mismatch.
      // Best-effort reads: if the shipment or contract cannot be read, the
      // check is skipped (logged) rather than blocking initiation; a
      // mismatch that CAN be proven is a 400.
      const shipmentIDForAmount = (req.body as any).shipmentID;
      if (shipmentIDForAmount) {
        try {
          const [shipRes, contractRes] = await Promise.all([
            fabricService.queryChaincode('ReadShipment', [shipmentIDForAmount]),
            fabricService.queryChaincode('ReadSalesContract', [finalContractID]),
          ]);
          const qty = Number(shipRes?.data?.Quantity ?? shipRes?.data?.quantity);
          const price = Number(contractRes?.data?.PricePerKg ?? contractRes?.data?.pricePerKg);
          if (Number.isFinite(qty) && Number.isFinite(price) && qty > 0 && price > 0) {
            const expectedAmount = Math.round(qty * price * 100) / 100;
            const suppliedAmount = Number(finalAmount);
            if (Number.isFinite(suppliedAmount) && Math.abs(suppliedAmount - expectedAmount) > 0.01) {
              return res.status(400).json({
                success: false,
                error: {
                  code: 'AMOUNT_MISMATCH',
                  message: `Payment amount ${suppliedAmount} does not match the shipment value ${expectedAmount} (${qty} kg x $${price}/kg)`,
                  expectedAmount,
                  suppliedAmount,
                },
                timestamp: new Date().toISOString(),
              });
            }
          }
        } catch (amountCheckErr) {
          logger.warn(`[PAYMENT] Could not verify initiate amount for ${paymentID}:`, amountCheckErr);
        }
      }

      // A retry for the same canonical shipment returns the existing ledger
      // payment. A reused ID with different terms is a conflict, never a second
      // payment record.
      try {
        const existingPayment = await fabricService.queryChaincode('ReadPayment', [paymentID]);
        if (!existingPayment.success && !/not found|does not exist/i.test(String(existingPayment.error || ''))) {
          return res.status(503).json({
            success: false,
            error: {
              code: 'PAYMENT_LOOKUP_UNAVAILABLE',
              message: 'Could not check the ledger for an existing payment. Retry when the ledger is available; no second payment was submitted.',
            },
            timestamp: new Date().toISOString(),
          });
        }
        if (existingPayment.success && existingPayment.data) {
          const existing: any = existingPayment.data;
          const existingShipmentID = String(existing.shipmentId || existing.ShipmentID || existing.shipmentID || '').trim();
          const termsMatch = existingShipmentID === shipmentID &&
            String(existing.contractId || existing.ContractID || '').trim() === String(contractID).trim() &&
            String(existing.exporterId || existing.ExporterID || '').trim().toLowerCase() === String(exporterID).trim().toLowerCase() &&
            String(existing.lcId || existing.LCID || existing.lcID || '').trim().toLowerCase() === String(lcID).trim().toLowerCase() &&
            String(existing.paymentMethod || existing.PaymentMethod || '').trim().toUpperCase() === 'LC' &&
            Math.abs(Number(existing.amount || existing.Amount) - Number(finalAmount)) <= 0.01 &&
            String(existing.currency || existing.Currency || '').trim().toUpperCase() === String(finalCurrency).trim().toUpperCase();
          if (!termsMatch) {
            return res.status(409).json({
              success: false,
              error: {
                code: 'PAYMENT_ID_CONFLICT',
                message: `Payment ID ${paymentID} already exists with different shipment or LC terms. The existing payment was not changed.`,
              },
              timestamp: new Date().toISOString(),
            });
          }
          let existingTxId: string | null = null;
          try {
            const pgRow: any = await postgresDb.get(
              `SELECT blockchain_tx_id FROM payments WHERE payment_id = $1`,
              [paymentID],
            );
            existingTxId = pgRow?.blockchain_tx_id || null;
          } catch (txLookupErr) {
            logger.warn(`[PAYMENT] Could not look up initiate txId for existing payment ${paymentID}:`, txLookupErr);
          }
          return res.status(200).json({
            success: true,
            alreadyExists: true,
            message: 'The canonical shipment payment is already initiated; the existing payment will continue through the workflow.',
            data: withTxId(existingPayment.data, existingTxId),
            txId: existingTxId,
            blockchainTxId: existingTxId,
            timestamp: new Date().toISOString(),
          });
        }
      } catch (existingErr) {
        logger.warn(`[PAYMENT] Could not check for existing payment ${paymentID}; refusing to risk a duplicate initiation:`, existingErr);
        return res.status(503).json({
          success: false,
          error: { code: 'PAYMENT_LOOKUP_UNAVAILABLE', message: 'Could not check the ledger for an existing payment. Retry when the ledger is available; no second payment was submitted.' },
          timestamp: new Date().toISOString(),
        });
      }
      let initiatedRetentionRate = 0;
      if (finalPaymentMethod === 'LC') {
        try {
          initiatedRetentionRate = await paymentService.getRetentionRateForLC(lcID, finalContractID);
        } catch (forexErr: any) {
          return res.status(409).json({
            success: false,
            error: {
              code: 'FOREX_ALLOCATION_REQUIRED',
              message: forexErr?.message || `An active forex allocation is required for LC ${lcID} before payment can be initiated.`,
            },
            timestamp: new Date().toISOString(),
          });
        }
      }

      const result = await fabricService.invokeChaincode('InitiateShipmentPayment', [
        shipmentID,
        paymentID,
        finalContractID,
        finalExporterID,
        lcID,
        finalAmount.toString(),
        finalCurrency,
        finalReceivingBank,
        finalReceivingBankBIC,
        finalBeneficiaryName,
        finalBeneficiaryAccount,
        finalPaymentMethod,
      ], 'ECTAMSP');

      if (result.success) {
        logger.info(`✅ [PAYMENT] Payment initiated successfully: ${paymentID} with auto-mapped data`);
        // Mirror into Postgres: without a row here, every downstream
        // mirror is a no-op — settle's UPDATE (below) affects 0 rows and
        // the payment is chaincode-only. Best-effort, ledger-first: the
        // initiation already committed on-chain; a PG failure must not
        // fail the response. Columns mirror POST /payments (same table).
        try {
          // Persist the policy split linked to this LC's active forex
          // allocation. Settlement later writes the final ledger split.
          const initiatedTotal = Number(finalAmount) || 0;
          const initiatedRetention = Math.round(initiatedTotal * initiatedRetentionRate) / 100;
          const initiatedRelease = Math.round((initiatedTotal - initiatedRetention) * 100) / 100;
          await postgresDb.run(
            `INSERT INTO payments (
              payment_id, lc_number, contract_id, shipment_id, exporter_id, amount, currency, payment_method, payment_date, blockchain_tx_id,
              amount_usd, retention_rate, retention_amount, release_amount, retention_status
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            ON CONFLICT (payment_id) DO UPDATE SET
              shipment_id = COALESCE(payments.shipment_id, EXCLUDED.shipment_id)`,
            [paymentID, lcID || null, finalContractID, (req.body as any).shipmentID || null, finalExporterID, finalAmount, finalCurrency, finalPaymentMethod, new Date().toISOString(), result.txId || null,
             initiatedTotal, initiatedRetentionRate, initiatedRetention, initiatedRelease, 'RECEIVED']
          );
        } catch (mirrorErr) {
          logger.warn(`[PAYMENT] Could not mirror initiation of ${paymentID} to Postgres:`, mirrorErr);
        }
        // Audit: this chain move never wrote an audit_trail row.
        // Best-effort — a failed audit write must not fail the move.
        await logAuditBestEffort(req, {
          entityType: 'PAYMENT',
          entityId: paymentID,
          action: 'INITIATE',
          blockchainTxId: result.txId || undefined,
          metadata: { lcID: lcID, contractID: finalContractID, exporterID: finalExporterID, amount: finalAmount, blockchainTxId: result.txId || null },
        }, `payment ${paymentID} initiate`);

        res.status(201).json({
          success: true,
          message: 'Payment initiated successfully',
          data: withTxId(result.data, result.txId),
          autoMapped: {
            contractID: finalContractID,
            exporterID: finalExporterID,
            amount: finalAmount,
            currency: finalCurrency,
            receivingBank: finalReceivingBank,
            receivingBankBIC: finalReceivingBankBIC,
            beneficiaryName: finalBeneficiaryName,
            beneficiaryAccount: finalBeneficiaryAccount,
            paymentMethod: finalPaymentMethod,
          },
          txId: result.txId,
          timestamp: new Date().toISOString(),
        });
      } else {
        logger.error(`❌ [PAYMENT] Failed to initiate payment: ${result.error}`);
        res.status(400).json({
          success: false,
          error: {
            code: 'INITIATION_FAILED',
            message: result.error || 'Failed to initiate payment',
          },
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error) {
      logger.error('[PAYMENT] Error initiating payment:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/payments/record:
 *   post:
 *     summary: Retired legacy payment receipt endpoint
 *     tags: [Payments]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - paymentID
 *               - shipmentID
 *               - lcNumber
 *               - amount
 *               - currency
 *               - paymentMethod
 *             properties:
 *               paymentID:
 *                 type: string
 *               shipmentID:
 *                 type: string
 *               lcNumber:
 *                 type: string
 *               amount:
 *                 type: number
 *               currency:
 *                 type: string
 *               paymentMethod:
 *                 type: string
 *               bankReference:
 *                 type: string
 *               swiftMessage:
 *                 type: string
 *               paymentProof:
 *                 type: string
 *     responses:
 *       201:
 *         description: Legacy endpoint retired; use the linked exporter initiation and bank settlement workflow
 *       400:
 *         description: Invalid input data
 *       500:
 *         description: Internal server error
 */
router.post('/record', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER']), (_req: Request, res: Response) => {
  res.status(410).json({
    success: false,
    error: {
      code: 'DEPRECATED_PAYMENT_RECEIPT',
      message: 'This endpoint created an initiated payment; it did not record a bank receipt. Exporters initiate the shipment-linked payment with /payments/initiate. Banks review its documents and settle the same payment through Bank Payment Operations.',
    },
    timestamp: new Date().toISOString(),
  });
});

/**
 * @swagger
 * /api/v1/payments/{paymentID}/documents:
 *   post:
 *     summary: Submit payment documents
 *     tags: [Payments]
 *     parameters:
 *       - in: path
 *         name: paymentID
 *         required: true
 *         schema:
 *           type: string
 *         description: Payment ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - documents
 *             properties:
 *               documents:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       200:
 *         description: Documents submitted successfully
 *       400:
 *         description: Invalid input data
 *       500:
 *         description: Internal server error
 */
router.post('/:paymentID/documents',
  requireRole(['EXPORTER']),
  [
    param('paymentID').notEmpty().withMessage('Payment ID is required'),
    body('documents').isArray({ min: 1 }).withMessage('At least one document is required'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { paymentID } = req.params;
      const { documents } = req.body;
      const user = (req as any).user || {};
      let submittingExporterId: string | undefined;

      logger.info(`[PAYMENT] Submitting documents for payment: ${paymentID}`);

      const documentIds = Array.from(new Set((documents as unknown[])
        .filter((document): document is string => typeof document === 'string')
        .map((document) => document.trim())
        .filter(Boolean)));
      if (documentIds.length !== documents.length) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DOCUMENT_IDS', message: 'Payment submissions must contain uploaded document IDs.' },
          timestamp: new Date().toISOString(),
        });
      }

        const payment = await postgresDb.get(`
          SELECT p.payment_id, p.status, p.payment_tracking_status, p.exporter_id,
                 p.contract_id, p.shipment_id, p.payment_method, c.buyer_country, c.incoterm
          FROM payments p
          LEFT JOIN contracts c ON c.contract_id = p.contract_id
          WHERE p.payment_id = $1
        `, [paymentID]);
        if (!payment) {
          return res.status(404).json({
            success: false,
            error: { code: 'PAYMENT_NOT_FOUND', message: `Payment ${paymentID} was not found.` },
            timestamp: new Date().toISOString(),
          });
        }

        const paymentExporterId = String((payment as any).exporter_id || '').trim().toLowerCase();
        submittingExporterId = String((payment as any).exporter_id || user.exporterId || '').trim() || undefined;
        const authenticatedExporterId = String(user.exporterId || '').trim().toLowerCase();
        if (!paymentExporterId || paymentExporterId !== authenticatedExporterId) {
          return res.status(403).json({
            success: false,
            error: { code: 'PAYMENT_ACCESS_DENIED', message: 'This payment does not belong to the authenticated exporter.' },
            timestamp: new Date().toISOString(),
          });
        }

        const ledgerPayment = await fabricService.queryChaincode('ReadPayment', [paymentID]);
        if (!ledgerPayment.success || !ledgerPayment.data) {
          return res.status(503).json({
            success: false,
            error: { code: 'PAYMENT_STATUS_UNAVAILABLE', message: 'Could not verify the payment status on the ledger.' },
            timestamp: new Date().toISOString(),
          });
        }
        const ledgerStatus = String(ledgerPayment.data.status || ledgerPayment.data.Status || '').toUpperCase();
        const canCorrectRejectedDocumentSet = ledgerStatus === 'REJECTED' && Boolean(
          ledgerPayment.data.documentReviewRejected || ledgerPayment.data.DocumentReviewRejected
        );
        if (ledgerStatus !== 'PENDING' && !canCorrectRejectedDocumentSet) {
          return res.status(409).json({
            success: false,
            error: { code: 'PAYMENT_NOT_AWAITING_DOCUMENTS', message: `Documents can be submitted while payment is PENDING or after a document-review rejection; current status is ${ledgerStatus || 'unknown'}.` },
            timestamp: new Date().toISOString(),
          });
        }

        const shipmentId = String((payment as any).shipment_id || '').trim();
        const contractId = String((payment as any).contract_id || '').trim();
        const ledgerShipmentId = String(ledgerPayment.data.shipmentId || ledgerPayment.data.ShipmentID || '').trim();
        const paymentMethod = String((payment as any).payment_method || ledgerPayment.data.paymentMethod || ledgerPayment.data.PaymentMethod || '').toUpperCase();
        if (!shipmentId || paymentID !== `PAY-${shipmentId}` || (ledgerShipmentId && ledgerShipmentId !== shipmentId) || paymentMethod !== 'LC') {
          return res.status(409).json({
            success: false,
            error: {
              code: 'CANONICAL_SHIPMENT_PAYMENT_REQUIRED',
              message: 'Payment documents must be submitted against the exporter-initiated PAY-<shipmentID> LC payment linked to the delivered shipment. Bank-created or legacy LC payment records cannot enter this workflow.',
            },
            timestamp: new Date().toISOString(),
          });
        }
        const linkedDocuments = await postgresDb.all(`
          SELECT document_id, document_type, status
          FROM documents
          WHERE document_id = ANY($1::varchar[])
            AND LOWER(COALESCE(status, '')) IN ('active', 'approved', 'uploaded')
            AND (
              (UPPER(COALESCE(entity_type, '')) = 'SHIPMENT' AND entity_id = $2)
              OR (UPPER(COALESCE(entity_type, '')) = 'CONTRACT' AND entity_id = $3)
              OR (
                UPPER(COALESCE(entity_type, '')) = 'CUSTOMS_DECLARATION'
                AND (
                  -- Customs uploads may be attached directly to the shipment
                  -- (the exporter review panel fetches this entity as well as
                  -- the declaration number), or to either declaration key.
                  entity_id = $2
                  OR entity_id IN (
                    SELECT declaration_number FROM customs_declarations WHERE shipment_id = $2
                    UNION
                    SELECT declaration_id FROM customs_declarations WHERE shipment_id = $2
                  )
                )
              )
              OR shipment_id = $2
              OR contract_id = $3
            )
        `, [documentIds, shipmentId, contractId]);
        const [inspectionCertificateRecords, customsDeclarationRecords] = await Promise.all([
          postgresDb.all(`
            SELECT certification_number, export_permit_no, status, passed
            FROM quality_inspections
            WHERE shipment_id = $1
              AND (
                certification_number = ANY($2::varchar[])
                OR export_permit_no = ANY($2::varchar[])
              )
              AND (
                passed IS TRUE
                OR UPPER(COALESCE(status, '')) IN ('INSPECTED', 'CERTIFICATE_ISSUED', 'PERMIT_ISSUED', 'COMPLETED')
              )
          `, [shipmentId, documentIds]),
          postgresDb.all(`
            SELECT declaration_id, declaration_number
            FROM customs_declarations
            WHERE shipment_id = $1
              AND UPPER(COALESCE(status, '')) IN ('CLEARED', 'RELEASED')
              AND (declaration_id = ANY($2::varchar[]) OR declaration_number = ANY($2::varchar[]))
          `, [shipmentId, documentIds]),
        ]);
        const submittedDocumentIds = new Set(documentIds);
        const issuedRecordIds = [
          ...inspectionCertificateRecords.flatMap((record: any) => [
            String(record.certification_number || ''),
            String(record.export_permit_no || ''),
          ]),
          ...customsDeclarationRecords.flatMap((record: any) => [String(record.declaration_id || ''), String(record.declaration_number || '')]),
        ].filter((documentId) => Boolean(documentId) && submittedDocumentIds.has(documentId));
        const validIds = new Set([
          ...linkedDocuments.map((document: any) => String(document.document_id)),
          ...issuedRecordIds,
        ]);
        const invalidDocumentIds = documentIds.filter((documentId) => !validIds.has(documentId));
        if (invalidDocumentIds.length > 0) {
          logger.warn(`[PAYMENT] Rejected unlinked payment document IDs for ${paymentID}: ${invalidDocumentIds.join(', ')}`);
          return res.status(400).json({
            success: false,
            error: {
              code: 'DOCUMENTS_NOT_LINKED',
              message: `These selected files or issued records are inactive or not linked to this shipment or its contract: ${invalidDocumentIds.join(', ')}.`,
              invalidDocumentIds,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const normalizeDocumentType = (value: unknown) => {
          const type = String(value || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
          if (type === 'ICO_CERTIFICATE') return 'CERTIFICATE_OF_ORIGIN';
          if (type === 'AIR_WAYBILL' || type === 'WAYBILL') return 'BILL_OF_LADING';
          if (type === 'CUSTOMS_CLEARANCE_CERTIFICATE') return 'CUSTOMS_DECLARATION';
          return type;
        };
        const availableTypes = new Set([
          ...linkedDocuments.map((document: any) => normalizeDocumentType(document.document_type)),
          ...inspectionCertificateRecords.flatMap((record: any) => [
            ...(documentIds.includes(String(record.certification_number || '')) ? ['INSPECTION_CERTIFICATE'] : []),
            ...(documentIds.includes(String(record.export_permit_no || '')) ? ['EXPORT_PERMIT'] : []),
          ]),
          ...customsDeclarationRecords.map(() => 'CUSTOMS_DECLARATION'),
        ]);
        const requiredTypes = getRequiredDocuments('PAYMENT_RELEASE')
          .filter((document) => document.required)
          .map((document) => document.documentType);
        const incoterm = String((payment as any).incoterm || '').trim().toUpperCase();
        if (!/\b(CIF|CIP)\b/.test(incoterm)) {
          const insuranceIndex = requiredTypes.indexOf('INSURANCE_CERTIFICATE');
          if (insuranceIndex >= 0) requiredTypes.splice(insuranceIndex, 1);
        }
        const buyerCountry = String((payment as any).buyer_country || '').trim().toUpperCase();
        const euCountries = new Set([
          'AUSTRIA', 'BELGIUM', 'BULGARIA', 'CROATIA', 'CYPRUS', 'CZECHIA', 'CZECH REPUBLIC',
          'DENMARK', 'ESTONIA', 'FINLAND', 'FRANCE', 'GERMANY', 'GREECE', 'HUNGARY', 'IRELAND',
          'ITALY', 'LATVIA', 'LITHUANIA', 'LUXEMBOURG', 'MALTA', 'NETHERLANDS', 'POLAND',
          'PORTUGAL', 'ROMANIA', 'SLOVAKIA', 'SLOVENIA', 'SPAIN', 'SWEDEN',
        ]);
        if (euCountries.has(buyerCountry)) requiredTypes.push('EUDR_STATEMENT');
        const missingDocuments = requiredTypes.filter((type) => !availableTypes.has(type));
        if (missingDocuments.length > 0) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'MISSING_REQUIRED_DOCUMENTS',
              message: `Upload the required payment documents before submitting: ${missingDocuments.join(', ')}.`,
              missingDocuments,
            },
            timestamp: new Date().toISOString(),
          });
        }

      const documentPayload = documentIds;

      const result = await fabricService.invokeChaincode('SubmitPaymentDocuments', [
        paymentID,
        JSON.stringify(documentPayload),
      ], 'ECTAMSP');

      if (result.success) {
        logger.info(`✅ [PAYMENT] Documents submitted for: ${paymentID}`);
        // M4: mirror the intermediate state to PG (ledger-first,
        // best-effort — the chain call above already succeeded).
        await mirrorPaymentStatus(paymentID, 'DOCUMENTS_SUBMITTED');
        // Audit: this chain move never wrote an audit_trail row.
        // Best-effort — a failed audit write must not fail the move.
        await logAuditBestEffort(req, {
          entityType: 'PAYMENT',
          entityId: paymentID,
          action: 'SUBMIT_DOCUMENTS',
          newValue: 'DOCUMENTS_SUBMITTED',
          blockchainTxId: result.txId || undefined,
          metadata: { documentCount: documentPayload.length, documentIds: documentPayload, blockchainTxId: result.txId || null },
        }, `payment ${paymentID} submit-documents`);
        CacheInvalidation.paymentsAll();
        await notificationService.emitWorkflowEvent({
          type: 'payment_documents_submitted',
          title: 'Payment documents submitted',
          message: `Documents for payment ${paymentID} were submitted and are ready for bank examination.`,
          entityType: 'payment',
          entityId: paymentID,
          paymentId: paymentID,
          exporterId: submittingExporterId,
          severity: 'info',
          roles: ['BANKS', 'EXPORTER'],
          actionUrl: '/portals/exporter?tab=payments',
          actionUrls: {
            BANKS: '/portals/banks?tab=document-examination',
            EXPORTER: '/portals/exporter?tab=payments',
          },
        });

        res.json({
          success: true,
          message: 'Payment documents submitted successfully',
          data: withTxId(result.data, result.txId),
          txId: result.txId,
          timestamp: new Date().toISOString(),
        });
      } else {
        logger.error(`❌ [PAYMENT] Failed to submit documents: ${result.error}`);
        res.status(400).json({
          success: false,
          error: {
            code: 'SUBMISSION_FAILED',
            message: result.error || 'Failed to submit documents',
          },
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error) {
      logger.error('[PAYMENT] Error submitting documents:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * Bank rejects the current submitted set. A rejected document review is the
 * only path that allows the exporter to correct files and resubmit.
 */
router.post('/:paymentID/documents/reject',
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER', 'BANK_CHECKER']),
  [
    param('paymentID').notEmpty().withMessage('Payment ID is required'),
    body('reason').isString().trim().isLength({ min: 10, max: 2000 })
      .withMessage('A rejection reason between 10 and 2000 characters is required'),
  ],
  validateRequest,
  requireServiceCharge(async (req) => ({
    serviceCode: 'BANK_DOCUMENT_EXAMINATION',
    referenceId: String(req.params.paymentID),
    payerId: (await getLedgerPaymentExporterId(String(req.params.paymentID))) || '',
  })),
  async (req: Request, res: Response) => {
    const { paymentID } = req.params;
    const reason = String(req.body.reason || '').trim();
    try {
      const exporterId = await getLedgerPaymentExporterId(paymentID);
      const result = await fabricService.invokeChaincode(
        'RejectPaymentDocuments',
        [paymentID, reason],
        'BanksMSP',
      );
      if (!result.success) {
        const notFound = /does not exist/i.test(result.error || '');
        return res.status(notFound ? 404 : 409).json({
          success: false,
          error: {
            code: notFound ? 'PAYMENT_NOT_FOUND' : 'DOCUMENT_REJECTION_FAILED',
            message: result.error || 'Payment documents could not be rejected',
          },
          timestamp: new Date().toISOString(),
        });
      }

      await mirrorPaymentStatus(paymentID, 'REJECTED');
      await logAuditBestEffort(req, {
        entityType: 'PAYMENT',
        entityId: paymentID,
        action: 'REJECT_DOCUMENTS',
        newValue: 'REJECTED',
        blockchainTxId: result.txId || undefined,
        metadata: { reason, blockchainTxId: result.txId || null },
      }, `payment ${paymentID} reject-documents`);
      CacheInvalidation.paymentsAll();
      await notificationService.emitWorkflowEvent({
        type: 'payment_documents_rejected',
        title: `Payment documents rejected`,
        message: `Payment ${paymentID} was rejected. The exporter can correct and resubmit the documents.`,
        entityType: 'payment', entityId: paymentID, severity: 'warning',
        roles: ['BANKS', 'EXPORTER'],
        exporterId,
        paymentId: paymentID,
        actionUrl: '/portals/exporter?tab=payments',
        actionUrls: {
          BANKS: '/portals/banks?tab=document-examination',
          EXPORTER: '/portals/exporter?tab=payments',
        },
      });

      return res.json({
        success: true,
        message: 'Payment documents rejected; the exporter may correct and resubmit them.',
        data: withTxId(result.data, result.txId),
        txId: result.txId,
        timestamp: new Date().toISOString(),
      });
    } catch (error: any) {
      logger.error(`[PAYMENT] Error rejecting documents for ${paymentID}:`, error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/payments/{paymentID}/verify:
 *   post:
 *     summary: Verify payment documents
 *     tags: [Payments]
 *     parameters:
 *       - in: path
 *         name: paymentID
 *         required: true
 *         schema:
 *           type: string
 *         description: Payment ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - verifiedBy
 *               - comments
 *             properties:
 *               verifiedBy:
 *                 type: string
 *               comments:
 *                 type: string
 *     responses:
 *       200:
 *         description: Documents verified successfully
 *       400:
 *         description: Invalid input data
 *       500:
 *         description: Internal server error
 */
// This is the sole bank review action for payment documents. The UI submits
// the actual checklist and reviewer comments here; no LC-only review route is
// used for the canonical shipment payment.
router.post('/:paymentID/verify',
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER', 'BANK_CHECKER']),
  [
    param('paymentID').notEmpty().withMessage('Payment ID is required'),
    body('verifiedBy').notEmpty().withMessage('Verified by is required'),
    body('comments').optional().isString(),
  ],
  validateRequest,
  requireServiceCharge(async (req) => ({
    serviceCode: 'BANK_DOCUMENT_EXAMINATION',
    referenceId: String(req.params.paymentID),
    payerId: (await getLedgerPaymentExporterId(String(req.params.paymentID))) || '',
  })),
  async (req: Request, res: Response) => {
    try {
      const { paymentID } = req.params;
      const { verifiedBy, comments } = req.body;

      logger.info(`[PAYMENT] Verifying documents for payment: ${paymentID}`);

      const evidenceGate = await checkPaymentDocumentsForReview(paymentID);
      if (!evidenceGate.ok) {
        return res.status(evidenceGate.status).json({
          success: false,
          error: { code: evidenceGate.code, message: evidenceGate.message },
          timestamp: new Date().toISOString(),
        });
      }

      const shipmentLinkGate = await ensurePaymentShipmentLink(paymentID);
      if (!shipmentLinkGate.ok) {
        return res.status(shipmentLinkGate.status).json({
          success: false,
          error: { code: shipmentLinkGate.code, message: shipmentLinkGate.message },
          timestamp: new Date().toISOString(),
        });
      }

      const result = await fabricService.invokeChaincode('VerifyPaymentDocuments', [
        paymentID,
        verifiedBy,
        comments || 'Documents verified against LC terms',
      ], 'BanksMSP');

      if (result.success) {
        logger.info(`✅ [PAYMENT] Documents verified for: ${paymentID}`);
        // M4: mirror the intermediate state to PG (ledger-first,
        // best-effort — the chain call above already succeeded).
        await mirrorPaymentStatus(paymentID, 'VERIFIED');
        await mirrorLinkedPaymentWorkflowState(paymentID, undefined, fabricService, postgresDb, logger);
        // Audit: this chain move never wrote an audit_trail row.
        // Best-effort — a failed audit write must not fail the move.
        await logAuditBestEffort(req, {
          entityType: 'PAYMENT',
          entityId: paymentID,
          action: 'VERIFY_DOCUMENTS',
          newValue: 'VERIFIED',
          blockchainTxId: result.txId || undefined,
          metadata: { verifiedBy, comments, blockchainTxId: result.txId || null },
        }, `payment ${paymentID} verify-documents`);
        CacheInvalidation.paymentsAll();
        await notificationService.emitWorkflowEvent({
          type: 'payment_documents_verified',
          title: 'Payment documents verified',
          message: `The bank verified the documents for payment ${paymentID}.`,
          entityType: 'payment',
          entityId: paymentID,
          paymentId: paymentID,
          exporterId: await getLedgerPaymentExporterId(paymentID),
          severity: 'success',
          roles: ['BANKS', 'EXPORTER'],
          actionUrl: '/portals/exporter?tab=payments',
          actionUrls: {
            BANKS: '/portals/banks?tab=document-examination',
            EXPORTER: '/portals/exporter?tab=payments',
          },
        });

        res.json({
          success: true,
          message: 'Payment documents verified successfully',
          data: withTxId(result.data, result.txId),
          txId: result.txId,
          timestamp: new Date().toISOString(),
        });
      } else {
        logger.error(`❌ [PAYMENT] Failed to verify documents: ${result.error}`);
        // M-9 probe fix: the chaincode reports a missing payment as
        // "VerifyPaymentDocuments: payment <id> does not exist"
        // (payment.go) — that is a 404, not a 400 chain failure.
        // The /does not exist/ match is the chaincode's own wording for
        // a missing ledger record, distinct from every other verify
        // failure (wrong status, validation), which stay 400.
        if (/does not exist/i.test(result.error || '')) {
          return res.status(404).json({
            success: false,
            error: {
              code: 'PAYMENT_NOT_FOUND',
              message: result.error || `Payment ${paymentID} does not exist`,
            },
            timestamp: new Date().toISOString(),
          });
        }
        res.status(400).json({
          success: false,
          error: {
            code: 'VERIFICATION_FAILED',
            message: result.error || 'Failed to verify documents',
          },
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error) {
      logger.error('[PAYMENT] Error verifying documents:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * Retired payment-level SWIFT shortcuts. The SWIFT message lifecycle has one
 * canonical record and is handled in the Banks portal Communication & Issues tab.
 */
router.post('/:paymentID/swift/initiate',
  authMiddleware,
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER']),
  (_req: Request, res: Response) => res.status(410).json({
    success: false,
    error: {
      code: 'DEPRECATED_PAYMENT_SWIFT_ENDPOINT',
      message: 'Create and process the linked MT103 through the canonical SWIFT Messages workflow. Payment status is advanced only from its linked SWIFT message.',
    },
    timestamp: new Date().toISOString(),
  }),
);

router.post('/:paymentID/swift/confirm',
  authMiddleware,
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER']),
  (_req: Request, res: Response) => res.status(410).json({
    success: false,
    error: {
      code: 'DEPRECATED_PAYMENT_SWIFT_ENDPOINT',
      message: 'Record buyer-bank receipt against the linked MT103 in the canonical SWIFT Messages workflow.',
    },
    timestamp: new Date().toISOString(),
  }),
);
/**
 * @swagger
 * /api/v1/payments/{paymentID}/settle:
 *   post:
 *     summary: Settle payment with NBE retention
 *     tags: [Payments]
 *     parameters:
 *       - in: path
 *         name: paymentID
 *         required: true
 *         schema:
 *           type: string
 *         description: Payment ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - exchangeRate
 *               - retentionRate
 *               - payingBank
 *               - payingBankBIC
 *               - swiftReference
 *               - nbeApprovalRef
 *             properties:
 *               exchangeRate:
 *                 type: string
 *               retentionRate:
 *                 type: string
 *               payingBank:
 *                 type: string
 *               payingBankBIC:
 *                 type: string
 *               swiftReference:
 *                 type: string
 *               nbeApprovalRef:
 *                 type: string
 *     responses:
 *       200:
 *         description: Payment settled successfully
 *       400:
 *         description: Invalid input data
 *       500:
 *         description: Internal server error
 */
router.post('/:paymentID/settle',
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER', 'BANK_OFFICER', 'FOREX_OFFICER']),
  [
    param('paymentID').notEmpty().withMessage('Payment ID is required'),
    body('exchangeRate').isFloat({ gt: 0 }).withMessage('Exchange rate must be greater than 0'),
    body('retentionRate').isFloat({ gt: 0, max: 100 }).withMessage('Retention rate must be between 0 and 100'),
    body('payingBank').notEmpty().withMessage('Paying bank is required'),
    bicValidator('payingBankBIC', 'Paying bank BIC'),
    body('swiftReference').notEmpty().withMessage('SWIFT reference is required'),
    body('nbeApprovalRef').notEmpty().withMessage('NBE approval reference is required'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { paymentID } = req.params;
      const { exchangeRate, retentionRate, payingBank, payingBankBIC, swiftReference, nbeApprovalRef } = req.body;

      logger.info(`[PAYMENT] Settling payment: ${paymentID}`);

      // Get current payment status for validation
      const paymentData = await fabricService.queryChaincode('ReadPayment', [paymentID]);
      if (!paymentData.success) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Payment not found' },
          timestamp: new Date().toISOString(),
        });
      }
      
      const currentStatus = paymentData.data?.status || paymentData.data?.Status || 'PENDING';
      
      // Validate status transition
      const isValid = statusManager.validateTransition('PAYMENT', currentStatus, 'SETTLED');
      if (!isValid) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_TRANSITION',
            message: `Cannot settle payment: Invalid status transition from ${currentStatus} to SETTLED`,
            allowedStatuses: statusManager.getNextStatuses('PAYMENT', currentStatus),
          },
          timestamp: new Date().toISOString(),
        });
      }

      await fabricService.connectAsOrg('BanksMSP'); // Banks settle payments

      // Preflight SWIFT lookup gives the portal a useful error before
      // submission. SettlePayment independently enforces the exact linked,
      // settled MT103 on-ledger for LC-backed payments.
      const swiftGuard = await checkSwiftForSettle(paymentID, swiftReference, currentStatus, paymentData.data);
      if (!swiftGuard.ok) {
        return res.status(swiftGuard.status).json({
          success: false,
          error: {
            code: swiftGuard.code,
            message: swiftGuard.message,
          },
          timestamp: new Date().toISOString(),
        });
      }

      // Settle on-chain via the canonical helper (TEST-STATUS-MATRIX
      // §17 #14) — the same SettlePayment call releasePayment makes.
      const result = await paymentService.settleOnChain({
        paymentID,
        exchangeRate: exchangeRate.toString(),
        retentionRate: retentionRate.toString(),
        payingBank,
        payingBankBIC,
        swiftReference,
        nbeApprovalRef,
      });

      if (result.success) {
        // Update status with cascading effects (LC, Forex, Contract statuses)
        await statusManager.updateEntityStatus('PAYMENT', paymentID, currentStatus, 'SETTLED');

        // Mirror into Postgres: the old handler only updated the chain, so
        // the payments row kept its pre-settlement status. Best-effort —
        // the settlement already committed on-chain.
        // Obs. 2 (2026-11-16): the mirror updated status only, so the row
        // kept blockchain_tx_id from InitiatePayment even after settle.
        // Point it at the settle tx too (COALESCE keeps the old tx when
        // the settle result carries none) — the same way the initiate
        // handler sets it.
        try {
          await postgresDb.run(
            `UPDATE payments SET status = 'SETTLED', blockchain_tx_id = COALESCE($2, blockchain_tx_id) WHERE payment_id = $1`,
            [paymentID, result.txId || null]
          );
        } catch (mirrorErr) {
          logger.warn(`[PAYMENT] Could not mirror settlement of ${paymentID} to Postgres:`, mirrorErr);
        }

        // Mirror both ledger-side cascades (LC and NBE forex) only after
        // confirming their committed ledger states. Never mirror a guessed
        // status or turn a committed Fabric settlement into an API failure.
        await mirrorLinkedPaymentWorkflowState(paymentID, paymentData.data, fabricService, postgresDb, logger);
        
        logger.info(`✅ [PAYMENT] Payment settled: ${paymentID} (${currentStatus} → SETTLED)`);
        // Leftover 2: the settle route's SettlePayment call never left
        // a blockchain_signatures row, unlike release/convert.
        // Record it best-effort (recordChainSignature catches
        // internally and dedupes by txId) so a failed PG write cannot
        // turn a committed settlement into a 500.
        await paymentService.recordSettleSignature({
          paymentID,
          txId: result.txId || null,
          signerUsername: (req as any).user?.username || 'bank_admin',
        });
        // Step 15: the settle route also never left an audit_trail row
        // (release/convert/initiate all log theirs), so a settled
        // payment had no audit row carrying the SettlePayment txId.
        // Best-effort like the signature above — auditService.log()
        // never throws, so a failed audit write cannot turn a
        // committed settlement into a 500.
        try {
          const { AuditService } = await import('../services/auditService');
          await AuditService.getInstance().log({
            entityType: 'PAYMENT',
            entityId: paymentID,
            action: 'SETTLE',
            performedBy: (req as any).user?.username || 'bank_admin',
            organization: (req as any).user?.organization || 'BANKS',
            performedByOrg: (req as any).user?.organization || 'BANKS',
            oldValue: currentStatus,
            newValue: 'SETTLED',
            reason: `Payment settled (${currentStatus} → SETTLED)`,
            // Shared audit contract: top-level operation txId — the
            // SettlePayment tx (metadata already carries it).
            blockchainTxId: result.txId || undefined,
            metadata: {
              status: 'SETTLED',
              exchangeRate,
              retentionRate,
              payingBank,
              payingBankBIC,
              swiftReference,
              blockchainTxId: result.txId || null,
            },
          });
        } catch (auditErr) {
          logger.warn(`[PAYMENT] Could not write settle audit row for ${paymentID}:`, auditErr);
        }
        // In-app notification (persisted feed + live WS broadcast).
        await notificationService.emitWorkflowEvent({
          type: 'payment_settled',
          title: `Payment ${paymentID} settled`,
          message: `Payment ${paymentID} has been settled (${currentStatus} → SETTLED).`,
          entityType: 'payment', entityId: paymentID, severity: 'success',
          roles: ['BANKS', 'NBE', 'EXPORTER'],
          exporterId: paymentData.data?.exporterId || paymentData.data?.ExporterID || paymentData.data?.ExporterId,
          paymentId: paymentID,
          actionUrl: '/portals/exporter?tab=payments',
          actionUrls: {
            BANKS: '/portals/banks?tab=lc-settlements',
            NBE: '/portals/nbe?tab=payment-release',
            EXPORTER: '/portals/exporter?tab=payments',
          },
        });
        // ECTA's final-audit checklist reads these milestones from the
        // canonical payment ledger. Notify only the ECTA role with a
        // shipment-scoped refresh signal; do not broadcast payment amounts
        // or bank details to the authority portal.
        const settledShipmentId = String(
          paymentData.data?.shipmentId || paymentData.data?.ShipmentID || ''
        ).trim();
        if (settledShipmentId) {
          await notificationService.emitWorkflowEvent({
            type: 'post_delivery_milestone_updated',
            title: 'Delivered shipment payment milestone updated',
            message: `Bank settlement was recorded for delivered shipment ${settledShipmentId}. Refresh its ECTA final-audit checklist.`,
            entityType: 'post_delivery',
            entityId: settledShipmentId,
            severity: 'success',
            roles: ['ECTA'],
            actionUrl: '/portals/ecta?tab=post-delivery-audits',
          });
        }
        // Settling moves the payment INTO the pending-release set, so
        // drop the cached full payment list — otherwise the tab misses
        // it for up to 30s (same invalidation as the release path).
        CacheInvalidation.paymentsAll();
        // Leftover 2: carry blockchainTxId alongside txId, top-level
        // and under data, the way convert/release do — the old settle
        // response had no blockchainTxId anywhere.
        const settleData: any = withTxId(result.data, result.txId);
        if (settleData && typeof settleData === 'object' && !Array.isArray(settleData)) {
          settleData.blockchainTxId = result.txId || null;
        }
        res.json({
          success: true,
          message: 'Payment settled successfully',
          data: settleData,
          txId: result.txId,
          blockchainTxId: result.txId || null,
          timestamp: new Date().toISOString(),
        });
      } else {
        logger.error(`❌ [PAYMENT] Failed to settle payment: ${result.error}`);
        res.status(400).json({
          success: false,
          error: {
            code: 'SETTLEMENT_FAILED',
            message: result.error || 'Failed to settle payment',
          },
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error) {
      logger.error('[PAYMENT] Error settling payment:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/payments/{paymentID}/confirm:
 *   put:
 *     summary: NBE confirms the bank-settled payment
 *     tags: [Payments]
 *     parameters:
 *       - in: path
 *         name: paymentID
 *         required: true
 *         schema:
 *           type: string
 *         description: Payment ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - confirmedBy
 *               - confirmationType
 *             properties:
 *               confirmedBy:
 *                 type: string
 *               confirmationType:
 *                 type: string
 *                 enum: [NBE_APPROVAL]
 *               remarks:
 *                 type: string
 *     responses:
 *       200:
 *         description: Payment confirmed successfully
 *       400:
 *         description: Invalid input data
 *       404:
 *         description: Payment not found
 *       500:
 *         description: Internal server error
 */
router.put('/:paymentID/confirm',
  requireRole(['NBE', 'NBE_ADMIN', 'NBE_APPROVER', 'NBE_OFFICER', 'ADMIN']),
  [
    param('paymentID').notEmpty().withMessage('Payment ID is required'),
    body('confirmedBy').notEmpty().withMessage('Confirmed by is required'),
    body('confirmationType').equals('NBE_APPROVAL').withMessage('Only NBE settlement confirmation is supported here.'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { paymentID } = req.params;
      const { confirmedBy, confirmationType, remarks } = req.body;

      logger.info(`[PAYMENT] Confirming payment: ${paymentID} by ${confirmedBy}`);

      // Bank document approval and payment settlement are separate earlier
      // actions. This endpoint records only the final NBE confirmation.
      await fabricService.connectAsOrg('NBEMSP');

      const result = await fabricService.invokeChaincode('ConfirmSettlement', [
        paymentID,
        confirmedBy,
        confirmationType,
        remarks || '',
      ], 'NBEMSP');

      if (result.success) {
        logger.info(`✅ [PAYMENT] Payment confirmed successfully: ${paymentID}`);
        // LEG3 F5: mirror the confirmation into PG. The old handler
        // wrote to the ledger only, so PG payments.status stayed
        // SETTLED while the ledger said CONFIRMED. The chain write
        // already landed, so a PG failure must not turn this into a
        // 500 (a retry would fail — only SETTLED payments can be
        // confirmed); log it loudly and flag it in the response.
        let pgMirrorFailed = false;
        try {
          await postgresDb.run(
            `UPDATE payments SET status = 'CONFIRMED' WHERE payment_id = $1`,
            [paymentID]
          );
        } catch (pgErr) {
          pgMirrorFailed = true;
          logger.error(`[PAYMENT] Confirm landed on-chain but the PG mirror failed for ${paymentID}:`, pgErr);
        }
        CacheInvalidation.paymentsAll();
        // Audit: this chain move never wrote an audit_trail row.
        // Best-effort — a failed audit write must not fail the move.
        await logAuditBestEffort(req, {
          entityType: 'PAYMENT',
          entityId: paymentID,
          action: 'CONFIRM',
          oldValue: 'SETTLED',
          newValue: 'CONFIRMED',
          blockchainTxId: result.txId || undefined,
          metadata: { confirmedBy, confirmationType, remarks, blockchainTxId: result.txId || null },
        }, `payment ${paymentID} confirm`);

        // The exporter portal is driven by the payment ledger status. Emit
        // the final transition after CONFIRMED lands so connected exporter
        // sessions reload their payment cards and workflow without waiting
        // for a manual refresh. emitWorkflowEvent resolves the exporter from
        // the canonical payment link and safely skips delivery if unavailable.
        await notificationService.emitWorkflowEvent({
          type: 'payment_confirmed',
          title: `Payment ${paymentID} confirmed by NBE`,
          message: `The settlement for payment ${paymentID} is confirmed on the ledger.`,
          entityType: 'payment',
          entityId: paymentID,
          severity: 'success',
          roles: ['NBE', 'BANKS', 'EXPORTER'],
          exporterId: await getLedgerPaymentExporterId(paymentID),
          paymentId: paymentID,
          actionUrl: '/portals/exporter?tab=payments',
          actionUrls: {
            BANKS: '/portals/banks?tab=payments',
            NBE: '/portals/nbe?tab=payment-release',
            EXPORTER: '/portals/exporter?tab=payments',
          },
        });

        res.json({
          success: true,
          message: 'Payment settlement confirmed',
          data: withTxId(result.data, result.txId),
          txId: result.txId,
          ...(pgMirrorFailed ? { pgMirrorFailed: true } : {}),
          timestamp: new Date().toISOString(),
        });
      } else {
        logger.error(`❌ [PAYMENT] Failed to confirm payment: ${result.error}`);
        res.status(400).json({
          success: false,
          error: {
            code: 'CONFIRMATION_FAILED',
            message: result.error || 'Failed to confirm payment',
          },
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error) {
      logger.error('[PAYMENT] Error confirming payment:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * POST /api/v1/payments/:paymentID/convert-retention
 * LEG3 M-5: convert the retained policy portion of a payment from USD
 * to Birr. PaymentService.convertRetention existed with NO route and NO
 * UI caller, so RETENTION_CONVERTED was unreachable — and its PG update
 * referenced columns that did not exist (migration 073) while the
 * chaincode function it called did not exist either (payment.go
 * ConvertRetention, seq 8). All three layers now exist.
 */
router.post('/:paymentID/convert-retention',
  authMiddleware,
  requireRole(['NBE', 'NBE_ADMIN', 'NBE_APPROVER', 'NBE_OFFICER', 'ADMIN']),
  [
    param('paymentID').notEmpty().withMessage('Payment ID is required'),
    body('exchangeRate').isFloat({ gt: 0 }).withMessage('Exchange rate must be greater than 0'),
    body('amountBirr').isFloat({ gt: 0 }).withMessage('Converted amount (Birr) must be greater than 0'),
    body('convertedBy').notEmpty().withMessage('Converted by is required'),
    body('conversionRef').notEmpty().withMessage('Conversion reference is required'),
    body('conversionDate').notEmpty().withMessage('Conversion date is required'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { paymentID } = req.params;
      const { exchangeRate, amountBirr, convertedBy, conversionRef, conversionDate } = req.body;
      const user = (req as any).user;

      logger.info(`[PAYMENT] Converting retention for payment: ${paymentID}`);

      const result = await paymentService.convertRetention({
        paymentID,
        exchangeRate: Number(exchangeRate),
        amountBirr: Number(amountBirr),
        convertedBy,
        conversionRef,
        conversionDate,
        userId: String(user?.userId || user?.sub || convertedBy),
        userOrg: user?.organization || user?.org || 'NBE',
      });

      res.json({
        success: true,
        message: 'Retention converted successfully',
        data: result,
        // N7: top-level txId, mirroring the release route — the convert
        // response used to carry no txId at all (the NBE portal's
        // "Blockchain TX" suffix was always empty for conversions).
        txId: (result as any).txId || null,
        timestamp: new Date().toISOString(),
      });
    } catch (error: any) {
      logger.error('[PAYMENT] Error converting retention:', error);
      const message = error?.message || 'Internal server error';
      // F-8: client-state failures (not found, already converted, wrong
      // on-chain status) are 4xx, not 500.
      if (/not found/i.test(message)) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message },
          timestamp: new Date().toISOString(),
        });
      }
      if (/already converted/i.test(message) || /cannot have its retention converted|must be CONFIRMED|must record proceeds release before retention conversion|no settled retention amount|must equal the ledger retention/i.test(message)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_STATE', message },
          timestamp: new Date().toISOString(),
        });
      }
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/payments:
 *   get:
 *     summary: Get all payments
 *     tags: [Payments]
 *     parameters:
 *       - in: query
 *         name: shipmentID
 *         schema:
 *           type: string
 *         description: Filter by shipment ID
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *         description: Filter by payment status
 *       - in: query
 *         name: dateFrom
 *         schema:
 *           type: string
 *           format: date
 *         description: Filter from date
 *       - in: query
 *         name: dateTo
 *         schema:
 *           type: string
 *           format: date
 *         description: Filter to date
 *     responses:
 *       200:
 *         description: List of payments retrieved successfully
 *       500:
 *         description: Internal server error
 */
router.get('/', authMiddleware, async (req: Request, res: Response) => {
  try {
    const { shipmentID, status, dateFrom, dateTo, exporterID } = req.query;
    const authenticatedUser = (req as any).user || {};
    let effectiveExporterID = exporterID ? String(exporterID) : '';
    if (String(authenticatedUser.role || '').toUpperCase() === 'EXPORTER') {
      const ownExporterID = String(authenticatedUser.exporterId || '').trim();
      if (!ownExporterID) {
        return res.status(403).json({
          success: false,
          error: { code: 'EXPORTER_ID_MISSING', message: 'The authenticated exporter account has no linked exporter ID.' },
          timestamp: new Date().toISOString(),
        });
      }
      if (effectiveExporterID && effectiveExporterID.toLowerCase() !== ownExporterID.toLowerCase()) {
        return res.status(403).json({
          success: false,
          error: { code: 'PAYMENT_ACCESS_DENIED', message: 'You can only view payments linked to your exporter account.' },
          timestamp: new Date().toISOString(),
        });
      }
      effectiveExporterID = ownExporterID;
    }

    logger.info('[PAYMENT] 🔗 Fetching payments DIRECTLY from Hyperledger Fabric blockchain');
    logger.info('[PAYMENT] Filters:', { shipmentID, status, dateFrom, dateTo, exporterID });

    // Query blockchain first; fall back to the PostgreSQL mirror when the
    // ledger is unreachable (dev mode / no Fabric host). The mirror is the
    // same best-effort pattern used by GET /shipments and the customs
    // clear handler: honest source labelling, no fabricated tx ids.
    // QueryAllPayments is the deployed ledger query. There is no
    // GetPaymentsByShipment transaction; filter its shipmentId field below
    // so a missing chaincode method can never fall back to unrelated rows.
    const result = await fabricService.queryChaincode('QueryAllPayments', []);

    let payments: any[] = [];
    let source = 'blockchain';
    if (!result.success) {
      logger.warn(`[PAYMENT] Blockchain query failed, falling back to PostgreSQL: ${result.error}`);
      try {
        const { DatabaseService } = await import('../services/databaseService');
        const db = DatabaseService.getInstance();
        const where: string[] = [];
        const parameters: any[] = [];
        if (shipmentID) {
          parameters.push(shipmentID as string);
          where.push(`shipment_id = $${parameters.length}`);
        }
        if (effectiveExporterID) {
          parameters.push(effectiveExporterID);
          where.push(`exporter_id = $${parameters.length}`);
        }
        const dbQuery = `SELECT * FROM payments${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC`;
        const dbPayments = await db.all(dbQuery, parameters);
        source = 'database';
        payments = dbPayments.map((p: any) => ({
          paymentId: p.payment_id,
          paymentID: p.payment_id,
          contractId: p.contract_id,
          exporterId: p.exporter_id,
          shipmentId: p.shipment_id,
          lcId: p.lc_id,
          lcNumber: p.lc_number,
          amount: p.amount != null ? parseFloat(p.amount) : 0,
          currency: p.currency,
          status: p.status,
          paymentTrackingStatus: p.payment_tracking_status,
          swiftReference: p.swift_reference,
          retentionRate: p.retention_rate != null ? parseFloat(p.retention_rate) : null,
          retainedAmount: p.retention_amount != null ? parseFloat(p.retention_amount) : null,
          releaseAmount: p.release_amount != null ? parseFloat(p.release_amount) : null,
          paymentMethod: p.payment_method,
          paymentDate: p.payment_date,
          blockchainTxId: p.blockchain_tx_id,
          notes: p.notes,
          createdAt: p.created_at,
        }));
        logger.info(`[PAYMENT] Loaded ${payments.length} payments from PostgreSQL (fallback)`);
      } catch (pgError: any) {
        logger.error(`[PAYMENT] PostgreSQL fallback failed: ${pgError.message}`);
        return res.status(500).json({
          success: false,
          error: {
            code: 'BLOCKCHAIN_QUERY_FAILED',
            message: result.error || 'Failed to query blockchain'
          },
          source: 'blockchain',
          timestamp: new Date().toISOString()
        });
      }
    } else {
      payments = result.data || [];
      if (shipmentID) {
        const requestedShipmentID = String(shipmentID).trim().toLowerCase();
        payments = payments.filter((payment: any) =>
          String(payment.shipmentId || payment.ShipmentID || payment.shipment_id || '').trim().toLowerCase() === requestedShipmentID
        );
      }
      logger.info(`[PAYMENT] ✅ Found ${payments.length} payments on blockchain (PURE BLOCKCHAIN, NO CACHE)`);
    }

    // ✅ ENRICH with buyer data from PostgreSQL
    try {
      const { default: dataEnrichmentService } = await import('../services/dataEnrichmentService');
      // Payments link to shipments which link to contracts, so enrich via shipments
      const enrichedPayments: any[] = [];
      for (const payment of payments) {
        const shipmentId = payment.shipmentId || payment.ShipmentID || payment.shipment_id;
        if (shipmentId) {
          const { DatabaseService } = await import('../services/databaseService');
          const db = DatabaseService.getInstance();
          const buyerData = await db.get(`
            SELECT c.buyer_id AS buyer_name, c.buyer_country, c.incoterm
            FROM shipments s
            LEFT JOIN contracts c ON s.contract_id = c.contract_id
            WHERE s.shipment_id = $1
          `, [shipmentId]);
          
          if (buyerData) {
            enrichedPayments.push({
              ...payment,
              buyerName: buyerData.buyer_name,
              buyerCountry: buyerData.buyer_country,
              incoterm: buyerData.incoterm,
            });
          } else {
            enrichedPayments.push(payment);
          }
        } else {
          enrichedPayments.push(payment);
        }
      }
      payments = enrichedPayments;
      logger.info(`[PAYMENT] ✅ Enriched ${payments.length} payments with buyer data`);
    } catch (enrichError) {
      logger.warn('[PAYMENT] ⚠️  Could not enrich payments with buyer data:', enrichError);
    }

    // ✅ NORMALIZE and CALCULATE fields
    const exchangeRateService = require('../services/exchangeRateService').exchangeRateService;
    const getPositiveRate = (value: any): number | null => {
      const rate = Number(value);
      return Number.isFinite(rate) && rate > 0 ? rate : null;
    };
    const needsLedgerRate = payments.some((payment: any) =>
      getPositiveRate(payment.exchangeRate ?? payment.ExchangeRate) === null &&
      payment.amountBirr == null && payment.AmountBirr == null
    );
    let ledgerUsdRate: number | null = null;
    if (needsLedgerRate) {
      try {
        ledgerUsdRate = await exchangeRateService.getCurrentRate('USD');
      } catch (rateError: any) {
        logger.warn('[PAYMENT] No active ledger USD rate; leaving unconverted amounts unset:', rateError.message);
      }
    }
    payments = payments.map((payment: any) => {
      const amount = Number(payment.amount ?? payment.Amount ?? payment.amount_usd ?? 0);
      const exchangeRate = getPositiveRate(payment.exchangeRate ?? payment.ExchangeRate) ?? ledgerUsdRate;
      const rawRetentionRate = Number(payment.retentionRate ?? payment.RetentionRate ?? 0);
      const retentionRate = Number.isFinite(rawRetentionRate) && rawRetentionRate >= 0 && rawRetentionRate <= 100
        ? rawRetentionRate
        : null;
      const storedAmountBirr = payment.amountBirr ?? payment.AmountBirr;
      const existingRetainedAmount = payment.retainedAmount ?? payment.RetainedAmount;
      const retainedAmount = existingRetainedAmount != null
        ? Number(existingRetainedAmount)
        : (retentionRate === null ? null : Math.round(amount * retentionRate) / 100);
      const existingConvertedAmount = payment.convertedAmount ?? payment.ConvertedAmount;
      const convertedAmount = existingConvertedAmount != null
        ? Number(existingConvertedAmount)
        : (retainedAmount === null ? null : Math.max(0, amount - retainedAmount));
      const amountBirr = storedAmountBirr != null
        ? Number(storedAmountBirr)
        : (exchangeRate === null || convertedAmount === null ? null : convertedAmount * exchangeRate);
      const advancePercentage = payment.advancePercentage || 0;
      const advanceAmount = payment.advanceAmount || (amount * (advancePercentage / 100));
      const balanceAmount = payment.balanceAmount || (amount - advanceAmount);
      
      return {
        ...payment,
        exchangeRate,
        retentionRate,
        amountBirr,
        retainedAmount,
        convertedAmount,
        retentionReleased: payment.retentionReleased ?? payment.RetentionReleased ?? false,
        retentionConverted: payment.retentionConverted ?? payment.RetentionConverted ?? false,
        retentionExchangeRate: payment.retentionExchangeRate ?? payment.RetentionExchangeRate ?? null,
        retentionAmountBirr: payment.retentionAmountBirr ?? payment.RetentionAmountBirr ?? null,
        advanceAmount,
        balanceAmount,
        // Ensure shipmentId is populated
        shipmentId: payment.shipmentId || payment.ShipmentID || payment.shipment_id || '',
        // Ensure verifiedById is populated
        verifiedById: payment.verifiedById || payment.verifiedBy || '',
      };
    });

    // Apply blockchain-side filters (status, exporter, dates)
    if (status) {
      payments = payments.filter((p: any) => 
        (p.status || p.Status) === status
      );
    }

    if (effectiveExporterID) {
      payments = payments.filter((p: any) => 
        String(p.exporterId || p.ExporterID || p.exporter_id || '').toLowerCase() === effectiveExporterID.toLowerCase()
      );
    }

    if (dateFrom || dateTo) {
      payments = payments.filter((payment: any) => {
        const paymentDate = new Date(payment.paymentDate || payment.payment_date || payment.timestamp);
        if (dateFrom && paymentDate < new Date(dateFrom as string)) return false;
        if (dateTo && paymentDate > new Date(dateTo as string)) return false;
        return true;
      });
    }

    res.json({
      success: true,
      data: payments,
      count: payments.length,
      source, // 'blockchain' when the ledger answered, 'database' on PG fallback
      blockchainPowered: source === 'blockchain',
      enriched: true, // ✅ Flag showing data is enriched with PostgreSQL
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    logger.error('[PAYMENT] Error retrieving payments:', error);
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

// ✅ NEW: Convenience endpoint for pending payment releases
router.get('/pending-release', authMiddleware, async (req: Request, res: Response) => {
  try {
    const { exporterID, limit = '200' } = req.query;

    logger.info('[PAYMENT] Fetching pending release payments from blockchain');

    // QueryAllPayments is a chaincode evaluate over every payment
    // (~1.4–1.8s measured) for a work-queue tab that is re-read
    // constantly. Cache the raw list 30s: the release action itself
    // re-validates state at write time (ALREADY_RELEASED), so a stale
    // list can never cause a double release, and the release path
    // invalidates this entry the moment a payment leaves the set.
    // The PG exclusion lookup below still runs fresh on every call,
    // so a payment released in the last 30s is filtered out even
    // before the cache entry expires. PG cannot serve the whole list
    // instead: the tab's rows are ledger docs and PG has no release
    // flag of its own (only the retention_status mirror, which is
    // exactly the exclusion used here).
    const servedFromCache = blockchainCache.peek(CacheKeys.paymentsAll());
    let result: any;
    try {
      result = await blockchainCache.get(
        CacheKeys.paymentsAll(),
        async () => {
          const r = await fabricService.queryChaincode('QueryAllPayments', []);
          if (!r.success) throw new Error(r.error || 'Failed to query blockchain');
          return r;
        },
        30 * 1000
      );
    } catch (queryErr: any) {
      logger.error(`[PAYMENT] Blockchain query failed: ${queryErr.message}`);
      return res.status(500).json({
        success: false,
        error: {
          code: 'BLOCKCHAIN_QUERY_FAILED',
          message: queryErr.message || 'Failed to query blockchain'
        },
        timestamp: new Date().toISOString()
      });
    }

    let payments = result.data || [];
    
    // This queue covers both remaining NBE actions. The bank must settle
    // the payment first, then NBE confirms it. A row remains here until
    // BOTH the non-retained release and retention conversion are recorded.
    // Ledger flags are authoritative; the PG mirror cannot hide unfinished
    // work if it is stale or one of the two actions has already completed.
    const releasableStatuses = new Set(['SETTLED', 'CONFIRMED']);
    payments = payments.filter((p: any) =>
      releasableStatuses.has(p.status || p.Status) &&
      !((p.retentionReleased ?? p.RetentionReleased) === true &&
        (p.retentionConverted ?? p.RetentionConverted) === true)
    );

    // Apply exporter filter if provided
    if (exporterID) {
      payments = payments.filter((p: any) => 
        (p.exporterId || p.ExporterID || p.exporter_id) === exporterID
      );
    }

    // Pending-release is a work queue: newest settlements first, so a
    // payment settled moments ago appears at the top immediately.
    // Before this, the list came back in CouchDB key order (oldest
    // first) and was sliced to 50, so a new settlement was invisible
    // once 50+ older unreleased payments existed. Sort key is the
    // ledger createdAt (RFC3339), falling back to paymentDate /
    // updatedAt; rows with no parseable timestamp sink to the bottom.
    // Tiebreak on paymentId for a deterministic order.
    const sortTime = (p: any): number => {
      for (const k of ['createdAt', 'paymentDate', 'updatedAt']) {
        const v = p[k] ?? p[k.charAt(0).toUpperCase() + k.slice(1)];
        if (v) {
          const t = Date.parse(String(v));
          if (!Number.isNaN(t)) return t;
        }
      }
      return 0;
    };
    const sortId = (p: any): string => String(p.paymentId || p.PaymentID || p.payment_id || '');
    payments.sort((a: any, b: any) => {
      const dt = sortTime(b) - sortTime(a);
      if (dt !== 0) return dt;
      return sortId(b).localeCompare(sortId(a));
    });

    // Apply limit (default 200, honoured from the query, capped at 500
    // so a work-queue tab cannot ask for an unbounded ledger dump).
    const limitNum = Math.min(Math.max(parseInt(limit as string) || 200, 1), 500);
    payments = payments.slice(0, limitNum);

    logger.info(`[PAYMENT] Found ${payments.length} pending release payments`);

    res.json({
      success: true,
      data: payments,
      count: payments.length,
      filter: 'pending-release',
      source: servedFromCache ? 'cache' : 'blockchain',
      timestamp: new Date().toISOString()
    });
  } catch (error: any) {
    logger.error('[PAYMENT] Error retrieving pending release payments:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * @swagger
 * /api/v1/payments/{paymentID}:
 *   get:
 *     summary: Get payment details by ID
 *     tags: [Payments]
 *     parameters:
 *       - in: path
 *         name: paymentID
 *         required: true
 *         schema:
 *           type: string
 *         description: Payment ID
 *     responses:
 *       200:
 *         description: Payment details retrieved successfully
 *       404:
 *         description: Payment not found
 *       500:
 *         description: Internal server error
 */
router.get('/:paymentID',
  authMiddleware,
  [param('paymentID').notEmpty().withMessage('Payment ID is required')],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { paymentID } = req.params;

      logger.info(`[PAYMENT] Fetching payment details: ${paymentID}`);

      // The payment's submitted document IDs are ledger state. Prefer Fabric
      // so a bank reviewing an item from the PostgreSQL work-queue fallback
      // still loads the authoritative document links rather than an older
      // mirror row that never stored them.
      const ledgerResult = await fabricService.queryChaincode('ReadPayment', [paymentID]);
      if (ledgerResult.success && ledgerResult.data) {
        return res.json({
          success: true,
          data: ledgerResult.data,
          source: 'blockchain',
          timestamp: new Date().toISOString(),
        });
      }

      // Keep the PostgreSQL fallback for outage visibility. Its payment row
      // does not mirror `documents`, so recover the last submitted ID set
      // from the audit record written by the successful submission route.
      // The response remains explicitly labelled as a database fallback;
      // VerifyPaymentDocuments still revalidates the IDs against Fabric
      // before it can record an approval.
      try {
        const payment = await postgresDb.get(
          'SELECT * FROM payments WHERE payment_id = $1',
          [paymentID]
        );

        if (payment) {
          let documents: any = (payment as any).documents || (payment as any).Documents || [];
          if (typeof documents === 'string') {
            try { documents = JSON.parse(documents); } catch { documents = []; }
          }
          if (!Array.isArray(documents) || documents.length === 0) {
            try {
              const latestSubmission = await postgresDb.get(
                `SELECT metadata->'documentIds' AS document_ids, created_at
                 FROM audit_trail
                 WHERE entity_type = 'PAYMENT' AND entity_id = $1 AND action = 'SUBMIT_DOCUMENTS'
                 ORDER BY created_at DESC NULLS LAST, id DESC
                 LIMIT 1`,
                [paymentID],
              );
              if (Array.isArray(latestSubmission?.document_ids)) {
                documents = latestSubmission.document_ids
                  .map((documentId: any) => String(documentId || '').trim())
                  .filter(Boolean);
              }
              if (latestSubmission?.created_at) {
                (payment as any).documentsSubmittedAt = latestSubmission.created_at;
              }
            } catch (auditError: any) {
              logger.warn(`[PAYMENT] Could not recover submitted document IDs from audit history for ${paymentID}:`, auditError?.message);
            }
          }
          return res.json({
            success: true,
            data: { ...payment, documents, documentEvidenceSource: documents.length > 0 ? 'SUBMISSION_AUDIT' : undefined },
            source: 'database',
            timestamp: new Date().toISOString(),
          });
        }
      } catch (dbError) {
        logger.warn(`[PAYMENT] Database query failed, trying blockchain: ${dbError}`);
      }

      if (ledgerResult.success) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'NOT_FOUND',
            message: `Payment ${paymentID} was not found on the ledger or in the database.`,
          },
          timestamp: new Date().toISOString(),
        });
      }
      return res.status(503).json({
        success: false,
        error: {
          code: 'PAYMENT_STATUS_UNAVAILABLE',
          message: `Could not load payment ${paymentID} from the ledger: ${ledgerResult.error || 'query failed'}`,
        },
        source: 'blockchain',
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      logger.error('[PAYMENT] Error retrieving payment:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/payments/{paymentID}/forex-repatriation:
 *   post:
 *     summary: Record forex repatriation for a payment
 *     tags: [Payments]
 *     parameters:
 *       - in: path
 *         name: paymentID
 *         required: true
 *         schema:
 *           type: string
 *         description: Payment ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - repatriationAmount
 *               - repatriationCurrency
 *               - exchangeRate
 *               - swiftReference
 *               - nbeApprovalRef
 *             properties:
 *               repatriationAmount:
 *                 type: number
 *               repatriationCurrency:
 *                 type: string
 *               exchangeRate:
 *                 type: number
 *               swiftReference:
 *                 type: string
 *               nbeApprovalRef:
 *                 type: string
 *     responses:
 *       200:
 *         description: Forex repatriation recorded successfully
 *       400:
 *         description: Invalid input data
 *       404:
 *         description: Payment not found
 *       500:
 *         description: Internal server error
 */
router.post('/:paymentID/forex-repatriation',
  requireRole(['NBE', 'NBE_ADMIN', 'NBE_APPROVER', 'NBE_OFFICER', 'ADMIN']),
  [
    param('paymentID').notEmpty().withMessage('Payment ID is required'),
    body('repatriationAmount').isFloat({ gt: 0 }).withMessage('Repatriation amount must be greater than 0'),
    body('repatriationCurrency').notEmpty().withMessage('Currency is required'),
    body('exchangeRate').isFloat({ gt: 0 }).withMessage('Exchange rate must be greater than 0'),
    body('swiftReference').trim().notEmpty().withMessage('SWIFT evidence reference is required'),
    body('nbeApprovalRef').trim().notEmpty().withMessage('NBE approval reference is required'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { paymentID } = req.params;
      const {
        repatriationAmount,
        repatriationCurrency,
        exchangeRate,
        swiftReference,
        nbeApprovalRef,
      } = req.body;

      logger.info(`[PAYMENT] Recording forex repatriation for payment: ${paymentID}`);

      // This payment-level action follows NBE settlement confirmation,
      // proceeds release, and retention conversion. Read the canonical
      // payment before writing so stale/mirror-only rows cannot advance the
      // workflow or record terms that do not belong to this payment.
      await fabricService.connectAsOrg('NBEMSP');
      const paymentRead = await fabricService.queryChaincode('ReadPayment', [paymentID]);
      if (!paymentRead.success || !paymentRead.data) {
        const notFound = /not found/i.test(String(paymentRead.error || ''));
        return res.status(notFound ? 404 : 503).json({
          success: false,
          error: {
            code: notFound ? 'PAYMENT_NOT_FOUND' : 'LEDGER_UNAVAILABLE',
            message: notFound
              ? `Payment ${paymentID} was not found on the ledger.`
              : `Could not verify payment ${paymentID} on the ledger; no repatriation was recorded.`,
          },
          timestamp: new Date().toISOString(),
        });
      }
      const payment = paymentRead.data as any;
      const paymentStatus = String(payment.status || payment.Status || '').toUpperCase();
      if (paymentStatus !== 'CONFIRMED' ||
          String(payment.confirmationType || payment.ConfirmationType || '').toUpperCase() !== 'NBE_APPROVAL') {
        return res.status(409).json({
          success: false,
          error: {
            code: 'NBE_SETTLEMENT_CONFIRMATION_REQUIRED',
            message: 'NBE must confirm the settled payment before forex repatriation can be recorded.',
          },
          timestamp: new Date().toISOString(),
        });
      }
      if ((payment.retentionReleased ?? payment.RetentionReleased) !== true ||
          (payment.retentionConverted ?? payment.RetentionConverted) !== true) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'NBE_PROCEEDS_ACTIONS_REQUIRED',
            message: 'Record the non-retained proceeds release and retention conversion before payment-level forex repatriation.',
          },
          timestamp: new Date().toISOString(),
        });
      }
      const alreadyRecorded = Number(payment.repatriationAmount ?? payment.RepatriationAmount ?? 0) > 0;
      if (alreadyRecorded) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'REPATRIATION_ALREADY_RECORDED',
            message: `Forex repatriation is already recorded for payment ${paymentID}.`,
          },
          timestamp: new Date().toISOString(),
        });
      }
      const paymentAmount = Number(payment.amount ?? payment.Amount ?? 0);
      const amount = Number(repatriationAmount);
      const paymentCurrency = String(payment.currency || payment.Currency || '').toUpperCase();
      const requestedCurrency = String(repatriationCurrency || '').trim().toUpperCase();
      const toCents = (value: number) => Math.round(value * 100);
      if (!Number.isFinite(paymentAmount) || paymentAmount <= 0 || !Number.isFinite(amount) || toCents(amount) > toCents(paymentAmount)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'REPATRIATION_AMOUNT_INVALID',
            message: `Repatriation amount must be positive and cannot exceed the ledger payment amount of ${paymentAmount || 'unknown'} ${paymentCurrency || ''}.`,
          },
          timestamp: new Date().toISOString(),
        });
      }
      if (requestedCurrency !== paymentCurrency) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'REPATRIATION_CURRENCY_MISMATCH',
            message: `Repatriation currency ${requestedCurrency} must match the payment currency ${paymentCurrency}.`,
          },
          timestamp: new Date().toISOString(),
        });
      }

      const result = await fabricService.invokeChaincode('RecordForexRepatriation', [
        paymentID,
        repatriationAmount.toString(),
        repatriationCurrency,
        exchangeRate.toString(),
        swiftReference || '',
        nbeApprovalRef || '',
      ]);

      if (result.success) {
        logger.info(`✅ [PAYMENT] Forex repatriation recorded: ${paymentID}`);
        // Audit: this chain move never wrote an audit_trail row.
        // Best-effort — a failed audit write must not fail the move.
        await logAuditBestEffort(req, {
          entityType: 'PAYMENT',
          entityId: paymentID,
          action: 'RECORD_FOREX_REPATRIATION',
          blockchainTxId: result.txId || undefined,
          metadata: { blockchainTxId: result.txId || null },
        }, `payment ${paymentID} forex-repatriation`);

        // In-app notification (persisted feed + live WS broadcast).
        // Recording a forex repatriation previously emitted nothing.
        await notificationService.emitWorkflowEvent({
          type: 'repatriation_recorded',
          title: `Forex repatriation recorded for payment ${paymentID}`,
          message: `Forex repatriation of ${amount} ${requestedCurrency} was recorded for payment ${paymentID}.`,
          entityType: 'payment', entityId: paymentID, severity: 'success',
          roles: ['BANKS', 'NBE', 'EXPORTER'],
          exporterId: payment.exporterId || payment.ExporterID || payment.ExporterId,
          paymentId: paymentID,
          actionUrl: '/portals/exporter?tab=payments',
          actionUrls: {
            BANKS: '/portals/banks?tab=contracts',
            NBE: '/portals/nbe?tab=contracts',
            EXPORTER: '/portals/exporter?tab=payments',
          },
        });
        const repatriatedShipmentId = String(
          payment.shipmentId || payment.ShipmentID || ''
        ).trim();
        if (repatriatedShipmentId) {
          await notificationService.emitWorkflowEvent({
            type: 'post_delivery_milestone_updated',
            title: 'Delivered shipment payment milestone updated',
            message: `NBE forex repatriation was recorded for delivered shipment ${repatriatedShipmentId}. Refresh its ECTA final-audit checklist.`,
            entityType: 'post_delivery',
            entityId: repatriatedShipmentId,
            severity: 'success',
            roles: ['ECTA'],
            actionUrl: '/portals/ecta?tab=post-delivery-audits',
          });
        }

        res.json({
          success: true,
          message: 'Forex repatriation recorded successfully',
          data: result.data,
          txId: result.txId,
          timestamp: new Date().toISOString(),
        });
      } else {
        logger.error(`❌ [PAYMENT] Failed to record forex repatriation: ${result.error}`);
        res.status(400).json({
          success: false,
          error: {
            code: 'REPATRIATION_FAILED',
            message: result.error || 'Failed to record forex repatriation',
          },
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error) {
      logger.error('[PAYMENT] Error recording forex repatriation:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

// ==================== ADVANCE PAYMENT METHODS ====================

/**
 * @swagger
 * /api/v1/payments/{paymentID}/advance:
 *   post:
 *     summary: Receive advance payment
 *     tags: [Payments]
 */
router.post('/:paymentID/advance',
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER']),
  [
    param('paymentID').notEmpty().withMessage('Payment ID is required'),
    body('advancePercentage').notEmpty().withMessage('Advance percentage is required'),
    body('amountReceived').notEmpty().withMessage('Amount received is required'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { paymentID } = req.params;
      const { advancePercentage, amountReceived } = req.body;

      logger.info(`[PAYMENT] Receiving advance payment: ${paymentID}`);

      await fabricService.connectAsOrg('BanksMSP');

      const result = await fabricService.invokeChaincode('ReceiveAdvancePayment', [
        paymentID,
        advancePercentage.toString(),
        amountReceived.toString(),
      ], 'BanksMSP');

      if (result.success) {
        logger.info(`✅ [PAYMENT] Advance payment received: ${paymentID}`);
        // Audit: this chain move never wrote an audit_trail row.
        // Best-effort — a failed audit write must not fail the move.
        await logAuditBestEffort(req, {
          entityType: 'PAYMENT',
          entityId: paymentID,
          action: 'RECEIVE_ADVANCE_PAYMENT',
          blockchainTxId: result.txId || undefined,
          metadata: { blockchainTxId: result.txId || null },
        }, `payment ${paymentID} advance`);

        res.json({
          success: true,
          message: 'Advance payment received successfully',
          data: result.data,
          txId: result.txId,
          timestamp: new Date().toISOString(),
        });
      } else {
        logger.error(`❌ [PAYMENT] Failed to receive advance: ${result.error}`);
        res.status(400).json({
          success: false,
          error: {
            code: 'ADVANCE_FAILED',
            message: result.error || 'Failed to receive advance payment',
          },
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error) {
      logger.error('[PAYMENT] Error receiving advance:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * @swagger
 * /api/v1/payments/{paymentID}/balance:
 *   post:
 *     summary: Receive balance payment
 *     tags: [Payments]
 */
router.post('/:paymentID/balance',
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER']),
  [
    param('paymentID').notEmpty().withMessage('Payment ID is required'),
    body('amountReceived').notEmpty().withMessage('Amount received is required'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { paymentID } = req.params;
      const { amountReceived } = req.body;

      logger.info(`[PAYMENT] Receiving balance payment: ${paymentID}`);

      await fabricService.connectAsOrg('BanksMSP');

      const result = await fabricService.invokeChaincode('ReceiveBalancePayment', [
        paymentID,
        amountReceived.toString(),
      ], 'BanksMSP');

      if (result.success) {
        logger.info(`✅ [PAYMENT] Balance payment received: ${paymentID}`);
        // Audit: this chain move never wrote an audit_trail row.
        // Best-effort — a failed audit write must not fail the move.
        await logAuditBestEffort(req, {
          entityType: 'PAYMENT',
          entityId: paymentID,
          action: 'RECEIVE_BALANCE_PAYMENT',
          blockchainTxId: result.txId || undefined,
          metadata: { blockchainTxId: result.txId || null },
        }, `payment ${paymentID} balance`);

        res.json({
          success: true,
          message: 'Balance payment received successfully',
          data: result.data,
          txId: result.txId,
          timestamp: new Date().toISOString(),
        });
      } else {
        logger.error(`❌ [PAYMENT] Failed to receive balance: ${result.error}`);
        res.status(400).json({
          success: false,
          error: {
            code: 'BALANCE_FAILED',
            message: result.error || 'Failed to receive balance payment',
          },
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error) {
      logger.error('[PAYMENT] Error receiving balance:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * Compatibility status action for non-LC methods only. LC shipment payments
 * have one guarded path through document review, SWIFT, and settlement.
 */
router.post('/:paymentID/status',
  authMiddleware,
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER']),
  [
    param('paymentID').notEmpty().withMessage('Payment ID is required'),
    body('status').notEmpty().withMessage('Status is required'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    const { paymentID } = req.params;
    const requestedStatus = String(req.body.status || '').trim().toUpperCase();
    try {
      const paymentRead = await fabricService.queryChaincode('ReadPayment', [paymentID]);
      if (!paymentRead.success || !paymentRead.data) {
        const notFound = /not found|does not exist/i.test(String(paymentRead.error || ''));
        return res.status(notFound ? 404 : 503).json({
          success: false,
          error: {
            code: notFound ? 'PAYMENT_NOT_FOUND' : 'PAYMENT_STATUS_UNAVAILABLE',
            message: notFound ? `Payment ${paymentID} was not found.` : 'Could not verify the payment method and status on Fabric.',
          },
          timestamp: new Date().toISOString(),
        });
      }

      const payment = paymentRead.data as any;
      const paymentMethod = String(payment.paymentMethod || payment.PaymentMethod || '').trim().toUpperCase();
      if (paymentMethod === 'LC' || payment.lcId || payment.LCID || payment.lcID) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'CANONICAL_LC_ACTION_REQUIRED',
            message: 'LC payment states cannot be edited generically. Use exporter document submission, bank document review and release, the linked SWIFT message, and payment settlement in sequence.',
          },
          timestamp: new Date().toISOString(),
        });
      }

      const currentStatus = String(payment.status || payment.Status || '').trim().toUpperCase();
      if (!statusManager.validateTransition('PAYMENT', currentStatus, requestedStatus)) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'INVALID_TRANSITION',
            message: `Cannot move ${paymentID} from ${currentStatus || 'UNKNOWN'} to ${requestedStatus}.`,
            allowedStatuses: statusManager.getNextStatuses('PAYMENT', currentStatus),
          },
          timestamp: new Date().toISOString(),
        });
      }

      await fabricService.connectAsOrg('BanksMSP');
      const result = await fabricService.invokeChaincode('UpdatePaymentStatus', [paymentID, requestedStatus], 'BanksMSP');
      if (!result.success) {
        return res.status(409).json({
          success: false,
          error: { code: 'STATUS_UPDATE_FAILED', message: result.error || 'The payment status transition was rejected.' },
          timestamp: new Date().toISOString(),
        });
      }

      try {
        await postgresDb.run(
          `UPDATE payments SET status = $2, blockchain_tx_id = COALESCE($3, blockchain_tx_id) WHERE payment_id = $1`,
          [paymentID, requestedStatus, result.txId || null],
        );
      } catch (mirrorError) {
        logger.warn(`[PAYMENT] Non-LC status ${requestedStatus} landed on Fabric but its PostgreSQL mirror failed for ${paymentID}:`, mirrorError);
      }
      await logAuditBestEffort(req, {
        entityType: 'PAYMENT',
        entityId: paymentID,
        action: 'UPDATE_NON_LC_STATUS',
        oldValue: currentStatus,
        newValue: requestedStatus,
        blockchainTxId: result.txId || undefined,
        metadata: { paymentMethod, blockchainTxId: result.txId || null },
      }, `non-LC payment ${paymentID} status ${requestedStatus}`);
      CacheInvalidation.paymentsAll();
      return res.json({
        success: true,
        message: `Non-LC payment status updated to ${requestedStatus}.`,
        data: result.data,
        txId: result.txId,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      logger.error(`[PAYMENT] Error updating non-LC status for ${paymentID}:`, error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
        timestamp: new Date().toISOString(),
      });
    }
  },
);
// The legacy POST /payments duplicated payment creation with weaker
// linkage and mirror behavior. Keep a clear migration response; callers
// must use the exporter flow (/initiate) or bank receipt flow (/record).
router.post('/', authMiddleware, requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER']), (_req: Request, res: Response) => {
  res.status(410).json({
    success: false,
    error: {
      code: 'DEPRECATED_PAYMENT_INITIATION',
      message: 'This payment creation path is retired. Exporters initiate shipment-linked payments with /payments/initiate; banks settle that same payment after document review and SWIFT processing.',
    },
    timestamp: new Date().toISOString(),
  });
});

// Duplicate route removed - consolidated into single GET / above that queries BOTH databases

/**
 * @swagger
 * /api/v1/payments/{paymentID}/release:
 *   post:
 *     summary: Record NBE release of non-retained proceeds
 *     description: After settlement confirmation, records the exporter's non-retained proceeds from the exact payment split on Fabric.
 *     tags: [Payments]
 *     parameters:
 *       - in: path
 *         name: paymentID
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - exporterID
 *               - amount
 *             properties:
 *               exporterID:
 *                 type: string
 *               amount:
 *                 type: number
 *                 description: The payment total in USD. Must equal the stored payment total; the non-retained proceeds amount is calculated from the ledger's NBE allocation.
 *               releaseDate:
 *                 type: string
 *     responses:
 *       200:
 *         description: Payment released successfully
 *       404:
 *         description: Payment not found
 *       500:
 *         description: Internal server error
 */
router.post('/:paymentID/release',
  authMiddleware,
  requireRole(['NBE', 'NBE_ADMIN', 'NBE_APPROVER', 'NBE_OFFICER', 'ADMIN']),
  [
    param('paymentID').notEmpty().withMessage('Payment ID is required'),
    body('exporterID').notEmpty().withMessage('Exporter ID is required'),
    body('amount').isNumeric().withMessage('Amount must be numeric'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { paymentID } = req.params;
      const { exporterID, amount, releaseDate } = req.body;
      const userId = (req as any).user?.userId || 'system';
      const userOrg = (req as any).user?.organization || 'NBE';

      logger.info(`[PAYMENTS] NBE releasing payment ${paymentID} to exporter ${exporterID}`);

      // The ledger owns settlement state and split amounts. A stale PG
      // mirror must not hide a release or change the exporter amount.
      const paymentRead = await fabricService.queryChaincode('ReadPayment', [paymentID]);
      if (!paymentRead.success || !paymentRead.data) {
        if (/not found/i.test(String(paymentRead.error || ''))) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: `Payment not found: ${paymentID}` },
            timestamp: new Date().toISOString(),
          });
        }
        return res.status(503).json({
          success: false,
          error: { code: 'LEDGER_UNAVAILABLE', message: `Could not verify payment ${paymentID} on the ledger; no release was recorded.` },
          timestamp: new Date().toISOString(),
        });
      }
      const payment = paymentRead.data as any;
      const paymentExporter = String(payment.exporterId || payment.ExporterID || payment.exporter_id || '');
      if (paymentExporter && paymentExporter !== String(exporterID)) {
        return res.status(409).json({
          success: false,
          error: { code: 'EXPORTER_MISMATCH', message: `Payment ${paymentID} belongs to exporter ${paymentExporter}, not ${exporterID}.` },
          timestamp: new Date().toISOString(),
        });
      }

      if ((payment.retentionReleased ?? payment.RetentionReleased) === true) {
        return res.status(400).json({
          success: false,
          error: { code: 'ALREADY_RELEASED', message: `Payment ${paymentID} has already been released` },
          timestamp: new Date().toISOString(),
        });
      }

      // The portal sends the payment total; NBE records only the
      // non-retained share calculated from the settled ledger split.
      const storedTotal = Number(payment.amount ?? payment.Amount ?? 0);
      const retainedAmount = Number(payment.retainedAmount ?? payment.RetainedAmount ?? 0);
      const storedRelease = Math.round((storedTotal - retainedAmount) * 100) / 100;
      const toCents = (n: number) => Math.round(n * 100) / 100;
      if (!Number.isFinite(storedTotal) || !Number.isFinite(Number(amount)) || toCents(Number(amount)) !== toCents(storedTotal)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'AMOUNT_MISMATCH',
            message: `Submitted payment total ${amount} does not match the recorded total of ${Number.isFinite(storedTotal) ? storedTotal : 'unknown'} USD. The non-retained proceeds amount is ${Number.isFinite(storedRelease) ? storedRelease : 'unknown'} USD.`,
          },
          timestamp: new Date().toISOString(),
        });
      }

      // PaymentService records only the non-retained share from the ledger split.
      const result = await paymentService.releasePayment({
        paymentID,
        exporterAccount: `${exporterID}-001`, // Default account format
        releasedBy: (req as any).user?.username || 'NBE',
        releaseRef: `REL-${paymentID}-${Date.now()}`,
        releaseDate: releaseDate || new Date().toISOString(),
        userId: String(userId),
        userOrg
      });

      logger.info(`✅ Payment ${paymentID} released: ${result.releaseAmount} USD to exporter ${exporterID}`);
      // In-app notification (persisted feed + live WS broadcast).
      // payment_released used to go to NBE only — a bank user never
      // heard about it on the socket, so the Banks portal could only
      // learn of a release via its own actions. BANKS joins the
      // audience (same roles as payment_received / payment_settled).
      await notificationService.emitWorkflowEvent({
        type: 'payment_released',
        title: `Payment ${paymentID} released`,
        message: `Payment ${paymentID} proceeds release recorded: ${result.releaseAmount} USD to exporter ${exporterID}.`,
        entityType: 'payment', entityId: paymentID, severity: 'success',
        roles: ['BANKS', 'NBE'], exporterId: exporterID,
        actionUrl: '/portals/exporter?tab=payments',
        actionUrls: { BANKS: '/portals/banks?tab=contracts', NBE: '/portals/nbe?tab=contracts' },
      });

      res.json({
        success: true,
        message: 'Non-retained exporter proceeds release recorded successfully',
        data: {
          paymentID: result.paymentID,
          exporterID,
          status: result.status,
          retentionStatus: result.retentionStatus,
          retentionReleased: result.retentionReleased,
          retentionConverted: result.retentionConverted,
          totalAmount: result.totalAmount,
          releaseAmount: result.releaseAmount,
          retentionAmount: result.retentionAmount,
          releaseDate: releaseDate || new Date().toISOString(),
          // N7: the chain txId(s) that prove the release — the
          // retention-release tx (txId) plus the settle tx on the
          // settleable path (settleTxId, null when already settled).
          txId: (result as any).txId || null,
          blockchainTxId: (result as any).blockchainTxId || (result as any).txId || null,
          retentionReleaseTxId: (result as any).retentionReleaseTxId || (result as any).txId || null,
          ...(result.pgMirrorFailed ? { pgMirrorFailed: true } : {}),
        },
        txId: (result as any).txId || null,
        timestamp: new Date().toISOString(),
      });
    } catch (error: any) {
      logger.error('[PAYMENTS] Error releasing payment:', error);
      const message = error?.message || 'Internal server error';
      // F-8: releasePayment throws client-state failures (payment not
      // found, already released, on-chain status not releasable) and a
      // missing-ledger-rate failure — those are 4xx/503, not 500. Only
      // genuine server failures stay 500.
      if (/not found/i.test(message)) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message },
          timestamp: new Date().toISOString(),
        });
      }
      if (/already released/i.test(message)) {
        // Plain message, not the raw chaincode error: the backstop
        // rejection (e.g. a race past the service guard) arrives as a
        // 6-peer Fabric dump, which is not a usable client error.
        return res.status(400).json({
          success: false,
          error: { code: 'ALREADY_RELEASED', message: `Payment ${req.params.paymentID} has already been released` },
          timestamp: new Date().toISOString(),
        });
      }
      if (/cannot release payment|must be CONFIRMED|invalid.*retention values/i.test(message)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_STATUS', message },
          timestamp: new Date().toISOString(),
        });
      }
      if (/no active .* exchange rate/i.test(message)) {
        return res.status(503).json({
          success: false,
          error: { code: 'NO_ACTIVE_EXCHANGE_RATE', message },
          timestamp: new Date().toISOString(),
        });
      }
      res.status(500).json({
        success: false,
        error: {
          code: 'SERVER_ERROR',
          message,
        },
        timestamp: new Date().toISOString(),
      });
    }
  }
);

/**
 * POST /api/v1/payments/resync (2026-11-19, pg-ledger-equality fix round)
 *
 * Heal payments from ledger truth, mirroring POST /banking/lc/resync
 * (ADMIN-only, idempotent). The audit found 7 unmirrored settle/
 * confirm transitions (4× SETTLED→CONFIRMED, 3× VERIFIED→SETTLED),
 * healed here from QueryAllPayments — with the repatriation impostors
 * filtered out (see healLedger.fetchLedgerPaymentMap: the chaincode
 * selector also matches the 20 repatriation docs, so the raw query
 * returns 222 for 202 real payments). The 79 ledger-only rows are
 * NOT backfilled and NOT "fixed": legacy PAY_<LC> bridge rows are
 * classified separately from historical Nov 11-12 chain-only
 * payments with no audit trail to reconstruct a PG row from. They are
 * counted and reported so the residual is explicit. A repeat call
 * heals 0 rows.
 */
router.post('/resync', authMiddleware, requireRole(['ADMIN']), async (req: Request, res: Response) => {
  try {
    const ledgerMap = await fetchLedgerPaymentMap();
    if (!ledgerMap) {
      return res.status(502).json({
        success: false,
        error: { code: 'LEDGER_UNAVAILABLE', message: 'Could not read payments from the ledger (QueryAllPayments failed)' },
        timestamp: new Date().toISOString(),
      });
    }
    const actor = (req as any).user;
    const healed: Array<{ paymentId: string; from: string; to: string }> = [];
    const skipped: Array<{ paymentId: string; reason: string }> = [];
    const ledgerOnlyBridge: string[] = [];
    const ledgerOnlyHistorical: string[] = [];
    const ledgerIds = new Set<string>(ledgerMap.keys());
    for (const [paymentId, doc] of ledgerMap) {
      const chainStatus = String(doc?.status || doc?.Status || '').trim().toUpperCase();
      const result = await healPaymentRow(paymentId, chainStatus, actor);
      if (result.healed) {
        healed.push({ paymentId, from: String(result.oldStatus), to: String(result.newStatus) });
      } else if (result.reason === 'no PG row') {
        // Ledger-only, legacy or historical — counted, never inserted.
        // Legacy bridge payments use PAY_<LC>; the current exporter flow
        // keeps the PAY-<shipment> record linked end to end.
        if (paymentId.startsWith('PAY_LC')) {
          ledgerOnlyBridge.push(paymentId);
        } else {
          ledgerOnlyHistorical.push(paymentId);
        }
      } else if (result.reason && result.reason !== 'already equal') {
        skipped.push({ paymentId, reason: result.reason });
      }
    }
    const pgRows: any[] = await postgresDb.all(`SELECT payment_id FROM payments`, []);
    const pgOnly = pgRows.map((r: any) => String(r.payment_id)).filter((id: string) => !ledgerIds.has(id));
    const pgCount = await postgresDb.get(`SELECT COUNT(*)::int AS n FROM payments`, []);
    res.json({
      success: true,
      data: {
        ledgerTotal: ledgerMap.size,
        pgTotal: (pgCount as any)?.n ?? null,
        healed,
        healedCount: healed.length,
        ledgerOnlyBridge,
        ledgerOnlyBridgeCount: ledgerOnlyBridge.length,
        ledgerOnlyHistorical,
        ledgerOnlyHistoricalCount: ledgerOnlyHistorical.length,
        pgOnly,
        skipped,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    logger.error('[PAYMENT] ❌ Resync error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: error.message },
      timestamp: new Date().toISOString(),
    });
  }
});

export default router;


/**
 * Retired database-only tracking mutation. Payment workflow status comes from
 * the canonical ledger actions and is mirrored from the ledger.
 */
router.put('/:paymentID/tracking-status',
  authMiddleware,
  requireRole(['BANKS', 'BANK_ADMIN', 'BANK_APPROVER']),
  (_req: Request, res: Response) => res.status(410).json({
    success: false,
    error: {
      code: 'DEPRECATED_PAYMENT_TRACKING_ENDPOINT',
      message: 'Tracking status cannot be edited separately from the payment ledger. Use the dedicated workflow action for the payment stage.',
    },
    timestamp: new Date().toISOString(),
  }),
);
