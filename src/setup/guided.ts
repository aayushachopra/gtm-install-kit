// The guided walkthrough: one idea per page. It adds no rules of its own. Every page shows what the engine
// did with the sample customers, and the buttons call the same functions as the approval page.
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { decideRule, inInterview } from './compile.ts';
import type { Written } from '../drafting/draft.ts';
import { approve } from '../workflow/approval.ts';
import { openKit, type Kit } from '../workflow/kit.ts';
import { describeWrites } from '../workflow/message.ts';
import { pending } from '../workflow/queue.ts';
import { askPermission, runSignal } from '../workflow/run.ts';
import { readLog } from './handoff.ts';
import { sayCondition, support, supportText } from './patterns.ts';
import { customersDir, RulesError, sampleSignals, type AnyRule, type Criterion, type Customer, type Source } from '../fit/rules.ts';
import { cap, esc, shell, statusLabel } from '../screens/ui/components.ts';
import { openQuestions } from '../screens/ui/screens.ts';
import { gather, status, type Evidence } from './status.ts';
import { localHost, PAGE_HEADERS, read, webServer } from '../screens/web.ts';

const Script = z.strictObject({
  first: z.strictObject({ customer: z.string(), signal: z.string(), approver: z.string() }),
  second: z.strictObject({ customer: z.string(), signal: z.string() }),
  challenge: z.strictObject({ claim: z.string(), deals: z.array(z.string()).min(1) }),
  refused: z.strictObject({ action: z.string(), signal: z.string() }),
  captions: z.strictObject({ challenge: z.string(), rules: z.string(), signal: z.string(), stopped: z.string(), decide: z.string(), second: z.string(), status: z.string() }),
});
const Own = z.strictObject({ customer: z.string(), approver: z.string(), decide: z.array(z.string()).min(1), notes: z.record(z.string(), z.string()), caption: z.string(), next: z.string() });
const Recorded = z.record(z.string(), z.object({
  model: z.string(), recorded_on: z.string(), via: z.string(),
  written: z.object({ subject: z.string(), lines: z.array(z.object({ say: z.string(), evidence: z.array(z.string()) })) }),
}));

type Show = { root: string; first: Kit; second: Kit; own: Kit | null; firstRun: string; secondRun: string; refusedRun: string; evidence: Evidence; app: Server };
export type Stage = { script: z.infer<typeof Script>; own: z.infer<typeof Own> | null; recorded: z.infer<typeof Recorded>; show: Show; reset: () => Promise<void>; close: () => void };

/** Sets up a throwaway copy, so a reset is a fresh start and nothing in the folder ever changes. */
export async function loadStage(home: string, ownFolder: string | null): Promise<Stage> {
  const file = <T>(schema: z.ZodType<T>, path: string): T => {
    const result = schema.safeParse(parse(readFileSync(path, 'utf8')));
    if (!result.success) throw new RulesError(`${path} is not valid:\n${z.prettifyError(result.error)}`);
    return result.data;
  };
  const script = file(Script, join(home, 'demo', 'guided.yaml'));
  const recorded = file(Recorded, join(home, 'demo', 'recorded.json'));
  const own = ownFolder ? file(Own, join(ownFolder, 'guided.yaml')) : null;

  const build = async (): Promise<Show> => {
    const root = mkdtempSync(join(tmpdir(), 'gtm-guided-'));
    const clean = { recursive: true, filter: (p: string) => !/[\\/]\.state([\\/]|$)/.test(p) };
    for (const from of [home, ...(ownFolder ? [ownFolder] : [])]) cpSync(customersDir(from), customersDir(root), clean);
    const [first, second] = [openKit(root, script.first.customer), openKit(root, script.second.customer)];
    const signal = (kit: Kit, id: string) => sampleSignals(kit.customer(), kit.now()).find((s) => s.id === id) ?? missing(`sample signal ${id}`);
    // The draft was recorded, but it goes through every check again here, exactly like a new one.
    const play = async (kit: Kit, id: string) => {
      const take = recorded[id] ?? missing(`recorded draft for ${id}`);
      const r = await runSignal(kit, signal(kit, id), { by: `${take.model}, recorded ${take.recorded_on}`, written: take.written as Written });
      return r.ok ? r.runId : missing(`draft for ${id} (${r.detail})`);
    };
    const firstRun = await play(first, script.first.signal);
    askPermission(first, script.refused.action, 'The agent');
    const refused = await runSignal(first, signal(first, script.refused.signal));
    if (refused.ok || !refused.runId) return missing(`refusal of ${script.refused.signal}`);
    const kits = new Map([[script.first.customer, first], [script.second.customer, second]]);
    return { root, first, second, own: own ? openKit(root, own.customer) : null, firstRun, secondRun: await play(second, script.second.signal), refusedRun: refused.runId, evidence: await gather(first), app: webServer(() => [...kits.keys()], (id) => kits.get(id)!) };
  };
  const drop = (s: Show) => { for (const k of [s.first, s.second, s.own]) k?.store.close(); rmSync(s.root, { recursive: true, force: true }); };
  const stage: Stage = {
    script, own, recorded, show: await build(),
    // The new copy is ready before the old one goes, so a failed reset leaves the page working.
    reset: async () => { const old = stage.show; stage.show = await build(); drop(old); },
    close: () => drop(stage.show),
  };
  return stage;
}
function missing(what: string): never { throw new RulesError(`the walkthrough needs the ${what}`); }

