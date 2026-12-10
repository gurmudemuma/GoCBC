export function normalizeRole(role: string | undefined | null): string {
  return String(role || '').trim().toUpperCase().replace(/\s+/g, '_');
}

export function roleMatches(role: string | undefined | null, acceptedRoles: string[]): boolean {
  const normalizedRole = normalizeRole(role);
  return acceptedRoles.some((candidate) => normalizeRole(candidate) === normalizedRole);
}
