// A local stand-in that follows each board's documented answers. It is not proof that the live services behave the same.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { everyConnection, jobsConnection, readVerified } from '../../src/setup/connections.ts';
import { setPaused } from '../../src/workflow/pause.ts';
import { runSignal } from '../../src/workflow/run.ts';
import { pull } from '../../src/news/pull.ts';
import { LiveJobBoards, SampleJobBoards, type JobBoardsConfig, type Provider } from '../../src/news/sources/jobboards.ts';
import { verifyJobBoards } from '../../src/setup/verify.ts';
import { kitFor, temp } from '../helpers.ts';

let calls: string[] = []; let status = 200; let raw: string | Buffer | null = null;
let greenhouse: object[] = []; let lever: object[] = []; let ashby: object[] = [];
const server = createServer((req, res) => {
  calls.push(`${req.method} ${req.url}`);
  const url = new URL(req.url!, 'http://x');
  const skip = Number(url.searchParams.get('skip') ?? 0);
  const body = url.pathname.startsWith('/v1/boards/') ? { jobs: greenhouse, meta: { total: greenhouse.length } } : url.pathname.startsWith('/v0/postings/') ? lever.slice(skip, skip + 100) : { jobs: ashby, apiVersion: '1' };
  res.writeHead(status, { 'content-type': 'application/json', 'retry-after': '30' }).end(status !== 200 ? JSON.stringify({ error: 'private detail' }) : raw ?? JSON.stringify(body));
});
beforeAll(() => new Promise<void>((r) => server.listen(0, '127.0.0.1', r)));
afterAll(() => { server.close(); server.closeAllConnections(); });
beforeEach(() => { calls = []; status = 200; raw = null; greenhouse = []; lever = []; ashby = []; });

const day = (n: number) => new Date(Date.now() - n * 86_400_000);
const config: JobBoardsConfig = { signal: 'hiring_inspectors', titles: ['inspector'], boards: {
  'gh.example': { provider: 'greenhouse', token: 'acme', name: 'Acme Testing' },
  'lever.example': { provider: 'lever', token: 'bolt', name: 'Bolt Labs' },
  'eu.example': { provider: 'lever_eu', token: 'bolt-eu', name: 'Bolt Europe' },
  'ashby.example': { provider: 'ashby', token: 'Cedar', name: 'Cedar Works' },
} };
const bases = (): Record<Provider, string> => { const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; return { greenhouse: at, lever: at, lever_eu: at, ashby: at }; };
const boards = (c = config) => new LiveJobBoards(c, ['hiring_inspectors'], bases());
const failure = async (domain = 'gh.example') => (await boards().postings(domain).catch((e: Error) => e) as Error).message;

describe('Greenhouse', () => {
  it('reads a board and makes one signal from the newest matching job', async () => {
    greenhouse = [
      { id: 11, title: 'Field Inspector', absolute_url: 'https://boards.example/acme/11', first_published: '2026-12-20T09:00:00-05:00', updated_at: day(0).toISOString(), content: '&lt;p&gt;You will file reports.&lt;/p&gt;' },
      { id: 12, title: 'Lead Inspector', absolute_url: 'https://boards.example/acme/12', first_published: day(3).toISOString(), content: 'Newer' },
      { id: 13, title: 'Accountant', absolute_url: 'https://boards.example/acme/13', first_published: day(1).toISOString() },
    ];
    const b = boards();
    expect(await b.postings('gh.example')).toMatchObject([{ id: 'gh-acme-11', title: 'Field Inspector', url: 'https://boards.example/acme/11', postedAt: '2026-12-20T14:00:00.000Z', text: 'You will file reports.' }, { id: 'gh-acme-12' }, { id: 'gh-acme-13', text: '' }]);
    expect(await b.signals('gh.example', day(45))).toEqual([{ id: 'gh-acme-12', type: 'hiring_inspectors', domain: 'gh.example', source: 'Greenhouse job board', seen_at: (greenhouse[1] as { first_published: string }).first_published, detail: 'Acme Testing is hiring for "Lead Inspector"', ref: 'https://boards.example/acme/12' }]);
    expect(calls).toEqual(['GET /v1/boards/acme/jobs?content=true']);
  });
  it('a job with only an edit date makes no signal, because an edit is not news', async () => {
    greenhouse = [{ id: 1, title: 'Inspector', absolute_url: 'https://boards.example/acme/1', updated_at: day(1).toISOString() }, { id: 2, title: 'Inspector', absolute_url: 'https://boards.example/acme/2', first_published: null, updated_at: day(1).toISOString() }, { id: 3, title: 'Inspector', absolute_url: 'https://boards.example/acme/3', first_published: 'not a date' }];
    const b = boards();
    expect((await b.postings('gh.example'))!.map((p) => p.postedAt)).toEqual([null, null, null]);
    expect(await b.signals('gh.example', day(45))).toEqual([]);
  });
  it('decodes entities once, strips tags, and removes characters nobody can see', async () => {
    greenhouse = [
      { id: 1, title: 'Inspector', absolute_url: 'http://not-secure.example/1', first_published: day(2).toISOString(), content: '&lt;h2&gt;About&nbsp;us&lt;/h2&gt;&lt;p&gt;R&amp;amp;D &amp;quot;crews&amp;quot; in Utah &#38; Idaho&#x2e;\u200b It&#39;s  field\twork.&lt;/p&gt;&lt;script&gt;x&lt;/script&gt;' },
      { id: 2, title: 'Insp\u200bector', absolute_url: 'https://boards.example/acme/2', first_published: day(1).toISOString() },
    ];
    const found = (await boards().postings('gh.example'))!;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ url: null, text: 'About us R&amp;D &quot;crews&quot; in Utah & Idaho. It\'s field work. x' });
  });
  it('cuts long text at 20,000 characters', async () => {
    greenhouse = [{ id: 1, title: 'Inspector', absolute_url: 'https://boards.example/acme/1', content: 'word '.repeat(9000) }];
    expect((await boards().postings('gh.example'))![0]!.text).toHaveLength(20_000);
  });
});

