/**
 * Generate branded, printable certificates for GoCBC portals.
 */

import { apiFetch } from '@/config/api.config';

export interface CertificateData {
  type: 'ECTA_LICENSE' | 'EXPORT_PERMIT' | 'PHYTOSANITARY' | 'QUALITY_CERTIFICATE' |
        'CERTIFICATE_OF_ORIGIN' | 'CUSTOMS_CLEARANCE' | 'BILL_OF_LADING' |
        'COMMERCIAL_INVOICE' | 'PACKING_LIST' | 'INSURANCE_CERTIFICATE' |
        'LC_APPLICATION' | 'FOREX_ALLOCATION' | 'PAYMENT_RECEIPT';
  number: string;
  issueDate: string;
  expiryDate?: string;
  issuer: {
    organization: string;
    officer: string;
    signature?: string;
  };
  recipient: {
    name: string;
    address?: string;
    tin?: string;
  };
  details: Record<string, any>;
  metadata?: {
    qrCode?: string;
    barcode?: string;
    verificationUrl?: string;
    transactionId?: string;
  };
  consortiumSignatures?: Array<{
    organization: string;
    organizationFullName: string;
    officer: string;
    role: string;
    signedAt: string;
    mspId: string;
  }>;
}

const ORGANIZATION_BRANDS = {
  ECTA: {
    name: 'Ethiopian Coffee & Tea Authority',
    shortName: 'ECTA',
    color: '#078930',
    footer: 'Ensuring Quality, Promoting Excellence in Ethiopian Coffee',
  },
  NBE: {
    name: 'National Bank of Ethiopia',
    shortName: 'NBE',
    color: '#4389f5',
    footer: 'Central Bank of the Federal Democratic Republic of Ethiopia',
  },
  CUSTOMS: {
    name: 'Ethiopian Customs Authority',
    shortName: 'ECA',
    color: '#e05b68',
    footer: 'Facilitating Trade, Protecting Borders',
  },
  SHIPPING: {
    name: 'Ethiopian Shipping & Logistics',
    shortName: 'ESL',
    color: '#31a6d8',
    footer: 'Connecting Ethiopia to the World',
  },
  BANKS: {
    name: 'Commercial Bank of Ethiopia',
    shortName: 'CBE',
    color: '#ae72d1',
    footer: 'Your Trusted Banking Partner',
  },
};

function getOrganizationBranding(type: CertificateData['type'], orgName: string) {
  const name = orgName.toLowerCase();
  if (name.includes('ecta') || name.includes('coffee')) return ORGANIZATION_BRANDS.ECTA;
  if (name.includes('nbe') || name.includes('national bank')) return ORGANIZATION_BRANDS.NBE;
  if (name.includes('customs')) return ORGANIZATION_BRANDS.CUSTOMS;
  if (name.includes('shipping')) return ORGANIZATION_BRANDS.SHIPPING;
  if (name.includes('bank')) return ORGANIZATION_BRANDS.BANKS;
  if (type === 'FOREX_ALLOCATION') return ORGANIZATION_BRANDS.NBE;
  if (type === 'CUSTOMS_CLEARANCE') return ORGANIZATION_BRANDS.CUSTOMS;
  if (type === 'BILL_OF_LADING') return ORGANIZATION_BRANDS.SHIPPING;
  if (type === 'PAYMENT_RECEIPT' || type === 'LC_APPLICATION') return ORGANIZATION_BRANDS.BANKS;
  return ORGANIZATION_BRANDS.ECTA;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
}

function labelFor(key: string): string {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/_/g, ' ')
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function validateCertificateData(data: CertificateData): string[] {
  const errors: string[] = [];
  if (!data.type) errors.push('Certificate type is required');
  if (!data.number?.trim()) errors.push('Certificate number is required');
  if (!data.issueDate || isNaN(Date.parse(data.issueDate))) errors.push('A valid issue date is required');
  if (data.expiryDate && isNaN(Date.parse(data.expiryDate))) errors.push('Expiry date must be a valid date');
  if (data.issueDate && data.expiryDate && new Date(data.expiryDate) <= new Date(data.issueDate)) {
    errors.push('Expiry date must be after issue date');
  }
  if (!data.issuer?.organization?.trim()) errors.push('Issuer organization is required');
  if (!data.issuer?.officer?.trim()) errors.push('Issuer officer name is required');
  if (!data.recipient?.name?.trim()) errors.push('Recipient name is required');
  if (!data.details || typeof data.details !== 'object') errors.push('Certificate details are required');
  if (data.consortiumSignatures?.some((signature) =>
    !signature.organization || !signature.officer || !signature.role ||
    !signature.mspId || !signature.signedAt || isNaN(Date.parse(signature.signedAt))
  )) {
    errors.push('Consortium signatures must include an organization, officer, role, MSP ID and valid timestamp');
  }
  return errors;
}

