import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Card, CardContent, Checkbox, Chip, CircularProgress, Dialog,
  DialogActions, DialogContent, DialogTitle, Divider, Grid, MenuItem, Stack,
  FormControlLabel, TextField, Typography,
} from '@mui/material';
import { PendingClockButton as Button } from '@/components/common/PendingClockButton';
import { AccountBalance, CheckCircle, Description, Refresh, Settings } from '@mui/icons-material';
import { PortalCard } from '@/components/shared/portal';
import api from '@/utils/api';
import { getPaymentStatusIcon } from '@/utils/paymentStatusIcon';
import PendingClockIcon from '@/components/common/PendingClockIcon';
import ServiceChargePaymentMethodSelector from '@/components/common/ServiceChargePaymentMethodSelector';

type Portal = 'EXPORTER' | 'ECTA' | 'ECX' | 'BANKS';
type PaymentMethod = 'BANK_TRANSFER' | 'CBE_BIRR_USSD' | 'MOBILE_BANKING_MOCK';
type CatalogItem = {
  serviceCode: string; portal: string; title: string; description?: string;
  amount: number | null; currency: string; enabled: boolean; payeeName?: string | null;
  bankName?: string | null; bankAccount?: string | null; bankBranch?: string | null;
  paymentInstructions?: string | null; canManage?: boolean;
};
type Invoice = {
  invoiceId: string; serviceCode: string; title: string; portal: string;
  referenceId: string; amount: number; currency: string; status: string;
  payerEmail?: string | null;
  paymentReference?: string | null; paymentMethod?: string | null;
  paymentDate?: string | null; receiptAvailable?: boolean; receiptFileName?: string | null;
  bankName?: string | null; bankAccount?: string | null; bankBranch?: string | null;
  payeeName?: string | null; paymentInstructions?: string | null;
  verificationNotes?: string | null;
  mockPaymentAttemptId?: string | null; mockPaymentStatus?: string | null;
  mockPaymentPhone?: string | null; mockPaymentExpiresAt?: string | null;
  mockPaymentPinAttempts?: number; mockPaymentInProgress?: boolean;
  mockMobileBankingAttemptId?: string | null; mockMobileBankingStatus?: string | null;
  mockMobileBankingPhone?: string | null; mockMobileBankingInProgress?: boolean;
};

type StatementMatches = { reference: boolean; amount: boolean; date: boolean };

const money = (amount: number | null | undefined, currency: string) =>
  amount == null ? 'Fee not set' : new Intl.NumberFormat('en-ET', { style: 'currency', currency }).format(amount);

