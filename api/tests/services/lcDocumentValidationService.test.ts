import { DatabaseService } from '../../src/services/databaseService';
import { LCDocumentValidationService } from '../../src/services/lcDocumentValidationService';
import { getRequiredDocuments } from '../../src/config/lcDocumentRequirements';

jest.mock('../../src/services/databaseService', () => ({
  DatabaseService: (() => {
    const service = { all: jest.fn(), get: jest.fn() };
    return { getInstance: () => service };
  })(),
}));

describe('LCDocumentValidationService', () => {
  const db = DatabaseService.getInstance();
  const service = new LCDocumentValidationService();
  const contractId = 'CONTRACT-ECTA-SIGNATURES';
  const documents = getRequiredDocuments('APPROVAL')
    .filter((document) => document.required)
    .map((document, index) => ({
      document_id: `doc-${index}`,
      document_type: document.documentType,
      file_name: `${document.documentType}.pdf`,
      status: 'active',
      verification_status: 'verified',
    }));

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(db, 'get').mockImplementation(async (query: string) => {
      if (query.includes('FROM exporters')) return { license_status: 'ACTIVE' };
      if (query.includes('FROM contracts')) return { status: 'APPROVED' };
      if (query.includes('FROM letters_of_credit')) return { status: 'APPROVED' };
      return undefined;
    });
    jest.spyOn(db, 'all').mockImplementation(async (query: string) => {
      if (query.includes('FROM document_signatures')) return [];
      return documents;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('blocks LC issuance while required contract documents lack committed ECTA signatures', async () => {
    const result = await service.canIssueLCRequest('LC-1', contractId, 'EXPORTER-1');

    expect(result.canIssue).toBe(false);
    expect(result.missingRequirements).toContain(
      'ECTA approval signatures are pending for 5 contract document(s)'
    );
    expect(result.validationDetails.ectaDocumentSignatures.pendingDocumentIds).toHaveLength(5);
  });

  it('allows LC issuance after every required document has a committed ECTA signature', async () => {
    jest.spyOn(db, 'all').mockImplementation(async (query: string) => {
      if (query.includes('FROM document_signatures')) {
        return documents.map((document) => ({ document_id: document.document_id }));
      }
      return documents;
    });

    const result = await service.canIssueLCRequest('LC-1', contractId, 'EXPORTER-1');

    expect(result.canIssue).toBe(true);
    expect(result.validationDetails.ectaDocumentSignatures.pendingDocumentIds).toEqual([]);
  });
});
