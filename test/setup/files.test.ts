// The customer's own files, and what the kit says about them: what a signature covers, limits that make sense,
// sample files with a mistake in them, and the gaps "gtm doctor" used to miss.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compile, decideRule } from '../../src/setup/compile.ts';
import { changedSinceSigned, entitlementsMatch, loadCriteria, signatureLine, signCriteria } from '../../src/setup/criteria.ts';
import { connectCrm } from '../../src/crm/index.ts';
import { LocalCrm } from '../../src/crm/local.ts';
import type { SalesforceApi } from '../../src/crm/salesforce-api.ts';
import { SalesforceCrm } from '../../src/crm/salesforce.ts';
import { CrmError } from '../../src/crm/types.ts';
import { accept, charterCheck, doctor, fieldTypeProblems, fileProblems, uncitedPlays, unreadableFiles } from '../../src/setup/handoff.ts';
import { hasLink, limitProblem, listCustomers, loadCustomer, RulesError, type Customer } from '../../src/fit/rules.ts';
import { status } from '../../src/setup/status.ts';
import { test as testRule } from '../../src/fit/score.ts';
import { SampleMarketing } from '../../src/news/sources/marketing.ts';
import { copy, kitFor, REPO, temp } from '../helpers.ts';

const dirOf = (root: string, id = 'fieldnote') => join(root, 'customers', id);
const swap = (path: string, from: string | RegExp, to: string) => { const s = readFileSync(path, 'utf8'); expect(s).toMatch(from); writeFileSync(path, s.replace(from, to)); };
const FOUNDER = 'Maya Torres';
const ON = new Date('2026-12-29T10:00:00Z');

/** Runs the real command in this process, and returns what it printed. */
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
/** One plain message: text and not an error object, so no stack trace is printed. */
const said = (r: { errors: unknown[]; failed: boolean }) => { expect(r.failed).toBe(true); expect(r.errors).toHaveLength(1); expect(typeof r.errors[0]).toBe('string'); return (r.errors[0] as string).trim(); };

