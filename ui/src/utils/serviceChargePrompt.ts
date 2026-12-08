export interface ServiceChargePromptInvoice {
  invoiceId: string;
  serviceCode: string;
  title?: string;
  amount: number;
  currency: string;
  status: string;
  payerEmail?: string | null;
  paymentMethod?: 'BANK_TRANSFER' | 'CBE_BIRR_USSD' | null;
  paymentReference?: string | null;
  paymentDate?: string | null;
  payeeName?: string | null;
  bankName?: string | null;
  bankAccount?: string | null;
  bankBranch?: string | null;
  paymentInstructions?: string | null;
  mockPaymentAttemptId?: string | null;
  mockPaymentStatus?: string | null;
  mockPaymentPhone?: string | null;
  mockPaymentPinAttempts?: number;
}

export interface ServiceChargePromptDetails {
  invoice: ServiceChargePromptInvoice;
  mockCbeBirrEnabled: boolean;
}

export const SERVICE_CHARGE_REQUIRED_EVENT = 'cecbs:service-charge-required';

export function notifyServiceChargeRequired(details: ServiceChargePromptDetails): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ServiceChargePromptDetails>(SERVICE_CHARGE_REQUIRED_EVENT, { detail: details }));
}
