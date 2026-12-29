// The drafts waiting for a person, and whether each can still be decided.
import { blocked, type Stop } from '../fit/policy.ts';
import type { Customer } from '../fit/rules.ts';
import type { Kit } from './kit.ts';
import type { Draft, Run } from './store.ts';

/** Is this draft still something a person can say yes to? */
export function draftExpired(kit: Kit, customer: Customer, run: Run, draft: Draft): Stop | null {
  if (run.rules_hash !== customer.rulesHash) return blocked('RULES_CHANGED', 'the rules changed after this was drafted, so it needs a new draft');
  if (kit.now().getTime() > new Date(draft.created_at).getTime() + customer.limits.draft_expires_hours * 3_600_000) return blocked('DRAFT_EXPIRED', `the draft is older than ${customer.limits.draft_expires_hours} hours`);
  return null;
}

export function pending(kit: Kit): { run: Run; draft: Draft }[] {
  const customer = kit.customer();
  return kit.store.runs().filter((r) => r.status === 'waiting' || r.status === 'write_failed').flatMap((run) => {
    const draft = kit.store.latestDraft(run.id);
    return draft && !draftExpired(kit, customer, run, draft) ? [{ run, draft }] : [];
  }).sort((a, b) => b.run.priority - a.run.priority);
}
