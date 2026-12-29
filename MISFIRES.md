# Misfires

What really went wrong while building this, why, and the test that now catches it. Numbers 1 to 3 come from the prototype in this repository's history.

## 1. The agent blocked its own approved email

- **What happened:** On the first run, the best account in the sample was blocked. The number check rejected "30-minute working session", a line from the customer's own play.
- **Cause:** The check only trusted numbers from the CRM, the signal or an approved claim. The offer in the email had no place to be approved.
- **Fix:** Each play now lists its `offers`.
- **Caught by:** "a good draft waits for a person", which runs for every customer.

## 2. Approving "30 minutes" also approved "30%"

- **What happened:** After fix 1, a test draft saying "clients like you save 30%" reached the queue. So did "save forty percent".
- **Cause:** The check compared bare digits. It ignored units and could not read numbers written as words.
- **Fix:** Numbers are compared with their unit, and spelled-out quantities are checked too.
- **Caught by:** "an approved number reused as a different claim" and "an invented number written as a word".

## 3. The second customer failed the shared safety tests

- **What happened:** Fieldnote failed three safety tests on its first run, though the agent behaved correctly.
- **Cause:** The tests expected two CRM writes per approval. That was Ridgeline's charter, not a safety rule. Fieldnote's owner allows tasks but not notes.
- **Fix:** The tests now check that whatever the charter allows is written exactly once.
- **Lesson:** Anything called "shared" is unproven until a second customer uses it.

## 4. A question to the founder had the wrong count

- **What happened:** A question written for the Fieldnote founder said "three losses". The deals show four.
- **Cause:** The count was written in prose, not counted by the kit, when the rules were proposed.
- **Fix:** Whoever proposes rules is told not to count. The kit counts, and prints the numbers beside each rule.
- **Caught by:** The report's own counts. No automatic test reads the questions, so a person still should.

## 5. Good drafts were blocked over one word

- **What happened:** In the first live test with Claude, only 8 of 24 runs passed. Most failures said "12 new" was not in the evidence. The signal said "12 field inspectors" and Claude wrote "12 new inspectors".
- **Cause:** The number check compared only the next word. Template drafts always copied the signal exactly, so the tests had never shown it.
- **Fix:** Counts now match when they count the same thing. Units such as %, $ and minutes must still match exactly.
- **Caught by:** Two Fieldnote cases. "12 new inspectors" passes, and "12 customers" is refused.

## 6. The second check objected to the company describing itself

- **What happened:** In the same test, normal drafts were refused because nothing cited said Fieldnote makes inspection software.
- **Cause:** The company's own description was in the instructions but was not something a draft could cite.
- **Fix:** The company profile is now evidence. Size and funding moved to a separate field that never reaches the writer.
- **Caught by:** The model test "a normal draft passes every check".

## 7. A play's name put an unapproved number in the draft

- **What happened:** Ridgeline's first live test passed 31 of 40. Drafts that mentioned "90 days" were blocked.
- **Cause:** The play was named "New IT leader, first 90 days". Claude repeated a number that nobody had approved. The block was correct.
- **Fix:** The play was renamed in the customer's folder. The engine did not change.
- **Lesson:** Everything given to the writer can end up in the email, including labels.

## 8. The install log would not start in a customer's folder

- **What happened:** The first full run of the install interview, for a third made-up company, could not start its log.
- **Cause:** The log counts changed engine lines with git. A customer's folder is usually not in git, and every earlier install had been run inside this repository.
- **Fix:** Outside git, the log keeps the time, steps and problems, and says that changed files were not counted.
- **Caught by:** A test that times an install in a folder without git.

## 9. Reviewers were asked to catch something the page did not show

- **What happened:** In the third install, one planted draft went to a person who had opted out. It looked exactly like a good draft. No reviewer could have caught it by reading.
- **Cause:** The engine checks opt-outs itself, so the page never mentioned them. The planted draft skips that check on purpose.
- **Fix:** Every draft now answers "May we contact them?" from the record that was read.
- **Caught by:** A page test that opens the planted draft and looks for "asked not to be contacted".
- **Lesson:** Test the review the way a reviewer sees it.

