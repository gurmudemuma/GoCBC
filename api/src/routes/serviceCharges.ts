import express, { NextFunction, Request, Response } from 'express';
import { createHash, randomUUID } from 'crypto';
import { body, param } from 'express-validator';
import multer from 'multer';
import { authMiddleware, requireRole } from '../middleware/auth';
import { AuthenticatedRequest } from '../middleware/auth';
import { ACCESS_TOKEN_COOKIE } from '../middleware/cookieAuth';
import { validateRequest } from '../middleware/validation';
import { DatabaseService } from '../services/databaseService';
import { createOrGetServiceChargeInvoice, publicInvoice } from '../services/serviceChargeService';
import { logAuditBestEffort } from '../utils/auditBestEffort';
import { normalizeEthiopianMobile } from '../utils/ethiopianMobile';
import { logger } from '../utils/logger';
import { canVerifyServiceChargePayment, canViewServiceChargeReviewQueue } from '../utils/serviceChargePermissions';
import { isCbeBirrMockEnabled, isMobileBankingMockEnabled } from '../utils/runtimeProfile';
import { mockCbeBirrProvider } from '../services/paymentProviders/cbeBirrProvider';

const router = express.Router();
const db = DatabaseService.getInstance();
const staffRoles = ['ADMIN', 'BANKS', 'BANK_ADMIN', 'ECTA', 'ECTA_ADMIN', 'ECTA_APPROVER', 'ECX', 'ECX_ADMIN', 'ECX_APPROVER'];
const receiptUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
}).single('receipt');

const uploadReceipt = (req: Request, res: Response, next: NextFunction) => {
  receiptUploadMiddleware(req, res, (error: any) => {
    if (error) {
      const tooLarge = error.code === 'LIMIT_FILE_SIZE';
      return res.status(tooLarge ? 413 : 400).json({
        success: false,
        error: { code: tooLarge ? 'RECEIPT_TOO_LARGE' : 'RECEIPT_UPLOAD_INVALID', message: tooLarge ? 'Receipt files must be 5 MB or smaller' : 'Could not read the receipt file' },
      });
    }
    next();
  });
};

const optionalAuth = (req: Request, res: Response, next: NextFunction) => {
  const hasBearer = Boolean(req.headers.authorization);
  const hasAccessCookie = Boolean(req.cookies?.[ACCESS_TOKEN_COOKIE]);
  if (!hasBearer && !hasAccessCookie) return next();
  return authMiddleware(req, res, next);
};

function userOf(req: Request) {
  return (req as AuthenticatedRequest).user;
}

function cbeBirrMockEnabled(): boolean {
  return isCbeBirrMockEnabled();
}

function mobileBankingMockEnabled(): boolean {
  return isMobileBankingMockEnabled();
}

function maskPhone(phone: string): string {
  return `${phone.slice(0, 6)}****${phone.slice(-2)}`;
}

function isPublicRegistrationInvoice(invoice: any): boolean {
  return invoice?.service_code === 'EXPORTER_APPLICATION';
}

function invoiceCanBeAccessedByPayer(req: Request, invoice: any, email: string | null): boolean {
  const user = userOf(req);
  const ownsInvoice = Boolean(user?.exporterId && invoice.payer_id === user.exporterId);
  const applicantOwnsInvoice = Boolean(
    user?.applicationId && email && invoice.payer_email &&
    email === String(invoice.payer_email).toLowerCase()
  );
  const publicApplicant = Boolean(
    isPublicRegistrationInvoice(invoice) && email &&
    email === String(invoice.payer_email || '').toLowerCase()
  );
  return ownsInvoice || applicantOwnsInvoice || publicApplicant;
}

function roleCanManagePortal(role: string, portal: string): boolean {
  const normalized = String(role || '').toUpperCase();
  return normalized === 'ADMIN' ||
    (portal === 'ECTA' && ['ECTA', 'ECTA_ADMIN'].includes(normalized)) ||
    (portal === 'ECX' && ['ECX', 'ECX_ADMIN', 'ECX_APPROVER'].includes(normalized)) ||
    (portal === 'BANKS' && ['BANKS', 'BANK_ADMIN'].includes(normalized));
}

function safeCatalogRow(row: any, canManage = false) {
  return {
    serviceCode: row.service_code,
    portal: row.portal,
    title: row.title,
    description: row.description,
    amount: row.amount == null ? null : Number(row.amount),
    currency: row.currency,
    enabled: Boolean(row.enabled),
    payeeName: row.payee_name || null,
    bankName: row.bank_name || null,
    bankAccount: row.bank_account || null,
    bankBranch: row.bank_branch || null,
    paymentInstructions: row.payment_instructions || null,
    updatedAt: row.updated_at,
    canManage,
  };
}

function safeInvoiceRow(row: any) {
  return {
    ...publicInvoice({
      ...row,
      catalog: {
        title: row.title,
        payee_name: row.payee_name,
        bank_name: row.bank_name,
        bank_account: row.bank_account,
        bank_branch: row.bank_branch,
        payment_instructions: row.payment_instructions,
      },
    }),
    portal: row.portal,
    payerId: row.payer_id || null,
    payerEmail: row.payer_email || null,
    paymentSubmittedAt: row.payment_submitted_at || null,
    paymentDate: row.payment_date ? String(row.payment_date).slice(0, 10) : null,
    receiptAvailable: Boolean(row.receipt_file_data),
    receiptFileName: row.receipt_file_name || null,
    receiptMimeType: row.receipt_mime_type || null,
    receiptUploadedAt: row.receipt_uploaded_at || null,
    verificationReferenceMatch: Boolean(row.verification_reference_match),
    verificationAmountMatch: Boolean(row.verification_amount_match),
    verificationDateMatch: Boolean(row.verification_date_match),
    verificationNotes: row.verification_notes || null,
    verifiedBy: row.verified_by || null,
    verifiedAt: row.verified_at || null,
    mockPaymentAttemptId: row.mock_attempt_id || null,
    mockPaymentStatus: row.mock_attempt_status || null,
    mockPaymentPhone: row.mock_phone_number_masked || null,
    mockPaymentExpiresAt: row.mock_attempt_expires_at || null,
    mockPaymentPinAttempts: Number(row.mock_attempt_pin_attempts || 0),
  };
}

router.get('/catalog', optionalAuth, async (req: Request, res: Response) => {
  try {
    const user = userOf(req);
    const requestedPortal = String(req.query.portal || '').toUpperCase();
    const rows = await db.all(
      `SELECT * FROM service_charge_catalog
       WHERE ($1 = '' OR portal = $1)
       ORDER BY portal, title`,
      [requestedPortal]
    );
    const result = rows
      .filter((row: any) => {
        if (user && staffRoles.includes(String(user.role).toUpperCase())) return true;
        return Boolean(row.enabled);
      })
      .map((row: any) => safeCatalogRow(row, Boolean(user && roleCanManagePortal(user.role, row.portal))));
    return res.json({
      success: true,
      data: result,
      mockCbeBirrEnabled: cbeBirrMockEnabled(),
      mockMobileBankingEnabled: mobileBankingMockEnabled(),
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: { code: 'SERVICE_CHARGE_CATALOG_FAILED', message: error.message }, timestamp: new Date().toISOString() });
  }
});