describe('Lever', () => {
  it('reads a board, on either host, and dates a job from createdAt', async () => {
    const created = day(5);
    lever = [{ id: 'a-1', text: 'Crane Inspector', hostedUrl: 'https://jobs.example/bolt/a-1', createdAt: created.getTime(), descriptionPlain: 'Inspect  cranes.\nTravel.' }, { id: 'a-2', text: 'Inspector', descriptionPlain: 'No date' }];
    const b = boards();
    expect(await b.postings('lever.example')).toEqual([{ id: 'lever-a-1', title: 'Crane Inspector', url: 'https://jobs.example/bolt/a-1', postedAt: created.toISOString(), text: 'Inspect cranes. Travel.' }, { id: 'lever-a-2', title: 'Inspector', url: null, postedAt: null, text: 'No date' }]);
    expect(await b.signals('lever.example', day(45))).toMatchObject([{ id: 'lever-a-1', source: 'Lever job board', detail: 'Bolt Labs is hiring for "Crane Inspector"' }]);
    expect(await b.signals('eu.example', day(45))).toMatchObject([{ source: 'Lever job board', detail: 'Bolt Europe is hiring for "Crane Inspector"' }]);
    expect(calls).toEqual(['GET /v0/postings/bolt?mode=json&skip=0&limit=100', 'GET /v0/postings/bolt-eu?mode=json&skip=0&limit=100']);
  });
  it('pages until a short page, and stops', async () => {
    lever = Array.from({ length: 230 }, (_, i) => ({ id: `j${i}`, text: 'Inspector', createdAt: day(i + 1).getTime() }));
    expect(await boards().postings('lever.example')).toHaveLength(230);
    expect(calls.map((c) => c.match(/skip=(\d+)/)![1])).toEqual(['0', '100', '200']);
  });
  it('never asks for more than five pages', async () => {
    lever = Array.from({ length: 900 }, (_, i) => ({ id: `j${i}`, text: 'Inspector' }));
    expect(await boards().postings('lever.example')).toHaveLength(500);
    expect(calls).toHaveLength(5);
  });
});

describe('Ashby', () => {
  it('reads a board, skips unlisted jobs, and gives a job with no id a stable one', async () => {
    ashby = [
      { id: 'u-1', title: 'Site Inspector', jobUrl: 'https://jobs.example/cedar/u-1', publishedAt: day(4).toISOString(), isListed: true, descriptionPlain: 'Inspect sites.' },
      { id: 'u-2', title: 'Secret Inspector', jobUrl: 'https://jobs.example/cedar/u-2', publishedAt: day(1).toISOString(), isListed: false },
      { title: 'Senior Inspector', jobUrl: 'https://jobs.example/cedar/no-id', publishedAt: day(9).toISOString() },
      { title: 'No id and no link', publishedAt: day(1).toISOString() },
    ];
    const hashed = `ashby-${createHash('sha256').update('https://jobs.example/cedar/no-id').digest('hex').slice(0, 24)}`;
    expect((await boards().postings('ashby.example'))!.map((p) => p.id)).toEqual(['ashby-u-1', hashed]);
    expect((await boards().postings('ashby.example'))!.map((p) => p.id)).toEqual(['ashby-u-1', hashed]);
    expect(await boards().signals('ashby.example', day(45))).toMatchObject([{ id: 'ashby-u-1', source: 'Ashby job board', detail: 'Cedar Works is hiring for "Site Inspector"', ref: 'https://jobs.example/cedar/u-1' }]);
    expect(calls[0]).toBe('GET /posting-api/job-board/Cedar');
  });
});

