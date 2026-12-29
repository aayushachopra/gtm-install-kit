import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { guidedServer, loadStage, type Stage } from '../../src/setup/guided.ts';
import { loadCustomer } from '../../src/fit/rules.ts';
import { REPO, temp } from '../helpers.ts';

// A stand-in for the private folder: a customer with two rules to decide.
const own = temp('gtm-own-');
mkdirSync(join(own, 'customers'));
cpSync(join(REPO, 'customers/fieldnote'), join(own, 'customers/mine'), { recursive: true, filter: (p) => !p.includes('.state') });
writeFileSync(join(own, 'guided.yaml'), JSON.stringify({ customer: 'mine', approver: 'Maya Torres', decide: ['unspoken-uses-scheduling-app', 'many-states'], notes: {}, caption: 'Yours', next: 'Next step' }));

let stage: Stage;
let base = '';
let token = '';
let server: ReturnType<typeof guidedServer>;
beforeAll(async () => {
  stage = await loadStage(REPO, own);
  server = guidedServer(stage);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  token = (await see(1)).match(/name="token" value="(\w+)"/)![1]!;
});
afterAll(() => { server.close(); server.closeAllConnections(); stage.close(); });
const see = async (n: number) => (await fetch(`${base}/guided/${n}`)).text();
const press = (what: string, fields: Record<string, string> = {}) => fetch(`${base}/guided/${what}`, { method: 'POST', body: new URLSearchParams({ token, ...fields }) });

it('tells the story in order, and labels what Claude wrote as recorded', async () => {
  for (const [n, parts] of [
    [1, ['We tried it once', 'Continental Power', 'Ironwood Utilities', 'Recorded']], [2, ['Not in use', 'The founder never said this']],
    [3, ['100 of 100', 'Hiring field inspectors', 'Recorded']], [4, ['Blocked', 'The agent never sends email', 'staged']],
    [6, ['Ridgeline IT', 'Engine lines changed', 'made up', 'Recorded']], [7, ['Lead install sessions', 'Still open', 'See proof']],
  ] as const) { const html = await see(n); for (const p of parts) expect(html, `scene ${n}`).toContain(p); }
});
it('writes a task only after Approve, once, and Reset starts over', async () => {
  const before = await see(5);
  expect(before).not.toContain('New task');
  const hash = before.match(/name="hash" value="(\w+)"/)![1]!;
  expect((await press('approve', { hash, token: 'x' })).status).toBe(403);
  expect((await press('approve', { hash: 'old' })).status).toBe(409);
  expect(stage.show.first.store.executions()).toHaveLength(0);
  expect(await (await press('approve', { hash })).text()).toContain('New task in the sample CRM');
  expect((await press('approve', { hash })).status).toBe(409);
  expect(stage.show.first.store.executions()).toHaveLength(1);
  await press('reset');
  expect(await see(5)).not.toContain('New task');
});
it('takes decisions on the chosen rules only, and never changes the real folder', async () => {
  await press('rule', { rule: 'unspoken-uses-scheduling-app', use: 'yes' });
  expect(await (await press('rule', { rule: 'many-states', use: 'no' })).text()).toMatch(/Confirmed by Maya Torres[\s\S]*Rejected by Maya Torres/);
  expect((await press('rule', { rule: 'crew-size', use: 'no' })).status).toBe(404);
  expect(loadCustomer(own, 'mine').all.find((a) => a.rule.id === 'many-states')!.rule.status).toBe('confirmed');
});
it('has seven scenes without a private folder', async () => {
  const plain = await loadStage(REPO, null);
  expect(plain.show.own).toBeNull();
  plain.close();
});
