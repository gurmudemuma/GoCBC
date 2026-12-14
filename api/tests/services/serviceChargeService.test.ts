import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("../../src/services/databaseService", () => {
  const database = { get: jest.fn() };
  return {
    DatabaseService: { getInstance: () => database },
    mockDatabase: database,
  };
});

import {
  checkApplicationRegistrationCharge,
  publicInvoice,
  requireServiceCharge,
  serviceChargeGateResult,
} from "../../src/services/serviceChargeService";

const mockGet = (jest.requireMock("../../src/services/databaseService") as any)
  .mockDatabase.get as jest.MockedFunction<(...args: any[]) => Promise<any>>;

const input = {
  serviceCode: "ECX_GRADING",
  referenceId: "LOT-1",
  payerId: "EXP-1",
};

const enabledCatalog = {
  service_code: "ECX_GRADING",
  title: "Coffee lot grading",
  amount: "250",
  currency: "ETB",
  enabled: true,
  bank_name: "Commercial Bank",
  bank_account: "1234567890",
};

describe("service charge enforcement", () => {
  beforeEach(() => {
    mockGet.mockReset();
  });

  it("blocks when a service charge is missing from the catalog", async () => {
    mockGet.mockResolvedValueOnce(null).mockResolvedValueOnce(null);

    await expect(serviceChargeGateResult(input)).resolves.toMatchObject({
      required: true,
      paid: false,
      error: { status: 503, code: "SERVICE_CHARGE_NOT_CONFIGURED" },
    });
  });

  it("blocks when the configured service charge is disabled", async () => {
    mockGet
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...enabledCatalog, enabled: false });

    await expect(serviceChargeGateResult(input)).resolves.toMatchObject({
      required: true,
      paid: false,
      error: { status: 503, code: "SERVICE_CHARGE_NOT_CONFIGURED" },
    });
  });

  it("stops the protected action when fee configuration is disabled", async () => {
    mockGet
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...enabledCatalog, enabled: false });
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    await requireServiceCharge(() => input)({} as any, response as any, next);

    expect(next).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: expect.objectContaining({
          code: "SERVICE_CHARGE_NOT_CONFIGURED",
        }),
      }),
    );
  });

  it("allows an already-paid invoice if the catalog fee is later disabled", async () => {
    mockGet.mockResolvedValueOnce({ invoice_id: "SC-PAID" });

    await expect(serviceChargeGateResult(input)).resolves.toMatchObject({
      required: true,
      paid: true,
    });
  });

  it("serializes mobile banking mock attempt state without exposing an unmasked phone", () => {
    const invoice = publicInvoice({
      invoice_id: "SC-MOBILE-MOCK",
      service_code: "ECX_GRADING",
      amount: "250",
      currency: "ETB",
      status: "PENDING_PAYMENT",
      mock_mobile_banking_attempt_id: "MOBILE-MOCK-123",
      mock_mobile_banking_attempt_status: "PUSH_SENT",
      mock_mobile_banking_phone_number_masked: "+25191****78",
      phone_number: "0912345678",
      mock_mobile_banking_attempt_expires_at: new Date(Date.now() + 60_000),
      mock_mobile_banking_in_progress: true,
    });

    expect(invoice).toMatchObject({
      mockMobileBankingAttemptId: "MOBILE-MOCK-123",
      mockMobileBankingStatus: "PUSH_SENT",
      mockMobileBankingPhone: "+25191****78",
      mockMobileBankingInProgress: true,
    });
    expect(JSON.stringify(invoice)).not.toContain("0912345678");
  });

  it("creates an invoice and blocks until it is paid when the fee is enabled", async () => {
    mockGet
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(enabledCatalog)
      .mockResolvedValueOnce(enabledCatalog)
      .mockResolvedValueOnce({
        invoice_id: "SC-PENDING",
        service_code: "ECX_GRADING",
        reference_id: "LOT-1",
        amount: "250",
        currency: "ETB",
        status: "PENDING_PAYMENT",
      });

    await expect(serviceChargeGateResult(input)).resolves.toMatchObject({
      required: true,
      paid: false,
      invoice: {
        invoiceId: "SC-PENDING",
        serviceCode: "ECX_GRADING",
        status: "PENDING_PAYMENT",
      },
    });
  });

  it("allows contract submission after payment details are submitted", async () => {
    mockGet
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(enabledCatalog)
      .mockResolvedValueOnce(enabledCatalog)
      .mockResolvedValueOnce({
        invoice_id: "SC-SUBMITTED",
        service_code: "ECX_GRADING",
        reference_id: "LOT-1",
        amount: "250",
        currency: "ETB",
        status: "PAYMENT_SUBMITTED",
      });
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    await requireServiceCharge(() => input, { allowPaymentSubmitted: true })(
      {} as any,
      response as any,
      next,
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(response.status).not.toHaveBeenCalled();
  });

  it("keeps payment-submission invoices blocked by default", async () => {
    mockGet
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(enabledCatalog)
      .mockResolvedValueOnce(enabledCatalog)
      .mockResolvedValueOnce({
        invoice_id: "SC-SUBMITTED",
        service_code: "ECX_GRADING",
        reference_id: "LOT-1",
        amount: "250",
        currency: "ETB",
        status: "PAYMENT_SUBMITTED",
      });
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    await requireServiceCharge(() => input)({} as any, response as any, next);

    expect(next).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(402);
  });

  it("continues blocking invoices that have no submitted payment details", async () => {
    mockGet
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(enabledCatalog)
      .mockResolvedValueOnce(enabledCatalog)
      .mockResolvedValueOnce({
        invoice_id: "SC-PENDING",
        service_code: "ECX_GRADING",
        reference_id: "LOT-1",
        amount: "250",
        currency: "ETB",
        status: "PENDING_PAYMENT",
      });
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    await requireServiceCharge(() => input, { allowPaymentSubmitted: true })(
      {} as any,
      response as any,
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(402);
  });

  it("blocks new exporter applications when the registration fee is disabled", async () => {
    mockGet
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        ...enabledCatalog,
        service_code: "EXPORTER_APPLICATION",
        enabled: false,
      });

    await expect(
      checkApplicationRegistrationCharge({ email: "new@example.com" }),
    ).resolves.toMatchObject({
      required: true,
      paid: false,
      error: { status: 503, code: "SERVICE_CHARGE_NOT_CONFIGURED" },
    });
  });

  it("allows application submission while the registration USSD prompt is active", async () => {
    mockGet.mockResolvedValueOnce({
      invoice_id: "SC-USSD-ACTIVE",
      service_code: "EXPORTER_APPLICATION",
      reference_id: "applicant@example.com",
      payer_email: "applicant@example.com",
      title: "Exporter registration application",
      amount: "1",
      currency: "ETB",
      status: "PENDING_PAYMENT",
      mock_attempt_id: "CBE-MOCK-1",
      mock_attempt_status: "PUSH_SENT",
      mock_payment_in_progress: true,
    });

    await expect(
      checkApplicationRegistrationCharge({ email: "applicant@example.com" }),
    ).resolves.toMatchObject({
      required: true,
      paid: false,
      paymentInProgress: true,
      invoice: {
        status: "PENDING_PAYMENT",
        mockPaymentStatus: "PUSH_SENT",
        mockPaymentInProgress: true,
      },
    });
  });

  it("does not allow application submission for an expired USSD prompt", async () => {
    mockGet.mockResolvedValueOnce({
      invoice_id: "SC-USSD-EXPIRED",
      service_code: "EXPORTER_APPLICATION",
      reference_id: "applicant@example.com",
      payer_email: "applicant@example.com",
      title: "Exporter registration application",
      amount: "1",
      currency: "ETB",
      status: "PENDING_PAYMENT",
      mock_attempt_id: "CBE-MOCK-2",
      mock_attempt_status: "PUSH_SENT",
      mock_payment_in_progress: false,
    });

    await expect(
      checkApplicationRegistrationCharge({ email: "applicant@example.com" }),
    ).resolves.toMatchObject({
      required: true,
      paid: false,
      paymentInProgress: false,
      invoice: { mockPaymentInProgress: false },
    });
  });
});
