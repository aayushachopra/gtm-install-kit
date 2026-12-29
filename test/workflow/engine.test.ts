import { execFile, execFileSync } from 'node:child_process';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { CrmError } from '../../src/crm/types.ts';
import { compile, decideRule, inInterview } from '../../src/setup/compile.ts';
import { quantities } from '../../src/drafting/draft.ts';
import { approve, reject } from '../../src/workflow/approval.ts';
import { pending } from '../../src/workflow/queue.ts';
import { runSignal } from '../../src/workflow/run.ts';
import { explain } from '../../src/workflow/story.ts';
import { installLog } from '../../src/setup/handoff.ts';
import { insights } from '../../src/quality/insights.ts';
import { claudeApi, type Model } from '../../src/drafting/model.ts';
import { findPatterns, MIN_DEALS, tooFewDeals } from '../../src/setup/patterns.ts';
import { nextBusinessTime } from '../../src/fit/policy.ts';
import { loadCustomer, parseSignal, type Deal } from '../../src/fit/rules.ts';
import { score } from '../../src/fit/score.ts';
import { z } from 'zod';
import { kitFor, REPO, copy } from '../helpers.ts';

describe('the record', () => {
  it('refuses changes and deletions, and notices tampering', async () => {
    const { kit, signal } = kitFor();
    await runSignal(kit, signal('F01'));
    expect(kit.store.verify()).toBeGreaterThan(3);
    expect(() => kit.store.db.exec("UPDATE events SET data = '{}'")).toThrow(/cannot be changed/);
    expect(() => kit.store.db.exec('DELETE FROM events')).toThrow(/cannot be deleted/);
    kit.store.db.exec("DROP TRIGGER events_no_update; UPDATE events SET data = '{\"text\":\"nothing to see\"}' WHERE seq = 2");
    expect(() => kit.store.verify()).toThrow(/entry 2 was changed/);
  });
  it('tells the story in plain English', async () => {
    const { kit, signal } = kitFor();
    const r = await runSignal(kit, signal('F01'));
    const { draft } = pending(kit)[0]!;
    await approve(kit, r.runId!, 'Eli Brandt', draft.payload_hash);
    const story = explain(kit, r.runId!);
    for (const part of ['Signal: Cedar Water', 'Scored 100 of 100', 'Play: Hiring', 'Eli Brandt approved version 1', 'No email was sent']) expect(story).toContain(part);
  });
  it('writes once when two separate programs approve at the same moment', async () => {
    const { kit, root, signal } = kitFor();
    const r = await runSignal(kit, signal('F01'));
    const { draft } = pending(kit)[0]!;
    const code = `const { openKit } = await import(${JSON.stringify(join(REPO, 'dist/src/workflow/kit.js'))}); const { approve } = await import(${JSON.stringify(join(REPO, 'dist/src/workflow/approval.js'))}); const k = openKit(${JSON.stringify(root)}, 'fieldnote'); const d = await approve(k, '${r.runId}', 'Maya Torres', '${draft.payload_hash}'); console.log(d.ok);`;
    const run = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code]);
    const out = (await Promise.all([run(), run(), run()])).map((o) => o.stdout.trim()).sort();
    expect(out).toEqual(['false', 'false', 'true']);
    expect(JSON.parse(readFileSync(join(root, 'customers/fieldnote/.state/crm.json'), 'utf8')).activity).toHaveLength(1);
  });
});

