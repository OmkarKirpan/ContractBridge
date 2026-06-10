import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildContract } from '../../scripts/scaffold.mjs';
import { writeYaml, SKILL_DIR } from '../../scripts/lib/util.mjs';
import { mockHealth } from '../../scripts/lib/runner.mjs';
import * as prism from '../../scripts/engines/prism.mjs';
import * as mockoon from '../../scripts/engines/mockoon.mjs';

const shapes = JSON.parse(
  fs.readFileSync(path.join(SKILL_DIR, 'tests/fixtures/shapes/products.shapes.json'), 'utf8'),
);

let tmp;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-mock-'));
});
after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function writeContract(name) {
  const file = path.join(tmp, `${name}.openapi.yaml`);
  writeYaml(file, buildContract(shapes));
  return file;
}

test('prism adapter serves embedded examples and named variants per request', async () => {
  const contract = writeContract('cb-it-prism');
  const mock = await prism.start(contract, { port: 4521 });
  try {
    const happy = await (await fetch(`${mock.url}/products`)).json();
    assert.equal(happy.length, 3, 'default example served');
    assert.equal(happy[0].name, 'Aurora Desk Lamp');

    // the empty-list state is servable without touching the contract
    const empty = await (
      await fetch(`${mock.url}/products`, { headers: { Prefer: 'example=empty' } })
    ).json();
    assert.deepEqual(empty, []);

    assert.equal((await mockHealth('cb-it-prism')).running, true);
  } finally {
    mock.stop();
  }
  assert.equal((await mockHealth('cb-it-prism')).running, false, 'stop() tears the mock down');
});

test('prism adapter reports an already-running mock instead of double-starting', async () => {
  const contract = writeContract('cb-it-prism2');
  const first = await prism.start(contract, { port: 4523 });
  try {
    const second = await prism.start(contract, { port: 4523 });
    assert.equal(second.alreadyRunning, true);
    assert.equal(second.url, first.url);
  } finally {
    first.stop();
  }
});

test('mockoon adapter runs the same contract behind the same interface', async () => {
  const contract = writeContract('cb-it-mockoon');
  const mock = await mockoon.start(contract, { port: 4522 });
  try {
    const res = await fetch(`${mock.url}/products`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body), 'mockoon serves the converted OpenAPI spec');
  } finally {
    mock.stop();
  }
  assert.equal((await mockHealth('cb-it-mockoon')).running, false);
});
