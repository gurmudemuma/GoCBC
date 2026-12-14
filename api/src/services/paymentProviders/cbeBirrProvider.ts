import { randomUUID } from 'crypto';

export interface CbeBirrUssdPushRequest {
  phoneNumber: string;
}

export interface CbeBirrUssdPushResult {
  providerAttemptId: string;
  expiresAt: Date;
}

export interface CbeBirrProviderAdapter {
  initiateUssdPush(request: CbeBirrUssdPushRequest): Promise<CbeBirrUssdPushResult>;
}

export class MockCbeBirrProviderAdapter implements CbeBirrProviderAdapter {
  async initiateUssdPush(_request: CbeBirrUssdPushRequest): Promise<CbeBirrUssdPushResult> {
    return {
      providerAttemptId: `CBE-MOCK-${randomUUID()}`,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    };
  }
}

export const mockCbeBirrProvider: CbeBirrProviderAdapter = new MockCbeBirrProviderAdapter();
