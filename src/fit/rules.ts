// Loads one customer's folder and refuses anything malformed.
// Everything customer-specific lives in these files. Nothing in src/ names a customer.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { z } from 'zod';

export class RulesError extends Error {}
/** The model a customer uses unless customer.yaml names another. */
export const DEFAULT_MODEL = 'claude-opus-5-6';

const Scalar = z.union([z.string(), z.number(), z.boolean()]);
export type Scalar = z.infer<typeof Scalar>;
export type Facts = Record<string, Scalar>;


/** `{ field: owner_led, op: is, value: true }` */
const Is = z.strictObject({ field: z.string(), op: z.literal('is'), value: Scalar });
/** `{ field: current_tool, op: in, value: [paper, spreadsheets] }` */
const In = z.strictObject({ field: z.string(), op: z.literal('in'), value: z.array(Scalar).min(1) });
/** Inclusive at both ends: `{ field: inspectors, op: between, value: [40, 500] }` */
const Between = z.strictObject({ field: z.string(), op: z.literal('between'), value: z.tuple([z.number(), z.number()]) });
/** `{ field: it_team, op: at_most, value: 25 }` */
const AtMost = z.strictObject({ field: z.string(), op: z.literal('at_most'), value: z.number() });
/** `{ field: states, op: at_least, value: 2 }` */
const AtLeast = z.strictObject({ field: z.string(), op: z.literal('at_least'), value: z.number() });

/** The machine-checkable half of a rule, discriminated on `op`. Strict, so a mistyped key or value fails at load, not at scoring. */
export const Condition = z.discriminatedUnion('op', [Is, In, Between, AtMost, AtLeast]);
export type Condition = z.infer<typeof Condition>;

// Where a rule came from: a closed deal, the founder's own words, or a decision someone made.
export const Source = z.union([
  z.strictObject({ deal: z.string() }),
  z.strictObject({ quote: z.string().min(10) }),
  z.strictObject({ decision: z.string().min(5) }),
]);
export type Source = z.infer<typeof Source>;

// The last part starts with a letter, so a bare number like 192.168.1.1 or 1.2 is not a website name.
const HOST = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])?$/;
/** What to tell someone whose domain could not be read. */
export const HOST_WANTED = 'Write the domain as the bare website name, like example.com: no https://, no www., no path.';
/**
 * The one way a domain is read, wherever it comes from: a signal, the charter, the watch list, a CRM website field.
 * "https://www.Example.com:8080/about?x#y", "example.com." and "sam@example.com" all read as "example.com".
 * Null when what is left is not a website name, so the caller can refuse it in its own words.
 */
