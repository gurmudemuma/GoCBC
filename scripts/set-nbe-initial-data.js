#!/usr/bin/env node
// Compatibility entry point. Keep all NBE rate logic in the shell script so
// there is one source of truth and no stale rate constants in this helper.
const { spawnSync } = require('child_process');
const path = require('path');

const scriptPath = path.join(__dirname, 'set-nbe-initial-data.sh');
const result = spawnSync('bash', [scriptPath], {
  stdio: 'inherit',
  env: process.env,
});

if (result.error) {
  console.error(`Could not run ${scriptPath}: ${result.error.message}`);
  console.error('Run it from Bash after setting NBE_USD_BUYING_RATE and NBE_USD_SELLING_RATE.');
  process.exit(1);
}

process.exit(result.status ?? 1);
