// Faults found on two real installs: news lost during a pause, refused approvals counted as approvals, stale drafts counted
// as waiting, a low score with no rule named, a budget owner called missing, and a refusal that did not list the approvers.
import { describe, expect, it } from 'vitest';
import type { Company, CrmWrite } from '../../src/crm/types.ts';
import { loadCriteria } from '../../src/setup/criteria.ts';
import { approve, edit, issueApproval, reject } from '../../src/workflow/approval.ts';
import { execute } from '../../src/workflow/execute.ts';
import type { Kit } from '../../src/workflow/kit.ts';
import { afterEmail } from '../../src/workflow/message.ts';
import { missedWhilePaused, setPaused } from '../../src/workflow/pause.ts';
import { pending } from '../../src/workflow/queue.ts';
import { runSignal } from '../../src/workflow/run.ts';
import { explain } from '../../src/workflow/story.ts';
import { rollback } from '../../src/setup/golive.ts';
import { insights } from '../../src/quality/insights.ts';
import { approverNamed, plan } from '../../src/fit/policy.ts';
import type { Customer } from '../../src/fit/rules.ts';
import { bar, grade, progress } from '../../src/setup/shadow.ts';
import { hash } from '../../src/workflow/store.ts';
import { leftPage, queue, queuePage, runPage, type Ctx } from '../../src/screens/ui/screens.ts';
import { webServer } from '../../src/screens/web.ts';
import { kitFor } from '../helpers.ts';

const ELI = 'Eli Brandt';
const MAYA = 'Maya Torres';
const ctx = (kit: Kit, acting = ELI): Ctx => ({ names: ['fieldnote'], id: 'fieldnote', kit, token: 't', acting, nonce: 'n' });
/** From now on the kit reads its rules with this change made. */
const rules = (kit: Kit, change: (c: Customer) => Customer) => { const real = kit.customer; kit.customer = () => change(real()); return () => { kit.customer = real; }; };
/** From now on the CRM answers with this change made. */
const crmNow = (kit: Kit, change: (c: Company) => void) => { const read = kit.crm.findCompany.bind(kit.crm); kit.crm.findCompany = async (d) => { const c = await read(d); if (c) change(c); return c; }; };
async function drafted(kit: Kit, signal: Parameters<typeof runSignal>[1]) {
  const r = await runSignal(kit, signal); if (!r.ok) throw new Error(r.detail);
  return { runId: r.runId, hash: kit.store.latestDraft(r.runId)!.payload_hash };
}

