// Every place an install touches, what it is for, and how far it has been proven.
// A connection has one of two labels: "verified live on <date>" or "stand-in only". Only "gtm verify" can earn the first.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CrmError, type Crm } from '../crm/types.ts';
import type { Customer } from '../fit/rules.ts';
import { PROVIDER_NAME, PROVIDERS } from '../news/sources/jobboards.ts';
import type { Sources } from '../news/sources/types.ts';

const Verified = z.strictObject({
  hubspot: z.strictObject({ on: z.iso.date(), account_type: z.string(), portal_id: z.string(), api_version: z.string() }).optional(),
  marketing: z.strictObject({ on: z.iso.date(), portal_id: z.string(), api_version: z.string() }).optional(),
  salesforce: z.strictObject({ on: z.iso.date(), org_type: z.string(), org_id: z.string(), api_version: z.string() }).optional(),
  apollo: z.strictObject({ on: z.iso.date(), credits: z.number() }).optional(),
  /** One entry for each job board provider that answered a live request. */
  jobs: z.partialRecord(z.enum(PROVIDERS), z.strictObject({ on: z.iso.date(), postings: z.number(), dated: z.number() })).optional(),
});
export type Verified = z.infer<typeof Verified>;
const path = (c: Customer) => join(c.dir, 'handoff/install.json');
const file = (c: Customer): Record<string, unknown> => existsSync(path(c)) ? JSON.parse(readFileSync(path(c), 'utf8')) : {};
export const readVerified = (c: Customer): Verified => Verified.parse(file(c)['verified'] ?? {});
/** Called by verify.ts and nothing else. test/boundaries.test.ts checks that. */
export function saveVerified(c: Customer, more: Verified): void {
  mkdirSync(join(c.dir, 'handoff'), { recursive: true });
  writeFileSync(path(c), `${JSON.stringify({ ...file(c), verified: { ...readVerified(c), ...more } }, null, 2)}\n`);
}

export type Connection = {
  id: 'crm' | 'marketing' | 'data' | 'jobs' | 'model' | 'webhook'; name: string; use: string;
  state: 'ready' | 'broken' | 'off'; label: string; /** Plain words on what is true now. */ detail: string; fix: string[];
  /** An install cannot start without it. */ required: boolean; credits?: { used: number; cap: number };
};

const proven = (on: string | undefined) => on ? `verified live on ${on}` : 'stand-in only';
/** Diagnoses read "problem. Fix: do this." The page shows the two halves apart. */
const split = (problems: string[]) => ({ detail: problems.map((p) => p.split(' Fix: ')[0]!).join(' '), fix: problems.map((p) => p.split(' Fix: ')[1] ?? '').filter(Boolean) });

