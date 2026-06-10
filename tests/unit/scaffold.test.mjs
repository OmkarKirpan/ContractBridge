import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SKILL_DIR } from '../../scripts/lib/util.mjs';
import {
  buildContract,
  deriveName,
  diffContracts,
  formatDelta,
  mergeContracts,
} from '../../scripts/scaffold.mjs';

const shapes = JSON.parse(
  fs.readFileSync(path.join(SKILL_DIR, 'tests/fixtures/shapes/products.shapes.json'), 'utf8'),
);

test('deriveName is route-first, falls back to resource, never invents', () => {
  assert.equal(deriveName(shapes), 'products');
  assert.equal(deriveName({ ...shapes, name: undefined }), 'products');
  assert.equal(
    deriveName({ schemas: { Order: { fields: [] } }, operations: [] }),
    'order',
  );
  assert.equal(deriveName({ schemas: {}, operations: [] }), null);
});

test('buildContract emits OpenAPI 3.1 with provenance and named examples', () => {
  const doc = buildContract(shapes);
  assert.equal(doc.openapi, '3.1.0');

  // x-contract-bridge provenance block
  const prov = doc['x-contract-bridge'];
  assert.ok(prov, 'has x-contract-bridge');
  assert.equal(prov.source.type, 'html');
  assert.deepEqual(prov.source.files, ['tests/fixtures/product-list.html']);
  assert.ok(prov.extractedAt);
  assert.ok(prov.skillVersion);

  // named example variants: happy path plus the empty state
  const media = doc.paths['/products'].get.responses['200'].content['application/json'];
  assert.ok(media.examples.default, 'has default example');
  assert.deepEqual(media.examples.empty.value, [], 'has named empty variant');
  assert.equal(media.examples.default.value.length, 3);

  // additionalProperties:false is what lets validate flag undeclared fields
  const product = doc.components.schemas.Product;
  assert.equal(product.additionalProperties, false);
  assert.deepEqual(product.required, ['id', 'name', 'price', 'sku', 'inStock']);
  assert.equal(product.properties.price['x-faker'], 'commerce.price');

  // detail route gets its path parameter
  const detail = doc.paths['/products/{id}'].get;
  assert.equal(detail.parameters[0].name, 'id');
  assert.equal(detail.parameters[0].schema.type, 'integer');
});

test('buildContract supports envelope lists', () => {
  const enveloped = structuredClone(shapes);
  enveloped.operations[0].envelope = 'data-total-page';
  const doc = buildContract(enveloped);
  const schema = doc.paths['/products'].get.responses['200'].content['application/json'].schema;
  assert.equal(schema.type, 'object');
  assert.deepEqual(schema.required, ['data', 'total', 'page']);
  assert.equal(schema.properties.data.type, 'array');
});

test('diff + merge: re-extraction with a new field produces a delta and merges', () => {
  const existing = buildContract(shapes, { now: new Date('2026-01-01') });
  const evolved = structuredClone(shapes);
  evolved.schemas.Product.fields.push({ name: 'rating', type: 'number', required: false });
  const fresh = buildContract(evolved, { now: new Date('2026-02-02') });

  const delta = diffContracts(existing, fresh);
  const added = delta.filter((d) => d.op === 'add');
  assert.ok(
    added.some((d) => d.path === 'components.schemas.Product.properties.rating'),
    'delta reports the added field',
  );
  assert.match(formatDelta(delta), /\+ components\.schemas\.Product\.properties\.rating/);

  const merged = mergeContracts(existing, fresh);
  assert.ok(merged.components.schemas.Product.properties.rating, 'merged contract has new field');
  // provenance history preserved across the update
  assert.equal(merged['x-contract-bridge'].extractedAt, existing['x-contract-bridge'].extractedAt);
  assert.equal(merged['x-contract-bridge'].updatedAt, fresh['x-contract-bridge'].extractedAt);
});

test('diff of identical contracts is empty (extractedAt is volatile)', () => {
  const a = buildContract(shapes, { now: new Date('2026-01-01') });
  const b = buildContract(shapes, { now: new Date('2026-03-03') });
  assert.deepEqual(diffContracts(a, b), []);
  assert.match(formatDelta([]), /No changes/);
});
