import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SKILL_DIR } from '../../scripts/lib/util.mjs';
import { buildContract } from '../../scripts/scaffold.mjs';
import { applyAcceptance } from '../../scripts/validate.mjs';

const shapes = JSON.parse(
  fs.readFileSync(path.join(SKILL_DIR, 'tests/fixtures/shapes/products.shapes.json'), 'utf8'),
);

const observedList = [
  { id: 101, name: 'Aurora Desk Lamp', price: '49.00', internalCode: 'WH-A-7', inStock: true },
  { id: 102, name: 'Birch Bookshelf', price: '189.50', internalCode: 'WH-B-2', inStock: true },
];

function entry(overrides) {
  return {
    id: 'cb-test',
    operation: 'GET /products',
    method: 'get',
    route: '/products',
    location: 'body[*]',
    observedStatus: 200,
    documentedStatuses: ['200'],
    observedBody: observedList,
    ...overrides,
  };
}

test('accept missing-required-field: property becomes optional', () => {
  const doc = buildContract(shapes);
  applyAcceptance(doc, entry({ code: 'required', property: 'sku' }));
  assert.deepEqual(doc.components.schemas.Product.required, ['id', 'name', 'price', 'inStock']);
  assert.ok(doc.components.schemas.Product.properties.sku, 'property stays, just optional');
});

test('accept wrong-type: observed type wins, examples follow', () => {
  const doc = buildContract(shapes);
  applyAcceptance(doc, entry({ code: 'type', property: 'price', location: 'body[*][price]' }));
  const product = doc.components.schemas.Product;
  assert.equal(product.properties.price.type, 'string');
  assert.equal(product.properties.price['x-faker'], undefined, 'stale faker hint dropped');
  // examples updated to the observed shape
  const ex = doc.paths['/products'].get.responses['200'].content['application/json'].examples;
  assert.equal(ex.default.value[0].price, '49.00');
  assert.equal(typeof ex.default.value[2].price, 'string', 'rows beyond observed coerced');
  assert.deepEqual(ex.empty.value, [], 'empty variant untouched');
});

test('accept undeclared-field: observed property merged into schema and examples', () => {
  const doc = buildContract(shapes);
  applyAcceptance(doc, entry({ code: 'additionalProperties', property: 'internalCode' }));
  const product = doc.components.schemas.Product;
  assert.deepEqual(product.properties.internalCode, { type: 'string' });
  assert.equal(product.additionalProperties, false, 'contract stays strict');
  const ex = doc.paths['/products'].get.responses['200'].content['application/json'].examples;
  assert.equal(ex.default.value[0].internalCode, 'WH-A-7');
  assert.ok(ex.default.value[2].internalCode, 'all example rows get the field');
});

test('accept wrong-status: response moves to the observed status code', () => {
  const doc = buildContract(shapes);
  const observed = { ...observedList[0] };
  applyAcceptance(
    doc,
    entry({
      code: 'status',
      operation: 'GET /products/{id}',
      route: '/products/{id}',
      location: 'response',
      observedStatus: 202,
      observedBody: observed,
    }),
  );
  const responses = doc.paths['/products/{id}'].get.responses;
  assert.equal(responses['200'], undefined, 'old status removed');
  assert.ok(responses['202'], 'observed status documented');
  assert.deepEqual(
    responses['202'].content['application/json'].examples.default.value,
    observed,
    'default example follows the backend truth',
  );
});

test('accepting all four violations yields a contract the observed responses satisfy', () => {
  const doc = buildContract(shapes);
  applyAcceptance(doc, entry({ code: 'required', property: 'sku' }));
  applyAcceptance(doc, entry({ code: 'type', property: 'price', location: 'body[*][price]' }));
  applyAcceptance(doc, entry({ code: 'additionalProperties', property: 'internalCode' }));
  applyAcceptance(
    doc,
    entry({ code: 'status', route: '/products/{id}', observedStatus: 202, observedBody: observedList[0] }),
  );
  const product = doc.components.schemas.Product;
  assert.equal(product.properties.price.type, 'string');
  assert.ok(product.properties.internalCode);
  assert.ok(!product.required.includes('sku'));
  assert.ok(doc.paths['/products/{id}'].get.responses['202']);
});
