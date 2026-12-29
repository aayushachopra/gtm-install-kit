// The approval page, and the address that receives signals. Local only.
// It holds no decisions of its own: the buttons call the same functions as the terminal. The pages are in ui/screens.ts.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { resolve as resolvePath } from 'node:path';
import { decideRule } from '../setup/compile.ts';
import { everyConnection, type Connection } from '../setup/connections.ts';
import { approve, edit, reject } from '../workflow/approval.ts';
import { resolve } from '../workflow/execute.ts';
import type { Decision, Kit } from '../workflow/kit.ts';
import { setPaused } from '../workflow/pause.ts';
import { pending } from '../workflow/queue.ts';
import { redraft, runSignal } from '../workflow/run.ts';
import { goLive, noGo, rollback } from '../setup/golive.ts';
import { reportMisfire } from '../quality/misfire.ts';
import { backtest } from '../setup/patterns.ts';
import { approverNamed, approversListed } from '../fit/policy.ts';
import { parseSignal, RulesError } from '../fit/rules.ts';
import { gather, status, type Evidence } from '../setup/status.ts';
import { grade } from '../setup/shadow.ts';
import { newId } from '../workflow/store.ts';
import { cap, esc } from './ui/components.ts';
import { checklistPage, connectionsPage, decidedPage, healthPage, icpRules, installPage, kept, leftPage, queue, queuePage, rulesPage, runPage, type Ctx, type Message } from './ui/screens.ts';

const LIMIT = 20_000;

export const localHost = (request: IncomingMessage) => /^(127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? '');
export const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

/** The only script on any page moves the keyboard focus. The nonce lets that one run and nothing else. */
const withScript = (nonce: string) => ({ 'content-security-policy': `${PAGE_HEADERS['content-security-policy']}; script-src 'nonce-${nonce}'` });
const COOKIE = 'gtm_acting';
/** Who this browser says is using it. A convenience, not a sign-in: every button is still checked against the approvers. */
function actingAs(request: IncomingMessage, approvers: { name: string }[]): string {
  const raw = (request.headers.cookie ?? '').split(/; */).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
  let name = '';
  try { name = decodeURIComponent(raw); } catch { /* a damaged cookie means nobody is chosen */ }
  return approvers.some((a) => a.name === name) ? name : '';
}

export async function read(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) { size += (chunk as Buffer).length; if (size > LIMIT) return null; chunks.push(chunk as Buffer); }
  return Buffer.concat(chunks).toString('utf8');
}

