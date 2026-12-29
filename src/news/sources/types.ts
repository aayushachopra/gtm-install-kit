// Places the agent may look besides the CRM. Everything here reads. Nothing here can write or approve.
import type { Facts, Signal } from '../../fit/rules.ts';

export type Provenance = { from: 'crm' | 'marketing' | 'apollo' | 'person' | 'sample'; at: string; ref?: string };
export interface MarketingSource {
  readonly label: string; readonly live: boolean;
  /** true: opted out of all email. false: not opted out. null: cannot tell, which is never read as "fine". */
  optedOut(email: string): Promise<boolean | null>;
  diagnose(): Promise<string[]>;
}
export type Found = { facts: Facts; ref: string };
export interface DataProvider {
  readonly label: string; readonly live: boolean;
  enrich(domain: string): Promise<Found | null>;
  /** Job postings as buying signals. Empty means "none found", never "not hiring". */
  signals(domain: string, since: Date): Promise<Signal[]>;
  usage(): Promise<{ used: number; cap: number } | null>;
  diagnose(): Promise<string[]>;
}
export type Posting = { id: string; title: string; url: string | null; /** ISO, or null when the board gave no publish date */ postedAt: string | null; /** plain text, at most 20,000 characters */ text: string };
export interface JobBoards {
  readonly label: string; readonly live: boolean;
  /** null when no board is mapped for this domain. */
  postings(domain: string): Promise<Posting[] | null>;
  /** At most one signal per company. Empty means "none found", never "not hiring". */
  signals(domain: string, since: Date): Promise<Signal[]>;
  diagnose(): Promise<string[]>;
}
export type Sources = { marketing: MarketingSource | null; data: DataProvider | null; jobs?: JobBoards | null };
/** Counts credits where they can be seen, and refuses before the cap is passed. */
export type Budget = { cap: number; used(): number; spend(credits: number, what: string): void };

export class SourceError extends Error {
  /** true when the daily credit cap stopped the call before it was made. */
  readonly capped: boolean;
  constructor(message: string, capped = false) { super(message); this.capped = capped; }
}
