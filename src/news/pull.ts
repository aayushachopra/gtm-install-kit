// Looks for news on watched accounts and hands each new signal to the engine.
// It exists because a HubSpot service key cannot receive webhooks: signals are pulled on a schedule, or pushed by another tool.
import type { Kit, Outcome } from '../workflow/kit.ts';
import { missedWhilePaused } from '../workflow/pause.ts';
import { runSignal } from '../workflow/run.ts';
import { RulesError, watchList, type Signal } from '../fit/rules.ts';
import { SourceError } from './sources/types.ts';

export type Pulled = { watched: number; quiet: string[]; seen: Signal[]; ran: { signal: Signal; outcome: Outcome }[]; problems: string[]; /** Why it ended early. */ ended: string | null };

export async function pull(kit: Kit): Promise<Pulled> {
  const c = kit.customer();
  const data = kit.sources?.data;
  const jobs = kit.sources?.jobs;
  const boards = jobs ? c.config.sources.job_boards : undefined;
  const hiring = data ? c.config.sources.apollo?.hiring : undefined;
  if (!boards && !hiring) throw new RulesError('nothing is connected that finds job postings. Add sources.job_boards to customer.yaml, or sources.apollo with hiring');
  const confirmed = (setting: string, type: string) => c.signalRules.find((s) => s.type === type) ?? (() => { throw new RulesError(`${setting} in customer.yaml must name a confirmed signal: ${c.signalRules.map((s) => s.type).join(', ') || 'none yet'}`); })();
  // Each source has its own signal rule, so each looks back as far as its own rule allows.
  const ago = (days: number) => new Date(kit.now().getTime() - days * 86_400_000);
  const sinceBoards = boards ? ago(confirmed('sources.job_boards.signal', boards.signal).freshness_days) : null;
  const sinceData = hiring ? ago(confirmed('sources.apollo.hiring', hiring.signal).freshness_days) : null;
  const watched = [...new Set(watchList(c).length ? watchList(c) : (kit.crm.list?.() ?? []).map((a) => a.domain))];
  if (!watched.length) throw new RulesError('watch.yaml is empty. List the domains to watch, one on each line');
  const out: Pulled = { watched: watched.length, quiet: [], seen: [], ran: [], problems: [], ended: null };
  for (const domain of watched) {
    const paused = kit.store.paused();
    if (paused) { out.ended = `paused by ${paused.by}`; break; }
    try {
      // A mapped job board is free, so it is asked first. The data provider is asked only about accounts with no board.
      const mapped = sinceBoards && boards!.boards[domain];
      if (!mapped && !sinceData) { out.problems.push(`${domain}: no job board is mapped for it, and no data provider is connected`); continue; }
      const signals = mapped ? await jobs!.signals(domain, sinceBoards) : await data!.signals(domain, sinceData!);
      if (!signals.length) out.quiet.push(domain);
      for (const signal of signals) {
        // News stored while the agent was paused was never worked, so it is run now and not counted as seen.
        if (kit.store.signal(signal.id) && !missedWhilePaused(kit).some((r) => r.signal_id === signal.id)) out.seen.push(signal);
        else out.ran.push({ signal, outcome: await runSignal(kit, signal) });
      }
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      if (error.capped) { out.ended = error.message; break; }
      out.problems.push(`${domain}: ${error.message}`);
    }
  }
  kit.store.event('pulled', { text: `Looked for news on ${watched.length} accounts. ${out.ran.length} new, ${out.seen.length} already seen, ${out.quiet.length} with nothing found.${out.ended ? ` Ended early: ${out.ended}.` : ''}` }, kit.now());
  return out;
}