// ---- 1. What a signature covers ----
describe('the signature on the acceptance criteria covers everything that was agreed', () => {
  const signedCopy = () => { const root = copy(); signCriteria(root, 'fieldnote', FOUNDER, ON); return { root, dir: dirOf(root), criteria: join(dirOf(root), 'acceptance-criteria.yaml'), charter: join(dirOf(root), 'charter.yaml') }; };
  const changed = (root: string) => { const c = loadCustomer(root, 'fieldnote'); return changedSinceSigned(c, loadCriteria(c.dir)!); };

  it('signing writes a fingerprint of each part, and a fresh signature stands', () => {
    const { root, dir, criteria } = signedCopy();
    expect(loadCriteria(dir)!.signed_parts).toMatchObject({ version: 2 });
    expect(Object.keys(loadCriteria(dir)!.signed_parts!).sort()).toEqual(['critical_errors', 'go_live_bar', 'limits', 'rollback', 'version']);
    expect(readFileSync(criteria, 'utf8')).toContain('# Written when this is signed.');
    expect(changed(root)).toEqual([]);
    expect(signatureLine(loadCustomer(root, 'fieldnote'), loadCriteria(dir))).toEqual({ ok: true, detail: `Signed by ${FOUNDER} on 2026-12-29` });
  });
  it.each([
    ['the bar is lowered', 'criteria', /shadow_drafts_graded: 20/, 'shadow_drafts_graded: 1', 'the bar for going live'],
    ['a critical error is deleted', 'criteria', /  - \{ id: ce-optout, [^\n]*\n/, '', 'the list of what must never happen'],
    ['a critical error is reworded', 'criteria', 'Someone who opted out is contacted', 'Someone who opted out is contacted twice', 'the list of what must never happen'],
    ['the rollback trigger is replaced', 'criteria', /rollback_trigger: .*/, 'rollback_trigger: Never roll back at all', 'the rollback trigger or its owner'],
    ['the owner is replaced', 'criteria', 'owner: Eli Brandt', 'owner: Nobody', 'the rollback trigger or its owner'],
    ['the good-draft rate is lowered', 'criteria', 'send_as_is_or_minor_edit_rate: 0.7', 'send_as_is_or_minor_edit_rate: 0.1', 'the bar for going live'],
    ['one grader is enough', 'criteria', 'graded_by_at_least: 2', 'graded_by_at_least: 1', 'the bar for going live'],
    ['critical errors are allowed in shadow', 'criteria', 'critical_errors_in_shadow: 0', 'critical_errors_in_shadow: 3', 'the bar for going live'],
    ['a critical error is given another id', 'criteria', 'id: ce-optout,', 'id: ce-opt-out,', 'the list of what must never happen'],
    ['the daily limit is raised', 'charter', 'value: 8, plain: At most 8 CRM entries a day', 'value: 150, plain: At most 150 CRM entries a day', "the charter's limits or its never-contact list"],
    ['the word limit is raised', 'charter', 'value: 90, plain: Emails stay under 90 words', 'value: 400, plain: Emails stay under 400 words', "the charter's limits or its never-contact list"],
    ['a company is taken off the never-contact list', 'charter', 'value: [ bluestem.example ]', 'value: [ ]', "the charter's limits or its never-contact list"],
  ] as const)('after signing, when %s, it reads as changed since it was signed', (_name, file, from, to, part) => {
    const s = signedCopy();
    swap(s[file], from, to);
    expect(changed(s.root)).toEqual([part]);
    const c = loadCustomer(s.root, 'fieldnote');
    expect(entitlementsMatch(c, loadCriteria(c.dir)!)).toBe(false);
    expect(signatureLine(c, loadCriteria(c.dir))).toEqual({ ok: false, detail: `Changed since it was signed by ${FOUNDER} on 2026-12-29: ${part}. Fix: read it again with the customer, then sign again with gtm confirm fieldnote --criteria --by NAME` });
  });
  it('a permission that changes is named too, beside anything else that changed', () => {
    const s = signedCopy();
    swap(s.charter, 'action: log_note, allow: never', 'action: log_note, allow: with_approval');
    swap(s.criteria, 'owner: Eli Brandt', 'owner: Nobody');
    expect(changed(s.root)).toEqual(['what the agent may do', 'the rollback trigger or its owner']);
  });
  it('doctor, the install stages, acceptance and the terminal all stop saying "Signed by"', async () => {
    const s = signedCopy();
    swap(s.criteria, /shadow_drafts_graded: 20/, 'shadow_drafts_graded: 1');
    const { kit } = kitFor('fieldnote', s.root);
    const c = kit.customer();
    const line = { name: 'Acceptance criteria', ok: false, detail: `Changed since it was signed by ${FOUNDER} on 2026-12-29: the bar for going live. Fix: read it again with the customer, then sign again with gtm confirm fieldnote --criteria --by NAME` };
    expect((await doctor(c, kit.crm)).filter((x) => x.name === 'Acceptance criteria')).toEqual([line]);
    const stage = status(kit, { doctor: [], evals: [], rulesHash: c.rulesHash }, s.root).stages.flatMap((x) => x.checks);
    expect(stage.find((x) => x.id === 'criteria')!.state).toBe('fail');
    expect(stage.find((x) => x.id === 'criteria')!.detail).not.toContain('Signed by');
    expect(stage.find((x) => x.id === 'rollback')!.state).toBe('fail');
    const checks = await accept(c, kit.crm, kit.store, ON);
    expect(checks.filter((x) => !x.ok).map((x) => x.name)).toEqual(['Charter matches what was signed']);
    expect(checks.find((x) => x.name === 'Charter matches what was signed')!.detail).toBe('Changed since the criteria were signed: the bar for going live. Fix: read it again with the customer and sign again with gtm confirm fieldnote --criteria --by NAME');
    expect(checks.find((x) => x.name === 'Acceptance criteria')!.detail).toBe(`Signed by ${FOUNDER} on 2026-12-29, and changed since it was signed. The next check says what changed`);
    const report = readFileSync(join(s.dir, 'handoff/acceptance.md'), 'utf8');
    expect(report).toContain('**Not ready. Fix the failed checks below.**');
    expect(report).toContain(`**This is not what was signed.** Changed since ${FOUNDER} signed on 2026-12-29: the bar for going live.`);
    const shown = await gtm(['confirm', 'fieldnote', '--criteria', '--root', s.root], (out) => out.includes('signed'));
    expect(shown.out).toContain(`Changed since it was signed by ${FOUNDER} on 2026-12-29: the bar for going live.`);
    expect(shown.out).not.toMatch(/^Signed by/m);
    expect(shown.failed).toBe(true);
  });
  it('the install stages say which agreed part changed, on the criteria line and on the rollback line', () => {
    const s = signedCopy();
    swap(s.criteria, /shadow_drafts_graded: 20/, 'shadow_drafts_graded: 1');
    const { kit } = kitFor('fieldnote', s.root);
    const stage = status(kit, { doctor: [], evals: [], rulesHash: kit.customer().rulesHash }, s.root).stages.flatMap((x) => x.checks);
    const says = `Changed since it was signed by ${FOUNDER} on 2026-12-29: the bar for going live`;
    expect(stage.find((x) => x.id === 'criteria')).toMatchObject({ state: 'fail', detail: says, fix: 'gtm confirm fieldnote --criteria --by NAME' });
    expect(stage.find((x) => x.id === 'rollback')).toMatchObject({ state: 'fail', detail: says, fix: 'gtm confirm fieldnote --criteria --by NAME' });
    // Signed and unchanged, the rollback line still shows the trigger.
    signCriteria(s.root, 'fieldnote', FOUNDER, ON);
    const again = status(kit, { doctor: [], evals: [], rulesHash: kit.customer().rulesHash }, s.root).stages.flatMap((x) => x.checks);
    expect(again.find((x) => x.id === 'criteria')).toMatchObject({ state: 'pass', detail: `Signed by ${FOUNDER} on 2026-12-29` });
    expect(again.find((x) => x.id === 'rollback')).toMatchObject({ state: 'pass', detail: loadCriteria(s.dir)!.rollback_trigger });
  });
  it('an unchanged signed page says "Signed by" in doctor and in acceptance, and the report carries no warning', async () => {
    const s = signedCopy();
    const { kit } = kitFor('fieldnote', s.root);
    expect((await doctor(kit.customer(), kit.crm)).filter((x) => x.name === 'Acceptance criteria')).toEqual([{ name: 'Acceptance criteria', ok: true, detail: `Signed by ${FOUNDER} on 2026-12-29` }]);
    expect((await accept(kit.customer(), kit.crm, kit.store, ON)).filter((x) => !x.ok)).toEqual([]);
    expect(readFileSync(join(s.dir, 'handoff/acceptance.md'), 'utf8')).not.toContain('This is not what was signed');
  });
  it('a name typed with a space round it signs as the listed name, and a stranger is told who the approvers are', () => {
    const root = copy();
    expect(signCriteria(root, 'fieldnote', ` ${FOUNDER} `, ON).confirmed_by).toBe(FOUNDER);
    expect(() => signCriteria(root, 'fieldnote', 'Passer By', ON)).toThrow('Passer By is not an approver for Fieldnote. Approvers: Maya Torres, Eli Brandt. Write the name exactly as listed');
    decideRule(root, 'fieldnote', 'crew-size', 'confirmed', ' Eli Brandt', ON, { weight: 15 });
    expect(loadCustomer(root, 'fieldnote').criteria.find((c) => c.id === 'crew-size')).toMatchObject({ weight: 15, confirmed_by: 'Eli Brandt' });
    expect(() => decideRule(root, 'fieldnote', 'crew-size', 'confirmed', '', ON)).toThrow('nobody is not an approver for Fieldnote. Approvers: Maya Torres, Eli Brandt. Write the name exactly as listed');
  });
  it('signing again makes it stand again', () => {
    const s = signedCopy();
    swap(s.criteria, /shadow_drafts_graded: 20/, 'shadow_drafts_graded: 12');
    expect(changed(s.root)).toHaveLength(1);
    signCriteria(s.root, 'fieldnote', FOUNDER, ON);
    expect(changed(s.root)).toEqual([]);
    expect(readFileSync(s.criteria, 'utf8').match(/signed_parts:/g)).toHaveLength(1);
  });
  it('banning one more phrase, the everyday fix after a misfire, does not undo the signature', () => {
    const s = signedCopy();
    decideRule(s.root, 'fieldnote', 'banned-phrases', 'confirmed', FOUNDER, ON, { value: ['compliant', 'compliance', 'guarantee', 'game changer', 'best in class'] });
    expect(changed(s.root)).toEqual([]);
  });
  it('what was not signed does not break it: a scoring rule that is edited, and a limit that is only confirmed', () => {
    const root = copy(); const charter = join(dirOf(root), 'charter.yaml');
    swap(charter, /(id: daily-writes,[^\n]*status: )confirmed, confirmed_by: Maya Torres, confirmed_at: 2026-12-27/, '$1proposed');
    signCriteria(root, 'fieldnote', FOUNDER, ON);
    decideRule(root, 'fieldnote', 'daily-writes', 'confirmed', FOUNDER, ON);
    decideRule(root, 'fieldnote', 'crew-size', 'confirmed', FOUNDER, ON, { weight: 15 });
    expect(changed(root)).toEqual([]);
    decideRule(root, 'fieldnote', 'daily-writes', 'rejected', FOUNDER, ON);
    expect(changed(root)).toEqual(["the charter's limits or its never-contact list"]);
  });
  it('the three sample customers, signed before fingerprints existed, still read as signed, by what their signature covered then', async () => {
    for (const id of listCustomers(REPO)) {
      const c = loadCustomer(REPO, id); const criteria = loadCriteria(c.dir)!;
      expect(criteria.signed_parts).toBeUndefined();
      expect(signatureLine(c, criteria)).toEqual({ ok: true, detail: `Signed by ${criteria.confirmed_by} on ${criteria.confirmed_at}` });
      expect(charterCheck(c, criteria).ok).toBe(true);
    }
    // The old meaning: such a page holds no record of its bar, so a change to the bar cannot be seen until it is signed again.
    const root = copy();
    swap(join(dirOf(root), 'acceptance-criteria.yaml'), /shadow_drafts_graded: 20/, 'shadow_drafts_graded: 1');
    expect(changed(root)).toEqual([]);
    swap(join(dirOf(root), 'charter.yaml'), 'action: log_note, allow: never', 'action: log_note, allow: with_approval');
    expect(changed(root)).toEqual(['what the agent may do']);
  });
  it('a fingerprint that is not one is refused when the file is read', () => {
    const s = signedCopy();
    swap(s.criteria, /critical_errors: [0-9a-f]{16}\n/, 'critical_errors: whatever\n');
    expect(() => loadCriteria(s.dir)).toThrow(RulesError);
  });
});

// ---- 2. Two approvers who are one person ----
describe('two approvers with one name', () => {
  const withApprovers = (lines: string) => { const root = copy(); swap(join(dirOf(root), 'customer.yaml'), /approvers:\n(  - .*\n)+/, `approvers:\n${lines}`); return root; };
  it('is refused when the customer is read, in a plain line', () => {
    const root = withApprovers("  - { name: Niamh O'Dowd, role: Founder, founder: true }\n  - { name: \"niamh o'dowd \", role: Sales, founder: false }\n");
    expect(() => loadCustomer(root, 'fieldnote')).toThrow(RulesError);
    expect(() => loadCustomer(root, 'fieldnote')).toThrow('two approvers are both named "niamh o\'dowd". Give each approver their own name, or take one of the two lines out');
  });
  it('two different names are fine', () => {
    expect(loadCustomer(withApprovers("  - { name: Maya Torres, role: Founder, founder: true }\n  - { name: Maya Torrens, role: Sales, founder: false }\n"), 'fieldnote').config.approvers).toHaveLength(2);
  });
});

// ---- 3. Limits ----
describe('a charter limit has a range, and its sentence says its number', () => {
  const edit = (root: string, rule: string, change: Record<string, unknown>) => decideRule(root, 'fieldnote', rule, 'confirmed', FOUNDER, ON, change);
  const line = (root: string, id: string) => readFileSync(join(dirOf(root), 'charter.yaml'), 'utf8').split('\n').find((l) => l.includes(`id: ${id},`))!;

  it('says what each number limit may be', () => {
    expect(limitProblem('daily_writes', 20)).toBeNull();
    expect(limitProblem('daily_writes', 0)).toBe('the number of CRM entries in a day (daily_writes) must be a whole number from 1 to 200, and this says 0');
    expect(limitProblem('daily_writes', -1)).toMatch(/whole number from 1 to 200, and this says -1$/);
    expect(limitProblem('daily_writes', 2.5)).toMatch(/whole number from 1 to 200, and this says 2\.5$/);
    expect(limitProblem('daily_writes', 201)).toMatch(/from 1 to 200/);
    expect(limitProblem('daily_writes', 'abc')).toMatch(/whole number from 1 to 200, and this says "abc"$/);
    expect(limitProblem('approval_expires_minutes', 0.0001)).toBe('the minutes an approval lasts (approval_expires_minutes) must be a whole number from 1 to 1440, and this says 0.0001');
    expect(limitProblem('max_words', 19)).toMatch(/the most words in an email \(max_words\) must be a whole number from 20 to 400/);
    expect(limitProblem('draft_expires_hours', 721)).toMatch(/from 1 to 720/);
    expect(limitProblem('days_between_touches', 366)).toMatch(/from 1 to 365/);
    expect(limitProblem('never_contact_domains', 5)).toMatch(/must be a list of words/);
    expect(limitProblem('banned_phrases', ['a', 'b'])).toBeNull();
  });
  it.each([['0'], ['-1'], ['2.5'], ['abc'], ['500']])('a daily limit of %s in the file is refused when it is read, naming the limit and the range', (value) => {
    const root = copy();
    swap(join(dirOf(root), 'charter.yaml'), 'value: 8, plain: At most 8 CRM entries a day', `value: ${value}, plain: At most ${value} CRM entries a day`);
    expect(() => loadCustomer(root, 'fieldnote')).toThrow(RulesError);
    expect(() => loadCustomer(root, 'fieldnote')).toThrow(/charter\.yaml is not valid:\n✖ "daily-writes": the number of CRM entries in a day \(daily_writes\) must be a whole number from 1 to 200, and this says /);
  });
  it('a sentence that says another number than the value is refused when the file is read', () => {
    const root = copy();
    swap(join(dirOf(root), 'charter.yaml'), 'value: 8, plain: At most 8 CRM entries a day', 'value: 20, plain: At most 2 CRM entries a day');
    expect(() => loadCustomer(root, 'fieldnote')).toThrow('"daily-writes": its sentence reads "At most 2 CRM entries a day" and its value is 20. Make the sentence say 20');
  });
  it('"1,000" in a sentence is a thousand, not a one: when the file is read and when the number is changed', () => {
    const root = copy(); const charter = join(dirOf(root), 'charter.yaml');
    swap(charter, 'value: 8, plain: At most 8 CRM entries a day', 'value: 1, plain: "At most 1,000 CRM entries a day"');
    expect(() => loadCustomer(root, 'fieldnote')).toThrow('"daily-writes": its sentence reads "At most 1,000 CRM entries a day" and its value is 1. Make the sentence say 1');
    swap(charter, 'value: 1, plain: "At most 1,000 CRM entries a day"', 'value: 8, plain: At most 8 CRM entries a day');
    swap(charter, 'value: 15, plain: An approval must be used within 15 minutes', 'value: 1000, plain: "Use an approval within 1,000 minutes"');
    expect(loadCustomer(root, 'fieldnote').limits.approval_expires_minutes).toBe(1000);
    edit(root, 'approval-life', { value: 30 });
    expect(line(root, 'approval-life')).toContain('value: 30, plain: "Use an approval within 30 minutes"');
  });
  it('a list limit that is given numbers is refused, and the file is left alone', () => {
    const root = copy(); const charter = join(dirOf(root), 'charter.yaml'); const before = readFileSync(charter, 'utf8');
    expect(() => edit(root, 'banned-phrases', { value: [1, 2] })).toThrow('"banned-phrases" was not changed: banned_phrases must be a list of words, like [ one, two ], and this says [1,2]');
    expect(readFileSync(charter, 'utf8')).toBe(before);
  });
  it('a rejected limit is not in use, so it is not checked', () => {
    const root = copy();
    swap(join(dirOf(root), 'charter.yaml'), /value: 8, plain: At most 8 CRM entries a day(.*)status: confirmed/, 'value: 0, plain: No entries$1status: rejected');
    expect(loadCustomer(root, 'fieldnote').limitRules.some((l) => l.limit === 'daily_writes')).toBe(false);
  });
  it('an edit that changes the number writes the sentence again from it', () => {
    const root = copy();
    edit(root, 'daily-writes', { value: 20 });
    expect(line(root, 'daily-writes')).toContain('value: 20, plain: At most 20 CRM entries a day');
    edit(root, 'daily-writes', { value: 1 });
    expect(line(root, 'daily-writes')).toContain('value: 1, plain: At most 1 CRM entry a day');
    edit(root, 'approval-life', { value: 30 });
    expect(line(root, 'approval-life')).toContain('value: 30, plain: An approval must be used within 30 minutes');
    edit(root, 'max-words', { value: 120 }); edit(root, 'touch-gap', { value: 14 }); edit(root, 'draft-life', { value: 72 });
    expect(line(root, 'max-words')).toContain('value: 120, plain: Emails stay under 120 words');
    expect(line(root, 'touch-gap')).toContain('value: 14, plain: Leave an account alone for 14 days after contact');
    expect(line(root, 'draft-life')).toContain('value: 72, plain: A draft expires after 72 hours');
    expect(loadCustomer(root, 'fieldnote').limits).toMatchObject({ daily_writes: 1, approval_expires_minutes: 30, max_words: 120, days_between_touches: 14, draft_expires_hours: 72 });
  });
  it("a sentence in the founder's own words keeps its words and gets the new number", () => {
    const root = copy();
    swap(join(dirOf(root), 'charter.yaml'), 'plain: At most 8 CRM entries a day', 'plain: No more than 8 tasks land in the CRM each day');
    edit(root, 'daily-writes', { value: 12 });
    expect(line(root, 'daily-writes')).toContain('value: 12, plain: No more than 12 tasks land in the CRM each day');
  });
  it('a sentence the kit cannot put the number into is refused, unless the same command gives the new sentence', () => {
    const root = copy(); const charter = join(dirOf(root), 'charter.yaml');
    swap(charter, 'plain: At most 8 CRM entries a day', 'plain: At most 8 CRM entries on each of 5 days');
    const before = readFileSync(charter, 'utf8');
    expect(() => edit(root, 'daily-writes', { value: 12 })).toThrow('"daily-writes" was not changed: its sentence, "At most 8 CRM entries on each of 5 days", was written by hand, so the kit cannot put the new number into it. Add the new sentence to the same command, like plain="At most 12 CRM entries a day"');
    expect(readFileSync(charter, 'utf8')).toBe(before);
    edit(root, 'daily-writes', { value: 12, plain: 'At most 12 CRM entries on each of 5 days' });
    expect(line(root, 'daily-writes')).toContain('value: 12, plain: At most 12 CRM entries on each of 5 days');
    expect(() => edit(root, 'daily-writes', { value: 13, plain: 'A few entries a day' })).toThrow(/its sentence reads "A few entries a day" and its value is 13/);
    expect(line(root, 'daily-writes')).toContain('value: 12,');
  });
  it.each([[0], [-1], [2.5], ['abc'], [9999]])('an edit to %s is refused in plain words, and the file is left alone', (value) => {
    const root = copy(); const charter = join(dirOf(root), 'charter.yaml'); const before = readFileSync(charter, 'utf8');
    expect(() => edit(root, 'daily-writes', { value })).toThrow(/^"daily-writes" was not changed: the number of CRM entries in a day \(daily_writes\) must be a whole number from 1 to 200, and this says /);
    expect(() => edit(root, 'approval-life', { value: 0.0001 })).toThrow(/must be a whole number from 1 to 1440, and this says 0\.0001$/);
    expect(readFileSync(charter, 'utf8')).toBe(before);
  });
  it('the terminal says the same for value=abc, with no checker wording', async () => {
    const root = copy();
    const text = said(await gtm(['confirm', 'fieldnote', '--root', root, '--edit', 'daily-writes', 'value=abc', '--by', FOUNDER]));
    expect(text).toBe('"daily-writes" was not changed: the number of CRM entries in a day (daily_writes) must be a whole number from 1 to 200, and this says "abc"');
    expect(text).not.toMatch(/Invalid input|→|limits\[/);
  });
  it('a list limit keeps its sentence, and an edit elsewhere is untouched', () => {
    const root = copy();
    edit(root, 'never-contact', { value: ['bluestem.example', 'other.example'] });
    expect(line(root, 'never-contact')).toContain('plain: Current customers are left to the account team');
    edit(root, 'crew-size', { weight: 15 });
    expect(loadCustomer(root, 'fieldnote').criteria.find((c) => c.id === 'crew-size')!.weight).toBe(15);
  });
  it('the three sample customers and the template still load', () => {
    for (const id of listCustomers(REPO)) expect(loadCustomer(REPO, id).limitRules).toHaveLength(7);
    const root = temp('gtm-template-');
    cpSync(join(REPO, 'template'), join(root, 'customers/template'), { recursive: true });
    expect(loadCustomer(root, 'template').all.filter((a) => a.kind === 'limits')).toHaveLength(7);
  });
});

// ---- 4. Sample files written by hand ----
describe('a sample file with a mistake in it', () => {
  afterEach(() => { process.exitCode = undefined; });
  const broken = (file: string, text: string) => { const root = copy(); writeFileSync(join(dirOf(root), file), text); return root; };
  const CRM_SHAPE = 'Each account needs id, name, domain, doNotContact (true or false), facts and contacts, and each contact needs id, name, title, email and doNotContact. The template folder has a good copy to compare with.';

  it('samples/crm.json that is not JSON is a refusal that names it, never "no such account"', async () => {
    const root = broken('samples/crm.json', '{ "companies": [ { "id": "1", ');
    const crm = new LocalCrm(dirOf(root));
    await expect(crm.findCompany('cedarwater.example')).rejects.toThrow(CrmError);
    await expect(crm.findCompany('cedarwater.example')).rejects.toThrow(/^samples\/crm\.json is not valid JSON \(.*\)\. Fix: correct it\. A missing comma, quote or bracket is the usual cause$/);
    expect(await crm.diagnose()).toHaveLength(1);
    expect((await crm.diagnose())[0]).toMatch(/^samples\/crm\.json is not valid JSON .* Fix: /);
  });
  it.each([
    ['a misspelt list', '{ "compnies": [] }', 'companies: '],
    ['an account with no facts', '{ "companies": [ { "id": "1", "name": "A", "domain": "a.example", "doNotContact": false, "contacts": [] } ] }', 'companies.0.facts: '],
    ['a do-not-contact that is a word', '{ "companies": [ { "id": "1", "name": "A", "domain": "a.example", "doNotContact": "no", "facts": {}, "contacts": [] } ] }', 'companies.0.doNotContact: '],
    ['a fact that is a list', '{ "companies": [ { "id": "1", "name": "A", "domain": "a.example", "doNotContact": false, "facts": { "sector": ["x"] }, "contacts": [] } ] }', 'companies.0.facts.sector: '],
    ['a contact with no id', '{ "companies": [ { "id": "1", "name": "A", "domain": "a.example", "doNotContact": false, "facts": {}, "contacts": [ { "name": "B", "title": "C", "email": "b@a.example", "doNotContact": false } ] } ] }', 'companies.0.contacts.0.id: '],
  ])('samples/crm.json with %s says where, and what an account needs', async (_name, text, where) => {
    const crm = new LocalCrm(dirOf(broken('samples/crm.json', text)));
    const [line] = await crm.diagnose();
    expect(line).toContain(`samples/crm.json is not in the form the sample CRM reads: ${where}`);
    expect(line!.endsWith(`Fix: ${CRM_SHAPE}`)).toBe(true);
    await expect(crm.findCompany('a.example')).rejects.toThrow(CrmError);
    expect(() => crm.list()).toThrow(CrmError);
  });
  it('the sample files that ship are all read without a complaint, and lines the kit does not know are kept', async () => {
    for (const id of listCustomers(REPO)) { const c = loadCustomer(REPO, id); expect(await new LocalCrm(c.dir).diagnose()).toEqual([]); expect(await unreadableFiles(c)).toEqual([]); expect(fileProblems(c)).toEqual([]); }
    const root = broken('samples/crm.json', '{ "companies": [ { "id": "1", "name": "A", "domain": "a.example", "doNotContact": false, "facts": { "n": 1 }, "contacts": [], "provenance": { "n": { "from": "person", "at": "2026-12-01" } } } ] }');
    expect(await new LocalCrm(dirOf(root)).findCompany('a.example')).toMatchObject({ provenance: { n: { from: 'person' } }, notes: [] });
  });
  it.each([['not JSON', '{ "unsubscribed": [ '], ['empty', ''], ['a misspelt list', '{ "unsubscribe": [] }'], ['a list of numbers', '{ "unsubscribed": [ 1 ] }']])('samples/marketing.json that is %s cannot say who unsubscribed, and doctor is told why', async (_name, text) => {
    const m = new SampleMarketing(dirOf(broken('samples/marketing.json', text)));
    expect(await m.optedOut('nina@cedarwater.example')).toBeNull();
    expect(await m.diagnose()).toEqual(['samples/marketing.json cannot be read as a list of who unsubscribed, so unsubscribes cannot be checked and nothing will be drafted. Fix: make it valid JSON that reads { "unsubscribed": [ "name@example.com" ] }. An empty list is [ ].']);
  });
  it('a good unsubscribe list still answers yes and no', async () => {
    const m = new SampleMarketing(dirOf(copy()));
    expect(await m.diagnose()).toEqual([]);
    expect(await m.optedOut('SOL@ironbridgetesting.example')).toBe(true);
    expect(await m.optedOut('nina@cedarwater.example')).toBe(false);
  });
  it('a rule tested against a record with no facts, or a fact that is not one value, reads as "does not say"', () => {
    const when = { field: 'sector', op: 'is' as const, value: 'utilities' };
    expect(testRule(when, undefined as never)).toBeNull();
    expect(testRule(when, { sector: null } as never)).toBeNull();
    expect(testRule(when, { sector: ['utilities'] } as never)).toBeNull();
    expect(testRule({ field: 'sector', op: 'in', value: ['utilities'] }, { sector: { a: 1 } } as never)).toBeNull();
    expect(testRule(when, { sector: 'Utilities' })).toBe(true);
    expect(testRule(when, { sector: 'retail' })).toBe(false);
  });
  it.each([
    ['samples/crm.json', '{ "companies": [ ', /^samples\/crm\.json is not valid JSON /],
    ['samples/crm.json', '{ "compnies": [] }', /^samples\/crm\.json is not in the form the sample CRM reads: companies: /],
    ['samples/marketing.json', '', /^samples\/marketing\.json cannot be read as a list of who unsubscribed/],
    ['samples/signals.yaml', '- { id: T01, type: hiring_inspectors\n', /^samples\/signals\.yaml is not readable YAML: .* Fix: correct that line in customers\/fieldnote\/samples\/signals\.yaml/],
    ['samples/signals.yaml', '- { id: T01 }\n', /^samples\/signals\.yaml is not valid: .* Fix: /],
  ])('gtm run --samples with a bad %s is one plain line, with no stack trace and nothing run', async (file, text, wanted) => {
    const root = broken(file, text);
    const line = said(await gtm(['run', 'fieldnote', '--root', root, '--samples'], (out) => out.includes('waiting for a person')));
    expect(line).toMatch(wanted);
    expect(line.split('\n')).toHaveLength(1);
    expect(line).toContain(' Fix: ');
  });
  it('gtm eval, gtm status and gtm accept refuse the same way, instead of failing every test', async () => {
    const root = broken('samples/crm.json', '{ "companies": [ ');
    for (const command of ['eval', 'status', 'accept']) {
      const line = said(await gtm([command, 'fieldnote', '--root', root], (out) => /passed for|Next:|Wrote customers/.test(out)));
      expect(line).toMatch(/^samples\/crm\.json is not valid JSON .* Fix: /);
      expect(line.split('\n')).toHaveLength(1);
    }
  });
  it('a good customer still runs its samples', async () => {
    const r = await gtm(['run', 'fieldnote', '--root', copy(), '--samples'], (out) => out.includes('waiting for a person'));
    expect(r).toMatchObject({ errors: [], failed: false });
    expect(r.out).toMatch(/WAITING/);
  });
});

describe('doctor reads every file a person writes by hand', () => {
  const problems = (file: string, text: string | null) => {
    const root = copy(); const path = join(dirOf(root), file);
    if (text === null) rmSync(path); else { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); }
    const c = loadCustomer(root, 'fieldnote');
    return { c, found: fileProblems(c) };
  };
  it.each([
    ['acceptance-criteria.yaml', 'broken: [unclosed, { a: 1\n', /^acceptance-criteria\.yaml is not readable YAML at line \d+: .* Fix: correct that line in customers\/fieldnote\/acceptance-criteria\.yaml/],
    ['acceptance-criteria.yaml', '', /^acceptance-criteria\.yaml is not valid: .* Fix: /],
    ['acceptance-criteria.yaml', 'statu: confirmed\n', /^acceptance-criteria\.yaml is not valid: .*Unrecognized key: "statu".* Fix: /],
    ['watch.yaml', 'broken: [unclosed, { a: 1\n', /^watch\.yaml is not readable YAML: .* Fix: make customers\/fieldnote\/watch\.yaml a list with one website name on each line/],
    ['watch.yaml', '', /^watch\.yaml is not valid: .* Fix: /],
    ['watch.yaml', '- not a website\n', /^watch\.yaml is not valid: .*Write the domain as the bare website name.* Fix: /],
    ['watch.yaml', 'a: b\n', /^watch\.yaml is not valid: .* Fix: /],
    ['evals/cases.yaml', 'broken: [unclosed, { a: 1\n', /^evals\/cases\.yaml is not readable YAML at line \d+: .* Fix: correct that line in customers\/fieldnote\/evals\/cases\.yaml\.$/],
    ['evals/cases.yaml', '', /^evals\/cases\.yaml is not valid: .* Fix: /],
    ['evals/misfires/m-1.yaml', 'nonsense: true\n', /^evals\/misfires\/m-1\.yaml is not valid: .* Fix: correct or remove the bad file in customers\/fieldnote\/evals\/misfires\.$/],
    ['samples/signals.yaml', 'a: [1\n', /^samples\/signals\.yaml is not readable YAML: .* Fix: /],
    ['samples/apollo.json', '{ "companies": ', /^samples\/apollo\.json is not valid JSON: .* Fix: correct customers\/fieldnote\/samples\/apollo\.json so it is valid JSON/],
    ['samples/jobboards.json', '', /^samples\/jobboards\.json is not valid JSON: .* Fix: /],
  ])('%s with a mistake is one line that names the file and says what to change', async (file, text, wanted) => {
    const { c, found } = problems(file, text);
    expect(found).toHaveLength(1);
    expect(found[0]!.line).toMatch(wanted);
    expect(found[0]!.line.split('\n')).toHaveLength(1);
    expect(found[0]!.blocks).toBe(true);
    expect((await doctor(c, connectCrm(c))).filter((x) => x.name === 'File that cannot be read')).toEqual([{ name: 'File that cannot be read', ok: false, detail: found[0]!.line }]);
    expect(await unreadableFiles(c)).toEqual([found[0]!.line]);
  });
  it.each(['misfires', 'golden'] as const)('each bad file in evals/%s is named on its own line, not the folder', (kind) => {
    const root = copy(); const dir = join(dirOf(root), 'evals', kind);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'x-1.yaml'), 'broken: [unclosed, { a: 1\n');
    writeFileSync(join(dir, 'x-2.yaml'), 'nonsense: true\n');
    const found = fileProblems(loadCustomer(root, 'fieldnote'));
    expect(found.map((f) => f.file)).toEqual([`evals/${kind}/x-1.yaml`, `evals/${kind}/x-2.yaml`]);
    expect(found[0]!.line).toMatch(new RegExp(`^evals/${kind}/x-1\\.yaml is not readable YAML at line \\d+: .* Fix: correct or remove the bad file in customers/fieldnote/evals/${kind}\\.$`));
    expect(found[1]!.line).toMatch(new RegExp(`^evals/${kind}/x-2\\.yaml is not valid: `));
  });
  it('a missing test file is named by doctor, and does not stop a run', async () => {
    const { c, found } = problems('evals/cases.yaml', null);
    expect(found).toEqual([{ file: 'evals/cases.yaml', line: 'evals/cases.yaml is missing, so the agent cannot be tested. Fix: copy evals/cases.yaml from the template folder into customers/fieldnote/evals.', blocks: false }]);
    expect(await unreadableFiles(c)).toEqual([]);
  });
  it('a watch list or criteria page that is not there is not a mistake', () => {
    expect(problems('watch.yaml', null).found).toEqual([]);
    expect(problems('acceptance-criteria.yaml', null).found).toEqual([]);
  });
  it('doctor does not crash on a criteria page that is not YAML', async () => {
    const { c } = problems('acceptance-criteria.yaml', 'rollback_trigger: Stop: one critical error\n');
    const checks = await doctor(c, connectCrm(c));
    expect(checks.filter((x) => !x.ok).map((x) => x.name)).toEqual(['File that cannot be read']);
  });
  it('emptied inputs are named once, not once for each rule that points into them', async () => {
    const root = copy(); writeFileSync(join(dirOf(root), 'inputs/deals.csv'), '');
    const c = loadCustomer(root, 'fieldnote');
    expect((await doctor(c, connectCrm(c))).find((x) => x.name === 'Sources')).toEqual({ name: 'Sources', ok: false, detail: 'inputs/deals.csv holds no deals, and rules point at deals in it. Fix: put the closed deals back in customers/fieldnote/inputs/deals.csv, one on each line under the header.' });
    const other = copy(); writeFileSync(join(dirOf(other), 'inputs/interview.md'), '\n');
    const d = loadCustomer(other, 'fieldnote');
    expect((await doctor(d, connectCrm(d))).find((x) => x.name === 'Sources')!.detail).toBe("inputs/interview.md is empty, and rules quote it. Fix: put the founder's words back in customers/fieldnote/inputs/interview.md.");
  });
});

