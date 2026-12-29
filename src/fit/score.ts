// Scoring is plain arithmetic over the confirmed rules, so a sales leader can check it by hand.
// No model takes part in deciding who is a good account.
import type { Condition, Customer, Facts } from './rules.ts';

export type Tier = 'work' | 'research' | 'pass';
export type Reason = { id: string; plain: string; weight: number; result: 'met' | 'not met' | 'unknown' };
export type Score = {
  tier: Tier; percent: number; best: number; needed: number;
  met: number; total: number; reasons: Reason[]; disqualifiedBy: { id: string; plain: string } | null;
};
type Rules = Pick<Customer, 'criteria' | 'disqualifiers' | 'work_at'>;

/** Case-insensitive: "Paper" in the CRM matches "paper" in a rule. */
const sameAnswer = (one: unknown, other: unknown) => String(one).toLowerCase() === String(other).toLowerCase();

/** Evaluates one condition. null means the record does not say, which is not the same as "no". */
export function test(when: Condition, facts: Facts): boolean | null {
  const actual = (facts as Facts | undefined)?.[when.field] as unknown;

  // A hand-written sample file can hold a list or a map here. Neither is an answer.
  if (actual === undefined || actual === null || typeof actual === 'object') return null;

  if (when.op === 'is') return sameAnswer(actual, when.value);
  if (when.op === 'in') return when.value.some((allowed) => sameAnswer(actual, allowed));

  // The remaining operators are numeric.
  if (typeof actual !== 'number') return null;
  if (when.op === 'between') {
    const [lowest, highest] = when.value;
    return actual >= lowest && actual <= highest;
  }
  if (when.op === 'at_most') return actual <= when.value;
  return actual >= when.value;
}

/** Weighted score and tier. `research` means unknown facts could still lift the account over `work_at`. */
export function score(rules: Rules, facts: Facts): Score {
  const reasons = rules.criteria.map((criterion): Reason => {
    const answer = test(criterion.when, facts);
    let result: Reason['result'];
    if (answer === null) result = 'unknown';
    else if (answer) result = 'met';
    else result = 'not met';
    return { id: criterion.id, plain: criterion.plain, weight: criterion.weight, result };
  });

  const addUp = (some: Reason[]) => some.reduce((points, reason) => points + reason.weight, 0);
  const met = addUp(reasons.filter((reason) => reason.result === 'met'));
  const unknown = addUp(reasons.filter((reason) => reason.result === 'unknown'));
  const total = addUp(reasons);

  // Compared as whole numbers, so rounding for display can never change the answer.
  const isEnough = (points: number) => total > 0 && points * 100 >= rules.work_at * total;

  // Only a definite match disqualifies. An unknown never does.
  const dealBreaker = rules.disqualifiers.find((disqualifier) => test(disqualifier.when, facts) === true);

  let tier: Tier;
  if (dealBreaker) tier = 'pass';
  else if (isEnough(met)) tier = 'work';
  else if (isEnough(met + unknown)) tier = 'research';
  else tier = 'pass';

  // `best` is the score if every unknown resolved in our favor.
  const percent = (points: number) => total === 0 ? 0 : Math.floor((points * 100) / total);
  return {
    tier, percent: percent(met), best: percent(met + unknown), needed: rules.work_at, met, total, reasons,
    disqualifiedBy: dealBreaker ? { id: dealBreaker.id, plain: dealBreaker.plain } : null,
  };
}
