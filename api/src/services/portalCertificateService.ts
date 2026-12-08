import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { DigitalSignatureService, type X509Certificate } from './digitalSignatureService';

export type PortalCertificateType =
  | 'EXPORT_PERMIT'
  | 'PHYTOSANITARY'
  | 'QUALITY_CERTIFICATE'
  | 'CERTIFICATE_OF_ORIGIN'
  | 'CUSTOMS_CLEARANCE'
  | 'BILL_OF_LADING'
  | 'COMMERCIAL_INVOICE'
  | 'PACKING_LIST'
  | 'INSURANCE_CERTIFICATE'
  | 'LC_APPLICATION'
  | 'FOREX_ALLOCATION'
  | 'PAYMENT_RECEIPT';

export interface PortalCertificateData {
  type: PortalCertificateType;
  number: string;
  issueDate: string;
  expiryDate?: string;
  recipient: {
    name: string;
    address?: string;
    tin?: string;
  };
  details: Record<string, unknown>;
}

export interface PortalCertificateIssuer {
  organization: string;
  shortName: string;
  mspId: string;
  color: string;
}

export interface PortalCertificateSigner {
  name: string;
  email: string;
  role: string;
  certificate: X509Certificate;
}

const CERTIFICATE_TITLES: Record<PortalCertificateType, string> = {
  EXPORT_PERMIT: 'Official Coffee Export Permit',
  PHYTOSANITARY: 'Phytosanitary Certificate',
  QUALITY_CERTIFICATE: 'Coffee Quality Certificate',
  CERTIFICATE_OF_ORIGIN: 'Certificate of Origin',
  CUSTOMS_CLEARANCE: 'Customs Clearance Certificate',
  BILL_OF_LADING: 'Bill of Lading',
  COMMERCIAL_INVOICE: 'Commercial Invoice',
  PACKING_LIST: 'Packing List',
  INSURANCE_CERTIFICATE: 'Insurance Certificate',
  LC_APPLICATION: 'Letter of Credit Application',
  FOREX_ALLOCATION: 'Foreign Exchange Allocation Certificate',
  PAYMENT_RECEIPT: 'Official Payment Receipt',
};

const MAX_DETAIL_ROWS = 9;

function formatValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value.toLocaleString('en-US') : '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value instanceof Date) return value.toLocaleDateString('en-GB');
  if (Array.isArray(value)) return value.map(formatValue).filter(Boolean).join(', ');
  if (value && typeof value === 'object') return JSON.stringify(value);
  return '';
}