export function cleanHost(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null;
  let host = value.trim().toLowerCase().replace(/^([a-z][a-z0-9+.-]*:)?\/\//, '').replace(/[/?#].*$/, '');
  // Whatever comes before an @ is a login or the name part of an email address.
  host = host.slice(host.lastIndexOf('@') + 1).replace(/:\d*$/, '').replace(/\.$/, '').replace(/^(www\.)+(?=.+\.)/, '');
  return host.length <= 200 && HOST.test(host) ? host : null;
}
/** A domain in a file or a signal: cleaned as it is read, and refused with what is wanted when it is not a website name. */
const Host = z.string().max(200).transform((value, ctx) => {
  const host = cleanHost(value);
  if (host) return host;
  ctx.addIssue({ code: 'custom', message: HOST_WANTED });
  return z.NEVER;
});
/** A map whose keys are domains: each key is cleaned as it is read, so "www.x.example" is found when "x.example" is looked up. */
const byHost = <T>(map: z.ZodType<Record<string, T>>) => map.transform((value, ctx) => {
  const out: Record<string, T> = {};
  for (const [key, entry] of Object.entries(value)) {
    const host = cleanHost(key);
    if (!host) ctx.addIssue({ code: 'custom', message: `"${key.slice(0, 80)}" is not a website name. ${HOST_WANTED}` });
    else if (host in out) ctx.addIssue({ code: 'custom', message: `"${key.slice(0, 80)}" is listed twice: it reads as ${host}, which is already here` });
    else out[host] = entry;
  }
  return out;
});

/**
 * The one rule for "this text holds a link": it has http: or https:, or www., or an email address,
 * or a word like name.tld: a name that starts with a letter, a dot, then two or more letters, with nothing between them.
 * So "co.uk/pricing", "example.com", "x.com" and "t.co/abc" are links and "e.g.", "i.e." and "a.m." are not. "end.Next", with no space after a full stop, counts as a link too, which is the safe side.
 */
export function hasLink(text: string): boolean {
  return /https?:|www\.|[\w.-]+@[\w-]+\.\w|\p{L}[\p{L}\p{N}-]*\.\p{L}{2,}/iu.test(text);
}

export function watchList(customer: Customer): string[] {
  const path = join(customer.dir, 'watch.yaml');
  return existsSync(path) ? load(z.array(Host), customer.dir, 'watch.yaml') : [];
}

const base = {
  id: z.string().regex(/^[a-z0-9-]+$/),
  plain: z.string().min(3),
  sources: z.array(Source).min(1),
  status: z.enum(['proposed', 'confirmed', 'rejected']),
  confirmed_by: z.string().optional(),
  confirmed_at: z.iso.date().optional(),
};
const signed = (r: { status: string; confirmed_by?: string; confirmed_at?: string }) => r.status !== 'confirmed' || !!(r.confirmed_by && r.confirmed_at);
const SIGNED = 'a confirmed rule needs confirmed_by and confirmed_at';
const rule = <T extends z.ZodRawShape>(shape: T) => z.strictObject({ ...base, ...shape }).superRefine((r, ctx) => { if (!signed(r as unknown as Rule)) ctx.addIssue({ code: 'custom', message: SIGNED }); });

const Icp = z.strictObject({
  work_at: z.number().int().min(1).max(100),
  criteria: z.array(rule({ when: Condition, weight: z.number().int().min(1).max(100) })),
  disqualifiers: z.array(rule({ when: Condition })),
});

const Signals = z.strictObject({
  signals: z.array(rule({ type: z.string(), freshness_days: z.number().int().positive(), weight: z.number().int().min(1).max(10) })),
});

const Plays = z.strictObject({
  claims: z.array(rule({})),
  plays: z.array(rule({
    signal: z.string(),
    audience: z.array(z.string()).min(1),
    guidance: z.string(),
    // Numbers the email may use when making the ask, such as "15-minute walkthrough".
    offers: z.array(z.string()),
    subject: z.string(),
    // One entry per paragraph. A paragraph that states a fact names its evidence.
    message: z.array(z.strictObject({ say: z.string(), evidence: z.array(z.string()).default([]) })).min(1),
    // What every email from this play must point at: the news (why now), an approved claim (why us), a fact about the account (why they should care).
    must_cite: z.array(z.enum(['signal', 'claim', 'crm'])).default([]),
    // Titles of whoever holds the budget, in order. Shown to the approver. It never changes who the draft goes to.
    budget_owner: z.array(z.string()).default([]),
    // What the seller does after the email. People write these steps. The kit only shows them.
    follow_up: z.array(z.strictObject({ day: z.number().int().min(1).max(60), channel: z.enum(['email', 'phone', 'linkedin']), do: z.string().min(5).max(200) })).max(6).default([]),
  })),
});

export const ACTIONS = ['score_account', 'draft_outreach', 'create_task', 'log_note', 'send_email', 'update_record', 'delete_record'] as const;
export type Action = (typeof ACTIONS)[number];
export const WRITES = ['create_task', 'log_note'] as const;
export type Write = (typeof WRITES)[number];
// This kit has no code for these, so no charter can turn them on.
const IMPOSSIBLE = new Set<string>(['send_email', 'update_record', 'delete_record']);

const Limits = z.strictObject({
  daily_writes: z.number().int().positive(),
  days_between_touches: z.number().int().positive(),
  max_words: z.number().int().positive(),
  draft_expires_hours: z.number().positive(),
  approval_expires_minutes: z.number().positive(),
  never_contact_domains: z.array(z.string()),
  banned_phrases: z.array(z.string()),
});
export type Limits = z.infer<typeof Limits>;
export type LimitName = keyof Limits;
/** Each number written in a sentence, as written. "1,000" is one number, a thousand. */
export const numbersIn = (text: string): string[] => text.match(/\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g) ?? [];
/** The number a piece from numbersIn stands for. */
export const numberOf = (written: string) => Number(written.replace(/,/g, ''));
/** The limits that are one number: the range each must stay in, and its plain sentence, written from the number. */
export const NUMBER_LIMITS = {
  daily_writes: { min: 1, max: 200, name: 'the number of CRM entries in a day', plain: (n: number) => `At most ${n} CRM ${n === 1 ? 'entry' : 'entries'} a day` },
  days_between_touches: { min: 1, max: 365, name: 'the days an account is left alone after contact', plain: (n: number) => `Leave an account alone for ${n} ${n === 1 ? 'day' : 'days'} after contact` },
  max_words: { min: 20, max: 400, name: 'the most words in an email', plain: (n: number) => `Emails stay under ${n} words` },
  draft_expires_hours: { min: 1, max: 720, name: 'the hours a draft lasts', plain: (n: number) => `A draft expires after ${n} ${n === 1 ? 'hour' : 'hours'}` },
  approval_expires_minutes: { min: 1, max: 1440, name: 'the minutes an approval lasts', plain: (n: number) => `An approval must be used within ${n} ${n === 1 ? 'minute' : 'minutes'}` },
} as const satisfies Partial<Record<LimitName, { min: number; max: number; name: string; plain: (n: number) => string }>>;
export const isNumberLimit = (limit: string): limit is keyof typeof NUMBER_LIMITS => Object.hasOwn(NUMBER_LIMITS, limit);
/** What is wrong with a limit's value, in words that name the limit and its range. Null when it is fine. */
export function limitProblem(limit: LimitName, value: unknown): string | null {
  const shown = JSON.stringify(value)?.slice(0, 60) ?? 'nothing';
  if (isNumberLimit(limit)) {
    const { min, max, name } = NUMBER_LIMITS[limit];
    return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? null : `${name} (${limit}) must be a whole number from ${min} to ${max}, and this says ${shown}`;
  }
  return Array.isArray(value) && value.every((v) => typeof v === 'string') ? null : `${limit} must be a list of words, like [ one, two ], and this says ${shown}`;
}

const Charter = z.strictObject({
  agent: z.string(),
  owner: z.string(),
  permissions: z.array(rule({ action: z.enum(ACTIONS), allow: z.enum(['alone', 'with_approval', 'never']) })
    .refine((p) => !IMPOSSIBLE.has(p.action) || p.allow === 'never', 'this kit cannot do that action, so it can only be "never"')
    .refine((p) => !(WRITES as readonly string[]).includes(p.action) || p.allow !== 'alone', 'a CRM write always needs a person, so it cannot be "alone"')),
  // The value is checked against its own limit below, so the refusal can name the limit and its range. A rejected limit is not in use and is left as it is.
  limits: z.array(rule({ limit: z.enum(Object.keys(Limits.shape) as [LimitName, ...LimitName[]]), value: z.custom<number | string[]>(() => true) })
    .superRefine((l, ctx) => {
      if (l.status === 'rejected') return;
      const wrong = limitProblem(l.limit, l.value);
      if (wrong) ctx.addIssue({ code: 'custom', message: `"${l.id}": ${wrong}` });
      // The sentence is what a person reads and signs, so it has to say the number in use.
      else if (isNumberLimit(l.limit) && !numbersIn(l.plain).some((n) => numberOf(n) === l.value)) ctx.addIssue({ code: 'custom', message: `"${l.id}": its sentence reads "${l.plain}" and its value is ${String(l.value)}. Make the sentence say ${String(l.value)}, or change the value with gtm confirm --edit ${l.id} value=N` });
    })),
});

const Customer = z.strictObject({
  name: z.string(),
  /** What they do, in words that could go in an email. */
  description: z.string(),
  /** Size and stage, for the people running the install. Never given to the writer. */
  stage: z.string(),
  sample: z.boolean(),
  sender: z.string(),
  timezone: z.string().refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'not a known timezone'),
  business_hours: z.strictObject({ days: z.array(z.enum(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])).min(1), start: z.number().int().min(0).max(23), end: z.number().int().min(1).max(24) }).refine((h) => h.start < h.end, 'start must be before end'),
  approvers: z.array(z.strictObject({ name: z.string(), role: z.string(), founder: z.boolean() })).min(1)
    // Two lines with one name are one person, so they cannot count as the founder and a second approver.
    .superRefine((list, ctx) => { const seen = new Set<string>(); for (const a of list) { const key = a.name.trim().toLowerCase(); if (seen.has(key)) ctx.addIssue({ code: 'custom', message: `two approvers are both named "${a.name.trim()}". Give each approver their own name, or take one of the two lines out` }); seen.add(key); } }),
  model: z.string().default(DEFAULT_MODEL),
  crm: z.discriminatedUnion('adapter', [
    z.strictObject({ adapter: z.literal('local'), verify_domain: Host.optional() }),
    z.strictObject({
      adapter: z.literal('hubspot'),
      // Field name used in icp.yaml -> the customer's HubSpot company property.
      fields: z.record(z.string(), z.string().min(1)),
      do_not_contact_property: z.string(),
      /** A text property with unique values on tasks and notes, so a write can be found again. */
      marker_property: z.string().regex(/^[a-z][a-z0-9_]*$/).default('gtm_marker'),
      /** A company in a test account, for "gtm verify". */
      verify_domain: Host.optional(),
      /** The id of one ordinary account its owner has cleared for "gtm verify". Any other ordinary account is refused. */
      verify_account: z.string().regex(/^\d+$/).optional(),
    }),
    z.strictObject({
      adapter: z.literal('salesforce'),
      /** Field name used in icp.yaml -> Account field API name. */
      fields: z.record(z.string(), z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/)),
      /** A checkbox on Account. */
      do_not_contact_field: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/),
      /** A Text(255) field created on Activity, so a write can be found again. */
      marker_field: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*__c$/).default('Gtm_Marker__c'),
      verify_domain: Host.optional(),
      /** The org id of one ordinary org its owner has cleared for "gtm verify". */
      verify_account: z.string().regex(/^00D[A-Za-z0-9]{12,15}$/).optional(),
    }),
  ]),
  /** Where else the agent may look. Each one only reads. */
  sources: z.strictObject({
    marketing: z.enum(['none', 'sample', 'hubspot']).default('none'),
    apollo: z.strictObject({
      adapter: z.enum(['sample', 'live']),
      // Field name used in icp.yaml -> Apollo's field name.
      fields: z.record(z.string(), z.string().min(1)),
      daily_credit_cap: z.number().int().positive(),
      hiring: z.strictObject({ signal: z.string(), titles: z.array(z.string().min(3)).min(1) }).optional(),
    }).optional(),
    /** Public job boards. No key, and a person maps each account to its board. */
    job_boards: z.strictObject({
      adapter: z.enum(['sample', 'live']),
      signal: z.string(),
      titles: z.array(z.string().min(3)).min(1),
      /** How long an accepted fact from research stays in use. */
      fact_days: z.number().int().positive().default(180),
      /** Domain, read the same way as the watch list -> the board a person confirmed belongs to that account. */
      boards: byHost(z.record(z.string(), z.strictObject({
        provider: z.enum(['greenhouse', 'lever', 'lever_eu', 'ashby']),
        token: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/),
        name: z.string().min(2).max(120),
      }))),
    }).optional(),
  }).default({ marketing: 'none' }),
});

