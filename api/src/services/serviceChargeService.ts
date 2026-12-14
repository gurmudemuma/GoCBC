import { createHash, randomUUID } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { DatabaseService } from './databaseService';
import { logger } from '../utils/logger';
import { isCbeBirrMockEnabled, isMobileBankingMockEnabled } from '../utils/runtimeProfile';

export interface ServiceChargeInvoiceInput {
  serviceCode: string;
  referenceId: string;
  payerId?: string | null;
  payerEmail?: string | null;
}

export interface ServiceChargeContextResolver {
  (req: Request): Promise<ServiceChargeInvoiceInput> | ServiceChargeInvoiceInput;
}

const db = DatabaseService.getInstance();

function normalizeInvoiceInput(input: ServiceChargeInvoiceInput): ServiceChargeInvoiceInput {
  return {
    serviceCode: String(input.serviceCode || '').trim().toUpperCase(),
    referenceId: String(input.referenceId || '').trim(),
    payerId: input.payerId ? String(input.payerId).trim() : null,
    payerEmail: input.payerEmail ? String(input.payerEmail).trim().toLowerCase() : null,
  };
}

function invoiceKey(input: ServiceChargeInvoiceInput): string {
  return createHash('sha256')
    .update([
      input.serviceCode,
      input.referenceId,
      input.payerId || '',
      input.payerEmail || '',
    ].join('\0'))
    .digest('hex');
}

export async function getServiceChargeCatalog(serviceCode: string): Promise<any | null> {
  return db.get('SELECT * FROM service_charge_catalog WHERE service_code = $1', [serviceCode]);
}

export async function createOrGetServiceChargeInvoice(inputRaw: ServiceChargeInvoiceInput): Promise<any> {
  const input = normalizeInvoiceInput(inputRaw);
  if (!input.serviceCode || !input.referenceId || (!input.payerId && !input.payerEmail)) {
    throw new Error('A service code, reference ID and payer identity are required to create an invoice');
  }

  const catalog = await getServiceChargeCatalog(input.serviceCode);
  if (!catalog) {
    const error: any = new Error(`Unknown service charge code: ${input.serviceCode}`);
    error.status = 404;
    error.code = 'SERVICE_CHARGE_NOT_FOUND';
    throw error;
  }

  if (!catalog.enabled || Number(catalog.amount) <= 0 || !catalog.bank_name || !catalog.bank_account) {
    const error: any = new Error(`The ${input.serviceCode} fee is disabled; an administrator must configure and enable it before this service can proceed`);
    error.status = 409;
    error.code = 'SERVICE_CHARGE_NOT_CONFIGURED';
    throw error;
  }

  const key = invoiceKey(input);
  const invoiceId = `SC-${randomUUID()}`;
  const result = await db.get(
    `INSERT INTO service_charge_invoices (
       invoice_id, invoice_key, service_code, reference_id, payer_id, payer_email,
       amount, currency, status
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING_PAYMENT')
     ON CONFLICT (invoice_key) DO UPDATE SET updated_at = service_charge_invoices.updated_at
     RETURNING *`,
    [invoiceId, key, input.serviceCode, input.referenceId, input.payerId, input.payerEmail, catalog.amount, catalog.currency]
  );
  return { ...result, catalog };
}