export default function ServiceChargesPanel({ portal, active = true, onInvoiceReviewed }: { portal: Portal; active?: boolean; onInvoiceReviewed?: () => void }) {
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [mockCbeBirrEnabled, setMockCbeBirrEnabled] = useState(false);
  const [error, setError] = useState('');
  const [mockPhoneDrafts, setMockPhoneDrafts] = useState<Record<string, string>>({});
  const [paymentMethodDrafts, setPaymentMethodDrafts] = useState<Record<string, PaymentMethod>>({});
  const [mockBusyInvoiceId, setMockBusyInvoiceId] = useState('');
  const [mockMobileBankingEnabled, setMockMobileBankingEnabled] = useState(false);
  const [mobileBankingPhoneDrafts, setMobileBankingPhoneDrafts] = useState<Record<string, string>>({});
  const [referenceDrafts, setReferenceDrafts] = useState<Record<string, string>>({});
  const [paymentDateDrafts, setPaymentDateDrafts] = useState<Record<string, string>>({});
  const [receiptDrafts, setReceiptDrafts] = useState<Record<string, File | null>>({});
  const [verificationChecks, setVerificationChecks] = useState<Record<string, StatementMatches>>({});
  const [editItem, setEditItem] = useState<CatalogItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState('');
  const [form, setForm] = useState({ amount: '', currency: 'ETB', payeeName: '', bankName: '', bankAccount: '', bankBranch: '', paymentInstructions: '', enabled: false });

  const isStaff = portal !== 'EXPORTER';
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const catalogRequest = api.get(`/service-charges/catalog?portal=${portal === 'EXPORTER' ? '' : portal}`);
      const invoicesRequest = isStaff
        ? api.get('/service-charges/invoices?review=true')
        : api.get('/service-charges/invoices');
      const [catalogResponse, invoiceResponse] = await Promise.all([catalogRequest, invoicesRequest]);
      setCatalog(catalogResponse.data?.data || []);
      setMockCbeBirrEnabled(catalogResponse.data?.mockCbeBirrEnabled === true);
      setMockMobileBankingEnabled(catalogResponse.data?.mockMobileBankingEnabled === true);
      setInvoices(invoiceResponse.data?.data || []);
    } catch (err: any) {
      setError(err.response?.data?.error?.message || err.message || 'Could not load service charges.');
    } finally {
      setLoading(false);
    }
  }, [portal, isStaff]);

  useEffect(() => { if (active) void load(); }, [load, active]);

  const startEdit = (item: CatalogItem) => {
    setEditItem(item);
    setForm({
      amount: item.amount == null ? '' : String(item.amount), currency: item.currency || 'ETB',
      payeeName: item.payeeName || '', bankName: item.bankName || '', bankAccount: item.bankAccount || '',
      bankBranch: item.bankBranch || '', paymentInstructions: item.paymentInstructions || '', enabled: item.enabled,
    });
  };

  const saveFee = async () => {
    if (!editItem) return;
    setSaving(true);
    setError('');
    try {
      await api.put(`/service-charges/catalog/${encodeURIComponent(editItem.serviceCode)}`, {
        ...form, amount: form.amount === '' ? null : Number(form.amount),
      });
      setEditItem(null);
      setSuccess(`${editItem.title} fee settings saved.`);
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error?.message || err.message || 'Could not save fee settings.');
    } finally {
      setSaving(false);
    }
  };

  const submitReference = async (invoice: Invoice) => {
    const paymentReference = String(referenceDrafts[invoice.invoiceId] ?? invoice.paymentReference ?? '').trim();
    const paymentDate = String(paymentDateDrafts[invoice.invoiceId] ?? invoice.paymentDate ?? '').trim();
    if (paymentReference.length < 4) {
      setError('Enter the bank transfer reference (at least 4 characters).');
      return;
    }
    if (!paymentDate) {
      setError('Enter the date the bank transfer was made.');
      return;
    }
    setError('');
    try {
      const formData = new FormData();
      formData.append('paymentMethod', 'BANK_TRANSFER');
      formData.append('paymentReference', paymentReference);
      formData.append('paymentDate', paymentDate);
      if (invoice.payerEmail) formData.append('payerEmail', invoice.payerEmail);
      const receipt = receiptDrafts[invoice.invoiceId];
      if (receipt) formData.append('receipt', receipt);
      await api.post(`/service-charges/invoices/${encodeURIComponent(invoice.invoiceId)}/payment-reference`, formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      setSuccess('Transfer details submitted for staff verification.');
      setReferenceDrafts((current) => ({ ...current, [invoice.invoiceId]: '' }));
      setPaymentDateDrafts((current) => ({ ...current, [invoice.invoiceId]: '' }));
      setReceiptDrafts((current) => ({ ...current, [invoice.invoiceId]: null }));
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error?.message || err.message || 'Could not submit the transfer reference.');
    }
  };

  const startMockCbeBirrPush = async (invoice: Invoice) => {
    const phoneNumber = String(mockPhoneDrafts[invoice.invoiceId] || '').trim();
    if (!phoneNumber) {
      setError('Enter an Ethiopian mobile number to simulate the CBE Birr USSD push.');
      return;
    }
    setError('');
    setMockBusyInvoiceId(invoice.invoiceId);
    try {
      const response = await api.post(
        `/service-charges/invoices/${encodeURIComponent(invoice.invoiceId)}/cbe-birr/mock-push`,
        { phoneNumber, payerEmail: invoice.payerEmail || undefined },
      );
      setSuccess(`CBE Birr USSD payment request sent to ${response.data.data.phoneNumber}.`);
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error?.message || err.message || 'Could not start the simulated CBE Birr prompt.');
    } finally {
      setMockBusyInvoiceId('');
    }
  };

  const completeMockCbeBirrPush = async (invoice: Invoice, outcome: 'ACCEPTED' | 'DECLINED' | 'PIN_SUCCESS' | 'PIN_FAILED') => {
    if (!invoice.mockPaymentAttemptId) return;
    setError('');
    setMockBusyInvoiceId(invoice.invoiceId);
    try {
      const response = await api.post(
        `/service-charges/invoices/${encodeURIComponent(invoice.invoiceId)}/cbe-birr/mock-confirm`,
        {
          attemptId: invoice.mockPaymentAttemptId,
          outcome,
          payerEmail: invoice.payerEmail || undefined,
        },
      );
      const { attemptStatus, remainingPinAttempts, paymentReference } = response.data.data;
      if (outcome === 'ACCEPTED') {
        setSuccess('Prompt accepted. The customer would now enter the CBE Birr PIN on their phone; the mock never requests or stores a real PIN.');
      } else if (outcome === 'PIN_FAILED') {
        setSuccess(attemptStatus === 'DECLINED'
          ? 'The simulated PIN was incorrect three times. The request was cancelled; the invoice is still unpaid.'
          : `Simulated incorrect PIN. ${remainingPinAttempts} attempt${remainingPinAttempts === 1 ? '' : 's'} remaining.`);
      } else if (outcome === 'PIN_SUCCESS') {
        setSuccess(`Mock payment ${paymentReference} submitted for staff verification. It is not paid until staff approves it.`);
      } else {
        setSuccess('The USSD payment request was declined; the invoice is still awaiting payment.');
      }
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error?.message || err.message || 'Could not complete the simulated CBE Birr prompt.');
    } finally {
      setMockBusyInvoiceId('');
    }
  };

  const startMockMobileBankingPrompt = async (invoice: Invoice) => {
    const phoneNumber = String(mobileBankingPhoneDrafts[invoice.invoiceId] || '').trim();
    if (!phoneNumber) {
      setError('Enter an Ethiopian mobile number to simulate the mobile banking prompt.');
      return;
    }
    setError('');
    setMockBusyInvoiceId(invoice.invoiceId);
    try {
      const response = await api.post(
        `/service-charges/invoices/${encodeURIComponent(invoice.invoiceId)}/mobile-banking/mock-push`,
        { phoneNumber, payerEmail: invoice.payerEmail || undefined },
      );
      setSuccess(`Mock mobile banking prompt sent to ${response.data.data.phoneNumber}.`);
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error?.message || err.message || 'Could not start the simulated mobile banking prompt.');
    } finally {
      setMockBusyInvoiceId('');
    }
  };

  const completeMockMobileBankingPrompt = async (invoice: Invoice, outcome: 'ACCEPTED' | 'DECLINED') => {
    if (!invoice.mockMobileBankingAttemptId) return;
    setError('');
    setMockBusyInvoiceId(invoice.invoiceId);
    try {
      const response = await api.post(
        `/service-charges/invoices/${encodeURIComponent(invoice.invoiceId)}/mobile-banking/mock-confirm`,
        {
          attemptId: invoice.mockMobileBankingAttemptId,
          outcome,
          payerEmail: invoice.payerEmail || undefined,
        },
      );
      setSuccess(outcome === 'ACCEPTED'
        ? `Mock mobile banking payment ${response.data.data.paymentReference} submitted for staff verification. It is not paid until staff approves it.`
        : 'The simulated mobile banking request was declined; the invoice is still awaiting payment.');
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error?.message || err.message || 'Could not complete the simulated mobile banking prompt.');
    } finally {
      setMockBusyInvoiceId('');
    }
  };

  const invoicePaymentMethod = (invoice: Invoice): PaymentMethod =>
    paymentMethodDrafts[invoice.invoiceId] ||
    (invoice.paymentMethod as PaymentMethod | null) ||
    (invoice.mockMobileBankingInProgress ? 'MOBILE_BANKING_MOCK' :
      invoice.mockPaymentInProgress ? 'CBE_BIRR_USSD' : 'BANK_TRANSFER');

  const verifyInvoice = async (invoice: Invoice, decision: 'PAID' | 'REJECTED') => {
    const matches = verificationChecks[invoice.invoiceId] || { reference: false, amount: false, date: false };
    if (decision === 'PAID' && (!invoice.paymentDate || !matches.reference || !matches.amount || !matches.date)) {
      setError('Confirm the reference, amount and currency, and payment date against the official payment statement first.');
      return;
    }
    const notes = decision === 'PAID' ? '' : window.prompt('Reason for rejecting this payment?') || '';
    if (decision === 'REJECTED' && !notes.trim()) return;
    setError('');
    try {
      await api.post(`/service-charges/invoices/${encodeURIComponent(invoice.invoiceId)}/verify`, {
        decision, notes,
        referenceMatched: decision === 'PAID' && matches.reference,
        amountMatched: decision === 'PAID' && matches.amount,
        dateMatched: decision === 'PAID' && matches.date,
      });
      setSuccess(decision === 'PAID' ? 'Transfer verified. The service can now continue.' : 'Transfer reference rejected. The payer can submit a corrected reference.');
      await load();
      onInvoiceReviewed?.();
    } catch (err: any) {
      setError(err.response?.data?.error?.message || err.message || 'Could not verify this transfer.');
    }
  };

  const openReceipt = async (invoice: Invoice) => {
    const popup = window.open('', '_blank');
    try {
      const response = await api.get(`/service-charges/invoices/${encodeURIComponent(invoice.invoiceId)}/receipt`, { responseType: 'blob' });
      const url = URL.createObjectURL(response.data);
      if (popup) popup.location.href = url;
      else window.open(url, '_blank', 'noopener,noreferrer');
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err: any) {
      popup?.close();
      setError(err.response?.data?.error?.message || 'Could not open the transfer receipt.');
    }
  };

  const setStatementMatch = (invoiceId: string, key: keyof StatementMatches, checked: boolean) => {
    setVerificationChecks((current) => ({
      ...current,
      [invoiceId]: { ...(current[invoiceId] || { reference: false, amount: false, date: false }), [key]: checked },
    }));
  };

  const statusColor = (status: string): 'default' | 'success' | 'warning' | 'error' => {
    if (status === 'PAID') return 'success';
    if (status === 'PAYMENT_SUBMITTED' || status === 'PENDING_PAYMENT') return 'warning';
    if (status === 'REJECTED') return 'error';
    return 'default';
  };

  return (
    <PortalCard
      brand={portal}
      title="Service Charges"
      subtitle="Fees are set by the service owner. Bank transfers and simulated mobile payment methods are submitted for staff verification."
      headerActions={<Button size="small" onClick={() => load()} startIcon={<Refresh />} disabled={loading}>Refresh</Button>}
    >

      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}
      {success && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setSuccess('')}>{success}</Alert>}

      {loading ? <Box sx={{ display: 'flex', justifyContent: 'center', p: 5 }}><CircularProgress /></Box> : (
        <>
          {isStaff && (
            <>
              <Typography variant="h6" sx={{ mb: 1 }}>Fee schedule</Typography>
              <Grid container spacing={2} sx={{ mb: 3 }}>
                {catalog.map((item) => (
                  <Grid item xs={12} md={6} lg={4} key={item.serviceCode}>
                    <Card variant="outlined" sx={{ height: '100%' }}>
                      <CardContent>
                        <Stack direction="row" justifyContent="space-between" alignItems="flex-start" gap={1}>
                          <Typography fontWeight={700}>{item.title}</Typography>
                          <Chip size="small" label={item.enabled ? 'Enabled' : 'Not configured'} color={item.enabled ? 'success' : 'default'} />
                        </Stack>
                        <Typography variant="body2" color="text.secondary" sx={{ mt: 1, minHeight: 40 }}>{item.description}</Typography>
                        <Typography variant="h6" sx={{ mt: 1 }}>{money(item.amount, item.currency)}</Typography>
                        {item.bankName && <Typography variant="caption" display="block">Payee: {item.payeeName || item.bankName} · {item.bankName}</Typography>}
                        {item.canManage && <Button size="small" sx={{ mt: 1 }} startIcon={<Settings />} onClick={() => startEdit(item)}>Configure</Button>}
                      </CardContent>
                    </Card>
                  </Grid>
                ))}
              </Grid>
              <Divider sx={{ my: 3 }} />
              <Typography variant="h6" sx={{ mb: 1 }}>Payment verification queue</Typography>
              {invoices.length === 0 && <Alert severity="info" sx={{ mb: 2 }}>No submitted payments are waiting for review.</Alert>}
            </>
          )}

          {!isStaff && <Typography variant="h6" sx={{ mb: 1 }}>Your invoices</Typography>}
          {invoices.length === 0 && !isStaff && <Alert severity="info">No service charge invoices yet. If a fee is required, the attempted service will create an invoice and show its reference.</Alert>}
          <Grid container spacing={2}>
            {invoices.map((invoice) => (
              <Grid item xs={12} md={6} key={invoice.invoiceId}>
                <Card variant="outlined">
                  <CardContent>
                    <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
                      <Typography fontWeight={700}>{invoice.title || invoice.serviceCode}</Typography>
                      <Chip
                        size="small"
                        label={invoice.status.replaceAll('_', ' ')}
                        color={statusColor(invoice.status)}
                        icon={getPaymentStatusIcon(invoice.status)}
                      />
                    </Stack>
                    <Typography variant="body2" color="text.secondary">Invoice {invoice.invoiceId} · Reference {invoice.referenceId}{invoice.payerEmail ? ` · Payer ${invoice.payerEmail}` : ''}</Typography>
                    <Typography variant="h6" sx={{ my: 1 }}>{money(invoice.amount, invoice.currency)}</Typography>
                    {!isStaff && ['PENDING_PAYMENT', 'REJECTED'].includes(invoice.status) && (
                      <Box sx={{ mb: 1.5 }}>
                        <Typography variant="subtitle2" fontWeight={700}>Choose a payment method</Typography>
                        <ServiceChargePaymentMethodSelector
                          value={invoicePaymentMethod(invoice)}
                          onChange={(method) => setPaymentMethodDrafts((current) => ({
                            ...current,
                            [invoice.invoiceId]: method,
                          }))}
                          cbeBirrEnabled={mockCbeBirrEnabled}
                          mobileBankingEnabled={mockMobileBankingEnabled}
                        />
                      </Box>
                    )}
                    {invoice.status !== 'PAID' && (isStaff || invoicePaymentMethod(invoice) === 'BANK_TRANSFER') && (
                      <Box sx={{ bgcolor: 'action.hover', p: 1.5, borderRadius: 1, mb: 1.5 }}>
                        <Stack direction="row" gap={1} alignItems="center"><AccountBalance fontSize="small" /><Typography variant="subtitle2">Bank transfer details</Typography></Stack>
                        <Typography variant="body2">{invoice.payeeName ? `${invoice.payeeName} · ` : ''}{invoice.bankName || 'Bank details pending'}</Typography>
                        {invoice.bankAccount && <Typography variant="body2">Account: {invoice.bankAccount}{invoice.bankBranch ? ` · ${invoice.bankBranch}` : ''}</Typography>}
                        {invoice.paymentInstructions && <Typography variant="caption" display="block" sx={{ mt: 0.5 }}>{invoice.paymentInstructions}</Typography>}
                      </Box>
                    )}
                    {invoice.status === 'PAYMENT_SUBMITTED' && (
                      <Alert severity="info" sx={{ mb: 1 }}>
                        {invoice.paymentMethod === 'CBE_BIRR_USSD' ? 'Simulated CBE Birr payment' : invoice.paymentMethod === 'MOBILE_BANKING_MOCK' ? 'Mock mobile banking payment' : 'Transfer reference'} {invoice.paymentReference || 'not recorded'} · Payment date {invoice.paymentDate || 'not recorded'} is waiting for staff verification.
                      </Alert>
                    )}
                    {isStaff && invoice.paymentMethod === 'CBE_BIRR_USSD' && invoice.status === 'PAYMENT_SUBMITTED' && (
                      <Alert severity="warning" sx={{ mb: 1 }}>
                        This is a mock payment record, not a live CBE Birr transaction. Keep the existing staff approval step in this test flow.
                      </Alert>
                    )}
                    {isStaff && invoice.paymentMethod === 'MOBILE_BANKING_MOCK' && invoice.status === 'PAYMENT_SUBMITTED' && (
                      <Alert severity="warning" sx={{ mb: 1 }}>
                        This is a mock mobile banking record, not a live payment. Keep the existing staff approval step in this test flow.
                      </Alert>
                    )}
                    {!isStaff && invoicePaymentMethod(invoice) === 'CBE_BIRR_USSD' && mockCbeBirrEnabled && ['PENDING_PAYMENT', 'REJECTED'].includes(invoice.status) && (
                      <Box sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, p: 1.5, mb: 1.5 }}>
                        <Typography variant="subtitle2" fontWeight={700}>CBE Birr USSD (simulation only)</Typography>
                        <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 1 }}>
                          This development mock does not connect to CBE Birr. A confirmed attempt is still reviewed by staff before the invoice is paid.
                        </Typography>
                        {['PUSH_SENT', 'PIN_REQUIRED'].includes(invoice.mockPaymentStatus || '') && invoice.mockPaymentAttemptId ? (
                          <Stack spacing={1}>
                            <Alert severity={invoice.mockPaymentStatus === 'PIN_REQUIRED' ? 'warning' : 'info'}>
                              {invoice.mockPaymentStatus === 'PIN_REQUIRED'
                                ? 'Prompt accepted. The customer would confirm the amount and enter their PIN on the phone. This mock does not collect a real PIN.'
                                : `USSD prompt sent to ${invoice.mockPaymentPhone || 'your phone'}. Accept or decline within five minutes.`}
                            </Alert>
                            {invoice.mockPaymentStatus === 'PUSH_SENT' ? (
                              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                                <Button variant="contained" disabled={mockBusyInvoiceId === invoice.invoiceId} onClick={() => completeMockCbeBirrPush(invoice, 'ACCEPTED')}>
                                  Accept USSD request
                                </Button>
                                <Button variant="outlined" disabled={mockBusyInvoiceId === invoice.invoiceId} onClick={() => completeMockCbeBirrPush(invoice, 'DECLINED')}>
                                  Decline request
                                </Button>
                              </Stack>
                            ) : (
                              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                                <Button variant="outlined" disabled={mockBusyInvoiceId === invoice.invoiceId} onClick={() => completeMockCbeBirrPush(invoice, 'PIN_FAILED')}>
                                  Simulate incorrect PIN
                                </Button>
                                <Button variant="contained" disabled={mockBusyInvoiceId === invoice.invoiceId} onClick={() => completeMockCbeBirrPush(invoice, 'PIN_SUCCESS')}>
                                  Simulate PIN verification
                                </Button>
                              </Stack>
                            )}
                          </Stack>
                        ) : (
                          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                            <TextField
                              size="small"
                              label="Ethiopian mobile number"
                              placeholder="09XXXXXXXX"
                              value={mockPhoneDrafts[invoice.invoiceId] || ''}
                              onChange={(event) => setMockPhoneDrafts((current) => ({ ...current, [invoice.invoiceId]: event.target.value }))}
                            />
                            <Button
                              variant="outlined"
                              disabled={mockBusyInvoiceId === invoice.invoiceId}
                              startIcon={mockBusyInvoiceId === invoice.invoiceId ? <PendingClockIcon /> : undefined}
                              onClick={() => startMockCbeBirrPush(invoice)}
                            >
                              Send mock USSD prompt
                            </Button>
                          </Stack>
                        )}
                        {invoice.mockPaymentStatus === 'EXPIRED' && <Alert severity="warning" sx={{ mt: 1 }}>The previous simulated USSD prompt expired. You can request another one.</Alert>}
                        {invoice.mockPaymentStatus === 'DECLINED' && <Alert severity="warning" sx={{ mt: 1 }}>The previous simulated USSD request was declined. You can request another one.</Alert>}
                      </Box>
                    )}
                    {invoice.receiptAvailable && <Button size="small" startIcon={<Description />} onClick={() => openReceipt(invoice)} sx={{ mb: 1 }}>View receipt{invoice.receiptFileName ? ` · ${invoice.receiptFileName}` : ''}</Button>}
                    {invoice.status === 'REJECTED' && invoice.verificationNotes && <Alert severity="error" sx={{ mb: 1 }}>{invoice.verificationNotes}</Alert>}
                    {!isStaff && ['PENDING_PAYMENT', 'REJECTED', 'PAYMENT_SUBMITTED'].includes(invoice.status) && invoicePaymentMethod(invoice) === 'BANK_TRANSFER' && (
                      <Stack spacing={1}>
                        <TextField size="small" fullWidth label="Bank transfer reference" value={referenceDrafts[invoice.invoiceId] ?? invoice.paymentReference ?? ''} onChange={(event) => setReferenceDrafts((current) => ({ ...current, [invoice.invoiceId]: event.target.value }))} />
                        <TextField size="small" fullWidth type="date" label="Date of transfer" InputLabelProps={{ shrink: true }} value={paymentDateDrafts[invoice.invoiceId] ?? invoice.paymentDate ?? ''} onChange={(event) => setPaymentDateDrafts((current) => ({ ...current, [invoice.invoiceId]: event.target.value }))} />
                        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }}>
                          <Button component="label" variant="outlined" size="small">
                            {receiptDrafts[invoice.invoiceId]?.name || 'Attach optional receipt (PDF, JPG, PNG)'}
                            <input hidden type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={(event) => setReceiptDrafts((current) => ({ ...current, [invoice.invoiceId]: event.target.files?.[0] || null }))} />
                          </Button>
                          <Button variant="contained" onClick={() => submitReference(invoice)}>{invoice.status === 'PAYMENT_SUBMITTED' ? 'Update transfer details' : 'Submit transfer details'}</Button>
                        </Stack>
                        <Typography variant="caption" color="text.secondary">The receipt is optional (PDF, JPG, or PNG up to 5 MB). ECTA staff will compare the submitted reference, amount and currency, and date with the official bank statement.</Typography>
                      </Stack>
                    )}
                    {!isStaff && invoicePaymentMethod(invoice) === 'MOBILE_BANKING_MOCK' && mockMobileBankingEnabled && ['PENDING_PAYMENT', 'REJECTED'].includes(invoice.status) && (
                      <Box sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, p: 1.5, mb: 1.5 }}>
                        <Typography variant="subtitle2" fontWeight={700}>Mobile banking (mock)</Typography>
                        <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 1 }}>
                          This simulation does not connect to a bank or move money. Confirmed mock payments still require staff verification.
                        </Typography>
                        {invoice.mockMobileBankingAttemptId && invoice.mockMobileBankingStatus === 'PUSH_SENT' ? (
                          <Stack spacing={1}>
                            <Alert severity="info">
                              Mock prompt sent to {invoice.mockMobileBankingPhone || 'your phone'}. Choose a simulated response below.
                            </Alert>
                            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                              <Button
                                variant="outlined"
                                disabled={mockBusyInvoiceId === invoice.invoiceId}
                                onClick={() => completeMockMobileBankingPrompt(invoice, 'DECLINED')}
                              >
                                Decline request
                              </Button>
                              <Button
                                variant="contained"
                                disabled={mockBusyInvoiceId === invoice.invoiceId}
                                onClick={() => completeMockMobileBankingPrompt(invoice, 'ACCEPTED')}
                              >
                                Confirm mock payment
                              </Button>
                            </Stack>
                          </Stack>
                        ) : (
                          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                            {invoice.mockMobileBankingStatus === 'EXPIRED' && <Alert severity="warning">The previous mobile banking prompt expired. You can request another one.</Alert>}
                            {invoice.mockMobileBankingStatus === 'DECLINED' && <Alert severity="warning">The previous mobile banking request was declined. You can request another one.</Alert>}
                            <TextField
                              size="small"
                              label="Ethiopian mobile number"
                              placeholder="09XXXXXXXX"
                              value={mobileBankingPhoneDrafts[invoice.invoiceId] || ''}
                              onChange={(event) => setMobileBankingPhoneDrafts((current) => ({ ...current, [invoice.invoiceId]: event.target.value }))}
                            />
                            <Button
                              variant="outlined"
                              disabled={mockBusyInvoiceId === invoice.invoiceId}
                              onClick={() => startMockMobileBankingPrompt(invoice)}
                            >
                              Send mock mobile banking prompt
                            </Button>
                          </Stack>
                        )}
                      </Box>
                    )}
                    {isStaff && invoice.status === 'PAYMENT_SUBMITTED' && (
                      <Box sx={{ mt: 1 }}>
                        <Typography variant="subtitle2" fontWeight={700}>Match against the official payment statement</Typography>
                        <Stack>
                          <FormControlLabel control={<Checkbox checked={verificationChecks[invoice.invoiceId]?.reference || false} onChange={(event) => setStatementMatch(invoice.invoiceId, 'reference', event.target.checked)} />} label={`Reference matches: ${invoice.paymentReference || 'missing'}`} />
                          <FormControlLabel control={<Checkbox checked={verificationChecks[invoice.invoiceId]?.amount || false} onChange={(event) => setStatementMatch(invoice.invoiceId, 'amount', event.target.checked)} />} label={`Amount and currency match: ${money(invoice.amount, invoice.currency)}`} />
                          <FormControlLabel control={<Checkbox checked={verificationChecks[invoice.invoiceId]?.date || false} onChange={(event) => setStatementMatch(invoice.invoiceId, 'date', event.target.checked)} />} label={`Transfer date matches: ${invoice.paymentDate || 'missing'}`} />
                        </Stack>
                        {!invoice.paymentDate && <Alert severity="warning" sx={{ my: 1 }}>The payer must provide the payment date before this payment can be verified.</Alert>}
                        <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                          <Button variant="contained" color="success" startIcon={<CheckCircle />} disabled={!invoice.paymentDate || !Object.values(verificationChecks[invoice.invoiceId] || {}).every(Boolean)} onClick={() => verifyInvoice(invoice, 'PAID')}>Verify paid</Button>
                          <Button variant="outlined" color="error" onClick={() => verifyInvoice(invoice, 'REJECTED')}>Reject</Button>
                        </Stack>
                      </Box>
                    )}
                  </CardContent>
                </Card>
              </Grid>
            ))}
          </Grid>
        </>
      )}

      <Dialog open={Boolean(editItem)} onClose={() => !saving && setEditItem(null)} fullWidth maxWidth="sm">
        <DialogTitle>Configure service fee{editItem ? ` · ${editItem.title}` : ''}</DialogTitle>
        <DialogContent>
          <Alert severity="info" sx={{ my: 1 }}>Enable this fee only after its approved amount and receiving bank account are entered. Existing invoices keep their original amount.</Alert>
          <Grid container spacing={2} sx={{ mt: 0 }}>
            <Grid item xs={8}><TextField fullWidth label="Fee amount" type="number" inputProps={{ min: 0, step: '0.01' }} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Grid>
            <Grid item xs={4}><TextField select fullWidth label="Currency" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>{['ETB', 'USD', 'EUR'].map((currency) => <MenuItem key={currency} value={currency}>{currency}</MenuItem>)}</TextField></Grid>
            <Grid item xs={12}><TextField fullWidth label="Payee name" value={form.payeeName} onChange={(e) => setForm({ ...form, payeeName: e.target.value })} /></Grid>
            <Grid item xs={12}><TextField fullWidth label="Receiving bank" value={form.bankName} onChange={(e) => setForm({ ...form, bankName: e.target.value })} /></Grid>
            <Grid item xs={8}><TextField fullWidth label="Bank account" value={form.bankAccount} onChange={(e) => setForm({ ...form, bankAccount: e.target.value })} /></Grid>
            <Grid item xs={4}><TextField fullWidth label="Branch" value={form.bankBranch} onChange={(e) => setForm({ ...form, bankBranch: e.target.value })} /></Grid>
            <Grid item xs={12}><TextField fullWidth multiline minRows={2} label="Payment instructions" value={form.paymentInstructions} onChange={(e) => setForm({ ...form, paymentInstructions: e.target.value })} /></Grid>
            <Grid item xs={12}><TextField select fullWidth label="Status" value={form.enabled ? 'enabled' : 'disabled'} onChange={(e) => setForm({ ...form, enabled: e.target.value === 'enabled' })}><MenuItem value="disabled">Disabled</MenuItem><MenuItem value="enabled">Enabled</MenuItem></TextField></Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditItem(null)} disabled={saving}>Cancel</Button>
          <Button onClick={() => saveFee()} variant="contained" disabled={saving} startIcon={saving ? <PendingClockIcon /> : undefined}>{saving ? 'Saving…' : 'Save fee'}</Button>
        </DialogActions>
      </Dialog>
    </PortalCard>
  );
}
