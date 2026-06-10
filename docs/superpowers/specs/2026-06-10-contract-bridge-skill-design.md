# ContractBridge — `contract-bridge` Claude Code Skill

Date: 2026-06-10
Status: APPROVED (design)
Type: Claude Code skill (single skill, mode-inferred)

## Problem

Frontend devs block on backend readiness. When they finally integrate, what was
mocked rarely matches what the API actually returns, and the mismatch surfaces
late and by hand. The contract between the UI and the API is implicit — nobody
owns the seam, so drift is discovered at integration time instead of being
prevented.

## Goal

A single Claude Code skill, `contract-bridge`, that owns that seam end to end:
extract an explicit API contract from whatever representation of the UI exists,
serve a mock from it so the frontend can build immediately, and later validate
the real backend against the same contract and swap the frontend over to it.

The skill is the deliverable — not an MCP server, not a SaaS. The only durable
state is an OpenAPI file committed to the consuming repo. There is no shared
running server and no cross-process registry; the repo is the source of truth.

## Non-goals (v1)

- No hosted service, no multi-user backend, no web UI.
- No runtime traffic observation (synthesizing a contract from live network
  calls) — inputs are static UI representations only.
- No separate state/manifest file. Lifecycle state is inferred from what is on
  disk and what the frontend config points at.
- No contract-testing framework integration (Pact, etc.). Out of scope for v1.

## Users and trigger

One developer in a Claude Code session, playing either role:

- Frontend dev, today: "I built / designed this UI — get me a contract and a
  mock so I can develop against it."
- Frontend or backend dev, days later: "The real endpoint exists — does it match
  the contract, and swap me over if it does."

The most realistic trigger is **the UI already exists** and the contract must be
derived from it so the backend has a precise target to match.

## Shape

```
Figma / screenshot / HTML  ──►  OpenAPI contract  ──►  mock (Prism | Mockoon)
                                       │
                  real endpoint ──►  validate (OpenAPI response validator)
                                       │
                                  drift report
                                       │
                                   swap FE base URL  (mock ↔ real, reversible)
```

The skill's real IP is the **extraction** (UI → contract) and the
**orchestration** (mode dispatch, drift report, reversible swap). Mocking and
validation lean on existing tools.

## Three modes (inferred, no manifest)

The single skill dispatches on repo state plus what the user says:

- **EXTRACT+MOCK** — a UI source is present and no contract exists for it →
  extract shapes → write `contracts/<name>.openapi.yaml` → start a mock server.
- **VALIDATE** — a contract exists and the user points at a real endpoint (or
  says "validate") → diff real responses against the contract → write
  `contracts/<name>.drift.md`.
- **SWAP** — a contract exists and validation is clean (or the user says "swap")
  → flip the frontend's API base URL from mock to real, reversibly.
- **Ambiguous** → ask. Never guess on a destructive or outward-facing step.

Lifecycle state is read from disk (does the contract file exist?) and from the
frontend config (does the base URL point at the mock or the real endpoint?), not
from a manifest. This honors the "modes, not state file" decision.

## Mock engine abstraction

A thin adapter interface keeps the engine choice from leaking into the rest of
the skill:

```
start(contractPath) -> { url, stop() }
```

Two implementations:

- **Prism** (default) — CLI/CI-friendly, OpenAPI-native, no conversion step. The
  adapter runs `prism mock <contract>` (static, serves the spec's `examples`) or
  `prism mock -d <contract>` for dynamic data (JSON Schema Faker + `x-faker`
  annotations; clients can force it per-request with the `Prefer: dynamic=true`
  header). Verified against current Prism docs.
- **Mockoon** — for teams who want the GUI. `mockoon-cli` does **not** consume an
  OpenAPI spec directly; the current docs are explicit that the CLI runs Mockoon
  *environment* files (`mockoon-cli start -d env.json`). So the adapter first
  converts the OpenAPI contract to a Mockoon environment (via `@mockoon/commons`),
  then starts the CLI on that file. The conversion is lossy — not every OpenAPI
  feature has a Mockoon equivalent — which is the explicit reason Prism is the
  default and the higher-fidelity mock.

The skill detects which engine is installed; if both or neither, it asks. Adding
a third engine later means one new file under `scripts/engines/`. The conversion
asymmetry stays inside the Mockoon adapter — the `start(contractPath)` interface
is identical for both.

### Realistic mock data

Claude writes representative `examples` into the OpenAPI schemas based on field
semantics (a `price` reads like money, an `email` like an email, a list renders
several distinct rows). The engines serve those examples; faker-style generation
fills volume where a schema has no example. Embedded examples give control over
what the frontend sees; generation covers breadth.

## Validation (engine-independent)

Mockoon mocks but does not validate a live API against a spec, so validation is
**not** part of the mock-engine abstraction. The validate step uses a dedicated
OpenAPI response validator regardless of which mock engine was used:

- Default: Prism `proxy` against the real endpoint.
- Alternative: a standalone OpenAPI response validator library, if Prism is not
  desired in the consuming repo.

Two ways to drive Prism for this (verified against current docs):

- **Programmatic (preferred):** `getHttpOperationsFromSpec(contract)` +
  `createClientFromOperations(ops, { validateResponse: true, isProxy: true,
  upstream: <realURL> })` returns structured violations directly — the cleanest
  source for the drift report.
- **CLI fallback:** `prism proxy <contract> <realURL>`, then read the
  `sl-violations` response header (a JSON array of `{ location, severity, code,
  message }`) off each proxied call.

It flags: missing required fields, type mismatches, unexpected extra fields, and
status-code mismatches. Output is `contracts/<name>.drift.md`, one entry per
violation with the JSON path and expected-vs-actual values, so the gap is
readable and actionable.

If the real endpoint requires auth, the skill asks for the token/headers before
calling it.

## Extraction per source

All three paths converge on the same internal "shapes" handoff that
`scaffold` turns into OpenAPI 3.1.

- **Figma** (Figma MCP connected): `get_design_context`, `get_variable_defs`,
  `get_screenshot` → component structure, field labels, repeated items → arrays,
  variable types.
- **Screenshot** (no Figma needed): vision read → entities, fields, types,
  list-vs-detail layout.
- **HTML / component code** (the "FE already built" case): Read the files, infer
  the data the component renders — props, `.map()`ed arrays, interpolated fields
  — into a schema.

When the resource name or route cannot be inferred, Claude asks rather than
inventing one. The HTML path is implemented first because it needs no MCP.

## Swap (reversible, never silent)

1. Search common base-URL config locations: `.env*` keys matching `*_API_URL` /
   `NEXT_PUBLIC_API_*`, a config module, or an axios/fetch `baseURL`.
2. Show the candidate(s) found. Confirm with the user before editing.
3. Flip mock ↔ real, keeping the other value recorded (e.g., commented in
   `.env`) so swap-back is one command.
4. If there are multiple or zero candidates, show what was found and confirm —
   never edit blind.

## Repo / skill layout

The `ContractBridge` repo *is* the skill source:

```
SKILL.md                   # dispatch + fuzzy extraction prompt
scripts/
  scaffold.<ext>           # shapes -> OpenAPI 3.1 (build/merge)
  mock.<ext>               # mock-engine adapter dispatch
  validate.<ext>           # run validator vs real endpoint -> drift report
  swap.<ext>               # locate + flip FE API base URL (reversible)
  engines/
    prism.<ext>
    mockoon.<ext>
references/
  openapi-conventions.md   # how UI shapes map to OpenAPI 3.1
tests/
  fixtures/                # sample UI inputs; a drifting fake "real" server
install                    # symlink into ~/.claude/skills/ for dev
```

Consuming project receives: `contracts/<name>.openapi.yaml` and, on drift,
`contracts/<name>.drift.md`.

Runtime dependency: Node (Prism and Mockoon both need it).

## Error handling / edge cases

- No UI source found → ask which input to use.
- Figma MCP absent → fall back to screenshot or HTML.
- Node / Prism / Mockoon not installed → detect, offer the install command,
  degrade gracefully (e.g., still write the contract even if no engine runs).
- Real endpoint needs auth → ask for token/headers before validating.
- Multiple or zero base-URL candidates on swap → show and confirm, never edit
  blind.
- Mode genuinely ambiguous → ask.

## Testing

- Unit: `scaffold` (shapes → OpenAPI, and merge into an existing contract),
  `validate` drift parsing, `swap` config edit.
- Integration: a known OpenAPI fixture plus a fake "real" server that
  intentionally drifts (missing field, wrong type, extra field, wrong status);
  assert the drift report catches each violation.

## Build order (one spec, sequenced — each step shippable)

1. **EXTRACT+MOCK with the Prism adapter** — the vertical slice that delivers
   value on its own (HTML input first).
2. **Mockoon adapter** behind the same interface.
3. **VALIDATE / drift report.**
4. **SWAP.**
5. **Figma + screenshot extraction polish.**

## Distribution

Standalone skill directory. `install` symlinks it into
`~/.claude/skills/contract-bridge` for development. Packageable as a plugin later
for open-source distribution (the brand/OSS angle from the original notes).

## Success criteria

- From an existing HTML/component file with no backend, one invocation produces a
  committed OpenAPI contract and a running mock the frontend can call.
- Pointing the skill at a real endpoint that differs from the contract produces a
  drift report naming each specific violation.
- Swap flips the frontend base URL and is reversible in one step.
- The mock engine can be Prism or Mockoon without changes outside
  `scripts/engines/`.

## Open questions

- Default contract `<name>` derivation when extracting (resource name vs. route
  vs. ask).

## Resolved (verified via context7, 2026-06-10)

- **Mockoon CLI cannot run an OpenAPI spec directly.** The CLI runs Mockoon
  environment files; the adapter must convert OpenAPI → env via `@mockoon/commons`
  first, and the conversion is lossy. (Was an open question.)
- **Prism mock/proxy syntax confirmed** — `prism mock [-d] <spec>` and
  `prism proxy <spec> <upstream>` with violations on the `sl-violations` header,
  plus a programmatic client returning structured violations.
- **Script language: Node.** Both engines and the validator are Node packages
  (`@stoplight/prism-*`, `@mockoon/cli`, `@mockoon/commons`) with programmatic
  APIs the skill benefits from directly (structured Prism violations, the
  OpenAPI→env conversion). Shelling out would forfeit those.