function generateCertificateHTML(data: CertificateData): string {
  const brand = getOrganizationBranding(data.type, data.issuer.organization);
  const typeNames: Record<CertificateData['type'], string> = {
    ECTA_LICENSE: 'Ethiopian Coffee Export License',
    EXPORT_PERMIT: 'Official Coffee Export Permit',
    PHYTOSANITARY: 'Phytosanitary Certificate',
    QUALITY_CERTIFICATE: 'Coffee Quality Certification',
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
  const title = typeNames[data.type] || 'Official Certificate';
  const details = Object.entries(data.details)
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([key, value]) => `
      <div class="detail">
        <span class="label">${escapeHtml(labelFor(key))}</span>
        <span class="value">${escapeHtml(typeof value === 'number' ? value.toLocaleString() : value)}</span>
      </div>
    `).join('');
  const signatures = data.consortiumSignatures || [];
  const signatureBlock = signatures.length
    ? `<div class="signatures">${signatures.map((signature) => `
        <div class="signature-card">
          <div class="signature-role">${escapeHtml(signature.role)}</div>
          <strong>${escapeHtml(signature.officer)}</strong>
          <span>${escapeHtml(signature.organizationFullName)}</span>
          <small>${escapeHtml(formatDate(signature.signedAt))} · ${escapeHtml(signature.mspId)}</small>
        </div>
      `).join('')}</div>
      <div class="ledger-note">CONSORTIUM SIGNED · ${signatures.length} ORGANIZATION${signatures.length === 1 ? '' : 'S'} RECORDED ON LEDGER</div>`
    : `<div class="single-signature">
        <span class="signature-script">${escapeHtml(data.issuer.signature || data.issuer.officer)}</span>
        <span class="signature-rule"></span>
        <strong>${escapeHtml(data.issuer.officer)}</strong>
        <small>${escapeHtml(data.issuer.organization)} · Authorized Signatory</small>
      </div>`;
  const verification = [
    data.metadata?.verificationUrl ? `<span>${escapeHtml(data.metadata.verificationUrl)}</span>` : '',
    data.metadata?.transactionId ? `<span class="mono">TX · ${escapeHtml(data.metadata.transactionId)}</span>` : '',
  ].filter(Boolean).join('');

  return `<!doctype html>
  <html lang="en">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)} · ${escapeHtml(data.number)}</title>
    <style>
      @page { size: A4 portrait; margin: 0; }
      * { box-sizing: border-box; }
      html, body { width: 210mm; height: 297mm; margin: 0; }
      body {
        overflow: hidden;
        color: #263238;
        background: #fff;
        font-family: Arial, Helvetica, sans-serif;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      .sheet {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 5mm;
        width: 210mm;
        height: 297mm;
        padding: 12mm 13mm 10mm;
        border: 1.2mm solid ${brand.color};
        box-shadow: inset 0 0 0 1mm #fff, inset 0 0 0 1.3mm ${brand.color};
        background: #fff;
      }
      .header {
        display: grid;
        grid-template-columns: 22mm 1fr;
        align-items: center;
        gap: 6mm;
        padding-bottom: 5mm;
        border-bottom: 1px solid #d6dfd7;
      }
      .seal {
        width: 20mm;
        height: 20mm;
        display: grid;
        place-content: center;
        border: 1.2mm solid ${brand.color};
        border-radius: 50%;
        color: #263238;
        text-align: center;
        font-size: 8pt;
        font-weight: 800;
        letter-spacing: .5pt;
        box-shadow: inset 0 0 0 1mm #fff, inset 0 0 0 1.3mm ${brand.color};
      }
      .seal small { margin-top: 1mm; font-size: 5.5pt; letter-spacing: 1pt; }
      .country { color: #596579; font-size: 8pt; letter-spacing: 1.2pt; text-transform: uppercase; }
      .authority { margin-top: 1.5mm; color: ${brand.color}; font-size: 14pt; font-weight: 700; }
      .tagline { margin-top: 1mm; color: #596579; font-size: 8pt; }
      .hero {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 8mm;
      }
      .eyebrow { color: ${brand.color}; font-size: 8pt; font-weight: 700; letter-spacing: 2pt; text-transform: uppercase; }
      h1 { margin: 2mm 0 0; color: #263238; font-size: 22pt; line-height: 1.1; text-transform: uppercase; }
      .number { flex: 0 0 auto; padding: 3mm 4mm; border: 1px solid ${brand.color}; border-radius: 2mm; background: #f4f8f4; text-align: right; }
      .number span { display: block; color: #596579; font-size: 6.5pt; letter-spacing: 1pt; text-transform: uppercase; }
      .number strong { display: block; max-width: 62mm; margin-top: 1mm; color: #263238; font: 700 10pt Arial, sans-serif; overflow-wrap: anywhere; }
      .dates { display: flex; gap: 4mm; }
      .date-card { flex: 1; padding: 3mm 4mm; border-left: 1mm solid ${brand.color}; background: #f4f8f4; }
      .date-card span { display: block; color: #596579; font-size: 7pt; letter-spacing: .8pt; text-transform: uppercase; }
      .date-card strong { display: block; margin-top: 1mm; color: #263238; font-size: 9pt; }
      .columns { display: grid; grid-template-columns: 0.9fr 1.1fr; gap: 5mm; }
      .column { display: flex; flex-direction: column; gap: 4mm; min-width: 0; }
      .panel { padding: 4mm; border: 1px solid #cbd9cc; border-radius: 2mm; background: #fff; }
      .panel-title { margin: 0 0 3mm; padding-bottom: 2mm; border-bottom: 1px solid ${brand.color}; color: ${brand.color}; font-size: 9pt; font-weight: 700; letter-spacing: 1.2pt; text-transform: uppercase; }
      .recipient-name { margin: 0 0 2mm; color: #263238; font-size: 15pt; font-weight: 700; line-height: 1.2; overflow-wrap: anywhere; }
      .recipient-line { margin: 1.2mm 0; color: #46515e; font-size: 8.5pt; overflow-wrap: anywhere; }
      .detail-list { display: grid; gap: 1.8mm; }
      .detail { display: grid; grid-template-columns: minmax(27mm, .8fr) 1.2fr; gap: 2mm; padding-bottom: 1.3mm; border-bottom: 1px solid #e1e6e2; break-inside: avoid; }
      .detail:last-child { border-bottom: 0; }
      .label { color: #596579; font-size: 7.5pt; font-weight: 700; }
      .value { color: #263238; font-size: 8pt; overflow-wrap: anywhere; }
      .bottom-row { display: grid; grid-template-columns: 1fr 1fr; gap: 5mm; }
      .bottom-row.single { grid-template-columns: 1fr; }
      .single-signature { display: flex; flex-direction: column; align-items: flex-start; }
      .signature-script { color: #263238; font: italic 15pt Georgia, serif; }
      .signature-rule { width: 70mm; max-width: 100%; margin: 2mm 0; border-top: 1px solid #809080; }
      .single-signature strong { color: #263238; font-size: 8.5pt; }
      .single-signature small, .signature-card small { margin-top: 1mm; color: #596579; font-size: 7pt; }
      .signatures { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2mm; }
      .signature-card { display: flex; flex-direction: column; padding: 2.5mm; border: 1px solid ${brand.color}; border-radius: 1.5mm; background: #f7faf7; }
      .signature-card strong { color: #263238; font-size: 7.5pt; }
      .signature-card span { margin-top: 1mm; color: #46515e; font-size: 7pt; }
      .signature-role { margin-bottom: 1mm; color: ${brand.color}; font-size: 6.5pt; font-weight: 700; letter-spacing: .6pt; text-transform: uppercase; }
      .ledger-note { margin-top: 2mm; color: ${brand.color}; font-size: 6.5pt; font-weight: 700; letter-spacing: .5pt; }
      .verification { display: flex; flex-direction: column; gap: 1.5mm; color: #46515e; font-size: 7pt; overflow-wrap: anywhere; }
      .verification strong { color: ${brand.color}; font-size: 8pt; letter-spacing: .7pt; text-transform: uppercase; }
      .mono { font-family: 'Courier New', monospace; }
      .footer { display: flex; justify-content: space-between; gap: 5mm; margin-top: auto; padding-top: 3mm; border-top: 1px solid ${brand.color}; color: #596579; font-size: 7pt; }
      .footer strong { display: block; margin-bottom: 1mm; color: #263238; font-size: 7.5pt; }
      .footer-right { text-align: right; }
      @media print {
        html, body, .sheet { width: 210mm; height: 297mm; }
        body { margin: 0; }
      }
    </style>
  </head>
  <body>
    <main class="sheet">
      <header class="header">
        <div class="seal">${escapeHtml(brand.shortName)}<small>ETHIOPIA</small></div>
        <div>
          <div class="country">Federal Democratic Republic of Ethiopia</div>
          <div class="authority">${escapeHtml(data.issuer.organization)}</div>
          <div class="tagline">${escapeHtml(brand.footer)}</div>
        </div>
      </header>
      <section class="hero">
        <div><div class="eyebrow">Official Certificate</div><h1>${escapeHtml(title)}</h1></div>
        <div class="number"><span>Certificate Number</span><strong>${escapeHtml(data.number)}</strong></div>
      </section>
      <section class="dates">
        <div class="date-card"><span>Issue Date</span><strong>${escapeHtml(formatDate(data.issueDate))}</strong></div>
        <div class="date-card"><span>Validity</span><strong>${data.expiryDate ? `Through ${escapeHtml(formatDate(data.expiryDate))}` : 'Valid indefinitely'}</strong></div>
      </section>
      <section class="columns">
        <div class="column">
          <section class="panel">
            <h2 class="panel-title">Issued To</h2>
            <p class="recipient-name">${escapeHtml(data.recipient.name)}</p>
            ${data.recipient.tin ? `<p class="recipient-line"><strong>TIN</strong> · ${escapeHtml(data.recipient.tin)}</p>` : ''}
            ${data.recipient.address ? `<p class="recipient-line">${escapeHtml(data.recipient.address)}</p>` : ''}
          </section>
        </div>
        <div class="column">
          <section class="panel">
            <h2 class="panel-title">Certificate Details</h2>
            <div class="detail-list">${details || '<div class="value">No additional details provided.</div>'}</div>
          </section>
        </div>
      </section>
      <section class="bottom-row${verification ? '' : ' single'}">
        <section class="panel">
          <h2 class="panel-title">${signatures.length ? 'Consortium Signatures' : 'Authorized Signature'}</h2>
          ${signatureBlock}
        </section>
        ${verification ? `<section class="panel verification"><strong>Digital Verification</strong>${verification}</section>` : ''}
      </section>
      <footer class="footer">
        <div><strong>${escapeHtml(brand.name)} (${escapeHtml(brand.shortName)})</strong>${escapeHtml(brand.footer)}</div>
        <div class="footer-right">Generated ${escapeHtml(formatDate(new Date().toISOString()))}<br>CECBS · ${escapeHtml(data.number)}</div>
      </footer>
    </main>
  </body>
  </html>`;
}

