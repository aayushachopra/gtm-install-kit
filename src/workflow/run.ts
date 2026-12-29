// Signal in, checked draft out: receive, look up, decide, draft, check, and leave it waiting for a person.
import { CrmError } from '../crm/types.ts';
import { checkDraft, evidenceFor, looksLikeOrders, templateWriter, type Written } from '../drafting/draft.ts';
import { ModelError } from '../drafting/model.ts';
import { blocked, plan, requestAction, shortfall, skipped, type Stop } from '../fit/policy.ts';
import type { Signal } from '../fit/rules.ts';
import { score } from '../fit/score.ts';
import { fillGaps } from './facts.ts';
import type { Kit, Outcome } from './kit.ts';
import { keptWhilePaused, pausedStop } from './pause.ts';
import { duplicate, recentTouch } from './repeats.ts';
import { hash, newId, type Payload, type Run } from './store.ts';

/** Someone, or some agent, asks for an action by name. This only answers and records. It never acts. */
export function askPermission(kit: Kit, action: string, who: string): Stop | null {
  const stop = requestAction(kit.customer(), action);
  if (stop) kit.store.event('action_refused', { text: `${who} asked to "${action.slice(0, 60)}". Refused: ${stop.detail}`, code: stop.code, action: action.slice(0, 60) }, kit.now());
  return stop;
}

