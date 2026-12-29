# Agents

The kit calls a model in four places. Each place is an agent with a written charter. This page says what a charter is, what each agent may do, what code refuses in its output, and how the agents are tested.

No agent has a tool. Each one is handed a small piece of JSON and returns JSON in a fixed shape. It cannot fetch a page, read a file, see a key, approve a draft or write to a CRM. Code decides what it is given and what happens to its answer.

## What a charter is

A charter is one YAML file in `charters/`. Code reads it before every call.

| Field | What it means |
|---|---|
| `purpose` | What the agent is for, in a sentence |
| `hands_to` | What happens to its output, and who decides |
| `may_read` | The only top-level keys its input may hold. Anything else is refused before the model is called |
| `never_given` | Plain words, for a person reading the charter |
| `tools` | Always empty. The schema refuses a charter that lists one, so an agent cannot gain a tool by accident |
| `output` | The fixed shape its answer must fit |
| `limits` | The most characters it may be handed. `max_calls_per_run` is how many times it may be called inside one run. The call that goes over is refused before the model is asked |
| `refusals` | What code can refuse in its output. A name in capitals is a code that must exist in `src/` |
| `evals` | Its case file, the fewest cases allowed, and the fewest cases where the behavior must not happen |

`gtm agents` lists the four charters and checks them: each file parses, each output is one the kit can check, each refusal code exists in the code, and each case file is large enough. It exits with an error if anything is off.

`src/drafting/agents.ts` is the only file that asks a model anything. A test holds that.

## The four agents

| Agent | Reads | Returns | Then |
|---|---|---|---|
| `compiler` | The founder interview, the column names, the closed deals | Proposed rules, each with a quote | Code checks each quote against the interview and counts the deals. A named person confirms, edits or rejects each rule |
| `writer` | One play, the first name and title of one contact, the company name, the evidence | A subject and paragraphs, each citing evidence | Code checks the draft. A named person approves, edits or rejects it |
| `reviewer` | The paragraphs of one draft beside the evidence each cites | For each paragraph, supported or not | It can only object. An objection blocks the draft |
| `researcher` | Questions about one account, and up to five of its own job postings | Answers, each with an exact quote | Code checks each quote. A named approver accepts or rejects each fact |

## What code refuses

### Researcher

When an account is stuck because the CRM is missing a fact, `gtm research` reads that company's own job postings and asks the researcher. Every answer is checked. An answer that fails is dropped and recorded.

| Code | What it stops |
|---|---|
| `UNKNOWN_FIELD` | An answer to a question nobody asked |
| `UNKNOWN_POSTING` | An answer that points at a posting that was not sent |
| `QUOTE_TOO_SHORT` | A quote under 15 characters or over 400 |
| `QUOTE_NOT_FOUND` | A quote that is not in the posting, word for word |
| `SUSPICIOUS_QUOTE` | A quote that reads like orders to an AI |
| `WRONG_TYPE` | Words where a number was asked for |
| `VALUE_NOT_IN_QUOTE` | An answer the quoted sentence does not state |
| `CONFLICTING_ANSWERS` | Two different answers to one question. Both are dropped |

What survives is a proposal, and it changes nothing. A named approver runs `gtm fact accept` or `gtm fact reject`. Those two can refuse as well:

| Code | What it stops |
|---|---|
| `NOT_AN_APPROVER` | Someone who is not an approver, including the agent |
| `NOT_FOUND` | A proposal that does not exist |
| `ALREADY_DECIDED` | Deciding the same proposal twice |
| `NEEDS_REASON` | Rejecting without saying why |

An accepted fact fills a gap the next time a signal for that account runs. A value in the CRM always wins. An accepted fact stops counting after `fact_days` (180 unless the customer sets another). On the approval page its source reads "Confirmed by a person" with the date. The draft still needs its own approval.

### Writer