describe('when a board does not answer as expected', () => {
  it('says which board is missing', async () => { status = 404; expect(await failure()).toBe('Greenhouse has no board "acme"'); });
  it('passes on how long a rate limit asks for', async () => { status = 429; expect(await failure('lever.example')).toBe("Lever's rate limit was reached. It asks for 30 seconds"); });
  it('reports any other status by its number', async () => { status = 500; expect(await failure('ashby.example')).toBe('Ashby answered 500'); });
  it('refuses a body that is not JSON', async () => { raw = '<html>private detail</html>'; expect(await failure()).toBe('Greenhouse answered in a shape this kit does not know'); });
  it('refuses a shape it does not know', async () => {
    raw = JSON.stringify({ jobs: [{ id: 'private detail', title: 7 }] }); expect(await failure()).toBe('Greenhouse answered in a shape this kit does not know');
    raw = JSON.stringify({ postings: 'private detail' }); expect(await failure('lever.example')).toBe('Lever answered in a shape this kit does not know');
    raw = JSON.stringify(['private detail']); expect(await failure('ashby.example')).toBe('Ashby answered in a shape this kit does not know');
  });
  it('never repeats a request, and never repeats what the board said', async () => {
    for (const s of [404, 429, 500]) { status = s; calls = []; expect(await failure()).not.toMatch(/private detail/); expect(calls).toHaveLength(1); }
  });
  it('stops reading a body larger than 25 MB', async () => {
    raw = Buffer.concat([Buffer.from('{"jobs":[],"pad":"'), Buffer.alloc(26 * 1024 * 1024, 'a'), Buffer.from('"}')]);
    expect(await failure()).toBe('the board sent more than this kit will read');
  });
  it('asks each board once, however often it is used, even after a failure', async () => {
    greenhouse = [{ id: 1, title: 'Inspector', absolute_url: 'https://boards.example/acme/1', first_published: day(1).toISOString() }];
    const b = boards();
    await b.postings('gh.example'); await b.signals('gh.example', day(45)); await b.postings('gh.example');
    expect(calls).toHaveLength(1);
    status = 500; const broken = boards();
    await expect(broken.postings('gh.example')).rejects.toThrow('answered 500'); await expect(broken.signals('gh.example', day(45))).rejects.toThrow('answered 500');
    expect(calls).toHaveLength(2);
  });
  it('knows nothing about a domain nobody mapped, and makes no request for it', async () => {
    const b = boards();
    expect(await b.postings('unmapped.example')).toBeNull(); expect(await b.signals('unmapped.example', day(45))).toEqual([]);
    expect(calls).toEqual([]);
  });
  it('checks settings without making a request', async () => {
    expect(await boards().diagnose()).toEqual([]);
    const problems = await new LiveJobBoards({ ...config, signal: 'made_up', boards: {} }, ['hiring_inspectors'], bases()).diagnose();
    expect(problems).toHaveLength(2); for (const p of problems) expect(p).toContain(' Fix: ');
    expect(calls).toEqual([]);
  });
});

describe('sample job boards', () => {
  it('reads made-up postings from the customer folder, dated from today', async () => {
    const { kit } = kitFor();
    const jobs = kit.sources!.jobs!;
    expect(jobs).toBeInstanceOf(SampleJobBoards); expect(jobs.live).toBe(false);
    expect(await jobs.signals('larkspurenv.example', new Date(kit.now().getTime() - 45 * 86_400_000))).toMatchObject([{ id: 'jb-lark-1', type: 'hiring_inspectors', source: 'Sample job board', detail: 'Larkspur Environmental is hiring for "Senior Field Inspector"' }]);
    expect((await jobs.postings('rivertest.example'))!.map((p) => p.title)).toEqual(['Field Technician', 'Lab Analyst']);
    expect(await jobs.postings('deltaenv.example')).toBeNull();
    expect(await jobs.diagnose()).toEqual([]);
  });
});