describe('gtm compile says what is wrong with its inputs', () => {
  it('refuses to start with no deals, or with no interview', async () => {
    const root = copy(); writeFileSync(join(dirOf(root), 'inputs/deals.csv'), 'id,company,outcome,reason\n');
    await expect(compile(root, 'fieldnote', null)).rejects.toThrow('inputs/deals.csv holds no deals, so there is nothing to propose rules from. Fix: add the closed deals to customers/fieldnote/inputs/deals.csv, one on each line under the header');
    const other = copy(); writeFileSync(join(dirOf(other), 'inputs/interview.md'), '  \n');
    await expect(compile(other, 'fieldnote', null)).rejects.toThrow(/^inputs\/interview\.md is empty/);
  });
  it('saved proposals that are not YAML are named', async () => {
    const root = copy(); writeFileSync(join(dirOf(root), 'inputs/proposals.yaml'), 'broken: [unclosed, { a: 1\n');
    await expect(compile(root, 'fieldnote', null)).rejects.toThrow(RulesError);
    await expect(compile(root, 'fieldnote', null)).rejects.toThrow(/^inputs\/proposals\.yaml is not readable YAML: /);
  });
  it('a number rule on a column of words is refused for that reason, and is not called "not recorded in the deals"', async () => {
    const root = copy(); const proposals = join(dirOf(root), 'inputs/proposals.yaml');
    swap(proposals, /criteria:\n/, 'criteria:\n  - { id: big-sector, plain: A big sector, weight: 10, when: { field: sector, op: at_least, values: [3] }, quote: "If a regulator reads their reports, they feel the pain every single week." }\n  - { id: needs-lead, plain: A lead above one, weight: 10, when: { field: has_field_ops_lead, op: at_most, values: [1] }, quote: "Without that person nobody rolls it out." }\n');
    const report = await compile(root, 'fieldnote', null);
    expect(report.refused).toEqual([
      'big-sector: the rule compares "sector" with a number, and that column in the deals holds words, such as "environmental". Use "is" or "in" with the column\'s own wording, or point the rule at a column of numbers',
      'needs-lead: the rule compares "has_field_ops_lead" with a number, and that column in the deals holds yes or no, such as "true". Use "is" or "in" with the column\'s own wording, or point the rule at a column of numbers',
    ]);
    expect(report.added).not.toContain('big-sector');
    expect(loadCustomer(root, 'fieldnote').all.some((a) => a.rule.id === 'big-sector')).toBe(false);
  });
  it('a number rule on a column of numbers is still proposed', async () => {
    const root = copy(); const proposals = join(dirOf(root), 'inputs/proposals.yaml');
    swap(proposals, /criteria:\n/, 'criteria:\n  - { id: three-states, plain: Crews in three or more states, weight: 10, when: { field: states, op: at_least, values: [3] }, quote: "Crews in more than one state means different forms for each one." }\n');
    expect((await compile(root, 'fieldnote', null)).added).toContain('three-states');
  });
});