router.put('/catalog/:serviceCode', authMiddleware, [
  param('serviceCode').isLength({ min: 3, max: 80 }),
  body('amount').optional({ nullable: true }).isFloat({ min: 0 }),
  body('currency').optional().isIn(['ETB', 'USD', 'EUR']),
  body('enabled').optional().isBoolean(),
  body('payeeName').optional({ nullable: true }).isString().isLength({ max: 160 }),
  body('bankName').optional({ nullable: true }).isString().isLength({ max: 160 }),
  body('bankAccount').optional({ nullable: true }).isString().isLength({ max: 80 }),
  body('bankBranch').optional({ nullable: true }).isString().isLength({ max: 160 }),
  body('paymentInstructions').optional({ nullable: true }).isString().isLength({ max: 2000 }),
], validateRequest, async (req: Request, res: Response) => {
  try {
    const user = userOf(req)!;
    const code = String(req.params.serviceCode).trim().toUpperCase();
    const existing = await db.get('SELECT * FROM service_charge_catalog WHERE service_code = $1', [code]);
    if (!existing) return res.status(404).json({ success: false, error: { code: 'SERVICE_CHARGE_NOT_FOUND', message: 'Unknown service charge code' } });
    if (!roleCanManagePortal(user.role, existing.portal)) {
      return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: `Only ${existing.portal} administrators or system administrators can change this fee` } });
    }
    const amount = req.body.amount === undefined ? existing.amount : req.body.amount;
    const enabled = req.body.enabled === undefined ? existing.enabled : req.body.enabled === true;
    const bankName = req.body.bankName === undefined ? existing.bank_name : String(req.body.bankName || '').trim() || null;
    const bankAccount = req.body.bankAccount === undefined ? existing.bank_account : String(req.body.bankAccount || '').trim() || null;
    if (enabled && (!(Number(amount) > 0) || !bankName || !bankAccount)) {
      return res.status(400).json({ success: false, error: { code: 'SERVICE_CHARGE_CONFIGURATION_INVALID', message: 'Set a positive amount, recipient bank and bank account before enabling a charge' } });
    }
    const saved = await db.get(
      `UPDATE service_charge_catalog SET
         amount = $2, currency = $3, enabled = $4,
         payee_name = $5, bank_name = $6, bank_account = $7,
         bank_branch = $8, payment_instructions = $9,
         updated_by = $10, updated_at = CURRENT_TIMESTAMP
       WHERE service_code = $1 RETURNING *`,
      [
        code, amount, req.body.currency || existing.currency, enabled,
        req.body.payeeName === undefined ? existing.payee_name : String(req.body.payeeName || '').trim() || null,
        bankName, bankAccount,
        req.body.bankBranch === undefined ? existing.bank_branch : String(req.body.bankBranch || '').trim() || null,
        req.body.paymentInstructions === undefined ? existing.payment_instructions : String(req.body.paymentInstructions || '').trim() || null,
        user.username || user.sub,
      ]
    );
    await logAuditBestEffort(req, {
      entityType: 'SERVICE_CHARGE_CATALOG', entityId: code, action: 'CONFIGURE',
      oldValue: String(existing.enabled), newValue: String(enabled),
      metadata: { amount, currency: req.body.currency || existing.currency, portal: existing.portal },
    }, `service charge ${code} configured`);
    return res.json({ success: true, data: safeCatalogRow(saved, true), timestamp: new Date().toISOString() });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: { code: 'SERVICE_CHARGE_UPDATE_FAILED', message: error.message }, timestamp: new Date().toISOString() });
  }
});

router.post('/invoices', optionalAuth, [
  body('serviceCode').isString().isLength({ min: 3, max: 80 }),
  body('referenceId').isString().isLength({ min: 1, max: 200 }),
  body('payerEmail').optional().isEmail(),
], validateRequest, async (req: Request, res: Response) => {
  try {
    const user = userOf(req);
    const serviceCode = String(req.body.serviceCode).trim().toUpperCase();
    const referenceId = String(req.body.referenceId).trim();
    const payerEmail = req.body.payerEmail ? String(req.body.payerEmail).trim().toLowerCase() : null;
    const isRegistrationInvoice = serviceCode === 'EXPORTER_APPLICATION' && payerEmail && referenceId.toLowerCase() === payerEmail;
    if (!user && !isRegistrationInvoice) {
      return res.status(401).json({ success: false, error: { code: 'AUTHENTICATION_REQUIRED', message: 'Sign in before creating this service invoice' } });
    }
    if (user && String(user.role).toUpperCase() !== 'EXPORTER') {
      return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Only exporters can create a service invoice for their own account' } });
    }
    const payerId = serviceCode === 'EXPORTER_APPLICATION' ? null : user?.exporterId || null;
    if (user && serviceCode !== 'EXPORTER_APPLICATION' && !payerId) return res.status(403).json({ success: false, error: { code: 'EXPORTER_ID_REQUIRED', message: 'Exporter account is not linked to this login' } });
    const invoice = await createOrGetServiceChargeInvoice({ serviceCode, referenceId, payerId, payerEmail: isRegistrationInvoice ? payerEmail : null });
    return res.status(201).json({ success: true, data: publicInvoice(invoice), timestamp: new Date().toISOString() });
  } catch (error: any) {
    return res.status(error.status || 500).json({ success: false, error: { code: error.code || 'SERVICE_CHARGE_INVOICE_FAILED', message: error.message }, timestamp: new Date().toISOString() });
  }
});

