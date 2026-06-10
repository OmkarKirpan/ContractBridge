# ContractBridge — `contract-bridge` Claude Code Skill

Date: 2026-06-10
Status: APPROVED (design)
Amended: 2026-06-10 — Mockoon CLI correction (verified); design-review
decisions folded in: two-directional drift resolution, UPDATE as a fourth mode,
build order reordered, name derivation resolved, and v1 additions (drift.json,
CI validate, request-side validation, named examples, provenance block, status
read-out, swap reachability check)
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
                                  drift report ──►  resolve each violation:
                                       │            fix backend (contract is truth)
                                       │            or accept → update contract
                                   swap FE base URL  (mock ↔ real, reversible)
```

The skill's real IP is the **extraction** (UI → contract) and the
**orchestration** (mode dispatch, drift report, reversible swap). Mocking and
validation lean on existing tools.

## Four modes (inferred, no manifest)

The single skill dispatches on repo state plus what the user says:

- **EXTRACT+MOCK** — a UI source is present and no contract exists for it →
  extract shapes → write `contracts/<name>.openapi.yaml` → start a mock server.
- **UPDATE** — a UI source and its contract both exist and the UI changed (or
  the user says "update") → re-extract → diff against the contract → show the
  delta → merge on confirm. The running mock follows the updated contract
  (Mockoon `--watch`; Prism restart).
- **VALIDATE** — a contract exists and the user points at a real endpoint (or
  says "validate") → diff real responses against the contract → write
  `contracts/<name>.drift.md` (plus machine-readable `.drift.json`) → offer
  per-violation resolution: fix the backend (default) or accept the backend's
  shape into the contract.
- **SWAP** — a contract exists and validation is clean (or the user says "swap")
  → confirm the real endpoint is reachable right now → flip the frontend's API
  base URL from mock to real, reversibly.
- **Ambiguous** → ask. Never guess on a destructive or outward-facing step.

Alongside the modes, a cheap **status read-out** answers "where am I in the
lifecycle?" on request: scan `contracts/`, health-check each contract's mock
port, read the frontend's base URL, and report. It is the same inference the
dispatch already performs, surfaced to the user.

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
- **Mockoon** — for teams who want the GUI. `mockoon-cli start --data <contract>`
  accepts an OpenAPI spec directly (the CLI converts internally; a separate
  `mockoon-cli import --input <spec> --output <env>` exists when an inspectable
  environment file is wanted). The conversion is lossy — not every OpenAPI
  feature has a Mockoon equivalent — which is the explicit reason Prism is the
  default and the higher-fidelity mock. Useful flags: `--port`, `--watch`
  (hot-reloads the mock when the contract file changes), and an admin API
  enabled by default that gives the adapter a health/status endpoint.

The skill detects which engine is installed; if both or neither, it asks. Adding
a third engine later means one new file under `scripts/engines/`. The fidelity
asymmetry stays inside the Mockoon adapter — the `start(contractPath)` interface
is identical for both. Both engines run as foreground processes (neither
daemonizes), so process management — backgrounding, pid/port bookkeeping, stale
detection — lives in the shared adapter layer, not per engine.

### Realistic mock data

Claude writes representative `examples` into the OpenAPI schemas based on field
semantics (a `price` reads like money, an `email` like an email, a list renders
several distinct rows). The engines serve those examples; faker-style generation
fills volume where a schema has no example. Embedded examples give control over
what the frontend sees; generation covers breadth.

Examples are *named*, not singular: each response carries a happy-path example
plus named variants for the states the UI has to handle (an `empty` list,
edge-case strings). Prism serves a specific variant on request (the
`Prefer: example=<name>` header; `exampleKey` programmatically), so the
frontend can exercise empty and edge states against the mock without touching
the contract.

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
  upstream: <realURL> })` — each call returns structured violations on
  `response.validations`, the cleanest source for the drift report.
- **CLI fallback:** `prism proxy <contract> <realURL>`, then read the
  `sl-violations` response header (a JSON array of `{ location, severity, code,
  message }`) off each proxied call.

Both paths are request-driven: Prism validates only the calls that flow through
it, and nothing enumerates the contract's operations automatically. The validate
script generates that traffic itself — see "Validation traffic" under pre-build
decisions for how parameter values are sourced.

