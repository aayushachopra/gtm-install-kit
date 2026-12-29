// Where a customer's install stands, read from real state. The terminal, the page and the walkthrough all use this.
// It only reads. It cannot confirm a rule, approve a draft or change the mode.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readVerified } from './connections.ts';
import { changedSinceSigned, entitlementsMatch, loadCriteria, signatureLine } from './criteria.ts';
import { coverage, loadFrozen, runEvals, type Result } from '../quality/evals.ts';
import type { Kit } from '../workflow/engine.ts';
import { doctor, onlyNotesDiffer, readLog, lastDecision, sourceProblems, unreadRuleParts, type Check } from './handoff.ts';
import { bar } from './shadow.ts';
import { missingLimits, type Customer } from '../fit/rules.ts';

export type StageCheck = { id: string; plain: string; state: 'pass' | 'fail' | 'waiting' | 'not_needed'; detail: string; fix?: string; required: boolean };
export type Stage = { n: 1 | 2 | 3 | 4 | 5 | 6; name: string; state: 'done' | 'in_progress' | 'not_started'; checks: StageCheck[] };
export type InstallStatus = { customer: string; mode: 'sample' | 'shadow' | 'approval'; stages: Stage[]; next: string };
export const STAGES = ['Install', 'Rules as code', 'Lead install sessions', 'Fix in production', 'Build for reuse', 'The record'] as const;

/** The slow part, kept apart so a page can reuse it: every connection and every test. */
export type Evidence = { doctor: Check[]; evals: Result[]; rulesHash: string };
export async function gather(kit: Kit): Promise<Evidence> {
  const customer = kit.customer();
  const { shared, own } = await runEvals(customer);
  return { doctor: await doctor(customer, kit.crm, kit.sources), evals: [...shared, ...own], rulesHash: customer.rulesHash };
}

const check = (id: string, plain: string, ok: boolean, detail: string, fix = '', required = true): StageCheck => ({ id, plain, state: ok ? 'pass' : 'fail', detail, ...(ok || !fix ? {} : { fix }), required });
const waiting = (c: StageCheck): StageCheck => c.state === 'fail' ? { ...c, state: 'waiting' } : c;
const paper = (c: Customer, file: string) => existsSync(join(c.dir, 'handoff', file)) ? readFileSync(join(c.dir, 'handoff', file), 'utf8') : '';

