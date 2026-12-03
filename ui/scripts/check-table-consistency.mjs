#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const COMPONENTS_DIR = path.join(ROOT, 'src', 'components');

const ACTION_HEADER_PATTERN = /<TableCell[^>]*>\s*(?:<strong>\s*)?Actions?(?:\s*<\/strong>)?\s*<\/TableCell>/gi;
const ACTION_CONTROL_PATTERN = /<(?:PrimaryButton|SecondaryButton|DangerButton|GhostButton|Button|IconButton)\b/i;

function walkTsxFiles(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && full.endsWith('.tsx')) out.push(full);
    }
  }
  return out.sort();
}

function lineAt(source, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

function checkFile(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const problems = [];

  // Rule 1: file has an Actions header but no obvious action control.
  const actionHeaders = [...source.matchAll(ACTION_HEADER_PATTERN)];
  if (actionHeaders.length > 0 && !ACTION_CONTROL_PATTERN.test(source)) {
    problems.push({
      line: lineAt(source, actionHeaders[0].index ?? 0),
      message: 'Actions column exists but no action button/icon button control was found in the file.',
    });
  }

  // Rule 2: avoid legacy dense overrides that drift from shared table contract.
  for (const m of source.matchAll(/<TableCell[^>]*sx=\{\{[^}]*\b(?:py|pb|pt)\s*:\s*2\b/gi)) {
    problems.push({
      line: lineAt(source, m.index ?? 0),
      message: 'TableCell uses legacy vertical padding override (`2`), which may drift from shared table density.',
    });
  }

  return problems;
}

function run() {
  if (!fs.existsSync(COMPONENTS_DIR)) {
    console.error(`Components directory not found: ${COMPONENTS_DIR}`);
    process.exit(1);
  }

  const files = walkTsxFiles(COMPONENTS_DIR);
  const failures = [];

  for (const filePath of files) {
    const problems = checkFile(filePath);
    if (problems.length > 0) failures.push({ filePath, problems });
  }

  if (failures.length === 0) {
    console.log('Table consistency check passed.');
    return;
  }

  console.error('Table consistency check failed:');
  for (const failure of failures) {
    const rel = path.relative(ROOT, failure.filePath);
    for (const p of failure.problems) {
      console.error(`- ${rel}:${p.line} ${p.message}`);
    }
  }
  process.exit(1);
}

run();