// ---- 1. News that arrives during a pause ----
describe('news that arrives while the agent is paused', () => {
  it('is kept where stopped news is listed, once, and resume says how many and how to bring them in', async () => {
    const { kit, signal } = kitFor();
    setPaused(kit, true, MAYA, 'checking something');
    const r = await runSignal(kit, signal('F01'));
    expect(r).toMatchObject({ ok: false, code: 'PAUSED', detail: 'Maya Torres paused the agent: checking something' });
    expect(r.runId).not.toBeNull();
    expect(kit.store.run(r.runId!)).toMatchObject({ status: 'blocked', code: 'PAUSED', detail: 'arrived while the agent was paused' });
    expect(kit.store.latestDraft(r.runId!)).toBeNull();

    const left = leftPage(ctx(kit));
    expect(left).toContain('Cedar Water Services is hiring 12 field inspectors');
    expect(left).toContain('<td>Arrived while the agent was paused</td>');
    expect(explain(kit, r.runId!)).toContain('bring this news in again under the same id');

    // A scheduled sender tries again during the same pause. It is still one piece of news.
    expect(await runSignal(kit, signal('F01'))).toMatchObject({ ok: false, code: 'PAUSED', runId: null });
    await runSignal(kit, signal('F06'));
    expect(kit.store.runsFor('F01')).toHaveLength(1);
    expect(missedWhilePaused(kit).map((x) => x.signal_id)).toEqual(['F01', 'F06']);

    const resumed = setPaused(kit, false, MAYA, '');
    expect(resumed.detail).toBe('Running again. 2 pieces of news arrived while the agent was paused and were not worked. They are listed under Left alone. To bring them in, send each one again under the same id: gtm run fieldnote --signal FILE, or the tool that sent it.');

    // The same id works after the resume, and what was brought in is no longer listed as missing.
    expect(await runSignal(kit, signal('F01'))).toMatchObject({ ok: true });
    expect(missedWhilePaused(kit).map((x) => x.signal_id)).toEqual(['F06']);
    expect(leftPage(ctx(kit))).not.toContain('Cedar Water Services is hiring 12 field inspectors');
    expect(leftPage(ctx(kit))).toContain('Bluestem Environmental is hiring inspectors');
    setPaused(kit, true, MAYA, 'again');
    expect(setPaused(kit, false, MAYA, '').detail).toMatch(/^Running again\. 1 piece of news arrived while the agent was paused and was not worked\. It is listed under Left alone\. To bring it in, send it again /);
    expect(kit.store.verify()).toBeGreaterThan(0);
  });
  it('only news held by a pause leaves the list when it comes in again: an account that needs a fact stays, once for each time', async () => {
    const { kit, signal } = kitFor();
    const rows = () => leftPage(ctx(kit)).split(signal('F05').detail.slice(0, 30)).length - 1;
    expect(await runSignal(kit, signal('F05'))).toMatchObject({ ok: false, code: 'NEEDS_RESEARCH' });
    const one = rows();
    expect(one).toBeGreaterThan(0);
    expect(await runSignal(kit, signal('F05'))).toMatchObject({ ok: false, code: 'NEEDS_RESEARCH' });
    expect(kit.store.runsFor('F05')).toHaveLength(2);
    expect(rows()).toBe(one * 2);
  });
  it('resume says nothing more when nothing arrived, and news already waiting is not counted as missed', async () => {
    const { kit, signal } = kitFor();
    await drafted(kit, signal('F01'));
    setPaused(kit, true, MAYA, 'checking');
    expect(await runSignal(kit, signal('F01'))).toMatchObject({ ok: false, code: 'PAUSED', runId: null });
    expect(kit.store.runsFor('F01')).toHaveLength(1);
    expect(setPaused(kit, false, MAYA, '').detail).toBe('Running again.');
  });
});