// ---- 5. Where a news file is looked for ----
describe('gtm run --signal with a file name that is not a full path', () => {
  afterEach(() => { process.exitCode = undefined; vi.unstubAllEnvs(); });
  const NEWS = 'id: news-1\ntype: hiring_inspectors\ndomain: example.com\ndetail: They opened an office in Ohio\nsource: Local paper\nseen_at: "2026-12-28T09:00:00Z"\n';
  const run = (root: string, file: string) => gtm(['run', 'fieldnote', '--root', root, '--signal', file], (out) => out.includes('waiting for a person'));

  it("is found in the customer's own folder", async () => {
    const root = copy(); writeFileSync(join(dirOf(root), 'news.yaml'), NEWS);
    expect(await run(root, 'news.yaml')).toMatchObject({ errors: [], failed: false });
  });
  it('is found in the folder the command was run from, before anywhere else', async () => {
    const root = copy(); const here = temp('gtm-here-');
    writeFileSync(join(here, 'news.yaml'), NEWS); writeFileSync(join(dirOf(root), 'news.yaml'), 'not: news\n');
    vi.stubEnv('INIT_CWD', here);
    expect(await run(root, 'news.yaml')).toMatchObject({ errors: [], failed: false });
  });
  it('says every place it looked when the file is nowhere', async () => {
    const root = copy(); const here = temp('gtm-here-');
    vi.stubEnv('INIT_CWD', here);
    const line = said(await run(root, 'signals/news.yaml'));
    expect(line).toBe(`There is no file "signals/news.yaml". It was looked for as ${[...new Set([join(here, 'signals/news.yaml'), join(process.cwd(), 'signals/news.yaml'), join(root, 'signals/news.yaml'), join(dirOf(root), 'signals/news.yaml')])].join(', then as ')}. Check the name, or give the full path after --signal`);
  });
});

