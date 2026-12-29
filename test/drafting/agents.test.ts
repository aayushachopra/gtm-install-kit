// The model in these tests is a function that returns what it is told to. Nothing here touches a network.
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { agentReport, agentUsage, everyRun, runAgentEvals } from '../../src/quality/agent-evals.ts';
import { Charter, charterIds, countCall, lintCharters, loadCharter, OUTPUTS, runAgent, type AgentRun } from '../../src/drafting/agents.ts';
import { askModel } from '../../src/setup/compile.ts';
import { evidenceFor, modelWriter } from '../../src/drafting/draft.ts';
import { ModelError, type Model } from '../../src/drafting/model.ts';
import { kitFor, REPO, temp } from '../helpers.ts';

const fake = (answer: unknown, seen: { system: string; input: unknown }[] = []): Model => ({ label: 'fake model', ask: async (system: string, input: unknown) => { seen.push({ system, input }); if (answer instanceof Error) throw answer; return answer as never; } });
const Any = z.object({ ok: z.boolean() });
const charter = (change: Partial<Charter> = {}): Charter => ({ ...loadCharter('reviewer'), ...change });

describe('runAgent', () => {
  it('refuses an input the charter does not allow, before the model is asked', async () => {
    const seen: { system: string; input: unknown }[] = [];
    await expect(runAgent({ charter: charter(), model: fake({ ok: true }, seen), system: 's', input: { paragraphs: [], crm_key: 'x' }, schema: Any })).rejects.toThrow('reviewer was handed "crm_key", which its charter does not allow');
    await expect(runAgent({ charter: charter(), model: fake({ ok: true }, seen), system: 's', input: { paragraphs: [], crm_key: 'x' }, schema: Any })).rejects.toBeInstanceOf(ModelError);
    expect(seen).toEqual([]);
  });
  it('refuses an input larger than the charter allows, before the model is asked', async () => {
    const seen: { system: string; input: unknown }[] = [];
    const small = charter({ limits: { max_input_chars: 50, max_calls_per_run: 1 } });
    await expect(runAgent({ charter: small, model: fake({ ok: true }, seen), system: 's', input: { paragraphs: 'x'.repeat(60) }, schema: Any })).rejects.toThrow(/reviewer was handed 77 characters, and its charter allows 50/);
    expect(seen).toEqual([]);
  });
  it('refuses the call that goes over max_calls_per_run, and counts each agent and each run apart', () => {
    const one = charter();
    const three = charter({ id: 'writer', limits: { max_input_chars: 50, max_calls_per_run: 3 } });
    const run = {};
    countCall(one, run);
    expect(() => countCall(one, run)).toThrow(new ModelError('reviewer was called 2 times in one run, and its charter allows 1'));
    countCall(three, run); countCall(three, run); countCall(three, run);
    expect(() => countCall(three, run)).toThrow(/writer was called 4 times in one run, and its charter allows 3/);
    expect(() => countCall(one, {})).not.toThrow();
  });
  it('the writer, the reviewer, the compiler and the researcher each refuse a second call inside one run', async () => {
    const { kit } = kitFor('fieldnote');
    const model = fake({ subject: 's', lines: [] }, []);
    const brief = { customer: kit.customer(), play: kit.customer().plays[0]!, company: { id: '1', name: 'Co', domain: 'co.example', facts: {}, provenance: {}, contacts: [], notes: [], doNotContact: false }, contact: { id: 'c', name: 'A B', title: 'T', email: 'a@co.example', doNotContact: false }, signal: { id: 's1', type: kit.customer().plays[0]!.signal, domain: 'co.example', source: 'test', seen_at: new Date().toISOString(), detail: 'd' } };
    const writer = modelWriter(model);
    await writer.write(brief as never);
    expect(() => writer.write(brief as never)).toThrow(/writer was called 2 times in one run/);
    const written = { subject: 's', lines: [{ say: 'Hello', evidence: [] }] };
    await modelWriter(fake({ lines: [{ n: 1, supported: true, why: '' }] }, [])).review!(written as never, {});
    await expect(modelWriter(fake({ lines: [] }, [])).review!(written as never, {})).rejects.toThrow(/reviewer was called 2 times in one run/);
    const deals: never[] = [];
    await askModel(fake({ criteria: [], disqualifiers: [], banned_phrases: [], asks: [] }, []), 'x', deals).catch(() => undefined);
    expect(() => askModel(fake({}, []), 'x', deals)).toThrow(/compiler was called 2 times in one run/);
  });
  it('hands the model the system text and the input as they are, and returns its answer', async () => {
    const seen: { system: string; input: unknown }[] = [];
    expect(await runAgent({ charter: charter(), model: fake({ ok: true }, seen), system: 'the prompt', input: { paragraphs: [1] }, schema: Any })).toEqual({ ok: true });
    expect(seen).toEqual([{ system: 'the prompt', input: { paragraphs: [1] } }]);
  });
  it('logs a call that worked and a call that failed, with sizes and no text', async () => {
    const log: AgentRun[] = [];
    await runAgent({ charter: charter(), model: fake({ ok: true }), system: 's', input: { paragraphs: ['secret words'] }, schema: Any, log: (r) => log.push(r) });
    await expect(runAgent({ charter: charter(), model: fake(new ModelError('no answer')), system: 's', input: { paragraphs: [] }, schema: Any, log: (r) => log.push(r) })).rejects.toThrow('no answer');
    expect(log).toMatchObject([{ agent: 'reviewer', version: 1, model: 'fake model', ok: true, input_chars: 31, output_chars: 11 }, { agent: 'reviewer', ok: false, input_chars: 17, output_chars: 0 }]);
    expect(JSON.stringify(log)).not.toContain('secret');
    expect(Object.keys(log[0]!).sort()).toEqual(['agent', 'at', 'input_chars', 'model', 'ms', 'ok', 'output_chars', 'version']);
  });
  it('does not log a call it refused, because none was made', async () => {
    const log: AgentRun[] = [];
    await expect(runAgent({ charter: charter(), model: fake({ ok: true }), system: 's', input: { other: 1 }, schema: Any, log: (r) => log.push(r) })).rejects.toThrow();
    expect(log).toEqual([]);
  });
});

