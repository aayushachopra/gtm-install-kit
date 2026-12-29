// The pause switch, and the news that arrives while it is on.
import { approverNamed, approversListed, blocked, type Stop } from '../fit/policy.ts';
import type { Customer, Signal } from '../fit/rules.ts';
import { no, type Decision, type Kit } from './kit.ts';
import { duplicate } from './repeats.ts';
import { newId, type Run } from './store.ts';

export const pausedStop = (kit: Kit): Stop | null => { const p = kit.store.paused(); return p ? blocked('PAUSED', `${p.by} paused the agent: ${p.reason}`) : null; };

/** News that arrived during a pause and has not been worked since, as the stopped runs that hold it. */
export const missedWhilePaused = (kit: Kit): Run[] => kit.store.runs().filter((r, i, all) => r.status === 'blocked' && r.code === 'PAUSED' && !all.slice(i + 1).some((x) => x.signal_id === r.signal_id));

/**
 * News that arrives during a pause is not worked. It is kept once as a stopped run, so it is listed with everything else that was stopped
 * and can be brought in again under the same id. News the kit has already dealt with, or already holds from this pause, only leaves a line in the history.
 */
export function keptWhilePaused(kit: Kit, customer: Customer, signal: Signal, pause: Stop): string | null {
  const { store, now } = kit;
  return store.tx(() => {
    if (duplicate(kit, customer, signal) !== null || store.runsFor(signal.id).at(-1)?.code === pause.code) { store.event('signal_refused', { text: `Signal ${signal.id} arrived while the agent was paused. Nothing was done.`, code: pause.code }, now()); return null; }
    const runId = newId();
    store.addSignal(signal, now());
    store.addRun({ id: runId, signal_id: signal.id, status: 'started', rules_hash: customer.rulesHash, created_at: now().toISOString() });
    store.event('signal_received', { text: `Signal: ${signal.detail} (${signal.source}, seen ${signal.seen_at.slice(0, 10)}).` }, now(), runId);
    store.setRun(runId, { status: 'blocked', code: pause.code, detail: 'arrived while the agent was paused' });
    store.event('blocked', { text: `Blocked: arrived while the agent was paused (${pause.detail}). Nothing was looked up or written. Once the agent is running, bring this news in again under the same id.`, code: pause.code }, now(), runId);
    return runId;
  });
}

export function setPaused(kit: Kit, paused: boolean, by: string, reason: string): Decision {
  const customer = kit.customer();
  const listed = approverNamed(customer, by);
  if (!listed) return no('NOT_AN_APPROVER', `${by || 'nobody'} is not an approver. ${approversListed(customer)}`);
  by = listed;
  if (!!kit.store.paused() === paused) return no('NO_CHANGE', paused ? 'the agent is already paused' : 'the agent is not paused');
  kit.store.event(paused ? 'paused' : 'resumed', { text: `${by} ${paused ? 'paused' : 'resumed'} the agent. ${reason}`, by, reason }, kit.now());
  const missed = paused ? 0 : missedWhilePaused(kit).length;
  const one = missed === 1;
  const news = missed ? ` ${missed} ${one ? 'piece' : 'pieces'} of news arrived while the agent was paused and ${one ? 'was' : 'were'} not worked. ${one ? 'It is' : 'They are'} listed under Left alone. To bring ${one ? 'it' : 'them'} in, send ${one ? 'it' : 'each one'} again under the same id: gtm run ${customer.id} --signal FILE, or the tool that sent it.` : '';
  return { ok: true, detail: paused ? 'Paused. No new drafts, and waiting drafts cannot be approved.' : `Running again.${news}`, records: [] };
}