It flags: missing required fields, type mismatches, unexpected extra fields, and
status-code mismatches. Output is two files: `contracts/<name>.drift.md`, one
entry per violation with the JSON path and expected-vs-actual values, so the
gap is readable and actionable; and `contracts/<name>.drift.json` — the same
violations serialized straight from the client's structured output — so CI can
gate on drift without parsing markdown.

Validation covers both sides of the seam:

- **Backend drift** — the validate script drives requests through the proxy and
  checks responses (`validateResponse: true`).
- **Frontend drift** — the same proxy with `validateRequest: true` validates
  whatever the frontend sends against the contract's parameters and bodies.
  Pointing the FE base URL at the proxy (instead of the mock) during
  integration catches the frontend sending the wrong shape, not just the
  backend returning one.

The validate script doubles as a non-interactive entry point: `validate --ci`
runs every reachable operation, writes both report files, and exits non-zero on
any Error-severity violation — backend teams can gate a pipeline on the
contract without Claude in the loop.

If the real endpoint requires auth, the skill asks for the token/headers before
calling it (in CI, via environment variables).

### Drift resolution (two-directional)

The contract is the default truth, but drift is not always a backend bug —
sometimes the backend's shape is the intended one and the contract is stale.
After writing the report, the skill walks the violations and offers two
resolution paths per entry:

- **Fix the backend** (default) — the contract stays as-is; the entry's JSON
  path and expected-vs-actual values are the backend dev's target.
- **Accept the backend** — the skill updates the contract's schema and
  `examples` to the observed shape and appends an "accepted" note to the drift
  report as an audit trail. The running mock follows the updated contract
  (Mockoon `--watch` picks it up; the Prism mock is restarted).

Acceptance is chosen interactively, per violation — never inferred. A re-run of
VALIDATE after acceptance must come back clean, and SWAP remains gated on a
clean validation either way. Without the accept path the contract goes stale
the first time the backend's shape wins an argument, and a stale contract gets
ignored.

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

The contract `<name>` derives route-first — the route is what the backend has
to match — falling back to the resource name, asking only on collision or when
neither can be inferred. Claude never invents a name. The HTML path is
implemented first because it needs no MCP.

Every extracted contract carries an `x-contract-bridge` extension block
recording its provenance: extraction source (file paths, Figma node id, or
screenshot hash), extraction date, and skill version. UPDATE reads it to know
what to re-extract from; humans read it to know where the contract came from.

## Swap (reversible, never silent)

1. Search common base-URL config locations: `.env*` keys matching `*_API_URL` /
   `NEXT_PUBLIC_API_*`, a config module, or an axios/fetch `baseURL`.
2. Show the candidate(s) found. Confirm with the user before editing.
3. Hit the real endpoint once before flipping — the last validation may be
   days old; never swap onto an unreachable URL. If the drift report is stale,
   offer a smoke re-validate first.
4. Flip mock ↔ real, keeping the other value recorded (e.g., commented in
   `.env`) so swap-back is one command.
5. If there are multiple or zero candidates, show what was found and confirm —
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
  status.<ext>             # lifecycle read-out: contracts, mock health, FE URL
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
  `validate` drift parsing, accept-drift contract update (observed shape merged
  into schema and `examples`), `validate --ci` exit codes, `swap` config edit.
- Integration: a known OpenAPI fixture plus a fake "real" server that
  intentionally drifts (missing field, wrong type, extra field, wrong status);
  assert the drift report catches each violation, and that a wrong-shaped
  request through the proxy is caught (`validateRequest`).

## Build order (one spec, sequenced — each step shippable)

1. **EXTRACT+MOCK with the Prism adapter** — the vertical slice that delivers
   value on its own (HTML input first).
2. **VALIDATE / drift report** — proves the extract → mock → drift loop end to
   end before any engine breadth.
3. **Mockoon adapter** behind the same interface (a thin CLI wrapper; see
   Resolved).
4. **SWAP.**
5. **UPDATE** — re-extract → diff → merge into the existing contract.
6. **Figma + screenshot extraction polish.**

## Distribution

Standalone skill directory. `install` symlinks it into
`~/.claude/skills/contract-bridge` for development. Packageable as a plugin later
for open-source distribution (the brand/OSS angle from the original notes).

