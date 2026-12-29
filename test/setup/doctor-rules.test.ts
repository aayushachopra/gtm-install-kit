// A confirmed rule that reads a fact nothing supplies can never fire. "gtm doctor" must say so, one line for each rule.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { entitlementsMatch, entitlementsOf, loadCriteria, signCriteria } from '../../src/setup/criteria.ts';
import { connectCrm } from '../../src/crm/index.ts';
import { charterCheck, doctor, onlyNotesDiffer, unreadRuleParts, unreadRules } from '../../src/setup/handoff.ts';
import { status } from '../../src/setup/status.ts';
import { listCustomers, loadCustomer, type Customer } from '../../src/fit/rules.ts';
import { copy, kitFor, REPO, temp } from '../helpers.ts';

const NAME = 'Rule with no field';
const fieldnote = loadCustomer(REPO, 'fieldnote');
type Config = Customer['config'];
const salesforce = (fields: Record<string, string>): Config['crm'] => ({ adapter: 'salesforce', do_not_contact_field: 'Do_Not_Contact__c', marker_field: 'Gtm_Marker__c', fields });
const hubspot = (fields: Record<string, string>): Config['crm'] => ({ adapter: 'hubspot', do_not_contact_property: 'do_not_contact', marker_property: 'gtm_marker', fields });
const on = (crm: Config['crm'], sources: Config['sources'] = { marketing: 'none' }): Customer => ({ ...fieldnote, config: { ...fieldnote.config, crm, sources } });
const line = (plain: string, field: string) => `The rule "${plain}" reads "${field}", and no CRM field is matched to it, so it can never be checked. Fix: add it to crm.fields in customer.yaml, or reject the rule.`;
const EVERY = { sector: 'Industry', inspectors: 'Inspectors__c', current_tool: 'Current_Tool__c', has_field_ops_lead: 'Field_Ops_Lead__c', states: 'States__c', on_premise_required: 'On_Premise__c' };
const without = (field: keyof typeof EVERY) => Object.fromEntries(Object.entries(EVERY).filter(([f]) => f !== field));

