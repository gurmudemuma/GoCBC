// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Certificate Management Routes - Phytosanitary and Certificate of Origin

import { Router, Request, Response } from 'express';
import { authMiddleware, requireRole } from '../middleware/auth';
import { DatabaseService } from '../services/databaseService';
import { FabricService } from '../services/fabricService';
import { logger } from '../utils/logger';
import { logAuditBestEffort } from '../utils/auditBestEffort';
import { requireServiceCharge } from '../services/serviceChargeService';
import { CryptoUserService } from '../services/cryptoUserService';
import DigitalSignatureService from '../services/digitalSignatureService';
import portalCertificateService, { type PortalCertificateData, type PortalCertificateIssuer, type PortalCertificateType } from '../services/portalCertificateService';

const router = Router();
const dbService = DatabaseService.getInstance();
const fabricService = FabricService.getInstance();

const CERTIFICATE_AUTHORITIES: Partial<Record<PortalCertificateType, {
  mspId: string;
  organization: string;
  shortName: string;
  color: string;
  roles: string[];
}>> = {
  EXPORT_PERMIT: {
    mspId: 'ECTAMSP', organization: 'Ethiopian Coffee & Tea Authority (ECTA)', shortName: 'ECTA', color: '#078930',
    roles: ['ECTA', 'ECTA_ADMIN', 'ECTA_OFFICER', 'ECTA_APPROVER', 'ECTA_SUPERVISOR', 'ECTA_INSPECTOR'],
  },
  PHYTOSANITARY: {
    mspId: 'ECTAMSP', organization: 'Ethiopian Coffee & Tea Authority (ECTA)', shortName: 'ECTA', color: '#078930',
    roles: ['ECTA', 'ECTA_ADMIN', 'ECTA_OFFICER', 'ECTA_APPROVER', 'ECTA_SUPERVISOR', 'ECTA_INSPECTOR'],
  },
  QUALITY_CERTIFICATE: {
    mspId: 'ECTAMSP', organization: 'Ethiopian Coffee & Tea Authority (ECTA)', shortName: 'ECTA', color: '#078930',
    roles: ['ECTA', 'ECTA_ADMIN', 'ECTA_OFFICER', 'ECTA_APPROVER', 'ECTA_SUPERVISOR', 'ECTA_INSPECTOR'],
  },
  CERTIFICATE_OF_ORIGIN: {
    mspId: 'ECTAMSP', organization: 'Ethiopian Coffee & Tea Authority (ECTA)', shortName: 'ECTA', color: '#078930',
    roles: ['ECTA', 'ECTA_ADMIN', 'ECTA_OFFICER', 'ECTA_APPROVER', 'ECTA_SUPERVISOR', 'ECTA_INSPECTOR'],
  },
  CUSTOMS_CLEARANCE: {
    mspId: 'CustomsMSP', organization: 'Ethiopian Customs Commission', shortName: 'CUSTOMS', color: '#c62828',
    roles: ['CUSTOMS', 'CUSTOMS_ADMIN', 'CUSTOMS_INSPECTOR', 'CUSTOMS_APPROVER'],
  },
  BILL_OF_LADING: {
    mspId: 'ShippingMSP', organization: 'Ethiopian Shipping & Logistics Services Enterprise', shortName: 'ESL', color: '#087e9b',
    roles: ['SHIPPING', 'SHIPPING_ADMIN', 'SHIPPING_OPERATOR', 'SHIPPING_APPROVER'],
  },
  LC_APPLICATION: {
    mspId: 'BanksMSP', organization: 'Commercial Bank of Ethiopia', shortName: 'CBE', color: '#5e35b1',
    roles: ['BANKS', 'BANK_ADMIN', 'BANK_MAKER', 'BANK_CHECKER', 'BANK_APPROVER', 'BANKOFFICER'],
  },
  PAYMENT_RECEIPT: {
    mspId: 'BanksMSP', organization: 'Commercial Bank of Ethiopia', shortName: 'CBE', color: '#5e35b1',
    roles: ['BANKS', 'BANK_ADMIN', 'BANK_MAKER', 'BANK_CHECKER', 'BANK_APPROVER', 'BANKOFFICER'],
  },
  FOREX_ALLOCATION: {
    mspId: 'NBEMSP', organization: 'National Bank of Ethiopia', shortName: 'NBE', color: '#1e5aa8',
    roles: ['NBE', 'NBE_ADMIN', 'NBE_ANALYST', 'NBE_APPROVER', 'NBEOFFICER'],
  },
};

