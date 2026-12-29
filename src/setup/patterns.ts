// What the closed deals say. Counting only, no model.
// Fifteen deals is a small sample, so every pattern is also compared with shuffled wins and losses.
import type { Condition, Customer, Deal, Scalar } from '../fit/rules.ts';
import { score, test } from '../fit/score.ts';

export type Support = { won: number; wonKnown: number; lost: number; lostKnown: number; breaks: string[]; alsoLost: string[]; verdict: 'strong' | 'some' | 'weak' | 'conflicts' | 'not in deals' };

export function support(when: Condition, deals: Deal[]): Support {
  const rows = deals.map((d) => ({ d, hit: test(when, d.facts) })).filter((r) => r.hit !== null);
  const won = rows.filter((r) => r.d.outcome === 'won');
  const lost = rows.filter((r) => r.d.outcome === 'lost');
  const [w, l] = [won.filter((r) => r.hit).length, lost.filter((r) => r.hit).length];
  const gap = (won.length ? w / won.length : 0) - (lost.length ? l / lost.length : 0);
  return {
    won: w, wonKnown: won.length, lost: l, lostKnown: lost.length,
    breaks: won.filter((r) => !r.hit).map((r) => r.d.id), alsoLost: lost.filter((r) => r.hit).map((r) => r.d.id),
    verdict: rows.length === 0 ? 'not in deals' : gap <= 0 ? 'conflicts' : gap >= 0.6 ? 'strong' : gap >= 0.3 ? 'some' : 'weak',
  };
}
export const supportText = (s: Support) => s.verdict === 'not in deals' ? 'not recorded in the deals'
  : `${s.won} of ${s.wonKnown} wins, ${s.lost} of ${s.lostKnown} losses`;

function candidates(deals: Deal[]): Condition[] {
  const fields = [...new Set(deals.flatMap((d) => Object.keys(d.facts)))];
  return fields.flatMap((field): Condition[] => {
    const values = [...new Set(deals.flatMap((d) => d.facts[field] === undefined ? [] : [d.facts[field]!]))];
    if (values.length < 2) return [];
    if (values.every((v): v is number => typeof v === 'number')) {
      return values.sort((a, b) => a - b).slice(1).flatMap((v, i): Condition[] => [{ field, op: 'at_least', value: v }, { field, op: 'at_most', value: values[i] as number }]);
    }
    return values.map((value: Scalar): Condition => ({ field, op: 'is', value }));
  });
}