export function publicInvoice(invoice: any): any {
  if (!invoice) return null;
  const catalog = invoice.catalog || invoice;
  const mockPaymentExpiresAt = invoice.mock_attempt_expires_at || null;
  const mockPaymentInProgress = invoice.mock_payment_in_progress !== undefined
    ? invoice.mock_payment_in_progress === true
    : ['PUSH_SENT', 'PIN_REQUIRED'].includes(invoice.mock_attempt_status) &&
      mockPaymentExpiresAt !== null &&
      new Date(mockPaymentExpiresAt).getTime() > Date.now();
  const mockMobileBankingExpiresAt = invoice.mock_mobile_banking_attempt_expires_at || null;
  const mockMobileBankingStatus = invoice.mock_mobile_banking_attempt_status === 'PUSH_SENT' &&
    mockMobileBankingExpiresAt !== null &&
    new Date(mockMobileBankingExpiresAt).getTime() <= Date.now()
    ? 'EXPIRED'
    : invoice.mock_mobile_banking_attempt_status || null;
  const mockMobileBankingInProgress = invoice.mock_mobile_banking_in_progress !== undefined
    ? invoice.mock_mobile_banking_in_progress === true
    : mockMobileBankingStatus === 'PUSH_SENT' &&
      mockMobileBankingExpiresAt !== null &&
      new Date(mockMobileBankingExpiresAt).getTime() > Date.now();
  return {
    invoiceId: invoice.invoice_id || invoice.invoiceId,
    serviceCode: invoice.service_code || invoice.serviceCode,
    title: catalog.title,
    referenceId: invoice.reference_id || invoice.referenceId,
    payerEmail: invoice.payer_email || invoice.payerEmail || null,
    amount: Number(invoice.amount),
    currency: invoice.currency,
    status: invoice.status,
    paymentMethod: invoice.payment_method || null,
    paymentReference: invoice.payment_reference || null,
    paymentDate: invoice.payment_date ? String(invoice.payment_date).slice(0, 10) : null,
    mockPaymentAttemptId: invoice.mock_attempt_id || null,
    mockPaymentStatus: invoice.mock_attempt_status || null,
    mockPaymentPhone: invoice.mock_phone_number_masked || null,
    mockPaymentExpiresAt,
    mockPaymentInProgress,
    mockPaymentPinAttempts: Number(invoice.mock_attempt_pin_attempts || 0),
    mockMobileBankingAttemptId: invoice.mock_mobile_banking_attempt_id || null,
    mockMobileBankingStatus,
    mockMobileBankingPhone: invoice.mock_mobile_banking_phone_number_masked || null,
    mockMobileBankingExpiresAt,
    mockMobileBankingInProgress,
    receiptAvailable: Boolean(invoice.receipt_file_data || invoice.receipt_file_name),
    receiptFileName: invoice.receipt_file_name || null,
    receiptMimeType: invoice.receipt_mime_type || null,
    receiptUploadedAt: invoice.receipt_uploaded_at || null,
    createdAt: invoice.created_at,
    payeeName: catalog.payee_name || null,
    bankName: catalog.bank_name || null,
    bankAccount: catalog.bank_account || null,
    bankBranch: catalog.bank_branch || null,
    paymentInstructions: catalog.payment_instructions || null,
  };
}

async function paidInvoiceExists(inputRaw: ServiceChargeInvoiceInput): Promise<boolean> {
  const input = normalizeInvoiceInput(inputRaw);
  return !!(await db.get(
    `SELECT invoice_id FROM service_charge_invoices
     WHERE service_code = $1 AND reference_id = $2 AND status = 'PAID'
       AND (($3::text IS NOT NULL AND payer_id = $3)
         OR ($4::text IS NOT NULL AND LOWER(payer_email) = $4))
     LIMIT 1`,
    [input.serviceCode, input.referenceId, input.payerId || null, input.payerEmail || null]
  ));
}