describe('a confirmed rule whose fact no connection supplies', () => {
  it('a disqualifier with no matched Salesforce field is one problem line with a fix', () => {
    expect(unreadRules(on(salesforce(without('on_premise_required'))))).toEqual([line('Requires software on their own servers', 'on_premise_required')]);
  });
  it('a criterion with no matched field is named the same way, on HubSpot too', () => {
    expect(unreadRules(on(hubspot(without('inspectors'))))).toEqual([line('40 to 500 inspectors', 'inspectors')]);
  });
  it('every unmatched rule gets its own line, criteria first, and a proposed rule is left out', () => {
    const all = unreadRules(on(salesforce({ sector: 'Industry' })));
    expect(all).toEqual([line('40 to 500 inspectors', 'inspectors'), line('Still on paper or spreadsheets', 'current_tool'), line("Someone's job is field operations", 'has_field_ops_lead'), line('Crews in two or more states', 'states'), line('Requires software on their own servers', 'on_premise_required')]);
    expect(all.join()).not.toContain('uses_scheduling_app');
    expect(all.every((p) => p.includes(' Fix: ') && !p.includes('\u2014'))).toBe(true);
  });
  it('says nothing when every rule has a field', () => expect(unreadRules(on(salesforce(EVERY)))).toEqual([]));
  it('a fact the data provider is mapped to supply counts as matched', () => {
    const apollo = { adapter: 'sample' as const, daily_credit_cap: 25, fields: { on_premise_required: 'on_premise' } };
    expect(unreadRules(on(salesforce(without('on_premise_required')), { marketing: 'none', apollo }))).toEqual([]);
  });
  it('job boards can fill a criterion that is not a yes or no, and never a disqualifier', () => {
    const job_boards = fieldnote.config.sources.job_boards!;
    const lines = unreadRules(on(salesforce({ sector: 'Industry' }), { marketing: 'none', job_boards }));
    expect(lines).toContain(line("Someone's job is field operations", 'has_field_ops_lead'));
    expect(lines).toContain(line('Requires software on their own servers', 'on_premise_required'));
    expect(lines).not.toContain(line('40 to 500 inspectors', 'inspectors'));
  });
  it('job boards do not fill a disqualifier even when it reads a text or a number', () => {
    const job_boards = fieldnote.config.sources.job_boards!;
    const formly = { ...fieldnote.disqualifiers[0]!, id: 'dq-formly', plain: 'Already on Formly', when: { field: 'rival_tool', op: 'is' as const, value: 'Formly' } };
    const seats = { ...fieldnote.disqualifiers[0]!, id: 'dq-seats', plain: 'More than 5000 seats', when: { field: 'seats', op: 'at_least' as const, value: 5000 } };
    const c = { ...on(salesforce(EVERY), { marketing: 'none', job_boards }), disqualifiers: [...fieldnote.disqualifiers, formly, seats] };
    expect(unreadRules(c)).toEqual([line('Already on Formly', 'rival_tool'), line('More than 5000 seats', 'seats')]);
  });
  it('job boards with no account mapped to a board fill nothing, so every rule is named', () => {
    const job_boards = { ...fieldnote.config.sources.job_boards!, boards: {} };
    expect(unreadRules(on(salesforce({ sector: 'Industry' }), { marketing: 'none', job_boards }))).toEqual([line('40 to 500 inspectors', 'inspectors'), line('Still on paper or spreadsheets', 'current_tool'), line("Someone's job is field operations", 'has_field_ops_lead'), line('Crews in two or more states', 'states'), line('Requires software on their own servers', 'on_premise_required')]);
  });
  it('gives the problem and the fix as two parts, and the line doctor prints joins them', () => {
    const c = on(salesforce(without('on_premise_required')));
    expect(unreadRuleParts(c)).toEqual([{ problem: 'The rule "Requires software on their own servers" reads "on_premise_required", and no CRM field is matched to it, so it can never be checked.', fix: 'add it to crm.fields in customer.yaml, or reject the rule.' }]);
    expect(unreadRules(c)).toEqual(unreadRuleParts(c).map((u) => `${u.problem} Fix: ${u.fix}`));
  });
  it('doctor shows each one as a problem of its own', async () => {
    const checks = await doctor(on(salesforce(without('on_premise_required'))), connectCrm(fieldnote));
    expect(checks.filter((c) => c.name === NAME)).toEqual([{ name: NAME, ok: false, detail: line('Requires software on their own servers', 'on_premise_required') }]);
  });
  it('doctor adds nothing when the fields are all matched', async () => {
    expect((await doctor(on(salesforce(EVERY)), connectCrm(fieldnote))).filter((c) => c.name === NAME)).toEqual([]);
  });
});

describe('the sample CRM is never warned about', () => {
  it.each(listCustomers(REPO))('%s has no such problem', async (id) => {
    const c = loadCustomer(REPO, id);
    expect(c.config.crm.adapter).toBe('local');
    expect(unreadRules(c)).toEqual([]);
    expect((await doctor(c, connectCrm(c))).filter((x) => x.name === NAME || !x.ok)).toEqual([]);
  });
  it('nor is the template', async () => {
    const root = temp('gtm-template-');
    cpSync(join(REPO, 'template'), join(root, 'customers/template'), { recursive: true });
    const c = loadCustomer(root, 'template');
    expect(unreadRules(c)).toEqual([]);
    expect((await doctor(c, connectCrm(c))).filter((x) => x.name === NAME)).toEqual([]);
  });
});

