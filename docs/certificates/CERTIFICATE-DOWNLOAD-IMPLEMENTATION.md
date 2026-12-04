# Certificate Download Implementation Guide

## Overview
Comprehensive certificate download system enabling users to download officially signed certificates from every portal at appropriate workflow stages.

## Components Created

### 1. Certificate Generator Utility
**File:** `/ui/src/utils/certificateGenerator.ts`

**Features:**
- Professional PDF-style HTML certificate generation
- Official Ethiopian government letterhead
- Watermarks and official seals
- QR code verification support
- Multiple certificate types support

**Certificate Types:**
- ECTA_LICENSE - Ethiopian Coffee Export License
- EXPORT_PERMIT - Coffee Export Permit  
- PHYTOSANITARY - Phytosanitary Certificate
- QUALITY_CERTIFICATE - Coffee Quality Certificate
- CERTIFICATE_OF_ORIGIN - Certificate of Origin
- CUSTOMS_CLEARANCE - Customs Clearance Certificate
- BILL_OF_LADING - Bill of Lading
- COMMERCIAL_INVOICE - Commercial Invoice
- PACKING_LIST - Packing List
- INSURANCE_CERTIFICATE - Insurance Certificate
- LC_APPLICATION - Letter of Credit
- FOREX_ALLOCATION - Forex Allocation Certificate
- PAYMENT_RECEIPT - Payment Receipt

### 2. Download Button Component
**File:** `/ui/src/components/shared/CertificateDownloadButton.tsx`

**Props:**
- `data`: CertificateData object
- `variant`: 'button' | 'icon'
- `size`: 'small' | 'medium' | 'large'
- `label`: Custom button text
- `disabled`: Boolean
- `fullWidth`: Boolean

**Usage:**
```typescript
import CertificateDownloadButton from '@/components/shared/CertificateDownloadButton';
import { CertificateDownloaders } from '@/utils/certificateGenerator';

// Quick method using predefined downloaders
<Button onClick={() => CertificateDownloaders.downloadECTALicense(licenseData)}>
  Download License
</Button>

// Using the component
<CertificateDownloadButton
  data={{
    type: 'ECTA_LICENSE',
    number: license.license_number,
    issueDate: license.issue_date,
    // ... other fields
  }}
  label="Download License"
  variant="button"
/>
```

## Implementation by Portal

### 1. ECTA Portal (`ECTAPortal.tsx`)

#### A. Approved Exporters Tab
**When:** License status = 'approved'
**Where:** In exporter list actions or detail modal
**Certificate:** ECTA Export License

```typescript
import { CertificateDownloaders } from '@/utils/certificateGenerator';

// In exporter detail modal or action buttons
{exporter.license_status === 'approved' && (
  <Button
    startIcon={<Download />}
    onClick={() => CertificateDownloaders.downloadECTALicense({
      license_number: exporter.ecta_license_number,
      company_name: exporter.company_name,
      tin_number: exporter.tin_number,
      issue_date: exporter.license_issue_date,
      expiry_date: exporter.license_expiry_date,
      approved_by: exporter.approved_by || 'ECTA Officer',
      business_type: 'Coffee Export',
    })}
    sx={{ bgcolor: '#078930' }}
  >
    Download License Certificate
  </Button>
)}
```

#### B. Sales Contracts Tab
**When:** Contract approved by ECTA
**Where:** Contract detail view
**Certificate:** Export Permit

```typescript
{contract.ecta_approval_status === 'approved' && (
  <Button
    startIcon={<Download />}
    onClick={() => CertificateDownloaders.downloadExportPermit({
      permit_number: contract.permit_number || contract.id,
      contract_id: contract.id,
      exporter_name: contract.exporter_name,
      tin_number: contract.tin_number,
      quantity_kg: contract.quantity_kg,
      coffee_type: contract.coffee_type,
      destination_country: contract.destination_country,
      issue_date: contract.ecta_approved_at,
      issued_by: contract.ecta_officer || 'ECTA Officer',
    })}
  >
    Download Export Permit
  </Button>
)}
```

#### C. Quality Control Tab
**When:** Inspection completed and approved
**Where:** Inspection result view
**Certificate:** Quality Certificate

```typescript
{inspection.result === 'APPROVED' && (
  <Button
    startIcon={<Download />}
    onClick={() => CertificateDownloaders.downloadQualityCertificate({
      certificate_number: inspection.certificate_number || inspection.id,
      contract_id: inspection.contract_id,
      exporter_name: inspection.exporter_name,
      coffee_type: inspection.coffee_type,
      grade: inspection.grade,
      cupping_score: inspection.cupping_score,
      defect_count: inspection.defect_count,
      moisture_content: inspection.moisture_content,
      inspection_date: inspection.inspection_date,
      inspector_name: inspection.inspector_name || 'ECTA Q-Grader',
      result: 'Approved',
    })}
  >
    Download Quality Certificate
  </Button>
)}
```

