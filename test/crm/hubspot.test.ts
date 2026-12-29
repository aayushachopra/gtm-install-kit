// A local stand-in that follows HubSpot's documented 2026-09 API. This is not proof that the live API behaves the same.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connections, readVerified } from '../../src/setup/connections.ts';
import { HubSpotCrm } from '../../src/crm/hubspot.ts';
import { loadCustomer } from '../../src/fit/rules.ts';
import { HubSpotMarketing } from '../../src/news/sources/marketing.ts';
import { verifyHubSpot } from '../../src/setup/verify.ts';
import { REPO, temp } from '../helpers.ts';

type Call = { method: string; path: string; body: any; auth?: string };
let calls: Call[] = [];
let special: ((c: Call) => [number, unknown] | null) | null = null;
let created: any = null;
let marker: 'unique' | 'missing' = 'unique';
let accountType = 'DEVELOPER_TEST';
let preferences: unknown = { status: 'COMPLETE', results: [] };
let props = ['domain', 'name', 'sector', 'do_not_contact'];
const server = createServer(async (req, res) => {
  let text = ''; for await (const c of req) text += c;
  const call: Call = { method: req.method!, path: req.url!, body: text ? JSON.parse(text) : null, auth: req.headers.authorization };
  calls.push(call);
  const p = call.path;
  const answer = (): [number, unknown] => {
    const forced = special?.(call); if (forced) return forced;
    if (p.includes('/account-info/')) return [200, { portalId: 4242, accountType }];
    if (p.startsWith('/communication-preferences/')) return [200, preferences];
    if (p.endsWith('/groups')) return [200, { results: [{ name: 'the_group' }] }];
    if (/\/crm\/properties\/2026-09\/(tasks|notes)$/.test(p)) { if (call.method === 'POST') { marker = 'unique'; return [201, {}]; } return [200, { results: marker === 'unique' ? [{ name: 'gtm_marker', hasUniqueValue: true }] : [{ name: 'gtm_marker', hasUniqueValue: false }] }]; }
    if (p.includes('idProperty=')) { if (marker === 'missing') return [400, {}]; const want = decodeURIComponent(p.split('/').at(-1)!.split('?')[0]!); return created?.properties.gtm_marker === want ? [200, { id: '500', properties: {} }] : [404, {}]; }
    if (p.endsWith('/companies/search')) return [200, { results: [{ id: '9', properties: { name: 'Cedar', domain: 'cedar.example', sector: 'utilities', inspectors: null, ...(props.includes('do_not_contact') ? { do_not_contact: null } : {}) } }] }];
    if (p.includes('/associations/contacts')) return p.includes('after=2') ? [200, { results: [{ toObjectId: 12 }] }] : [200, { results: [{ toObjectId: 11 }], paging: { next: { after: '2' } } }];
    if (p.includes('/associations/notes')) return [200, { results: [] }];
    if (p.includes('/associations/tasks')) return [200, { results: created ? [{ toObjectId: '500' }] : [] }];
    if (p.endsWith('/contacts/batch/read')) return [200, { results: call.body.inputs.map((i: { id: string }) => ({ id: i.id, properties: { firstname: 'N', lastname: i.id, jobtitle: 'COO', email: `${i.id}@cedar.example`, hs_email_optout: i.id === '12' ? 'true' : null } })) }];
    if (p.endsWith('/tasks/batch/read')) return [200, { results: [{ id: '500', properties: created.properties }] }];
    if (p.endsWith('/2026-09/tasks') && call.method === 'POST') { created = call.body; return [201, { id: '500', properties: {} }]; }
    if (p === '/crm/properties/2026-09/companies' && call.method === 'POST') { props.push(call.body.name); return [201, {}]; }
    if (p === '/crm/properties/2026-09/companies') return [200, { results: props.map((name) => ({ name })) }];
    return [200, { results: [] }];
  };
  const [status, body] = answer();
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
});
let crm: HubSpotCrm;
beforeAll(async () => { await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); crm = new HubSpotCrm({ fields: { sector: 'sector', inspectors: 'inspectors' }, doNotContactProperty: 'do_not_contact', markerProperty: 'gtm_marker', key: 'secret-key', base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, retryMs: 1 }); });
afterAll(() => { server.close(); server.closeAllConnections(); });
beforeEach(() => { calls = []; special = null; created = null; marker = 'unique'; accountType = 'DEVELOPER_TEST'; preferences = { status: 'COMPLETE', results: [] }; props = ['domain', 'name', 'sector', 'do_not_contact']; });
const write = { kind: 'create_task' as const, companyId: '9', title: 'Send', body: 'Hi <b>\nthere', dueAt: new Date('2027-01-12T15:00:00Z'), marker: '[gtm-kit abc]' };

