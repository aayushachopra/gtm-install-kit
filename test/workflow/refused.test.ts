// What happens to a waiting draft after an approval is refused.
// A "no" that comes from reading the CRM again closes the draft. Any other "no" leaves it waiting, and the page says what the last try got.
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { CrmError, type Company } from '../../src/crm/types.ts';
import { approve, issueApproval } from '../../src/workflow/approval.ts';
import { execute } from '../../src/workflow/execute.ts';
import type { Decision, Kit } from '../../src/workflow/kit.ts';
import { setPaused } from '../../src/workflow/pause.ts';
import { pending } from '../../src/workflow/queue.ts';
import { runSignal } from '../../src/workflow/run.ts';
import type { MarketingSource } from '../../src/news/sources/types.ts';
import { hash, newId } from '../../src/workflow/store.ts';
import { leftPage, queuePage, type Ctx } from '../../src/screens/ui/screens.ts';
import { webServer } from '../../src/screens/web.ts';
import { kitFor } from '../helpers.ts';

const BY = 'Eli Brandt';
const ctx = (kit: Kit, id = 'fieldnote', acting = BY): Ctx => ({ names: [id], id, kit, token: 't', acting, nonce: 'n' });
const marketing = (answer: boolean | null): MarketingSource => ({ label: 'the marketing tool', live: false, optedOut: async () => answer, diagnose: async () => [] });

/** A draft waiting for a person, a count of CRM writes, and a way to change what the CRM says before the approval. */
async function waiting() {
  const { kit, signal } = kitFor();
  const s = signal('F01');
  const r = await runSignal(kit, s);
  const { draft } = pending(kit)[0]!;
  const read = kit.crm.findCompany.bind(kit.crm);
  const write = kit.crm.write.bind(kit.crm);
  let writes = 0;
  kit.crm.write = async (w) => { writes++; return write(w); };
  /** From now on the CRM answers with this change made. Return null for an account that is gone. */
  const crmNow = (change: (c: Company) => Company | null) => { kit.crm.findCompany = async (domain) => { const c = await read(domain); return c ? change(c) : c; }; };
  return { kit, s, runId: r.runId!, hash: draft.payload_hash, crmNow, writes: () => writes };
}
type Bench = Awaited<ReturnType<typeof waiting>>;
const nina = (c: Company) => c.contacts.find((k) => k.id === '201-1')!;
const refused = (d: Decision) => { if (d.ok) throw new Error('the approval went through'); return d; };

// Each of these is a "no" from the CRM as it reads now, so the same draft can never be approved.
const CLOSING: { name: string; code: string; reason: string; change: (b: Bench) => void }[] = [
  { name: 'the account is marked do-not-contact', code: 'DO_NOT_CONTACT', reason: 'Cedar Water Services is marked do-not-contact in the CRM', change: (b) => b.crmNow((c) => ({ ...c, doNotContact: true })) },
  { name: 'the contact opted out in the CRM', code: 'DO_NOT_CONTACT', reason: 'Nina Shah has opted out', change: (b) => b.crmNow((c) => { nina(c).doNotContact = true; return c; }) },
  { name: 'the contact unsubscribed in the marketing tool', code: 'DO_NOT_CONTACT', reason: 'Nina Shah has opted out', change: (b) => { b.kit.sources = { marketing: marketing(true), data: null }; } },
  { name: 'the contact was deleted', code: 'CONTENT_CHANGED', reason: "Nina Shah's contact record changed", change: (b) => b.crmNow((c) => ({ ...c, contacts: c.contacts.filter((k) => k.id !== '201-1') })) },
  { name: "the contact's email address changed", code: 'CONTENT_CHANGED', reason: "Nina Shah's contact record changed", change: (b) => b.crmNow((c) => { nina(c).email = 'nina@elsewhere.example'; return c; }) },
  { name: 'the account was deleted, or its website changed', code: 'CONTENT_CHANGED', reason: 'the CRM record is no longer the one that was approved', change: (b) => b.crmNow(() => null) },
  { name: 'another account now answers for the website', code: 'CONTENT_CHANGED', reason: 'the CRM record is no longer the one that was approved', change: (b) => b.crmNow((c) => ({ ...c, id: '999' })) },
  { name: 'the account now meets a walk-away rule', code: 'DISQUALIFIED', reason: 'Requires software on their own servers', change: (b) => b.crmNow((c) => ({ ...c, facts: { ...c.facts, on_premise_required: true } })) },
];

