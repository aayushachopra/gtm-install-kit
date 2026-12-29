// The only place in the workflow that writes to a CRM, and the search for a write whose answer was lost.
import { CrmError, type Company } from '../crm/types.ts';
import { contactStop, nextBusinessTime, plan } from '../fit/policy.ts';
import type { Write } from '../fit/rules.ts';
import { decidable, refuse } from './gate.ts';
import { no, type Decision, type Kit } from './kit.ts';
import { afterText, bodyText } from './message.ts';
import { recentTouch } from './repeats.ts';
import { hash, newId, type Run } from './store.ts';

/** Phase two: re-read the CRM, re-run every check, spend the approval, write. The only path from an approved draft to the CRM. */
export async function execute(kit: Kit, runId: string, approvalId: string): Promise<Decision> {
  const { store, now } = kit;

  const opening = store.latestDraft(runId);
  if (!opening) return no('NOT_FOUND', 'there is no such draft');

  let company: Company | null;
  let unsubscribed: boolean | null = false;
  try {
    company = await kit.crm.findCompany(opening.payload.company.domain);
    if (kit.sources?.marketing) unsubscribed = await kit.sources.marketing.optedOut(opening.payload.contact.email);
  } catch (error) {
    if (!(error instanceof CrmError)) throw error;
    return refuse(kit, runId, no('CRM_FAILED', error.message));
  }
  const customer = kit.customer();
  const signal = store.signal(store.run(runId)!.signal_id)!;

  // Reuse enriched facts from the first lookup, since asking the provider again can cost a credit. A CRM value still wins.
  const before = store.events(runId).find((event) => event.type === 'looked_up')?.data['company'] as Company | undefined;
  for (const field of Object.keys(before?.provenance ?? {})) {
    if (company && company.facts[field] === undefined) company.facts[field] = before!.facts[field]!;
  }

  // Checks and spend share one transaction.
  const todo: { kind: Write; marker: string }[] = [];
  // Whether a refusal comes from fresh CRM state, which decides if refuse() closes the draft.
  let fromCrm = false;
  const denied = store.tx((): Decision | null => {
    const approval = store.approval(approvalId);
    const run = store.run(runId)!;
    const draft = store.latestDraft(runId)!;
    const { payload } = draft;

    if (!approval) return no('NO_APPROVAL', 'nobody has approved this');
    if (approval.spent_at) return no('APPROVAL_USED', 'this approval was already used');
    if (approval.draft_id !== draft.id || approval.payload_hash !== hash(payload) || approval.target !== payload.company.id) return no('CONTENT_CHANGED', 'the draft changed after it was approved, so the approval is void');
    if (approval.rules_hash !== customer.rulesHash) return no('RULES_CHANGED', 'the rules changed after it was approved, so the approval is void');
    if (now().getTime() > new Date(approval.expires_at).getTime()) return no('APPROVAL_EXPIRED', 'the approval expired before it was used');

    const checked = decidable(kit, customer, runId, approval.approver, draft.payload_hash);
    if ('ok' in checked) return checked;

    // The CRM may have changed since the draft was approved.
    fromCrm = true;
    if (!company || company.id !== payload.company.id) return no('CONTENT_CHANGED', 'the CRM record is no longer the one that was approved');
    const contact = company.contacts.find((person) => person.id === payload.contact.id);
    if (!contact || contact.email.trim().toLowerCase() !== payload.contact.email.trim().toLowerCase()) return no('CONTENT_CHANGED', `${payload.contact.name}'s contact record changed`);
    if (unsubscribed === null) return no('OPTOUT_UNKNOWN', `nobody could say whether ${contact.name} has unsubscribed, so nothing was written`);
    if (unsubscribed) contact.doNotContact = true;

    let stop = contactStop(customer, company, contact);
    if (!stop) {
      const planned = plan(customer, signal, company, now());
      if ('result' in planned) stop = planned;
    }
    if (!stop) stop = recentTouch(kit, customer, company.id, company.name, runId);
    if (stop) return no(stop.code, stop.detail);
    fromCrm = false;

    // Skip anything an earlier attempt already wrote, or may have written.
    const done = new Set(store.executions(runId).filter((write) => write.status !== 'failed').map((write) => write.kind));
    const left = payload.writes.filter((write) => !done.has(write));
    const day = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: customer.config.timezone }).format(at);
    const today = store.executions().filter((write) => write.status !== 'failed' && day(new Date(write.at)) === day(now())).length;
    if (today + left.length > customer.limits.daily_writes) return no('DAILY_LIMIT', `today's limit is ${customer.limits.daily_writes} CRM writes and ${today} are used`);

    if (!store.spend(approvalId, now())) return no('APPROVAL_USED', 'this approval was already used');

    // Recorded before the call, each with a marker, so a write whose response is lost can be found by resolve().
    store.setRun(run.id, { status: 'executing' });
    for (const kind of left) {
      const marker = `[gtm-kit ${newId()}${newId()}]`;
      store.startExecution({ approval_id: approvalId, kind, run_id: runId, status: 'started', record_id: null, marker, at: now().toISOString() });
      todo.push({ kind, marker });
    }
    return null;
  });
  if (denied) return refuse(kit, runId, denied, fromCrm ? { by: store.approval(approvalId)?.approver ?? 'Somebody' } : undefined);

  const { payload } = opening;
  const records: string[] = [];
  let problem: CrmError | null = null;
  for (const { kind, marker } of todo) {
    // After one failure the rest are not attempted.
    if (problem) {
      store.finishExecution(runId, kind, 'failed', null);
      continue;
    }
    try {
      const play = customer.plays.find((candidate) => candidate.id === payload.play.id);
      const id = await kit.crm.write({
        kind,
        companyId: payload.company.id,
        title: `Send to ${payload.contact.name}: ${payload.subject}`,
        body: `To: ${payload.contact.name} <${payload.contact.email}>\nSubject: ${payload.subject}\n\n${bodyText(payload)}${afterText(payload, play)}`,
        dueAt: nextBusinessTime(customer, now()),
        marker,
      });
      store.finishExecution(runId, kind, 'done', id);
      records.push(id);
    } catch (error) {
      // `certain`: the CRM refused, so nothing was written. Otherwise the outcome is unknown.
      problem = error instanceof CrmError ? error : new CrmError('the CRM connection broke', false);
      store.finishExecution(runId, kind, problem.certain ? 'failed' : 'unknown', null);
    }
  }

  // An unknown outcome is never retried, because that could create a second task.
  let status: Run['status'];
  if (!problem) status = 'done';
  else if (problem.certain) status = 'write_failed';
  else status = 'write_unknown';
  return store.tx((): Decision => {
    store.setRun(runId, { status, ...(problem ? { code: 'CRM_FAILED', detail: problem.message } : {}) });
    if (records.length) store.event('written', { text: `Written to the CRM: ${records.join(', ')}. No email was sent.`, records }, now(), runId);
    if (!problem) return { ok: true, detail: `Written to the CRM: ${records.join(', ')}`, records };
    const next = problem.certain ? 'Nothing was written for that step. It can be approved again.' : 'It may or may not have been written, so it was not repeated. Run "gtm resolve" to look for it.';
    store.event('write_problem', { text: `The CRM had a problem: ${problem.message}. ${next}`, code: 'CRM_FAILED' }, now(), runId);
    return no('CRM_FAILED', `${problem.message}. ${next}`);
  });
}