// ---- 2. The Health numbers ----
describe('an approval counts on the Health page only when it led to a CRM entry', () => {
  it('a refusal for the limit, a pause, changed rules or an expired approval is not a decision', async () => {
    const { kit, signal } = kitFor();
    const a = await drafted(kit, signal('F01'));
    const yes = () => (issueApproval(kit, a.runId, ELI, a.hash) as { approvalId: string }).approvalId;

    const limit = rules(kit, (c) => ({ ...c, limits: { ...c.limits, daily_writes: 0 } }));
    expect(await approve(kit, a.runId, ELI, a.hash)).toMatchObject({ ok: false, code: 'DAILY_LIMIT' });
    limit();

    let id = yes();
    setPaused(kit, true, MAYA, 'checking');
    expect(await execute(kit, a.runId, id)).toMatchObject({ ok: false, code: 'PAUSED' });
    setPaused(kit, false, MAYA, '');

    id = yes();
    const later = Date.now() + 16 * 60_000;
    kit.now = () => new Date(later);
    expect(await execute(kit, a.runId, id)).toMatchObject({ ok: false, code: 'APPROVAL_EXPIRED' });
    kit.now = () => new Date();

    id = yes();
    const changed = rules(kit, (c) => ({ ...c, rulesHash: 'other' }));
    expect(await execute(kit, a.runId, id)).toMatchObject({ ok: false, code: 'RULES_CHANGED' });
    changed();

    expect(kit.store.events(a.runId).filter((e) => e.type === 'approved')).toHaveLength(4);
    expect(kit.store.executions()).toHaveLength(0);
    expect(insights(kit)).toMatchObject({ decisions: 0, approved: 0, rejected: 0, byFounder: 0, rushed: null });
    expect(insights(kit).plays.map((p) => [p.decided, p.unchanged, p.edited])).toEqual(kit.customer().plays.map(() => [0, 0, 0]));

    // The fifth yes is written, and is the one decision.
    expect(await approve(kit, a.runId, ELI, a.hash)).toMatchObject({ ok: true });
    const i = insights(kit);
    expect(i).toMatchObject({ decisions: 1, approved: 1, rejected: 0 });
    expect(i.plays.find((p) => p.decided)).toMatchObject({ decided: 1, unchanged: 1 });
  });
  it('a yes after the first CRM entry is not the decision: the one before it is', () => {
    const { kit } = kitFor();
    const t = Date.now();
    kit.store.event('drafted', { text: 'x' }, new Date(t), 'run-1');
    kit.store.event('approved', { text: 'x', by: ELI }, new Date(t + 60_000), 'run-1');
    // Half of it reached the CRM. The founder then says yes to the rest, and is refused.
    kit.store.event('written', { text: 'x', records: ['task-1'] }, new Date(t + 61_000), 'run-1');
    kit.store.event('approved', { text: 'x', by: MAYA }, new Date(t + 120_000), 'run-1');
    kit.store.event('decision_refused', { text: 'x', code: 'DAILY_LIMIT' }, new Date(t + 121_000), 'run-1');
    expect(insights(kit)).toMatchObject({ decisions: 1, approved: 1, rejected: 0, byFounder: 0 });
  });
  it('a refused yes followed by a no is one rejection', async () => {
    const { kit, signal } = kitFor();
    const a = await drafted(kit, signal('F01'));
    const limit = rules(kit, (c) => ({ ...c, limits: { ...c.limits, daily_writes: 0 } }));
    await approve(kit, a.runId, MAYA, a.hash);
    limit();
    expect(reject(kit, a.runId, ELI, a.hash, 'timing')).toMatchObject({ ok: true });
    expect(insights(kit)).toMatchObject({ decisions: 1, approved: 0, rejected: 1, byFounder: 0 });
  });
  it('"too quick to have read them" looks only at approvals that were written', () => {
    const quick = (written: boolean) => {
      const { kit } = kitFor();
      const t = Date.now();
      for (let n = 0; n < 6; n++) {
        kit.store.event('drafted', { text: 'x' }, new Date(t), `run-${n}`);
        kit.store.event('approved', { text: 'x', by: ELI }, new Date(t + 60_000 + n * 1000), `run-${n}`);
        if (written) kit.store.event('written', { text: 'x', records: ['task-1'] }, new Date(t + 60_000 + n * 1000), `run-${n}`);
      }
      return insights(kit);
    };
    expect(quick(false)).toMatchObject({ decisions: 0, approved: 0, rushed: null });
    expect(quick(true).rushed).toMatch(/^Eli Brandt on \d{4}-\d\d-\d\d: 6 approvals, most within 5 seconds/);
  });
  it('a write the CRM took but did not confirm counts once it is found there', async () => {
    const { kit, signal } = kitFor();
    const a = await drafted(kit, signal('F01'));
    issueApproval(kit, a.runId, ELI, a.hash);
    const payload = kit.store.latestDraft(a.runId)!.payload;
    kit.store.startExecution({ approval_id: kit.store.approvalsFor(a.runId)[0]!.id, kind: payload.writes[0]!, run_id: a.runId, status: 'unknown', record_id: null, marker: '[gtm-kit lost]', at: kit.now().toISOString() });
    expect(insights(kit).approved).toBe(0);
    kit.store.finishExecution(a.runId, payload.writes[0]!, 'done', 'task-9');
    expect(insights(kit)).toMatchObject({ decisions: 1, approved: 1 });
  });
});

