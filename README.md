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
npx skills add <owner>/ContractBridge      # from GitHub, once pushed
npx skills add /path/to/ContractBridge     # from a local checkout
```

Then, once, inside the installed skill directory:

```bash
node scripts/ensure-deps.mjs               # installs Prism/Mockoon into the skill's own node_modules
```

For development of the skill itself, `./install` symlinks this checkout into
`~/.claude/skills/contract-bridge`.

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