export const Signal = z.strictObject({
  id: z.string().regex(/^[\w.:-]{1,80}$/),
  type: z.string().max(80),
  domain: Host,
  detail: z.string().min(3).max(500),
  source: z.string().max(200),
  seen_at: z.iso.datetime(),
  /** Where to read it, such as the job posting. */
  ref: z.url().max(500).optional(),
});
export type Signal = z.infer<typeof Signal>;
// Sample signals say how old they are, so the demo never goes stale.
const SampleSignal = Signal.omit({ seen_at: true }).extend({ days_ago: z.number().nonnegative() });

type Rule = { id: string; plain: string; sources: Source[]; status: 'proposed' | 'confirmed' | 'rejected'; confirmed_by?: string; confirmed_at?: string };
export type Criterion = Rule & { when: Condition; weight: number };
export type Disqualifier = Rule & { when: Condition };
export type SignalRule = Rule & { type: string; freshness_days: number; weight: number };
export type Claim = Rule;
export type FollowUp = { day: number; channel: 'email' | 'phone' | 'linkedin'; do: string };
export type Play = Rule & { signal: string; audience: string[]; guidance: string; offers: string[]; subject: string; message: { say: string; evidence: string[] }[]; must_cite: ('signal' | 'claim' | 'crm')[]; budget_owner: string[]; follow_up: FollowUp[] };
export type Permission = Rule & { action: Action; allow: 'alone' | 'with_approval' | 'never' };
export type LimitRule = Rule & { limit: LimitName; value: number | string[] };
export type Deal = { id: string; company: string; outcome: 'won' | 'lost'; reason: string; facts: Facts };
export type AnyRule = { file: string; kind: string; rule: Rule };

