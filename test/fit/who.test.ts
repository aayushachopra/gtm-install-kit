// Who may be contacted, and how a domain is read. Each case here failed on a real install before it was fixed.
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HubSpotCrm } from '../../src/crm/hubspot.ts';
import type { SalesforceApi } from '../../src/crm/salesforce-api.ts';
import { SalesforceCrm } from '../../src/crm/salesforce.ts';
import type { Company, Contact } from '../../src/crm/types.ts';
import { runSignal } from '../../src/workflow/engine.ts';
import { runEvals } from '../../src/quality/evals.ts';
import { contactStop, onNeverContactList, optedOut, plan } from '../../src/fit/policy.ts';
import { pull } from '../../src/news/pull.ts';
import { cleanHost, HOST_WANTED, loadCustomer, parseSignal, RulesError, sampleSignals, watchList } from '../../src/fit/rules.ts';
import { copy, kitFor, REPO } from '../helpers.ts';

const MESSY = ['https://www.Example.com/', 'HTTP://EXAMPLE.COM', 'www.example.com', 'WWW.Example.COM', 'example.com/', 'example.com.', 'example.com:8080', 'https://www.example.com/about?x=1#team', '  example.com  ', 'https://user:secret@www.example.com:8443/a@b', 'sam@example.com', 'Sam.Ives@Example.com', 'mailto:sam@example.com', 'example.com?ref=news', 'example.com#top', '//example.com/', 'example.com/../..'];
const NOT_HOSTS = ['', '   ', 'example', 'not a domain', 'https://', 'www.', 'exa mple.com', 'example..com', '-example.com', 'example-.com', "example.com' OR Name LIKE '%", 'exam_ple.com', 'example.com:port', '.com', 'x'.repeat(201) + '.com', 42, null, undefined, ['example.com']];

describe('one way of reading a domain', () => {
  it.each(MESSY)('reads %j as example.com', (written) => { expect(cleanHost(written)).toBe('example.com'); });
  it.each(NOT_HOSTS)('does not read %j as a website name', (written) => { expect(cleanHost(written)).toBeNull(); });
  it('keeps a site under another as its own name, and only takes "www." off the front', () => {
    expect(cleanHost('https://Depot.Example.com/')).toBe('depot.example.com');
    expect(cleanHost('wwwexample.com')).toBe('wwwexample.com');
    expect(cleanHost('shop.www.example.com')).toBe('shop.www.example.com');
    expect(cleanHost('www.example')).toBe('www.example');
  });
  it('takes "www." off the front however many times it was written', () => {
    expect(cleanHost('www.www.x.example')).toBe('x.example');
    expect(cleanHost('https://WWW.www.WWW.x.example/about')).toBe('x.example');
    expect(cleanHost('www.www.example')).toBe('www.example');
  });
  it.each(['192.168.1.1', '1.2', 'http://10.0.0.7:8080/', 'example.123', 'x.example.4a'])('does not read %j, whose last part starts with a number, as a website name', (written) => {
    expect(cleanHost(written)).toBeNull();
    expect(() => parseSignal({ id: 's1', type: 'new_state', domain: written, detail: 'Opened an office', source: 'Press', seen_at: '2026-12-20T10:00:00.000Z' })).toThrow(HOST_WANTED);
  });
  it('still reads a name with numbers in it, as long as the last part starts with a letter', () => {
    expect(cleanHost('123.example')).toBe('123.example');
    expect(cleanHost('4you.x1.example')).toBe('4you.x1.example');
  });
});

/** The sample customers, with fieldnote's never-contact list rewritten. */
function withNeverContact(value: string) {
  const root = copy(); const file = join(root, 'customers/fieldnote/charter.yaml');
  const before = readFileSync(file, 'utf8'); const after = before.replace('value: [ bluestem.example ]', `value: ${value}`);
  expect(after).not.toBe(before);
  writeFileSync(file, after);
  return root;
}
const company = (domain: string, contacts: Contact[] = []): Company => ({ id: 'c1', name: 'Test Co', domain, doNotContact: false, facts: {}, notes: [], contacts });