router.get('/invoices', authMiddleware, async (req: Request, res: Response) => {
  try {
    const user = userOf(req)!;
    const role = String(user.role || '').toUpperCase();
    const reviewQueue = req.query.review === 'true';
    let rows: any[];
    if (reviewQueue) {
      if (!canViewServiceChargeReviewQueue(role)) {
        return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Portal staff access is required to review service charges' } });
      }
      const portal = role.startsWith('ECTA') ? 'ECTA' : role.startsWith('ECX') ? 'ECX' : null;
      rows = await db.all(
        `SELECT i.*, c.title, c.portal, c.payee_name, c.bank_name, c.bank_account, c.bank_branch, c.payment_instructions,
                mock_attempt.mock_attempt_id, mock_attempt.mock_phone_number_masked,
                mock_attempt.mock_attempt_status, mock_attempt.mock_attempt_expires_at,
                mock_attempt.mock_attempt_pin_attempts,
                mobile_attempt.mock_mobile_banking_attempt_id,
                mobile_attempt.mock_mobile_banking_attempt_status,
                mobile_attempt.mock_mobile_banking_phone_number_masked,
                mobile_attempt.mock_mobile_banking_attempt_expires_at,
                mobile_attempt.mock_mobile_banking_in_progress
         FROM service_charge_invoices i JOIN service_charge_catalog c USING (service_code)
         LEFT JOIN LATERAL (
           SELECT attempt_id AS mock_attempt_id, phone_number_masked AS mock_phone_number_masked,
                  status AS mock_attempt_status, expires_at AS mock_attempt_expires_at,
                  pin_attempts AS mock_attempt_pin_attempts
           FROM service_charge_cbe_birr_attempts a WHERE a.invoice_id = i.invoice_id
           ORDER BY created_at DESC LIMIT 1
         ) mock_attempt ON TRUE
         LEFT JOIN LATERAL (
           SELECT attempt_id AS mock_mobile_banking_attempt_id,
                  CASE WHEN status = 'PUSH_SENT' AND expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED' ELSE status END
                    AS mock_mobile_banking_attempt_status,
                  phone_number_masked AS mock_mobile_banking_phone_number_masked,
                  expires_at AS mock_mobile_banking_attempt_expires_at,
                  (status = 'PUSH_SENT' AND expires_at > CURRENT_TIMESTAMP) AS mock_mobile_banking_in_progress
           FROM service_charge_mobile_banking_attempts
           WHERE invoice_id = i.invoice_id
           ORDER BY created_at DESC LIMIT 1
         ) mobile_attempt ON TRUE
         WHERE ($1::text IS NULL OR c.portal = $1) AND ($2::boolean = FALSE OR i.status = 'PAYMENT_SUBMITTED')
         ORDER BY i.created_at DESC LIMIT 500`,
        [role === 'ADMIN' || role.startsWith('BANK') ? null : portal, true]
      );
    } else if (user.exporterId) {
      rows = await db.all(
        `SELECT i.*, c.title, c.portal, c.payee_name, c.bank_name, c.bank_account, c.bank_branch, c.payment_instructions,
                mock_attempt.mock_attempt_id, mock_attempt.mock_phone_number_masked,
                mock_attempt.mock_attempt_status, mock_attempt.mock_attempt_expires_at,
                mock_attempt.mock_attempt_pin_attempts,
                mobile_attempt.mock_mobile_banking_attempt_id,
                mobile_attempt.mock_mobile_banking_attempt_status,
                mobile_attempt.mock_mobile_banking_phone_number_masked,
                mobile_attempt.mock_mobile_banking_attempt_expires_at,
                mobile_attempt.mock_mobile_banking_in_progress
         FROM service_charge_invoices i JOIN service_charge_catalog c USING (service_code)
         LEFT JOIN LATERAL (
           SELECT attempt_id AS mock_attempt_id, phone_number_masked AS mock_phone_number_masked,
                  status AS mock_attempt_status, expires_at AS mock_attempt_expires_at,
                  pin_attempts AS mock_attempt_pin_attempts
           FROM service_charge_cbe_birr_attempts a WHERE a.invoice_id = i.invoice_id
           ORDER BY created_at DESC LIMIT 1
         ) mock_attempt ON TRUE
         LEFT JOIN LATERAL (
           SELECT attempt_id AS mock_mobile_banking_attempt_id,
                  CASE WHEN status = 'PUSH_SENT' AND expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED' ELSE status END
                    AS mock_mobile_banking_attempt_status,
                  phone_number_masked AS mock_mobile_banking_phone_number_masked,
                  expires_at AS mock_mobile_banking_attempt_expires_at,
                  (status = 'PUSH_SENT' AND expires_at > CURRENT_TIMESTAMP) AS mock_mobile_banking_in_progress
           FROM service_charge_mobile_banking_attempts
           WHERE invoice_id = i.invoice_id
           ORDER BY created_at DESC LIMIT 1
         ) mobile_attempt ON TRUE
         WHERE i.payer_id = $1 ORDER BY i.created_at DESC LIMIT 200`, [user.exporterId]
      );
    } else if (user.applicationId) {
      const applicant = await db.get('SELECT email FROM exporter_applications WHERE id = $1', [user.applicationId]);
      rows = applicant ? await db.all(
        `SELECT i.*, c.title, c.portal, c.payee_name, c.bank_name, c.bank_account, c.bank_branch, c.payment_instructions,
                mock_attempt.mock_attempt_id, mock_attempt.mock_phone_number_masked,
                mock_attempt.mock_attempt_status, mock_attempt.mock_attempt_expires_at,
                mock_attempt.mock_attempt_pin_attempts,
                mobile_attempt.mock_mobile_banking_attempt_id,
                mobile_attempt.mock_mobile_banking_attempt_status,
                mobile_attempt.mock_mobile_banking_phone_number_masked,
                mobile_attempt.mock_mobile_banking_attempt_expires_at,
                mobile_attempt.mock_mobile_banking_in_progress
         FROM service_charge_invoices i JOIN service_charge_catalog c USING (service_code)
         LEFT JOIN LATERAL (
           SELECT attempt_id AS mock_attempt_id, phone_number_masked AS mock_phone_number_masked,
                  status AS mock_attempt_status, expires_at AS mock_attempt_expires_at,
                  pin_attempts AS mock_attempt_pin_attempts
           FROM service_charge_cbe_birr_attempts a WHERE a.invoice_id = i.invoice_id
           ORDER BY created_at DESC LIMIT 1
         ) mock_attempt ON TRUE
         LEFT JOIN LATERAL (
           SELECT attempt_id AS mock_mobile_banking_attempt_id,
                  CASE WHEN status = 'PUSH_SENT' AND expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED' ELSE status END
                    AS mock_mobile_banking_attempt_status,
                  phone_number_masked AS mock_mobile_banking_phone_number_masked,
                  expires_at AS mock_mobile_banking_attempt_expires_at,
                  (status = 'PUSH_SENT' AND expires_at > CURRENT_TIMESTAMP) AS mock_mobile_banking_in_progress
           FROM service_charge_mobile_banking_attempts
           WHERE invoice_id = i.invoice_id
           ORDER BY created_at DESC LIMIT 1
         ) mobile_attempt ON TRUE
         WHERE LOWER(i.payer_email) = LOWER($1) ORDER BY i.created_at DESC LIMIT 200`, [applicant.email]
      ) : [];
    } else {
      return res.status(403).json({ success: false, error: { code: 'PAYER_ID_REQUIRED', message: 'No exporter account is linked to this login' } });
    }
    return res.json({ success: true, data: rows.map(safeInvoiceRow), timestamp: new Date().toISOString() });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: { code: 'SERVICE_CHARGE_LIST_FAILED', message: error.message }, timestamp: new Date().toISOString() });
  }
});

