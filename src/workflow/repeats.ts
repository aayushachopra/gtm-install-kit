// Has this signal, or this account, been worked already?
import { skipped, type Stop } from '../fit/policy.ts';
import type { Customer, Signal } from '../fit/rules.ts';
import type { Kit } from './kit.ts';
import { draftExpired } from './queue.ts';

// These can turn out differently later, so the same signal may be tried again.
export const RETRY = new Set(['NEEDS_RESEARCH', 'NO_CRM_RECORD', 'NO_CONTACT', 'RECENT_TOUCH', 'PAUSED', 'OPTOUT_UNKNOWN']);

export function duplicate(kit: Kit, customer: Customer, signal: Signal): string | null {
  const first = kit.store.signal(signal.id);
  if (!first) return null;
  if (first.type !== signal.type || first.domain !== signal.domain || first.detail !== signal.detail) return `signal id ${signal.id} was already used for something else`;
  for (const run of kit.store.runsFor(signal.id)) {
    const draft = kit.store.latestDraft(run.id);
    if (run.status === 'waiting' && draft && !draftExpired(kit, customer, run, draft)) return `signal ${signal.id} is already waiting for a decision`;
    if (['executing', 'done', 'rejected', 'write_failed', 'write_unknown'].includes(run.status)) return `signal ${signal.id} was already decided`;
    if (run.status === 'started' && kit.now().getTime() - new Date(run.created_at).getTime() < 600_000) return `signal ${signal.id} is being worked on now`;
    if ((run.status === 'skipped' || run.status === 'blocked') && !RETRY.has(run.code ?? '') && run.rules_hash === customer.rulesHash) return `signal ${signal.id} was already looked at: ${run.detail}`;
  }
  return null;
}

export function recentTouch(kit: Kit, customer: Customer, companyId: string, name: string, exceptRun: string): Stop | null {
  const since = kit.now().getTime() - customer.limits.days_between_touches * 86_400_000;
  for (const run of kit.store.runs()) {
    if (run.id === exceptRun) continue;
    const draft = kit.store.latestDraft(run.id);
    if (draft?.payload.company.id !== companyId) continue;
    if (run.status === 'waiting' && !draftExpired(kit, customer, run, draft)) return skipped('RECENT_TOUCH', `a draft for ${name} is already waiting`);
    if (kit.store.executions(run.id).some((e) => e.status !== 'failed' && new Date(e.at).getTime() > since)) return skipped('RECENT_TOUCH', `${name} was already contacted in the last ${customer.limits.days_between_touches} days`);
  }
  return null;
}
