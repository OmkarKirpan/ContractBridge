#!/usr/bin/env node
// status — lifecycle read-out: which contracts exist, is each one's mock
// healthy, and where does the frontend's base URL point. Same inference the
// mode dispatch performs, surfaced to the user. State is read from disk and
// the frontend config — there is no manifest.
//
//   node scripts/status.mjs [--repo <consuming-repo-dir>] [--contracts <dir>]
import fs from 'node:fs';
import path from 'node:path';
import { contractName, isMain, mockUrl, parseArgs, portForName, readYaml } from './lib/util.mjs';
import { mockHealth } from './lib/runner.mjs';
import { findCandidates } from './swap.mjs';

export async function gatherStatus({ repo = '.', contractsDir } = {}) {
  const dir = contractsDir ?? path.join(repo, 'contracts');
  const contracts = [];
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).filter((f) => /\.openapi\.ya?ml$/.test(f))) {
      const file = path.join(dir, f);
      const name = contractName(file);
      const doc = readYaml(file);
      const health = await mockHealth(name);
      const driftJson = path.join(dir, `${name}.drift.json`);
      let drift = null;
      if (fs.existsSync(driftJson)) {
        const report = JSON.parse(fs.readFileSync(driftJson, 'utf8'));
        drift = {
          generatedAt: report.generatedAt,
          errors: report.summary?.errors ?? 0,
          unaccepted: report.violations?.filter((v) => !v.accepted).length ?? 0,
        };
      }
      contracts.push({
        name,
        file,
        extractedFrom: doc?.['x-contract-bridge']?.source ?? null,
        mockPort: portForName(name),
        mockUrl: mockUrl(name),
        mockRunning: health.running,
        engine: health.state?.engine ?? null,
        drift,
      });
    }
  }
  const baseUrls = findCandidates(repo);
  return { contracts, baseUrls };
}

export function formatStatus(status) {
  const lines = [];
  if (!status.contracts.length) lines.push('no contracts found (nothing under contracts/)');
  for (const c of status.contracts) {
    lines.push(`contract: ${c.name} (${c.file})`);
    lines.push(`  mock: ${c.mockRunning ? `RUNNING at ${c.mockUrl} (${c.engine})` : `not running (would use port ${c.mockPort})`}`);
    if (c.drift) {
      lines.push(
        `  drift: ${c.drift.unaccepted === 0 ? 'clean / all accepted' : `${c.drift.unaccepted} unresolved violation(s)`} (validated ${c.drift.generatedAt})`,
      );
    } else {
      lines.push('  drift: never validated against a real endpoint');
    }
    for (const b of status.baseUrls) {
      const pointing = b.value === c.mockUrl ? 'the MOCK' : b.value.includes('localhost') || b.value.includes('127.0.0.1') ? 'a local URL' : 'the REAL endpoint';
      lines.push(`  frontend: ${b.key}=${b.value} -> pointing at ${pointing}`);
    }
  }
  if (!status.baseUrls.length) lines.push('frontend: no API base-URL keys found in .env files');
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2), { options: ['repo', 'contracts'] });
  const status = await gatherStatus({ repo: args.repo ?? '.', contractsDir: args.contracts });
  console.log(formatStatus(status));
}

if (isMain(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
