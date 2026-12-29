# Eight installs, measured

Every customer here is fictional. The first three were practice installs on sample data, measured below. Five more ran on a real Salesforce org with messy data. Read these numbers with care:

- **Engine lines are the point.** They are counted from git, not claimed. The second customer needed none. The third needed 7, because following the install to the end showed two faults.
- **The minutes are software minutes, not human ones.** Nobody was interviewed and no CRM was connected. A real install also needs meetings, data access and sign-off.
- **Do not read a trend into the minutes.** Installs 1 and 2 reused details from an earlier prototype. Install 3 was written from nothing and went further: criteria, shadow, go-live and a misfire. The first two never did those.
- **Later installs also gain from the earlier ones.** The three were done one after another.
- **Counting stops when each log stops.** The commit for install 2 also has 15 changed engine lines from after that point: plugin packaging and a stray full stop. The kit then grew a great deal between installs 2 and 3. None of that was needed to run Ridgeline.

## What install 3 tested

It followed the written install guide and nothing else. No customer took part and both approvers were played, so this shows that the steps work. It does not show that people find them easy.

- **The bar was 6 graded drafts, not 20.** The criteria say so. It was set before shadow began.
- **One reviewer was made to miss a planted draft,** to check that the report shows it. It does: 3 of 3 and 2 of 3.
- **The live practice in session 4 was skipped.** Nobody approved, edited or rejected a live draft.
- **Its shadow history is not in this repository.** The acceptance report and the closed misfire are. On a fresh copy, stage 3 shows as not started.

|  | Install 1: Fieldnote | Install 2: Ridgeline IT | Install 3: Larkspur Finance |
| --- | --- | --- | --- |
| Engine lines changed | 60 | 0 | 7 |
| Customer files written | 12 | 12 | 16 |
| Steps logged | 4 | 4 | 5 |
| Problems hit | 1 | 1 | 4 |
| Minutes on the clock | 5.4 | 1.4 | 2.7 |
| Minutes in stage 1, install | not recorded | not recorded | 0.3 |
| Minutes in stage 2, rules as code | not recorded | not recorded | 1.1 |
| Minutes in stage 3, lead install sessions | not recorded | not recorded | 1.1 |
| Minutes in stage 4, fix in production | not recorded | not recorded | 0.3 |
| Minutes in stage 5, build for reuse | not recorded | not recorded | 0 |
| Minutes in stage 6, the record | not recorded | not recorded | 0 |
| Kind of run | a practice run on sample data | a practice run on sample data | a practice run on sample data |

### Install 1: Fieldnote

1. Filled in customer.yaml, the 15 deals and the interview
1. Wrote signals, plays and charter limits; compiled the ICP from the deals and interview
1. Confirmed 24 rules as the sample founder and left the unspoken one waiting
1. Ran the charter tests, the model tests and acceptance

Problems: Live model drafts were blocked by two flaws in the shared checks. Fixed in the engine (see MISFIRES.md 5 and 6).

### Install 2: Ridgeline IT

1. Filled in customer.yaml, the 15 deals and the interview
1. Wrote signals, plays and charter limits; compiled the ICP from the deals and interview
1. Confirmed every rule as the sample managing partner, including the unspoken one
1. Ran the charter tests, the model tests and acceptance

Problems: The play was named "first 90 days", so the model repeated a number nobody had approved and its drafts were blocked. Renamed the play in plays.yaml.

### Install 3: Larkspur Finance

1. Session 1: customer.yaml, interview, 15 deals and signed criteria
1. Session 2: rules compiled, one rejected, one unspoken rule accepted, 101 tests pass
1. Sessions 3 and 4: 6 drafts graded by both approvers, 3 planted drafts, go-live recorded
1. Stage 4: pause practiced, one misfire reported, fixed and closed
1. Problems written down, log closed

Problems: The install guide never said to add sample accounts and test cases before the tests in step 2.6. Added to step 2.1. The install guide never said to copy the words to ban into the charter. Added to step 2.3. The charter changed in session 2, so the signed criteria no longer matched. The install guide did not say to sign again. Added to step 2.4. Two reviewers could not tell that a planted draft was to someone who had opted out, because the page never said. Fixed in the engine: every draft now shows it.

## A fourth install, on a real Salesforce org with messy data

Run on 2026-12-28 by the install guide alone, for a made-up customer, Quillfrost Monitoring, which sells temperature monitoring to food producers. The org was seeded with made-up accounts that were wrong on purpose. No customer took part: the installer and both approvers were played in one run, so the review scores prove nothing and are left out. Every test record was deleted afterwards, and the final queries returned none.

