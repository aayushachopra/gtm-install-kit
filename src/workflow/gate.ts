// What must hold before anyone can decide on a draft, and how a refusal is recorded.
import { approverNamed, approversListed } from '../fit/policy.ts';
import type { Customer } from '../fit/rules.ts';
import { no, type Decision, type Kit } from './kit.ts';
import { pausedStop } from './pause.ts';
import { draftExpired } from './queue.ts';
import { RETRY } from './repeats.ts';
import { hash, type Draft, type Run } from './store.ts';

/** The gate shared by approve, reject, edit and execute: agent mode, approver, run status, content hash, expiry. */
export function decidable(kit: Kit, customer: Customer, runId: string, by: string, seenHash: string): { run: Run; draft: Draft } | Decision {
  const run = kit.store.run(runId);
  const draft = kit.store.latestDraft(runId);
  if (!run || !draft) return no('NOT_FOUND', 'there is no such draft');

  const pause = pausedStop(kit);
  if (pause) return no(pause.code, pause.detail);
  const { mode } = kit.store.mode();
  if (mode === 'shadow') return no('SHADOW', 'the agent is in shadow, so nothing can be approved or written');
  // A live CRM is never sample data, so it needs a recorded go-live first.
  if (mode === 'sample' && kit.crm.live) return no('SHADOW', 'nobody has recorded a go-live for this CRM, so nothing can be approved or written');
  // A planted draft is a deliberate mistake that measures the reviewers' attention.
  if (kit.store.planted(runId)) return no('PLANTED', 'this draft was planted to check the review, so it can never be written');

  if (!approverNamed(customer, by)) return no('NOT_AN_APPROVER', `${by || 'nobody'} is not an approver for ${customer.config.name}. ${approversListed(customer)}`);

  const ending = run.status === 'blocked' ? `closed: ${run.detail}` : run.status.replace('_', ' ');
  if (run.status !== 'waiting' && run.status !== 'write_failed') return no('ALREADY_DECIDED', `this draft is already ${ending}`);

  if (seenHash !== draft.payload_hash || hash(draft.payload) !== draft.payload_hash) return no('CONTENT_CHANGED', 'the draft is not the one you were looking at. Reload and read it again');

  const old = draftExpired(kit, customer, run, draft);
  return old ? no(old.code, old.detail) : { run, draft };
}

/**
 * Records a "no". `crm` is given, with who was trying, when the no came from reading the CRM again about this account and person.
 * That kind closes the draft, unless it is a reason that can turn out differently later. Closing changes this kit's own record and nothing in the CRM.
 */
export const refuse = (kit: Kit, runId: string, d: Decision, crm?: { by: string }): Decision => {
  if (d.ok) return d;
  kit.store.tx(() => {
    const run = kit.store.run(runId);
    kit.store.event('decision_refused', { text: `A decision was refused: ${d.detail}. Nothing was written.`, code: d.code, detail: d.detail, ...(crm ? { crm: true } : {}) }, kit.now(), run ? runId : null);
    if (!crm || !run || (run.status !== 'waiting' && run.status !== 'write_failed')) return;
    // These stay open: the same draft may pass once the CRM is filled in or time has passed.
    if (RETRY.has(d.code)) return;
    // Part of it is already in the CRM, so it stays where a person will see it.
    if (partlyWritten(kit, runId)) return;
    kit.store.setRun(runId, { status: 'blocked', code: d.code, detail: d.detail });
    kit.store.event('closed', { text: `${crm.by} tried to approve this. Closed, because ${d.detail}. Nothing was written.`, code: d.code, tried_by: crm.by }, kit.now(), runId);
  });
  return d;
};

/** After part of an approval has reached the CRM, the text can no longer be changed or turned down as if nothing happened. */
export function partlyWritten(kit: Kit, runId: string): Decision | null {
  return kit.store.executions(runId).some((e) => e.status !== 'failed') ? no('PARTLY_WRITTEN', 'part of this is already in the CRM. Approve it again to finish the rest') : null;
}