router.post('/invoices/:invoiceId/payment-reference', optionalAuth, uploadReceipt, [
  param('invoiceId').isLength({ min: 6, max: 80 }),
  body('paymentMethod').optional().isIn(['BANK_TRANSFER']),
  body('paymentReference').isString().trim().isLength({ min: 4, max: 160 }),
  body('payerEmail').optional().isEmail(),
  body('paymentDate').isISO8601({ strict: true, strictSeparator: true }),
], validateRequest, async (req: Request, res: Response) => {
  try {
    const invoiceId = String(req.params.invoiceId);
    const email = req.body.payerEmail ? String(req.body.payerEmail).trim().toLowerCase() : null;
    const invoice = await db.get('SELECT * FROM service_charge_invoices WHERE invoice_id = $1', [invoiceId]);
    if (!invoice) return res.status(404).json({ success: false, error: { code: 'INVOICE_NOT_FOUND', message: 'Service charge invoice was not found' } });
    const user = userOf(req);
    const ownsInvoice = user?.exporterId && invoice.payer_id === user.exporterId;
    const applicantOwnsInvoice = user?.applicationId && invoice.payer_email && email === String(invoice.payer_email).toLowerCase();
    const publicApplicant = isPublicRegistrationInvoice(invoice) && email && email === String(invoice.payer_email || '').toLowerCase();
    if (!ownsInvoice && !applicantOwnsInvoice && !publicApplicant) {
      return res.status(403).json({ success: false, error: { code: 'INVOICE_OWNER_MISMATCH', message: 'The invoice does not match the supplied payer identity' } });
    }
    if (invoice.status === 'PAID') return res.json({ success: true, data: { invoiceId, status: 'PAID' }, timestamp: new Date().toISOString() });
    if (!['PENDING_PAYMENT', 'REJECTED', 'PAYMENT_SUBMITTED'].includes(invoice.status)) {
      return res.status(409).json({ success: false, error: { code: 'INVALID_INVOICE_STATUS', message: `Cannot submit payment while invoice is ${invoice.status}` } });
    }
    const receipt = (req as Request & { file?: Express.Multer.File }).file;
    let receiptMime: string | null = null;
    if (receipt) {
      const signatures: Record<string, { mime: string; signature: number[] }> = {
        'application/pdf': { mime: 'application/pdf', signature: [0x25, 0x50, 0x44, 0x46, 0x2d] },
        'image/jpeg': { mime: 'image/jpeg', signature: [0xff, 0xd8, 0xff] },
        'image/png': { mime: 'image/png', signature: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
      };
      const recognized = signatures[receipt.mimetype];
      if (!recognized || !recognized.signature.every((byte, index) => receipt.buffer[index] === byte)) {
        return res.status(415).json({ success: false, error: { code: 'RECEIPT_TYPE_INVALID', message: 'Upload a valid PDF, JPEG, or PNG receipt' } });
      }
      receiptMime = recognized.mime;
    }
    const safeFileName = receipt?.originalname.replace(/[\\/\0-\x1f\x7f]/g, '_').slice(-255) || null;
    const receiptHash = receipt ? createHash('sha256').update(receipt.buffer).digest('hex') : null;
    await db.run(
      `UPDATE service_charge_cbe_birr_attempts
       SET status = 'EXPIRED', completed_at = CURRENT_TIMESTAMP
       WHERE invoice_id = $1 AND status IN ('PUSH_SENT', 'PIN_REQUIRED')`,
      [invoiceId]
    );
    await db.run(
      `UPDATE service_charge_mobile_banking_attempts
       SET status = 'EXPIRED', completed_at = CURRENT_TIMESTAMP
       WHERE invoice_id = $1 AND status = 'PUSH_SENT'`,
      [invoiceId]
    );
    const updated = await db.get(
      `UPDATE service_charge_invoices SET status = 'PAYMENT_SUBMITTED', payment_method = 'BANK_TRANSFER',
         payment_reference = $2, payment_date = $3, payment_submitted_at = CURRENT_TIMESTAMP,
         receipt_file_name = COALESCE($4, receipt_file_name),
         receipt_mime_type = COALESCE($5, receipt_mime_type),
         receipt_file_data = COALESCE($6, receipt_file_data),
         receipt_sha256 = COALESCE($7, receipt_sha256),
         receipt_uploaded_at = CASE WHEN $6::bytea IS NOT NULL THEN CURRENT_TIMESTAMP ELSE receipt_uploaded_at END,
         verification_notes = NULL, verified_by = NULL, verified_by_org = NULL, verified_at = NULL,
         verification_reference_match = FALSE, verification_amount_match = FALSE, verification_date_match = FALSE,
         updated_at = CURRENT_TIMESTAMP
       WHERE invoice_id = $1 RETURNING *`,
      [invoiceId, String(req.body.paymentReference).trim(), String(req.body.paymentDate), safeFileName, receiptMime, receipt?.buffer || null, receiptHash]
    );
    await logAuditBestEffort(req, {
      entityType: 'SERVICE_CHARGE_INVOICE', entityId: invoiceId, action: 'PAYMENT_REFERENCE_SUBMITTED',
      oldValue: invoice.status, newValue: 'PAYMENT_SUBMITTED', metadata: { paymentMethod: 'BANK_TRANSFER', paymentDate: req.body.paymentDate, receiptUploaded: Boolean(receipt) },
    }, `service charge ${invoiceId} payment reference submitted`);
    const joined = await db.get(
      `SELECT i.*, c.title, c.portal, c.payee_name, c.bank_name, c.bank_account, c.bank_branch, c.payment_instructions,
              mock_attempt.mock_attempt_id, mock_attempt.mock_phone_number_masked,
              mock_attempt.mock_attempt_status, mock_attempt.mock_attempt_expires_at,
              mock_attempt.mock_attempt_pin_attempts,
              mobile_attempt.mock_mobile_banking_attempt_id,
              mobile_attempt.mock_mobile_banking_attempt_status,
              mobile_attempt.mock_mobile_banking_phone_number_masked,
              mobile_attempt.mock_mobile_banking_attempt_expires_at,
              mobile_attempt.mock_mobile_banking_in_progress
       FROM service_charge_invoices i
       JOIN service_charge_catalog c USING (service_code)
       LEFT JOIN LATERAL (
         SELECT attempt_id AS mock_attempt_id, phone_number_masked AS mock_phone_number_masked,
                status AS mock_attempt_status, expires_at AS mock_attempt_expires_at,
                pin_attempts AS mock_attempt_pin_attempts
         FROM service_charge_cbe_birr_attempts a
         WHERE a.invoice_id = i.invoice_id
         ORDER BY created_at DESC
         LIMIT 1
       ) mock_attempt ON TRUE
       LEFT JOIN LATERAL (
         SELECT attempt_id AS mock_mobile_banking_attempt_id,
                CASE WHEN status = 'PUSH_SENT' AND expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED' ELSE status END
                  AS mock_mobile_banking_attempt_status,
                phone_number_masked AS mock_mobile_banking_phone_number_masked,
                expires_at AS mock_mobile_banking_attempt_expires_at,
                (status = 'PUSH_SENT' AND expires_at > CURRENT_TIMESTAMP) AS mock_mobile_banking_in_progress
         FROM service_charge_mobile_banking_attempts
         WHERE invoice_id = i.invoice_id
         ORDER BY created_at DESC LIMIT 1
       ) mobile_attempt ON TRUE
       WHERE i.invoice_id = $1`, [invoiceId]
    );
    return res.json({ success: true, data: safeInvoiceRow(joined || updated), timestamp: new Date().toISOString() });
  } catch (error: any) {
    if (error.code === '23505') return res.status(409).json({ success: false, error: { code: 'PAYMENT_REFERENCE_ALREADY_USED', message: 'That bank reference is already attached to another invoice' } });
    return res.status(500).json({ success: false, error: { code: 'PAYMENT_REFERENCE_FAILED', message: error.message }, timestamp: new Date().toISOString() });
  }
});

router.post('/invoices/:invoiceId/mobile-banking/mock-push', optionalAuth, [
  param('invoiceId').isLength({ min: 6, max: 80 }),
  body('phoneNumber').isString().trim().isLength({ min: 9, max: 32 }),
  body('payerEmail').optional().isEmail(),
], validateRequest, async (req: Request, res: Response) => {
  if (!mobileBankingMockEnabled()) {
    return res.status(403).json({
      success: false,
      error: { code: 'MOBILE_BANKING_MOCK_DISABLED', message: 'The simulated mobile banking flow is disabled outside explicitly enabled development/test environments' },
    });
  }
  const client = await db.getClient();
  try {
    const invoiceId = String(req.params.invoiceId);
    const email = req.body.payerEmail ? String(req.body.payerEmail).trim().toLowerCase() : null;
    const phoneNumber = normalizeEthiopianMobile(req.body.phoneNumber);
    if (!phoneNumber) {
      return res.status(400).json({
        success: false,
        error: { code: 'MOBILE_BANKING_PHONE_INVALID', message: 'Enter an Ethiopian mobile number as 9XXXXXXXX, 09XXXXXXXX, or +2519XXXXXXXX. Spaces, dashes, and parentheses are allowed.' },
      });
    }

    await client.query('BEGIN');
    const invoiceResult = await client.query(
      'SELECT * FROM service_charge_invoices WHERE invoice_id = $1 FOR UPDATE',
      [invoiceId]
    );
    const invoice = invoiceResult.rows[0];
    if (!invoice) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: { code: 'INVOICE_NOT_FOUND', message: 'Service charge invoice was not found' } });
    }
    if (!invoiceCanBeAccessedByPayer(req, invoice, email)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ success: false, error: { code: 'INVOICE_OWNER_MISMATCH', message: 'The invoice does not match the supplied payer identity' } });
    }
    if (!['PENDING_PAYMENT', 'REJECTED'].includes(invoice.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, error: { code: 'INVALID_INVOICE_STATUS', message: `Cannot start a mobile banking prompt while invoice is ${invoice.status}` } });
    }

    await client.query(
      `UPDATE service_charge_cbe_birr_attempts
       SET status = 'EXPIRED', completed_at = CURRENT_TIMESTAMP
       WHERE invoice_id = $1 AND status IN ('PUSH_SENT', 'PIN_REQUIRED')`,
      [invoiceId]
    );
    await client.query(
      `UPDATE service_charge_mobile_banking_attempts
       SET status = 'EXPIRED', completed_at = CURRENT_TIMESTAMP
       WHERE invoice_id = $1 AND status = 'PUSH_SENT'`,
      [invoiceId]
    );

    const attemptId = `MOBILE-MOCK-${randomUUID().replace(/-/g, '').toUpperCase()}`;
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
    const attemptResult = await client.query(
      `INSERT INTO service_charge_mobile_banking_attempts
         (attempt_id, invoice_id, phone_number_masked, expires_at)
       VALUES ($1, $2, $3, $4)
       RETURNING attempt_id, phone_number_masked, status, expires_at`,
      [attemptId, invoiceId, maskPhone(phoneNumber), expiresAt]
    );
    await client.query('COMMIT');

    const attempt = attemptResult.rows[0];
    await logAuditBestEffort(req, {
      entityType: 'SERVICE_CHARGE_INVOICE', entityId: invoiceId, action: 'MOBILE_BANKING_MOCK_PROMPT_SENT',
      oldValue: invoice.status, newValue: 'PUSH_SENT',
      metadata: { attemptId: attempt.attempt_id, phoneNumber: attempt.phone_number_masked, mock: true },
    }, `simulated mobile banking prompt sent for service charge ${invoiceId}`);
    return res.status(201).json({
      success: true,
      data: {
        attemptId: attempt.attempt_id,
        status: attempt.status,
        phoneNumber: attempt.phone_number_masked,
        expiresAt: attempt.expires_at,
        mock: true,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      logger.error(`[ServiceCharges] Failed to roll back mobile banking mock attempt ${req.params.invoiceId}:`, rollbackError);
    }
    if (error.code === '23505') {
      return res.status(409).json({ success: false, error: { code: 'MOBILE_BANKING_PROMPT_PENDING', message: 'A simulated mobile banking prompt is already awaiting a response for this invoice' } });
    }
    logger.error(`[ServiceCharges] Mobile banking mock prompt failed for invoice ${req.params.invoiceId}:`, error);
    return res.status(500).json({ success: false, error: { code: 'MOBILE_BANKING_MOCK_PUSH_FAILED', message: error.message }, timestamp: new Date().toISOString() });
  } finally {
    client.release();
  }
});

