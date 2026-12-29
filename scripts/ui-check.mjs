// Opens every page in every state, in a real browser, at two sizes. Saves a picture of each and checks:
// nothing overflows, Approve is on screen, axe finds nothing serious, Tab reaches every control, and it all works with scripts off.
import { mkdirSync, mkdtempSync, cpSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openBrowser } from './browser.mjs';
const { approve, reject } = await import('../dist/src/workflow/approval.js');
const { openKit } = await import('../dist/src/workflow/kit.js');
const { setPaused } = await import('../dist/src/workflow/pause.js');
const { pending } = await import('../dist/src/workflow/queue.js');
const { askPermission, runSignal } = await import('../dist/src/workflow/run.js');
const { webServer } = await import('../dist/src/screens/web.js');
const { sampleSignals } = await import('../dist/src/fit/rules.js');
const { grade, plant } = await import('../dist/src/setup/shadow.js');
const { reportMisfire } = await import('../dist/src/quality/misfire.js');
const { CrmError } = await import('../dist/src/crm/types.js');

const out = resolve(process.argv[2] ?? 'docs/screens');
mkdirSync(out, { recursive: true });
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const problems = [];
const roots = [];
const servers = [];
const ID = 'fieldnote';

/** A fresh copy of the sample customer, put into one state, with its own server. */
async function stage(prepare) {
  const root = mkdtempSync(join(tmpdir(), 'gtm-ui-')); roots.push(root);
  cpSync('customers', join(root, 'customers'), { recursive: true, filter: (p) => !/[\\/]\.state([\\/]|$)/.test(p) });
  const kit = openKit(root, ID);
  const all = sampleSignals(kit.customer(), kit.now());
  const by = kit.customer().config.approvers.find((a) => !a.founder).name;
  const extra = await prepare?.({ kit, root, by, all, work: async () => { for (const s of all) await runSignal(kit, s); return pending(kit); } });
  const server = webServer(() => [ID, 'ridgeline'], () => kit); servers.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { kit, by, url: `http://localhost:${server.address().port}/${ID}`, at: '', ...extra };
}
const shadow = (kit) => kit.store.event('mode', { mode: 'shadow', by: 'test', text: 'Shadow started.' }, new Date());
const first = (p) => ({ at: `/draft/${p[0].run.id}` });

