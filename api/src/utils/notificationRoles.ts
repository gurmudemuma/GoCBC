// Canonical notification audience roles (shared — no imports).
//
// Kept in its own module so notificationService, websocketService and the
// feed route can all normalise roles without an import cycle. See
// migration 072_add_notification_fields.sql for the addressing model:
// users.role carries variants (ECTA_ADMIN, BANK_ADMIN, BANK, 'NBE
// OFFICER', ...) but notifications are addressed to one canonical base
// role (ECTA, ECX, NBE, BANKS, CUSTOMS, SHIPPING, EXPORTER, ADMIN).

/**
 * Normalise a users.role value to the canonical base role used as the
 * notifications audience. ECTA workflow roles -> ECTA, BANK_ADMIN / BANK /
 * BANK OFFICER / FOREX OFFICER -> BANKS, NBE_ADMIN / 'NBE OFFICER' ->
 * NBE, CUSTOMS_ADMIN -> CUSTOMS, SHIPPING_ADMIN -> SHIPPING,
 * SUPER_ADMIN -> ADMIN. Unknown values pass through upper-cased so a
 * future role is addressed, not silently dropped.
 */
export function normalizeNotificationRole(role: string | undefined | null): string | null {
  if (!role) return null;
  const r = String(role).trim().toUpperCase();
  const normalized = r.replace(/\s+/g, '_');
  if (normalized === 'SUPER_ADMIN') return 'ADMIN';
  if (normalized === 'ADMIN') return 'ADMIN';
  if (normalized === 'EXPORTER') return 'EXPORTER';
  if (normalized === 'BANKS' || normalized === 'BANK' || normalized.startsWith('BANK') || normalized === 'FOREX_OFFICER') return 'BANKS';
  if (normalized === 'ECTA' || normalized.startsWith('ECTA_') || normalized === 'QUALITY_INSPECTOR' || normalized === 'LAB_ANALYST' || normalized === 'LICENSE_OFFICER' || normalized === 'PERMIT_OFFICER') return 'ECTA';
  if (normalized === 'ECX' || normalized.startsWith('ECX_')) return 'ECX';
  if (normalized === 'NBE' || normalized.startsWith('NBE_')) return 'NBE';
  if (normalized === 'CUSTOMS' || normalized.startsWith('CUSTOMS_')) return 'CUSTOMS';
  if (normalized === 'SHIPPING' || normalized.startsWith('SHIPPING_')) return 'SHIPPING';
  return normalized;
}