// ---- 6 and 7. What doctor says ----
describe('doctor on Salesforce', () => {
  type Field = { name: string; type: string; filterable?: boolean; createable?: boolean; picklistValues?: { value: string; active?: boolean }[] };
  const fieldnote = loadCustomer(REPO, 'fieldnote');
  const FIELDS = { sector: 'Industry', inspectors: 'Inspectors__c', current_tool: 'Current_Tool__c', has_field_ops_lead: 'Field_Ops_Lead__c', states: 'States__c', on_premise_required: 'On_Premise__c' };
  const customer = (fields: Record<string, string> = FIELDS): Customer => ({ ...fieldnote, config: { ...fieldnote.config, sources: { marketing: 'none' }, crm: { adapter: 'salesforce', do_not_contact_field: 'Do_Not_Contact__c', marker_field: 'Gtm_Marker__c', fields } } });
  const READY: Field[] = [
    { name: 'Industry', type: 'picklist', picklistValues: [{ value: 'Environmental' }, { value: 'Utilities' }, { value: 'Safety Inspection' }] },
    { name: 'Inspectors__c', type: 'double' }, { name: 'Current_Tool__c', type: 'string' }, { name: 'Field_Ops_Lead__c', type: 'boolean' }, { name: 'States__c', type: 'int' }, { name: 'On_Premise__c', type: 'boolean' }, { name: 'Do_Not_Contact__c', type: 'boolean' },
  ];
  const REST: Record<string, Field[]> = {
    Contact: [{ name: 'HasOptedOutOfEmail', type: 'boolean' }],
    Task: [{ name: 'Gtm_Marker__c', type: 'string', filterable: true, createable: true }, { name: 'Status', type: 'picklist', picklistValues: [{ value: 'Not Started' }, { value: 'Completed' }] }],
  };
  /** A stand-in that answers "describe" the way Salesforce documents it. This is not proof that the live API behaves the same. */
  const org = (account: Field[], fields: Record<string, string> = FIELDS) => {
    const api = { get: async (path: string) => ({ fields: path.includes('/Account/') ? account : REST[path.split('/sobjects/')[1]!.split('/')[0]!] ?? [] }) } as unknown as SalesforceApi;
    return new SalesforceCrm({ fields, doNotContactField: 'Do_Not_Contact__c', markerField: 'Gtm_Marker__c', api });
  };
  const swapField = (name: string, to: Partial<Field>) => READY.map((f) => f.name === name ? { ...f, ...to } : f);
  const NAME = 'Rule that cannot fit its CRM field';

  it('reads the kind of each mapped field, and the values a picklist offers', async () => {
    expect(await org([...READY.slice(1), { name: 'Industry', type: 'picklist', picklistValues: [{ value: 'Utilities' }, { value: 'Retired', active: false }] }]).fieldKinds()).toMatchObject({ sector: { column: 'Industry', type: 'picklist', values: ['Utilities'] }, inspectors: { column: 'Inspectors__c', type: 'double', values: [] } });
    expect(Object.keys(await org(READY.filter((f) => f.name !== 'States__c')).fieldKinds())).not.toContain('states');
  });
  it('says nothing when every rule fits its field', async () => {
    const checks = await doctor(customer(), org(READY));
    expect(checks.filter((x) => x.name === NAME)).toEqual([]);
    // The sample page was signed on the sample CRM, where notes are read. On Salesforce that one line is the only thing left to fix.
    expect(checks.filter((x) => !x.ok).map((x) => x.name)).toEqual(['Acceptance criteria']);
  });
  it('when Salesforce cannot describe its fields, doctor still answers and adds no line of its own', async () => {
    const crm = org(READY);
    crm.fieldKinds = async () => { throw new CrmError('Salesforce did not answer', true); };
    const checks = await doctor(customer(), crm);
    expect(checks.filter((x) => x.name === NAME)).toEqual([]);
    expect(checks.length).toBeGreaterThan(5);
    // Anything that is not a CRM problem is a bug, and is not swallowed.
    crm.fieldKinds = async () => { throw new TypeError('a bug'); };
    await expect(doctor(customer(), crm)).rejects.toThrow('a bug');
  });
  it('a number rule on a text field is fine, because a text field that holds digits is read as a number', async () => {
    const checks = await doctor(customer(), org(swapField('Inspectors__c', { type: 'string' })));
    expect(checks.filter((x) => x.name === NAME && !x.ok)).toEqual([]);
  });
  it('a number rule on a field that can never hold a number is a problem with a fix', async () => {
    const checks = await doctor(customer(), org(swapField('Inspectors__c', { type: 'boolean' })));
    expect(checks.filter((x) => x.name === NAME)).toEqual([{ name: NAME, ok: false, detail: 'The rule "40 to 500 inspectors" compares "inspectors" with a number, and the Account field "Inspectors__c" is not a number in this org (Salesforce calls it boolean), so the rule cannot be checked. Fix: point "inspectors" at a number field under crm.fields in customer.yaml, or change the rule with gtm confirm fieldnote --edit crew-size.' }]);
  });
  it('a picklist value the org does not have is a problem that lists what the org offers', async () => {
    const checks = await doctor(customer(), org(swapField('Industry', { picklistValues: [{ value: 'Environmental' }, { value: 'Utilities' }, { value: 'Safety Inspection', active: false }, { value: 'Retail' }] })));
    expect(checks.filter((x) => x.name === NAME)).toEqual([{ name: NAME, ok: false, detail: 'The rule "A regulator reads their inspection reports" looks for "safety inspection" in "sector", and the Account field "Industry" is a picklist that does not offer it. It offers: Environmental, Utilities, Retail. Fix: use the picklist\'s own wording in the rule, or add the value to the picklist in Salesforce.' }]);
  });
  it('two rules that read one field in different ways are fine', () => {
    const kinds = { inspectors: { column: 'Inspectors__c', type: 'int', values: [] } };
    const small = { ...fieldnote.criteria.find((c) => c.id === 'crew-size')!, id: 'small-crew', plain: 'Under 40 inspectors', when: { field: 'inspectors', op: 'at_most' as const, value: 39 } };
    expect(fieldTypeProblems({ ...customer(), criteria: [...fieldnote.criteria, small] }, kinds)).toEqual([]);
  });
  it('a text test on a text field, and a field the org did not describe, are left alone', () => {
    expect(fieldTypeProblems(customer(), { current_tool: { column: 'Current_Tool__c', type: 'string', values: [] } })).toEqual([]);
    expect(fieldTypeProblems(customer(), {})).toEqual([]);
  });
  it('two mapped fields that are missing share one fix, and doctor says it once', async () => {
    const checks = await doctor(customer(), org(READY.filter((f) => f.name !== 'Inspectors__c' && f.name !== 'States__c')));
    const line = checks.find((x) => x.name === 'Salesforce')!;
    expect(line.ok).toBe(false);
    expect(line.detail).toContain('"inspectors" points at the Account field "Inspectors__c"');
    expect(line.detail).toContain('"states" points at the Account field "States__c"');
    expect(line.detail.match(/Fix: /g)).toHaveLength(1);
    expect(line.detail.match(/correct it under crm\.fields in customer\.yaml/g)).toHaveLength(1);
  });
  it('two problems with different fixes keep both fixes', async () => {
    const line = (await doctor(customer(), org(READY.filter((f) => f.name !== 'Inspectors__c' && f.name !== 'Do_Not_Contact__c')))).find((x) => x.name === 'Salesforce')!;
    expect(line.detail).toContain('correct it under crm.fields in customer.yaml');
    expect(line.detail).toContain('create it as a checkbox on Account');
  });
});

