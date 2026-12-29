// Proves a connection on a real test account, once, on request. The only file that may say "verified live".
// This is the one write to a CRM outside the engine: a single task marked safe to delete. It runs in a test or sandbox account,
// or in the one ordinary account named by id in crm.verify_account.
import { setTimeout as sleep } from 'node:timers/promises';
import { readVerified, saveVerified } from './connections.ts';
import { HUBSPOT_VERSION } from '../crm/hubspot-api.ts';
import type { HubSpotCrm } from '../crm/hubspot.ts';
import { SALESFORCE_VERSION } from '../crm/salesforce-api.ts';
import type { SalesforceCrm } from '../crm/salesforce.ts';
import type { Company, Crm } from '../crm/types.ts';
import { RulesError, type Customer } from '../fit/rules.ts';
import { LiveJobBoards, PROVIDER_NAME, type Provider } from '../news/sources/jobboards.ts';
import { SourceError, type DataProvider, type MarketingSource } from '../news/sources/types.ts';
import { newId } from '../workflow/store.ts';

const TEST_ACCOUNTS = ['DEVELOPER_TEST', 'SANDBOX'];
/** Salesforce org types that hold no real customers. A sandbox of any type is allowed as well. */
const SF_TEST_TYPES = ['Developer Edition'];
const TITLE = 'gtm-install-kit verification, safe to delete';
const domainOf = (c: Customer) => c.config.crm.verify_domain ?? (() => { throw new RulesError('add crm.verify_domain to customer.yaml. It names one company in the test account'); })();

export async function verifyHubSpot(c: Customer, crm: HubSpotCrm, marketing: MarketingSource | null, o: { now: Date; createMarker?: boolean; say: (line: string) => void; waitMs?: number }): Promise<void> {
  const domain = domainOf(c);
  const account = await crm.account();
  const cleared = account.type === 'STANDARD' && c.config.crm.adapter === 'hubspot' && c.config.crm.verify_account === account.portal;
  if (!TEST_ACCOUNTS.includes(account.type) && !cleared) throw new RulesError(`this key belongs to a ${account.type} HubSpot account. Verification creates a task, so it only runs on a developer test account, a sandbox, or an ordinary account whose owner has put its id in crm.verify_account. Nothing was written`);
  o.say(cleared ? `Ordinary account ${account.portal}, cleared by its owner in customer.yaml` : `Test account ${account.portal} (${account.type})`);
  if (o.createMarker) { const made = await crm.createMarker(); o.say(made.length ? `Created these properties: ${made.join(', ')}` : 'The properties were already there'); }
  const problems = await crm.diagnose();
  if (problems.length) throw new RulesError(`the connection is not ready. Nothing was written.\n${problems.join('\n')}`);
  const company = await crm.findCompany(domain);
  if (!company) throw new RulesError(`HubSpot has no company with the domain ${domain}. Add one with a contact, then try again. Nothing was written`);
  o.say(`Read ${company.name}: ${Object.keys(company.facts).length} facts, ${company.contacts.length} contacts`);
  await proveWrite(crm, company, o);
  const on = o.now.toISOString().slice(0, 10);
  saveVerified(c, { hubspot: { on, account_type: account.type, portal_id: account.portal, api_version: HUBSPOT_VERSION } });
  o.say(`HubSpot CRM: verified live on ${on}`);
  if (!marketing?.live) return;
  const person = company.contacts[0];
  const answer = person ? await marketing.optedOut(person.email) : null;
  if (answer === null) return o.say(`Email preferences: not verified. ${person ? 'HubSpot could not answer for one contact' : 'The company has no contact with an email'}`);
  saveVerified(c, { marketing: { on, portal_id: account.portal, api_version: HUBSPOT_VERSION } });
  o.say(`Email preferences: verified live on ${on}`);
}

