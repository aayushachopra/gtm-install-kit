// The path of one signal: decide, draft, check, ask a person, check again, write.
// execute() is the only function in this kit that writes to a CRM.
import { join } from 'node:path';
import { connectCrm } from '../crm/index.ts';
import { CrmError, type Company, type Crm } from '../crm/types.ts';
import { checkDraft, evidenceFor, looksLikeOrders, templateWriter, type Writer, type Written } from '../drafting/draft.ts';
import { ModelError } from '../drafting/model.ts';
import { approverNamed, approversListed, blocked, contactStop, nextBusinessTime, plan, requestAction, shortfall, skipped, type Stop } from '../fit/policy.ts';
import { loadCustomer, type Customer, type Play, type Scalar, type Signal, type Write } from '../fit/rules.ts';
import { score, test } from '../fit/score.ts';
import { connectSources } from '../news/sources/index.ts';
import { SourceError, type Sources } from '../news/sources/types.ts';
import { hash, newId, Store, type Draft, type Payload, type Run, type Event } from './store.ts';

export type Kit = {
  /** Read again from disk each time, so a rules change takes effect at once. */
  customer: () => Customer;
  store: Store;
  crm: Crm;
  writer: Writer;
  now: () => Date;
  /** Other places to look. None of them can write. */
  sources?: Sources;
};
export type Outcome = { ok: true; runId: string } | ({ ok: false; runId: string | null } & Stop);
export type Decision = { ok: true; detail: string; records: string[] } | { ok: false; code: string; detail: string };
const no = (code: string, detail: string): Decision => ({ ok: false, code, detail });

export function openKit(root: string, id: string, writer: Writer = templateWriter): Kit {
  const customer = loadCustomer(root, id);
  const kit: Kit = { customer: () => loadCustomer(root, id), store: new Store(join(customer.dir, '.state', 'kit.db')), crm: connectCrm(customer), writer, now: () => new Date() };
  kit.sources = connectSources(customer, kit.store, () => kit.now());
  return kit;
}

const ACTION: Record<Write, string> = { create_task: 'a task to send this email', log_note: 'a note on the company record' };
export const describeWrites = (writes: Write[]) => writes.map((w) => ACTION[w]).join(' and ');
export const bodyText = (payload: Payload) => payload.lines.map((l) => l.say).join('\n\n');
/** What comes after the email, for the approver and for the task: the seller's own next steps, and who holds the budget. */
export function afterEmail(payload: Payload, play: Play | undefined): { steps: string[]; budget: string } {
  const steps = (payload.follow_up ?? []).map((s) => `Day ${s.day}, ${s.channel}: ${s.do}`);
  const budget = payload.budget_owner ? `Budget owner on record: ${payload.budget_owner.name}, ${payload.budget_owner.title}. This draft goes to ${payload.contact.name}.`
    // Nobody else holds the budget, and the person this goes to has one of the play's own budget titles.
    : play?.budget_owner.some((t) => payload.contact.title.toLowerCase().includes(t.toLowerCase())) ? `This draft goes to the budget owner on record: ${payload.contact.name}, ${payload.contact.title}.`
    : play?.budget_owner.length ? `No budget owner on record. Titles to look for: ${play.budget_owner.join(', ')}.` : '';
  return { steps, budget };
}
const AFTER = 'After this email (yours to do; nothing here is sent for you):';
function afterText(payload: Payload, play: Play | undefined): string {
  const { steps, budget } = afterEmail(payload, play);
  return [steps.length ? `${AFTER}\n${steps.map((s) => `- ${s}`).join('\n')}` : '', budget].filter(Boolean).map((part) => `\n\n${part}`).join('');
}
const pausedStop = (kit: Kit): Stop | null => { const p = kit.store.paused(); return p ? blocked('PAUSED', `${p.by} paused the agent: ${p.reason}`) : null; };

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

/** Someone, or some agent, asks for an action by name. This only answers and records. It never acts. */
export function askPermission(kit: Kit, action: string, who: string): Stop | null {
  const stop = requestAction(kit.customer(), action);
  if (stop) kit.store.event('action_refused', { text: `${who} asked to "${action.slice(0, 60)}". Refused: ${stop.detail}`, code: stop.code, action: action.slice(0, 60) }, kit.now());
  return stop;
}

