import React from 'react';
import { Button, Box, TextField } from '@mui/material';
import { PrimaryButton, PortalDialog } from '@/components/shared/portal';

interface AllocationForm {
  forexId: string;
  lcId: string;
  amount: number;
  exchangeRate: number;
  retentionRate: number;
  officer: string;
  approvalRef: string;
  expiryDate: string;
}

interface Props {
  open: boolean;
  form: AllocationForm;
  ratePolicyReady: boolean;
  onChange: (f: AllocationForm) => void;
  onClose: () => void;
  onConfirm: (f: AllocationForm) => Promise<void> | void;
}

const ForexAllocationDialog: React.FC<Props> = ({ open, form, ratePolicyReady, onChange, onClose, onConfirm }) => {
  return (
    <PortalDialog
      brand="BANKS"
      open={open}
      onClose={onClose}
      maxWidth="sm"
      title="Allocate Forex"
      contentSx={{ '& .MuiTextField-root': { mb: 0.25 } }}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <PrimaryButton brand="BANKS" disabled={!ratePolicyReady || form.amount <= 0 || !form.lcId || !form.officer.trim() || !form.approvalRef.trim()} loadingLabel="Allocating…" ledgerWrite onClick={async () => await onConfirm(form)}>Allocate</PrimaryButton>
        </>
      }
    >
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mt: 0.5 }}>
          <TextField label="Forex ID" size="small" value={form.forexId} disabled />
          <TextField label="LC Reference" size="small" value={form.lcId} onChange={(e) => onChange({ ...form, lcId: e.target.value })} />
          <TextField label="Amount (USD)" size="small" type="number" value={form.amount} onChange={(e) => onChange({ ...form, amount: Number(e.target.value) })} />
          <TextField label="Active NBE Exchange Rate (ETB per currency)" size="small" type="number" value={form.exchangeRate} InputProps={{ readOnly: true }} helperText={ratePolicyReady ? 'Read from the active ledger rate' : 'No active ledger rate'} />
          <TextField label="Active NBE Retention Policy (%)" size="small" type="number" value={form.retentionRate} InputProps={{ readOnly: true }} helperText={ratePolicyReady ? 'Read from the active COFFEE ledger policy' : 'No active ledger policy'} />
          <TextField label="Officer" size="small" value={form.officer} onChange={(e) => onChange({ ...form, officer: e.target.value })} />
          <TextField
            label="Forex Allocation / Approval Reference *"
            size="small"
            value={form.approvalRef}
            onChange={(e) => onChange({ ...form, approvalRef: e.target.value })}
            helperText="Enter the actual NBE approval reference, or your bank's authorization reference when allocating under the active NBE policy."
            required
          />
          <TextField label="Expiry Date" size="small" type="date" value={form.expiryDate ? form.expiryDate.split('T')[0] : ''} onChange={(e) => onChange({ ...form, expiryDate: e.target.value ? new Date(e.target.value).toISOString() : '' })} InputLabelProps={{ shrink: true }} />
        </Box>
    </PortalDialog>
  );
};

export default ForexAllocationDialog;