/** Same numbers every run, so a report can be checked. */
function seeded(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export type Pattern = { when: Condition; support: Support; /** Percent of shuffles whose best pattern was at least this strong. */ luck: number };
const SHUFFLES = 2000;
/** Below this many deals no hidden pattern is reported. DECISIONS.md has the measurement behind the number. */
export const MIN_DEALS = 10;
/** Why nothing is reported, or null when there are enough deals to look. */
export const tooFewDeals = (deals: Deal[]): string | null => deals.length < MIN_DEALS ? `No hidden patterns are reported from ${deals.length} deals. Below ${MIN_DEALS}, even a pattern that fits every deal turns up by luck too often to tell apart from a real one.` : null;

/**
 * The strongest pattern in each field, with how often pure chance does as well.
 * Each pattern is compared with the best pattern found in each shuffle, so looking at many patterns at once does not make luck look like a finding.
 */
export function findPatterns(deals: Deal[]): Pattern[] {
  if (tooFewDeals(deals)) return [];
  const all = candidates(deals).map((when) => ({ when, hits: deals.map((d) => test(when, d.facts)) }));
  const strength = (hits: (boolean | null)[], won: boolean[]) => {
    let [w, wk, l, lk] = [0, 0, 0, 0];
    hits.forEach((h, i) => { if (h === null) return; if (won[i]) { wk++; if (h) w++; } else { lk++; if (h) l++; } });
    // A field recorded for only a few deals proves nothing, however neat it looks.
    return wk < 5 || lk < 3 ? 0 : w / wk - l / lk;
  };
  const won = deals.map((d) => d.outcome === 'won');
  const random = seeded(15);
  const best: number[] = [];
  for (let n = 0; n < SHUFFLES; n++) {
    const mixed = [...won];
    for (let i = mixed.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [mixed[i], mixed[j]] = [mixed[j]!, mixed[i]!]; }
    best.push(all.reduce((m, c) => Math.max(m, strength(c.hits, mixed)), 0));
  }
  const scored = all.map((c) => ({ when: c.when, s: strength(c.hits, won) })).filter((c) => c.s > 0).sort((a, b) => b.s - a.s);
  const seen = new Set<string>();
  return scored.filter((c) => !seen.has(c.when.field) && seen.add(c.when.field))
    .map((c) => ({ when: c.when, support: support(c.when, deals), luck: Math.round((best.filter((b) => b >= c.s - 1e-9).length * 1000) / SHUFFLES) / 10 }));
}

export function sayCondition(when: Condition): string {
  const words = when.field.replace(/_/g, ' ');
  const field = words[0]!.toUpperCase() + words.slice(1);
  switch (when.op) {
    case 'is': return typeof when.value === 'boolean' ? `${field}: ${when.value ? 'yes' : 'no'}` : `${field} is ${when.value}`;
    case 'in': return `${field} is one of ${when.value.join(', ')}`;
    case 'between': return `${field} from ${when.value[0]} to ${when.value[1]}`;
    case 'at_least': return `${field} ${when.value} or more`;
    case 'at_most': return `${field} ${when.value} or less`;
  }
}

/**
 * Scores each closed deal with rules rebuilt from the other deals only.
 * What the founder said stays as they said it. Which rules survive, and how much each counts, is worked out again without the deal being scored.
 */
export function heldOut(customer: Pick<Customer, 'criteria' | 'disqualifiers' | 'work_at' | 'deals'>): Backtest {
  const gap = (s: Support) => (s.wonKnown ? s.won / s.wonKnown : 0) - (s.lostKnown ? s.lost / s.lostKnown : 0);
  const rows = customer.deals.map((deal) => {
    const others = customer.deals.filter((d) => d !== deal);
    const found = customer.criteria.some((c) => c.id.startsWith('unspoken-')) ? findPatterns(others).filter((p) => p.luck <= 5) : [];
    const criteria = customer.criteria.flatMap((c) => {
      const when = c.id.startsWith('unspoken-') ? found.find((p) => p.when.field === c.when.field)?.when : c.when;
      const s = when && support(when, others);
      return !s || gap(s) <= 0 ? [] : [{ ...c, when, weight: Math.max(5, Math.min(40, Math.round(gap(s) * 40))) }];
    });
    // Something the founder walks away from is dropped only if the other deals include a win with it.
    const disqualifiers = customer.disqualifiers.filter((d) => support(d.when, others).won === 0);
    return { deal, s: score({ criteria, disqualifiers, work_at: customer.work_at }, deal.facts) };
  });
  return tally(rows);
}

export type Backtest = { winsKept: number; wins: number; lossesAvoided: number; losses: number; misses: { deal: Deal; percent: number; tier: string }[] };
export function backtest(rules: Pick<Customer, 'criteria' | 'disqualifiers' | 'work_at' | 'deals'>): Backtest {
  return tally(rules.deals.map((deal) => ({ deal, s: score(rules, deal.facts) })));
}
function tally(rows: { deal: Deal; s: ReturnType<typeof score> }[]): Backtest {
  const right = (r: (typeof rows)[number]) => (r.s.tier === 'work') === (r.deal.outcome === 'won');
  const of = (o: Deal['outcome']) => rows.filter((r) => r.deal.outcome === o);
  return {
    wins: of('won').length, winsKept: of('won').filter(right).length, losses: of('lost').length, lossesAvoided: of('lost').filter(right).length,
    misses: rows.filter((r) => !right(r)).map((r) => ({ deal: r.deal, percent: r.s.percent, tier: r.s.tier })),
  };
}

/** The two results side by side, and what the difference means, in one sentence. */
export function heldOutText(seen: Backtest, unseen: Backtest): string {
  const right = (b: Backtest) => b.winsKept + b.lossesAvoided;
  const lost = right(seen) - right(unseen);
  return `| Scored with | Wins kept | Losses avoided |
|---|---|---|
| All the deals, including the one being scored | ${seen.winsKept} of ${seen.wins} | ${seen.lossesAvoided} of ${seen.losses} |
| Only the other deals | ${unseen.winsKept} of ${unseen.wins} | ${unseen.lossesAvoided} of ${unseen.losses} |

${lost < 0 ? `Rebuilding got ${-lost} more right, because it also set the weights again from the deals. The weights in use may be worth another look.` : lost > 0 ? `The rules get ${lost} more ${lost === 1 ? 'deal' : 'deals'} wrong when they have not seen the deal, so expect real results nearer the second row.` : 'The rules do as well on deals they have not seen, so no single deal is holding them up.'} The founder knew every one of these deals when they gave the interview, so even the second row flatters the rules.`;
}