describe('the never-contact list', () => {
  const INSTALL = '[ "https://www.gtm5-quarrybank.example/", "www.gtm5-larkmoor.example", "gtm5-tarnside.example/", "  HTTPS://WWW.Bluestem.Example/customers?x=1 ", "bluestem.example" ]';

  it('stores each entry as the bare website name when the charter is loaded', () => {
    const c = loadCustomer(withNeverContact(INSTALL), 'fieldnote');
    expect(c.limits.never_contact_domains).toEqual(['gtm5-quarrybank.example', 'gtm5-larkmoor.example', 'gtm5-tarnside.example', 'bluestem.example']);
    expect(c.limitRules.find((l) => l.limit === 'never_contact_domains')!.value).toEqual(c.limits.never_contact_domains);
  });

  it('stops the three current customers the messy install drafted to, and a depot of one of them', () => {
    const c = loadCustomer(withNeverContact(INSTALL), 'fieldnote');
    for (const domain of ['gtm5-quarrybank.example', 'gtm5-larkmoor.example', 'gtm5-tarnside.example', 'depot.gtm5-tarnside.example', 'a.b.gtm5-larkmoor.example']) {
      expect(contactStop(c, company(domain)), domain).toMatchObject({ result: 'blocked', code: 'DO_NOT_CONTACT', rule: 'never-contact' });
    }
    expect(contactStop(c, company('gtm5-wetherden.example'))).toBeNull();
  });

  it('stops a signal for a current customer when the entry was written as a web address', async () => {
    const root = withNeverContact('[ "https://WWW.Bluestem.example/" ]');
    const { kit, signal } = kitFor('fieldnote', root);
    expect(await runSignal(kit, signal('F06'))).toMatchObject({ ok: false, code: 'DO_NOT_CONTACT', rule: 'never-contact' });
  });

  it.each(['not a domain', 'bluestem', '', 'https://'])('refuses a charter whose entry %j is not a website name, and names the entry', (entry) => {
    const load = () => loadCustomer(withNeverContact(`[ cedarwater.example, ${JSON.stringify(entry)} ]`), 'fieldnote');
    expect(load).toThrow(RulesError);
    expect(load).toThrow(`the never-contact entry ${JSON.stringify(entry)} in "never-contact" is not a website name`);
    expect(load).toThrow(HOST_WANTED);
  });

  /** The never-contact rule with one bad entry, under the status given. */
  const withStatus = (status: string) => {
    const root = withNeverContact('[ cedarwater.example, "not a domain" ]'); const file = join(root, 'customers/fieldnote/charter.yaml');
    const before = readFileSync(file, 'utf8'); const after = before.replace(/^(.*id: never-contact,.*)status: confirmed/m, `$1status: ${status}`);
    expect(after).not.toBe(before);
    writeFileSync(file, after);
    return root;
  };
  it('refuses a bad entry in a rule that is still proposed, so it cannot be confirmed as written', () => {
    const load = () => loadCustomer(withStatus('proposed'), 'fieldnote');
    expect(load).toThrow(RulesError);
    expect(load).toThrow('the never-contact entry "not a domain" in "never-contact" is not a website name');
    expect(load).toThrow(HOST_WANTED);
  });
  it('loads a charter whose bad entry sits in a rejected rule, and that rule stops nobody', () => {
    const c = loadCustomer(withStatus('rejected'), 'fieldnote');
    expect(c.limitRules.some((l) => l.limit === 'never_contact_domains')).toBe(false);
    expect(c.limits.never_contact_domains).toEqual([]);
    expect(c.all.find((r) => r.rule.id === 'never-contact')!.rule).toMatchObject({ status: 'rejected', value: ['cedarwater.example', 'not a domain'] });
  });

  it('reads the company side the same way, however the CRM wrote it', () => {
    for (const held of ['https://WWW.Client.example/', 'client.example.', 'CLIENT.example:443', 'depot.client.example', 'https://www.Depot.Client.example/contact']) expect(onNeverContactList(['client.example'], held), held).toBe(true);
  });

  it('an entry stops what is under it and nothing beside or above it', () => {
    expect(onNeverContactList(['depot.client.example'], 'client.example')).toBe(false);
    expect(onNeverContactList(['depot.client.example'], 'yard.client.example')).toBe(false);
    expect(onNeverContactList(['client.example'], 'notclient.example')).toBe(false);
    expect(onNeverContactList(['client.example'], 'client.example.evil.example')).toBe(false);
    expect(onNeverContactList(['client.example'], 'example')).toBe(false);
    expect(onNeverContactList([], 'client.example')).toBe(false);
  });

  it('the three sample customers load with their lists as written', () => {
    const lists = Object.fromEntries(['fieldnote', 'larkspur', 'ridgeline'].map((id) => [id, loadCustomer(REPO, id).limits.never_contact_domains]));
    expect(lists).toEqual({ fieldnote: ['bluestem.example'], larkspur: ['brandtmachine.example'], ridgeline: ['piedmontpallet.example'] });
  });

  it('the shared test puts the account on a web address and on a site under the entry, and passes', async () => {
    const c = loadCustomer(REPO, 'fieldnote');
    const { shared } = await runEvals(c);
    const found = shared.find((r) => r.name === 'charter: bluestem.example is never contacted')!;
    expect(found).toMatchObject({ pass: true, got: 'DO_NOT_CONTACT by never-contact, as a web address and as a site under it' });
    for (const name of ['an address someone opted out with is not written to under another name', 'a person the CRM holds under one name is not greeted by surname']) expect(shared.find((r) => r.name === name), name).toMatchObject({ pass: true });
  });
});

