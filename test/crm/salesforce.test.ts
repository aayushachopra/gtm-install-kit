// A local stand-in that follows Salesforce's documented REST API answers. This is not proof that the live API behaves the same.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connections, readVerified } from '../../src/setup/connections.ts';
import { connectCrm } from '../../src/crm/index.ts';
import { SALESFORCE_VERSION, SalesforceApi } from '../../src/crm/salesforce-api.ts';
import { SalesforceCrm } from '../../src/crm/salesforce.ts';
import { CrmError } from '../../src/crm/types.ts';
import { loadCustomer } from '../../src/fit/rules.ts';
import { verifySalesforce } from '../../src/setup/verify.ts';
import { REPO, temp } from '../helpers.ts';

type Call = { method: string; path: string; soql: string; body: any; auth?: string; type?: string };
type Field = { name: string; type: string; filterable?: boolean; createable?: boolean; picklistValues?: { value: string; active: boolean }[] };
const ACCOUNT = '001000000000001AAA'; const TASK = '00T000000000009AAA'; const ORG = '00D000000000042AAA';
const MARKER = '[gtm-kit 0123456789abcdef0123]';

let calls: Call[] = [];
let special: ((c: Call) => [number, unknown] | 'hang up' | null) | null = null;
let instance = 'https://your-org-dev-ed.my.salesforce.com';
let stale = new Set<string>();
let tokens = 0;
let accounts: Record<string, unknown>[] = [];
let contacts: Record<string, unknown>[] = [];
let tasks: Record<string, unknown>[] = [];
let org = { Id: ORG, IsSandbox: false, OrganizationType: 'Developer Edition' };
let describe_: Record<string, Field[]> = {};
const good = (): Record<string, Field[]> => ({
  Account: [{ name: 'Id', type: 'id' }, { name: 'Name', type: 'string' }, { name: 'Website', type: 'url' }, { name: 'Industry', type: 'picklist' }, { name: 'NumberOfEmployees', type: 'int' }, { name: 'Do_Not_Contact__c', type: 'boolean' }],
  Contact: [{ name: 'Email', type: 'email' }, { name: 'HasOptedOutOfEmail', type: 'boolean' }],
  Task: [{ name: 'Gtm_Marker__c', type: 'string', filterable: true, createable: true }, { name: 'Status', type: 'picklist', picklistValues: [{ value: 'Not Started', active: true }, { value: 'Completed', active: true }] }],
});
const cedar = (more: Record<string, unknown> = {}) => ({ Id: ACCOUNT, Name: 'Cedar Water', Website: 'https://www.Cedar.example/about', Industry: 'Utilities', NumberOfEmployees: 120, Do_Not_Contact__c: false, ...more });

const server = createServer(async (req, res) => {
  let text = ''; for await (const c of req) text += c;
  const url = new URL(req.url!, 'http://x');
  const type = req.headers['content-type'];
  const call: Call = { method: req.method!, path: url.pathname, soql: url.searchParams.get('q') ?? '', body: type === 'application/json' && text ? JSON.parse(text) : text, auth: req.headers.authorization, type };
  calls.push(call);
  const answer = (): [number, unknown] | 'hang up' => {
    const forced = special?.(call); if (forced) return forced;
    if (call.path === '/services/oauth2/token') return [200, { access_token: `token-${++tokens}`, instance_url: instance, token_type: 'Bearer' }];
    if (!call.auth || stale.has(call.auth.replace('Bearer ', ''))) return [401, [{ errorCode: 'INVALID_SESSION_ID', message: 'Session expired for secret-client-id' }]];
    const data = `/services/data/${SALESFORCE_VERSION}`;
    if (call.path === `${data}/query`) {
      if (call.soql.includes('FROM Organization')) return [200, { records: [org] }];
      if (call.soql.includes('FROM Account')) return [200, { records: accounts }];
      if (call.soql.includes('FROM Contact')) return [200, { records: contacts }];
      if (call.soql.includes('FROM Task')) return [200, { records: tasks.filter((t) => call.soql.includes(`'${t['Gtm_Marker__c']}'`)).map((t) => ({ Id: t['Id'] })) }];
    }
    const described = call.path.match(/\/sobjects\/(\w+)\/describe$/);
    if (described) return [200, { name: described[1], fields: describe_[described[1]!] ?? [] }];
    if (call.method === 'POST' && call.path === `${data}/sobjects/Task`) { tasks.push({ Id: TASK, ...call.body }); return [201, { id: TASK, success: true, errors: [] }]; }
    return [404, [{ errorCode: 'NOT_FOUND', message: 'nothing here' }]];
  };
  const a = answer();
  if (a === 'hang up') return void req.socket.destroy();
  res.writeHead(a[0], { 'content-type': 'application/json' }).end(JSON.stringify(a[1]));
});
beforeAll(() => new Promise<void>((r) => server.listen(0, '127.0.0.1', r)));
afterAll(() => { server.close(); server.closeAllConnections(); });
beforeEach(() => { calls = []; special = null; instance = 'https://your-org-dev-ed.my.salesforce.com'; stale = new Set(); tokens = 0; accounts = [cedar()]; contacts = []; tasks = []; org = { Id: ORG, IsSandbox: false, OrganizationType: 'Developer Edition' }; describe_ = good(); });

