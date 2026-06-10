#!/usr/bin/env node
// validate — drive the contract's operations through a Prism validation proxy
// against the real endpoint, write a drift report, and (on request) accept a
// violation into the contract.
//
//   node scripts/validate.mjs run <contract.yaml> --upstream <url> [--ci] [--out <dir>] [--header 'K: V']...
//   node scripts/validate.mjs accept <contract.yaml> [--id <drift-id>]... [--all]
//
// Auth headers are held in memory only — never written to disk or the report.
// In CI they arrive via the CB_AUTH_HEADER environment variable.
import fs from 'node:fs';
import path from 'node:path';
import { getHttpOperationsFromSpec } from '@stoplight/prism-cli/dist/operations.js';
import { createClientFromOperations } from '@stoplight/prism-http/dist/client.js';
import { contractName, isMain, parseArgs, readYaml, writeYaml } from './lib/util.mjs';

const SEVERITIES = ['error', 'warning', 'information', 'hint'];

const CODE_TITLES = {
  required: 'missing required field',
  type: 'wrong type',
  additionalProperties: 'undeclared field',
  status: 'undocumented status code',
};

const noopLogger = {
  trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, success() {},
  child() { return noopLogger; },
};

function shortHash(str) {
  let h = 0x811c9dc5;
  for (const c of str) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export async function createProxyClient(contractPath, upstream, { headers = {} } = {}) {
  const operations = await getHttpOperationsFromSpec(path.resolve(contractPath));
  const client = createClientFromOperations(operations, {
    mock: false,
    validateRequest: true,  // frontend drift: wrong-shaped requests are caught too
    validateResponse: true, // backend drift
    checkSecurity: false,
    errors: false,
    upstream: new URL(upstream),
    isProxy: true,
    logger: noopLogger,
  });
  return { client, operations, headers };
}

function getAt(body, dataPath) {
  let v = body;
  for (const step of dataPath) {
    if (v == null) return undefined;
    v = v[step];
  }
  return v;
}

function normalizePath(vioPath = []) {
  // ['body', '0', 'price'] -> ['*', 'price'] : dedupe per-row repeats
  return vioPath.slice(1).map((s) => (/^\d+$/.test(String(s)) ? '*' : String(s)));
}

function toEntry(op, violation, res) {
  const message = violation.message ?? '';
  const operation = `${op.method.toUpperCase()} ${op.path}`;
  const documented = Object.keys(op.responses ?? {}).map((r) => op.responses[r]?.code ?? r);

  let code = violation.code;
  let property;
  let expected;
  let actual;
  let dataPath = (violation.path ?? []).slice(1).map((s) => (/^\d+$/.test(String(s)) ? Number(s) : s));
  const norm = normalizePath(violation.path ?? []);

  if (!code && /returned status code/i.test(message)) {
    code = 'status';
    expected = `status ${op.responses.map((r) => r.code).join(' or ')}`;
    actual = `status ${res.status}`;
  } else if (code === 'required') {
    property = message.match(/required property '([^']+)'/)?.[1];
    expected = `property '${property}' present (required by contract)`;
    actual = 'property missing from response';
  } else if (code === 'type') {
    property = norm[norm.length - 1];
    const expectedType = message.match(/must be ([\w-]+)/)?.[1] ?? 'see contract';
    const value = getAt(res.data, dataPath);
    expected = `'${property}' of type ${expectedType}`;
    actual = `${JSON.stringify(value)} (${typeof value})`;
  } else if (code === 'additionalProperties') {
    property = message.match(/found '([^']+)'/)?.[1];
    const value = getAt(res.data, dataPath)?.[property];
    expected = 'no properties beyond those declared in the contract';
    actual = `undeclared property '${property}' = ${JSON.stringify(value)}`;
  } else {
    expected = 'see contract';
    actual = message;
  }

  const id = `cb-${shortHash(`${operation}|${code}|${property ?? ''}|${norm.join('.')}`)}`;
  return {
    id,
    operation,
    method: op.method,
    route: op.path,
    code,
    title: CODE_TITLES[code] ?? code,
    severity: SEVERITIES[violation.severity] ?? 'error',
    message,
    location: norm.length ? `body[${norm.join('][')}]` : 'response',
    property,
    expected,
    actual,
    observedStatus: res.status,
    documentedStatuses: op.responses?.map?.((r) => r.code) ?? documented,
    observedBody: res.data,
    accepted: false,
  };
}