describe('gtm pull with job boards', () => {
  it('asks the job board first, and the data provider only about accounts with no board', async () => {
    greenhouse = [{ id: 5, title: 'Field Inspector', absolute_url: 'https://boards.example/acme/5', first_published: day(2).toISOString() }];
    const { kit } = kitFor();
    const customer = kit.customer(); const asked: string[] = [];
    customer.config.sources.job_boards = { adapter: 'live', signal: 'hiring_inspectors', titles: ['inspector'], fact_days: 180, boards: { 'larkspurenv.example': { provider: 'greenhouse', token: 'acme', name: 'Larkspur Environmental' } } };
    kit.customer = () => customer;
    kit.sources = { marketing: null, jobs: new LiveJobBoards(customer.config.sources.job_boards, ['hiring_inspectors'], bases()), data: { label: 'test data', live: false, enrich: async () => null, signals: async (d) => { asked.push(d); return []; }, usage: async () => null, diagnose: async () => [] } };
    const p = await pull(kit);
    expect(p.ran.map((r) => [r.signal.id, r.signal.source])).toEqual([['gh-acme-5', 'Greenhouse job board']]);
    expect(asked).toEqual(['ironbridgetesting.example', 'deltaenv.example']);
    expect(p.quiet).toEqual(['ironbridgetesting.example', 'deltaenv.example']);
    expect(calls).toEqual(['GET /v1/boards/acme/jobs?content=true']);
  });
  it('works with job boards alone, and says which accounts have no board', async () => {
    const { kit } = kitFor(); kit.sources = { marketing: null, data: null, jobs: kit.sources!.jobs! };
    const p = await pull(kit);
    expect(p.ran.map((r) => r.signal.id)).toEqual(['jb-lark-1', 'jb-iron-1']);
    expect(p.problems).toEqual(['deltaenv.example: no job board is mapped for it, and no data provider is connected']);
  });
  it('news another tool sent in during a pause is worked by the next pull, and only then counts as seen', async () => {
    const { kit } = kitFor(); kit.sources = { marketing: null, data: null, jobs: kit.sources!.jobs! };
    const [posting] = await kit.sources.jobs!.signals('larkspurenv.example', new Date(kit.now().getTime() - 45 * 86_400_000));
    setPaused(kit, true, 'Maya Torres', 'checking');
    expect(await runSignal(kit, posting!)).toMatchObject({ ok: false, code: 'PAUSED' });
    expect((await pull(kit)).ended).toBe('paused by Maya Torres');
    setPaused(kit, false, 'Maya Torres', '');
    const first = await pull(kit);
    const lark = first.ran.find((r) => r.signal.id === 'jb-lark-1');
    expect(lark).toBeDefined();
    expect(lark!.outcome).not.toMatchObject({ code: 'PAUSED' });
    expect(first.seen).toEqual([]);
    expect(kit.store.runsFor('jb-lark-1')).toHaveLength(2);
    const second = await pull(kit);
    expect(second.seen.map((x) => x.id)).toContain('jb-lark-1');
    expect(second.ran).toEqual([]);
  });
  it('a board that fails is one problem, and the rest still run', async () => {
    const { kit } = kitFor(); const real = kit.sources!.jobs!;
    kit.sources = { ...kit.sources!, jobs: { ...real, label: real.label, live: false, postings: (d) => real.postings(d), diagnose: () => real.diagnose(), signals: async (d, since) => { if (d === 'larkspurenv.example') throw new (await import('../../src/news/sources/types.ts')).SourceError('Greenhouse answered 500'); return real.signals(d, since); } } };
    const p = await pull(kit);
    expect(p.problems).toEqual(['larkspurenv.example: Greenhouse answered 500']); expect(p.ran).toHaveLength(1);
  });
  it('refuses to start when nothing can find job postings', async () => {
    const { kit } = kitFor(); kit.sources = { marketing: null, data: null, jobs: null };
    await expect(pull(kit)).rejects.toThrow('Add sources.job_boards to customer.yaml, or sources.apollo with hiring');
  });
});

