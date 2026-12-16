#!/usr/bin/env node

const { execFileSync } = require("child_process");

function getWindowsListeningPids(output, targetPort) {
  const pids = new Set();
  for (const line of output.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (
      fields.length < 5 ||
      fields[0].toUpperCase() !== "TCP" ||
      fields[3].toUpperCase() !== "LISTENING"
    ) {
      continue;
    }

    const localPort = fields[1].match(/:(\d+)$/);
    const pid = Number(fields[4]);
    if (
      localPort &&
      Number(localPort[1]) === targetPort &&
      Number.isInteger(pid) &&
      pid > 0
    ) {
      pids.add(pid);
    }
  }
  return [...pids];
}

function getLinuxListeningPidsWithSs(targetPort) {
  let output;
  try {
    output = execFileSync("ss", ["-ltnp", `sport = :${targetPort}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (error) {
    throw new Error(
      `Could not inspect port ${targetPort}: install lsof or ss (iproute2) and retry. ${error.message}`,
    );
  }

  return [
    ...new Set(
      [...output.matchAll(/\bpid=(\d+)/g)]
        .map((match) => Number(match[1]))
        .filter((pid) => Number.isInteger(pid) && pid > 0),
    ),
  ];
}

function getListeningPids(targetPort) {
  if (process.platform === "win32") {
    const output = execFileSync("netstat", ["-ano", "-p", "tcp"], {
      encoding: "utf8",
      windowsHide: true,
    });
    return getWindowsListeningPids(output, targetPort);
  }

  try {
    const output = execFileSync(
      "lsof",
      ["-nP", "-t", `-iTCP:${targetPort}`, "-sTCP:LISTEN"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!lines.every((line) => /^\d+$/.test(line))) {
      return getLinuxListeningPidsWithSs(targetPort);
    }
    return [
      ...new Set(
        lines
          .map(Number)
          .filter((pid) => Number.isInteger(pid) && pid > 0),
      ),
    ];
  } catch (error) {
    if (error.status === 1) return [];
    if (error.code === "ENOENT") return getLinuxListeningPidsWithSs(targetPort);
    throw new Error(
      `Could not find the process listening on port ${targetPort}: ${error.message}`,
    );
  }
}

function main() {
  const port = Number(process.argv[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Provide a valid TCP port number.");
  }

  for (const pid of getListeningPids(port)) {
    try {
      process.kill(pid, "SIGKILL");
      console.log(`Stopped process ${pid} listening on port ${port}.`);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(
      `Could not clear port ${process.argv[2] || "unknown"}: ${error.message}`,
    );
    process.exitCode = 1;
  }
}

module.exports = {
  getWindowsListeningPids,
  getLinuxListeningPidsWithSs,
  getListeningPids,
};