const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const api = () => new SalesforceApi({ domain: 'your-org-dev-ed.my.salesforce.com', clientId: 'secret-client-id', clientSecret: 'secret-client-secret', base: base(), retryMs: 1 });
const crmWith = (fields: Record<string, string> = { sector: 'Industry', employees: 'NumberOfEmployees' }) => new SalesforceCrm({ fields, doNotContactField: 'Do_Not_Contact__c', markerField: 'Gtm_Marker__c', api: api() });
const crm = () => crmWith();
const signIns = () => calls.filter((c) => c.path === '/services/oauth2/token');
const posts = () => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/sobjects/Task'));
const queries = () => calls.filter((c) => c.path.endsWith('/query')).map((c) => c.soql);
const write = { kind: 'create_task' as const, companyId: ACCOUNT, title: 'Send to Nina Shah: More inspectors?', body: 'To: Nina\n\nHello.', dueAt: new Date('2026-12-29T15:00:00Z'), marker: MARKER };
const failure = async (p: Promise<unknown>) => { try { await p; } catch (e) { if (e instanceof CrmError) return e; throw e; } throw new Error('it did not fail'); };

describe('signing in', () => {
  it('asks for a token once, as a form, and sends it as a bearer', async () => {
    const c = crm(); await c.findCompany('cedar.example'); await c.findCompany('cedar.example');
    expect(signIns()).toHaveLength(1);
    expect(signIns()[0]).toMatchObject({ method: 'POST', type: 'application/x-www-form-urlencoded', body: 'grant_type=client_credentials&client_id=secret-client-id&client_secret=secret-client-secret' });
    expect(calls.filter((x) => x.path.endsWith('/query')).every((x) => x.auth === 'Bearer token-1')).toBe(true);
  });
  it('signs in once more after a 401, and tries that call again', async () => {
    const c = crm(); await c.findCompany('cedar.example'); stale.add('token-1');
    expect((await c.findCompany('cedar.example'))?.name).toBe('Cedar Water');
    expect(signIns()).toHaveLength(2);
    expect(calls.at(-1)!.auth).toBe('Bearer token-2');
  });
  it('gives up after one new sign-in when the 401 stays', async () => {
    special = (c) => c.path.endsWith('/query') ? [401, [{ message: 'no' }]] : null;
    const e = await failure(crm().findCompany('cedar.example'));
    expect(e.message).toBe('Salesforce refused GET /query: the sign-in was refused'); expect(e.certain).toBe(true);
    expect(signIns()).toHaveLength(2);
  });
  it('a write refused with 401 ran nothing, so it is tried once more with a new sign-in', async () => {
    const c = crm(); await c.findCompany('cedar.example'); stale.add('token-1');
    expect(await c.write(write)).toBe(TASK);
    expect(posts()).toHaveLength(2); expect(tasks).toHaveLength(1);
  });
  it.each(['https://evil.example', 'https://login.salesforce.com', 'http://your-org-dev-ed.my.salesforce.com', 'https://your-org.my.salesforce.com.evil.example', 'not a url'])('refuses an instance of %s and sends the token nowhere', async (url) => {
    instance = url;
    const e = await failure(crm().findCompany('cedar.example'));
    expect(e.message).toBe('Salesforce named an instance that is not a My Domain host, so the sign-in was not used');
    expect(calls.map((c) => c.path)).toEqual(['/services/oauth2/token']);
  });
  it('a refused sign-in says what to check, and repeats nothing Salesforce said', async () => {
    special = (c) => c.path === '/services/oauth2/token' ? [400, { error: 'invalid_grant', error_description: 'no client credentials user enabled for secret-client-id' }] : null;
    const e = await failure(crm().findCompany('cedar.example'));
    expect(e.message).toMatch(/^Salesforce refused the sign-in \(it answered 400\)\. Fix: .*Enable Client Credentials Flow.*Run As user$/);
    expect(e.message).not.toMatch(/secret|invalid_grant/);
    expect(signIns()).toHaveLength(1);
  });
  it('a sign-in answer in the wrong shape is refused', async () => {
    special = (c) => c.path === '/services/oauth2/token' ? [200, { token: 'x' }] : null;
    expect((await failure(crm().findCompany('cedar.example'))).message).toBe('Salesforce answered the sign-in in a shape this kit does not know');
  });
  it.each(['login.salesforce.com', 'https://your-org.my.salesforce.com', 'your-org.my.salesforce.com/path', 'YOUR-ORG.my.salesforce.com', 'evil.example', ''])('refuses the domain "%s" before any request', (domain) => {
    expect(() => new SalesforceApi({ domain, clientId: 'a', clientSecret: 'b' })).toThrow(/SALESFORCE_DOMAIN is not a My Domain host\. Fix: copy it from Setup > My Domain/);
    expect(calls).toEqual([]);
  });
});

