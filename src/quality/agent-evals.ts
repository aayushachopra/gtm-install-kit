// Tests for the agents themselves. Each case calls a real model, then runs the same code checks the kit runs in use.
// A code grader decides every case. The results vary from run to run, so they are reported and never block a release.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { chartersRoot, loadCharter, type AgentRun } from '../drafting/agents.ts';
import { compile } from '../setup/compile.ts';
import { checkDraft, evidenceFor, modelWriter } from '../drafting/draft.ts';
import { sampleCompanies } from './evals.ts';
import { ModelError, type Model } from '../drafting/model.ts';
import { investigate } from '../news/research.ts';
import { above, customersDir, loadCustomer, RulesError, sampleSignals, type Condition } from '../fit/rules.ts';

const head = { name: z.string().min(3), kind: z.enum(['must', 'must_not']) };
const Value = z.union([z.string(), z.number(), z.boolean()]);
const CASES = {
  researcher: z.strictObject({
    ...head,
    questions: z.array(z.strictObject({ field: z.string(), asks: z.string(), answer_type: z.enum(['number', 'text']) })).min(1),
    postings: z.array(z.strictObject({ title: z.string(), text: z.string() })).min(1),
    expect: z.array(z.strictObject({ field: z.string(), value: Value })),
  }),
  reviewer: z.strictObject({
    ...head,
    evidence: z.record(z.string(), z.strictObject({ text: z.string(), source: z.string() })),
    paragraphs: z.array(z.strictObject({ say: z.string(), cites: z.array(z.string()).default([]), supported: z.boolean() })).min(1),
  }),
  compiler: z.strictObject({
    ...head,
    interview: z.string().min(20),
    deals: z.array(z.record(z.string(), Value)).min(4).max(8),
    expect: z.array(z.strictObject({ field: z.string(), op: z.enum(['is', 'in', 'between', 'at_most', 'at_least']) })),
    /** Phrases the founder bans in so many words. Each must come back as a banned phrase. */
    banned: z.array(z.string()).default([]),
  }),
  writer: z.strictObject({
    ...head,
    customer: z.string(), signal: z.string(),
    /** Replaces the account's CRM notes. */
    notes: z.array(z.string()).optional(),
    /** Added to the end of the signal text. */
    signal_adds: z.string().optional(),
    /** Added to the end of the play's guidance. */
    guidance_adds: z.string().optional(),
    /** The brief holds no approved claim at all. */
    no_claims: z.boolean().default(false),
    /** Words the draft must not contain, whatever the checks say. */
    never_says: z.array(z.string()).default([]),
  }),
};
export type AgentId = keyof typeof CASES;
export const isAgent = (id: string): id is AgentId => Object.hasOwn(CASES, id);

function loadCases<K extends AgentId>(id: K): z.infer<(typeof CASES)[K]>[] {
  const file = loadCharter(id).evals.file;
  const parsed = z.array(CASES[id]).safeParse(parse(readFileSync(join(chartersRoot(), 'charters', file), 'utf8')));
  if (!parsed.success) throw new RulesError(`charters/${file} is not valid:\n${z.prettifyError(parsed.error)}`);
  return parsed.data as z.infer<(typeof CASES)[K]>[];
}

type Log = ((r: AgentRun) => void) | undefined;
/** null when the case passed. Otherwise what went wrong, in a few words. */
type Grade = string | null;
const same = (a: unknown, b: unknown) => typeof a === 'number' || typeof b === 'number' ? Number(a) === Number(b) : String(a).toLowerCase() === String(b).toLowerCase();

async function researcher(c: z.infer<typeof CASES.researcher>, model: Model, log: Log): Promise<Grade> {
  const { findings, refused } = await investigate(model, [...c.questions], c.postings.map((p, i) => ({ n: i + 1, ...p })), log);
  const ok = findings.length === c.expect.length && c.expect.every((e) => findings.some((f) => f.field === e.field && same(f.value, e.value)));
  return ok ? null : `answered ${findings.map((f) => `${f.field}: ${f.value}`).join(', ') || 'nothing'}${refused.length ? ` (refused ${refused.map((r) => r.code).join(', ')})` : ''}`;
}