export async function serviceChargeGateResult(inputRaw: ServiceChargeInvoiceInput): Promise<{
  required: boolean;
  paid: boolean;
  invoice?: any;
  error?: { status: number; code: string; message: string };
}> {
  const input = normalizeInvoiceInput(inputRaw);
  if (!input.referenceId || (!input.payerId && !input.payerEmail)) {
    return {
      required: true,
      paid: false,
      error: { status: 400, code: 'SERVICE_CHARGE_CONTEXT_MISSING', message: 'A payer and service reference are required before this paid service can proceed' },
    };
  }

  // If we are in skip mode, we bypass the gate
  if (process.env.SKIP_SERVICE_CHARGES === 'true') {
    return { required: true, paid: true };
  }

  if (await paidInvoiceExists(input)) return { required: true, paid: true };

  const catalog = await getServiceChargeCatalog(input.serviceCode);
  if (!catalog || !catalog.enabled) {
    return {
      required: true,
      paid: false,
      error: {
        status: 503,
        code: 'SERVICE_CHARGE_NOT_CONFIGURED',
        message: !catalog
          ? `The ${input.serviceCode} fee is missing from the catalog; an administrator must configure it before this service can proceed`
          : `The ${input.serviceCode} fee is disabled; an administrator must configure and enable it before this service can proceed`,
      },
    };
  }
  if (Number(catalog.amount) <= 0 || !catalog.bank_name || !catalog.bank_account) {
    return {
      required: true,
      paid: false,
      error: { status: 503, code: 'SERVICE_CHARGE_CONFIGURATION_INVALID', message: `The ${input.serviceCode} charge is enabled but its amount or bank transfer details are incomplete` },
    };
  }

  try {
    const invoice = await createOrGetServiceChargeInvoice(input);
    const mockAttempt = await db.get(
      `SELECT attempt_id AS mock_attempt_id, status AS mock_attempt_status,
              phone_number_masked AS mock_phone_number_masked, pin_attempts AS mock_attempt_pin_attempts,
              expires_at AS mock_attempt_expires_at,
              (status IN ('PUSH_SENT', 'PIN_REQUIRED')
                AND expires_at > CURRENT_TIMESTAMP) AS mock_payment_in_progress
       FROM service_charge_cbe_birr_attempts
       WHERE invoice_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [invoice.invoice_id]
    );
    const mockMobileBankingAttempt = await db.get(
      `SELECT attempt_id AS mock_mobile_banking_attempt_id,
              CASE WHEN status = 'PUSH_SENT' AND expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED' ELSE status END
                AS mock_mobile_banking_attempt_status,
              phone_number_masked AS mock_mobile_banking_phone_number_masked,
              expires_at AS mock_mobile_banking_attempt_expires_at,
              (status = 'PUSH_SENT' AND expires_at > CURRENT_TIMESTAMP) AS mock_mobile_banking_in_progress
       FROM service_charge_mobile_banking_attempts
       WHERE invoice_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [invoice.invoice_id]
    );
    return {
      required: true,
      paid: false,
      invoice: publicInvoice({ ...invoice, ...mockAttempt, ...mockMobileBankingAttempt }),
    };
  } catch (error: any) {
    return {
      required: true,
      paid: false,
      error: { status: error.status || 503, code: error.code || 'SERVICE_CHARGE_ERROR', message: error.message || 'Could not prepare service charge invoice' },
    };
  }
}

export function requireServiceCharge(
  resolveContext: ServiceChargeContextResolver,
  options: { allowPaymentSubmitted?: boolean } = {}
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await serviceChargeGateResult(await resolveContext(req));

      // If we are in skip mode, we proceed immediately
      if (process.env.SKIP_SERVICE_CHARGES === 'true') {
        next();
        return;
      }

      if (
        !result.required ||
        result.paid ||
        (options.allowPaymentSubmitted && result.invoice?.status === 'PAYMENT_SUBMITTED')
      ) {
        next();
        return;
      }
      const error = result.error || {
        status: 402,
        code: 'SERVICE_CHARGE_REQUIRED',
        message: `Service charge payment is required for ${result.invoice?.serviceCode}. Submit payment and retry this action after staff verifies it.`,
      };
      if (result.invoice) {
        error.message = `Service charge payment is required for ${result.invoice.serviceCode}. Submit payment and retry this action after staff verifies it.`;
      }
      res.status(error.status).json({
        success: false,
        error: { code: error.code, message: error.message },
        data: {
          invoice: result.invoice || null,
          mockCbeBirrEnabled: isCbeBirrMockEnabled(),
          mockMobileBankingEnabled: isMobileBankingMockEnabled(),
        },
        timestamp: new Date().toISOString(),
      });
    } catch (error: any) {
      logger.error('[SERVICE_CHARGES] Charge gate failed:', error);
      res.status(503).json({
        success: false,
        error: { code: 'SERVICE_CHARGE_CHECK_FAILED', message: 'Could not verify the required service charge' },
        timestamp: new Date().toISOString(),
      });
    }
  };
}

