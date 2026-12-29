# For engineers

Everything the [README](../README.md) leaves out: what was tested and how, the commands, and how to install a customer.

## What has been tested

| | Result |
|---|---|
| Charter tests, no model | Fieldnote 113 of 113, Ridgeline 111 of 111, Larkspur 114 of 114. Every rule has at least one |
| Tests that call Claude Opus 5.6 | 40 of 40 runs for Fieldnote and for Ridgeline, 24 of 24 for Larkspur, all on 2026-12-27. Each case passed every run: [Fieldnote](../customers/fieldnote/evals/model-results.md), [Ridgeline](../customers/ridgeline/evals/model-results.md), [Larkspur](../customers/larkspur/evals/model-results.md) |
| Every safety guard, switched off one at a time | 83 guards, 83 caught by a test |
| Every page, in a real browser | 25 pages and states at two sizes. Passes the automated accessibility checks, and everything works with scripts off |
| Salesforce | **Verified live on 2026-12-28** by `gtm verify --source salesforce` on a real org: it read an account and its contact, created one task, and found it again by its marker. [Setup steps](SALESFORCE-SETUP.md) |
| HubSpot | **Verified live on 2026-12-28** by `gtm verify` on a real account: the CRM read a company and its contacts, created one task and found it again by its marker, and the email-preferences check answered. `gtm doctor` checks a customer's own account field by field |
| Apollo | **Verified live on 2026-12-28** by `gtm verify --source apollo`: one company lookup, which cost 1 credit and returned 1 mapped fact. Its job postings call has contract tests against the documented API |
| Job boards: Greenhouse, Lever, Ashby | **Verified live on 2026-12-28** by `gtm verify --source jobs`, which read each vendor's own public board: 23, 10 and 57 postings, every one with a publish date. No key is needed |
| The four agents, on their own cases | Researcher 17 of 17, reviewer 10 of 10, compiler 8 of 8, writer 10 of 10 cases passed every run. See [Four agents, no tools](#four-agents-no-tools) |
| n8n example | Run on n8n 2.50.20. The kit accepted the signed signal |

## The six jobs

| Job | Start here |
|---|---|
| 1. Install | `gtm doctor` and `gtm verify` |
| 2. Rules as code | [A customer's Agent Charter](../customers/larkspur/charter.yaml), and `gtm eval --coverage` |
| 3. Lead install sessions | `gtm shadow`, `gtm go-live` and `gtm status` |
| 4. Fix in production | [What broke, and the test that now catches it](../MISFIRES.md) |
| 5. Build for reuse | [The install skill](../plugin/skills/install-customer/SKILL.md) and an [n8n example](../examples/n8n/README.md) |
| 6. The record | [A customer's daily guide](../customers/larkspur/handoff/daily-guide.md) and [acceptance report](../customers/larkspur/handoff/acceptance.md) |

[What each one covers, and how far it is proven](COVERAGE.md).

## Set up

```
corepack enable && pnpm install
pnpm check                          # types and tests
pnpm gtm eval ridgeline             # charter tests
pnpm gtm eval ridgeline --model claude-code --runs 5
```

`pnpm sabotage` and `pnpm ui-check` run the slower checks. `pnpm ui-check` needs Chrome: set `CHROME` to its path if it is not `google-chrome`. `pnpm gtm help` lists every command. Drafts come from the play's own wording unless you add `--writer claude-code` (uses your signed-in Claude Code) or `--writer api`:

```
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

The default model, `claude-opus-5-6`, requires 30-day data retention. Change `model` in `customer.yaml` to use another.

## Install a customer

In Claude Code, add the plugin, open the folder you want to work in, and run `/gtm-install-kit:install-customer`. It interviews the sales leader and fills in the folder:

```
/plugin install gtm-install-kit --marketplace aayushachopra/gtm-install-kit
```

Or by hand: start with `pnpm gtm init <customer>`, and `pnpm gtm status <customer>` says what comes next. Claude can also use five MCP tools to look, score, propose and explain. None of them approves or writes.

**HubSpot:** create a service key under Development > Keys > Service keys, in a test account first. Put it in `.env`, set `crm` in `customer.yaml`, and run `doctor`. It names each missing field or scope and how to fix it. `gtm verify` then proves the connection with one task, and refuses a real account unless its owner clears it by id.

**Signals:** `gtm serve` accepts `POST /<customer>/signals`. Sign `timestamp.body` with HMAC-SHA256 and send `x-gtm-timestamp` and `x-gtm-signature`. Or run `gtm pull` on a schedule.

**Salesforce:** follow [the setup steps](SALESFORCE-SETUP.md) once: an app with the client credentials flow, three values in `.env`, one marker field. `doctor` checks every field against the org before anything is written.

**Job boards:** map each watched account to its own Greenhouse, Lever or Ashby board under `sources.job_boards` in `customer.yaml`. A person confirms each mapping. `gtm pull` asks a mapped board first and only asks Apollo about the rest, which saves credits. A job with no publish date makes no signal.

**Missing facts:** when an account is stuck because the CRM lacks a fact, `gtm research <customer> --writer claude-code` reads that company's job postings and proposes the fact with the sentence that states it. `gtm fact accept` or `gtm fact reject` is a named person's decision.

**A sales method:** a play can say what every email must cite (`must_cite`), name the titles that hold the budget (`budget_owner`) and carry the seller's own next steps (`follow_up`). The approver sees them before the button, and they are written into the one approved task.

## Four agents, no tools

Every model call runs under a written charter in [`charters/`](../charters). There are four: the rules compiler, the writer, the reviewer and the researcher. None has a tool, a file or a key. Each is handed a small piece of JSON and returns JSON that code checks. `pnpm gtm agents` lists and checks the charters.

Each agent has its own cases, graded by code, with a real model:

| Agent | Result | Model and date |
|---|---|---|
| researcher | [17 of 17 cases passed every run](../charters/evals/results/researcher.md) | claude-opus-5-6 through Claude Code, 2026-12-28 |
| reviewer | [10 of 10 cases passed every run](../charters/evals/results/reviewer.md) | claude-opus-5-6 through Claude Code, 2026-12-28 |
| compiler | [8 of 8 cases passed every run](../charters/evals/results/compiler.md) | claude-opus-5-6 through Claude Code, 2026-12-28 |
| writer | [10 of 10 cases passed every run](../charters/evals/results/writer.md) | claude-opus-5-6 through Claude Code, 2026-12-28 |

Every case and every run is on its results page. [What a charter is, and every refusal](AGENTS.md).

## How it works

The model writes drafts and proposes rules. Ordinary code decides what is allowed. A person approves the exact text. One function can write to the CRM, and it asks every question again first. [Architecture, threat model and limits](ARCHITECTURE.md). [Decisions](../DECISIONS.md).
