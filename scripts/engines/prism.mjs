// Prism adapter — the default engine. OpenAPI-native, no conversion step.
import fs from 'node:fs';
import path from 'node:path';
import { SKILL_DIR } from '../lib/util.mjs';
import { launch } from '../lib/runner.mjs';

export const name = 'prism';

export function binPath() {
  return path.join(SKILL_DIR, 'node_modules', '.bin', 'prism');
}

export function isInstalled() {
  return fs.existsSync(binPath());
}

export function command(contractPath, { port, dynamic = false } = {}) {
  const args = ['mock'];
  if (dynamic) args.push('-d'); // JSON Schema Faker + x-faker annotations
  args.push('-p', String(port), contractPath);
  return { bin: binPath(), args };
}

// start(contractPath) -> { url, stop() }
export function start(contractPath, opts = {}) {
  return launch({ name, command }, contractPath, opts);
}