## Success criteria

- From an existing HTML/component file with no backend, one invocation produces a
  committed OpenAPI contract and a running mock the frontend can call.
- Pointing the skill at a real endpoint that differs from the contract produces a
  drift report naming each specific violation, and each violation is resolvable
  either way — fix the backend, or accept the backend's shape into the contract
  in one step.
- Swap flips the frontend base URL and is reversible in one step.
- The mock engine can be Prism or Mockoon without changes outside
  `scripts/engines/`.
- `validate --ci` exits non-zero on drift, so a pipeline can gate on the
  contract without Claude in the loop.
- A named example variant (e.g., the empty-list state) is servable from the
  mock per-request without editing the contract.

## Pre-build decisions (design review, 2026-06-10)

Three gaps sit on the critical path of the success criteria and need a decision
before build step 1. Recommended resolutions inline. (A fourth — the missing
re-extraction mode — was resolved by promoting UPDATE to a full mode above.)

1. **Mock lifecycle.** Both engines run in the foreground (verified); nothing
   yet defines who owns the process after a skill invocation ends, how ports
   are chosen, or how a later invocation detects a running or stale mock
   without a manifest. Recommendation: derive a deterministic port per contract
   name, record the mock URL in the same `.env` comment the swap step already
   keeps for reversibility, and health-check the port before reporting
   lifecycle state (Mockoon's admin API; a plain request for Prism).
2. **Validation traffic.** Prism validates only requests that flow through it
   (verified — the programmatic client is request-driven). The validate script
   must walk the contract's operations and supply concrete parameter values,
   which the contract's invented examples cannot provide for the real backend.
   Recommendation: harvest ids from a parameter-free list endpoint when one
   exists, otherwise ask the user; report unreachable operations as "not
   validated" in the drift report — never silently skip them.
3. **Extraction scope.** Everything described derives read-side (GET) response
   shapes. Request bodies for forms, error responses, and pagination envelopes
   (bare array vs `{ data, total, page }`) are not inferable from rendered UI
   alone. Recommendation: declare v1 contracts read-only as an explicit
   non-goal, and have extraction ask one question when a list is detected:
   bare array or envelope?
Smaller items:

- The skill's Node dependencies live in the skill directory's own
  `package.json` — never installed into the consuming repo. The only thing the
  consuming repo receives stays `contracts/*.openapi.yaml` (+ drift reports).
- Auth tokens supplied for validation are held in memory only — never written
  to disk, config, or the drift report. In CI they arrive via environment
  variables.

## Open questions

- None. The contract-name derivation question is resolved route-first (see
  "Extraction per source"); the re-extraction question is resolved as the
  UPDATE mode.

## Resolved (verified via context7, 2026-06-10; Mockoon re-verified against the current CLI README)

- **Mockoon CLI runs an OpenAPI spec directly** — `mockoon-cli start --data
  <spec>.yaml` converts internally; `mockoon-cli import --input <spec> --output
  <env>` exists for explicit conversion. The conversion is lossy either way,
  which keeps Prism the default. No `@mockoon/commons` dependency is needed.
  (Corrects an earlier version of this section that claimed the CLI could not
  consume OpenAPI and required programmatic conversion.)
- **Prism mock/proxy syntax confirmed** — `prism mock [-d] [-p <port>] <spec>`
  and `prism proxy <spec> <upstream>` with violations on the `sl-violations`
  header (`{ location, severity, code, message }`); `--errors` upgrades
  violations to RFC 7807 problem+json responses. The programmatic client
  returns structured violations on `response.validations`.
- **Prism validation is request-driven.** Nothing in Prism enumerates and calls
  the contract's operations; the validate script generates the traffic itself
  (see "Validation traffic" under pre-build decisions).
- **Neither engine daemonizes.** `prism mock` and `mockoon-cli start` are
  foreground processes; backgrounding and pid/port bookkeeping are the skill's
  job. Mockoon's default-on admin API provides a health endpoint; Prism has no
  equivalent.
- **Script language: Node.** Both engines and the validator are Node packages
  (`@stoplight/prism-*`, `@mockoon/cli`), and Prism's programmatic client
  returns structured violations the drift report consumes directly. Shelling
  out would forfeit that.
