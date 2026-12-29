# Running the agent: Fieldnote

For Maya Torres and Eli Brandt. No engineer needed for anything on this page. Commands run in the kit folder and start with `pnpm gtm`.

## Each day

1. Open the approval page: `pnpm gtm serve`, then http://localhost:4791/fieldnote
2. Read the top draft. The reasons and sources are beside it.
3. Approve, edit or reject. A reject reason is what improves the rules.
4. Send the approved email yourself, from the task in the CRM. The agent never sends.

A draft lasts 24 hours. The agent makes at most 8 CRM entries a day and leaves an account alone for 21 days after contact.

## Each week

`pnpm gtm insights fieldnote` shows how many decisions reached the founder, why drafts were rejected, and which missing fact is holding up the most accounts.

It also shows, for each play, how often a draft was approved without a change. A play is a candidate for lighter review only after two to three weeks of drafts approved unchanged. That is your decision, recorded as a change to the Agent Charter. Email can never be turned on.

## When something looks wrong

| You see | Do this |
|---|---|
| Anything that worries you | `pnpm gtm pause fieldnote --by "Maya Torres" --reason "why"`. It stops new drafts and approvals at once |
| "Why did it do that?" | `pnpm gtm explain fieldnote <run>` tells the story in order |
| A good account was left alone | The page gives the reason. If the rule is wrong, change the rule and run `pnpm gtm accept fieldnote` |
| "It may or may not have been written" | `pnpm gtm resolve fieldnote <run>` looks in the CRM. Do not type the entry in by hand first |
| It got one wrong | `pnpm gtm misfire fieldnote <run> --by "Maya Torres" --what "what went wrong" --cause controls --belongs customer_rules`. That turns it into a test |
| It needs to stop writing today | `pnpm gtm rollback fieldnote --by "Maya Torres" --why "what happened"` goes back to shadow |
| Nothing arrives | `pnpm gtm doctor fieldnote` names the problem and the fix |

## Changing a rule

`pnpm gtm confirm fieldnote --edit <rule> weight=20 --by "Maya Torres"` changes one rule and records who did it. Then run `pnpm gtm accept fieldnote`. Waiting drafts are thrown out, because they were written under the old rules.

Rules owner: Maya Torres.
