// Small pieces that return HTML as text. Nothing here reads a file, opens a store or decides anything.
import type { StageCheck } from '../../setup/status.ts';
import type { Reason, Score } from '../../fit/score.ts';
import type { Payload } from '../../workflow/store.ts';
import { CSS } from './style.ts';
import { ICONS } from './tokens.ts';

export const esc = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export type Tone = 'good' | 'bad' | 'warn' | '';
export const icon = (name: keyof typeof ICONS) => `<svg class="i" viewBox="0 0 16 16" aria-hidden="true">${ICONS[name]}</svg>`;
const ICON_FOR = { good: 'check', bad: 'x', warn: 'clock', '': 'dot-fill' } as const;
export const kbd = (key: string) => `<kbd aria-hidden="true">${key}</kbd>`;

export const statusLabel = (text: string, tone: Tone = '') => `<span class="label ${tone}">${icon(ICON_FOR[tone])}${esc(text)}</span>`;
export type Mode = 'sample' | 'shadow' | 'approval';
const MODES = { sample: ['Sample data', '', 'dot-fill'], shadow: ['Shadow: nothing can be written', 'warn', 'shield'], approval: ['Live', 'good', 'check'] } as const;
export const modePill = (mode: Mode) => { const [text, tone, i] = MODES[mode]; return `<span class="label ${tone}">${icon(i)}${text}</span>`; };

/** `html` is trusted: callers escape what goes in it. */
export const banner = (html: string, tone: Tone = '') => `<div class="banner ${tone}" role="${tone === 'bad' ? 'alert' : 'status'}">${icon(tone === 'good' ? 'check' : tone === '' ? 'dot-fill' : 'alert')}<div>${html}</div></div>`;
export const emptyState = (what: string, next = '') => `<section class="card"><p><strong>${esc(what)}</strong></p>${next ? `<p class="muted">${next}</p>` : ''}</section>`;

export type Head = { names: string[]; id: string; name: string; sample: boolean; mode: Mode; paused: { by: string; reason: string } | null; acting: string; approvers: { name: string; role: string }[]; token: string; here: string; back: string };
export const TABS = [['', 'Drafts to decide'], ['left', 'Left alone'], ['decided', 'Decided'], ['rules', 'Your rules'], ['install', 'Install status'], ['connections', 'Connections'], ['health', 'Health']] as const;
export function pageHeader(h: Head): string {
  const others = h.names.length > 1 ? `<nav class="switch" aria-label="Customers">${h.names.map((n) => `<a href="/${esc(n)}"${n === h.id ? ' aria-current="true"' : ''}>${esc(n)}</a>`).join('')}</nav>` : '';
  return `<a class="skip" href="#main">Skip to the page</a><header class="top"><div class="in"><div class="row"><span class="name">${esc(h.name)}</span>${modePill(h.mode)}${h.sample ? '<span class="muted small">Every company and person here is made up</span>' : ''}${others}
<form method="post" action="/${esc(h.id)}/acting"><input type="hidden" name="token" value="${h.token}"><input type="hidden" name="back" value="${esc(h.back)}"><label class="line">Acting as<select name="by" style="width:auto">${h.acting ? '' : '<option value="">Choose your name</option>'}${h.approvers.map((a) => `<option value="${esc(a.name)}"${a.name === h.acting ? ' selected' : ''}>${esc(a.name)}, ${esc(a.role)}</option>`).join('')}</select></label><button>Set</button></form></div>
<nav class="tabs" aria-label="Pages">${TABS.map(([path, text]) => `<a href="/${esc(h.id)}${path ? `/${path}` : ''}"${h.here === path ? ' aria-current="page"' : ''}>${text}</a>`).join('')}</nav></div></header>
${h.paused || h.mode === 'shadow' ? `<div class="in" style="padding-top:var(--space-4)">${h.paused ? banner(`<p><strong>Paused by ${esc(h.paused.by)}:</strong> ${esc(h.paused.reason)}. Nothing can be approved until someone resumes it on the <a href="/${esc(h.id)}/health">Health</a> page.</p>`, 'bad') : banner('<p><strong>Shadow.</strong> The agent is reading live data and drafting. Nothing can be approved or written.</p>', 'warn')}</div>` : ''}`;
}