describe('rules', () => {
  it('ignore anything nobody confirmed', () => {
    const c = loadCustomer(REPO, 'fieldnote');
    expect(c.all.some((a) => a.rule.id === 'unspoken-uses-scheduling-app' && a.rule.status === 'proposed')).toBe(true);
    expect(c.criteria.map((r) => r.id)).not.toContain('unspoken-uses-scheduling-app');
  });
  it('cannot turn on something the kit must not do', () => {
    const root = copy();
    const path = join(root, 'customers/fieldnote/charter.yaml');
    const text = readFileSync(path, 'utf8');
    writeFileSync(path, text.replace(/action: send_email,\s+allow: never/, 'action: send_email, allow: with_approval'));
    expect(() => loadCustomer(root, 'fieldnote')).toThrow(/can only be "never"/);
    writeFileSync(path, text.replace(/action: create_task,\s+allow: with_approval/, 'action: create_task, allow: alone'));
    expect(() => loadCustomer(root, 'fieldnote')).toThrow(/always needs a person/);
  });
  it('refuse to run when a limit is not confirmed', async () => {
    const { kit, root, signal } = kitFor();
    decideRule(root, 'fieldnote', 'max-words', 'rejected', 'Maya Torres', new Date());
    expect((await runSignal(kit, signal('F01'))).ok).toBe(false);
  });
  it('record who changed them, and undo an edit that breaks the file', () => {
    const root = copy();
    decideRule(root, 'fieldnote', 'crew-size', 'confirmed', 'Eli Brandt', new Date('2027-01-05'), { weight: 30 });
    expect(loadCustomer(root, 'fieldnote').criteria.find((c) => c.id === 'crew-size')).toMatchObject({ weight: 30, confirmed_by: 'Eli Brandt', confirmed_at: '2027-01-05' });
    expect(() => decideRule(root, 'fieldnote', 'crew-size', 'confirmed', 'Eli Brandt', new Date(), { weight: 'lots' })).toThrow();
    expect(loadCustomer(root, 'fieldnote').criteria.find((c) => c.id === 'crew-size')!.weight).toBe(30);
    expect(() => decideRule(root, 'fieldnote', 'crew-size', 'confirmed', 'Passer By', new Date())).toThrow(/not an approver/);
  });
  it('a rules change throws out waiting drafts, and the signal can be worked again', async () => {
    const { kit, root, signal } = kitFor();
    const s = signal('F01');
    await runSignal(kit, s);
    decideRule(root, 'fieldnote', 'crew-size', 'confirmed', 'Maya Torres', new Date(), { weight: 21 });
    expect(pending(kit)).toHaveLength(0);
    expect((await runSignal(kit, s)).ok).toBe(true);
  });
});

describe('compile', () => {
  const proposal = (quote: string) => ({ criteria: [{ id: 'new-rule', plain: 'A rule', weight: 20, when: { field: 'states', op: 'at_least', values: [3] }, quote }], disqualifiers: [], banned_phrases: [], asks: [] });
  const model = (value: unknown): Model => ({ label: 'fake', ask: async (_s, _i, schema) => schema.parse(value) });
  it('refuses a quote the founder never said', async () => {
    const r = await compile(copy(), 'fieldnote', model(proposal('Three states is always the sweet spot')));
    expect(r.refused).toEqual(['new-rule: the quote is not in the interview']);
  });
  it('adds a real one as proposed, never as confirmed', async () => {
    const root = copy();
    const before = loadCustomer(root, 'fieldnote').all.length;
    await compile(root, 'fieldnote', model(proposal('Crews in more than one state means different forms for each one')));
    const after = loadCustomer(root, 'fieldnote');
    expect(after.all).toHaveLength(before + 1);
    expect(after.all.find((a) => a.rule.id === 'new-rule')!.rule.status).toBe('proposed');
  });
  it('matches quotes despite curly quotes and line breaks', () => expect(inInterview('they\u2019re on\npaper or', "x They're on paper or y")).toBe(true));
});

describe('patterns', () => {
  const deal = (i: number, outcome: Deal['outcome'], facts: Deal['facts']): Deal => ({ id: `D${i}`, company: `C${i}`, outcome, reason: '', facts });
  it('calls a perfect split unlikely to be luck', () => {
    const deals = Array.from({ length: 15 }, (_, i) => deal(i, i < 10 ? 'won' : 'lost', { local: i < 10 }));
    expect(findPatterns(deals)[0]).toMatchObject({ when: { field: 'local' }, support: { won: 10, lost: 0 } });
    expect(findPatterns(deals)[0]!.luck).toBeLessThan(1);
  });
  it('reports no hidden pattern below the minimum number of deals, and says why', () => {
    const perfect = (n: number) => Array.from({ length: n }, (_, i) => deal(i, i < n - 3 ? 'won' : 'lost', { local: i < n - 3 }));
    expect(MIN_DEALS).toBe(10);
    expect(findPatterns(perfect(9))).toEqual([]);
    expect(tooFewDeals(perfect(9))).toBe('No hidden patterns are reported from 9 deals. Below 10, even a pattern that fits every deal turns up by luck too often to tell apart from a real one.');
    expect(findPatterns(perfect(10))[0]).toMatchObject({ when: { field: 'local' }, support: { won: 7, lost: 0 } });
    expect(tooFewDeals(perfect(10))).toBeNull();
  });
  it('is not impressed by noise', () => {
    const deals = Array.from({ length: 15 }, (_, i) => deal(i, i < 10 ? 'won' : 'lost', { a: (i * 7) % 5, b: (i * 3) % 4, c: i % 2 === 0 }));
    expect(findPatterns(deals).every((p) => p.luck > 5)).toBe(true);
  });
});