const CSS = `
body{font-size:18px;padding-bottom:84px}header,main{max-width:1080px;margin:0 auto;padding:12px 24px 0;display:block}header{padding-top:20px}header .soft{display:flex;justify-content:space-between;gap:16px}h1{font-size:32px;line-height:1.2;text-wrap:balance;margin-top:6px}h2{font-size:18px;margin:0 0 10px}main>*+*{margin-top:14px}.soft{color:var(--fg-muted)}.small{font-size:15px}.tag{font-weight:600;white-space:nowrap}.tag.bad{color:var(--danger-fg)}
.card{display:block;padding:20px 22px;margin-bottom:16px}.card p{margin:8px 0 0}.two{grid-template-columns:1fr 1fr;gap:20px}.two>*{display:block}.two .card{margin:0}.big{font-size:24px;line-height:1.35;margin:0}.card .big{margin:0}.stop{border-left:6px solid var(--danger-fg)}.go{border-left:6px solid var(--accent)}.why{padding:10px 14px;background:var(--bg)}
.r{display:grid;grid-template-columns:250px minmax(0,1fr) 125px 100px;gap:18px;font-size:16px;padding:9px 0;border-bottom:1px solid var(--border-muted);align-items:baseline}.r:last-child{border:0}.r.off{background:var(--danger-bg);margin:8px -22px -20px;padding:14px 22px;border-radius:0 0 8px 8px}.rec{display:inline-block;font-size:14px;font-weight:600;padding:2px 10px;border:1px solid var(--border-strong);border-radius:6px;background:var(--bg);color:var(--fg-muted)}
.bar{margin:0;padding:0;position:fixed;inset:auto 0 0 0;border-radius:0;display:block}.bar>div{max-width:1080px;margin:0 auto;padding:14px 24px;display:flex;justify-content:space-between;align-items:center;gap:12px}.bar form,.bar span{display:flex;gap:12px;align-items:center}.bar .btn,.bar button{padding:10px 26px;font-size:18px}.next{background:var(--accent);border-color:var(--accent);color:var(--fg-on-emphasis)}
.mail{background:var(--bg)}.mail p{margin:0}.mail>div{padding:9px 16px}table{background:var(--bg);border:1px solid var(--border)}th[scope=row]{width:190px}td,th{padding:8px 12px}@media(max-width:760px){.two,.r{grid-template-columns:1fr}h1{font-size:25px}}`;

const recordedTag = (text: string) => `<span class="rec">Recorded: ${esc(text)}</span>`;
const words = (sources: Source[]) => sources.flatMap((s) => 'quote' in s ? [s.quote] : []);
const deals = (c: Customer, ids: string[]) => ids.map((id) => c.deals.find((d) => d.id === id) ?? missing(`deal ${id}`));
const people = (c: Customer) => c.config.approvers.map((a) => a.role.toLowerCase()).join(', ');