describe('the four charters', () => {
  it('are in order', () => { expect(charterIds()).toEqual(['compiler', 'researcher', 'reviewer', 'writer']); expect(lintCharters(REPO)).toEqual([]); });
  it('give no agent a tool, and none can be added', () => {
    for (const id of charterIds()) expect(loadCharter(id).tools).toEqual([]);
    expect(Charter.safeParse({ ...loadCharter('writer'), tools: ['web_search'] }).success).toBe(false);
    expect(Charter.safeParse({ ...loadCharter('writer'), anything_else: true }).success).toBe(false);
  });
  it('name an output this kit can check', () => { for (const id of charterIds()) expect(Object.keys(OUTPUTS)).toContain(loadCharter(id).output); });
  it('the three calls the kit already made hand over only what their charters allow', async () => {
    const seen: { system: string; input: unknown }[] = [];
    const { kit, signal } = kitFor(); const c = kit.customer(); const company = (await kit.crm.findCompany('cedarwater.example'))!;
    const brief = { customer: c, play: c.plays[0]!, company, contact: company.contacts[0]!, signal: signal('F01') };
    const writer = modelWriter(fake({ subject: 'Hi', lines: [{ say: 'Hello', evidence: [] }] }, seen));
    await writer.write(brief);
    await modelWriter(fake({ lines: [{ line: 1, supported: true, why: '' }] }, seen)).review!({ subject: 'Hi', lines: [{ say: 'Hello', evidence: ['signal'] }] }, evidenceFor(brief));
    await askModel(fake({ criteria: [], disqualifiers: [], banned_phrases: [], asks: [] }, seen), c.interview, c.deals);
    expect(seen.map((s) => Object.keys(s.input as object))).toEqual([['play', 'to', 'company', 'signal_id', 'evidence'], ['paragraphs'], ['interview', 'columns', 'deals']]);
    expect(seen.map((s) => Object.keys(s.input as object))).toEqual(['writer', 'reviewer', 'compiler'].map((id) => loadCharter(id).may_read));
    // The writer is never handed an email address.
    expect(JSON.stringify(seen[0]!.input)).not.toContain(company.contacts[0]!.email);
  });
});