/** The plan for a real sample account whose contacts are swapped for the ones given. */
async function withContacts(make: (title: string) => Contact[]) {
  const { kit, signal } = kitFor(); const c = kit.customer(); const found = (await kit.crm.findCompany('cedarwater.example'))!;
  const play = c.plays.find((p) => p.signal === signal('F01').type)!;
  found.contacts = make(play.audience[0]!);
  return { c, company: found, stop: plan(c, signal('F01'), found, kit.now()), titles: play.audience.join(', ') };
}
const LEAD = 'nobody who can be contacted holds one of these titles: ';
const NOBODY = 'The CRM has nobody with one of these titles and an email address';

describe('an opt-out belongs to the email address', () => {
  const sam = (title: string): Contact => ({ id: 'sam', name: 'Sam Ives', title, email: 'depot@x.example', doNotContact: true });
  const samuel = (title: string, email = 'depot@x.example'): Contact => ({ id: 'samuel', name: 'Samuel Ives', title, email, doNotContact: false });

  it('does not draft to a second record that shares an opted-out address', async () => {
    const r = await withContacts((t) => [sam('Receptionist'), samuel(t)]);
    expect(r.stop).toMatchObject({ result: 'skipped', code: 'NO_CONTACT', detail: `${LEAD}${r.titles}. 1 has opted out of email` });
  });
  it('compares addresses without their capitals and the spaces around them', async () => {
    const r = await withContacts((t) => [sam('Receptionist'), samuel(t, '  Depot@X.Example ')]);
    expect(r.stop).toMatchObject({ code: 'NO_CONTACT' });
  });
  it('counts one address once, however many records hold it', async () => {
    const r = await withContacts((t) => [sam(t), samuel(t)]);
    expect(r.stop).toMatchObject({ code: 'NO_CONTACT', detail: `${LEAD}${r.titles}. 1 has opted out of email` });
    const two = await withContacts((t) => [sam(t), samuel(t), { id: 'c', name: 'Cy Dee', title: t, email: 'cy@x.example', doNotContact: true }]);
    expect(two.stop).toMatchObject({ code: 'NO_CONTACT', detail: `${LEAD}${two.titles}. 2 have opted out of email` });
  });
  it.each(['depot@x.example.', 'mailto:depot@x.example', 'MAILTO:Depot@X.Example. ', 'depot@x.exa\u200Bmple', '\uFEFFdepot@x.example', ' mailto: depot@x.example'])('reads %j as the address that opted out', async (email) => {
    const r = await withContacts((t) => [sam('Receptionist'), samuel(t, email)]);
    expect(r.stop).toMatchObject({ code: 'NO_CONTACT', detail: `${LEAD}${r.titles}. 1 has opted out of email` });
    expect(optedOut(r.company, r.company.contacts[1]!)).toBe(true);
    expect(contactStop(r.c, r.company, r.company.contacts[1])).toMatchObject({ result: 'blocked', code: 'DO_NOT_CONTACT' });
  });
  it('reads the opted-out side the same way, and keeps a different address apart', () => {
    const out: Contact = { id: 'o', name: 'Sam Ives', title: 't', email: 'mailto:A@S.example.', doNotContact: true };
    const who = (email: string): Contact => ({ id: 'w', name: 'Samuel Ives', title: 't', email, doNotContact: false });
    expect(optedOut(company('s.example', [out, who('a@s.example')]), who('a@s.example'))).toBe(true);
    for (const other of ['b@s.example', 'a@s.example.org', 'mailto@s.example', 'amailto:a@s.example']) expect(optedOut(company('s.example', [out, who(other)]), who(other)), other).toBe(false);
  });
  it('still writes to someone at the same company with an address of their own', async () => {
    const r = await withContacts((t) => [sam(t), samuel(t), { id: 'other', name: 'Ola Reyes', title: t, email: 'ola@x.example', doNotContact: false }]);
    expect('contact' in r.stop && r.stop.contact.id).toBe('other');
  });
  it('refuses that person at approval too', async () => {
    const r = await withContacts((t) => [sam('Receptionist'), samuel(t)]);
    expect(optedOut(r.company, r.company.contacts[1]!)).toBe(true);
    expect(contactStop(r.c, r.company, r.company.contacts[1])).toMatchObject({ result: 'blocked', code: 'DO_NOT_CONTACT', detail: 'Samuel Ives has opted out' });
    expect(contactStop(r.c, { ...r.company, contacts: [samuel('x')] }, samuel('x'))).toBeNull();
  });
  it('does not treat two people with no address on file as one', () => {
    const a: Contact = { id: 'a', name: 'A B', title: 't', email: '', doNotContact: true }; const b: Contact = { id: 'b', name: 'C D', title: 't', email: ' ', doNotContact: false };
    expect(optedOut(company('x.example', [a, b]), b)).toBe(false);
  });
});