export function status(kit: Kit, e: Evidence, root: string): InstallStatus {
  const c = kit.customer();
  const id = c.id;
  const proposed = c.all.filter((a) => a.rule.status === 'proposed');
  const passed = e.evals.filter((r) => r.pass).length;
  const wins = c.deals.filter((d) => d.outcome === 'won').length;
  const broken = e.doctor.filter((d) => !d.ok && d.connection);
  const limits = missingLimits(c);
  const sources = sourceProblems(c);
  const unread = unreadRuleParts(c);
  const log = readLog(root, id);
  const { mode } = kit.store.mode();
  const decision = lastDecision(kit.store);
  const criteria = loadCriteria(c.dir);
  const signed = criteria?.status === 'confirmed' && entitlementsMatch(c, criteria);
  // Says which agreed part changed. When only the permissions did, the older sentence still says it all.
  const changedParts = criteria?.status === 'confirmed' ? changedSinceSigned(c, criteria) : [];
  const unsigned = changedParts.length === 1 && changedParts[0] === 'what the agent may do' ? 'The charter changed after they were signed' : signatureLine(c, criteria).detail.replace(/\. Fix: .*$/, '');
  const covered = coverage(c, e.evals);
  const gaps = covered.filter((x) => !x.cases.length);
  const acceptance = paper(c, 'acceptance.md');
  const misfires = loadFrozen(c, 'misfires');
  const open = misfires.filter((m) => m.status === 'open');
  const unbroken = (() => { try { return { ok: true, detail: `${kit.store.verify()} entries` }; } catch (x) { return { ok: false, detail: (x as Error).message }; } })();
  // Stage 4 is practice, so it is read from the record: a pause, a resume and a misfire each leave an entry. "gtm explain" only reads, so it leaves nothing to check.
  const practised = (type: string) => kit.store.events().some((x) => x.type === type);
  const provenOn = (c.config.crm.adapter === 'salesforce' ? readVerified(c).salesforce : readVerified(c).hubspot)?.on;
  const checks: StageCheck[][] = [
    [
      check('deals', 'Closed deals are in', wins > 0 && wins < c.deals.length, `${wins} wins and ${c.deals.length - wins} losses`, 'Ask for the last 10 wins and 5 losses, and save them in inputs/deals.csv.'),
      check('connections', 'Every connection answers', broken.length === 0, broken.map((b) => b.detail).join(' ') || 'No connection reports a problem', `gtm doctor ${id}`),
      ...(c.config.crm.adapter !== 'local' ? [waiting(check('verified', 'The CRM connection was proven on a test account', !!provenOn, provenOn ? `Verified live on ${provenOn}` : 'Stand-in only', `gtm verify ${id}`, false))]
        : [{ id: 'verified', plain: 'The CRM connection was proven on a test account', state: 'not_needed' as const, detail: 'This customer is on sample data', required: false }]),
      // Only a live CRM can leave a rule with nothing to read. The sample CRM holds every fact, so it gets no line here.
      ...(c.config.crm.adapter !== 'local' ? [check('fields', 'Every confirmed rule has a CRM field to read', unread.length === 0, unread.map((u) => u.problem).join(' ') || 'Each one is matched', 'Add each one to crm.fields in customer.yaml, or reject the rule.')] : []),
      check('second-approver', 'Someone other than the founder can approve', c.config.approvers.some((a) => !a.founder), c.config.approvers.map((a) => a.name).join(', '), 'Add a second approver in customer.yaml.'),
    ],
    [
      check('criteria', 'The acceptance criteria are signed', signed, signed ? `Signed by ${criteria!.confirmed_by} on ${criteria!.confirmed_at}` : criteria?.status === 'confirmed' ? (onlyNotesDiffer(c, criteria) ? 'They say the agent reads notes, and on Salesforce it reads none. Nothing else changed. Sign them again' : unsigned) : 'Not signed', `gtm confirm ${id} --criteria --by NAME`),
      check('rules-decided', 'Every rule has been decided', c.all.length > 0 && proposed.length === 0, proposed.length ? `${proposed.length} waiting: ${proposed.map((p) => p.rule.plain.replace(/^Unspoken: /, '')).join('; ')}` : `${c.all.length} rules decided`, `gtm confirm ${id}`),
      check('limits', 'Every charter limit is set', limits.length === 0, limits.length ? `Not set: ${limits.join(', ')}` : 'All set', `gtm confirm ${id}`),
      check('sources', 'Every rule points at a real deal, quote or decision', sources.length === 0, sources.join('. ') || 'All sources check out', 'Correct the source in the YAML file.'),
      check('charter-tests', 'The agent keeps to its charter', passed === e.evals.length && passed > 0, `${passed} of ${e.evals.length} tests pass`, `gtm eval ${id}`),
      check('coverage', 'Every rule has a test behind it', gaps.length === 0, gaps.length ? `No passing test: ${gaps.map((g) => g.id).join(', ')}` : `${covered.length} rules and critical errors covered`, `gtm eval ${id} --coverage`),
    ],
    [
      waiting(check('shadow', 'The agent has run in shadow', kit.store.shadowFrom() !== null, kit.store.shadowFrom() !== null ? 'Started' : 'Not started', `gtm shadow ${id} --by NAME`)),
      ...(criteria ? bar(kit, criteria, e.evals) : []),
      waiting(check('go-live', 'Go-live is recorded', mode === 'approval', decision ? `${decision.data['text']}` : 'Not yet decided', `gtm go-live ${id} --by NAME`)),
    ],
    [
      waiting(check('running', 'The agent is working on real accounts', mode !== 'sample', mode === 'sample' ? 'Not yet. It is on sample data' : MODE_SAYS[mode], 'Finish stage 3 first.')),
      waiting(check('pause-practised', 'Someone has stopped the agent once', practised('paused'), practised('paused') ? 'A pause is on record' : 'Not yet practised', `gtm pause ${id} --by NAME --reason "Practice"`)),
      waiting(check('resume-practised', 'Someone has started it again', practised('resumed'), practised('resumed') ? 'A resume is on record' : 'Not yet practised', `gtm resume ${id} --by NAME`)),
      { id: 'explain-practised', plain: 'Someone has asked why it did something', state: 'waiting', detail: `By hand. The kit keeps no record of this. Run gtm explain ${id} <run> once with the customer`, required: false },
      waiting(check('misfire-practised', 'A wrong decision has been turned into a test', misfires.length > 0, misfires.length ? `${misfires.length} reported` : 'Not yet practised', `gtm misfire ${id} <run> --by NAME --what "what went wrong" --cause controls --belongs customer_rules`)),
      check('open-misfires', 'No misfire is open', open.length === 0, open.map((m) => `${m.id}: ${m.what}`).join('; ') || (misfires.length ? `${misfires.length} reported and closed` : 'None reported'), 'Fix a rule or a check, then: gtm misfire close'),
      check('history', 'The history is unbroken', unbroken.ok, unbroken.detail, 'Restore the last good copy of the .state folder.'),
      check('rollback', 'Someone can stop it without a meeting', !!criteria?.rollback_trigger && signed, changedParts.length ? unsigned : criteria?.rollback_trigger ?? 'No trigger agreed', changedParts.length ? `gtm confirm ${id} --criteria --by NAME` : 'Agree a rollback trigger in acceptance-criteria.yaml.'),
    ],
    [check('install-log', 'This install was timed', !!log?.result, log?.result ? `${log.result.minutes} minutes, ${log.result.engineLines ?? 'uncounted'} engine lines changed` : log ? 'The log is still open' : 'No install log', `gtm install-log ${log ? 'stop' : 'start'} ${id}`)],
    [
      check('acceptance', 'The acceptance report matches the rules in use', acceptance.includes(c.rulesHash.slice(0, 12)), acceptance ? 'Written for a rules version' : 'Not written yet', `gtm accept ${id}`),
      check('daily-guide', 'The sales team has its daily guide', !!paper(c, 'daily-guide.md'), 'handoff/daily-guide.md', `gtm accept ${id}`),
    ],
  ];
  const stages = checks.map((list, i): Stage => {
    const need = list.filter((x) => x.required && x.state !== 'not_needed');
    const good = need.filter((x) => x.state === 'pass').length;
    return { n: (i + 1) as Stage['n'], name: STAGES[i]!, state: need.length > 0 && good === need.length ? 'done' : good > 0 ? 'in_progress' : 'not_started', checks: list };
  });
  const todo = stages.filter((s) => s.state !== 'done').flatMap((s) => s.checks).find((x) => x.required && (x.state === 'fail' || x.state === 'waiting'));
  return { customer: c.config.name, mode, stages, next: todo ? `${(todo.fix ?? todo.detail).replace(/\.$/, '')}. Still open: ${todo.plain.toLowerCase()}.` : 'Nothing. Every stage is done.' };
}

