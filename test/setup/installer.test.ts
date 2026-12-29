// What an installer meets with no knowledge of the code:
// a news file with a mistake in it, a guessed --expect, a play that can never be chosen, and a stage that read "done" too soon.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decideRule } from '../../src/setup/compile.ts';
import { connectCrm } from '../../src/crm/index.ts';
import { setPaused } from '../../src/workflow/pause.ts';
import { runSignal } from '../../src/workflow/run.ts';
import { enterShadow, goLive } from '../../src/setup/golive.ts';
import { doctor, unreachablePlays } from '../../src/setup/handoff.ts';
import { closeMisfire, expectOf, reportMisfire, STOP_CODES } from '../../src/quality/misfire.ts';
import { plan } from '../../src/fit/policy.ts';
import { listCustomers, loadCustomer, type Customer } from '../../src/fit/rules.ts';
import { gather, status } from '../../src/setup/status.ts';
import { grade } from '../../src/setup/shadow.ts';
import { copy, kitFor, REPO, temp } from '../helpers.ts';

const source = (file: string) => readFileSync(join(REPO, 'src', file), 'utf8');

// ---- 1. A news file a person wrote by hand ----
/** Runs the real command in this process, and returns what it printed. Importing cli.ts runs it once, so the modules are reset each time. */
async function gtm(args: string[], until: (out: string) => boolean = () => false): Promise<{ out: string; errors: unknown[]; failed: boolean }> {
  const logs: string[] = []; const errors: unknown[] = [];
  vi.spyOn(console, 'log').mockImplementation((text = '') => { logs.push(String(text)); });
  vi.spyOn(console, 'error').mockImplementation((text) => { errors.push(text); });
  const argv = process.argv;
  process.argv = ['node', 'gtm', ...args];
  try {
    vi.resetModules();
    await import('../../src/cli.ts');
    await vi.waitFor(() => { if (!errors.length && !until(logs.join('\n'))) throw new Error('the command has not finished'); }, { timeout: 20_000, interval: 20 });
    return { out: logs.join('\n'), errors, failed: process.exitCode === 1 };
  } finally { process.argv = argv; process.exitCode = undefined; vi.restoreAllMocks(); }
}
const NEWS = { id: 'news-1', type: 'hiring_inspectors', domain: 'example.com', detail: 'They opened an office in Ohio', source: 'Local paper', seen_at: '2026-12-28T09:00:00Z' };
const yaml = (lines: Record<string, string>) => Object.entries(lines).map(([k, v]) => `${k}: ${v}`).join('\n');

