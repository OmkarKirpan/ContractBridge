import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applySwap, findCandidates, pickCandidate } from '../../scripts/swap.mjs';

function tmpRepo(envContent) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-swap-'));
  fs.writeFileSync(path.join(dir, '.env'), envContent);
  return dir;
}

test('findCandidates spots API base-URL keys and ignores the rest', () => {
  const repo = tmpRepo('VITE_API_URL=http://127.0.0.1:4447\nDB_PASSWORD=nope\nNEXT_PUBLIC_API_BASE=http://x\n');
  const candidates = findCandidates(repo);
  assert.deepEqual(candidates.map((c) => c.key).sort(), ['NEXT_PUBLIC_API_BASE', 'VITE_API_URL']);
});

test('applySwap flips the value and records the previous one for one-step reversal', () => {
  const repo = tmpRepo('# app\nVITE_API_URL=http://127.0.0.1:4447\nOTHER=1\n');
  let [candidate] = findCandidates(repo);
  applySwap(candidate, 'https://api.real.example');

  const content = fs.readFileSync(path.join(repo, '.env'), 'utf8');
  assert.match(content, /^VITE_API_URL=https:\/\/api\.real\.example$/m);
  assert.match(content, /^# contract-bridge:previous VITE_API_URL=http:\/\/127\.0\.0\.1:4447$/m);
  assert.match(content, /^OTHER=1$/m, 'unrelated keys untouched');

  // reverse swap uses the recorded previous value, and re-records the current one
  [candidate] = findCandidates(repo);
  assert.equal(candidate.previous, 'http://127.0.0.1:4447');
  applySwap(candidate, candidate.previous);
  const reverted = fs.readFileSync(path.join(repo, '.env'), 'utf8');
  assert.match(reverted, /^VITE_API_URL=http:\/\/127\.0\.0\.1:4447$/m);
  assert.match(reverted, /^# contract-bridge:previous VITE_API_URL=https:\/\/api\.real\.example$/m);
  assert.equal(
    reverted.match(/contract-bridge:previous/g).length,
    1,
    'previous-comment is replaced, not stacked',
  );
});

test('pickCandidate refuses to edit blind on zero or multiple candidates', () => {
  assert.throws(() => pickCandidate([], undefined), /no base-URL candidates/);
  const two = [
    { key: 'A_API_URL', value: 'x', file: '.env', line: 0 },
    { key: 'B_API_URL', value: 'y', file: '.env', line: 1 },
  ];
  assert.throws(() => pickCandidate(two, undefined), /2 candidates/);
  assert.equal(pickCandidate(two, 'B_API_URL').key, 'B_API_URL');
  assert.throws(() => pickCandidate(two, 'NOPE'), /not found/);
});