export async function downloadCertificate(data: CertificateData): Promise<void> {
  const errors = validateCertificateData(data);
  if (errors.length) {
    throw new Error(`Certificate validation failed:\n${errors.join('\n')}`);
  }

  const isEctaLicense = data.type === 'ECTA_LICENSE';
  const response = isEctaLicense
    ? await apiFetch(`/exporters/licenses/${encodeURIComponent(data.number)}/download`)
    : await apiFetch('/certificates/issue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });

  if (!response.ok) {
    let message = `Certificate request failed (${response.status})`;
    try {
      const error = await response.json();
      message = error?.error?.message || message;
    } catch {
      // Keep the HTTP status message when the server does not return JSON.
    }
    throw new Error(message);
  }

  const pdfBlob = await response.blob();
  if (pdfBlob.type !== 'application/pdf') {
    throw new Error('The certificate service returned a non-PDF response');
  }
  const downloadUrl = URL.createObjectURL(pdfBlob);
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = getCertificateFilename(data.type, data.number);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
}

export function getCertificateFilename(type: CertificateData['type'], number: string): string {
  if (!type || !number) throw new Error('Certificate type and number are required for filename generation');
  const typeSlug = type.replace(/_/g, '-').toLowerCase();
  const sanitizedNumber = number.replace(/[^a-zA-Z0-9-]/g, '_').substring(0, 100);
  const timestamp = new Date().toISOString().split('T')[0];
  return `${typeSlug}-${sanitizedNumber}-${timestamp}.pdf`;
}

export default { downloadCertificate, getCertificateFilename };
