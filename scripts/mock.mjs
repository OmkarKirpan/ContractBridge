#!/usr/bin/env node
// mock — mock-engine adapter dispatch.
//
//   node scripts/mock.mjs start <contract.yaml> [--engine prism|mockoon] [--port N] [--dynamic] [--watch] [--restart]
//   node scripts/mock.mjs stop <contract-or-name>
//   node scripts/mock.mjs health <contract-or-name>
import { isMain, parseArgs, contractName } from './lib/util.mjs';
import { stop, mockHealth } from './lib/runner.mjs';
import * as prism from './engines/prism.mjs';
import * as mockoon from './engines/mockoon.mjs';

const ENGINES = { prism, mockoon };

export function pickEngine(requested) {
  if (requested) {
    const engine = ENGINES[requested];
    if (!engine) throw new Error(`unknown engine "${requested}" (have: ${Object.keys(ENGINES).join(', ')})`);
    if (!engine.isInstalled()) throw new Error(`${requested} is not installed — run \`node scripts/ensure-deps.mjs\` in the skill directory`);
    return engine;
  }
  const installed = Object.values(ENGINES).filter((e) => e.isInstalled());
  if (installed.length === 1) return installed[0];
  if (installed.length === 0) {
    throw new Error('no mock engine installed. Install with: node scripts/ensure-deps.mjs (in the skill directory). The contract is still valid without a running mock.');
  }
  // Both installed → never guess; SKILL.md has Claude ask the user.
  throw new Error('both prism and mockoon are installed — pass --engine prism (default, higher fidelity) or --engine mockoon');
}

async function main() {
  const [cmd, target, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest, { flags: ['dynamic', 'watch', 'restart'], options: ['engine', 'port'] });

  if (cmd === 'start') {
    const engine = pickEngine(args.engine);
    const res = await engine.start(target, args);
    console.log(
      res.alreadyRunning
        ? `mock already running for ${contractName(target)} at ${res.url} (pid ${res.pid})`
        : `${engine.name} mock for ${contractName(target)} at ${res.url} (pid ${res.pid})`,
    );
  } else if (cmd === 'stop') {
    const res = stop(target);
    console.log(res.stopped ? `stopped mock for ${contractName(target)} (pid ${res.state.pid})` : res.reason ?? 'mock was not running; cleared stale state');
  } else if (cmd === 'health') {
    const h = await mockHealth(contractName(target));
    console.log(JSON.stringify(h, null, 2));
    process.exit(h.running ? 0 : 1);
  } else {
    console.error('usage: mock.mjs start|stop|health <contract> [--engine prism|mockoon] [--port N] [--dynamic] [--watch] [--restart]');
    process.exit(2);
  }
}

if (isMain(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