describe('gtm run --signal, with a mistake in the file', () => {
  afterEach(() => { process.exitCode = undefined; });
  const root = copy(); const dir = temp('gtm-news-');
  const run = (file: string, text?: string) => { if (text !== undefined) writeFileSync(join(dir, file), text); return gtm(['run', 'fieldnote', '--root', root, '--signal', join(dir, file)], (out) => out.includes('waiting for a person')); };
  /** One plain message: text and not an error object, so no stack trace is printed. */
  const said = (r: { errors: unknown[]; failed: boolean }) => { expect(r.failed).toBe(true); expect(r.errors).toHaveLength(1); expect(typeof r.errors[0]).toBe('string'); return (r.errors[0] as string).trim(); };

  it('a file that is not there is one line that names it', async () => {
    const line = said(await run('nowhere.yaml'));
    expect(line).toBe(`There is no file "${join(dir, 'nowhere.yaml')}". Check the name and the folder you are in, or give the full path after --signal`);
  });
  it('a folder is not a file', async () => expect(said(await gtm(['run', 'fieldnote', '--root', root, '--signal', dir]))).toMatch(/is a folder\. Give the news file itself/));
  it('a colon in a value is named, with the line to put in quotes', async () => {
    const line = said(await run('colon.yaml', yaml({ ...NEWS, detail: 'News: Acme opened an office in Ohio' })));
    expect(line.split('\n')).toHaveLength(1);
    expect(line).toContain(`${join(dir, 'colon.yaml')} is not valid YAML, at line 4: put the text after detail: in quotes.`);
    expect(line).not.toMatch(/YAMLParseError|\bat .*:\d+:\d+\)/);
  });
  it('a value the reader cannot follow, like *star, is one plain line and no stack trace', async () => {
    const line = said(await run('star.yaml', yaml({ ...NEWS, detail: '*star' })));
    expect(line).toBe(`${join(dir, 'star.yaml')} is not valid YAML: each line must read name: value`);
  });
  it.skipIf(process.getuid?.() === 0)('a file that may not be read says to check its permissions', async () => {
    const file = join(dir, 'locked.yaml'); writeFileSync(file, yaml(NEWS)); chmodSync(file, 0o000);
    try { expect(said(await run('locked.yaml'))).toBe(`"${file}" cannot be read. Check its permissions`); } finally { chmodSync(file, 0o600); }
  });
  it('a number or a yes/no where text is wanted says to put it in quotes', async () => {
    const file = join(dir, 'number.yaml');
    const lines = said(await run('number.yaml', yaml({ ...NEWS, id: '12345', source: '2026', detail: 'true' }))).split('\n');
    expect(lines).toEqual([
      `${file}: change id. id must be text and this reads as a number. Put the value in quotes, like id: "12345"`,
      `${file}: change detail. detail must be text and this reads as a yes or no. Put the value in quotes, like detail: "true"`,
      `${file}: change source. source must be text and this reads as a number. Put the value in quotes, like source: "2026"`,
    ]);
  });
  it('a line that is there twice is named, with no advice about quotes', async () => {
    const line = said(await run('twice.yaml', `${yaml(NEWS)}\nsource: Another paper\n`));
    expect(line).toBe(`${join(dir, 'twice.yaml')} is not valid YAML, at line 7: the line source: is there twice. Take one of them out`);
  });
  it('a line that starts with a tab is named, with no advice about quotes', async () => {
    const line = said(await run('tab.yaml', yaml(NEWS).replace('detail:', '\tdetail:')));
    expect(line).toBe(`${join(dir, 'tab.yaml')} is not valid YAML, at line 4: the line starts with a tab. Take the tab out, so the line starts with its name`);
  });
  it.each([['"', 'double'], ["'", 'single']])('a %s quote that is never closed is named at the line that opens it', async (quote, name) => {
    const line = said(await run(`open-${name}.yaml`, yaml({ ...NEWS, detail: `${quote}They opened an office in Ohio` })));
    expect(line).toBe(`${join(dir, `open-${name}.yaml`)} is not valid YAML, at line 4: a quote is opened and never closed. Add the closing quote at the end of the value`);
  });
  it('any other mistake keeps the general line, with no advice about quotes', async () => {
    expect(said(await run('brace.yaml', `${yaml(NEWS)}\n}{\n`))).toBe(`${join(dir, 'brace.yaml')} is not valid YAML, at line 7: each line must read name: value`);
    expect(said(await run('two.yaml', `${yaml(NEWS)}\n---\n${yaml(NEWS)}\n`))).toBe(`${join(dir, 'two.yaml')} is not valid YAML, at line 7: each line must read name: value`);
  });
  it('each wrong line is named, with what it must look like in words', async () => {
    const file = join(dir, 'fields.yaml');
    const lines = said(await run('fields.yaml', yaml({ id: 'bad id!', type: NEWS.type, domain: NEWS.domain, detail: NEWS.detail, seen_at: 'yesterday', ref: 'the paper', extra: 'yes' }))).split('\n');
    expect(lines).toEqual(expect.arrayContaining([
      `${file}: change id. id is your own short code for this news. Letters, numbers, underscores, dots, colons and dashes only, with no spaces, at most 80`,
      `${file}: add a line for source. source is where you read it, at most 200 characters`,
      `${file}: change seen_at. seen_at is the date and time, written like 2026-12-28T09:00:00Z`,
      `${file}: change ref. ref is a full link that starts with https://, at most 500 characters. Or leave the line out`,
      `${file}: take out the line "extra". The lines it can have are id, type, domain, detail, source, seen_at, ref`,
    ]));
    expect(lines).toHaveLength(5);
    expect(lines.join('\n')).not.toMatch(/pattern|→|Invalid|\^\[/);
  });
  it('a file with no lines of news says what it needs', async () => {
    expect(said(await run('empty.yaml', ''))).toMatch(/empty\.yaml does not hold one piece of news\. It needs six lines .* id, type, domain, detail, source, seen_at$/);
    expect(said(await run('list.yaml', '- one\n- two\n'))).toMatch(/does not hold one piece of news/);
  });
  it('any other hand-written file that is not YAML is shown with its line, and no stack trace', async () => {
    const own = copy(); const path = join(own, 'customers/fieldnote/acceptance-criteria.yaml');
    writeFileSync(path, readFileSync(path, 'utf8').replace(/^rollback_trigger: .*$/m, 'rollback_trigger: Stop: one critical error'));
    const text = said(await gtm(['confirm', 'fieldnote', '--criteria', '--root', own]));
    expect(text).toMatch(/^A file this command reads is not valid YAML\. .* at line \d+, column \d+:/);
    expect(text).toContain('rollback_trigger: Stop: one critical error');
    expect(text).toMatch(/If a value has a colon or a # in it, put the whole value in quotes, like plain: "News: they opened an office"$/);
  });
  it('a good file still runs, in YAML or JSON', async () => {
    const a = await run('good.yaml', yaml({ ...NEWS, detail: '"News: Acme opened an office in Ohio"' }));
    expect(a).toMatchObject({ errors: [], failed: false });
    expect(a.out).toMatch(/example\.com: .*\n\n\d+ waiting for a person/);
    expect((await run('good.json', JSON.stringify({ ...NEWS, id: 'news-2' }))).errors).toEqual([]);
  });
});

// ---- 2. gtm misfire --expect ----
describe('gtm misfire --expect', () => {
  const report = { by: 'Eli Brandt', what: 'We never lead with typing up reports', cause: 'controls', belongs: 'customer_rules' };
  it('refuses a word no run can end as, lists the choices, and saves nothing', async () => {
    const { kit, root, signal } = kitFor();
    const r = await runSignal(kit, signal('F01')); if (!r.ok) throw new Error(r.detail);
    const refusal = await reportMisfire(kit, root, r.runId, { ...report, expect: 'INVENTED_NUMBER' }).catch((e: Error) => e.message);
    expect(refusal).toMatch(/^--expect "INVENTED_NUMBER" is not a way a run can end, so its test could never pass\. Nothing was saved\. Use ok .*, stopped .*, or one exact code: /);
    for (const code of STOP_CODES) expect(refusal).toContain(code);
    expect(existsSync(join(root, 'customers/fieldnote/evals/misfires'))).toBe(false);
    expect(kit.store.events().filter((e) => e.type === 'misfire')).toEqual([]);
    // The real code is taken, in either case.
    expect(await reportMisfire(kit, root, r.runId, { ...report, expect: 'unsupported_number' })).toMatchObject({ id: 'm1', expect: 'UNSUPPORTED_NUMBER' });
  });
  it('"ok" means a draft reaches a person, and is saved as "waiting"', async () => {
    const { kit, root, signal } = kitFor();
    const r = await runSignal(kit, signal('F03')); if (r.ok) throw new Error('expected a stop');
    expect(await reportMisfire(kit, root, r.runId!, { ...report, expect: 'ok' })).toMatchObject({ expect: 'waiting' });
    expect([expectOf('OK'), expectOf(' waiting '), expectOf('Stopped'), expectOf('NO_PLAY')]).toEqual(['waiting', 'waiting', 'stopped', 'NO_PLAY']);
    for (const word of ['', 'done', 'NOT_AN_APPROVER', 'PAUSED']) expect(() => expectOf(word)).toThrow('is not a way a run can end');
  });
  it('the list is the codes the plan, the draft check and the signal check can stop with, and no others', () => {
    const found = [
      ...[...source('fit/policy.ts').matchAll(/\b(?:skipped|blocked)\('([A-Z_]+)'/g)],
      ...[...source('drafting/draft.ts').matchAll(/\badd\('([A-Z_]+)'/g)],
      ...[...source('workflow/run.ts').matchAll(/looksLikeOrders\(signal\.detail\)\) return stop\(blocked\('([A-Z_]+)'/g)],
    ].map((m) => m[1]!);
    expect(found.length).toBeGreaterThan(20);
    expect([...new Set(found)].sort()).toEqual([...STOP_CODES].sort());
  });
});

// ---- 3. Two confirmed plays on one signal ----
describe('a confirmed play that can never be chosen', () => {
  const NAME = 'Play that can never be chosen';
  const fieldnote = loadCustomer(REPO, 'fieldnote');
  const first = fieldnote.plays.find((p) => p.signal === 'hiring_inspectors')!;
  const second = { ...first, id: 'play-hiring-finance', plain: 'Hiring, for the finance lead', audience: ['CFO'] };
  const two: Customer = { ...fieldnote, plays: [...fieldnote.plays, second] };

  it('the second play is never used, even when only its own audience is at the account', async () => {
    const { kit, signal } = kitFor();
    const company = (await kit.crm.findCompany(signal('F01').domain))!;
    const chosen = plan(two, signal('F01'), company, kit.now());
    expect(chosen).toMatchObject({ play: { id: first.id } });
    const onlyFinance = { ...company, contacts: [{ ...company.contacts[0]!, title: 'CFO', doNotContact: false }] };
    expect(plan({ ...two, plays: [second] }, signal('F01'), onlyFinance, kit.now())).toMatchObject({ play: { id: second.id } });
    expect(plan(two, signal('F01'), onlyFinance, kit.now())).toMatchObject({ code: 'NO_CONTACT', rule: first.id });
  });
  it('doctor names it, the play used in its place, and a fix', async () => {
    expect(unreachablePlays(two)).toEqual([{ play: second, first }]);
    const found = (await doctor(two, connectCrm(fieldnote))).filter((c) => c.name === NAME);
    expect(found).toEqual([{ name: NAME, ok: false, detail: 'The play "play-hiring-finance" answers "hiring_inspectors" news, and so does "play-hiring", which comes first in plays.yaml. One signal type has one play: the agent always uses the first, whoever each is written for, so "play-hiring-finance" is never used. Fix: move its wording into "play-hiring" and reject it with gtm confirm fieldnote --reject play-hiring-finance --by NAME, or give it a signal type of its own in signals.yaml.' }]);
  });
  it('three plays on one signal leave two that are never used', () => {
    const third = { ...second, id: 'play-hiring-third' };
    expect(unreachablePlays({ ...two, plays: [second, ...fieldnote.plays, third] }).map((u) => [u.play.id, u.first.id])).toEqual([[first.id, second.id], [third.id, second.id]]);
  });
  it('says nothing about plays that can be chosen', async () => {
    for (const id of listCustomers(REPO)) {
      const c = loadCustomer(REPO, id);
      expect(unreachablePlays(c)).toEqual([]);
      expect((await doctor(c, connectCrm(c))).filter((x) => x.name === NAME)).toEqual([]);
    }
  });
});

// ---- 4. Stage 4 reads "done" only once each practice step is on record ----
describe('install stage 4', () => {
  const DANA = 'Dana Whitlock'; const MARCUS = 'Marcus Bell';
  it('is not done at go-live, and waits for a pause, a resume and a misfire that is closed', async () => {
    const root = copy(); const path = join(root, 'customers/ridgeline/acceptance-criteria.yaml');
    writeFileSync(path, readFileSync(path, 'utf8').replace('shadow_drafts_graded: 20', 'shadow_drafts_graded: 1'));
    const { kit, signal } = kitFor('ridgeline', root);
    const evidence = await gather(kit);
    const stage4 = () => status(kit, evidence, root).stages[3]!;
    const states = () => Object.fromEntries(stage4().checks.map((c) => [c.id, c.state]));
    enterShadow(kit, DANA, evidence, root);
    const run = await runSignal(kit, signal('S01')); if (!run.ok) throw new Error(run.detail);
    grade(kit, run.runId, DANA, 'send_as_is'); grade(kit, run.runId, MARCUS, 'send_as_is');
    expect(goLive(kit, MARCUS, evidence)).toEqual(expect.objectContaining({ ok: true }));
    expect(status(kit, evidence, root).stages[2]).toMatchObject({ state: 'done' });

    expect(stage4().state).toBe('in_progress');
    expect(states()).toEqual({ running: 'pass', 'pause-practised': 'waiting', 'resume-practised': 'waiting', 'explain-practised': 'waiting', 'misfire-practised': 'waiting', 'open-misfires': 'pass', history: 'pass', rollback: 'pass' });
    expect(status(kit, evidence, root).next).toBe('gtm pause ridgeline --by NAME --reason "Practice". Still open: someone has stopped the agent once.');

    expect(setPaused(kit, true, MARCUS, 'Practice')).toMatchObject({ ok: true });
    expect(states()).toMatchObject({ 'pause-practised': 'pass', 'resume-practised': 'waiting' });
    expect(setPaused(kit, false, MARCUS, '')).toMatchObject({ ok: true });
    expect(states()).toMatchObject({ 'pause-practised': 'pass', 'resume-practised': 'pass', 'misfire-practised': 'waiting' });
    expect(stage4().state).toBe('in_progress');

    const draft = kit.store.latestDraft(run.runId)!.payload;
    await reportMisfire(kit, root, run.runId, { by: MARCUS, what: 'The draft used a word we never use', cause: 'controls', belongs: 'customer_rules', expect: 'BANNED_PHRASE' });
    expect(states()).toMatchObject({ 'misfire-practised': 'pass', 'open-misfires': 'fail' });
    expect(stage4().state).toBe('in_progress');

    const word = draft.lines.flatMap((l) => l.say.match(/[a-z]{7,}/g) ?? [])[0]!;
    decideRule(root, 'ridgeline', 'banned-phrases', 'confirmed', DANA, new Date(), { value: [...kit.customer().limits.banned_phrases, word] });
    await closeMisfire(kit, 'm1', MARCUS, `Banned the word "${word}"`);
    expect(states()).toMatchObject({ 'misfire-practised': 'pass', 'open-misfires': 'pass' });
    // The one step with no record stays a line for a person, and does not hold the stage open.
    expect(stage4().checks.find((c) => c.id === 'explain-practised')).toMatchObject({ state: 'waiting', required: false, detail: expect.stringContaining('By hand. The kit keeps no record of this') });
    expect(stage4().state).toBe('done');
  });
});
