import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDriftMd } from '../../scripts/validate.mjs';

const report = {
  contract: 'contracts/products.openapi.yaml',
  upstream: 'http://127.0.0.1:5050',
  generatedAt: '2026-06-10T00:00:00.000Z',
  summary: { operations: 2, validated: 2, errors: 2, warnings: 0 },
  calls: [],
  violations: [
    {
      id: 'cb-aaaa1111',
      operation: 'GET /products',
      code: 'required',
      title: 'missing required field',
      severity: 'error',
      property: 'sku',
      location: 'body[*]',
      expected: "property 'sku' present (required by contract)",
      actual: 'property missing from response',
      accepted: false,
    },
    {
      id: 'cb-bbbb2222',
      operation: 'GET /products',
      code: 'type',
      title: 'wrong type',
      severity: 'error',
      property: 'price',
      location: 'body[*][price]',
      expected: "'price' of type number",
      actual: '"49.00" (string)',
      accepted: false,
    },
  ],
  notValidated: [{ operation: 'GET /orders/{id}', reason: "no value available for path parameter '{id}'" }],
};

test('drift markdown names each violation with JSON path and expected-vs-actual', () => {
  const md = formatDriftMd(report);
  assert.match(md, /# Drift report — products/);
  assert.match(md, /2 violation\(s\) — 2 error/);
  assert.match(md, /GET \/products — missing required field \(`sku`\)/);
  assert.match(md, /Location: `body\[\*\]\[price\]`/);
  assert.match(md, /Expected: 'price' of type number/);
  assert.match(md, /Actual: "49\.00" \(string\)/);
  // each entry carries its resolution command (two-directional drift resolution)
  assert.match(md, /accept contracts\/products\.openapi\.yaml --id cb-aaaa1111/);
  // unreachable operations are reported, never silently skipped
  assert.match(md, /## Not validated/);
  assert.match(md, /GET \/orders\/\{id\}.*no value available/);
});

test('clean reports say so explicitly', () => {
  const clean = { ...report, violations: [], notValidated: [], summary: { ...report.summary, errors: 0 } };
  const md = formatDriftMd(clean);
  assert.match(md, /CLEAN — no drift detected/);
});
