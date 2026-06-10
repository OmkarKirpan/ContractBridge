#!/usr/bin/env node
// scaffold — turn an extracted "shapes" handoff into an OpenAPI 3.1 contract,
// or merge a re-extraction into an existing contract (UPDATE mode).
//
//   node scripts/scaffold.mjs build <shapes.json> [--out <dir>] [--name <name>]
//   node scripts/scaffold.mjs merge <shapes.json> --into <contract.yaml> [--apply]
//
// The shapes format is documented in references/openapi-conventions.md.
import fs from 'node:fs';
import path from 'node:path';
import { SKILL_VERSION, isMain, parseArgs, readYaml, writeYaml } from './lib/util.mjs';

const TYPE_MAP = { string: 'string', integer: 'integer', number: 'number', boolean: 'boolean' };

const FAKER_FOR_SEMANTIC = {
  money: 'commerce.price',
  email: 'internet.email',
  name: 'person.fullName',
  url: 'internet.url',
  date: 'date.recent',
  phone: 'phone.number',
};

// Route-first name derivation: the route is what the backend has to match.
// Falls back to the resource name. Never invents one — returns null so the
// caller (Claude, per SKILL.md) asks the user.
export function deriveName(shapes) {
  if (shapes.name) return shapes.name;
  const firstRoute = shapes.operations?.[0]?.route;
  if (firstRoute) {
    const seg = firstRoute.split('/').filter((s) => s && !s.startsWith('{'))[0];
    if (seg) return seg;
  }
  const resource = Object.keys(shapes.schemas ?? {})[0];
  return resource ? resource.toLowerCase() : null;
}

function fieldToSchema(field) {
  const schema = { type: TYPE_MAP[field.type] ?? 'string' };
  if (field.semantic) {
    schema['x-semantic'] = field.semantic;
    const faker = FAKER_FOR_SEMANTIC[field.semantic];
    if (faker) schema['x-faker'] = faker; // used by `prism mock -d` for dynamic data
  }
  if (field.enum) schema.enum = field.enum;
  return schema;
}

function schemaFromFields(def) {
  const properties = {};
  const required = [];
  for (const f of def.fields) {
    properties[f.name] = fieldToSchema(f);
    if (f.required) required.push(f.name);
  }
  // additionalProperties:false is deliberate — it is what lets VALIDATE flag
  // fields the backend returns that the contract never promised.
  const schema = { type: 'object', additionalProperties: false, properties };
  if (required.length) schema.required = required;
  return schema;
}

function responseSchemaFor(op, itemRef) {
  if (op.kind === 'list') {
    const arr = { type: 'array', items: { $ref: itemRef } };
    if (op.envelope && op.envelope !== 'bare') {
      return {
        type: 'object',
        additionalProperties: false,
        required: ['data', 'total', 'page'],
        properties: { data: arr, total: { type: 'integer' }, page: { type: 'integer' } },
      };
    }
    return arr;
  }
  return { $ref: itemRef };
}

export function buildContract(shapes, { name, now = new Date() } = {}) {
  name = name ?? deriveName(shapes);
  if (!name) throw new Error('cannot derive a contract name from routes or resources — pass --name');

  const schemas = {};
  for (const [schemaName, def] of Object.entries(shapes.schemas ?? {})) {
    schemas[schemaName] = schemaFromFields(def);
  }

  const paths = {};
  for (const op of shapes.operations ?? []) {
    const itemRef = `#/components/schemas/${op.item}`;
    const status = String(op.status ?? 200);
    const examples = {};
    for (const [exName, value] of Object.entries(op.examples ?? {})) {
      examples[exName] = { value };
    }
    const operation = {
      operationId: `${op.method}${op.route.replace(/[/{}]+/g, '-').replace(/-+$/, '')}`,
      summary: `${op.method.toUpperCase()} ${op.route}`,
      responses: {
        [status]: {
          description: op.kind === 'list' ? `List of ${op.item}` : `A single ${op.item}`,
          content: {
            'application/json': {
              schema: responseSchemaFor(op, itemRef),
              ...(Object.keys(examples).length ? { examples } : {}),
            },
          },
        },
      },
    };
    if (op.params?.length) {
      operation.parameters = op.params.map((p) => ({
        name: p.name,
        in: p.in ?? 'path',
        required: p.in !== 'query',
        schema: { type: TYPE_MAP[p.type] ?? 'string' },
      }));
    }
    paths[op.route] = { ...(paths[op.route] ?? {}), [op.method]: operation };
  }

  return {
    openapi: '3.1.0',
    info: { title: name, version: '0.1.0' },
    // Provenance: where this contract came from, so UPDATE knows what to
    // re-extract from and humans know what produced it.
    'x-contract-bridge': {
      source: shapes.source ?? { type: 'unknown' },
      extractedAt: now.toISOString(),
      skillVersion: SKILL_VERSION,
    },
    paths,
    components: { schemas },
  };
}

