'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const repositoryRoot = path.resolve(__dirname, '..');

function resolveScript(requestedPath) {
  const candidates = path.isAbsolute(requestedPath)
    ? [requestedPath]
    : [path.resolve(process.cwd(), requestedPath), path.resolve(repositoryRoot, requestedPath)];
  const match = candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
  if (!match) throw new Error(`Script not found: ${requestedPath}`);

  const resolved = fs.realpathSync(match);
  const relative = path.relative(repositoryRoot, resolved);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Only scripts inside this repository can be launched.');
  }
  return resolved;
}

function findCommand(name) {
  const lookup = process.platform === 'win32' ? 'where.exe' : 'which';
  const result = spawnSync(lookup, [name], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0 || !result.stdout) return null;
  return result.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || null;
}

function findGitBash() {
  const candidates = [
    process.env.GIT_BASH,
    process.env.GIT_BASH_PATH,
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Git', 'bin', 'bash.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe'),
  ].filter(Boolean);
  const existing = candidates.find((candidate) => fs.existsSync(candidate));
  return existing || findCommand('bash.exe');
}

function bashMajorVersion(command, prefixArgs = []) {
  const result = spawnSync(command, [...prefixArgs, '--version'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0 || !result.stdout) return 0;
  const match = result.stdout.match(/version\s+(\d+)\./i);
  return match ? Number(match[1]) : 0;
}

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    env,
    stdio: 'inherit',
    windowsHide: false,
  });
  if (result.error) throw new Error(`Could not start ${command}: ${result.error.message}`);
  if (result.signal) throw new Error(`${command} was terminated by ${result.signal}`);
  return result.status === null ? 1 : result.status;
}

function bashEnvironment(rootPath, helperPath) {
  return {
    ...process.env,
    GO_CBC_ROOT: rootPath,
    BASH_ENV: helperPath,
  };
}

function runBash(scriptPath, args) {
  if (process.platform !== 'win32') {
    if (bashMajorVersion('bash') < 4) {
      throw new Error('Bash 4 or newer is required. On macOS, install a newer Bash and put it first in PATH.');
    }
    return run('bash', [scriptPath, ...args], bashEnvironment(
      repositoryRoot,
      path.join(repositoryRoot, 'scripts', 'lib', 'portable.sh'),
    ));
  }

  const gitBash = findGitBash();
  if (gitBash && bashMajorVersion(gitBash) >= 4) {
    const toGitBashPath = (windowsPath) => {
      const converted = spawnSync(gitBash, ['-c', 'cygpath -u "$1"', 'bash', windowsPath], {
        encoding: 'utf8',
        windowsHide: true,
      });
      return converted.status === 0 && converted.stdout ? converted.stdout.trim() : '';
    };
    const gitRoot = toGitBashPath(repositoryRoot);
    const helperPath = toGitBashPath(path.join(repositoryRoot, 'scripts', 'lib', 'portable.sh'));
    if (!gitRoot || !helperPath) throw new Error('Git Bash could not resolve the checkout paths.');
    return run(gitBash, [scriptPath, ...args], bashEnvironment(gitRoot, helperPath));
  }

  const wsl = findCommand('wsl.exe');
  if (wsl) {
    const toWslPath = (windowsPath) => {
      const converted = spawnSync(wsl, ['--exec', 'wslpath', '-a', windowsPath], {
        encoding: 'utf8',
        windowsHide: true,
      });
      return converted.status === 0 && converted.stdout ? converted.stdout.trim() : '';
    };
    const linuxRoot = toWslPath(repositoryRoot);
    const linuxScript = toWslPath(scriptPath);
    const linuxHelper = toWslPath(path.join(repositoryRoot, 'scripts', 'lib', 'portable.sh'));
    if (bashMajorVersion(wsl, ['--exec', 'bash']) < 4) {
      throw new Error('Bash 4 or newer is required in WSL. Install a current Bash version and retry.');
    }
    let argumentConversionFailed = false;
    const linuxArgs = args.map((arg) => {
      if (!/^[A-Za-z]:[\\/]/.test(arg)) return arg;
      const converted = toWslPath(arg);
      if (!converted) argumentConversionFailed = true;
      return converted;
    });
    if (linuxRoot && linuxScript && linuxHelper && !argumentConversionFailed) {
      return run(wsl, [
        '--cd', linuxRoot, '--exec', 'env',
        `GO_CBC_ROOT=${linuxRoot}`,
        `BASH_ENV=${linuxHelper}`,
        'bash', linuxScript, ...linuxArgs,
      ]);
    }
  }

  throw new Error('Bash 4 or newer is required. Install an updated Git for Windows or configure WSL2, then retry.');
}

function runPowerShell(scriptPath, args) {
  const command = process.platform === 'win32'
    ? (findCommand('pwsh.exe') || findCommand('powershell.exe'))
    : findCommand('pwsh');
  if (!command) {
    throw new Error('PowerShell is required for .ps1 scripts. Install PowerShell 7 (pwsh) and retry.');
  }
  return run(command, ['-NoLogo', '-NoProfile', '-File', scriptPath, ...args]);
}

function runBatch(scriptPath, args) {
  if (process.platform === 'win32') {
    const command = process.env.ComSpec || 'cmd.exe';
    const quote = (arg) => {
      const text = String(arg);
      if (/[\r\n"%]/.test(text)) {
        throw new Error('Batch arguments containing quotes, percent signs, or newlines are not supported.');
      }
      return `"${text}"`;
    };
    const commandLine = ['call', quote(scriptPath), ...args.map(quote)].join(' ');
    const result = spawnSync(command, ['/d', '/s', '/c', commandLine], {
      cwd: repositoryRoot,
      stdio: 'inherit',
      windowsHide: false,
      windowsVerbatimArguments: true,
    });
    if (result.error) throw new Error(`Could not start ${command}: ${result.error.message}`);
    if (result.signal) throw new Error(`${command} was terminated by ${result.signal}`);
    return result.status === null ? 1 : result.status;
  }

  const alternatives = ['.sh', '.ps1']
    .map((extension) => scriptPath.slice(0, scriptPath.lastIndexOf('.')) + extension)
    .find((candidate) => fs.existsSync(candidate));
  if (!alternatives) {
    throw new Error('This .bat/.cmd utility has no Bash or PowerShell equivalent for this operating system.');
  }
  return dispatch(alternatives, args);
}

function dispatch(scriptPath, args) {
  switch (path.extname(scriptPath).toLowerCase()) {
    case '.sh':
      return runBash(scriptPath, args);
    case '.ps1':
      return runPowerShell(scriptPath, args);
    case '.bat':
    case '.cmd':
      return runBatch(scriptPath, args);
    default:
      throw new Error(`Unsupported script type: ${path.extname(scriptPath) || '(no extension)'}`);
  }
}

function main() {
  const [requestedPath, ...args] = process.argv.slice(2);
  if (!requestedPath) {
    throw new Error('Usage: node scripts/run-script.js <repository-script> [arguments...]');
  }
  process.exitCode = dispatch(resolveScript(requestedPath), args);
}

try {
  main();
} catch (error) {
  console.error(`Script launcher: ${error.message}`);
  process.exitCode = 1;
}
