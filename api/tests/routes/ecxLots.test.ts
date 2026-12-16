import express from 'express';
import http, { Server } from 'http';
import { AddressInfo } from 'net';

jest.mock('../../src/services/fabricService', () => {
  const service = { queryChaincode: jest.fn() };
  return { FabricService: { getInstance: () => service } };
});

jest.mock('../../src/services/databaseService', () => {
  const service = { all: jest.fn().mockResolvedValue([]) };
  return { DatabaseService: { getInstance: () => service } };
});

jest.mock('../../src/middleware/auth', () => ({
  authMiddleware: (
    req: import('express').Request,
    _res: import('express').Response,
    next: import('express').NextFunction
  ) => {
    Object.assign(req, { user: { role: 'ADMIN' } });
    next();
  },
  requireRole: () => (
    _req: import('express').Request,
    _res: import('express').Response,
    next: import('express').NextFunction
  ) => next(),
}));

jest.mock('../../src/services/serviceChargeService', () => ({
  requireServiceCharge: () => (
    _req: import('express').Request,
    _res: import('express').Response,
    next: import('express').NextFunction
  ) => next(),
}));

import { DatabaseService } from '../../src/services/databaseService';
import { FabricService } from '../../src/services/fabricService';
import ecxRoutes from '../../src/routes/ecx';

describe('ECX lot read routes', () => {
  const app = express();
  const fabricService = FabricService.getInstance();
  const dbService = DatabaseService.getInstance();
  let server: Server;
  let port: number;

  const request = (path: string): Promise<{
    status: number;
    body: {
      success?: boolean;
      source?: string;
      data?: Array<{ lotId?: string }>;
      error?: { code?: string };
    };
  }> =>
    new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path }, (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { body += chunk; });
        response.on('end', () => resolve({
          status: response.statusCode || 0,
          body: JSON.parse(body),
        }));
      }).on('error', reject);
    });

  beforeAll(async () => {
    app.use('/ecx', ecxRoutes);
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

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('uses the PostgreSQL mirror when the Fabric lot query fails', async () => {
    jest.spyOn(fabricService, 'queryChaincode').mockRejectedValue(new Error('Fabric offline'));
    jest.spyOn(dbService, 'all').mockResolvedValue([
      { lot_id: 'LOT-1', exporter_id: 'EXP-1', quantity: '25', status: 'WAREHOUSED' },
    ]);

    const response = await request('/ecx/lots');

    expect(response.status).toBe(200);
    expect(response.body.source).toBe('database');
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data?.[0]?.lotId).toBe('LOT-1');
  });

  it('returns an explicit 503 when both lot sources are unavailable', async () => {
    jest.spyOn(fabricService, 'queryChaincode').mockRejectedValue(new Error('Fabric offline'));
    jest.spyOn(dbService, 'all').mockRejectedValue(new Error('PostgreSQL offline'));

    const response = await request('/ecx/warehouse');

    expect(response.status).toBe(503);
    expect(response.body.success).toBe(false);
    expect(response.body.error?.code).toBe('ECX_SOURCES_UNAVAILABLE');
  });
});