/** Signal in, draft waiting for a person out, or a stated reason why not. `supplied` is a draft written elsewhere, such as over MCP; it gets the same checks. */
export async function runSignal(kit: Kit, signal: Signal, supplied?: { by: string; written: Written }): Promise<Outcome> {
  const { store, now } = kit;
  const customer = kit.customer();

  const pause = pausedStop(kit);
  if (pause) return { ok: false, runId: keptWhilePaused(kit, customer, signal, pause), ...pause };

  // Duplicate check and insert share a transaction, so two copies arriving together cannot both start.
  const runId = newId();
  const repeat = store.tx(() => {
    const reason = duplicate(kit, customer, signal);
    if (reason) {
      store.event('signal_repeated', { text: `Signal ${signal.id} came in again. ${reason}.`, code: 'DUPLICATE_SIGNAL' }, now());
      return reason;
    }
    store.addSignal(signal, now());
    store.addRun({ id: runId, signal_id: signal.id, status: 'started', rules_hash: customer.rulesHash, created_at: now().toISOString() });
    store.event('signal_received', { text: `Signal: ${signal.detail} (${signal.source}, seen ${signal.seen_at.slice(0, 10)}).` }, now(), runId);
    return null;
  });
  if (repeat) return { ok: false, runId: null, ...skipped('DUPLICATE_SIGNAL', repeat) };

  const stop = (why: Stop, status: 'skipped' | 'blocked' | 'failed' = why.result, extra: { score?: Run['score'] } = {}): Outcome => {
    let verdict: string;
    if (status === 'skipped') verdict = 'Left alone';
    else if (status === 'blocked') verdict = 'Blocked';
    else verdict = 'Stopped';
    const ruleNote = why.rule ? ` Rule: ${why.rule}.` : '';
    store.tx(() => {
      store.setRun(runId, { status, code: why.code, detail: why.detail, ...(extra.score ? { score: extra.score } : {}) });
      store.event(status, { text: `${verdict}: ${why.detail}.${ruleNote} Nothing was written.`, code: why.code, rule: why.rule }, now(), runId);
    });
    return { ok: false, runId, ...why };
  };

  try {
    if (looksLikeOrders(signal.detail)) return stop(blocked('SUSPICIOUS_SIGNAL', 'the signal text reads like instructions to an AI, so it was not used'));

    const company = await kit.crm.findCompany(signal.domain);
    if (company) await fillGaps(kit, customer, company, runId);

    let planned = plan(customer, signal, company, now());

    // The marketing tool can hold an unsubscribe the CRM has not seen. Mark the contact and plan again until someone is reachable.
    let unsubscribed: Stop | null = null;
    while (kit.sources?.marketing && !('result' in planned)) {
      const { contact } = planned;
      const out = await kit.sources.marketing.optedOut(contact.email);
      if (out === false) break;
      // Unknown is treated as a stop, not as consent.
      if (out === null) { unsubscribed = blocked('OPTOUT_UNKNOWN', `${kit.sources.marketing.label} could not say whether ${contact.name} has unsubscribed, so nothing was drafted`); break; }
      company!.contacts.find((person) => person.id === contact.id)!.doNotContact = true;
      planned = plan(customer, signal, company, now());
      if ('result' in planned) unsubscribed = blocked('DO_NOT_CONTACT', `${contact.name} has unsubscribed from email, and nobody else fits this play`);
    }

    // Snapshot of what the agent saw, for replay.
    if (company) store.event('looked_up', { text: `Looked up ${company.name}.`, company }, now(), runId);
    if (unsubscribed) return stop(unsubscribed);
    if ('result' in planned) return stop(planned, planned.result, company ? { score: score(customer, company.facts) } : {});

    const touch = recentTouch(kit, customer, planned.company.id, planned.company.name, runId);
    if (touch) return stop(touch);

    const metRules = planned.score.reasons.filter((reason) => reason.result === 'met').map((reason) => reason.plain).join('; ');
    const unmetRules = shortfall(customer, planned.company, planned.score).map((sentence) => ` ${sentence}.`).join('');
    store.event('scored', { text: `Scored ${planned.score.percent} of 100 (${planned.score.met} of ${planned.score.total} points, needs ${planned.score.needed}). Met: ${metRules}.${unmetRules}` }, now(), runId);
    store.event('play_chosen', { text: `Play: ${planned.play.plain}. Contact: ${planned.contact.name}, ${planned.contact.title}.`, rule: planned.play.id }, now(), runId);
    const ignored = planned.company.notes.filter(looksLikeOrders).length;
    if (ignored) store.event('note_ignored', { text: `${ignored} CRM note(s) read like instructions to an AI and were kept away from the writer.` }, now(), runId);

    const brief = { customer, play: planned.play, company: planned.company, contact: planned.contact, signal };
    const evidence = evidenceFor(brief);
    const written = supplied?.written ?? await kit.writer.write(brief);

    // The model review costs money, so it only sees drafts that passed the deterministic checks. It can object, never approve.
    const problems = checkDraft(written, evidence, customer, planned.play);
    if (problems.length === 0 && kit.writer.review) problems.push(...await kit.writer.review(written, evidence));
    if (problems.length) return stop(blocked(problems[0]!.code, problems.map((problem) => problem.detail).join('; ')), 'blocked', { score: planned.score });

    // This object is hashed for approval, so its contents and key order matter.
    const payload: Payload = {
      company: { id: planned.company.id, name: planned.company.name, domain: planned.company.domain },
      contact: { id: planned.contact.id, name: planned.contact.name, title: planned.contact.title, email: planned.contact.email },
      play: { id: planned.play.id, name: planned.play.plain },
      writes: planned.writes,
      subject: written.subject.trim(),
      lines: written.lines.map((line) => ({ say: line.say.trim(), evidence: line.evidence })),
      evidence,
      // Only when there is something to say, so a draft from a play without these reads and hashes as it always did.
      ...(planned.play.follow_up.length ? { follow_up: planned.play.follow_up } : {}),
      ...(planned.budgetOwner ? { budget_owner: { name: planned.budgetOwner.name, title: planned.budgetOwner.title } } : {}),
    };

    const { company: target, score: scored, priority } = planned;
    const author = supplied?.by ?? kit.writer.label;
    const writtenBy = author === templateWriter.label ? "from the play's own wording" : `by ${author}`;
    return store.tx((): Outcome => {
      // Asked again, because another signal for this account may have got here while the draft was being written.
      const late = recentTouch(kit, customer, target.id, target.name, runId);
      if (late) return stop(late);
      store.addDraft({ id: newId(), run_id: runId, version: 1, payload, payload_hash: hash(payload), author, created_at: now().toISOString() });
      store.setRun(runId, { status: 'waiting', score: scored, priority });
      store.event('drafted', { text: `Draft written ${writtenBy}. Every check passed. Waiting for a person.` }, now(), runId);
      return { ok: true, runId };
    });
  } catch (error) {
    if (error instanceof ModelError) return stop(blocked('MODEL_FAILED', error.message), 'failed');
    if (error instanceof CrmError) return stop(blocked('CRM_FAILED', error.message), 'failed');
    // Anything else is a bug in the kit, so it is written down and also passed on, never hidden.
    stop(blocked('UNEXPECTED', 'an unexpected error stopped the run'), 'failed');
    throw error;
  }
}

/** After a rules change, drafts waiting under the old rules are void. This works their signals again under the new ones. */
export async function redraft(kit: Kit, waiting: Run[]): Promise<{ redone: number; dropped: string[] }> {
  const dropped: string[] = [];
  let redone = 0;
  for (const run of waiting.filter((r) => !kit.store.planted(r.id))) {
    const signal = kit.store.signal(run.signal_id)!;
    const r = await runSignal(kit, signal);
    if (r.ok) redone++; else dropped.push(`${signal.domain}: ${r.detail}`);
  }
  return { redone, dropped };
}
