---
name: install-customer
description: Install the sales agent for a new customer. Interviews a sales leader in plain language, reads their closed deals and fills in the customer folder. Use when someone wants to set up, onboard or install a customer.
---

# Install a customer

You are helping a sales leader who is not an engineer. Ask one question at a time, in plain words. Never ask them to edit YAML.

Run commands with: `node "${CLAUDE_PLUGIN_ROOT}/gtm.mjs" <command> --root .`

## Two lines you do not cross

- **You propose and they decide.** Never run `confirm`, `pause`, `resume` or anything on the approval page unless they have just told you their decision on that exact item. Use their name in `--by`, never yours or a guess.
- **Do not fill gaps.** If they did not say it, it is an open question. Never invent a deal, a quote, a customer result or a number.

## Steps

These follow the four install sessions. Log each finished step with `install-log step <short-name> "<what was done>" --stage <1 to 6>`.

**Session 1. Discover and agree the criteria (stage 1)**

1. **Start.** Ask for the company name. Run `init <short-name>`, then `install-log start <short-name> "<who is doing this>"`. Fill in `customer.yaml`: what they sell, stage, who signs emails, timezone, hours, and who approves. Ask for an approver who is not the founder.
2. **Agree what good looks like.** Read them `acceptance-criteria.yaml` in plain words: what must never happen, how many shadow drafts to grade, and what sends it back to shadow. Change what they ask. When they agree, run `confirm <short-name> --criteria --by "<their name>"`. If the charter changes later, they sign again.
3. **Closed deals.** Ask for their last 10 wins and 5 losses as a file or a list. Save to `inputs/deals.csv`: `id,company,outcome,<facts>,reason`. Outcome is `won` or `lost`. Leave unknown cells blank. Each fact column should be something the CRM also holds.
4. **Interview.** Ask these, one at a time, and write the answers word for word in `inputs/interview.md`:
   - Which rules do you use to pick a deal that you have never written down? Aim for five.
   - What do you walk away from?
   - What do you never promise?
   - Think of a deal you won that breaks those rules. Why did you win it?
5. **Connect.** Ask who runs the CRM. They put the key in `.env` themselves. Never ask for it here. If HubSpot's MCP server is connected, use it read-only to list properties and propose the field mapping. Otherwise ask. Run `doctor <short-name> --connections`.

**Session 2. Rules review (stage 2)**

6. **Propose rules.** Write `inputs/proposals.yaml` in the shape used by the sample customers: `criteria`, `disqualifiers`, `banned_phrases`, `asks`. Every quote must be copied exactly. Do not count deals. Run `compile <short-name>` and read `handoff/rules-report.md` with them. Put each open question to them, and point out any rule marked unspoken.
7. **Signals, plays and charter.** Ask what news makes them pick up the phone, who they call and what they say. Ask which results they are happy to have quoted, and where each came from. Fill in `signals.yaml` and `plays.yaml`. Read the charter to them line by line and change what they ask.
8. **Decide.** Go through every rule one by one. After each answer, run `confirm <short-name> --accept <rule>`, `--reject <rule>`, or `--edit <rule> weight=20`, with `--by "<their name>"`.
9. **Check.** Add sample accounts and signals, with a few cases in `evals/cases.yaml` that they care about. Run `doctor`, `eval` and `eval --coverage`. Explain any failure in plain words and fix the cause. Never change a test to make it pass.

**Session 3. Shadow (stage 3)**

10. **Start shadow.** The second approver decides. Run `shadow <short-name> --by "<their name>"`, bring in signals with `pull` or `run --samples`, then `shadow <short-name> --plant`. Tell them some drafts are planted. Do not say which.
11. **Grade.** Open the page with `serve <short-name>`. They grade. You do not.

**Session 4. Acceptance and go-live (stages 3 to 6)**

12. **Decide.** Show the Install status page. If they decide to go, run `go-live <short-name> --by "<their name>"`. If not, `no-go`. Never lower the bar to pass it.
13. **Practice.** Have them approve one, edit one, reject one and pause the agent while you watch. Note where they hesitate with `install-log problem`.
14. **Hand over.** Run `install-log stop <short-name>`, `accept <short-name>` and `status <short-name> --checklist`.

At any point, `status <short-name>` says where the install stands and what is next.
