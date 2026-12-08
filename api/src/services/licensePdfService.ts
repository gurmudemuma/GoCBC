// ECTA Exporter License PDF Generation Service
// Generates professional, cryptographically signed single-page licenses.

import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { promisify } from 'util';
import { logger } from '../utils/logger';
import DigitalSignatureService, { type X509Certificate } from './digitalSignatureService';

const writeFile = promisify(fs.writeFile);

interface ExporterLicenseData {
  licenseNumber: string;
  companyName: string;
  companyAddress: string;
  tinNumber: string;
  contactPerson: string;
  email: string;
  phone: string;
  approvalDate: string;
  expiryDate: string;
  approvedBy: string;
  blockchainTxId?: string;
}

interface LicenseGenerationResult {
  pdfPath: string;
  pdfBuffer: Buffer;
  digitalSignature: string;
  verificationCode: string;
}

class LicensePdfService {
  private certificatesDir = path.join(__dirname, '../../certificates');
  private licensesDir = path.join(__dirname, '../../licenses');

  constructor() {
    [this.certificatesDir, this.licensesDir].forEach((dir) => {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    });
  }

  /** License numbers are identifiers used in a filename; keep them path-safe. */
  isValidLicenseNumber(licenseNumber: string): boolean {
    return typeof licenseNumber === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(licenseNumber);
  }

  private requireValidLicenseNumber(licenseNumber: string): void {
    if (!this.isValidLicenseNumber(licenseNumber)) throw new TypeError('Invalid license number');
  }