export async function connections(c: Customer, crm: Crm | CrmError, sources: Sources | undefined, env: NodeJS.ProcessEnv = process.env): Promise<Connection[]> {
  const v = readVerified(c);
  const row = (id: Connection['id'], name: string, use: string, required: boolean, live: boolean, on: string | undefined, problems: string[], ready: string): Connection => ({
    id, name, use, required, label: live ? proven(on) : 'stand-in only', state: problems.length ? 'broken' : 'ready',
    ...(problems.length ? split(problems) : { detail: `${ready}${live && !on ? `. This connection has only been tested against a stand-in. To prove it on a test account: gtm verify ${c.id}` : ''}`, fix: [] }),
  });
  const list: Connection[] = [];
  const { adapter } = c.config.crm;
  const wanted = adapter !== 'local';
  const [crmName, crmOn] = adapter === 'salesforce' ? ['Salesforce', v.salesforce?.on] : ['HubSpot', v.hubspot?.on];
  const crmReady = adapter === 'salesforce' ? 'The sign-in, every mapped field and the marker field check out. Account notes are not read in this version' : 'The key, the scopes and every mapped field check out';
  list.push(crm instanceof CrmError ? row('crm', crmName, 'Reads accounts. Gets a task once a person approves', true, true, crmOn, [crm.message], '')
    : row('crm', wanted ? crmName : 'Sample CRM', 'Reads accounts. Gets a task once a person approves', true, wanted, crmOn, await crm.diagnose(), wanted ? crmReady : 'A file on this computer'));

  const m = sources?.marketing;
  const forWhat = 'Checks who has unsubscribed, before a draft and again before a CRM entry';
  list.push(m ? row('marketing', m.live ? 'HubSpot email preferences' : 'Sample unsubscribe list', forWhat, true, m.live, v.marketing?.on, await m.diagnose(), m.live ? 'It answers' : 'A file on this computer')
    : { id: 'marketing', name: 'Marketing automation', use: forWhat, required: false, state: 'off', label: 'stand-in only', detail: "Not connected. Only the CRM's own opt-out field is checked", fix: ['set sources.marketing to hubspot in customer.yaml'] });

  const d = sources?.data;
  const facts = 'Fills in company facts the CRM is missing, and finds job postings';
  const used = await d?.usage();
  list.push(d ? { ...row('data', d.live ? 'Apollo' : 'Sample company data', facts, false, d.live, v.apollo?.on, await d.diagnose(), d.live ? 'The key is set' : 'A file on this computer'), ...(used ? { credits: used } : {}) }
    : { id: 'data', name: 'Data provider', use: facts, required: false, state: 'off', label: 'stand-in only', detail: 'Not connected. A fact the CRM is missing stays unknown', fix: ['add sources.apollo in customer.yaml'] });

  const key = Boolean(env['ANTHROPIC_API_KEY']);
  list.push({ id: 'model', name: 'Claude', use: 'Writes drafts. It never sets a score or approves', required: false, state: key ? 'ready' : 'off', label: 'stand-in only', detail: key ? 'A key is set. Nothing has checked that it works' : "No key is set here. Drafts use each play's own wording unless you pass --writer", fix: [] });
  const secret = env['GTM_WEBHOOK_SECRET'];
  const weak = secret !== undefined && secret !== '' && secret.length < 24;
  list.push({ id: 'webhook', name: 'Signal webhook', use: 'Lets another tool push signals in. Each one must be signed', required: false, state: weak ? 'broken' : secret ? 'ready' : 'off', label: 'stand-in only', detail: weak ? 'GTM_WEBHOOK_SECRET is too short to be safe' : secret ? 'A signing secret is set' : 'No signing secret is set, so pushed signals are refused', fix: weak || !secret ? ['put a random string of 24 or more characters in .env as GTM_WEBHOOK_SECRET'] : [] });
  return list;
}

/** The job boards row. It reads settings and the record of past proofs, and makes no request. */
export async function jobsConnection(c: Customer, sources: Sources | undefined): Promise<Connection> {
  const use = 'Finds job postings on the boards a person mapped. Reads only';
  const config = c.config.sources.job_boards;
  const jobs = sources?.jobs;
  if (!jobs || !config) return { id: 'jobs', name: 'Job boards', use, required: false, state: 'off', label: 'stand-in only', detail: 'Not connected. Hiring news comes from the data provider, or from another tool through the webhook', fix: ['add sources.job_boards in customer.yaml'] };
  const problems = await jobs.diagnose();
  const used = [...new Set(Object.values(config.boards).map((b) => b.provider))];
  const proofs = readVerified(c).jobs ?? {};
  // Proven only when every provider this customer uses has answered live. The oldest proof is the one shown.
  const on = jobs.live && used.length > 0 && used.every((p) => proofs[p]) ? used.map((p) => proofs[p]!.on).sort()[0] : undefined;
  const label = jobs.live ? proven(on) : 'stand-in only';
  if (problems.length) return { id: 'jobs', name: 'Job boards', use, required: false, state: 'broken', label, ...split(problems) };
  const count = Object.keys(config.boards).length;
  const ready = jobs.live ? `${count} ${count === 1 ? 'account is' : 'accounts are'} mapped to ${[...new Set(used.map((p) => PROVIDER_NAME[p]))].join(', ')}` : 'A file on this computer';
  const unproven = jobs.live && !on ? `. This connection has only been tested against a stand-in. To prove it: gtm verify ${c.id} --source jobs` : '';
  const ashby = jobs.live && used.includes('ashby') ? '. Ashby reports when a posting was last published, so a re-published job can look new.' : '';
  return { id: 'jobs', name: 'Job boards', use, required: false, state: 'ready', label, detail: `${ready}${unproven}${ashby}`, fix: [] };
}

/** Every row the connections page and "gtm doctor" show. */
export async function everyConnection(c: Customer, crm: Crm | CrmError, sources: Sources | undefined, env: NodeJS.ProcessEnv = process.env): Promise<Connection[]> {
  const list = await connections(c, crm, sources, env);
  const after = list.findIndex((x) => x.id === 'data') + 1;
  return [...list.slice(0, after), await jobsConnection(c, sources), ...list.slice(after)];
}