/** Signals must be signed over "timestamp.body" and be under five minutes old. */
export function validSignature(secret: string, timestamp: string, body: string, signature: string, now: number): boolean {
  if (!/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex'));
  const got = Buffer.from(signature.replace(/^sha256=/, ''));
  return want.length === got.length && timingSafeEqual(want, got);
}

export function webServer(names: () => string[], open: (id: string) => Kit): Server {
  const token = randomBytes(24).toString('hex');
  const kits = new Map<string, Kit>();
  // Running every test and asking every connection takes a moment, so the answer is kept until the rules change or someone checks again.
  const checked = new Map<string, { evidence: Evidence; connections: Connection[]; at: Date }>();
  const look = async (id: string, kit: Kit) => {
    const old = checked.get(id);
    if (old?.evidence.rulesHash === kit.customer().rulesHash) return old;
    const fresh = { evidence: await gather(kit), connections: await everyConnection(kit.customer(), kit.crm, kit.sources), at: kit.now() };
    checked.set(id, fresh);
    return fresh;
  };
  return createServer(async (request, response) => {
    const send = (code: number, body: string, headers: Record<string, string> = {}) => void response.writeHead(code, { ...PAGE_HEADERS, ...headers }).end(body);
    const json = (code: number, value: unknown) => send(code, JSON.stringify(value), { 'content-type': 'application/json' });
    try {
      // Checking the host name stops another website from reaching this page through your browser.
      if (!localHost(request)) return send(403, 'Not allowed');
      const url = new URL(request.url ?? '/', 'http://localhost');
      const [, id = '', action = '', arg = ''] = url.pathname.split('/');
      const list = names();
      if (!id && list[0]) return send(302, '', { location: `/${list[0]}` });
      if (!list.includes(id)) return send(404, 'No such customer');
      const kit = kits.get(id) ?? kits.set(id, open(id)).get(id)!;
      const root = resolvePath(kit.customer().dir, '..', '..');
      const nonce = randomBytes(16).toString('base64');
      const page = (code: number, draw: (x: Ctx) => string, acting: string, message?: Message) => send(code, draw({ names: list, id, kit, token, acting, nonce, ...(message ? { message } : {}) }), withScript(nonce));
      const query = (name: string) => url.searchParams.get(name) ?? '';
      const approvers = kit.customer().config.approvers;

      if (request.method === 'GET') {
        const me = actingAs(request, approvers);
        if (!action) return page(200, (x) => queuePage(x, '', ''), me);
        if (action === 'draft') return queue(kit, me).some((i) => i.run.id === arg) ? page(200, (x) => queuePage(x, arg, query('do')), me) : send(303, '', { location: kit.store.run(arg) ? `/${id}/run/${arg}` : `/${id}` });
        if (action === 'run' && kit.store.run(arg)) return page(200, (x) => runPage(x, arg, query('view') === 'technical'), me);
        if (action === 'left') return page(200, leftPage, me);
        if (action === 'decided') return page(200, decidedPage, me);
        if (action === 'rules') return page(200, (x) => rulesPage(x, query('show')), me);
        if (action === 'health') return page(200, healthPage, me);
        if (action === 'install' || action === 'checklist' || action === 'connections') {
          const seen = await look(id, kit);
          return page(200, (x) => action === 'connections' ? connectionsPage(x, seen.connections, seen.at) : action === 'install' ? installPage(x, status(kit, seen.evidence, root), seen.evidence.evals) : checklistPage(x, status(kit, seen.evidence, root)), me);
        }
        return send(404, 'Not found');
      }
      if (request.method !== 'POST') return send(405, 'Not allowed');
      const body = await read(request);
      if (body === null) return send(413, 'Too large');

      if (action === 'signals') {
        const secret = process.env['GTM_WEBHOOK_SECRET'];
        if (!secret) return json(503, { error: 'GTM_WEBHOOK_SECRET is not set' });
        if (!validSignature(secret, String(request.headers['x-gtm-timestamp'] ?? ''), body, String(request.headers['x-gtm-signature'] ?? ''), Date.now())) return json(401, { error: 'the signature is wrong or too old' });
        let value: unknown;
        try { value = JSON.parse(body); } catch { return json(400, { error: 'the body is not JSON' }); }
        const r = await runSignal(kit, parseSignal(value));
        return json(200, r.ok ? { result: 'waiting for a person', run: r.runId } : { result: r.result, code: r.code, detail: r.detail });
      }

      const form = new URLSearchParams(body);
      const f = (name: string) => form.get(name) ?? '';
      if (f('token') !== token) return send(403, 'This page is out of date. Go back and reload it.');
      // The name as it is listed, when what was typed differs only by a space at the end or a curly apostrophe.
      const by = approverNamed(kit.customer(), f('by')) ?? f('by');
      const known = approvers.some((a) => a.name === by);
      const run = f('run');
      // Checked here for the few actions the engine does not check itself. The rest check it again.
      const me = known ? by : '';
      const said = (d: Decision): Message => ({ ok: d.ok, text: d.ok ? d.detail : `Not done. ${cap(d.detail)}.` });
      const stranger = () => page(409, (x) => queuePage(x, run, ''), me, { ok: false, text: `Not done. ${by || 'Nobody'} is not an approver. ${approversListed(kit.customer())}.` });

      if (action === 'acting') {
        if (!known) return stranger();
        // Only a path inside this customer's own pages is followed.
        const back = /^(\/[\w-]+)*(\?[\w=-]+)?$/.test(f('back')) ? f('back') : '';
        return send(303, '', { location: `/${id}${back}`, 'set-cookie': `${COOKIE}=${encodeURIComponent(by)}; Path=/${id}; HttpOnly; SameSite=Strict` });
      }
      if (action === 'recheck') { checked.delete(id); return send(303, '', { location: `/${id}/${f('to') === 'connections' ? 'connections' : 'install'}` }); }
      if (['news', 'rule', 'misfire'].includes(action) && !known) return stranger();
      if (action === 'news') {
        const signal = parseSignal({ id: `page-${newId()}`, type: f('type'), domain: f('domain').trim(), detail: f('detail').trim(), source: `Told by ${by}`, seen_at: new Date().toISOString() });
        const r = await runSignal(kit, signal);
        return page(200, (x) => queuePage(x, r.ok ? r.runId : '', ''), me, { ok: r.ok, text: r.ok ? `It wrote a draft for ${signal.domain}. Read it, then decide.` : `It did not write anything. ${cap(r.detail)}.` });
      }
      if (action === 'rule') {
        const found = icpRules(kit.customer()).find((r) => r.rule.id === f('rule'));
        if (!found) return send(404, 'No such rule');
        const use = f('use') === 'yes';
        const waiting = pending(kit).filter((p) => p.run.status === 'waiting').map((p) => p.run);
        const plain = found.rule.plain.replace(/^Unspoken: /, '');
        decideRule(root, id, found.rule.id, use ? 'confirmed' : 'rejected', by, new Date(), use ? { plain } : {});
        kit.store.event('rule_decided', { text: `${by} ${use ? 'put a rule in use' : 'turned a rule off'}: ${plain}.`, by, rule: found.rule.id }, new Date());
        const { redone, dropped } = await redraft(kit, waiting);
        const old = waiting.length ? ` Drafts written under the old rules were thrown out. ${redone} redone.${dropped.length ? ` Not redone: ${dropped.join('; ')}.` : ''}` : '';
        return page(200, (x) => rulesPage(x, use ? 'on' : 'off'), me, { ok: true, text: `${use ? 'In use' : 'Turned off'}. The agent now ${kept(backtest(kit.customer()))}.${old}` });
      }
      if (action === 'misfire') {
        if (!kit.store.run(run)) return send(404, 'No such run');
        try {
          const m = await reportMisfire(kit, root, run, { by, what: f('what'), cause: f('cause'), belongs: f('belongs') });
          return page(200, (x) => runPage(x, run, false), me, { ok: true, text: `Saved as ${m.id}. It stays open until its test passes.` });
        } catch (error) {
          if (!(error instanceof RulesError)) throw error;
          return page(409, (x) => runPage(x, run, false), me, { ok: false, text: `Not saved. ${cap(error.message)}.` });
        }
      }
      if (action === 'go-live' || action === 'no-go') {
        // Go-live always checks everything again. An answer from earlier is not good enough.
        checked.delete(id);
        const seen = await look(id, kit);
        const d = action === 'go-live' ? goLive(kit, by, seen.evidence) : noGo(kit, by, f('why').slice(0, 300));
        return page(d.ok ? 200 : 409, (x) => installPage(x, status(kit, seen.evidence, root), seen.evidence.evals), me, said(d));
      }
      if (action === 'pause' || action === 'resume' || action === 'rollback') {
        const d = action === 'rollback' ? rollback(kit, by, f('why').slice(0, 300)) : setPaused(kit, action === 'pause', by, f('reason').slice(0, 200));
        return page(d.ok ? 200 : 409, healthPage, me, said(d));
      }
      let d: Decision;
      if (action === 'approve') d = await approve(kit, run, by, f('hash'));
      else if (action === 'reject') d = reject(kit, run, by, f('hash'), f('reason'), f('note'));
      else if (action === 'edit') d = edit(kit, run, by, f('hash'), f('subject'), form.getAll('say'));
      else if (action === 'resolve') d = await resolve(kit, run);
      else if (action === 'grade') d = kit.store.latestDraft(run)?.payload_hash === f('hash') ? grade(kit, run, by, f('as'), f('why'), f('critical')) : { ok: false, code: 'CONTENT_CHANGED', detail: 'the draft changed after you opened it. Read it again' };
      else return send(404, 'Not found');
      // After an edit or a refusal the same draft stays open. After a decision, the next one.
      const stay = (!d.ok || action === 'edit') && queue(kit, me).some((i) => i.run.id === run) ? run : '';
      // A refused approval can close the draft. Say so, and where it went, or it just vanishes from the list.
      const message = said(d);
      if (action === 'approve' && !d.ok && kit.store.run(run)?.status === 'blocked') message.text += ` ${d.code === 'ALREADY_DECIDED' ? '' : 'This draft is closed. '}It is listed under Left alone.`;
      return page(d.ok ? 200 : 409, (x) => queuePage(x, stay, ''), me, message);
    } catch (error) {
      if (error instanceof RulesError) return send(400, esc(error.message));
      console.error(error);
      return send(500, 'Something went wrong. The terminal has the details.');
    }
  });
}

export async function startWeb(names: () => string[], open: (id: string) => Kit, first = '', server = webServer(names, open)): Promise<Server> {
  const port = Number(process.env['PORT'] ?? 4791);
  await new Promise<void>((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done));
  console.log(`\nApproval page: http://localhost:${port}/${first}   (Ctrl+C to stop)`);
  return server;
}