  async generateLicense(
    data: ExporterLicenseData,
    signingCertificate: X509Certificate
  ): Promise<LicenseGenerationResult> {
    this.requireValidLicenseNumber(data.licenseNumber);
    if (signingCertificate.trustStatus !== 'TRUSTED_BY_CONFIGURED_MSP_ROOT' ||
        signingCertificate.mspId !== 'ECTAMSP') {
      throw new Error('An active ECTA MSP CA-trusted officer identity is required to issue a license');
    }
    const fileName = `ECTA-LICENSE-${data.licenseNumber}.pdf`;
    const filePath = path.join(this.licensesDir, fileName);
    const doc = new PDFDocument({
      size: 'A4',
      margin: 0,
      info: {
        Title: `ECTA Export License - ${data.licenseNumber}`,
        Author: 'Ethiopian Coffee and Tea Authority',
        Subject: 'Coffee Export License',
        Keywords: 'ECTA, Export, License, Coffee, Ethiopia',
        CreationDate: new Date(),
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk) => chunks.push(chunk));

    const green = '#078930';
    const textColor = '#263238';
    const muted = '#596579';
    const panel = '#f7faf7';
    const edge = '#cbd9cc';
    const left = 42;
    const right = 553;
    const width = right - left;
    const fitText = (value: string | undefined, x: number, y: number, fieldWidth: number, fontSize = 9) => {
      doc.font('Helvetica').fontSize(fontSize).fillColor(textColor)
        .text(value || '—', x, y, { width: fieldWidth, height: 22, ellipsis: true, lineBreak: false });
    };
    const sectionTitle = (title: string, x: number, y: number, sectionWidth: number) => {
      doc.font('Helvetica-Bold').fontSize(9).fillColor(green)
        .text(title.toUpperCase(), x, y, { width: sectionWidth });
      doc.moveTo(x, y + 14).lineTo(x + sectionWidth, y + 14)
        .lineWidth(0.7).strokeColor(green).stroke();
    };

    doc.rect(0, 0, 595.28, 841.89).fill('#fff');
    doc.rect(13, 13, 569, 816).lineWidth(1.2).strokeColor(green).stroke();

    // Authority masthead
    doc.circle(76, 78, 29).lineWidth(2.5).strokeColor(green).stroke();
    doc.circle(76, 78, 23).lineWidth(0.8).strokeColor(green).stroke();
    doc.font('Helvetica-Bold').fontSize(10).fillColor(textColor)
      .text('ECTA', 52, 73, { width: 48, align: 'center' });
    doc.font('Helvetica-Bold').fontSize(6).fillColor(muted)
      .text('ETHIOPIA', 52, 84, { width: 48, align: 'center', characterSpacing: 0.8 });

    doc.font('Helvetica').fontSize(8).fillColor(muted)
      .text('FEDERAL DEMOCRATIC REPUBLIC OF ETHIOPIA', 119, 49, { width: 430, characterSpacing: 1.1 });
    doc.font('Helvetica-Bold').fontSize(15).fillColor(green)
      .text('ETHIOPIAN COFFEE AND TEA AUTHORITY', 119, 65, { width: 430 });
    doc.font('Helvetica').fontSize(8).fillColor(muted)
      .text('Ensuring quality · Promoting excellence in Ethiopian coffee', 119, 88, { width: 430 });
    doc.moveTo(left, 120).lineTo(right, 120).lineWidth(0.8).strokeColor(green).stroke();

    // License title and unique identifier
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(green)
      .text('OFFICIAL EXPORTER CERTIFICATE', left, 143, { characterSpacing: 1.8 });
    doc.font('Helvetica-Bold').fontSize(22).fillColor(textColor)
      .text('COFFEE EXPORT LICENSE', left, 160, { width: 315 });
    doc.roundedRect(380, 145, 173, 47, 5).fill(panel).strokeColor(green).lineWidth(0.8).stroke();
    doc.font('Helvetica').fontSize(7).fillColor(muted)
      .text('LICENSE NUMBER', 391, 153, { characterSpacing: 0.8 });
    doc.font('Helvetica-Bold').fontSize(10).fillColor(textColor)
      .text(data.licenseNumber, 391, 168, { width: 151, height: 18, ellipsis: true, lineBreak: false });

    // Issue and expiry dates
    doc.roundedRect(left, 210, width, 54, 4).fill(panel).strokeColor(edge).lineWidth(0.7).stroke();
    doc.rect(left, 210, 3, 54).fill(green);
    doc.font('Helvetica-Bold').fontSize(7).fillColor(muted)
      .text('ISSUED ON', 59, 221, { characterSpacing: 0.8 });
    doc.font('Helvetica-Bold').fontSize(10).fillColor(textColor)
      .text(new Date(data.approvalDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' }), 59, 237, { width: 225 });
    doc.moveTo(306, 219).lineTo(306, 255).lineWidth(0.7).strokeColor(edge).stroke();
    doc.font('Helvetica-Bold').fontSize(7).fillColor(muted)
      .text('VALID THROUGH', 326, 221, { characterSpacing: 0.8 });
    doc.font('Helvetica-Bold').fontSize(10).fillColor(textColor)
      .text(new Date(data.expiryDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' }), 326, 237, { width: 210 });

    // Exporter details in two compact columns
    sectionTitle('Licensed exporter details', left, 291, width);
    const cardY = 312;
    const cardHeight = 145;
    const cardGap = 12;
    const cardWidth = (width - cardGap) / 2;
    const drawCard = (x: number, fields: Array<{ label: string; value: string }>) => {
      doc.roundedRect(x, cardY, cardWidth, cardHeight, 4).fill(panel).strokeColor(edge).lineWidth(0.7).stroke();
      fields.forEach((field, index) => {
        const rowY = cardY + 13 + index * 42;
        doc.font('Helvetica-Bold').fontSize(7).fillColor(muted)
          .text(field.label.toUpperCase(), x + 12, rowY, { width: cardWidth - 24, characterSpacing: 0.5 });
        fitText(field.value, x + 12, rowY + 14, cardWidth - 24, 9);
      });
    };
    drawCard(left, [
      { label: 'Company name', value: data.companyName },
      { label: 'Registered address', value: data.companyAddress },
      { label: 'Tax identification number', value: data.tinNumber },
    ]);
    drawCard(left + cardWidth + cardGap, [
      { label: 'Contact person', value: data.contactPerson },
      { label: 'Email address', value: data.email },
      { label: 'Phone number', value: data.phone },
    ]);

    // License terms
    sectionTitle('License conditions', left, 483, width);
    const terms = [
      'This license is valid for export of Ethiopian coffee products only.',
      'The licensee must comply with all ECTA quality standards and regulations.',
      'All exports must be registered on the CECBS blockchain system.',
      'This license is non-transferable and remains property of ECTA.',
      'ECTA reserves the right to suspend or revoke this license for violations.',
    ];
    terms.forEach((term, index) => {
      const y = 507 + index * 17;
      doc.circle(48, y + 4, 1.8).fill(green);
      doc.font('Helvetica').fontSize(8.5).fillColor(textColor)
        .text(term, 58, y, { width: 485, height: 14, ellipsis: true, lineBreak: false });
    });

    // Verification and authorization
    const verificationData = JSON.stringify({
      license: data.licenseNumber,
      company: data.companyName,
      tin: data.tinNumber,
      issued: data.approvalDate,
      expires: data.expiryDate,
    });
    const verificationCode = crypto.createHash('sha256').update(verificationData).digest('hex').substring(0, 16).toUpperCase();
    const verificationY = 615;
    doc.roundedRect(left, verificationY, width, 130, 4).fill(panel).strokeColor(edge).lineWidth(0.7).stroke();
    sectionTitle('Authorized by', left + 14, verificationY + 14, 220);
    doc.font('Helvetica-Oblique').fontSize(15).fillColor(textColor)
      .text(data.approvedBy, left + 14, verificationY + 39, { width: 220, height: 22, ellipsis: true, lineBreak: false });
    doc.moveTo(left + 14, verificationY + 67).lineTo(left + 225, verificationY + 67).lineWidth(0.7).strokeColor(muted).stroke();
    doc.font('Helvetica').fontSize(7.5).fillColor(muted)
      .text('Director · Ethiopian Coffee and Tea Authority', left + 14, verificationY + 74, { width: 220 });
    doc.font('Helvetica').fontSize(6.5).fillColor(muted)
      .text(`Fabric MSP CA identity · ${signingCertificate.mspId} · serial ${signingCertificate.serialNumber}`, left + 14, verificationY + 91, { width: 220 });

    doc.moveTo(300, verificationY + 14).lineTo(300, verificationY + 115).lineWidth(0.7).strokeColor(edge).stroke();
    sectionTitle('Digital verification', 318, verificationY + 14, 221);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(textColor)
      .text(`Verification code  ${verificationCode}`, 318, verificationY + 39, { width: 221 });
    doc.font('Helvetica').fontSize(7).fillColor(muted)
      .text(`Signer  ${signingCertificate.subject.commonName} · ${signingCertificate.serialNumber}`, 318, verificationY + 57, { width: 221, height: 20, ellipsis: true, lineBreak: false });
    if (data.blockchainTxId) {
      doc.font('Helvetica').fontSize(7).fillColor(muted)
        .text(`Blockchain TX  ${data.blockchainTxId}`, 318, verificationY + 77, { width: 221, height: 20, ellipsis: true, lineBreak: false });
    }
    const verificationUrl = `${process.env.PUBLIC_URL || 'https://cecbs.et'}/api/v1/certificates/verify?type=ECTA_LICENSE&number=${encodeURIComponent(data.licenseNumber)}`;
    doc.font('Helvetica').fontSize(7).fillColor(green)
      .text('Verify MSP CA signature', 318, verificationY + 99, {
        width: 221,
        link: verificationUrl,
        underline: true,
      });

    // Footer
    doc.moveTo(left, 779).lineTo(right, 779).lineWidth(0.8).strokeColor(edge).stroke();
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(textColor)
      .text('ETHIOPIAN COFFEE AND TEA AUTHORITY', left, 790);
    doc.font('Helvetica').fontSize(7).fillColor(muted)
      .text('Addis Ababa, Ethiopia  ·  Secured by CECBS Blockchain', left, 803);
    doc.font('Helvetica').fontSize(7).fillColor(muted)
      .text(`Generated ${new Date().toLocaleString('en-GB')}`, 350, 803, { width: 203, align: 'right' });

    doc.end();
    const pdfBuffer = await new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    await writeFile(filePath, pdfBuffer);

    try {
      await DigitalSignatureService.signFileDetached(filePath, signingCertificate, {
        signerName: signingCertificate.subject.commonName,
        signerEmail: '',
        organization: signingCertificate.mspId,
        reason: `ECTA exporter license approval; verificationCode=${verificationCode}`,
        location: 'Ethiopian Coffee and Tea Authority',
        contactInfo: '',
        timestamp: new Date(),
        documentId: data.licenseNumber,
        documentType: 'ECTA_EXPORT_LICENSE',
        blockchainTxId: data.blockchainTxId,
      });
    } catch (error) {
      fs.rmSync(filePath, { force: true });
      fs.rmSync(`${filePath}.signature-chain.json`, { force: true });
      throw error;
    }

    const signedPdf = fs.readFileSync(filePath);
    const digitalSignature = crypto.sign('sha256', signedPdf, signingCertificate.pemPrivateKey).toString('base64');
    return { pdfPath: filePath, pdfBuffer: signedPdf, digitalSignature, verificationCode };
  }

  async verifyLicense(licenseNumber: string, verificationCode: string): Promise<boolean> {
    try {
      const filePath = this.getLicensePath(licenseNumber);
      if (!fs.existsSync(filePath)) return false;
      const verification = await DigitalSignatureService.verifyDocumentSignatures(filePath);
      return verification.isValid &&
        verification.signatures.some((signature) => signature.reason?.includes(`verificationCode=${verificationCode}`));
    } catch (error) {
      logger.error('License verification error:', error);
      return false;
    }
  }

  getLicensePath(licenseNumber: string): string {
    this.requireValidLicenseNumber(licenseNumber);
    return path.join(this.licensesDir, `ECTA-LICENSE-${licenseNumber}.pdf`);
  }
}

export default new LicensePdfService();
