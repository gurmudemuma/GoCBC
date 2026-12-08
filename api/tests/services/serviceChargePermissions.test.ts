import { describe, expect, it } from '@jest/globals';
import {
  canVerifyServiceChargePayment,
  canViewServiceChargeReviewQueue,
} from '../../src/utils/serviceChargePermissions';

describe('service charge review permissions', () => {
  it('allows ECTA approvers to view the payment review queue', () => {
    expect(canViewServiceChargeReviewQueue('ECTA_APPROVER')).toBe(true);
  });

  it('allows ECTA approvers to verify ECTA payments without granting catalog management', () => {
    expect(canVerifyServiceChargePayment('ECTA_APPROVER', 'ECTA')).toBe(true);
    expect(canVerifyServiceChargePayment('ECTA_APPROVER', 'ECX')).toBe(false);
  });

  it('keeps unrelated roles out of the service charge review queue', () => {
    expect(canViewServiceChargeReviewQueue('EXPORTER')).toBe(false);
    expect(canVerifyServiceChargePayment('EXPORTER', 'ECTA')).toBe(false);
  });
});