describe('reading an account', () => {
  it('finds the account by its website and reads the mapped facts', async () => {
    const found = await crm().findCompany('cedar.example');
    expect(found).toEqual({ id: ACCOUNT, name: 'Cedar Water', domain: 'cedar.example', doNotContact: false, facts: { sector: 'Utilities', employees: 120 }, notes: [], contacts: [] });
    expect(queries()[0]).toBe("SELECT Id, Name, Website, Do_Not_Contact__c, Industry, NumberOfEmployees FROM Account WHERE Website LIKE '%cedar.example%' LIMIT 20");
  });
  it('keeps only the account whose host is exactly the domain', async () => {
    accounts = [cedar({ Id: '001000000000002AAA', Website: 'notcedar.example' }), cedar({ Id: '001000000000003AAA', Website: 'https://cedar.example.evil.example' }), cedar({ Id: '001000000000004AAA', Website: 'http://shop.cedar.example' }), cedar({ Website: 'WWW.CEDAR.EXAMPLE:443/contact?x=1' }), cedar({ Id: '001000000000005AAA', Website: null })];
    expect((await crm().findCompany('cedar.example'))?.id).toBe(ACCOUNT);
  });
  it('two accounts for one domain is a stop, not a guess', async () => {
    accounts = [cedar(), cedar({ Id: '001000000000002AAA', Website: 'cedar.example' })];
    const e = await failure(crm().findCompany('cedar.example'));
    expect(e.message).toBe('Salesforce has more than one account for cedar.example. Merge them first'); expect(e.certain).toBe(true);
  });
  it('no account is null', async () => {
    accounts = []; expect(await crm().findCompany('cedar.example')).toBeNull();
    accounts = [cedar({ Website: 'notcedar.example' })]; expect(await crm().findCompany('cedar.example')).toBeNull();
  });
  it.each(["cedar.example' OR Name != '", 'cedar.example%', 'cedar_example', 'Cedar.example', 'a b.example', 'ab', '', `${'a'.repeat(201)}.example`])('a domain like "%s" makes no request', async (domain) => {
    const c = crm();
    const e = await failure(c.findCompany(domain));
    expect(e.certain).toBe(true); expect(e.message).toBe('the domain is not in a form Salesforce can be asked about, so nothing was sent');
    expect(calls).toEqual([]);
  });
  it('escapes what goes inside LIKE', async () => {
    accounts = []; await crm().findCompany('a-b.c.example');
    expect(queries()[0]).toContain("LIKE '%a-b.c.example%'");
  });
  it('do-not-contact is read from the checkbox, and a missing checkbox is never read as "fine"', async () => {
    accounts = [cedar({ Do_Not_Contact__c: true })]; expect((await crm().findCompany('cedar.example'))?.doNotContact).toBe(true);
    const { Do_Not_Contact__c: _gone, ...without } = cedar(); accounts = [without];
    expect((await failure(crm().findCompany('cedar.example'))).message).toBe('Salesforce did not return a checkbox "Do_Not_Contact__c" on Account, so do-not-contact cannot be checked');
    accounts = [cedar({ Do_Not_Contact__c: null })]; await expect(crm().findCompany('cedar.example')).rejects.toThrow(/cannot be checked/);
    accounts = [cedar({ Do_Not_Contact__c: 'false' })]; await expect(crm().findCompany('cedar.example')).rejects.toThrow(/cannot be checked/);
  });
  it('numbers and booleans come as they are, text is read as a fact, and blanks are left out', async () => {
    accounts = [cedar({ Industry: ' ', NumberOfEmployees: null, Paper__c: true, States__c: '4', Tool__c: 'Formly' })];
    const found = await crmWith({ sector: 'Industry', employees: 'NumberOfEmployees', on_paper: 'Paper__c', states: 'States__c', tool: 'Tool__c', gone: 'Gone__c' }).findCompany('cedar.example');
    expect(found?.facts).toEqual({ on_paper: true, states: 4, tool: 'Formly' });
  });
  it('reads the contacts that have an email, and who opted out', async () => {
    contacts = [
      { Id: '003000000000001AAA', FirstName: 'Nina', LastName: 'Shah', Title: 'Director of Field Operations', Email: 'nina@cedar.example', HasOptedOutOfEmail: false },
      { Id: '003000000000002AAA', FirstName: null, LastName: 'Brooks', Title: null, Email: 'hal@cedar.example', HasOptedOutOfEmail: true },
      { Id: '003000000000003AAA', FirstName: null, LastName: null, Title: 'COO', Email: 'coo@cedar.example', HasOptedOutOfEmail: false },
      { Id: '003000000000004AAA', FirstName: 'No', LastName: 'Email', Title: 'CFO', Email: null, HasOptedOutOfEmail: false },
    ];
    expect((await crm().findCompany('cedar.example'))?.contacts).toEqual([
      { id: '003000000000001AAA', name: 'Nina Shah', title: 'Director of Field Operations', email: 'nina@cedar.example', doNotContact: false },
      { id: '003000000000002AAA', name: 'Brooks', title: '', email: 'hal@cedar.example', doNotContact: true },
      { id: '003000000000003AAA', name: 'coo@cedar.example', title: 'COO', email: 'coo@cedar.example', doNotContact: false },
    ]);
    expect(queries()[1]).toBe(`SELECT Id, FirstName, LastName, Title, Email, HasOptedOutOfEmail FROM Contact WHERE AccountId = '${ACCOUNT}' AND Email != null LIMIT 500`);
  });
  it('a contact whose opt-out is hidden is a stop', async () => {
    contacts = [{ Id: '003000000000001AAA', FirstName: 'Nina', LastName: 'Shah', Title: 'COO', Email: 'nina@cedar.example' }];
    await expect(crm().findCompany('cedar.example')).rejects.toThrow('Salesforce did not return "Email Opt Out" for a contact, so an opt-out cannot be checked');
  });
  it('a read is tried three times when Salesforce is failing, then reported with no body text', async () => {
    let n = 0; special = (c) => c.path.endsWith('/query') && ++n <= 2 ? [503, { message: 'internal detail about Cedar Water' }] : null;
    expect((await crm().findCompany('cedar.example'))?.name).toBe('Cedar Water'); expect(n).toBe(4);
    n = -100; special = (c) => c.path.endsWith('/query') ? [500, { message: 'internal detail about Cedar Water' }] : null; calls = [];
    const e = await failure(crm().findCompany('cedar.example'));
    expect(e.message).toBe('Salesforce refused GET /query: it answered 500'); expect(e.status).toBe(500);
    expect(calls.filter((c) => c.path.endsWith('/query'))).toHaveLength(3);
  });
  it.each([[400, 'it refused the request as malformed'], [403, "the Run As user lacks permission, or the org's API limit is used"], [404, 'it was not found']] as const)('a %i says why in plain words, with no query and no body in it', async (status, why) => {
    special = (c) => c.path.endsWith('/query') ? [status, [{ errorCode: 'X', message: 'cedar.example secret detail' }]] : null;
    const e = await failure(crm().findCompany('cedar.example'));
    expect(e.message).toBe(`Salesforce refused GET /query: ${why}`); expect(e.message).not.toMatch(/cedar|secret|SELECT/);
    expect(calls.filter((c) => c.path.endsWith('/query'))).toHaveLength(1);
  });
  it('a field name that could change the query is refused when the adapter is built', () => {
    expect(() => crmWith({ sector: 'Industry FROM Account --' })).toThrow(CrmError);
    expect(() => new SalesforceCrm({ fields: {}, doNotContactField: "x' OR '1", markerField: 'Gtm_Marker__c', api: api() })).toThrow(CrmError);
  });
});