#### D. Phytosanitary Certificates Tab
**When:** Certificate issued
**Where:** Certificate list or detail
**Certificate:** Phytosanitary Certificate

```typescript
{phyto.status === 'ISSUED' && (
  <Button
    startIcon={<Download />}
    onClick={() => CertificateDownloaders.downloadPhytosanitaryCertificate({
      certificate_number: phyto.certificate_number,
      shipment_id: phyto.shipment_id,
      exporter_name: phyto.exporter_name,
      product_description: 'Green Coffee Beans',
      quantity_kg: phyto.quantity_kg,
      destination_country: phyto.destination_country,
      inspection_result: 'Passed',
      treatment: phyto.treatment || 'None Required',
      issue_date: phyto.issued_date,
      inspector_name: phyto.inspector_name,
    })}
  >
    Download Phytosanitary Certificate
  </Button>
)}
```

---

### 2. Banks Portal (`BanksPortal.tsx`)

#### A. Payment Methods Tab (LC Applications)
**When:** LC approved/opened
**Where:** LC details view
**Certificate:** Letter of Credit Document

```typescript
import { downloadCertificate } from '@/utils/certificateGenerator';

{lc.status === 'OPENED' && (
  <Button
    startIcon={<Download />}
    onClick={() => downloadCertificate({
      type: 'LC_APPLICATION',
      number: lc.lc_number,
      issueDate: lc.opening_date,
      expiryDate: lc.expiry_date,
      issuer: {
        organization: `${lc.issuing_bank} - Commercial Bank of Ethiopia`,
        officer: lc.issuing_officer || 'Bank Officer',
      },
      recipient: {
        name: lc.beneficiary_name,
        address: lc.beneficiary_address,
      },
      details: {
        'LC Number': lc.lc_number,
        'LC Amount': `${lc.lc_amount} ${lc.lc_currency}`,
        'Applicant': lc.applicant_name,
        'Beneficiary': lc.beneficiary_name,
        'Expiry Date': lc.expiry_date,
        'Shipment Terms': lc.shipment_terms,
        'Payment Terms': lc.payment_terms,
      },
    })}
  >
    Download LC Document
  </Button>
)}
```

#### B. Payment Release Tab
**When:** Payment released
**Where:** Payment details view
**Certificate:** Payment Receipt

```typescript
{payment.status === 'RELEASED' && (
  <Button
    startIcon={<Download />}
    onClick={() => downloadCertificate({
      type: 'PAYMENT_RECEIPT',
      number: payment.payment_id,
      issueDate: payment.release_date,
      issuer: {
        organization: payment.bank_name,
        officer: payment.released_by || 'Bank Officer',
      },
      recipient: {
        name: payment.beneficiary_name,
      },
      details: {
        'Payment ID': payment.payment_id,
        'LC Number': payment.lc_number,
        'Amount': `${payment.amount} ${payment.currency}`,
        'Release Date': payment.release_date,
        'Method': payment.payment_method,
        'Reference': payment.swift_reference,
      },
    })}
  >
    Download Payment Receipt
  </Button>
)}
```

---

### 3. NBE Portal (`NBEPortal.tsx`)

#### A. Forex Allocations Tab
**When:** Forex allocated
**Where:** Allocation details
**Certificate:** Forex Allocation Certificate

```typescript
{forex.status === 'ALLOCATED' && (
  <Button
    startIcon={<Download />}
    onClick={() => CertificateDownloaders.downloadForexAllocation({
      allocation_number: forex.allocation_number || forex.id,
      lc_number: forex.lc_number,
      bank_name: forex.bank_name,
      amount: forex.amount,
      currency: forex.currency,
      exchange_rate: forex.exchange_rate,
      retention_rate: forex.retention_rate,
      approval_ref: forex.nbe_approval_ref,
      allocation_date: forex.allocation_date,
      expiry_date: forex.expiry_date,
      officer: forex.nbe_officer || 'NBE Officer',
    })}
  >
    Download Forex Certificate
  </Button>
)}
```

---

### 4. Customs Portal (`CustomsPortal.tsx`)

#### A. Cleared Tab
**When:** Shipment cleared
**Where:** Shipment details
**Certificate:** Customs Clearance Certificate

```typescript
{shipment.customs_status === 'CLEARED' && (
  <Button
    startIcon={<Download />}
    onClick={() => CertificateDownloaders.downloadCustomsClearance({
      clearance_number: shipment.clearance_number,
      shipment_id: shipment.id,
      exporter_name: shipment.exporter_name,
      declaration_number: shipment.declaration_number,
      declared_value: shipment.declared_value,
      currency: shipment.currency,
      duty_paid: shipment.duty_paid,
      clearance_date: shipment.clearance_date,
      officer_name: shipment.customs_officer || 'Customs Officer',
      status: 'Cleared',
    })}
  >
    Download Clearance Certificate
  </Button>
)}
```

---

### 5. Shipping Portal (`ShippingPortal.tsx`)