describe('a signal about a company', () => {
  const signal = (domain: unknown) => ({ id: 's1', type: 'new_state', domain, detail: 'Opened an office', source: 'Press', seen_at: '2026-12-20T10:00:00.000Z' });

  it.each(['WWW.GTM5-Tarnside.EXAMPLE', 'www.gtm5-tarnside.example', 'gtm5-tarnside.example.', 'https://www.gtm5-tarnside.example/about', 'gtm5-tarnside.example:8080', 'news@gtm5-tarnside.example'])('reads %j as the account the CRM holds', (domain) => {
    expect(parseSignal(signal(domain)).domain).toBe('gtm5-tarnside.example');
  });
  it.each(['tarnside', 'Tarnside Ltd', 'https://', ''])('refuses %j and says what is wanted', (domain) => {
    expect(() => parseSignal(signal(domain))).toThrow(RulesError);
    expect(() => parseSignal(signal(domain))).toThrow('Write the domain as the bare website name, like example.com: no https://, no www., no path.');
  });
  it('still refuses a domain that is not text, or far too long', () => {
    expect(() => parseSignal(signal(42))).toThrow(RulesError);
    expect(() => parseSignal(signal(`${'a'.repeat(250)}.example`))).toThrow(RulesError);
  });
  it('every sample signal and watch list still loads, and each domain is already in the clean form', () => {
    for (const id of ['fieldnote', 'larkspur', 'ridgeline']) {
      const c = loadCustomer(REPO, id);
      const signals = sampleSignals(c, new Date('2027-01-12T15:00:00Z'));
      expect(signals.length).toBeGreaterThan(5);
      for (const domain of [...signals.map((s) => s.domain), ...watchList(c)]) expect(cleanHost(domain)).toBe(domain);
    }
    expect(watchList(loadCustomer(REPO, 'fieldnote')).length).toBeGreaterThan(2);
  });
  it('reads the test company named in customer.yaml the same way, and refuses one that is not a website name', () => {
    const set = (value: string) => { const root = copy(); const file = join(root, 'customers/fieldnote/customer.yaml'); writeFileSync(file, readFileSync(file, 'utf8').replace('  adapter: local\n', `  adapter: local\n  verify_domain: "${value}"\n`)); return root; };
    expect(loadCustomer(set('https://WWW.CedarWater.example/'), 'fieldnote').config.crm.verify_domain).toBe('cedarwater.example');
    expect(() => loadCustomer(set('Cedar Water'), 'fieldnote')).toThrow(HOST_WANTED);
  });
  it('reads each line of watch.yaml the same way, and refuses one that is not a website name', () => {
    const set = (lines: string) => { const root = copy(); writeFileSync(join(root, 'customers/fieldnote/watch.yaml'), lines); return root; };
    expect(watchList(loadCustomer(set('- "https://WWW.Cedarwater.example/"\n- larkspurenv.example\n'), 'fieldnote'))).toEqual(['cedarwater.example', 'larkspurenv.example']);
    const bad = () => watchList(loadCustomer(set('- Cedar Water\n'), 'fieldnote'));
    expect(bad).toThrow(RulesError);
    expect(bad).toThrow(HOST_WANTED);
  });
  it.each([
    ['hubspot', '  adapter: hubspot\n  fields: { sector: industry }\n  do_not_contact_property: do_not_contact\n'],
    ['salesforce', '  adapter: salesforce\n  fields: { sector: Industry }\n  do_not_contact_field: Do_Not_Contact__c\n'],
  ])('reads the test company the same way when the CRM is %s', (_adapter, crm) => {
    const set = (value: string) => { const root = copy(); const file = join(root, 'customers/fieldnote/customer.yaml'); const before = readFileSync(file, 'utf8'); const after = before.replace('  adapter: local\n', `${crm}  verify_domain: "${value}"\n`); expect(after).not.toBe(before); writeFileSync(file, after); return root; };
    expect(loadCustomer(set('https://WWW.CedarWater.example/'), 'fieldnote').config.crm.verify_domain).toBe('cedarwater.example');
    const bad = () => loadCustomer(set('Cedar Water'), 'fieldnote');
    expect(bad).toThrow(RulesError);
    expect(bad).toThrow(HOST_WANTED);
  });
  it('finds a sample account whose domain samples/crm.json holds with "www." and capitals', async () => {
    const root = copy(); const file = join(root, 'customers/fieldnote/samples/crm.json');
    const before = readFileSync(file, 'utf8'); const after = before.replace('"domain": "cedarwater.example"', '"domain": "www.Cedarwater.example"');
    expect(after).not.toBe(before);
    writeFileSync(file, after);
    const { kit } = kitFor('fieldnote', root);
    expect(await kit.crm.findCompany('cedarwater.example')).toMatchObject({ id: '201', name: 'Cedar Water Services' });
    expect(await kit.crm.findCompany('water.example')).toBeNull();
    expect(await runSignal(kit, parseSignal({ ...signal('cedarwater.example'), type: 'hiring_inspectors', detail: 'Cedar Water Services is hiring 12 field inspectors', seen_at: kit.now().toISOString() }))).toMatchObject({ ok: true });
  });
  it('finds the job board mapped under "www." for a watched account written with "www.", and does not ask the paid data provider', async () => {
    const root = copy(); const dir = join(root, 'customers/fieldnote');
    const swap = (name: string, from: string, to: string) => { const file = join(dir, name); const before = readFileSync(file, 'utf8'); const after = before.replace(from, to); expect(after).not.toBe(before); writeFileSync(file, after); };
    swap('customer.yaml', '      larkspurenv.example: {', '      "www.Larkspurenv.example": {');
    swap('watch.yaml', '- larkspurenv.example', '- "https://www.larkspurenv.example/"');
    const { kit } = kitFor('fieldnote', root); const asked: string[] = [];
    expect(Object.keys(kit.customer().config.sources.job_boards!.boards)).toEqual(['larkspurenv.example', 'ironbridgetesting.example', 'rivertest.example']);
    kit.sources = { ...kit.sources!, data: { label: 'test data', live: false, enrich: async () => null, signals: async (d) => { asked.push(d); return []; }, usage: async () => null, diagnose: async () => [] } };
    const p = await pull(kit);
    expect(asked).toEqual(['deltaenv.example']);
    expect(p.ran.map((r) => r.signal.id)).toEqual(['jb-lark-1', 'jb-iron-1']);
  });
  it('refuses a job board mapped under something that is not a website name', () => {
    const root = copy(); const file = join(root, 'customers/fieldnote/customer.yaml');
    const before = readFileSync(file, 'utf8'); const after = before.replace('      larkspurenv.example: {', '      "Larkspur Environmental": {');
    expect(after).not.toBe(before);
    writeFileSync(file, after);
    expect(() => loadCustomer(root, 'fieldnote')).toThrow(RulesError);
    expect(() => loadCustomer(root, 'fieldnote')).toThrow(`"Larkspur Environmental" is not a website name. ${HOST_WANTED}`);
  });
  it('refuses two job boards mapped under one domain written two ways', () => {
    const root = copy(); const file = join(root, 'customers/fieldnote/customer.yaml');
    const before = readFileSync(file, 'utf8'); const after = before.replace('      ironbridgetesting.example: {', '      www.larkspurenv.example: {');
    expect(after).not.toBe(before);
    writeFileSync(file, after);
    expect(() => loadCustomer(root, 'fieldnote')).toThrow('"www.larkspurenv.example" is listed twice: it reads as larkspurenv.example, which is already here');
  });
  it('finds the sample account when the page is given a web address', async () => {
    const { kit } = kitFor();
    const s = parseSignal({ ...signal('https://WWW.CedarWater.example/careers'), type: 'hiring_inspectors', detail: 'Cedar Water Services is hiring 12 field inspectors', seen_at: kit.now().toISOString() });
    expect(await runSignal(kit, s)).toMatchObject({ ok: true });
  });
});