describe('writing a task', () => {
  it('creates one task on the account, with the marker in its own field and in the text', async () => {
    expect(await crm().write(write)).toBe(TASK);
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.body).toEqual({ Subject: 'Send to Nina Shah: More inspectors?', Description: `To: Nina\n\nHello.\n\n${MARKER}`, WhatId: ACCOUNT, ActivityDate: '2026-12-29', Status: 'Not Started', Priority: 'Normal', Gtm_Marker__c: MARKER });
  });
  it('a note is a completed task whose subject says so', async () => {
    await crm().write({ ...write, kind: 'log_note' });
    expect(posts()[0]!.body).toMatchObject({ Subject: 'Note: Send to Nina Shah: More inspectors?', Status: 'Completed' });
  });
  it('cuts a long subject and a long body, and never the marker', async () => {
    await crm().write({ ...write, title: 'x'.repeat(400), body: 'y'.repeat(40_000) });
    const sent = posts()[0]!.body;
    expect(sent.Subject).toHaveLength(255); expect(sent.Description).toHaveLength(32_000); expect(sent.Description.endsWith(`\n\n${MARKER}`)).toBe(true);
  });
  it('a write that gets no answer is uncertain, and is not repeated', async () => {
    special = (c) => c.method === 'POST' && c.path.endsWith('/sobjects/Task') ? 'hang up' : null;
    const e = await failure(crm().write(write));
    expect(e.certain).toBe(false); expect(e.message).toBe('Salesforce did not answer POST /sobjects/Task');
    expect(posts()).toHaveLength(1);
  });
  it('a write that gets a 500 is uncertain, and is not repeated', async () => {
    special = (c) => c.method === 'POST' && c.path.endsWith('/sobjects/Task') ? [500, {}] : null;
    const e = await failure(crm().write(write));
    expect(e.certain).toBe(false); expect(posts()).toHaveLength(1);
  });
  it('a write Salesforce refuses is certain', async () => {
    special = (c) => c.method === 'POST' && c.path.endsWith('/sobjects/Task') ? [400, [{ errorCode: 'INVALID_FIELD', message: 'No such column Gtm_Marker__c' }]] : null;
    const e = await failure(crm().write(write));
    expect(e.certain).toBe(true); expect(e.message).toBe('Salesforce refused POST /sobjects/Task: it refused the request as malformed'); expect(posts()).toHaveLength(1);
  });
  it('an answer with no id, or not a 201, is uncertain', async () => {
    special = (c) => c.method === 'POST' && c.path.endsWith('/sobjects/Task') ? [201, { success: false, errors: ['x'] }] : null;
    expect((await failure(crm().write(write))).certain).toBe(false);
    special = (c) => c.method === 'POST' && c.path.endsWith('/sobjects/Task') ? [200, { id: TASK, success: true }] : null;
    expect((await failure(crm().write(write))).certain).toBe(false);
  });
  it('an account id or a marker in the wrong form makes no request', async () => {
    for (const bad of [{ ...write, companyId: "001' OR '1'='1" }, { ...write, companyId: '9' }, { ...write, marker: "[gtm-kit x'] OR 1" }, { ...write, marker: 'gtm-kit abc' }]) expect((await failure(crm().write(bad))).certain).toBe(true);
    expect((await failure(crm().findWrite("001' OR ''='", 'create_task', MARKER))).certain).toBe(true);
    expect((await failure(crm().findWrite(ACCOUNT, 'create_task', "x' OR ''='"))).certain).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe('finding a write again', () => {
  it('none is null', async () => {
    expect(await crm().findWrite(ACCOUNT, 'create_task', MARKER)).toBeNull();
    expect(queries()[0]).toBe(`SELECT Id FROM Task WHERE WhatId = '${ACCOUNT}' AND Gtm_Marker__c = '${MARKER}' LIMIT 2`);
  });
  it('one is its id', async () => { const c = crm(); await c.write(write); expect(await c.findWrite(ACCOUNT, 'create_task', MARKER)).toBe(TASK); });
  it('two is a stop', async () => {
    tasks = [{ Id: TASK, Gtm_Marker__c: MARKER }, { Id: '00T000000000010AAA', Gtm_Marker__c: MARKER }];
    const e = await failure(crm().findWrite(ACCOUNT, 'create_task', MARKER));
    expect(e.message).toBe('two Salesforce tasks carry the same marker'); expect(e.certain).toBe(true);
  });
  it('a failed lookup is not read as "not written"', async () => {
    special = (c) => c.path.endsWith('/query') ? [403, {}] : null;
    await expect(crm().findWrite(ACCOUNT, 'create_task', MARKER)).rejects.toThrow(/lacks permission/);
  });
});

describe('doctor', () => {
  const problems = async (change: (d: Record<string, Field[]>) => void, fields?: Record<string, string>) => { change(describe_); return (fields ? crmWith(fields) : crm()).diagnose(); };
  const drop = (object: string, name: string) => (d: Record<string, Field[]>) => { d[object] = d[object]!.filter((f) => f.name !== name); };
  const MARKER_FIX = "Salesforce tasks have no text field \"Gtm_Marker__c\" that can be set and searched, so an entry could be written twice. Fix: In Setup > Object Manager > Activity > Fields & Relationships, add a Text field of length 255 named Gtm_Marker, and give the Run As user's profile edit access.";
  it('finds nothing wrong with a ready org, and only reads', async () => {
    expect(await crm().diagnose()).toEqual([]);
    expect(calls.filter((c) => c.path !== '/services/oauth2/token').map((c) => `${c.method} ${c.path.split('/sobjects/')[1]}`)).toEqual(['GET Account/describe', 'GET Contact/describe', 'GET Task/describe']);
  });
  it('a mapped field that is missing', async () => expect(await problems(() => {}, { sector: 'Industry', size: 'Headcount__c' })).toEqual(['"size" points at the Account field "Headcount__c", which does not exist or is hidden from the Run As user. Fix: correct it under crm.fields in customer.yaml, or give the Run As user\'s profile read access to it.']));
  it('a do-not-contact field that is missing', async () => expect(await problems(drop('Account', 'Do_Not_Contact__c'))).toEqual(['Salesforce has no Account field "Do_Not_Contact__c" that the Run As user can see. Fix: create it as a checkbox on Account, or correct do_not_contact_field in customer.yaml.']));
  it('a do-not-contact field that is not a checkbox', async () => expect(await problems((d) => { d['Account']!.find((f) => f.name === 'Do_Not_Contact__c')!.type = 'string'; })).toEqual(['The Account field "Do_Not_Contact__c" is not a checkbox. Fix: point do_not_contact_field in customer.yaml at a checkbox field.']));
  it('an email opt-out the Run As user cannot see', async () => expect((await problems(drop('Contact', 'HasOptedOutOfEmail')))[0]).toMatch(/^The Run As user cannot see "Email Opt Out" on Contact, so an opt-out cannot be checked\. Fix: /));
  it('a marker field that is missing', async () => expect(await problems(drop('Task', 'Gtm_Marker__c'))).toEqual([MARKER_FIX]));
  it('a marker field that is not text', async () => expect(await problems((d) => { d['Task']![0]!.type = 'textarea'; })).toEqual([MARKER_FIX]));
  it('a marker field that cannot be searched', async () => expect(await problems((d) => { d['Task']![0]!.filterable = false; })).toEqual([MARKER_FIX]));
  it('a marker field the Run As user cannot set', async () => expect(await problems((d) => { d['Task']![0]!.createable = false; })).toEqual([MARKER_FIX]));
  it('a task status that is missing', async () => expect(await problems((d) => { d['Task']![1]!.picklistValues = [{ value: 'Completed', active: true }]; })).toEqual(['The Task status "Not Started" is missing or inactive. Fix: in Setup > Object Manager > Task > Fields & Relationships > Status, add it back or make it active.']));
  it('a task status that is inactive', async () => expect((await problems((d) => { d['Task']![1]!.picklistValues![1]!.active = false; }))[0]).toMatch(/^The Task status "Completed" is missing or inactive\. Fix: /));
  it('every problem at once, each with its fix', async () => {
    const all = await problems((d) => { d['Account'] = []; d['Contact'] = []; d['Task'] = []; });
    expect(all).toHaveLength(7); expect(all.every((p) => p.includes(' Fix: '))).toBe(true);
  });
  it('a sign-in that fails is one problem with a fix, not a crash', async () => {
    special = (c) => c.path === '/services/oauth2/token' ? [401, {}] : null;
    const all = await crm().diagnose();
    expect(all).toHaveLength(1); expect(all[0]).toMatch(/^Salesforce refused the sign-in .* Fix: check the three SALESFORCE_ values in \.env/);
  });
});

describe('gtm verify --source salesforce', () => {
  const customer = (verify_account?: string) => { const c = loadCustomer(REPO, 'fieldnote'); return { ...c, dir: temp('gtm-verify-sf-'), config: { ...c.config, crm: { adapter: 'salesforce' as const, do_not_contact_field: 'Do_Not_Contact__c', marker_field: 'Gtm_Marker__c', fields: { sector: 'Industry' }, verify_domain: 'cedar.example', ...(verify_account ? { verify_account } : {}) } } }; };
  let said: string[] = [];
  beforeEach(() => { said = []; });
  const o = () => ({ now: new Date('2026-12-28T10:00:00Z'), say: (l: string) => void said.push(l), waitMs: 1 });
  const refused = async (c: ReturnType<typeof customer>) => {
    await expect(verifySalesforce(c, crm(), o())).rejects.toThrow(/Nothing was written/);
    expect(calls.filter((x) => x.path !== '/services/oauth2/token').map((x) => x.method)).toEqual(['GET']);
    expect(posts()).toEqual([]); expect(readVerified(c)).toEqual({});
  };
  it.each(['Enterprise Edition', 'Professional Edition', 'Unlimited Edition', 'Something New'])('refuses a %s org that is not a sandbox, and writes nothing', async (type) => { org = { Id: ORG, IsSandbox: false, OrganizationType: type }; await refused(customer()); });
  it('refuses an ordinary org when a different org was cleared', async () => { org = { Id: ORG, IsSandbox: false, OrganizationType: 'Enterprise Edition' }; await refused(customer('00D000000000099AAA')); });
  it('runs on a Developer Edition org: one task, found again, and the date recorded but never a secret', async () => {
    const c = customer(); const before = await connections(c, crm(), undefined);
    expect(before[0]).toMatchObject({ id: 'crm', name: 'Salesforce', label: 'stand-in only', state: 'ready' });
    expect(before[0]!.detail).toContain('Account notes are not read in this version');
    await verifySalesforce(c, crm(), o());
    expect(posts()).toHaveLength(1); expect(posts()[0]!.body.Subject).toBe('gtm-install-kit verification, safe to delete');
    expect(said.at(-1)).toBe('Salesforce: verified live on 2026-12-28');
    expect(readVerified(c).salesforce).toEqual({ on: '2026-12-28', org_type: 'Developer Edition', org_id: ORG, api_version: 'v67.0' });
    const saved = readFileSync(join(c.dir, 'handoff/install.json'), 'utf8');
    expect(saved).not.toMatch(/secret-client|token-\d/);
    expect((await connections(c, crm(), undefined))[0]!.label).toBe('verified live on 2026-12-28');
  });
  it('runs on a sandbox of any edition', async () => {
    org = { Id: ORG, IsSandbox: true, OrganizationType: 'Enterprise Edition' }; const c = customer();
    await verifySalesforce(c, crm(), o());
    expect(posts()).toHaveLength(1); expect(said[0]).toBe(`Sandbox org ${ORG} (Enterprise Edition)`); expect(readVerified(c).salesforce?.on).toBe('2026-12-28');
  });
  it('runs on an ordinary org only when its owner named that exact org, by its 15 or 18 character id', async () => {
    org = { Id: ORG, IsSandbox: false, OrganizationType: 'Enterprise Edition' };
    await verifySalesforce(customer(ORG), crm(), o()); expect(posts()).toHaveLength(1);
    await verifySalesforce(customer(ORG.slice(0, 15)), crm(), o()); expect(posts()).toHaveLength(2);
    expect(said[0]).toBe(`Ordinary org ${ORG}, cleared by its owner in customer.yaml`);
  });
  it('stops before writing when the org is not ready', async () => {
    describe_['Task'] = []; const c = customer();
    await expect(verifySalesforce(c, crm(), o())).rejects.toThrow(/the connection is not ready\. Nothing was written\.\nSalesforce tasks have no text field/);
    expect(posts()).toEqual([]); expect(readVerified(c)).toEqual({});
  });
  it('stops before writing when the account is not there', async () => {
    accounts = []; const c = customer();
    await expect(verifySalesforce(c, crm(), o())).rejects.toThrow('Salesforce has no account whose website is cedar.example. Add one with a contact, then try again. Nothing was written');
    expect(posts()).toEqual([]);
  });
  it('a task that cannot be found again is not a proof', async () => {
    special = (c) => c.soql.includes('FROM Task') ? [200, { records: [] }] : null; const c = customer();
    await expect(verifySalesforce(c, crm(), o())).rejects.toThrow(/could not be found again by its marker, so this is not verified/);
    expect(posts()).toHaveLength(1); expect(readVerified(c)).toEqual({});
  });
});

describe('connecting', () => {
  const NAMES = ['SALESFORCE_DOMAIN', 'SALESFORCE_CLIENT_ID', 'SALESFORCE_CLIENT_SECRET'] as const;
  const kept = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));
  afterEach(() => { for (const n of NAMES) if (kept[n] === undefined) delete process.env[n]; else process.env[n] = kept[n]; });
  const customer = () => { const c = loadCustomer(REPO, 'fieldnote'); return { ...c, config: { ...c.config, crm: { adapter: 'salesforce' as const, do_not_contact_field: 'Do_Not_Contact__c', marker_field: 'Gtm_Marker__c', fields: {} } } }; };
  it('says which values are missing, and where the steps are', () => {
    for (const n of NAMES) delete process.env[n];
    expect(() => connectCrm(customer())).toThrow('SALESFORCE_DOMAIN, SALESFORCE_CLIENT_ID and SALESFORCE_CLIENT_SECRET are not all set. Fix: copy .env.example to .env and follow docs/SALESFORCE-SETUP.md');
  });
  it('refuses a domain that is not a My Domain host', () => {
    Object.assign(process.env, { SALESFORCE_DOMAIN: 'login.salesforce.com', SALESFORCE_CLIENT_ID: 'a', SALESFORCE_CLIENT_SECRET: 'b' });
    expect(() => connectCrm(customer())).toThrow(/copy it from Setup > My Domain/);
  });
  it('connects with all three, and the page shows the failure as a broken connection, not a crash', async () => {
    Object.assign(process.env, { SALESFORCE_DOMAIN: 'your-org-dev-ed.my.salesforce.com', SALESFORCE_CLIENT_ID: 'a', SALESFORCE_CLIENT_SECRET: 'b' });
    expect(connectCrm(customer()).label).toBe('Salesforce');
    for (const n of NAMES) delete process.env[n];
    const error = (() => { try { connectCrm(customer()); } catch (e) { return e as CrmError; } })()!;
    expect((await connections(customer(), error, undefined))[0]).toMatchObject({ id: 'crm', name: 'Salesforce', state: 'broken', label: 'stand-in only' });
  });
  it('the rules accept a Salesforce block and refuse field names that are not API names', async () => {
    const { cpSync, writeFileSync, readFileSync: read } = await import('node:fs');
    const root = temp('gtm-sf-rules-'); cpSync(join(REPO, 'customers/fieldnote'), join(root, 'customers/fieldnote'), { recursive: true, filter: (p) => !/[\\/]\.state([\\/]|$)/.test(p) });
    const path = join(root, 'customers/fieldnote/customer.yaml'); const original = read(path, 'utf8');
    const withCrm = (block: string) => writeFileSync(path, original.replace(/crm:\n  adapter: local\n/, block));
    withCrm('crm:\n  adapter: salesforce\n  do_not_contact_field: Do_Not_Contact__c\n  fields: { sector: Industry }\n  verify_account: 00D000000000042AAA\n');
    expect(loadCustomer(root, 'fieldnote').config.crm).toMatchObject({ adapter: 'salesforce', marker_field: 'Gtm_Marker__c' });
    withCrm("crm:\n  adapter: salesforce\n  do_not_contact_field: Do_Not_Contact__c\n  fields: { sector: \"Industry, Name\" }\n"); expect(() => loadCustomer(root, 'fieldnote')).toThrow();
    withCrm('crm:\n  adapter: salesforce\n  do_not_contact_field: Do_Not_Contact__c\n  fields: {}\n  marker_field: Subject\n'); expect(() => loadCustomer(root, 'fieldnote')).toThrow();
    withCrm('crm:\n  adapter: salesforce\n  do_not_contact_field: Do_Not_Contact__c\n  fields: {}\n  verify_account: "12345"\n'); expect(() => loadCustomer(root, 'fieldnote')).toThrow();
  });
});
