import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { SKILL_DIR, waitForPort, writeYaml } from '../../scripts/lib/util.mjs';
import { buildContract } from '../../scripts/scaffold.mjs';
import {
  acceptDrift,
  createProxyClient,
  driftPaths,
  runValidation,
  writeDriftReports,
} from '../../scripts/validate.mjs';

const DRIFT_PORT = 5151;
const CLEAN_PORT = 5152;
const serverPath = path.join(SKILL_DIR, 'tests/fixtures/drift-server.mjs');
const shapes = JSON.parse(
  fs.readFileSync(path.join(SKILL_DIR, 'tests/fixtures/shapes/products.shapes.json'), 'utf8'),
);

let tmp;
let contractPath;
const children = [];

function startServer(port, env = {}) {
  const child = spawn(process.execPath, [serverPath, String(port)], {
    env: { ...process.env, ...env },
    stdio: 'ignore',
  });
  children.push(child);
  return waitForPort(port);
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-validate-'));
  contractPath = path.join(tmp, 'products.openapi.yaml');
  writeYaml(contractPath, buildContract(shapes));
  assert.ok(await startServer(DRIFT_PORT), 'drift server up');
  assert.ok(await startServer(CLEAN_PORT, { CLEAN: '1' }), 'clean server up');
});

after(() => {
  for (const c of children) c.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('drift report catches all four seeded violations', async () => {
  const report = await runValidation(contractPath, `http://127.0.0.1:${DRIFT_PORT}`);
  const codes = report.violations.map((v) => v.code).sort();
  assert.deepEqual(codes, ['additionalProperties', 'required', 'status', 'type']);
  assert.equal(report.summary.errors, 4);
  assert.equal(report.summary.validated, 2, 'both operations exercised');
  assert.deepEqual(report.notValidated, [], 'id was harvested from the list endpoint');

  const files = writeDriftReports(report);
  assert.ok(fs.existsSync(files.md), 'writes <name>.drift.md');
  assert.ok(fs.existsSync(files.json), 'writes <name>.drift.json');
  const json = JSON.parse(fs.readFileSync(files.json, 'utf8'));
  assert.equal(json.violations.length, 4, 'machine-readable report matches');
});

test('a wrong-shaped request through the proxy is caught (validateRequest)', async () => {
  const { client } = await createProxyClient(contractPath, `http://127.0.0.1:${DRIFT_PORT}`);
  // contract says {id} is an integer; the frontend sends a string
  const res = await client.get('/products/not-a-number');
  assert.ok(res.violations.input.length > 0, 'request-side violation reported');
  assert.match(res.violations.input.map((v) => v.message).join('\n'), /integer/i);
});

test('validate --ci exits non-zero on drift and zero on a clean endpoint', () => {
  const run = (port) =>
    spawnSync(
      process.execPath,
      ['scripts/validate.mjs', 'run', contractPath, '--upstream', `http://127.0.0.1:${port}`, '--ci'],
      { cwd: SKILL_DIR, encoding: 'utf8' },
    );

  const drifting = run(DRIFT_PORT);
  assert.equal(drifting.status, 1, `drift must fail CI\n${drifting.stdout}${drifting.stderr}`);
  assert.match(drifting.stdout, /--ci: FAIL \(4 error/);

  const clean = run(CLEAN_PORT);
  assert.equal(clean.status, 0, `clean endpoint must pass CI\n${clean.stdout}${clean.stderr}`);
  assert.match(clean.stdout, /--ci: PASS/);
});

test('accepting drift updates the contract so a re-run comes back clean', async () => {
  // fresh report on disk for accept to read
  const report = await runValidation(contractPath, `http://127.0.0.1:${DRIFT_PORT}`);
  writeDriftReports(report);

  const notes = acceptDrift(contractPath, { all: true });
  assert.equal(notes.length, 4, 'all four violations accepted');

  const rerun = await runValidation(contractPath, `http://127.0.0.1:${DRIFT_PORT}`);
  assert.deepEqual(rerun.violations, [], 're-validate after acceptance is clean');

  // audit trail appended to the markdown report
  const md = fs.readFileSync(driftPaths(contractPath).md, 'utf8');
  assert.match(md, /## Accepted into contract/);
  assert.match(md, /'sku' is no longer required/);
});