const ACCOUNT = '001000000000001AAA';
/** Salesforce as its REST API answers, with one account and the contacts given. */
function salesforce(website: string, people: Record<string, unknown>[] = []) {
  const asked: string[] = [];
  const api = {
    query: async (soql: string) => { asked.push(soql); return soql.includes('FROM Account') ? { records: [{ Id: ACCOUNT, Name: 'Tarnside', Website: website, Do_Not_Contact__c: false }] } : { records: people }; },
    create: async () => 'x', get: async () => ({}),
  } as unknown as SalesforceApi;
  return { crm: new SalesforceCrm({ fields: {}, doNotContactField: 'Do_Not_Contact__c', markerField: 'Gtm_Marker__c', api }), asked };
}

describe('Salesforce', () => {
  it.each(['WWW.GTM5-Tarnside.EXAMPLE', 'gtm5-tarnside.example.', 'https://gtm5-tarnside.example:8443/home', 'https://login:pw@www.gtm5-tarnside.example/'])('matches an account whose website is written %j', async (website) => {
    expect(await salesforce(website).crm.findCompany('gtm5-tarnside.example')).toMatchObject({ id: ACCOUNT, domain: 'gtm5-tarnside.example' });
  });
  it.each(['WWW.GTM5-Tarnside.EXAMPLE', 'www.gtm5-tarnside.example', 'gtm5-tarnside.example.', 'https://www.gtm5-tarnside.example/about', 'gtm5-tarnside.example:8080'])('a signal written %j finds the account, and Salesforce is asked with the clean form', async (written) => {
    const s = salesforce('WWW.GTM5-Tarnside.EXAMPLE');
    const signal = parseSignal({ id: 's1', type: 'new_state', domain: written, detail: 'Opened an office', source: 'Press', seen_at: '2026-12-20T10:00:00.000Z' });
    expect(await s.crm.findCompany(signal.domain)).toMatchObject({ id: ACCOUNT, domain: 'gtm5-tarnside.example' });
    expect(s.asked[0]).toContain("LIKE '%gtm5-tarnside.example%'");
  });
  it('still does not match a look-alike or a site under the one asked about', async () => {
    for (const website of ['notgtm5-tarnside.example', 'gtm5-tarnside.example.evil.example', 'depot.gtm5-tarnside.example', 'https://evil.example/gtm5-tarnside.example']) expect(await salesforce(website).crm.findCompany('gtm5-tarnside.example'), website).toBeNull();
  });
  it('a contact with no first name arrives under one name: the surname, or the email address', async () => {
    const person = (id: string, more: Record<string, unknown>) => ({ Id: id, Title: 'COO', Email: `${id}@x.example`, HasOptedOutOfEmail: false, ...more });
    const found = await salesforce('x.example', [person('a', { FirstName: 'Ada', LastName: 'Okafor' }), person('b', { FirstName: null, LastName: 'Okafor' }), person('c', { FirstName: '  ', LastName: null })]).crm.findCompany('x.example');
    expect(found!.contacts.map((c) => c.name)).toEqual(['Ada Okafor', 'Okafor', 'c@x.example']);
    const c = loadCustomer(REPO, 'fieldnote');
    const title = c.plays[0]!.audience[0]!; const signal = sampleSignals(c, new Date()).find((x) => x.type === c.plays[0]!.signal)!;
    const facts = (await kitFor().kit.crm.findCompany('cedarwater.example'))!.facts;
    const chosen = (contacts: Contact[]) => { const p = plan(c, signal, { ...found!, facts, contacts: contacts.map((x) => ({ ...x, title })) }, new Date()); return 'contact' in p ? p.contact.name : p.code; };
    expect(chosen(found!.contacts.slice(1))).toBe('NO_CONTACT');
    expect(chosen([...found!.contacts].reverse())).toBe('Ada Okafor');
  });
});

