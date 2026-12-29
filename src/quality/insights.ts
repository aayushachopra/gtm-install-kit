// What the record shows after the agent has been running: is the team using it, what does it get wrong,
// and how much still lands on the founder.
import { REJECT_REASONS, type RejectReason } from '../workflow/approval.ts';
import type { Kit } from '../workflow/kit.ts';
import { score } from '../fit/score.ts';

export type PlayRecord = { play: string; unchanged: number; edited: number; rejected: { reason: string; count: number }[]; decided: number; medianHours: number | null };
/** Approving faster than this, one after another, is not reading. */
const RUSHED_SECONDS = 5;
const RUSHED_AT_LEAST = 5;
export type Insights = {
  decisions: number; approved: number; rejected: number; byFounder: number; medianHours: number | null; edited: number;
  reasons: { reason: string; count: number }[]; stops: { code: string; count: number }[];
  questions: { ask: string; accounts: string[] }[]; suggestions: string[]; plays: PlayRecord[]; /** Set when approvals came too fast to have been read. */ rushed: string | null;
};

export function insights(kit: Kit): Insights {
  const customer = kit.customer();
  const events = kit.store.events();
  const founders = new Set(customer.config.approvers.filter((a) => a.founder).map((a) => a.name));
  // A yes is recorded before the write is allowed or refused, so it counts only when it led to a CRM entry: the last yes before
  // the run's first "written" entry, or the last yes of a run whose write was found in the CRM afterwards.
  const firstWrite = new Map<string | null, number>();
  for (const e of events) if (e.type === 'written' && !firstWrite.has(e.run_id)) firstWrite.set(e.run_id, e.seq);
  const found = new Set(kit.store.executions().filter((x) => x.status === 'done').map((x) => x.run_id));
  const counted = new Map<string | null, number>();
  for (const e of events) if (e.type === 'approved' && (firstWrite.has(e.run_id) ? e.seq < firstWrite.get(e.run_id)! : found.has(e.run_id ?? ''))) counted.set(e.run_id, e.seq);
  const made = events.filter((e) => e.type === 'rejected' || (e.type === 'approved' && counted.get(e.run_id) === e.seq));
  // One decision for each run.
  const decided = made.filter((e, i) => made.findIndex((x) => x.run_id === e.run_id) === i);
  const waits = decided.flatMap((e) => { const d = events.find((x) => x.run_id === e.run_id && x.type === 'drafted'); return d ? [(new Date(e.at).getTime() - new Date(d.at).getTime()) / 3_600_000] : []; }).sort((a, b) => a - b);
  const count = <K extends string>(keys: K[]) => [...new Set(keys)].map((key) => ({ key, n: keys.filter((k) => k === key).length })).sort((a, b) => b.n - a.n);
  const reasons = count(made.filter((e) => e.type === 'rejected').map((e) => e.data['reason'] as RejectReason));
  const runs = kit.store.runs();

  // The one missing fact that would settle each stuck account, grouped so one question can unblock several.
  const asks = new Map<string, Set<string>>();
  for (const run of runs.filter((r) => r.code === 'NEEDS_RESEARCH')) {
    const signal = kit.store.signal(run.signal_id)!;
    const missing = run.score!.reasons.filter((r) => r.result === 'unknown').sort((a, b) => b.weight - a.weight)[0];
    if (missing) asks.set(missing.plain, (asks.get(missing.plain) ?? new Set()).add(signal.domain));
  }
  for (const e of kit.store.eventsOf('disagreement')) { const ask = `${e.data['rule']}`; asks.set(ask, (asks.get(ask) ?? new Set()).add(`${e.data['domain']} (${String(e.data['text']).split('. ')[0]})`)); }
  const middle = (list: number[]) => list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]! : null;
  const ms = (at: string) => new Date(at).getTime();
  const draftedAt = (runId: string | null) => events.find((x) => x.run_id === runId && x.type === 'drafted')?.at;
  const plays = customer.plays.map((p): PlayRecord => {
    const mine = decided.filter((e) => kit.store.latestDraft(e.run_id!)?.payload.play.id === p.id);
    const yes = mine.filter((e) => e.type === 'approved');
    const changed = yes.filter((e) => events.some((x) => x.run_id === e.run_id && x.type === 'edited')).length;
    return {
      play: p.plain, unchanged: yes.length - changed, edited: changed, decided: mine.length,
      rejected: count(mine.filter((e) => e.type === 'rejected').map((e) => e.data['reason'] as RejectReason)).map(({ key, n }) => ({ reason: REJECT_REASONS[key], count: n })),
      medianHours: middle(mine.flatMap((e) => { const d = draftedAt(e.run_id); return d ? [(ms(e.at) - ms(d)) / 3_600_000] : []; })),
    };
  });
  // How long each yes took: since that person's last decision, or since the draft appeared if that is later.
  const yes = decided.filter((e) => e.type === 'approved').map((e) => {
    const before = decided.filter((x) => x.data['by'] === e.data['by'] && x.seq < e.seq).at(-1);
    return { key: `${e.data['by']} on ${e.at.slice(0, 10)}`, seconds: (ms(e.at) - Math.max(before ? ms(before.at) : 0, ms(draftedAt(e.run_id) ?? e.at))) / 1000 };
  });
  const fast = count(yes.map((y) => y.key)).filter(({ key, n }) => n >= RUSHED_AT_LEAST && middle(yes.filter((y) => y.key === key).map((y) => y.seconds))! < RUSHED_SECONDS).at(-1);
  const rushed = fast ? `${fast.key}: ${fast.n} approvals, most within ${RUSHED_SECONDS} seconds of the one before. That is too quick to have read them.` : null;
  const suggestions: string[] = [];
  for (const { key, n } of reasons) if (n >= 3) suggestions.push(`${n} drafts were rejected for "${REJECT_REASONS[key].toLowerCase()}". ${{ account: 'Look at the ICP weights and disqualifiers.', timing: 'Shorten freshness_days in signals.yaml.', person: 'Change the audience order in plays.yaml.', message: 'Rewrite the guidance and message in plays.yaml.' }[key]}`);
  const byFounder = decided.filter((e) => founders.has(e.data['by'] as string)).length;
  if (decided.length >= 5 && byFounder * 2 > decided.length) suggestions.push(`The founder made ${byFounder} of ${decided.length} decisions. Have another approver take the next week.`);
  return {
    decisions: decided.length, approved: decided.filter((e) => e.type === 'approved').length, rejected: decided.filter((e) => e.type === 'rejected').length, byFounder,
    medianHours: waits.length ? waits[Math.floor(waits.length / 2)]! : null, edited: new Set(events.filter((e) => e.type === 'edited').map((e) => e.run_id)).size,
    reasons: reasons.map(({ key, n }) => ({ reason: REJECT_REASONS[key], count: n })),
    stops: count(runs.filter((r) => r.code && r.code !== 'REJECTED' && r.code !== 'CLOSED_AFTER_SHADOW').map((r) => r.code!)).map(({ key, n }) => ({ code: key, count: n })),
    questions: [...asks].map(([ask, accounts]) => ({ ask, accounts: [...accounts] })), suggestions, plays, rushed,
  };
}

/** What would change if the bar moved. Uses closed deals only, so it says nothing about future ones. */
export function whatIf(kit: Kit): { bar: number; wins: number; losses: number }[] {
  const c = kit.customer();
  return [50, 60, 70, 75, 80, 90].map((bar) => {
    const worked = c.deals.filter((d) => score({ ...c, work_at: bar }, d.facts).tier === 'work');
    return { bar, wins: worked.filter((d) => d.outcome === 'won').length, losses: worked.filter((d) => d.outcome === 'lost').length };
  });
}