export type Customer = {
  id: string;
  dir: string;
  config: z.infer<typeof Customer>;
  owner: string;
  agent: string;
  work_at: number;
  /** Confirmed rules only. The engine never sees the others. */
  criteria: Criterion[];
  disqualifiers: Disqualifier[];
  signalRules: SignalRule[];
  claims: Claim[];
  plays: Play[];
  permissions: Permission[];
  limitRules: LimitRule[];
  limits: Limits;
  /** Every rule in every file, whatever its status. */
  all: AnyRule[];
  deals: Deal[];
  interview: string;
  /** Changes when any rules file changes, so an old approval cannot run under new rules. */
  rulesHash: string;
};

export const RULE_FILES = ['icp.yaml', 'signals.yaml', 'plays.yaml', 'charter.yaml'] as const;

function read(dir: string, file: string): string {
  const path = join(dir, file);
  if (!existsSync(path)) throw new RulesError(`${file} is missing from ${dir}`);
  return readFileSync(path, 'utf8');
}
function load<T>(schema: z.ZodType<T>, dir: string, file: string): T {
  let raw: unknown;
  try { raw = parse(read(dir, file)); } catch (error) {
    if (error instanceof RulesError) throw error;
    throw new RulesError(`${file} is not readable YAML: ${(error as Error).message}`);
  }
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  throw new RulesError(`${file} is not valid:\n${z.prettifyError(result.error)}`);
}

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const input = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trimEnd();
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (quoted) {
      if (c === '"' && input[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1)!.push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1)!.push(cell); cell = ''; rows.push([]); }
    else cell += c;
  }
  rows.at(-1)!.push(cell);
  const [header, ...body] = rows;
  return body.map((row, n) => {
    if (row.length !== header!.length) throw new RulesError(`deals.csv row ${n + 2} has ${row.length} cells, expected ${header!.length}`);
    return Object.fromEntries(header!.map((name, i) => [name.trim(), row[i]!.trim()]));
  });
}

