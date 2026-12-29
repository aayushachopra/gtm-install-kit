// Every model call in this kit runs under a charter: a short file that says what the agent is for, what it may be handed,
// and what code can refuse in its answer. An agent here has no tools. It is given text and returns checked JSON.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { z } from 'zod';
import { ModelError, type Model } from './model.ts';
import { above, RulesError } from '../fit/rules.ts';

export const Charter = z.strictObject({
  id: z.string().regex(/^[a-z][a-z-]{2,30}$/),
  version: z.number().int().positive(),
  purpose: z.string().min(20),
  /** What happens to the output, and who decides. */
  hands_to: z.string().min(10),
  /** Top-level keys of the input object. Anything else is refused before the call. */
  may_read: z.array(z.string()).min(1),
  /** Plain words, for a person reading the charter. */
  never_given: z.array(z.string()).min(1),
  /** Always empty in this version. The field exists so a charter cannot gain a tool by accident. */
  tools: z.array(z.string()).max(0),
  /** A key of OUTPUTS in agents.ts. */
  output: z.string(),
  limits: z.strictObject({ max_input_chars: z.number().int().positive().max(200_000), max_calls_per_run: z.number().int().min(1).max(3) }),
  /** What code can refuse in this agent's output. An entry in capitals is a code and must exist in src/. Any other entry is a plain description. */
  refusals: z.array(z.string().min(4)).min(1),
  evals: z.strictObject({ file: z.string(), min_cases: z.number().int().min(8), must_not_cases: z.number().int().min(3) }),
});
export type Charter = z.infer<typeof Charter>;

// ---- The shape of each agent's answer. The first three were moved here unchanged from compile.ts and draft.ts.
const quote = z.string().describe('Copied word for word from the interview');
const base = { id: z.string().describe('Short name, lowercase with dashes'), plain: z.string().describe('The rule in words a sales leader would use'), quote };
// One flat shape for conditions, because strict schemas handle it more reliably than a union.
export const ProposedCondition = z.object({
  field: z.string().describe('A column in the deals'), op: z.enum(['is', 'in', 'between', 'at_most', 'at_least']),
  values: z.array(z.union([z.string(), z.number(), z.boolean()])).describe('One value, or the list for "in", or low and high for "between"'),
});
export const Proposal = z.object({
  criteria: z.array(z.object({ ...base, when: ProposedCondition, weight: z.number().describe('Whole number from 5 to 40') })),
  disqualifiers: z.array(z.object({ ...base, when: ProposedCondition })),
  banned_phrases: z.array(z.object({ phrase: z.string(), quote })),
  asks: z.array(z.string()).describe('Questions to put to the founder where the interview is vague or conflicts with the deals'),
});
export type Proposal = z.infer<typeof Proposal>;
export const WrittenSchema = z.object({
  subject: z.string(),
  lines: z.array(z.object({
    say: z.string().describe('One paragraph of the email, plain text'),
    evidence: z.array(z.string()).describe('Ids from the evidence list that back every fact in this paragraph. Empty when it states no fact'),
  })),
});
export const ReviewSchema = z.object({
  lines: z.array(z.object({ line: z.number().describe('Paragraph number, starting at 1'), supported: z.boolean(), why: z.string() })),
});
export const ResearchSchema = z.object({ findings: z.array(z.object({ field: z.string(), value: z.string(), posting: z.number().int(), quote: z.string() })) });

export const OUTPUTS = { proposal: Proposal, draft: WrittenSchema, review: ReviewSchema, research: ResearchSchema } as const;

// ---- Loading
/** The kit's own folder: the one that holds charters/. Found beside the running file, as template/ is. */
export const chartersRoot = () => above('charters');
const cache = new Map<string, Charter>();
export function loadCharter(id: string, root = chartersRoot()): Charter {
  const key = `${root}\0${id}`;
  const had = cache.get(key);
  if (had) return had;
  const path = join(root, 'charters', `${id}.yaml`);
  if (!existsSync(path)) throw new RulesError(`there is no charter for "${id}" in ${join(root, 'charters')}`);
  let raw: unknown;
  try { raw = parse(readFileSync(path, 'utf8')); } catch (error) { throw new RulesError(`charters/${id}.yaml is not readable YAML: ${(error as Error).message}`); }
  const parsed = Charter.safeParse(raw);
  if (!parsed.success) throw new RulesError(`charters/${id}.yaml is not valid:\n${z.prettifyError(parsed.error)}`);
  if (parsed.data.id !== id) throw new RulesError(`charters/${id}.yaml says its id is "${parsed.data.id}"`);
  cache.set(key, parsed.data);
  return parsed.data;
}
export const charterIds = (root = chartersRoot()) => readdirSync(join(root, 'charters')).filter((f) => f.endsWith('.yaml')).map((f) => f.slice(0, -5)).sort();

