// Fills in what the CRM does not say, from facts a person accepted and then from the data provider.
import type { Company } from '../crm/types.ts';
import type { Customer, Scalar } from '../fit/rules.ts';
import { test } from '../fit/score.ts';
import { SourceError } from '../news/sources/types.ts';
import type { Kit } from './kit.ts';

/** Adds what the CRM does not say, and never replaces what it does. Where the two would lead to different answers, a person is asked. */
export async function fillGaps(kit: Kit, customer: Customer, company: Company, runId: string): Promise<void> {
  acceptedFacts(kit, customer, company);
  const data = kit.sources?.data;
  const fields = Object.keys(customer.config.sources.apollo?.fields ?? {});
  // Asked only when it could help, because each question can cost a credit.
  if (!data || !fields.some((f) => company.facts[f] === undefined)) return;
  try {
    const found = await data.enrich(company.domain);
    if (!found) return kit.store.event('gap_not_filled', { text: `${data.label} does not know ${company.name}.` }, kit.now(), runId);
    const added = fields.filter((f) => company.facts[f] === undefined && found.facts[f] !== undefined);
    for (const f of added) { company.facts[f] = found.facts[f]!; (company.provenance ??= {})[f] = { from: data.live ? 'apollo' : 'sample', at: kit.now().toISOString(), ref: found.ref }; }
    if (added.length) kit.store.event('gap_filled', { text: `${data.label} filled in ${added.map((f) => `${f.replace(/_/g, ' ')}: ${found.facts[f]}`).join(', ')}.` }, kit.now(), runId);
    for (const r of [...customer.criteria, ...customer.disqualifiers]) {
      const f = r.when.field;
      if (added.includes(f) || found.facts[f] === undefined || company.facts[f] === undefined || test(r.when, company.facts) === test(r.when, found.facts)) continue;
      kit.store.event('disagreement', { text: `The CRM says ${f.replace(/_/g, ' ')} is ${company.facts[f]} and ${data.label} says ${found.facts[f]}. The CRM was used. Worth asking.`, rule: r.plain, domain: company.domain }, kit.now(), runId);
    }
  } catch (error) {
    if (!(error instanceof SourceError)) throw error;
    // An unanswered question stays unknown. It is never read as a no.
    kit.store.event('gap_not_filled', { text: `Nothing was filled in, because ${error.message}.`, capped: error.capped }, kit.now(), runId);
  }
}

/** Facts a person accepted from research. The newest wins, an old one lapses, and a value in the CRM always comes first. */
function acceptedFacts(kit: Kit, customer: Customer, company: Company): void {
  const days = customer.config.sources.job_boards?.fact_days ?? 180;
  const fresh = kit.store.eventsOf('fact_accepted').filter((e) => e.data['domain'] === company.domain && kit.now().getTime() - new Date(e.at).getTime() <= days * 86_400_000);
  const newest = new Map(fresh.map((e) => [e.data['field'] as string, e]));
  for (const [field, e] of newest) {
    if (company.facts[field] !== undefined) continue;
    company.facts[field] = e.data['value'] as Scalar;
    (company.provenance ??= {})[field] = { from: 'person', at: e.at, ref: (e.data['ref'] as string | null | undefined) ?? 'accepted from a job posting' };
  }
}
