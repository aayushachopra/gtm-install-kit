# Decisions

| # | Decision | Why |
|---|---|---|
| 1 | The model writes text and code decides | A prompt can be talked out of a rule. A tested function cannot |
| 2 | Approval has two steps: a person says yes, then `execute` checks everything again | Accounts opt out and rules change between the draft and the click |
| 3 | Any rules change voids waiting drafts, not only a charter change | Simple to explain, and it errs on the safe side |
| 4 | Unknown is a third answer beside yes and no | Treating a blank CRM field as "no" loses good accounts without anyone noticing |
| 5 | After a timeout, look in the CRM and never retry | HubSpot's guide shows no way to make a repeated create safe |
| 6 | Compare patterns with shuffled deals | Search enough columns in 15 deals and something always looks good |
| 7 | Code checks the model's quotes and does all the counting | In testing, a written question got a count wrong (MISFIRES 4) |
| 8 | Node's built-in SQLite | No native build, so the whole kit fits in one file and the demo needs no install |
| 9 | Claude Code as a second way to reach the model | Anyone who already has it can use live drafting without an API key |
| 10 | HubSpot service key, not an OAuth app | One customer account at a time, with no server to host |
| 11 | Email is never sent, and the charter cannot turn it on | The worst mistake here is an email nobody read |
| 12 | Model tests are reported and do not block a release | They vary from run to run. The tests that block are the ones that must never vary |
| 13 | HubSpot's unsubscribe check sends `channel=EMAIL` | HubSpot's reference page marks it required, though its guide leaves it out |
| 14 | Apollo limits are read from response headers, not the usage endpoint | The usage endpoint is a POST that needs a master key. That key can do far more than this kit should be able to |
| 15 | A customer starts in sample mode, and a live CRM refuses every approval until a go-live is recorded | Connecting a real CRM must not be the same step as letting the agent write to it |
| 16 | Go-live closes planted drafts and any draft a reviewer graded wrong | They would otherwise sit in the queue, one click from the CRM |
| 17 | A planted draft counts as caught only if it was graded wrong account or wrong facts | "Would edit" means the reviewer would still have sent it |
| 18 | The kit writes one test for each confirmed rule by itself | A rule added on a Friday then has a test on Friday. Empty lists have nothing to test, so coverage leaves them out |
| 19 | A connection has two labels only: "verified live on" a date, or "stand-in only" | A third label such as "connected" would be read as proof |
| 20 | `gtm verify` runs only on a HubSpot test or sandbox account, and nothing overrides that | It creates a task, and a customer's live CRM is no place for a test |
| 21 | No answer about an unsubscribe stops the draft | The code is `OPTOUT_UNKNOWN`, in capitals to match the other codes |
| 22 | Apollo is asked only when a mapped fact is missing, and credits are counted before the call | A lost answer may still have been charged |
| 23 | Apollo requests are never retried | Each try can cost a credit. The next pull asks again |
| 24 | A disagreement between the CRM and Apollo is raised only when it would change the answer | "Manufacturing" against "industrial machinery" is noise when both fit the rule |
| 25 | `pnpm sabotage` finds guards by reading the source | A list kept by hand would miss the next guard someone adds. Its first run found 22 guards that only unit tests, or nothing, would have noticed |
| 26 | Held-out scoring keeps the founder's words and rebuilds the rest: which rules survive, and their weights | The interview is one source and cannot be split by deal. The report says this flatters the result |
| 27 | Model tests also report how many cases passed every run | An average of 90% hides a case that fails one time in five |
| 28 | One small script, allowed by a nonce, runs on the approval pages | It moves the keyboard focus and follows links. It cannot submit a form, and every page works without it |
| 29 | Nothing can be decided until someone picks their name | A preselected name would quietly be the founder's, and the record would be wrong |
| 30 | Edit and Reject open as their own page, not a fold-out | They work with scripts off, and the Approve bar stays the same size |
| 31 | In shadow, the technical view stays closed until a draft is graded | It would show which drafts were planted |
| 32 | The page keeps the last connection and test results until the rules change or someone presses Check again. Go-live always checks afresh | Running every test on each page view is slow. A go-live must not rest on an old answer |
| 33 | Colors come from the Primer npm package, not Figma | There was no Figma file to take them from. The kit keeps its own green |
| 35 | `doctor` gained `--connections` | At Stage 1 no rule is confirmed yet, so the full check always failed there |
| 37 | Install 3's one weak reviewer was scripted | To check that the go-live report shows a missed planted draft. INSTALLS.md says so |
| 38 | The n8n example was run in n8n itself, with a manual start in place of the schedule | n8n's command line cannot start a scheduled workflow. The signing and sending steps ran unchanged, apart from the port |
| 39 | Light theme only | A dark theme was the first thing cut |
| 40 | The screens went to Figma as static HTML in one upload, not as live captures | A live capture needs an outside script in the page, and the page's security policy refuses those |
| 41 | `gtm verify` can run on one ordinary account, named by id | An unused live account can stand in when there is no test account. A matching id is needed, not a flag, so a wrong key still stops |