/** The keyboard helper. It moves focus and follows links. It never submits a form. */
export const KEYS = `document.addEventListener('keydown',function(e){if(e.ctrlKey||e.metaKey||e.altKey||/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))return;var k=e.key.toLowerCase(),t=document.querySelector('[data-key="'+(k==='?'?'help':/^[a-z]$/.test(k)?k:'none')+'"]');if(!t||!t.offsetParent)return;e.preventDefault();if(t.tagName==='A')location.href=t.href;else if(t.tagName==='SUMMARY'){t.parentNode.open=!t.parentNode.open;t.focus()}else t.focus()})`;
export const shell = (title: string, body: string, css = '', nonce = '') => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}${css}</style>${body}${nonce ? `<script nonce="${nonce}">${KEYS}</script>` : ''}</html>`;

export type Row = { href: string; company: string; play: string; score: string; age: string; when: string; state: string; tone: Tone; here: boolean };
export const queueList = (rows: Row[]) => `<ul class="queue">${rows.map((r) => `<li><a href="${esc(r.href)}"${r.here ? ' aria-current="true"' : ''}><span class="between"><strong class="wrap">${esc(r.company)}</strong><span class="muted small" title="${esc(r.when)}">${esc(r.age)}</span></span><span class="small">${esc(r.play)}</span><span class="between small"><span class="muted">${esc(r.score)}</span>${statusLabel(r.state, r.tone)}</span></a></li>`).join('')}</ul>`;

export const provenance = (source: string) => `<span class="muted small">(${esc(source)})</span>`;
export const scoreTable = (score: Score, from: (r: Reason) => string) => `<ul class="pts">${score.reasons.map((r) => `<li><span>${esc(r.plain)} ${r.result === 'unknown' ? '<span class="muted small">(nobody knows yet)</span>' : `${r.result === 'not met' ? '<span class="muted small">No.</span> ' : ''}${provenance(from(r))}`}</span><b>${r.result === 'met' ? `+${r.weight}` : '0'}</b></li>`).join('')}</ul>`;
export const evidenceLine = (say: string, e: { text: string; source: string }) => `<div class="src">${say.includes(e.text) ? `Source: ${esc(e.source)}` : `Backed by: ${esc(e.text)} (${esc(e.source)})`}</div>`;
export const mail = (x: Payload) => `<div class="mail"><div class="subj">${esc(x.subject)}</div>${x.lines.map((l) => `<div><p>${esc(l.say)}</p>${l.evidence.map((e) => evidenceLine(l.say, x.evidence[e]!)).join('')}</div>`).join('')}</div>`;
export const consequence = (writes: string, charter: string) => `<div class="block"><h3>If you approve</h3><p>The CRM gets ${esc(writes)}. No email is sent. You send it yourself.</p><p class="muted small">Charter: ${esc(charter)}</p></div>`;

const GROUPS = [['fail', 'To fix', 'bad'], ['waiting', 'Waiting', 'warn'], ['pass', 'Done', 'good'], ['not_needed', 'Not needed', '']] as const;
/** What is wrong comes first. Commands in a fix are for the installer, so they are set apart. */
export const checksBox = (checks: StageCheck[]) => GROUPS.map(([state, title, tone]) => {
  const mine = checks.filter((c) => c.state === state);
  return mine.length ? `<div class="block"><p class="group">${title}: ${mine.length}</p><ul class="checks">${mine.map((c) => `<li class="${tone}">${icon(ICON_FOR[tone])}<div><strong>${esc(c.plain)}</strong><p class="small muted wrap">${esc(c.detail)}</p>${c.fix ? `<p class="small">Fix: ${/^gtm /.test(c.fix) ? `<code>${esc(c.fix)}</code>` : esc(c.fix)}</p>` : ''}</div></li>`).join('')}</ul></div>` : '';
}).join('');

export const timeline = (rows: { time: string; full: string; who: string; text: string }[]) => `<ol class="time">${rows.map((r) => `<li><span class="muted small" title="${esc(r.full)}">${esc(r.time)}</span><strong class="small">${esc(r.who)}</strong><span class="wrap">${esc(r.text)}</span></li>`).join('')}</ol>`;
