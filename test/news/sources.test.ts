import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connections, readVerified } from '../../src/setup/connections.ts';
import { approve } from '../../src/workflow/approval.ts';
import type { Kit } from '../../src/workflow/kit.ts';
import { setPaused } from '../../src/workflow/pause.ts';
import { runSignal } from '../../src/workflow/run.ts';
import { insights } from '../../src/quality/insights.ts';
import { pull } from '../../src/news/pull.ts';
import { Apollo } from '../../src/news/sources/apollo.ts';
import { budgetFor } from '../../src/news/sources/index.ts';
import type { Budget } from '../../src/news/sources/types.ts';
import { verifyApollo } from '../../src/setup/verify.ts';
import { kitFor, temp } from '../helpers.ts';

// A local stand-in that follows Apollo's documented answers. It is not proof that the live service behaves the same.
let calls: string[] = []; let status = 200; let postings: object[] = []; let industry: string | null = 'environmental';
const server = createServer((req, res) => {
  calls.push(`${req.method} ${req.url} ${req.headers['x-api-key']}`);
  const body = req.url!.includes('job_postings') ? { organization_job_postings: postings } : req.url!.includes('unknown') ? { organization: null } : { organization: { id: 'org1', name: 'Larkspur Environmental', industry, estimated_num_employees: 310 } };
  res.writeHead(status, { 'content-type': 'application/json', 'retry-after': '30' }).end(JSON.stringify(status === 200 ? body : { error: 'private detail' }));
});
beforeAll(() => new Promise<void>((r) => server.listen(0, '127.0.0.1', r)));
afterAll(() => { server.close(); server.closeAllConnections(); });
beforeEach(() => { calls = []; status = 200; industry = 'environmental'; postings = []; });