describe('a contact the CRM holds under one name', () => {
  const okafor = (title: string, more: Partial<Contact> = {}): Contact => ({ id: 'okafor', name: 'Okafor', title, email: 'okafor@x.example', doNotContact: false, ...more });

  it('is not written to, and the reason says so', async () => {
    const r = await withContacts((t) => [okafor(t)]);
    expect(r.stop).toMatchObject({ result: 'skipped', code: 'NO_CONTACT', detail: `${LEAD}${r.titles}. 1 has only one name in the CRM, so a draft could not greet them by first name` });
    const two = await withContacts((t) => [okafor(t), okafor(t, { id: 'b', name: ' b@x.example ', email: 'b@x.example' })]);
    expect(two.stop).toMatchObject({ code: 'NO_CONTACT', detail: `${LEAD}${two.titles}. 2 have only one name in the CRM, so a draft could not greet them by first name` });
  });
  it.each(['- Okafor', 'Okafor .', ' . Okafor - ', 'Okafor 3', '\u2014 b@x.example'])('counts %j as one name, because a piece with no letter is not a name', async (name) => {
    const r = await withContacts((t) => [okafor(t, { name })]);
    expect(r.stop).toMatchObject({ result: 'skipped', code: 'NO_CONTACT', detail: `${LEAD}${r.titles}. 1 has only one name in the CRM, so a draft could not greet them by first name` });
  });
  it('still writes to someone with two names, whatever alphabet they are in', async () => {
    for (const name of ['Ada Okafor', 'Zo\u00EB Okafor', '\u0410\u0434\u0430 \u041E\u043A\u0430\u0444\u043E\u0440']) { const r = await withContacts((t) => [okafor(t, { name })]); expect('contact' in r.stop && r.stop.contact.id, name).toBe('okafor'); }
  });
  it('gives both reasons when one person opted out and another is held under one name', async () => {
    const r = await withContacts((t) => [okafor(t), { id: 'out', name: 'Ola Reyes', title: t, email: 'ola@x.example', doNotContact: true }, okafor(t, { id: 'both', email: 'both@x.example', doNotContact: true })]);
    expect(r.stop).toMatchObject({ code: 'NO_CONTACT', detail: `${LEAD}${r.titles}. 2 have opted out of email. 1 has only one name in the CRM, so a draft could not greet them by first name` });
  });
  it('is passed over for the next person with the title who has one', async () => {
    const r = await withContacts((t) => [okafor(t), { id: 'ada', name: 'Ada Okafor', title: t, email: 'ada@x.example', doNotContact: false }]);
    expect('contact' in r.stop && r.stop.contact.id).toBe('ada');
  });
  it('does not count someone whose title is not on the list', async () => {
    const r = await withContacts(() => [okafor('Receptionist')]);
    expect(r.stop).toMatchObject({ code: 'NO_CONTACT', detail: `${LEAD}${r.titles}. ${NOBODY}` });
  });
});

