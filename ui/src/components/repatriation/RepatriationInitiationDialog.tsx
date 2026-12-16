// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Repatriation Initiation Dialog - Banks Portal
// Form to initiate export proceeds repatriation process

import React, { useState, useEffect } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Box,
  Grid,
  Typography,
  TextField,
  MenuItem,
  Divider,
  Alert,
  IconButton,
  InputAdornment,
  Autocomplete,
  Chip,
} from '@mui/material';
import {
  Close,
  AttachMoney,
  Send,
  AccountBalance,
  Receipt,
  SwapHoriz,
  Warning,
} from '@mui/icons-material';
import { apiFetch, getAuthHeaders } from '@/config/api.config';
import { useNotification } from '@/hooks/useNotification';
import { bankAccountHelperText, validateBankAccount, validateBIC } from '@/utils/fieldValidation';
import PendingClockIcon from '@/components/common/PendingClockIcon';
import logger from '@/utils/logger';

const CBE_COLORS = {
  purple: '#9b30b7',
  golden: '#FFD700',
};

interface Payment {
  paymentId: string;
  contractId: string;
  shipmentId: string;
  exporterId: string;
  exporterName?: string;
  amount: number;
  currency: string;
  status?: string;
  repatriationAmount?: number;
}

interface RepatriationInitiationDialogProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
  preselectedPayment?: Payment | null;
}