function harvestIds(body, store) {
  const items = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : [];
  for (const item of items) {
    if (item && typeof item === 'object') {
      for (const [k, v] of Object.entries(item)) {
        if (/^id$|Id$/.test(k) && (typeof v === 'number' || typeof v === 'string')) {
          (store[k] ??= []).push(v);
        }
      }
    }
  }
}

export async function runValidation(contractPath, upstream, { headers = {} } = {}) {
  const { client, operations } = await createProxyClient(contractPath, upstream, { headers });
  const entries = new Map();
  const notValidated = [];
  const calls = [];
  const ids = {};

  // Parameter-free operations first: list endpoints feed ids to the rest.
  const ordered = [...operations].sort(
    (a, b) => (a.request?.path?.length ?? 0) - (b.request?.path?.length ?? 0),
  );

  for (const op of ordered) {
    const pathParams = op.request?.path ?? [];
    let concrete = op.path;
    let missing = null;
    for (const p of pathParams) {
      const pool = ids[p.name] ?? ids.id ?? [];
      if (pool.length) {
        concrete = concrete.replace(`{${p.name}}`, String(pool[0]));
      } else {
        missing = p.name;
      }
    }
    if (missing) {
      // Never silently skip: the report says exactly what was not validated.
      notValidated.push({
        operation: `${op.method.toUpperCase()} ${op.path}`,
        reason: `no value available for path parameter '{${missing}}' (no parameter-free list endpoint yielded one)`,
      });
      continue;
    }
    let res;
    try {
      res = await client[op.method](concrete, { headers });
    } catch (err) {
      notValidated.push({
        operation: `${op.method.toUpperCase()} ${op.path}`,
        reason: `request failed: ${err.message}`,
      });
      continue;
    }
    calls.push({ operation: `${op.method.toUpperCase()} ${op.path}`, url: concrete, status: res.status });
    if (res.status < 300) harvestIds(res.data, ids);
    for (const v of [...(res.violations?.input ?? []), ...(res.violations?.output ?? [])]) {
      const entry = toEntry(op, v, res);
      if (!entries.has(entry.id)) entries.set(entry.id, entry);
    }
  }

  const violations = [...entries.values()];
  return {
    contract: contractPath,
    upstream,
    generatedAt: new Date().toISOString(),
    summary: {
      operations: operations.length,
      validated: calls.length,
      errors: violations.filter((v) => v.severity === 'error').length,
      warnings: violations.filter((v) => v.severity === 'warning').length,
    },
    calls,
    violations,
    notValidated,
  };
}

// ---------- reports ----------
export function driftPaths(contractPath, outDir) {
  const name = contractName(contractPath);
  const dir = outDir ?? path.dirname(contractPath);
  return {
    md: path.join(dir, `${name}.drift.md`),
    json: path.join(dir, `${name}.drift.json`),
  };
}

export function formatDriftMd(report) {
  const name = contractName(report.contract);
  const lines = [
    `# Drift report — ${name}`,
    '',
    `- Contract: ${report.contract}`,
    `- Upstream: ${report.upstream}`,
    `- Generated: ${report.generatedAt}`,
    `- Operations: ${report.summary.validated}/${report.summary.operations} validated`,
    `- Result: ${report.violations.length === 0 ? 'CLEAN — no drift detected' : `${report.violations.length} violation(s) — ${report.summary.errors} error, ${report.summary.warnings} warning`}`,
    '',
  ];
  if (report.violations.length) {
    lines.push('## Violations', '');
    report.violations.forEach((v, i) => {
      lines.push(
        `### ${i + 1}. ${v.operation} — ${v.title}${v.property ? ` (\`${v.property}\`)` : ''}`,
        '',
        `- id: \`${v.id}\`${v.accepted ? ' — **accepted**' : ''}`,
        `- Location: \`${v.location}\``,
        `- Expected: ${v.expected}`,
        `- Actual: ${v.actual}`,
        `- Severity: ${v.severity}`,
        `- Resolve: fix the backend to match the contract (default), or accept the backend's shape:`,
        `  \`node scripts/validate.mjs accept ${report.contract} --id ${v.id}\``,
        '',
      );
    });
  }
  lines.push('## Not validated', '');
  if (report.notValidated.length) {
    for (const nv of report.notValidated) lines.push(`- ${nv.operation}: ${nv.reason}`);
  } else {
    lines.push('- (none — every operation was exercised)');
  }
  lines.push('');
  return lines.join('\n');
}

export function writeDriftReports(report, outDir) {
  const files = driftPaths(report.contract, outDir);
  fs.writeFileSync(files.md, formatDriftMd(report));
  const json = { ...report };
  fs.writeFileSync(files.json, JSON.stringify(json, null, 2) + '\n');
  return files;
}

