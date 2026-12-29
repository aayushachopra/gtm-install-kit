import { describe, expect, it } from 'vitest';
import { runEvals } from '../../src/quality/evals.ts';
import { doctor, sourceProblems } from '../../src/setup/handoff.ts';
import { connectCrm } from '../../src/crm/index.ts';
import { listCustomers, loadCustomer } from '../../src/fit/rules.ts';
import { REPO } from '../helpers.ts';

describe.each(listCustomers(REPO))('%s', (id) => {
  const customer = loadCustomer(REPO, id);
  it('passes every charter test', async () => {
    const { shared, own } = await runEvals(customer);
    expect([...shared, ...own].filter((r) => !r.pass)).toEqual([]);
    expect(shared.length + own.length).toBeGreaterThanOrEqual(20);
  });
  it('has a real source for every rule', () => expect(sourceProblems(customer)).toEqual([]));
  it('is healthy', async () => expect((await doctor(customer, connectCrm(customer))).filter((c) => !c.ok)).toEqual([]));
});
