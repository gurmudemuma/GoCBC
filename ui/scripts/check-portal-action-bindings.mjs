#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const PORTALS_DIR = path.join(ROOT, 'src', 'components', 'portals');

const STATE_NAME_PATTERN = /(Open|DialogOpen|ModalOpen|ModalVisible|Visible)$/;

function toStateName(setterName) {
  if (!setterName.startsWith('set') || setterName.length <= 3) return null;
  const raw = setterName.slice(3);
  return raw.charAt(0).toLowerCase() + raw.slice(1);
}

function stateHasRenderBinding(source, stateName) {
  const state = stateName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    // Standard modal/dialog prop bindings.
    new RegExp(`\\b(open|visible)\\s*=\\{[^}]*\\b${state}\\b[^}]*\\}`),
    // Conditional subtree render patterns.
    // Accept both "{state && <X/>}" and "{state && other && <X/>}" shapes.
    new RegExp(`\\{\\s*[^}]*\\b${state}\\b[^}]*&&\\s*\\(?\\s*<`),
    new RegExp(`\\{\\s*[^}]*\\b${state}\\b[^}]*\\?\\s*\\(?\\s*<`),
  ];
  return patterns.some((pattern) => pattern.test(source));
}

function findTrueSetters(source) {
  // Covers: setX(true), setX(BooleanExpr), setX(prev => ...)
  // We only care about explicit true here to catch "open action" paths.
  const matches = [];
  const pattern = /\b(set[A-Za-z0-9_]+)\s*\(\s*true\s*\)/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    matches.push({ setter: match[1], index: match.index });
  }
  return matches;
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
  const trueSetters = findTrueSetters(source);

  for (const entry of trueSetters) {
    const stateName = toStateName(entry.setter);
    if (!stateName || !STATE_NAME_PATTERN.test(stateName)) continue;
    if (stateHasRenderBinding(source, stateName)) continue;

    warnings.push(
      `"${entry.setter}(true)" at line ${lineFromIndex(source, entry.index)} has no dialog/modal render binding for "${stateName}"`
    );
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
    .filter((file) => file.endsWith('.tsx'))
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
    console.log('Portal action-to-dialog binding check passed.');
    return;
  }

  console.error('Portal action-to-dialog binding check failed:');
  for (const failure of failures) {
    const rel = path.relative(ROOT, failure.filePath);
    for (const warning of failure.warnings) {
      console.error(`- ${rel}: ${warning}`);
    }
  }
  process.exit(1);
}

run();
