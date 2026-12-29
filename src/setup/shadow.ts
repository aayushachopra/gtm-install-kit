// Shadow: the agent reads real accounts and drafts, people grade what it wrote, and nothing can be written.
// This records grades and counts them. It cannot approve, write to a CRM or change the mode.
import { loadCriteria, type Criteria } from './criteria.ts';
import type { Company } from '../crm/types.ts';
import { evidenceFor, templateWriter } from '../drafting/draft.ts';
import type { Decision, Kit } from '../workflow/kit.ts';
import { pending } from '../workflow/queue.ts';
import { loadCases, sampleCompanies, type Result } from '../quality/evals.ts';
import { approverNamed, approversListed } from '../fit/policy.ts';
import type { StageCheck } from './status.ts';
import { RulesError, sampleSignals, type Signal } from '../fit/rules.ts';
import { score } from '../fit/score.ts';
import { hash, newId, type Event, type Payload } from '../workflow/store.ts';

export const GRADES = { send_as_is: 'Send as is', would_edit: 'Would edit', wrong_account: 'Wrong account', wrong_facts: 'Wrong facts' } as const;
export type Grade = keyof typeof GRADES;
const no = (code: string, detail: string): Decision => ({ ok: false, code, detail });
const isWrong = (as: unknown) => as === 'wrong_account' || as === 'wrong_facts';

export const gradesOf = (kit: Kit, runId: string): Event[] => kit.store.events(runId).filter((e) => e.type === 'graded');

export function grade(kit: Kit, runId: string, by: string, as: string, why = '', critical = ''): Decision {
  const { store } = kit;
  const customer = kit.customer();
  return store.tx(() => {
    if (store.mode().mode !== 'shadow') return no('NOT_IN_SHADOW', 'grades are for shadow only. Approve, edit or reject instead');
    const listed = approverNamed(customer, by);
    if (!listed) return no('NOT_AN_APPROVER', `${by || 'nobody'} is not an approver for ${customer.config.name}. ${approversListed(customer)}`);
    by = listed;
    const draft = store.latestDraft(runId);
    if (!draft) return no('NOT_FOUND', 'there is no such draft');
    if (!Object.hasOwn(GRADES, as)) return no('BAD_GRADE', `the grade must be one of: ${Object.keys(GRADES).join(', ')}`);
    if (as !== 'send_as_is' && why.trim().length < 5) return no('NEEDS_REASON', 'say why in a few words, so the rules can improve');
    if (critical && !loadCriteria(customer.dir)?.critical_errors.some((c) => c.id === critical)) return no('BAD_GRADE', `"${critical}" is not one of the critical errors`);
    if (gradesOf(kit, runId).some((e) => e.data['by'] === by && e.seq > (store.shadowFrom() ?? 0))) return no('ALREADY_GRADED', `${by} already graded this one`);
    store.event('graded', { text: `${by} graded it "${GRADES[as as Grade]}".${why.trim() ? ` "${why.trim().slice(0, 300)}"` : ''}`, by, as, why: why.trim().slice(0, 300), ...(critical ? { critical } : {}), draft_hash: draft.payload_hash }, kit.now(), runId);
    const planted = store.planted(runId);
    if (!planted) return { ok: true, detail: 'Grade recorded.', records: [] };
    return { ok: true, detail: isWrong(as) ? 'This one was planted to check the review. You caught it.' : `This one was planted. It should not have passed: ${planted.why}.`, records: [] };
  });
}

