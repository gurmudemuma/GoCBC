import React, { useEffect, useState } from 'react';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Radio, RadioGroup, Stack, TextField, Typography,
} from '@mui/material';
import api from '@/utils/api';
import {
  SERVICE_CHARGE_REQUIRED_EVENT,
  ServiceChargePromptDetails,
  ServiceChargePromptInvoice,
} from '@/utils/serviceChargePrompt';

type MockAttempt = {
  attemptId: string;
  phoneNumber: string;
  status: 'PUSH_SENT' | 'PIN_REQUIRED';
  pinAttempts: number;
};
type PaymentMethod = 'BANK_TRANSFER' | 'CBE_BIRR_USSD';

export default function ServiceChargePaymentPrompt() {
  const [details, setDetails] = useState<ServiceChargePromptDetails | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('BANK_TRANSFER');
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentDate, setPaymentDate] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [attempt, setAttempt] = useState<MockAttempt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    const handleRequired = (event: Event) => {
      const customEvent = event as CustomEvent<ServiceChargePromptDetails>;
      setDetails(customEvent.detail);
      setPhoneNumber('');
      setPaymentReference(customEvent.detail.invoice.paymentReference || '');
      setPaymentDate(customEvent.detail.invoice.paymentDate || '');
      const { invoice } = customEvent.detail;
      setPaymentMethod(invoice.paymentMethod || (invoice.mockPaymentAttemptId ? 'CBE_BIRR_USSD' : 'BANK_TRANSFER'));
      setAttempt(
        invoice.mockPaymentAttemptId &&
        ['PUSH_SENT', 'PIN_REQUIRED'].includes(invoice.mockPaymentStatus || '')
          ? {
              attemptId: invoice.mockPaymentAttemptId,
              phoneNumber: invoice.mockPaymentPhone || '',
              status: invoice.mockPaymentStatus as 'PUSH_SENT' | 'PIN_REQUIRED',
              pinAttempts: invoice.mockPaymentPinAttempts || 0,
            }
          : null
      );
      setError('');
      setMessage('');
    };
    window.addEventListener(SERVICE_CHARGE_REQUIRED_EVENT, handleRequired);
    return () => window.removeEventListener(SERVICE_CHARGE_REQUIRED_EVENT, handleRequired);
  }, []);

  const close = () => {
    if (busy) return;
    setDetails(null);
    setError('');
    setMessage('');
    setAttempt(null);
    setPaymentReference('');
    setPaymentDate('');
  };

  const submitBankTransfer = async () => {
    if (!details) return;
    if (paymentReference.trim().length < 4 || !paymentDate) {
      setError('Enter the bank transfer reference and transfer date.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const formData = new FormData();
      formData.append('paymentMethod', 'BANK_TRANSFER');
      formData.append('paymentReference', paymentReference.trim());
      formData.append('paymentDate', paymentDate);
      if (details.invoice.payerEmail) formData.append('payerEmail', details.invoice.payerEmail);
      await api.post(
        `/service-charges/invoices/${encodeURIComponent(details.invoice.invoiceId)}/payment-reference`,
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' } },
      );
      setDetails({
        ...details,
        invoice: { ...details.invoice, status: 'PAYMENT_SUBMITTED', paymentMethod: 'BANK_TRANSFER', paymentReference: paymentReference.trim(), paymentDate },
      });
      setPaymentMethod('BANK_TRANSFER');
      setAttempt(null);
      setMessage('Transfer details submitted for staff verification. The fee remains unpaid until ECTA verifies it.');
    } catch (requestError: any) {
      setError(requestError.response?.data?.error?.message || requestError.message || 'Could not submit the bank transfer details.');
    } finally {
      setBusy(false);
    }
  };

  const startPush = async () => {
    if (!details) return;
    setBusy(true);
    setError('');
    try {
      const response = await api.post(
        `/service-charges/invoices/${encodeURIComponent(details.invoice.invoiceId)}/cbe-birr/mock-push`,
        { phoneNumber, payerEmail: details.invoice.payerEmail || undefined },
      );
      setAttempt({
        attemptId: response.data.data.attemptId,
        phoneNumber: response.data.data.phoneNumber,
        status: 'PUSH_SENT',
        pinAttempts: 0,
      });
      setMessage(`USSD payment request sent to ${response.data.data.phoneNumber}. No real CBE Birr transaction was made.`);
    } catch (requestError: any) {
      setError(requestError.response?.data?.error?.message || requestError.message || 'Could not start the simulated CBE Birr prompt.');
    } finally {
      setBusy(false);
    }
  };

  const completePush = async (outcome: 'ACCEPTED' | 'DECLINED' | 'PIN_SUCCESS' | 'PIN_FAILED') => {
    if (!details || !attempt) return;
    setBusy(true);
    setError('');
    try {
      const response = await api.post(
        `/service-charges/invoices/${encodeURIComponent(details.invoice.invoiceId)}/cbe-birr/mock-confirm`,
        {
          attemptId: attempt.attemptId,
          outcome,
          payerEmail: details.invoice.payerEmail || undefined,
        },
      );
      if (outcome === 'ACCEPTED') {
        setAttempt({ ...attempt, status: 'PIN_REQUIRED' });
        setMessage('Request accepted. The customer would now enter their CBE Birr PIN on their phone; the mock never asks for or stores a real PIN.');
      } else if (outcome === 'PIN_FAILED') {
        const { attemptStatus, pinAttempts, remainingPinAttempts } = response.data.data;
        if (attemptStatus === 'DECLINED') {
          setAttempt(null);
          setMessage('The simulated PIN was incorrect three times. The USSD request was cancelled; the fee remains unpaid.');
        } else {
          setAttempt({ ...attempt, pinAttempts });
          setMessage(`Simulated incorrect PIN. ${remainingPinAttempts} attempt${remainingPinAttempts === 1 ? '' : 's'} remaining.`);
        }
      } else if (outcome === 'PIN_SUCCESS') {
        const paymentReference = response.data.data.paymentReference;
        const nextInvoice: ServiceChargePromptInvoice = {
          ...details.invoice,
          status: 'PAYMENT_SUBMITTED',
        };
        setDetails({ ...details, invoice: nextInvoice });
        setPaymentMethod('CBE_BIRR_USSD');
        setAttempt(null);
        setMessage(`Mock payment ${paymentReference} submitted for staff verification. The fee is not paid until staff approves it.`);
      } else {
        setAttempt(null);
        setMessage('The USSD payment request was declined. The fee is still unpaid.');
      }
    } catch (requestError: any) {
      setError(requestError.response?.data?.error?.message || requestError.message || 'Could not complete the simulated CBE Birr prompt.');
    } finally {
      setBusy(false);
    }
  };

  if (!details) return null;
  const { invoice, mockCbeBirrEnabled } = details;
  const canPay = ['PENDING_PAYMENT', 'REJECTED'].includes(invoice.status);
  const canStart = canPay && paymentMethod === 'CBE_BIRR_USSD' && mockCbeBirrEnabled;

  return (
    <Dialog open onClose={close} fullWidth maxWidth="sm">
      <DialogTitle>Service charge required</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography>
            {invoice.title || invoice.serviceCode} · Invoice {invoice.invoiceId}
          </Typography>
          <Typography variant="h6">
            {new Intl.NumberFormat('en-ET', { style: 'currency', currency: invoice.currency }).format(invoice.amount)}
          </Typography>
          {error && <Alert severity="error">{error}</Alert>}
          {message && <Alert severity={invoice.status === 'PAYMENT_SUBMITTED' ? 'info' : 'success'}>{message}</Alert>}
          {invoice.status === 'PAYMENT_SUBMITTED' && (
            <Alert severity="warning">
              This payment is awaiting staff verification. Retry the original portal action after the invoice is marked paid.
            </Alert>
          )}
          {canPay && (
            <Box>
              <Typography variant="subtitle2">Choose a payment method</Typography>
              <RadioGroup
                value={paymentMethod}
                onChange={(event) => setPaymentMethod(event.target.value as PaymentMethod)}
              >
                <FormControlLabel value="BANK_TRANSFER" control={<Radio />} label="Bank transfer" />
                {mockCbeBirrEnabled && <FormControlLabel value="CBE_BIRR_USSD" control={<Radio />} label="CBE Birr USSD (simulation only)" />}
              </RadioGroup>
            </Box>
          )}
          {canPay && paymentMethod === 'BANK_TRANSFER' && (
            <Stack spacing={1}>
              <Alert severity="info">
                <Typography variant="subtitle2">Bank transfer details</Typography>
                <Typography variant="body2">
                  {invoice.payeeName ? `${invoice.payeeName} · ` : ''}{invoice.bankName || 'Receiving bank'}
                </Typography>
                {invoice.bankAccount && <Typography variant="body2">Account: {invoice.bankAccount}{invoice.bankBranch ? ` · ${invoice.bankBranch}` : ''}</Typography>}
                {invoice.paymentInstructions && <Typography variant="body2">{invoice.paymentInstructions}</Typography>}
              </Alert>
              <TextField
                label="Bank transfer reference"
                value={paymentReference}
                onChange={(event) => setPaymentReference(event.target.value)}
                disabled={busy}
                fullWidth
              />
              <TextField
                type="date"
                label="Date of transfer"
                InputLabelProps={{ shrink: true }}
                value={paymentDate}
                onChange={(event) => setPaymentDate(event.target.value)}
                disabled={busy}
                fullWidth
              />
            </Stack>
          )}
          {canStart && !attempt && (
            <>
              {mockCbeBirrEnabled && (
                <Stack spacing={1}>
                  <Typography variant="subtitle2">CBE Birr USSD · simulation only</Typography>
                  <Typography variant="body2" color="text.secondary">
                    This simulation does not connect to CBE Birr. Accepting the prompt advances to mock PIN verification; no PIN is collected or stored.
                  </Typography>
                  <TextField
                    label="Ethiopian mobile number"
                    placeholder="09XXXXXXXX"
                    value={phoneNumber}
                    onChange={(event) => setPhoneNumber(event.target.value)}
                    disabled={busy}
                    fullWidth
                  />
                </Stack>
              )}
            </>
          )}
          {paymentMethod === 'CBE_BIRR_USSD' && attempt && (
            <Alert severity="info">
              CBE Birr USSD prompt sent to {attempt.phoneNumber}. Choose a simulated response below.
            </Alert>
          )}
          {paymentMethod === 'CBE_BIRR_USSD' && attempt?.status === 'PIN_REQUIRED' && (
            <Alert severity="warning">
              Simulated USSD menu: confirm the invoice amount, then enter your PIN on your phone. For safety, this mock does not ask you to enter your real PIN here.
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={busy}>Close</Button>
        {canPay && paymentMethod === 'BANK_TRANSFER' && (
          <Button variant="contained" onClick={() => void submitBankTransfer()} disabled={busy || paymentReference.trim().length < 4 || !paymentDate}>
            {busy ? 'Submitting…' : 'Submit transfer details'}
          </Button>
        )}
        {canStart && !attempt && (
          <Button variant="contained" onClick={() => void startPush()} disabled={busy || !phoneNumber.trim()}>
            {busy ? 'Sending…' : 'Send mock USSD push'}
          </Button>
        )}
        {paymentMethod === 'CBE_BIRR_USSD' && attempt?.status === 'PUSH_SENT' && (
          <>
            <Button onClick={() => void completePush('DECLINED')} disabled={busy}>Decline request</Button>
            <Button variant="contained" onClick={() => void completePush('ACCEPTED')} disabled={busy}>
              {busy ? 'Processing…' : 'Accept request'}
            </Button>
          </>
        )}
        {paymentMethod === 'CBE_BIRR_USSD' && attempt?.status === 'PIN_REQUIRED' && (
          <>
            <Button onClick={() => void completePush('DECLINED')} disabled={busy}>Cancel payment</Button>
            <Button onClick={() => void completePush('PIN_FAILED')} disabled={busy}>Simulate incorrect PIN</Button>
            <Button variant="contained" onClick={() => void completePush('PIN_SUCCESS')} disabled={busy}>
              {busy ? 'Verifying…' : 'Simulate PIN verification'}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