it('reads a company with every page of contacts, and leaves blanks unknown', async () => {
  const c = await crm.findCompany('cedar.example');
  expect(c).toMatchObject({ id: '9', facts: { sector: 'utilities' }, doNotContact: false });
  expect(c!.facts).not.toHaveProperty('inspectors');
  expect(c!.contacts.map((x) => [x.id, x.doNotContact])).toEqual([['12', true], ['11', false]]);
});
it('stops if do-not-contact cannot be checked', async () => { props = []; await expect(crm.findCompany('cedar.example')).rejects.toThrow(/cannot be checked/); });
it('writes one task linked to the company, and can find it again', async () => {
  expect(await crm.write(write)).toBe('500');
  expect(created).toMatchObject({ properties: { hs_timestamp: '2027-01-12T15:00:00.000Z', hs_task_type: 'EMAIL' }, associations: [{ to: { id: '9' }, types: [{ associationTypeId: 192 }] }] });
  expect(created.properties.hs_task_body).toContain('&lt;b&gt;<br>there');
  expect(await crm.findWrite('9', 'create_task', '[gtm-kit abc]')).toBe('500');
  expect(await crm.findWrite('9', 'create_task', '[gtm-kit other]')).toBeNull();
});
it('waits and retries when told to slow down', async () => { let n = 0; special = (c) => c.method === 'POST' && c.path.endsWith('/tasks') && n++ === 0 ? [429, {}] : null; expect(await crm.write(write)).toBe('500'); });
it('never repeats a write after a server error', async () => {
  special = (c) => c.path.endsWith('/tasks') ? [502, {}] : null;
  await expect(crm.write(write)).rejects.toMatchObject({ certain: false });
  expect(calls).toHaveLength(1);
});
it('keeps the key and HubSpot\'s reply out of errors', async () => {
  special = () => [403, { message: 'private customer data' }];
  const error = await crm.write(write).catch((e: Error) => e) as Error;
  expect(error.message).toMatch(/missing a scope/);
  expect(error.message).not.toMatch(/secret-key|private customer data/);
});
it('doctor names a missing field and a missing scope, with a fix', async () => {
  special = (c) => c.path.includes('/tasks?limit') ? [403, {}] : null;
  const problems = await crm.diagnose();
  expect(problems.join('\n')).toMatch(/"inspectors" points at.*Fix:/);
  expect(problems.join('\n')).toMatch(/cannot read tasks.*Fix:/);
});

it('finds a write by its unique property, and by its text when the property is missing', async () => {
  await crm.write(write);
  expect(created.properties.gtm_marker).toBe(write.marker);
  calls = [];
  expect(await crm.findWrite('9', 'create_task', write.marker)).toBe('500');
  expect(calls).toHaveLength(1);
  marker = 'missing';
  expect(await crm.findWrite('9', 'create_task', write.marker)).toBe('500');
  marker = 'unique'; delete created.properties.gtm_marker;
  expect(await crm.findWrite('9', 'create_task', write.marker)).toBe('500');
  expect(await crm.findWrite('9', 'create_task', '[gtm-kit nobody]')).toBeNull();
});
it('does not read a failed lookup as "not written"', async () => { special = (c) => c.path.includes('idProperty') ? [403, {}] : null; await expect(crm.findWrite('9', 'create_task', write.marker)).rejects.toThrow(/missing a scope/); });
it('doctor asks for the marker property when it is missing or not unique', async () => { props.push('inspectors'); marker = 'missing'; expect((await crm.diagnose()).join()).toMatch(/tasks have no text property "gtm_marker".*Fix:/); });

