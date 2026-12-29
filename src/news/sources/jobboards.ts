// Public job boards: Greenhouse, Lever and Ashby. No key. One read per board, and nothing here can write.
// A person maps each account to its board in customer.yaml. The kit never guesses a board from a domain.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { Signal } from '../../fit/rules.ts';
import { SourceError, type JobBoards, type Posting } from './types.ts';

export const PROVIDERS = ['greenhouse', 'lever', 'lever_eu', 'ashby'] as const;
export type Provider = (typeof PROVIDERS)[number];
export const PROVIDER_NAME: Record<Provider, string> = { greenhouse: 'Greenhouse', lever: 'Lever', lever_eu: 'Lever', ashby: 'Ashby' };
export type JobBoardsConfig = { signal: string; titles: string[]; boards: Record<string, { provider: Provider; token: string; name: string }> };

const BASES: Record<Provider, string> = { greenhouse: 'https://boards-api.greenhouse.io', lever: 'https://api.lever.co', lever_eu: 'https://api.eu.lever.co', ashby: 'https://api.ashbyhq.com' };
const MAX_BYTES = 25 * 1024 * 1024;
const AGENT = 'gtm-install-kit (+https://github.com/aayushachopra/gtm-install-kit)';

// Only the fields this kit uses. Anything else a board sends is ignored.
const Greenhouse = z.looseObject({ jobs: z.array(z.looseObject({ id: z.number(), title: z.string(), absolute_url: z.string(), first_published: z.string().nullish(), content: z.string().nullish() })) });
const Lever = z.array(z.looseObject({ id: z.string(), text: z.string(), hostedUrl: z.string().nullish(), createdAt: z.number().nullish(), descriptionPlain: z.string().nullish() }));
const Ashby = z.looseObject({ jobs: z.array(z.looseObject({ id: z.string().nullish(), title: z.string(), jobUrl: z.string().nullish(), publishedAt: z.string().nullish(), isListed: z.boolean().nullish(), descriptionPlain: z.string().nullish() })) });

// Characters that show as nothing. A tab and a new line are ordinary.
const INVISIBLE = /[\p{Cf}\p{Co}\p{Cn}]|(?![\t\n])\p{Cc}/u;
const INVISIBLE_ALL = new RegExp(INVISIBLE.source, 'gu');
const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'", nbsp: ' ' };
/** Decoded once, on purpose: text that was encoded twice stays encoded once. */
const decode = (html: string) => html.replace(/&(lt|gt|amp|quot|#39|nbsp|#\d{1,7}|#x[0-9a-f]{1,6});/gi, (whole, name: string) => {
  const known = NAMED[name.toLowerCase()];
  if (known !== undefined) return known;
  const point = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
  return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
});
const tidy = (text: string) => text.replace(INVISIBLE_ALL, '').replace(/\s+/g, ' ').trim().slice(0, 20_000);
const fromHtml = (html: string) => tidy(decode(html).replace(/<[^>]*>/g, ' '));
const when = (value: string | number | null | undefined): string | null => {
  if (value === null || value === undefined || value === '') return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
};
const link = (url: string | null | undefined) => url?.startsWith('https://') ? url.slice(0, 500) : null;
const cleanId = (id: string) => id.replace(/[^\w.:-]/g, '').slice(0, 80);

type Item = { id: string | null; title: string; url: string | null | undefined; postedAt: string | null; text: string };
function toPostings(items: Item[]): Posting[] {
  // An item with no id cannot be told apart from the next one, so it is left out.
  return items.filter((i) => i.id && !INVISIBLE.test(i.title)).map((i) => ({ id: cleanId(i.id!), title: i.title, url: link(i.url), postedAt: i.postedAt, text: i.text }));
}

