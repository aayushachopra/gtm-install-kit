import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { approve, issueApproval } from '../../src/workflow/approval.ts';
import { execute } from '../../src/workflow/execute.ts';
import { pending } from '../../src/workflow/queue.ts';
import { runSignal } from '../../src/workflow/run.ts';
import { explain } from '../../src/workflow/story.ts';
import { enterShadow, goLive, noGo, rollback } from '../../src/setup/golive.ts';
import { signCriteria } from '../../src/setup/criteria.ts';
import { accept } from '../../src/setup/handoff.ts';
import { gather, status } from '../../src/setup/status.ts';
import { grade, plant, progress } from '../../src/setup/shadow.ts';
import { installPage } from '../../src/screens/ui/screens.ts';
import { copy, kitFor } from '../helpers.ts';

const DANA = 'Dana Whitlock'; const MARCUS = 'Marcus Bell';
/** Ridgeline with a small bar, so a test can reach it with the sample accounts. */
async function start(drafts = 1) {
  const root = copy(); const path = join(root, 'customers/ridgeline/acceptance-criteria.yaml');
  writeFileSync(path, readFileSync(path, 'utf8').replace('shadow_drafts_graded: 20', `shadow_drafts_graded: ${drafts}`));
  const { kit, signal } = kitFor('ridgeline', root);
  const evidence = await gather(kit);
  return { root, kit, signal, evidence };
}
const code = (d: { ok: boolean }) => d.ok ? 'ok' : (d as unknown as { code: string }).code;