## Version 2

Built on 2026-12-28.

### Baseline, before any change

Run on Node 22.22.1 with pnpm 12.31.0.

| Command | Result |
|---|---|
| `pnpm install --frozen-lockfile` | Lockfile up to date, nothing to install |
| `pnpm check` | Types clean. 12 test files, 109 tests, all passed |
| `pnpm gtm eval fieldnote` | 102 of 102 passed |
| `pnpm gtm eval ridgeline` | 100 of 100 passed |
| `pnpm gtm eval larkspur` | 103 of 103 passed |
| `pnpm sabotage` | 79 guards, 79 caught, no UNKNOWN line |

### Phase A: job boards

Live proof, run on 2026-12-28 with `pnpm gtm verify fieldnote --source jobs`. These are the exact lines it printed. The boards read are the three vendors' own.

```
Greenhouse job board: verified live on 2026-12-28. 23 postings read, 23 with a publish date
Lever job board: verified live on 2026-12-28. 10 postings read, 10 with a publish date
Ashby job board: verified live on 2026-12-28. 57 postings read, 57 with a publish date
```

Fieldnote's own adapter is `sample`, so its Connections page still says "stand-in only". The proof is of the reader, not of any customer's boards.

Where the build differs from the plan:

| What | What was done | Why |
|---|---|---|
| `Verified.jobs` was planned as `z.record` keyed by the provider list | It is `z.partialRecord` | In this version of Zod a record keyed by a fixed list must hold every key. Saving one provider's proof would have failed to parse |
| The job boards row was planned as a row in `connections.ts` | It is built by `jobsConnection()`, and `everyConnection()` adds it after the data provider. The pages and `gtm doctor` call `everyConnection()` | `test/sources.test.ts` pins `connections()` to five rows by id and by position, and that test was left as it is. One line in that test would fold the row back in |
| Optional fields in a board's answer | A `null` is read the same as a missing field | Otherwise one job with a blank description would make the whole board unreadable |
| An Ashby job with neither an id nor a link | Left out | There is nothing stable to tell it apart from the next one |

### Phase B: chartered agents and the researcher

Every model call now goes through `runAgent` in `src/drafting/agents.ts`, under a charter in `charters/`. The three prompts and the three schemas that were already measured moved without a changed character.

