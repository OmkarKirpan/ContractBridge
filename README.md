# ContractBridge

`contract-bridge` is an [Agent Skill](https://agentskills.io) that owns the seam
between a UI and its API: it extracts an explicit OpenAPI contract from whatever
representation of the UI exists (HTML/components, Figma, screenshot), serves a
mock from it so the frontend can build immediately, later validates the real
backend against the same contract, and swaps the frontend over — reversibly.

The only durable state is `contracts/<name>.openapi.yaml` committed to the
consuming repo. See `SKILL.md` for the full mode reference and
`docs/superpowers/specs/` for the design spec.

## Install

Via the [skills CLI](https://github.com/vercel-labs/skills) — works for Claude
Code, Cursor, Codex, and 70+ other agents:

```bash
npx skills add OmkarKirpan/ContractBridge  # from GitHub
npx skills add /path/to/ContractBridge     # from a local checkout
```

Then, once, inside the installed skill directory:

```bash
node scripts/ensure-deps.mjs               # installs Prism/Mockoon into the skill's own node_modules
```

For development of the skill itself, `./install` symlinks this checkout into
`~/.claude/skills/contract-bridge`.

## Usage

`contract-bridge` is an Agent Skill: you describe the situation to your coding
agent in plain language and it dispatches to one of four modes. Each example
shows the prompt you'd give the agent and the script it runs underneath — which
you can also run yourself. Examples use a `products` resource and assume the
frontend lives at `../my-app`.

### 1. Mock an API from a UI with no backend yet — EXTRACT + MOCK

> *"The product list page is built but there's no backend — get me a mock API for it."*

The agent reads your component/HTML (or Figma, or a screenshot), infers the data
shapes into a `*.shapes.json` (format in `references/openapi-conventions.md`),
then scaffolds a contract and serves it:

```bash
# inferred shapes -> OpenAPI 3.1 contract, written into the consuming repo
node scripts/scaffold.mjs build products.shapes.json --out ../my-app/contracts

# serve a Prism mock (the default engine)
node scripts/mock.mjs start ../my-app/contracts/products.openapi.yaml
# → prism mock for products at http://127.0.0.1:4447   (port is deterministic per contract, 4010–4509)
```

Point the frontend's API base URL at that address and the UI is unblocked. The
mock serves the contract's own examples, and `Prefer` headers pick the variant:

```bash
curl http://127.0.0.1:4447/products                              # default example rows
curl -H 'Prefer: example=empty' http://127.0.0.1:4447/products   # the empty state
curl -H 'Prefer: dynamic=true'  http://127.0.0.1:4447/products   # faked data (or start the mock with --dynamic)
```

### 2. Re-sync the contract after the UI changes — UPDATE

> *"I added a `rating` field to the product card — update the contract."*

```bash
# show the delta first (no write)
node scripts/scaffold.mjs merge products.shapes.json --into ../my-app/contracts/products.openapi.yaml
# apply it, then reload the running mock
node scripts/scaffold.mjs merge products.shapes.json --into ../my-app/contracts/products.openapi.yaml --apply
node scripts/mock.mjs start ../my-app/contracts/products.openapi.yaml --restart
```

### 3. Check the real backend against the contract — VALIDATE

> *"The backend's live on staging — does it match what the UI expects?"*

```bash
node scripts/validate.mjs run ../my-app/contracts/products.openapi.yaml \
  --upstream https://staging.example.com/api \
  --header 'Authorization: Bearer $TOKEN'
# → writes products.drift.md (human) + products.drift.json (CI) next to the contract
```

Walk the drift report one violation at a time — either fix the backend, or
accept its actual shape into the contract:

```bash
node scripts/validate.mjs accept ../my-app/contracts/products.openapi.yaml --id cb-7f3a   # one violation
node scripts/validate.mjs accept ../my-app/contracts/products.openapi.yaml --all          # all of them
```

In CI, add `--ci` to `run` so it exits non-zero on any drift. Auth headers stay
in memory — never written to disk or the report (CI reads them from the
`CB_AUTH_HEADER` env var).

### 4. Switch the frontend from mock to real — SWAP

> *"Validation's clean — flip the app over to the real API."*

```bash
node scripts/swap.mjs ../my-app --list                             # show *_API_URL / NEXT_PUBLIC_API_* / VITE_API_* candidates
node scripts/swap.mjs ../my-app --to https://api.example.com --yes  # flip (refuses an unreachable target)
node scripts/swap.mjs ../my-app --revert --yes                      # one-step rollback to the previous value
```

### Where am I?

```bash
node scripts/status.mjs --repo ../my-app   # contracts on disk, mock health per port, where the FE base URL points
```

## Layout

```
SKILL.md                   # dispatch + extraction guidance (the skill entry point)
scripts/
  scaffold.mjs             # shapes -> OpenAPI 3.1 (build / merge)
  mock.mjs                 # mock-engine adapter dispatch (start/stop/health)
  validate.mjs             # validate real endpoint -> drift report; accept drift
  swap.mjs                 # flip FE API base URL mock<->real (reversible)
  status.mjs               # lifecycle read-out
  ensure-deps.mjs          # first-run dependency bootstrap
  engines/                 # prism (default) + mockoon adapters
references/
  openapi-conventions.md   # how UI shapes map to OpenAPI 3.1
tests/                     # unit + integration (npm test)
```

## Develop

```bash
npm install
npm test
```
