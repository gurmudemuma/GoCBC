import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Grid,
  TextField,
  Typography,
} from '@mui/material';
import { apiFetch, getAuthHeaders } from '@/config/api.config';
import { useNotification } from '@/hooks/useNotification';
import PendingClockIcon from '@/components/common/PendingClockIcon';

interface RepatriationRecord {
  repatriationId: string;
  paymentId: string;
  contractId: string;
  exporterId: string;
  exportAmount: number;
  currency: string;
  status: string;
  requiredRetention: number;
  requiredConversion: number;
  repatriatedAmount: number;
  convertedAmount: number;
}

interface PendingForexRepatriation {
  id: number;
  forexAllocationId: string;
  contractId?: string;
  exporterId?: string;
  lcId?: string;
  currency: string;
  repatriationAmount: number;
  repatriationDate: string;
  bankReference: string;
  bankCertificate: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

const RepatriationRecordingDialog: React.FC<Props> = ({ open, onClose, onSuccess }) => {
  const { showSuccess, showError, showWarning } = useNotification();
  const [records, setRecords] = useState<RepatriationRecord[]>([]);
  const [pendingForexRequests, setPendingForexRequests] = useState<PendingForexRepatriation[]>([]);
  const [selected, setSelected] = useState<RepatriationRecord | null>(null);
  const [exchangeRate, setExchangeRate] = useState<number | null>(null);
  const [repatriatedAmount, setRepatriatedAmount] = useState('');
  const [convertedAmount, setConvertedAmount] = useState('');
  const [swiftReference, setSwiftReference] = useState('');
  const [bankCertificate, setBankCertificate] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [syncingHistoryId, setSyncingHistoryId] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const fetchRecords = async () => {
      setLoading(true);
      try {
        const [response, pendingResponse] = await Promise.all([
          apiFetch('/repatriation', { method: 'GET', headers: getAuthHeaders() }),
          apiFetch('/repatriation/forex-history', { method: 'GET', headers: getAuthHeaders() }),
        ]);
        const [result, pendingResult] = await Promise.all([response.json(), pendingResponse.json()]);
        if (!active) return;
        if (!response.ok || !result.success) throw new Error(result.error || 'Could not load ledger repatriations');
        if (!pendingResponse.ok || !pendingResult.success) throw new Error(pendingResult.error || 'Could not load pending NBE requests');
        const eligible = (result.data || []).filter((item: RepatriationRecord) =>
          ['PENDING', 'PARTIAL', 'OVERDUE'].includes(String(item.status).toUpperCase())
        );
        setRecords(eligible);
        setPendingForexRequests(pendingResult.data || []);
      } catch (error) {
        if (active) showError('Error', error instanceof Error ? error.message : 'Could not load repatriation records');
      } finally {
        if (active) setLoading(false);
      }
    };
    void fetchRecords();
    return () => { active = false; };
  }, [open]);

  const handleSyncForexRequest = async (request: PendingForexRepatriation) => {
    setSyncingHistoryId(request.id);
    try {
      const response = await apiFetch(`/repatriation/forex-history/${request.id}/sync`, {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        showError('Ledger submission failed', result.error?.message || result.error || 'Could not submit repatriation to the ledger');
        return;
      }
      if (result.data?.blockchainSynced) {
        showSuccess('Submitted', `Repatriation ${result.data.repatriationId} was submitted using your bank identity.`);
      } else {
        showWarning('Still pending', result.data?.blockchainWarning || 'The ledger did not confirm the repatriation. Retry after resolving the issue.');
      }
      const pendingResponse = await apiFetch('/repatriation/forex-history', { method: 'GET', headers: getAuthHeaders() });
      const pendingResult = await pendingResponse.json();
      if (pendingResponse.ok && pendingResult.success) setPendingForexRequests(pendingResult.data || []);
      if (result.data?.blockchainSynced) onSuccess();
    } catch (error) {
      showError('Ledger submission failed', error instanceof Error ? error.message : 'Could not submit repatriation to the ledger');
    } finally {
      setSyncingHistoryId(null);
    }
  };

  useEffect(() => {
    if (!open || !selected) {
      setExchangeRate(null);
      return;
    }
    let active = true;
    const fetchRate = async () => {
      setExchangeRate(null);
      try {
        const response = await apiFetch(`/forex/rates/${encodeURIComponent(selected.currency)}/current`, {
          method: 'GET',
          headers: getAuthHeaders(),
        });
        const result = await response.json();
        const rate = Number(result.data?.midRate ?? result.data?.MidRate);
        if (active && result.success && Number.isFinite(rate) && rate > 0) setExchangeRate(rate);
      } catch {
        if (active) setExchangeRate(null);
      }
    };
    void fetchRate();
    return () => { active = false; };
  }, [open, selected]);

  const label = useMemo(() => (item: RepatriationRecord) =>
    `${item.repatriationId} · ${item.currency} ${Number(item.exportAmount || 0).toLocaleString()} · ${item.status}`,
  []);

  const remainingRetention = selected ? Math.max(0, selected.requiredRetention - selected.repatriatedAmount) : 0;
  const remainingConversion = selected ? Math.max(0, selected.requiredConversion - selected.convertedAmount) : 0;
  const reset = () => {
    setSelected(null);
    setRepatriatedAmount('');
    setConvertedAmount('');
    setSwiftReference('');
    setBankCertificate('');
    setExchangeRate(null);
  };

  const handleClose = () => {
    if (submitting) return;
    reset();
    onClose();
  };

  const handleSubmit = async () => {
    if (!selected || exchangeRate === null || !swiftReference.trim() || !bankCertificate.trim()) return;
    // The ledger rejects amounts above the remaining required retention /
    // conversion (RecordRepatriation: "recorded amounts exceed the active
    // policy requirements") — the dialog used to let them through to a
    // 400. Stop them here, with the exact remaining bound.
    if (Number(repatriatedAmount) > remainingRetention || Number(convertedAmount) > remainingConversion) {
      showError('Error', `Recorded amounts must not exceed the remaining requirements (${remainingRetention.toLocaleString()} retained, ${remainingConversion.toLocaleString()} converted).`);
      return;
    }
    setSubmitting(true);
    try {
      const response = await apiFetch(`/repatriation/${encodeURIComponent(selected.repatriationId)}/record`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          repatriatedAmount: Number(repatriatedAmount || 0),
          convertedAmount: Number(convertedAmount || 0),
          exchangeRate,
          swiftReference: swiftReference.trim(),
          bankCertificate: bankCertificate.trim(),
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        showError('Error', result.error?.message || result.error || 'Failed to record repatriation evidence');
        return;
      }
      showSuccess('Recorded', 'Bank evidence was recorded on the ledger and is ready for NBE review when requirements are met.');
      reset();
      onSuccess();
      onClose();
    } catch {
      showError('Error', 'Failed to record repatriation evidence');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onClose={handleClose} maxWidth="md" fullWidth PaperProps={{ sx: { borderRadius: 2 } }}>
      <DialogTitle sx={{ px: 2, py: 1.25 }}>
        <Typography variant="subtitle1" fontWeight={600}>Record Repatriation Evidence</Typography>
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
        <Box sx={{ pt: 2 }}>
          {pendingForexRequests.length > 0 && (
            <Box sx={{ mb: 3 }}>
              <Alert severity="warning" sx={{ mb: 1.5 }}>
                NBE-submitted requests are not consortium records until a bank member submits them with their own bank identity.
              </Alert>
              {pendingForexRequests.map((request) => (
                <Box
                  key={request.id}
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 2,
                    p: 1.5,
                    mb: 1,
                    border: '1px solid',
                    borderColor: 'divider',
                    borderRadius: 1.5,
                  }}
                >
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" fontWeight={600}>
                      {request.forexAllocationId} · {request.currency} {Number(request.repatriationAmount).toLocaleString()}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {request.exporterId || 'Exporter not linked'} · SWIFT {request.bankReference} · Evidence {request.bankCertificate}
                    </Typography>
                  </Box>
                  <Button
                    variant="contained"
                    size="small"
                    disabled={syncingHistoryId !== null}
                    onClick={() => void handleSyncForexRequest(request)}
                    startIcon={syncingHistoryId === request.id ? <PendingClockIcon /> : undefined}
                  >
                    {syncingHistoryId === request.id ? 'Submitting…' : 'Submit as bank'}
                  </Button>
                </Box>
              ))}
              <Divider sx={{ my: 2 }} />
            </Box>
          )}
          <Alert severity="info" sx={{ mb: 2 }}>
            Record the actual foreign-currency retention and conversion amounts with their bank evidence. NBE policy and the exchange rate are verified against ledger state.
          </Alert>
          <Autocomplete
            options={records}
            value={selected}
            onChange={(_, value) => {
              setSelected(value);
              setRepatriatedAmount('');
              setConvertedAmount('');
              setSwiftReference('');
              setBankCertificate('');
            }}
            getOptionLabel={label}
            isOptionEqualToValue={(option, value) => option.repatriationId === value.repatriationId}
            loading={loading}
            renderInput={(params) => (
              <TextField {...params} label="Repatriation record" placeholder="Select a pending record" />
            )}
            sx={{ mb: 2 }}
          />
          {selected && (
            <>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Remaining required amounts: {selected.currency} {remainingRetention.toLocaleString()} retained; {selected.currency} {remainingConversion.toLocaleString()} converted.
              </Typography>
              <Grid container spacing={2}>
                <Grid item xs={12} sm={6}>
                  <TextField fullWidth label="FCY retained amount" type="number" inputProps={{ min: 0, step: '0.01', max: remainingRetention }} value={repatriatedAmount} onChange={(event) => setRepatriatedAmount(event.target.value)} error={repatriatedAmount !== '' && Number(repatriatedAmount) > remainingRetention} helperText={repatriatedAmount !== '' && Number(repatriatedAmount) > remainingRetention ? `Must not exceed the remaining ${remainingRetention.toLocaleString()}.` : `Remaining: ${remainingRetention.toLocaleString()}`} />
                </Grid>
                <Grid item xs={12} sm={6}>
                  <TextField fullWidth label="Amount converted" type="number" inputProps={{ min: 0, step: '0.01', max: remainingConversion }} value={convertedAmount} onChange={(event) => setConvertedAmount(event.target.value)} error={convertedAmount !== '' && Number(convertedAmount) > remainingConversion} helperText={convertedAmount !== '' && Number(convertedAmount) > remainingConversion ? `Must not exceed the remaining ${remainingConversion.toLocaleString()}.` : `Remaining: ${remainingConversion.toLocaleString()}`} />
                </Grid>
                <Grid item xs={12} sm={6}>
                  <TextField fullWidth label="Active NBE mid-rate" value={exchangeRate ?? ''} InputProps={{ readOnly: true }} helperText={exchangeRate === null ? 'No active ledger rate is available' : `ETB per ${selected.currency}`} />
                </Grid>
                <Grid item xs={12} sm={6}>
                  <TextField fullWidth required label="SWIFT reference" value={swiftReference} onChange={(event) => setSwiftReference(event.target.value)} />
                </Grid>
                <Grid item xs={12}>
                  <TextField fullWidth required multiline minRows={2} label="Bank certificate or evidence reference" value={bankCertificate} onChange={(event) => setBankCertificate(event.target.value)} />
                </Grid>
              </Grid>
            </>
          )}
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 2, py: 1.25, bgcolor: '#f5f5f5', borderTop: '1px solid #e0e0e0', gap: 0.75, '& .MuiButton-root': { minHeight: 32, textTransform: 'none' } }}>
        <Button onClick={handleClose} disabled={submitting}>Cancel</Button>
        <Button
          variant="contained"
          onClick={handleSubmit}
          disabled={submitting || !selected || exchangeRate === null || (!Number(repatriatedAmount) && !Number(convertedAmount)) || Number(repatriatedAmount) > remainingRetention || Number(convertedAmount) > remainingConversion || !swiftReference.trim() || !bankCertificate.trim()}
          startIcon={submitting ? <PendingClockIcon /> : undefined}
        >
          {submitting ? 'Recording…' : 'Record on ledger'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default RepatriationRecordingDialog;