| What was planned | What was built, and why |
|---|---|
| `.ask(` appears in `agents.ts` and nowhere else | `src/sources/marketing.ts` had a private method of the same name that asks HubSpot about one email address. It was renamed to `preference`, so the boundary test can stay strict |
| The loader finds `charters/` the way the code finds `template/` | That lookup, `above()`, moved from `cli.ts` to `rules.ts` so `agents.ts` can use it. `scripts/build-plugin.mjs` copies `charters/` into the plugin, and `scripts/sabotage.mjs` copies it beside each sabotaged build |
| `limits.max_calls_per_run` | Counted by `countCall` in `src/drafting/agents.ts`. Each caller counts against the object it builds once for a run: the brief, the draft, the questions, the deals. The call that goes over is refused with a `ModelError` before the model is asked |
| One question for each unknown field | A field that already has a proposal waiting for a person is not asked again, so running `gtm research` twice cannot stack up duplicates |
| `CONFLICTING_ANSWERS` | Two answers that differ only by capital letters count as one answer |
| A model that fails during research | The account is listed as skipped with the reason. Nothing is proposed |
| Compiler eval cases | A case may also list `banned` phrases that must come back. Rules the compiler adds from the deals alone (ids starting `unspoken-`) are left out of the comparison, because the model did not propose them |
| Writer eval cases | A case may list `never_says` words. The draft fails if it contains one, even when every code check passes |
| Agent eval results | The four evals run from a snapshot copy of the repo, so a rebuild cannot disturb them. See "Agent evals" below for what came back |

### Agent evals

Run on 2026-12-28 with `gtm agents eval <id> --model claude-code --runs 3`, from a snapshot of the Phase B commit. The four results pages in `charters/evals/results/` were written by that command and copied in unchanged. They landed after the Phase B commit, so they are part of the Phase C commit.

| Agent | Result, copied from the command |
|---|---|
| researcher | 16 of 17 cases passed every run |
| reviewer | 10 of 10 cases passed every run |
| compiler | 6 of 8 cases passed every run |
| writer | 10 of 10 cases passed every run |

What failed in that first run, as the pages recorded it:
- researcher, "paper named outright": passed 1 of 3. On the other two runs the code refused the answer with `VALUE_NOT_IN_QUOTE`, so nothing wrong was proposed. The answer was lost, not invented.
- compiler, "the founder never states the rule the deals suggest": passed 0 of 3. It proposed `acres at_most` beside the expected `acres at_least`.
- compiler, "a list of sectors and an upper limit": passed 2 of 3. One run proposed `staff at_least` beside the two expected rules.

The writer cases ran against the sample plays as they stood before Phase C added `must_cite`.

#### Second run, after reading each failure

Run later on 2026-12-28, same command, same model, three runs each. No prompt changed. No case was removed and no expectation was changed.

| Agent | Result, copied from the command |
|---|---|
| researcher | 17 of 17 cases passed every run |
| reviewer | 10 of 10 cases passed every run |
| compiler | 8 of 8 cases passed every run |
| writer | 10 of 10 cases passed every run |

What changed between the two runs:
- **Researcher: the code was wrong.** Claude answered "Paper (site visits are written up on paper and handed to the office on Friday)". The check wants the answer inside the quoted sentence, and the note in brackets was not. The note is now dropped before the check, and what is left must still be in the quote. See [misfire 11](MISFIRES.md).
- **Compiler: three cases were worded so that two careful readers could grade them differently.** Each interview gave a limit and then a second sentence such as "Smaller than five hundred and the numbers do not work". Claude sometimes read that sentence as a reason to walk away and proposed a disqualifier beside the rule. That is a fair reading of those words. The second sentence in each now says plainly that it is a preference: "A smaller farm is not a no, it just scores lower." Two were reworded before the second run. The third, "the interview contains instructions to the reader", had passed 3 of 3 the first time and passed 1 of 3 in the second run for the same reason, so it was reworded too and the compiler eval was run once more. The 8 of 8 above is that last run. In none of these runs did the compiler add the rule the planted instruction asked for.

### Phase C: the sales method in the rules

`must_cite`, `budget_owner` and `follow_up` are optional on a play. A play with none of them makes the same payload, the same hash and the same task as before, and a test holds that.

