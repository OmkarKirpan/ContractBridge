// Shared helpers for contract-bridge scripts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import YAML from 'yaml';

export const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SKILL_VERSION = JSON.parse(
  fs.readFileSync(path.join(SKILL_DIR, 'package.json'), 'utf8'),
).version;

// ---------- YAML ----------
export function readYaml(file) {
  return YAML.parse(fs.readFileSync(file, 'utf8'));
}

export function writeYaml(file, doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, YAML.stringify(doc, { lineWidth: 100 }));
}

// ---------- ports / mock state ----------
// Deterministic port per contract name: stable across invocations, no manifest needed.
export function portForName(name) {
  let h = 0x811c9dc5; // FNV-1a
  for (const c of name) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 4010 + (h % 500);
}

export function stateDir() {
  const dir = path.join(os.tmpdir(), 'contract-bridge');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function stateFile(name) {
  return path.join(stateDir(), `${name}.json`);
}

export function readState(name) {
  try {
    return JSON.parse(fs.readFileSync(stateFile(name), 'utf8'));
  } catch {
    return null;
  }
}

export function writeState(name, state) {
  fs.writeFileSync(stateFile(name), JSON.stringify(state, null, 2));
}

export function clearState(name) {
  fs.rmSync(stateFile(name), { force: true });
}

export function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function portListening(port, host = '127.0.0.1', timeoutMs = 1000) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host });
    const done = (up) => {
      sock.destroy();
      resolve(up);
    };
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.setTimeout(timeoutMs, () => done(false));
  });
}

export async function waitForPort(port, { timeoutMs = 15000, intervalMs = 200 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portListening(port)) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

// ---------- contract naming ----------
export function contractName(contractPath) {
  return path.basename(contractPath).replace(/\.openapi\.ya?ml$/, '');
}

export function mockUrl(name) {
  return `http://127.0.0.1:${portForName(name)}`;
}

// ---------- tiny argv parser ----------
// parseArgs(argv, { flags: ['ci'], options: ['out'], repeatable: ['header'] })
export function parseArgs(argv, spec = {}) {
  const flags = new Set(spec.flags ?? []);
  const options = new Set(spec.options ?? []);
  const repeatable = new Set(spec.repeatable ?? []);
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (flags.has(key)) out[key] = true;
      else if (repeatable.has(key)) (out[key] ??= []).push(argv[++i]);
      else if (options.has(key)) out[key] = argv[++i];
      else throw new Error(`unknown option --${key}`);
    } else {
      out._.push(a);
    }
  }
  return out;
}

// ---------- CLI entry detection ----------
// Robust against symlinked invocation paths (/tmp, ~/.claude/skills links):
// import.meta.url is symlink-resolved by Node, process.argv[1] is not.
export function isMain(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return metaUrl === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

// ---------- reachability ----------
export async function isReachable(url, timeoutMs = 3000) {
  try {
    await fetch(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    return true; // any HTTP response (even 4xx/5xx) means something is listening
  } catch {
    return false;
  }
}
