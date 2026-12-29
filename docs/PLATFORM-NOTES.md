# Notes for the platform

What the installs taught, and what a hosted platform should take over. Every line names where it came from. Guesses are left out.

## What each install taught

- **Live model output finds faults that sample text hides.** The first live test passed 8 of 24 runs, because the number check refused "12 new inspectors". (Install 1, [misfire 5](../MISFIRES.md))
- **Everything given to the writer can end up in the email, labels included.** A play named "first 90 days" put an unapproved number in drafts. (Install 2, misfire 7)
- **"Shared" is unproven until a second customer uses it.** Three shared tests had the first customer's charter built in. (Prototype, misfire 3)
- **A review can only catch what the page shows.** Reviewers were asked to spot a draft to someone who had opted out, and the page never said who had. (Install 3, misfire 9)
- **Signing is not a one-time event.** The rules review changed the charter, so the signed criteria no longer matched. (Install 3)
- **Written steps are wrong until someone follows them.** Install 3 followed ours and found three steps missing. (Install 3)
- **Founders remember rules their deals do not support.** "I don't take restaurants" met a restaurant group among the wins. The rule was dropped. (Install 3)
- **Banning a phrase can silence a play.** A rehearsal banned words the play itself used, and every draft from it stopped. (Install rehearsal)

## What moved from a customer folder into the engine, and why

- **Offers, such as "30-minute working session".** Each play now lists them, because the number check had nowhere to find them. (Misfire 1)
- **The company's description of itself.** It became evidence a draft may cite. Size and funding became a separate field that never reaches the writer. (Misfire 6)
- **Opt-out status on every draft.** (Install 3, misfire 9)

## What the 2027 platform should own

- **Sign-in on the approval page.** Today you pick your name from a list, so it suits one trusted computer. (Every install)
- **A hosted place to receive signals.** A HubSpot service key cannot receive webhooks, so the kit polls, or a tool such as n8n sends signals in. A cloud tool cannot reach a laptop. (n8n example)
- **OAuth to the CRM.** One key for each account has to be made and stored by hand. (HubSpot connection)
- **A shared test library.** The shared charter tests run for every customer, and each install added to them. Misfires from one customer should protect the next, with the names removed. (Misfires 1 to 9)
- **Hosted history with backups.** The record is one file on one computer. The chain shows edits inside it, not a file that was replaced. (Architecture limits)
- **Alerts.** When a CRM entry fails or a connection breaks, someone has to open the page to find out. (Connections page)
- **Signed criteria tied to a version.** The kit notices when anything the founder signed has changed. The platform should ask for the new signature itself. (Install 3)

**Clay.** Clay's HTTP API column sets a method, a URL, headers and a JSON body, and nothing in its documentation computes a signature, so Clay cannot post straight to the kit's signed webhook. Put a small signing step between them, or let `gtm pull` do the reading.
