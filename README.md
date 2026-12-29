# gtm-install-kit

It takes the sales rules in a founder's head, checks them against closed deals, and installs an agent (software that drafts sales outreach) that follows them. A person approves everything it does.

![A draft waits, then an approved draft reaches the CRM](docs/images/demo.gif)

**See it in five minutes.** You need [Node](https://nodejs.org), a free program that runs it, version 22.13 or later. No passwords, no accounts. Open Terminal and paste:

```
git clone https://github.com/aayushachopra/gtm-install-kit
cd gtm-install-kit
node plugin/gtm.mjs demo --guided
```

A seven-step walkthrough opens in your browser, offline. Every company is made up.

## What it does for you

- **Writes your rules down** from an interview and 15 closed deals. You confirm or reject each one.
- **Shows where your deals disagree with you:** "The owner_led column is true for nearly all the wins and none of the losses, but you never mentioned it."
- **Drafts, then waits** for your team to approve, edit or reject.
- **Asks instead of guessing** when your CRM (your customer database) lacks a fact.

## How it scores an account

Each confirmed rule is worth points, and an account needs 70 of 100. Fieldnote, a sample company selling inspection software, has five rules: a regulator reads their reports (20), 40 to 500 inspectors (20), still on paper (25), a field operations lead (25), crews in two or more states (10).

- **Apex Roofing:** 25 for paper. Left alone.
- **River Test Labs:** 20 + 20 + 10 = 50. Two facts worth 50 are missing, so it asks a person.

## One play

A play is what to say when news arrives. Ridgeline IT's, for a new IT leader, shortened from [the full file](customers/ridgeline/plays.yaml):

```yaml
signal: new_it_leader                 # the news
offers: [ 30-minute working session ]
message:
  - Congratulations on the new role at {{company}}.
  - Most of our clients run IT with 25 people or fewer.   # a result you approved
  - Would a 30-minute working session on your list be useful?
must_cite: [ signal, claim ]          # say why now and why us
```

## What it will never do

- **Send an email.** An approved draft becomes a task (a to-do for the seller) in your CRM.
- **Approve its own work.** Only a named person can.
- **State a number that is not in the news, your CRM or a claim you approved.**
- **Write to someone who opted out** or is on your never-contact list.
- **Act on a pattern nobody confirmed.** Under 10 deals it reports none.

## Proven live on 2026-12-28

- **HubSpot:** read a company and its contacts, created one task, found it again.
- **Salesforce:** the same read and one task.
- **Job boards (Greenhouse, Lever, Ashby):** read 23, 10 and 57 postings.
- **Apollo, a company-data service:** looked up one company.

## The messy install

A further install ran on a real Salesforce account seeded with bad records:

- **Two accounts on one website:** stopped, and said to merge them.
- **A blank field a rule needs:** asked a person.
- **The only contact opted out:** left alone.
- **Approve clicked twice:** one task.

It and four more messy installs also found faults in the kit, since fixed: [the full record](INSTALLS.md).

## Three practice installs

One engine (the shared code) runs every customer. Lines of it changed per install:

- **First, Fieldnote: 60,** fixing two checks that wrongly blocked good drafts once a real AI model wrote them.
- **Second, Ridgeline IT: 0.**
- **Third, Larkspur Finance: 7.**

[What broke](MISFIRES.md). Engineers: [tests, commands and setup](docs/ENGINEERING.md).

## Repository layout

- [`src/`](src/README.md): the source, grouped by business function. `test/` mirrors it.
- `customers/`: rules for each sample customer. `template/`: the blank starting point.
- `charters/`: what each agent may read and do, with its tests.
- [`docs/`](docs/README.md): architecture, engineering and install guides.
- `demo/`: the script and recorded answers for the guided demo.
- [`examples/`](examples/n8n/README.md): sending signals in from n8n.
- `plugin/`: the bundled Claude Code plugin.
- `scripts/`: the plugin build, guard testing and browser checks.

MIT license, Aayush Chopra.
