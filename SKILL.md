---
name: contract-bridge
description: Use when a frontend is blocked on a backend that doesn't exist yet, when an API mock is needed from a design/screenshot/HTML/component, when a real endpoint must be checked against what the UI expects (drift, integration mismatch), or when flipping a frontend between mock and real API base URLs.
---

# contract-bridge

## Overview

Own the seam between a UI and its API: extract an explicit OpenAPI contract from
whatever representation of the UI exists, serve a mock from it immediately, later
validate the real backend against the same contract, and swap the frontend over.
The only durable state is `contracts/<name>.openapi.yaml` committed to the
consuming repo — no manifest, no service. All scripts run with the skill's own
dependencies (`npm install` **in this skill's directory** — never install
anything into the consuming repo).

## Setup (first run only)

```
node scripts/ensure-deps.mjs
```

Run from the skill's directory (idempotent, no-op when already installed). It
npm-installs Prism, Mockoon and friends into the skill's own `node_modules`.
If any script fails with `ERR_MODULE_NOT_FOUND`, this is the fix.

## Mode dispatch (inferred from repo state + what the user says)

| Repo state | User intent | Mode |
|---|---|---|
| UI source exists, no contract for it | "mock this", "get me an API" | **EXTRACT+MOCK** |
| UI source + contract exist, UI changed | "update", UI edited since `x-contract-bridge.extractedAt` | **UPDATE** |
| Contract exists, user points at a real URL | "validate", "does the backend match" | **VALIDATE** |
| Contract exists, validation clean | "swap", "switch to the real API" | **SWAP** |
| Anything else / unclear | — | **Ask. Never guess on a destructive or outward-facing step.** |

"Where am I?" → `node scripts/status.mjs --repo <consuming-repo>` — contracts on
disk, mock health per port, where the frontend base URL points.

## EXTRACT+MOCK

1. Find the UI source. Priority: HTML/component code → Figma (MCP) → screenshot.
   None found → ask which to use.
2. **Extract shapes** (this is your job, not a script's — see
   `references/openapi-conventions.md` for the shapes JSON format):
   - **HTML/component code**: Read the files. Infer the data the component
     renders — props, `.map()`ed arrays, interpolated fields — into fields with
     types. Repeated elements ⇒ a list endpoint; a detail link (`/products/101`)
     ⇒ a `{id}` detail endpoint.
   - **Figma** (MCP connected): `get_design_context` + `get_variable_defs` +
     `get_screenshot` → component structure, field labels, repeated items ⇒
     arrays, variable types ⇒ field types.
   - **Screenshot**: vision read → entities, fields, types, list-vs-detail.
   - Derive the contract name **route-first** (the route is what the backend
     must match), falling back to the resource name. Never invent a name — ask
     on collision or when neither can be inferred.
   - When you detect a list, ask ONE question: bare array or
     `{ data, total, page }` envelope? (v1 contracts are read-only GET shapes.)
   - Write realistic example data from field semantics (a `price` reads like
     money, an `email` like an email; render several distinct rows). Always
     include named variants: `default` plus at least `empty` for lists, and
     edge-case strings the UI must survive.
3. Scaffold: `node scripts/scaffold.mjs build <shapes.json> --out <repo>/contracts`
   (refuses to overwrite — use UPDATE for that). The provenance block
   (`x-contract-bridge`) is added automatically.
4. Mock: `node scripts/mock.mjs start <contract> [--engine prism|mockoon]`.
   Prism is the default (OpenAPI-native, serves the contract's examples; a
   client gets the empty state with `Prefer: example=empty`, dynamic data with
   `Prefer: dynamic=true` or `--dynamic`). Mockoon (`--watch` hot-reload, GUI)
   converts lossily — say so if chosen. Both installed and no preference stated →
   ask. Neither → offer `npm install`, still write the contract.
5. Point the frontend's API base URL at the mock URL printed (see SWAP).

## UPDATE (UI changed)

Re-extract shapes from the source recorded in `x-contract-bridge.source`, then:
`node scripts/scaffold.mjs merge <shapes.json> --into <contract>` — shows the
delta, `--apply` merges on confirm. Restart a Prism mock
(`mock.mjs start <contract> --restart`); Mockoon `--watch` follows by itself.

## VALIDATE (real endpoint exists)

```
node scripts/validate.mjs run <contract> --upstream <realURL> [--header 'Authorization: Bearer …']
```

Drives every contract operation through a Prism validation proxy (request- and
response-side), harvesting path-parameter ids from parameter-free list
endpoints; anything it cannot reach is listed under "Not validated" — never
silently skipped. Writes `contracts/<name>.drift.md` (human) and
`<name>.drift.json` (CI). Auth headers stay in memory — never written to disk
or the report; ask for tokens before calling a protected endpoint (CI uses the
`CB_AUTH_HEADER` env var). CI gate: `--ci` exits non-zero on any error.

**Walk the violations with the user, one by one — two resolutions each:**
- **Fix the backend** (default): the contract stays the target; the entry's
  JSON path + expected-vs-actual is the backend dev's TODO.
- **Accept the backend's shape**: `node scripts/validate.mjs accept <contract>
  --id <cb-…>` (or `--all`) — updates schema + examples to the observed shape,
  appends an audit note to the drift report. Acceptance is chosen by the user
  per violation — never inferred. Re-run validate afterwards; it must come back
  clean.

Frontend-side drift: point the FE base URL at the proxy during integration and
wrong-shaped *requests* are flagged too.

## SWAP (mock ↔ real, reversible, never silent)

```
node scripts/swap.mjs <repo> --list                 # find *_API_URL / NEXT_PUBLIC_API_* / VITE_API_* candidates
node scripts/swap.mjs <repo> --to <realURL> --yes   # flip (refuses if target unreachable)
node scripts/swap.mjs <repo> --revert --yes         # one-step swap back
```

Gate on a clean validation; if the drift report is stale (days old), offer a
smoke re-validate first. The script refuses to edit with zero or multiple
candidates (pass `--key`), refuses unreachable targets (`--skip-check` only
when reverting to a mock that is deliberately stopped), and keeps the previous
value as a `# contract-bridge:previous` comment in the same `.env`. Show the
user the candidate and get confirmation before running with `--yes`.

## Rules

- Skill dependencies live HERE (`package.json` in this directory). The consuming
  repo only ever receives `contracts/*.openapi.yaml` and drift reports.
- Never write auth tokens to disk, config, or reports.
- Never invent contract names, never overwrite contracts outside UPDATE, never
  swap without confirmation, never skip operations silently.
- Engine choice never leaks outside `scripts/engines/` — adding an engine means
  one new file there.
