/** @jest-environment jsdom */

import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import api from '@/utils/api';
import ServiceChargePaymentPrompt from './ServiceChargePaymentPrompt';
import { SERVICE_CHARGE_REQUIRED_EVENT } from '@/utils/serviceChargePrompt';

const mockPost = jest.spyOn(api, 'post');

async function openPaymentPrompt(overrides: Record<string, unknown> = {}) {
  render(<ServiceChargePaymentPrompt />);
  await act(async () => {
    window.dispatchEvent(new CustomEvent(SERVICE_CHARGE_REQUIRED_EVENT, {
      detail: {
        mockCbeBirrEnabled: true,
        mockMobileBankingEnabled: true,
        invoice: {
          invoiceId: 'SC-TEST-SELECTOR',
          serviceCode: 'TEST_SERVICE',
          title: 'Test service fee',
          amount: 100,
          currency: 'ETB',
          status: 'PENDING_PAYMENT',
          payerEmail: 'test@example.invalid',
          bankName: 'Test Bank',
          bankAccount: '00000000',
          paymentInstructions: 'Use the invoice ID as reference.',
          ...overrides,
        },
      },
    }));
  });
}

describe('ServiceChargePaymentPrompt payment method selection', () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  it('shows only bank-transfer fields after switching from USSD', async () => {
    mockPost.mockResolvedValue({
      status: 201,
      statusText: 'Created',
      headers: {},
      config: { headers: {} },
      data: { data: { attemptId: 'CBE-MOCK-TEST', phoneNumber: '09***1234' } },
    } as never);
    await openPaymentPrompt();

    fireEvent.click(screen.getByRole('radio', { name: 'CBE Birr USSD (simulation only)' }));
    fireEvent.change(screen.getByLabelText('Ethiopian mobile number'), { target: { value: '0912345678' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send mock USSD push' }));

    await screen.findByText(/USSD payment request sent to 09\*\*\*1234/);
    expect(screen.queryByLabelText('Bank transfer reference')).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: 'Bank transfer' }));

    expect(screen.getByLabelText('Bank transfer reference')).not.toBeNull();
    expect(screen.getByLabelText('Date of transfer')).not.toBeNull();
    expect(screen.queryByLabelText('Ethiopian mobile number')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept request' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Submit transfer details' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the CBE Birr logo for USSD and the CBE logo for mobile banking', async () => {
    await openPaymentPrompt();

    const cbeBirrOption = screen.getByRole('radio', { name: 'CBE Birr USSD (simulation only)' });
    const mobileBankingOption = screen.getByRole('radio', { name: 'Mobile banking (mock)' });
    expect(cbeBirrOption.closest('label')?.querySelector('img')?.getAttribute('src')).toBe('/logo/cbe-birr.svg');
    expect(mobileBankingOption.closest('label')?.querySelector('img')?.getAttribute('src')).toBe('/logo/cbe.png');
  });

  it('submits bank details without depending on an active USSD attempt', async () => {
    mockPost.mockResolvedValue({
      status: 200,
      statusText: 'OK',
      headers: {},
      config: { headers: {} },
      data: { success: true },
    } as never);
    await openPaymentPrompt({
      mockPaymentAttemptId: 'CBE-MOCK-ACTIVE',
      mockPaymentStatus: 'PUSH_SENT',
      mockPaymentPhone: '09***1234',
    });

    fireEvent.click(screen.getByRole('radio', { name: 'CBE Birr USSD (simulation only)' }));
    expect(screen.getByRole('button', { name: 'Accept request' })).not.toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Bank transfer' }));
    fireEvent.change(screen.getByLabelText('Bank transfer reference'), { target: { value: 'BANK-REF-1234' } });
    fireEvent.change(screen.getByLabelText('Date of transfer'), { target: { value: '2026-12-08' } });

    expect(screen.queryByRole('button', { name: 'Accept request' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Submit transfer details' }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    expect(mockPost).toHaveBeenCalledWith(
      '/service-charges/invoices/SC-TEST-SELECTOR/payment-reference',
      expect.any(FormData),
      expect.objectContaining({ headers: { 'Content-Type': 'multipart/form-data' } }),
    );
    expect(await screen.findByText(/Transfer details submitted for staff verification/)).not.toBeNull();
  });

  it('shows and clears the pending clock around an unsuccessful USSD request', async () => {
    let rejectRequest!: (error: Error) => void;
    mockPost.mockReturnValue(new Promise((_, reject) => {
      rejectRequest = reject;
    }) as never);
    await openPaymentPrompt();

    fireEvent.click(screen.getByRole('radio', { name: 'CBE Birr USSD (simulation only)' }));
    fireEvent.change(screen.getByLabelText('Ethiopian mobile number'), { target: { value: '0912345678' } });
    const sendButton = screen.getByRole('button', { name: 'Send mock USSD push' });
    fireEvent.click(sendButton);

    await waitFor(() => expect(sendButton.getAttribute('aria-busy')).toBe('true'));
    expect(sendButton.querySelector('svg')).not.toBeNull();

    await act(async () => rejectRequest(new Error('connection failed')));
    expect(await screen.findByText('connection failed')).not.toBeNull();
    await waitFor(() => expect(sendButton.getAttribute('aria-busy')).toBeNull());
  });

  it('submits a confirmed mock mobile banking prompt for staff verification', async () => {
    mockPost
      .mockResolvedValueOnce({
        status: 201,
        statusText: 'Created',
        headers: {},
        config: { headers: {} },
        data: { data: { attemptId: 'MOBILE-MOCK-TEST', phoneNumber: '+25191****78' } },
      } as never)
      .mockResolvedValueOnce({
        status: 200,
        statusText: 'OK',
        headers: {},
        config: { headers: {} },
        data: { data: { paymentReference: 'MOCK-MOBILE-123', paymentDate: '2026-12-11' } },
      } as never);
    await openPaymentPrompt();

    fireEvent.click(screen.getByText('Mobile banking (mock)'));
    fireEvent.change(screen.getByLabelText('Ethiopian mobile number'), { target: { value: '0912345678' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send mock mobile banking prompt' }));

    expect(await screen.findByText(/Mock payment prompt sent to \+25191\*\*\*\*78/)).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm mock payment' }));

    expect(await screen.findByText(/Mock mobile banking payment MOCK-MOBILE-123 submitted for staff verification/)).not.toBeNull();
    expect(mockPost).toHaveBeenNthCalledWith(
      1,
      '/service-charges/invoices/SC-TEST-SELECTOR/mobile-banking/mock-push',
      { phoneNumber: '0912345678', payerEmail: 'test@example.invalid' },
    );
    expect(mockPost).toHaveBeenNthCalledWith(
      2,
      '/service-charges/invoices/SC-TEST-SELECTOR/mobile-banking/mock-confirm',
      {
        attemptId: 'MOBILE-MOCK-TEST',
        outcome: 'ACCEPTED',
        payerEmail: 'test@example.invalid',
      },
    );
  });

  it('restores an active mobile banking prompt when the payment dialog is reopened', async () => {
    await openPaymentPrompt({
      mockMobileBankingAttemptId: 'MOBILE-MOCK-ACTIVE',
      mockMobileBankingStatus: 'PUSH_SENT',
      mockMobileBankingPhone: '+25191****78',
      mockMobileBankingInProgress: true,
    });

    fireEvent.click(screen.getByRole('radio', { name: 'Mobile banking (mock)' }));

    expect(screen.getByText(/Mock payment prompt sent to \+25191\*\*\*\*78/)).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Confirm mock payment' })).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Send mock mobile banking prompt' })).toBeNull();
  });
});