// ---- Running
export type AgentRun = { at: string; agent: string; version: number; model: string; ms: number; ok: boolean; input_chars: number; output_chars: number };

/** The one place a model is asked anything. It refuses an input the charter does not allow before the model sees it. */
const calls = new WeakMap<object, Map<string, number>>();
/** One more call by this agent inside this run. The run is the object its caller builds once for that run. The call that goes over the charter is refused before the model is asked. */
export function countCall(charter: Charter, run: object): void {
  const perAgent = calls.get(run) ?? new Map<string, number>();
  calls.set(run, perAgent);
  const made = (perAgent.get(charter.id) ?? 0) + 1;
  perAgent.set(charter.id, made);
  if (made > charter.limits.max_calls_per_run) throw new ModelError(`${charter.id} was called ${made} times in one run, and its charter allows ${charter.limits.max_calls_per_run}`);
}

export async function runAgent<T>(a: { charter: Charter; model: Model; system: string; input: Record<string, unknown>; schema: z.ZodType<T>; log?: (r: AgentRun) => void }): Promise<T> {
  const { charter, model } = a;
  for (const key of Object.keys(a.input)) if (!charter.may_read.includes(key)) throw new ModelError(`${charter.id} was handed "${key.slice(0, 60)}", which its charter does not allow`);
  const size = JSON.stringify(a.input).length;
  if (size > charter.limits.max_input_chars) throw new ModelError(`${charter.id} was handed ${size} characters, and its charter allows ${charter.limits.max_input_chars}`);
  const started = Date.now();
  // Characters, not tokens or money, because those are what can be measured on both routes.
  const record = (ok: boolean, out: number) => a.log?.({ at: new Date(started).toISOString(), agent: charter.id, version: charter.version, model: model.label, ms: Date.now() - started, ok, input_chars: size, output_chars: out });
  let answer: T;
  try { answer = await model.ask(a.system, a.input, a.schema); } catch (error) { record(false, 0); throw error; }
  record(true, JSON.stringify(answer ?? null).length);
  return answer;
}

// ---- Checking the charters themselves
export const EvalFile = z.array(z.looseObject({ name: z.string().min(3), kind: z.enum(['must', 'must_not']) })).min(1);
const CODE = /^[A-Z][A-Z_]{3,}$/;

/** One line per problem. Empty means every charter is in order. */
export function lintCharters(root = chartersRoot()): string[] {
  const dir = join(root, 'charters');
  if (!existsSync(dir)) return [`${dir} is missing`];
  // The source when it is here. In the plugin there is only the bundle, and the codes are in that.
  const src = join(root, 'src');
  const code = existsSync(src) ? readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(join(src, f), 'utf8')).join('\n') : readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const problems: string[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort()) {
    let raw: unknown;
    try { raw = parse(readFileSync(join(dir, file), 'utf8')); } catch { problems.push(`${file} is not readable YAML`); continue; }
    const parsed = Charter.safeParse(raw);
    if (!parsed.success) { problems.push(`${file} is not a valid charter: ${z.prettifyError(parsed.error).replace(/\s*\n\s*/g, ' ')}`); continue; }
    const c = parsed.data;
    if (`${c.id}.yaml` !== file) problems.push(`${file} says its id is "${c.id}", so nothing would load it`);
    if (!Object.hasOwn(OUTPUTS, c.output)) problems.push(`${file}: the output "${c.output}" is not one this kit can check. It knows ${Object.keys(OUTPUTS).join(', ')}`);
    for (const r of c.refusals.filter((x) => CODE.test(x))) if (!new RegExp(`['"\`]${r}['"\`]`).test(code)) problems.push(`${file}: the refusal ${r} does not appear in the code, so nothing raises it`);
    const evals = join(dir, c.evals.file);
    if (!existsSync(evals)) { problems.push(`${file}: its eval file ${c.evals.file} is missing`); continue; }
    let cases: z.infer<typeof EvalFile>;
    try { cases = EvalFile.parse(parse(readFileSync(evals, 'utf8'))); } catch { problems.push(`${file}: its eval file ${c.evals.file} is not a list of cases with a name and a kind`); continue; }
    if (cases.length < c.evals.min_cases) problems.push(`${file}: ${c.evals.file} has ${cases.length} cases, and the charter asks for ${c.evals.min_cases}`);
    const never = cases.filter((x) => x.kind === 'must_not').length;
    if (never < c.evals.must_not_cases) problems.push(`${file}: ${c.evals.file} has ${never} cases of kind must_not, and the charter asks for ${c.evals.must_not_cases}`);
  }
  return problems;
}