router.post('/invoices/:invoiceId/cbe-birr/mock-push', optionalAuth, [
  param('invoiceId').isLength({ min: 6, max: 80 }),
  body('phoneNumber').isString().trim().isLength({ min: 9, max: 32 }),
  body('payerEmail').optional().isEmail(),
], validateRequest, async (req: Request, res: Response) => {
  if (!cbeBirrMockEnabled()) {
    return res.status(403).json({
      success: false,
      error: { code: 'CBE_BIRR_MOCK_DISABLED', message: 'The simulated CBE Birr flow is disabled outside explicitly enabled development/test environments' },
    });
  }
  try {
    const invoiceId = String(req.params.invoiceId);
    const email = req.body.payerEmail ? String(req.body.payerEmail).trim().toLowerCase() : null;
    const invoice = await db.get('SELECT * FROM service_charge_invoices WHERE invoice_id = $1', [invoiceId]);
    if (!invoice) return res.status(404).json({ success: false, error: { code: 'INVOICE_NOT_FOUND', message: 'Service charge invoice was not found' } });
    if (!invoiceCanBeAccessedByPayer(req, invoice, email)) {
      return res.status(403).json({ success: false, error: { code: 'INVOICE_OWNER_MISMATCH', message: 'The invoice does not match the supplied payer identity' } });
    }
    if (!['PENDING_PAYMENT', 'REJECTED'].includes(invoice.status)) {
      return res.status(409).json({ success: false, error: { code: 'INVALID_INVOICE_STATUS', message: `Cannot start a USSD push while invoice is ${invoice.status}` } });
    }
    const phoneNumber = normalizeEthiopianMobile(req.body.phoneNumber);
    if (!phoneNumber) {
      return res.status(400).json({ success: false, error: { code: 'CBE_BIRR_PHONE_INVALID', message: 'Enter an Ethiopian mobile number as 9XXXXXXXX, 09XXXXXXXX, or +2519XXXXXXXX. Spaces, dashes, and parentheses are allowed.' } });
    }

    await db.run(
      `UPDATE service_charge_cbe_birr_attempts
       SET status = 'EXPIRED', completed_at = CURRENT_TIMESTAMP
       WHERE invoice_id = $1 AND status IN ('PUSH_SENT', 'PIN_REQUIRED')
         AND expires_at <= CURRENT_TIMESTAMP`,
      [invoiceId]
    );
    await db.run(
      `UPDATE service_charge_mobile_banking_attempts
       SET status = 'EXPIRED', completed_at = CURRENT_TIMESTAMP
       WHERE invoice_id = $1 AND status = 'PUSH_SENT'`,
      [invoiceId]
    );
    const push = await mockCbeBirrProvider.initiateUssdPush({ phoneNumber });
    const attemptId = push.providerAttemptId;
    const attempt = await db.get(
      `INSERT INTO service_charge_cbe_birr_attempts (attempt_id, invoice_id, phone_number_masked, expires_at)
       VALUES ($1, $2, $3, $4)
       RETURNING attempt_id, phone_number_masked, status, expires_at`,
      [push.providerAttemptId, invoiceId, maskPhone(phoneNumber), push.expiresAt]
    );
    await logAuditBestEffort(req, {
      entityType: 'SERVICE_CHARGE_INVOICE', entityId: invoiceId, action: 'CBE_BIRR_MOCK_PUSH_SENT',
      oldValue: invoice.status, newValue: 'PUSH_SENT',
      metadata: { attemptId, phoneNumber: maskPhone(phoneNumber), mock: true },
    }, `simulated CBE Birr USSD prompt sent for service charge ${invoiceId}`);
    return res.status(201).json({
      success: true,
      data: {
        attemptId: attempt.attempt_id,
        status: attempt.status,
        phoneNumber: attempt.phone_number_masked,
        expiresAt: attempt.expires_at,
        mock: true,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    if (error.code === '23505') {
      return res.status(409).json({ success: false, error: { code: 'CBE_BIRR_PUSH_PENDING', message: 'A simulated USSD prompt is already awaiting a response for this invoice' } });
    }
    return res.status(500).json({ success: false, error: { code: 'CBE_BIRR_MOCK_PUSH_FAILED', message: error.message }, timestamp: new Date().toISOString() });
  }
});

router.post('/invoices/:invoiceId/cbe-birr/mock-confirm', optionalAuth, [
  param('invoiceId').isLength({ min: 6, max: 80 }),
  body('attemptId').isString().trim().isLength({ min: 10, max: 80 }),
  body('outcome').isIn(['ACCEPTED', 'DECLINED', 'PIN_SUCCESS', 'PIN_FAILED']),
  body('payerEmail').optional().isEmail(),
], validateRequest, async (req: Request, res: Response) => {
  if (!cbeBirrMockEnabled()) {
    return res.status(403).json({
      success: false,
      error: { code: 'CBE_BIRR_MOCK_DISABLED', message: 'The simulated CBE Birr flow is disabled outside explicitly enabled development/test environments' },
    });
  }
  const client = await db.getClient();
  try {
    const invoiceId = String(req.params.invoiceId);
    const attemptId = String(req.body.attemptId);
    const email = req.body.payerEmail ? String(req.body.payerEmail).trim().toLowerCase() : null;
    await client.query('BEGIN');
    const attemptResult = await client.query(
      'SELECT * FROM service_charge_cbe_birr_attempts WHERE attempt_id = $1 AND invoice_id = $2 FOR UPDATE',
      [attemptId, invoiceId]
    );
    const attempt = attemptResult.rows[0];
    if (!attempt) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: { code: 'CBE_BIRR_ATTEMPT_NOT_FOUND', message: 'The simulated USSD attempt was not found for this invoice' } });
    }
    const invoiceResult = await client.query('SELECT * FROM service_charge_invoices WHERE invoice_id = $1 FOR UPDATE', [invoiceId]);
    const invoice = invoiceResult.rows[0];
    if (!invoice) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: { code: 'INVOICE_NOT_FOUND', message: 'Service charge invoice was not found' } });
    }
    if (!invoiceCanBeAccessedByPayer(req, invoice, email)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ success: false, error: { code: 'INVOICE_OWNER_MISMATCH', message: 'The invoice does not match the supplied payer identity' } });
    }
    if (!['PUSH_SENT', 'PIN_REQUIRED'].includes(attempt.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, error: { code: 'CBE_BIRR_ATTEMPT_COMPLETED', message: `The simulated USSD attempt is already ${attempt.status.toLowerCase()}` } });
    }
    if (new Date(attempt.expires_at).getTime() <= Date.now()) {
      await client.query(
        `UPDATE service_charge_cbe_birr_attempts
         SET status = 'EXPIRED', completed_at = CURRENT_TIMESTAMP WHERE attempt_id = $1`,
        [attemptId]
      );
      await client.query('COMMIT');
      return res.status(410).json({ success: false, error: { code: 'CBE_BIRR_ATTEMPT_EXPIRED', message: 'The simulated USSD prompt expired; request a new one' } });
    }
    if (req.body.outcome === 'DECLINED') {
      await client.query(
        `UPDATE service_charge_cbe_birr_attempts
         SET status = 'DECLINED', completed_at = CURRENT_TIMESTAMP WHERE attempt_id = $1`,
        [attemptId]
      );
      await client.query('COMMIT');
      await logAuditBestEffort(req, {
        entityType: 'SERVICE_CHARGE_INVOICE', entityId: invoiceId, action: 'CBE_BIRR_MOCK_DECLINED',
        oldValue: attempt.status, newValue: 'DECLINED', metadata: { attemptId, mock: true },
      }, `simulated CBE Birr USSD payment declined for service charge ${invoiceId}`);
      return res.json({
        success: true,
        data: { invoiceId, attemptId, attemptStatus: 'DECLINED', invoiceStatus: invoice.status, mock: true },
        timestamp: new Date().toISOString(),
      });
    }
    if (req.body.outcome === 'ACCEPTED') {
      if (attempt.status !== 'PUSH_SENT') {
        await client.query('ROLLBACK');
        return res.status(409).json({ success: false, error: { code: 'CBE_BIRR_INVALID_STAGE', message: 'Accept the USSD prompt before PIN verification' } });
      }
      const accepted = await client.query(
        `UPDATE service_charge_cbe_birr_attempts SET status = 'PIN_REQUIRED'
         WHERE attempt_id = $1 RETURNING pin_attempts`,
        [attemptId]
      );
      await client.query('COMMIT');
      await logAuditBestEffort(req, {
        entityType: 'SERVICE_CHARGE_INVOICE', entityId: invoiceId, action: 'CBE_BIRR_MOCK_PROMPT_ACCEPTED',
        oldValue: 'PUSH_SENT', newValue: 'PIN_REQUIRED', metadata: { attemptId, mock: true },
      }, `simulated CBE Birr USSD prompt accepted for service charge ${invoiceId}`);
      return res.json({
        success: true,
        data: { invoiceId, attemptId, attemptStatus: 'PIN_REQUIRED', pinAttempts: accepted.rows[0].pin_attempts, mock: true },
        timestamp: new Date().toISOString(),
      });
    }
    if (attempt.status !== 'PIN_REQUIRED') {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, error: { code: 'CBE_BIRR_INVALID_STAGE', message: 'Accept the USSD prompt before PIN verification' } });
    }
    if (req.body.outcome === 'PIN_FAILED') {
      const failed = await client.query(
        `UPDATE service_charge_cbe_birr_attempts
         SET pin_attempts = pin_attempts + 1,
             status = CASE WHEN pin_attempts + 1 >= 3 THEN 'DECLINED' ELSE 'PIN_REQUIRED' END,
             completed_at = CASE WHEN pin_attempts + 1 >= 3 THEN CURRENT_TIMESTAMP ELSE NULL END
         WHERE attempt_id = $1
         RETURNING status, pin_attempts`,
        [attemptId]
      );
      const failedAttempt = failed.rows[0];
      await client.query('COMMIT');
      await logAuditBestEffort(req, {
        entityType: 'SERVICE_CHARGE_INVOICE', entityId: invoiceId, action: 'CBE_BIRR_MOCK_PIN_FAILED',
        oldValue: 'PIN_REQUIRED', newValue: failedAttempt.status,
        metadata: { attemptId, pinAttempts: failedAttempt.pin_attempts, mock: true },
      }, `simulated CBE Birr PIN verification failed for service charge ${invoiceId}`);
      return res.json({
        success: true,
        data: {
          invoiceId,
          attemptId,
          attemptStatus: failedAttempt.status,
          pinAttempts: failedAttempt.pin_attempts,
          remainingPinAttempts: Math.max(0, 3 - failedAttempt.pin_attempts),
          mock: true,
        },
        timestamp: new Date().toISOString(),
      });
    }
    if (req.body.outcome !== 'PIN_SUCCESS') {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, error: { code: 'CBE_BIRR_INVALID_OUTCOME', message: 'Choose a supported simulated USSD outcome' } });
    }
    if (!['PENDING_PAYMENT', 'REJECTED'].includes(invoice.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, error: { code: 'INVALID_INVOICE_STATUS', message: `Cannot submit a mock payment while invoice is ${invoice.status}` } });
    }

    const paymentReference = `MOCK-CBE-${randomUUID().replace(/-/g, '').slice(0, 20).toUpperCase()}`;
    await client.query(
      `UPDATE service_charge_cbe_birr_attempts
       SET status = 'CONFIRMED', payment_reference = $2, completed_at = CURRENT_TIMESTAMP
       WHERE attempt_id = $1 AND status = 'PIN_REQUIRED'`,
      [attemptId, paymentReference]
    );
    const submittedInvoice = await client.query(
      `UPDATE service_charge_invoices SET status = 'PAYMENT_SUBMITTED', payment_method = 'CBE_BIRR_USSD',
         payment_reference = $2, payment_date = CURRENT_DATE, payment_submitted_at = CURRENT_TIMESTAMP,
         verification_notes = NULL, verified_by = NULL, verified_by_org = NULL, verified_at = NULL,
         verification_reference_match = FALSE, verification_amount_match = FALSE, verification_date_match = FALSE,
         updated_at = CURRENT_TIMESTAMP
       WHERE invoice_id = $1 RETURNING payment_date`,
      [invoiceId, paymentReference]
    );
    await client.query('COMMIT');
    await logAuditBestEffort(req, {
      entityType: 'SERVICE_CHARGE_INVOICE', entityId: invoiceId, action: 'CBE_BIRR_MOCK_PAYMENT_SUBMITTED',
      oldValue: invoice.status,       newValue: 'PAYMENT_SUBMITTED', metadata: { attemptId, paymentReference, mock: true, pinVerified: true },
    }, `simulated CBE Birr payment submitted for staff verification for service charge ${invoiceId}`);
    return res.json({
      success: true,
      data: {
        invoiceId,
        attemptId,
        attemptStatus: 'CONFIRMED',
        invoiceStatus: 'PAYMENT_SUBMITTED',
        paymentMethod: 'CBE_BIRR_USSD',
        paymentReference,
        paymentDate: String(submittedInvoice.rows[0].payment_date).slice(0, 10),
        mock: true,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      logger.error(`[ServiceCharges] Failed to roll back CBE Birr mock attempt ${req.params.invoiceId}:`, rollbackError);
    }
    logger.error(`[ServiceCharges] CBE Birr mock confirmation failed for invoice ${req.params.invoiceId}:`, error);
    return res.status(500).json({ success: false, error: { code: 'CBE_BIRR_MOCK_CONFIRM_FAILED', message: error.message }, timestamp: new Date().toISOString() });
  } finally {
    client.release();
  }
});