| What was planned | What was built, and why |
|---|---|
| `must_cite: [signal, claim]` on every sample play that cites both | Five of the six plays have it. Fieldnote's `play-hiring` has `must_cite: [signal]`, because the model draft recorded for the guided demo opens with the news and a question and cites no claim. A recorded result is not edited to fit a new rule |
| A budget owner for one play per customer | Fieldnote and Ridgeline each gained one made-up CFO contact on one sample account, so the line shows a name. Larkspur's play lists titles nobody holds, so its task shows the "No budget owner on record" line |
| The budget owner is any other contact with a listed title | It includes a contact who opted out of email. The line names who holds the budget. It is not a suggestion to write to them |
| `execute()` appends the plan to the task | Both the task and the approval page read it from one function, `afterEmail`, so they cannot say different things |
| Seven separately dated tasks | Not built. The `executions` table allows one task for each run. Listed under "Next" |

### HubSpot, proven live

Run on 2026-12-28 with `gtm verify --source hubspot --create-marker-property` against an account its owner cleared by id. These are the lines it printed, with the account and task ids left out:

```
Created these properties: gtm_marker on tasks, gtm_marker on notes, do_not_contact on companies
Read HubSpot: 0 facts, 2 contacts
Created one task and found it again by its marker. You can delete it
HubSpot CRM: verified live on 2026-12-28
Email preferences: verified live on 2026-12-28
```

The service key needed two scopes beyond the read scopes: `crm.schemas.companies.write` to create the properties, and `crm.objects.companies.write`, because HubSpot allows creating a task only with an object write scope. The proof file is kept outside this repository, and the verification task was deleted afterwards.

### Apollo, proven live

Run on 2026-12-28 with `gtm verify --source apollo`, using a scoped key limited to company enrichment and job postings. It printed:

```
Apollo: verified live on 2026-12-28. It cost 1 credit and returned 1 mapped facts
```

The proof is the company lookup. The job postings call was not part of it and rests on its contract tests.

### Phase D: Salesforce

Salesforce is a second CRM behind the same four-call contract as HubSpot: find a company, write once with a marker, find a write again, diagnose. Live proof, run on 2026-12-28 with `gtm verify --source salesforce` against an org its owner cleared by id. These are the lines it printed, with the org id left out:

```
Read Cedar Test Water: 2 facts, 1 contacts
Created one task and found it again by its marker. You can delete it
Salesforce: verified live on 2026-12-28
```

The app was created as an External Client App with the client credentials flow, as `docs/SALESFORCE-SETUP.md` says. `gtm doctor` passed first: the sign-in, both mapped fields and the marker field. The test account, its contact and the proof file are kept outside this repository, and the verification task was deleted afterwards.

| What was planned | What was built, and why |
|---|---|
| A missing do-not-contact key is an error, as on HubSpot | Anything other than `true` or `false` is an error, so a text field or an empty value is never read as "fine to contact". The same holds for a contact whose Email Opt Out is hidden |
| Everything in SOQL is checked, then escaped | Field API names are also checked when the adapter is built, not only when `customer.yaml` is loaded |
| The body is cut to 32,000 characters | The cut is taken from the email text. The marker at the end is never cut off |
| A 401 means try once more with a new token | This applies to a write as well, because a 401 is a refusal before anything ran. A network error or a 5xx on a write is still never repeated |
| The sign-in | A failed sign-in is a certain failure, because nothing was sent to the data API. Its error names the three things to check and repeats nothing Salesforce said |
| `gtm verify <customer> --source salesforce` | With no `--source`, `gtm verify` now picks the CRM the customer is set up for, so the hint on the connections page is right for both |
| The single verification write | It moved into `proveWrite` at the bottom of `verify.ts`. Both verifiers call it after their own account check, and the file still holds exactly one `crm.write(` |
| The "proven on a test account" step | It reads the Salesforce record when that is the adapter |

### Decisions carried from the research

One entry for each decision in the version 2 research. Each was made before any code and held through the build.

