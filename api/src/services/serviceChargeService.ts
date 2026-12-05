import { createHash, randomUUID } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { DatabaseService } from './databaseService';
import { logger } from '../utils/logger';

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
    const error: any = new Error(`The ${input.serviceCode} fee is not configured yet`);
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
  return {
    invoiceId: invoice.invoice_id || invoice.invoiceId,
    serviceCode: invoice.service_code || invoice.serviceCode,
    title: catalog.title,
    referenceId: invoice.reference_id || invoice.referenceId,
    amount: Number(invoice.amount),
    currency: invoice.currency,
    status: invoice.status,
    paymentMethod: invoice.payment_method || null,
    paymentReference: invoice.payment_reference || null,
    paymentDate: invoice.payment_date ? String(invoice.payment_date).slice(0, 10) : null,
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
    return { required: true, paid: false, invoice: publicInvoice(invoice) };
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
        message: `Service charge payment is required. Pay ${result.invoice?.currency} ${result.invoice?.amount} for ${result.invoice?.serviceCode} in the Service Charges section, then retry.`,
      };
      if (result.invoice) {
        error.message = `Service charge payment is required. Pay ${result.invoice.currency} ${result.invoice.amount} for ${result.invoice.serviceCode} in the Service Charges section, then retry.`;
      }
      res.status(error.status).json({
        success: false,
        error: { code: error.code, message: error.message },
        data: { invoice: result.invoice || null },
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
}): Promise<{ required: boolean; paid: boolean; invoice?: any; error?: { status: number; code: string; message: string } }> {
  const context = normalizeInvoiceInput({
    serviceCode: 'EXPORTER_APPLICATION',
    referenceId: input.email,
    payerEmail: input.email,
  });
  const invoiceParams: any[] = [context.serviceCode, context.referenceId, context.payerEmail];
  const invoiceIdClause = input.invoiceId ? ' AND i.invoice_id = $4' : '';
  if (input.invoiceId) invoiceParams.push(input.invoiceId);
  const invoice = await db.get(
    `SELECT i.*, c.title, c.payee_name, c.bank_name, c.bank_account, c.bank_branch, c.payment_instructions
     FROM service_charge_invoices i JOIN service_charge_catalog c USING (service_code)
     WHERE i.service_code = $1 AND i.reference_id = $2
       AND LOWER(i.payer_email) = $3${invoiceIdClause}
     ORDER BY i.created_at DESC LIMIT 1`,
    invoiceParams
  );

  // Keep an already-issued invoice payable even if the catalog fee is later
  // disabled. New applicants are only charged while the catalog is enabled.
  if (invoice) {
    const paid = invoice.status === 'PAID';
    return {
      required: true,
      paid,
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
