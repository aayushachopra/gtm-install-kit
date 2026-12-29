import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '../../src/setup/compile.ts';
import { loadCriteria, signCriteria } from '../../src/setup/criteria.ts';
import { coverage, runEvals } from '../../src/quality/evals.ts';
import { accept } from '../../src/setup/handoff.ts';
import { loadCustomer } from '../../src/fit/rules.ts';
import { copy, kitFor } from '../helpers.ts';

const swap = (path: string, from: string | RegExp, to: string) => { const s = readFileSync(path, 'utf8'); expect(s).toMatch(from); writeFileSync(path, s.replace(from, to)); };
const dirOf = (root: string) => join(root, 'customers/fieldnote');

describe('acceptance criteria', () => {
  it('a real customer cannot be compiled until they are signed', async () => {
    const root = copy(); const dir = dirOf(root);
    swap(join(dir, 'customer.yaml'), 'sample: true', 'sample: false');
    await expect(compile(root, 'fieldnote', null)).resolves.toBeTruthy();
    swap(join(dir, 'acceptance-criteria.yaml'), /status: confirmed[\s\S]*$/, 'status: proposed\n');
    await expect(compile(root, 'fieldnote', null)).rejects.toThrow('nobody has signed');
  });
  it('only an approver can sign, and the charter is copied in as it stands', () => {
    const root = copy();
    expect(() => signCriteria(root, 'fieldnote', 'Someone Else', new Date())).toThrow('not an approver');
    expect(signCriteria(root, 'fieldnote', 'Eli Brandt', new Date()).entitlements).toEqual({ reads: ['companies', 'contacts', 'notes', 'email opt-out status'], writes_with_approval: ['create a task'], never: ['add a note', 'send email', 'update a record', 'delete a record'] });
  });
  it('acceptance fails when the charter changes after signing', async () => {
    const root = copy(); swap(join(dirOf(root), 'charter.yaml'), 'action: log_note, allow: never', 'action: log_note, allow: with_approval');
    const { kit } = kitFor('fieldnote', root);
    const checks = await accept(kit.customer(), kit.crm, kit.store, new Date());
    expect(checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['Charter matches what was signed']);
  });
  it('acceptance fails when a critical error has no test', async () => {
    const root = copy(); const dir = dirOf(root);
    swap(join(dir, 'acceptance-criteria.yaml'), '# Written from', '  - { id: ce-new-worry, plain: A competitor is emailed }\n# Written from');
    const { kit } = kitFor('fieldnote', root);
    expect((await accept(kit.customer(), kit.crm, kit.store, new Date())).filter((c) => !c.ok).map((c) => c.detail)).toEqual(['No passing test for: ce-new-worry']);
    expect(loadCriteria(dir)!.critical_errors).toHaveLength(5);
  });
});

describe('coverage', () => {
  it('a rule whose only test fails is a gap', async () => {
    const c = loadCustomer(copy(), 'fieldnote');
    const { shared, own } = await runEvals(c);
    const broken = [...shared, ...own].map((r) => r.covers.includes('max-words') ? { ...r, pass: false } : r);
    expect(coverage(c, broken).filter((r) => !r.cases.length).map((r) => r.id)).toEqual(['max-words']);
  });
});
