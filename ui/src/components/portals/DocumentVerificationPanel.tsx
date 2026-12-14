/**
 * Document Verification Panel for Bank Portal
 * Allows banks to review and verify submitted payment documents
 * UCP 600 Article 14 Compliance: 5 banking days for document examination
 */

import React, { useState, useEffect, useMemo } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Box,
  Typography,
  Grid,
  Card,
  CardContent,
  Checkbox,
  FormControlLabel,
  TextField,
  Alert,
  Chip,
  IconButton,
  Tooltip,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Divider,
  Paper,
  LinearProgress,
  CircularProgress,
} from '@mui/material';
import { PendingClockButton as Button } from '@/components/common/PendingClockButton';
import {
  CheckCircle,
  Cancel,
  Visibility,
  Description,
  Warning,
  Info,
  AccessTime,
  Download,
  Comment,
} from '@mui/icons-material';
import { downloadDocument, getDocumentMetadata, viewDocument } from '@/utils/documentHelpers';
import { apiFetch } from '@/config/api.config';

const getSubmittedPaymentDocumentIds = (paymentData: any): string[] => {
  const candidates = [
    paymentData?.documents,
    paymentData?.Documents,
    paymentData?.documentIds,
    paymentData?.documentIDs,
    paymentData?.ledgerDocuments,
  ];
  let raw = candidates.find((value) => Array.isArray(value) && value.length > 0)
    ?? candidates.find((value) => typeof value === 'string' && value.trim() !== '')
    ?? candidates.find((value) => Array.isArray(value))
    ?? candidates.find((value) => value !== undefined && value !== null);

  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = [raw];
    }
  }

  if (!Array.isArray(raw)) return [];
  return Array.from(new Set(raw.map((document: any) => {
    if (typeof document === 'string') {
      const value = document.trim();
      try {
        const parsed = JSON.parse(value);
        if (parsed && typeof parsed === 'object') {
          return String(parsed.documentId || parsed.documentID || parsed.document_id || parsed.id || '').trim();
        }
      } catch { /* a plain ledger document ID */ }
      return value;
    }
    return String(document?.documentId || document?.documentID || document?.document_id || document?.id || '').trim();
  }).filter(Boolean)));
};

const issuedRecordType = (documentId: string): string | null => {
  if (/^CERT/i.test(documentId)) return 'ECTA inspection certificate';
  if (/^PERMIT/i.test(documentId)) return 'ECTA export permit';
  if (/^CD-/i.test(documentId)) return 'Customs declaration';
  return null;
};

interface DocumentVerificationPanelProps {
  open: boolean;
  paymentId: string;
  paymentData: any;
  onClose: () => void;
  onVerify: (approved: boolean, comments: string, checklist: DocumentChecklist) => Promise<void>;
}

interface DocumentChecklist {
  billOfLading: boolean;
  commercialInvoice: boolean;
  packingList: boolean;
  certificateOfOrigin: boolean;
  insuranceCertificate: boolean;
  inspectionCertificate: boolean;
  phytosanitaryCertificate: boolean;
  customsDeclaration: boolean;
  exportPermit: boolean;
  eudrStatement: boolean;
  [key: string]: boolean;
}