describe('gtm verify --source jobs', () => {
  const customer = () => { const { kit } = kitFor(); const c = kit.customer(); c.dir = temp('gtm-jobs-'); return { c, kit }; };
  it('records each provider that answered with a dated posting, and keeps no posting text', async () => {
    greenhouse = [{ id: 1, title: 'Inspector', absolute_url: 'https://boards.example/acme/1', first_published: day(2).toISOString(), content: 'secret text' }, { id: 2, title: 'Other', absolute_url: 'https://boards.example/acme/2' }];
    lever = [{ id: 'x', text: 'Inspector', createdAt: day(3).getTime() }];
    const { c } = customer(); const said: string[] = [];
    await verifyJobBoards(c, [{ provider: 'greenhouse', token: 'acme' }, { provider: 'lever', token: 'bolt' }], new Date('2026-12-28T10:00:00Z'), (l) => said.push(l), bases());
    expect(said).toEqual(['Greenhouse job board: verified live on 2026-12-28. 2 postings read, 1 with a publish date', 'Lever job board: verified live on 2026-12-28. 1 postings read, 1 with a publish date']);
    expect(readVerified(c)).toEqual({ jobs: { greenhouse: { on: '2026-12-28', postings: 2, dated: 1 }, lever: { on: '2026-12-28', postings: 1, dated: 1 } } });
    expect(JSON.stringify(readVerified(c))).not.toContain('secret');
  });
  it('saves nothing when no posting has a date, when the board is empty, or when it fails', async () => {
    greenhouse = [{ id: 1, title: 'Inspector', absolute_url: 'https://boards.example/acme/1', updated_at: day(1).toISOString() }];
    const { c } = customer(); const said: string[] = [];
    await verifyJobBoards(c, [{ provider: 'greenhouse', token: 'acme' }, { provider: 'ashby', token: 'Cedar' }], new Date(), (l) => said.push(l), bases());
    status = 404; await verifyJobBoards(c, [{ provider: 'lever', token: 'gone' }], new Date(), (l) => said.push(l), bases());
    expect(said).toEqual(['Greenhouse job board: not verified. It sent 1 postings and none had a publish date', 'Ashby job board: not verified. The board "Cedar" has no postings to read', 'Lever job board: not verified. Lever has no board "gone"']);
    expect(readVerified(c)).toEqual({});
  });
});

describe('the job boards connection', () => {
  it('is a stand-in until every provider in use has been proven live', async () => {
    const { kit } = kitFor(); const c = kit.customer(); c.dir = temp('gtm-jobs-');
    expect(await jobsConnection(c, kit.sources)).toMatchObject({ id: 'jobs', name: 'Job boards', state: 'ready', label: 'stand-in only', detail: 'A file on this computer' });
    c.config.sources.job_boards = { ...c.config.sources.job_boards!, adapter: 'live', boards: { 'a.example': { provider: 'greenhouse', token: 'acme', name: 'Acme' }, 'b.example': { provider: 'ashby', token: 'Cedar', name: 'Cedar' } } };
    const sources = { marketing: null, data: null, jobs: boards(c.config.sources.job_boards) };
    expect(await jobsConnection(c, sources)).toMatchObject({ state: 'ready', label: 'stand-in only', required: false });
    greenhouse = [{ id: 1, title: 'Inspector', absolute_url: 'https://boards.example/acme/1', first_published: day(2).toISOString() }];
    await verifyJobBoards(c, [{ provider: 'greenhouse', token: 'acme' }], new Date('2026-12-20T10:00:00Z'), () => {}, bases());
    expect((await jobsConnection(c, sources)).label).toBe('stand-in only');
    ashby = [{ id: 'u', title: 'Inspector', publishedAt: day(2).toISOString() }];
    await verifyJobBoards(c, [{ provider: 'ashby', token: 'Cedar' }], new Date('2026-12-28T10:00:00Z'), () => {}, bases());
    const row = await jobsConnection(c, sources);
    expect(row.label).toBe('verified live on 2026-12-20');
    expect(row.detail).toMatch(/Ashby reports when a posting was last published, so a re-published job can look new\.$/);
    // A proof on file does not make a sample adapter live.
    expect((await jobsConnection(c, { marketing: null, data: null, jobs: { ...sources.jobs, live: false, label: 'sample', postings: async () => null, signals: async () => [], diagnose: async () => [] } })).label).toBe('stand-in only');
  });
  it('is shown with the others, with one of the two labels, and is off when not set up', async () => {
    const { kit } = kitFor();
    const all = await everyConnection(kit.customer(), kit.crm, kit.sources, {});
    expect(all.map((c) => c.id)).toEqual(['crm', 'marketing', 'data', 'jobs', 'model', 'webhook']);
    for (const c of all) expect(c.label).toMatch(/^(stand-in only|verified live on \d{4}-\d\d-\d\d)$/);
    expect(all[3]).toMatchObject({ state: 'ready', label: 'stand-in only', use: 'Finds job postings on the boards a person mapped. Reads only' });
    expect(await jobsConnection(kit.customer(), { marketing: null, data: null })).toMatchObject({ state: 'off', label: 'stand-in only' });
  });
});