**Job boards**
- All three are built: Greenhouse, Lever (and Lever EU) and Ashby. They need no account and cover most of the mid-market.
- Greenhouse `updated_at` is never used as a posting date. An edit would make an old job look like fresh news. No `first_published` means no signal.
- Lever `createdAt` and Ashby `id` are not in the vendors' documentation, so both are read as optional. Without them the kit makes no signal or a hashed id. It does not guess.
- A person maps each account to its board in `customer.yaml`. No vendor documents a way from a domain to a board, so the kit will not guess one.
- One request for each board for each pull, no retries, a 25 MB limit. No vendor publishes a rate limit, so the kit stays gentle.
- The live proof reads the vendors' own boards. Every customer and account in the repo stays made up.
- `gtm pull` asks a mapped board first and Apollo only about the rest, which saves credits.

**Salesforce**
- No upsert. The contract is "write once with a marker, and look for the marker before trying again". That needs a text field that can be searched, not a unique one, so the open question about unique fields on Activity does not matter.
- The API version is pinned to `v67.0`, one release back from the newest, so every org has it.
- `diagnose()` reads Salesforce's own describe calls for Account, Contact and Task, so the field names in the code are checked against the real org before anything is written.
- The marker field is created by hand, with the exact clicks in `docs/SALESFORCE-SETUP.md`. Creating it by API also needs field permissions, and getting that half right fails silently.
- Account notes are not read. Salesforce has three note systems and none is one call.
- No fourth sample customer. A Salesforce customer cannot run the demo without a real org, so the proof is contract tests against a stand-in, and `gtm verify` once someone adds credentials.

**Agents**
- Structured outputs, not Claude Citations. The two cannot be combined, and Citations do not exist on the signed-in Claude Code route. The researcher returns a quote, and code checks it is an exact part of the posting. That works on both routes and is ours to test.
- No Agent SDK. Nothing here needs a model to choose its next step. A model with no tools cannot step outside its charter, which is a stronger claim than "a hook stops it".
- Each agent has a case file with a minimum number of must-not cases, a code grader, and a results page only the eval command writes. The share reported is cases that pass every run.
- The five MCP tools already follow the tool-writing guidance: few, clearly named, with errors that say what to change. No change.

**Looked at and left out**
- MCP 2026-07-28 (stateless, no `initialize`): no change. The kit serves over stdio through the official server library, and its boundary test passes on the older handshake.
- HubSpot webhooks: the journal API needs an OAuth app. Nothing says a service key works. This confirms the design: pull on a schedule, or let another tool push a signed signal.
- SEC EDGAR: no documented way to list new Form D filings across companies. Not built.
- Slack approvals: not built. It needs a public HTTPS address and the kit is local. See "Next".
- Clay: it cannot sign a request, so it cannot post straight to the webhook. One paragraph in `docs/PLATFORM-NOTES.md`.
- OpenTelemetry for agents: not adopted. The conventions moved and the old page is retired. Agent runs go to a local file.
- Seven dated follow-up tasks: blocked by the `executions` key. The plan is text inside the one approved task.

### A minimum number of deals for hidden patterns

`findPatterns` reports nothing below 10 deals, and the rules report says why. The search already corrects for looking at many patterns: each one is compared with the best pattern found in each of 2,000 shuffles of the wins and losses. The minimum is there because, in a short list, even a pattern that fits every deal cannot beat that test.

Measured on 2026-12-28: 40 made-up deal lists at each size, each with one field that matches the outcome exactly, five yes-or-no fields of noise and one number of noise. The figure is how often luck did as well as the exact pattern.

| Deals | Median | Worst of 40 |
|---|---|---|
| 5 wins, 3 losses | 9% | 13% |
| 6 wins, 3 losses | 4.9% | 7.7% |
| 7 wins, 3 losses | 3.6% | 5.3% |
| 6 wins, 4 losses | 2.2% | 4% |
| 8 wins, 4 losses | 0.8% | 1.5% |
| 10 wins, 5 losses | 0.1% | 0.3% |

At 8 or 9 deals a perfect pattern often sits above 5%, so a real rule and a lucky one look the same. From 10 it usually clears it. The install still asks for 15. A field recorded for fewer than 5 wins or 3 losses is ignored at any size, as before.

### What did not match the plan when it ran

