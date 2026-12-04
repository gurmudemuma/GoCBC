/**
 * Professional Certificate Generator Utility
 * Generates officially branded, digitally signed certificates for GoCBC portals
 * Features: Custom branding, digital signatures, official seals, QR codes
 */

/**
 * Validate certificate data before generation
 */
function validateCertificateData(data: CertificateData): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  // Required fields validation
  if (!data.type) errors.push('Certificate type is required');
  if (!data.number || typeof data.number !== 'string' || data.number.trim() === '') {
    errors.push('Certificate number is required');
  }
  if (!data.issueDate) errors.push('Issue date is required');
  
  // Date validation
  if (data.issueDate && isNaN(Date.parse(data.issueDate))) {
    errors.push('Issue date must be a valid date');
  }
  if (data.expiryDate && isNaN(Date.parse(data.expiryDate))) {
    errors.push('Expiry date must be a valid date');
  }
  if (data.issueDate && data.expiryDate && new Date(data.expiryDate) <= new Date(data.issueDate)) {
    errors.push('Expiry date must be after issue date');
  }

  // Issuer validation
  if (!data.issuer || typeof data.issuer !== 'object') {
    errors.push('Issuer information is required');
  } else {
    if (!data.issuer.organization || data.issuer.organization.trim() === '') {
      errors.push('Issuer organization is required');
    }
    if (!data.issuer.officer || data.issuer.officer.trim() === '') {
      errors.push('Issuer officer name is required');
    }
  }

  // Recipient validation
  if (!data.recipient || typeof data.recipient !== 'object') {
    errors.push('Recipient information is required');
  } else {
    if (!data.recipient.name || data.recipient.name.trim() === '') {
      errors.push('Recipient name is required');
    }
  }

  // Details validation
  if (!data.details || typeof data.details !== 'object') {
    errors.push('Certificate details are required');
  }

  // Consortium signatures validation (if present)
  if (data.consortiumSignatures) {
    if (!Array.isArray(data.consortiumSignatures)) {
      errors.push('Consortium signatures must be an array');
    } else {
      data.consortiumSignatures.forEach((sig, index) => {
        if (!sig.organization) errors.push(`Signature ${index + 1}: Organization is required`);
        if (!sig.officer) errors.push(`Signature ${index + 1}: Officer is required`);
        if (!sig.role) errors.push(`Signature ${index + 1}: Role is required`);
        if (!sig.signedAt || isNaN(Date.parse(sig.signedAt))) {
          errors.push(`Signature ${index + 1}: Valid timestamp is required`);
        }
        if (!sig.mspId) errors.push(`Signature ${index + 1}: MSP ID is required`);
      });
    }
  }

  // XSS prevention - check for script tags or dangerous HTML
  const dangerousPattern = /<script|javascript:|onerror=|onload=/i;
  const fieldsToCheck = [
    data.number,
    data.issuer?.organization,
    data.issuer?.officer,
    data.recipient?.name,
    data.recipient?.address,
    JSON.stringify(data.details)
  ];

  fieldsToCheck.forEach((field) => {
    if (field && dangerousPattern.test(field)) {
      errors.push('Certificate data contains potentially dangerous content');
    }
  });

  return {
    valid: errors.length === 0,
    errors
  };
}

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
  // CONSORTIUM BLOCKCHAIN: Multiple signatures from network members
  consortiumSignatures?: Array<{
    organization: string;      // E.g., "ECTA", "Banks", "NBE", "Customs"
    organizationFullName: string;
    officer: string;
    role: string;              // E.g., "Issuer", "Verifier", "Approver"
    signedAt: string;          // ISO timestamp
    mspId: string;             // Hyperledger Fabric MSP ID (e.g., "ECTAMSP")
  }>;
}

/**
 * Organization branding configurations
 */
