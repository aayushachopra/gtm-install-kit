import { describe, expect, it } from 'vitest';
import { consistency, modelReport } from '../../src/quality/evals.ts';
import { heldOut, heldOutText } from '../../src/setup/patterns.ts';
import type { Deal } from '../../src/fit/rules.ts';

const deal = (id: string, outcome: Deal['outcome'], facts: Deal['facts']): Deal => ({ id, company: id, outcome, reason: '', facts });
const rule = { status: 'confirmed' as const, sources: [], plain: 'x' };
describe('scoring a deal the rules have not seen', () => {
  it('does not let a deal vouch for itself', () => {
    // "blue" is seen in one win only. Without that win nothing supports the rule, so the win is no longer kept.
    const deals = [deal('w1', 'won', { color: 'blue' }), deal('w2', 'won', { color: 'red' }), deal('l1', 'lost', { color: 'red' })];
    const customer = { deals, work_at: 50, disqualifiers: [], criteria: [{ ...rule, id: 'blue', weight: 20, when: { field: 'color', op: 'is' as const, value: 'blue' } }] };
    expect(heldOut(customer)).toMatchObject({ winsKept: 0, wins: 2, lossesAvoided: 1, losses: 1 });
  });
  it('drops a rule about walking away only when another deal was won with it', () => {
    const deals = [deal('w1', 'won', { size: 5, hosted: true }), deal('w2', 'won', { size: 5, hosted: false }), deal('w3', 'won', { size: 5, hosted: false }), deal('l1', 'lost', { size: 1, hosted: true })];
    const customer = { deals, work_at: 50, criteria: [{ ...rule, id: 'size', weight: 20, when: { field: 'size', op: 'at_least' as const, value: 3 } }], disqualifiers: [{ ...rule, id: 'hosted', when: { field: 'hosted', op: 'is' as const, value: true } }] };
    // w1 is scored without itself, so nothing contradicts the rule and it is walked away from.
    expect(heldOut(customer).misses.map((m) => m.deal.id)).toContain('w1');
  });
  it('says what the difference means', () => {
    const b = (winsKept: number) => ({ winsKept, wins: 10, lossesAvoided: 4, losses: 5, misses: [] });
    expect(heldOutText(b(9), b(8))).toMatch(/1 more deal wrong/); expect(heldOutText(b(9), b(9))).toMatch(/do as well/);
  });
});
it('a case that fails once is not counted as passing every run', () => {
  const results = [{ name: 'a', runs: 5, passed: 5, notes: [] }, { name: 'b', runs: 5, passed: 4, notes: ['said | too much'] }];
  expect(consistency(results)).toEqual({ passed: 9, runs: 10, always: 1, cases: 2, k: 5 });
  expect(modelReport('X', 'm', '2026-12-27', results)).toMatch(/every one of 5 runs:\*\* 1 of 2/);
});