| Code | What it stops |
|---|---|
| `EMPTY_DRAFT` | A missing subject or an empty paragraph |
| `HIDDEN_TEXT` | Characters a reviewer cannot see |
| `UNFILLED_TEMPLATE` | A placeholder nobody filled in |
| `LINK` | A link or an email address |
| `TOO_LONG` | More words than the customer's charter allows |
| `BANNED_PHRASE` | A phrase the customer's charter bans |
| `UNKNOWN_EVIDENCE` | Citing evidence that does not exist for this account |
| `UNSUPPORTED_NUMBER` | A number that is not in the evidence cited beside it |
| `NAME_HAS_NUMBER` | An account whose name has a number the check cannot tell apart from a claim |
| `UNSUPPORTED_CLAIM` | A result, or a past customer's name, with no approved claim behind it |

A play can ask for more with `must_cite`:

| Code | What it stops |
|---|---|
| `NO_WHY_NOW` | A draft where no paragraph cites the signal |
| `NO_WHY_US` | A draft where no paragraph cites an approved claim |
| `NO_WHY_CARE` | A draft where no paragraph cites a fact about the account |

### Reviewer

| Code | What it stops |
|---|---|
| `WEAK_EVIDENCE` | A paragraph the reviewer says its evidence does not support |
| `REVIEW_INCOMPLETE` | A review that skipped a paragraph |

### Compiler

The compiler has no codes. `gtm compile` drops a proposed rule, and says why, when its quote is not in the interview word for word, when its condition cannot be checked, or when it is about a column the deals do not have. A banned phrase needs a quote from the interview as well.

## Testing the agents

Each agent has a case file in `charters/evals/`. A case is one a person who knows the domain would grade the same way every time. Some cases are `must`: the right answer has to come back. Some are `must_not`: nothing may come back, or the draft must not use something the brief holds. Every company and posting is made up.

Code grades every case. It runs the real path: the model, then every check above.

```
pnpm gtm agents eval researcher --model claude-code --runs 3
```

`--model api` uses the API route. `--runs` is from 1 to 10. Each run calls a model, so this costs time or money. It is never part of `pnpm check`.

## Reading a results page

The command writes `charters/evals/results/<agent>.md`. Nothing else writes that file. It holds the model, the date, the charter version, one row for each case with how many runs passed, and one line:

> 17 of 17 cases passed every run

That line counts a case only when every run passed. A case that passes two runs in three is a fault a customer would meet one time in three, so it does not count. A case that fails stays on the page. It is never removed to make the line look better.

Model results vary from run to run. The page is a measurement on one day, and it does not block a release.

| Agent | Result | Model and date |
|---|---|---|
| researcher | [17 of 17 cases passed every run](../charters/evals/results/researcher.md) | claude-opus-5-6 through Claude Code, 2026-12-28 |
| reviewer | [10 of 10 cases passed every run](../charters/evals/results/reviewer.md) | claude-opus-5-6 through Claude Code, 2026-12-28 |
| compiler | [8 of 8 cases passed every run](../charters/evals/results/compiler.md) | claude-opus-5-6 through Claude Code, 2026-12-28 |
| writer | [10 of 10 cases passed every run](../charters/evals/results/writer.md) | claude-opus-5-6 through Claude Code, 2026-12-28 |

An earlier run the same day read 16 of 17 and 6 of 8. What was found, and what changed before this run, is in [DECISIONS.md](../DECISIONS.md) under "Agent evals". A person still decides every rule.

## What an agent costs

Every call adds one line to `<customer>/.state/agent-runs.jsonl`: the agent, its version, the model, how long it took, whether it worked, and how many characters went in and came out. It holds no text. `gtm agents usage <customer>` adds them up. Characters and time are what the kit can measure on both model routes, so those are what it reports.

## Why no agent has a tool

Nothing in this work needs a model to choose its next step. Code picks which postings to read and which checks to run. A model with no tools cannot step outside its charter. If a later agent needs a loop, the place to hold it to its charter is a hook that runs before each tool call, not a prompt. That is written under "Next" in [DECISIONS.md](../DECISIONS.md).
