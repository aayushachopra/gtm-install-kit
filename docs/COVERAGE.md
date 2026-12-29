# The six jobs

What an install engineer has to do, what the kit has for it, and how far each part is proven.

**Verified live** means proven on a real test account, on that date. **Stand-in only** means tested against a copy on this computer.

| Job | What the kit does | Proof | State |
|---|---|---|---|
| **1. Install.** Connect the CRM, marketing tool and data provider. Set up buying signals, scoring and plays | HubSpot or Salesforce records, HubSpot unsubscribes, job postings from Greenhouse, Lever and Ashby boards, Apollo company facts. News is pulled, or pushed with a signature | `gtm doctor`, `gtm verify`, `gtm pull`, [Connections page](screens/connections-wide.png) | HubSpot CRM and email preferences: verified live on 2026-12-28. Salesforce: verified live on 2026-12-28. Greenhouse, Lever and Ashby job boards: verified live on 2026-12-28. Apollo company facts: verified live on 2026-12-28 |
| **2. Rules as code.** Turn the ideal customer, plays and Agent Charter into files, with tests | YAML rules, each with a quote or deal behind it. Criteria signed before the build. A test behind every rule | `gtm eval --coverage`, `pnpm sabotage`, [a charter](../customers/larkspur/charter.yaml) | Runs here, no outside service |
| **3. Lead install sessions.** Handoff and acceptance, until agents run inside human-approval guardrails | Shadow with grades and planted bad drafts. Recorded go-live and rollback | `gtm shadow`, `gtm go-live`, [acceptance report](../customers/larkspur/handoff/acceptance.md) | Practiced on made-up customers |
| **4. Fix in production.** Find out why an agent misfired, and fix it or write it down | A step-by-step story of every run. One command turns a misfire into a test that stays open until it passes | `gtm explain`, `gtm misfire`, [a closed misfire](../customers/larkspur/evals/misfires/m1.yaml), [what broke](../MISFIRES.md) | Runs here, no outside service |
| **5. Build for reuse.** Make each install faster | A customer template, a Claude Code plugin with an install skill, an MCP server, an n8n workflow | [Install skill](../plugin/skills/install-customer/SKILL.md), [n8n example](../examples/n8n/README.md), [the installs](../INSTALLS.md) | n8n: run on n8n 2.50.20 with a manual start, on 2026-12-27 |
| **6. The record.** What customers need after the install | Install status read from real state, a sign-off checklist, a daily guide for each customer, notes for the platform | `gtm status`, [daily guide](../customers/larkspur/handoff/daily-guide.md), [platform notes](PLATFORM-NOTES.md) | Written for all three sample customers |