const STATES = {
  'queue-nothing-waiting': () => stage(),
  'queue-no-name-chosen': () => stage(async ({ work }) => { await work(); return { anonymous: true }; }),
  'queue': () => stage(async ({ work }) => { await work(); }),
  'draft': () => stage(async ({ work, kit, by }) => { const p = await work(); await approve(kit, p[1].run.id, by, p[1].draft.payload_hash); return { ...first(p), fold: true }; }),
  'draft-edit': () => stage(async ({ work }) => ({ at: `${first(await work()).at}?do=edit` })),
  'draft-reject': () => stage(async ({ work }) => ({ at: `${first(await work()).at}?do=reject` })),
  'draft-paused': () => stage(async ({ work, kit, by }) => { const p = await work(); setPaused(kit, true, by, 'Checking the new price list'); return first(p); }),
  'draft-crm-did-not-answer': () => stage(async ({ work, kit, by }) => { const p = await work(); const w = kit.crm.write; kit.crm.write = async () => { throw new CrmError('the CRM did not answer in time', false); }; await approve(kit, p[0].run.id, by, p[0].draft.payload_hash); kit.crm.write = w; return first(p); }),
  'draft-too-old': () => stage(async ({ work, kit }) => { const p = await work(); kit.now = () => new Date(Date.now() + 90 * 86_400_000); return first(p); }),
  'draft-rules-changed': () => stage(async ({ work, kit }) => { const p = await work(); const c = kit.customer(); kit.customer = () => ({ ...c, rulesHash: 'changed' }); return first(p); }),
  'shadow-to-grade': () => stage(async ({ work, kit }) => { shadow(kit); await plant(kit); return first(await work()); }),
  'shadow-graded': () => stage(async ({ work, kit, by }) => { shadow(kit); await plant(kit); const p = await work(); grade(kit, p[0].run.id, by, 'wrong_account', 'Not a company we sell to'); return first(p); }),
  'left-alone': () => stage(async ({ work, kit }) => { await work(); askPermission(kit, 'send_email', 'The agent'); return { at: '/left' }; }),
  'decided': () => stage(async ({ work, kit, by }) => { const p = await work(); await approve(kit, p[0].run.id, by, p[0].draft.payload_hash); if (p[1]) reject(kit, p[1].run.id, by, p[1].draft.payload_hash, 'timing'); return { at: '/decided' }; }),
  'rules-waiting': () => stage(() => ({ at: '/rules?show=waiting' })),
  'rules-in-use': () => stage(() => ({ at: '/rules?show=on' })),
  'rules-turned-off': () => stage(() => ({ at: '/rules?show=off' })),
  'install': () => stage(() => ({ at: '/install' })),
  'install-shadow-misfire': () => stage(async ({ work, kit, root, by }) => { const p = await work(); await reportMisfire(kit, root, p[0].run.id, { by, what: 'The draft went to a company that had already said no', cause: 'context', belongs: 'customer_rules' }); shadow(kit); return { at: '/install' }; }),
  'checklist': () => stage(() => ({ at: '/checklist' })),
  'run-story': () => stage(async ({ work, kit, by }) => { const p = await work(); await approve(kit, p[0].run.id, by, p[0].draft.payload_hash); return { at: `/run/${p[0].run.id}` }; }),
  'run-story-technical': () => stage(async ({ work, kit, by }) => { const p = await work(); await approve(kit, p[0].run.id, by, p[0].draft.payload_hash); return { at: `/run/${p[0].run.id}?view=technical` }; }),
  'connections': () => stage(() => ({ at: '/connections' })),
  'health': () => stage(async ({ work, kit, by }) => { const p = await work(); for (const x of p) await approve(kit, x.run.id, by, x.draft.payload_hash); return { at: '/health' }; }),
  'health-paused': () => stage(({ kit, by }) => { setPaused(kit, true, by, 'Checking the new price list'); return { at: '/health' }; }),
};

