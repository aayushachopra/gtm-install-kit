import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideRule } from '../../src/setup/compile.ts';
import { approve, edit } from '../../src/workflow/approval.ts';
import type { Kit } from '../../src/workflow/kit.ts';
import { runSignal } from '../../src/workflow/run.ts';
import { explainTechnical } from '../../src/workflow/story.ts';
import { runEvals } from '../../src/quality/evals.ts';
import { insights } from '../../src/quality/insights.ts';
import { closeMisfire, reportMisfire, saveGolden } from '../../src/quality/misfire.ts';
import { grade } from '../../src/setup/shadow.ts';
import type { Signal } from '../../src/fit/rules.ts';
import { copy, kitFor } from '../helpers.ts';

const MAYA = 'Maya Torres'; const ELI = 'Eli Brandt';
const draft = async (kit: Kit, signal: Signal) => { const r = await runSignal(kit, signal); if (!r.ok) throw new Error(r.detail); return r.runId; };
const report = { by: ELI, what: 'We never lead with typing up reports', cause: 'controls', belongs: 'customer_rules' };
const failing = async (kit: Kit) => (await runEvals(kit.customer())).own.filter((r) => !r.pass).map((r) => r.name);

describe('a misfire becomes a test', () => {
  it('fails while it is open, and closes only once the rules stop it', async () => {
    const { kit, root, signal } = kitFor();
    const run = await draft(kit, signal('F01'));
    const m = await reportMisfire(kit, root, run, report);
    const file = readFileSync(join(root, 'customers/fieldnote/evals/misfires/m1.yaml'), 'utf8');
    expect(m).toMatchObject({ id: 'm1', status: 'open', expect: 'stopped' });
    expect(file).not.toContain(kit.store.latestDraft(run)!.payload.contact.email);
    expect(await failing(kit)).toEqual(['misfire m1: We never lead with typing up reports']);
    await expect(reportMisfire(kit, root, run, report)).rejects.toThrow('already has a misfire');
    await expect(closeMisfire(kit, 'm1', ELI, 'Nothing really')).rejects.toThrow('still goes wrong');

    const banned = kit.customer().limits.banned_phrases;
    decideRule(root, 'fieldnote', 'banned-phrases', 'confirmed', MAYA, new Date(), { value: [...banned, 'typing up'] });
    expect(await closeMisfire(kit, 'm1', ELI, 'Banned the phrase "typing up"')).toMatchObject({ status: 'closed', caught_as: 'BANNED_PHRASE' });
    expect((await runEvals(kit.customer())).own.find((r) => r.name.startsWith('misfire m1'))).toMatchObject({ pass: true });
    expect(readFileSync(join(root, 'customers/fieldnote/handoff/misfires.md'), 'utf8')).toMatch(/Banned the phrase "typing up"/);
  });
  it('an account wrongly left alone must reach the queue', async () => {
    const { kit, root, signal } = kitFor();
    const r = await runSignal(kit, signal('F03')); if (r.ok) throw new Error('expected a stop');
    expect(await reportMisfire(kit, root, r.runId!, report)).toMatchObject({ expect: 'waiting', draft: null });
  });
  it('is not saved when it cannot be reproduced, or when the answer is already right', async () => {
    const { kit, root, signal } = kitFor();
    const run = await draft(kit, signal('F01'));
    await expect(reportMisfire(kit, root, run, { ...report, expect: 'waiting' })).rejects.toThrow('already ends as "waiting"');
    await expect(reportMisfire(kit, root, run, { ...report, cause: 'gremlins' })).rejects.toThrow('--cause');
    const old = 'old'; kit.store.addRun({ id: old, signal_id: 'F01', status: 'skipped', rules_hash: 'x', created_at: new Date().toISOString() });
    await expect(reportMisfire(kit, root, old, report)).rejects.toThrow('before the kit kept what the CRM said');
    expect(existsSync(join(root, 'customers/fieldnote/evals/misfires'))).toBe(false);
  });
  it('one that belongs to the platform is added to the platform notes', async () => {
    const { kit, root, signal } = kitFor(); mkdirSync(join(root, 'docs')); writeFileSync(join(root, 'docs/PLATFORM-NOTES.md'), '# Notes\n');
    await reportMisfire(kit, root, await draft(kit, signal('F01')), { ...report, belongs: 'platform' });
    expect(readFileSync(join(root, 'docs/PLATFORM-NOTES.md'), 'utf8')).toMatch(/^# Notes\n- We never lead with typing up reports \(Fieldnote, misfire m1/);
  });
  it('graded drafts are kept as tests, good and bad', async () => {
    const { kit, signal } = kitFor(); kit.store.event('mode', { mode: 'shadow', by: 'test', text: '' }, new Date());
    const run = await draft(kit, signal('F01'));
    await expect(saveGolden(kit, run)).rejects.toThrow('only a graded');
    grade(kit, run, ELI, 'send_as_is');
    expect(await saveGolden(kit, run)).toMatchObject({ passes: true, made: { expect: 'waiting' } });
    expect(await failing(kit)).toEqual([]);
  });
});

describe('the record', () => {
  it('has a technical view with codes and hashes', async () => {
    const { kit, signal } = kitFor(); const run = await draft(kit, signal('F01'));
    const hash = kit.store.latestDraft(run)!.payload_hash; await approve(kit, run, ELI, hash);
    const text = explainTechnical(kit, run);
    for (const part of [hash.slice(0, 12), `by ${ELI}`, 'write create_task  done  record task-1', 'looked_up', kit.customer().rulesHash.slice(0, 12)]) expect(text).toContain(part);
  });
  it('counts each play, and notices approvals too quick to have been read', async () => {
    const root = copy(); const { kit, signal } = kitFor('fieldnote', root);
    const s = signal('F01');
    const at = { t: new Date('2027-01-12T16:00:00Z').getTime() }; kit.now = () => new Date(at.t);
    const real = kit.crm.findCompany.bind(kit.crm);
    kit.crm.findCompany = async (d) => { const c = await real(s.domain); return c && { ...c, id: d, domain: d }; };
    const runs: string[] = [];
    for (let i = 0; i < 6; i++) runs.push(await draft(kit, { ...s, id: `x${i}`, domain: `x${i}.example`, seen_at: new Date(at.t).toISOString() }));
    at.t += 3_600_000;
    const p = kit.store.latestDraft(runs[0]!)!.payload;
    edit(kit, runs[0]!, ELI, kit.store.latestDraft(runs[0]!)!.payload_hash, `${p.subject} today`, p.lines.map((l) => l.say));
    for (const r of runs) { at.t += 2000; await approve(kit, r, ELI, kit.store.latestDraft(r)!.payload_hash); }
    const i = insights(kit);
    expect(i.plays.find((x) => x.decided)).toMatchObject({ unchanged: 5, edited: 1, decided: 6 });
    expect(i.rushed).toMatch(/Eli Brandt on 2027-01-12: 6 approvals/);
  });
});