// ---- 3. Drafts nobody can decide as they stand ----
describe('the number beside "Drafts to decide"', () => {
  it('counts what a person can decide now, and lists the rest apart with what to do', async () => {
    const { kit, signal } = kitFor();
    const old = await drafted(kit, signal('F01'));
    rules(kit, (c) => ({ ...c, rulesHash: 'newer' }));
    const live = await drafted(kit, signal('F02'));
    expect(pending(kit).map((p) => p.run.id)).toEqual([live.runId]);
    expect(queue(kit, ELI).map((i) => [i.run.id, i.state])).toEqual([[live.runId, 'Waiting'], [old.runId, 'Rules changed']]);

    const page = queuePage(ctx(kit), '', '');
    expect(page).toContain('<h1 class="small muted">Drafts to decide: 1</h1>');
    expect(page).toContain('Cannot be decided as it stands: 1</h2>');
    expect(page).toContain('Bring the news in again under the same id and the agent writes a new draft.');
    // The live draft is in the first list and the stale one in the second.
    const [first, second] = page.split('Cannot be decided as it stands');
    expect(first).toContain(`/fieldnote/draft/${live.runId}`); expect(first).not.toContain(`/fieldnote/draft/${old.runId}"`);
    expect(second).toContain(`/fieldnote/draft/${old.runId}`);
    expect(queuePage(ctx(kit), old.runId, '')).toContain('This draft cannot be approved as it stands. Bring the news in again under the same id');

    // Bringing the news in again under the same id replaces the stale draft.
    expect(await runSignal(kit, signal('F01'))).toMatchObject({ ok: true });
    const two = queuePage(ctx(kit), '', '');
    expect(two).toContain('Drafts to decide: 2</h1>'); expect(two).not.toContain('Cannot be decided');
  });
  it('news held by a pause has not been worked, so the stale draft stays listed until it really is', async () => {
    const { kit, signal } = kitFor();
    const old = await drafted(kit, signal('F01'));
    rules(kit, (c) => ({ ...c, rulesHash: 'newer' }));
    setPaused(kit, true, MAYA, 'checking');
    const held = await runSignal(kit, signal('F01'));
    expect(held).toMatchObject({ ok: false, code: 'PAUSED' });
    expect(held.runId).not.toBeNull();
    expect(queue(kit, ELI).map((i) => [i.run.id, i.state])).toEqual([[old.runId, 'Rules changed']]);
    expect(queuePage(ctx(kit), '', '')).toContain('Cannot be decided as it stands: 1</h2>');
    setPaused(kit, false, MAYA, '');
    expect(queue(kit, ELI).map((i) => [i.run.id, i.state])).toEqual([[old.runId, 'Rules changed']]);
    expect(queuePage(ctx(kit), '', '')).toContain('Cannot be decided as it stands: 1</h2>');
    // Worked again, the old draft has nothing left to say.
    expect(await runSignal(kit, signal('F01'))).toMatchObject({ ok: true });
    expect(queue(kit, ELI).map((i) => i.state)).toEqual(['Waiting']);
  });
  it('a stale draft says "graded" in shadow and "approved" when live', async () => {
    const { kit, signal } = kitFor();
    const old = await drafted(kit, signal('F01'));
    rules(kit, (c) => ({ ...c, rulesHash: 'newer' }));
    expect(queuePage(ctx(kit), old.runId, '')).toContain('This draft cannot be approved as it stands.');
    kit.store.event('mode', { mode: 'shadow', by: 'test', text: 'x' }, kit.now());
    const page = queuePage(ctx(kit), old.runId, '');
    expect(page).toContain('This draft cannot be graded as it stands.');
    expect(page).not.toContain('cannot be approved as it stands');
    expect(page).toContain('Cannot be graded as it stands: 1</h2>');
  });
  it('says so when every draft on the page is stale', async () => {
    const { kit, signal } = kitFor();
    await drafted(kit, signal('F01'));
    rules(kit, (c) => ({ ...c, rulesHash: 'newer' }));
    const page = queuePage(ctx(kit), '', '');
    expect(page).toContain('Drafts to decide: 0</h1><p class="small muted">Nothing can be decided right now.</p>');
    expect(page).toContain('Cannot be decided as it stands: 1</h2>');
  });
  it('in shadow, a grade from before the rollback is shown as one that does not count', async () => {
    const { kit, signal } = kitFor();
    const a = await drafted(kit, signal('F01'));
    kit.store.event('mode', { mode: 'shadow', by: 'test', text: 'x' }, kit.now());
    expect(grade(kit, a.runId, ELI, 'send_as_is')).toMatchObject({ ok: true });
    expect(queue(kit, ELI)[0]).toMatchObject({ state: 'You graded it', tone: 'good' });
    expect(queuePage(ctx(kit), a.runId, '')).toContain('You graded this "Send as is".</span>');
    kit.store.event('mode', { mode: 'approval', by: 'test', text: 'x' }, kit.now());
    kit.store.event('mode', { mode: 'shadow', by: 'test', text: 'x' }, kit.now());
    expect(queue(kit, ELI)[0]).toMatchObject({ state: 'Graded before the rollback', tone: '' });
    expect(queuePage(ctx(kit), a.runId, '')).toContain('You graded this "Send as is" before the agent went back to shadow. That grade does not count toward the bar');
  });
});

