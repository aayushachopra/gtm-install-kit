# Misfires: Larkspur Finance

What went wrong while the agent was running here, and the test that now catches each one.

## m1. The email said they were looking for a controller. They were hiring a finance manager.

- **What happened:** The agent drafted "While you look for a controller" for Wabash Cabinet. Nothing was written to the CRM. Reported by Colin Frey on 2026-12-27.
- **Cause:** A rule or check. Belongs to: this customer's rules.
- **Fix:** The play now says finance help, and the old wording is banned Closed by Colin Frey on 2026-12-27.
- **Caught by:** `evals/misfires/m1.yaml`, which now ends as "banned phrase".