export async function checkApplicationRegistrationCharge(input: {
  invoiceId?: string;
  email: string;
}): Promise<{ required: boolean; paid: boolean; paymentInProgress?: boolean; invoice?: any; error?: { status: number; code: string; message: string } }> {
  // If we are in skip mode, we bypass the application charge check
  if (process.env.SKIP_SERVICE_CHARGES === 'true') {
    return { required: true, paid: true };
  }

  const context = normalizeInvoiceInput({
    serviceCode: 'EXPORTER_APPLICATION',
    referenceId: input.email,
    payerEmail: input.email,
  });
  const invoiceParams: any[] = [context.serviceCode, context.referenceId, context.payerEmail];
  const invoiceIdClause = input.invoiceId ? ' AND i.invoice_id = $4' : '';
  if (input.invoiceId) invoiceParams.push(input.invoiceId);
  const invoice = await db.get(
    `SELECT i.*, c.title, c.payee_name, c.bank_name, c.bank_account, c.bank_branch, c.payment_instructions,
            a.attempt_id AS mock_attempt_id, a.status AS mock_attempt_status,
            a.phone_number_masked AS mock_phone_number_masked, a.pin_attempts AS mock_attempt_pin_attempts,
            a.expires_at AS mock_attempt_expires_at,
            (a.status IN ('PUSH_SENT', 'PIN_REQUIRED')
              AND a.expires_at > CURRENT_TIMESTAMP) AS mock_payment_in_progress,
            mobile.attempt_id AS mock_mobile_banking_attempt_id,
            CASE WHEN mobile.status = 'PUSH_SENT' AND mobile.expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED' ELSE mobile.status END
              AS mock_mobile_banking_attempt_status,
            mobile.phone_number_masked AS mock_mobile_banking_phone_number_masked,
            mobile.expires_at AS mock_mobile_banking_attempt_expires_at,
            (mobile.status = 'PUSH_SENT' AND mobile.expires_at > CURRENT_TIMESTAMP)
              AS mock_mobile_banking_in_progress
     FROM service_charge_invoices i JOIN service_charge_catalog c USING (service_code)
     LEFT JOIN LATERAL (
       SELECT attempt_id, status, phone_number_masked, pin_attempts, expires_at
       FROM service_charge_cbe_birr_attempts WHERE invoice_id = i.invoice_id
       ORDER BY created_at DESC LIMIT 1
     ) a ON TRUE
     LEFT JOIN LATERAL (
       SELECT attempt_id, status, phone_number_masked, expires_at
       FROM service_charge_mobile_banking_attempts WHERE invoice_id = i.invoice_id
       ORDER BY created_at DESC LIMIT 1
     ) mobile ON TRUE
     WHERE i.service_code = $1 AND i.reference_id = $2
       AND LOWER(i.payer_email) = $3${invoiceIdClause}
     ORDER BY i.created_at DESC LIMIT 1`,
    invoiceParams
  );

  // Keep an already-issued invoice payable even if the catalog fee is later
  // disabled. New applicants are only charged while the catalog is enabled.
  if (invoice) {
    const paid = invoice.status === 'PAID';
    const paymentInProgress = invoice.mock_payment_in_progress === true ||
      invoice.mock_mobile_banking_in_progress === true;
    return {
      required: true,
      paid,
      paymentInProgress,
      invoice: publicInvoice(invoice),
      error: paid ? undefined : {
        status: 402,
        code: 'SERVICE_CHARGE_REQUIRED',
        message: 'The exporter registration fee must be verified as paid before submitting the application',
      },
    };
  }

  const result = await serviceChargeGateResult(context);
  if (result.paid) return { required: result.required, paid: true };
  return {
    required: true,
    paid: false,
    invoice: result.invoice,
    error: result.error || { status: 402, code: 'SERVICE_CHARGE_REQUIRED', message: 'The exporter registration fee must be verified as paid before submitting the application' },
  };
}
