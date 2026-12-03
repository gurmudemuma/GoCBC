#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const PORTALS_DIR = path.join(ROOT, 'src', 'components', 'portals');

const TARGET_COMPONENTS = new Set([
  'PortalDialog',
  'AuditTrailViewer',
  'DocumentValidationDialog',
  'DocumentUploadDialog',
]);

const EXPR_ALLOWLIST = new Set([
  // These are generic notification channels and not flow-blocking dialogs.
  'notification.open',
  'snackbar.open',
]);

function normalizeExpr(expr) {
  return expr.replace(/\s+/g, ' ').trim();
}

function findDialogOpenBindings(source) {
  const entries = [];
  const tagPattern = /<([A-Za-z_][A-Za-z0-9_]*)\b([\s\S]*?)\/?>/g;
  let match;

  while ((match = tagPattern.exec(source)) !== null) {
    const component = match[1];
    if (!TARGET_COMPONENTS.has(component)) continue;

    const attrs = match[2] || '';
    const openMatch = attrs.match(/\bopen=\{([^}]*)\}/);
    if (!openMatch) continue;

    const normalized = normalizeExpr(openMatch[1]);
    if (!normalized || EXPR_ALLOWLIST.has(normalized)) continue;

    entries.push({
      component,
      expression: normalized,
      index: match.index,
    });
  }

  return entries;
}

function lineFromIndex(source, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

function checkFile(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const warnings = [];

  if (source.includes('Legacy duplicate contract dialog')) {
    warnings.push('contains legacy duplicate contract dialog marker');
  }

  const bindings = findDialogOpenBindings(source);
  const byExpr = new Map();
  for (const entry of bindings) {
    if (!byExpr.has(entry.expression)) byExpr.set(entry.expression, []);
    byExpr.get(entry.expression).push(entry);
  }

  for (const [expr, entries] of byExpr.entries()) {
    if (entries.length <= 1) continue;
    const lines = entries.map((entry) => lineFromIndex(source, entry.index)).join(', ');
    warnings.push(`reused open expression "${expr}" in ${entries.length} dialog components (lines: ${lines})`);
  }

  const auditTrailCount = bindings.filter((entry) => entry.component === 'AuditTrailViewer').length;
  if (auditTrailCount > 1) {
    warnings.push(`contains ${auditTrailCount} AuditTrailViewer dialogs`);
  }

  return warnings;
}

function run() {
  if (!fs.existsSync(PORTALS_DIR)) {
    console.error(`Portals directory not found: ${PORTALS_DIR}`);
    process.exit(1);
  }

  const files = fs
    .readdirSync(PORTALS_DIR)
    .filter((file) => file.endsWith('Portal.tsx'))
    .map((file) => path.join(PORTALS_DIR, file))
    .sort();

  const failures = [];

  for (const filePath of files) {
    const warnings = checkFile(filePath);
    if (warnings.length > 0) {
      failures.push({ filePath, warnings });
    }
  }

  if (failures.length === 0) {
    console.log('Portal dialog consistency check passed.');
    return;
  }

  console.error('Portal dialog consistency check failed:');
  for (const failure of failures) {
    const rel = path.relative(ROOT, failure.filePath);
    for (const warning of failure.warnings) {
      console.error(`- ${rel}: ${warning}`);
    }
  }
  process.exit(1);
}

run();