/** One signal for each company, however many jobs are open, so one hiring push makes one draft. */
function toSignal(postings: Posting[], domain: string, name: string, source: string, config: JobBoardsConfig, since: Date): Signal[] {
  const newest = postings.filter((p) => p.postedAt && new Date(p.postedAt) >= since && config.titles.some((t) => p.title.toLowerCase().includes(t.toLowerCase())))
    .sort((a, b) => Date.parse(b.postedAt!) - Date.parse(a.postedAt!))[0];
  if (!newest) return [];
  return [{
    id: newest.id, type: config.signal, domain, source, seen_at: newest.postedAt!,
    detail: `${name} is hiring for "${newest.title.replace(/\s+/g, ' ').trim().slice(0, 120)}"`, ...(newest.url ? { ref: newest.url } : {}),
  }];
}
const settings = (config: JobBoardsConfig, confirmed: string[]) => [
  ...(Object.keys(config.boards).length ? [] : ['No account is mapped to a job board. Fix: under sources.job_boards.boards in customer.yaml, add each domain with its provider, its board token and the company name.']),
  ...(confirmed.includes(config.signal) ? [] : [`sources.job_boards.signal is "${config.signal}", which is not a confirmed signal. Fix: use one of these in customer.yaml: ${confirmed.join(', ') || 'none is confirmed yet'}.`]),
];

export class LiveJobBoards implements JobBoards {
  readonly label = 'job boards'; readonly live = true;
  private readonly c: JobBoardsConfig; private readonly confirmed: string[]; private readonly bases: Record<Provider, string>;
  private readonly read = new Map<string, Promise<Posting[]>>();
  private readonly last = new Map<string, number>();
  constructor(config: JobBoardsConfig, confirmed: string[] = [], bases?: Partial<Record<Provider, string>>) { this.c = config; this.confirmed = confirmed; this.bases = { ...BASES, ...bases }; }

  private async get(provider: Provider, url: string, token: string): Promise<unknown> {
    const name = PROVIDER_NAME[provider];
    // No limit is published, so two requests to one host are kept apart.
    const { host } = new URL(url);
    const wait = (this.last.get(host) ?? 0) + 300 - Date.now();
    if (wait > 0) await sleep(wait);
    this.last.set(host, Date.now());
    let response: Response;
    try { response = await fetch(url, { headers: { accept: 'application/json', 'user-agent': AGENT }, signal: AbortSignal.timeout(20_000), redirect: 'error' }); } catch { throw new SourceError(`${name} did not answer`); }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const retry = response.headers.get('retry-after');
      // Never repeated here, and the answer's own text is never passed on.
      throw new SourceError(response.status === 404 ? `${name} has no board "${token}"` : response.status === 429 ? `${name}'s rate limit was reached${retry && /^\d+$/.test(retry) ? `. It asks for ${retry} seconds` : ''}` : `${name} answered ${response.status}`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const chunk of response.body ?? []) {
        size += chunk.byteLength;
        if (size > MAX_BYTES) throw new SourceError('the board sent more than this kit will read');
        chunks.push(chunk);
      }
    } catch (error) { if (error instanceof SourceError) throw error; throw new SourceError(`${name} did not answer`); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new SourceError(`${name} answered in a shape this kit does not know`); }
  }

  private async fetchBoard(provider: Provider, token: string): Promise<Posting[]> {
    const base = this.bases[provider];
    const t = encodeURIComponent(token);
    const unknown = new SourceError(`${PROVIDER_NAME[provider]} answered in a shape this kit does not know`);
    if (provider === 'greenhouse') {
      const parsed = Greenhouse.safeParse(await this.get(provider, `${base}/v1/boards/${t}/jobs?content=true`, token));
      if (!parsed.success) throw unknown;
      // first_published only. updated_at changes on any edit, and would make an old job look like news.
      return toPostings(parsed.data.jobs.map((j) => ({ id: `gh-${token}-${j.id}`, title: j.title, url: j.absolute_url, postedAt: when(j.first_published), text: fromHtml(j.content ?? '') })));
    }
    if (provider === 'ashby') {
      const parsed = Ashby.safeParse(await this.get(provider, `${base}/posting-api/job-board/${t}`, token));
      if (!parsed.success) throw unknown;
      return toPostings(parsed.data.jobs.filter((j) => j.isListed !== false).map((j) => ({
        id: j.id ? `ashby-${j.id}` : j.jobUrl ? `ashby-${createHash('sha256').update(j.jobUrl).digest('hex').slice(0, 24)}` : null,
        title: j.title, url: j.jobUrl, postedAt: when(j.publishedAt), text: tidy(j.descriptionPlain ?? ''),
      })));
    }
    const items: Item[] = [];
    for (let page = 0; page < 5; page++) {
      const parsed = Lever.safeParse(await this.get(provider, `${base}/v0/postings/${t}?mode=json&skip=${page * 100}&limit=100`, token));
      if (!parsed.success) throw unknown;
      items.push(...parsed.data.map((j) => ({ id: `lever-${j.id}`, title: j.text, url: j.hostedUrl, postedAt: when(j.createdAt), text: tidy(j.descriptionPlain ?? '') })));
      if (parsed.data.length < 100) break;
    }
    return toPostings(items);
  }

  /** Every posting on one board. Asked once for each board, whatever the answer was. */
  board(provider: Provider, token: string): Promise<Posting[]> {
    const key = `${provider}:${token}`;
    let asked = this.read.get(key);
    if (!asked) { asked = this.fetchBoard(provider, token); this.read.set(key, asked); }
    return asked;
  }
  async postings(domain: string) { const b = this.c.boards[domain]; return b ? this.board(b.provider, b.token) : null; }
  async signals(domain: string, since: Date) {
    const b = this.c.boards[domain];
    return b ? toSignal(await this.board(b.provider, b.token), domain, b.name, `${PROVIDER_NAME[b.provider]} job board`, this.c, since) : [];
  }
  /** Looks at settings only. A real request is left to "gtm verify". */
  async diagnose() { return settings(this.c, this.confirmed); }
}

