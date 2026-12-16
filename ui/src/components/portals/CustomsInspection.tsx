// Customs Quality Inspection Monitoring Component
// Shows quality inspections relevant to customs clearance
import React, { useState, useEffect } from 'react';
import {
  Box,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  Button,
  Dialog,
  TablePagination,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Alert,
  Snackbar,
  Chip,
  MenuItem,
  FormControl,
  InputLabel,
  Select,
  Grid,
  Typography,
} from '@mui/material';
import { Assignment, CheckCircle, Visibility } from '@mui/icons-material';
import { AnimatedButton, StatusChip, StatusType } from '@/components/modern';
import { NotificationDialog } from '@/components/common/NotificationDialog';
import { useNotification } from '@/hooks/useNotification';
import api from '@/utils/api';
import { apiFetch } from '@/config/api.config';
import { usePortalLiveRefresh, type LiveNotificationRow } from '@/utils/useLiveNotifications';
import logger from '../../utils/logger';


interface QualityInspection {
  inspectionId: string;
  shipmentId: string;
  exporterId: string;
  contractId: string;
  status: string;
  inspectorName?: string;
  certificateNo?: string;
  // The list endpoint returns both names for the same PG column;
  // the by-shipment endpoint returns only certificationNumber.
  certificationNumber?: string;
  exportPermitNo?: string;
  requestDate?: string;
  approvalDate?: string;
  inspectionDate?: string;
  classification?: string;
  grade?: string;
  qualityGrade?: string;
  cuppingGrade?: string;
  totalScore?: number;
  remarks?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface CustomsInspectionProps {
  onCreateDeclaration?: (shipmentId: string, inspectionId: string) => void;
}

export const CustomsInspection: React.FC<CustomsInspectionProps> = ({ onCreateDeclaration }) => {
  const [inspections, setInspections] = useState<QualityInspection[]>([]);
  const [loading, setLoading] = useState(false);
  const [detailsDialogOpen, setDetailsDialogOpen] = useState(false);
  const [selectedInspection, setSelectedInspection] = useState<QualityInspection | null>(null);
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const { notification, showSuccess, showError, closeNotification } = useNotification();

  useEffect(() => {
    loadInspections();
  }, []);

  const loadInspections = async () => {
    setLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      if (!token) {
        logger.debug('[CUSTOMS-INSPECTIONS] No auth token');
        setLoading(false);
        return;
      }

      // Load all quality inspections from blockchain
      const response = await apiFetch('/quality/inspections', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      
      const result = await response.json();
      
      if (result.success && result.data) {
        // GET /quality/inspections returns { data: { inspections: [...] } }
        // (quality.ts list normaliser), not a bare array — the old code
        // called result.data.filter on the wrapper object, which threw and
        // left this list permanently empty.
        const inspectionsList: any[] = Array.isArray(result.data)
          ? result.data
          : (result.data.inspections || []);
        logger.debug(`[CUSTOMS-INSPECTIONS] Loaded ${inspectionsList.length} quality inspections`);
        logger.debug('[CUSTOMS-INSPECTIONS] Sample inspection data:', inspectionsList[0]);
        logger.debug('[CUSTOMS-INSPECTIONS] Fields:', Object.keys(inspectionsList[0] || {}));
        
        // Load existing declarations to filter out inspections that already have declarations
        let existingDeclarationShipments: Set<string> = new Set();
        try {
          const declResponse = await apiFetch('/customs/declarations', {
            headers: { 'Authorization': `Bearer ${token}` }
          });
          const declResult = await declResponse.json();
          
          if (declResult.success && declResult.data) {
            existingDeclarationShipments = new Set(
              declResult.data.map((d: any) => d.shipmentId || d.ShipmentID || d.shipmentID || '')
            );
            logger.debug(`[CUSTOMS-INSPECTIONS] Found ${existingDeclarationShipments.size} shipments with existing declarations`);
          }
        } catch (error) {
          logger.warn('[CUSTOMS-INSPECTIONS] Could not load existing declarations:', error);
        }
        
        // Filter to only show APPROVED inspections with export permits that DON'T have declarations yet
        const permitReady = inspectionsList.filter((insp: any) => {
          const status = (insp.status || insp.Status || '').toString().toUpperCase();
          // The list endpoint maps exportPermitNo from export_permit_no,
          // a column no API route ever writes — the issue-permit route
          // (quality.ts) only appends "EXPORT PERMIT ISSUED: <num> by …"
          // to remarks and flips status to PERMIT_ISSUED. Recover the
          // number from remarks when the column is empty so a
          // permit-issued inspection is not filtered out as permit-less.
          let permitNo = (insp.exportPermitNo || insp.ExportPermitNo || insp.exportPermit || '').toString();
          if (!permitNo) {
            const remarks = (insp.remarks || insp.Remarks || '').toString();
            const permitMatch = remarks.match(/EXPORT PERMIT ISSUED:\s*(\S+)/i);
            if (permitMatch) permitNo = permitMatch[1];
          }
          // The list endpoint returns both `certificateNo` and
          // `certificationNumber` (same PG column); the by-shipment
          // endpoint returns only `certificationNumber`. Accept both.
          const certificateNo = (insp.certificationNumber || insp.certificateNo || insp.CertificateNo || insp.certificate || '').toString();
          const shipmentId = (insp.shipmentId || insp.ShipmentID || '').toString();
          
          // Check approval by status OR by having both certificate and permit
          // PERMIT_ISSUED is the status the issue-permit route sets after
          // an APPROVED inspection with a certificate receives its permit,
          // so it implies both approval and a permit (the number itself is
          // recovered from remarks above when the column is empty).
          const statusApproved = status === 'APPROVED' || status === 'QUALITY_APPROVED' || status === 'PERMIT_ISSUED';
          const hasCertificate = certificateNo && certificateNo.trim() !== '' && certificateNo.toUpperCase() !== 'N/A';
          const hasPermit = (permitNo && permitNo.trim() !== '' && permitNo.toUpperCase() !== 'NOT ISSUED' && permitNo.toUpperCase() !== 'N/A') || status === 'PERMIT_ISSUED';
          
          // If both certificate and permit exist, inspection is approved (regardless of status field)
          const isApprovedByDocuments = hasCertificate && hasPermit;
          const isApproved = statusApproved || isApprovedByDocuments;
          
          // Check if declaration already exists for this shipment
          const hasDeclaration = existingDeclarationShipments.has(shipmentId);
          
          // Debug logging for filtering
          if (hasDeclaration) {
            logger.debug(`[CUSTOMS-INSPECTIONS] ✅ Declaration exists for ${shipmentId} (inspection ${insp.inspectionId || insp.InspectionID}) - moving to workflow tabs`);
          } else if (!isApproved || !hasPermit) {
            logger.debug(`[CUSTOMS-INSPECTIONS] ❌ Filtered out inspection ${insp.inspectionId || insp.InspectionID}: status=${status}, statusApproved=${statusApproved}, certificate=${certificateNo}, permit=${permitNo}, isApprovedByDocs=${isApprovedByDocuments}`);
          }
          
          // Show ONLY inspections that are approved with permits AND don't have declarations yet
          return isApproved && hasPermit && !hasDeclaration;
        });
        
        logger.debug(`[CUSTOMS-INSPECTIONS] Filtered to ${permitReady.length} permit-ready inspections WITHOUT declarations`);
        
        // ENRICHMENT: Fetch shipment and exporter details for each inspection
        const enrichmentPromises = permitReady.map(async (insp: any) => {
          const baseInspection = { ...insp };
          // Handle both camelCase and snake_case from API
          const shipmentId = baseInspection.shipmentId || baseInspection.shipment_id || baseInspection.ShipmentID || '';
          
          if (shipmentId && shipmentId.trim() !== '') {
            try {
              // Fetch shipment details
              const shipmentResponse = await apiFetch(`/shipments/${shipmentId}`, {
                headers: { 'Authorization': `Bearer ${token}` }
              }).catch(() => null);
              
              if (shipmentResponse && shipmentResponse.ok) {
                const shipmentResult = await shipmentResponse.json();
                
                if (shipmentResult.success && shipmentResult.data) {
                  const shipment = shipmentResult.data;
                  logger.debug(`[CUSTOMS-INSPECTIONS] ✅ Enriching inspection with shipment ${shipmentId}`);
                  
                  // Enrich with shipment data (support both naming conventions)
                  baseInspection.shipmentId = shipmentId;
                  baseInspection.shipment_id = shipmentId;
                  baseInspection.exporterId = shipment.exporterId || shipment.exporter_id || shipment.ExporterID || baseInspection.exporterId || baseInspection.exporter_id || '';
                  baseInspection.exporter_id = baseInspection.exporterId;
                  baseInspection.contractId = shipment.contractId || shipment.contract_id || shipment.ContractID || baseInspection.contractId || baseInspection.contract_id || '';
                  baseInspection.contract_id = baseInspection.contractId;
                  
                  // Fetch exporter details if we have exporterId
                  const exporterId = baseInspection.exporterId || baseInspection.exporter_id;
                  if (exporterId && exporterId.trim() !== '') {
                    try {
                      const exporterResponse = await apiFetch(`/exporters/${exporterId}`, {
                        headers: { 'Authorization': `Bearer ${token}` }
                      }).catch(() => null);
                      
                      if (exporterResponse && exporterResponse.ok) {
                        const exporterResult = await exporterResponse.json();
                        if (exporterResult.success && exporterResult.data) {
                          const exporter = exporterResult.data;
                          baseInspection.exporterName = exporter.companyName || exporter.company_name || exporterId;
                        }
                      }
                    } catch {
                      // Silently skip exporter enrichment errors
                    }
                  }
                }
              }
            } catch {
              // Silently skip enrichment errors
            }
          }
          
          return baseInspection;
        });
        
        const enrichedInspections = await Promise.all(enrichmentPromises);
        setInspections(enrichedInspections);
        logger.debug(`[CUSTOMS-INSPECTIONS] ${enrichedInspections.length} inspections enriched with shipment/exporter data`);
      } else {
        logger.debug('[CUSTOMS-INSPECTIONS] No inspections found or query failed');
        setInspections([]);
      }
    } catch (error) {
      logger.error('[CUSTOMS-INSPECTIONS] Failed to load inspections:', error);
      setInspections([]);
      showError(
        'Failed to Load Inspections',
        'Unable to retrieve quality inspection records',
        'Please check your connection and try again'
      );
    } finally {
      setLoading(false);
    }
  };

  // A permit-ready item may become stale when the permit workflow
  // auto-submits its customs declaration. Refresh this queue on that
  // event so the same shipment cannot be offered for manual submission.
  usePortalLiveRefresh({
    refetch: () => { void loadInspections(); },
    isRelevant: (row: LiveNotificationRow) => ['customs_submitted', 'permit_issued'].includes(row.type),
  });

  const getInspectionId = (inspection: QualityInspection) => {
    return inspection.inspectionId || (inspection as any).inspection_id || '';
  };

  const getShipmentId = (inspection: QualityInspection) => {
    return inspection.shipmentId || (inspection as any).shipment_id || 'N/A';
  };

  const getExporterId = (inspection: QualityInspection) => {
    // Return enriched exporter name if available, otherwise fall back to ID
    return (inspection as any).exporterName || inspection.exporterId || (inspection as any).exporter_id || 'N/A';
  };

  const getStatus = (inspection: QualityInspection) => {
    return inspection.status || 'UNKNOWN';
  };

  const getCertificateNo = (inspection: QualityInspection) => {
    return inspection.certificationNumber || (inspection as any).certification_number || inspection.certificateNo || 'N/A';
  };

  const getCupQualityScores = (inspection: QualityInspection): Record<string, unknown> => {
    const row = inspection as any;
    const value = row.cupQualityScores ?? row.cup_quality_scores ?? row.cupQuality ?? row.cup_quality;
    if (value && typeof value === 'object') return value;
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch {
        return {};
      }
    }
    return {};
  };