const browser = await openBrowser();
const act = async (tab, s) => { await tab.send('Network.enable'); if (!s.anonymous) await tab.send('Network.setCookie', { name: 'gtm_acting', value: encodeURIComponent(s.by), url: s.url, path: `/${ID}` }); };
try {
  const todo = Object.entries(STATES);
  await Promise.all(Array.from({ length: 4 }, async () => {
    const tab = await browser.tab();
    for (let next; (next = todo.shift());) {
      const [name, make] = next;
      const s = await make();
      await act(tab, s);
      for (const [size, w, h] of [['wide', 1280, 800], ['phone', 390, 844]]) {
        await tab.size(w, h);
        await tab.go(s.url + s.at);
        await tab.shot(join(out, `${name}-${size}.png`), size === 'phone' || undefined);
        const say = (what) => problems.push(`${name} (${size}): ${what}`);
        const seen = await tab.run(`(() => {
          const shown = [...document.querySelectorAll('a,button,input,select,textarea,summary')].filter((e) => e.checkVisibility() && e.type !== 'hidden' && !e.classList.contains('skip'));
          const cut = shown.filter((e) => { if (e.closest('.scroll')) return false; const b = e.getBoundingClientRect(); return b.left < -1 || b.right > innerWidth + 1; }).map((e) => e.textContent.trim() || e.name);
          const small = shown.filter((e) => { const b = e.getBoundingClientRect(); return e.tagName !== 'A' && Math.min(b.width, b.height) < 24; }).map((e) => e.textContent.trim() || e.name);
          const approve = document.querySelector('[data-key=a]'); const b = approve?.getBoundingClientRect();
          return { wide: document.documentElement.scrollWidth - innerWidth, cut, small, approve: b ? b.bottom <= innerHeight && b.top >= 0 : null, title: document.title, failed: /Something went wrong|No such|Not found/.test(document.body.innerText) };
        })()`);
        if (seen.failed) say('the page did not open');
        if (seen.wide > 0) say(`${seen.wide}px wider than the screen`);
        if (seen.cut.length) say(`cut off: ${seen.cut.join(', ')}`);
        if (seen.small.length) say(`too small to press: ${seen.small.join(', ')}`);
        if (s.fold && size === 'wide' && seen.approve !== true) say('Approve is below the fold');
        await tab.run(axe);
        const found = await tab.run(`axe.run(document, { resultTypes: ['violations'] }).then((r) => r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id + ': ' + v.nodes.slice(0, 3).map((n) => n.target.join(' ') + ' ' + (n.any[0]?.message ?? '')).join('; ')))`);
        found.forEach(say);
      }
    }
  }));

  // Keyboard: Tab reaches every control, in reading order, and you can always see where you are.
  const tab = await browser.tab();
  const k = await STATES.draft();
  await act(tab, k); await tab.size(1280, 800); await tab.go(k.url + k.at);
  const want = await tab.run(`(() => { const c = [...document.querySelectorAll('a,button,input,select,textarea,summary')].filter((e) => e.checkVisibility() && !e.disabled && e.type !== 'hidden'); c.forEach((e, i) => { e.dataset.n = i; }); return c.length; })()`);
  const order = [];
  for (let i = 0; i < want; i++) { await tab.key('Tab'); order.push(await tab.run(`(() => { const e = document.activeElement; const s = getComputedStyle(e); return { n: Number(e.dataset.n ?? -1), ring: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2, text: e.textContent.trim().slice(0, 30) }; })()`)); }
  if (order.some((o, i) => o.n !== i)) problems.push(`keyboard: Tab order is wrong at ${JSON.stringify(order.find((o, i) => o.n !== i))}`);
  for (const o of order.filter((x) => !x.ring)) problems.push(`keyboard: no visible focus on "${o.text}"`);
  await tab.go(k.url + k.at);
  await tab.key('a');
  if (!(await tab.run(`document.activeElement.textContent`)).startsWith('Approve')) problems.push('keyboard: A does not go to Approve');
  if (k.kit.store.executions().length !== 1) problems.push('keyboard: pressing A wrote something');
  await tab.load(() => tab.key('r'));
  if (!(await tab.run('document.body.innerText')).includes('Why not?')) problems.push('keyboard: R does not open Reject');

  // Scripts off: choose a name, grade nothing, approve one, reject one.
  const plain = await browser.tab();
  const s = await STATES['queue-no-name-chosen']();
  await plain.size(1280, 800); await plain.send('Network.enable'); await plain.send('Network.clearBrowserCookies'); await plain.send('Emulation.setScriptExecutionDisabled', { value: true });
  await plain.go(s.url);
  const press = (find, before = '') => plain.load(() => plain.run(`${before}; (${find}).click()`));
  if (await plain.run(`!document.querySelector('[data-key=a]').disabled`)) problems.push('scripts off: Approve works with no name chosen');
  await press(`document.querySelector('.top button')`, `document.querySelector('.top select').value = ${JSON.stringify(s.by)}`);
  await press(`document.querySelector('[data-key=a]')`);
  if (!(await plain.run('document.body.innerText')).includes('Written to the CRM')) problems.push('scripts off: Approve did not work');
  await press(`document.querySelector('[data-key=r]')`);
  await press(`document.querySelector('.focus button.danger')`, `document.querySelector('.focus select').value = 'timing'`);
  if (!(await plain.run('document.body.innerText')).includes('Rejected. Nothing was written.')) problems.push('scripts off: Reject did not work');
} finally {
  await browser.close();
  for (const s of servers) { s.close(); s.closeAllConnections(); }
  for (const r of roots) rmSync(r, { recursive: true, force: true });
}
problems.forEach((p) => console.log(`FIX  ${p}`));
console.log(`\n${Object.keys(STATES).length} pages and states at 2 sizes, plus keyboard and scripts-off checks: ${problems.length ? `${problems.length} problems` : 'no problems'}`);
process.exit(problems.length ? 1 : 0);