describe('what the signed criteria say the agent reads', () => {
  it('leaves out notes on Salesforce, where none are read', () => {
    expect(entitlementsOf(on(salesforce(EVERY))).reads).toEqual(['companies', 'contacts', 'email opt-out status']);
  });
  it('keeps notes on HubSpot and on the sample CRM', () => {
    expect(entitlementsOf(on(hubspot(EVERY))).reads).toEqual(['companies', 'contacts', 'notes', 'email opt-out status']);
    expect(entitlementsOf(fieldnote).reads).toEqual(['companies', 'contacts', 'notes', 'email opt-out status']);
  });
  it('every signed sample file still matches its charter', () => {
    for (const id of listCustomers(REPO)) { const c = loadCustomer(REPO, id); expect(entitlementsMatch(c, loadCriteria(c.dir)!)).toBe(true); }
  });
  it('signing writes the same wording as before for the sample CRM', () => {
    expect(signCriteria(copy(), 'fieldnote', 'Eli Brandt', new Date()).entitlements.reads).toEqual(['companies', 'contacts', 'notes', 'email opt-out status']);
  });
});

describe('criteria signed on Salesforce before notes were dropped from the wording', () => {
  const sf = on(salesforce(EVERY));
  const old = { ...loadCriteria(fieldnote.dir)!, entitlements: entitlementsOf(fieldnote) };
  const NOTES = 'The signed criteria say the agent reads notes. On Salesforce it reads no notes, so the charter no longer lists them. Nothing else changed. Fix: sign the criteria again with gtm confirm fieldnote --criteria --by NAME';
  const CHANGED = 'The charter changed since the criteria were signed. Fix: read it again with the customer and sign again';
  it('says notes are the only difference, and how to sign again', () => {
    expect(old.entitlements.reads).toContain('notes');
    expect(onlyNotesDiffer(sf, old)).toBe(true);
    expect(charterCheck(sf, old)).toEqual({ name: 'Charter matches what was signed', ok: false, detail: NOTES });
  });
  it('keeps the usual message when something else changed too', () => {
    const more = { ...old, entitlements: { ...old.entitlements, never: old.entitlements.never.slice(1) } };
    expect(onlyNotesDiffer(sf, more)).toBe(false);
    expect(charterCheck(sf, more).detail).toBe(CHANGED);
  });
  it('keeps the usual message on HubSpot, where notes are still read', () => {
    const fewer = { ...old, entitlements: { ...old.entitlements, reads: old.entitlements.reads.filter((r) => r !== 'notes') } };
    expect(onlyNotesDiffer(on(hubspot(EVERY)), fewer)).toBe(false);
    expect(charterCheck(on(hubspot(EVERY)), fewer)).toEqual({ name: 'Charter matches what was signed', ok: false, detail: CHANGED });
  });
  it('passes once signed again, and fails when nothing is signed', () => {
    expect(charterCheck(sf, { ...old, entitlements: entitlementsOf(sf) })).toEqual({ name: 'Charter matches what was signed', ok: true, detail: 'The agent can do what was agreed, and nothing more' });
    expect(charterCheck(sf, null)).toEqual({ name: 'Charter matches what was signed', ok: false, detail: CHANGED });
  });
  it('is not true when the signed page already leaves notes out', () => {
    expect(onlyNotesDiffer(sf, { ...old, entitlements: entitlementsOf(sf) })).toBe(false);
  });
  it('a file that was never signed gets the usual message, not the notes one', () => {
    const { confirmed_by: _by, confirmed_at: _at, ...unsigned } = old;
    expect(onlyNotesDiffer(sf, { ...unsigned, status: 'proposed' })).toBe(true);
    expect(charterCheck(sf, { ...unsigned, status: 'proposed' })).toEqual({ name: 'Charter matches what was signed', ok: false, detail: CHANGED });
  });
});