export const DocumentVerificationPanel: React.FC<DocumentVerificationPanelProps> = ({
  open,
  paymentId,
  paymentData,
  onClose,
  onVerify,
}) => {
  const [checklist, setChecklist] = useState<DocumentChecklist>({
    billOfLading: false,
    commercialInvoice: false,
    packingList: false,
    certificateOfOrigin: false,
    insuranceCertificate: false,
    inspectionCertificate: false,
    phytosanitaryCertificate: false,
    customsDeclaration: false,
    exportPermit: false,
    eudrStatement: false,
  });

  const [comments, setComments] = useState('');
  const [discrepancies, setDiscrepancies] = useState<string[]>([]);
  const [verifying, setVerifying] = useState(false);
  const [examinationDaysRemaining, setExaminationDaysRemaining] = useState(5);
  const [submittedDocuments, setSubmittedDocuments] = useState<any[]>([]);
  const [loadingSubmittedDocuments, setLoadingSubmittedDocuments] = useState(false);
  const [loadingPaymentData, setLoadingPaymentData] = useState(false);
  const [loadedPaymentData, setLoadedPaymentData] = useState<any>(null);
  const [paymentDataSource, setPaymentDataSource] = useState<'blockchain' | 'database' | 'loading' | 'error' | null>(null);
  const [paymentLoadError, setPaymentLoadError] = useState('');

  useEffect(() => {
    if (!open || !paymentId) return;
    let cancelled = false;
    setLoadedPaymentData(null);
    setPaymentDataSource('loading');
    setPaymentLoadError('');
    setLoadingPaymentData(true);

    const token = localStorage.getItem('authToken');
    apiFetch(`/payments/${encodeURIComponent(paymentId)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    }).then(async (response) => {
      const result = await response.json();
      if (!response.ok || !result?.success || !result?.data) {
        throw new Error(result?.error?.message || `Could not load payment evidence (${response.status}).`);
      }
      if (!cancelled) {
        setLoadedPaymentData(result.data);
        setPaymentDataSource(result.source === 'blockchain' ? 'blockchain' : 'database');
      }
    }).catch((error: any) => {
      if (!cancelled) {
        setPaymentDataSource('error');
        setPaymentLoadError(error?.message || 'Could not confirm submitted files from the ledger.');
      }
    }).finally(() => {
      if (!cancelled) setLoadingPaymentData(false);
    });

    return () => { cancelled = true; };
  }, [open, paymentId]);

  const reviewPaymentData = loadedPaymentData || paymentData;

  const submittedDocumentIds = useMemo(
    () => getSubmittedPaymentDocumentIds(reviewPaymentData),
    [paymentDataSource, reviewPaymentData],
  );
  const paymentStatus = String(reviewPaymentData?.status || reviewPaymentData?.Status || '').toUpperCase();
  const readOnly = paymentStatus !== 'DOCUMENTS_SUBMITTED';
  const rejected = paymentStatus === 'REJECTED';
  const hasConfirmedDocumentLinks = paymentDataSource === 'blockchain' ||
    (paymentDataSource === 'database' && reviewPaymentData?.documentEvidenceSource === 'SUBMISSION_AUDIT');
  const canReviewDocuments = hasConfirmedDocumentLinks && submittedDocumentIds.length > 0 && !loadingPaymentData && !loadingSubmittedDocuments;

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    setChecklist({
      billOfLading: false,
      commercialInvoice: false,
      packingList: false,
      certificateOfOrigin: false,
      insuranceCertificate: false,
      inspectionCertificate: false,
      phytosanitaryCertificate: false,
      customsDeclaration: false,
      exportPermit: false,
      eudrStatement: false,
    });
    setComments(readOnly ? String(reviewPaymentData?.comments || reviewPaymentData?.Comments || '') : '');
    setDiscrepancies([]);

    if (submittedDocumentIds.length === 0) {
      setSubmittedDocuments([]);
      setLoadingSubmittedDocuments(false);
      return;
    }

    setLoadingSubmittedDocuments(true);
    setSubmittedDocuments([]);
    Promise.all(submittedDocumentIds.map(async (documentId) => {
      try {
        const metadata = await getDocumentMetadata(documentId);
        return {
          documentId,
          fileName: metadata.file_name || metadata.fileName || metadata.document_name || documentId,
          documentType: metadata.document_type || metadata.documentType || 'Uploaded document',
          status: metadata.status || 'Registered',
          metadataAvailable: true,
        };
      } catch {
        // ECTA certificates, export permits, and cleared declarations can be
        // submitted as issued workflow records without a separate uploaded PDF.
        const recordType = issuedRecordType(documentId);
        return {
          documentId,
          fileName: recordType ? `${recordType} ${documentId}` : documentId,
          documentType: recordType || 'Uploaded document',
          status: recordType ? 'Issued record' : 'File metadata unavailable',
          metadataAvailable: false,
          workflowRecord: Boolean(recordType),
        };
      }
    })).then((documents) => {
      if (!cancelled) setSubmittedDocuments(documents);
    }).finally(() => {
      if (!cancelled) setLoadingSubmittedDocuments(false);
    });

    return () => { cancelled = true; };
  }, [open, paymentId, submittedDocumentIds, readOnly, reviewPaymentData, paymentDataSource]);

  useEffect(() => {
    if (reviewPaymentData && (reviewPaymentData.submittedDate || reviewPaymentData.documentsSubmittedAt || reviewPaymentData.DocumentsSubmittedAt)) {
      // Calculate days remaining for document examination (UCP 600: 5 banking days)
      const submitted = new Date(reviewPaymentData.submittedDate || reviewPaymentData.documentsSubmittedAt || reviewPaymentData.DocumentsSubmittedAt);
      const now = new Date();
      const daysPassed = Math.floor((now.getTime() - submitted.getTime()) / (1000 * 60 * 60 * 24));
      setExaminationDaysRemaining(Math.max(0, 5 - daysPassed));
    }
  }, [reviewPaymentData]);

  const buyerCountry = String(reviewPaymentData?.buyerCountry || reviewPaymentData?.buyer_country || '').trim().toUpperCase();
  const euCountries = new Set([
    'AUSTRIA', 'BELGIUM', 'BULGARIA', 'CROATIA', 'CYPRUS', 'CZECHIA', 'CZECH REPUBLIC',
    'DENMARK', 'ESTONIA', 'FINLAND', 'FRANCE', 'GERMANY', 'GREECE', 'HUNGARY', 'IRELAND',
    'ITALY', 'LATVIA', 'LITHUANIA', 'LUXEMBOURG', 'MALTA', 'NETHERLANDS', 'POLAND',
    'PORTUGAL', 'ROMANIA', 'SLOVAKIA', 'SLOVENIA', 'SPAIN', 'SWEDEN',
  ]);
  const incoterm = String(reviewPaymentData?.incoterm || reviewPaymentData?.Incoterm || '').trim().toUpperCase();
  const insuranceRequired = /\b(CIF|CIP)\b/.test(incoterm);
  const eudrRequired = euCountries.has(buyerCountry);

  // Keep the officer checklist in step with PAYMENT_RELEASE on the server.
  // The server remains authoritative and revalidates the linked records on
  // approval; these checks prevent a false-ready UI state.
  const requiredDocuments = [
    { key: 'billOfLading', label: 'Bill of Lading (B/L)', icon: <Description />, required: true },
    { key: 'commercialInvoice', label: 'Commercial Invoice', icon: <Description />, required: true },
    { key: 'packingList', label: 'Packing List', icon: <Description />, required: true },
    { key: 'certificateOfOrigin', label: 'Certificate of Origin', icon: <Description />, required: true },
    { key: 'inspectionCertificate', label: 'Quality Inspection Certificate', icon: <Description />, required: true },
    { key: 'phytosanitaryCertificate', label: 'Phytosanitary Certificate', icon: <Description />, required: true },
    { key: 'customsDeclaration', label: 'Customs Declaration / Clearance', icon: <Description />, required: true },
    { key: 'exportPermit', label: 'ECTA Export Permit', icon: <Description />, required: true },
    ...(insuranceRequired
      ? [{ key: 'insuranceCertificate', label: 'Insurance Certificate (CIF/CIP)', icon: <Description />, required: true }]
      : []),
    ...(eudrRequired
      ? [{ key: 'eudrStatement', label: 'EUDR Due Diligence Statement', icon: <Description />, required: true }]
      : []),
  ];

  const handleCheckboxChange = (key: string) => {
    setChecklist({ ...checklist, [key]: !checklist[key] });
  };

  const addDiscrepancy = (discrepancy: string) => {
    if (discrepancy && !discrepancies.includes(discrepancy)) {
      setDiscrepancies([...discrepancies, discrepancy]);
    }
  };

  const removeDiscrepancy = (index: number) => {
    setDiscrepancies(discrepancies.filter((_, i) => i !== index));
  };

  const allRequiredChecked = requiredDocuments
    .filter(doc => doc.required)
    .every(doc => checklist[doc.key]);

  const completionPercentage = requiredDocuments.length === 0
    ? 0
    : Math.round((requiredDocuments.filter((doc) => checklist[doc.key]).length / requiredDocuments.length) * 100);

  const handleApprove = async () => {
    if (!allRequiredChecked) {
      alert('All required documents must be checked before approval');
      return;
    }

    setVerifying(true);
    try {
      await onVerify(true, comments || 'Documents verified and compliant with LC terms', checklist);
    } finally {
      setVerifying(false);
    }
  };

  const handleReject = async () => {
    if (discrepancies.length === 0 && !comments) {
      alert('Please specify discrepancies or comments for rejection');
      return;
    }

    const rejectionComments = discrepancies.length > 0
      ? `DISCREPANCIES FOUND:\n${discrepancies.map((d, i) => `${i + 1}. ${d}`).join('\n')}\n\nComments: ${comments}`
      : comments;

    setVerifying(true);
    try {
      await onVerify(false, rejectionComments, checklist);
    } finally {
      setVerifying(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="lg" fullWidth>
      <DialogTitle>
        <Box display="flex" alignItems="center" justifyContent="space-between">
          <Box display="flex" alignItems="center">
            <Description sx={{ mr: 1, color: 'primary.main' }} />
            Document Verification - {paymentId}
          </Box>
          {examinationDaysRemaining <= 2 && (
            <Chip
              icon={<AccessTime />}
              label={`${examinationDaysRemaining} days remaining`}
              color={examinationDaysRemaining === 0 ? 'error' : 'warning'}
              size="small"
            />
          )}
        </Box>
      </DialogTitle>

      <DialogContent>
        {loadingPaymentData && (
          <Alert severity="info" sx={{ mb: 2 }} icon={<CircularProgress size={18} />}>
            Refreshing the payment record from the ledger to load the submitted document IDs.
          </Alert>
        )}
        {!loadingPaymentData && paymentDataSource === 'error' && (
          <Alert severity="error" sx={{ mb: 2 }}>
            The ledger payment record could not be loaded, so the submitted documents cannot be confirmed. {paymentLoadError}
          </Alert>
        )}
        {!loadingPaymentData && paymentDataSource === 'database' && reviewPaymentData?.documentEvidenceSource === 'SUBMISSION_AUDIT' && (
          <Alert severity="info" sx={{ mb: 2 }}>
            The payment row came from the database mirror. The submitted IDs below were recovered from its payment-submission audit entry; approval or rejection will still be validated and committed against the ledger.
          </Alert>
        )}
        {!loadingPaymentData && paymentDataSource === 'database' && reviewPaymentData?.documentEvidenceSource !== 'SUBMISSION_AUDIT' && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            This payment could only be loaded from the database mirror, and no submitted document IDs were recovered. The bank cannot review or approve this submission until its document links are restored.
          </Alert>
        )}
        {!loadingPaymentData && paymentDataSource === 'blockchain' && submittedDocumentIds.length === 0 && (
          <Alert severity="error" sx={{ mb: 2 }}>
            The payment is marked {paymentStatus || 'submitted'}, but the ledger has no submitted document IDs. Review is blocked until the document submission is correctly linked to this payment.
          </Alert>
        )}
        {!readOnly && (reviewPaymentData?.documentRejectionReason || reviewPaymentData?.DocumentRejectionReason) && (
          <Alert severity="warning" sx={{ mb: 3 }}>
            <Typography variant="body2" fontWeight={600}>Previous rejection reason</Typography>
            <Typography variant="body2">{reviewPaymentData.documentRejectionReason || reviewPaymentData.DocumentRejectionReason}</Typography>
          </Alert>
        )}
        {readOnly && (
          <Alert severity={rejected ? 'warning' : 'success'} sx={{ mb: 3 }}>
            <Typography variant="body2" fontWeight={600}>
              Payment document review status: {paymentStatus || 'Completed'}
            </Typography>
            {(reviewPaymentData?.verifiedBy || reviewPaymentData?.VerifiedBy) && (
              <Typography variant="body2">Reviewed by: {reviewPaymentData.verifiedBy || reviewPaymentData.VerifiedBy}</Typography>
            )}
            {(reviewPaymentData?.comments || reviewPaymentData?.Comments) && (
              <Typography variant="body2">Review notes: {reviewPaymentData.comments || reviewPaymentData.Comments}</Typography>
            )}
            <Typography variant="caption" display="block" sx={{ mt: 0.5 }}>
              The ledger stores the overall decision and review notes; it does not store per-document checkbox selections.
            </Typography>
          </Alert>
        )}

        {/* UCP 600 Article 14 Notice */}
        <Alert severity="info" icon={<Info />} sx={{ mb: 3 }}>
          <Typography variant="body2" fontWeight={600}>
            UCP 600 Article 14: Document Examination
          </Typography>
          <Typography variant="caption">
            Banks have a maximum of 5 banking days following presentation to examine documents and determine compliance.
            If discrepant, provide detailed notice specifying all discrepancies.
          </Typography>
        </Alert>

        {/* Progress Bar */}
        {!readOnly && <Box sx={{ mb: 3 }}>
          <Box display="flex" justifyContent="space-between" alignItems="center" mb={1}>
            <Typography variant="body2" color="text.secondary">
              Verification Progress
            </Typography>
            <Typography variant="body2" fontWeight={600}>
              {completionPercentage}%
            </Typography>
          </Box>
          <LinearProgress variant="determinate" value={completionPercentage} sx={{ height: 8, borderRadius: 1 }} />
        </Box>}

        <Grid container spacing={3}>
          {/* Document Checklist */}
          <Grid item xs={12} md={6}>
            <Card variant="outlined">
              <CardContent>
                <Typography variant="h6" gutterBottom>
                  Document Checklist
                </Typography>
                {readOnly ? (
                  <Alert severity={rejected ? 'warning' : 'success'}>
                    {rejected
                      ? 'These submitted documents were rejected. Review the recorded notes above.'
                      : 'These submitted documents were verified. The submitted files and issued records remain available below.'}
                  </Alert>
                ) : <List dense>
                  {requiredDocuments.map((doc, index) => (
                    <React.Fragment key={doc.key}>
                      <ListItem>
                        <ListItemIcon>{doc.icon}</ListItemIcon>
                        <ListItemText
                          primary={
                            <Box display="flex" alignItems="center">
                              {doc.label}
                              {doc.required && (
                                <Chip label="Required" size="small" color="error" sx={{ ml: 1, height: 20 }} />
                              )}
                            </Box>
                          }
                        />
                        <FormControlLabel
                          control={
                            <Checkbox
                              checked={checklist[doc.key]}
                              onChange={() => handleCheckboxChange(doc.key)}
                              color="primary"
                            />
                          }
                          label={checklist[doc.key] ? 'Verified' : 'Pending'}
                        />
                      </ListItem>
                      {index < requiredDocuments.length - 1 && <Divider />}
                    </React.Fragment>
                  ))}
                </List>}
              </CardContent>
            </Card>
          </Grid>

          {/* Payment Details */}
          <Grid item xs={12} md={6}>
            <Card variant="outlined">
              <CardContent>
                <Typography variant="h6" gutterBottom>
                  Payment Details
                </Typography>
                <Grid container spacing={2}>
                  <Grid item xs={6}>
                    <Typography variant="caption" color="text.secondary">
                      Payment ID
                    </Typography>
                    <Typography variant="body2" fontWeight={600}>
                      {paymentId}
                    </Typography>
                  </Grid>
                  <Grid item xs={6}>
                    <Typography variant="caption" color="text.secondary">
                      Payment Method
                    </Typography>
                    <Chip
                      label={reviewPaymentData?.paymentMethod || 'LC'}
                      size="small"
                      color="primary"
                      sx={{ mt: 0.5 }}
                    />
                  </Grid>
                  <Grid item xs={6}>
                    <Typography variant="caption" color="text.secondary">
                      Amount
                    </Typography>
                    <Typography variant="body2" fontWeight={600}>
                      ${(Number(reviewPaymentData?.amount ?? reviewPaymentData?.Amount) || 0).toLocaleString()} {reviewPaymentData?.currency || reviewPaymentData?.Currency}
                    </Typography>
                  </Grid>
                  <Grid item xs={6}>
                    <Typography variant="caption" color="text.secondary">
                      Exporter
                    </Typography>
                    <Typography variant="body2">
                      {reviewPaymentData?.exporterId || reviewPaymentData?.ExporterID}
                    </Typography>
                  </Grid>
                  <Grid item xs={12}>
                    <Typography variant="caption" color="text.secondary">
                      Documents Submitted
                    </Typography>
                    <Box display="flex" flexWrap="wrap" gap={0.5} mt={0.5}>
                      {loadingSubmittedDocuments ? <CircularProgress size={18} /> : submittedDocuments.map((doc: any) => (
                        <Chip key={doc.documentId} label={doc.documentType || doc.fileName} size="small" variant="outlined" />
                      ))}
                    </Box>
                  </Grid>
                </Grid>
              </CardContent>
            </Card>

            {/* Submitted Documents */}
            <Card variant="outlined" sx={{ mt: 2 }}>
              <CardContent>
                <Typography variant="h6" gutterBottom>
                  Submitted Documents ({submittedDocumentIds.length})
                </Typography>
                {loadingSubmittedDocuments ? (
                  <Box display="flex" alignItems="center" gap={1} py={2}>
                    <CircularProgress size={20} />
                    <Typography variant="body2">Loading submitted files and issued records…</Typography>
                  </Box>
                ) : submittedDocuments.length > 0 ? (
                  <List dense>
                    {submittedDocuments.map((doc: any) => (
                      <ListItem key={doc.documentId}>
                        <ListItemIcon>
                          <Description color="action" />
                        </ListItemIcon>
                        <ListItemText
                          primary={doc.fileName}
                          secondary={`${doc.documentType} · ${doc.status} · ID ${doc.documentId}`}
                        />
                        {doc.metadataAvailable ? (
                          <>
                            <Tooltip title="View Document">
                              <IconButton size="small" color="primary" onClick={() => viewDocument(doc.documentId)}>
                                <Visibility />
                              </IconButton>
                            </Tooltip>
                            <Tooltip title="Download">
                              <IconButton size="small" color="default" onClick={() => downloadDocument(doc.documentId)}>
                                <Download />
                              </IconButton>
                            </Tooltip>
                          </>
                        ) : (
                          <Chip
                            size="small"
                            variant="outlined"
                            color={doc.workflowRecord ? 'info' : 'warning'}
                            label={doc.workflowRecord ? 'Issued record' : 'Metadata unavailable'}
                          />
                        )}
                      </ListItem>
                    ))}
                  </List>
                ) : (
                  <Alert severity="warning">No document IDs were returned with this payment submission.</Alert>
                )}
              </CardContent>
            </Card>
          </Grid>

          {/* Discrepancies */}
          {!readOnly && <Grid item xs={12}>
            <Card variant="outlined">
              <CardContent>
                <Typography variant="h6" gutterBottom>
                  <Warning sx={{ mr: 1, verticalAlign: 'middle', color: 'warning.main' }} />
                  Document Discrepancies (UCP 600 Article 16)
                </Typography>
                <Typography variant="caption" color="text.secondary" display="block" mb={2}>
                  Specify all discrepancies if documents do not comply with LC terms
                </Typography>

                <Box display="flex" gap={1} mb={2}>
                  <TextField
                    fullWidth
                    size="small"
                    placeholder="Type discrepancy and press Enter"
                    onKeyPress={(e) => {
                      if (e.key === 'Enter') {
                        addDiscrepancy((e.target as HTMLInputElement).value);
                        (e.target as HTMLInputElement).value = '';
                      }
                    }}
                  />
                </Box>

                <Paper variant="outlined" sx={{ p: 2, minHeight: 100, maxHeight: 200, overflowY: 'auto' }}>
                  {discrepancies.length === 0 ? (
                    <Typography variant="body2" color="text.secondary" textAlign="center">
                      No discrepancies noted
                    </Typography>
                  ) : (
                    <List dense>
                      {discrepancies.map((disc, index) => (
                        <ListItem
                          key={index}
                          secondaryAction={
                            <IconButton edge="end" size="small" onClick={() => removeDiscrepancy(index)}>
                              <Cancel />
                            </IconButton>
                          }
                        >
                          <ListItemIcon>
                            <Warning color="warning" />
                          </ListItemIcon>
                          <ListItemText primary={`${index + 1}. ${disc}`} />
                        </ListItem>
                      ))}
                    </List>
                  )}
                </Paper>
              </CardContent>
            </Card>
          </Grid>}

          {/* Comments */}
          <Grid item xs={12}>
            <TextField
              fullWidth
              multiline
              rows={4}
              label="Verification Comments"
              placeholder="Enter detailed comments about document examination..."
              value={comments}
              onChange={(e) => setComments(e.target.value)}
              disabled={readOnly}
              helperText="Provide detailed explanation of verification outcome"
            />
          </Grid>
        </Grid>
      </DialogContent>

      <DialogActions sx={{ px: 2, py: 1.25, bgcolor: '#f5f5f5', borderTop: '1px solid #e0e0e0', gap: 0.75, '& .MuiButton-root': { minHeight: 32, textTransform: 'none' } }}>
        <Box display="flex" justifyContent="space-between" width="100%">
          <Button onClick={onClose} disabled={verifying}>
            {readOnly ? 'Close' : 'Cancel'}
          </Button>
          {!readOnly && <Box display="flex" gap={1}>
            <Button
              variant="outlined"
              color="error"
              startIcon={<Cancel />}
              onClick={handleReject}
              disabled={verifying || !canReviewDocuments}
            >
              Reject (Discrepant)
            </Button>
            <Button
              variant="contained"
              color="success"
              startIcon={<CheckCircle />}
              onClick={handleApprove}
              disabled={!allRequiredChecked || verifying || !canReviewDocuments}
            >
              Approve (Compliant)
            </Button>
          </Box>}
        </Box>
      </DialogActions>
    </Dialog>
  );
};

export default DocumentVerificationPanel;
