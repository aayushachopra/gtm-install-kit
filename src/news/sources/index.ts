import type { Customer } from '../../fit/rules.ts';
import type { Store } from '../../workflow/store.ts';
import { Apollo, SampleApollo } from './apollo.ts';
import { LiveJobBoards, SampleJobBoards } from './jobboards.ts';
import { HubSpotMarketing, SampleMarketing } from './marketing.ts';
import type { Budget, Sources } from './types.ts';

/** Credits are counted in the history, by the customer's own calendar day. */
export function budgetFor(customer: Customer, store: Store, now: () => Date): Budget {
  const day = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: customer.config.timezone }).format(at);
  return {
    cap: customer.config.sources.apollo?.daily_credit_cap ?? 0,
    used: () => store.eventsOf('credit').filter((e) => day(new Date(e.at)) === day(now())).reduce((n, e) => n + Number(e.data['credits']), 0),
    spend: (credits, what) => store.event('credit', { text: `Spent ${credits} Apollo credit on ${what}.`, credits, what }, now()),
  };
}
export function connectSources(customer: Customer, store: Store, now: () => Date): Sources {
  const { marketing, apollo, job_boards: boards } = customer.config.sources;
  const confirmed = customer.signalRules.map((s) => s.type);
  const key = process.env['HUBSPOT_SERVICE_KEY'];
  return {
    marketing: marketing === 'none' ? null : marketing === 'sample' ? new SampleMarketing(customer.dir) : new HubSpotMarketing(key ? { key } : null),
    data: !apollo ? null : apollo.adapter === 'sample' ? new SampleApollo(customer.dir, apollo, now) : new Apollo(apollo, budgetFor(customer, store, now), process.env['APOLLO_API_KEY']),
    jobs: !boards ? null : boards.adapter === 'sample' ? new SampleJobBoards(customer.dir, boards, confirmed, now) : new LiveJobBoards(boards, confirmed),
  };
}
