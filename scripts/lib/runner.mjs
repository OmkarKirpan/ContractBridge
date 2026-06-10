// Shared mock-process management. Both engines run in the foreground (neither
// daemonizes), so backgrounding, pid/port bookkeeping, and stale detection all
// live here — not per engine. Engines only describe their command line.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  contractName,
  portForName,
  processAlive,
  portListening,
  waitForPort,
  readState,
  writeState,
  clearState,
  stateDir,
} from './util.mjs';

// start(contractPath) -> { url, stop() } — the adapter interface from the spec.
export async function launch(engine, contractPath, opts = {}) {
  const name = contractName(contractPath);
  const port = opts.port ? Number(opts.port) : portForName(name);
  const url = `http://127.0.0.1:${port}`;

  const existing = readState(name);
  if (existing && processAlive(existing.pid) && (await portListening(existing.port))) {
    if (opts.restart) {
      stop(name);
    } else {
      return { url: existing.url, port: existing.port, pid: existing.pid, alreadyRunning: true, stop: () => stop(name) };
    }
  } else if (existing) {
    clearState(name); // stale state file from a dead mock
  }

  const { bin, args } = engine.command(path.resolve(contractPath), { ...opts, port });
  if (!fs.existsSync(bin)) {
    throw new Error(`${engine.name} is not installed — run \`node scripts/ensure-deps.mjs\` in the skill directory`);
  }
  const logFile = path.join(stateDir(), `${name}.${engine.name}.log`);
  const fd = fs.openSync(logFile, 'a');
  const child = spawn(bin, args, { detached: true, stdio: ['ignore', fd, fd] });
  child.unref();
  fs.closeSync(fd);

  if (!(await waitForPort(port))) {
    try { process.kill(child.pid); } catch { /* already gone */ }
    const tail = fs.readFileSync(logFile, 'utf8').split('\n').slice(-15).join('\n');
    throw new Error(`${engine.name} did not start on port ${port}. Log tail:\n${tail}`);
  }

  writeState(name, {
    pid: child.pid,
    port,
    url,
    engine: engine.name,
    contract: path.resolve(contractPath),
    startedAt: new Date().toISOString(),
    logFile,
  });
  return { url, port, pid: child.pid, alreadyRunning: false, stop: () => stop(name) };
}

export function stop(nameOrPath) {
  const name = contractName(nameOrPath);
  const state = readState(name);
  if (!state) return { stopped: false, reason: 'no mock recorded for ' + name };
  let stopped = false;
  if (processAlive(state.pid)) {
    try {
      process.kill(state.pid);
      stopped = true;
    } catch { /* race: died between check and kill */ }
  }
  clearState(name);
  return { stopped, state };
}

export async function mockHealth(name) {
  const state = readState(name);
  if (!state) return { running: false };
  const alive = processAlive(state.pid);
  const listening = alive && (await portListening(state.port));
  if (!alive || !listening) return { running: false, stale: true, state };
  return { running: true, state };
}
