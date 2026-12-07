export function isMissingActiveExchangeRate(error: string | undefined, currency: string): boolean {
  if (!error) return false;
  return error.toLowerCase().includes(`no active rate found for currency: ${currency.toLowerCase()}`);
}

export function isMissingActiveRetentionPolicy(error: string | undefined, commodityType: string): boolean {
  if (!error) return false;
  return error.toLowerCase().includes(`no active retention policy found for: ${commodityType.toLowerCase()}`);
}