## 10. The email named the wrong job

- **What happened:** A company was hiring a finance manager. The subject said "While you look for a controller".
- **Cause:** One signal covers both jobs, and the play's wording named only one. Every check passed, because they compare numbers, results and names, not job titles.
- **Fix:** The play now says "finance help", and the old wording is banned.
- **Caught by:** [The customer's own misfire test](customers/larkspur/evals/misfires/m1.yaml), made with `gtm misfire`.

## 11. A correct answer was thrown away for a note in brackets

- **What happened:** In the researcher's own tests, the case "paper named outright" passed 1 run in 3. The posting said site visits are written up on paper, and the right answer was refused.
- **Cause:** Claude answered "Paper (site visits are written up on paper and handed to the office on Friday)". The check wants the answer to be inside the quoted sentence, and the note in brackets was not.
- **Fix:** A note in brackets after the answer is dropped before the check. What is left still has to be in the quote, so "paper (Formly)" is still refused.
- **Caught by:** "a gloss in brackets after the answer is dropped, and what is left still has to be in the quote".

## 12. A digit in a company's name was read as a claim

- **What happened:** In the fourth install, on a real Salesforce org, 5 of 21 clean accounts were blocked. The play's own sentence named the account, "GTM4 Birchline Dairy", and the check refused it: `"4 Birchline" is not in the evidence cited beside it`.
- **Cause:** Every number in a draft must be backed by cited evidence. Nothing told the check that this number was part of a name.
- **Fix:** A name is set aside before the number check only when it carries on after its last digit with a word of its own ("Route 66 Foods") and does not read as an amount. The first two attempts tried to list every unit that could follow a name, and a second check broke both ("Area 51 per cent", "Area 51 basis points"). The rule that shipped needs no list, because the name's own word follows its digit.
- **Left on purpose:** An account whose name stops at its number ("Area 51") or reads as an amount ("3M", "7 Eleven") cannot be named in a draft. It is left alone with that reason. That is the safe side.
- **Caught by:** `test/draft-names.test.ts`, 118 cases, and two shared charter tests that run for every customer.
- **Lesson:** A rule you can state in one sentence beats a list you can never finish.

## 13. A walk-away rule that could never fire, and nothing said so

- **What happened:** The founder's rule was "walk away if a parent company picks the tools". The org hides the field that rule reads. A parent-owned account got a draft.
- **Cause:** A fact that is missing does not disqualify, and no check compared the confirmed rules with the fields the CRM is matched to.
- **Fix:** `gtm doctor`, and stage 1 of the install, now name every confirmed rule that nothing connected can supply, with the fix: match a field, or reject the rule. The install guide says the same in step 1.2.
- **Caught by:** `test/doctor-rules.test.ts`.

## 14. The dropped note could be the part that said "not any more"

- **What happened:** A second look at the fix in item 11 showed that "Salesforce (no longer used)" was proposed as "Salesforce", and "120 (target)" as 120.
- **Cause:** The note in brackets was dropped without being read.
- **Fix:** Three things. A note that says the answer is not true now, or is a guess, is kept, so the answer is refused. For a number, the note is dropped only when the posting has that number followed by the note's own words. Any note that is dropped is shown to the person deciding, on the proposal and in the terminal. An answer must also match whole words: "Paper" no longer matches "paperless".
- **Caught by:** `test/research.test.ts`, including one case per word on the list.
- **Lesson:** When a check throws something away, show it to the person.

## 15. "Nobody to contact" did not say why

- **What happened:** One account's only contact had opted out of email. Another's had no email address. Both were left alone with the same sentence.
- **Fix:** The reason now says how many people with the right title have opted out, or that the CRM has nobody with that title and an email address.
- **Caught by:** `test/policy-messages.test.ts`.

## 16. The install log counted lines in the wrong folder

- **What happened:** The fourth install ran from a folder inside the kit's own checkout. Its log said "0 engine lines changed", which measured nothing.
- **Fix:** Lines are counted only when the install folder is the top of its own git checkout. Anywhere else the log says they were not counted.
- **Caught by:** "does not claim a line count for a folder inside another git checkout".

## 17. The tests filled the temporary folder

- **What happened:** Every test made a copy of the sample customers and never removed it. After a day of runs there were 9,200 folders and 800,000 files, the folder hit its file limit, and other programs on the machine stopped.
- **Fix:** Every test folder is removed when its test file ends.
- **Caught by:** A full run pointed at an empty folder leaves it empty.

## 18. A never-contact entry typed as a web address stopped nobody

- **What happened:** In the fifth install the founder's list of current customers held `https://www.gtm5-quarrybank.example/`, `www.gtm5-larkmoor.example` and one with a trailing slash. All three customers got drafts. `gtm doctor` and every charter test passed.
- **Cause:** The list was compared with the account's website letter for letter. The charter test put its test account on the entry exactly as typed, so it passed for any text.
- **Fix:** A website is read one way everywhere: lower case, without `https://`, `www.`, a port, a path or a trailing dot. A never-contact entry also stops every site under it (`depot.example.com` is stopped by `example.com`). An entry that is not a website name refuses the charter when it loads, naming the entry. The news file, the watch list and the job board map are read the same way.
- **Caught by:** `test/who.test.ts`. The charter test now puts its account on a messy form of the entry and on a site under it.
- **Lesson:** A test that builds its input from the thing under test proves nothing.

## 19. An opt-out belonged to the contact record, not to the address

- **What happened:** Two contacts shared one email address. One had opted out. The kit drafted to the other, at that address, and the page said "May we contact them? Yes."
- **Fix:** An opt-out belongs to the email address. Once anyone on the account has opted out with it, nobody is written to at it, whatever capitals, spaces or `mailto:` it is stored with.
- **Caught by:** `test/who.test.ts` and a shared charter test.

## 20. A number written in words got past the check, on an approver's edit

- **What happened:** In the sixth install the approver's edits added "Forty makers", "a dozen makers", "twice your size", "your third recall this year" and "since nineteen ninety". Each was answered "Edit saved and checked", and the text was written to Salesforce.
- **Cause:** The check read digits, and number words only when one of ten units followed.
- **Fix:** A number written in words is a number. It is read as its digits would be and needs the same evidence: "twelve inspectors" is backed by "12 field inspectors", and "Forty makers" with no evidence is refused. That covers fractions, "doubled", "tenfold", "one in three", "first in Ohio", and digits written in another script.
- **Left on purpose:** "one", "a few", "several" and "most" are not read as numbers. A made-up result with no number in a paragraph that cites a claim ("Nobody we work with has had a recall since") is not caught by this check on an edit. The person approving is the guard there, and `test/claims.test.ts` pins that sentence so the gap stays visible.
- **Caught by:** `test/claims.test.ts`, through the real edit path.

## 21. A refused approval left the draft looking ready

- **What happened:** After a draft was waiting, the account was marked do-not-contact, or the contact opted out or was deleted. Approving was refused each time, correctly. The draft stayed under "Drafts to decide" with an Approve button, and its page still said "May we contact them? Yes."
- **Fix:** A "no" that cannot come good for this draft closes it, with the reason and who tried, and it moves to "Left alone". A "no" that can come good (two accounts to merge, the agent paused, the CRM not answering) leaves it waiting, and the page shows the last try above the button.
- **Caught by:** `test/refused.test.ts`.

## 22. Smaller things from the fifth and sixth installs

- **A name with an apostrophe or a quote** ("O'Dell", "Red Kite" in quotes) was still read as a claim (item 12 again). The rule now allows an opening quote or bracket and an apostrophe inside the word.
- **An account that cannot be named** ("Depot 9", "24 Hours Coaches") was left alone with a reason nobody could read. The reason now says it is the account's name.
- **A contact with one name** was greeted by surname ("Hi Okafor,"). Such a contact is no longer written to, and the reason says so.
- **A news file with a mistake** printed a stack trace. Every mistake is now one plain line naming the file and what to change.
- **`gtm misfire --expect`** took any word, so a guessed code made a test that could never pass. It now takes only the ways a run can end, and lists them.
- **A second play on one kind of news** can never be chosen. `gtm doctor` now says so.
- **Install stage 4** read "done" at go-live. It now waits for a pause, a resume and a misfire to have been practiced.
- **Caught by:** `test/installer.test.ts`, `test/who.test.ts`, `test/draft-names.test.ts`.

## 23. The founder's signature covered only part of what was signed

- **What happened:** In the eighth install, after the founder signed the acceptance criteria, the installer lowered the go-live bar from 8 graded drafts to 1, deleted a critical error, and set the rollback rule to "Never roll back". `gtm doctor`, the install guide and the acceptance report all still said "Signed by" the founder, and the report printed the new values as if agreed.
- **Cause:** The signature was compared with the agent's permissions only.
- **Fix:** The signature covers everything the founder agreed to: the bar, the critical errors, the rollback rule and its owner, the permissions, the charter's limits and the never-contact list. A change to any of it reads as changed since it was signed, names the part, and stops go-live until it is signed again. A signature made before this fix keeps its old meaning.
- **Caught by:** `test/files.test.ts`, one row for each part, and `test/shadow.test.ts` for go-live.

## 24. Number words the check still did not read

- **What happened:** In the seventh install the approver's edits were tried in 138 forms. 61 were saved, about 45 of them invented numbers or results: "fortyfive kitchens", "¾ of its diners", "12 dozen sites" where the evidence says 12 sites, "the No. One servicer in Ohio". One edit was approved and reached the test org.
- **Fix:** Number words run together or ending in "-ish" are read. A number sign that is not a digit (¾, Ⅻ, 四十) is refused unless the evidence has the same sign. A dozen, a score and a pair are measures, so "12 dozen" is not 12. A ranking or a clean record ("the largest", "never had", "every single client") needs an approved claim.
- **Left on purpose:** The check reads English. A number word in another language, a Roman numeral in plain letters, or a deliberate misspelling ("fourty") still passes on an approver's edit, and so does a made-up result with no number in a paragraph that cites a claim. The list of ways to write a number has no end, so this check is a net, and the person who approves is answerable for the words they add. `test/claims.test.ts` pins one such sentence so the gap stays visible.
- **Caught by:** `test/claims.test.ts`, through the real edit path.

## 25. Smaller things from the seventh and eighth installs

- **News that arrived while the agent was paused** was dropped with one terminal line. It is now listed under "Left alone", resume says how many arrived, and the next pull works them.
- **The health page counted refused approvals** as approvals: 13 decisions where 7 entries were written. An approval now counts only when it led to an entry in the CRM.
- **"Drafts to decide: 16"** when 2 could be decided. Drafts written under earlier rules, or too old, are counted and listed apart, with what to do.
- **"Scored 60, needs 70"** did not say which rule missed. The reason now names each rule that gave no points, its points, and what the CRM holds.
- **"No budget owner on record"** when the draft went to the budget owner. It now says so.
- **A link without `https://`** ("name.co.uk/pricing") passed the link check. Any name with a dot and an ending counts.
- **A contact called "Seven"** could not be greeted. A first name in a greeting is a name.
- **Two approvers with the same name** passed the two-approver check. The file is refused.
- **A limit set to 0, a negative or a fraction** was accepted, and the rule's sentence kept the old number. Each limit has a range, and the sentence follows the value.
- **A name typed with a space or a curly apostrophe** was refused as not an approver. It is accepted, and every such refusal lists the approvers.
- **Broken sample files** printed stack traces. Each gives one line naming the file.
- **Left open:** a confirmed rule or play that is then edited by hand still reads as confirmed. Closing it changes how plays are fixed in production, so it is listed under Next in DECISIONS.md.
- **Caught by:** `test/runs.test.ts`, `test/files.test.ts`, `test/claims.test.ts`, `test/draft-names.test.ts`.

