# Architecture

The kit turns a buying signal into a CRM task that a named person approved. A model may write the words. Ordinary code makes every decision, and one function does every write.

**Contents:** [Design rules](#design-rules) · [One signal, start to finish](#one-signal-start-to-finish) · [Inside the workflow](#inside-the-workflow) · [Run states](#run-states) · [The decision](#the-decision) · [The draft check](#the-draft-check) · [Approval and the write](#approval-and-the-write) · [One recorded run](#one-recorded-run) · [Who may do what](#who-may-do-what) · [Where signals come from](#where-signals-come-from) · [The research path](#the-research-path) · [What a play can carry](#what-a-play-can-carry) · [Three modes](#three-modes) · [CRM adapters](#crm-adapters) · [Model calls](#model-calls) · [MCP servers](#mcp-servers) · [Data](#data) · [When something fails](#when-something-fails) · [Threat model](#threat-model) · [How the design is tested](#how-the-design-is-tested) · [Where to make a change](#where-to-make-a-change) · [Limits](#limits)

## Design rules

Everything below follows from seven rules.

1. **The model writes and code decides.** A prompt can be talked out of a rule. A tested function cannot.
2. **One function writes to a customer's CRM.** `execute` in `workflow/execute.ts` is the only path from an approved draft to a record. `gtm verify` is the one exception, and it is described under [CRM adapters](#crm-adapters).
3. **Unknown is a third answer.** A blank CRM field is neither yes nor no. An unanswered opt-out question stops the run.
4. **An approval covers exact content.** It names one draft, one text, one account and one version of the rules. Change any of them and it is void.
5. **Everything is asked twice.** The checks that ran before the draft run again on fresh CRM data before the write.
6. **An uncertain write is never repeated.** The kit looks for it instead.
7. **The customer owns the rules.** They live in YAML, each with a source and the name of whoever confirmed it. No customer is named in `src/`.

The reasons behind these, and the options that were turned down, are in [DECISIONS.md](../DECISIONS.md).

## One signal, start to finish

```mermaid
flowchart TD
    S[Signal: webhook, pull, page, file or MCP] --> R[Receive: pause switch, repeats]
    R --> L[Look up the account, fill gaps]
    L --> P[Decide: plan and score, no model]
    P -->|a check fails| X[Left alone or blocked, with a code]
    P -->|passes| W[Draft: template or model]
    W --> C[Check the draft in code]
    C -->|a problem| X
    C -->|clean| Q[Wait for a person]
    Q -->|reject| N[Rejected, with a reason]
    Q -->|edit| E[New version, checked again]
    E --> Q
    Q -->|approve| A[issueApproval]
    A --> V[execute: read the CRM again, repeat every check]
    V -->|a check fails| F[Refused, nothing written]
    V -->|passes| T[One CRM task]
```

1. **Receive.** Validate it, check the pause switch, refuse repeats (`runSignal` in `workflow/run.ts`). The repeat check and the insert share one transaction, so two copies arriving together cannot both start. Signal text that reads like orders to an AI is stopped here, before the CRM is asked anything.
2. **Decide.** Look up the account. Fill a missing fact from one a person accepted, or from the data provider, never over a CRM value. Check do-not-contact, disqualifiers, freshness, score, play and contact (`fit/policy.ts`, `fit/score.ts`). Ask the marketing tool whether the chosen contact has unsubscribed. If so, mark that contact and decide again until someone is reachable or nobody is left. No model has run yet.
3. **Draft.** A template or Claude writes paragraphs, each citing evidence ids (`draft.ts`, `agents.ts` and `model.ts` in `drafting/`). The evidence list is built once, by code, and stored with the draft.
4. **Check.** Code checks numbers, claims, sources, length, banned phrases, links and hidden characters, and what the play says every email must cite. With a model writer, a second model call looks for facts the evidence does not support. It can object but cannot approve. It runs only on a draft that already passed the code checks, so a bad draft costs one call and not two.
5. **Ask.** The draft waits on the approval page (`screens/web.ts`), highest priority first. Priority is the score multiplied by the weight of the signal rule.
6. **Approve.** `issueApproval` in `workflow/approval.ts` ties a named person to a hash of the exact text, the target and the rules version.
7. **Write.** `execute` in `workflow/execute.ts` reads the CRM again, repeats every check, spends the approval and writes. In the engine, it is the only function that writes.
8. **Remember.** Each step adds an event. `gtm explain` reads them back. `gtm explain --technical` adds the codes, hashes, approvals and write markers.

## Inside the workflow

`workflow/` runs the main path. This page calls the folder "the engine". Each file has one job, and none of them import each other in a circle.

```mermaid
flowchart LR
    run[run: signal in, draft out] --> pause
    run --> facts
    run --> repeats
    approval[approval: a person decides] --> gate
    approval --> execute[execute: the CRM write]
    execute --> gate
    execute --> repeats
    execute --> message
    gate --> pause
    gate --> queue
    gate --> repeats
    pause --> repeats
    repeats --> queue
```

| File | Job | Main functions |
|---|---|---|
| `run` | Receive a signal, decide, draft, check, and leave the draft waiting | `runSignal`, `redraft`, `askPermission` |
| `facts` | Fill what the CRM does not say, from accepted facts and then the data provider | `fillGaps` |
| `repeats` | Say whether a signal or an account was already worked | `duplicate`, `recentTouch` |
| `pause` | The pause switch, and the news that arrives while it is on | `setPaused`, `missedWhilePaused` |
| `queue` | List the drafts waiting for a person, and say when one has expired | `pending`, `draftExpired` |
| `gate` | Ask what must hold before anyone can decide, and record a refusal | `decidable`, `refuse` |
| `approval` | A person's decision: approve, reject or edit | `issueApproval`, `approve`, `reject`, `edit` |
| `execute` | Check everything again, write to the CRM, and look for a lost write | `execute`, `resolve` |
| `message` | The wording a person and the CRM task see | `bodyText`, `afterEmail` |
| `story` | Read a run back from the history | `explain`, `explainTechnical` |
| `store` | The history in SQLite | `Store`, `hash` |
| `kit` | What every file above is handed: rules, history, CRM, writer and clock | `openKit` |

The diagram leaves out `kit` and `store`, which nearly every file uses, and `story`, which uses only those two.

The split follows who may act. Deciding (`approval`) and writing (`execute`) are separate files, so a test can hold that `approval` never touches a CRM and that `execute` is reached only through it. `gate` is separate because approving, rejecting, editing and writing must all ask the same questions. Everything arrives through `kit`, so a test can swap in a CRM held in memory, a fixed clock or a broken writer.

## Run states

A run is one attempt to work one signal. Its status is always one of ten values.

```mermaid
stateDiagram-v2
    [*] --> started
    started --> skipped
    started --> blocked
    started --> failed
    started --> waiting
    waiting --> rejected
    waiting --> blocked: refused on fresh CRM data
    waiting --> executing: approval spent
    executing --> done
    executing --> write_failed: the CRM said no
    executing --> write_unknown: no clear answer
    write_failed --> executing: approved again
    write_failed --> rejected
    write_failed --> blocked: refused on fresh CRM data
    write_unknown --> done: gtm resolve found it
    write_unknown --> write_failed: gtm resolve did not
```

| Status | Meaning |
|---|---|
| `skipped` | Left alone: a poor fit, old news, a missing fact, or nobody to write to |
| `blocked` | A rule or a safety check said no |
| `failed` | The CRM or the model did not answer, or the kit hit a bug |
| `waiting` | A draft is ready for a person |
| `executing` | An approval was spent and the write is under way. If the process dies here, `gtm resolve` settles it |
| `write_failed` | The CRM refused, so nothing was written for that step. It can be approved again. A draft in this state can also be rejected, unless part of it was already written |
| `write_unknown` | The write may or may not exist. It is never repeated blindly |

**Working a signal again.** A signal id is refused if it was already decided, is waiting, or started less than ten minutes ago. It may run again when the reason it stopped can change: `NEEDS_RESEARCH`, `NO_CRM_RECORD`, `NO_CONTACT`, `RECENT_TOUCH`, `PAUSED` or `OPTOUT_UNKNOWN`. It may also run again after a failure, once a waiting draft has expired, or after the rules change if it was skipped or blocked. The same id with different content is always refused.

**Pausing.** One command or button stops new drafts and all approvals. News that arrives during a pause is kept once as a blocked run, so nobody loses it. It is not looked up or drafted.

## The decision

`plan` is a pure function. It is given the rules, the signal, the account and the time, and returns a plan or a stop. It opens no file and makes no request, so every branch can be tested. The first check that fails ends it.

| Order | Question | If not |
|---|---|---|
| 1 | Does the charter let the agent score and draft? | `FORBIDDEN_ACTION` |
| 2 | Is the account in the CRM? | `NO_CRM_RECORD` |
| 3 | Is it free of do-not-contact marks, and off the never-contact list? | `DO_NOT_CONTACT` |
| 4 | Is it clear of every disqualifier? | `DISQUALIFIED` |
| 5 | Does a confirmed rule cover this kind of news? | `UNKNOWN_SIGNAL` |
| 6 | Is the date possible, and recent enough for that rule? | `BAD_SIGNAL_DATE`, `STALE_SIGNAL` |
| 7 | Does it score high enough? | `POOR_FIT`, `NEEDS_RESEARCH` |
| 8 | Is there a confirmed play for this news? | `NO_PLAY` |
| 9 | Is there a contact who holds one of the play's titles and can be written to? | `NO_CONTACT` |
| 10 | Does the charter allow any CRM write, with approval? | `FORBIDDEN_ACTION` |

After the plan, the engine asks one more question: was this account contacted too recently, or does it already have a draft waiting? If so, the run ends as `RECENT_TOUCH`.

**Scoring** is a weighted checklist. Each confirmed rule has a condition and a weight. A condition uses one of five operators: `is`, `in`, `between`, `at_most` and `at_least`. The result for each rule is met, not met or unknown.

```
percent = points met × 100 ÷ all points
best    = (points met + points unknown) × 100 ÷ all points
```

- `percent` at or above `work_at`: work the account.
- `percent` below it, `best` at or above it: a missing fact could change the answer, so the run stops as `NEEDS_RESEARCH`.
- `best` below it: leave the account alone.

River Test Labs, in the Fieldnote sample, has 50 of 100 points and needs 70. Two facts worth 50 points are missing, so its best is 100 and the kit asks for research. Apex Roofing has 25, nothing is missing, and it is left alone. The comparison is done in whole numbers, so rounding for display cannot change it. Only a definite match disqualifies. An unknown never does.

**Choosing the contact.** Titles in a play are in order of preference, and the first reachable match wins. An opt-out belongs to the email address, not the record: if two records share an address and one opted out, neither is used. A contact with a one-word name is passed over, because that word may be a surname or an email address.

**Domains** are read one way everywhere. `https://www.Example.com/about` in a signal, a CRM field or the never-contact list all mean `example.com`. A never-contact entry also covers everything under it.

## The draft check

`checkDraft` does not know who wrote the draft. A template, a model, Claude over MCP and a person using Edit all get the same checks, and it returns every problem, not only the first.

**Evidence.** Before anything is written, `evidenceFor` lists what may be cited:

| Id | What it holds |
|---|---|
| `signal` | The news |
| `us` | The customer's own one-line description |
| `crm:<field>` | One fact about the account, with where it came from |
| `crm:contact` | The contact's name and title |
| `note:1` to `note:5` | CRM notes, up to 400 characters each. A note that reads like orders to an AI is left out |
| `claim:<id>` | A result the customer approved, with its source |
| `name:company` | The account's name, only when it holds a number. It backs nothing |

**Numbers.** Each paragraph is read for numbers, as digits or as words, including fractions, ratios, "doubled" and "tenfold". A number passes only if the evidence cited beside it, the play's offers or the play's own confirmed wording holds the same number with a matching unit. "30 minutes" does not back "30%". A bare CRM value can back "110 inspectors" but not "110%" or "$110".

**Claims.** Words that state a result, such as "our clients" or "we reduced", need an approved claim cited in the same paragraph. Naming a past customer needs cited evidence that names them.

**Names with numbers.** "Route 66 Foods" is allowed, because the name carries on after its number and does not read as an amount. "Area 51" and "3M" cannot be told apart from a claimed number, so the run stops as `NAME_HAS_NUMBER` and says so.

**What the person reads.** Characters that display as nothing are refused, because they could carry words the approver never saw. Links and email addresses are refused as well.

[Every refusal code is listed in AGENTS.md](AGENTS.md#what-code-refuses).

## Approval and the write

Approval has two phases. The page calls both, one straight after the other. They stay separate so that each can be tested alone, and so an approval issued a moment before something changed is still caught.

**Phase one, `issueApproval`.** It writes nothing to the CRM. `decidable` asks, in this order: does the draft exist, is the agent paused, is it in shadow, was the draft planted, is this person an approver, is the draft still open, is the text on the screen the text in the store, and are the rules unchanged and the draft unexpired? The same gate guards reject and edit. A yes creates an approval that holds:

| Field | Purpose |
|---|---|
| `draft_id`, `payload_hash` | The exact version and its content |
| `rules_hash` | The rules it was judged under |
| `target` | The CRM id of the account |
| `approver` | A name from the customer's approver list |
| `expires_at` | Set by the `approval_expires_minutes` limit |
| `spent_at` | Empty until used, then set once |

The payload hash is SHA-256 over the account, the contact, the play, the kinds of write, the subject, every paragraph with its citations, the evidence text, the follow-up steps and the budget owner. The rules hash covers `customer.yaml`, `icp.yaml`, `signals.yaml`, `plays.yaml` and `charter.yaml`, so editing any of the five voids every waiting draft and unused approval.

**Phase two, `execute`.**

1. Read the account from the CRM again, and ask the marketing tool about the contact again.
2. Open one database transaction.
3. Check the approval: it exists, is unspent, matches the draft, the account and the rules, and has not expired.
4. Run `decidable` again.
5. Check the fresh CRM data: same account, same contact, same email address, no opt-out. Run `plan` and the recent-contact check again.
6. Check the daily write limit, counted by the customer's own calendar day.
7. Spend the approval. The update succeeds for exactly one caller.
8. Record each planned write as `started`, with its marker. Commit.
9. Call the CRM. Record the answer as `done`, `failed` or `unknown`.

The record is made before the call. If the process stops between the two, there is a marker to look for.

**When fresh CRM data says no,** the draft is closed and the refusal is recorded with the name of the person who tried. It stays open if the reason could change, or if part of it is already in the CRM.

**Finding a lost write.** Every write carries a random marker such as `[gtm-kit d745b337c0c5aa0be6b5]`, in the text and in a dedicated field. `gtm resolve` searches the CRM for it. If it is there, the run is done. If not, the draft can be approved again. It refuses to look for the first two minutes, because the write may still be on its way.

The task is due at the next moment inside the customer's business hours, in their timezone.

## One recorded run

Signal `F01` from the Fieldnote samples, approved by Eli Brandt, then approved a second time. The first block is `gtm explain`, with the times left off.

```
Signal: Cedar Water Services is hiring 12 field inspectors (Job board, seen 2026-12-23).
Looked up Cedar Water Services.
Scored 100 of 100 (100 of 100 points, needs 70). Met: A regulator reads their inspection reports; 40 to 500 inspectors; Still on paper or spreadsheets; Someone's job is field operations; Crews in two or more states.
Play: Hiring field inspectors. Contact: Nina Shah, Director of Field Operations.
Draft written from the play's own wording. Every check passed. Waiting for a person.
Eli Brandt approved version 1 of the draft.
Written to the CRM: task-1. No email was sent.
A decision was refused: this draft is already done. Nothing was written.
```

The start of `gtm explain --technical` for the same run:

```
run d456a2ce0d  signal F01  status done  rules 0408373b365c
draft v1  c6efa4317666  by template
approval 634f77f7b6  draft c6efa4317666  rules 0408373b365c  by Eli Brandt  used 2026-12-29T19:28:38.518Z
write create_task  done  record task-1  marker [gtm-kit d745b337c0c5aa0be6b5]
```

The approval and the draft carry the same content hash, and the approval and the run carry the same rules hash. That match is what `execute` checks. The second approval was refused, so there is one task.

## Who may do what

| Module | Job | May not |
|---|---|---|
| `rules` | Load the customer folder. Only confirmed rules reach the engine | Assume a default when a limit is missing |
| `patterns`, `compile` | Count deals, check quotes, propose rules | Confirm a rule |
| `policy`, `score` | Decide | Use a model, a file or the network |
| `draft`, `numbers` | Build the evidence, fill templates, check every draft | Approve a draft |
| `criteria` | Hold what was agreed before the build | Let a build start unsigned, or count a charter that outgrew it |
| `shadow`, `golive` | Grades, planted drafts, the go-live bar, rollback | Approve a draft or write to a CRM |
| `misfire` | Freeze a wrong decision as a test | Close it while the test fails |
| `status` | Say where an install stands | Change anything |
| `news/sources/*` | Read unsubscribes, company facts and job postings. `jobboards` reads Greenhouse, Lever and Ashby with no key | Write anywhere, replace a CRM value, guess which board belongs to an account, or use an edit date as a posting date |
| `research` | Ask the researcher about a stuck account, check every answer against the posting, record proposals, and record a person's accept or reject | Use a fact nobody accepted, or write to a CRM |
| `pull` | Hand new signals to the engine | Skip a check |
| `connections` | Say what each connection is for, and how far it is proven | Call one "verified live" without a live check |
| `verify` | Prove a connection | Run on a real account its owner has not cleared by id, or create more than one task |
| `screens/ui/*` | Draw the pages | Change anything |
| `model` | The only file that talks to a model | Offer it a tool or a credential |
| `agents` | The only file that asks a model anything. Holds each call to its charter | Hand an agent a key its charter does not list, or more text than it allows |
| `run` | Take a signal to a checked draft | Approve a draft or write to a CRM |
| `approval` | Record a person's decision | Touch a CRM |
| `execute` | Write what was approved, once | Write without a spent approval, or repeat an uncertain write |
| `gate`, `queue`, `repeats`, `pause`, `facts` | Answer the engine's questions | Write to a CRM |
| `message`, `story` | Word a draft, tell the story of a run | Change anything |
| `crm/*` | Read records, create a task or note. HubSpot, Salesforce, or a file for the samples | Update, delete or send |
| `store` | SQLite | Change an event |
| `cli`, `web`, `mcp`, `guided` | Pass requests to the engine | Decide anything |

`test/boundaries.test.ts` reads the source and fails if the main lines in this table stop being true. It is listed under [How the design is tested](#how-the-design-is-tested).

## Where signals come from

A signal has an id, a type, a domain, one line of detail, a source and the time it was seen. It may carry a link to the posting. Unknown keys are refused, and the detail is limited to 500 characters.

| Way in | Command or route | Notes |
|---|---|---|
| Pull | `gtm pull` | Looks at each watched account. Run it on a schedule |
| Webhook | `POST /<customer>/signals` | Signed by the sender |
| Page | The news form on the approval page | An approver types it, and is named as the source |
| File | `gtm run --signal FILE` | One signal, for testing or a one-off |
| MCP | `propose_action` | Claude names a signal the kit already holds, or a sample one |

All five call `runSignal`. None has a shortcut.

**Pull.** `gtm pull` looks at each watched account. If a person mapped it to a job board, the board is asked. Otherwise the data provider is asked, if it is set up for hiring. A board is read once for each pull, with no retries and a 25 MB limit on each answer. A posting needs a publish date to become a signal. Each company makes at most one signal in a pull, from its newest matching job, so one hiring push makes one draft. "None found" is never read as "not hiring".

**Webhook.** The sender signs `timestamp.body` with HMAC-SHA256 and a shared secret. The kit compares signatures in constant time, refuses a timestamp more than five minutes off, and refuses a body over 20,000 bytes. Without a secret set, the route is off. The signal id stops a replay inside the five minutes.

**Credits.** Apollo charges for each request. A credit is counted before the call, because a lost answer may still be charged. The daily cap is checked first, and a failed request is not retried.

## The research path

1. A run stops with `NEEDS_RESEARCH` when the score could pass but the CRM is missing a fact.
2. `gtm research` takes those runs, turns each missing number or named thing into a question, and reads up to five of the account's own postings, newest first. Yes-or-no facts are not asked, because a posting rarely states one outright.
3. The researcher answers with a quote. Code keeps an answer only if the quote is in the posting word for word and states the answer. If two postings disagree, both answers are dropped.
4. Each survivor is a `fact_proposed` event. It changes nothing.
5. A named approver accepts or rejects it. Of the research events, `fact_accepted` is the only one the engine reads.
6. The same signal can then run again. The draft it makes still needs its own approval.

An accepted fact fills a gap and never replaces a CRM value. It lapses after `fact_days`, which is 180 unless the customer sets another number. The order for any fact is the CRM, then a fact a person accepted, then the data provider. When the provider and the CRM disagree in a way that would change a rule's answer, the CRM is used and the disagreement is recorded.

## What a play can carry

A play needs a signal type, titles in order, guidance for a model writer, offers, a subject and the message. Three more fields in `plays.yaml` are optional. A play with none of them behaves as before.

- `must_cite`: what every email must point at. `signal` is why now, `claim` is why us, `crm` is why they should care. A draft or an edit that drops one is refused.
- `budget_owner`: titles, in order. The first other contact who holds one is shown to the approver. It never changes who the draft goes to.
- `follow_up`: up to six steps a person wrote, each with a day and a channel. The rules loader refuses a step with a link, an email address or hidden characters, and days that do not go up.

The follow-up plan and the budget owner are part of the payload, so the approval hash covers them. The approval page shows them before the button, and `execute` writes them into the one approved task. Nothing here is sent for anyone.

## Three modes

A customer is on `sample` data, in `shadow` or in `approval`. The mode is read from the event log, so nobody can change it by editing a settings file.

| Mode | Drafts | Approvals and writes | How it starts |
|---|---|---|---|
| `sample` | Yes | Sample CRM only. With a live CRM connected, both are refused | Every customer starts here |
| `shadow` | Yes, from real accounts | Refused | `gtm shadow`, once the required checks for stages 1 and 2 of the install pass |
| `approval` | Yes | Yes, one named person for each draft | `gtm go-live`, once the signed bar is met |

In shadow, `issueApproval` and `execute` both refuse. People grade each draft: send as is, would edit, wrong account or wrong facts.

**The bar** is signed before the build starts, in `acceptance-criteria.yaml`. It sets how many drafts must be graded, by how many people, how many critical errors are allowed, the share that must be good as they are or after a small edit, and that every charter test passes. Fingerprints are stored with the signature. If the permissions, the limits, the critical errors, the bar or the rollback terms change later, the signature no longer stands. Banned phrases are left out on purpose, because adding one is an everyday fix.

**Planted drafts.** `gtm shadow --plant` adds three bad drafts: a wrong account, an invented number and an opted-out contact. They show whether reviewers are reading. The page does not reveal them until they are graded, they never count toward the bar, and they can never be written.

**Going live** closes planted drafts and any draft graded wrong. **Rolling back** takes one command and a reason. It returns the customer to shadow and cancels every unused approval.

## CRM adapters

Every CRM sits behind one small interface: `findCompany`, `write`, `findWrite` and `diagnose`. There is no update, delete or send to call.

| | HubSpot | Salesforce |
|---|---|---|
| Sign-in | Service key | Client credentials flow. The token is kept in memory and sent only to a Salesforce My Domain host |
| Finds an account by | Exact `domain` | Website, then an exact comparison of the host name |
| Do not contact | A company checkbox the customer names | An Account checkbox the customer names |
| Contact opt-out | `hs_email_optout`, plus email preferences if turned on | `HasOptedOutOfEmail` |
| Marker field | Text property with unique values | Text field on Activity |
| Notes | Newest 20 read | Not read |

Both adapters keep the same promises:

- **Two accounts on one domain** stop the run and ask for a merge. The kit does not pick one.
- **A missing do-not-contact field** stops the run. A field the CRM leaves out of its answer is not read as "fine to contact".
- **Reads are tried** up to three times, or four when HubSpot reports its rate limit. **A write that times out is not.** A write is sent again only when the CRM refused it before running it: a rate limit on HubSpot, or an expired sign-in on Salesforce.
- **Every request** has a 15-second limit and does not follow redirects.
- **Error messages leave out the CRM's response body,** because it can repeat customer data.

Each failure is marked certain or uncertain. Certain means the CRM said no. Uncertain means the kit cannot tell, and that difference decides between `write_failed` and `write_unknown`.

`gtm verify` creates one task, marked safe to delete, and finds it again. It is the only CRM write outside the engine. It checks the account type first and runs only on a test account, a sandbox, or one ordinary account whose owner put its id in `customer.yaml`. With `--create-marker-property` it also adds any missing HubSpot properties, which changes settings and nobody's records.

## Model calls

There are four agents: the compiler, the writer, the reviewer and the researcher. Each has a charter in `charters/` that lists the only inputs it may be handed, its size limit and how often it may be called in one run. Code enforces all three before the model is asked.

| Route | How it runs |
|---|---|
| `--writer template` | No model. The default |
| `--writer api` | The Claude API, with structured output |
| `--writer claude-code` | An installed Claude Code, started with no tools, no MCP servers and no settings. The CRM, webhook and data provider keys are removed from its environment |

Every answer is parsed against a schema. An answer cut short, off-schema or missing ends the run as `MODEL_FAILED`. Each call logs its agent, model, time and size, never its text. [What each agent may read, and what code refuses](AGENTS.md).

## MCP servers

The kit's own server has five tools: `list_signals`, `score_account`, `propose_action`, `list_pending_approvals` and `explain_decision`. It can look, score, propose and explain. A draft that arrives through `propose_action` gets every code check and waits for a person.

HubSpot's remote server is for the installer, to look up property names. **The agent never gets it.** It acts as the person who signed in and can create tasks and notes, so it would go around the approval step. A test checks that the plugin declares only the kit's server.

## Data

YAML holds what the customer owns. SQLite holds what happened.

**Rules, in `customers/<name>/`.** Each has an id, plain words, sources, a status, and who confirmed it and when. A source is a closed deal, a quote from the interview or a recorded decision.

| File | Holds |
|---|---|
| `customer.yaml` | Name, sender, approvers, business hours, CRM field mapping, sources |
| `icp.yaml` | Scoring rules, disqualifiers, the pass mark |
| `signals.yaml` | Which news counts, and for how long |
| `plays.yaml` | Approved claims, and what to say for each kind of news |
| `charter.yaml` | What the agent may do, and its limits |
| `acceptance-criteria.yaml` | What the install is judged on, signed |

Files are read again for each decision, so a change takes effect at once. Unknown keys are refused, so a typing mistake fails when the file loads and not when an account is scored. A missing limit means the strictest reading: no writes. The schema refuses a charter that allows sending, updating or deleting, or that lets a CRM write happen without a person.

**History, in `.state/kit.db`,** which git ignores.

| Table | One row for each |
|---|---|
| `signals` | Signal received |
| `runs` | Attempt to work a signal, with its status, code, score and rules hash |
| `drafts` | Version of a draft, with its payload and content hash |
| `approvals` | Approval, with what it covers and when it was spent |
| `executions` | Write, with its status, CRM record id and marker |
| `events` | Thing that happened, in order |

- An edit makes a new draft version, which needs its own approval. It keeps the first version's age, so editing cannot extend a draft's life.
- `executions` has one row per run and action, so a second write has nowhere to go. Only a write known to have failed can be replaced.
- Each write carries a unique marker. If the CRM times out, the kit looks for the marker and never writes again blindly.
- Triggers refuse changes to `events`, and each event includes the hash of the one before. `gtm status` checks the whole chain.
- One transaction writes at a time, across processes. No transaction waits on the network.
- The account as it was read is stored with the run, so a decision can be replayed later exactly as it happened.

## When something fails

| What happens | What the kit does |
|---|---|
| The CRM cannot be read before a draft | The run ends as `CRM_FAILED`. The signal can run again |
| The CRM cannot be read at approval | Refused. The draft stays open |
| The CRM refuses the write | `write_failed`. It can be approved again |
| The write times out | `write_unknown`. `gtm resolve` looks for it |
| The first of two writes fails | The second is not tried |
| The process stops during a write | The run stays `executing`, and `gtm resolve` settles it |
| The marketing tool cannot answer | `OPTOUT_UNKNOWN`. Nothing is drafted or written |
| The data provider cannot answer, or its cap is reached | The fact stays unknown, and the reason is recorded |
| The model fails | `MODEL_FAILED`. The signal can run again |
| The rules change while drafts wait | Those drafts are void. Turning a rule on or off from the page drafts them again |
| A rules file is broken | Commands stop and name the file. An edit made through the kit that breaks a file is undone |
| The kit has a bug | The run is marked `UNEXPECTED`, and the error is passed on, not hidden |

**When it decides wrongly,** `gtm misfire` freezes what the agent saw, without the contacts' email addresses, and saves it as a test that fails today. The misfire cannot be closed until that test passes, and it then runs with every `gtm eval`.

## Threat model

| Threat | What stops it |
|---|---|
| A job posting carries orders for the AI | The researcher has no tools, and its answer is used only if its quote is in the posting word for word, states the answer, and does not read like orders. A person then accepts or rejects it |
| A signal or CRM note carries orders for the AI | The model has no tools and its output is only text to check. A person reads it. A word filter also catches obvious cases, but the design does not rely on it |
| The model invents a fact | Every number must match its cited source, with its unit. Statements about results need an approved claim. The second model check looks for the rest |
| Someone approves one thing and another is written | The approval is tied to a hash of the text, the target and the rules |
| Two clicks, two programs, or a retry | An approval can be spent once, inside a database transaction |
| Things change between draft and approval | Every check runs again on fresh CRM data |
| A forged or replayed webhook | The signature covers the time and the body. It lasts five minutes, and a signal id is used once |
| Another website uses the page through your browser | It listens on localhost only, checks the host name, and every button needs a page token. Other sites cannot frame it |
| Text from outside runs as code on the page | It is escaped, and the page's security policy allows one script, by a one-time code |
| A model is given a key | Charters list what each agent may be handed. Keys are never in that list, and the CRM keys are removed before Claude Code is started |
| Reviewers approve without reading | Planted drafts in shadow show who is reading |
| Claude approves its own work | MCP has no such tool, and the agent is not an approver |

## How the design is tested

| Layer | What it proves | Command |
|---|---|---|
| Unit tests | Each function, and each adapter against a stand-in server | `pnpm check` |
| Boundary tests | Who may call what, read from the source | `pnpm check` |
| Charter tests | This customer's own rules, end to end, on a CRM held in memory | `pnpm gtm eval <customer>` |
| Coverage | Every confirmed permission, limit, disqualifier, signal and play, and every critical error, has a passing test | `pnpm gtm eval <customer> --coverage` |
| Guard removal | Each safety check in `policy`, `draft` and `workflow/` is switched off in turn, and a charter test must notice | `pnpm sabotage` |
| Agent cases | Each agent against a real model, graded by code | `pnpm gtm agents eval <agent>` |
| Browser checks | Every page at two sizes, accessibility, and scripts off | `pnpm ui-check` |

The boundary tests hold these lines, among others:

- `crm.write` is called once in `execute` and once in `verify`, and nowhere else.
- `execute` is imported only by `approval`, and by the charter tests that prove it refuses.
- `approval` never touches a CRM. `queue`, `message` and `story` change nothing.
- One file talks to a model, and one file asks it anything.
- Four files make web requests: HubSpot, Salesforce, Apollo and job boards.
- `policy` and `score` import only `rules` and `score`.
- Sources and pages cannot approve or write.
- Outside the tests, only `golive` changes the mode.
- MCP offers exactly five tools.
- Nothing in `src/` can send email or names a sample customer.

A test that loops over a folder fails if it finds no files, so moving code cannot leave a check that tests nothing. [Results and dates](ENGINEERING.md).

## Where to make a change

| To do this | Change | Keep in mind |
|---|---|---|
| Change who a customer sells to | Their YAML | Needs a named person. Waiting drafts become void |
| Add a customer | `gtm init`, then the YAML | No code |
| Add a safety check | `policy`, `draft` or a file in `workflow/`, on one line: `if (condition) return ...` | `pnpm sabotage` finds it and fails if no charter test covers it |
| Add a CRM | A class in `crm/` that fits the `Crm` interface, `connectCrm`, and the schema in `rules` | It must mark failures certain or uncertain, and find a write by its marker |
| Add a news source | A reader in `news/sources/` | It may only read. The boundary test lists every file allowed to make web requests |
| Add an agent | A charter, its cases, and an output schema in `agents` | Its charter cannot list a tool |
| Add a condition operator | `rules`, `score`, `agents`, `patterns` and `evals` | Decide what it answers when the fact is missing |

## Limits

- **The page has no sign-in.** You pick your name from a list. It is for one trusted computer. Anyone, or any agent, with a terminal on that computer could approve in someone's name.
- **A real source can still be stretched.** Code checks numbers and sources, not meaning. The second model check helps and can be wrong. The approver sees the source beside each line for this reason. Template drafts skip the second check, because a person confirmed their wording.
- **Two kinds of draft get no second model check.** A draft Claude proposes over MCP and a person's edit get every code check, but not the reviewer. The person who approves is the only check on meaning.
- **There is a short gap before the write.** `execute` reads the CRM, checks and then writes. An opt-out recorded in the seconds between is not seen. The seller still sends the email by hand.
- **The hash chain shows tampering inside the record.** It cannot show that someone replaced the whole file or cut entries off the end.
- **The history is not encrypted.** `.state/kit.db` holds contact names and email addresses as they were read. Protect the computer and its backups.
- **It runs on one computer.** SQLite and a local page suit one team. Several servers would need a shared database and a real sign-in.
- **Hand edits to a confirmed rule stay confirmed.** Use `gtm confirm --edit`, which records who did it, or review the file in git.
- **Fifteen deals is very few.** The report scores each deal again with rules built from the other 14. That is fairer than testing on the same deals, but the founder wrote the rules knowing all 15.
- **The sample patterns were planted.** The data is made up, so the unspoken rules were put there for the kit to find.
- **One task for each run.** `executions` has one row per run and action, so a follow-up plan is text inside the one task, not one dated task for each step.
- **Salesforce account notes are not read.** Salesforce has three note systems and none is one call.
- **Ashby reports when a posting was last published.** A job that was taken down and put back can look new.
- **SQLite support in Node 22 is marked experimental.** It sits behind `workflow/store.ts`.
