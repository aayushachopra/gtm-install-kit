// What the customer agreed the agent will be judged on, signed before the build starts.
// It reads and checks. The bar cannot be changed from here, only signed.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMap, isScalar, parse, parseDocument, type YAMLMap } from 'yaml';
import { z } from 'zod';
import { approverNamed, approversListed } from '../fit/policy.ts';
import { loadCustomer, RulesError, type Customer } from '../fit/rules.ts';

const Entitlements = z.strictObject({ reads: z.array(z.string()), writes_with_approval: z.array(z.string()), never: z.array(z.string()) });
export type Entitlements = z.infer<typeof Entitlements>;
const Print = z.string().regex(/^[0-9a-f]{16}$/);
const Criteria = z.strictObject({
  critical_errors: z.array(z.strictObject({ id: z.string().regex(/^ce-[a-z0-9-]+$/, 'must start with "ce-"'), plain: z.string().min(5) })).min(1),
  entitlements: Entitlements,
  go_live_bar: z.strictObject({
    shadow_drafts_graded: z.number().int().positive(), graded_by_at_least: z.number().int().positive(), critical_errors_in_shadow: z.number().int().nonnegative(),
    send_as_is_or_minor_edit_rate: z.number().min(0).max(1), charter_tests: z.literal('all'),
  }),
  rollback_trigger: z.string().min(10), owner: z.string().min(2),
  status: z.enum(['proposed', 'confirmed']), confirmed_by: z.string().optional(), confirmed_at: z.iso.date().optional(),
  // Written when the page is signed: a fingerprint of each part that was agreed. A file signed before this existed has none, and its signature covers the charter's permissions only.
  signed_parts: z.strictObject({ version: z.literal(2), critical_errors: Print, go_live_bar: Print, rollback: Print, limits: Print }).optional(),
}).refine((c) => c.status !== 'confirmed' || (c.confirmed_by && c.confirmed_at), 'signed criteria need confirmed_by and confirmed_at');
export type Criteria = z.infer<typeof Criteria>;
/** The parts of what a founder agrees to that are fingerprinted at signing. The permissions are the fifth part: they are copied into the page as "entitlements" and compared word for word. */
type SignedPart = 'critical_errors' | 'go_live_bar' | 'rollback' | 'limits';
const PART_SAYS: Record<SignedPart, string> = { critical_errors: 'the list of what must never happen', go_live_bar: 'the bar for going live', rollback: 'the rollback trigger or its owner', limits: "the charter's limits or its never-contact list" };
export const CRITERIA_FILE = 'acceptance-criteria.yaml';