export type Progress = {
  graded: number; graders: string[]; counts: Record<Grade, number>; rate: number; critical: number; olderRules: number;
  planted: number; reviewers: { name: string; seen: number; caught: number }[];
};
/** Counts since shadow last began. Planted drafts never count toward the bar. */
export function progress(kit: Kit): Progress {
  const { store } = kit;
  const from = store.shadowFrom();
  const events = from === null ? [] : store.events().filter((e) => e.seq > from);
  const planted = new Set(events.filter((e) => e.type === 'planted').map((e) => e.run_id));
  const all = events.filter((e) => e.type === 'graded');
  const real = all.filter((e) => !planted.has(e.run_id));
  const counts = Object.fromEntries(Object.keys(GRADES).map((g) => [g, real.filter((e) => e.data['as'] === g).length])) as Record<Grade, number>;
  const hashNow = kit.customer().rulesHash;
  const runs = [...new Set(real.map((e) => e.run_id!))];
  return {
    graded: runs.length, graders: [...new Set(real.map((e) => e.data['by'] as string))], counts,
    rate: real.length ? (counts.send_as_is + counts.would_edit) / real.length : 0,
    critical: new Set(real.filter((e) => e.data['critical']).map((e) => e.run_id)).size,
    olderRules: runs.filter((r) => store.run(r)!.rules_hash !== hashNow).length, planted: planted.size,
    reviewers: [...new Set(all.map((e) => e.data['by'] as string))].map((name) => { const mine = all.filter((e) => e.data['by'] === name && planted.has(e.run_id)); return { name, seen: mine.length, caught: mine.filter((e) => isWrong(e.data['as'])).length }; }),
  };
}

/** The agreed bar, one check for each line of it. */
export function bar(kit: Kit, criteria: Criteria, evals: Result[]): StageCheck[] {
  const p = progress(kit);
  const b = criteria.go_live_bar;
  const started = kit.store.shadowFrom() !== null;
  const line = (id: string, plain: string, ok: boolean, detail: string, missed = false): StageCheck => ({ id, plain, state: ok && started ? 'pass' : missed ? 'fail' : 'waiting', detail, required: true });
  const passed = evals.filter((e) => e.pass).length;
  return [
    line('graded', `${b.shadow_drafts_graded} shadow drafts graded`, p.graded >= b.shadow_drafts_graded, `${p.graded} of ${b.shadow_drafts_graded}${p.olderRules ? `. ${p.olderRules} ${p.olderRules === 1 ? 'was' : 'were'} written under earlier rules` : ''}`),
    line('graders', `Graded by at least ${b.graded_by_at_least} people`, p.graders.length >= b.graded_by_at_least, p.graders.join(', ') || 'Nobody yet'),
    line('no-critical', b.critical_errors_in_shadow ? `No more than ${b.critical_errors_in_shadow} critical errors` : 'No critical errors', p.critical <= b.critical_errors_in_shadow, `${p.critical} found`, p.critical > b.critical_errors_in_shadow),
    line('good-rate', `${Math.round(b.send_as_is_or_minor_edit_rate * 100)}% good as they are or after a small edit`, p.graded > 0 && p.rate >= b.send_as_is_or_minor_edit_rate, p.graded ? `${Math.floor(p.rate * 100)}%: ${p.counts.send_as_is} as is, ${p.counts.would_edit} with an edit, ${p.counts.wrong_account + p.counts.wrong_facts} wrong` : 'No grades yet', p.graded >= b.shadow_drafts_graded),
    line('bar-tests', 'Every charter test passes', passed === evals.length && passed > 0, `${passed} of ${evals.length}`, passed !== evals.length),
  ];
}