const RepatriationInitiationDialog: React.FC<RepatriationInitiationDialogProps> = ({
  open,
  onClose,
  onSuccess,
  preselectedPayment,
}) => {
  const { showSuccess, showError } = useNotification();
  
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [alreadyInitiatedPaymentIds, setAlreadyInitiatedPaymentIds] = useState<Set<string>>(new Set());
  const [policy, setPolicy] = useState<{ retentionRate: number; surrenderRate: number } | null>(null);
  const [exchangeRate, setExchangeRate] = useState<number | null>(null);
  
  const [formData, setFormData] = useState({
    repatriationId: '',
    paymentId: '',
    contractId: '',
    shipmentId: '',
    exporterId: '',
    exportAmount: '',
    currency: 'USD',
    fcyAccountNumber: '',
    fcyBank: '',
    fcyBankBIC: '',
    shipmentDate: '',
    swiftReference: '',
    bankStatementRef: '',
    notes: '',
  });

  const [errors, setErrors] = useState<Record<string, string>>({});

  // Load payments on mount
  useEffect(() => {
    if (open) {
      fetchPayments();
      generateRepatriationId();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const loadPolicyAndRate = async () => {
      setPolicy(null);
      setExchangeRate(null);
      try {
        const [policyResponse, rateResponse] = await Promise.all([
          apiFetch('/forex/retention-policy/COFFEE', { method: 'GET', headers: getAuthHeaders() }),
          apiFetch(`/forex/rates/${encodeURIComponent(formData.currency)}/current`, { method: 'GET', headers: getAuthHeaders() }),
        ]);
        const [policyResult, rateResult] = await Promise.all([policyResponse.json(), rateResponse.json()]);
        if (!active) return;
        if (policyResult.success && policyResult.data) {
          const retentionRate = Number(policyResult.data.retentionRate ?? policyResult.data.RetentionRate);
          const surrenderRate = Number(policyResult.data.surrenderRate ?? policyResult.data.SurrenderRate);
          if (Number.isFinite(retentionRate) && Number.isFinite(surrenderRate) && Math.abs(retentionRate + surrenderRate - 100) < 0.0001) {
            setPolicy({ retentionRate, surrenderRate });
          }
        }
        if (rateResult.success && rateResult.data) {
          const currentRate = Number(rateResult.data.midRate ?? rateResult.data.MidRate);
          if (Number.isFinite(currentRate) && currentRate > 0) setExchangeRate(currentRate);
        }
      } catch (error) {
        logger.error('[REPATRIATION] Could not load active NBE policy/rate:', error);
      }
    };
    void loadPolicyAndRate();
    return () => { active = false; };
  }, [open, formData.currency]);

  // Preselect payment if provided
  useEffect(() => {
    if (preselectedPayment) {
      setFormData(prev => ({
        ...prev,
        paymentId: preselectedPayment.paymentId,
        contractId: preselectedPayment.contractId,
        shipmentId: preselectedPayment.shipmentId,
        exporterId: preselectedPayment.exporterId,
        exportAmount: preselectedPayment.amount.toString(),
        currency: preselectedPayment.currency,
      }));
    }
  }, [preselectedPayment]);

  const fetchPayments = async () => {
    try {
      setLoading(true);
      const [paymentsResponse, repatResponse] = await Promise.all([
        apiFetch('/payments', {
          method: 'GET',
          headers: getAuthHeaders(),
        }),
        apiFetch('/repatriation', {
          method: 'GET',
          headers: getAuthHeaders(),
        }),
      ]);
      const [paymentsResult, repatResult] = await Promise.all([paymentsResponse.json(), repatResponse.json()]);

      const initiatedIds = new Set<string>(
        (repatResult?.success ? (repatResult.data || []) : [])
          .map((r: any) => String(r.paymentId || r.PaymentID || '').trim().toUpperCase())
          .filter((id: string) => id.length > 0)
      );
      setAlreadyInitiatedPaymentIds(initiatedIds);

      if (paymentsResult.success) {
        // Filter payments that need repatriation. LEG3 M-11: the
        // chaincode accepts SETTLED or CONFIRMED (repatriation.go) —
        // CONFIRMED is strictly downstream of SETTLED, so a confirmed
        // payment could otherwise never be repatriated. (CONFIRMED only
        // became reachable once M-5 wired the Confirm Settlement UI.)
        const eligible = paymentsResult.data.filter((p: Payment) => {
          const statusEligible = ['SETTLED', 'CONFIRMED'].includes(String(p.status || '').toUpperCase());
          const currencyEligible = ['USD', 'EUR', 'GBP'].includes(String(p.currency).toUpperCase());
          const notInitiated = !initiatedIds.has(String(p.paymentId || '').trim().toUpperCase());
          const notAlreadyRepatriated = Number((p as any).repatriationAmount ?? (p as any).RepatriationAmount ?? 0) <= 0;
          return p.amount > 0 && currencyEligible && statusEligible && notInitiated && notAlreadyRepatriated;
        });
        setPayments(eligible);
      }
    } catch (error) {
      logger.error('[REPATRIATION] Error fetching payments:', error);
    } finally {
      setLoading(false);
    }
  };

  const generateRepatriationId = () => {
    const id = `REP${Date.now()}`;
    setFormData(prev => ({ ...prev, repatriationId: id }));
  };

  const handlePaymentSelect = (payment: Payment | null) => {
    if (payment) {
      setFormData(prev => ({
        ...prev,
        paymentId: payment.paymentId,
        contractId: payment.contractId,
        shipmentId: payment.shipmentId,
        exporterId: payment.exporterId,
        exportAmount: payment.amount.toString(),
        currency: payment.currency,
      }));
    }
  };

  const handleInputChange = (field: string, value: any) => {
    setFormData(prev => ({ ...prev, [field]: value }));
    // Clear error when user types
    if (errors[field]) {
      setErrors(prev => ({ ...prev, [field]: '' }));
    }
  };

  const validate = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!formData.paymentId) newErrors.paymentId = 'Payment is required';
    if (!formData.exportAmount || parseFloat(formData.exportAmount) <= 0) {
      newErrors.exportAmount = 'Valid export amount required';
    }
    if (!formData.currency) newErrors.currency = 'Currency is required';
    // Field validation 2026-11-16: the FCY account must fit the named
    // bank — CBE: exactly 13 digits starting with 1000; the BIC must be
    // a valid 8/11-character SWIFT/BIC.
    if (!formData.fcyAccountNumber) newErrors.fcyAccountNumber = 'FCY account number is required';
    else {
      const acctCheck = validateBankAccount(formData.fcyBank, formData.fcyAccountNumber);
      if (!acctCheck.valid) newErrors.fcyAccountNumber = acctCheck.error || 'Invalid FCY account number';
    }
    if (!formData.fcyBank) newErrors.fcyBank = 'FCY bank is required';
    if (!formData.fcyBankBIC) newErrors.fcyBankBIC = 'BIC/SWIFT code is required';
    else {
      const bicCheck = validateBIC(formData.fcyBankBIC, 'FCY bank BIC');
      if (!bicCheck.valid) newErrors.fcyBankBIC = bicCheck.error || 'Invalid BIC';
    }
    if (!formData.shipmentDate) newErrors.shipmentDate = 'Shipment date is required';

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async () => {
    if (!validate()) {
      showError('Validation Error', 'Please fill in all required fields');
      return;
    }
    if (alreadyInitiatedPaymentIds.has(String(formData.paymentId || '').trim().toUpperCase())) {
      showError('Duplicate initiation blocked', 'A repatriation has already been initiated for this payment.');
      return;
    }
    const selectedPayment = (preselectedPayment && preselectedPayment.paymentId === formData.paymentId)
      ? preselectedPayment
      : payments.find((p) => p.paymentId === formData.paymentId);
    const alreadyRepatriatedAmount = Number((selectedPayment as any)?.repatriationAmount ?? (selectedPayment as any)?.RepatriationAmount ?? 0);
    if (alreadyRepatriatedAmount > 0) {
      showError('Duplicate initiation blocked', 'This payment already has repatriation recorded and cannot be initiated again.');
      return;
    }

    try {
      setSubmitting(true);
      
      const response = await apiFetch('/repatriation/initiate', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          repatriationId: formData.repatriationId,
          paymentId: formData.paymentId,
          contractId: formData.contractId,
          shipmentId: formData.shipmentId,
          exporterId: formData.exporterId,
          exportAmount: parseFloat(formData.exportAmount),
          currency: formData.currency,
          fcyAccountNumber: formData.fcyAccountNumber,
          fcyBank: formData.fcyBank,
          fcyBankBIC: formData.fcyBankBIC,
          shipmentDate: formData.shipmentDate,
          swiftReference: formData.swiftReference || undefined,
          bankStatementRef: formData.bankStatementRef || undefined,
          notes: formData.notes || undefined,
        }),
      });

      const result = await response.json();

      if (result.success) {
        showSuccess('Success', 'Repatriation initiated successfully');
        onSuccess();
        onClose();
        resetForm();
      } else {
        showError('Error', result.error || 'Failed to initiate repatriation');
      }
    } catch (error: any) {
      logger.error('[REPATRIATION] Error submitting:', error);
      showError('Error', 'Failed to initiate repatriation');
    } finally {
      setSubmitting(false);
    }
  };

  const resetForm = () => {
    setFormData({
      repatriationId: '',
      paymentId: '',
      contractId: '',
      shipmentId: '',
      exporterId: '',
      exportAmount: '',
      currency: 'USD',
      fcyAccountNumber: '',
      fcyBank: '',
      fcyBankBIC: '',
      shipmentDate: '',
      swiftReference: '',
      bankStatementRef: '',
      notes: '',
    });
    setErrors({});
  };

  const handleClose = () => {
    if (!submitting) {
      resetForm();
      onClose();
    }
  };

  // Preview the active ledger policy and rate; no local defaults are used.
  const exportAmount = parseFloat(formData.exportAmount) || 0;
  const fcyRetention = policy ? exportAmount * policy.retentionRate / 100 : null;
  const nbeConversion = policy ? exportAmount * policy.surrenderRate / 100 : null;
  const etbAmount = nbeConversion !== null && exchangeRate !== null ? nbeConversion * exchangeRate : null;

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      maxWidth="md"
      fullWidth
      PaperProps={{
        sx: {
          borderRadius: 2,
        },
      }}
    >
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', px: 2, py: 1.25 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <AttachMoney sx={{ color: CBE_COLORS.purple }} />
          <Box>
            <Typography variant="subtitle1" fontWeight={600}>
              Initiate Export Proceeds Repatriation
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Register repatriation of export proceeds to Ethiopia
            </Typography>
          </Box>
        </Box>
        <IconButton onClick={handleClose} size="small" disabled={submitting}>
          <Close />
        </IconButton>
      </DialogTitle>

      <Divider />

      <DialogContent
        sx={{
          p: 2,
          pt: 1.25,
          '& .MuiInputBase-root': { minHeight: 36 },
          '& .MuiFormHelperText-root': { mt: 0.4 },
          '& .MuiAlert-root': { borderRadius: 1.5 },
        }}
      >
        <Box>
          {/* Info Alert */}
          <Alert severity="info" sx={{ mb: 3 }} icon={<Warning />}>
            Export proceeds must be repatriated within 120 days of shipment. The active NBE retention policy and currency rate are read from the ledger.
          </Alert>

          {/* Repatriation ID */}
          <TextField
            fullWidth
            label="Repatriation ID"
            value={formData.repatriationId}
            disabled
            sx={{ mb: 2 }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <Receipt />
                </InputAdornment>
              ),
            }}
          />

          {/* Payment Selection */}
          <Grid container spacing={2} sx={{ mb: 2 }}>
            <Grid item xs={12}>
              <Autocomplete
                options={payments}
                getOptionLabel={(option) => 
                  `${option.paymentId} - ${option.exporterName || option.exporterId} - ${option.currency} ${option.amount.toLocaleString()}`
                }
                value={payments.find(p => p.paymentId === formData.paymentId) || null}
                onChange={(e, value) => handlePaymentSelect(value)}
                loading={loading}
                renderInput={(params) => (
                  <TextField
                    {...params}
                    label="Select Payment *"
                    error={!!errors.paymentId}
                    helperText={errors.paymentId}
                    InputProps={{
                      ...params.InputProps,
                      startAdornment: (
                        <>
                          <InputAdornment position="start">
                            <Receipt />
                          </InputAdornment>
                          {params.InputProps.startAdornment}
                        </>
                      ),
                    }}
                  />
                )}
                disabled={!!preselectedPayment}
              />
              {!!formData.paymentId && alreadyInitiatedPaymentIds.has(String(formData.paymentId).trim().toUpperCase()) && (
                <Alert severity="warning" sx={{ mt: 1 }}>
                  Repatriation is already initiated for this payment. Use the recording/submission flow instead of initiating again.
                </Alert>
              )}
            </Grid>
          </Grid>

          {/* Export Details */}
          <Typography variant="subtitle2" fontWeight={600} gutterBottom sx={{ mt: 3 }}>
            Export Details
          </Typography>
          <Divider sx={{ mb: 2 }} />
          
          <Grid container spacing={2} sx={{ mb: 2 }}>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                label="Export Amount *"
                type="number"
                value={formData.exportAmount}
                onChange={(e) => handleInputChange('exportAmount', e.target.value)}
                error={!!errors.exportAmount}
                helperText={errors.exportAmount}
                InputProps={{
                  startAdornment: <InputAdornment position="start">$</InputAdornment>,
                }}
              />
            </Grid>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                select
                label="Currency *"
                value={formData.currency}
                onChange={(e) => handleInputChange('currency', e.target.value)}
                error={!!errors.currency}
                helperText={errors.currency}
              >
                <MenuItem value="USD">USD - US Dollar</MenuItem>
                <MenuItem value="EUR">EUR - Euro</MenuItem>
                <MenuItem value="GBP">GBP - British Pound</MenuItem>
              </TextField>
            </Grid>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                label="Contract ID"
                value={formData.contractId}
                disabled
              />
            </Grid>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                label="Shipment ID"
                value={formData.shipmentId}
                disabled
              />
            </Grid>
            <Grid item xs={12}>
              <TextField
                fullWidth
                type="date"
                label="Shipment Date *"
                value={formData.shipmentDate}
                onChange={(e) => handleInputChange('shipmentDate', e.target.value)}
                error={!!errors.shipmentDate}
                helperText={errors.shipmentDate || 'Must match the departure date or bill-of-lading date already recorded for this shipment.'}
                InputLabelProps={{ shrink: true }}
              />
            </Grid>
          </Grid>

          {/* Banking Details */}
          <Typography variant="subtitle2" fontWeight={600} gutterBottom sx={{ mt: 3 }}>
            <AccountBalance sx={{ fontSize: 18, mr: 1, verticalAlign: 'middle' }} />
            FCY Banking Details
          </Typography>
          <Divider sx={{ mb: 2 }} />
          
          <Grid container spacing={2} sx={{ mb: 2 }}>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                label="FCY Account Number *"
                value={formData.fcyAccountNumber}
                onChange={(e) => handleInputChange('fcyAccountNumber', e.target.value.replace(/\D/g, '').slice(0, 17))}
                error={!!errors.fcyAccountNumber}
                helperText={errors.fcyAccountNumber || bankAccountHelperText(formData.fcyBank)}
                placeholder="e.g., 1000123456789"
              />
            </Grid>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                label="FCY Bank Name *"
                value={formData.fcyBank}
                onChange={(e) => handleInputChange('fcyBank', e.target.value)}
                error={!!errors.fcyBank}
                helperText={errors.fcyBank}
                placeholder="e.g., Commercial Bank of Ethiopia"
              />
            </Grid>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                label="Bank BIC/SWIFT Code *"
                value={formData.fcyBankBIC}
                onChange={(e) => handleInputChange('fcyBankBIC', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11))}
                error={!!errors.fcyBankBIC}
                helperText={errors.fcyBankBIC || '8 or 11 characters, e.g. CBETETAA'}
                placeholder="e.g., CBETETAA"
              />
            </Grid>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                label="SWIFT Reference (Optional)"
                value={formData.swiftReference}
                onChange={(e) => handleInputChange('swiftReference', e.target.value)}
                placeholder="e.g., MT103-202610030001"
              />
            </Grid>
            <Grid item xs={12}>
              <TextField
                fullWidth
                label="Bank Statement Reference (Optional)"
                value={formData.bankStatementRef}
                onChange={(e) => handleInputChange('bankStatementRef', e.target.value)}
                placeholder="e.g., Statement #12345"
              />
            </Grid>
          </Grid>

          {/* Financial Breakdown */}
          {exportAmount > 0 && (
            <Box sx={{ mt: 3, p: 2, bgcolor: '#f5f5f5', borderRadius: 1 }}>
              <Typography variant="subtitle2" fontWeight={600} gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <SwapHoriz /> NBE Ledger Policy Preview
              </Typography>
              <Divider sx={{ my: 1 }} />
              {!policy && <Alert severity="warning" sx={{ mb: 2 }}>No active COFFEE retention policy is available on the ledger. Repatriation cannot be initiated until NBE records one.</Alert>}
              <Grid container spacing={2}>
                <Grid item xs={12} sm={4}>
                  <Box>
                    <Typography variant="caption" color="text.secondary">
                      FCY Retention ({policy ? `${policy.retentionRate}%` : 'unavailable'})
                    </Typography>
                    <Typography variant="body1" fontWeight={600} color={CBE_COLORS.purple}>
                      {fcyRetention === null ? 'Unavailable' : `${formData.currency} ${fcyRetention.toLocaleString(undefined, { maximumFractionDigits: 2 })}`}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      Retained in exporter's FCY account
                    </Typography>
                  </Box>
                </Grid>
                <Grid item xs={12} sm={4}>
                  <Box>
                    <Typography variant="caption" color="text.secondary">
                      NBE Conversion ({policy ? `${policy.surrenderRate}%` : 'unavailable'})
                    </Typography>
                    <Typography variant="body1" fontWeight={600} color={CBE_COLORS.purple}>
                      {nbeConversion === null ? 'Unavailable' : `${formData.currency} ${nbeConversion.toLocaleString(undefined, { maximumFractionDigits: 2 })}`}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      Converted to ETB via NBE
                    </Typography>
                  </Box>
                </Grid>
                <Grid item xs={12} sm={4}>
                  <Box>
                    <Typography variant="caption" color="text.secondary">
                      ETB Amount @ {exchangeRate === null ? 'unavailable' : exchangeRate}
                    </Typography>
                    <Typography variant="body1" fontWeight={600} color="#2e7d32">
                      {etbAmount === null ? 'Unavailable' : `ETB ${etbAmount.toLocaleString(undefined, { maximumFractionDigits: 2 })}`}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      Deposited to exporter's ETB account
                    </Typography>
                  </Box>
                </Grid>
              </Grid>
            </Box>
          )}

          {/* Notes */}
          <TextField
            fullWidth
            multiline
            rows={3}
            label="Additional Notes (Optional)"
            value={formData.notes}
            onChange={(e) => handleInputChange('notes', e.target.value)}
            placeholder="Any additional information..."
            sx={{ mt: 3 }}
          />
        </Box>
      </DialogContent>

      <Divider />

      <DialogActions sx={{ px: 2, py: 1.25, bgcolor: '#f5f5f5', borderTop: '1px solid #e0e0e0', gap: 0.75, '& .MuiButton-root': { minHeight: 32, textTransform: 'none' } }}>
        <Button onClick={handleClose} disabled={submitting}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={handleSubmit}
          disabled={submitting || !formData.paymentId || !policy || exchangeRate === null}
          startIcon={submitting ? <PendingClockIcon /> : <Send />}
          sx={{ bgcolor: CBE_COLORS.purple }}
        >
          {submitting ? 'Submitting...' : 'Initiate Repatriation'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default RepatriationInitiationDialog;
