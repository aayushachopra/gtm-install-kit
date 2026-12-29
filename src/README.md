# Source layout

Grouped by business function. The main path is `runSignal` (`workflow/run.ts`) → `plan` (`fit/policy.ts`) → `score` (`fit/score.ts`) → `checkDraft` (`drafting/draft.ts`) → a person approves → `issueApproval` (`workflow/approval.ts`) → `execute` (`workflow/execute.ts`). [Architecture](../docs/ARCHITECTURE.md) covers the design, the threat model and the limits. `test/` mirrors this layout, and `test/boundaries.test.ts` enforces which module may call which.

| Folder | Responsibility | Modules |
|---|---|---|
| `news/` | Bring in signals and missing facts. Read only | `pull`, `research`, `sources/*` (Apollo, job boards, marketing opt-outs) |
| `fit/` | Load and validate rules, score, decide. No model | `rules`, `score`, `policy` |
| `drafting/` | Write a draft and check it against its evidence | `draft`, `numbers`, `agents`, `model` (the only module that calls a model) |
| `workflow/` | Run the main path, approvals and CRM writes | `run`, `facts`, `repeats`, `pause`, `queue`, `gate`, `approval`, `execute` (the only module here that writes to a CRM), `message`, `story`, `kit`, `store` (append-only history in SQLite) |
| `crm/` | CRM adapters behind one interface, with no update, delete or send | `types`, `index`, `local`, `hubspot`, `hubspot-api`, `salesforce`, `salesforce-api` |
| `screens/` | Approval pages and the signal webhook | `web`, `ui/*` |
| `setup/` | Install a customer, from interview to go-live | `compile`, `patterns`, `criteria`, `connections`, `verify`, `shadow`, `golive`, `handoff`, `status`, `guided` |
| `quality/` | Charter tests, model tests, misfires, usage | `evals`, `agent-evals`, `misfire`, `insights` |

Entry points: `cli.ts` (the `gtm` command) and `mcp.ts` (tools that look, score, propose and explain, and never approve or write).