describe('a grade from before a rollback does not count, so the draft can be graded again', () => {
  const shadow = (kit: Kit) => kit.store.event('mode', { mode: 'shadow', by: 'test', text: 'x' }, kit.now());
  it('the same person grades it a second time, once, and the page offers it', async () => {
    const { kit, signal } = kitFor();
    const a = await drafted(kit, signal('F01'));
    shadow(kit);
    expect(grade(kit, a.runId, ELI, 'send_as_is')).toMatchObject({ ok: true });
    expect(grade(kit, a.runId, ELI, 'send_as_is')).toMatchObject({ ok: false, code: 'ALREADY_GRADED' });
    kit.store.event('mode', { mode: 'approval', by: 'test', text: 'x' }, kit.now());
    shadow(kit);
    expect(progress(kit).graded).toBe(0);
    const before = queuePage(ctx(kit), a.runId, '');
    expect(before).toContain('That grade does not count toward the bar. Grade it again here.');
    expect(before).toContain('<button name="as" value="send_as_is"');
    expect(before).not.toContain('cannot be graded a second time');
    expect(grade(kit, a.runId, ELI, 'would_edit', 'Shorter subject')).toMatchObject({ ok: true });
    expect(progress(kit)).toMatchObject({ graded: 1, graders: [ELI], counts: { send_as_is: 0, would_edit: 1 } });
    expect(queue(kit, ELI)[0]).toMatchObject({ state: 'You graded it', tone: 'good' });
    const after = queuePage(ctx(kit), a.runId, '');
    expect(after).toContain('You graded this "Would edit".</span>');
    expect(after).not.toContain('<button name="as"');
    expect(grade(kit, a.runId, ELI, 'send_as_is')).toMatchObject({ ok: false, code: 'ALREADY_GRADED' });
  });
  it('the bar says "1 was" and "2 were" written under earlier rules', async () => {
    const { kit, signal } = kitFor();
    const criteria = loadCriteria(kit.customer().dir)!;
    const a = await drafted(kit, signal('F01')); const b = await drafted(kit, signal('F02'));
    shadow(kit);
    grade(kit, a.runId, ELI, 'send_as_is');
    const undo = rules(kit, (c) => ({ ...c, rulesHash: 'newer' }));
    expect(bar(kit, criteria, [])[0]!.detail).toBe('1 of 20. 1 was written under earlier rules');
    undo();
    grade(kit, b.runId, ELI, 'send_as_is');
    rules(kit, (c) => ({ ...c, rulesHash: 'newer' }));
    expect(bar(kit, criteria, [])[0]!.detail).toBe('2 of 20. 2 were written under earlier rules');
  });
});

// ---- 4. Which rule missed ----
describe('a score under the bar names each rule that gave no points', () => {
  it('with its points and what the CRM holds, in the stored reason, gtm explain and the full story', async () => {
    const { kit, signal } = kitFor();
    crmNow(kit, (c) => { c.notes.push('PRIVATE NOTE: the owner is selling the firm'); delete c.facts['states']; c.facts['sector'] = 'construction   and\nroofing'; });
    const r = await runSignal(kit, signal('F03'));
    const reason = 'scored 25, needs 70. Not met: A regulator reads their inspection reports (20 points). The CRM has "construction and roofing". Not met: 40 to 500 inspectors (20 points). The CRM has 14. Not met: Someone\'s job is field operations (25 points). The CRM has false. Unknown: Crews in two or more states (10 points). The CRM has nothing';
    expect(r).toMatchObject({ ok: false, code: 'POOR_FIT', detail: reason });
    expect(kit.store.run(r.runId!)!.detail).toBe(reason);
    expect(explain(kit, r.runId!)).toContain(`Left alone: ${reason}. Nothing was written.`);
    const page = runPage(ctx(kit), r.runId!, false);
    expect(page).toContain('Not met: 40 to 500 inspectors (20 points). The CRM has 14.');
    expect(`${reason}${page}${explain(kit, r.runId!)}`).not.toContain('PRIVATE NOTE');
  });
  it('says when the value did not come from the CRM', async () => {
    const { kit, signal } = kitFor(); const c = kit.customer();
    const company = (await kit.crm.findCompany('apexroofing.example'))!;
    company.provenance = { inspectors: { from: 'apollo', at: kit.now().toISOString() } };
    expect(plan(c, signal('F03'), company, kit.now())).toMatchObject({ code: 'POOR_FIT', detail: expect.stringContaining('Not met: 40 to 500 inspectors (20 points). Filled in from outside the CRM: 14.') });
  });
  it('a draft says which rules it missed too', async () => {
    const { kit, signal } = kitFor();
    crmNow(kit, (c) => { c.facts['states'] = 1; });
    const a = await drafted(kit, signal('F01'));
    const text = explain(kit, a.runId);
    expect(text).toContain('Scored 90 of 100 (90 of 100 points, needs 70). Met: ');
    expect(text).toContain('Someone\'s job is field operations. Not met: Crews in two or more states (10 points). The CRM has 1.');
  });
  it('a draft that met every rule reads as it did', async () => {
    const { kit, signal } = kitFor();
    const a = await drafted(kit, signal('F01'));
    expect(explain(kit, a.runId)).toMatch(/Met: [^\n]*Crews in two or more states\.\n/);
  });
});