/** The same proof on Salesforce: one read and one task, only on a sandbox, a Developer Edition org, or the one org its owner cleared. */
export async function verifySalesforce(c: Customer, crm: SalesforceCrm, o: { now: Date; say: (line: string) => void; waitMs?: number }): Promise<void> {
  const domain = domainOf(c);
  const org = await crm.account();
  const cleared = c.config.crm.adapter === 'salesforce' && c.config.crm.verify_account !== undefined && c.config.crm.verify_account.slice(0, 15) === org.id.slice(0, 15);
  if (!org.sandbox && !SF_TEST_TYPES.includes(org.type) && !cleared) throw new RulesError(`this sign-in belongs to a ${org.type} Salesforce org that is not a sandbox. Verification creates a task, so it only runs on a sandbox, a Developer Edition org, or an ordinary org whose owner has put its id in crm.verify_account. Nothing was written`);
  o.say(org.sandbox ? `Sandbox org ${org.id} (${org.type})` : cleared && !SF_TEST_TYPES.includes(org.type) ? `Ordinary org ${org.id}, cleared by its owner in customer.yaml` : `Test org ${org.id} (${org.type})`);
  const problems = await crm.diagnose();
  if (problems.length) throw new RulesError(`the connection is not ready. Nothing was written.\n${problems.join('\n')}`);
  const company = await crm.findCompany(domain);
  if (!company) throw new RulesError(`Salesforce has no account whose website is ${domain}. Add one with a contact, then try again. Nothing was written`);
  o.say(`Read ${company.name}: ${Object.keys(company.facts).length} facts, ${company.contacts.length} contacts`);
  await proveWrite(crm, company, o);
  const on = o.now.toISOString().slice(0, 10);
  saveVerified(c, { salesforce: { on, org_type: org.type, org_id: org.id, api_version: SALESFORCE_VERSION } });
  o.say(`Salesforce: verified live on ${on}`);
}

/** One question to Apollo about the named company. It costs a credit and changes nothing. */
export async function verifyApollo(c: Customer, data: DataProvider | null, now: Date, say: (line: string) => void): Promise<void> {
  if (!data?.live) throw new RulesError('Apollo is not connected. Set sources.apollo.adapter to live in customer.yaml');
  const before = (await data.usage())!.used;
  const found = await data.enrich(domainOf(c));
  if (!found) throw new RulesError(`Apollo answered, but does not know ${domainOf(c)}. Choose a company it knows for crm.verify_domain`);
  const credits = (await data.usage())!.used - before;
  const on = now.toISOString().slice(0, 10);
  saveVerified(c, { apollo: { on, credits } });
  say(`Apollo: verified live on ${on}. It cost ${credits} ${credits === 1 ? 'credit' : 'credits'} and returned ${Object.keys(found.facts).length} mapped facts`);
}

/** One live read of each board named. It needs no key, changes nothing, and keeps no posting text. */
export async function verifyJobBoards(c: Customer, boards: { provider: Provider; token: string }[], now: Date, say: (line: string) => void, bases?: Partial<Record<Provider, string>>): Promise<void> {
  // Always the live reader, whatever the customer's own adapter is set to.
  const live = new LiveJobBoards({ signal: '', titles: [], boards: {} }, [], bases);
  const on = now.toISOString().slice(0, 10);
  for (const { provider, token } of boards) {
    const name = PROVIDER_NAME[provider];
    try {
      const postings = await live.board(provider, token);
      const dated = postings.filter((p) => p.postedAt).length;
      if (!dated) { say(`${name} job board: not verified. ${postings.length ? `It sent ${postings.length} postings and none had a publish date` : `The board "${token}" has no postings to read`}`); continue; }
      saveVerified(c, { jobs: { ...readVerified(c).jobs, [provider]: { on, postings: postings.length, dated } } });
      say(`${name} job board: verified live on ${on}. ${postings.length} postings read, ${dated} with a publish date`);
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      say(`${name} job board: not verified. ${error.message}`);
    }
  }
}

/** The one write outside the engine. Both CRM proofs reach it only after their own account check has passed. */
async function proveWrite(crm: Crm, company: Company, o: { now: Date; say: (line: string) => void; waitMs?: number }): Promise<void> {
  const marker = `[gtm-kit verify-${newId()}${newId()}]`;
  const id = await crm.write({ kind: 'create_task', companyId: company.id, title: TITLE, body: 'Written once to prove the connection. You can delete this task.', dueAt: o.now, marker });
  let found = await crm.findWrite(company.id, 'create_task', marker);
  for (let tries = 0; !found && tries < 4; tries++) { await sleep(o.waitMs ?? 1500); found = await crm.findWrite(company.id, 'create_task', marker); }
  if (found !== id) throw new RulesError(`task ${id} was created but could not be found again by its marker, so this is not verified. Look for "${TITLE}" on ${company.name}`);
  o.say(`Created one task (${id}) and found it again by its marker. You can delete it`);
}