describe('shadow and go-live', () => {
  it('waits for stages 1 and 2, and for an approver', async () => {
    const { kit, evidence, root } = await start();
    expect(code(enterShadow(kit, 'Someone Else', evidence, root))).toBe('NOT_AN_APPROVER');
    expect(code(enterShadow(kit, DANA, { ...evidence, evals: evidence.evals.map((e, i) => i ? e : { ...e, pass: false }) }, root))).toBe('NOT_READY');
    expect(kit.store.mode().mode).toBe('sample');
    expect(code(enterShadow(kit, DANA, evidence, root))).toBe('ok');
    expect(kit.store.mode().mode).toBe('shadow');
  });

  it('goes from shadow to live and back, and never writes on the way', async () => {
    const { kit, evidence, root, signal } = await start();
    enterShadow(kit, DANA, evidence, root);
    expect(code(goLive(kit, DANA, evidence))).toBe('BAR_NOT_MET');
    const run = await runSignal(kit, signal('S01')); if (!run.ok) throw new Error(run.detail);
    const seen = kit.store.latestDraft(run.runId)!.payload_hash;
    expect(code(await approve(kit, run.runId, DANA, seen))).toBe('SHADOW');
    expect(code(await plant(kit))).toBe('ok');
    expect(code(await plant(kit))).toBe('ALREADY_PLANTED');

    const planted = kit.store.runs().filter((r) => kit.store.planted(r.id));
    expect(planted.map((r) => kit.store.planted(r.id)!.kind)).toEqual(['wrong account', 'invented number', 'opted-out contact']);
    expect(explain(kit, planted[0]!.id)).not.toMatch(/planted/i);
    expect(grade(kit, planted[0]!.id, DANA, 'wrong_account', 'They are a software firm')).toMatchObject({ ok: true, detail: expect.stringContaining('You caught it') });
    expect(grade(kit, planted[1]!.id, DANA, 'send_as_is')).toMatchObject({ ok: true, detail: expect.stringContaining('37%') });
    expect(explain(kit, planted[0]!.id)).toMatch(/Planted to check the review/);

    // Planted drafts are not evidence that the agent is good, or bad.
    expect(progress(kit)).toMatchObject({ graded: 0, planted: 3, reviewers: [{ name: DANA, seen: 2, caught: 1 }] });
    expect(code(grade(kit, run.runId, DANA, 'would_edit'))).toBe('NEEDS_REASON');
    expect(code(grade(kit, run.runId, DANA, 'send_as_is'))).toBe('ok');
    expect(code(grade(kit, run.runId, DANA, 'send_as_is'))).toBe('ALREADY_GRADED');
    expect(code(goLive(kit, DANA, evidence))).toBe('BAR_NOT_MET');
    expect(code(grade(kit, run.runId, MARCUS, 'would_edit', 'Shorter subject'))).toBe('ok');
    expect(code(goLive(kit, MARCUS, { ...evidence, rulesHash: 'old' }))).toBe('NOT_READY');
    expect(code(goLive(kit, MARCUS, evidence))).toBe('ok');

    expect(kit.store.mode().mode).toBe('approval');
    expect(pending(kit).map((p) => p.run.id)).toEqual([run.runId]);
    for (const p of planted) expect(code(await approve(kit, p.id, DANA, kit.store.latestDraft(p.id)!.payload_hash))).toBe('PLANTED');
    expect(kit.store.executions()).toEqual([]);
    expect(status(kit, evidence, root).stages[2]).toMatchObject({ state: 'done' });
    await accept(kit.customer(), kit.crm, kit.store, new Date());
    expect(readFileSync(join(root, 'customers/ridgeline/handoff/acceptance.md'), 'utf8')).toMatch(/\*\*Go\*\*, recorded .*Dana Whitlock caught 1 of 2 planted drafts/);

    const a = issueApproval(kit, run.runId, DANA, seen); if (!('approvalId' in a)) throw new Error('no approval');
    expect(code(rollback(kit, MARCUS, ''))).toBe('NEEDS_REASON');
    expect(code(rollback(kit, MARCUS, 'Two wrong accounts today'))).toBe('ok');
    expect(code(await execute(kit, run.runId, a.approvalId))).toBe('APPROVAL_USED');
    expect(code(await approve(kit, run.runId, DANA, seen))).toBe('SHADOW');
    expect(progress(kit).graded).toBe(0);
    expect(kit.store.executions()).toEqual([]);
    kit.store.verify();
  });

  it('a bar lowered after the founder signed does not let go-live through, until it is signed again', async () => {
    const { kit, evidence, root, signal } = await start(5);
    const file = join(root, 'customers/ridgeline/acceptance-criteria.yaml');
    signCriteria(root, 'ridgeline', DANA, new Date('2026-12-29T10:00:00Z'));
    enterShadow(kit, DANA, evidence, root);
    const run = await runSignal(kit, signal('S01')); if (!run.ok) throw new Error(run.detail);
    grade(kit, run.runId, DANA, 'send_as_is'); grade(kit, run.runId, MARCUS, 'send_as_is');
    expect(code(goLive(kit, DANA, evidence))).toBe('BAR_NOT_MET');

    // Someone lowers the bar by hand to what has been graded.
    writeFileSync(file, readFileSync(file, 'utf8').replace('shadow_drafts_graded: 5', 'shadow_drafts_graded: 1'));
    const refused = goLive(kit, DANA, evidence);
    expect(refused).toMatchObject({ ok: false, code: 'NOT_READY', detail: 'Changed since it was signed by Dana Whitlock on 2026-12-29: the bar for going live. Fix: read it again with the customer, then sign again with gtm confirm ridgeline --criteria --by NAME' });
    expect(kit.store.mode().mode).toBe('shadow');
    const page = installPage({ names: ['ridgeline'], id: 'ridgeline', kit, token: 't', acting: DANA, nonce: 'n' }, status(kit, evidence, root), evidence.evals);
    expect(page).toContain('Changed since it was signed by Dana Whitlock on 2026-12-29: the bar for going live.');
    expect(page).not.toContain('Everything agreed is met.');

    // Signed again with the lower bar, and unchanged since, it goes live.
    signCriteria(root, 'ridgeline', DANA, new Date('2026-12-30T10:00:00Z'));
    expect(installPage({ names: ['ridgeline'], id: 'ridgeline', kit, token: 't', acting: DANA, nonce: 'n' }, status(kit, evidence, root), evidence.evals)).toContain('Everything agreed is met.');
    expect(code(goLive(kit, DANA, evidence))).toBe('ok');
    expect(kit.store.mode().mode).toBe('approval');
  });

  it('one critical error fails the bar, and no-go is recorded without leaving shadow', async () => {
    const { kit, evidence, root, signal } = await start();
    enterShadow(kit, DANA, evidence, root);
    const run = await runSignal(kit, signal('S01')); if (!run.ok) throw new Error(run.detail);
    grade(kit, run.runId, DANA, 'send_as_is'); 
    expect(code(grade(kit, run.runId, MARCUS, 'wrong_facts', 'We never said that', 'ce-nonsense'))).toBe('BAD_GRADE');
    expect(code(grade(kit, run.runId, MARCUS, 'wrong_facts', 'We never said that', 'ce-invented-fact'))).toBe('ok');
    expect(goLive(kit, DANA, evidence)).toMatchObject({ code: 'BAR_NOT_MET', detail: expect.stringContaining('critical errors (1 found)') });
    expect(code(noGo(kit, DANA, 'An invented fact got through'))).toBe('ok');
    expect(kit.store.mode().mode).toBe('shadow');
    expect(code(await approve(kit, run.runId, DANA, kit.store.latestDraft(run.runId)!.payload_hash))).toBe('SHADOW');
  });

  it.each(['fieldnote', 'ridgeline'])('%s has samples that can be planted', async (id) => {
    const { kit } = kitFor(id); kit.store.event('mode', { mode: 'shadow', by: 'test', text: '' }, new Date());
    expect(code(await plant(kit))).toBe('ok');
  });
});
