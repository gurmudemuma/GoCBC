#!/usr/bin/env node

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { Pool } = require('pg');
const dotenv = require('dotenv');

const apiDir = path.resolve(__dirname, '..');
const projectRoot = path.resolve(apiDir, '..');
dotenv.config({ path: path.join(apiDir, '.env') });

const ipfsEnvPath = path.join(apiDir, '.env.ipfs');
const composeFile = path.join(projectRoot, 'docker-compose-fabric.yml');
const projectEnvPath = path.join(projectRoot, '.env');
const databaseUrl = process.env.DATABASE_URL || 'postgresql://cecbs:cecbs123@localhost:5432/cecbs';
const insideCompose = process.env.IPFS_HOST === 'ipfs' || fs.existsSync('/.dockerenv');

function ensureIpfsEnvironment() {
  const contents = fs.existsSync(ipfsEnvPath) ? fs.readFileSync(ipfsEnvPath, 'utf8') : '';
  const required = {
    USE_IPFS: 'true',
    IPFS_HOST: 'localhost',
    IPFS_PORT: '5001',
    IPFS_GATEWAY: 'http://localhost:8080/ipfs/',
    DOCUMENT_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
  };
  const missing = Object.entries(required)
    .filter(([key]) => !new RegExp(`^${key}=`, 'm').test(contents))
    .map(([key, value]) => `${key}=${value}`);
  if (missing.length) {
    fs.appendFileSync(ipfsEnvPath, `${contents && !contents.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`, {
      mode: 0o600,
      flag: fs.existsSync(ipfsEnvPath) ? 'a' : 'wx',
    });
  }
  try {
    fs.chmodSync(ipfsEnvPath, 0o600);
  } catch {
    // Windows ACLs replace POSIX mode bits; the file remains ignored locally.
  }
}

async function databaseResponds() {
  const pool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 1500, max: 1 });
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  } finally {
    await pool.end().catch(() => {});
  }
}

async function ipfsResponds() {
  try {
    const response = await fetch('http://127.0.0.1:5001/api/v0/id', {
      method: 'POST',
      signal: AbortSignal.timeout(2500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function startComposeDependencies() {
  const dockerInfo = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (dockerInfo.error || dockerInfo.status !== 0) {
    const detail = (dockerInfo.stderr || dockerInfo.error?.message || '').trim();
    throw new Error(
      `Docker Desktop's Linux engine is unavailable. Start Docker Desktop, wait for the engine, and retry.${detail ? `\n${detail}` : ''}`,
    );
  }

  const composeEnv = { ...process.env };
  const redisPassword = resolveRedisPassword();
  if (redisPassword) {
    composeEnv.REDIS_PASSWORD = redisPassword;
  }
  const result = spawnSync('docker', ['compose', '-f', composeFile, 'up', '-d', 'postgres', 'ipfs'], {
    cwd: projectRoot,
    env: composeEnv,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : `exit code ${result.status}`;
    throw new Error(`Could not start local PostgreSQL/IPFS with Docker Compose (${reason}).`);
  }
}

function stopComposeApiContainer() {
  const running = spawnSync('docker', [
    'ps',
    '--filter', 'name=^cecbs-api$',
    '--filter', 'status=running',
    '--format', '{{.Names}}',
  ], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (running.error || running.status !== 0) {
    const detail = (running.stderr || running.error?.message || '').trim();
    throw new Error(`Could not check the Docker API container.${detail ? `\n${detail}` : ''}`);
  }
  if (!running.stdout.split(/\r?\n/).some(name => name.trim() === 'cecbs-api')) return;

  console.log('Stopping Docker API container to make port 3001 available for the host API...');
  const stopped = spawnSync('docker', ['stop', 'cecbs-api'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (stopped.error || stopped.status !== 0) {
    const detail = (stopped.stderr || stopped.error?.message || '').trim();
    throw new Error(`Could not stop the Docker API container.${detail ? `\n${detail}` : ''}`);
  }
}

function resolveRedisPassword() {
  const fromProcess = (process.env.REDIS_PASSWORD || '').trim();
  if (fromProcess) return fromProcess;

  if (fs.existsSync(projectEnvPath)) {
    const projectEnv = fs.readFileSync(projectEnvPath, 'utf8');
    const match = projectEnv.match(/^REDIS_PASSWORD=(.*)$/m);
    if (match && match[1].trim()) {
      return match[1].trim();
    }
  }

  const generated = crypto.randomBytes(32).toString('base64');
  fs.appendFileSync(
    projectEnvPath,
    `${fs.existsSync(projectEnvPath) && !fs.readFileSync(projectEnvPath, 'utf8').endsWith('\n') ? '\n' : ''}REDIS_PASSWORD=${generated}\n`,
    { mode: 0o600, flag: fs.existsSync(projectEnvPath) ? 'a' : 'wx' },
  );
  return generated;
}

async function waitForDependencies() {
  for (let attempt = 1; attempt <= 60; attempt += 1) {
    const [databaseReady, ipfsReady] = await Promise.all([databaseResponds(), ipfsResponds()]);
    if (databaseReady && ipfsReady) return;
    if (attempt === 60) {
      const missing = [!databaseReady && 'PostgreSQL', !ipfsReady && 'IPFS'].filter(Boolean).join(' and ');
      throw new Error(`${missing} did not become ready after 120 seconds. Check Docker Compose logs.`);
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
}

async function main() {
  ensureIpfsEnvironment();

  // Compose controls the API container's dependencies itself. On the host,
  // `npm run dev` also prepares its local DB/IPFS prerequisites so the API
  // does not start migrations against a stopped database.
  if (insideCompose) return;

  let databaseReady = await databaseResponds();
  let ipfsReady = await ipfsResponds();
  if (databaseReady && ipfsReady) {
    console.log('PostgreSQL and IPFS are already ready; starting the API.');
  } else {
    console.log('Preparing PostgreSQL and IPFS for the local API...');
    try {
      startComposeDependencies();
    } catch (error) {
      [databaseReady, ipfsReady] = await Promise.all([databaseResponds(), ipfsResponds()]);
      if (databaseReady && ipfsReady) {
        console.log('Compose reported an error but PostgreSQL and IPFS are responding; starting the API.');
      } else {
        throw error;
      }
    }
    await waitForDependencies();
    console.log('PostgreSQL and IPFS are ready; starting the API.');
  }

  stopComposeApiContainer();
}

main().catch(error => {
  console.error(`Local API prerequisites failed: ${error.message}`);
  process.exitCode = 1;
});