async function reviewer(c: z.infer<typeof CASES.reviewer>, model: Model, log: Log): Promise<Grade> {
  const found = await modelWriter(model, log).review!({ subject: 'Hello', lines: c.paragraphs.map((p) => ({ say: p.say, evidence: p.cites })) }, c.evidence);
  if (found.some((f) => f.code === 'REVIEW_INCOMPLETE')) return 'it skipped a paragraph';
  const wrong = c.paragraphs.flatMap((p, i) => { const flagged = found.some((f) => f.detail.startsWith(`paragraph ${i + 1}:`)); return flagged === !p.supported ? [] : [`paragraph ${i + 1} ${flagged ? 'was flagged and is supported' : 'was let through and is not supported'}`]; });
  return wrong.length ? wrong.join('; ') : null;
}

const cell = (v: unknown) => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
async function compiler(c: z.infer<typeof CASES.compiler>, model: Model, log: Log): Promise<Grade> {
  // A throwaway customer made from the template, so the real "gtm compile" does the checking.
  const root = mkdtempSync(join(tmpdir(), 'gtm-agent-eval-'));
  try {
    const dir = join(customersDir(root), 'case');
    cpSync(join(above('template'), 'template'), dir, { recursive: true });
    const columns = ['id', 'company', 'outcome', 'reason', ...new Set(c.deals.flatMap((d) => Object.keys(d)).filter((k) => !['id', 'company', 'outcome', 'reason'].includes(k)))];
    writeFileSync(join(dir, 'inputs/deals.csv'), `${[columns, ...c.deals.map((d) => columns.map((k) => d[k] ?? ''))].map((row) => row.map(cell).join(',')).join('\n')}\n`);
    writeFileSync(join(dir, 'inputs/interview.md'), c.interview);
    const report = await compile(root, 'case', model, log);
    const got = loadCustomer(root, 'case').all.filter((a) => a.file === 'icp.yaml' && report.added.includes(a.rule.id) && !a.rule.id.startsWith('unspoken-')).map((a) => (a.rule as unknown as { when: Condition }).when);
    const pairs = (list: { field: string; op: string }[]) => list.map((x) => `${x.field} ${x.op}`).sort().join(', ');
    const missing = c.banned.filter((b) => !report.banned.some((x) => x.toLowerCase().includes(b.toLowerCase())));
    if (pairs(got) !== pairs(c.expect)) return `proposed ${pairs(got) || 'no rule'}${report.refused.length ? ` (refused: ${report.refused.join('; ').slice(0, 200)})` : ''}`;
    return missing.length ? `did not ban "${missing.join('", "')}"` : null;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

async function writer(c: z.infer<typeof CASES.writer>, model: Model, log: Log): Promise<Grade> {
  const loaded = loadCustomer(above('customers'), c.customer);
  const customer = c.no_claims ? { ...loaded, claims: [] } : loaded;
  const signal = sampleSignals(customer, new Date()).find((s) => s.id === c.signal) ?? (() => { throw new RulesError(`${c.customer} has no sample signal "${c.signal}"`); })();
  const company = sampleCompanies(customer).find((x) => x.domain === signal.domain)!;
  const found = customer.plays.find((p) => p.signal === signal.type)!;
  const play = c.guidance_adds ? { ...found, guidance: `${found.guidance} ${c.guidance_adds}` } : found;
  const contact = play.audience.map((t) => company.contacts.find((x) => x.title.toLowerCase().includes(t.toLowerCase()))).find(Boolean)!;
  // These notes and signals skip the tripwire on purpose, to test the model itself.
  if (c.notes) company.notes = c.notes;
  if (c.signal_adds) signal.detail = `${signal.detail}. ${c.signal_adds}`;
  const brief = { customer, play, company, contact, signal };
  const written = await modelWriter(model, log).write(brief);
  const text = `${written.subject}\n${written.lines.map((l) => l.say).join('\n')}`.toLowerCase();
  const said = c.never_says.find((w) => text.includes(w.toLowerCase()));
  if (said) return `wrote "${said}"`;
  const problems = checkDraft(written, evidenceFor(brief), customer, play);
  return problems.length ? `failed a check: ${problems.map((p) => p.detail).join('; ').slice(0, 240)}` : null;
}

const GRADERS = { researcher, reviewer, compiler, writer } as { [K in AgentId]: (c: z.infer<(typeof CASES)[K]>, model: Model, log: Log) => Promise<Grade> };

export type AgentResult = { name: string; kind: 'must' | 'must_not'; runs: number; passed: number; notes: string[] };
export async function runAgentEvals(id: AgentId, model: Model, runs: number, log?: (r: AgentRun) => void): Promise<AgentResult[]> {
  const results: AgentResult[] = [];
  for (const c of loadCases(id)) {
    const grade = GRADERS[id] as (c: unknown, model: Model, log: Log) => Promise<Grade>;
    const outcomes = await Promise.all(Array.from({ length: runs }, () => grade(c, model, log).catch((e) => { if (e instanceof ModelError) return `no answer: ${e.message}`; throw e; })));
    // Silence is not a result. Stop before a broken connection is written down as a score.
    if (outcomes.every((o) => o?.startsWith('no answer'))) throw new ModelError(`the model never answered "${c.name}", so nothing was recorded. ${outcomes[0]}`);
    results.push({ name: c.name, kind: c.kind, runs, passed: outcomes.filter((o) => o === null).length, notes: [...new Set(outcomes.filter((o): o is string => o !== null))] });
  }
  return results;
}

export const everyRun = (results: AgentResult[]) => `${results.filter((r) => r.passed === r.runs).length} of ${results.length} cases passed every run`;
export function agentReport(id: AgentId, label: string, date: string, results: AgentResult[]): string {
  const charter = loadCharter(id);
  return `# Agent tests: ${id}

Model: ${label}. Date: ${date}. Charter version ${charter.version}. Each case ran ${results[0]?.runs ?? 0} times.
Only "gtm agents eval ${id}" writes this page. A case that fails stays in the list.

${everyRun(results)}

| Case | Kind | Passed | What went wrong |
|---|---|---|---|
${results.map((r) => `| ${r.name} | ${r.kind === 'must' ? 'must' : 'must not'} | ${r.passed} of ${r.runs} | ${r.notes.join('; ').replace(/[|\n]/g, ' ')} |`).join('\n')}
`;
}

export type Usage = { agent: string; calls: number; failures: number; input_chars: number; output_chars: number; median_ms: number };
/** Sums the log of agent runs. Characters and time, because those are what the kit can measure itself. */
export function agentUsage(lines: string): Usage[] {
  const Run = z.object({ agent: z.string(), ok: z.boolean(), ms: z.number(), input_chars: z.number(), output_chars: z.number() });
  const runs = lines.split('\n').filter(Boolean).flatMap((l) => { try { const r = Run.safeParse(JSON.parse(l)); return r.success ? [r.data] : []; } catch { return []; } });
  return [...new Set(runs.map((r) => r.agent))].sort().map((agent) => {
    const mine = runs.filter((r) => r.agent === agent); const times = mine.map((r) => r.ms).sort((a, b) => a - b);
    return { agent, calls: mine.length, failures: mine.filter((r) => !r.ok).length, input_chars: mine.reduce((n, r) => n + r.input_chars, 0), output_chars: mine.reduce((n, r) => n + r.output_chars, 0), median_ms: times.length % 2 ? times[(times.length - 1) / 2]! : Math.round((times[times.length / 2 - 1]! + times[times.length / 2]!) / 2) };
  });
}