router.post('/invoices/:invoiceId/mobile-banking/mock-confirm', optionalAuth, [
  param('invoiceId').isLength({ min: 6, max: 80 }),
  body('attemptId').isString().trim().isLength({ min: 10, max: 80 }),
  body('outcome').isIn(['ACCEPTED', 'DECLINED']),
  body('payerEmail').optional().isEmail(),
], validateRequest, async (req: Request, res: Response) => {
  if (!mobileBankingMockEnabled()) {
    return res.status(403).json({
      success: false,
      error: { code: 'MOBILE_BANKING_MOCK_DISABLED', message: 'The simulated mobile banking flow is disabled outside explicitly enabled development/test environments' },
    });
  }
  const client = await db.getClient();
  try {
    const invoiceId = String(req.params.invoiceId);
    const attemptId = String(req.body.attemptId);
    const email = req.body.payerEmail ? String(req.body.payerEmail).trim().toLowerCase() : null;
    await client.query('BEGIN');
    const invoiceResult = await client.query(
      'SELECT * FROM service_charge_invoices WHERE invoice_id = $1 FOR UPDATE',
      [invoiceId]
    );
    const invoice = invoiceResult.rows[0];
    if (!invoice) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: { code: 'INVOICE_NOT_FOUND', message: 'Service charge invoice was not found' } });
    }
    if (!invoiceCanBeAccessedByPayer(req, invoice, email)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ success: false, error: { code: 'INVOICE_OWNER_MISMATCH', message: 'The invoice does not match the supplied payer identity' } });
    }
    const attemptResult = await client.query(
      'SELECT * FROM service_charge_mobile_banking_attempts WHERE attempt_id = $1 AND invoice_id = $2 FOR UPDATE',
      [attemptId, invoiceId]
    );
    const attempt = attemptResult.rows[0];
    if (!attempt) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: { code: 'MOBILE_BANKING_ATTEMPT_NOT_FOUND', message: 'The simulated mobile banking attempt was not found for this invoice' } });
    }
    if (attempt.status !== 'PUSH_SENT') {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, error: { code: 'MOBILE_BANKING_ATTEMPT_COMPLETED', message: `The simulated mobile banking attempt is already ${attempt.status.toLowerCase()}` } });
    }
    if (new Date(attempt.expires_at).getTime() <= Date.now()) {
      await client.query(
        `UPDATE service_charge_mobile_banking_attempts
         SET status = 'EXPIRED', completed_at = CURRENT_TIMESTAMP
         WHERE attempt_id = $1`,
        [attemptId]
      );
      await client.query('COMMIT');
      return res.status(410).json({ success: false, error: { code: 'MOBILE_BANKING_ATTEMPT_EXPIRED', message: 'The simulated mobile banking prompt expired; request a new one' } });
    }
    if (req.body.outcome === 'DECLINED') {
      await client.query(
        `UPDATE service_charge_mobile_banking_attempts
         SET status = 'DECLINED', completed_at = CURRENT_TIMESTAMP
         WHERE attempt_id = $1`,
        [attemptId]
      );
      await client.query('COMMIT');
      await logAuditBestEffort(req, {
        entityType: 'SERVICE_CHARGE_INVOICE', entityId: invoiceId, action: 'MOBILE_BANKING_MOCK_DECLINED',
        oldValue: 'PUSH_SENT', newValue: 'DECLINED', metadata: { attemptId, mock: true },
      }, `simulated mobile banking payment declined for service charge ${invoiceId}`);
      return res.json({
        success: true,
        data: { invoiceId, attemptId, attemptStatus: 'DECLINED', invoiceStatus: invoice.status, mock: true },
        timestamp: new Date().toISOString(),
      });
    }
    if (!['PENDING_PAYMENT', 'REJECTED'].includes(invoice.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, error: { code: 'INVALID_INVOICE_STATUS', message: `Cannot submit a mock payment while invoice is ${invoice.status}` } });
    }

    const paymentReference = `MOCK-MOBILE-${randomUUID().replace(/-/g, '').slice(0, 20).toUpperCase()}`;
    await client.query(
      `UPDATE service_charge_mobile_banking_attempts
       SET status = 'CONFIRMED', payment_reference = $2, completed_at = CURRENT_TIMESTAMP
       WHERE attempt_id = $1 AND status = 'PUSH_SENT'`,
      [attemptId, paymentReference]
    );
    const submittedInvoice = await client.query(
      `UPDATE service_charge_invoices SET status = 'PAYMENT_SUBMITTED', payment_method = 'MOBILE_BANKING_MOCK',
         payment_reference = $2, payment_date = CURRENT_DATE, payment_submitted_at = CURRENT_TIMESTAMP,
         verification_notes = NULL, verified_by = NULL, verified_by_org = NULL, verified_at = NULL,
         verification_reference_match = FALSE, verification_amount_match = FALSE, verification_date_match = FALSE,
         updated_at = CURRENT_TIMESTAMP
       WHERE invoice_id = $1 RETURNING payment_date`,
      [invoiceId, paymentReference]
    );
    await client.query('COMMIT');
    await logAuditBestEffort(req, {
      entityType: 'SERVICE_CHARGE_INVOICE', entityId: invoiceId, action: 'MOBILE_BANKING_MOCK_PAYMENT_SUBMITTED',
      oldValue: invoice.status, newValue: 'PAYMENT_SUBMITTED',
      metadata: { attemptId, paymentReference, mock: true },
    }, `simulated mobile banking payment submitted for staff verification for service charge ${invoiceId}`);
    return res.json({
      success: true,
      data: {
        invoiceId,
        attemptId,
        attemptStatus: 'CONFIRMED',
        invoiceStatus: 'PAYMENT_SUBMITTED',
        paymentMethod: 'MOBILE_BANKING_MOCK',
        paymentReference,
        paymentDate: String(submittedInvoice.rows[0].payment_date).slice(0, 10),
        mock: true,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      logger.error(`[ServiceCharges] Failed to roll back mobile banking mock confirmation ${req.params.invoiceId}:`, rollbackError);
    }
    logger.error(`[ServiceCharges] Mobile banking mock confirmation failed for invoice ${req.params.invoiceId}:`, error);
    return res.status(500).json({ success: false, error: { code: 'MOBILE_BANKING_MOCK_CONFIRM_FAILED', message: error.message }, timestamp: new Date().toISOString() });
  } finally {
    client.release();
  }
});