// ---- 5. The person the draft goes to holds the budget ----
describe('a draft that goes to the budget owner', () => {
  const titles = (c: Customer): Customer => ({ ...c, plays: c.plays.map((y) => ({ ...y, budget_owner: ['COO', 'CFO'] })) });
  const LINE = 'This draft goes to the budget owner on record: Omar Reed, COO.';
  it('says so on the page and in the task, and sets no payload key', async () => {
    const { kit, signal } = kitFor();
    rules(kit, titles);
    const seen: CrmWrite[] = []; const write = kit.crm.write.bind(kit.crm); kit.crm.write = async (w) => { seen.push(w); return write(w); };
    const a = await drafted(kit, signal('F02'));
    const payload = kit.store.latestDraft(a.runId)!.payload;
    expect(payload.budget_owner).toBeUndefined();
    expect(hash(payload)).toBe(a.hash);
    const page = queuePage(ctx(kit), a.runId, '');
    expect(page).toContain(LINE); expect(page).not.toContain('No budget owner on record');
    expect(await approve(kit, a.runId, ELI, a.hash)).toMatchObject({ ok: true });
    expect(seen[0]!.body.endsWith(`\n\n${LINE}`)).toBe(true);
    expect(seen[0]!.body).not.toContain('No budget owner on record');
  });
  it('still names another person who holds the budget, and still says when nobody does', () => {
    const play = { budget_owner: ['Finance Director', 'CFO'] } as Parameters<typeof afterEmail>[1];
    const to = (title: string) => ({ contact: { name: 'Sam Ortiz', title } }) as Parameters<typeof afterEmail>[0];
    expect(afterEmail(to('Finance director, EMEA'), play).budget).toBe('This draft goes to the budget owner on record: Sam Ortiz, Finance director, EMEA.');
    expect(afterEmail(to('Head of Operations'), play).budget).toBe('No budget owner on record. Titles to look for: Finance Director, CFO.');
    expect(afterEmail({ ...to('CFO'), budget_owner: { name: 'Dana Reyes', title: 'Finance Director' } }, play).budget).toBe('Budget owner on record: Dana Reyes, Finance Director. This draft goes to Sam Ortiz.');
    expect(afterEmail(to('CFO'), { budget_owner: [] as string[] } as Parameters<typeof afterEmail>[1]).budget).toBe('');
  });
});