| The mess | What the kit did |
|---|---|
| Two accounts with the same website | Stopped: "more than one account". It said to merge them first |
| A website with a path and capital letters | Matched it and drafted |
| No industry, or no headcount | Asked a person. "Scored 59 and could reach 100", with the missing facts named |
| The only matching contact opted out of email | Left alone: nobody who can be contacted holds one of the titles |
| One contact opted out, and a second one had not | Drafted to the second contact |
| A contact with no email | Left alone, with the same message |
| An account marked do not contact | Blocked |
| An account with no website | Left alone: no CRM record for that domain |
| A lookalike domain | Scored on its own facts as a poor fit. Not confused with the real account |
| One draft approved | One task in Salesforce, with its marker |
| Approve pressed a second time | Refused as already done. Still one task |

What it found wrong in the kit, and what was done:

- **A digit in a company's name was read as a claim.** Five of 21 clean accounts were blocked because the play's own sentence named the account, and the name had a number in it. Fixed, [misfire 12](MISFIRES.md).
- **A walk-away rule with no matching CRM field never fires, and nothing said so.** The org hides the field the rule reads, so an account the founder would refuse got a draft. `gtm doctor` now names such a rule, [misfire 13](MISFIRES.md).
- **"Nobody who can be contacted" did not say why.** Fixed, [misfire 15](MISFIRES.md).
- **The install log counted changed lines in the wrong folder,** so this install has no line count. Fixed, [misfire 16](MISFIRES.md).
- **The signed criteria said the agent reads notes.** On Salesforce it reads none, and the wording now says so.
- **The install guide was written around HubSpot.** Steps 0.2, 1.1, 1.2, 1.4, 3.2, 3.5 and 4.3 now cover what a Salesforce install needs.

Two further reviews of the first fixes found holes in them, and the rules were rewritten simpler. That is in misfires 12 and 14.

## A fifth and a sixth install, each with a different kind of mess

Both ran on the same Salesforce org, by the install guide only, with no reference to the code. Every company and person was made up, and every record was deleted afterwards.

**Fifth: awkward data.** Websites with a subdomain, a port, capitals or no `https://`. Names with an apostrophe, quotes, an emoji, 232 characters. Contacts with a missing name, a missing title, a shared address. Zero, negative and very large numbers.

**Sixth: records that change after the draft.** The account marked do-not-contact, the contact opted out or deleted, the account deleted, the website changed, a second account added on the same website. The same news twice. Approve pressed twice. An approver who is not on the list. Approving while paused. An approver editing in a number.

What held: nothing was written to a record that should no longer be contacted, in any of the changed-record cases. A second approval, a spent approval link, an unlisted approver and a paused agent were each refused with a clear reason. Odd websites, an emoji, a 232-character name and extreme numbers were handled correctly.

What was wrong in the kit, each with its fix and test in [MISFIRES.md](MISFIRES.md):

| Found | Misfire |
|---|---|
| A never-contact entry typed as a web address stopped nobody. Three current customers got drafts | 18 |
| An opt-out was held per contact, so a shared address was still written to | 19 |
| An approver's edit could add a number written in words, and it reached the CRM | 20 |
| A refused approval left the draft looking ready to approve | 21 |
| Names with an apostrophe, a one-name contact, a stack trace on a bad news file, and four more | 22 |

The first fixes were then attacked in turn, and more holes were found in them. Those are closed with a test each, or listed in the misfire as left on purpose.

## A seventh and an eighth install

Same org, same method, new mess, and a second attack on everything fixed after the fifth and sixth.

**Seventh: limits, time and state.** The daily write limit reached and changed. Drafts and approvals left past their expiry. News arriving while paused. Rules changed with drafts waiting. Rollback with drafts waiting and entries written. The never-contact list in eleven messy forms. Shared addresses. An approver's edit tried in 138 ways of writing a number.

**Eighth: field types and writing mistakes.** Rules reading a picklist, text, a number, a currency and a hidden field. A mistake in every hand-written file, one at a time. The three optional play fields written wrongly and rightly. Names that contain number words. Changes made after the founder signed.

What held: nobody who had opted out, was marked do-not-contact or was on the never-contact list was drafted to, in either install. Nothing was written twice. The fixes for misfires 18, 19, 21 and 22 held under the second attack.

| Found | Misfire |
|---|---|
| The founder's signature covered only the permissions, so the go-live bar could be lowered after signing | 23 |
| An approver's edit could still add a number in forms the check did not read. One reached the test org | 24 |
| News dropped while paused, a health page that counted refusals, a link without `https://`, and eight more | 25 |

After this round the number check is described for what it is: a net under the approver, in English, with its limits written down in misfire 24.

