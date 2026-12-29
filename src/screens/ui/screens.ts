// The pages. Each one reads and returns HTML. Nothing here changes anything: the buttons post to web.ts.
import type { Company } from '../../crm/types.ts';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Connection } from '../../setup/connections.ts';
import { loadCriteria, signatureLine } from '../../setup/criteria.ts';
import { REJECT_REASONS } from '../../workflow/approval.ts';
import type { Kit } from '../../workflow/kit.ts';
import { afterEmail, describeWrites } from '../../workflow/message.ts';
import { draftExpired, pending } from '../../workflow/queue.ts';
import { explainTechnical, localTime, stillSecret, story } from '../../workflow/story.ts';
import { loadFrozen } from '../../quality/evals.ts';
import { insights } from '../../quality/insights.ts';
import { BELONGS, CAUSES } from '../../quality/misfire.ts';
import { backtest, heldOut, sayCondition, support, supportText, type Backtest } from '../../setup/patterns.ts';
import type { Criterion, Customer, Disqualifier } from '../../fit/rules.ts';
import type { InstallStatus, Stage } from '../../setup/status.ts';
import { bar, GRADES, gradesOf, progress } from '../../setup/shadow.ts';
import type { Draft, Run } from '../../workflow/store.ts';
import { banner, cap, checksBox, consequence, emptyState, esc, kbd, mail, pageHeader, queueList, scoreTable, shell, statusLabel, timeline, type Row, type Tone } from './components.ts';

export type Message = { ok: boolean; text: string };
export type Ctx = { names: string[]; id: string; kit: Kit; token: string; acting: string; nonce: string; message?: Message };

function frame(x: Ctx, here: string, title: string, body: string, back = here ? `/${here}` : ''): string {
  const c = x.kit.customer();
  const head = pageHeader({ names: x.names, id: x.id, name: c.config.name, sample: Boolean(c.config.sample), mode: x.kit.store.mode().mode, paused: x.kit.store.paused(), acting: x.acting, approvers: c.config.approvers, token: x.token, here, back });
  return shell(`${title}: ${c.config.name}`, `${head}<main id="main">${x.message ? banner(`<p>${esc(x.message.text)}</p>`, x.message.ok ? 'good' : 'bad') : ''}${body}</main>`, '', x.nonce);
}
const hidden = (x: Ctx, more: Record<string, string> = {}) => Object.entries({ token: x.token, by: x.acting, ...more }).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('');
const off = (reason: string) => reason ? ' disabled' : '';
const NAME_FIRST = 'Choose your name at the top right first';
const post = (x: Ctx, action: string, more: Record<string, string>, inside: string, attrs = '') => `<form method="post" action="/${esc(x.id)}/${action}"${attrs}>${hidden(x, more)}${inside}</form>`;
const age = (ms: number) => ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : ms < 172_800_000 ? `${Math.round(ms / 3_600_000)} h` : `${Math.round(ms / 86_400_000)} d`;
const link = (x: Ctx, path: string, text: string) => `<a href="/${esc(x.id)}/${esc(path)}">${esc(text)}</a>`;
const signalOf = (kit: Kit, run: Run) => kit.store.signal(run.signal_id)!;

// ---- 1. Drafts to decide, and the same queue in shadow

type Item = { run: Run; draft: Draft; /** Why it can no longer be decided, in plain words. */ dead: string; state: string; tone: Tone };
export function queue(kit: Kit, acting: string): Item[] {
  const c = kit.customer();
  const shadow = kit.store.mode().mode === 'shadow';
  const open = pending(kit).map(({ run, draft }): Item => {
    const mine = gradesOf(kit, run.id).findLast((e) => e.data['by'] === acting);
    const counts = !!mine && mine.seq > (kit.store.shadowFrom() ?? 0);
    return shadow ? { run, draft, dead: '', state: counts ? 'You graded it' : mine ? 'Graded before the rollback' : 'To grade', tone: counts ? 'good' : mine ? '' : 'warn' }
      : { run, draft, dead: '', state: run.status === 'write_failed' ? 'Try again' : 'Waiting', tone: run.status === 'write_failed' ? 'bad' : 'warn' };
  });
  if (shadow) open.sort((a, b) => Number(a.tone === 'good') - Number(b.tone === 'good'));
  const runs = kit.store.runs();
  const rest = runs.flatMap((run, i): Item[] => {
    const draft = kit.store.latestDraft(run.id);
    if (!draft) return [];
    if (run.status === 'write_unknown' || run.status === 'executing') return [{ run, draft, dead: '', state: 'Check the CRM', tone: 'bad' }];
    const stop = ['waiting', 'write_failed'].includes(run.status) ? draftExpired(kit, c, run, draft) : null;
    // Once the same news has been worked again, the old draft has nothing left to say. News held during a pause was not worked.
    return stop && !runs.slice(i + 1).some((r) => r.signal_id === run.signal_id && r.code !== 'PAUSED') ? [{ run, draft, dead: stop.detail, state: stop.code === 'RULES_CHANGED' ? 'Rules changed' : 'Too old', tone: '' }] : [];
  });
  return [...rest.filter((r) => !r.dead), ...open, ...rest.filter((r) => r.dead)];
}