const SampleFile = z.object({ boards: z.record(z.string(), z.array(z.object({ id: z.string(), title: z.string(), url: z.string(), days_ago: z.number(), text: z.string() }))) });

/** The stand-in: made-up postings in a file. */
export class SampleJobBoards implements JobBoards {
  readonly label = 'sample job postings (a file on this computer)'; readonly live = false;
  private readonly path: string; private readonly c: JobBoardsConfig; private readonly confirmed: string[]; private readonly now: () => Date;
  constructor(customerDir: string, config: JobBoardsConfig, confirmed: string[], now: () => Date) { this.path = join(customerDir, 'samples/jobboards.json'); this.c = config; this.confirmed = confirmed; this.now = now; }
  private find(domain: string): Posting[] {
    if (!existsSync(this.path)) throw new SourceError('samples/jobboards.json is missing');
    const parsed = SampleFile.safeParse(JSON.parse(readFileSync(this.path, 'utf8')));
    if (!parsed.success) throw new SourceError(`samples/jobboards.json is not valid: ${z.prettifyError(parsed.error)}`);
    return toPostings((parsed.data.boards[domain] ?? []).map((p) => ({ id: p.id, title: p.title, url: p.url, postedAt: new Date(this.now().getTime() - p.days_ago * 86_400_000).toISOString(), text: tidy(p.text) })));
  }
  async postings(domain: string) { return this.c.boards[domain] ? this.find(domain) : null; }
  async signals(domain: string, since: Date) {
    const b = this.c.boards[domain];
    return b ? toSignal(this.find(domain), domain, b.name, 'Sample job board', this.c, since) : [];
  }
  async diagnose() { return [...(existsSync(this.path) ? [] : ['samples/jobboards.json is missing. Fix: add it, or remove sources.job_boards from customer.yaml.']), ...settings(this.c, this.confirmed)]; }
}
