// The sales method a play can carry: what an email must cite, who holds the budget, and the seller's next steps.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CrmWrite } from '../../src/crm/types.ts';
import { checkDraft, evidenceFor, templateWriter } from '../../src/drafting/draft.ts';
import { approve, edit } from '../../src/workflow/approval.ts';
import type { Kit } from '../../src/workflow/kit.ts';
import { afterEmail } from '../../src/workflow/message.ts';
import { runSignal } from '../../src/workflow/run.ts';
import { plan } from '../../src/fit/policy.ts';
import { loadCustomer, type Play } from '../../src/fit/rules.ts';
import { hash } from '../../src/workflow/store.ts';
import { webServer } from '../../src/screens/web.ts';
import { copy, kitFor } from '../helpers.ts';

const ELI = 'Eli Brandt';
/** Every play changed the same way, as if plays.yaml said so. */
function withPlays(kit: Kit, change: (p: Play) => Play): void {
  const customer = kit.customer(); const changed = { ...customer, plays: customer.plays.map(change) };
  kit.customer = () => changed;
}
const bare = (p: Play): Play => ({ ...p, must_cite: [], budget_owner: [], follow_up: [] });
function written(kit: Kit): CrmWrite[] {
  const seen: CrmWrite[] = []; const real = kit.crm.write.bind(kit.crm);
  kit.crm.write = async (w) => { seen.push(w); return real(w); };
  return seen;
}
async function drafted(kit: Kit, signal: ReturnType<ReturnType<typeof kitFor>['signal']>) {
  const r = await runSignal(kit, signal); if (!r.ok) throw new Error(r.detail);
  return { runId: r.runId, draft: kit.store.latestDraft(r.runId)! };
}

describe('a play with none of the three fields', () => {
  it('makes the same payload, with the same hash, as before', async () => {
    const { kit, signal } = kitFor(); withPlays(kit, bare);
    const { draft } = await drafted(kit, signal('F01')); const p = draft.payload;
    expect(Object.keys(p)).toEqual(['company', 'contact', 'play', 'writes', 'subject', 'lines', 'evidence']);
    expect(draft.payload_hash).toBe(hash({ company: p.company, contact: p.contact, play: p.play, writes: p.writes, subject: p.subject, lines: p.lines, evidence: p.evidence }));
  });
  it('writes the same task as before', async () => {
    const { kit, signal } = kitFor(); withPlays(kit, bare); const seen = written(kit);
    const { runId, draft } = await drafted(kit, signal('F01'));
    expect(await approve(kit, runId, ELI, draft.payload_hash)).toMatchObject({ ok: true });
    expect(seen[0]!.body).toBe(`To: Nina Shah <nina@cedarwater.example>\nSubject: ${draft.payload.subject}\n\n${draft.payload.lines.map((l) => l.say).join('\n\n')}`);
    expect(seen[0]!.body).not.toMatch(/After this email|udget owner/);
  });
  it('a play that names budget titles but finds nobody adds no key to the payload', async () => {
    const { kit, signal } = kitFor(); withPlays(kit, (p) => ({ ...bare(p), budget_owner: ['Treasurer'] }));
    expect(Object.keys((await drafted(kit, signal('F01'))).draft.payload)).toEqual(['company', 'contact', 'play', 'writes', 'subject', 'lines', 'evidence']);
  });
});

describe('must_cite', () => {
  const check = async (must: Play['must_cite'], keep: (id: string) => boolean) => {
    const { kit, signal } = kitFor(); const c = kit.customer(); const company = (await kit.crm.findCompany('cedarwater.example'))!;
    const play = { ...c.plays[0]!, must_cite: must };
    const brief = { customer: c, play, company, contact: company.contacts[0]!, signal: signal('F01') };
    const w = await templateWriter.write(brief);
    // A paragraph that loses its citation also loses the fact, so only the missing citation is at fault.
    const lines = w.lines.map((l) => l.evidence.every(keep) ? l : { say: 'A short question for you.', evidence: l.evidence.filter(keep) });
    return checkDraft({ ...w, lines }, evidenceFor(brief), c, play).map((p) => p.code);
  };
  it('passes a draft that cites the news and a claim', async () => expect(await check(['signal', 'claim'], () => true)).toEqual([]));
  it('NO_WHY_NOW: no paragraph cites the signal', async () => expect(await check(['signal', 'claim'], (id) => id !== 'signal')).toEqual(['NO_WHY_NOW']));
  it('NO_WHY_US: no paragraph cites an approved claim', async () => expect(await check(['signal', 'claim'], (id) => !id.startsWith('claim:'))).toEqual(['NO_WHY_US']));
  it('NO_WHY_CARE: no paragraph cites a fact about the account', async () => expect(await check(['crm'], () => true)).toEqual(['NO_WHY_CARE']));
  it('a citation of evidence that does not exist does not count', async () => {
    const { kit, signal } = kitFor(); const c = kit.customer(); const company = (await kit.crm.findCompany('cedarwater.example'))!;
    const play = { ...c.plays[0]!, must_cite: ['crm' as const] };
    const brief = { customer: c, play, company, contact: company.contacts[0]!, signal: signal('F01') };
    expect(checkDraft({ subject: 'Hello', lines: [{ say: 'A short question for you.', evidence: ['crm:made_up'] }] }, evidenceFor(brief), c, play).map((p) => p.code)).toEqual(['UNKNOWN_EVIDENCE', 'NO_WHY_CARE']);
  });
  it('asks nothing of a play that sets none', async () => expect(await check([], () => false)).toEqual([]));
  it('an edit that removes the cited paragraph is not saved', async () => {
    const { kit, signal } = kitFor(); const { runId, draft } = await drafted(kit, signal('F01')); const p = draft.payload;
    const says = p.lines.map((l) => l.evidence.includes('signal') ? '' : l.say);
    expect(edit(kit, runId, ELI, draft.payload_hash, p.subject, says)).toMatchObject({ ok: false, code: 'NO_WHY_NOW' });
  });
});