// ---- 6. Who can approve ----
describe('a name that is not an approver', () => {
  const LIST = 'Approvers: Maya Torres, Eli Brandt. Write the name exactly as listed';
  it('is told who the approvers are', async () => {
    const { kit, signal } = kitFor();
    const a = await drafted(kit, signal('F01'));
    expect(await approve(kit, a.runId, 'Passer By', a.hash)).toMatchObject({ ok: false, code: 'NOT_AN_APPROVER', detail: `Passer By is not an approver for Fieldnote. ${LIST}` });
    expect(await approve(kit, a.runId, '', a.hash)).toMatchObject({ code: 'NOT_AN_APPROVER', detail: `nobody is not an approver for Fieldnote. ${LIST}` });
    // Capitals must match.
    expect(await approve(kit, a.runId, 'eli brandt', a.hash)).toMatchObject({ ok: false, code: 'NOT_AN_APPROVER' });
    expect(setPaused(kit, true, 'Passer By', 'x')).toMatchObject({ ok: false, code: 'NOT_AN_APPROVER', detail: `Passer By is not an approver. ${LIST}` });
    expect(kit.store.paused()).toBeNull();
    expect(kit.store.executions()).toHaveLength(0);
  });
  it('a space at the end or a curly apostrophe is the same name, and the listed name is what is recorded', async () => {
    const { kit, signal } = kitFor();
    rules(kit, (c) => ({ ...c, config: { ...c.config, approvers: [...c.config.approvers, { name: "Dana O'Neil", role: 'Sales', founder: false }] } }));
    const c = kit.customer();
    expect([approverNamed(c, ' Eli Brandt '), approverNamed(c, 'Dana O\u2019Neil'), approverNamed(c, 'Dana ONeil'), approverNamed(c, 'ELI BRANDT'), approverNamed(c, '')]).toEqual([ELI, "Dana O'Neil", null, null, null]);
    const a = await drafted(kit, signal('F01'));
    expect(await approve(kit, a.runId, '  Dana O\u2019Neil ', a.hash)).toMatchObject({ ok: true });
    expect(kit.store.approvalsFor(a.runId).map((x) => x.approver)).toEqual(["Dana O'Neil"]);
    expect(kit.store.events(a.runId).find((e) => e.type === 'approved')!.data['by']).toBe("Dana O'Neil");
    expect(setPaused(kit, true, ' Eli Brandt', 'x')).toMatchObject({ ok: true });
    expect(kit.store.paused()).toMatchObject({ by: ELI });
  });
  it('an edit, a rejection, a grade and a rollback record the listed name too, and their refusals list the approvers', async () => {
    const { kit, signal } = kitFor();
    const a = await drafted(kit, signal('F01'));
    const p = kit.store.latestDraft(a.runId)!.payload;
    expect(edit(kit, a.runId, ' Eli Brandt ', a.hash, `${p.subject} today`, p.lines.map((l) => l.say))).toMatchObject({ ok: true });
    expect(kit.store.events(a.runId).find((e) => e.type === 'edited')!.data['by']).toBe(ELI);
    expect(kit.store.latestDraft(a.runId)!.author).toBe(ELI);
    expect(reject(kit, a.runId, ' Eli Brandt ', kit.store.latestDraft(a.runId)!.payload_hash, 'timing')).toMatchObject({ ok: true });
    expect(kit.store.events(a.runId).find((e) => e.type === 'rejected')!.data['by']).toBe(ELI);

    expect(rollback(kit, 'Passer By', 'Two wrong accounts')).toMatchObject({ ok: false, code: 'NOT_AN_APPROVER', detail: `Passer By is not an approver for Fieldnote. ${LIST}` });
    kit.store.event('mode', { mode: 'approval', by: 'test', text: 'x' }, kit.now());
    expect(rollback(kit, ' Eli Brandt', 'Two wrong accounts')).toMatchObject({ ok: true });
    expect(kit.store.eventsOf('rollback').at(-1)!.data['by']).toBe(ELI);

    const b = await drafted(kit, signal('F02'));
    expect(grade(kit, b.runId, 'Passer By', 'send_as_is')).toMatchObject({ ok: false, code: 'NOT_AN_APPROVER', detail: `Passer By is not an approver for Fieldnote. ${LIST}` });
    expect(grade(kit, b.runId, 'Eli Brandt ', 'send_as_is')).toMatchObject({ ok: true });
    expect(progress(kit).graders).toEqual([ELI]);
    expect(grade(kit, b.runId, ELI, 'send_as_is')).toMatchObject({ ok: false, code: 'ALREADY_GRADED' });
  });
  it('the page says the same, and takes a name typed with a space after it', async () => {
    const { kit } = kitFor();
    const server = webServer(() => ['fieldnote'], () => kit); await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const at = `http://127.0.0.1:${(server.address() as { port: number }).port}/fieldnote`;
      const token = /name="token" value="([^"]+)"/.exec(await (await fetch(at)).text())![1]!;
      const news = (by: string) => fetch(`${at}/news`, { method: 'POST', body: new URLSearchParams({ token, by, type: 'hiring_inspectors', domain: 'cedarwater.example', detail: 'Cedar Water Services is hiring inspectors' }) });
      const stranger = await news('Passer By');
      expect(stranger.status).toBe(409);
      expect(await stranger.text()).toContain(`<p>Not done. Passer By is not an approver. ${LIST}.</p>`);
      expect(kit.store.runs()).toHaveLength(0);
      const known = await news('Eli Brandt ');
      expect(known.status).toBe(200);
      expect(kit.store.signals().map((x) => x.source)).toEqual(['Told by Eli Brandt']);
    } finally { server.close(); server.closeAllConnections(); }
  });
});