const MARK = { pass: 'OK  ', fail: 'FIX ', waiting: 'WAIT', not_needed: '-   ' } as const;
export const MODE_SAYS = { sample: 'on sample data', shadow: 'in shadow, nothing can be written', approval: 'live, with approvals' } as const;
const SAY = { done: 'done', in_progress: 'in progress', not_started: 'not started' } as const;
export function statusText(s: InstallStatus): string {
  return `${s.customer}: ${MODE_SAYS[s.mode]}. ${s.stages.filter((x) => x.state === 'done').length} of 6 stages done\n\n${s.stages.map((x) => `Stage ${x.n}. ${x.name}: ${SAY[x.state]}\n${x.checks.map((c) => `  ${MARK[c.state]} ${c.plain}: ${c.detail}${c.fix ? `\n         Fix: ${c.fix}` : ''}`).join('\n') || '  Nothing to check yet'}`).join('\n\n')}\n\nNext: ${s.next}`;
}

/** The page to print and sign, with today's state filled in. */
export function checklistText(s: InstallStatus, kit: Kit, now: Date): string {
  const criteria = loadCriteria(kit.customer().dir);
  const d = lastDecision(kit.store);
  return `# Install checklist: ${s.customer}

${now.toISOString().slice(0, 10)}. ${s.stages.filter((x) => x.state === 'done').length} of 6 stages done. This customer is ${MODE_SAYS[s.mode]}.

${s.stages.map((x) => `## ${x.n}. ${x.name}\n\n${x.checks.filter((k) => k.state !== 'not_needed').map((k) => `- [${k.state === 'pass' ? 'x' : ' '}] ${k.plain}`).join('\n')}\n\nGate ${x.n} checked by ____________________ on ____________`).join('\n\n')}

## Sign-off

Name and role: ____________________
Date: ____________________
Rules version: ${kit.customer().rulesHash.slice(0, 12)}
Decision on record: ${d ? d.data['text'] : 'Not yet decided'}
We go back to shadow if: ${criteria?.status === 'confirmed' ? criteria.rollback_trigger : '____________________ (the criteria are not signed)'}`;
}