#### A. Bill of Lading
**When:** B/L issued
**Where:** Shipment tracking view
**Certificate:** Bill of Lading

```typescript
{shipment.bl_number && (
  <Button
    startIcon={<Download />}
    onClick={() => downloadCertificate({
      type: 'BILL_OF_LADING',
      number: shipment.bl_number,
      issueDate: shipment.bl_date,
      issuer: {
        organization: shipment.shipping_line,
        officer: shipment.shipping_officer || 'Shipping Agent',
      },
      recipient: {
        name: shipment.consignee_name,
        address: shipment.consignee_address,
      },
      details: {
        'B/L Number': shipment.bl_number,
        'Vessel': shipment.vessel_name,
        'Port of Loading': shipment.port_of_loading,
        'Port of Discharge': shipment.port_of_discharge,
        'Container Number': shipment.container_number,
        'Seal Number': shipment.seal_number,
        'Gross Weight': `${shipment.gross_weight_kg} kg`,
        'Number of Packages': shipment.package_count,
      },
    })}
  >
    Download Bill of Lading
  </Button>
)}
```

---

### 6. Exporter Portal (`ExporterPortal.tsx`)

Exporters should be able to download:

#### A. Their Approved License
```typescript
<Button onClick={() => CertificateDownloaders.downloadECTALicense(exporterLicense)}>
  Download My License
</Button>
```

#### B. Export Permits for Contracts
```typescript
<Button onClick={() => CertificateDownloaders.downloadExportPermit(contract)}>
  Download Export Permit
</Button>
```

#### C. Quality Certificates
```typescript
<Button onClick={() => CertificateDownloaders.downloadQualityCertificate(inspection)}>
  Download Quality Certificate
</Button>
```

#### D. All Shipping Documents
- Bill of Lading
- Commercial Invoice
- Packing List
- Certificates (Origin, Phytosanitary, etc.)

---

## Implementation Steps

### Step 1: Import Required Utilities
```typescript
import { downloadCertificate, CertificateDownloaders } from '@/utils/certificateGenerator';
import CertificateDownloadButton from '@/components/shared/CertificateDownloadButton';
import { Download } from '@mui/icons-material';
```

### Step 2: Add Download Buttons to Views
Add download buttons in:
- Detail modals
- Table action columns
- Document lists
- Workflow completion screens

### Step 3: Conditional Rendering
Only show download buttons when:
- Status is 'approved' / 'issued' / 'completed'
- User has permission to download
- Certificate data is available

### Step 4: Error Handling
```typescript
const handleDownload = async () => {
  try {
    await CertificateDownloaders.downloadECTALicense(data);
  } catch (error) {
    console.error('Download failed:', error);
    // Show error notification
  }
};
```

---

## Testing Checklist

### For Each Portal:
- [ ] Download button appears at correct workflow stage
- [ ] Button is disabled when data not ready
- [ ] Certificate generates with correct data
- [ ] PDF opens in new tab
- [ ] Print dialog appears
- [ ] Certificate has official styling
- [ ] All fields populated correctly
- [ ] No console errors

### Certificate Quality:
- [ ] Logo and header present
- [ ] Recipient information correct
- [ ] Issuer information correct
- [ ] All details fields populated
- [ ] Dates formatted properly
- [ ] Official seal/watermark visible
- [ ] Verification URL included (if applicable)
- [ ] Print-friendly layout

---

## UI/UX Guidelines

### Button Placement:
1. **Detail Modals**: Top-right corner or bottom action area
2. **Table Rows**: In actions column
3. **Summary Cards**: Below main information
4. **Workflow Completion**: Prominent button after success message

### Button Styling:
- Use ECTA green (#078930) for official documents
- Include download icon
- Show loading state during generation
- Disable when already downloading

### User Feedback:
- Loading spinner during generation
- Success message (optional)
- Error alert if generation fails
- Clear button labels ("Download License Certificate")

---

## Future Enhancements

1. **Backend PDF Generation**: Use library like `pdfkit` or `puppeteer` for server-side PDF generation
2. **Digital Signatures**: Add cryptographic signatures to certificates
3. **Blockchain Verification**: Include on-chain verification QR codes
4. **Email Delivery**: Auto-email certificates to recipients
5. **Bulk Download**: Download multiple certificates as ZIP
6. **Certificate Templates**: Customizable templates per organization
7. **Multi-language Support**: Certificates in Amharic and English

---

## Security Considerations

1. **Access Control**: Only authorized users can download certificates
2. **Data Validation**: Verify all certificate data before generation
3. **Watermarks**: Include "OFFICIAL" watermark
4. **Verification URLs**: Include URLs for certificate verification
5. **Audit Trail**: Log all certificate downloads

---

## Support

For issues or questions about certificate downloads:
1. Check browser pop-up settings
2. Verify certificate data is complete
3. Check console for errors
4. Test print functionality
5. Verify user permissions

---

**Status**: ✅ Ready for Implementation  
**Priority**: High - User-facing feature  
**Effort**: Medium - Add to each portal incrementally