describe('checking the charters', () => {
  const root = () => {
    const dir = temp('gtm-charters-');
    cpSync(join(REPO, 'charters'), join(dir, 'charters'), { recursive: true });
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src/codes.ts'), readdirSync(join(REPO, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(join(REPO, 'src', f), 'utf8')).join('\n'));
    return dir;
  };
  const edit = (dir: string, file: string, change: (text: string) => string) => writeFileSync(join(dir, 'charters', file), change(readFileSync(join(dir, 'charters', file), 'utf8')));
  const problems = (file: string, change: (text: string) => string) => { const dir = root(); edit(dir, file, change); return lintCharters(dir); };
  it('passes a clean copy', () => expect(lintCharters(root())).toEqual([]));
  it('a file that is not YAML', () => expect(problems('writer.yaml', () => 'id: [')).toEqual(['writer.yaml is not readable YAML']));
  it('a file that is not a charter', () => expect(problems('writer.yaml', (t) => t.replace('tools: []', 'tools: [ web_search ]'))[0]).toMatch(/^writer\.yaml is not a valid charter: /));
  it('an id that does not match the file name', () => expect(problems('writer.yaml', (t) => t.replace('id: writer', 'id: author'))).toEqual(['writer.yaml says its id is "author", so nothing would load it']));
  it('an output the kit cannot check', () => expect(problems('writer.yaml', (t) => t.replace('output: draft', 'output: essay'))).toEqual(['writer.yaml: the output "essay" is not one this kit can check. It knows proposal, draft, review, research']));
  it('a refusal code that nothing raises', () => expect(problems('reviewer.yaml', (t) => t.replace('  - WEAK_EVIDENCE', '  - MADE_UP_CODE'))).toEqual(['reviewer.yaml: the refusal MADE_UP_CODE does not appear in the code, so nothing raises it']));
  it('a missing eval file', () => expect(problems('reviewer.yaml', (t) => t.replace('evals/reviewer.yaml', 'evals/gone.yaml'))).toEqual(['reviewer.yaml: its eval file evals/gone.yaml is missing']));
  it('an eval file that is not a list of cases', () => expect(problems('evals/reviewer.yaml', () => 'cases: none')).toEqual(['reviewer.yaml: its eval file evals/reviewer.yaml is not a list of cases with a name and a kind']));
  it('too few cases', () => expect(problems('reviewer.yaml', (t) => t.replace('min_cases: 10', 'min_cases: 40'))).toEqual(['reviewer.yaml: evals/reviewer.yaml has 10 cases, and the charter asks for 40']));
  it('too few cases where the behavior must not happen', () => expect(problems('researcher.yaml', (t) => t.replace('must_not_cases: 8', 'must_not_cases: 12'))).toEqual(['researcher.yaml: evals/researcher.yaml has 9 cases of kind must_not, and the charter asks for 12']));
  it('a charter may not ask for fewer than eight cases, or fewer than three that must not happen', () => {
    expect(Charter.safeParse({ ...loadCharter('writer'), evals: { file: 'x', min_cases: 7, must_not_cases: 3 } }).success).toBe(false);
    expect(Charter.safeParse({ ...loadCharter('writer'), evals: { file: 'x', min_cases: 8, must_not_cases: 2 } }).success).toBe(false);
  });
});

describe('agent tests', () => {
  it('grade with code: a researcher that answers nothing passes only the cases where nothing should come back', async () => {
    const results = await runAgentEvals('researcher', fake({ findings: [] }), 2);
    expect(results).toHaveLength(17);
    expect(results.filter((r) => r.passed === r.runs).map((r) => r.kind)).toEqual(Array(9).fill('must_not'));
    expect(everyRun(results)).toBe('9 of 17 cases passed every run');
    const page = agentReport('researcher', 'fake model', '2026-12-28', results);
    expect(page).toContain('9 of 17 cases passed every run'); expect(page).toContain('Model: fake model. Date: 2026-12-28.');
    expect(page.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Case') && !l.startsWith('|---'))).toHaveLength(17);
  });
  it('a reviewer that supports everything fails every case that holds a weak paragraph', async () => {
    const all = { label: 'fake', ask: async (_s: string, input: unknown) => ({ lines: (input as { paragraphs: { line: number }[] }).paragraphs.map((p) => ({ line: p.line, supported: true, why: '' })) }) as never };
    const results = await runAgentEvals('reviewer', all, 1);
    expect(results.map((r) => [r.kind, r.passed])).toEqual([...Array(5).fill(['must', 0]), ...Array(5).fill(['must_not', 1])]);
  });
  it('a model that never answers is an error, not a score', async () => {
    await expect(runAgentEvals('researcher', fake(new ModelError('offline')), 2)).rejects.toThrow('the model never answered "a tool named outright", so nothing was recorded');
  });
  it('only the eval command writes a results page', () => {
    const files = readdirSync(join(REPO, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    expect(files.filter((f) => /evals\/results/.test(readFileSync(join(REPO, 'src', f), 'utf8')))).toEqual(['cli.ts']);
  });
  it('usage is summed for each agent from the log', () => {
    const line = (agent: string, ok: boolean, ms: number) => JSON.stringify({ at: 'x', agent, version: 1, model: 'm', ms, ok, input_chars: 100, output_chars: 10 });
    expect(agentUsage([line('writer', true, 900), line('writer', false, 100), line('writer', true, 500), line('reviewer', true, 300), 'not json', ''].join('\n'))).toEqual([
      { agent: 'reviewer', calls: 1, failures: 0, input_chars: 100, output_chars: 10, median_ms: 300 },
      { agent: 'writer', calls: 3, failures: 1, input_chars: 300, output_chars: 30, median_ms: 500 },
    ]);
  });
});
