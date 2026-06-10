#!/usr/bin/env node
// Fake "real" backend for integration tests.
//
// Default mode drifts from contracts/products.openapi.yaml in four seeded ways:
//   1. missing required field  — `sku` is omitted from every product
//   2. wrong type              — `price` is a string, the contract says number
//   3. extra field             — `internalCode` is not in the contract
//   4. wrong status            — GET /products/{id} answers 202, contract says 200
//
// CLEAN=1 serves contract-conforming responses instead.
import http from 'node:http';

const CLEAN = process.env.CLEAN === '1';
const PORT = Number(process.env.PORT || process.argv[2] || 5050);

const cleanProducts = [
  { id: 101, name: 'Aurora Desk Lamp', price: 49.0, sku: 'ADL-101', inStock: true },
  { id: 102, name: 'Birch Bookshelf', price: 189.5, sku: 'BBS-102', inStock: true },
];

// sku missing, price stringified, internalCode added
const driftedProducts = [
  { id: 101, name: 'Aurora Desk Lamp', price: '49.00', internalCode: 'WH-A-7', inStock: true },
  { id: 102, name: 'Birch Bookshelf', price: '189.50', internalCode: 'WH-B-2', inStock: true },
];

const products = CLEAN ? cleanProducts : driftedProducts;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  if (req.method === 'GET' && url.pathname === '/products') {
    return json(200, products);
  }
  const detail = url.pathname.match(/^\/products\/(\d+)$/);
  if (req.method === 'GET' && detail) {
    const item = products.find((p) => p.id === Number(detail[1])) ?? products[0];
    return json(CLEAN ? 200 : 202, item); // seeded violation 4: undocumented 202
  }
  return json(404, { error: 'not found' });
});

server.listen(PORT, () => {
  console.log(`drift-server listening on ${PORT} (mode=${CLEAN ? 'clean' : 'drift'})`);
});