describe('budget_owner', () => {
  it('is the first other contact whose title is on the list, in the order of the list', async () => {
    const { kit, signal } = kitFor(); const c = kit.customer(); const company = (await kit.crm.findCompany('cedarwater.example'))!;
    company.contacts.push({ id: 'x', name: 'Vera Long', title: 'VP Finance', email: 'vera@cedarwater.example', doNotContact: false });
    const p = plan(c, signal('F01'), company, kit.now()); if (!('contact' in p)) throw new Error('no plan');
    expect([p.contact.name, p.budgetOwner?.name]).toEqual(['Nina Shah', 'Hal Brooks']);
    const other = plan({ ...c, plays: c.plays.map((y) => ({ ...y, budget_owner: ['VP Finance', 'CFO'] })) }, signal('F01'), company, kit.now());
    expect('contact' in other && other.budgetOwner?.name).toBe('Vera Long');
  });
  it('is never the person the draft goes to, and never changes who that is', async () => {
    const { kit, signal } = kitFor(); const c = kit.customer(); const company = (await kit.crm.findCompany('cedarwater.example'))!;
    const p = plan({ ...c, plays: c.plays.map((y) => ({ ...y, budget_owner: ['Field Operations', 'CFO'] })) }, signal('F01'), company, kit.now());
    expect('contact' in p && [p.contact.name, p.budgetOwner?.name]).toEqual(['Nina Shah', 'Hal Brooks']);
    const none = plan({ ...c, plays: c.plays.map((y) => ({ ...y, budget_owner: ['Field Operations'] })) }, signal('F01'), company, kit.now());
    expect('contact' in none && [none.contact.name, none.budgetOwner]).toEqual(['Nina Shah', null]);
  });
});