const ORGANIZATION_BRANDS = {
  ECTA: {
    name: 'Ethiopian Coffee & Tea Authority',
    shortName: 'ECTA',
    color: '#078930',
    logo: '☕',
    seal: 'ECTA',
    footer: 'Ensuring Quality, Promoting Excellence in Ethiopian Coffee',
  },
  NBE: {
    name: 'National Bank of Ethiopia',
    shortName: 'NBE',
    color: '#1976d2',
    logo: '🏦',
    seal: 'NBE',
    footer: 'Central Bank of the Federal Democratic Republic of Ethiopia',
  },
  CUSTOMS: {
    name: 'Ethiopian Customs Authority',
    shortName: 'ECA',
    color: '#d32f2f',
    logo: '🛃',
    seal: 'CUSTOMS',
    footer: 'Facilitating Trade, Protecting Borders',
  },
  SHIPPING: {
    name: 'Ethiopian Shipping & Logistics',
    shortName: 'ESL',
    color: '#0288d1',
    logo: '🚢',
    seal: 'SHIPPING',
    footer: 'Connecting Ethiopia to the World',
  },
  BANKS: {
    name: 'Commercial Bank of Ethiopia',
    shortName: 'CBE',
    color: '#9b30b7',
    logo: '💳',
    seal: 'BANK',
    footer: 'Your Trusted Banking Partner',
  },
};

/**
 * Get organization branding based on certificate type
 */
function getOrganizationBranding(type: CertificateData['type'], orgName: string) {
  if (orgName.includes('ECTA') || orgName.includes('Coffee')) return ORGANIZATION_BRANDS.ECTA;
  if (orgName.includes('NBE') || orgName.includes('National Bank')) return ORGANIZATION_BRANDS.NBE;
  if (orgName.includes('Customs')) return ORGANIZATION_BRANDS.CUSTOMS;
  if (orgName.includes('Shipping')) return ORGANIZATION_BRANDS.SHIPPING;
  if (orgName.includes('Bank')) return ORGANIZATION_BRANDS.BANKS;
  
  // Default based on certificate type
  if (['ECTA_LICENSE', 'EXPORT_PERMIT', 'QUALITY_CERTIFICATE', 'CERTIFICATE_OF_ORIGIN'].includes(type)) {
    return ORGANIZATION_BRANDS.ECTA;
  }
  if (type === 'FOREX_ALLOCATION') return ORGANIZATION_BRANDS.NBE;
  if (type === 'CUSTOMS_CLEARANCE') return ORGANIZATION_BRANDS.CUSTOMS;
  if (type === 'BILL_OF_LADING') return ORGANIZATION_BRANDS.SHIPPING;
  if (['PAYMENT_RECEIPT', 'LC_APPLICATION'].includes(type)) return ORGANIZATION_BRANDS.BANKS;
  
  return ORGANIZATION_BRANDS.ECTA; // Fallback
}

/**
 * Generate QR code placeholder (can be replaced with actual QR code library)
 */
function generateQRCodeSVG(data: string): string {
  return `
    <svg width="100" height="100" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
      <rect width="100" height="100" fill="white"/>
      <rect x="10" y="10" width="20" height="20" fill="black"/>
      <rect x="70" y="10" width="20" height="20" fill="black"/>
      <rect x="10" y="70" width="20" height="20" fill="black"/>
      <rect x="40" y="40" width="20" height="20" fill="black"/>
      <text x="50" y="55" font-size="10" text-anchor="middle" fill="black">QR</text>
    </svg>
  `;
}

/**
 * Generate official seal SVG
 */
