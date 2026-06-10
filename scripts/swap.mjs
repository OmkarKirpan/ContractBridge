#!/usr/bin/env node
// swap — locate the frontend's API base URL and flip it mock <-> real,
// reversibly and never silently.
//
//   node scripts/swap.mjs <repo-dir> --list
//   node scripts/swap.mjs <repo-dir> --to <url> [--key NAME] [--yes] [--skip-check]
//   node scripts/swap.mjs <repo-dir> --revert [--key NAME] [--yes] [--skip-check]
//
// The previous value is preserved as a `# contract-bridge:previous` comment in
// the same .env file, so swap-back is one command (--revert).
import fs from 'node:fs';
import path from 'node:path';
import { isMain, isReachable, parseArgs } from './lib/util.mjs';

const ENV_FILES = ['.env', '.env.local', '.env.development', '.env.development.local'];
const KEY_PATTERN = /(_API_URL$|^NEXT_PUBLIC_API_|^VITE_API_|_API_BASE(_URL)?$)/;
const PREV_COMMENT = (key, value) => `# contract-bridge:previous ${key}=${value}`;
const PREV_RE = /^# contract-bridge:previous (\w+)=(.*)$/;

export function findCandidates(repoDir) {
  const candidates = [];
  for (const envName of ENV_FILES) {
    const file = path.join(repoDir, envName);
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      const m = line.match(/^(\w+)=(.*)$/);
      if (m && KEY_PATTERN.test(m[1])) {
        const prev = lines.map((l) => l.match(PREV_RE)).find((p) => p && p[1] === m[1]);
        candidates.push({ file, key: m[1], value: m[2], line: i, previous: prev ? prev[2] : null });
      }
    });
  }
  return candidates;
}

export function applySwap(candidate, newValue) {
  const lines = fs.readFileSync(candidate.file, 'utf8').split('\n');
  lines[candidate.line] = `${candidate.key}=${newValue}`;
  // replace any existing previous-comment for this key, else insert after the line
  const prevIdx = lines.findIndex((l) => {
    const m = l.match(PREV_RE);
    return m && m[1] === candidate.key;
  });
  const comment = PREV_COMMENT(candidate.key, candidate.value);
  if (prevIdx !== -1) lines[prevIdx] = comment;
  else lines.splice(candidate.line + 1, 0, comment);
  fs.writeFileSync(candidate.file, lines.join('\n'));
  return { file: candidate.file, key: candidate.key, from: candidate.value, to: newValue };
}

export function pickCandidate(candidates, key) {
  if (key) {
    const hit = candidates.find((c) => c.key === key);
    if (!hit) throw new Error(`key ${key} not found among candidates: ${candidates.map((c) => c.key).join(', ') || '(none)'}`);
    return hit;
  }
  if (candidates.length === 1) return candidates[0];
  // Multiple or zero candidates: show what was found, never edit blind.
  const found = candidates.length
    ? `found ${candidates.length} candidates:\n${candidates.map((c) => `  ${c.key}=${c.value} (${c.file})`).join('\n')}\npass --key <NAME> to choose`
    : 'found no base-URL candidates in .env files (looked for *_API_URL, NEXT_PUBLIC_API_*, VITE_API_*, *_API_BASE)';
  throw new Error(found);
}

async function main() {
  const [repoDir, ...rest] = process.argv.slice(2);
  if (!repoDir) {
    console.error('usage: swap.mjs <repo-dir> [--list | --to <url> | --revert] [--key NAME] [--yes] [--skip-check]');
    process.exit(2);
  }
  const args = parseArgs(rest, { flags: ['list', 'revert', 'yes', 'skip-check'], options: ['to', 'key'] });
  const candidates = findCandidates(repoDir);

  if (args.list || (!args.to && !args.revert)) {
    if (!candidates.length) console.log('no base-URL candidates found');
    for (const c of candidates) {
      console.log(`${c.key}=${c.value}  (${c.file})${c.previous !== null ? `  [previous: ${c.previous}]` : ''}`);
    }
    return;
  }

  const candidate = pickCandidate(candidates, args.key);
  let target;
  if (args.revert) {
    if (candidate.previous === null) throw new Error(`no recorded previous value for ${candidate.key} — nothing to revert to`);
    target = candidate.previous;
  } else {
    target = args.to;
  }

  if (target === candidate.value) {
    console.log(`${candidate.key} already points at ${target} — nothing to do`);
    return;
  }

  // Never swap onto an unreachable URL — the last validation may be days old.
  if (!args['skip-check']) {
    const up = await isReachable(target);
    if (!up) {
      console.error(`refusing to swap: ${target} is not reachable right now (use --skip-check to override)`);
      process.exit(1);
    }
  }

  if (!args.yes) {
    console.log(`would flip ${candidate.key}: ${candidate.value} -> ${target} in ${candidate.file}`);
    console.log('(dry run — pass --yes to apply)');
    process.exit(3);
  }

  const res = applySwap(candidate, target);
  console.log(`swapped ${res.key}: ${res.from} -> ${res.to} (${res.file})`);
  console.log(`previous value kept in-file; revert with: swap.mjs ${repoDir} --revert --key ${res.key} --yes`);
}

if (isMain(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