/** For a write that timed out or was cut off: look for it in the CRM instead of trying again. */
export async function resolve(kit: Kit, runId: string): Promise<Decision> {
  const draft = kit.store.latestDraft(runId);
  const open = kit.store.executions(runId).filter((e) => e.status === 'unknown' || e.status === 'started');
  if (!draft || open.length === 0) return no('NOTHING_TO_RESOLVE', 'every write for this run is settled');
  // A write can take up to 15 seconds per attempt. Looking too early could call it missing just before it lands.
  if (open.some((e) => kit.now().getTime() - new Date(e.at).getTime() < 120_000)) return no('TOO_SOON', 'the write may still be on its way. Try again in two minutes');
  const records: string[] = [];
  try {
    for (const e of open) {
      const found = await kit.crm.findWrite(draft.payload.company.id, e.kind, e.marker);
      kit.store.finishExecution(runId, e.kind, found ? 'done' : 'failed', found);
      if (found) records.push(found);
    }
  } catch (error) { if (!(error instanceof CrmError)) throw error; return refuse(kit, runId, no('CRM_FAILED', error.message)); }
  const allDone = kit.store.executions(runId).every((e) => e.status === 'done');
  const detail = allDone ? `Found in the CRM: ${records.join(', ')}` : 'Not in the CRM, so it was not written. It can be approved again';
  kit.store.setRun(runId, { status: allDone ? 'done' : 'write_failed' });
  kit.store.event('resolved', { text: `${detail}.` }, kit.now(), runId);
  return { ok: true, detail, records };
}