const config = { fields: { sector: 'industry' }, hiring: { signal: 'hiring_inspectors', titles: ['inspector'] } };
const purse = (cap: number): Budget => { let used = 0; return { cap, used: () => used, spend: (n) => { used += n; } }; };
const apollo = (budget = purse(10), c = config) => new Apollo(c, budget, 'k', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

describe('Apollo', () => {
  it('returns only mapped facts, asks once for each company, and leaves blanks unknown', async () => {
    const a = apollo();
    expect(await a.enrich('larkspurenv.example')).toEqual({ facts: { sector: 'environmental' }, ref: 'Apollo company org1' });
    await a.enrich('larkspurenv.example');
    expect(calls).toEqual(['GET /api/v1/organizations/enrich?domain=larkspurenv.example k']);
    industry = null; expect((await apollo().enrich('larkspurenv.example'))!.facts).toEqual({});
    expect(await apollo().enrich('unknown.example')).toBeNull();
  });
  it('makes one signal from the newest matching job, with its link and date', async () => {
    postings = [{ id: 'a', title: 'Field Inspector', url: 'https://jobs.example/a', posted_at: day(9) }, { id: 'b', title: 'Lead Inspector', url: 'javascript:alert(1)', posted_at: day(3) }, { id: 'c', title: 'Accountant', posted_at: day(1) }, { id: 'd', title: 'Inspector', posted_at: day(400) }, { id: 'e', title: 'Inspector', posted_at: null }];
    const found = await apollo().signals('larkspurenv.example', new Date(day(45)));
    expect(found).toMatchObject([{ id: 'apollo-b', type: 'hiring_inspectors', source: 'Apollo job postings', detail: 'Larkspur Environmental is hiring for "Lead Inspector"' }]);
    expect(found[0]).not.toHaveProperty('ref');
    postings = []; expect(await apollo().signals('larkspurenv.example', new Date(day(45)))).toEqual([]);
  });
  it('stops at the daily cap before asking, and does not retry or repeat what Apollo said', async () => {
    const full = purse(1); const a = apollo(full);
    await a.enrich('larkspurenv.example');
    await expect(a.signals('larkspurenv.example', new Date(0))).rejects.toMatchObject({ capped: true });
    expect(calls).toHaveLength(1);
    expect((await a.diagnose()).join()).toMatch(/credits is used.*Fix:/);
    status = 429; calls = [];
    const error = await apollo().enrich('larkspurenv.example').catch((e: Error) => e) as Error;
    expect(error.message).toMatch(/rate limit was reached. It asks for 30 seconds/); expect(error.message).not.toMatch(/private detail/);
    expect(calls).toHaveLength(1);
  });
  it('counts credits by the customer\'s own day, from the history', async () => {
    const { kit } = kitFor(); const at = { t: new Date('2027-01-12T06:00:00Z') }; const b = budgetFor(kit.customer(), kit.store, () => at.t);
    b.spend(2, 'a test'); expect(b.used()).toBe(2);
    at.t = new Date('2027-01-12T08:00:00Z'); expect(b.used()).toBe(0); // midnight in Denver is 07:00 UTC
  });
  it('verify records the date and the cost', async () => {
    const { kit } = kitFor(); const c = kit.customer(); c.dir = temp('gtm-apollo-'); c.config.crm.verify_domain = 'larkspurenv.example';
    await verifyApollo(c, apollo(), new Date('2026-12-28T10:00:00Z'), () => {});
    expect(readVerified(c)).toEqual({ apollo: { on: '2026-12-28', credits: 1 } });
    await expect(verifyApollo(c, kit.sources!.data, new Date(), () => {})).rejects.toThrow('not connected');
  });
});

describe('filling gaps', () => {
  const news = (kit: Kit, domain: string) => ({ id: `t-${domain}`, type: 'hiring_inspectors', domain, detail: 'They are hiring inspectors', source: 'Test', seen_at: new Date(kit.now().getTime() - 86_400_000).toISOString() });
  it('uses a provider for what the CRM does not say, shows where it came from, and still needs a person', async () => {
    const { kit } = kitFor(); const s = news(kit, 'larkspurenv.example'); s.detail = 'Larkspur Environmental is hiring inspectors';
    const r = await runSignal(kit, s); if (!r.ok) throw new Error(r.detail);
    const draft = kit.store.latestDraft(r.runId)!;
    expect(draft.payload.evidence['crm:sector']!.source).toMatch(/^Sample company data, \d{4}-/);
    expect(draft.payload.evidence['crm:inspectors']!.source).toBe('CRM record');
    expect(kit.store.executions()).toEqual([]);
    expect(await approve(kit, r.runId, 'Eli Brandt', draft.payload_hash)).toMatchObject({ ok: true });
  });
  it('never replaces a CRM value, and asks a person when the two would decide differently', async () => {
    const { kit } = kitFor(); const real = kit.crm.findCompany.bind(kit.crm);
    kit.crm.findCompany = async (d) => { const c = await real(d); if (c) { c.facts['sector'] = 'environmental'; delete c.facts['states']; } return c; };
    const customer = kit.customer(); customer.config.sources.apollo!.fields = { sector: 'industry', states: 'states' }; kit.customer = () => customer;
    kit.sources = { marketing: null, data: { ...kit.sources!.data!, label: 'Apollo', live: true, enrich: async () => ({ facts: { sector: 'retail' }, ref: 'x' }), signals: async () => [], usage: async () => null, diagnose: async () => [] } };
    const r = await runSignal(kit, news(kit, 'larkspurenv.example'));
    expect(kit.store.eventsOf('looked_up')[0]!.data['company']).toMatchObject({ facts: { sector: 'environmental' } });
    expect(kit.store.eventsOf('disagreement')[0]!.data['text']).toMatch(/The CRM says sector is environmental and Apollo says retail. The CRM was used/);
    expect(insights(kit).questions.flatMap((q) => q.accounts).join()).toContain('Apollo says retail');
    expect(r.runId).not.toBeNull();
  });
});

describe('gtm pull', () => {
  it('hands each new signal to the engine once', async () => {
    const { kit } = kitFor();
    const first = await pull(kit);
    expect(first.ran.map((r) => r.outcome.ok ? 'waiting' : r.outcome.code)).toEqual(['waiting', 'DO_NOT_CONTACT']);
    expect(first.quiet).toEqual(['deltaenv.example']);
    expect(await pull(kit)).toMatchObject({ ran: [], seen: [{}, {}] });
  });
  it('does nothing while paused, and stops at the credit cap', async () => {
    const { kit } = kitFor(); setPaused(kit, true, 'Eli Brandt', 'checking');
    expect(await pull(kit)).toMatchObject({ ran: [], ended: 'paused by Eli Brandt' });
    setPaused(kit, false, 'Eli Brandt', ''); kit.sources = { marketing: null, data: apollo(purse(0)) };
    expect((await pull(kit)).ended).toMatch(/limit of 0 Apollo credits/); expect(calls).toEqual([]);
  });
  it('watches the sample accounts when watch.yaml is empty', async () => { const { kit, root } = kitFor(); writeFileSync(join(root, 'customers/fieldnote/watch.yaml'), '[]\n'); expect((await pull(kit)).watched).toBe(kit.crm.list!().length); });
});

it('every connection has one of the two labels, and an unconnected one is not called ready', async () => {
  const { kit } = kitFor();
  const all = await connections(kit.customer(), kit.crm, kit.sources, {});
  expect(all.map((c) => c.id)).toEqual(['crm', 'marketing', 'data', 'model', 'webhook']);
  for (const c of all) expect(c.label).toMatch(/^(stand-in only|verified live on \d{4}-\d\d-\d\d)$/);
  expect(all.slice(3).map((c) => c.state)).toEqual(['off', 'off']);
  expect((await connections(kit.customer(), kit.crm, kit.sources, { GTM_WEBHOOK_SECRET: 'short' })).at(-1)).toMatchObject({ state: 'broken' });
});
