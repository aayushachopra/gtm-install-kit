// Reads a run back from the history, for a person or for an engineer. Changes nothing.
import type { Kit } from './kit.ts';
import type { Event } from './store.ts';

/** In shadow, a reviewer must not be able to look up whether a draft was planted. True until someone has graded it. */
export const stillSecret = (kit: Kit, runId: string) => kit.store.mode().mode === 'shadow' && !!kit.store.latestDraft(runId) && !kit.store.events(runId).some((e) => e.type === 'graded');

export function story(kit: Kit, runId: string): Event[] {
  const secret = stillSecret(kit, runId);
  return kit.store.events(runId).filter((e) => !(secret && e.type === 'planted'));
}

/** A time in the customer's own time zone. */
export const localTime = (kit: Kit, at: string) => new Intl.DateTimeFormat('en-US', { timeZone: kit.customer().config.timezone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(at));

export function explain(kit: Kit, runId: string): string {
  return kit.store.run(runId) ? story(kit, runId).map((e) => `${localTime(kit, e.at)}  ${e.data['text']}`).join('\n') : 'There is no such run.';
}

/** The same run for an engineer: order, codes, hashes and record ids. */
export function explainTechnical(kit: Kit, runId: string): string {
  const { store } = kit;
  const run = store.run(runId);
  if (!run) return 'There is no such run.';
  const short = (h: string) => h.slice(0, 12);
  return [
    `run ${run.id}  signal ${run.signal_id}  status ${run.status}${run.code ? `  code ${run.code}` : ''}  rules ${short(run.rules_hash)}${run.rules_hash === kit.customer().rulesHash ? '' : ' (not the current rules)'}`,
    ...store.drafts(runId).map((d) => `draft v${d.version}  ${short(d.payload_hash)}  by ${d.author}`),
    ...store.approvalsFor(runId).map((a) => `approval ${a.id}  draft ${short(a.payload_hash)}  rules ${short(a.rules_hash)}  by ${a.approver}  ${a.spent_at ? `used ${a.spent_at}` : `unused, expires ${a.expires_at}`}`),
    ...store.executions(runId).map((e) => `write ${e.kind}  ${e.status}  record ${e.record_id ?? 'none'}  marker ${e.marker}`),
    ...store.events(runId).map((e) => `#${e.seq}  ${e.at}  ${e.type}${e.data['code'] ? `  ${e.data['code']}` : ''}${e.data['rule'] ? `  rule ${e.data['rule']}` : ''}`),
  ].join('\n');
}