const url = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const marketing = () => new HubSpotMarketing({ key: 'secret-key', base: url(), retryMs: 1 });
it('an unsubscribe is only ruled out by a clear answer', async () => {
  expect(await marketing().optedOut('a@b.example')).toBe(false);
  preferences = { status: 'COMPLETE', results: [{ status: 'UNSUBSCRIBED' }] }; expect(await marketing().optedOut('a@b.example')).toBe(true);
  for (const odd of [{ status: 'PROCESSING', results: [] }, { results: [] }, { status: 'COMPLETE', results: [{ status: 'NEW_WORD' }] }]) { preferences = odd; expect(await marketing().optedOut('a@b.example')).toBeNull(); }
  special = () => [403, {}]; expect(await marketing().optedOut('a@b.example')).toBeNull();
  expect((await marketing().diagnose()).join()).not.toContain('install-check');
  expect(await new HubSpotMarketing(null).optedOut('a@b.example')).toBeNull();
});

describe('gtm verify', () => {
  const customer = () => { const c = loadCustomer(REPO, 'fieldnote'); return { ...c, dir: temp('gtm-verify-'), config: { ...c.config, crm: { adapter: 'hubspot' as const, do_not_contact_property: 'do_not_contact', marker_property: 'gtm_marker', fields: { sector: 'sector' }, verify_domain: 'cedar.example' } } }; };
  const said: string[] = []; const o = { now: new Date('2026-12-28T10:00:00Z'), say: (l: string) => void said.push(l), waitMs: 1 };
  const tasks = () => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/2026-09/tasks'));
  const ready = () => { props.push('inspectors'); };
  it.each(['STANDARD', 'APP_DEVELOPER', 'SOMETHING_NEW'])('refuses a %s account and writes nothing', async (type) => {
    accountType = type; const c = customer();
    await expect(verifyHubSpot(c, crm, marketing(), { ...o, createMarker: true })).rejects.toThrow(/Nothing was written/);
    expect(calls.map((x) => x.method)).toEqual(['GET']);
    expect(readVerified(c)).toEqual({});
  });
  it('creates one task, finds it, and records when it was proven but never the key', async () => {
    ready(); const c = customer();
    expect((await connections(c, crm, { marketing: marketing(), data: null })).slice(0, 2).map((x) => x.label)).toEqual(['stand-in only', 'stand-in only']);
    await verifyHubSpot(c, crm, marketing(), o);
    expect(tasks()).toHaveLength(1);
    expect(tasks()[0]!.body.properties.hs_task_subject).toBe('gtm-install-kit verification, safe to delete');
    expect(readVerified(c).hubspot).toEqual({ on: '2026-12-28', account_type: 'DEVELOPER_TEST', portal_id: '4242', api_version: '2026-09' });
    expect(readFileSync(join(c.dir, 'handoff/install.json'), 'utf8')).not.toContain('secret-key');
    expect((await connections(c, crm, { marketing: marketing(), data: null })).slice(0, 2).map((x) => x.label)).toEqual(['verified live on 2026-12-28', 'verified live on 2026-12-28']);
  });
  it('runs on an ordinary account only when its owner has named that exact account', async () => {
    ready(); accountType = 'STANDARD'; const c = customer();
    const named = (verify_account: string) => ({ ...c, config: { ...c.config, crm: { ...c.config.crm, verify_account } } });
    await expect(verifyHubSpot(named('9999'), crm, null, { ...o, createMarker: true })).rejects.toThrow(/Nothing was written/);
    expect(calls.map((x) => x.method)).toEqual(['GET']);
    await verifyHubSpot(named('4242'), crm, null, o);
    expect(tasks()).toHaveLength(1);
    expect(readVerified(c).hubspot?.account_type).toBe('STANDARD');
    accountType = 'APP_DEVELOPER'; await expect(verifyHubSpot(named('4242'), crm, null, o)).rejects.toThrow(/Nothing was written/);
  });
  it('can create the do-not-contact checkbox, and only when it is missing', async () => {
    ready(); props = props.filter((x) => x !== 'do_not_contact');
    expect(await crm.createMarker()).toEqual(['do_not_contact on companies']);
    expect(await crm.createMarker()).toEqual([]);
  });
  it('writes nothing when something is missing, and can create the marker property', async () => {
    ready(); marker = 'missing'; const c = customer();
    await expect(verifyHubSpot(c, crm, null, o)).rejects.toThrow(/not ready/);
    expect(tasks()).toHaveLength(0);
    await verifyHubSpot(c, crm, null, { ...o, createMarker: true });
    expect(readVerified(c).hubspot).toBeDefined();
    expect(readVerified(c).marketing).toBeUndefined();
  });
});
