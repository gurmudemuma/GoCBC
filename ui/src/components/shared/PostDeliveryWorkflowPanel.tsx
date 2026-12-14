/**
 * Post-Delivery Workflow Panel
 * 
 * Reusable component for displaying and managing post-delivery workflow
 * Can be embedded in Shipping, Banks, NBE, and ECTA portals
 */

import React, { useState, useEffect } from 'react';
import {
  Box,
  Card,
  CardContent,
  Typography,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Chip,
  Alert,
  LinearProgress,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Divider,
  Grid,
  Paper,
  CircularProgress,
  Tooltip,
} from '@mui/material';
import { PendingClockButton as Button } from '@/components/common/PendingClockButton';
import { PendingClockIconButton as IconButton } from '@/components/common/PendingClockIconButton';
import {
  CheckCircle,
  RadioButtonUnchecked,
  Warning,
  Error as ErrorIcon,
  Info,
  Close as CloseIcon,
  Refresh,
} from '@mui/icons-material';
import { apiFetch, getAuthHeaders } from '@/config/api.config';
import { useNotification } from '@/hooks/useNotification';
import { normalizeRole } from '@/utils/roleNormalization';

interface PostDeliveryStatus {
  shipmentId: string;
  contractId: string;
  exporterId: string;
  deliveryDate: string;
  
  paymentReceived: boolean;
  paymentReceivedDate?: string;
  paymentAmount?: number;
  paymentCurrency?: string;
  
  forexRepatriated: boolean;
  forexRepatriationDate?: string;
  forexAmount?: number;
  forexRate?: number;
  
  lcUsed: boolean;
  lcSettled?: boolean;
  lcSettlementDate?: string;
  
  ectaAuditCompleted: boolean;
  ectaAuditDate?: string;
  ectaAuditResult?: 'PASSED' | 'FAILED' | 'PENDING';
  ectaAuditNotes?: string;
  ectaAuditHistory?: Array<{
    action: string;
    result: string;
    performedBy: string;
    createdAt: string;
    notes?: string;
    blockchainTxId?: string | null;
  }>;
  
  contractClosed: boolean;
  contractClosureDate?: string;
  
  overallStatus: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'DELAYED' | 'ISSUE';
  completionPercentage: number;
  daysElapsed: number;
  expectedCompletionDate: string;
  
  issues: Array<{
    type: string;
    severity: string;
    message: string;
    createdAt: string;
  }>;
}

interface Props {
  shipmentId: string;
  userRole: string;
  onRefresh?: () => void;
  onAuditCompleted?: () => void;
}

