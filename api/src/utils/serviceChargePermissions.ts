const REVIEW_QUEUE_ROLES = new Set([
  'ADMIN', 'BANKS', 'BANK_ADMIN', 'ECTA', 'ECTA_ADMIN', 'ECTA_APPROVER', 'ECX', 'ECX_ADMIN', 'ECX_APPROVER',
]);

export function canViewServiceChargeReviewQueue(role: string): boolean {
  return REVIEW_QUEUE_ROLES.has(String(role || '').toUpperCase());
}

export function canVerifyServiceChargePayment(role: string, portal: string): boolean {
  const normalizedRole = String(role || '').toUpperCase();
  const normalizedPortal = String(portal || '').toUpperCase();
  if (normalizedRole === 'ADMIN' || normalizedRole.startsWith('BANK')) return true;
  if (normalizedPortal === 'ECTA') {
    return ['ECTA', 'ECTA_ADMIN', 'ECTA_APPROVER'].includes(normalizedRole);
  }
  if (normalizedPortal === 'ECX') {
    return ['ECX', 'ECX_ADMIN', 'ECX_APPROVER'].includes(normalizedRole);
  }
  return false;
}