describe('the payload, the page and the task', () => {
  const AFTER = `

After this email (yours to do; nothing here is sent for you):
- Day 3, phone: Call and ask how reports reach the client today
- Day 7, linkedin: Connect with a one-line note about the hiring news
- Day 14, email: Send the sample report if they asked to see one

Budget owner on record: Hal Brooks, CFO. This draft goes to Nina Shah.`;
  it('the payload carries the plan and the budget owner, so the approval covers them', async () => {
    const { kit, signal } = kitFor(); const { draft } = await drafted(kit, signal('F01'));
    expect(draft.payload.follow_up).toEqual(kit.customer().plays[0]!.follow_up);
    expect(draft.payload.follow_up).toHaveLength(3);
    expect(draft.payload.budget_owner).toEqual({ name: 'Hal Brooks', title: 'CFO' });
    const { follow_up: _f, ...without } = draft.payload;
    expect(hash(without)).not.toBe(draft.payload_hash);
  });
  it('the task body ends with the plan and the budget owner, after the email text', async () => {
    const { kit, signal } = kitFor(); const seen = written(kit); const { runId, draft } = await drafted(kit, signal('F01'));
    expect(await approve(kit, runId, ELI, draft.payload_hash)).toMatchObject({ ok: true });
    expect(seen.length).toBeGreaterThan(0);
    for (const w of seen) expect(w.body).toBe(`To: Nina Shah <nina@cedarwater.example>\nSubject: ${draft.payload.subject}\n\n${draft.payload.lines.map((l) => l.say).join('\n\n')}${AFTER}`);
  });
  it('says so when the play names budget titles and nobody at the account holds one', async () => {
    const { kit, signal } = kitFor('larkspur'); const seen = written(kit); const { runId, draft } = await drafted(kit, signal('K01'));
    expect(draft.payload.budget_owner).toBeUndefined();
    expect(await approve(kit, runId, kit.customer().config.approvers[0]!.name, draft.payload_hash)).toMatchObject({ ok: true });
    expect(seen[0]!.body.endsWith(`

After this email (yours to do; nothing here is sent for you):
- Day 3, phone: Call and ask when the bank wants its first report
- Day 9, email: Send the list of what banks usually ask for

No budget owner on record. Titles to look for: CFO, Controller, Office Manager.`)).toBe(true);
  });
  it('a play with a budget owner and no plan writes the one line', () => {
    const payload = { contact: { name: 'Sam Ortiz' }, budget_owner: { name: 'Dana Reyes', title: 'CFO' } } as Parameters<typeof afterEmail>[0];
    expect(afterEmail(payload, undefined)).toEqual({ steps: [], budget: 'Budget owner on record: Dana Reyes, CFO. This draft goes to Sam Ortiz.' });
  });
  it('edit() keeps both keys', async () => {
    const { kit, signal } = kitFor(); const { runId, draft } = await drafted(kit, signal('F01')); const p = draft.payload;
    expect(edit(kit, runId, ELI, draft.payload_hash, `${p.subject} today`, p.lines.map((l) => l.say))).toMatchObject({ ok: true });
    const next = kit.store.latestDraft(runId)!;
    expect(next.version).toBe(2);
    expect(next.payload.follow_up).toEqual(p.follow_up); expect(next.payload.budget_owner).toEqual(p.budget_owner);
  });
  it('the approval page shows both before the button', async () => {
    const { kit, signal } = kitFor(); const { runId } = await drafted(kit, signal('F01'));
    const server = webServer(() => ['fieldnote'], () => kit); await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const html = await (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/fieldnote/draft/${runId}`)).text();
      expect(html).toContain('After this email'); expect(html).toContain('Yours to do. Nothing here is sent for you.');
      expect(html).toContain('Day 3, phone: Call and ask how reports reach the client today');
      expect(html).toContain('Budget owner on record: Hal Brooks, CFO. This draft goes to Nina Shah.');
      expect(html.indexOf('Budget owner on record')).toBeLessThan(html.indexOf('>Approve '));
    } finally { server.close(); server.closeAllConnections(); }
  });
});

describe('a follow-up plan is checked when the rules are loaded', () => {
  const load = (steps: string) => {
    const root = copy(); const path = join(root, 'customers/fieldnote/plays.yaml'); const text = readFileSync(path, 'utf8');
    const from = text.indexOf('    follow_up:'); const to = text.indexOf('    sources:', from);
    writeFileSync(path, `${text.slice(0, from)}    follow_up:\n${steps}${text.slice(to)}`);
    return () => loadCustomer(root, 'fieldnote');
  };
  const step = (day: number, what: string, channel = 'phone') => `      - { day: ${day}, channel: ${channel}, do: ${JSON.stringify(what)} }\n`;
  it('accepts days that go up', () => expect(load(step(2, 'Call them once') + step(5, 'Call them again'))().plays[0]!.follow_up).toHaveLength(2));
  it('refuses days that do not go up', () => {
    expect(load(step(5, 'Call them once') + step(5, 'Call them again'))).toThrow('the follow-up days must go up, and day 5 comes after day 5');
    expect(load(step(7, 'Call them once') + step(3, 'Call them again'))).toThrow('the follow-up days must go up');
  });
  it('refuses a link or an email address', () => {
    expect(load(step(2, 'Send them https://example.com/offer'))).toThrow('the follow-up step for day 2 contains a link or an email address');
    expect(load(step(2, 'Write to boss@cedarwater.example today'))).toThrow('contains a link or an email address');
  });
  it('refuses characters a reader cannot see', () => expect(load(step(2, 'Call them\u200b once'))).toThrow('the follow-up step for day 2 contains characters a reader cannot see'));
  it('refuses a day out of range, a channel it does not know, a short step and a seventh step', () => {
    expect(load(step(0, 'Call them once'))).toThrow(); expect(load(step(61, 'Call them once'))).toThrow();
    expect(load(step(2, 'Call them once', 'fax'))).toThrow(); expect(load(step(2, 'Call'))).toThrow();
    expect(load([1, 2, 3, 4, 5, 6, 7].map((d) => step(d, 'Call them once')).join(''))).toThrow();
  });
  it('refuses a citation kind it does not know', () => {
    const root = copy(); const path = join(root, 'customers/fieldnote/plays.yaml');
    writeFileSync(path, readFileSync(path, 'utf8').replace('must_cite: [ signal ]', 'must_cite: [ signal, gossip ]'));
    expect(() => loadCustomer(root, 'fieldnote')).toThrow();
  });
});
