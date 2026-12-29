// Apollo: company facts the CRM does not have, and job postings as buying signals.
// Two documented reads, each counted against a daily cap before it is made.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Facts, Scalar, Signal } from '../../fit/rules.ts';
import { SourceError, type Budget, type DataProvider } from './types.ts';

export type ApolloConfig = { fields: Record<string, string>; hiring?: { signal: string; titles: string[] } };
const Organization = z.looseObject({ id: z.string(), name: z.string() });
type Organization = z.infer<typeof Organization>;
const Posting = z.object({ id: z.string(), title: z.string(), url: z.string().nullish(), posted_at: z.string().nullish() });
type Posting = z.infer<typeof Posting>;

/** Only fields the customer mapped, and only plain values. A blank is unknown. */
function toFacts(o: Organization, fields: Record<string, string>): Facts {
  return Object.fromEntries(Object.entries(fields).flatMap(([fact, field]) => { const v = o[field]; return typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v) ? [[fact, v as Scalar]] : []; }));
}
/** One signal for each company, however many jobs are open, so one hiring push makes one draft. */
function toSignals(o: { name: string }, domain: string, postings: Posting[], config: ApolloConfig, since: Date): Signal[] {
  if (!config.hiring) return [];
  const { signal, titles } = config.hiring;
  const fits = postings.filter((p) => p.posted_at && !Number.isNaN(Date.parse(p.posted_at)) && new Date(p.posted_at) >= since && titles.some((t) => p.title.toLowerCase().includes(t.toLowerCase())))
    .sort((a, b) => Date.parse(b.posted_at!) - Date.parse(a.posted_at!));
  const newest = fits[0];
  if (!newest) return [];
  return [{
    id: `apollo-${newest.id}`.replace(/[^\w.:-]/g, '').slice(0, 80), type: signal, domain, source: 'Apollo job postings', seen_at: new Date(newest.posted_at!).toISOString(),
    detail: `${o.name} is hiring for "${newest.title.replace(/\s+/g, ' ').trim().slice(0, 120)}"`, ...(newest.url?.startsWith('https://') ? { ref: newest.url.slice(0, 500) } : {}),
  }];
}

export class Apollo implements DataProvider {
  readonly label = 'Apollo'; readonly live = true;
  private readonly c: ApolloConfig; private readonly budget: Budget; private readonly key: string | undefined; private readonly base: string;
  private readonly known = new Map<string, Organization | null>();
  constructor(config: ApolloConfig, budget: Budget, key: string | undefined, base = 'https://api.apollo.io') { this.c = config; this.budget = budget; this.key = key; this.base = base; }

  private async read(path: string, what: string): Promise<unknown> {
    if (!this.key) throw new SourceError('APOLLO_API_KEY is not set');
    if (this.budget.used() + 1 > this.budget.cap) throw new SourceError(`today's limit of ${this.budget.cap} Apollo credits is used, so it was not asked`, true);
    // Counted before the call. A lost answer may still have been charged.
    this.budget.spend(1, what);
    let response: Response;
    try { response = await fetch(`${this.base}/api/v1${path}`, { headers: { 'x-api-key': this.key, accept: 'application/json' }, signal: AbortSignal.timeout(15_000), redirect: 'error' }); } catch { throw new SourceError('Apollo did not answer'); }
    if (response.ok) { try { return await response.json(); } catch { throw new SourceError('Apollo sent an unreadable answer'); } }
    // Not repeated here, because each try can cost a credit. The next pull will ask again.
    const wait = response.headers.get('retry-after');
    throw new SourceError(response.status === 429 ? `Apollo's rate limit was reached${wait && /^\d+$/.test(wait) ? `. It asks for ${wait} seconds` : ''}` : response.status === 401 ? 'the Apollo key is wrong' : response.status === 403 ? 'the Apollo plan or key does not allow this request' : `Apollo answered ${response.status}`);
  }
  private async organization(domain: string): Promise<Organization | null> {
    const had = this.known.get(domain);
    if (had !== undefined) return had;
    const parsed = z.object({ organization: Organization.nullish() }).safeParse(await this.read(`/organizations/enrich?domain=${encodeURIComponent(domain)}`, `company facts for ${domain}`));
    if (!parsed.success) throw new SourceError('Apollo answered in a shape this kit does not know');
    const found = parsed.data.organization ?? null;
    this.known.set(domain, found);
    return found;
  }
  async enrich(domain: string) { const o = await this.organization(domain); return o && { facts: toFacts(o, this.c.fields), ref: `Apollo company ${o.id}` }; }
  async signals(domain: string, since: Date) {
    if (!this.c.hiring) return [];
    const o = await this.organization(domain);
    if (!o) return [];
    const parsed = z.object({ organization_job_postings: z.array(Posting) }).safeParse(await this.read(`/organizations/${encodeURIComponent(o.id)}/job_postings?page=1&per_page=100`, `job postings for ${domain}`));
    if (!parsed.success) throw new SourceError('Apollo answered in a shape this kit does not know');
    return toSignals(o, domain, parsed.data.organization_job_postings, this.c, since);
  }
  async usage() { return { used: this.budget.used(), cap: this.budget.cap }; }
  /** Looks at settings only. A real question would cost a credit, so that is left to "gtm verify". */
  async diagnose() {
    if (!this.key) return ['APOLLO_API_KEY is not set. Fix: add it to .env, or set sources.apollo.adapter to sample.'];
    return this.budget.used() >= this.budget.cap ? [`Today's limit of ${this.budget.cap} credits is used. Fix: wait until tomorrow, or raise daily_credit_cap in customer.yaml.`] : [];
  }
}

/** The stand-in: made-up companies in the same shape Apollo returns. */
export class SampleApollo implements DataProvider {
  readonly label = 'sample company data (a file on this computer)'; readonly live = false;
  private readonly path: string; private readonly c: ApolloConfig; private readonly now: () => Date;
  constructor(customerDir: string, config: ApolloConfig, now: () => Date) { this.path = join(customerDir, 'samples/apollo.json'); this.c = config; this.now = now; }
  private find(domain: string) {
    if (!existsSync(this.path)) throw new SourceError('samples/apollo.json is missing');
    const parsed = z.object({ organizations: z.array(z.looseObject({ id: z.string(), name: z.string(), primary_domain: z.string(), job_postings: z.array(z.object({ id: z.string(), title: z.string(), url: z.string(), days_ago: z.number() })).default([]) })) }).safeParse(JSON.parse(readFileSync(this.path, 'utf8')));
    if (!parsed.success) throw new SourceError(`samples/apollo.json is not valid: ${z.prettifyError(parsed.error)}`);
    return parsed.data.organizations.find((o) => o.primary_domain === domain) ?? null;
  }
  async enrich(domain: string) { const o = this.find(domain); return o && { facts: toFacts(o, this.c.fields), ref: `sample company ${o.id}` }; }
  async signals(domain: string, since: Date) {
    const o = this.find(domain);
    return o ? toSignals(o, domain, o.job_postings.map((p) => ({ ...p, posted_at: new Date(this.now().getTime() - p.days_ago * 86_400_000).toISOString() })), this.c, since).map((s) => ({ ...s, source: 'Sample job postings' })) : [];
  }
  async usage() { return null; }
  async diagnose() { return existsSync(this.path) ? [] : ['samples/apollo.json is missing. Fix: add it, or remove sources.apollo from customer.yaml.']; }
}
