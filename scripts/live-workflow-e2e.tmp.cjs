/* Temporary live end-to-end workflow probe. Uses unique records and never deletes data. */
const path = require('path');
const crypto = require('crypto');
const root = path.resolve(__dirname, '..');
const apiModules = path.join(root, 'api', 'node_modules');
require(path.join(apiModules, 'dotenv')).config({ path: path.join(root, 'api', '.env'), override: false });
const { Client } = require(path.join(apiModules, 'pg'));
const { PDFDocument, StandardFonts, rgb } = require(path.join(apiModules, 'pdf-lib'));

const BASE = process.env.E2E_API_BASE || 'http://localhost:3001/api/v1';
const ORIGIN = new URL(BASE).origin;
const tag = process.env.E2E_RESUME_TAG || `${Date.now().toString().slice(-8)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
const quantity = 1000;
const pricePerKg = 8.5;
const amount = quantity * pricePerKg;
let account = `1000${Date.now().toString().slice(-9)}`;
const ids = {
  contract: `E2E-C-${tag}`,
  shipment: `E2E-S-${tag}`,
  ecxNumber: `ECX-${tag}`,
  quality: `E2E-Q-${tag}`,
  preInspection: `E2E-PI-${tag}`,
  phyto: `E2E-PHY-${tag}`,
  cooRequest: `E2E-COOR-${tag}`,
  cooIssue: `E2E-COOI-${tag}`,
  permit: null,
  declaration: null,
  booking: `E2E-BK-${tag}`,
  bol: `E2E-BOL-${tag}`,
  payment: null,
  swift: `E2E-SW-${tag}`,
  repatriation: `E2E-RP-${tag}`,
  crossing: `E2E-BC-${tag}`,
};
const pg = new Client({ connectionString: process.env.DATABASE_URL || 'postgresql://cecbs:cecbs123@localhost:5432/cecbs', connectionTimeoutMillis: 8000 });
const tokens = {};
let stepNo = 0;

function pretty(x) {
  try { return JSON.stringify(x); } catch { return String(x); }
}

async function request(method, route, token, body) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const options = { method, headers };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(`${BASE}${route}`, options);
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok || data?.success === false) {
    throw new Error(`${method} ${route} -> HTTP ${response.status}: ${pretty(data)}`);
  }
  return data;
}

async function step(label, fn) {
  stepNo++;
  const result = await fn();
  console.log(`PASS ${String(stepNo).padStart(2, '0')} ${label}`);
  return result;
}

async function login(username, password) {
  const data = await request('POST', '/auth/login', null, { username, password });
  if (!data?.data?.token) throw new Error(`Login for ${username} returned no token: ${pretty(data)}`);
  tokens[username] = data.data.token;
  return data.data;
}

async function uploadDocument(token, entityType, entityId, documentType) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText(`CECBS live workflow evidence: ${documentType}`, { x: 48, y: 740, size: 16, font, color: rgb(0.1, 0.2, 0.3) });
  page.drawText(`Entity: ${entityType}/${entityId}`, { x: 48, y: 710, size: 11, font });
  page.drawText(`Run: ${tag}`, { x: 48, y: 690, size: 11, font });
  const bytes = Buffer.from(await pdf.save());
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'application/pdf' }), `${documentType}-${tag}.pdf`);
  form.append('fileName', `${documentType}-${tag}.pdf`);
  form.append('entityType', entityType);
  form.append('entityId', entityId);
  form.append('documentType', documentType);
  form.append('description', `Live workflow verification ${tag}`);
  const response = await fetch(`${BASE}/documents/upload`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok || data?.success === false) throw new Error(`Upload ${documentType} -> HTTP ${response.status}: ${pretty(data)}`);
  const documentId = data?.data?.documentId || data?.data?.documentID || data?.documentId;
  if (!documentId || data?.data?.blockchainSynced === false) throw new Error(`Document ${documentType} was not confirmed on the ledger: ${pretty(data)}`);
  return { documentId, response: data };
}

async function uploadAndVerify(entityType, entityId, documentType, uploadToken, verifyToken) {
  const uploaded = await step(`upload ledger-backed ${documentType} (${entityType})`, () => uploadDocument(uploadToken, entityType, entityId, documentType));
  await step(`bank verifies ${documentType}`, () => request('POST', `/documents/${encodeURIComponent(uploaded.documentId)}/verify`, verifyToken, { verified: true, remarks: `Verified for live workflow ${tag}` }));
  return uploaded.documentId;
}

async function rows(sql, params = []) {
  const result = await pg.query(sql, params);
  return result.rows;
}

async function main() {
  console.log(`LIVE WORKFLOW RUN ${tag}; API ${BASE}`);
  await pg.connect();
  const readyResponse = await fetch(`${ORIGIN}/health`);
  const ready = await readyResponse.json();
  if (!readyResponse.ok) throw new Error(`Health request returned HTTP ${readyResponse.status}: ${pretty(ready)}`);
  if (ready?.status !== 'healthy') throw new Error(`Health check not healthy: ${pretty(ready)}`);
  console.log('PASS API health + DB/Fabric availability');

  await step('ECTA, ECX, NBE, bank, customs, shipping and admin account login', async () => {
    const accounts = [
      ['ecta_admin', 'password123'], ['ecx_admin', 'password123'], ['nbe_admin', 'password123'],
      ['bank_admin', 'password123'], ['customs_admin', 'password123'], ['shipping_admin', 'password123'], ['admin', 'admin123'],
    ];
    for (const [username, password] of accounts) await login(username, password);
    return true;
  });

  const email = `live-e2e-${tag.toLowerCase()}@example.com`;
  let appId;
  let exporterId;
  let lcId;
  let forexId;
let lotId;
  let resumeForexRows = [];
  if (process.env.E2E_RESUME_TAG) {
    const applicationRow = (await rows('SELECT application_id, exporter_id, status, bank_account_number FROM exporter_applications WHERE email = $1', [email]))[0];
    if (!applicationRow || applicationRow.status !== 'approved' || !applicationRow.exporter_id) throw new Error(`Cannot resume: approved application for ${email} not found`);
    appId = applicationRow.application_id;
    exporterId = applicationRow.exporter_id;
    account = applicationRow.bank_account_number;
    const contractRow = (await rows('SELECT contract_id, status FROM contracts WHERE contract_id = $1', [ids.contract]))[0];
    if (!contractRow) throw new Error(`Cannot resume: contract ${ids.contract} not found`);
    lcId = `LC-${ids.contract}`;
    resumeForexRows = await rows('SELECT forex_id, allocation_id, status FROM forex_allocations WHERE lc_id = $1 ORDER BY created_at DESC LIMIT 1', [lcId]);
    if (!resumeForexRows.length) resumeForexRows = await rows('SELECT forex_id, allocation_id, status FROM forex_allocations WHERE contract_id = $1 ORDER BY created_at DESC LIMIT 1', [ids.contract]);
    forexId = resumeForexRows[0]?.forex_id || resumeForexRows[0]?.allocation_id?.replace(/-ALLOC$/, '');
    const resumePermit = (await rows('SELECT permit_id, status FROM export_permits WHERE contract_id = $1 ORDER BY created_at DESC LIMIT 1', [ids.contract]))[0];
    if (!resumePermit || String(resumePermit.status).toUpperCase() !== 'ISSUED') throw new Error('Cannot resume without the issued export permit: ' + pretty(resumePermit));
    ids.permit = resumePermit.permit_id;
    if (!forexId || !['CONFIRMED', 'REQUESTED', 'ALLOCATED', 'UTILIZED'].includes(String(resumeForexRows[0]?.status || '').toUpperCase())) throw new Error(`Cannot resume forex request: ${pretty(resumeForexRows)}`);
    await step('resume approved applicant, contract and confirmed forex record after setup dependency was added', async () => {
      const reset = await request('POST', `/exporters/exporter-applications/${encodeURIComponent(appId)}/reset-credentials`, tokens.ecta_admin, {});
      const password = reset?.data?.credentials?.tempPassword;
      if (!password) throw new Error(`Credential reset returned no one-time password: ${pretty(reset)}`);
      const identity = await login(exporterId, password);
      if (identity.user?.exporterId !== exporterId) throw new Error(`Exporter login identity mismatch: ${pretty(identity.user)}`);
      return true;
    });
    const contractDocs = await rows(`SELECT count(*)::int AS total, count(*) FILTER (WHERE verification_status = 'verified')::int AS verified FROM documents WHERE entity_type = 'CONTRACT' AND entity_id = $1 AND status = 'active'`, [ids.contract]);
    if (contractDocs[0]?.total < 5 || contractDocs[0]?.verified < 5) throw new Error(`Cannot resume: LC contract docs are incomplete: ${pretty(contractDocs)}`);
  } else {
    const application = await step('submit complete exporter application with compliant TIN, capital, contact and bank data', () => request('POST', '/exporters/exporter-applications', null, {
      companyName: `GoCBC Live Test ${tag}`,
      tinNumber: `97${Date.now().toString().slice(-8)}`,
      businessLicenseNumber: `BL-${tag}`,
      capitalRequirement: 25000000,
      professionalTaster: 'Live Workflow Certified Taster',
      tasterCertificate: `TASTER-${tag}`,
      laboratoryFacility: 'yes',
      laboratoryCertificateNumber: `LAB-${tag}`,
      contactPerson: 'Live Workflow Operator', email,
      phone: '+251911123456', address: 'Bole Road, Building 10', city: 'Addis Ababa', region: 'Addis Ababa',
      bankName: 'Commercial Bank of Ethiopia', bankAccountNumber: account,
      bankBranchName: 'Bole Branch', bankBranchCode: '001', exporterType: 'company',
      documents: [{ type: 'BUSINESS_LICENSE', reference: `BL-${tag}` }], comments: 'Live end-to-end verification application',
    }));
    appId = application?.data?.applicationId;
    const applicantUser = application?.data?.credentials?.username;
    const applicantPassword = application?.data?.credentials?.tempPassword;
    if (!appId || !applicantUser || !applicantPassword) throw new Error(`Application did not return one-time login credentials: ${pretty(application)}`);
    if (application.data.credentials.emailSent !== false) console.log(`INFO SMTP state: ${application.data.credentials.emailSent ? 'sent' : 'not sent; one-time password used directly'}`);
    const applicantLogin = await step('applicant logs in using one-time application credentials', () => request('POST', '/auth/applicant/login', null, { username: applicantUser, password: applicantPassword }));
    if (!applicantLogin?.data?.token) throw new Error('Applicant login returned no JWT');
    await step('applicant reads own pending application status', () => request('GET', '/auth/applicant/status', applicantLogin.data.token));
    const approval = await step('ECTA approves application and issues exporter identity/license', () => request('POST', `/exporters/exporter-applications/${encodeURIComponent(appId)}/approve`, tokens.ecta_admin, {
      licenseExpiryDate: '2028-12-31', bankName: 'Commercial Bank of Ethiopia', bankAccountNumber: account,
      bankBranch: 'Bole Branch', bankBranchCode: '001',
    }));
    exporterId = approval?.data?.exporterId;
    if (!exporterId) throw new Error(`Approval returned no exporter ID: ${pretty(approval)}`);
    const reset = await step('ECTA safely resets and hands off exporter login while SMTP is disabled', () => request('POST', `/exporters/exporter-applications/${encodeURIComponent(appId)}/reset-credentials`, tokens.ecta_admin, {}));
    const exporterPassword = reset?.data?.credentials?.tempPassword;
    if (!exporterPassword) throw new Error(`Credential reset returned no one-time password: ${pretty(reset)}`);
    await step('approved exporter logs in with the newly assigned exporter ID', async () => {
      const identity = await login(exporterId, exporterPassword);
      if (identity.user?.exporterId !== exporterId) throw new Error(`Exporter login identity mismatch: ${pretty(identity.user)}`);
      return identity;
    });
    await step('exporter creates fully specified LC sales contract', () => request('POST', '/contracts', tokens[exporterId], {
      contractID: ids.contract, exporterID: exporterId, buyerID: `BUYER-${tag}`, buyerCountry: 'Germany',
      buyerEmail: `buyer-${tag.toLowerCase()}@example.com`, buyerBank: 'Deutsche Bank AG', exporterBank: 'Commercial Bank of Ethiopia',
      coffeeType: 'Yirgacheffe Arabica Grade 1', quantity, pricePerKg, currency: 'USD', paymentMethod: 'LC', eudrRequired: true,
      organicCertified: true, fairTradeCertified: true, portOfLoading: 'Djibouti', portOfDestination: 'Hamburg',
      deliveryDate: '2027-03-31', incoterm: 'CIF', specialInstructions: `Live workflow ${tag}`, documents: [],
    }));
    const contractDocs = ['CONTRACT_SIGNED', 'PROFORMA_INVOICE', 'CERTIFICATE_OF_ORIGIN', 'PURCHASE_ORDER', 'QUALITY_CERTIFICATE'];
    for (const type of contractDocs) await uploadAndVerify('CONTRACT', ids.contract, type, tokens[exporterId], tokens.bank_admin);
    const contractApproval = await step('ECTA approves contract with all required signed/verified documents and creates LC handoff', () => request('POST', `/contracts/${encodeURIComponent(ids.contract)}/approve`, tokens.ecta_admin, {}));
    lcId = contractApproval?.data?.lcHandoff?.lcId || `LC-${ids.contract}`;
    const lcRow = await rows('SELECT lc_id, contract_id, status FROM letters_of_credit WHERE lc_id = $1', [lcId]);
    if (!lcRow.length) throw new Error(`Contract approval did not persist the LC handoff ${lcId}`);
    await step('bank approves LC after five required contract documents have been verified', () => request('POST', `/banking/lc/${encodeURIComponent(lcId)}/approve`, tokens.bank_admin, { beneficiary: `GoCBC Live Test ${tag}` }));
    await step('bank issues LC with full documentary terms', () => request('POST', `/banking/lc/${encodeURIComponent(lcId)}/issue`, tokens.bank_admin, {
      terms: `Irrevocable documentary credit for ${quantity} kg Yirgacheffe Arabica Grade 1; CIF Hamburg; documents must match contract ${ids.contract}.`,
    }));
    let forexRows = await rows('SELECT forex_id, allocation_id, status FROM forex_allocations WHERE lc_id = $1 ORDER BY created_at DESC LIMIT 1', [lcId]);
    if (!forexRows.length) forexRows = await rows('SELECT forex_id, allocation_id, status FROM forex_allocations WHERE contract_id = $1 ORDER BY created_at DESC LIMIT 1', [ids.contract]);
    forexId = forexRows[0]?.forex_id || forexRows[0]?.allocation_id?.replace(/-ALLOC$/, '');
    if (!forexId) throw new Error(`LC issue did not create a forex allocation for ${lcId}`);
    await step('NBE confirms the LC forex request', () => request('POST', `/forex/${encodeURIComponent(forexId)}/confirm`, tokens.nbe_admin, { confirmedBy: 'NBE Live Workflow Officer', comments: `Confirmed for ${ids.contract}` }));
  }

  let activePolicy = await request('GET', '/retention/policy/COFFEE', tokens.nbe_admin);
  if (activePolicy?.source !== 'blockchain' || activePolicy?.data?.policyId === 'DEFAULT-COFFEE-POLICY') {
    await step('NBE creates active COFFEE retention policy required by Fabric forex allocation', () => request('POST', '/retention/policy', tokens.nbe_admin, {
      commodityType: 'COFFEE', retentionRate: 40, setBy: 'NBE Live Workflow Officer',
      justification: `Mandatory Ethiopian coffee export retention for live workflow ${tag}`,
    }));
  }
  activePolicy = await step('NBE verifies the active retention policy from the ledger', () => request('GET', '/retention/policy/COFFEE', tokens.nbe_admin));
  if (activePolicy?.source !== 'blockchain' || activePolicy?.data?.policyId === 'DEFAULT-COFFEE-POLICY') throw new Error(`COFFEE retention policy is not active on Fabric: ${pretty(activePolicy)}`);
  let activeRate = await request('GET', '/forex/rates/USD/current', tokens.nbe_admin);
  if (!Number(activeRate?.data?.midRate || activeRate?.data?.MidRate || 0) || String(activeRate?.data?.status || activeRate?.data?.Status || '').toUpperCase() !== 'ACTIVE') {
    await step('NBE publishes the explicit USD test rate required by Fabric forex allocation', () => request('POST', '/forex/exchange-rate', tokens.nbe_admin, {
      rateID: `E2E-RATE-${tag}`, currency: 'USD', buyingRate: 155, sellingRate: 155.5, setBy: 'NBE Live Workflow Officer',
    }));
  }
  activeRate = await step('NBE verifies the active USD rate from the ledger', () => request('GET', '/forex/rates/USD/current', tokens.nbe_admin));
  if (!Number(activeRate?.data?.midRate || activeRate?.data?.MidRate || 0) || String(activeRate?.data?.status || activeRate?.data?.Status || '').toUpperCase() !== 'ACTIVE') throw new Error(`USD rate is not active on Fabric: ${pretty(activeRate)}`);
  if (['ALLOCATED', 'UTILIZED'].includes(String(resumeForexRows[0]?.status || '').toUpperCase())) {
    await step('resume verifies the previously allocated forex on API, PostgreSQL and Fabric', async () => {
      const [apiForex, dbForex] = await Promise.all([
        request('GET', `/forex/${encodeURIComponent(forexId)}`, tokens.nbe_admin),
        rows('SELECT status, exchange_rate, retention_rate FROM forex_allocations WHERE forex_id = $1 OR allocation_id = $1 ORDER BY created_at DESC LIMIT 1', [forexId]),
      ]);
      const status = String(dbForex[0]?.status || apiForex?.data?.status || apiForex?.data?.Status || '').toUpperCase();
      if (!['ALLOCATED', 'UTILIZED'].includes(status) || !dbForex.length) throw new Error(`Forex allocation not persisted: ${pretty({ apiForex, dbForex })}`);
      return { status, apiForex };
    });
  } else {
    await step('bank allocates requested USD forex at a positive rate and required retention rate', () => request('POST', '/forex/allocate', tokens.bank_admin, {
      forexId, lcId, amount, exchangeRate: 155.25, retentionRate: 40,
      officer: 'CBE Live Workflow Officer', approvalRef: `NBE-APP-${tag}`, expiryDate: '2027-12-31',
    }));
  }

  if (process.env.E2E_RESUME_TAG) {
    await step('resume verifies the ECX intake, grading, assignment and release already completed on Fabric and PostgreSQL', async () => {
      const [dbLots, ledgerLots] = await Promise.all([
        rows('SELECT lot_id, lot_number, exporter_id, origin, quantity, grade, quality_score, status, contract_id FROM ecx_lots WHERE lot_number = $1', [ids.ecxNumber]),
        request('GET', '/ecx/lots', tokens.ecx_admin),
      ]);
      const dbLot = dbLots[0];
      const ledgerLot = (ledgerLots?.data || []).find((item) => String(item.ecxLotNumber || item.lotNumber || '') === ids.ecxNumber);
      if (!dbLot || !ledgerLot) throw new Error(`ECX lot missing from DB or Fabric: ${pretty({ dbLots, ledgerLots })}`);
      lotId = dbLot.lot_id;
      if (dbLot.exporter_id !== exporterId || dbLot.origin !== 'Yirgacheffe' || Number(dbLot.quantity) !== quantity || dbLot.grade !== 'Grade 1' || Number(dbLot.quality_score) !== 88 || dbLot.contract_id !== ids.contract || String(dbLot.status).toUpperCase() !== 'RELEASED' || String(ledgerLot.status).toUpperCase() !== 'RELEASED') {
        throw new Error(`ECX lot is not fully graded, assigned and released: ${pretty({ dbLot, ledgerLot })}`);
      }
      return { lotId, status: dbLot.status, ledgerStatus: ledgerLot.status };
    });
  } else {
    const lot = await step('ECX registers the coffee lot at an accredited warehouse', () => request('POST', '/ecx/lots', tokens.ecx_admin, {
      ecxLotNumber: ids.ecxNumber,
      exporterId,
      exporterName: `GoCBC Live Test ${tag}`,
      warehouseId: 'WH-ADDIS-01',
      origin: 'Yirgacheffe',
      subRegion: 'Gedeb',
      quantity,
      bags: 17,
      processingMethod: 'Washed',
      harvestSeason: '2026/2027',
    }));
    lotId = lot?.data?.lotId;
    if (!lotId) throw new Error(`ECX intake returned no lot ID: ${pretty(lot)}`);
    await step('ECX grades lot with required quality, moisture, defects and officer data', () => request('POST', `/ecx/lots/${encodeURIComponent(lotId)}/grade`, tokens.ecx_admin, {
      grade: 'Grade 1', qualityScore: 88, moistureContent: 11, defectCount: 2,
      gradingOfficer: 'ECX Live Grader', remarks: `Passed for ${ids.contract}`,
    }));
    await step('ECX assigns graded lot to the approved contract at the agreed price', () => request('POST', `/ecx/lots/${encodeURIComponent(lotId)}/assign`, tokens.ecx_admin, { contractId: ids.contract, pricePerKg }));
    await step('ECX releases the assigned lot', () => request('POST', `/ecx/lots/${encodeURIComponent(lotId)}/release`, tokens.ecx_admin, { note: `Released for ${ids.contract}` }));
  }

  if (process.env.E2E_RESUME_TAG) {
    await step('resume verifies the recovered shipment is present on Fabric and in the PostgreSQL mirror', async () => {
      const [apiShipment, dbShipments] = await Promise.all([
        request('GET', '/shipments/' + encodeURIComponent(ids.shipment), tokens[exporterId]),
        rows('SELECT shipment_id, contract_id, exporter_id, buyer_id, origin, quantity, grade, ico_number, ecx_lot_number, channel, forex_rate, value_usd, eudr_compliant, status, blockchain_synced FROM shipments WHERE shipment_id = $1', [ids.shipment]),
      ]);
      const dbShipment = dbShipments[0];
      if (!dbShipment || !['blockchain', 'cache'].includes(apiShipment?.source)) throw new Error('Shipment is not mirrored and ledger-readable: ' + pretty({ apiShipment, dbShipments }));
      if (dbShipment.contract_id !== ids.contract || dbShipment.exporter_id !== exporterId || dbShipment.buyer_id !== 'BUYER-' + tag || !dbShipment.status || dbShipment.blockchain_synced !== true) {
        throw new Error('Shipment mirror does not match the committed ledger record: ' + pretty(dbShipment));
      }
      return { source: apiShipment.source, status: dbShipment.status, shipmentId: dbShipment.shipment_id };
    });
  } else {
    await step('exporter creates on-ledger shipment linked to released ECX lot and allocated forex', () => request('POST', '/shipments', tokens[exporterId], {
    shipmentID: ids.shipment,
    contractID: ids.contract,
    exporterID: exporterId,
    buyerID: `BUYER-${tag}`,
    origin: 'Yirgacheffe',
    quantity,
    grade: 'Grade 1',
    icoNumber: `ICO-${tag}`,
    ecxLotNumber: ids.ecxNumber,
    channel: 'ECX',
    forexRate: 155.25,
    valueUSD: amount,
    eudrCompliant: true,
    documents: [],
    }));
  }

  if (!process.env.E2E_RESUME_TAG) {
  await step('exporter submits EUDR plot and due-diligence evidence', () => request('POST', '/eudr/due-diligence', tokens[exporterId], {
    dueDiligenceID: `EUDR-${tag}`,
    shipmentID: ids.shipment,
    exporterID: exporterId,
    geoCoordinates: [[6.1622, 38.204], [6.1631, 38.2048]],
    plotSize: 2.4,
    farmName: `Yirgacheffe Cooperative ${tag}`,
    farmLocation: 'Gedeb, Gedeo Zone, Ethiopia',
    deforestationFree: true,
    legalHarvest: true,
    harvestDate: '2026-10-15',
    landRights: 'DOCUMENTED',
    documents: [{ type: 'LAND_RIGHTS', reference: `LAND-${tag}` }, { type: 'FARM_POLYGON', reference: `GEO-${tag}` }],
  }));
  }
  if (process.env.E2E_RESUME_TAG) {
    await step('resume verifies EUDR evidence and ECTA verification on Fabric', async () => {
      const result = await request('GET', '/eudr/' + encodeURIComponent('EUDR-' + tag), tokens.ecta_admin);
      const record = result?.data;
      const references = record?.documents || [];
      if (record?.shipmentId !== ids.shipment || String(record?.status).toUpperCase() !== 'VERIFIED' || record?.verified !== true || !references.includes('LAND_RIGHTS:LAND-' + tag) || !references.includes('FARM_POLYGON:GEO-' + tag)) {
        throw new Error('EUDR ledger record or evidence is incomplete: ' + pretty(record));
      }
      return { status: record.status, documents: references };
    });
  } else {
    await step('ECTA verifies EUDR compliance on the ledger', () => request('POST', `/eudr/EUDR-${tag}/verify`, tokens.ecta_admin, { verifiedBy: 'ECTA Live Compliance Officer', verified: true, verificationNotes: `Plot and harvest verified for ${ids.shipment}` }));
  }

  if (!process.env.E2E_RESUME_TAG) {
  await step('ECTA requests quality inspection against the real shipment', () => request('POST', '/quality/inspections', tokens.ecta_admin, {
    inspectionID: ids.quality, exporterID: exporterId, contractID: ids.contract, shipmentID: ids.shipment,
    coffeeType: 'Arabica Yirgacheffe Grade 1', quantity,
  }));
  await step('ECTA collects and seals the representative quality sample', () => request('POST', `/quality/inspections/${encodeURIComponent(ids.quality)}/collect-sample`, tokens.ecta_admin, {
    sampleWeight: 1.5, collectionDate: new Date().toISOString(), collectorName: 'ECTA Live Sampler', sealNumber: `SAMPLE-${tag}`,
  }));
  await step('ECTA performs full moisture, defect, laboratory and ten-field cupping inspection', () => request('POST', `/quality/inspections/${encodeURIComponent(ids.quality)}/perform`, tokens.ecta_admin, {
    inspectorID: 'ECTA-LAB-01', inspectorName: 'ECTA Live Quality Officer', sampleSize: 100,
    moistureContent: 11, defectCount: 2, beanSize: '17', color: 'Green', odor: 'Fresh',
    fragrance: 88, flavor: 89, aftertaste: 87, acidity: 88, body: 87, balance: 88,
    uniformity: 10, cleanCup: 10, sweetness: 10, overall: 89,
    classification: 'Grade 1', pesticideTest: 'PASS', heavyMetalTest: 'PASS', mycotoxinTest: 'PASS',
    remarks: `Full cupping and lab panel ${tag}`,
  }));
  }
  let qualityResumeStatus = null;
  if (process.env.E2E_RESUME_TAG) {
    await step('resume verifies quality request, sample and full lab inspection are ledger-backed and mirrored', async () => {
      const [apiInspection, dbRows] = await Promise.all([
        request('GET', '/quality/inspections/' + encodeURIComponent(ids.quality), tokens.ecta_admin),
        rows('SELECT status, moisture_content, defect_count, screen_size, grade, blockchain_tx_id FROM quality_inspections WHERE inspection_id = $1', [ids.quality]),
      ]);
      const dbInspection = dbRows[0];
      const persistedQualityStatus = String(dbInspection?.status || '').toUpperCase();
      qualityResumeStatus = persistedQualityStatus === 'PERMIT_ISSUED' ? 'APPROVED' : persistedQualityStatus;
      if (!dbInspection || !['INSPECTED', 'APPROVED', 'PERMIT_ISSUED'].includes(persistedQualityStatus) || Number(dbInspection.moisture_content) !== 11 || Number(dbInspection.defect_count) !== 2 || !dbInspection.blockchain_tx_id || apiInspection?.data?.shipmentID !== ids.shipment) {
        throw new Error('Quality inspection is not fully persisted: ' + pretty({ apiInspection, dbInspection }));
      }
      return { status: dbInspection.status, screenSize: dbInspection.screen_size, blockchainTxId: dbInspection.blockchain_tx_id };
    });
  }
  if (!process.env.E2E_RESUME_TAG || qualityResumeStatus !== 'APPROVED') {
  await step('ECTA records lab results and confirms mirrored INSPECTED status', () => request('POST', `/quality/inspections/${encodeURIComponent(ids.quality)}/lab-results`, tokens.ecta_admin, {
    moistureContent: 11, defectCount: 2, cupScore: 89, screenSize: 'Screen 17', labTechnician: 'ECTA Live Lab Technician', testDate: new Date().toISOString().slice(0, 10), grade: 'Grade 1',
  }));
  await step('ECTA approves quality inspection and assigns certificate number', () => request('POST', `/quality/inspections/${encodeURIComponent(ids.quality)}/approve`, tokens.ecta_admin, { approvedBy: 'ECTA Quality Director', certificateNo: `QC-${tag}` }));
  }
  const qualityRow = await rows('SELECT status, passed, certification_number FROM quality_inspections WHERE inspection_id = $1', [ids.quality]);
  if (!qualityRow.length || !['APPROVED', 'PERMIT_ISSUED'].includes(String(qualityRow[0].status).toUpperCase())) throw new Error(`Quality inspection did not persist approved: ${pretty(qualityRow)}`);

  if (!process.env.E2E_RESUME_TAG) {
  await step('ECTA requests pre-shipment inspection with contract, shipment, agency and packaging data', () => request('POST', '/inspection/request', tokens.ecta_admin, {
    inspectionId: ids.preInspection, contractId: ids.contract, shipmentId: ids.shipment, exporterId,
    inspectionAgency: 'Ethiopian Coffee and Tea Authority', inspectionLocation: 'Addis Ababa ECX Warehouse',
    contractQuantity: quantity, contractGrade: 'Grade 1', contractType: 'Coffee export', packagingType: 'GrainPro lined jute bags',
  }));
  await step('ECTA schedules pre-shipment inspection with named licensed inspector', () => request('POST', `/inspection/${encodeURIComponent(ids.preInspection)}/schedule`, tokens.ecta_admin, {
    inspectorName: 'ECTA Live Inspector', inspectorLicense: `ECTA-INS-${tag}`, inspectionDate: new Date().toISOString(),
  }));
  await step('ECTA records passed pre-shipment measurements and test results', () => request('POST', `/inspection/${encodeURIComponent(ids.preInspection)}/results`, tokens.ecta_admin, {
    inspectedQuantity: quantity, actualGrade: 'Grade 1', cuppingScore: 89, defectsCount: 2, moistureContent: 11,
    beanSize: 'Screen 17', bagsInspected: 17, packagingCondition: 'Sealed and sound', overallResult: 'PASS', inspectionNotes: `Pre-shipment inspection ${tag}`,
  }));
  await step('ECTA issues pre-shipment inspection certificate', () => request('POST', `/inspection/${encodeURIComponent(ids.preInspection)}/certificate`, tokens.ecta_admin, { certificateNumber: `PSI-${tag}`, certificateURL: `https://local.invalid/certificates/PSI-${tag}` }));
  await step('ECTA approves completed pre-shipment inspection', () => request('POST', `/inspection/${encodeURIComponent(ids.preInspection)}/approve`, tokens.ecta_admin, { comments: `Passed all export controls ${tag}` }));

  }
  if (process.env.E2E_RESUME_TAG) {
    await step('resume verifies the completed pre-shipment inspection and certificate on Fabric', async () => {
      const result = await request('GET', '/inspection/' + encodeURIComponent(ids.preInspection), tokens.ecta_admin);
      const inspection = result?.data || result;
      const status = String(inspection?.status || inspection?.Status || '').toUpperCase();
      if (status !== 'APPROVED' || inspection?.shipmentId !== ids.shipment || inspection?.certificateNumber !== 'PSI-' + tag) {
        throw new Error('Pre-shipment inspection is incomplete on Fabric: ' + pretty(inspection));
      }
      return { status, certificateNumber: inspection.certificateNumber };
    });
  }
  if (!process.env.E2E_RESUME_TAG) {
  const permit = await step('ECTA submits CBE export permit request after approved quality inspection', () => request('POST', `/quality/inspections/${encodeURIComponent(ids.quality)}/issue-permit`, tokens.ecta_admin, {
    exportPermitNo: `EP-${tag}`, issuedBy: 'ECTA Live Export Permit Officer', autoCreateCustomsDeclaration: true,
    contractId: ids.contract, exporterId, lcId, paymentMethod: 'LC', amount, currency: 'USD', destination: 'Germany',
  }));
  ids.permit = permit?.data?.permitId;
  if (!ids.permit) throw new Error(`Export permit response did not include a permit ID: ${pretty(permit)}`);
  } else {
    await step('resume verifies issued export permit on Fabric and PostgreSQL', async () => {
      const [permitRecord, permitRows] = await Promise.all([
        request('GET', '/permits/' + encodeURIComponent(ids.permit), tokens.bank_admin),
        rows('SELECT permit_id, contract_id, status FROM export_permits WHERE permit_id = $1', [ids.permit]),
      ]);
      const permitStatus = String(permitRecord?.status || permitRecord?.Status || '').toUpperCase();
      if (!permitRows[0] || permitRows[0].contract_id !== ids.contract || String(permitRows[0].status).toUpperCase() !== 'ISSUED' || permitStatus !== 'ISSUED') {
        throw new Error('Export permit is not issued in Fabric and PostgreSQL: ' + pretty({ permitRecord, permitRows }));
      }
      return { permitId: ids.permit, status: permitStatus };
    });
  }
  await step('bank/exporter reads issued export permit back from Fabric', () => request('GET', `/permits/${encodeURIComponent(ids.permit)}`, tokens.bank_admin));

  if (!process.env.E2E_RESUME_TAG) {
  await step('ECTA requests phytosanitary certificate with required plant and shipment data', () => request('POST', '/phytosanitary/request', tokens.ecta_admin, {
    certificateID: ids.phyto, shipmentID: ids.shipment, exporterID: exporterId,
    plantDescription: 'Green coffee beans (Coffea arabica)', quantity,
    treatmentApplied: 'Fumigation', placeOfOrigin: 'Yirgacheffe, Ethiopia', pointOfEntry: 'Hamburg, Germany',
    packagingType: 'GrainPro lined jute bags', numberOfPackages: 17, distinguishingMarks: `GC-${tag}`,
    meansOfConveyance: 'Container vessel', validityPeriod: '60 days',
  }));
  await step('ECTA performs phytosanitary inspection with explicit pest and disease findings', () => request('POST', `/phytosanitary/${encodeURIComponent(ids.phyto)}/inspect`, tokens.ecta_admin, {
    inspectorName: 'ECTA Plant Health Inspector', inspectionDate: new Date().toISOString(),
    pestsDetected: false, diseaseDetected: false, inspectionNotes: 'No pests or diseases detected',
  }));
  await step('ECTA issues phytosanitary certificate with certificate number and validity', () => request('POST', `/phytosanitary/${encodeURIComponent(ids.phyto)}/issue`, tokens.ecta_admin, {
    certificateNumber: `PHYTO-${tag}`, issuingAuthority: 'Ethiopian Coffee and Tea Authority', validUntil: '2027-06-30',
    placeOfOrigin: 'Yirgacheffe, Ethiopia', pointOfEntry: 'Hamburg, Germany', packagingType: 'GrainPro lined jute bags',
    numberOfPackages: 17, distinguishingMarks: `GC-${tag}`, meansOfConveyance: 'Container vessel', validityPeriod: '60 days',
    additionalDeclarations: 'Coffee beans inspected and found free of regulated pests and diseases.',
  }));
  await step('customs/bank reads phytosanitary certificate from the ledger', () => request('GET', `/phytosanitary/${encodeURIComponent(ids.phyto)}`, tokens.customs_admin));
  } else {
    await step('resume verifies issued phytosanitary certificate on Fabric', async () => {
      const result = await request('GET', '/phytosanitary/' + encodeURIComponent(ids.phyto), tokens.customs_admin);
      const certificate = result?.data || result;
      const status = String(certificate?.status || certificate?.Status || '').toUpperCase();
      if (status !== 'ISSUED' || certificate?.shipmentId !== ids.shipment || certificate?.certificateNumber !== 'PHYTO-' + tag) {
        throw new Error('Phytosanitary certificate is not issued on Fabric: ' + pretty(certificate));
      }
      return { status, certificateNumber: certificate.certificateNumber };
    });
  }

  if (!process.env.E2E_RESUME_TAG) {
  await step('ECTA requests certificate of origin for the shipment', () => request('POST', '/certificates/coo/request', tokens.ecta_admin, {
    certificateID: ids.cooRequest, shipmentID: ids.shipment, exporterID: exporterId, origin: 'ETHIOPIA',
  }));
  await step('ECTA issues and records certificate of origin against the approved contract', () => request('POST', '/certificates/origin', tokens.ecta_admin, {
    certificateId: ids.cooIssue, contractId: ids.contract, status: 'ISSUED', origin: 'ETHIOPIA', certifyingAuthority: 'ECTA',
  }));

  } else {
    await step('resume verifies requested and issued certificate-of-origin records in PostgreSQL', async () => {
      const cooRows = await rows('SELECT certificate_id, contract_id, status FROM certificate_of_origin WHERE certificate_id IN ($1, $2) ORDER BY certificate_id', [ids.cooRequest, ids.cooIssue]);
      const byId = Object.fromEntries(cooRows.map((row) => [row.certificate_id, row]));
      if (cooRows.length !== 2 || byId[ids.cooRequest]?.status !== 'REQUESTED' || byId[ids.cooIssue]?.status !== 'ISSUED' || cooRows.some((row) => row.contract_id !== ids.contract)) {
        throw new Error('Certificate-of-origin request and issue records are incomplete: ' + pretty(cooRows));
      }
      return cooRows;
    });
  }
  if (!process.env.E2E_RESUME_TAG) {
  await step('exporter registers full marine cargo insurance policy', () => request('POST', '/insurance/register', tokens[exporterId], {
    policyNumber: `INS-${tag}`, shipmentID: ids.shipment, contractId: ids.contract,
    insuranceCompany: 'Ethiopian Insurance Corporation', coverageAmount: amount * 1.1, currency: 'USD', policyType: 'MARINE_CARGO',
    effectiveDate: '2026-11-25', expiryDate: '2027-06-30', beneficiary: `BUYER-${tag}`,
    coverageDetails: 'Warehouse-to-Hamburg marine cargo cover for the full shipment value plus 10%.',
    vesselName: `Coffee Star ${tag}`, voyageNumber: `VOY-${tag}`, containerNumber: `CONT-${tag}`,
    portOfLoading: 'Djibouti', portOfDischarge: 'Hamburg', goodsDescription: 'Yirgacheffe Arabica Grade 1 coffee', incoterm: 'CIF', quantity,
  }));

  } else {
    await step('resume verifies marine insurance policy on Fabric', async () => {
      const result = await request('GET', '/insurance/' + encodeURIComponent('INS-' + tag), tokens[exporterId]);
      const policy = result?.data || result;
      if (policy?.shipmentId !== ids.shipment || policy?.policyNumber !== 'INS-' + tag) throw new Error('Marine insurance policy is not readable on Fabric: ' + pretty(policy));
      return { policyNumber: policy.policyNumber, shipmentId: policy.shipmentId };
    });
  }
  let declarations = await rows('SELECT declaration_number, declaration_id, status FROM customs_declarations WHERE shipment_id = $1 ORDER BY created_at DESC', [ids.shipment]);
  if (declarations.length === 0) {
    await step('customs receives complete export declaration after the required permit and shipment exist', () => request('POST', '/customs/declaration/submit', tokens[exporterId], {
      declarationID: `CD-${tag}`, shipmentID: ids.shipment, exporterID: exporterId, contractID: ids.contract,
      declarationType: 'EUDR_ENHANCED', hsCode: '090111', quantity, value: amount, currency: 'USD',
      destination: 'Germany', portOfExit: 'Djibouti', eudrCompliant: true,
      additionalNotes: `Live export of washed Yirgacheffe coffee ${tag}`,
    }));
    declarations = await rows('SELECT declaration_number, declaration_id, status FROM customs_declarations WHERE shipment_id = $1 ORDER BY created_at DESC', [ids.shipment]);
  }
  if (declarations.length !== 1) throw new Error(`Expected one current customs declaration; found ${declarations.length}: ${pretty(declarations)}`);
  ids.declaration = declarations[0].declaration_number;
  let customsAlreadyCleared = false;
  if (process.env.E2E_RESUME_TAG) {
    await step('resume verifies customs declaration and passed inspection transaction before duty calculation', async () => {
      const dbDeclaration = (await rows(`SELECT declaration_id, declaration_number, shipment_id, contract_id, status, blockchain_tx_id, duty_amount
        FROM customs_declarations WHERE declaration_number = $1`, [ids.declaration]))[0];
      if (!dbDeclaration || dbDeclaration.declaration_id !== ids.declaration || dbDeclaration.shipment_id !== ids.shipment || dbDeclaration.contract_id !== ids.contract || !['UNDER_REVIEW', 'CLEARED'].includes(dbDeclaration.status) || !dbDeclaration.blockchain_tx_id) {
        throw new Error(`Customs inspection/clearance is not persisted and ledger-backed: ${pretty(dbDeclaration)}`);
      }
      const apiDeclaration = await request('GET', `/customs/declarations/${encodeURIComponent(ids.declaration)}`, tokens.customs_admin);
      const data = apiDeclaration?.data || apiDeclaration;
      if (data?.status !== dbDeclaration.status || data?.blockchainTxId !== dbDeclaration.blockchain_tx_id) throw new Error(`Customs declaration API read-back disagrees with PostgreSQL: ${pretty(data)}`);
      if (dbDeclaration.status === 'CLEARED' && !(Number(dbDeclaration.duty_amount) > 0)) throw new Error(`Cleared customs declaration is missing its calculated duty mirror: ${pretty(dbDeclaration)}`);
      customsAlreadyCleared = dbDeclaration.status === 'CLEARED';
      return { declarationId: dbDeclaration.declaration_id, shipmentId: dbDeclaration.shipment_id, status: dbDeclaration.status, dutyAmount: dbDeclaration.duty_amount, blockchainTxId: dbDeclaration.blockchain_tx_id };
    });
  } else {
    await step('customs reviews and schedules declaration inspection', () => request('POST', `/customs/declaration/${encodeURIComponent(ids.declaration)}/review`, tokens.customs_admin, {
      inspectionType: 'EUDR_ENHANCED', assignedInspector: 'Customs Live Inspector',
      scheduledDate: new Date().toISOString(), priorityLevel: 'HIGH', location: 'Djibouti Port', inspectorNotes: `Review ${tag}`,
    }));
    await step('customs starts physical/document inspection', () => request('POST', `/customs/declaration/${encodeURIComponent(ids.declaration)}/inspect`, tokens.customs_admin, {
      inspectionDate: new Date().toISOString(), inspectorName: 'Customs Live Inspector', inspectionType: 'EUDR_ENHANCED',
    }));
    await step('customs records passed inspection on the ledger', async () => {
      const result = await request('POST', `/customs/declaration/${encodeURIComponent(ids.declaration)}/complete-inspection`, tokens.customs_admin, {
        inspectionResult: 'PASSED', inspectorComments: 'All export documents, EUDR and cargo inspection passed.', completedDate: new Date().toISOString(),
      });
      if (result?.data?.blockchainSynced !== true || !result?.data?.blockchain_tx_id) throw new Error(`Customs inspection did not commit on the ledger: ${pretty(result)}`);
      return result;
    });
  }
  let exportDuty;
  let vatAmount;
  if (customsAlreadyCleared) {
    await step('resume verifies calculated duty, VAT and ledger clearance already completed', async () => {
      const calculation = (await rows(`SELECT calculation_id, basic_duty_amount, vat_amount, total_payable
        FROM duty_calculations WHERE declaration_id = $1 ORDER BY calculation_id DESC LIMIT 1`, [ids.declaration]))[0];
      if (!calculation || !(Number(calculation.basic_duty_amount) > 0) || !(Number(calculation.vat_amount) > 0) || !(Number(calculation.total_payable) > 0)) {
        throw new Error(`Cleared declaration has no complete duty calculation: ${pretty(calculation)}`);
      }
      exportDuty = Number(calculation.basic_duty_amount);
      vatAmount = Number(calculation.vat_amount);
      return calculation;
    });
  } else {
    const duty = await step('customs calculates duty/VAT using explicit value, HS code and current supplied exchange rate', () => request('POST', `/customs/declaration/${encodeURIComponent(ids.declaration)}/calculate-duty`, tokens.customs_admin, {
      customsValueUSD: amount, hsCode: '090111', origin: 'Ethiopia', destination: 'Germany', exchangeRate: 155.25, applyPreferences: false,
    }));
    exportDuty = duty?.data?.amounts?.dutyAmount;
    vatAmount = duty?.data?.amounts?.vatAmount;
    if (!(Number(exportDuty) > 0) || !(Number(vatAmount) > 0)) throw new Error(`Customs duty calculation returned incomplete amounts: ${pretty(duty)}`);
    await step('customs clears declaration on-ledger with calculated duty, VAT, exit and validity data', async () => {
      const result = await request('POST', `/customs/declaration/${encodeURIComponent(ids.declaration)}/clear`, tokens.customs_admin, {
        clearanceNumber: `CLR-${tag}`, clearedBy: 'Customs Live Officer', clearanceDate: new Date().toISOString(),
        clearanceType: 'FULL', exportDuty, vatAmount, exitPoint: 'DJIBOUTI', validityPeriod: '30', transportMode: 'SEA',
        finalDestinationPort: 'Hamburg', estimatedDepartureDate: '2026-12-01', containerNumber: `CONT-${tag}`,
        sealNumber: `SEAL-${tag}`, shippingLine: 'Maersk Line', clearanceRemarks: `Full export clearance ${tag}`,
      });
      if (result?.data?.status !== 'CLEARED' || result?.data?.blockchainSynced !== true || !result?.data?.blockchain_tx_id) throw new Error(`Customs clearance did not commit on Fabric: ${pretty(result)}`);
      return result;
    });
  }
  await step('customs reads the cleared declaration back', () => request('GET', `/customs/declarations/${encodeURIComponent(ids.declaration)}`, tokens.customs_admin));

  const crossingPath = `/bordercrossing/${encodeURIComponent(ids.crossing)}`;
  const readCrossing = async () => {
    const result = await request('GET', crossingPath, tokens.customs_admin);
    return result?.data || result;
  };
  let crossingRecord = null;
  if (process.env.E2E_RESUME_TAG) {
    await step('resume verifies an existing ledger-backed border crossing before continuing', async () => {
      try {
        crossingRecord = await readCrossing();
      } catch (error) {
        if (!String(error?.message || error).includes('HTTP 404')) throw error;
      }
      if (!crossingRecord) return { exists: false };
      const expected = {
        crossingId: ids.crossing, shipmentId: ids.shipment, contractId: ids.contract,
        exporterId, customsDeclaration: ids.declaration,
      };
      const mismatches = Object.entries(expected)
        .filter(([key, value]) => crossingRecord[key] !== value)
        .map(([key, value]) => `${key}=${crossingRecord[key]} (expected ${value})`);
      if (mismatches.length) throw new Error(`Existing crossing does not match this workflow: ${mismatches.join(', ')}`);
      return { crossingId: crossingRecord.crossingId, status: crossingRecord.status };
    });
  }
  if (!crossingRecord) {
    await step('customs initiates border crossing with shipment, permit, vehicle, cargo and driver data', () => request('POST', '/bordercrossing/initiate', tokens.customs_admin, {
      crossingId: ids.crossing, shipmentId: ids.shipment, contractId: ids.contract, exporterId,
      borderPost: 'Galafi Border Post', borderCountry: 'Djibouti', crossingType: 'EXPORT', transitCountry: 'Djibouti',
      finalDestination: 'Hamburg, Germany', exitPermitNumber: `EP-${tag}`,
      customsDeclaration: ids.declaration, transportMode: 'TRUCK', vehicleNumber: `ET-${tag}`, driverName: 'Live Driver',
      sealNumber: `SEAL-${tag}`, cargoWeight: 1000, numberOfBags: 17,
    }));
    crossingRecord = await readCrossing();
  }

  let crossingStatus = String(crossingRecord?.status || '').toUpperCase();
  const confirmCrossingStatus = async (expectedStatus) => {
    crossingRecord = await readCrossing();
    crossingStatus = String(crossingRecord?.status || '').toUpperCase();
    if (crossingStatus !== expectedStatus) {
      throw new Error(`Border crossing ${ids.crossing} is ${crossingStatus || 'missing status'}, expected ${expectedStatus}: ${pretty(crossingRecord)}`);
    }
    return crossingRecord;
  };

  if (crossingStatus === 'PENDING') {
    await step('border customs inspects and records satisfactory crossing inspection', async () => {
      await request('POST', crossingPath + '/inspect', tokens.customs_admin, {
        inspectorName: 'Djibouti Live Inspector', inspectionDate: new Date().toISOString(), sealIntact: true,
        physicalCondition: 'GOOD', documentationComplete: true, findings: 'Cargo seals and export documents match.', passed: true,
      });
      return confirmCrossingStatus('INSPECTED');
    });
  }
  if (crossingStatus === 'INSPECTED') {
    await step('customs clears the inspected crossing for exit and verifies departure-eligible status', async () => {
      await request('POST', crossingPath + '/clear', tokens.customs_admin, {
        clearanceOfficer: 'Customs Live Officer', certificateNumber: `EXIT-${tag}`,
      });
      return confirmCrossingStatus('CLEARED_EXIT');
    });
  }
  if (crossingStatus === 'CLEARED_EXIT') {
    await step('customs records departure from the export border', async () => {
      await request('POST', crossingPath + '/departure', tokens.customs_admin, { departureDate: new Date().toISOString().slice(0, 10) });
      return confirmCrossingStatus('IN_TRANSIT');
    });
  }
  if (crossingStatus === 'IN_TRANSIT') {
    await step('customs records border crossing and foreign clearance evidence', async () => {
      await request('POST', crossingPath + '/crossing', tokens.customs_admin, {
        crossingDate: new Date().toISOString().slice(0, 10), borderCustomsOfficer: 'Djibouti Border Officer',
        borderClearanceRef: `DJI-${tag}`, borderStampURL: `https://local.invalid/stamps/${tag}`,
      });
      return confirmCrossingStatus('CROSSED');
    });
  }
  if (crossingStatus === 'CROSSED') {
    const checkpoints = Array.isArray(crossingRecord?.checkpointsPassed) ? crossingRecord.checkpointsPassed : [];
    if (!checkpoints.some((item) => String(item?.checkpoint || item).includes('Port Gate 3'))) {
      await step('customs records transit location checkpoint', async () => {
        await request('POST', crossingPath + '/location', tokens.customs_admin, { location: 'Djibouti Port', checkpoint: 'Port Gate 3' });
        crossingRecord = await readCrossing();
        return crossingRecord;
      });
    }
    await step('customs records border arrival at final destination', async () => {
      await request('POST', crossingPath + '/arrival', tokens.customs_admin, { arrivalDate: new Date().toISOString().slice(0, 10), arrivalLocation: 'Hamburg, Germany' });
      return confirmCrossingStatus('ARRIVED');
    });
  }
  if (crossingStatus === 'ARRIVED') {
    await step('customs closes the crossing as cleared and verifies ledger status', async () => {
      await request('POST', crossingPath + '/clear', tokens.customs_admin, { clearanceOfficer: 'Customs Live Officer', certificateNumber: `CROSS-${tag}` });
      return confirmCrossingStatus('CLEARED');
    });
  }
  if (crossingStatus !== 'CLEARED') {
    throw new Error(`Border crossing ${ids.crossing} stopped at unexpected status ${crossingStatus}: ${pretty(crossingRecord)}`);
  }
  await step('border crossing record reads back with final CLEARED status', async () => {
    const record = await readCrossing();
    if (String(record?.status).toUpperCase() !== 'CLEARED') throw new Error(`Border crossing is not finally cleared: ${pretty(record)}`);
    return { crossingId: record.crossingId, status: record.status, arrivalDate: record.arrivalDate };
  });

  const bookingRows = await rows('SELECT booking_id, shipment_id, exporter_id, status, vessel_name, voyage_number FROM shipping_bookings WHERE booking_id = $1', [ids.booking]);
  if (bookingRows.length) {
    await step('resume verifies the existing freight booking before continuing', async () => {
      const booking = bookingRows[0];
      if (booking.shipment_id !== ids.shipment || booking.exporter_id !== exporterId || booking.vessel_name !== `Coffee Star ${tag}` || booking.voyage_number !== `VOY-${tag}`) {
        throw new Error(`Existing booking does not match this workflow: ${pretty(booking)}`);
      }
      return { bookingId: booking.booking_id, status: booking.status };
    });
  } else {
    await step('shipping creates fully specified freight booking after customs clearance', () => request('POST', '/shipping/bookings', tokens.shipping_admin, {
      bookingID: ids.booking, shipmentID: ids.shipment, exporterID: exporterId,
      shippingLine: 'Maersk Line', vesselName: `Coffee Star ${tag}`, voyageNumber: `VOY-${tag}`,
      containerType: 'DRY', numberOfContainers: 1, portOfLoading: 'Djibouti', portOfDischarge: 'Hamburg',
      estimatedDepartureDate: '2026-12-01', estimatedArrivalDate: '2026-12-20', specialInstructions: `Live freight ${tag}`,
    }));
  }
  const blRows = await rows('SELECT bl_id, bl_number, bl_type, booking_id FROM bills_of_lading WHERE bl_number = $1', [ids.bol]);
  if (blRows.length) {
    await step('resume verifies the existing B/L database mirror after ledger recovery', async () => {
      const bill = blRows[0];
      if (bill.booking_id !== ids.booking || bill.bl_type !== 'NEGOTIABLE') throw new Error(`Existing B/L does not match this workflow: ${pretty(bill)}`);
      const shipment = await request('GET', `/shipments/${encodeURIComponent(ids.shipment)}`, tokens.shipping_admin);
      const ledger = shipment?.data || shipment;
      if (ledger?.billOfLadingNo !== ids.bol || !['LOADED', 'LAND_TRANSPORT', 'PORT_ARRIVED', 'CONTAINER_STUFFED', 'VESSEL_LOADED', 'DEPARTED', 'IN_TRANSIT', 'DESTINATION_ARRIVED', 'DELIVERED'].includes(String(ledger?.status).toUpperCase())) throw new Error(`B/L is not committed on Fabric: ${pretty(ledger)}`);
      return { blId: bill.bl_id, blNumber: bill.bl_number, shipmentStatus: ledger.status };
    });
  } else {
    await step('shipping issues a negotiable bill of lading with shipper, consignee and cargo particulars', () => request('POST', `/shipping/bookings/${encodeURIComponent(ids.booking)}/bill-of-lading/issue`, tokens.shipping_admin, {
      blNumber: ids.bol, blType: 'NEGOTIABLE', shipper: `GoCBC Live Test ${tag}`, consignee: `BUYER-${tag}`,
      notifyParty: `BUYER-${tag}`, portOfLoading: 'Djibouti', portOfDischarge: 'Hamburg',
      vesselName: `Coffee Star ${tag}`, voyageNumber: `VOY-${tag}`, containerNumbers: [`CONT-${tag}`], sealNumbers: [`SEAL-${tag}`],
      cargoDescription: '1000 kg Yirgacheffe Arabica Grade 1 green coffee', packageCount: 17, grossWeight: 1030,
      measurement: 2.4, freightTerms: 'PREPAID', numberOfOriginals: 3, issueDate: new Date().toISOString(), onBoardDate: new Date().toISOString(),
    }));
  }
  const bookingLoad = (await rows('SELECT status FROM shipping_bookings WHERE booking_id = $1', [ids.booking]))[0]?.status;
  if (String(bookingLoad).toUpperCase() === 'LOADED') {
    await step('resume verifies shipping booking cargo is already recorded as loaded', async () => ({ bookingId: ids.booking, status: bookingLoad }));
  } else {
    await step('shipping booking records cargo loaded (ledger already records B/L loading)', () => request('POST', `/shipping/bookings/${encodeURIComponent(ids.booking)}/load`, tokens.shipping_admin, {
      loadingDate: new Date().toISOString(), containerNumbers: [`CONT-${tag}`], sealNumbers: [`SEAL-${tag}`], loadedBy: 'Shipping Live Officer',
    }));
  }
  const workflowShipmentPath = `/shipments/${encodeURIComponent(ids.shipment)}`;
  const readWorkflowShipment = async () => {
    const result = await request('GET', workflowShipmentPath, tokens.shipping_admin);
    return result?.data || result;
  };
  let workflowShipment = await readWorkflowShipment();
  let shipmentStatus = String(workflowShipment?.status || workflowShipment?.Status || '').toUpperCase();
  const confirmShipmentStatus = async (expectedStatus) => {
    workflowShipment = await readWorkflowShipment();
    shipmentStatus = String(workflowShipment?.status || workflowShipment?.Status || '').toUpperCase();
    if (shipmentStatus !== expectedStatus) throw new Error(`Shipment ${ids.shipment} is ${shipmentStatus || 'missing status'}, expected ${expectedStatus}: ${pretty(workflowShipment)}`);
    return { shipmentId: ids.shipment, status: shipmentStatus };
  };
  if (shipmentStatus === 'LOADED') {
    await step('shipping starts Addis-to-Djibouti land transport with company, truck, driver and seal', async () => {
      await request('POST', workflowShipmentPath + '/land-transport/start', tokens.shipping_admin, {
        transportCompany: 'Ethiopian Coffee Logistics', truckPlateNumber: `ET-${tag}`, driverName: 'Live Driver', sealNumber: `SEAL-${tag}`,
      });
      return confirmShipmentStatus('LAND_TRANSPORT');
    });
  }
  if (shipmentStatus === 'LAND_TRANSPORT') {
    await step('shipping records arrival at Djibouti port', async () => {
      await request('POST', workflowShipmentPath + '/port/arrive', tokens.shipping_admin, { notes: 'Arrived at Djibouti Port with seal intact.' });
      return confirmShipmentStatus('PORT_ARRIVED');
    });
  }
  if (shipmentStatus === 'PORT_ARRIVED') {
    await step('shipping stuffs container with validated container type and seal', async () => {
      await request('POST', workflowShipmentPath + '/container/stuff', tokens.shipping_admin, {
        containerNumber: `CONT-${tag}`, containerType: 'DRY', sealNumber: `SEAL-${tag}`, stuffedBy: 'Djibouti Port Authority', location: 'Djibouti Port',
      });
      return confirmShipmentStatus('CONTAINER_STUFFED');
    });
  }
  if (shipmentStatus === 'CONTAINER_STUFFED') {
    await step('shipping loads container on named vessel and voyage', async () => {
      await request('POST', workflowShipmentPath + '/vessel/load', tokens.shipping_admin, { vesselName: `Coffee Star ${tag}`, voyageNumber: `VOY-${tag}`, notes: 'Container loaded for Hamburg.' });
      return confirmShipmentStatus('VESSEL_LOADED');
    });
  }
  if (shipmentStatus === 'VESSEL_LOADED') {
    await step('shipping records vessel departure', async () => {
      await request('POST', workflowShipmentPath + '/vessel/depart', tokens.shipping_admin, { vesselName: `Coffee Star ${tag}`, voyageNumber: `VOY-${tag}`, notes: 'Departed Djibouti.' });
      return confirmShipmentStatus('DEPARTED');
    });
  }
  if (shipmentStatus === 'DEPARTED') {
    await step('shipping records carrier tracking number and in-transit status', async () => {
      await request('POST', workflowShipmentPath + '/in-transit/update', tokens.shipping_admin, { trackingNumber: `TRACK-${tag}` });
      return confirmShipmentStatus('IN_TRANSIT');
    });
  }
  if (shipmentStatus === 'IN_TRANSIT') {
    await step('shipping records arrival at Hamburg destination port', async () => {
      await request('POST', workflowShipmentPath + '/destination/arrive', tokens.shipping_admin, { notes: 'Arrived at Hamburg Port.' });
      return confirmShipmentStatus('DESTINATION_ARRIVED');
    });
  }
  if (!['DESTINATION_ARRIVED', 'DELIVERED'].includes(shipmentStatus)) {
    throw new Error(`Shipment ${ids.shipment} stopped at unexpected shipping status ${shipmentStatus}: ${pretty(workflowShipment)}`);
  }

  const shipmentDocTypes = ['COMMERCIAL_INVOICE', 'BILL_OF_LADING', 'PACKING_LIST', 'INSPECTION_CERTIFICATE', 'INSURANCE_CERTIFICATE', 'PHYTOSANITARY_CERTIFICATE', 'CUSTOMS_DECLARATION', 'CERTIFICATE_OF_ORIGIN'];
  for (const type of shipmentDocTypes) await uploadAndVerify('SHIPMENT', ids.shipment, type, tokens[exporterId], tokens.bank_admin);

  await step('bank examines all attached LC, contract, shipment and customs documents for compliance', () => request('POST', `/banking/lc/${encodeURIComponent(lcId)}/examine-documents`, tokens.bank_admin, {
    compliant: true, discrepancies: '', examinationDate: new Date().toISOString(),
  }));
  await step('bank releases LC payment after verified documentary compliance', () => request('POST', `/banking/lc/${encodeURIComponent(lcId)}/release-payment`, tokens.bank_admin, { amount, currency: 'USD', paymentDate: new Date().toISOString() }));
  ids.payment = `PAY_${lcId}`;
  await step('bank initiates SWIFT transfer for the released verified LC payment', () => request('POST', `/payments/${encodeURIComponent(ids.payment)}/swift/initiate`, tokens.bank_admin, {
    swiftReference: ids.swift, senderBIC: 'CBETETAA', messageType: 'MT103', valueDate: new Date().toISOString().slice(0, 10),
    intermediary1: 'Deutsche Bank AG', intermediary2: '', charges: 'SHA', remittanceInfo: `LC ${lcId} coffee export settlement ${tag}`,
  }));
  await step('receiving bank confirms SWIFT funds receipt', () => request('POST', `/payments/${encodeURIComponent(ids.payment)}/swift/confirm`, tokens.bank_admin, { receivedBy: 'CBE Live Settlement Officer' }));
  await step('bank settles payment on Fabric with positive rate, retention and NBE reference', () => request('POST', `/payments/${encodeURIComponent(ids.payment)}/settle`, tokens.bank_admin, {
    exchangeRate: 155.25, retentionRate: 40, payingBank: 'Commercial Bank of Ethiopia', payingBankBIC: 'CBETETAA',
    swiftReference: ids.swift, nbeApprovalRef: `NBE-SET-${tag}`,
  }));
  await step('bank reads settled payment back from Fabric', () => request('GET', `/payments/${encodeURIComponent(ids.payment)}`, tokens.bank_admin));

  await step('shipping completes final delivery from DESTINATION_ARRIVED and initializes post-delivery tracking', () => request('POST', `/shipments/${encodeURIComponent(ids.shipment)}/delivery/complete`, tokens.shipping_admin, { deliveryNotes: `Delivered to BUYER-${tag} in Hamburg; proof checked.` }));
  await step('bank records verified post-delivery payment with the settled amount and SWIFT reference', () => request('POST', `/post-delivery/${encodeURIComponent(ids.shipment)}/payment`, tokens.bank_admin, { paymentAmount: amount, paymentCurrency: 'USD', swiftReference: ids.swift }));
  await step('bank records post-delivery forex repatriation using the allocated live rate', () => request('POST', `/post-delivery/${encodeURIComponent(ids.shipment)}/forex`, tokens.bank_admin, { forexAmount: amount, forexRate: 155.25 }));
  await step('bank records LC settlement in the post-delivery checklist after ledger settlement', () => request('POST', `/post-delivery/${encodeURIComponent(ids.shipment)}/lc-settlement`, tokens.bank_admin, { lcReference: lcId }));

  await step('bank initiates proceeds repatriation with required account, bank, BIC and shipment date', () => request('POST', '/repatriation/initiate', tokens.bank_admin, {
    repatriationId: ids.repatriation, paymentId: ids.payment, contractId: ids.contract, shipmentId: ids.shipment,
    exporterId, exportAmount: amount, currency: 'USD', fcyAccountNumber: account,
    fcyBank: 'Commercial Bank of Ethiopia', fcyBankBIC: 'CBETETAA', shipmentDate: new Date().toISOString().slice(0, 10),
    swiftReference: ids.swift, bankStatementRef: `BANK-STMT-${tag}`, notes: `Full proceeds repatriation ${tag}`,
  }));
  await step('bank records the policy-required 40% retention and 60% conversion split', () => request('POST', `/repatriation/${encodeURIComponent(ids.repatriation)}/record`, tokens.bank_admin, {
    repatriatedAmount: amount * 0.4, convertedAmount: amount * 0.6, exchangeRate: 155.25,
    swiftReference: ids.swift, bankCertificate: `CBE-CERT-${tag}`,
  }));
  await step('NBE verifies repatriation evidence and closes compliance status', () => request('POST', `/repatriation/${encodeURIComponent(ids.repatriation)}/verify`, tokens.nbe_admin, {
    verificationRef: `NBE-VERIFY-${tag}`, verificationNotes: 'Bank statement, SWIFT and converted proceeds verified.',
  }));
  await step('bank records the required forex retention on the ledger and reads compliance status', async () => {
    const recorded = await request('POST', `/retention/${encodeURIComponent(forexId)}/retention`, tokens.bank_admin, { fcyAccountNumber: account, retentionPercentage: 40 });
    const status = await request('GET', `/retention/${encodeURIComponent(forexId)}/retention`, tokens.bank_admin);
    return { recorded, status };
  });

  await step('ECTA completes post-export audit', () => request('POST', `/post-delivery/${encodeURIComponent(ids.shipment)}/ecta-audit`, tokens.ecta_admin, {
    auditResult: 'PASSED', auditNotes: `Export, documents, payment, forex and customs audit passed ${tag}`,
  }));
  await step('ECTA closes completed contract after all post-delivery obligations', () => request('POST', `/post-delivery/${encodeURIComponent(ids.shipment)}/close-contract`, tokens.ecta_admin, {}));

  await step('final contract, LC, forex, quality, shipment, customs, certificate and payment read-backs', async () => {
    const [contract, lc, fx, quality, shipment, customs, phyto, delivery, payment] = await Promise.all([
      request('GET', `/contracts/${encodeURIComponent(ids.contract)}`, tokens.ecta_admin),
      request('GET', `/banking/lc/${encodeURIComponent(lcId)}`, tokens.bank_admin),
      request('GET', `/forex/${encodeURIComponent(forexId)}`, tokens.nbe_admin),
      request('GET', `/quality/inspections/${encodeURIComponent(ids.quality)}`, tokens.ecta_admin),
      request('GET', `/shipments/${encodeURIComponent(ids.shipment)}`, tokens[exporterId]),
      request('GET', `/customs/declarations/${encodeURIComponent(ids.declaration)}`, tokens.customs_admin),
      request('GET', `/phytosanitary/${encodeURIComponent(ids.phyto)}`, tokens.ecta_admin),
      request('GET', `/post-delivery/${encodeURIComponent(ids.shipment)}/status`, tokens.bank_admin),
      request('GET', `/payments/${encodeURIComponent(ids.payment)}`, tokens.bank_admin),
    ]);
    const shipmentStatus = shipment?.data?.status || shipment?.status || shipment?.data?.Status;
    if (String(shipmentStatus).toUpperCase() !== 'DELIVERED') throw new Error(`Shipment not DELIVERED in API read-back: ${pretty(shipment)}`);
    const paymentStatus = payment?.data?.status || payment?.status || payment?.data?.Status;
    if (String(paymentStatus).toUpperCase() !== 'SETTLED') throw new Error(`LC bridge payment not SETTLED on Fabric: ${pretty(payment)}`);
    return { contract: !!contract, lc: !!lc, forex: !!fx, quality: !!quality, shipmentStatus, customs: !!customs, phyto: !!phyto, paymentStatus, delivery: !!delivery };
  });

  await step('PostgreSQL final records all agree with the completed Fabric workflow', async () => {
    const checks = {
      application: await rows('SELECT status, exporter_id FROM exporter_applications WHERE application_id = $1', [appId]),
      contract: await rows('SELECT status FROM contracts WHERE contract_id = $1', [ids.contract]),
      lc: await rows('SELECT status FROM letters_of_credit WHERE lc_id = $1', [lcId]),
      forex: await rows('SELECT status, exchange_rate, retention_rate FROM forex_allocations WHERE forex_id = $1 OR allocation_id = $1 ORDER BY created_at DESC LIMIT 1', [forexId]),
      ecx: await rows('SELECT status, contract_id FROM ecx_lots WHERE lot_id = $1', [lotId]),
      quality: await rows('SELECT status, passed FROM quality_inspections WHERE inspection_id = $1', [ids.quality]),
      permit: await rows('SELECT status FROM export_permits WHERE permit_id = $1', [ids.permit]),
      customs: await rows('SELECT status FROM customs_declarations WHERE declaration_number = $1', [ids.declaration]),
      phyto: await rows('SELECT status FROM phytosanitary_certificates WHERE certificate_id = $1', [ids.phyto]),
      shipment: await rows('SELECT status FROM shipments WHERE shipment_id = $1', [ids.shipment]),
      booking: await rows('SELECT status FROM shipping_bookings WHERE booking_id = $1 AND shipment_id = $2', [ids.booking, ids.shipment]),
      // PAY_<LC> bridge payments remain ledger-only by design; verify the
      // settled state through the Fabric-backed API read above.
      repatriation: await rows('SELECT status FROM export_proceeds_repatriation WHERE repatriation_id = $1', [ids.repatriation]),
      postDelivery: await rows('SELECT payment_received, forex_repatriated, lc_settled, ecta_audit_completed, contract_closed FROM post_delivery_tracking WHERE shipment_id = $1', [ids.shipment]),
      documents: await rows(`SELECT entity_type, count(*)::int AS total, count(*) FILTER (WHERE verification_status = 'verified')::int AS verified FROM documents WHERE (entity_type = 'CONTRACT' AND entity_id = $1) OR (entity_type = 'SHIPMENT' AND entity_id = $2) GROUP BY entity_type ORDER BY entity_type`, [ids.contract, ids.shipment]),
    };
    const flags = checks.postDelivery[0];
    const docCounts = Object.fromEntries(checks.documents.map(d => [d.entity_type, d]));
    const failures = [];
    if (checks.application[0]?.status !== 'approved') failures.push(`application=${pretty(checks.application)}`);
    if (!['APPROVED', 'COMPLETED'].includes(String(checks.contract[0]?.status || '').toUpperCase())) failures.push(`contract=${pretty(checks.contract)}`);
    if (String(checks.lc[0]?.status).toUpperCase() !== 'SETTLED') failures.push(`lc=${pretty(checks.lc)}`);
    if (!['ALLOCATED', 'UTILIZED'].includes(String(checks.forex[0]?.status || '').toUpperCase())) failures.push(`forex=${pretty(checks.forex)}`);
    if (String(checks.ecx[0]?.status).toUpperCase() !== 'RELEASED') failures.push(`ecx=${pretty(checks.ecx)}`);
    if (String(checks.quality[0]?.status).toUpperCase() !== 'PERMIT_ISSUED') failures.push(`quality=${pretty(checks.quality)}`);
    if (!checks.permit.length) failures.push(`permit=${pretty(checks.permit)}`);
    if (String(checks.customs[0]?.status).toUpperCase() !== 'CLEARED') failures.push(`customs=${pretty(checks.customs)}`);
    if (String(checks.phyto[0]?.status).toUpperCase() !== 'ISSUED') failures.push(`phyto=${pretty(checks.phyto)}`);
    if (String(checks.shipment[0]?.status).toUpperCase() !== 'DELIVERED') failures.push(`shipment=${pretty(checks.shipment)}`);
    if (!checks.booking.length) failures.push('booking missing');
    if (String(checks.repatriation[0]?.status).toUpperCase() !== 'COMPLIED') failures.push(`repatriation=${pretty(checks.repatriation)}`);
    if (!flags || !flags.payment_received || !flags.forex_repatriated || !flags.lc_settled || !flags.ecta_audit_completed || !flags.contract_closed) failures.push(`postDelivery=${pretty(checks.postDelivery)}`);
    if (Number(docCounts.CONTRACT?.total || 0) < 5 || Number(docCounts.CONTRACT?.verified || 0) < 5) failures.push(`contract docs=${pretty(docCounts.CONTRACT)}`);
    if (Number(docCounts.SHIPMENT?.total || 0) < 8 || Number(docCounts.SHIPMENT?.verified || 0) < 8) failures.push(`shipment docs=${pretty(docCounts.SHIPMENT)}`);
    if (failures.length) throw new Error(`Final persisted workflow assertions failed: ${failures.join('; ')}`);
    console.log(`INFO final rows: ${pretty(checks)}`);
    return true;
  });

  await step('all seven portal dashboard API routes remain available after completed workflow', async () => {
    for (const portal of ['ecta', 'banks', 'nbe', 'customs', 'shipping', 'exporters', 'ecx']) {
      await request('GET', `/portals/${portal}/dashboard`, tokens.admin);
    }
    return true;
  });
  const finalReadyResponse = await fetch(`${ORIGIN}/ready`);
  const finalReady = await finalReadyResponse.json();
  if (!finalReadyResponse.ok) throw new Error(`Readiness request returned HTTP ${finalReadyResponse.status}: ${pretty(finalReady)}`);
  console.log(`PASS readiness after workflow: ${pretty(finalReady)}`);
  console.log(`WORKFLOW COMPLETE: ${stepNo} verified steps; application=${appId}; exporter=${exporterId}; contract=${ids.contract}; LC=${lcId}; shipment=${ids.shipment}; permit=${ids.permit}; customs=${ids.declaration}; payment=${ids.payment}`);
}

main().catch((error) => {
  console.error(`WORKFLOW STOPPED after ${stepNo} completed steps: ${error?.stack || error}`);
  process.exitCode = 1;
}).finally(async () => {
  await pg.end().catch(() => {});
});