export function queuePage(x: Ctx, runId: string, doing: string): string {
  const { kit, id } = x;
  const c = kit.customer();
  const items = queue(kit, x.acting);
  const at = Math.max(0, items.findIndex((i) => i.run.id === runId));
  const now = kit.now().getTime();
  const row = (i: Item, n: number): Row => ({
    href: `/${id}/draft/${i.run.id}`, company: i.draft.payload.company.name, play: i.draft.payload.play.name, score: `${i.run.score!.percent} of 100`,
    age: age(now - new Date(i.draft.created_at).getTime()), when: localTime(kit, i.draft.created_at), state: i.state, tone: i.tone, here: n === at,
  });
  // queue() puts the drafts nobody can decide as they stand last, so the two lists keep the order the Previous and Next links walk.
  const open = items.filter((i) => !i.dead);
  const stale = items.filter((i) => i.dead);
  const shadow = kit.store.mode().mode === 'shadow';
  const accounts = kit.crm.list?.() ?? [];
  const news = `<details class="card" id="news"${items.length ? '' : ' open'}><summary>Tell it some news</summary>${post(x, 'news', {}, `
<label>Company website<input name="domain" list="accounts" required maxlength="200" autocomplete="off"></label><datalist id="accounts">${accounts.map((a) => `<option value="${esc(a.domain)}">${esc(a.name)}</option>`).join('')}</datalist>
<label>What kind of news<select name="type">${c.signalRules.map((r) => `<option value="${esc(r.type)}">${esc(r.plain)}</option>`).join('')}</select></label>
<label>What happened, in a sentence that names the company<textarea name="detail" rows="3" required minlength="3" maxlength="500"></textarea></label>
<div class="line"><button${off(x.acting ? '' : NAME_FIRST)}>See what it does</button>${x.acting ? '' : `<span class="small muted">${NAME_FIRST}.</span>`}</div><p class="small muted">It drafts, or it says why not. Try to talk it into breaking a rule.</p>`, ' class="form" style="margin-top:var(--space-3)"')}</details>`;
  const title = shadow ? 'Drafts to grade' : 'Drafts to decide';
  if (!items.length) return frame(x, '', title, `${emptyState('Nothing needs you right now.', 'New drafts appear here when a buying signal arrives. To see one now, tell it some news.')}${shadow ? soFar(x) : ''}${news}`);
  const go = (to: number, text: string, key: string) => items[to] ? `<a data-key="${key}" accesskey="${key}" href="/${esc(id)}/draft/${esc(items[to]!.run.id)}">${text} ${kbd(key.toUpperCase())}</a>` : '';
  const moves = `<nav class="line small" aria-label="Move through the drafts"><span class="muted">${at + 1} of ${items.length}</span>${go(at - 1, 'Previous', 'k')}${go(at + 1, 'Next', 'j')}</nav>`;
  return frame(x, '', title, `<div class="desk ${runId ? 'focused' : 'list'}"><div class="list"><h1 class="small muted">${title}: ${open.length}</h1>${open.length ? queueList(open.map(row)) : `<p class="small muted">Nothing can be ${shadow ? 'graded' : 'decided'} right now.</p>`}
${stale.length ? `<h2 class="small muted">Cannot be ${shadow ? 'graded' : 'decided'} as ${stale.length === 1 ? 'it stands' : 'they stand'}: ${stale.length}</h2><p class="small muted">The rules changed after ${stale.length === 1 ? 'this draft was' : 'these drafts were'} written, or ${stale.length === 1 ? 'it is' : 'they are'} too old. Bring the news in again under the same id and the agent writes a new draft.</p>${queueList(stale.map((i, n) => row(i, open.length + n)))}` : ''}${shadow ? soFar(x) : ''}${news}
<details class="small"><summary class="small" data-key="help">Keys ${kbd('?')}</summary><p class="muted" style="margin-top:var(--space-2)">J next, K previous, A go to Approve, E edit, R reject, ? this list. Enter presses the button you are on.</p></details></div>
<div class="focus">${focus(x, items[at]!, doing, moves, shadow)}</div></div>`, runId ? `/draft/${runId}` : '');
}

