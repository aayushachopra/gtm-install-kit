# Architecture

## One signal, start to finish

1. **Receive.** Validate it, check the pause switch, refuse repeats (`workflow/engine.ts`, `runSignal`).
2. **Decide.** Look up the account. Fill a missing fact from one a person accepted, or from the data provider, never over a CRM value. Check do-not-contact, disqualifiers, freshness, score, play and contact (`fit/policy.ts`, `fit/score.ts`). No model has run yet.
3. **Draft.** A template or Claude writes paragraphs, each citing evidence ids (`draft.ts`, `agents.ts` and `model.ts` in `drafting/`).
4. **Check.** Code checks numbers, claims, sources, length, banned phrases, links and hidden characters, and what the play says every email must cite. With a model writer, a second model call looks for facts the evidence does not support. It can object but cannot approve.
5. **Ask.** The draft waits on the approval page (`screens/web.ts`).
6. **Approve.** `issueApproval` ties a named person to a hash of the exact text, the target and the rules version.
7. **Write.** `execute` reads the CRM again, repeats every check, spends the approval and writes. It is the only function that writes.
8. **Remember.** Each step adds an event. `gtm explain` reads them back.

## Who may do what

| Module | Job | May not |
|---|---|---|
| `rules` | Load the customer folder. Only confirmed rules reach the engine | Assume a default when a limit is missing |
| `patterns`, `compile` | Count deals, check quotes, propose rules | Confirm a rule |
| `policy`, `score` | Decide | Use a model, a file or the network |
| `criteria` | Hold what was agreed before the build | Let a build start unsigned, or count a charter that outgrew it |
| `shadow`, `golive` | Grades, planted drafts, the go-live bar, rollback | Approve a draft or write to a CRM |
| `misfire` | Freeze a wrong decision as a test | Close it while the test fails |
| `status` | Say where an install stands | Change anything |
| `news/sources/*` | Read unsubscribes, company facts and job postings. `jobboards` reads Greenhouse, Lever and Ashby with no key | Write anywhere, replace a CRM value, guess which board belongs to an account, or use an edit date as a posting date |
| `research` | Ask the researcher about a stuck account, check every answer against the posting, record proposals, and record a person's accept or reject | Use a fact nobody accepted, or write to a CRM |
| `pull` | Hand new signals to the engine | Skip a check |
| `verify` | Prove a connection | Run on a real account its owner has not cleared by id, or create more than one task |
| `screens/ui/*` | Draw the pages | Change anything |
| `model` | The only file that talks to a model | Offer it a tool or a credential |
| `agents` | The only file that asks a model anything. Holds each call to its charter | Hand an agent a key its charter does not list, or more text than it allows |
| `engine` | The path above | |
| `crm/*` | Read records, create a task or note. HubSpot, Salesforce, or a file for the samples | Update, delete or send |
| `store` | SQLite | Change an event |
| `cli`, `web`, `mcp`, `guided` | Pass requests to the engine | Decide anything |

`test/boundaries.test.ts` reads the source and fails if these stop being true.

## Where signals come from

`gtm pull` looks at each watched account. If a person mapped it to a job board, the board is asked. Otherwise the data provider is asked, if it is set up for hiring. A board is read once for each pull, with no retries and a 25 MB limit. A posting needs a publish date to become a signal. Another tool can also push a signed signal to the webhook.

## The research path

1. A run stops with `NEEDS_RESEARCH` when the score could pass but the CRM is missing a fact.
2. `gtm research` takes those runs, turns each missing number or named thing into a question, and reads up to five of the account's own postings. Yes-or-no facts are not asked.
3. The researcher answers with a quote. Code keeps an answer only if the quote is in the posting word for word and states the answer.
4. Each survivor is a `fact_proposed` event. It changes nothing.
5. A named approver accepts or rejects it. `fact_accepted` is the only event the engine reads.
6. The same signal can then run again. The draft it makes still needs its own approval.