// ---------- accept (two-directional drift resolution) ----------
function deref(doc, schema) {
  while (schema && schema.$ref) {
    const parts = schema.$ref.replace(/^#\//, '').split('/');
    schema = parts.reduce((acc, p) => acc?.[p], doc);
  }
  return schema;
}

function walkSchema(doc, schema, steps) {
  let node = deref(doc, schema);
  for (const step of steps) {
    if (step === '*') node = deref(doc, node.items);
    else node = deref(doc, node.properties?.[step]);
    if (!node) throw new Error(`cannot walk schema step '${step}'`);
  }
  return node;
}

function inferSchema(value) {
  if (Array.isArray(value)) return { type: 'array', items: inferSchema(value[0] ?? '') };
  if (value === null) return { type: 'string' };
  if (typeof value === 'object') {
    const properties = {};
    for (const [k, v] of Object.entries(value)) properties[k] = inferSchema(v);
    return { type: 'object', properties };
  }
  if (typeof value === 'number') return { type: Number.isInteger(value) ? 'integer' : 'number' };
  return { type: typeof value };
}

function normSteps(entry) {
  return entry.location === 'response'
    ? []
    : entry.location.replace(/^body\[/, '').replace(/\]$/, '').split('][');
}

function updateExamples(op, fn) {
  for (const resp of Object.values(op.responses ?? {})) {
    const media = resp.content?.['application/json'];
    if (!media?.examples) continue;
    for (const ex of Object.values(media.examples)) fn(ex);
  }
}

function eachAtPath(value, steps, fn) {
  if (!steps.length) return;
  const [head, ...rest] = steps;
  if (head === '*') {
    if (Array.isArray(value)) value.forEach((item, i) => (rest.length ? eachAtPath(item, rest, fn) : fn(value, i)));
  } else if (rest.length) {
    if (value && typeof value === 'object') eachAtPath(value[head], rest, fn);
  } else if (value && typeof value === 'object') {
    fn(value, head);
  }
}

export function applyAcceptance(doc, entry) {
  const op = doc.paths?.[entry.route]?.[entry.method];
  if (!op) throw new Error(`operation ${entry.operation} not found in contract`);

  if (entry.code === 'status') {
    // The backend's status wins: move the documented response under the observed code.
    const fromStatus = String(entry.documentedStatuses?.[0] ?? Object.keys(op.responses)[0]);
    const toStatus = String(entry.observedStatus);
    op.responses[toStatus] = op.responses[fromStatus];
    delete op.responses[fromStatus];
    const media = op.responses[toStatus]?.content?.['application/json'];
    if (media?.examples) {
      media.examples.default = { value: entry.observedBody };
    }
    return `moved response ${fromStatus} -> ${toStatus} for ${entry.operation}`;
  }

  const respKey = Object.keys(op.responses)[0];
  const rootSchema = op.responses[respKey]?.content?.['application/json']?.schema;
  const steps = normSteps(entry);

  if (entry.code === 'required') {
    const node = walkSchema(doc, rootSchema, steps);
    node.required = (node.required ?? []).filter((r) => r !== entry.property);
    if (!node.required.length) delete node.required;
    return `'${entry.property}' is no longer required in ${entry.operation} (backend omits it)`;
  }

  if (entry.code === 'type') {
    const parentSteps = steps.slice(0, -1);
    const node = walkSchema(doc, rootSchema, parentSteps);
    const observedItems = Array.isArray(entry.observedBody) ? entry.observedBody : [entry.observedBody];
    const observedValue = getAt(observedItems[0], [entry.property]);
    const fresh = inferSchema(observedValue);
    const prop = node.properties[entry.property];
    prop.type = fresh.type;
    delete prop['x-faker']; // the old faker hint generated the old type
    // keep examples coherent with the new type
    updateExamples(op, (ex) =>
      eachAtPath(ex.value, parentSteps.length ? [...parentSteps, entry.property] : [entry.property], (parent, key) => {
        const i = Array.isArray(parent) ? key : null;
        const observed = i !== null && observedItems[i] ? observedItems[i][entry.property] : observedValue;
        const old = i !== null ? parent[i]?.[entry.property] : parent[key];
        const coerced = fresh.type === 'string' ? String(old) : old;
        if (i !== null) parent[i][entry.property] = observed ?? coerced;
        else parent[key] = observed ?? coerced;
      }),
    );
    return `'${entry.property}' type updated to ${fresh.type} in ${entry.operation} (observed ${entry.actual})`;
  }

  if (entry.code === 'additionalProperties') {
    const node = walkSchema(doc, rootSchema, steps);
    const observedItems = Array.isArray(entry.observedBody) ? entry.observedBody : [entry.observedBody];
    const sample = observedItems.find((it) => it && it[entry.property] !== undefined)?.[entry.property];
    node.properties[entry.property] = inferSchema(sample);
    // add the new field to every example row so the mock serves it too
    updateExamples(op, (ex) => {
      const rows = Array.isArray(ex.value) ? ex.value : [ex.value];
      rows.forEach((row, i) => {
        if (row && typeof row === 'object' && row[entry.property] === undefined) {
          row[entry.property] = observedItems[i]?.[entry.property] ?? sample;
        }
      });
    });
    return `'${entry.property}' added to the contract for ${entry.operation} (observed ${entry.actual})`;
  }

  throw new Error(`don't know how to accept violation code '${entry.code}'`);
}

export function acceptDrift(contractPath, { ids = [], all = false } = {}) {
  const files = driftPaths(contractPath);
  if (!fs.existsSync(files.json)) throw new Error(`no drift report at ${files.json} — run validate first`);
  const report = JSON.parse(fs.readFileSync(files.json, 'utf8'));
  const targets = report.violations.filter((v) => (all ? !v.accepted : ids.includes(v.id)));
  if (!targets.length) throw new Error(all ? 'nothing left to accept' : `no violation matches ${ids.join(', ')}`);

  const doc = readYaml(contractPath);
  const notes = [];
  for (const entry of targets) {
    const note = applyAcceptance(doc, entry);
    entry.accepted = true;
    entry.acceptedAt = new Date().toISOString();
    notes.push({ id: entry.id, note });
  }
  writeYaml(contractPath, doc);
  fs.writeFileSync(files.json, JSON.stringify(report, null, 2) + '\n');
  // audit trail in the markdown report
  const audit = notes
    .map((n) => `- ${new Date().toISOString()} \`${n.id}\` accepted — ${n.note}`)
    .join('\n');
  fs.appendFileSync(files.md, `\n## Accepted into contract\n\n${audit}\n`);
  return notes;
}

// ---------- CLI ----------
function parseHeaders(args) {
  const headers = {};
  for (const raw of [...(args.header ?? []), ...(process.env.CB_AUTH_HEADER ? [process.env.CB_AUTH_HEADER] : [])]) {
    const idx = raw.indexOf(':');
    if (idx === -1) throw new Error(`bad --header (expected 'Name: value'): ${raw}`);
    headers[raw.slice(0, idx).trim()] = raw.slice(idx + 1).trim();
  }
  return headers;
}

async function main() {
  const [cmd, contract, ...rest] = process.argv.slice(2);
  if (!cmd || !contract) {
    console.error('usage: validate.mjs run <contract> --upstream <url> [--ci] [--out dir] [--header "K: V"]... | accept <contract> [--id X]... [--all]');
    process.exit(2);
  }

  if (cmd === 'run') {
    const args = parseArgs(rest, { flags: ['ci'], options: ['upstream', 'out'], repeatable: ['header', 'id'] });
    if (!args.upstream) {
      console.error('run requires --upstream <real endpoint URL>');
      process.exit(2);
    }
    const report = await runValidation(contract, args.upstream, { headers: parseHeaders(args) });
    const files = writeDriftReports(report, args.out);
    console.log(`validated ${report.summary.validated}/${report.summary.operations} operations against ${args.upstream}`);
    for (const v of report.violations) {
      console.log(`  ✗ ${v.operation} — ${v.title}${v.property ? ` ('${v.property}')` : ''} [${v.id}]`);
    }
    for (const nv of report.notValidated) console.log(`  ? not validated: ${nv.operation} — ${nv.reason}`);
    if (!report.violations.length && !report.notValidated.length) console.log('  ✓ clean — no drift detected');
    console.log(`wrote ${files.md}`);
    console.log(`wrote ${files.json}`);
    if (args.ci) {
      const fail = report.summary.errors > 0 || report.summary.validated === 0;
      console.log(`--ci: ${fail ? 'FAIL' : 'PASS'} (${report.summary.errors} error(s), ${report.summary.validated} operation(s) validated)`);
      process.exit(fail ? 1 : 0);
    }
  } else if (cmd === 'accept') {
    const args = parseArgs(rest, { flags: ['all'], repeatable: ['id'] });
    const notes = acceptDrift(contract, { ids: args.id ?? [], all: args.all ?? false });
    for (const n of notes) console.log(`accepted ${n.id}: ${n.note}`);
    console.log(`updated ${contract} — re-run validate to confirm it comes back clean`);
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
