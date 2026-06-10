# How UI shapes map to OpenAPI 3.1

All three extraction paths (HTML/component code, Figma, screenshot) converge on
one **shapes JSON** handoff, which `scripts/scaffold.mjs` turns into OpenAPI 3.1.
Claude produces the shapes; the script owns the OpenAPI mechanics.

## Shapes JSON

```json
{
  "name": "products",                       // optional — derived route-first when absent
  "source": {                               // provenance, copied into x-contract-bridge
    "type": "html | figma | screenshot",
    "files": ["src/ProductList.tsx"],       // html: file paths
    "nodeId": "1:23",                       // figma: node id
    "hash": "sha256:…"                      // screenshot: content hash
  },
  "schemas": {
    "Product": {
      "fields": [
        { "name": "id",    "type": "integer", "required": true,  "semantic": "id" },
        { "name": "price", "type": "number",  "required": true,  "semantic": "money" },
        { "name": "name",  "type": "string",  "required": true },
        { "name": "tags",  "type": "string",  "required": false, "enum": ["new", "sale"] }
      ]
    }
  },
  "operations": [
    {
      "route": "/products",                 // repeated UI rows ⇒ list endpoint
      "method": "get",
      "kind": "list",
      "envelope": "bare",                   // or "data-total-page" — ask the user, once
      "item": "Product",
      "examples": {
        "default": [ { "...": "several distinct, realistic rows" } ],
        "empty": []                         // always include the empty state for lists
      }
    },
    {
      "route": "/products/{id}",            // a detail link in the UI ⇒ detail endpoint
      "method": "get",
      "kind": "detail",
      "item": "Product",
      "params": [{ "name": "id", "in": "path", "type": "integer" }],
      "examples": { "default": { "...": "one row" } }
    }
  ]
}
```

## Mapping rules (what scaffold does with it)

| UI signal | Shapes | OpenAPI |
|---|---|---|
| Repeated rows / `.map()` | `kind: "list"` | `type: array` of `$ref` item (or `{data,total,page}` envelope) |
| Detail link / route param | `kind: "detail"` + `params` | path item with typed `parameters` |
| Field per visible value | `fields[]` entry | property on the component schema |
| Required-looking field | `required: true` | listed in `required` |
| Field semantics | `semantic: money/email/…` | `x-semantic` + `x-faker` hint for dynamic mocks |
| — | — | `additionalProperties: false` (this is what lets VALIDATE flag undeclared fields) |
| Source of extraction | `source` | `x-contract-bridge: { source, extractedAt, skillVersion }` |
| Example variants | `examples.{name}` | named `examples` — Prism serves one with `Prefer: example=<name>` |

## Extraction judgment calls

- **Types from rendering**: `$49.00` ⇒ `number` + `semantic: money` (the string
  formatting is the UI's job); `In stock` badge ⇒ `boolean`; a count ⇒ `integer`.
- **Read-only v1**: only GET response shapes are inferable from rendered UI.
  Request bodies for forms, error responses, and pagination details are not —
  don't invent them.
- **Names**: route-first (`/products` ⇒ `products`); fall back to the resource
  name; on collision or no signal, ask — never invent.
- **Examples**: several distinct rows, realistic values matching the semantics,
  at least one edge case (long/unicode string), plus the named `empty` variant
  so the frontend can exercise the empty state against the mock.