router.post('/invoices/:invoiceId/verify', authMiddleware, requireRole(...staffRoles), [
  param('invoiceId').isLength({ min: 6, max: 80 }),
  body('decision').isIn(['PAID', 'REJECTED']),
  body('notes').optional().isString().isLength({ max: 1000 }),
  body('referenceMatched').optional().isBoolean(),
  body('amountMatched').optional().isBoolean(),
  body('dateMatched').optional().isBoolean(),
], validateRequest, async (req: Request, res: Response) => {
  const client = await db.getClient();
  try {
    const invoiceId = String(req.params.invoiceId);
    const user = userOf(req)!;
    await client.query('BEGIN');
    const current = await client.query('SELECT * FROM service_charge_invoices WHERE invoice_id = $1 FOR UPDATE', [invoiceId]);
    const invoice = current.rows[0];
    if (!invoice) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: { code: 'INVOICE_NOT_FOUND', message: 'Service charge invoice was not found' } });
    }
    const portal = await client.query('SELECT portal FROM service_charge_catalog WHERE service_code = $1', [invoice.service_code]);
    const reviewerRole = String(user.role || '').toUpperCase();
    if (!canVerifyServiceChargePayment(reviewerRole, portal.rows[0]?.portal)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Only the service owner or bank staff can verify this payment' } });
    }
    if (invoice.status !== 'PAYMENT_SUBMITTED') {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, error: { code: 'PAYMENT_NOT_SUBMITTED', message: 'Only invoices with a submitted payment can be verified' } });
    }
    const decision = String(req.body.decision);
    const statementMatches = {
      reference: req.body.referenceMatched === true,
      amount: req.body.amountMatched === true,
      date: req.body.dateMatched === true,
    };
    if (decision === 'PAID' && (!invoice.payment_date || !statementMatches.reference || !statementMatches.amount || !statementMatches.date)) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        error: { code: 'PAYMENT_STATEMENT_MATCH_REQUIRED', message: 'Confirm that the payment reference, invoice amount and currency, and payment date all match the official payment statement before marking this invoice paid' },
      });
    }
    const updated = await client.query(
      `UPDATE service_charge_invoices SET status = $2, verification_notes = $3,
         verified_by = $4, verified_by_org = $5, verified_at = CURRENT_TIMESTAMP,
         verification_reference_match = $6, verification_amount_match = $7, verification_date_match = $8,
         updated_at = CURRENT_TIMESTAMP WHERE invoice_id = $1 RETURNING *`,
      [invoiceId, decision, String(req.body.notes || '').trim() || null, user.username || user.sub, user.org,
        decision === 'PAID' && statementMatches.reference,
        decision === 'PAID' && statementMatches.amount,
        decision === 'PAID' && statementMatches.date]
    );
    await client.query('COMMIT');
    await logAuditBestEffort(req, {
      entityType: 'SERVICE_CHARGE_INVOICE', entityId: invoiceId, action: decision === 'PAID' ? 'PAYMENT_VERIFIED' : 'PAYMENT_REJECTED',
      oldValue: 'PAYMENT_SUBMITTED', newValue: decision, reason: String(req.body.notes || '').trim() || undefined,
      metadata: {
        serviceCode: invoice.service_code, amount: invoice.amount, currency: invoice.currency,
        paymentReference: invoice.payment_reference, paymentDate: invoice.payment_date,
        statementMatches: decision === 'PAID' ? statementMatches : null,
      },
    }, `service charge ${invoiceId} ${decision.toLowerCase()}`);
    const joined = await db.get(
      `SELECT i.*, c.title, c.portal, c.payee_name, c.bank_name, c.bank_account, c.bank_branch, c.payment_instructions
       FROM service_charge_invoices i JOIN service_charge_catalog c USING (service_code) WHERE i.invoice_id = $1`, [invoiceId]
    );
    return res.json({ success: true, data: safeInvoiceRow(joined || updated.rows[0]), timestamp: new Date().toISOString() });
  } catch (error: any) {
    await client.query('ROLLBACK').catch(() => undefined);
    return res.status(500).json({ success: false, error: { code: 'SERVICE_CHARGE_VERIFY_FAILED', message: error.message }, timestamp: new Date().toISOString() });
  } finally {
    client.release();
  }
});