function sendCertificatePdf(res: Response, number: string, pdfBuffer: Buffer, issuer?: PortalCertificateIssuer): void {
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${number.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`,
    'X-Certificate-Number': number,
    ...(issuer ? { 'X-Certificate-MSP': issuer.mspId } : {}),
  });
  res.status(200).send(pdfBuffer);
}

/**
 * GET /api/v1/certificates/phyto
 * Get all phytosanitary certificates
 */
router.get('/phyto', authMiddleware, async (req: Request, res: Response) => {
  try {
    const { status } = req.query;
    logger.info(`[CERTIFICATES] Fetching phytosanitary certificates${status ? ` with status: ${status}` : ''}...`);

    let query = `
      SELECT 
        pc.*,
        c.exporter_id,
        c.buyer_id,
        c.quantity,
        c.coffee_type
      FROM phytosanitary_certificates pc
      LEFT JOIN contracts c ON pc.contract_id = c.contract_id
      WHERE 1=1
    `;

    const params: any[] = [];

    if (status) {
      query += ` AND pc.status = $1`;
      params.push(status);
    }

    query += ` ORDER BY pc.created_at DESC`;

    const certificates = await dbService.all(query, params);

    const normalized = certificates.map((cert: any) => ({
      certificateId: cert.certificate_id,
      contractId: cert.contract_id,
      exporterId: cert.exporter_id,
      buyerId: cert.buyer_id,
      status: cert.status,
      issueDate: cert.issue_date,
      expiryDate: cert.expiry_date || new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString(),
      treatmentType: cert.treatment_type || 'FUMIGATION',
      inspectionResult: cert.inspection_result || 'PASS',
      quantity: cert.quantity || 0,
      coffeeType: cert.coffee_type,
      issuingAuthority: 'ECTA',
      certifyingOfficer: cert.certifying_officer || 'ECTA Officer',
      createdAt: cert.created_at
    }));

    logger.info(`[CERTIFICATES] ✅ Retrieved ${normalized.length} phytosanitary certificates`);

    res.json({
      success: true,
      data: normalized,
      count: normalized.length,
      timestamp: new Date().toISOString()
    });

  } catch (error: any) {
    logger.error('[CERTIFICATES] Error fetching phyto certificates:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to fetch phytosanitary certificates'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * GET /api/v1/certificates/origin
 * Get all certificates of origin
 */
router.get('/origin', authMiddleware, async (req: Request, res: Response) => {
  try {
    const { status } = req.query;
    logger.info(`[CERTIFICATES] Fetching certificates of origin${status ? ` with status: ${status}` : ''}...`);

    let query = `
      SELECT 
        coo.*,
        c.exporter_id,
        c.buyer_id,
        c.quantity,
        c.coffee_type,
        c.buyer_country
      FROM certificate_of_origin coo
      LEFT JOIN contracts c ON coo.contract_id = c.contract_id
      WHERE 1=1
    `;

    const params: any[] = [];

    if (status) {
      query += ` AND coo.status = $1`;
      params.push(status);
    }

    query += ` ORDER BY coo.created_at DESC`;

    const certificates = await dbService.all(query, params);

    const normalized = certificates.map((cert: any) => ({
      certificateId: cert.certificate_id,
      contractId: cert.contract_id,
      exporterId: cert.exporter_id,
      buyerId: cert.buyer_id,
      buyerCountry: cert.buyer_country,
      status: cert.status,
      issueDate: cert.issue_date,
      origin: cert.origin || 'ETHIOPIA',
      quantity: cert.quantity || 0,
      coffeeType: cert.coffee_type,
      certifyingAuthority: cert.certifying_authority || 'ECTA',
      certifyingOfficer: cert.certifying_officer || 'ECTA Officer',
      hsCode: cert.hs_code || '090111', // One HS code everywhere (leg2 #9/#18): 090111 green coffee
      createdAt: cert.created_at
    }));

    logger.info(`[CERTIFICATES] ✅ Retrieved ${normalized.length} certificates of origin`);

    res.json({
      success: true,
      data: normalized,
      count: normalized.length,
      timestamp: new Date().toISOString()
    });

  } catch (error: any) {
    logger.error('[CERTIFICATES] Error fetching COO certificates:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to fetch certificates of origin'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * POST /api/v1/certificates/phyto
 * Create phytosanitary certificate
 */
router.post('/phyto', authMiddleware,
  requireRole('ECTA', 'ECTA_ADMIN'),
  requireServiceCharge(async (req) => {
    let payerId = String(req.body.exporterId || '');
    if (!payerId && req.body.contractId) {
      const contract = await dbService.get('SELECT exporter_id FROM contracts WHERE contract_id = $1', [req.body.contractId]);
      payerId = contract?.exporter_id || '';
    }
    return { serviceCode: 'ECTA_PHYTO_CERTIFICATE', referenceId: String(req.body.certificateId || ''), payerId };
  }), async (req: Request, res: Response) => {
  try {
    const { certificateId, contractId, shipmentId, exporterId, status, treatmentType, inspectionResult, quantity: bodyQuantity } = req.body;

    logger.info(`[CERTIFICATES] Creating phytosanitary certificate: ${certificateId}`);

    // Leg2 #12: this route used to INSERT a Postgres row with
    // status 'ISSUED' and no chaincode call at all — a phantom
    // certificate no peer had ever seen. Ledger-first now: the
    // certificate must be requested on-chain (PENDING) before any PG
    // row is written, and the caller-supplied status is never trusted
    // (a fresh request is PENDING, never ISSUED). A shipment is
    // required: RequestPhytosanitaryCertificate refuses an unknown
    // shipment on-chain, so resolve it from the contract's shipments
    // when the caller only supplies a contract.
    let shipment = shipmentId || '';
    let exporter = exporterId || '';
    if (!shipment && contractId) {
      const row = await dbService.get(
        `SELECT shipment_id, exporter_id FROM shipments WHERE contract_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [contractId]
      );
      shipment = row?.shipment_id || '';
      exporter = row?.exporter_id || exporter;
    }
    if (!shipment) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'shipmentId is required (or a contractId with a shipment) to create a phytosanitary certificate on the ledger' },
        timestamp: new Date().toISOString()
      });
    }
    // Bug (probe round, 2026-11-15): the quantity argument was hardcoded
    // to '0' and RequestPhytosanitaryCertificate requires quantity > 0,
    // so every request 400'd with 'quantity must be positive, got: 0.00'.
    // Use the caller-supplied quantity when present, else the shipment's
    // quantity from Postgres; refuse honestly rather than passing 0.
    let quantity = bodyQuantity != null ? String(bodyQuantity) : '';
    if (!quantity) {
      const shipRow = await dbService.get(
        `SELECT quantity FROM shipments WHERE shipment_id = $1`,
        [shipment]
      );
      quantity = shipRow?.quantity != null ? String(shipRow.quantity) : '';
    }
    if (!quantity || Number(quantity) <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'quantity is required and must be positive to create a phytosanitary certificate on the ledger' },
        timestamp: new Date().toISOString()
      });
    }
    const chainResult = await fabricService.invokeChaincode('RequestPhytosanitaryCertificate', [
      certificateId,
      shipment,
      exporter,
      'Coffee beans (Coffea arabica)',
      quantity,
      treatmentType || 'Fumigation',
      '', '', '', '', '', '', '',
    ]);
    if (!chainResult.success) {
      if (chainResult.error && chainResult.error.includes('not found in contract')) {
        return res.status(503).json({
          success: false,
          error: { code: 'CHAINCODE_UNAVAILABLE', message: `Phytosanitary certificate ${certificateId} could not be created: RequestPhytosanitaryCertificate is not deployed on the ledger. No certificate was recorded.` },
          timestamp: new Date().toISOString()
        });
      }
      return res.status(400).json({
        success: false,
        error: { code: 'REQUEST_FAILED', message: chainResult.error || 'Failed to request phytosanitary certificate on the ledger' },
        timestamp: new Date().toISOString()
      });
    }

    await dbService.run(`
      INSERT INTO phytosanitary_certificates (
        certificate_id, contract_id, status, issue_date,
        treatment_type, inspection_result, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    `, [
      certificateId,
      contractId,
      'PENDING',
      new Date().toISOString(),
      treatmentType || 'FUMIGATION',
      inspectionResult || 'PENDING',
      new Date().toISOString()
    ]);

    // Audit: this chain move never wrote an audit_trail row.
    // Best-effort — a failed audit write must not fail the move.
    await logAuditBestEffort(req, {
      entityType: 'PHYTOSANITARY_CERTIFICATE',
      entityId: certificateId,
      action: 'REQUEST',
      newValue: 'PENDING',
      blockchainTxId: chainResult.txId || undefined,
      metadata: { shipment, exporter, contractId, blockchainTxId: chainResult.txId || null },
    }, `certificate ${certificateId} request`);
    res.json({
      success: true,
      message: 'Phytosanitary certificate requested on the ledger successfully',
      certificateId,
      status: 'PENDING',
      txId: (chainResult as any)?.txId || null,
      timestamp: new Date().toISOString()
    });

  } catch (error: any) {
    logger.error('[CERTIFICATES] Error creating phyto certificate:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * POST /api/v1/certificates/coo/request
 * Request certificate of origin (alias)
 */
router.post('/coo/request', authMiddleware,
  requireRole('ECTA', 'ECTA_ADMIN'),
  requireServiceCharge(async (req) => {
    let payerId = String(req.body.exporterID || req.body.exporterId || '');
    if (!payerId && req.body.shipmentID) {
      const shipment = await dbService.get('SELECT exporter_id FROM shipments WHERE shipment_id = $1', [req.body.shipmentID]);
      payerId = shipment?.exporter_id || '';
    }
    return { serviceCode: 'ECTA_ORIGIN_CERTIFICATE', referenceId: String(req.body.certificateID || req.body.certificateId || ''), payerId };
  }), async (req: Request, res: Response) => {
  try {
    const { certificateID, shipmentID, exporterID, origin } = req.body;

    const certificateId = certificateID || req.body.certificateId || `COO-${Date.now()}`;

    logger.info(`[CERTIFICATES] Requesting certificate of origin: ${certificateId}`);

    // Get contract from shipment
    let contractId = '';
    if (shipmentID) {
      const shipment = await dbService.get(
        `SELECT contract_id FROM shipments WHERE shipment_id = $1`,
        [shipmentID]
      );
      contractId = shipment?.contract_id || '';
    }

    await dbService.run(`
      INSERT INTO certificate_of_origin (
        certificate_id, contract_id, status, issue_date,
        origin, certifying_authority, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (certificate_id) DO NOTHING
    `, [
      certificateId,
      contractId,
      'REQUESTED',
      new Date().toISOString(),
      origin || 'ETHIOPIA',
      'ECTA',
      new Date().toISOString()
    ]);

    res.json({
      success: true,
      message: 'Certificate of origin requested successfully',
      data: { certificateID: certificateId, certificate_id: certificateId },
      timestamp: new Date().toISOString()
    });

  } catch (error: any) {
    logger.error('[CERTIFICATES] Error requesting COO certificate:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * POST /api/v1/certificates/origin
 * Create certificate of origin
 */
router.post('/origin', authMiddleware,
  requireRole('ECTA', 'ECTA_ADMIN'),
  requireServiceCharge(async (req) => {
    const contract = await dbService.get('SELECT exporter_id FROM contracts WHERE contract_id = $1', [req.body.contractId]);
    return { serviceCode: 'ECTA_ORIGIN_CERTIFICATE', referenceId: String(req.body.certificateId || ''), payerId: contract?.exporter_id || '' };
  }), async (req: Request, res: Response) => {
  try {
    const { certificateId, contractId, status, origin, certifyingAuthority } = req.body;

    logger.info(`[CERTIFICATES] Creating certificate of origin: ${certificateId}`);

    await dbService.run(`
      INSERT INTO certificate_of_origin (
        certificate_id, contract_id, status, issue_date,
        origin, certifying_authority, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    `, [
      certificateId,
      contractId,
      status || 'ISSUED',
      new Date().toISOString(),
      origin || 'ETHIOPIA',
      certifyingAuthority || 'ECTA',
      new Date().toISOString()
    ]);

    res.json({
      success: true,
      message: 'Certificate of origin created successfully',
      certificateId,
      timestamp: new Date().toISOString()
    });

  } catch (error: any) {
    logger.error('[CERTIFICATES] Error creating COO certificate:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * Issue a portal certificate using the authenticated officer's MSP CA identity.
 * The private key remains in the server-side Fabric wallet; the PDF and its
 * detached, verifiable signature chain are stored together.
 */
router.post('/issue', async (req: Request, res: Response) => {
  const user = (req as any).user;
  const body = req.body || {};
  const authority = CERTIFICATE_AUTHORITIES[body.type as PortalCertificateType];
  if (!authority || body.type === 'ECTA_LICENSE') {
    return res.status(400).json({
      success: false,
      error: { code: 'UNSUPPORTED_CERTIFICATE_TYPE', message: 'This certificate type cannot be issued through this endpoint' },
      timestamp: new Date().toISOString(),
    });
  }
  if (!authority.roles.includes(String(user?.role || '').toUpperCase())) {
    return res.status(403).json({
      success: false,
      error: { code: 'CERTIFICATE_ISSUANCE_FORBIDDEN', message: 'Your role is not authorized to issue this certificate type' },
      timestamp: new Date().toISOString(),
    });
  }
  if (typeof body.number !== 'string' || !body.number.trim() || body.number.length > 100 ||
      /[\u0000-\u001f\\]/.test(body.number) ||
      typeof body.issueDate !== 'string' || !Number.isFinite(Date.parse(body.issueDate)) ||
      (body.expiryDate != null && (typeof body.expiryDate !== 'string' ||
        !Number.isFinite(Date.parse(body.expiryDate)) || Date.parse(body.expiryDate) <= Date.parse(body.issueDate))) ||
      !body.recipient || typeof body.recipient.name !== 'string' || !body.recipient.name.trim() ||
      body.recipient.name.length > 200 ||
      (body.recipient.address != null && (typeof body.recipient.address !== 'string' || body.recipient.address.length > 500)) ||
      (body.recipient.tin != null && (typeof body.recipient.tin !== 'string' || body.recipient.tin.length > 80)) ||
      !body.details || typeof body.details !== 'object' || Array.isArray(body.details) ||
      Object.keys(body.details).length > 9 || JSON.stringify(body.details).length > 10000) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_CERTIFICATE_DATA', message: 'Certificate number, dates, recipient and at most nine detail fields are required' },
      timestamp: new Date().toISOString(),
    });
  }

  const data: PortalCertificateData = {
    type: body.type,
    number: body.number,
    issueDate: body.issueDate,
    ...(body.expiryDate ? { expiryDate: body.expiryDate } : {}),
    recipient: {
      name: body.recipient.name.trim(),
      ...(body.recipient.address ? { address: body.recipient.address } : {}),
      ...(body.recipient.tin ? { tin: body.recipient.tin } : {}),
    },
    details: body.details,
  };
  const issuer: PortalCertificateIssuer = {
    organization: authority.organization,
    shortName: authority.shortName,
    mspId: authority.mspId,
    color: authority.color,
  };

  try {
    const existing = await portalCertificateService.getExisting(data);
    if (existing) return sendCertificatePdf(res, data.number, existing.pdfBuffer, issuer);

    const signerUserId = Number(user?.userId);
    const certificate = await CryptoUserService.getInstance().getSigningCertificate(signerUserId, authority.mspId);
    const result = await portalCertificateService.issue(data, issuer, {
      name: String(user?.username || user?.sub || 'Unknown officer'),
      email: '',
      role: String(user?.role || ''),
      certificate,
    });
    logger.info(`[CERTIFICATES] Issued ${data.type} ${data.number} with ${authority.mspId} CA identity ${certificate.serialNumber}`);
    return sendCertificatePdf(res, data.number, result.pdfBuffer, issuer);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Certificate issuance failed';
    logger.error(`[CERTIFICATES] Failed to issue signed certificate ${data.type} ${data.number}:`, error);
    const status = /CA enrollment|Fabric wallet|MSP CA|private key|trusted by|active role|current role/i.test(message)
      ? 503
      : /already been issued|existing certificate has an invalid/i.test(message) ? 409 : 500;
    return res.status(status).json({
      success: false,
      error: {
        code: status === 503 ? 'OFFICER_CA_IDENTITY_REQUIRED' : status === 409 ? 'CERTIFICATE_CONFLICT' : 'CERTIFICATE_ISSUANCE_FAILED',
        message: status === 503
          ? 'The issuing officer must have an active, trusted Fabric CA identity for this MSP'
          : message,
      },
      timestamp: new Date().toISOString(),
    });
  }
});

router.get('/verify', async (req: Request, res: Response) => {
  try {
    const type = String(req.query.type || '');
    const number = String(req.query.number || '');
    let pdfPath: string;
    if (type === 'ECTA_LICENSE') {
      const licensePdfService = require('../services/licensePdfService').default;
      if (!licensePdfService.isValidLicenseNumber(number)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_CERTIFICATE_NUMBER', message: 'Invalid ECTA license number' },
          timestamp: new Date().toISOString(),
        });
      }
      pdfPath = licensePdfService.getLicensePath(number);
    } else {
      pdfPath = portalCertificateService.getPath(type as PortalCertificateType, number);
    }

    const verification = await DigitalSignatureService.verifyDocumentSignatures(pdfPath);
    if (!verification.isValid || verification.certificateTrustStatus !== 'TRUSTED_BY_CONFIGURED_MSP_ROOT') {
      return res.status(422).json({
        success: false,
        error: { code: 'CERTIFICATE_SIGNATURE_INVALID', message: 'The certificate has no valid signature from a configured MSP CA' },
        data: verification,
        timestamp: new Date().toISOString(),
      });
    }
    return res.json({
      success: true,
      data: {
        documentHash: verification.documentHash,
        signatures: verification.signatures.map((signature) => ({
          signerName: signature.signerName,
          organization: signature.organization,
          signedAt: signature.signedAt,
          certificateTrusted: signature.certificateTrusted,
          certificateTrustStatus: signature.certificateTrustStatus,
          certificateIssuer: signature.certificateIssuer,
          certificateSubject: signature.certificateSubject,
        })),
        verificationTimestamp: verification.verificationTimestamp,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error('[CERTIFICATES] Signature verification failed:', error);
    return res.status(404).json({
      success: false,
      error: { code: 'CERTIFICATE_NOT_FOUND', message: 'Certificate or detached MSP CA signature proof was not found' },
      timestamp: new Date().toISOString(),
    });
  }
});

export default router;