describe('checks', () => {
  it('unknown is not the same as no', () => {
    const c = loadCustomer(REPO, 'fieldnote');
    expect(score(c, { sector: 'environmental', inspectors: 90, states: 2 }).tier).toBe('research');
  });
  it('reads numbers with their units', () => {
    expect(quantities('$2,500 and 30-minute and forty percent').map((q) => [q.number, q.unit])).toEqual([['2500', '$'], ['30', 'minute'], ['forty', '%']]);
  });
  it('due dates land in the customer\'s working hours', () => {
    const c = loadCustomer(REPO, 'fieldnote');
    // Saturday in Denver moves to Monday at 8.
    expect(nextBusinessTime(c, new Date('2027-01-09T18:00:00Z')).toISOString()).toBe('2027-01-11T15:00:00.000Z');
  });
  it('refuses a malformed signal', () => expect(() => parseSignal({ id: 'x', type: 'y' })).toThrow(/not valid/));
});

describe('a half-finished write', () => {
  it('stays on the page, cannot be rejected as if nothing happened, and finishes only what is missing', async () => {
    const { kit, signal } = kitFor('ridgeline');
    const r = await runSignal(kit, signal('S01'));
    const hash = pending(kit)[0]!.draft.payload_hash;
    const real = kit.crm.write.bind(kit.crm);
    kit.crm.write = async (w) => { if (w.kind === 'log_note') throw new CrmError('no', true); return real(w); };
    expect((await approve(kit, r.runId!, 'Marcus Bell', hash)).ok).toBe(false);
    expect(pending(kit)).toHaveLength(1);
    expect(reject(kit, r.runId!, 'Marcus Bell', hash, 'timing')).toMatchObject({ code: 'PARTLY_WRITTEN' });
    kit.crm.write = real;
    expect(await approve(kit, r.runId!, 'Marcus Bell', hash)).toMatchObject({ ok: true, records: ['note-2'] });
  });
});

describe('learning from decisions', () => {
  it('counts who decides, and turns repeated rejections into a suggestion', async () => {
    const { kit, signal } = kitFor();
    for (const id of ['F01', 'F02']) { await runSignal(kit, signal(id)); }
    for (const { run, draft } of pending(kit)) reject(kit, run.id, 'Eli Brandt', draft.payload_hash, 'timing');
    await runSignal(kit, signal('F05'));
    expect(insights(kit)).toMatchObject({ decisions: 2, rejected: 2, byFounder: 0, reasons: [{ reason: 'Wrong time', count: 2 }], questions: [{ ask: 'Still on paper or spreadsheets', accounts: ['rivertest.example'] }] });
  });
});

describe('Claude API route', () => {
  const client = (reply: unknown, seen: unknown[] = []) => ({ beta: { messages: { parse: async (body: unknown) => { seen.push(body); return reply; } } } }) as never;
  it('accepts only a finished answer', async () => {
    const schema = z.object({ a: z.string() });
    const seen: { model?: string; tools?: unknown }[] = [];
    await expect(claudeApi('m', client({ stop_reason: 'end_turn', parsed_output: { a: 'b' } }, seen)).ask('s', {}, schema)).resolves.toEqual({ a: 'b' });
    expect(seen[0]!.model).toBe('m');
    expect(seen[0]!.tools).toBeUndefined();
    for (const stop_reason of ['max_tokens', 'refusal', 'schema_enforcement_failed']) await expect(claudeApi('m', client({ stop_reason, parsed_output: { a: 'b' } })).ask('s', {}, schema)).rejects.toThrow(/stopped early/);
  });
});

it('does not claim a line count for a folder inside another git checkout', () => {
  const outer = copy(); const root = join(outer, 'inner');
  execFileSync('git', ['init', '-q'], { cwd: outer }); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'start'], { cwd: outer });
  cpSync(join(outer, 'customers'), join(root, 'customers'), { recursive: true });
  rmSync(join(root, 'customers/fieldnote/handoff/install.json'));
  const at = (m: number) => new Date(Date.UTC(2027, 0, 5, 9, m));
  expect(installLog(root, 'fieldnote', 'start', 'Test', at(0))).toBe('Install log started.');
  expect(installLog(root, 'fieldnote', 'stop', '', at(30))).toContain('Changed files were not counted');
});
it('times an install in a folder that is not in git, and does not claim a line count', () => {
  const root = copy();
  rmSync(join(root, 'customers/fieldnote/handoff/install.json'));
  const at = (m: number) => new Date(Date.UTC(2027, 0, 5, 9, m));
  expect(installLog(root, 'fieldnote', 'start', 'Test', at(0))).toBe('Install log started.');
  expect(installLog(root, 'fieldnote', 'stop', '', at(30))).toBe('Install took 30 minutes. Changed files were not counted, because this folder is not in git.');
});
