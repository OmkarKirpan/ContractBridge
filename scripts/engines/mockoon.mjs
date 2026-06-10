// Mockoon adapter — for teams who want the GUI. `mockoon-cli start --data`
// accepts an OpenAPI spec directly (it converts internally; the conversion is
// lossy, which is why Prism is the default and higher-fidelity mock). That
// fidelity asymmetry stays inside this file — the interface is identical.
import fs from 'node:fs';
import path from 'node:path';
import { SKILL_DIR } from '../lib/util.mjs';
import { launch } from '../lib/runner.mjs';

export const name = 'mockoon';

export function binPath() {
  return path.join(SKILL_DIR, 'node_modules', '.bin', 'mockoon-cli');
}

export function isInstalled() {
  return fs.existsSync(binPath());
}

export function command(contractPath, { port, watch = false } = {}) {
  const args = ['start', '--data', contractPath, '--port', String(port)];
  if (watch) args.push('--watch'); // hot-reload the mock when the contract changes
  return { bin: binPath(), args };
}

// start(contractPath) -> { url, stop() }
export function start(contractPath, opts = {}) {
  return launch({ name, command }, contractPath, opts);
}