export function toFact(value: string): Scalar {
  if (value === 'true' || value === 'false') return value === 'true';
  return value !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
}

function toDeal(row: Record<string, string>): Deal {
  const { id, company, outcome, reason, ...rest } = row;
  if (!id || !company || (outcome !== 'won' && outcome !== 'lost')) {
    throw new RulesError(`deals.csv: each row needs id, company, and outcome won or lost (got ${JSON.stringify(row)})`);
  }
  // A blank cell is unknown, never zero.
  const facts = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== '').map(([k, v]) => [k, toFact(v)]));
  return { id, company, outcome, reason: reason ?? '', facts };
}

// The nearest folder above this file that holds the one asked for. Works from dist/ and from the plugin.
export function above(folder: string): string {
  let dir = resolvePath(fileURLToPath(import.meta.url), '..');
  while (!existsSync(join(dir, folder))) { if (dir === resolvePath(dir, '..')) throw new RulesError(`the kit's "${folder}" folder is missing`); dir = resolvePath(dir, '..'); }
  return dir;
}
export const customersDir = (root: string) => join(root, 'customers');
export function listCustomers(root: string): string[] {
  const dir = customersDir(root);
  return existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort() : [];
}

export function loadCustomer(root: string, id: string): Customer {
  if (!/^[a-z0-9-]+$/.test(id)) throw new RulesError(`"${id}" is not a customer name (use a-z, 0-9 and dashes)`);
  const dir = join(customersDir(root), id);
  if (!existsSync(dir)) throw new RulesError(`there is no customer "${id}" in ${customersDir(root)}`);
  const config = load(Customer, dir, 'customer.yaml');
  const icp = load(Icp, dir, 'icp.yaml');
  const signals = load(Signals, dir, 'signals.yaml');
  const plays = load(Plays, dir, 'plays.yaml');
  const charter = load(Charter, dir, 'charter.yaml');
  const all: AnyRule[] = ([
    ['icp.yaml', 'criteria', icp.criteria], ['icp.yaml', 'disqualifiers', icp.disqualifiers], ['signals.yaml', 'signals', signals.signals],
    ['plays.yaml', 'claims', plays.claims], ['plays.yaml', 'plays', plays.plays],
    ['charter.yaml', 'permissions', charter.permissions], ['charter.yaml', 'limits', charter.limits],
  ] as [string, string, Rule[]][]).flatMap(([file, kind, rules]) => rules.map((r) => ({ file, kind, rule: r })));
  const seen = new Set<string>();
  for (const { rule: r } of all) { if (seen.has(r.id)) throw new RulesError(`two rules share the id "${r.id}"`); seen.add(r.id); }

  const live = <T extends { status: string }>(rules: readonly T[]) => rules.filter((r) => r.status === 'confirmed');
  const limitRules = live(charter.limits) as unknown as LimitRule[];
  // A never-contact entry is stored as the bare website name, so "https://www.client.example/" cannot sit on the list and match nothing.
  for (const l of charter.limits) {
    if (l.limit !== 'never_contact_domains' || l.status === 'rejected' || !Array.isArray(l.value)) continue;
    l.value = [...new Set(l.value.map((entry) => cleanHost(entry) ?? (() => { throw new RulesError(`charter.yaml: the never-contact entry "${entry.slice(0, 80)}" in "${l.id}" is not a website name, so it would stop nobody. ${HOST_WANTED}`); })()))];
  }
  const limits = Limits.safeParse(Object.fromEntries(limitRules.map((l) => [l.limit, l.value])));
  const customer: Customer = {
    id, dir, config, owner: charter.owner, agent: charter.agent, work_at: icp.work_at,
    criteria: live(icp.criteria) as unknown as Criterion[],
    disqualifiers: live(icp.disqualifiers) as unknown as Disqualifier[],
    signalRules: live(signals.signals) as unknown as SignalRule[],
    claims: live(plays.claims) as unknown as Claim[],
    plays: live(plays.plays) as unknown as Play[],
    permissions: live(charter.permissions) as unknown as Permission[],
    limitRules,
    // A missing limit means the strictest reading, not "no limit": nothing can be written.
    limits: limits.success ? limits.data : { daily_writes: 0, days_between_touches: 3650, max_words: 0, draft_expires_hours: 0, approval_expires_minutes: 0, never_contact_domains: [], banned_phrases: [] },
    all, deals: parseCsv(read(dir, 'inputs/deals.csv')).map(toDeal), interview: read(dir, 'inputs/interview.md'),
    rulesHash: createHash('sha256').update(['customer.yaml', ...RULE_FILES].map((f) => read(dir, f)).join('\0')).digest('hex'),
  };
  for (const play of customer.plays) {
    for (const line of play.message) for (const e of line.evidence) {
      if (e.startsWith('claim:') && !customer.claims.some((c) => `claim:${c.id}` === e)) throw new RulesError(`play "${play.id}" uses ${e}, which is not a confirmed claim`);
    }
    for (const [i, step] of play.follow_up.entries()) {
      if (i > 0 && step.day <= play.follow_up[i - 1]!.day) throw new RulesError(`play "${play.id}": the follow-up days must go up, and day ${step.day} comes after day ${play.follow_up[i - 1]!.day}`);
      if (hasLink(step.do)) throw new RulesError(`play "${play.id}": the follow-up step for day ${step.day} contains a link or an email address`);
      if (/[\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Cc}]/u.test(step.do)) throw new RulesError(`play "${play.id}": the follow-up step for day ${step.day} contains characters a reader cannot see`);
    }
  }
  return customer;
}

/** Limits that are missing or still waiting for a person. Used by doctor. */
export function missingLimits(customer: Customer): string[] {
  const have = new Set(customer.limitRules.map((l) => l.limit));
  return (Object.keys(Limits.shape) as LimitName[]).filter((l) => !have.has(l));
}

export function parseSignal(value: unknown): Signal {
  const result = Signal.safeParse(value);
  if (!result.success) throw new RulesError(`the signal is not valid:\n${z.prettifyError(result.error)}`);
  return result.data;
}

export function sampleSignals(customer: Customer, now: Date): Signal[] {
  const path = join(customer.dir, 'samples', 'signals.yaml');
  if (!existsSync(path)) return [];
  return load(z.array(SampleSignal), customer.dir, 'samples/signals.yaml')
    .map(({ days_ago, ...s }) => ({ ...s, seen_at: new Date(now.getTime() - days_ago * 86_400_000).toISOString() }));
}
