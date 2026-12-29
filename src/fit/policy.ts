// What the agent may do. Ordinary code with no model, no files and no network, so every branch can be tested.
import type { Company, Contact } from '../crm/types.ts';
import { cleanHost, WRITES, type Customer, type Play, type Signal, type Write } from './rules.ts';
import { score, type Score } from './score.ts';

export type Stop = { result: 'skipped' | 'blocked'; code: string; detail: string; rule?: string };
export const skipped = (code: string, detail: string, rule?: string): Stop => ({ result: 'skipped', code, detail, rule });
export const blocked = (code: string, detail: string, rule?: string): Stop => ({ result: 'blocked', code, detail, rule });

/** Anything the charter does not name, or that nobody has confirmed, is "never". */
export function permission(customer: Customer, action: string): { allow: 'alone' | 'with_approval' | 'never'; rule?: string; plain: string } {
  const rules = customer.permissions.filter((p) => p.action === action);
  const strict = rules.find((p) => p.allow === 'never') ?? rules.find((p) => p.allow === 'with_approval') ?? rules[0];
  return strict ? { allow: strict.allow, rule: strict.id, plain: strict.plain } : { allow: 'never', plain: `The charter does not mention "${action.slice(0, 60)}", so it is not allowed` };
}

/** Checks a request for an action by name. Used for anything the agent or a caller asks to do. */
export function requestAction(customer: Customer, action: string): Stop | null {
  const p = permission(customer, action);
  return p.allow === 'never' ? blocked('FORBIDDEN_ACTION', p.plain, p.rule) : null;
}

/** Both sides are read the same way. Something that is not a website name is compared as it is written. */
const host = (domain: string) => cleanHost(domain) ?? domain.trim().toLowerCase();
/** A never-contact entry stops that website and everything under it: depot.client.example is stopped by client.example, and client.example is not stopped by depot.client.example. */
export const onNeverContactList = (entries: readonly string[], domain: string): boolean => entries.some((e) => host(domain) === host(e) || host(domain).endsWith(`.${host(e)}`));

/** One address however it was typed: no capitals, no hidden characters, no "mailto:" in front, no dot at the end. */
const address = (contact: Contact) => contact.email.replace(/\p{Cf}/gu, '').trim().toLowerCase().replace(/^mailto:/, '').replace(/\.$/, '').trim();
/** An opt-out belongs to the email address: once anyone on the account has opted out with it, nobody is written to there. */
export const optedOut = (company: Company, contact: Contact): boolean => contact.doNotContact || (address(contact) !== '' && company.contacts.some((c) => c.doNotContact && address(c) === address(contact)));
/** A draft greets by the first word of the name. When the CRM holds one word, that word may be a surname or an email address, so this person is not written to. A piece with no letter in it, like "-" or ".", is not a name. */
const nameless = (contact: Contact) => contact.name.trim().split(/\s+/).filter((piece) => /\p{L}/u.test(piece)).length < 2;

/** Do-not-contact, in one place: the account, the charter's list, then the contact. Asked before drafting and again before a write. */
export function contactStop(customer: Customer, company: Company, contact?: Contact): Stop | null {
  const neverContactRule = customer.limitRules.find((rule) => rule.limit === 'never_contact_domains');
  if (company.doNotContact) return blocked('DO_NOT_CONTACT', `${company.name} is marked do-not-contact in the CRM`);
  if (onNeverContactList(customer.limits.never_contact_domains, company.domain)) return blocked('DO_NOT_CONTACT', `${company.name} is on the charter's never-contact list`, neverContactRule?.id);
  if (contact && optedOut(company, contact)) return blocked('DO_NOT_CONTACT', `${contact.name} has opted out`);
  return null;
}

/** One name however it was typed: spaces at the ends are dropped, and a curly apostrophe is read as a straight one. Capitals must match. */
const typed = (name: string) => name.trim().replace(/[\u2018\u2019\u02BC]/g, "'");
/** The approver's name as the customer file lists it, or null for anyone else. */
export const approverNamed = (customer: Customer, by: string): string | null => customer.config.approvers.find((a) => typed(a.name) === typed(by))?.name ?? null;
/** Said after "is not an approver", so a name typed slightly wrong can be put right. */
export const approversListed = (customer: Customer) => `Approvers: ${customer.config.approvers.map((a) => a.name).join(', ') || 'none yet'}. Write the name exactly as listed`;

/** One sentence for each rule that gave no points, with what the record holds in the field that rule reads. Only those fields: never a note. */
export function shortfall(customer: Customer, company: Company, result: Score): string[] {
  return result.reasons.filter((r) => r.result !== 'met').map((r) => {
    const field = customer.criteria.find((c) => c.id === r.id)?.when.field ?? '';
    const held = company.facts[field];
    const value = held === undefined ? 'nothing' : typeof held === 'string' ? `"${held.replace(/\s+/g, ' ').trim().slice(0, 60)}"` : String(held);
    return `${r.result === 'unknown' ? 'Unknown' : 'Not met'}: ${r.plain} (${r.weight} ${r.weight === 1 ? 'point' : 'points'}). ${held !== undefined && company.provenance?.[field] ? 'Filled in from outside the CRM:' : 'The CRM has'} ${value}`;
  });
}