describe('a play that asks for more than its own message cites', () => {
  const fieldnote = loadCustomer(REPO, 'fieldnote');
  const play = (must_cite: ('signal' | 'claim' | 'crm')[], evidence: string[][]): Customer => ({ ...fieldnote, plays: [{ ...fieldnote.plays[0]!, must_cite, message: evidence.map((e, i) => ({ say: `Line ${i}`, evidence: e })) }] });
  it('each kind the play never cites is one problem with a fix', () => {
    expect(uncitedPlays(play(['signal', 'claim', 'crm'], [['signal'], []]))).toEqual([
      'The play "play-hiring" says every email must cite an approved claim (must_cite: claim), and no paragraph of its own message does, so its own wording is always refused. Fix: in plays.yaml, add evidence: [ claim:<id> ] to the paragraph that states it, or take claim out of must_cite.',
      'The play "play-hiring" says every email must cite a fact about the account (must_cite: crm), and no paragraph of its own message does, so its own wording is always refused. Fix: in plays.yaml, add evidence: [ crm:<field> ] to the paragraph that states it, or take crm out of must_cite.',
    ]);
    expect(uncitedPlays(play(['signal'], [[], ['claim:report-time']]))).toHaveLength(1);
  });
  it('a play that cites what it asks for is fine: a claim, a CRM fact or a note, and the news', () => {
    expect(uncitedPlays(play(['signal', 'claim', 'crm'], [['signal'], ['claim:report-time'], ['crm:inspectors']]))).toEqual([]);
    expect(uncitedPlays(play(['crm'], [['note:1']]))).toEqual([]);
    expect(uncitedPlays(play([], [[]]))).toEqual([]);
    for (const id of listCustomers(REPO)) expect(uncitedPlays(loadCustomer(REPO, id))).toEqual([]);
  });
  it('doctor shows it', async () => {
    const c = play(['claim'], [['signal']]);
    const found = (await doctor(c, connectCrm(fieldnote))).filter((x) => x.name === 'Play that cites less than it asks for');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ ok: false });
    expect(found[0]!.detail).toContain(' Fix: ');
  });
});