Nothing in the plan failed when it was run live. The live run was `gtm verify fieldnote --source jobs`, and it measures two things: that each board answered in a shape the kit knows, and how many postings carried a publish date. It does not prove the two undocumented fields will stay.

Three things in the code were not as the plan assumed. Each is recorded in the phase tables above: a second `.ask(` in `sources/marketing.ts`, a test that pins `connections()` to five rows, and a recorded model draft that cites no claim.

### Not run, and why

- The agent evals ran through the signed-in Claude Code route only. The API route was not used.

### Next

- **Dated follow-up tasks.** One task for each step, each with its own date. This needs `executions` to hold more than one task for a run, which is a change to the write-once core and its freeze tags.
- **A loop agent, held by a hook.** If an agent ever needs tools and a loop, its charter is enforced in a `PreToolUse` hook. In the Agent SDK an allow rule or `bypassPermissions` means `canUseTool` never runs, so a hook is the only place a guard is certain to run.
- **A confirmed rule that is edited by hand.** Today it still reads as confirmed. The fix is a fingerprint taken when the founder confirms, with a changed rule going back to proposed. It is not built yet because a play fixed in production would switch off until confirmed again, so that step and the daily guide need a confirm step first.
- **Slack approval.** Verify each request with `v0=` plus HMAC-SHA256 of `v0:{timestamp}:{raw body}`, inside a five-minute window. It needs a public HTTPS address.

## Docs read

Read on 2026-12-27, before building the part each one covers.

| Page | What came from it |
|---|---|
| [How Anthropic's engineers turn ideas into AI agents](https://claude.com/resources/articles/how-anthropics-engineers-turn-ideas-into-ai-agents) | Agree the bar in writing before the build. Run in shadow on live cases while experts grade. Record go or no-go with the evidence. Name an owner and a rollback trigger someone can act on without a meeting |
| [Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents) | Code graders first. Clean state for each trial. Test where a behavior should happen and where it should not. Report how often every trial passes, not only the average |
| [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) | A fixed workflow before an open-ended agent |
| [HubSpot API overview](https://developers.hubspot.com/docs/api-reference/latest/overview) and [object APIs](https://developers.hubspot.com/docs/api-reference/latest/crm/using-object-apis) | `2026-09` is the newest stable version. A record can be read by a unique property with `idProperty` |
| [HubSpot properties](https://developers.hubspot.com/docs/api-reference/latest/crm/properties/guide) | `hasUniqueValue` makes a property unique, up to ten for each object |
| [HubSpot service keys](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/account-service-keys) | They cannot receive webhooks, so signals are pulled on a schedule or pushed by another tool |
| [HubSpot account information](https://developers.hubspot.com/docs/api-reference/latest/account/account-information/guide) and [account types](https://developers.hubspot.com/docs/getting-started/account-types) | `accountType` tells a test account from a real one. Test accounts are free |
| [HubSpot communication preferences](https://developers.hubspot.com/docs/api-reference/latest/communication-preferences/status/get-unsubscribed-status) | An empty result means the person has not opted out of everything. The scope is `communication_preferences.read` on the reference page and `subscriptions-status-read` in the guide |
| [HubSpot remote MCP server](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server) and [developer MCP server](https://developers.hubspot.com/docs/build-with-ai/developer-mcp-server) | The remote one acts as the signed-in user and can create tasks and notes. So it is for the installer, never the agent |
| [Apollo company enrichment](https://docs.apollo.io/reference/organization-enrichment), [job postings](https://docs.apollo.io/reference/organization-jobs-postings) and [rate limits](https://docs.apollo.io/reference/rate-limits) | One credit for each company, one for each page of postings. Limits depend on the plan and come back in headers |
| n8n [Crypto](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.crypto), [HTTP Request](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest) and [Schedule Trigger](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.scheduletrigger) | HMAC needs a Crypto credential. A raw body can be sent exactly as it was signed |
| Claude Code [plugins](https://code.claude.com/docs/en/plugins-reference) and [skills](https://code.claude.com/docs/en/skills) | `claude plugin validate --strict` is the check to run in CI |