// ---------- diff / merge (UPDATE mode) ----------
const VOLATILE = new Set(['x-contract-bridge']);

export function diffContracts(existing, fresh, prefix = '') {
  const delta = [];
  const keys = new Set([...Object.keys(existing ?? {}), ...Object.keys(fresh ?? {})]);
  for (const key of keys) {
    if (!prefix && VOLATILE.has(key)) continue;
    const p = prefix ? `${prefix}.${key}` : key;
    const a = existing?.[key];
    const b = fresh?.[key];
    if (a === undefined) delta.push({ op: 'add', path: p, to: b });
    else if (b === undefined) delta.push({ op: 'remove', path: p, from: a });
    else if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
      delta.push(...diffContracts(a, b, p));
    } else if (a !== b) delta.push({ op: 'change', path: p, from: a, to: b });
  }
  return delta;
}

// Fresh extraction wins for shapes; provenance history is preserved/extended.
export function mergeContracts(existing, fresh) {
  const merged = structuredClone(fresh);
  const prev = existing['x-contract-bridge'] ?? {};
  merged['x-contract-bridge'] = {
    ...merged['x-contract-bridge'],
    firstExtractedAt: prev.firstExtractedAt ?? prev.extractedAt,
    updatedAt: merged['x-contract-bridge'].extractedAt,
    extractedAt: prev.extractedAt ?? merged['x-contract-bridge'].extractedAt,
  };
  return merged;
}

export function formatDelta(delta) {
  if (!delta.length) return 'No changes — contract already matches the extraction.';
  const fmt = (v) => JSON.stringify(v);
  return delta
    .map((d) => {
      if (d.op === 'add') return `+ ${d.path} = ${fmt(d.to)}`;
      if (d.op === 'remove') return `- ${d.path} (was ${fmt(d.from)})`;
      return `~ ${d.path}: ${fmt(d.from)} -> ${fmt(d.to)}`;
    })
    .join('\n');
}

// ---------- CLI ----------
async function main() {
  const [cmd, shapesFile, ...rest] = process.argv.slice(2);
  if (!cmd || !shapesFile) {
    console.error('usage: scaffold.mjs build <shapes.json> [--out dir] [--name n] | merge <shapes.json> --into <contract> [--apply]');
    process.exit(2);
  }
  const args = parseArgs(rest, { flags: ['apply'], options: ['out', 'name', 'into'] });
  const shapes = JSON.parse(fs.readFileSync(shapesFile, 'utf8'));

  if (cmd === 'build') {
    const contract = buildContract(shapes, { name: args.name });
    const name = args.name ?? deriveName(shapes);
    const outDir = args.out ?? 'contracts';
    const outFile = path.join(outDir, `${name}.openapi.yaml`);
    if (fs.existsSync(outFile)) {
      console.error(`refusing to overwrite ${outFile} — use \`merge --into ${outFile}\` to update it`);
      process.exit(1);
    }
    writeYaml(outFile, contract);
    console.log(`wrote ${outFile}`);
  } else if (cmd === 'merge') {
    if (!args.into) {
      console.error('merge requires --into <contract.yaml>');
      process.exit(2);
    }
    const existing = readYaml(args.into);
    const fresh = buildContract(shapes, { name: args.name });
    const delta = diffContracts(existing, fresh);
    console.log(formatDelta(delta));
    if (args.apply) {
      writeYaml(args.into, mergeContracts(existing, fresh));
      console.log(`merged ${delta.length} change(s) into ${args.into}`);
    } else if (delta.length) {
      console.log('\n(dry run — pass --apply to merge)');
    }
  } else {
    console.error(`unknown command: ${cmd}`);
    process.exit(2);
  }
}

if (isMain(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