function labelFor(key: string): string {
  return key.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function safeNumber(value: string): string {
  return value.trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
}

export class PortalCertificateService {
  private readonly outputDirectory = path.join(__dirname, '../../certificates/issued');

  constructor() {
    fs.mkdirSync(this.outputDirectory, { recursive: true, mode: 0o700 });
  }

  getPath(type: PortalCertificateType, number: string): string {
    if (!/^[A-Z_]+$/.test(type) || typeof number !== 'string' ||
        number.trim().length === 0 || number.length > 100 || /[\u0000-\u001f\\]/.test(number)) {
      throw new TypeError('Invalid certificate type or number');
    }
    const safeNumber = Buffer.from(number, 'utf8').toString('base64url');
    return path.join(this.outputDirectory, `${type}-${safeNumber}.pdf`);
  }

  async getExisting(data: PortalCertificateData): Promise<{ pdfPath: string; pdfBuffer: Buffer } | null> {
    const pdfPath = this.getPath(data.type, data.number);
    if (!fs.existsSync(pdfPath)) return null;

    const verification = await DigitalSignatureService.verifyDocumentSignatures(pdfPath);
    if (!verification.isValid || verification.certificateTrustStatus !== 'TRUSTED_BY_CONFIGURED_MSP_ROOT') {
      throw new Error('An existing certificate has an invalid or untrusted signature; it must be investigated, not replaced');
    }
    const dataDigest = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
    if (!verification.signatures.some((signature) => signature.reason?.includes(`payloadSha256=${dataDigest}`))) {
      throw new Error('A certificate with this number has already been issued with different content');
    }
    return { pdfPath, pdfBuffer: fs.readFileSync(pdfPath) };
  }

  async issue(
    data: PortalCertificateData,
    issuer: PortalCertificateIssuer,
    signer: PortalCertificateSigner
  ): Promise<{ pdfPath: string; pdfBuffer: Buffer }> {
    if (signer.certificate.mspId !== issuer.mspId ||
        signer.certificate.trustStatus !== 'TRUSTED_BY_CONFIGURED_MSP_ROOT') {
      throw new Error(`A CA-trusted ${issuer.mspId} officer identity is required to issue this certificate`);
    }

    const pdfPath = this.getPath(data.type, data.number);
    const existing = await this.getExisting(data);
    if (existing) return existing;

    const details = Object.entries(data.details)
      .map(([key, value]) => ({ label: labelFor(key), value: formatValue(value) }))
      .filter((entry) => entry.value.length > 0)
      .slice(0, MAX_DETAIL_ROWS);
    const doc = new PDFDocument({ size: 'A4', margin: 0, info: {
      Title: `${CERTIFICATE_TITLES[data.type]} - ${data.number}`,
      Author: issuer.organization,
      Subject: `${CERTIFICATE_TITLES[data.type]} issued by ${issuer.organization}`,
      Keywords: `${issuer.shortName}, ${data.type}, CECBS`,
    } });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));

    const pageWidth = 595.28;
    const pageHeight = 841.89;
    const left = 48;
    const right = pageWidth - left;
    const contentWidth = right - left;
    const text = '#263238';
    const muted = '#596579';
    const pale = '#f5f8f5';

    doc.rect(0, 0, pageWidth, pageHeight).fill('#ffffff');
    doc.rect(13, 13, pageWidth - 26, pageHeight - 26).lineWidth(1.2).strokeColor(issuer.color).stroke();
    doc.circle(78, 78, 29).lineWidth(2.5).strokeColor(issuer.color).stroke();
    doc.circle(78, 78, 23).lineWidth(0.8).strokeColor(issuer.color).stroke();
    doc.font('Helvetica-Bold').fontSize(10).fillColor(text).text(issuer.shortName, 54, 73, { width: 48, align: 'center' });
    doc.font('Helvetica-Bold').fontSize(6).fillColor(muted).text('ETHIOPIA', 54, 84, { width: 48, align: 'center', characterSpacing: 0.8 });
    doc.font('Helvetica').fontSize(8).fillColor(muted)
      .text('FEDERAL DEMOCRATIC REPUBLIC OF ETHIOPIA', 122, 49, { width: 420, characterSpacing: 1.1 });
    doc.font('Helvetica-Bold').fontSize(15).fillColor(issuer.color)
      .text(issuer.organization, 122, 65, { width: 420, height: 22, ellipsis: true, lineBreak: false });
    doc.font('Helvetica').fontSize(8).fillColor(muted)
      .text(`Digitally issued by ${signer.name} · ${issuer.mspId} MSP CA`, 122, 89, { width: 420, height: 14, ellipsis: true, lineBreak: false });
    doc.moveTo(left, 120).lineTo(right, 120).lineWidth(0.8).strokeColor(issuer.color).stroke();

    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(issuer.color)
      .text('OFFICIAL CERTIFICATE', left, 143, { characterSpacing: 1.8 });
    doc.font('Helvetica-Bold').fontSize(20).fillColor(text)
      .text(CERTIFICATE_TITLES[data.type].toUpperCase(), left, 160, { width: 330, height: 50, ellipsis: true });
    doc.roundedRect(384, 145, 163, 47, 5).fill(pale).strokeColor(issuer.color).lineWidth(0.8).stroke();
    doc.font('Helvetica').fontSize(7).fillColor(muted).text('CERTIFICATE NUMBER', 395, 153, { characterSpacing: 0.8 });
    doc.font('Helvetica-Bold').fontSize(9).fillColor(text)
      .text(data.number, 395, 168, { width: 141, height: 18, ellipsis: true, lineBreak: false });

    doc.roundedRect(left, 210, contentWidth, 54, 4).fill(pale).strokeColor('#dce5dc').lineWidth(0.7).stroke();
    doc.rect(left, 210, 3, 54).fill(issuer.color);
    doc.font('Helvetica-Bold').fontSize(7).fillColor(muted).text('ISSUED ON', 60, 221, { characterSpacing: 0.8 });
    doc.font('Helvetica-Bold').fontSize(10).fillColor(text)
      .text(new Date(data.issueDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' }), 60, 237, { width: 220 });
    doc.font('Helvetica-Bold').fontSize(7).fillColor(muted).text('VALID THROUGH', 326, 221, { characterSpacing: 0.8 });
    doc.font('Helvetica-Bold').fontSize(10).fillColor(text)
      .text(data.expiryDate ? new Date(data.expiryDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' }) : 'No expiry date', 326, 237, { width: 210 });

    doc.font('Helvetica-Bold').fontSize(9).fillColor(issuer.color).text('ISSUED TO', left, 291);
    doc.moveTo(left, 307).lineTo(right, 307).lineWidth(0.7).strokeColor(issuer.color).stroke();
    doc.roundedRect(left, 320, contentWidth, 94, 4).fill(pale).strokeColor('#dce5dc').lineWidth(0.7).stroke();
    doc.font('Helvetica-Bold').fontSize(14).fillColor(text)
      .text(data.recipient.name, left + 14, 333, { width: contentWidth - 28, height: 36, ellipsis: true });
    let recipientY = 374;
    if (data.recipient.tin) {
      doc.font('Helvetica-Bold').fontSize(8).fillColor(muted).text('TIN', left + 14, recipientY, { continued: true });
      doc.font('Helvetica').fontSize(8).fillColor(text).text(` · ${data.recipient.tin}`, { width: contentWidth - 30, height: 14, ellipsis: true });
      recipientY += 15;
    }
    if (data.recipient.address) {
      doc.font('Helvetica').fontSize(8).fillColor(muted)
        .text(data.recipient.address, left + 14, recipientY, { width: contentWidth - 28, height: 20, ellipsis: true, lineBreak: false });
    }

    doc.font('Helvetica-Bold').fontSize(9).fillColor(issuer.color).text('CERTIFICATE DETAILS', left, 440);
    doc.moveTo(left, 456).lineTo(right, 456).lineWidth(0.7).strokeColor(issuer.color).stroke();
    const detailTop = 470;
    const detailRowHeight = 23;
    const labelWidth = 190;
    details.forEach((detail, index) => {
      const y = detailTop + index * detailRowHeight;
      doc.moveTo(left, y + detailRowHeight - 2).lineTo(right, y + detailRowHeight - 2)
        .lineWidth(0.45).strokeColor('#dce5dc').stroke();
      doc.font('Helvetica-Bold').fontSize(8).fillColor(muted)
        .text(detail.label, left + 4, y + 3, { width: labelWidth - 8, height: 14, ellipsis: true, lineBreak: false });
      doc.font('Helvetica').fontSize(8).fillColor(text)
        .text(detail.value, left + labelWidth, y + 3, { width: contentWidth - labelWidth - 4, height: 14, ellipsis: true, lineBreak: false });
    });

    const signatureY = Math.min(780, Math.max(650, detailTop + details.length * detailRowHeight + 20));
    doc.roundedRect(left, signatureY, contentWidth, 76, 4).fill('#ffffff').strokeColor('#cbd9cc').lineWidth(0.7).stroke();
    doc.font('Helvetica-Bold').fontSize(8).fillColor(issuer.color)
      .text('AUTHORIZED DIGITAL SIGNATURE', left + 12, signatureY + 10, { characterSpacing: 0.7 });
    doc.font('Helvetica-Oblique').fontSize(12).fillColor(text)
      .text(signer.name, left + 12, signatureY + 26, { width: 270, height: 17, ellipsis: true, lineBreak: false });
    doc.font('Helvetica').fontSize(7).fillColor(muted)
      .text(`${signer.role} · ${issuer.organization}`, left + 12, signatureY + 47, { width: 270, height: 12, ellipsis: true, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(7).fillColor(issuer.color)
      .text(`CA-issued ${issuer.mspId} identity · certificate serial ${signer.certificate.serialNumber}`, left + 300, signatureY + 30, {
        width: contentWidth - 312, height: 24, ellipsis: true,
      });

    doc.moveTo(left, 792).lineTo(right, 792).lineWidth(0.7).strokeColor(issuer.color).stroke();
    doc.font('Helvetica-Bold').fontSize(7).fillColor(text)
      .text(issuer.organization, left, 802, { width: 300, height: 12, ellipsis: true, lineBreak: false });
    const verificationPath = `/api/v1/certificates/verify?type=${data.type}&number=${encodeURIComponent(data.number)}`;
    doc.font('Helvetica').fontSize(6.5).fillColor(muted)
      .text(`Verify MSP CA signature at ${verificationPath}`, left, 814, {
        width: contentWidth,
        height: 12,
        ellipsis: true,
        lineBreak: false,
        link: `${process.env.PUBLIC_URL || 'https://cecbs.et'}${verificationPath}`,
      });

    doc.end();
    const pdfBuffer = await new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    fs.writeFileSync(pdfPath, pdfBuffer, { mode: 0o600, flag: 'wx' });

    try {
      const payloadDigest = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
      await DigitalSignatureService.signFileDetached(pdfPath, signer.certificate, {
        signerName: signer.name,
        signerEmail: signer.email,
        organization: issuer.mspId,
        reason: `Portal certificate issuance; payloadSha256=${payloadDigest}`,
        location: 'Ethiopian Coffee Export Consortium',
        contactInfo: signer.email,
        timestamp: new Date(),
        documentId: data.number,
        documentType: data.type,
      });
    } catch (error) {
      fs.rmSync(pdfPath, { force: true });
      fs.rmSync(`${pdfPath}.signature-chain.json`, { force: true });
      throw error;
    }

    return { pdfPath, pdfBuffer: fs.readFileSync(pdfPath) };
  }
}

export default new PortalCertificateService();