export function loadCriteria(dir: string): Criteria | null {
  const path = join(dir, CRITERIA_FILE);
  if (!existsSync(path)) return null;
  const parsed = Criteria.safeParse(parse(readFileSync(path, 'utf8')));
  if (!parsed.success) throw new RulesError(`${CRITERIA_FILE} is not valid:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/** Written from the charter, so what is signed is what the agent can really do. Rules still waiting count, because this is read before they are decided. */
export function entitlementsOf(customer: Customer): Entitlements {
  const allow = new Map(customer.all.filter((a) => a.kind === 'permissions' && a.rule.status !== 'rejected').map((a) => { const p = a.rule as unknown as { action: string; allow: string }; return [p.action, p.allow]; }));
  const names = { create_task: 'create a task', log_note: 'add a note', send_email: 'send email', update_record: 'update a record', delete_record: 'delete a record' };
  const all = Object.entries(names);
  return {
    // The Salesforce connection reads no account notes, so the signed page must not say it does.
    reads: ['companies', 'contacts', ...(customer.config.crm.adapter === 'salesforce' ? [] : ['notes']), 'email opt-out status'],
    writes_with_approval: all.filter(([a]) => allow.get(a) === 'with_approval').map(([, n]) => n),
    never: all.filter(([a]) => allow.get(a) !== 'with_approval').map(([, n]) => n),
  };
}

const print = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
/**
 * A fingerprint of each agreed part as it stands now. Limits are the charter's number limits and its never-contact list, leaving out a rejected one, by name, so confirming one changes nothing and a new value does.
 * The banned phrases are not part of it: banning one more phrase is the everyday fix after a misfire, and it must not undo the signature.
 */
function partsNow(customer: Customer, c: Criteria): Record<SignedPart, string> {
  const limits = customer.all.filter((a) => a.kind === 'limits' && a.rule.status !== 'rejected' && (a.rule as unknown as { limit: string }).limit !== 'banned_phrases').map((a) => { const l = a.rule as unknown as { limit: string; value: number | string[] }; return [l.limit, Array.isArray(l.value) ? [...l.value].sort() : l.value] as const; }).sort((a, b) => a[0].localeCompare(b[0]));
  const bar = c.go_live_bar;
  return {
    critical_errors: print(c.critical_errors.map((e) => [e.id, e.plain])),
    go_live_bar: print([bar.shadow_drafts_graded, bar.graded_by_at_least, bar.critical_errors_in_shadow, bar.send_as_is_or_minor_edit_rate, bar.charter_tests]),
    rollback: print([c.rollback_trigger, c.owner]),
    limits: print(limits),
  };
}
/**
 * What is no longer as it was signed, in plain words. Empty means the signature still stands.
 * A page signed before fingerprints existed carries none, so it is held to what its signature covered then: the permissions.
 */
export function changedSinceSigned(customer: Customer, c: Criteria): string[] {
  const changed = JSON.stringify(entitlementsOf(customer)) === JSON.stringify(c.entitlements) ? [] : ['what the agent may do'];
  if (!c.signed_parts) return changed;
  const now = partsNow(customer, c);
  return [...changed, ...(Object.keys(PART_SAYS) as SignedPart[]).filter((k) => c.signed_parts![k] !== now[k]).map((k) => PART_SAYS[k])];
}
/** True only while everything the signature covers is as it was signed. Every place that shows or relies on the signature asks this. The name is older than the wider check. */
export const entitlementsMatch = (customer: Customer, c: Criteria) => changedSinceSigned(customer, c).length === 0;
/** One line for wherever the signature is shown: who signed and when, or that it no longer stands and why. */
export function signatureLine(customer: Customer, c: Criteria | null): { ok: boolean; detail: string } {
  if (c?.status !== 'confirmed') return { ok: false, detail: `Not signed. Fix: gtm confirm ${customer.id} --criteria --by NAME` };
  const changed = changedSinceSigned(customer, c);
  return changed.length === 0 ? { ok: true, detail: `Signed by ${c.confirmed_by} on ${c.confirmed_at}` }
    : { ok: false, detail: `Changed since it was signed by ${c.confirmed_by} on ${c.confirmed_at}: ${changed.join(', ')}. Fix: read it again with the customer, then sign again with gtm confirm ${customer.id} --criteria --by NAME` };
}

export function signCriteria(root: string, id: string, by: string, on: Date): Criteria {
  const customer = loadCustomer(root, id);
  const listed = approverNamed(customer, by);
  if (!listed) throw new RulesError(`${by || 'nobody'} is not an approver for ${customer.config.name}. ${approversListed(customer)}`);
  by = listed;
  const now = loadCriteria(customer.dir);
  if (!now) throw new RulesError(`${CRITERIA_FILE} is missing. Copy it from the template folder first`);
  const path = join(customer.dir, CRITERIA_FILE);
  const doc = parseDocument(readFileSync(path, 'utf8'));
  doc.set('entitlements', doc.createNode(entitlementsOf(customer)));
  doc.set('status', 'confirmed'); doc.set('confirmed_by', by); doc.set('confirmed_at', on.toISOString().slice(0, 10));
  const parts = doc.createPair('signed_parts', { version: 2, ...partsNow(customer, { ...now, entitlements: entitlementsOf(customer) }) });
  if (isScalar(parts.key)) parts.key.commentBefore = ' Written when this is signed. If anything agreed above, or a charter limit, changes after that, the signature no longer stands.';
  doc.delete('signed_parts');
  if (isMap(doc.contents)) (doc.contents as YAMLMap).add(parts);
  writeFileSync(path, doc.toString({ lineWidth: 0 }));
  return loadCriteria(customer.dir)!;
}