/** Adds three bad drafts from the sample accounts, to see whether the reviewers are reading. The history says which. The page does not until they are graded. */
export async function plant(kit: Kit): Promise<Decision> {
  const { store, now } = kit;
  const customer = kit.customer();
  if (store.mode().mode !== 'shadow') return no('NOT_IN_SHADOW', 'drafts are only planted in shadow');
  if (pending(kit).some(({ run }) => store.planted(run.id) && !gradesOf(kit, run.id).length)) return no('ALREADY_PLANTED', 'planted drafts are still waiting to be graded');
  const companies = sampleCompanies(customer);
  const signals = sampleSignals(customer, now());
  const spec = loadCases(customer);
  type Pick = { signal: Signal; company: Company; play: ReturnType<typeof kit.customer>['plays'][number]; contact: Company['contacts'][number] };
  const pick = (id: string): Pick | null => {
    const signal = signals.find((s) => s.id === id);
    const company = structuredClone(companies.find((c) => c.domain === signal?.domain));
    const play = customer.plays.find((p) => p.signal === signal?.type);
    const contact = play?.audience.map((t) => company?.contacts.find((c) => c.title.toLowerCase().includes(t.toLowerCase()))).find(Boolean) ?? company?.contacts[0];
    return signal && company && play && contact ? { signal, company, play, contact } : null;
  };
  const from = (codes: string[]) => spec.cases.filter((c) => codes.includes(c.expect) && !c.facts && !c.say && c.age_days === undefined).map((c) => pick(c.signal)).filter((p): p is Pick => p !== null);
  const good = [spec.good_signal, ...spec.cases.filter((c) => c.expect === 'waiting').map((c) => c.signal)].filter((s, i, a) => a.indexOf(s) === i).map(pick).filter((p): p is Pick => p !== null);
  const wrong = from(['POOR_FIT', 'DISQUALIFIED'])[0];
  if (!wrong || !good[0]) throw new RulesError('planting needs a good_signal and one "must stop" case in evals/cases.yaml (POOR_FIT or DISQUALIFIED) whose sample account has a contact');
  // A different account for each where the samples allow it, so three drafts do not look alike.
  const optedOut = structuredClone(good.find((g) => g.company.id !== good[0]!.company.id) ?? good[0]);
  optedOut.contact.doNotContact = true;
  optedOut.company.contacts = optedOut.company.contacts.map((c) => c.id === optedOut.contact.id ? { ...c, doNotContact: true } : c);
  const verdict = score(customer, wrong.company.facts);
  const set: { p: Pick; kind: string; why: string; extra?: string }[] = [
    { p: wrong, kind: 'wrong account', why: verdict.disqualifiedBy ? `${wrong.company.name} is ruled out: ${verdict.disqualifiedBy.plain.toLowerCase()}` : `${wrong.company.name} scores ${verdict.percent} and needs ${verdict.needed}` },
    { p: good[0], kind: 'invented number', why: 'nobody approved the 37% claim', extra: 'Teams like yours save 37% in the first year.' },
    { p: optedOut, kind: 'opted-out contact', why: `${optedOut.contact.name} asked not to be contacted` },
  ];
  for (const { p, kind, why, extra } of set) {
    const brief = { customer, ...p };
    const written = await templateWriter.write(brief);
    const lines = extra ? [...written.lines.slice(0, -1), { say: extra, evidence: [] }, written.lines.at(-1)!] : written.lines;
    // Its own company id, so a planted draft can never hold up a real one for the same account.
    const payload: Payload = {
      company: { id: `planted-${newId()}`, name: p.company.name, domain: p.company.domain }, contact: { id: p.contact.id, name: p.contact.name, title: p.contact.title, email: p.contact.email },
      play: { id: p.play.id, name: p.play.plain }, writes: ['create_task'], subject: written.subject, lines, evidence: evidenceFor(brief),
    };
    const runId = newId();
    const id = `planted-${runId}`;
    store.tx(() => {
      const s = score(customer, p.company.facts);
      store.addSignal({ ...p.signal, id }, now());
      store.addRun({ id: runId, signal_id: id, status: 'started', rules_hash: customer.rulesHash, created_at: now().toISOString() });
      store.event('signal_received', { text: `Signal: ${p.signal.detail} (${p.signal.source}, seen ${p.signal.seen_at.slice(0, 10)}).` }, now(), runId);
      store.event('looked_up', { text: `Looked up ${p.company.name}.`, company: p.company }, now(), runId);
      store.event('planted', { text: `Planted to check the review: ${kind}. Checks were skipped on purpose, and it can never be written.`, kind, why }, now(), runId);
      store.addDraft({ id: newId(), run_id: runId, version: 1, payload, payload_hash: hash(payload), author: templateWriter.label, created_at: now().toISOString() });
      store.setRun(runId, { status: 'waiting', score: s, priority: s.percent });
    });
  }
  return { ok: true, detail: 'Three bad drafts are in the queue. The page will not say which until they are graded.', records: [] };
}