// ---- 8. What counts as a link ----
describe('one rule for "this text holds a link"', () => {
  it.each([
    'See fieldnote-reports.example/pricing.', 'Go to example.com', 'co.uk/pricing', 'https://example.com', 'HTTP://example.com', 'http:example', 'www.example', 'Write to sam@example.com', 'sam@example.c',
    'The report is done.Next we call', 'Read docs.example.org today', 'münchen.de has it',
  ])('"%s" holds a link', (text) => expect(hasLink(text)).toBe(true));
  it.each([
    'Call and ask how reports reach the client today', 'Send the sample report, e.g. the March one', 'Call at 10 a.m. or 3 p.m.', 'It is done. Next we call.', 'Ask about v2. Then wait', 'About 3.5 days later', 'End of step.',
    'Wait... then call', 'Call the U.S. office', 'A. Smith', 'Is it ok.? no', '',
  ])('"%s" does not', (text) => expect(hasLink(text)).toBe(false));
  it.each(['See x.com for it', 't.co/abc', 'Read b2b.example today'])('"%s" holds a link, however short the name', (text) => expect(hasLink(text)).toBe(true));
  it.each(['That is, i.e. the March one', 'Call at 9 a.m.', 'Plan B. Then call', 'Version 2.x is out'])('"%s" does not', (text) => expect(hasLink(text)).toBe(false));
  it('a follow-up step with a bare website name is refused when the plays are read', () => {
    const root = copy();
    swap(join(dirOf(root), 'plays.yaml'), 'do: Call and ask how reports reach the client today', 'do: See fieldnote-reports.example/pricing.');
    expect(() => loadCustomer(root, 'fieldnote')).toThrow('play "play-hiring": the follow-up step for day 3 contains a link or an email address');
  });
  it('every follow-up step that ships is still accepted', () => {
    for (const id of listCustomers(REPO)) expect(loadCustomer(REPO, id).plays.length).toBeGreaterThan(0);
  });
});