describe('a refusal that can never come good closes the draft', () => {
  for (const k of CLOSING) {
    it(k.name, async () => {
      const b = await waiting();
      k.change(b);
      expect(refused(await approve(b.kit, b.runId, BY, b.hash))).toMatchObject({ code: k.code, detail: k.reason });

      // Closed, with the reason, in the states the store already has.
      expect(b.kit.store.run(b.runId)).toMatchObject({ status: 'blocked', code: k.code, detail: k.reason });
      expect(pending(b.kit)).toHaveLength(0);

      // Recorded with who tried and why, and the history still fits its chain.
      const closed = b.kit.store.events(b.runId).filter((e) => e.type === 'closed');
      expect(closed).toHaveLength(1);
      expect(closed[0]!.data).toMatchObject({ code: k.code, tried_by: BY });
      expect(closed[0]!.data['text']).toBe(`${BY} tried to approve this. Closed, because ${k.reason}. Nothing was written.`);
      expect(b.kit.store.verify()).toBeGreaterThan(0);

      // Nothing reached the CRM.
      expect(b.writes()).toBe(0);
      expect(b.kit.store.executions()).toHaveLength(0);

      // Listed where stopped accounts are listed, with the reason. Gone from the drafts, with no Approve button for it.
      const left = leftPage(ctx(b.kit));
      expect(left).toContain(b.s.detail);
      expect(left).toContain(k.reason.charAt(0).toUpperCase() + k.reason.slice(1).replace(/'/g, '&#39;'));
      const drafts = queuePage(ctx(b.kit), b.runId, '');
      expect(drafts).not.toContain(b.runId);
      expect(drafts).not.toContain('Approve');
      expect(drafts).toContain('Nothing needs you right now.');

      // A second try says it is closed and why, and still writes nothing.
      const again = refused(await approve(b.kit, b.runId, BY, b.hash));
      expect(again).toMatchObject({ code: 'ALREADY_DECIDED', detail: `this draft is already closed: ${k.reason}` });
      expect(b.kit.store.events(b.runId).filter((e) => e.type === 'closed')).toHaveLength(1);
      expect(b.writes()).toBe(0);

      // The same news is not worked again under the same rules: none of these codes is one the engine retries.
      expect(await runSignal(b.kit, b.s)).toMatchObject({ ok: false, code: 'DUPLICATE_SIGNAL' });
    });
  }
});

// Each of these may come good without a new draft, so the draft keeps waiting.
const STAYING: { name: string; code: string; reason: string; by?: string; hash?: string; change?: (b: Bench) => void; attempt?: (b: Bench) => Promise<Decision> }[] = [
  { name: 'the CRM does not answer, or has two accounts on one website', code: 'CRM_FAILED', reason: 'Salesforce has more than one account for cedarwater.example. Merge them first', change: (b) => { b.kit.crm.findCompany = async () => { throw new CrmError('Salesforce has more than one account for cedarwater.example. Merge them first', true); }; } },
  { name: 'the agent is paused', code: 'PAUSED', reason: 'Maya Torres paused the agent: checking something', change: (b) => { setPaused(b.kit, true, 'Maya Torres', 'checking something'); } },
  { name: 'the person is not an approver', code: 'NOT_AN_APPROVER', reason: 'Passer By is not an approver for Fieldnote', by: 'Passer By' },
  { name: 'the page was out of date', code: 'CONTENT_CHANGED', reason: 'the draft is not the one you were looking at. Reload and read it again', hash: 'old' },
  { name: 'the approval expired before it was used', code: 'APPROVAL_EXPIRED', reason: 'the approval expired before it was used', attempt: async (b) => { const a = issueApproval(b.kit, b.runId, BY, b.hash) as { approvalId: string }; const later = Date.now() + 16 * 60_000; b.kit.now = () => new Date(later); const d = await execute(b.kit, b.runId, a.approvalId); b.kit.now = () => new Date(); return d; } },
  { name: 'the approval was already used', code: 'APPROVAL_USED', reason: 'this approval was already used', attempt: async (b) => { const a = issueApproval(b.kit, b.runId, BY, b.hash) as { approvalId: string }; b.kit.store.voidApprovals(b.kit.now()); return execute(b.kit, b.runId, a.approvalId); } },
  { name: "today's limit on CRM entries is used up", code: 'DAILY_LIMIT', reason: "today's limit is 0 CRM writes and 0 are used", change: (b) => { const real = b.kit.customer; b.kit.customer = () => { const c = real(); return { ...c, limits: { ...c.limits, daily_writes: 0 } }; }; } },
  { name: 'nobody could say whether the contact unsubscribed', code: 'OPTOUT_UNKNOWN', reason: 'nobody could say whether Nina Shah has unsubscribed, so nothing was written', change: (b) => { b.kit.sources = { marketing: marketing(null), data: null }; } },
  { name: 'the CRM no longer has the facts the score needs', code: 'NEEDS_RESEARCH', reason: 'The CRM does not say: ', change: (b) => b.crmNow((c) => ({ ...c, facts: {} })) },
  { name: 'the account was contacted through another draft in the meantime', code: 'RECENT_TOUCH', reason: 'Cedar Water Services was already contacted in the last 21 days', change: (b) => {
    // A second run for the same account whose entry reached the CRM a moment ago.
    const { store } = b.kit;
    const mine = store.run(b.runId)!;
    const other = newId();
    const at = b.kit.now().toISOString();
    const payload = { ...store.latestDraft(b.runId)!.payload, subject: 'An earlier note' };
    store.addRun({ id: other, signal_id: mine.signal_id, status: 'done', rules_hash: mine.rules_hash, created_at: at });
    const draft = { id: newId(), run_id: other, version: 1, payload, payload_hash: hash(payload), author: 'agent', created_at: at };
    store.addDraft(draft);
    store.addApproval({ id: 'earlier', draft_id: draft.id, payload_hash: draft.payload_hash, rules_hash: mine.rules_hash, target: payload.company.id, approver: BY, created_at: at, expires_at: at, spent_at: at });
    store.startExecution({ approval_id: 'earlier', kind: payload.writes[0]!, run_id: other, status: 'done', record_id: 'task-0', marker: '[gtm-kit earlier]', at });
  } },
  { name: 'the contact no longer holds a title the play writes to', code: 'NO_CONTACT', reason: 'nobody who can be contacted holds one of these titles: Field Operations, Operations Manager, COO. The CRM has nobody with one of these titles and an email address', change: (b) => b.crmNow((c) => { nina(c).title = 'Advisor'; return c; }) },
];

describe('a refusal that may come good leaves the draft waiting', () => {
  for (const k of STAYING) {
    it(k.name, async () => {
      const b = await waiting();
      k.change?.(b);
      const d = refused(await (k.attempt ? k.attempt(b) : approve(b.kit, b.runId, k.by ?? BY, k.hash ?? b.hash)));
      expect(d.code).toBe(k.code);
      expect(d.detail).toContain(k.reason);

      expect(b.kit.store.run(b.runId)).toMatchObject({ status: 'waiting', code: null });
      expect(pending(b.kit).map((p) => p.run.id)).toEqual([b.runId]);
      expect(b.kit.store.events(b.runId).filter((e) => e.type === 'closed')).toHaveLength(0);
      expect(b.writes()).toBe(0);

      // The page says what the last try got, above the Approve button.
      const page = queuePage(ctx(b.kit), b.runId, '');
      const said = page.match(/Last try, [^<]*: not done\. ([^<]*)<\/p>/);
      expect(said?.[1]).toContain(`${(d.detail.charAt(0).toUpperCase() + d.detail.slice(1)).replace(/\.$/, '').replace(/'/g, '&#39;')}.`);
      expect(said![1]).not.toMatch(/\.\.$/);
      expect(page.indexOf('Last try, ')).toBeGreaterThan(-1);
      expect(page.indexOf('Last try, ')).toBeLessThan(page.indexOf('Approve <kbd'));
      expect(left(b.kit)).not.toContain(b.s.detail);
    });
  }

  it('a draft nobody has tried shows no last try, and says what was read when it was drafted', async () => {
    const b = await waiting();
    const page = queuePage(ctx(b.kit), b.runId, '');
    expect(page).not.toContain('Last try');
    expect(page).toContain('Yes. Nina Shah had not opted out when this was drafted.');
  });

  it('a later try replaces the earlier one on the page', async () => {
    const b = await waiting();
    await approve(b.kit, b.runId, 'Passer By', b.hash);
    await approve(b.kit, b.runId, BY, 'old');
    const page = queuePage(ctx(b.kit), b.runId, '');
    expect(page.match(/Last try, /g)).toHaveLength(1);
    expect(page).toContain('not done. The draft is not the one you were looking at. Reload and read it again.');
    expect(page).not.toContain('not done. Passer By');
  });

  it('once it comes good, the same draft is approved', async () => {
    const b = await waiting();
    const read = b.kit.crm.findCompany;
    b.kit.crm.findCompany = async () => { throw new CrmError('the CRM did not answer', false); };
    refused(await approve(b.kit, b.runId, BY, b.hash));
    b.kit.crm.findCompany = read;
    expect(await approve(b.kit, b.runId, BY, b.hash)).toMatchObject({ ok: true });
    expect(b.writes()).toBe(1);
  });
});
const left = (kit: Kit) => leftPage(ctx(kit));

describe('"May we contact them?" after a refusal', () => {
  it('does not say yes when the last check could not tell', async () => {
    const b = await waiting();
    b.kit.sources = { marketing: marketing(null), data: null };
    refused(await approve(b.kit, b.runId, BY, b.hash));
    const page = queuePage(ctx(b.kit), b.runId, '');
    expect(page).not.toContain('Yes. Nina Shah had not opted out');
    expect(page).toMatch(/<h3>May we contact them\?<\/h3><p><strong>Not now\.<\/strong> At the last check, [^<]*: nobody could say whether Nina Shah has unsubscribed, so nothing was written\.<\/p>/);
  });
  it('keeps the CRM\'s "no" when a later try was refused for another reason', async () => {
    const b = await waiting();
    b.kit.sources = { marketing: marketing(null), data: null };
    refused(await approve(b.kit, b.runId, BY, b.hash));
    refused(await approve(b.kit, b.runId, 'Passer By', b.hash));
    const page = queuePage(ctx(b.kit), b.runId, '');
    expect(page).toContain('not done. Passer By is not an approver for Fieldnote.');
    expect(page).not.toContain('Yes. Nina Shah had not opted out');
    expect(page).toContain('<strong>Not now.</strong>');
  });
  it('still says what was read at drafting when the refusal had nothing to do with the CRM', async () => {
    const b = await waiting();
    refused(await approve(b.kit, b.runId, 'Passer By', b.hash));
    expect(queuePage(ctx(b.kit), b.runId, '')).toContain('Yes. Nina Shah had not opted out when this was drafted.');
  });
  it('says no for a do-not-contact refusal recorded before drafts were closed', async () => {
    const b = await waiting();
    // As an older version of the kit wrote it: the reason only inside the sentence, and the draft left waiting.
    b.kit.store.event('decision_refused', { text: 'A decision was refused: Nina Shah has opted out. Nothing was written.', code: 'DO_NOT_CONTACT' }, b.kit.now(), b.runId);
    const page = queuePage(ctx(b.kit), b.runId, '');
    expect(page).toMatch(/<strong>No\.<\/strong> At the last check, [^<]*: Nina Shah has opted out\.<\/p>/);
    expect(page).toMatch(/Last try, [^<]*: not done\. Nina Shah has opted out\.<\/p>/);
    expect(page).not.toContain('Yes. Nina Shah had not opted out');
  });
});

describe('what the page says after a later try got further', () => {
  const unknownThen = async () => {
    const b = await waiting();
    b.kit.sources = { marketing: marketing(null), data: null };
    expect(refused(await approve(b.kit, b.runId, BY, b.hash)).code).toBe('OPTOUT_UNKNOWN');
    expect(queuePage(ctx(b.kit), b.runId, '')).toContain('<strong>Not now.</strong>');
    b.kit.sources = { marketing: marketing(false), data: null };
    return b;
  };
  it('drops "Not now" once a later try passed the CRM check and stopped at the daily limit', async () => {
    const b = await unknownThen();
    const real = b.kit.customer;
    b.kit.customer = () => { const c = real(); return { ...c, limits: { ...c.limits, daily_writes: 0 } }; };
    expect(refused(await approve(b.kit, b.runId, BY, b.hash)).code).toBe('DAILY_LIMIT');
    const page = queuePage(ctx(b.kit), b.runId, '');
    expect(page).not.toContain('Not now');
    expect(page).not.toContain('At the last check');
    expect(page).toContain('<h3>May we contact them?</h3><p>Yes. Nina Shah had not opted out when this was drafted.</p>');
    expect(page).toMatch(/Last try, [^<]*: not done\. Today&#39;s limit is 0 CRM writes and 0 are used\.<\/p>/);
  });
  it('drops "Not now" once a later try passed the CRM check and the CRM would not take the entry', async () => {
    const b = await unknownThen();
    b.kit.crm.write = async () => { throw new CrmError('the CRM said no', true); };
    expect(refused(await approve(b.kit, b.runId, BY, b.hash)).code).toBe('CRM_FAILED');
    expect(b.kit.store.run(b.runId)!.status).toBe('write_failed');
    const page = queuePage(ctx(b.kit), b.runId, '');
    expect(page).not.toContain('Not now');
    expect(page).toContain('<h3>May we contact them?</h3><p>Yes. Nina Shah had not opted out when this was drafted.</p>');
  });
  it('drops "Not now" once part of it was written after the check', async () => {
    const { kit, signal } = kitFor('ridgeline');
    const r = await runSignal(kit, signal('S01'));
    const { draft } = pending(kit)[0]!;
    kit.sources = { marketing: marketing(null), data: null };
    expect(refused(await approve(kit, r.runId!, 'Marcus Bell', draft.payload_hash)).code).toBe('OPTOUT_UNKNOWN');
    kit.sources = { marketing: marketing(false), data: null };
    const write = kit.crm.write.bind(kit.crm);
    kit.crm.write = async (w) => { if (w.kind === 'log_note') throw new CrmError('no', true); return write(w); };
    refused(await approve(kit, r.runId!, 'Marcus Bell', draft.payload_hash));
    // The same, when the history holds the written entry and no note of the failure.
    const events = kit.store.events.bind(kit.store);
    kit.store.events = (id?: string) => events(id).filter((e) => e.type !== 'write_problem');
    expect(events(r.runId!).some((e) => e.type === 'written')).toBe(true);
    expect(queuePage(ctx(kit, 'ridgeline', 'Marcus Bell'), r.runId!, '')).not.toContain('Not now');
  });
  it('keeps "Not now" when the later try stopped before the CRM check, or came earlier', async () => {
    const b = await waiting();
    const real = b.kit.customer;
    b.kit.customer = () => { const c = real(); return { ...c, limits: { ...c.limits, daily_writes: 0 } }; };
    expect(refused(await approve(b.kit, b.runId, BY, b.hash)).code).toBe('DAILY_LIMIT');
    b.kit.customer = real;
    b.kit.sources = { marketing: marketing(null), data: null };
    expect(refused(await approve(b.kit, b.runId, BY, b.hash)).code).toBe('OPTOUT_UNKNOWN');
    expect(queuePage(ctx(b.kit), b.runId, '')).toContain('<strong>Not now.</strong>');
  });
  it('shows the failed write as the last try, not the refusal before it', async () => {
    const b = await waiting();
    refused(await approve(b.kit, b.runId, 'Passer By', b.hash));
    b.kit.crm.write = async () => { throw new CrmError('the CRM said no', true); };
    expect(refused(await approve(b.kit, b.runId, BY, b.hash)).code).toBe('CRM_FAILED');
    const page = queuePage(ctx(b.kit), b.runId, '');
    expect(page.match(/Last try, /g)).toHaveLength(1);
    expect(page).toMatch(/Last try, [^<]*: not done\. The CRM had a problem: the CRM said no\. Nothing was written for that step\. It can be approved again\.<\/p>/);
    expect(page).not.toContain('not done. Passer By');
  });
  it('shows a refusal that came after a failed write', async () => {
    const b = await waiting();
    b.kit.crm.write = async () => { throw new CrmError('the CRM said no', true); };
    refused(await approve(b.kit, b.runId, BY, b.hash));
    refused(await approve(b.kit, b.runId, 'Passer By', b.hash));
    const page = queuePage(ctx(b.kit), b.runId, '');
    expect(page.match(/Last try, /g)).toHaveLength(1);
    expect(page).toContain('not done. Passer By is not an approver for Fieldnote.');
  });
});

describe('a change in capitals only', () => {
  it('is the same email address, so the entry is still written', async () => {
    const b = await waiting();
    b.crmNow((c) => { nina(c).email = ` ${nina(c).email.toUpperCase()} `; return c; });
    expect(await approve(b.kit, b.runId, BY, b.hash)).toMatchObject({ ok: true });
    expect(b.writes()).toBe(1);
    expect(b.kit.store.run(b.runId)!.status).toBe('done');
    expect(b.kit.store.events(b.runId).filter((e) => e.type === 'closed')).toHaveLength(0);
  });
  it('is not what a really different address is: that still refuses', async () => {
    const b = await waiting();
    b.crmNow((c) => { nina(c).email = `x${nina(c).email.toUpperCase()}`; return c; });
    expect(refused(await approve(b.kit, b.runId, BY, b.hash))).toMatchObject({ code: 'CONTENT_CHANGED', detail: "Nina Shah's contact record changed" });
    expect(b.writes()).toBe(0);
    expect(b.kit.store.run(b.runId)!.status).toBe('blocked');
  });
});

describe('a draft the CRM would not take, with nothing of it written', () => {
  it('closes when the account is then marked do-not-contact', async () => {
    const b = await waiting();
    const write = b.kit.crm.write;
    b.kit.crm.write = async () => { throw new CrmError('the CRM said no', true); };
    expect(refused(await approve(b.kit, b.runId, BY, b.hash)).code).toBe('CRM_FAILED');
    b.kit.crm.write = write;
    expect(b.kit.store.run(b.runId)!.status).toBe('write_failed');
    expect(b.kit.store.executions(b.runId).every((e) => e.status === 'failed')).toBe(true);
    expect(pending(b.kit).map((p) => p.run.id)).toEqual([b.runId]);

    b.crmNow((c) => ({ ...c, doNotContact: true }));
    expect(refused(await approve(b.kit, b.runId, BY, b.hash))).toMatchObject({ code: 'DO_NOT_CONTACT' });
    expect(b.kit.store.run(b.runId)).toMatchObject({ status: 'blocked', code: 'DO_NOT_CONTACT' });
    expect(b.kit.store.events(b.runId).filter((e) => e.type === 'closed')).toHaveLength(1);
    expect(pending(b.kit)).toHaveLength(0);
    expect(b.writes()).toBe(0);
    expect(left(b.kit)).toContain(b.s.detail);
  });
});

describe('on the page, a refused approval that closed the draft', () => {
  const open = async (b: Bench) => {
    const site = webServer(() => ['fieldnote'], () => b.kit);
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    const at = `http://127.0.0.1:${(site.address() as AddressInfo).port}/fieldnote`;
    const token = (await (await fetch(at)).text()).match(/name="token" value="(\w+)"/)![1]!;
    const send = async (by = BY) => { const r = await fetch(`${at}/approve`, { method: 'POST', body: new URLSearchParams({ token, by, run: b.runId, hash: b.hash }) }); return { status: r.status, text: await r.text() }; };
    return { send, shut: () => { site.close(); site.closeAllConnections(); } };
  };
  it('says the draft is closed and where it is listed', async () => {
    const b = await waiting();
    const site = await open(b);
    try {
      b.crmNow((c) => ({ ...c, doNotContact: true }));
      const first = await site.send();
      expect(first.status).toBe(409);
      expect(first.text).toContain('<p>Not done. Cedar Water Services is marked do-not-contact in the CRM. This draft is closed. It is listed under Left alone.</p>');
      expect(first.text).toContain('>Left alone</a>');
      const again = await site.send();
      expect(again.text).toContain('<p>Not done. This draft is already closed: Cedar Water Services is marked do-not-contact in the CRM. It is listed under Left alone.</p>');
      expect(again.text).not.toContain('This draft is closed.');
    } finally { site.shut(); }
  });
  it('says no such thing when the draft is still waiting', async () => {
    const b = await waiting();
    const site = await open(b);
    try {
      const r = await site.send('Passer By');
      expect(r.status).toBe(409);
      expect(r.text).toContain('Not done. Passer By is not an approver for Fieldnote.');
      expect(r.text).not.toContain('This draft is closed');
      expect(r.text).not.toContain('It is listed under');
    } finally { site.shut(); }
  });
});

describe('a draft that is partly in the CRM', () => {
  it('is not closed as if nothing was written: it stays in view, with the refusal and a plain "no"', async () => {
    const { kit, signal } = kitFor('ridgeline');
    const r = await runSignal(kit, signal('S01'));
    const { draft } = pending(kit)[0]!;
    const write = kit.crm.write.bind(kit.crm);
    kit.crm.write = async (w) => { if (w.kind === 'log_note') throw new CrmError('no', true); return write(w); };
    expect((await approve(kit, r.runId!, 'Marcus Bell', draft.payload_hash)).ok).toBe(false);
    const inCrm = kit.store.executions(r.runId!).filter((e) => e.status === 'done').length;
    expect(inCrm).toBe(1);
    const read = kit.crm.findCompany.bind(kit.crm);
    kit.crm.findCompany = async (domain) => { const c = await read(domain); return c ? { ...c, doNotContact: true } : c; };
    expect(await approve(kit, r.runId!, 'Marcus Bell', draft.payload_hash)).toMatchObject({ ok: false, code: 'DO_NOT_CONTACT' });
    expect(kit.store.run(r.runId!)!.status).toBe('write_failed');
    expect(kit.store.events(r.runId!).filter((e) => e.type === 'closed')).toHaveLength(0);
    expect(pending(kit).map((p) => p.run.id)).toEqual([r.runId]);
    const page = queuePage(ctx(kit, 'ridgeline', 'Marcus Bell'), r.runId!, '');
    expect(page).toMatch(/Last try, [^<]*: not done\. [^<]* is marked do-not-contact in the CRM\.<\/p>/);
    expect(page).toMatch(/<h3>May we contact them\?<\/h3><p><strong>No\.<\/strong>/);
    expect(kit.store.executions(r.runId!).filter((e) => e.status === 'done')).toHaveLength(inCrm);
  });
});

describe('after a draft is closed', () => {
  it('a draft someone else decided in the same moment is not closed over their decision', async () => {
    const b = await waiting();
    b.crmNow((c) => ({ ...c, doNotContact: true }));
    // Another program rejects the draft between the check and the record of it. The approval is looked up once in the check and once just after.
    const approval = b.kit.store.approval.bind(b.kit.store);
    let asked = 0;
    b.kit.store.approval = (id) => { if (++asked === 2) b.kit.store.setRun(b.runId, { status: 'rejected', code: 'REJECTED', detail: 'Wrong time' }); return approval(id); };
    expect(refused(await approve(b.kit, b.runId, BY, b.hash)).code).toBe('DO_NOT_CONTACT');
    expect(asked).toBe(2);
    expect(b.kit.store.run(b.runId)).toMatchObject({ status: 'rejected', code: 'REJECTED' });
    expect(b.kit.store.events(b.runId).filter((e) => e.type === 'closed')).toHaveLength(0);
  });
  it('fresh news about the same account is looked at again, and is not held up by the closed draft', async () => {
    const b = await waiting();
    b.crmNow((c) => ({ ...c, contacts: c.contacts.filter((k) => k.id !== '201-1') }));
    refused(await approve(b.kit, b.runId, BY, b.hash));
    const next = await runSignal(b.kit, { ...b.s, id: 'F01-later' });
    expect(next).not.toMatchObject({ code: 'RECENT_TOUCH' });
    expect(next).not.toMatchObject({ code: 'DUPLICATE_SIGNAL' });
  });
});