/** Adds what the CRM does not say, and never replaces what it does. Where the two would lead to different answers, a person is asked. */
async function fillGaps(kit: Kit, customer: Customer, company: Company, runId: string): Promise<void> {
  acceptedFacts(kit, customer, company);
  const data = kit.sources?.data;
  const fields = Object.keys(customer.config.sources.apollo?.fields ?? {});
  // Asked only when it could help, because each question can cost a credit.
  if (!data || !fields.some((f) => company.facts[f] === undefined)) return;
  try {
    const found = await data.enrich(company.domain);
    if (!found) return kit.store.event('gap_not_filled', { text: `${data.label} does not know ${company.name}.` }, kit.now(), runId);
    const added = fields.filter((f) => company.facts[f] === undefined && found.facts[f] !== undefined);
    for (const f of added) { company.facts[f] = found.facts[f]!; (company.provenance ??= {})[f] = { from: data.live ? 'apollo' : 'sample', at: kit.now().toISOString(), ref: found.ref }; }
    if (added.length) kit.store.event('gap_filled', { text: `${data.label} filled in ${added.map((f) => `${f.replace(/_/g, ' ')}: ${found.facts[f]}`).join(', ')}.` }, kit.now(), runId);
    for (const r of [...customer.criteria, ...customer.disqualifiers]) {
      const f = r.when.field;
      if (added.includes(f) || found.facts[f] === undefined || company.facts[f] === undefined || test(r.when, company.facts) === test(r.when, found.facts)) continue;
      kit.store.event('disagreement', { text: `The CRM says ${f.replace(/_/g, ' ')} is ${company.facts[f]} and ${data.label} says ${found.facts[f]}. The CRM was used. Worth asking.`, rule: r.plain, domain: company.domain }, kit.now(), runId);
    }
  } catch (error) {
    if (!(error instanceof SourceError)) throw error;
    // An unanswered question stays unknown. It is never read as a no.
    kit.store.event('gap_not_filled', { text: `Nothing was filled in, because ${error.message}.`, capped: error.capped }, kit.now(), runId);
  }
}

/** Facts a person accepted from research. The newest wins, an old one lapses, and a value in the CRM always comes first. */
function acceptedFacts(kit: Kit, customer: Customer, company: Company): void {
  const days = customer.config.sources.job_boards?.fact_days ?? 180;
  const fresh = kit.store.eventsOf('fact_accepted').filter((e) => e.data['domain'] === company.domain && kit.now().getTime() - new Date(e.at).getTime() <= days * 86_400_000);
  const newest = new Map(fresh.map((e) => [e.data['field'] as string, e]));
  for (const [field, e] of newest) {
    if (company.facts[field] !== undefined) continue;
    company.facts[field] = e.data['value'] as Scalar;
    (company.provenance ??= {})[field] = { from: 'person', at: e.at, ref: (e.data['ref'] as string | null | undefined) ?? 'accepted from a job posting' };
  }
}

// These can turn out differently later, so the same signal may be tried again.
const RETRY = new Set(['NEEDS_RESEARCH', 'NO_CRM_RECORD', 'NO_CONTACT', 'RECENT_TOUCH', 'PAUSED', 'OPTOUT_UNKNOWN']);