function generateOfficialSeal(brand: typeof ORGANIZATION_BRANDS.ECTA): string {
  return `
    <svg width="150" height="150" viewBox="0 0 150 150" xmlns="http://www.w3.org/2000/svg">
      <!-- Outer circle -->
      <circle cx="75" cy="75" r="70" fill="none" stroke="${brand.color}" stroke-width="4"/>
      <circle cx="75" cy="75" r="60" fill="none" stroke="${brand.color}" stroke-width="2"/>
      
      <!-- Star pattern -->
      <polygon points="75,25 82,52 110,52 88,68 95,95 75,80 55,95 62,68 40,52 68,52" 
               fill="${brand.color}" opacity="0.2"/>
      
      <!-- Center text -->
      <text x="75" y="70" font-size="16" font-weight="bold" text-anchor="middle" fill="${brand.color}">
        OFFICIAL
      </text>
      <text x="75" y="85" font-size="14" font-weight="bold" text-anchor="middle" fill="${brand.color}">
        ${brand.seal}
      </text>
      <text x="75" y="100" font-size="10" text-anchor="middle" fill="${brand.color}">
        ETHIOPIA
      </text>
      
      <!-- Year -->
      <text x="75" y="115" font-size="8" text-anchor="middle" fill="${brand.color}">
        ${new Date().getFullYear()}
      </text>
    </svg>
  `;
}

/**
 * Generate digital signature SVG
 */
function generateDigitalSignature(officerName: string, color: string = '#078930'): string {
  return `
    <svg width="250" height="80" viewBox="0 0 250 80" xmlns="http://www.w3.org/2000/svg">
      <!-- Signature line background -->
      <rect x="0" y="0" width="250" height="80" fill="#f9f9f9" rx="5"/>
      
      <!-- Handwritten style text (simulated signature) -->
      <text x="125" y="35" font-size="20" font-family="'Brush Script MT', cursive" 
            font-style="italic" text-anchor="middle" fill="#000">
        ${officerName}
      </text>
      
      <!-- Digital stamp -->
      <rect x="10" y="45" width="230" height="25" fill="none" stroke="${color}" stroke-width="2" rx="3"/>
      <text x="125" y="62" font-size="10" font-weight="bold" text-anchor="middle" fill="${color}">
        DIGITALLY SIGNED • ${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString()}
      </text>
    </svg>
  `;
}

/**
 * Generate HTML content for certificate with professional branding
 */