type Scene = { caption: string; body: string; who: string };
function scenes(stage: Stage, token: string): (() => Scene)[] {
  const { script, show, own, recorded } = stage;
  const c = show.first.customer();
  const name = c.config.name;
  const draftOf = (kit: Kit, run: string) => kit.store.latestDraft(run)!;
  const take = (id: string) => `${recorded[id]!.model}, ${recorded[id]!.recorded_on}`;

  const challenge = (): Scene => {
    const { claim } = script.challenge;
    if (!inInterview(claim, c.interview)) missing(`claim "${claim}" in the interview`);
    const question = openQuestions(c).find((q) => script.challenge.deals.every((d) => q.includes(d))) ?? missing('saved question about those deals');
    return { who: name, caption: script.captions.challenge, body: `<div class="two"><section class="card go"><h2>What the founder said</h2><p class="big">"${esc(claim)}"</p><p class="soft small">${esc(c.config.approvers.find((a) => a.founder)?.name)}, founder interview</p></section>
<section class="card stop"><h2>What the deals say</h2>${deals(c, script.challenge.deals).map((d) => `<p class="big">${esc(d.company)} (${esc(d.id)}): ${esc(d.outcome)}</p><p class="soft" style="margin:0 0 14px">"${esc(d.reason)}"</p>`).join('')}</section></div>
<section class="card" style="margin-top:20px"><h2>So it asks</h2><p class="big">${esc(question)}</p><p>${recordedTag('Claude wrote this from the interview and 15 closed deals')}</p></section>` };
  };

  const rules = (): Scene => {
    const icp = c.all.filter((a) => a.file === 'icp.yaml').map((a) => ({ kind: a.kind, r: a.rule as unknown as Criterion }));
    const on = icp.filter((x) => x.r.status === 'confirmed');
    const off = icp.filter((x) => x.r.status === 'proposed');
    const count = (r: Criterion) => supportText(support(r.when, c.deals)).split(', ').map(esc).join('<br>');
    return { who: name, caption: script.captions.rules, body: `<section class="card">${on.map(({ r, kind }) => `<div class="r"><strong>${kind === 'disqualifiers' ? 'Walk away: ' : ''}${esc(kind === 'disqualifiers' ? r.plain.charAt(0).toLowerCase() + r.plain.slice(1) : r.plain)}</strong><span>"${esc(words(r.sources)[0] ?? '')}"</span><span class="soft">${count(r)}</span><span class="tag" style="color:var(--accent-fg)">In use</span></div>`).join('')}
${off.map(({ r }) => `<div class="r off"><strong>${esc(sayCondition(r.when))}</strong><span>The founder never said this. The deals did.</span><span class="soft">${count(r)}</span><span class="tag bad">Not in use</span></div>`).join('')}</section>` };
  };

  const mail = (kit: Kit, run: string) => { const x = draftOf(kit, run).payload; return `<div class="mail"><div class="subj">${esc(x.subject)}</div>${x.lines.map((l) => `<div><p>${esc(l.say)}</p>${l.evidence.filter((e) => e !== 'crm:contact').map((e) => `<div class="src">Source: ${esc(x.evidence[e]!.source)}</div>`).join('')}</div>`).join('')}</div>`; };
  const signal = (): Scene => {
    const run = show.first.store.run(show.firstRun)!;
    const s = show.first.store.signal(run.signal_id)!;
    const x = draftOf(show.first, run.id).payload;
    return { who: name, caption: script.captions.signal, body: `<p class="why" style="margin:0 0 16px"><strong>The news:</strong> ${esc(s.detail)} <span class="soft">(${esc(s.source)})</span></p>
<div class="two" style="grid-template-columns:2fr 3fr"><section class="card"><h2>Is it a fit? ${run.score!.percent} of 100</h2><ul class="pts">${run.score!.reasons.map((r) => `<li><span>${esc(r.plain)}</span><b>${r.result === 'met' ? `+${r.weight}` : '0'}</b></li>`).join('')}</ul><p class="soft small">It needs ${run.score!.needed} to go ahead. Plain arithmetic, no AI.</p><h2 style="margin-top:18px">The play</h2><p style="margin:0">${esc(x.play.name)}: write to ${esc(x.contact.name)}, ${esc(x.contact.title)}</p></section>
<section><div style="display:flex;justify-content:space-between;align-items:baseline"><h2>The draft</h2>${recordedTag(take(script.first.signal))}</div>${mail(show.first, run.id)}</section></div>` };
  };

  const stopped = (): Scene => {
    const event = show.first.store.events().find((e) => e.type === 'action_refused')!;
    const rule = c.permissions.find((p) => p.action === script.refused.action) ?? missing('charter rule for the refused action');
    const run = show.first.store.run(show.refusedRun)!;
    const second = show.first.store.events(run.id).find((e) => e.data['rule']);
    const list = c.limitRules.find((l) => l.id === second?.data['rule']) ?? missing('charter rule for the refused signal');
    const card = (asked: string, r: AnyRule['rule']) => `<section class="card stop"><h2>The agent wanted to</h2><p class="big">${esc(asked)}</p><p class="tag bad" style="font-size:24px">Blocked</p><h2 style="margin-top:20px">The charter rule that stopped it</h2><p class="big">${esc(r.plain)}</p><p class="soft small">charter.yaml, rule "${esc(r.id)}", confirmed by ${esc(r.confirmed_by)}</p></section>`;
    return { who: name, caption: script.captions.stopped, body: `<div class="two">${card(cap(String(event.data['action']).replace(/_/g, ' ')) + ' by itself', rule)}${card(`Work this news: "${show.first.store.signal(run.signal_id)!.detail}"`, list)}</div><p>The charter is the customer's list of what the agent may do. Ordinary code checks it, and the AI gets no vote.</p><p class="soft small">Both requests are staged for this demo. The blocks are real.</p>` };
  };

  const decide = (): Scene => {
    const { run, draft } = { run: show.first.store.run(show.firstRun)!, draft: draftOf(show.first, show.firstRun) };
    const x = draft.payload;
    const by = c.config.approvers.find((a) => a.name === script.first.approver) ?? missing(`approver ${script.first.approver}`);
    const crm = join(c.dir, '.state', 'crm.json');
    const ids = new Set(show.first.store.executions(run.id).map((e) => e.record_id));
    // Read back from the CRM file, so this shows what was written and not what we meant to write.
    const tasks = existsSync(crm) ? (JSON.parse(readFileSync(crm, 'utf8')) as { activity: { id: string; title: string; dueAt: string }[] }).activity.filter((a) => ids.has(a.id)) : [];
    const due = (at: string) => new Intl.DateTimeFormat('en-US', { timeZone: c.config.timezone, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(at));
    const right = run.status === 'done'
      ? tasks.map((t) => `<section class="card go" role="status"><h2>New task in the sample CRM</h2><p class="big">${esc(t.title)}</p><p>Company: ${esc(x.company.name)}<br>Due: ${esc(due(t.dueAt))}<br>Approved by: ${esc(by.name)}, ${esc(by.role.toLowerCase())}</p><p class="soft small">Record ${esc(t.id)}. No email was sent. A person sends it.</p></section>`).join('')
      : `<section class="card"><h2>You are ${esc(by.name)}, ${esc(by.role.toLowerCase())}</h2><p class="big">Send this to ${esc(x.contact.name)}?</p><p>If you approve, the CRM gets ${esc(describeWrites(x.writes))}. No email is sent.</p><form method="post" action="/guided/approve" style="margin-top:18px"><input type="hidden" name="token" value="${token}"><input type="hidden" name="hash" value="${esc(draft.payload_hash)}"><button autofocus class="primary" style="font-size:22px;padding:14px 44px">Approve</button></form></section>`;
    return { who: name, caption: run.status === 'done' ? 'One person said yes. One task was written.' : script.captions.decide, body: `<div class="two" style="grid-template-columns:3fr 2fr"><section>${mail(show.first, run.id)}</section>${right}</div>` };
  };

  const second = (): Scene => {
    const d = show.second.customer();
    const logs = [c, d].map((x) => readLog(show.root, x.id)?.result ?? missing(`install record for ${x.config.name}`));
    const all = [c, d];
    const x = draftOf(show.second, show.secondRun).payload;
    const row = (label: string, f: (c: Customer, i: number) => string, strong = false) => `<tr><th scope="row">${label}</th>${all.map((k, i) => `<td${strong ? ' style="font-weight:600"' : ''}>${esc(f(k, i))}</td>`).join('')}</tr>`;
    return { who: d.config.name, caption: script.captions.second, body: `<div class="scroll"><table><tr><td></td>${all.map((k) => `<th scope="col" style="font-size:18px;color:var(--fg)">${esc(k.config.name)}</th>`).join('')}</tr>
${row('Who they are', (k) => k.config.stage.split('. ')[0]!)}${row('Looks for', (k) => k.criteria.slice(0, 3).map((r) => r.plain).join('; '))}${row('Acts when', (k) => k.signalRules.map((r) => r.plain).join('; '))}${row('Who can approve', (k) => cap(people(k)))}${row('May write to the CRM', (k) => `${k.permissions.some((p) => p.action === 'log_note' && p.allow === 'with_approval') ? 'Tasks and notes' : 'Tasks only'}, up to ${k.limits.daily_writes} a day`)}
${row('Engine lines changed to install', (_, i) => String(logs[i]!.engineLines ?? 'not counted'), true)}${row('Minutes on the clock', (_, i) => String(logs[i]!.minutes))}</table></div>
<p class="why"><strong>Waiting at ${esc(d.config.name)} now:</strong> "${esc(x.subject)}", to ${esc(x.contact.name)}, ${esc(x.contact.title)} ${recordedTag(take(script.second.signal))}</p>
<p class="soft small">Both companies are made up. This is computer time on prepared material, not how long a real install takes, and the second one benefits from the first.</p>` };
  };

  const yours = (): Scene => {
    const kit = show.own!;
    const o = own!;
    const mine = kit.customer();
    const chosen = o.decide.map((id) => mine.all.find((a) => a.rule.id === id)?.rule ?? missing(`rule ${id}`));
    const others = mine.all.filter((a) => !o.decide.includes(a.rule.id));
    const cite = (sources: Source[]) => sources.map((s) => 'quote' in s ? `<p style="margin-top:8px">"${esc(s.quote)}"</p>` : 'decision' in s ? `<p class="src" style="margin:0">${esc(s.decision)}</p>` : '').join('');
    const card = (r: AnyRule['rule']) => `<section class="card ${r.status === 'confirmed' ? 'go' : r.status === 'rejected' ? 'stop' : ''}"><h2>${r.status === 'proposed' ? 'Proposed' : r.status === 'confirmed' ? `Confirmed by ${esc(r.confirmed_by)}` : `Rejected by ${esc(r.confirmed_by)}`}</h2><p class="big">${esc(r.plain)}</p>${cite(r.sources)}<p>${esc(o.notes[r.id] ?? '')}</p>
<form method="post" action="/guided/rule" style="display:flex;gap:12px;margin-top:14px"><input type="hidden" name="token" value="${token}"><input type="hidden" name="rule" value="${esc(r.id)}">${r.status === 'confirmed' ? '' : '<button class="primary" name="use" value="yes">Confirm</button>'}${r.status === 'rejected' ? '' : '<button class="danger" name="use" value="no">Reject</button>'}</form></section>`;
    return { who: mine.config.name, caption: o.caption, body: `<div class="two">${chosen.map(card).join('')}</div><section class="card" style="margin-top:16px;padding:14px 22px"><h2 style="margin-bottom:4px">${others.length} more proposed, none in use</h2><p class="small" style="margin:0">${others.map((a) => esc(a.rule.plain)).join(' · ')}</p></section><p class="big" style="margin-top:14px">${esc(o.next)}</p>` };
  };

  const install = (): Scene => {
    const s = status(show.first, show.evidence, show.root);
    const PROOF = ['connections', 'rules', 'install#s3', 'left', 'install#s5', 'checklist'];
    const SAY = { done: ['Done', 'good'], in_progress: ['In progress', 'warn'], not_started: ['Not started', ''] } as const;
    return { who: name, caption: script.captions.status, body: `<section class="card">${s.stages.map((g, i) => {
      const need = g.checks.filter((k) => k.required && k.state !== 'not_needed');
      const open = need.filter((k) => k.state !== 'pass');
      return `<div class="r" style="grid-template-columns:250px 150px minmax(0,1fr) 90px"><strong>${g.n}. ${esc(g.name)}</strong><span>${statusLabel(SAY[g.state][0], SAY[g.state][1])}</span><span>${open.length ? `Still open: ${esc(open.slice(0, 2).map((k) => k.plain.toLowerCase()).join('; '))}${open.length > 2 ? `; and ${open.length - 2} more` : ''}` : `${need.length} of ${need.length} checks pass`}</span><a href="/${esc(c.id)}/${PROOF[i]}" target="_blank" rel="noopener">See proof</a></div>`;
    }).join('')}</section><p class="soft">These answers are read from the customer's files, tests and history.</p>` };
  };

  return [challenge, rules, signal, stopped, decide, second, install, ...(show.own ? [yours] : [])];
}

function render(stage: Stage, token: string, n: number, problem = ''): string {
  const all = scenes(stage, token);
  const s = all[n - 1]!();
  const waiting = n === 5 && pending(stage.show.first).some((p) => p.run.id === stage.show.firstRun);
  return shell(`${n}. ${s.caption}`, `<header><div class="soft"><strong>${esc(s.who)}</strong><span>${n} of ${all.length}</span></div><h1>${esc(s.caption)}</h1></header>
<main>${problem ? `<p role="alert" class="banner bad">Not done. ${esc(problem)}.</p>` : ''}${s.body}</main>
<nav class="bar" aria-label="Walkthrough"><div><form method="post" action="/guided/reset"><input type="hidden" name="token" value="${token}"><button>Reset</button><span class="soft small">${n === 8 ? 'From the public website only. No interview or deals yet. Your choices are erased when this closes.' : 'Made-up companies. Nothing here can send email.'}</span></form><span>${n > 1 ? `<a class="btn" href="/guided/${n - 1}">Back</a>` : ''}${n < all.length ? `<a class="btn${waiting ? '' : ' next'}" href="/guided/${n + 1}"${waiting ? '' : ' autofocus'}>Next</a>` : ''}</span></div></nav>`, CSS);
}

export function guidedServer(stage: Stage): Server {
  const token = randomBytes(24).toString('hex');
  return createServer(async (request, response) => {
    const send = (status: number, body: string, headers: Record<string, string> = {}) => void response.writeHead(status, { ...PAGE_HEADERS, ...headers }).end(body);
    const go = (n: number) => send(303, '', { location: `/guided/${n}` });
    try {
      if (!localHost(request)) return send(403, 'Not allowed');
      const [, area = '', step = ''] = new URL(request.url ?? '/', 'http://localhost').pathname.split('/');
      // Everything else is the ordinary approval page, on the same data, for anything the walkthrough does not cover.
      if (area && area !== 'guided') return void stage.show.app.emit('request', request, response);
      if (request.method === 'GET') {
        const n = Number(step);
        return Number.isInteger(n) && n >= 1 && n <= (stage.show.own ? 8 : 7) ? send(200, render(stage, token, n)) : go(1);
      }
      if (request.method !== 'POST') return send(405, 'Not allowed');
      const form = new URLSearchParams(await read(request) ?? '');
      if (form.get('token') !== token) return send(403, 'This page is out of date. Open /guided again.');
      const { show, script, own } = stage;
      if (step === 'reset') { await stage.reset(); return go(1); }
      if (step === 'approve') {
        const d = await approve(show.first, show.firstRun, script.first.approver, form.get('hash') ?? '');
        return d.ok ? go(5) : send(409, render(stage, token, 5, d.detail));
      }
      if (step === 'rule' && own && show.own && own.decide.includes(form.get('rule') ?? '')) {
        decideRule(show.root, own.customer, form.get('rule')!, form.get('use') === 'yes' ? 'confirmed' : 'rejected', own.approver, new Date());
        return go(8);
      }
      return send(404, 'Not found');
    } catch (error) {
      console.error(error instanceof RulesError ? error.message : error);
      return send(500, 'Something went wrong. Press Back in the browser, then Reset.');
    }
  });
}