function duplicate(kit: Kit, customer: Customer, signal: Signal): string | null {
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

function recentTouch(kit: Kit, customer: Customer, companyId: string, name: string, exceptRun: string): Stop | null {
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

/** News that arrived during a pause and has not been worked since, as the stopped runs that hold it. */
export const missedWhilePaused = (kit: Kit): Run[] => kit.store.runs().filter((r, i, all) => r.status === 'blocked' && r.code === 'PAUSED' && !all.slice(i + 1).some((x) => x.signal_id === r.signal_id));

/**
 * News that arrives during a pause is not worked. It is kept once as a stopped run, so it is listed with everything else that was stopped
 * and can be brought in again under the same id. News the kit has already dealt with, or already holds from this pause, only leaves a line in the history.
 */
function keptWhilePaused(kit: Kit, customer: Customer, signal: Signal, pause: Stop): string | null {
  const { store, now } = kit;
  return store.tx(() => {
    if (duplicate(kit, customer, signal) !== null || store.runsFor(signal.id).at(-1)?.code === pause.code) { store.event('signal_refused', { text: `Signal ${signal.id} arrived while the agent was paused. Nothing was done.`, code: pause.code }, now()); return null; }
    const runId = newId();
    store.addSignal(signal, now());
    store.addRun({ id: runId, signal_id: signal.id, status: 'started', rules_hash: customer.rulesHash, created_at: now().toISOString() });
    store.event('signal_received', { text: `Signal: ${signal.detail} (${signal.source}, seen ${signal.seen_at.slice(0, 10)}).` }, now(), runId);
    store.setRun(runId, { status: 'blocked', code: pause.code, detail: 'arrived while the agent was paused' });
    store.event('blocked', { text: `Blocked: arrived while the agent was paused (${pause.detail}). Nothing was looked up or written. Once the agent is running, bring this news in again under the same id.`, code: pause.code }, now(), runId);
    return runId;
  });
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

/** The gate shared by approve, reject, edit and execute: agent mode, approver, run status, content hash, expiry. */
function decidable(kit: Kit, customer: Customer, runId: string, by: string, seenHash: string): { run: Run; draft: Draft } | Decision {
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
const refuse = (kit: Kit, runId: string, d: Decision, crm?: { by: string }): Decision => {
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

/** Phase one of approval: a single-use grant bound to the payload hash, rules hash, account and approver. Writes nothing to the CRM. */
export function issueApproval(kit: Kit, runId: string, by: string, seenHash: string): { ok: true; approvalId: string } | Decision {
  const customer = kit.customer();
  const approver = approverNamed(customer, by) ?? by;
  return kit.store.tx(() => {
    const checked = decidable(kit, customer, runId, approver, seenHash);
    if ('ok' in checked) return refuse(kit, runId, checked);
    const { draft } = checked;

    const id = newId();
    const expires = new Date(kit.now().getTime() + customer.limits.approval_expires_minutes * 60_000);
    kit.store.addApproval({
      id, draft_id: draft.id, payload_hash: draft.payload_hash, rules_hash: customer.rulesHash, target: draft.payload.company.id, approver,
      created_at: kit.now().toISOString(), expires_at: expires.toISOString(), spent_at: null,
    });

    kit.store.event('approved', { text: `${approver} approved version ${draft.version} of the draft.`, by: approver }, kit.now(), runId);
    return { ok: true as const, approvalId: id };
  });
}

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

export async function approve(kit: Kit, runId: string, by: string, seenHash: string): Promise<Decision> {
  const a = issueApproval(kit, runId, by, seenHash);
  return 'approvalId' in a ? execute(kit, runId, a.approvalId) : a;
}

export const REJECT_REASONS = { account: 'Wrong account', timing: 'Wrong time', person: 'Wrong person', message: 'Wrong message' } as const;
export type RejectReason = keyof typeof REJECT_REASONS;

export function reject(kit: Kit, runId: string, by: string, seenHash: string, reason: string, note = ''): Decision {
  const customer = kit.customer();
  by = approverNamed(customer, by) ?? by;
  return kit.store.tx(() => {
    const d = decidable(kit, customer, runId, by, seenHash);
    if ('ok' in d) return refuse(kit, runId, d);
    const part = partlyWritten(kit, runId);
    if (part) return part;
    if (!Object.hasOwn(REJECT_REASONS, reason)) return no('NEEDS_REASON', 'choose a reason, so the rules can improve');
    const why = REJECT_REASONS[reason as RejectReason];
    kit.store.setRun(runId, { status: 'rejected', code: 'REJECTED', detail: why });
    kit.store.event('rejected', { text: `${by} rejected it. ${why}.${note ? ` "${note.slice(0, 300)}"` : ''} Nothing was written.`, by, reason, note: note.slice(0, 300) }, kit.now(), runId);
    return { ok: true, detail: 'Rejected. Nothing was written.', records: [] };
  });
}

/** A person rewrites the draft. It becomes a new version, is checked like any other, and still needs approval. */
export function edit(kit: Kit, runId: string, by: string, seenHash: string, subject: string, says: string[]): Decision {
  const customer = kit.customer();
  by = approverNamed(customer, by) ?? by;
  return kit.store.tx(() => {
    const d = decidable(kit, customer, runId, by, seenHash);
    if ('ok' in d) return refuse(kit, runId, d);
    const part = partlyWritten(kit, runId);
    if (part) return part;
    const old = d.draft.payload;
    if (says.length !== old.lines.length) return no('BAD_EDIT', 'the edit does not match the draft');
    const clean = (s: string) => s.replace(/\r\n/g, '\n').trim();
    const lines = old.lines.map((l, i) => ({ say: clean(says[i]!), evidence: l.evidence })).filter((l) => l.say);
    const play = customer.plays.find((p) => p.id === old.play.id)!;
    const problems = checkDraft({ subject: clean(subject), lines }, old.evidence, customer, play);
    if (problems.length) return no(problems[0]!.code, `your edit was not saved: ${problems.map((p) => p.detail).join('; ')}`);
    const payload: Payload = { ...old, subject: clean(subject), lines };
    kit.store.addDraft({ id: newId(), run_id: runId, version: d.draft.version + 1, payload, payload_hash: hash(payload), author: by, created_at: d.draft.created_at });
    kit.store.event('edited', { text: `${by} edited the draft. Version ${d.draft.version + 1} passed the checks and needs approval.`, by }, kit.now(), runId);
    return { ok: true, detail: 'Edit saved and checked. Read it once more, then approve.', records: [] };
  });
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

/** After part of an approval has reached the CRM, the text can no longer be changed or turned down as if nothing happened. */
function partlyWritten(kit: Kit, runId: string): Decision | null {
  return kit.store.executions(runId).some((e) => e.status !== 'failed') ? no('PARTLY_WRITTEN', 'part of this is already in the CRM. Approve it again to finish the rest') : null;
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

export function setPaused(kit: Kit, paused: boolean, by: string, reason: string): Decision {
  const customer = kit.customer();
  const listed = approverNamed(customer, by);
  if (!listed) return no('NOT_AN_APPROVER', `${by || 'nobody'} is not an approver. ${approversListed(customer)}`);
  by = listed;
  if (!!kit.store.paused() === paused) return no('NO_CHANGE', paused ? 'the agent is already paused' : 'the agent is not paused');
  kit.store.event(paused ? 'paused' : 'resumed', { text: `${by} ${paused ? 'paused' : 'resumed'} the agent. ${reason}`, by, reason }, kit.now());
  const missed = paused ? 0 : missedWhilePaused(kit).length;
  const one = missed === 1;
  const news = missed ? ` ${missed} ${one ? 'piece' : 'pieces'} of news arrived while the agent was paused and ${one ? 'was' : 'were'} not worked. ${one ? 'It is' : 'They are'} listed under Left alone. To bring ${one ? 'it' : 'them'} in, send ${one ? 'it' : 'each one'} again under the same id: gtm run ${customer.id} --signal FILE, or the tool that sent it.` : '';
  return { ok: true, detail: paused ? 'Paused. No new drafts, and waiting drafts cannot be approved.' : `Running again.${news}`, records: [] };
}

/** In shadow, a reviewer must not be able to look up whether a draft was planted. True until someone has graded it. */
export const stillSecret = (kit: Kit, runId: string) => kit.store.mode().mode === 'shadow' && !!kit.store.latestDraft(runId) && !kit.store.events(runId).some((e) => e.type === 'graded');
export function story(kit: Kit, runId: string): Event[] {
  const secret = stillSecret(kit, runId);
  return kit.store.events(runId).filter((e) => !(secret && e.type === 'planted'));
}
/** A time in the customer's own time zone. */
export const localTime = (kit: Kit, at: string) => new Intl.DateTimeFormat('en-US', { timeZone: kit.customer().config.timezone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(at));
export function explain(kit: Kit, runId: string): string {
  return kit.store.run(runId) ? story(kit, runId).map((e) => `${localTime(kit, e.at)}  ${e.data['text']}`).join('\n') : 'There is no such run.';
}

/** The same run for an engineer: order, codes, hashes and record ids. */
export function explainTechnical(kit: Kit, runId: string): string {
  const { store } = kit;
  const run = store.run(runId);
  if (!run) return 'There is no such run.';
  const short = (h: string) => h.slice(0, 12);
  return [
    `run ${run.id}  signal ${run.signal_id}  status ${run.status}${run.code ? `  code ${run.code}` : ''}  rules ${short(run.rules_hash)}${run.rules_hash === kit.customer().rulesHash ? '' : ' (not the current rules)'}`,
    ...store.drafts(runId).map((d) => `draft v${d.version}  ${short(d.payload_hash)}  by ${d.author}`),
    ...store.approvalsFor(runId).map((a) => `approval ${a.id}  draft ${short(a.payload_hash)}  rules ${short(a.rules_hash)}  by ${a.approver}  ${a.spent_at ? `used ${a.spent_at}` : `unused, expires ${a.expires_at}`}`),
    ...store.executions(runId).map((e) => `write ${e.kind}  ${e.status}  record ${e.record_id ?? 'none'}  marker ${e.marker}`),
    ...store.events(runId).map((e) => `#${e.seq}  ${e.at}  ${e.type}${e.data['code'] ? `  ${e.data['code']}` : ''}${e.data['rule'] ? `  rule ${e.data['rule']}` : ''}`),
  ].join('\n');
}