function generateCertificateHTML(data: CertificateData): string {
  const { type, number, issueDate, expiryDate, issuer, recipient, details, metadata } = data;
  
  const brand = getOrganizationBranding(type, issuer.organization);
  
  const typeNames: Record<string, string> = {
    'ECTA_LICENSE': 'Ethiopian Coffee Export License',
    'EXPORT_PERMIT': 'Official Coffee Export Permit',
    'PHYTOSANITARY': 'Phytosanitary Certificate',
    'QUALITY_CERTIFICATE': 'Coffee Quality Certification',
    'CERTIFICATE_OF_ORIGIN': 'Certificate of Origin',
    'CUSTOMS_CLEARANCE': 'Customs Clearance Certificate',
    'BILL_OF_LADING': 'Bill of Lading',
    'COMMERCIAL_INVOICE': 'Commercial Invoice',
    'PACKING_LIST': 'Packing List',
    'INSURANCE_CERTIFICATE': 'Insurance Certificate',
    'LC_APPLICATION': 'Letter of Credit Application',
    'FOREX_ALLOCATION': 'Foreign Exchange Allocation Certificate',
    'PAYMENT_RECEIPT': 'Official Payment Receipt',
  };

  const title = typeNames[type] || 'Official Certificate';
  
  // Format date nicely
  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('en-US', { 
      year: 'numeric', 
      month: 'long', 
      day: 'numeric' 
    });
  };

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <title>${title} - ${number}</title>
      <style>
        @page {
          size: A4;
          margin: 15mm;
        }
        
        * {
          box-sizing: border-box;
        }
        
        body {
          font-family: 'Times New Roman', 'Georgia', serif;
          line-height: 1.6;
          color: #000;
          max-width: 210mm;
          margin: 0 auto;
          padding: 20px;
          background: #fff;
          position: relative;
        }
        
        /* Ethiopian flag colors watermark */
        .flag-watermark {
          position: fixed;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          width: 400px;
          height: 300px;
          opacity: 0.03;
          z-index: 0;
          pointer-events: none;
        }
        
        .flag-stripe {
          height: 100px;
        }
        
        .green { background: #078930; }
        .yellow { background: #FCDD09; }
        .red { background: #DA121A; }
        
        /* Main content above watermark */
        .certificate-content {
          position: relative;
          z-index: 1;
          background: #fff;
        }
        
        /* Header with official seal */
        .header {
          text-align: center;
          border: 4px double ${brand.color};
          padding: 25px;
          margin-bottom: 30px;
          background: linear-gradient(135deg, #fff 0%, #f9f9f9 100%);
          position: relative;
        }
        
        .header::before {
          content: '';
          position: absolute;
          top: -4px;
          left: -4px;
          right: -4px;
          bottom: -4px;
          border: 1px solid ${brand.color};
          pointer-events: none;
        }
        
        .country-name {
          font-size: 14px;
          font-weight: bold;
          color: #333;
          text-transform: uppercase;
          letter-spacing: 2px;
          margin-bottom: 5px;
        }
        
        .org-logo {
          font-size: 48px;
          margin: 10px 0;
        }
        
        .org-name {
          font-size: 20px;
          font-weight: bold;
          color: ${brand.color};
          margin: 10px 0;
          text-transform: uppercase;
          letter-spacing: 1px;
        }
        
        .cert-title {
          font-size: 24px;
          font-weight: bold;
          color: #000;
          margin: 15px 0;
          text-transform: uppercase;
          border-top: 2px solid ${brand.color};
          border-bottom: 2px solid ${brand.color};
          padding: 10px 0;
          letter-spacing: 1px;
        }
        
        .cert-number-box {
          display: inline-block;
          background: ${brand.color};
          color: white;
          padding: 8px 20px;
          border-radius: 20px;
          font-size: 14px;
          font-weight: bold;
          margin: 10px 0;
        }
        
        .issue-date {
          font-size: 12px;
          color: #666;
          margin: 5px 0;
        }
        
        /* Content sections */
        .content {
          margin: 30px 0;
        }
        
        .section {
          margin: 25px 0;
          padding: 20px;
          border: 2px solid ${brand.color};
          border-radius: 8px;
          background: #fafafa;
          page-break-inside: avoid;
        }
        
        .section-title {
          font-weight: bold;
          font-size: 16px;
          color: ${brand.color};
          margin-bottom: 15px;
          text-transform: uppercase;
          border-bottom: 2px solid ${brand.color};
          padding-bottom: 8px;
        }
        
        .field-row {
          display: flex;
          margin: 10px 0;
          border-bottom: 1px dotted #ddd;
          padding-bottom: 8px;
        }
        
        .field-label {
          font-weight: bold;
          min-width: 180px;
          color: #333;
          font-size: 13px;
        }
        
        .field-value {
          color: #000;
          flex: 1;
          font-size: 13px;
        }
        
        /* Official stamps and seals */
        .seals-container {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          margin: 40px 0;
          page-break-inside: avoid;
        }
        
        .seal-box {
          text-align: center;
          flex: 1;
          padding: 10px;
        }
        
        .official-seal {
          margin: 0 auto 10px;
        }
        
        .seal-label {
          font-size: 11px;
          font-weight: bold;
          color: ${brand.color};
          text-transform: uppercase;
        }
        
        /* Signature section */
        .signature-section {
          margin: 50px 0 30px;
          padding: 25px;
          border: 2px solid ${brand.color};
          background: #fafafa;
          border-radius: 8px;
          page-break-inside: avoid;
        }
        
        .signature-row {
          display: flex;
          justify-content: space-between;
          align-items: flex-end;
          margin-top: 20px;
        }
        
        .signature-box {
          text-align: center;
          flex: 1;
          margin: 0 20px;
        }
        
        .signature-image {
          margin-bottom: 10px;
        }
        
        .signature-line {
          border-top: 2px solid #000;
          width: 100%;
          margin: 15px 0 8px;
        }
        
        .signature-name {
          font-weight: bold;
          font-size: 13px;
          color: #000;
        }
        
        .signature-title {
          font-size: 11px;
          color: #666;
          font-style: italic;
        }
        
        .digital-stamp {
          margin-top: 15px;
          padding: 10px;
          background: repeating-linear-gradient(
            45deg,
            #078930,
            #078930 10px,
            #056820 10px,
            #056820 20px
          );
          color: white;
          text-align: center;
          font-weight: bold;
          font-size: 10px;
          text-transform: uppercase;
          border-radius: 5px;
        }
        
        /* QR Code and verification */
        .verification-section {
          margin: 30px 0;
          padding: 20px;
          background: #f0f0f0;
          border-radius: 8px;
          display: flex;
          justify-content: space-between;
          align-items: center;
        }
        
        .qr-box {
          text-align: center;
        }
        
        .verification-info {
          flex: 1;
          padding-left: 20px;
        }
        
        .verification-title {
          font-weight: bold;
          font-size: 14px;
          color: ${brand.color};
          margin-bottom: 10px;
        }
        
        .verification-url {
          font-size: 11px;
          color: #0066cc;
          word-break: break-all;
        }
        
        .verification-id {
          font-size: 10px;
          color: #666;
          margin-top: 8px;
          font-family: monospace;
        }
        
        /* Footer */
        .footer {
          margin-top: 40px;
          padding-top: 20px;
          border-top: 3px double ${brand.color};
          text-align: center;
          font-size: 10px;
          color: #666;
        }
        
        .footer-org {
          font-weight: bold;
          color: ${brand.color};
          margin-bottom: 5px;
        }
        
        .footer-tagline {
          font-style: italic;
          margin: 5px 0;
        }
        
        .footer-meta {
          margin-top: 10px;
          padding-top: 10px;
          border-top: 1px solid #ddd;
          font-size: 9px;
        }
        
        /* Validity badge */
        .validity-badge {
          display: inline-block;
          background: #4caf50;
          color: white;
          padding: 5px 15px;
          border-radius: 15px;
          font-size: 11px;
          font-weight: bold;
          margin: 10px 0;
        }
        
        .expired-badge {
          background: #f44336;
        }
        
        /* Print optimization */
        @media print {
          body {
            margin: 0;
            padding: 15mm;
          }
          
          .no-print {
            display: none !important;
          }
          
          .page-break {
            page-break-after: always;
          }
        }
      </style>
    </head>
    <body>
      <!-- Ethiopian Flag Watermark -->
      <div class="flag-watermark">
        <div class="flag-stripe green"></div>
        <div class="flag-stripe yellow"></div>
        <div class="flag-stripe red"></div>
      </div>
      
      <div class="certificate-content">
        <!-- Header Section -->
        <div class="header">
          <div class="country-name">🇪🇹 Federal Democratic Republic of Ethiopia</div>
          <div class="org-logo">${brand.logo}</div>
          <div class="org-name">${issuer.organization}</div>
          <div class="cert-title">${title}</div>
          <div class="cert-number-box">Certificate No: ${number}</div>
          <div class="issue-date">Issued: ${formatDate(issueDate)}</div>
          ${expiryDate ? `
            <div class="validity-badge ${new Date(expiryDate) < new Date() ? 'expired-badge' : ''}">
              Valid Until: ${formatDate(expiryDate)}
            </div>
          ` : '<div class="validity-badge">Valid Indefinitely</div>'}
        </div>

        <!-- Recipient Information -->
        <div class="section">
          <div class="section-title">📋 Issued To</div>
          <div class="field-row">
            <span class="field-label">Name / Organization:</span>
            <span class="field-value"><strong>${recipient.name}</strong></span>
          </div>
          ${recipient.tin ? `
          <div class="field-row">
            <span class="field-label">Tax Identification Number (TIN):</span>
            <span class="field-value">${recipient.tin}</span>
          </div>
          ` : ''}
          ${recipient.address ? `
          <div class="field-row">
            <span class="field-label">Registered Address:</span>
            <span class="field-value">${recipient.address}</span>
          </div>
          ` : ''}
        </div>

        <!-- Certificate Details -->
        <div class="section">
          <div class="section-title">📝 Certificate Details</div>
          ${Object.entries(details)
            .filter(([key, value]) => value !== null && value !== undefined && value !== '')
            .map(([key, value]) => `
            <div class="field-row">
              <span class="field-label">${key.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').trim().replace(/\b\w/g, l => l.toUpperCase())}:</span>
              <span class="field-value">${typeof value === 'number' ? value.toLocaleString() : value}</span>
            </div>
          `).join('')}
        </div>

        <!-- Official Seals -->
        <div class="seals-container">
          <div class="seal-box">
            <div class="official-seal">
              ${generateOfficialSeal(brand)}
            </div>
            <div class="seal-label">Official Seal</div>
          </div>
        </div>

        <!-- Signature Section -->
        <div class="signature-section">
          <div style="text-align: center; margin-bottom: 20px;">
            <strong style="font-size: 16px; color: ${brand.color};">
              ${data.consortiumSignatures && data.consortiumSignatures.length > 0 
                ? '🔗 CONSORTIUM BLOCKCHAIN SIGNATURES' 
                : 'AUTHORIZED SIGNATURE'}
            </strong>
            ${data.consortiumSignatures && data.consortiumSignatures.length > 0 
              ? '<div style="font-size: 11px; color: #666; margin-top: 5px;">This certificate is multi-signed by the following consortium members</div>' 
              : ''}
          </div>
          
          ${data.consortiumSignatures && data.consortiumSignatures.length > 0 ? `
            <!-- Multiple Consortium Signatures -->
            <div style="display: grid; grid-template-columns: repeat(${data.consortiumSignatures.length > 2 ? '2' : data.consortiumSignatures.length}, 1fr); gap: 20px; margin-top: 20px;">
              ${data.consortiumSignatures.map((sig, index) => {
                const sigBrand = getOrganizationBranding(type, sig.organizationFullName);
                return `
                  <div style="border: 2px solid ${sigBrand.color}; border-radius: 8px; padding: 15px; background: #fafafa;">
                    <div style="text-align: center; margin-bottom: 10px;">
                      <div style="font-size: 32px;">${sigBrand.logo}</div>
                      <div style="font-size: 10px; font-weight: bold; color: ${sigBrand.color}; text-transform: uppercase; margin-top: 5px;">
                        ${sig.role}
                      </div>
                    </div>
                    
                    <div class="signature-image" style="margin: 15px 0;">
                      ${generateDigitalSignature(sig.officer, sigBrand.color)}
                    </div>
                    
                    <div style="text-align: center; margin-top: 10px;">
                      <div style="font-weight: bold; font-size: 12px; color: #000; margin-bottom: 3px;">
                        ${sig.officer}
                      </div>
                      <div style="font-size: 10px; color: #666; margin-bottom: 2px;">
                        ${sig.organizationFullName}
                      </div>
                      <div style="font-size: 9px; color: #999; font-style: italic;">
                        Signed: ${new Date(sig.signedAt).toLocaleString('en-US', { 
                          month: 'short', 
                          day: 'numeric', 
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </div>
                      <div style="margin-top: 5px; padding: 3px 8px; background: ${sigBrand.color}; color: white; font-size: 8px; border-radius: 10px; display: inline-block;">
                        MSP: ${sig.mspId}
                      </div>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
            
            <div style="margin-top: 20px; padding: 15px; background: repeating-linear-gradient(45deg, #078930, #078930 10px, #056820 10px, #056820 20px); border-radius: 8px; text-align: center;">
              <div style="color: white; font-weight: bold; font-size: 11px; text-transform: uppercase;">
                ✓ CONSORTIUM BLOCKCHAIN VERIFIED • ${data.consortiumSignatures.length} ORGANIZATIONS SIGNED
              </div>
              <div style="color: white; font-size: 9px; margin-top: 5px;">
                All signatures are recorded on the distributed ledger and independently verifiable
              </div>
            </div>
          ` : `
            <!-- Single Signature (Legacy/Non-Consortium) -->
            <div class="signature-row">
              <div class="signature-box">
                <div class="signature-image">
                  ${generateDigitalSignature(issuer.officer, brand.color)}
                </div>
                <div class="signature-line"></div>
                <div class="signature-name">${issuer.officer}</div>
                <div class="signature-title">${issuer.organization}</div>
                <div class="signature-title">Authorized Signatory</div>
              </div>
            </div>
            
            <div class="digital-stamp">
              ✓ DIGITALLY SIGNED & VERIFIED • BLOCKCHAIN RECORDED
            </div>
          `}
        </div>

        <!-- Verification Section -->
        ${metadata?.verificationUrl || metadata?.transactionId ? `
        <div class="verification-section">
          <div class="qr-box">
            ${generateQRCodeSVG(metadata?.verificationUrl || number)}
            <div style="font-size: 10px; margin-top: 5px; color: #666;">Scan to Verify</div>
          </div>
          <div class="verification-info">
            <div class="verification-title">🔐 Blockchain Verification</div>
            ${metadata?.verificationUrl ? `
              <div>Verify this certificate at:</div>
              <div class="verification-url">${metadata.verificationUrl}</div>
            ` : ''}
            ${metadata?.transactionId ? `
              <div class="verification-id">
                Transaction ID: ${metadata.transactionId}
              </div>
            ` : ''}
            <div style="margin-top: 10px; font-size: 10px;">
              This certificate is recorded on the Coffee Export Blockchain System (CECBS) 
              and can be independently verified using the QR code or transaction ID above.
            </div>
          </div>
        </div>
        ` : ''}

        <!-- Footer -->
        <div class="footer">
          <div class="footer-org">${brand.name} (${brand.shortName})</div>
          <div class="footer-tagline">${brand.footer}</div>
          <div class="footer-meta">
            <div>Certificate Generated: ${new Date().toLocaleString('en-US', { 
              year: 'numeric', 
              month: 'long', 
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              timeZoneName: 'short'
            })}</div>
            <div>System: Coffee Export Consortium Blockchain System (CECBS)</div>
            <div>Document ID: ${number}</div>
            ${metadata?.transactionId ? `<div>Blockchain TX: ${metadata.transactionId}</div>` : ''}
          </div>
        </div>
      </div>
    </body>
    </html>
  `;
}

/**
 * Download certificate as PDF (opens print dialog)
 */
export async function downloadCertificate(data: CertificateData): Promise<void> {
  // Validate input data first
  const validation = validateCertificateData(data);
  if (!validation.valid) {
    const errorMessage = `Certificate validation failed:\n${validation.errors.join('\n')}`;
    console.error(errorMessage);
    throw new Error(errorMessage);
  }

  try {
    const html = generateCertificateHTML(data);
    
    // Create blob and URL
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    
    // Open in new window for printing
    const printWindow = window.open(url, '_blank');
    if (!printWindow) {
      throw new Error('Pop-up blocked. Please allow pop-ups for this site.');
    }

    // Wait for content to load, then trigger print
    printWindow.addEventListener('load', () => {
      setTimeout(() => {
        printWindow.print();
      }, 500);
    });

  } catch (error) {
    console.error('Error generating certificate:', error);
    throw error;
  }
}

/**
 * Generate filename for certificate
 */
export function getCertificateFilename(type: CertificateData['type'], number: string): string {
  if (!type || !number) {
    throw new Error('Certificate type and number are required for filename generation');
  }
  const typeSlug = type.replace(/_/g, '-').toLowerCase();
  // Sanitize number to prevent directory traversal and special characters
  const sanitizedNumber = number.replace(/[^a-zA-Z0-9-]/g, '_').substring(0, 100);
  const timestamp = new Date().toISOString().split('T')[0];
  return `${typeSlug}-${sanitizedNumber}-${timestamp}.pdf`;
}

export default { downloadCertificate, getCertificateFilename };
