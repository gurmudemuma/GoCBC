#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const COMPONENTS_DIR = path.join(ROOT, 'src', 'components');

const RULES = [
  {
    id: 'legacy-dialog-border-top',
    description: 'Avoid custom 4px top-border dialog chrome; use shared dialog/theme styling.',
    pattern: /PaperProps\s*=\s*\{\s*sx\s*:\s*\{[\s\S]{0,260}?\bborderTop\s*:\s*`?4px/gi,
  },
  {
    id: 'legacy-dialog-title-padding',
    description: 'Avoid ad-hoc DialogTitle pb: 1 spacing; use shared compact title rhythm.',
    pattern: /DialogTitle\s+sx=\{\{[\s\S]{0,220}?\bpb\s*:\s*1\b/gi,
  },
  {
    id: 'legacy-dialog-actions-padding',
    description: 'Avoid old DialogActions p:2/pb:2 style; use standardized action footer layout.',
    pattern: /DialogActions\s+sx=\{\{[\s\S]{0,260}?\b(?:p|pb)\s*:\s*2\b/gi,
  },
  {
    id: 'legacy-dialog-top-stripe',
    description: 'Avoid top-stripe Box chrome in dialogs; use shared title/footer styling only.',
    pattern: /<Box\s+sx=\{\{[\s\S]{0,120}?\bheight\s*:\s*3\s*,[\s\S]{0,120}?\bbgcolor\s*:/gi,
  },
];

function listTsxFiles(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && fullPath.endsWith('.tsx')) {
        out.push(fullPath);
      }
    }
  }
  return out.sort();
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
  const failures = [];

  for (const rule of RULES) {
    for (const match of source.matchAll(rule.pattern)) {
      const index = match.index ?? 0;
      failures.push({
        ruleId: rule.id,
        description: rule.description,
        line: lineFromIndex(source, index),
      });
    }
  }

  return failures;
}

function run() {
  if (!fs.existsSync(COMPONENTS_DIR)) {
    console.error(`Components directory not found: ${COMPONENTS_DIR}`);
    process.exit(1);
  }

  const files = listTsxFiles(COMPONENTS_DIR);
  const allFailures = [];

  for (const filePath of files) {
    const failures = checkFile(filePath);
    if (failures.length > 0) {
      allFailures.push({ filePath, failures });
    }
  }

  if (allFailures.length === 0) {
    console.log('Dialog style consistency check passed.');
    return;
  }

  console.error('Dialog style consistency check failed:');
  for (const fileFailure of allFailures) {
    const rel = path.relative(ROOT, fileFailure.filePath);
    for (const failure of fileFailure.failures) {
      console.error(`- ${rel}:${failure.line} [${failure.ruleId}] ${failure.description}`);
    }
  }
  process.exit(1);
}

run();