describe('HubSpot', () => {
  let searched: unknown[] = [];
  const server = createServer(async (req, res) => {
    let text = ''; for await (const c of req) text += c;
    const body = text ? JSON.parse(text) : null; const p = req.url!;
    const answer = (): unknown => {
      if (p.endsWith('/companies/search')) { searched.push(body.filterGroups[0].filters[0].value); return { results: [{ id: '9', properties: { name: 'Tarnside', domain: 'gtm5-tarnside.example', do_not_contact: null } }] }; }
      if (p.includes('/associations/contacts')) return { results: [{ toObjectId: 11 }, { toObjectId: 12 }, { toObjectId: 13 }] };
      if (p.endsWith('/contacts/batch/read')) return { results: [
        { id: '11', properties: { firstname: 'Ada', lastname: 'Okafor', jobtitle: 'COO', email: 'ada@x.example', hs_email_optout: null } },
        { id: '12', properties: { firstname: null, lastname: 'Okafor', jobtitle: 'COO', email: 'okafor@x.example', hs_email_optout: null } },
        { id: '13', properties: { firstname: ' ', lastname: null, jobtitle: 'COO', email: 'c@x.example', hs_email_optout: null } },
      ] };
      return { results: [] };
    };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer()));
  });
  let crm: HubSpotCrm;
  beforeAll(async () => { await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); crm = new HubSpotCrm({ fields: {}, doNotContactProperty: 'do_not_contact', markerProperty: 'gtm_marker', key: 'k', base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, retryMs: 1 }); });
  afterAll(() => { server.close(); server.closeAllConnections(); });

  it('takes the clean form a signal carries, as Salesforce does', async () => {
    searched = [];
    const signal = parseSignal({ id: 's1', type: 'new_state', domain: 'https://WWW.GTM5-Tarnside.example/about', detail: 'Opened an office', source: 'Press', seen_at: '2026-12-20T10:00:00.000Z' });
    expect(await crm.findCompany(signal.domain)).toMatchObject({ id: '9', domain: 'gtm5-tarnside.example' });
    expect(searched).toEqual(['gtm5-tarnside.example']);
  });
  it('a contact with no first name arrives under one name, as from Salesforce', async () => {
    const found = await crm.findCompany('gtm5-tarnside.example');
    expect(found!.contacts.map((c) => [c.id, c.name]).sort()).toEqual([['11', 'Ada Okafor'], ['12', 'Okafor'], ['13', ' ']]);
  });
});
