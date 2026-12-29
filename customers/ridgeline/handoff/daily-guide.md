# Running the agent: Ridgeline IT

For Dana Whitlock and Marcus Bell and Ines Calloway. No engineer needed for anything on this page. Commands run in the kit folder and start with `pnpm gtm`.

## Each day

1. Open the approval page: `pnpm gtm serve`, then http://localhost:4791/ridgeline
2. Read the top draft. The reasons and sources are beside it.
3. Approve, edit or reject. A reject reason is what improves the rules.
4. Send the approved email yourself, from the task in the CRM. The agent never sends.

A draft lasts 48 hours. The agent makes at most 20 CRM entries a day and leaves an account alone for 30 days after contact.

## Each week

`pnpm gtm insights ridgeline` shows how many decisions reached the founder, why drafts were rejected, and which missing fact is holding up the most accounts.

It also shows, for each play, how often a draft was approved without a change. A play is a candidate for lighter review only after two to three weeks of drafts approved unchanged. That is your decision, recorded as a change to the Agent Charter. Email can never be turned on.

## When something looks wrong

| You see | Do this |
|---|---|
| Anything that worries you | `pnpm gtm pause ridgeline --by "Dana Whitlock" --reason "why"`. It stops new drafts and approvals at once |
| "Why did it do that?" | `pnpm gtm explain ridgeline <run>` tells the story in order |
| A good account was left alone | The page gives the reason. If the rule is wrong, change the rule and run `pnpm gtm accept ridgeline` |
| "It may or may not have been written" | `pnpm gtm resolve ridgeline <run>` looks in the CRM. Do not type the entry in by hand first |
| It got one wrong | `pnpm gtm misfire ridgeline <run> --by "Dana Whitlock" --what "what went wrong" --cause controls --belongs customer_rules`. That turns it into a test |
| It needs to stop writing today | `pnpm gtm rollback ridgeline --by "Dana Whitlock" --why "what happened"` goes back to shadow |
| Nothing arrives | `pnpm gtm doctor ridgeline` names the problem and the fix |

## Changing a rule

`pnpm gtm confirm ridgeline --edit <rule> weight=20 --by "Dana Whitlock"` changes one rule and records who did it. Then run `pnpm gtm accept ridgeline`. Waiting drafts are thrown out, because they were written under the old rules.

Rules owner: Dana Whitlock.
