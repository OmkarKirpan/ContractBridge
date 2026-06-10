#!/usr/bin/env node
// ensure-deps — install the skill's own Node dependencies on first run.
// Idempotent: a no-op when node_modules is already populated.
//
// Uses only node core so it runs BEFORE npm install has ever happened
// (every other script depends on the packages this one installs).
// Dependencies always land here, in the skill's own directory — never in a
// consuming repo.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function ensureDeps({ quiet = false } = {}) {
  const marker = path.join(SKILL_DIR, 'node_modules', '.bin', 'prism');
  if (fs.existsSync(marker)) {
    if (!quiet) console.log(`dependencies already installed (${path.join(SKILL_DIR, 'node_modules')})`);
    return true;
  }
  console.error(`first run: installing contract-bridge dependencies in ${SKILL_DIR} ...`);
  const res = spawnSync('npm', ['install', '--no-audit', '--no-fund'], {
    cwd: SKILL_DIR,
    stdio: 'inherit',
  });
  if (res.status !== 0) {
    console.error(`npm install failed (exit ${res.status}) — run \`npm install\` manually in ${SKILL_DIR}`);
    return false;
  }
  return true;
}

// realpath both sides: import.meta.url is symlink-resolved, argv[1] is not
const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (isMain) {
  process.exit(ensureDeps() ? 0 : 1);
}