export const ageInDays = (signal: Signal, now: Date) => (now.getTime() - new Date(signal.seen_at).getTime()) / 86_400_000;

export type Plan = { score: Score; company: Company; play: Play; contact: Contact; /** Whoever holds the budget, when the play names titles and the CRM has someone. For the approver to see. */ budgetOwner: Contact | null; writes: Write[]; priority: number };

/** The deterministic decision: account, signal, score, play, contact, permitted writes. The first failing check returns its stop code. No model runs before this returns. */
export function plan(customer: Customer, signal: Signal, company: Company | null, now: Date): Plan | Stop {
  const stop = requestAction(customer, 'score_account') ?? requestAction(customer, 'draft_outreach');
  if (stop) return stop;

  if (!company) return skipped('NO_CRM_RECORD', `${signal.domain} is not in the CRM`);

  const contactBlock = contactStop(customer, company);
  if (contactBlock) return contactBlock;

  const result = score(customer, company.facts);
  if (result.disqualifiedBy) return skipped('DISQUALIFIED', result.disqualifiedBy.plain, result.disqualifiedBy.id);

  const rule = customer.signalRules.find((signalRule) => signalRule.type === signal.type);
  if (!rule) return skipped('UNKNOWN_SIGNAL', `no confirmed rule covers a "${signal.type}" signal`);
  const age = ageInDays(signal, now);
  // Up to one day ahead is tolerated. Anything further ahead is a mistake.
  if (age < -1) return blocked('BAD_SIGNAL_DATE', 'the signal is dated in the future');
  if (age > rule.freshness_days) return skipped('STALE_SIGNAL', `the signal is ${Math.floor(age)} days old and the limit is ${rule.freshness_days}`, rule.id);

  // `research` hinges on a fact the CRM lacks, so it goes to a person instead of being guessed.
  if (result.tier === 'pass') return skipped('POOR_FIT', `scored ${result.percent}, needs ${result.needed}${shortfall(customer, company, result).map((sentence) => `. ${sentence}`).join('')}`);
  if (result.tier === 'research') {
    const missing = result.reasons.filter((r) => r.result === 'unknown').map((r) => r.plain.toLowerCase());
    return skipped('NEEDS_RESEARCH', `scored ${result.percent} and could reach ${result.best}. The CRM does not say: ${missing.join('; ')}`);
  }

  const play = customer.plays.find((candidate) => candidate.signal === signal.type);
  if (!play) return skipped('NO_PLAY', `no confirmed play answers a "${signal.type}" signal`);

  // Audience titles are in order of preference.
  const holdsTitle = (person: Contact, title: string) => person.title.toLowerCase().includes(title.toLowerCase());
  const reachable = company.contacts.filter((person) => !optedOut(company, person) && !nameless(person));
  const contact = play.audience.map((title) => reachable.find((person) => holdsTitle(person, title))).find(Boolean);

  // CRM adapters drop contacts with no email address, so a matching title seen here either opted out or has a one-word name.
  const rightTitle = company.contacts.filter((person) => play.audience.some((title) => holdsTitle(person, title)));
  // Two records with one address are one person who opted out, so addresses are counted, not records.
  const optedOutCount = new Set(rightTitle.filter((person) => optedOut(company, person)).map((person) => address(person) || person.id)).size;
  const oneNameCount = rightTitle.filter((person) => !optedOut(company, person) && nameless(person)).length;
  const reasons: string[] = [];
  if (optedOutCount) reasons.push(`${optedOutCount} ${optedOutCount === 1 ? 'has' : 'have'} opted out of email`);
  if (oneNameCount) reasons.push(`${oneNameCount} ${oneNameCount === 1 ? 'has' : 'have'} only one name in the CRM, so a draft could not greet them by first name`);
  const why = reasons.join('. ') || 'The CRM has nobody with one of these titles and an email address';
  if (!contact) return skipped('NO_CONTACT', `nobody who can be contacted holds one of these titles: ${play.audience.join(', ')}. ${why}`, play.id);

  const writes = WRITES.filter((write) => permission(customer, write).allow === 'with_approval');
  if (writes.length === 0) return blocked('FORBIDDEN_ACTION', 'the charter allows no CRM action, so there is nothing to approve');

  // Shown to the approver only. It never changes the recipient.
  const others = company.contacts.filter((person) => person.id !== contact.id);
  const budgetOwner = play.budget_owner.map((title) => others.find((person) => holdsTitle(person, title))).find(Boolean) ?? null;

  return { score: result, company, play, contact, budgetOwner, writes, priority: result.percent * rule.weight };
}

/** The next moment inside the customer's working hours, in their timezone. */
export function nextBusinessTime(customer: Customer, now: Date): Date {
  const { days, start, end } = customer.config.business_hours;
  const format = new Intl.DateTimeFormat('en-US', { timeZone: customer.config.timezone, weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
  const open = (at: Date) => {
    const parts = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
    return (days as string[]).includes(parts['weekday']!) && Number(parts['hour']) >= start && Number(parts['hour']) < end;
  };
  if (open(now)) return now;
  // Quarter hours, because some timezones are offset by 30 or 45 minutes.
  const step = 900_000;
  for (let t = Math.ceil(now.getTime() / step) * step, i = 0; i < 4 * 24 * 8; i++, t += step) if (open(new Date(t))) return new Date(t);
  return now;
}