  const getTotalScore = (inspection: QualityInspection): number | null => {
    const row = inspection as any;
    const directScore = row.totalScore ?? row.total_score ?? row.TotalScore;
    if (directScore !== undefined && directScore !== null && directScore !== '' && Number.isFinite(Number(directScore))) {
      return Number(directScore);
    }

    const scores = getCupQualityScores(inspection);
    const scoreFields = ['fragrance', 'flavor', 'aftertaste', 'acidity', 'body', 'balance', 'uniformity', 'cleanCup', 'sweetness', 'overall'];
    const values = scoreFields.map((field) => scores[field] ?? scores[field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)]);
    if (values.every((value) => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value)))) {
      return values.reduce<number>((sum, value) => sum + Number(value), 0);
    }
    return null;
  };

  const getExportPermitNo = (inspection: QualityInspection) => {
    if (inspection.exportPermitNo) return inspection.exportPermitNo;
    // See the permit-ready filter: the issue-permit route records the
    // number in remarks, not in export_permit_no.
    const permitMatch = (inspection.remarks || '').match(/EXPORT PERMIT ISSUED:\s*(\S+)/i);
    return permitMatch ? permitMatch[1] : 'Not Issued';
  };

  const getInspectorName = (inspection: QualityInspection) => {
    return inspection.inspectorName || (inspection as any).inspector_name || 'N/A';
  };

  const getRequestDate = (inspection: QualityInspection) => {
    const row = inspection as any;
    const date = inspection.inspectionDate || row.inspection_date || inspection.createdAt || row.created_at;
    if (!date) return 'N/A';
    const parsedDate = new Date(date);
    if (!Number.isFinite(parsedDate.getTime())) return String(date);
    return parsedDate.toLocaleDateString('en-US', {
        year: 'numeric', 
        month: 'short', 
        day: 'numeric' 
      });
  };

  const getClassification = (inspection: QualityInspection) => {
    const row = inspection as any;
    const isRecordedValue = (value: unknown) => {
      const text = String(value ?? '').trim();
      return text !== '' && !/^(N\/?A|NOT AVAILABLE|NULL|UNDEFINED)$/i.test(text);
    };
    const classification = [inspection.classification, row.classification].find(isRecordedValue);
    if (classification !== undefined) return String(classification).trim();
    const remarks = String(inspection.remarks || row.remarks || '');
    const match = remarks.match(/(?:^|\n)\s*-?\s*Classification:\s*([^\r\n]+)/i);
    // Older inspection rows have no separate classification column. The
    // quality workflow records the grade in that slot when classification
    // was not supplied, so retain that fallback for those historical rows.
    if (match && isRecordedValue(match[1])) return match[1].trim();
    const grade = [row.grade, inspection.qualityGrade, row.quality_grade].find(isRecordedValue);
    return grade === undefined ? 'N/A' : String(grade).trim();
  };

  const getQualityGrade = (inspection: QualityInspection) => {
    const row = inspection as any;
    return inspection.qualityGrade || row.quality_grade || row.grade || 'N/A';
  };

  const getCuppingGrade = (inspection: QualityInspection) => {
    const row = inspection as any;
    const savedGrade = inspection.cuppingGrade || row.cupping_grade;
    if (savedGrade) return savedGrade;

    const totalScore = getTotalScore(inspection);
    if (totalScore === null) return 'N/A';
    if (totalScore >= 90) return 'Specialty (90+)';
    if (totalScore >= 85) return 'Premium (85-89)';
    if (totalScore >= 80) return 'Q-Grade (80-84)';
    if (totalScore >= 75) return 'Exchange Grade (75-79)';
    return 'Below Standard (<75)';
  };

  const openInspectionDetails = (inspection: QualityInspection) => {
    setSelectedInspection(inspection);
    setDetailsDialogOpen(true);
  };

  return (
    <Box>
      <Alert severity="info" sx={{ mb: 2 }}>
        <Typography variant="body2" fontWeight={600}>Quality Inspection Records</Typography>
        <Typography variant="body2">
          Monitor quality inspections performed by ECTA. Approved inspections with export permits can proceed to customs clearance.
        </Typography>
      </Alert>

      {loading && <Alert severity="info" sx={{ mb: 2 }}>Loading quality inspections...</Alert>}

      {!loading && inspections.length === 0 && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          <Typography variant="body2" fontWeight={600}>No Quality Inspection Records Found</Typography>
          <Typography variant="body2">
            Inspections must be completed by ECTA before customs declarations can be processed.
          </Typography>
          <Typography variant="body2" sx={{ mt: 1 }}>
            <strong>To create inspections:</strong> ECTA Portal → Quality Inspections → Request Inspection
          </Typography>
        </Alert>
      )}

      {!loading && inspections.length > 0 && (
        <>
          <Alert severity="info" sx={{ mb: 2 }}>
            <Typography variant="body2" fontWeight={600}>Inspection Status Legend</Typography>
            <Typography variant="body2" component="div">
              • <strong>PENDING</strong> - Inspection requested, awaiting ECTA to perform tests<br/>
              • <strong>INSPECTED</strong> - Tests completed, awaiting approval<br/>
              • <strong>APPROVED</strong> - Certificate issued, ready for customs<br/>
              • <strong>N/A fields</strong> - Will be filled when ECTA completes the inspection workflow
            </Typography>
          </Alert>

          <TableContainer component={Paper}>
            <Table>
              <TableHead>
                <TableRow>
                  <TableCell>Inspection ID</TableCell>
                  <TableCell>Shipment ID</TableCell>
                  <TableCell>Exporter</TableCell>
                  <TableCell>Classification</TableCell>
                  <TableCell>Certificate</TableCell>
                  <TableCell>Export Permit</TableCell>
                  <TableCell>Status</TableCell>
                  <TableCell>Actions</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {inspections
                  .slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage)
                  .map((inspection) => (
                  <TableRow key={getInspectionId(inspection)}>
                    <TableCell>{getInspectionId(inspection)}</TableCell>
                    <TableCell>{getShipmentId(inspection)}</TableCell>
                    <TableCell>{getExporterId(inspection)}</TableCell>
                    <TableCell>
                      <Chip 
                        label={getClassification(inspection)} 
                        size="small" 
                        color="primary" 
                        variant="outlined"
                      />
                    </TableCell>
                    <TableCell>{getCertificateNo(inspection)}</TableCell>
                    <TableCell>
                      {getExportPermitNo(inspection) !== 'Not Issued' ? (
                        <Chip label={getExportPermitNo(inspection)} size="small" color="success" />
                      ) : (
                        <Chip label="Not Issued" size="small" color="default" />
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusChip 
                        status={getStatus(inspection) as StatusType}
                        label={getStatus(inspection)} 
                      />
                    </TableCell>
                    <TableCell>
                      <AnimatedButton
                        size="small"
                        startIcon={<Visibility />}
                        onClick={() => openInspectionDetails(inspection)}
                      >
                        View
                      </AnimatedButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <TablePagination
            component="div"
            count={inspections.length}
            page={page}
            onPageChange={(_event, newPage) => setPage(newPage)}
            rowsPerPage={rowsPerPage}
            onRowsPerPageChange={(event) => {
              setRowsPerPage(parseInt(event.target.value, 10));
              setPage(0);
            }}
            rowsPerPageOptions={[5, 10, 25]}
          />
        </>
      )}

      {/* Inspection Details Dialog */}
      <Dialog open={detailsDialogOpen} onClose={() => setDetailsDialogOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle sx={{ px: 2, py: 1.25 }}>
          <Typography variant="subtitle1" fontWeight={600}>Quality Inspection Details</Typography>
        </DialogTitle>
        <DialogContent sx={{ p: 2, pt: 1.25, '& .MuiInputBase-root': { minHeight: 36 }, '& .MuiAlert-root': { borderRadius: 1.5 } }}>
          {selectedInspection && (
            <Grid container spacing={2}>
              <Grid item xs={12}>
                <Alert severity="info" sx={{ mb: 2 }}>
                  <Typography variant="body2" fontWeight={600}>Inspection Information</Typography>
                  <Typography variant="body2">
                    Quality inspection record from ECTA for customs verification
                  </Typography>
                </Alert>
              </Grid>

              <Grid item xs={6}>
                <TextField
                  fullWidth
                  label="Inspection ID"
                  value={getInspectionId(selectedInspection)}
                  InputProps={{ readOnly: true }}
                />
              </Grid>

              <Grid item xs={6}>
                <TextField
                  fullWidth
                  label="Status"
                  value={getStatus(selectedInspection)}
                  InputProps={{ readOnly: true }}
                />
              </Grid>

              <Grid item xs={6}>
                <TextField
                  fullWidth
                  label="Shipment ID"
                  value={getShipmentId(selectedInspection)}
                  InputProps={{ readOnly: true }}
                />
              </Grid>

              <Grid item xs={6}>
                <TextField
                  fullWidth
                  label="Exporter ID"
                  value={getExporterId(selectedInspection)}
                  InputProps={{ readOnly: true }}
                />
              </Grid>

              <Grid item xs={6}>
                <TextField
                  fullWidth
                  label="Classification"
                  value={getClassification(selectedInspection)}
                  InputProps={{ readOnly: true }}
                />
              </Grid>

              <Grid item xs={6}>
                <TextField
                  fullWidth
                  label="Quality Grade"
                  value={getQualityGrade(selectedInspection)}
                  InputProps={{ readOnly: true }}
                />
              </Grid>

              <Grid item xs={6}>
                <TextField
                  fullWidth
                  label="Cupping Grade"
                  value={getCuppingGrade(selectedInspection)}
                  InputProps={{ readOnly: true }}
                />
              </Grid>

              <Grid item xs={6}>
                <TextField
                  fullWidth
                  label="Total Score"
                  value={getTotalScore(selectedInspection)?.toFixed(1) ?? 'N/A'}
                  InputProps={{ readOnly: true }}
                />
              </Grid>

              <Grid item xs={6}>
                <TextField
                  fullWidth
                  label="Certificate Number"
                  value={getCertificateNo(selectedInspection)}
                  InputProps={{ readOnly: true }}
                />
              </Grid>

              <Grid item xs={6}>
                <TextField
                  fullWidth
                  label="Export Permit Number"
                  value={getExportPermitNo(selectedInspection)}
                  InputProps={{ readOnly: true }}
                />
              </Grid>

              <Grid item xs={6}>
                <TextField
                  fullWidth
                  label="Inspector"
                  value={getInspectorName(selectedInspection)}
                  InputProps={{ readOnly: true }}
                />
              </Grid>

              <Grid item xs={6}>
                <TextField
                  fullWidth
                  label="Inspection Date"
                  value={getRequestDate(selectedInspection)}
                  InputProps={{ readOnly: true }}
                />
              </Grid>

              {selectedInspection.remarks && (
                <Grid item xs={12}>
                  <TextField
                    fullWidth
                    label="Remarks"
                    value={selectedInspection.remarks}
                    InputProps={{ readOnly: true }}
                    multiline
                    rows={2}
                  />
                </Grid>
              )}

              <Grid item xs={12}>
                {getStatus(selectedInspection) === 'PENDING' ? (
                  <Alert severity="warning">
                    <Typography variant="body2" fontWeight={600}>
                      ⏳ Inspection Pending - Awaiting ECTA
                    </Typography>
                    <Typography variant="body2">
                      This inspection has been requested but not yet performed by ECTA Quality Lab.
                    </Typography>
                    <Typography variant="body2" sx={{ mt: 1 }}>
                      <strong>Next Steps (ECTA Portal):</strong><br/>
                      1. Perform Inspection - Add physical and cupping test results<br/>
                      2. Approve Inspection - Issue quality certificate<br/>
                      3. Issue Export Permit - Authorize export<br/>
                      <br/>
                      After completion, all fields (Classification, Certificate, Export Permit) will be populated.
                    </Typography>
                  </Alert>
                ) : getStatus(selectedInspection) === 'INSPECTED' ? (
                  <Alert severity="info">
                    <Typography variant="body2" fontWeight={600}>
                      🔬 Inspection Completed - Awaiting Approval
                    </Typography>
                    <Typography variant="body2">
                      ECTA has completed testing. Awaiting final approval and certificate issuance.
                    </Typography>
                  </Alert>
                ) : ['APPROVED', 'QUALITY_APPROVED', 'PERMIT_ISSUED'].includes(getStatus(selectedInspection)) ? (
                  <Alert severity="success">
                    <Typography variant="body2" fontWeight={600}>
                      ✅ Inspection Approved - Ready for Customs
                    </Typography>
                    <Typography variant="body2">
                      This shipment has passed quality inspection{getExportPermitNo(selectedInspection) !== 'Not Issued' ? ' and received export permit' : ''}. Ready for customs declaration.
                    </Typography>
                  </Alert>
                ) : (
                  <Alert severity="error">
                    <Typography variant="body2" fontWeight={600}>
                      ❌ Inspection {getStatus(selectedInspection)}
                    </Typography>
                    <Typography variant="body2">
                      This inspection has been rejected or requires rework. Contact ECTA for details.
                    </Typography>
                  </Alert>
                )}
              </Grid>
            </Grid>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 2, py: 1.25, bgcolor: '#f5f5f5', borderTop: '1px solid #e0e0e0', gap: 0.75, '& .MuiButton-root': { minHeight: 32, textTransform: 'none' } }}>
          <Button onClick={() => setDetailsDialogOpen(false)}>Close</Button>
          {selectedInspection && ['APPROVED', 'QUALITY_APPROVED', 'PERMIT_ISSUED'].includes(getStatus(selectedInspection)) && getExportPermitNo(selectedInspection) !== 'Not Issued' && (
            <AnimatedButton
              variant="contained"
              brandColor="#4caf50"
              startIcon={<Assignment />}
              onClick={() => {
                // Create customs declaration from this permit
                if (onCreateDeclaration) {
                  onCreateDeclaration(getShipmentId(selectedInspection), getInspectionId(selectedInspection));
                  setDetailsDialogOpen(false);
                } else {
                  logger.error('[CUSTOMS-INSPECTION] No onCreateDeclaration handler provided');
                }
              }}
            >
              Create Customs Declaration
            </AnimatedButton>
          )}
        </DialogActions>
      </Dialog>

      <NotificationDialog
        open={notification.open}
        onClose={closeNotification}
        type={notification.type}
        title={notification.title}
        message={notification.message}
        details={notification.details}
        txId={notification.txId}
      />
    </Box>
  );
};