## What a play can carry

Three optional fields in `plays.yaml`. A play with none of them behaves as before.

- `must_cite`: what every email must point at. `signal` is why now, `claim` is why us, `crm` is why they should care. A draft or an edit that drops one is refused.
- `budget_owner`: titles, in order. The first other contact who holds one is shown to the approver. It never changes who the draft goes to.
- `follow_up`: up to six steps a person wrote, each with a day and a channel. The rules loader refuses a step with a link, an email address or hidden characters.

The follow-up plan and the budget owner are part of the payload, so the approval hash covers them. The approval page shows them before the button, and `execute` writes them into the one approved task. Nothing here is sent for anyone.

## Three modes

A customer is on `sample` data, in `shadow` or in `approval`. The mode is read from the event log, so nobody can change it by editing a file. In shadow, `issueApproval` and `execute` both refuse. Going live needs the signed bar to pass. Rolling back takes one command and cancels waiting approvals.

## MCP servers

The kit's own server can look, score, propose and explain. HubSpot's remote server is for the installer, to look up property names. **The agent never gets it.** It acts as the person who signed in and can create tasks and notes, so it would go around the approval step. A test checks that the plugin declares only the kit's server.

## Data

YAML holds what the customer owns: rules, each with an id, plain words, sources, status, and who confirmed it. SQLite holds what happened: `signals`, `runs`, `drafts`, `approvals`, `executions`, `events`.

- An edit makes a new draft version, which needs its own approval.
- `executions` has one row per run and action, so a second write has nowhere to go.
- Each write carries a unique marker. If the CRM times out, the kit looks for the marker and never writes again blindly.
- Triggers refuse changes to `events`, and each event includes the hash of the one before.

## Threat model

| Threat | What stops it |
|---|---|
| A job posting carries orders for the AI | The researcher has no tools, and its answer is used only if its quote is in the posting word for word, states the answer, and does not read like orders. A person then accepts or rejects it |
| A signal or CRM note carries orders for the AI | The model has no tools and its output is only text to check. A person reads it. A word filter also catches obvious cases, but the design does not rely on it |
| The model invents a fact | Every number must match its cited source, with its unit. Statements about results need an approved claim. The second model check looks for the rest |
| Someone approves one thing and another is written | The approval is tied to a hash of the text, the target and the rules |
| Two clicks, two programs, or a retry | An approval can be spent once, inside a database transaction |
| Things change between draft and approval | Every check runs again on fresh CRM data |
| Another website uses the page through your browser | It listens on localhost only, checks the host name and needs a page token |
| Claude approves its own work | MCP has no such tool, and the agent is not an approver |

## Limits

- **The page has no sign-in.** You pick your name from a list. It is for one trusted computer. Anyone, or any agent, with a terminal on that computer could approve in someone's name.
- **A real source can still be stretched.** Code checks numbers and sources, not meaning. The second model check helps and can be wrong. The approver sees the source beside each line for this reason. Template drafts skip the second check, because a person confirmed their wording.
- **The hash chain shows tampering inside the record.** It cannot show that someone replaced the whole file or cut entries off the end.
- **Hand edits to a confirmed rule stay confirmed.** Use `gtm confirm --edit`, which records who did it, or review the file in git.
- **Fifteen deals is very few.** The report scores each deal again with rules built from the other 14. That is fairer than testing on the same deals, but the founder wrote the rules knowing all 15.
- **The sample patterns were planted.** The data is made up, so the unspoken rules were put there for the kit to find.
- **One task for each run.** `executions` has one row per run and action, so a follow-up plan is text inside the one task, not one dated task for each step.
- **Salesforce account notes are not read.** Salesforce has three note systems and none is one call.
- **Ashby reports when a posting was last published.** A job that was taken down and put back can look new.
- **SQLite support in Node 22 is marked experimental.** It sits behind `workflow/store.ts`.
