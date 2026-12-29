// What every part of the workflow is handed: the rules, the history, the CRM, the writer and the clock.
import { join } from 'node:path';
import { connectCrm } from '../crm/index.ts';
import type { Crm } from '../crm/types.ts';
import { templateWriter, type Writer } from '../drafting/draft.ts';
import type { Stop } from '../fit/policy.ts';
import { loadCustomer, type Customer } from '../fit/rules.ts';
import { connectSources } from '../news/sources/index.ts';
import type { Sources } from '../news/sources/types.ts';
import { Store } from './store.ts';

export type Kit = {
  /** Read again from disk each time, so a rules change takes effect at once. */
  customer: () => Customer;
  store: Store;
  crm: Crm;
  writer: Writer;
  now: () => Date;
  /** Other places to look. None of them can write. */
  sources?: Sources;
};

export type Outcome = { ok: true; runId: string } | ({ ok: false; runId: string | null } & Stop);

export type Decision = { ok: true; detail: string; records: string[] } | { ok: false; code: string; detail: string };

export const no = (code: string, detail: string): Decision => ({ ok: false, code, detail });

export function openKit(root: string, id: string, writer: Writer = templateWriter): Kit {
  const customer = loadCustomer(root, id);
  const kit: Kit = { customer: () => loadCustomer(root, id), store: new Store(join(customer.dir, '.state', 'kit.db')), crm: connectCrm(customer), writer, now: () => new Date() };
  kit.sources = connectSources(customer, kit.store, () => kit.now());
  return kit;
}