describe('the install stages show a rule with no field', () => {
  const { kit, root } = kitFor();
  const stage1 = (c: Customer) => status({ ...kit, customer: () => c }, { doctor: [], evals: [], rulesHash: c.rulesHash }, root).stages[0]!;
  it('stage 1 is not done while a confirmed rule has no CRM field', () => {
    const s = stage1(on(salesforce(without('on_premise_required'))));
    expect(s.checks.find((x) => x.id === 'fields')).toEqual({ id: 'fields', plain: 'Every confirmed rule has a CRM field to read', state: 'fail', detail: 'The rule "Requires software on their own servers" reads "on_premise_required", and no CRM field is matched to it, so it can never be checked.', fix: 'Add each one to crm.fields in customer.yaml, or reject the rule.', required: true });
    expect(s.state).toBe('in_progress');
  });
  it('keeps the whole rule when its plain text holds " Fix: "', () => {
    const odd = { ...fieldnote.disqualifiers[0]!, plain: 'Asked for a quick Fix: on-premise install' };
    const c = { ...on(salesforce(without('on_premise_required'))), disqualifiers: [odd] };
    expect(stage1(c).checks.find((x) => x.id === 'fields')!.detail).toBe('The rule "Asked for a quick Fix: on-premise install" reads "on_premise_required", and no CRM field is matched to it, so it can never be checked.');
    expect(unreadRules(c)).toEqual([line('Asked for a quick Fix: on-premise install', 'on_premise_required')]);
  });
  it('passes when every rule is matched', () => {
    expect(stage1(on(salesforce(EVERY))).checks.find((x) => x.id === 'fields')).toEqual({ id: 'fields', plain: 'Every confirmed rule has a CRM field to read', state: 'pass', detail: 'Each one is matched', required: true });
  });
  it('adds no line for the sample CRM, so the sample stages read as before', () => {
    expect(stage1(fieldnote).checks.map((x) => x.id)).toEqual(['deals', 'connections', 'verified', 'second-approver']);
    expect(stage1(fieldnote).state).toBe('done');
  });
});

describe('the install stages say why signed criteria no longer count', () => {
  const { kit, root } = kitFor();
  const criteria = (c: Customer) => status({ ...kit, customer: () => c }, { doctor: [], evals: [], rulesHash: c.rulesHash }, root).stages.flatMap((s) => s.checks).find((x) => x.id === 'criteria')!;
  const NOTES = 'They say the agent reads notes, and on Salesforce it reads none. Nothing else changed. Sign them again';
  const CHANGED = 'The charter changed after they were signed';
  // One permission fewer than was signed: the charter itself changed.
  const dropped = (c: Customer): Customer => { const gone = c.all.find((a) => a.kind === 'permissions' && (a.rule as unknown as { allow: string }).allow === 'with_approval')!; return { ...c, all: c.all.filter((a) => a !== gone) }; };
  it('the signed sample file passes on the sample CRM', () => {
    expect(loadCriteria(fieldnote.dir)!.status).toBe('confirmed');
    expect(criteria(fieldnote).state).toBe('pass');
  });
  it('on Salesforce, a file signed with notes says notes are the only difference', () => {
    expect(criteria(on(salesforce(EVERY)))).toEqual({ id: 'criteria', plain: 'The acceptance criteria are signed', state: 'fail', detail: NOTES, fix: 'gtm confirm fieldnote --criteria --by NAME', required: true });
  });
  it('on Salesforce, a charter that really changed gets the usual message', () => {
    expect(entitlementsOf(dropped(fieldnote))).not.toEqual(entitlementsOf(fieldnote));
    expect(criteria(dropped(on(salesforce(EVERY)))).detail).toBe(CHANGED);
  });
  it('on Salesforce, a file that was never signed just says so', () => {
    const own = kitFor(); const file = join(own.root, 'customers', 'fieldnote', 'acceptance-criteria.yaml');
    writeFileSync(file, readFileSync(file, 'utf8').replace('status: confirmed', 'status: proposed').replace(/^confirmed_(by|at):.*\n/gm, ''));
    const c = { ...on(salesforce(EVERY)), dir: join(own.root, 'customers', 'fieldnote') };
    expect(loadCriteria(c.dir)!.status).toBe('proposed');
    expect(status({ ...own.kit, customer: () => c }, { doctor: [], evals: [], rulesHash: c.rulesHash }, own.root).stages.flatMap((s) => s.checks).find((x) => x.id === 'criteria')!.detail).toBe('Not signed');
  });
  it('on HubSpot, a charter that really changed gets the usual message', () => {
    expect(criteria(dropped(on(hubspot(EVERY))))).toEqual({ id: 'criteria', plain: 'The acceptance criteria are signed', state: 'fail', detail: CHANGED, fix: 'gtm confirm fieldnote --criteria --by NAME', required: true });
  });
});