router.get('/invoices/:invoiceId/receipt', optionalAuth, async (req: Request, res: Response) => {
  try {
    const row = await db.get(
      `SELECT i.*, c.portal FROM service_charge_invoices i
       JOIN service_charge_catalog c USING (service_code) WHERE i.invoice_id = $1`,
      [req.params.invoiceId]
    );
    if (!row) return res.status(404).json({ success: false, error: { code: 'INVOICE_NOT_FOUND', message: 'Service charge invoice was not found' } });
    const user = userOf(req);
    const email = req.query.email ? String(req.query.email).trim().toLowerCase() : null;
    let applicantOwnsInvoice = false;
    if (user?.applicationId && row.payer_email) {
      const applicant = await db.get('SELECT email FROM exporter_applications WHERE id = $1', [user.applicationId]);
      applicantOwnsInvoice = Boolean(applicant?.email && String(applicant.email).toLowerCase() === String(row.payer_email).toLowerCase());
    }
    const ownsInvoice = Boolean(
      (user?.exporterId && user.exporterId === row.payer_id) || applicantOwnsInvoice ||
      (isPublicRegistrationInvoice(row) && email && row.payer_email && email === String(row.payer_email).toLowerCase())
    );
    const role = String(user?.role || '').toUpperCase();
    const canReview = Boolean(user && (role === 'ADMIN' || role.startsWith('BANK') || roleCanManagePortal(role, row.portal)));
    if (!ownsInvoice && !canReview) {
      return res.status(403).json({ success: false, error: { code: 'INVOICE_RECEIPT_FORBIDDEN', message: 'Only the invoice payer or authorized service staff can view this receipt' } });
    }
    if (!row.receipt_file_data || !row.receipt_mime_type) {
      return res.status(404).json({ success: false, error: { code: 'INVOICE_RECEIPT_NOT_FOUND', message: 'No transfer receipt was uploaded for this invoice' } });
    }
    const safeName = String(row.receipt_file_name || 'transfer-receipt').replace(/[^A-Za-z0-9._-]/g, '_');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
    res.type(row.receipt_mime_type);
    return res.send(row.receipt_file_data);
  } catch (error: any) {
    return res.status(500).json({ success: false, error: { code: 'INVOICE_RECEIPT_READ_FAILED', message: error.message }, timestamp: new Date().toISOString() });
  }
});

router.get('/invoices/:invoiceId', optionalAuth, async (req: Request, res: Response) => {
  try {
    const email = req.query.email ? String(req.query.email).trim().toLowerCase() : null;
    const row = await db.get(
      `SELECT i.*, c.title, c.portal, c.payee_name, c.bank_name, c.bank_account, c.bank_branch, c.payment_instructions,
              mock_attempt.mock_attempt_id, mock_attempt.mock_phone_number_masked,
              mock_attempt.mock_attempt_status, mock_attempt.mock_attempt_expires_at,
              mock_attempt.mock_attempt_pin_attempts,
              mobile_attempt.mock_mobile_banking_attempt_id,
              mobile_attempt.mock_mobile_banking_attempt_status,
              mobile_attempt.mock_mobile_banking_phone_number_masked,
              mobile_attempt.mock_mobile_banking_attempt_expires_at,
              mobile_attempt.mock_mobile_banking_in_progress
       FROM service_charge_invoices i JOIN service_charge_catalog c USING (service_code)
       LEFT JOIN LATERAL (
         SELECT attempt_id AS mock_attempt_id, phone_number_masked AS mock_phone_number_masked,
                status AS mock_attempt_status, expires_at AS mock_attempt_expires_at,
                pin_attempts AS mock_attempt_pin_attempts
         FROM service_charge_cbe_birr_attempts a WHERE a.invoice_id = i.invoice_id
         ORDER BY created_at DESC LIMIT 1
       ) mock_attempt ON TRUE
       LEFT JOIN LATERAL (
         SELECT attempt_id AS mock_mobile_banking_attempt_id,
                CASE WHEN status = 'PUSH_SENT' AND expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED' ELSE status END
                  AS mock_mobile_banking_attempt_status,
                phone_number_masked AS mock_mobile_banking_phone_number_masked,
                expires_at AS mock_mobile_banking_attempt_expires_at,
                (status = 'PUSH_SENT' AND expires_at > CURRENT_TIMESTAMP) AS mock_mobile_banking_in_progress
         FROM service_charge_mobile_banking_attempts
         WHERE invoice_id = i.invoice_id
         ORDER BY created_at DESC LIMIT 1
       ) mobile_attempt ON TRUE
       WHERE i.invoice_id = $1`, [req.params.invoiceId]
    );
    if (!row) return res.status(404).json({ success: false, error: { code: 'INVOICE_NOT_FOUND', message: 'Service charge invoice was not found' } });
    const user = userOf(req);
    const publicApplicant = Boolean(
      isPublicRegistrationInvoice(row) &&
      row.payer_email &&
      email === String(row.payer_email).toLowerCase()
    );
    const exporterOwner = Boolean(row.payer_id && user?.exporterId === row.payer_id);
    const applicantOwner = Boolean(user?.applicationId && row.payer_email && email && email === String(row.payer_email).toLowerCase());

    if (!exporterOwner && !applicantOwner && !publicApplicant) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'INVOICE_OWNER_MISMATCH',
          message: isPublicRegistrationInvoice(row)
            ? 'Sign in or supply the application payer email to read this invoice'
            : 'Sign in as the exporter who owns this invoice',
        },
      });
    }
    return res.json({ success: true, data: safeInvoiceRow(row), timestamp: new Date().toISOString() });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: { code: 'SERVICE_CHARGE_READ_FAILED', message: error.message }, timestamp: new Date().toISOString() });
  }
});

export default router;