const PostDeliveryWorkflowPanel: React.FC<Props> = ({ shipmentId, userRole, onRefresh, onAuditCompleted }) => {
  const { showError, showSuccess } = useNotification();
  const [status, setStatus] = useState<PostDeliveryStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  
  // Payment, LC settlement, and forex are completed in their owning portals.
  // This panel only exposes ECTA's final audit and contract closure.
  const [auditDialog, setAuditDialog] = useState(false);
  const [closeDialog, setCloseDialog] = useState(false);
  
  const [auditForm, setAuditForm] = useState({
    auditResult: 'PASSED' as 'PASSED' | 'FAILED',
    auditNotes: ''
  });

  const bankSettlementComplete = Boolean(status?.paymentReceived && (!status.lcUsed || status.lcSettled));
  const auditPrerequisiteGaps = status ? [
    !bankSettlementComplete ? (status.lcUsed ? 'Bank payment and linked LC settlement' : 'Bank payment settlement') : null,
    !status.forexRepatriated ? 'NBE forex repatriation' : null,
  ].filter((item): item is string => Boolean(item)) : [];
  const canCompleteECTAAudit = Boolean(status) && auditPrerequisiteGaps.length === 0;
  const ectaAuditPassed = Boolean(status?.ectaAuditCompleted && status.ectaAuditResult === 'PASSED');
  const normalizedRole = normalizeRole(userRole);
  const canManageEctaFinalAudit = ['ECTA', 'ECTA_ADMIN', 'ECTA_OFFICER', 'ECTA_APPROVER', 'ADMIN'].includes(normalizedRole);

  useEffect(() => {
    fetchStatus();
  }, [shipmentId]);

  const fetchStatus = async () => {
    setLoading(true);
    setError(null);
    
    try {
      const response = await apiFetch(`/post-delivery/${shipmentId}/status`, {
        headers: getAuthHeaders()
      });
      
      const data = await response.json();
      
      if (data.success) {
        setStatus(data.data);
      } else if (response.status === 404) {
        // No post-delivery record yet - this is OK for shipments not yet delivered
        setStatus(null);
      } else {
        setError(data.error?.message || 'Failed to load status');
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleRecordAudit = async () => {
    try {
      const response = await apiFetch(`/post-delivery/${shipmentId}/ecta-audit`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          auditResult: auditForm.auditResult,
          auditNotes: auditForm.auditNotes
        })
      });
      
      const data = await response.json();
      
      if (data.success) {
        setAuditDialog(false);
        fetchStatus();
        if (onRefresh) onRefresh();
        if (onAuditCompleted) onAuditCompleted();
        showSuccess('Audit recorded', 'ECTA final audit has been recorded successfully.');
      } else {
        showError('Audit failed', data.error?.message || 'Failed to record audit');
      }
    } catch (err: any) {
      showError('Audit failed', err.message || 'Failed to record audit');
    }
  };

  const handleCloseContract = async () => {
    try {
      const response = await apiFetch(`/post-delivery/${shipmentId}/close-contract`, {
        method: 'POST',
        headers: getAuthHeaders()
      });
      
      const data = await response.json();
      
      if (data.success) {
        setCloseDialog(false);
        fetchStatus();
        if (onRefresh) onRefresh();
        showSuccess('Contract closed', 'Contract closure has been completed successfully.');
      } else {
        showError('Close contract failed', data.error?.message || 'Failed to close contract');
      }
    } catch (err: any) {
      showError('Close contract failed', err.message || 'Failed to close contract');
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'COMPLETED': return 'success';
      case 'IN_PROGRESS': return 'primary';
      case 'DELAYED': return 'warning';
      case 'ISSUE': return 'error';
      default: return 'default';
    }
  };

  const getSeverityColor = (severity: string) => {
    switch (severity) {
      case 'CRITICAL': return 'error';
      case 'HIGH': return 'warning';
      case 'MEDIUM': return 'info';
      default: return 'default';
    }
  };

  if (loading) {
    return (
      <Card>
        <CardContent>
          <Box display="flex" justifyContent="center" alignItems="center" minHeight={200}>
            <CircularProgress />
          </Box>
        </CardContent>
      </Card>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent>
          <Alert severity="error">{error}</Alert>
        </CardContent>
      </Card>
    );
  }

  if (!status) {
    return (
      <Card>
        <CardContent>
          <Alert severity="info">
            Post-delivery workflow will be available once the shipment is delivered.
          </Alert>
        </CardContent>
      </Card>
    );
  }

  return (
    <Box>
      {/* Overview Card */}
      <Card sx={{ mb: 2 }}>
        <CardContent>
          <Box display="flex" justifyContent="space-between" alignItems="center" mb={2}>
            <Typography variant="h6">Post-Delivery Workflow</Typography>
            <Box>
              <Chip 
                label={status.overallStatus.replace('_', ' ')}
                color={getStatusColor(status.overallStatus)}
                size="small"
                sx={{ mr: 1 }}
              />
              <Tooltip title="Refresh">
                <IconButton size="small" onClick={fetchStatus}>
                  <Refresh />
                </IconButton>
              </Tooltip>
            </Box>
          </Box>

          <Grid container spacing={2} mb={2}>
            <Grid item xs={6}>
              <Typography variant="body2" color="text.secondary">Contract ID</Typography>
              <Typography variant="body1">{status.contractId}</Typography>
            </Grid>
            <Grid item xs={6}>
              <Typography variant="body2" color="text.secondary">Days Since Delivery</Typography>
              <Typography variant="body1">{status.daysElapsed} days</Typography>
            </Grid>
          </Grid>

          <Typography variant="body2" color="text.secondary" gutterBottom>
            Completion Progress
          </Typography>
          <Box display="flex" alignItems="center">
            <Box width="100%" mr={1}>
              <LinearProgress 
                variant="determinate" 
                value={status.completionPercentage} 
                sx={{ height: 10, borderRadius: 5 }}
              />
            </Box>
            <Typography variant="body2" color="text.secondary">
              {status.completionPercentage}%
            </Typography>
          </Box>
        </CardContent>
      </Card>

      {/* Issues/Alerts */}
      {status.issues.length > 0 && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          <Typography variant="subtitle2" gutterBottom>Active Issues:</Typography>
          {status.issues.map((issue, idx) => (
            <Typography key={idx} variant="body2">
              • {issue.message}
            </Typography>
          ))}
        </Alert>
      )}

      {/* Checklist */}
      <Card>
        <CardContent>
          <Typography variant="h6" gutterBottom>Workflow Checklist</Typography>
          <Alert severity="info" sx={{ mb: 1 }}>
            Payment, linked LC settlement, and NBE repatriation are completed in their respective portals. This panel shows the ledger-backed status; it does not record those actions.
          </Alert>
          
          <List>
            {/* One bank settlement updates the canonical payment and its linked LC together. */}
            <ListItem>
              <ListItemIcon>
                {bankSettlementComplete ? (
                  <CheckCircle color="success" />
                ) : (
                  <RadioButtonUnchecked color="disabled" />
                )}
              </ListItemIcon>
              <ListItemText
                primary={status.lcUsed ? 'Bank Payment & LC Settlement' : 'Bank Payment Settled'}
                secondary={bankSettlementComplete && status.paymentReceivedDate
                  ? `${status.paymentAmount} ${status.paymentCurrency} on ${new Date(status.paymentReceivedDate).toLocaleDateString()}`
                  : status.paymentReceived && status.lcUsed && !status.lcSettled
                    ? 'Payment is settled, but the linked LC ledger status is inconsistent. Resolve the bank settlement record before final audit.'
                    : 'Awaiting settlement of the canonical shipment payment in Bank Payment Operations'}
              />
            </ListItem>

            <Divider variant="inset" component="li" />

            {/* Forex */}
            <ListItem>
              <ListItemIcon>
                {status.forexRepatriated ? (
                  <CheckCircle color="success" />
                ) : (
                  <RadioButtonUnchecked color="disabled" />
                )}
              </ListItemIcon>
              <ListItemText
                primary="Forex Repatriated"
                secondary={status.forexRepatriated && status.forexRepatriationDate
                  ? `${status.forexAmount?.toLocaleString()} at ${status.forexRate} ETB/USD (${(Number(status.forexAmount || 0) * Number(status.forexRate || 0)).toLocaleString()} ETB) on ${new Date(status.forexRepatriationDate).toLocaleDateString()}`
                  : 'Awaiting NBE payment-level forex repatriation on the ledger'}
              />
            </ListItem>

            <Divider variant="inset" component="li" />

            {/* ECTA Audit */}
            <ListItem>
              <ListItemIcon>
                {ectaAuditPassed ? (
                  <CheckCircle color="success" />
                ) : status.ectaAuditResult === 'FAILED' ? (
                  <ErrorIcon color="error" />
                ) : (
                  <RadioButtonUnchecked color="disabled" />
                )}
              </ListItemIcon>
              <ListItemText
                primary="ECTA Final Audit"
                secondary={status.ectaAuditCompleted && status.ectaAuditDate
                  ? [
                      `${status.ectaAuditResult} on ${new Date(status.ectaAuditDate).toLocaleDateString()}`,
                      status.ectaAuditNotes,
                      ...(status.ectaAuditHistory || []).map((item) =>
                        `${item.result} by ${item.performedBy} on ${new Date(item.createdAt).toLocaleString()}${item.notes ? ` — ${item.notes}` : ''}`
                      ),
                    ].filter(Boolean).join('\n')
                  : 'Awaiting final audit'}
                secondaryTypographyProps={{ sx: { whiteSpace: 'pre-line' } }}
              />
              {!ectaAuditPassed && canManageEctaFinalAudit && (
                <Tooltip
                  title={canCompleteECTAAudit
                    ? status.ectaAuditResult === 'FAILED'
                      ? 'Record a new ECTA final audit decision. The previous failed decision remains in the audit history.'
                      : 'Record the ECTA final audit.'
                    : `Waiting for: ${auditPrerequisiteGaps.join(', ') || 'workflow status to load'}.`}
                >
                  <span>
                    <Button
                      variant="outlined"
                      size="small"
                      disabled={!canCompleteECTAAudit}
                      onClick={() => setAuditDialog(true)}
                    >
                      {status.ectaAuditResult === 'FAILED' ? 'Re-audit' : 'Complete Audit'}
                    </Button>
                  </span>
                </Tooltip>
              )}
            </ListItem>

            <Divider variant="inset" component="li" />

            {/* Contract Closure */}
            <ListItem>
              <ListItemIcon>
                {status.contractClosed ? (
                  <CheckCircle color="success" />
                ) : (
                  <RadioButtonUnchecked color="disabled" />
                )}
              </ListItemIcon>
              <ListItemText
                primary="Contract Closed"
                secondary={status.contractClosed && status.contractClosureDate
                  ? `Closed on ${new Date(status.contractClosureDate).toLocaleDateString()}`
                  : 'Ready for closure when all steps complete'}
              />
              {!status.contractClosed && 
               bankSettlementComplete && 
               status.forexRepatriated &&
               ectaAuditPassed &&
               canManageEctaFinalAudit && (
                <Button
                  variant="contained"
                  size="small"
                  color="primary"
                  onClick={() => setCloseDialog(true)}
                >
                  Close Contract
                </Button>
              )}
            </ListItem>
          </List>
        </CardContent>
      </Card>

      {/* Audit Dialog */}
      <Dialog open={auditDialog} onClose={() => setAuditDialog(false)} maxWidth="sm" fullWidth>
        <DialogTitle>
          Complete ECTA Audit
          <IconButton
            onClick={() => setAuditDialog(false)}
            sx={{ position: 'absolute', right: 8, top: 8 }}
          >
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent>
          <TextField
            fullWidth
            label="Audit Result"
            value={auditForm.auditResult}
            onChange={(e) => setAuditForm({ ...auditForm, auditResult: e.target.value as 'PASSED' | 'FAILED' })}
            margin="normal"
            select
            SelectProps={{ native: true }}
            required
          >
            <option value="PASSED">PASSED</option>
            <option value="FAILED">FAILED</option>
          </TextField>
          <TextField
            fullWidth
            label="Audit Notes"
            value={auditForm.auditNotes}
            onChange={(e) => setAuditForm({ ...auditForm, auditNotes: e.target.value })}
            margin="normal"
            multiline
            rows={4}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAuditDialog(false)}>Cancel</Button>
          <Button onClick={handleRecordAudit} variant="contained" color="primary">
            Complete Audit
          </Button>
        </DialogActions>
      </Dialog>

      {/* Close Contract Dialog */}
      <Dialog open={closeDialog} onClose={() => setCloseDialog(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Close Export Contract</DialogTitle>
        <DialogContent>
          <Alert severity="info" sx={{ mb: 2 }}>
            All post-delivery requirements have been completed. Closing the contract will mark this export transaction as fully complete and update the blockchain.
          </Alert>
          <Typography variant="body2">
            Contract ID: {status.contractId}
          </Typography>
          <Typography variant="body2">
            Shipment ID: {status.shipmentId}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCloseDialog(false)}>Cancel</Button>
          <Button onClick={handleCloseContract} variant="contained" color="primary">
            Close Contract
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default PostDeliveryWorkflowPanel;
