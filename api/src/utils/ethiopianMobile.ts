export function normalizeEthiopianMobile(value: unknown): string | null {
  const phone = String(value || '').trim().replace(/[\s().-]/g, '');
  const localMatch = /^0?9(\d{8})$/.exec(phone);
  if (localMatch) return `+2519${localMatch[1]}`;

  const internationalMatch = /^(?:\+251|251)0?(9\d{8})$/.exec(phone);
  if (internationalMatch) return `+251${internationalMatch[1]}`;

  return null;
}
