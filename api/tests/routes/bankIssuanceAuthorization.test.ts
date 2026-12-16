import express from 'express';
import http, { Server } from 'http';
import { AddressInfo } from 'net';

jest.mock('../../src/services/fabricService', () => ({
  FabricService: { getInstance: () => ({}) },
  isRealPaymentRow: jest.fn(),
}));
jest.mock('../../src/services/forexService', () => ({
  ForexService: { getInstance: () => ({}) },
}));
jest.mock('../../src/services/blockchainSignatureService', () => ({
  BlockchainSignatureService: { getInstance: () => ({}) },
}));
jest.mock('../../src/services/databaseService', () => ({
  DatabaseService: { getInstance: () => ({ get: jest.fn(), all: jest.fn(), run: jest.fn() }) },
}));
jest.mock('../../src/services/notificationService', () => ({ __esModule: true, default: {} }));
jest.mock('../../src/services/serviceChargeService', () => ({
  requireServiceCharge: () => (
    _req: express.Request,
    _res: express.Response,
    next: express.NextFunction
  ) => next(),
}));
jest.mock('../../src/services/blockchainCacheService', () => ({ CacheInvalidation: {} }));
jest.mock('../../src/utils/auditBestEffort', () => ({ logAuditBestEffort: jest.fn() }));
jest.mock('../../src/utils/paymentSettlementMirror', () => ({
  mirrorLinkedPaymentWorkflowState: jest.fn(),
}));
jest.mock('../../src/middleware/auth', () => ({
  authMiddleware: (
    req: express.Request,
    _res: express.Response,
    next: express.NextFunction
  ) => {
    Object.assign(req, { user: { role: req.header('x-test-role') || 'BANKS' } });
    next();
  },
}));

import bankingRoutes from '../../src/routes/banking';

describe('bank issuance authorization', () => {
  const app = express();
  let server: Server;
  let port: number;

  const post = (path: string, role: string): Promise<{
    status: number;
    body: { success?: boolean; error?: { code?: string } };
  }> =>
    new Promise((resolve, reject) => {
      const request = http.request({
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: { 'x-test-role': role },
      }, (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { body += chunk; });
        response.on('end', () => resolve({
          status: response.statusCode || 0,
          body: JSON.parse(body),
        }));
      });
      request.on('error', reject);
      request.end();
    });

  beforeAll(async () => {
    app.use('/banking', bankingRoutes);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => {
      port = (server.address() as AddressInfo).port;
      resolve();
    }));
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  });

  const approverLCIssueRoute = '/banking/lc/LC-1/issue';
  const standbyRequestRoute = '/banking/lc/standby/request';
  const standbyApprovalRoute = '/banking/lc/SBLC-1/approve';
  const standbyIssueRoute = '/banking/lc/SBLC-1/issue';

  it('rejects direct LC creation and issuance before charging or writing', async () => {
    const response = await post('/banking/lc/issue', 'BANK_APPROVER');
    expect(response.status).toBe(409);
    expect(response.body.error?.code).toBe('LC_CHECKER_APPROVAL_REQUIRED');
  });

  it('requires BANK_APPROVER for standard LC issuance', async () => {
    await expect(post(approverLCIssueRoute, 'BANKS')).resolves.toMatchObject({ status: 403 });
    const response = await post(approverLCIssueRoute, 'BANK_APPROVER');
    expect(response.status).not.toBe(403);
  });

  it('disables the legacy one-step standby LC issuance endpoint', async () => {
    const response = await post('/banking/lc/standby/issue', 'BANK_APPROVER');
    expect(response.status).toBe(409);
    expect(response.body.error?.code).toBe('STANDBY_LC_CHECKER_APPROVAL_REQUIRED');
  });

  it('allows only makers to request a standby LC', async () => {
    const makerResponse = await post(standbyRequestRoute, 'BANK_MAKER');
    expect(makerResponse.status).not.toBe(403);
    await expect(post(standbyRequestRoute, 'BANK_CHECKER')).resolves.toMatchObject({ status: 403 });
    await expect(post(standbyRequestRoute, 'BANK_APPROVER')).resolves.toMatchObject({ status: 403 });
  });

  it('allows checkers, but not approvers, to approve standby LC requests', async () => {
    const checkerResponse = await post(standbyApprovalRoute, 'BANK_CHECKER');
    expect(checkerResponse.status).not.toBe(403);
    await expect(post(standbyApprovalRoute, 'BANK_APPROVER')).resolves.toMatchObject({ status: 403 });
  });

  it('allows approvers, but not checkers, to issue approved standby LCs', async () => {
    const approverResponse = await post(standbyIssueRoute, 'BANK_APPROVER');
    expect(approverResponse.status).not.toBe(403);
    await expect(post(standbyIssueRoute, 'BANK_CHECKER')).resolves.toMatchObject({ status: 403 });
  });

  it('preserves the system-wide ADMIN bypass for gated standby workflows', async () => {
    const response = await post(standbyRequestRoute, 'ADMIN');
    expect(response.status).not.toBe(403);
  });
});