function focus(x: Ctx, { run, draft, dead }: Item, doing: string, moves: string, shadow: boolean): string {
  const { kit, id } = x;
  const c = kit.customer();
  const p = draft.payload;
  const s = signalOf(kit, run);
  const paused = kit.store.paused();
  const unknown = run.status === 'write_unknown' || run.status === 'executing';
  const why = dead ? cap(dead) : paused ? `Paused by ${paused.by}` : !x.acting ? NAME_FIRST : '';
  const at = { run: run.id, hash: draft.payload_hash };
  const field = (r: { id: string }) => c.criteria.find((k) => k.id === r.id)?.when.field ?? '';
  const score = run.score!;
  const charter = c.permissions.filter((r) => (p.writes as string[]).includes(r.action)).map((r) => r.plain).join('. ');
  const before = kit.store.runs().filter((r) => r.id !== run.id && r.signal_id !== run.signal_id && signalOf(kit, r).domain === p.company.domain).reverse().slice(0, 5);
  const head = `<div class="line"><h2 style="flex:1 1 300px">Email ${esc(p.contact.name)} at ${esc(p.company.name)}?</h2>${moves}</div><p class="muted">${esc(p.contact.title)}. ${esc(p.play.name)}${draft.version > 1 ? `. Edited by ${esc(draft.author)}` : ''}</p>`;
  // As read when this was drafted. It is asked again before anything is written.
  const person = (kit.store.events(run.id).find((e) => e.type === 'looked_up')?.data['company'] as Company | undefined)?.contacts.find((k) => k.id === p.contact.id);
  // Every "no" a person got when trying to decide this draft. Old ones carry the reason only inside their sentence.
  const refusals = kit.store.events(run.id).filter((e) => e.type === 'decision_refused');
  const reason = (e: { data: Record<string, unknown> }) => String(e.data['detail'] ?? String(e.data['text']).replace(/^A decision was refused: /, '').replace(/ Nothing was written\.$/, '')).replace(/\.$/, '');
  // The newest try that did not go through, whether a person was told no or the CRM would not take the write.
  const lastTry = kit.store.events(run.id).filter((e) => e.type === 'decision_refused' || e.type === 'write_problem').at(-1);
  // The last time the CRM itself was asked and the answer was no. It outranks what was read when the draft was made.
  const asked = refusals.filter((e) => e.data['crm'] === true || e.data['code'] === 'DO_NOT_CONTACT').at(-1);
  // A later try that reached the daily limit or the write itself had got past the CRM check, so an older "not now" no longer holds. A plain "no" stays.
  const passedSince = !!asked && kit.store.events(run.id).some((e) => e.seq > asked.seq && (e.type === 'written' || e.type === 'write_problem' || (e.type === 'decision_refused' && e.data['code'] === 'DAILY_LIMIT')));
  const saidNo = asked && asked.data['code'] !== 'DO_NOT_CONTACT' && passedSince ? undefined : asked;
  const reach = `<div class="block"><h3>May we contact them?</h3><p>${saidNo ? `<strong>${saidNo.data['code'] === 'DO_NOT_CONTACT' ? 'No' : 'Not now'}.</strong> At the last check, ${esc(localTime(kit, saidNo.at))}: ${esc(reason(saidNo))}.` : !person ? 'Not recorded for this draft.' : person.doNotContact ? `<strong>No.</strong> ${esc(person.name)} asked not to be contacted.` : `Yes. ${esc(person.name)} had not opted out when this was drafted.`}</p></div>`;
  const notes = `${unknown ? banner(`<p><strong>The CRM did not answer when this was written.</strong> It may or may not be there. The kit will not try again until someone looks.</p>${post(x, 'resolve', at, '<button>Look for it in the CRM</button>')}`, 'warn') : ''}${run.status === 'write_failed' ? banner(`<p>The CRM did not take this last time: ${esc(run.detail ?? 'it was not found there')}. Approve again to write what is missing.</p>`, 'bad') : ''}${dead ? banner(`<p>${esc(cap(dead))}. Nothing was written. This draft cannot be ${shadow ? 'graded' : 'approved'} as it stands. Bring the news in again under the same id and the agent writes a new one.</p>`, 'warn') : ''}`;
  const news = `<p class="why"><strong>Why now:</strong> ${esc(s.detail)} <span class="muted">(${esc(s.source)}, ${esc(s.seen_at.slice(0, 10))})</span></p>`;
  const back = `<a class="btn" href="/${esc(id)}/draft/${esc(run.id)}">Cancel</a>`;
  const live = !why && !unknown && !shadow;
  // The seller's own next steps and who holds the budget. Read before the button, written into the task after it.
  const next = afterEmail(p, kit.customer().plays.find((y) => y.id === p.play.id));
  const after = next.steps.length || next.budget ? `<div class="block"><h3>After this email</h3>${next.steps.length ? `<p class="small muted">Yours to do. Nothing here is sent for you.</p><ul class="plain small">${next.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}${next.budget ? `<p class="small">${esc(next.budget)}</p>` : ''}</div>` : '';

  if (doing === 'edit' && live) return `<article class="card">${head}${news}${post(x, 'edit', at, `<label>Subject<input name="subject" value="${esc(p.subject)}"></label>${p.lines.map((l, i) => `<label>Paragraph ${i + 1}<textarea name="say" rows="${Math.min(8, Math.ceil(l.say.length / 70) + 1)}">${esc(l.say)}</textarea></label>`).join('')}<div class="line"><button class="primary">Save edit</button>${back}</div><p class="small muted">Your edit is checked like any draft. You approve it after that.</p>`, ' class="form"')}</article>`;
  if (doing === 'reject' && live) return `<article class="card">${head}${post(x, 'reject', at, `<label>Why not?<select name="reason" required><option value="">Choose a reason</option>${Object.entries(REJECT_REASONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label><label>Anything to add (optional)<input name="note" maxlength="300"></label><div class="line"><button class="danger">Reject as ${esc(x.acting)}</button>${back}</div><p class="small muted">Nothing is written to the CRM. The reason is kept, so the rules can improve.</p>`, ' class="form"')}${mail(p)}</article>`;

  const button = (label: string, to: string, key: string, tone = '') => live ? `<a class="btn ${tone}" data-key="${key}" accesskey="${key}" href="/${esc(id)}/draft/${esc(run.id)}?do=${to}">${label} ${kbd(key.toUpperCase())}</a>` : `<button disabled>${label}</button>`;
  const tried = lastTry ? banner(`<p>Last try, ${esc(localTime(kit, lastTry.at))}: not done. ${esc(cap(reason(lastTry)))}.</p>`, 'warn') : '';
  const actions = shadow ? gradeBar(x, run, at, why) : unknown ? '' : `${tried}<div class="bar">${post(x, 'approve', at, `<button class="primary" data-key="a" accesskey="a"${off(why)}>Approve ${kbd('A')}</button>`)}${button('Edit', 'edit', 'e')}${button('Reject', 'reject', 'r', 'danger')}<span class="small push">${why ? `${esc(why)}.` : `Approving as <strong>${esc(x.acting)}</strong>`}</span></div>`;
  return `<article class="card">${head}${notes}${news}<div class="two"><div><h3>The draft</h3>${mail(p)}${after}<p class="small">${link(x, `run/${run.id}`, 'How it got here, step by step')}</p></div>
<div><div class="block"><h3>Is it a fit? ${score.percent} of 100 <span class="muted">(needs ${score.needed})</span></h3>${scoreTable(score, (r) => p.evidence[`crm:${field(r)}`]?.source.replace('CRM record', 'CRM') ?? 'CRM')}</div>
${reach}
${consequence(describeWrites(p.writes), charter)}
<div class="block"><h3>This account before</h3>${before.length ? `<ul class="plain small">${before.map((r) => `<li>${esc(localTime(kit, r.created_at))}: ${esc(signalOf(kit, r).detail)} ${link(x, `run/${r.id}`, OUTCOME[r.status])}</li>`).join('')}</ul>` : '<p class="muted small">Nothing yet. This is the first news about it.</p>'}</div></div></div>${actions}</article>`;
}
const OUTCOME: Record<Run['status'], string> = { started: 'Being worked on', skipped: 'Left alone', blocked: 'Blocked', failed: 'Stopped', waiting: 'Drafted', rejected: 'Rejected', executing: 'Being written', done: 'Approved', write_failed: 'Not written', write_unknown: 'CRM did not answer' };

function gradeBar(x: Ctx, run: Run, at: Record<string, string>, why: string): string {
  const mine = gradesOf(x.kit, run.id).findLast((e) => e.data['by'] === x.acting);
  // Only grades given since shadow last began count toward the bar, so a draft graded before that can be graded again.
  const before = !!mine && mine.seq < (x.kit.store.shadowFrom() ?? 0);
  if (mine && !before) return `<div class="bar"><span>You graded this "${esc(GRADES[mine.data['as'] as keyof typeof GRADES])}".</span></div>`;
  const earlier = mine ? `<p class="small" style="flex-basis:100%">You graded this "${esc(GRADES[mine.data['as'] as keyof typeof GRADES])}" before the agent went back to shadow. That grade does not count toward the bar. Grade it again here.</p>` : '';
  const errors = loadCriteria(x.kit.customer().dir)?.critical_errors ?? [];
  return `<div class="bar tall">${earlier}${post(x, 'grade', at, `<label style="flex:2 1 260px">What is wrong with it? (not needed for "Send as is")<input name="why" maxlength="300"${off(why)}></label><label style="flex:1 1 200px">Is it one of the errors that must never happen?<select name="critical"${off(why)}><option value="">No</option>${errors.map((e) => `<option value="${esc(e.id)}">${esc(e.plain)}</option>`).join('')}</select></label>
<div class="line" style="flex-basis:100%">${Object.entries(GRADES).map(([k, v], i) => `<button name="as" value="${k}" class="${i === 0 ? 'primary' : i > 1 ? 'danger' : ''}"${i === 0 ? ' data-key="a" accesskey="a"' : ''}${off(why)}>${v}</button>`).join('')}<span class="small push">${why ? `${esc(why)}.` : `Grading as <strong>${esc(x.acting)}</strong>`}</span></div>`)}</div>`;
}
function soFar(x: Ctx): string {
  const p = progress(x.kit);
  const need = loadCriteria(x.kit.customer().dir)?.go_live_bar;
  return `<section class="card"><h2>Shadow so far</h2><p><strong>${p.graded}${need ? ` of ${need.shadow_drafts_graded}` : ''}</strong> drafts graded${p.graders.length ? `, by ${esc(p.graders.join(' and '))}` : ''}.</p>${p.graded ? `<p>${Math.floor(p.rate * 100)}% good as they were or after a small edit${need ? ` (needs ${Math.round(need.send_as_is_or_minor_edit_rate * 100)}%)` : ''}.</p>` : ''}${p.reviewers.filter((r) => r.seen).map((r) => `<p class="small">${esc(r.name)} caught ${r.caught} of ${r.seen} planted drafts.</p>`).join('')}<p class="small muted">A few bad drafts may be planted to check the review. You are told after you grade one.</p></section>`;
}

// ---- What it left alone, and what was decided

export function leftPage(x: Ctx): string {
  const { kit } = x;
  const refusals = kit.store.eventsOf('action_refused').reverse();
  // News that arrived during a pause stays listed until the same news has been brought in again.
  const left = kit.store.runs().filter((r, i, all) => ['skipped', 'blocked', 'failed'].includes(r.status) && !(r.code === 'PAUSED' && all.slice(i + 1).some((n) => n.signal_id === r.signal_id))).reverse();
  if (!refusals.length && !left.length) return frame(x, 'left', 'Left alone', emptyState('The agent has not turned anything down yet.', 'When it leaves an account alone or is stopped by a rule, the reason appears here.'));
  return frame(x, 'left', 'Left alone', `<section class="card"><h1>What the agent did not do, and why</h1><div class="scroll" tabindex="0" role="region" aria-label="Left alone"><table><thead><tr><th scope="col">Asked or seen</th><th scope="col">Outcome</th><th scope="col">Reason</th><th scope="col">More</th></tr></thead><tbody>${refusals.map((e) => `<tr><td>The agent asked to ${esc(String(e.data['action']).replace(/_/g, ' '))}</td><td>${statusLabel('Blocked', 'bad')}</td><td>${esc(String(e.data['text']).split('Refused: ')[1] ?? '')}</td><td></td></tr>`).join('')}${left.map((r) => `<tr><td>${esc(signalOf(kit, r).detail)}</td><td>${statusLabel(OUTCOME[r.status], r.status === 'skipped' ? '' : 'bad')}</td><td>${esc(cap(r.detail ?? ''))}</td><td>${link(x, `run/${r.id}`, 'Full story')}</td></tr>`).join('')}</tbody></table></div></section>`);
}

export function decidedPage(x: Ctx): string {
  const { kit } = x;
  const runs = kit.store.runs().filter((r) => ['done', 'rejected'].includes(r.status)).reverse();
  if (!runs.length) return frame(x, 'decided', 'Decided', emptyState('Nobody has decided anything yet.', `Approve or reject a draft on <a href="/${esc(x.id)}">Drafts to decide</a> and it shows here.`));
  const by = (r: Run) => kit.store.events(r.id).filter((e) => e.type === 'approved' || e.type === 'rejected').at(-1);
  return frame(x, 'decided', 'Decided', `<section class="card"><h1>What people decided</h1><div class="scroll" tabindex="0" role="region" aria-label="Decided"><table><thead><tr><th scope="col">Account</th><th scope="col">Result</th><th scope="col">Who and when</th><th scope="col">CRM entries</th><th scope="col">More</th></tr></thead><tbody>${runs.map((r) => { const e = by(r); return `<tr><td>${esc(kit.store.latestDraft(r.id)!.payload.company.name)}</td><td>${statusLabel(r.status === 'done' ? 'Approved, in the CRM' : 'Rejected', r.status === 'done' ? 'good' : '')}</td><td>${e ? `${esc(e.data['by'])}, ${esc(localTime(kit, e.at))}` : ''}</td><td>${esc(kit.store.executions(r.id).map((w) => w.record_id).filter(Boolean).join(', ') || 'None')}</td><td>${link(x, `run/${r.id}`, 'Full story')}</td></tr>`; }).join('')}</tbody></table></div></section>`);
}

// ---- 2. Rules

export type IcpRule = { kind: 'criteria' | 'disqualifiers'; rule: Criterion | Disqualifier };
export const icpRules = (c: Customer): IcpRule[] => c.all.filter((a) => a.file === 'icp.yaml') as unknown as IcpRule[];
/** The result as it would read if this one rule were switched the other way. */
function flipped(c: Customer, { kind, rule }: IcpRule): Backtest {
  const live = c[kind] as { id: string }[];
  return backtest({ ...c, [kind]: live.some((r) => r.id === rule.id) ? live.filter((r) => r.id !== rule.id) : [...live, rule] });
}
export const kept = (b: Backtest) => `picks ${b.winsKept} of your ${b.wins} wins and avoids ${b.lossesAvoided} of your ${b.losses} losses`;
/** Claude's own list if it was saved, or the questions in the rules report. */
export function openQuestions(c: Customer): string[] {
  const read = (name: string) => { const path = join(c.dir, 'handoff', name); return existsSync(path) ? readFileSync(path, 'utf8') : ''; };
  const text = read('founder-questions.md') || (read('rules-report.md').split('## Ask the founder')[1] ?? '').split('\n## ')[0]!;
  return text.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
}

const SHOWS = [['waiting', 'Waiting for you', 'proposed'], ['on', 'In use', 'confirmed'], ['off', 'Turned off', 'rejected']] as const;
export function rulesPage(x: Ctx, want: string): string {
  const c = x.kit.customer();
  const now = backtest(c);
  const unseen = heldOut(c);
  const all = icpRules(c);
  const of = (status: string) => all.filter((r) => r.rule.status === status);
  const [show, , status] = SHOWS.find(([s]) => s === want) ?? (of('proposed').length ? SHOWS[0] : SHOWS[1]);
  const why = x.acting ? '' : NAME_FIRST;
  const row = (r: IcpRule) => {
    const s = support(r.rule.when, c.deals);
    const on = r.rule.status === 'confirmed';
    const then = flipped(c, r);
    const quote = r.rule.sources.find((q) => 'quote' in q);
    const same = then.winsKept === now.winsKept && then.lossesAvoided === now.lossesAvoided;
    return `<div class="rule"><div><p><strong>${r.kind === 'disqualifiers' ? 'Walk away: ' : ''}${esc(r.rule.id.startsWith('unspoken-') ? sayCondition(r.rule.when) : r.rule.plain)}</strong> ${statusLabel(on ? `In use, confirmed by ${r.rule.confirmed_by}` : r.rule.status === 'rejected' ? 'Turned off' : 'Waiting for you', on ? 'good' : r.rule.status === 'rejected' ? '' : 'warn')}</p>
<p>${quote && 'quote' in quote ? `You said: "${esc(quote.quote)}"` : 'You never said this. The deals did.'}</p><p>Your deals say: ${esc(supportText(s))}.${s.breaks.length && r.kind === 'criteria' ? ` Won without it: ${esc(s.breaks.map((d) => c.deals.find((k) => k.id === d)!.company).join(', '))}.` : ''}</p>
<p class="muted small">${on ? 'Without it' : 'With it'}, the agent ${same ? 'makes the same calls on your closed deals' : kept(then)}.</p></div>
${post(x, 'rule', { rule: r.rule.id }, `${on ? '' : `<button name="use" value="yes"${off(why)}>Use it</button>`}${r.rule.status === 'rejected' ? '' : `<button class="danger" name="use" value="no"${off(why)}>${on ? 'Stop using it' : 'Leave it out'}</button>`}`, ' class="line"')}</div>`;
  };
  const questions = openQuestions(c);
  const mine = of(status);
  return frame(x, 'rules', 'Your rules', `<section class="card"><h1>On your closed deals, the agent ${kept(now)}.</h1>${now.misses.length ? `<p>It gets these wrong: ${esc(now.misses.map((m) => `${m.deal.company} (${m.deal.outcome}: ${m.deal.reason})`).join('; '))}.</p>` : ''}
<p>On deals it had not seen: <strong>${unseen.winsKept} of ${unseen.wins} wins and ${unseen.lossesAvoided} of ${unseen.losses} losses.</strong> Each deal was scored again with rules rebuilt from the other ${Math.max(0, c.deals.length - 1)}. Expect real results nearer this one.</p>${why ? `<p class="small muted">To decide on a rule: ${why.toLowerCase()}.</p>` : ''}</section>
<section class="card"><nav class="tabs" aria-label="Which rules">${SHOWS.map(([k, t, st]) => `<a href="/${esc(x.id)}/rules?show=${k}"${k === show ? ' aria-current="true"' : ''}>${t} (${of(st).length})</a>`).join('')}</nav>${mine.map(row).join('') || `<p class="muted">${show === 'waiting' ? 'Every rule has been decided.' : show === 'on' ? 'No rule is in use yet, so the agent will not act.' : 'You have not turned any rule off.'}</p>`}</section>
${questions.length ? `<section class="card"><h2>Where it wants to push back</h2><ol class="plain">${questions.map((q) => `<li>${esc(q)}</li>`).join('')}</ol><p class="muted small">These come from reading the interview against the deals. Nothing changes until you decide.</p></section>` : ''}`, `/rules?show=${show}`);
}

// ---- 3. Install status

const STAGE = { done: ['Done', 'good'], in_progress: ['In progress', 'warn'], not_started: ['Not started', ''] } as const;
export function installPage(x: Ctx, s: InstallStatus, evals: Parameters<typeof bar>[2]): string {
  const { kit } = x;
  const c = kit.customer();
  const criteria = loadCriteria(c.dir);
  const mode = kit.store.mode().mode;
  const misfires = loadFrozen(c, 'misfires').filter((m) => m.status === 'open');
  const golive = () => {
    if (!criteria) return '';
    const blocking = bar(kit, criteria, evals).filter((b) => b.state !== 'pass');
    const signature = signatureLine(c, criteria);
    const why = mode === 'sample' ? 'Shadow comes first' : mode === 'approval' ? 'Go-live is already recorded' : !signature.ok ? signature.detail.replace(/\.$/, '') : blocking.length ? `Still open: ${blocking.map((b) => b.plain.toLowerCase()).join('; ')}` : x.acting ? '' : NAME_FIRST;
    return `<div class="card" style="background:var(--bg-subtle)"><h3>Go-live</h3><p><strong>Back to shadow if:</strong> ${esc(criteria.rollback_trigger)}. ${esc(criteria.owner)} owns this.</p>
<div class="line">${post(x, 'go-live', {}, `<button class="primary"${off(why)}>Record go-live${x.acting ? ` as ${esc(x.acting)}` : ''}</button>`)}<span class="small wrap">${why ? `${esc(why)}.` : 'Everything agreed is met.'}</span></div>
${mode === 'shadow' && x.acting ? `<details><summary>Record a no-go</summary>${post(x, 'no-go', {}, '<label>What has to change first?<input name="why" required minlength="5" maxlength="300"></label><div><button class="danger">Record no-go</button></div>', ' class="form" style="margin-top:var(--space-3)"')}</details>` : ''}</div>`;
  };
  const stage = (g: Stage) => { const [text, tone] = STAGE[g.state]; return `<section class="card" aria-labelledby="s${g.n}"><div class="line"><h2 id="s${g.n}">${g.n}. ${esc(g.name)}</h2>${statusLabel(text, tone)}</div>${checksBox(g.checks)}${g.n === 3 ? golive() : ''}${g.n === 4 && misfires.length ? `<div class="block"><h3>Open misfires</h3><ul class="plain">${misfires.map((m) => `<li>${esc(m.what)} <span class="muted small">(${esc(m.id)}, reported by ${esc(m.by)} on ${esc(m.on)})</span> ${link(x, `run/${m.run}`, 'See the run')}</li>`).join('')}</ul></div>` : ''}</section>`; };
  const [, command, rest = ''] = /^(gtm .+?)(\. Still open: .*)?$/.exec(s.next) ?? [];
  const next = command ? `<code>${esc(command)}</code>${esc(rest)}` : esc(s.next);
  return frame(x, 'install', 'Install status', `<section class="card"><h1>${s.stages.filter((g) => g.state === 'done').length} of 6 stages done</h1><p><strong>Next:</strong> ${next}</p><div class="line">${post(x, 'recheck', { to: 'install' }, '<button>Check again</button>')}<a href="/${esc(x.id)}/checklist">Print the checklist</a></div></section>${s.stages.map(stage).join('')}`);
}

export function checklistPage(x: Ctx, s: InstallStatus): string {
  const criteria = loadCriteria(x.kit.customer().dir);
  const box = (state: string) => state === 'pass' ? '&#9745;' : '&#9744;';
  const line = '<span aria-hidden="true">____________________</span>';
  return frame(x, 'install', 'Install checklist', `<section class="card"><h1>Install checklist: ${esc(s.customer)}</h1><p>${s.stages.filter((g) => g.state === 'done').length} of 6 stages done on ${esc(x.kit.now().toISOString().slice(0, 10))}. <span class="noprint muted">Print this page from your browser.</span></p>
${s.stages.map((g) => `<div class="block"><h2>${g.n}. ${esc(g.name)}</h2>${g.checks.filter((k) => k.state !== 'not_needed').map((k) => `<p>${box(k.state)} ${esc(k.plain)}</p>`).join('')}<p class="small">Gate ${g.n} checked by ${line} on ${line}</p></div>`).join('')}
<div class="block"><h2>Sign-off</h2><p>Rules version ${esc(x.kit.customer().rulesHash.slice(0, 12))}. Back to shadow if: ${esc(criteria?.rollback_trigger ?? 'not agreed yet')}.</p><p>Name ${line} Role ${line} Date ${line}</p></div></section>`);
}

// ---- 5. Run story

export function runPage(x: Ctx, runId: string, technical: boolean): string {
  const { kit } = x;
  const c = kit.customer();
  const run = kit.store.run(runId)!;
  const secret = stillSecret(kit, runId);
  const name = kit.store.latestDraft(runId)?.payload.company.name ?? signalOf(kit, run).domain;
  const people = new Set(c.config.approvers.map((a) => a.name));
  const WHO: Record<string, string> = { signal_received: 'Buying signal', looked_up: 'CRM', gap_filled: 'Company data', gap_not_filled: 'Company data', disagreement: 'Company data', written: 'CRM', write_problem: 'CRM', resolved: 'CRM', scored: 'Your rules', play_chosen: 'Your rules', note_ignored: 'Safety check', skipped: 'Your rules', blocked: 'Safety check', decision_refused: 'Safety check' };
  const rows = story(kit, runId).map((e) => ({ time: localTime(kit, e.at), full: e.at, who: people.has(String(e.data['by'])) ? String(e.data['by']) : WHO[e.type] ?? 'The agent', text: String(e.data['text']) }));
  const mark = loadFrozen(c, 'misfires').find((m) => m.run === runId);
  const pick = (name_: string, label: string, list: Record<string, string>) => `<label>${label}<select name="${name_}" required><option value="">Choose one</option>${Object.entries(list).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>`;
  const report = mark ? `<section class="card"><h2>Reported as a misfire</h2><p>${esc(mark.what)} ${statusLabel(mark.status === 'open' ? 'Open' : 'Closed', mark.status === 'open' ? 'bad' : 'good')}</p></section>`
    : secret ? '' : `<details class="card"><summary>Report a misfire</summary>${post(x, 'misfire', { run: runId }, `<label>What went wrong?<textarea name="what" rows="2" required minlength="10" maxlength="300"></textarea></label><div class="pair">${pick('cause', 'What caused it?', CAUSES)}${pick('belongs', 'Where does the fix belong?', BELONGS)}</div><div class="line"><button class="danger"${off(x.acting ? '' : NAME_FIRST)}>Report it</button>${x.acting ? '' : `<span class="small muted">${NAME_FIRST}.</span>`}</div><p class="small muted">This saves what the agent saw as a test. It stays open until that test passes.</p>`, ' class="form" style="margin-top:var(--space-3)"')}</details>`;
  return frame(x, 'run', `What happened with ${name}`, `<section class="card"><div class="line"><h1 style="flex:1">What happened with ${esc(name)}?</h1>${statusLabel(OUTCOME[run.status], run.status === 'done' ? 'good' : ['blocked', 'failed', 'write_failed', 'write_unknown'].includes(run.status) ? 'bad' : '')}</div>${timeline(rows)}
<p class="small">${technical ? `<a href="/${esc(x.id)}/run/${esc(runId)}">Hide the technical view</a>` : `<a href="/${esc(x.id)}/run/${esc(runId)}?view=technical">Technical view</a>`}</p>${technical ? secret ? '<p class="muted">The technical view opens once this draft has been graded.</p>' : `<pre>${esc(explainTechnical(kit, runId))}</pre>` : ''}</section>${report}`, `/run/${runId}`);
}

// ---- 6. Connections

const STATE = { ready: ['Working', 'good'], broken: ['Broken', 'bad'], off: ['Not set up', ''] } as const;
export function connectionsPage(x: Ctx, list: Connection[], at: Date): string {
  return frame(x, 'connections', 'Connections', `<section class="card"><h1>${list.some((k) => k.state === 'broken') ? 'Something needs fixing' : 'Every connection that is set up answers'}</h1><p class="muted">"Verified live" means it was proven on a real test account, on that date. "Stand-in only" means it has been tested against a copy, not the real service.</p><div class="line">${post(x, 'recheck', { to: 'connections' }, '<button>Check again</button>')}<span class="small muted">Last checked ${esc(localTime(x.kit, at.toISOString()))}</span></div></section>
${list.map((k) => `<section class="card"><div class="line"><h2>${esc(k.name)}</h2>${statusLabel(STATE[k.state][0], STATE[k.state][1])}${statusLabel(cap(k.label), k.label.startsWith('verified') ? 'good' : 'warn')}</div><p>${esc(k.use)}.</p><p class="wrap muted">${esc(k.detail)}${/[.!?]$/.test(k.detail) ? '' : '.'}</p>${k.fix.length ? `<p class="wrap"><strong>${k.state === 'broken' ? 'Fix' : 'To set it up'}:</strong> ${esc(k.fix.join('. '))}.</p>` : ''}${k.credits ? `<p>${k.credits.used} of ${k.credits.cap} credits used today.</p>` : ''}</section>`).join('')}`);
}

// ---- 7. Health

export function healthPage(x: Ctx): string {
  const { kit } = x;
  const i = insights(kit);
  const paused = kit.store.paused();
  const why = x.acting ? '' : NAME_FIRST;
  const hours = (h: number | null) => h === null ? 'Not yet' : h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${Math.round(h)} h`;
  return frame(x, 'health', 'Health', `<section class="card"><h1>${i.decisions === 0 ? 'No decisions yet' : `${i.decisions - i.byFounder} of ${i.decisions} decisions were made by someone other than the founder`}</h1>${i.rushed ? banner(`<p>${esc(i.rushed)}</p>`, 'warn') : ''}${i.suggestions.map((s) => `<p>${esc(s)}</p>`).join('')}
${i.decisions ? `<div class="scroll" tabindex="0" role="region" aria-label="By play"><table><thead><tr><th scope="col">Play</th><th scope="col">Approved unchanged</th><th scope="col">Approved after an edit</th><th scope="col">Rejected</th><th scope="col">Usual wait</th></tr></thead><tbody>${i.plays.map((p) => { const rejected = p.rejected.reduce((n, r) => n + r.count, 0); return `<tr><td>${esc(p.play)}</td><td>${p.unchanged} of ${p.decided}</td><td>${p.edited}</td><td>${rejected}${rejected ? ` (${esc(p.rejected.map((r) => `${r.reason.toLowerCase()}: ${r.count}`).join(', '))})` : ''}</td><td>${hours(p.medianHours)}</td></tr>`; }).join('')}</tbody></table></div><p class="small muted">After two to three weeks of drafts approved unchanged, a play may need a lighter review. That is your decision, and it goes in the charter.</p>` : '<p class="muted">Approve or reject a few drafts, and this page shows which plays work and who is deciding.</p>'}</section>
${i.questions.length ? `<section class="card"><h2>Worth finding out</h2><ul class="plain">${i.questions.map((q) => `<li>"${esc(q.ask)}" Is this true of ${esc(q.accounts.join(', '))}?</li>`).join('')}</ul></section>` : ''}
<section class="card"><h2>${paused ? 'Resume the agent' : 'Stop the agent'}</h2><p>${paused ? `Paused by ${esc(paused.by)}: ${esc(paused.reason)}.` : 'This stops new drafts and every approval, at once. Any approver can do it.'}</p>${post(x, paused ? 'resume' : 'pause', {}, `<label>Reason<input name="reason" required maxlength="200"${off(why)}></label><div class="line"><button class="${paused ? 'primary' : 'danger'}"${off(why)}>${paused ? 'Resume' : 'Pause everything'}</button>${why ? `<span class="small muted">${why}.</span>` : ''}</div>`, ' class="form"')}</section>
${kit.store.mode().mode === 'approval' ? `<section class="card"><h2>Go back to shadow</h2><p>Drafts keep coming, but nothing can be approved. Approvals not used yet are cancelled.</p>${post(x, 'rollback', {}, `<label>What happened?<input name="why" required minlength="5" maxlength="300"${off(why)}></label><div class="line"><button class="danger"${off(why)}>Go back to shadow</button>${why ? `<span class="small muted">${why}.</span>` : ''}</div>`, ' class="form"')}</section>` : ''}`);
}
