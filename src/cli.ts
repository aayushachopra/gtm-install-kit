#!/usr/bin/env node
// The gtm command. Each command is a few lines that call the engine.
import { execFile } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve as resolvePath } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { parse, parseDocument, visit, YAMLParseError, type Scalar } from 'yaml';
import { agentReport, agentUsage, everyRun, isAgent, runAgentEvals } from './quality/agent-evals.ts';
import { charterIds, chartersRoot, lintCharters, loadCharter, type AgentRun } from './drafting/agents.ts';
import { compile, decideRule } from './setup/compile.ts';
import { connectCrm } from './crm/index.ts';
import { CrmError } from './crm/types.ts';
import { modelWriter, templateWriter, type Writer } from './drafting/draft.ts';
import { approve } from './workflow/approval.ts';
import { resolve } from './workflow/execute.ts';
import { openKit, type Decision, type Kit } from './workflow/kit.ts';
import { setPaused } from './workflow/pause.ts';
import { pending } from './workflow/queue.ts';
import { askPermission, runSignal } from './workflow/run.ts';
import { explain, explainTechnical } from './workflow/story.ts';
import { loadCriteria, signatureLine, signCriteria } from './setup/criteria.ts';
import { consistency, coverage, modelReport, runEvals, runModelEvals } from './quality/evals.ts';
import { accept, doctor, installLog, installsReport, unreadableFiles, type Check } from './setup/handoff.ts';
import { guidedServer, loadStage } from './setup/guided.ts';
import { insights, whatIf } from './quality/insights.ts';
import { enterShadow, goLive, noGo, rollback } from './setup/golive.ts';
import { startMcp } from './mcp.ts';
import { checklistText, gather, MODE_SAYS, statusText, status } from './setup/status.ts';
import { claudeApi, claudeCode, ModelError, type Model } from './drafting/model.ts';
import { support, supportText } from './setup/patterns.ts';
import { above, customersDir, DEFAULT_MODEL, listCustomers, loadCustomer, parseSignal, RulesError, sampleSignals, Signal, type Condition, type Customer } from './fit/rules.ts';
import { Store, StoreError } from './workflow/store.ts';
import { grade, plant, progress } from './setup/shadow.ts';
import { BELONGS, CAUSES, closeMisfire, reportMisfire, saveGolden } from './quality/misfire.ts';
import { pull } from './news/pull.ts';
import { acceptFact, openProposals, rejectFact, proposalLine, research } from './news/research.ts';
import { connectSources } from './news/sources/index.ts';
import { SourceError } from './news/sources/types.ts';
import { PROVIDERS, type Provider } from './news/sources/jobboards.ts';
import { verifyApollo, verifyHubSpot, verifyJobBoards, verifySalesforce } from './setup/verify.ts';
import { HubSpotCrm } from './crm/hubspot.ts';
import type { SalesforceCrm } from './crm/salesforce.ts';
import { startWeb } from './screens/web.ts';

const HELP = `gtm <command> <customer>

  demo                          See it work with made-up companies. Needs no keys
  demo --guided                 The same, as a seven-step walkthrough. Works offline
  init <customer>               Create a customer folder
  compile <customer>            Propose rules from closed deals and the interview
  confirm <customer>            Accept, edit or reject each proposed rule (--criteria signs the acceptance criteria)
  doctor <customer>             Check that everything is ready, with a fix for each problem (--connections for those alone)
  verify <customer>             Prove HubSpot on a test account: one read and one task (--create-marker-property)
                                --source salesforce does the same on a sandbox or a Developer Edition org
                                --source apollo asks Apollo one question instead. It costs a credit
                                --source jobs reads job boards. No key (--board greenhouse:TOKEN, lever:TOKEN, lever_eu:TOKEN or ashby:TOKEN)
  pull <customer>               Look for news on the accounts in watch.yaml
  research <customer>           Read job postings for facts the CRM is missing, and propose them (needs --writer claude-code or api)
  fact accept <customer> <id>   A person accepts a proposed fact (--by NAME)
  fact reject <customer> <id>   A person rejects one (--by NAME --reason TEXT)
  run <customer> --signal FILE  Run one signal (--samples runs the sample signals)
  serve                         Open the approval page and accept signed signals
  explain <customer> <run>      Tell the story of one run (--technical adds codes and hashes)
  misfire <customer> <run>      Turn a wrong decision into a test. --by --what --cause --belongs (--expect CODE)
  misfire close <customer> <id> --by NAME --fix TEXT. Only works once the test passes
  golden <customer> <run>       Keep a graded shadow draft as a test
  insights <customer>           What the record shows so far
  eval <customer>               Test the agent against its charter (--model claude-code --runs 3)
                                --coverage shows the test behind every rule
  status <customer>             Where this install stands, and what to do next (--checklist prints the sign-off page)
  accept <customer>             Run every check and write the handoff papers
  mode <customer>               Sample, shadow or live
  shadow <customer> --by NAME   Start shadow: it reads and drafts, and nothing can be written. --plant adds bad drafts
  grade <customer> <run>        --by NAME --as send_as_is|would_edit|wrong_account|wrong_facts --why TEXT
  go-live | no-go | rollback <customer>   --by NAME (--why TEXT)
  pause | resume <customer>     Stop or restart everything (--by NAME --reason TEXT)
  resolve <customer> <run>      Look for a CRM entry that may or may not have been written
  install-log start|step|problem|stop|report <customer> [text] (--stage 1 to 6)
  agents                        List each agent's charter, and check them
  agents eval <agent>           Test one agent on its cases (--model claude-code|api --runs 3)
  agents usage <customer>       What each agent has been asked, from the log
  mcp                           Start the MCP server for Claude

  --writer template|claude-code|api   Who writes drafts and proposals (default: template)`;

const say = (text = '') => console.log(text);
const fail = (text: string): never => { throw new RulesError(text); };

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: {
    root: { type: 'string' }, signal: { type: 'string' }, samples: { type: 'boolean' }, writer: { type: 'string', default: 'template' }, model: { type: 'string' }, runs: { type: 'string', default: '3' },
    by: { type: 'string', default: '' }, reason: { type: 'string', default: '' }, accept: { type: 'string', multiple: true }, reject: { type: 'string', multiple: true }, edit: { type: 'string' }, all: { type: 'boolean' }, criteria: { type: 'boolean' }, coverage: { type: 'boolean' }, connections: { type: 'boolean' }, checklist: { type: 'boolean' }, plant: { type: 'boolean' }, as: { type: 'string', default: '' }, why: { type: 'string', default: '' }, critical: { type: 'string', default: '' },
    what: { type: 'string', default: '' }, cause: { type: 'string', default: '' }, belongs: { type: 'string', default: '' }, expect: { type: 'string', default: '' }, fix: { type: 'string', default: '' }, technical: { type: 'boolean' },
    source: { type: 'string' }, board: { type: 'string', multiple: true }, 'create-marker-property': { type: 'boolean' }, stage: { type: 'string' },
    auto: { type: 'boolean' }, guided: { type: 'boolean' }, private: { type: 'string' }, 'no-open': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  const [command = 'help', id = '', ...rest] = positionals;
  const root = resolvePath(v.root ?? process.env['GTM_ROOT'] ?? process.cwd());
  if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));

  const modelFor = (kind: string, name: string): Model => kind === 'api' ? claudeApi(name) : kind === 'claude-code' ? claudeCode(name) : fail(`"${kind}" is not a model route. Use claude-code or api`);
  // One line for each model call, kept beside the customer's history. It holds sizes and times, never the text.
  const agentLog = (customer: Customer) => (r: AgentRun) => { mkdirSync(join(customer.dir, '.state'), { recursive: true }); appendFileSync(join(customer.dir, '.state', 'agent-runs.jsonl'), `${JSON.stringify(r)}\n`); };
  const writerFor = (customer: Customer): Writer => v.writer === 'template' ? templateWriter : modelWriter(modelFor(v.writer, customer.config.model), agentLog(customer));
  const open = (name: string) => openKit(root, name, writerFor(loadCustomer(root, name)));
  const tryCrm = (customer: Customer) => { try { return connectCrm(customer); } catch (e) { if (e instanceof CrmError) return e; throw e; } };
  const print = (checks: Check[]) => { for (const c of checks) say(`${c.ok ? 'OK  ' : 'FIX '} ${c.name}: ${c.detail}`); if (checks.some((c) => !c.ok)) process.exitCode = 1; };
  const story = async (kit: Kit, signal: Parameters<typeof runSignal>[1]) => {
    const r = await runSignal(kit, signal);
    say(r.ok ? `WAITING     ${signal.domain}: draft ready for a person (run ${r.runId})` : `${(r.result === 'skipped' ? 'LEFT ALONE' : 'BLOCKED').padEnd(11)} ${signal.domain}: ${r.detail}`);
  };

  const done = (d: Decision) => { if (!d.ok) fail(`Refused: ${d.detail}`); say(d.detail); };
  // A file a person wrote that cannot be read stops the command with one line that names it, before anything runs on half of the files.
  const readable = async (c: Customer): Promise<Customer> => { const bad = await unreadableFiles(c); if (bad.length) fail(bad.join('\n')); return c; };

  switch (command) {
    case 'init': {
      if (!/^[a-z0-9-]+$/.test(id)) fail('give the customer a short name, using a-z, 0-9 and dashes');
      const to = join(customersDir(root), id);
      if (existsSync(to)) fail(`${to} already exists`);
      cpSync(join(above('template'), 'template'), to, { recursive: true });
      return say(`Created ${to}\nNext: fill in customer.yaml and acceptance-criteria.yaml with the customer. At any point, gtm status ${id} says what comes next`);
    }
    case 'compile': {
      const c = loadCustomer(root, id);
      const r = await compile(root, id, v.writer === 'template' ? null : modelFor(v.writer, c.config.model), agentLog(c));
      say(`Read ${c.deals.length} closed deals and the interview. Proposed from ${r.from}.\n`);
      for (const { rule } of loadCustomer(root, id).all.filter((a) => a.file === 'icp.yaml' && r.added.includes(a.rule.id))) say(`  ${rule.plain}\n      ${supportText(support((rule as unknown as { when: Condition }).when, c.deals))}`);
      for (const x of r.refused) say(`  REFUSED ${x}`);
      return say(`\n${r.added.length} rules proposed. None is in use yet.\nRead customers/${id}/handoff/rules-report.md, then run: gtm confirm ${id}`);
    }
    case 'confirm': {
      if (v.criteria) {
        const c = v.by ? signCriteria(root, id, v.by, new Date()) : loadCriteria(loadCustomer(root, id).dir) ?? fail('acceptance-criteria.yaml is missing');
        const signature = signatureLine(loadCustomer(root, id), c);
        say(`Must never happen:\n${c.critical_errors.map((e) => `  ${e.plain}`).join('\n')}\nThe agent may read: ${c.entitlements.reads.join(', ')}\nWith a person's approval: ${c.entitlements.writes_with_approval.join(', ') || 'nothing'}\nNever: ${c.entitlements.never.join(', ')}\nBack to shadow if: ${c.rollback_trigger}`);
        if (c.status === 'confirmed' && !signature.ok) process.exitCode = 1;
        return say(c.status === 'confirmed' ? signature.detail : `Not signed. To sign: gtm confirm ${id} --criteria --by NAME`);
      }
      const c = loadCustomer(root, id);
      const decide = (rule: string, status: 'confirmed' | 'rejected', change?: Record<string, unknown>) => { decideRule(root, id, rule, status, v.by, new Date(), change); say(`${status}: ${rule}`); };
      const change = (parts: string[]) => Object.fromEntries(parts.map((p) => { const at = p.indexOf('='); if (at < 1) fail('write changes as key=value, such as weight=20'); return [p.slice(0, at), parse(p.slice(at + 1))]; }));
      if (v.edit) return decide(v.edit, 'confirmed', change(rest));
      if (v.accept || v.reject || v.all) {
        const rejected = new Set(v.reject ?? []);
        for (const r of rejected) decide(r, 'rejected');
        for (const r of v.all ? c.all.filter((a) => a.rule.status === 'proposed' && !rejected.has(a.rule.id)).map((a) => a.rule.id) : v.accept ?? []) decide(r, 'confirmed');
        return;
      }
      const io = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const by = v.by || await io.question(`Who is deciding? (${c.config.approvers.map((a) => a.name).join(', ')}) `);
        for (const { rule, kind } of c.all.filter((a) => a.rule.status === 'proposed')) {
          say(`\n${rule.plain}   [${kind}: ${rule.id}]`);
          if ('when' in rule) say(`  Deals: ${supportText(support(rule.when as Condition, c.deals))}`);
          for (const s of rule.sources) say(`  Source: ${'quote' in s ? `"${s.quote}"` : 'deal' in s ? `deal ${s.deal}` : s.decision}`);
          const a = (await io.question('  (a)ccept, (e)dit, (r)eject, (s)kip? ')).trim().toLowerCase();
          if (a === 'e') { const text = await io.question('  Change, such as weight=20: '); decideRule(root, id, rule.id, 'confirmed', by, new Date(), change([text])); }
          else if (a === 'a' || a === 'r') decideRule(root, id, rule.id, a === 'a' ? 'confirmed' : 'rejected', by, new Date());
        }
      } finally { io.close(); }
      return;
    }
    case 'doctor': { const c = loadCustomer(root, id); const store = new Store(join(c.dir, '.state', 'kit.db')); try { return print((await doctor(c, tryCrm(c), connectSources(c, store, () => new Date()))).filter((x) => x.connection || !v.connections)); } finally { store.close(); } }
    case 'verify': {
      const c = loadCustomer(root, id);
      // With no --source, the CRM this customer is set up for.
      const source = v.source ?? (c.config.crm.adapter === 'salesforce' ? 'salesforce' : 'hubspot');
      if (source !== 'hubspot' && source !== 'salesforce' && source !== 'apollo' && source !== 'jobs') fail('--source must be hubspot, salesforce, apollo or jobs');
      if (source === 'jobs') {
        // With no --board, the three vendors' own boards are read. They are public and belong to no customer.
        const boards = (v.board ?? ['greenhouse:greenhouse', 'lever:leverdemo', 'ashby:Ashby']).map((b) => {
          const at = b.indexOf(':'); const provider = b.slice(0, at) as Provider; const token = b.slice(at + 1);
          if (!PROVIDERS.includes(provider) || !/^[A-Za-z0-9._-]{1,100}$/.test(token)) fail(`"${b}" is not a board. Write it as provider:token, where the provider is one of ${PROVIDERS.join(', ')}`);
          return { provider, token };
        });
        return await verifyJobBoards(c, boards, new Date(), say);
      }
      if ((source === 'hubspot' || source === 'salesforce') && c.config.crm.adapter !== source) fail(`${c.config.name} is not set up for ${source === 'hubspot' ? 'HubSpot' : 'Salesforce'}, so there is nothing to verify. Set crm.adapter to ${source} in customer.yaml first`);
      if (source === 'salesforce') return await verifySalesforce(c, connectCrm(c) as SalesforceCrm, { now: new Date(), say });
      const store = new Store(join(c.dir, '.state', 'kit.db'));
      try {
        const sources = connectSources(c, store, () => new Date());
        if (source === 'apollo') return await verifyApollo(c, sources.data, new Date(), say);
        return await verifyHubSpot(c, connectCrm(c) as HubSpotCrm, sources.marketing, { now: new Date(), createMarker: v['create-marker-property'] ?? false, say });
      } finally { store.close(); }
    }
    case 'pull': {
      const p = await pull(open(id));
      say(`Looked at ${p.watched} accounts. ${p.ran.length} new, ${p.seen.length} already seen.`);
      for (const { signal, outcome: r } of p.ran) say(`${(r.ok ? 'WAITING' : r.result === 'skipped' ? 'LEFT ALONE' : 'BLOCKED').padEnd(11)} ${signal.detail}${r.ok ? '' : `: ${r.detail}`}`);
      if (p.quiet.length) say(`No matching job posting found for ${p.quiet.join(', ')}. That does not mean they are not hiring.`);
      for (const x of p.problems) say(`PROBLEM     ${x}`);
      if (p.ended) say(`Ended early: ${p.ended}.`);
      return;
    }
    case 'research': {
      const kit = open(id); const c = kit.customer();
      if (v.writer === 'template') fail('research needs a model. Add --writer claude-code or --writer api');
      const r = await research(kit, modelFor(v.writer, c.config.model), agentLog(c));
      for (const p of r.proposals) say(proposalLine(p));
      for (const x of r.refused) say(`REFUSED     ${x.code}  ${x.detail}`);
      for (const x of r.skipped) say(`SKIPPED     ${x}`);
      const open_ = openProposals(kit).length;
      return say(`\n${r.proposals.length} proposed, ${r.refused.length} refused, ${r.skipped.length} skipped. ${open_ ? `${open_} waiting for a person: gtm fact accept ${id} <id> --by NAME, or gtm fact reject ${id} <id> --by NAME --reason TEXT` : 'Nothing is waiting for a person'}`);
    }
    case 'fact': {
      const [customer = '', proposal = ''] = rest;
      if (id !== 'accept' && id !== 'reject') fail('use: gtm fact accept <customer> <proposal> --by NAME, or gtm fact reject <customer> <proposal> --by NAME --reason TEXT');
      if (!proposal) fail('add the proposal id. "gtm research" prints it');
      const kit = open(customer);
      return done(id === 'accept' ? acceptFact(kit, proposal, v.by) : rejectFact(kit, proposal, v.by, v.reason));
    }
    case 'agents': {
      if (id === 'eval') {
        const agent = rest[0] ?? ''; const runs = Number(v.runs);
        if (!isAgent(agent)) fail(`"${agent}" is not an agent. Use one of ${charterIds().join(', ')}`);
        if (!Number.isInteger(runs) || runs < 1 || runs > 10) fail('--runs must be from 1 to 10');
        const model = modelFor(v.model ?? fail('add --model claude-code or --model api'), DEFAULT_MODEL);
        const results = await runAgentEvals(agent as Parameters<typeof runAgentEvals>[0], model, runs);
        for (const r of results) say(`${`${r.passed}/${r.runs}`.padEnd(7)} ${r.name}${r.notes.length ? `\n        ${r.notes.join('\n        ')}` : ''}`);
        mkdirSync(join(chartersRoot(), 'charters/evals/results'), { recursive: true });
        writeFileSync(join(chartersRoot(), 'charters/evals/results', `${agent}.md`), agentReport(agent as Parameters<typeof agentReport>[0], model.label, new Date().toISOString().slice(0, 10), results));
        return say(`\n${everyRun(results)}\nSaved to charters/evals/results/${agent}.md`);
      }
      if (id === 'usage') {
        const c = loadCustomer(root, rest[0] ?? fail('add the customer')); const path = join(c.dir, '.state', 'agent-runs.jsonl');
        const rows = existsSync(path) ? agentUsage(readFileSync(path, 'utf8')) : [];
        if (!rows.length) return say('No agent has been asked anything for this customer yet.');
        for (const u of rows) say(`${u.agent.padEnd(11)} ${u.calls} ${u.calls === 1 ? 'call' : 'calls'}, ${u.failures} failed, ${u.input_chars} characters in, ${u.output_chars} out, usually ${u.median_ms} ms`);
        return;
      }
      if (id) fail('use: gtm agents, gtm agents eval <agent>, or gtm agents usage <customer>');
      for (const name of charterIds()) {
        try { const c = loadCharter(name); say(`${c.id} (version ${c.version})\n    ${c.purpose}\n    May read: ${c.may_read.join(', ')}. Tools: none.\n    Then: ${c.hands_to}\n`); } catch (e) { if (!(e instanceof RulesError)) throw e; }
      }
      const problems = lintCharters();
      for (const x of problems) say(`FIX  ${x}`);
      say(problems.length ? `${problems.length} ${problems.length === 1 ? 'problem' : 'problems'} to fix` : `${charterIds().length} charters, all in order`);
      if (problems.length) process.exitCode = 1;
      return;
    }
    case 'run': {
      const kit = open(id);
      await readable(kit.customer());
      if (v.samples) { for (const s of sampleSignals(kit.customer(), kit.now())) await story(kit, s); }
      else { const file = v.signal ?? fail('add --signal FILE, or --samples'); await story(kit, readSignalFile(findSignalFile(file, [process.env['INIT_CWD'], process.cwd(), root, kit.customer().dir]))); }
      return say(`\n${pending(kit).length} waiting for a person. See them with: gtm serve`);
    }
    case 'serve': { await startWeb(() => listCustomers(root), open, id); return; }
    case 'explain': { const run = rest[0] ?? fail('add the run id'); return say((v.technical ? explainTechnical : explain)(open(id), run)); }
    case 'misfire': {
      if (id === 'close') { const [customer = '', which = ''] = rest; const m = await closeMisfire(open(customer), which, v.by, v.fix); return say(`Closed ${m.id}. Its test now ends as "${m.caught_as}".`); }
      const run = rest[0] ?? fail('add the run id');
      let { cause, belongs } = v;
      if ((!cause || !belongs) && process.stdin.isTTY) {
        const io = createInterface({ input: process.stdin, output: process.stdout });
        try {
          cause ||= (await io.question(`What caused it? (${Object.entries(CAUSES).map(([k, t]) => `${k}: ${t.toLowerCase()}`).join(', ')}) `)).trim();
          belongs ||= (await io.question(`Where does the fix belong? (${Object.entries(BELONGS).map(([k, t]) => `${k}: ${t.toLowerCase()}`).join(', ')}) `)).trim();
        } finally { io.close(); }
      }
      const m = await reportMisfire(open(id), root, run, { by: v.by, what: v.what, cause, belongs, expect: v.expect });
      return say(`Saved as ${m.id}. Its test fails today, as it should. It wants "${m.expect}".\nFix a rule or a check, then run: gtm misfire close ${id} ${m.id} --by NAME --fix "what changed"`);
    }
    case 'golden': { const { made, passes } = await saveGolden(open(id), rest[0] ?? fail('add the run id')); return say(`Saved as evals/golden/${made.id}.yaml. ${passes ? 'It passes today.' : 'It fails today, because the agent would still do this. Fix a rule or a check.'}`); }
    case 'insights': {
      const kit = open(id); const i = insights(kit);
      say(`Decisions: ${i.decisions} (${i.approved} approved, ${i.rejected} rejected, ${i.edited} edited first)`);
      if (i.decisions) say(`Made without the founder: ${i.decisions - i.byFounder} of ${i.decisions}. Typical wait: ${i.medianHours!.toFixed(1)} hours`);
      if (i.stops.length) say(`Why accounts were left alone: ${i.stops.map((s) => `${s.code.toLowerCase().replace(/_/g, ' ')} ${s.count}`).join(', ')}`);
      for (const q of i.questions) say(`Find out "${q.ask}" for: ${q.accounts.join(', ')}`);
      for (const p of i.plays.filter((x) => x.decided)) say(`${p.play}: ${p.unchanged} of ${p.decided} approved unchanged, ${p.edited} after an edit, ${p.decided - p.unchanged - p.edited} rejected${p.rejected.length ? ` (${p.rejected.map((r) => `${r.reason.toLowerCase()} ${r.count}`).join(', ')})` : ''}`);
      if (i.rushed) say(i.rushed);
      for (const s of i.suggestions) say(s);
      say(`\nIf the bar moved (now ${kit.customer().work_at}), on closed deals only:`);
      for (const w of whatIf(kit)) say(`  ${w.bar}: works ${w.wins} of the wins and ${w.losses} of the losses`);
      return;
    }
    case 'eval': {
      const c = await readable(loadCustomer(root, id));
      if (v.model) {
        const model = modelFor(v.model, c.config.model); const runs = Number(v.runs);
        if (!Number.isInteger(runs) || runs < 1 || runs > 20) fail('--runs must be from 1 to 20');
        const results = await runModelEvals(c, model, runs);
        for (const r of results) say(`${`${r.passed}/${r.runs}`.padEnd(7)} ${r.name}${r.notes.length ? `\n        ${r.notes.join('\n        ')}` : ''}`);
        const date = new Date().toISOString().slice(0, 10);
        writeFileSync(join(c.dir, 'evals/model-results.md'), modelReport(c.config.name, model.label, date, results));
        const k = consistency(results); say(`\n${k.passed} of ${k.runs} runs passed. ${k.always} of ${k.cases} cases passed every run.`);
        return say(`\nSaved to customers/${id}/evals/model-results.md`);
      }
      const { shared, own } = await runEvals(c); const all = [...shared, ...own];
      if (v.coverage) {
        const rows = coverage(c, all); const gaps = rows.filter((r) => !r.cases.length);
        for (const r of rows) say(`${r.cases.length ? 'ok ' : 'GAP'}  ${r.id.padEnd(22)} ${r.cases.length ? r.cases.join(' | ') : `no passing test: ${r.plain}`}`);
        say(`\n${rows.length - gaps.length} of ${rows.length} rules and critical errors have a passing test`);
        if (gaps.length) process.exitCode = 1;
        return;
      }
      for (const r of all) say(`${r.pass ? 'pass' : 'FAIL'}  ${r.name}${r.pass ? '' : ` (got ${r.got})`}`);
      say(`\n${all.filter((r) => r.pass).length} of ${all.length} passed for ${c.config.name}`);
      if (all.some((r) => !r.pass)) process.exitCode = 1;
      return;
    }
    case 'status': {
      const kit = open(id); await readable(kit.customer()); const s = status(kit, await gather(kit), root);
      return say(v.checklist ? checklistText(s, kit, new Date()) : statusText(s));
    }
    case 'mode': return say(MODE_SAYS[open(id).store.mode().mode]);
    case 'shadow': {
      const kit = open(id);
      if (v.plant) return done(await plant(kit));
      if (v.by) return done(enterShadow(kit, v.by, await gather(kit), root));
      const p = progress(kit);
      return say(`${MODE_SAYS[kit.store.mode().mode]}\n${p.graded} drafts graded by ${p.graders.join(', ') || 'nobody'}. As is ${p.counts.send_as_is}, edit ${p.counts.would_edit}, wrong account ${p.counts.wrong_account}, wrong facts ${p.counts.wrong_facts}.${p.reviewers.filter((r) => r.seen).map((r) => `\n${r.name} caught ${r.caught} of ${r.seen} planted drafts.`).join('')}`);
    }
    case 'grade': return done(grade(open(id), rest[0] ?? fail('add the run id'), v.by, v.as, v.why, v.critical));
    case 'go-live': { const kit = open(id); return done(goLive(kit, v.by, await gather(kit))); }
    case 'no-go': return done(noGo(open(id), v.by, v.why));
    case 'rollback': return done(rollback(open(id), v.by, v.why));
    case 'accept': {
      const c = await readable(loadCustomer(root, id));
      const store = new Store(join(c.dir, '.state', 'kit.db'));
      print(await accept(c, tryCrm(c), store, new Date(), connectSources(c, store, () => new Date())));
      return say(`\nWrote customers/${id}/handoff/acceptance.md and daily-guide.md`);
    }
    case 'pause': case 'resume': {
      const d = setPaused(open(id), command === 'pause', v.by, v.reason || (command === 'pause' ? 'no reason given' : ''));
      if (!d.ok) fail(d.detail);
      return say(d.ok ? d.detail : '');
    }
    case 'resolve': { const d = await resolve(open(id), rest[0] ?? fail('add the run id')); return say(d.detail); }
    case 'install-log': {
      const [customer = '', ...words] = rest;
      if (id === 'report') return say(installsReport(root));
      return say(installLog(root, loadCustomer(root, customer).id, id, words.join(' '), new Date(), v.stage === undefined ? undefined : /^[1-6]$/.test(v.stage) ? Number(v.stage) : fail('--stage must be 1 to 6')));
    }
    case 'mcp': return startMcp(root);
    case 'demo': if (v.guided) return guided(v.private, !v['no-open']); return demo(v.auto ?? false, v.writer === 'template' ? null : (c) => writerFor(c));
    default: say(HELP); if (command !== 'help' && !v.help) process.exitCode = 1;
  }
}

/** What each line of a news file must look like, in words. A line the kit does not know keeps the checker's own wording. */
const SIGNAL_LINES: Record<string, string> = {
  id: 'your own short code for this news. Letters, numbers, underscores, dots, colons and dashes only, with no spaces, at most 80',
  type: 'a signal type from signals.yaml, at most 80 characters',
  domain: "the account's website name, like example.com, at most 200 characters",
  detail: 'what happened, in one sentence of 3 to 500 characters',
  source: 'where you read it, at most 200 characters',
  seen_at: 'the date and time, written like 2026-12-28T09:00:00Z',
  ref: 'a full link that starts with https://, at most 500 characters. Or leave the line out',
};
const quoteHint = (key: string) => `If a value has a colon or a # in it, put the whole value in quotes, like ${key}: "News: they opened an office"`;

/** A news file is looked for the way it was typed: from the folder the command was run in, then the kit folder, then the customer's own folder. A full path is used as it is. */
function findSignalFile(file: string, folders: (string | undefined)[]): string {
  if (isAbsolute(file)) return file;
  const places = [...new Set(folders.filter((f): f is string => !!f).map((f) => resolvePath(f, file)))];
  return places.find((p) => existsSync(p)) ?? fail(`There is no file "${file}". It was looked for as ${places.join(', then as ')}. Check the name, or give the full path after --signal`);
}

/** One piece of news from a file a person wrote. Every problem is a plain line that names the file and says what to change. */
function readSignalFile(file: string): Signal {
  if (!existsSync(file)) fail(`There is no file "${file}". Check the name and the folder you are in, or give the full path after --signal`);
  if (!statSync(file).isFile()) fail(`"${file}" is a folder. Give the news file itself after --signal`);
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'EACCES' || error.code === 'EPERM')) fail(`"${file}" cannot be read. Check its permissions`);
    throw error;
  }
  const lineOf = (offset: number) => text.slice(0, offset).split('\n').length;
  const keyAt = (line: number) => /^\s*([\w-]+)\s*:(.*)$/.exec(text.split('\n')[line - 1] ?? '');
  const general = `each line must read name: value`;
  let raw: unknown;
  let problem: { line?: number; says: string } | null = null;
  // Anything the reader throws means the file is bad, whatever kind of error it is. The reader's own codes pick the words.
  try {
    const doc = parseDocument(text);
    const error = doc.errors[0];
    if (error) {
      const line = error.linePos?.[0].line;
      const found = line ? keyAt(line) : null;
      let open: Scalar | undefined;
      if (error.code === 'MISSING_CHAR') visit(doc, { Scalar(_, node) { if ((node.type === 'QUOTE_DOUBLE' || node.type === 'QUOTE_SINGLE') && node.range?.[1] === error.pos[0]) open = node; } });
      if (error.code === 'DUPLICATE_KEY') problem = { line, says: `the line ${found ? `${found[1]}: ` : ''}is there twice. Take one of them out` };
      else if (error.code === 'TAB_AS_INDENT') problem = { line, says: 'the line starts with a tab. Take the tab out, so the line starts with its name' };
      else if (open?.range) problem = { line: lineOf(open.range[0]), says: 'a quote is opened and never closed. Add the closing quote at the end of the value' };
      else if (error.code === 'BLOCK_AS_IMPLICIT_KEY' && found && /:(\s|$)/.test(found[2] ?? '')) problem = { line, says: `put the text after ${found[1]}: in quotes. ${quoteHint(found[1]!)}` };
      else problem = { line, says: general };
    } else raw = doc.toJS();
  } catch { problem = { says: general }; }
  if (problem) fail(`${file} is not valid YAML${problem.line ? `, at line ${problem.line}` : ''}: ${problem.says}`);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail(`${file} does not hold one piece of news. It needs six lines that each read name: value, for ${Object.keys(SIGNAL_LINES).slice(0, 6).join(', ')}`);
  const result = Signal.safeParse(raw);
  // The words below explain a refusal. What is accepted is still decided in one place.
  if (result.success) return parseSignal(raw);
  const lines = result.error.issues.flatMap((issue) => {
    if (issue.code === 'unrecognized_keys') return issue.keys.map((k) => `${file}: take out the line "${k}". The lines it can have are ${Object.keys(SIGNAL_LINES).join(', ')}`);
    const name = String(issue.path[0] ?? '');
    const value: unknown = (raw as Record<string, unknown>)[name];
    if (issue.code === 'invalid_type' && issue.expected === 'string' && (typeof value === 'number' || typeof value === 'boolean')) return [`${file}: change ${name}. ${name} must be text and this reads as a ${typeof value === 'number' ? 'number' : 'yes or no'}. Put the value in quotes, like ${name}: "${String(value)}"`];
    const words = SIGNAL_LINES[name] ?? issue.message;
    return [`${file}: ${Object.hasOwn(raw as object, name) ? `change ${name}` : `add a line for ${name}`}. ${name} is ${words}`];
  });
  return fail([...new Set(lines)].join('\n'));
}

/** Runs on a fresh copy each time, so it always starts the same way and changes nothing in the folder. */
async function demo(auto: boolean, live: ((c: Customer) => Writer) | null): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'gtm-demo-'));
  cpSync(customersDir(above('customers')), customersDir(root), { recursive: true, filter: (p) => !/[\\/]\.state([\\/]|$)/.test(p) });
  const names = listCustomers(root);
  say('Every company and person in this demo is made up. The CRM is a file. No email can be sent.\n');
  const kits = new Map(names.map((n) => [n, openKit(root, n)]));
  let shown = false;
  for (const [name, kit] of kits) {
    const c = kit.customer();
    say(`--- ${c.config.name}: ${c.config.description} ${c.config.stage}`);
    const stop = askPermission(kit, 'send_email', 'The agent');
    say(`BLOCKED     the agent asked to send an email: ${stop?.detail}`);
    for (const s of sampleSignals(c, kit.now())) {
      const r = await runSignal(kit, s);
      say(r.ok ? `WAITING     ${s.domain}: ${s.detail}` : `${(r.result === 'skipped' ? 'LEFT ALONE' : 'BLOCKED').padEnd(11)} ${s.domain}: ${r.detail}`);
    }
    const first = pending(kit)[0];
    if (!shown && first) {
      shown = true;
      const by = c.config.approvers.find((a) => !a.founder) ?? c.config.approvers[0]!;
      const d = await approve(kit, first.run.id, by.name, first.draft.payload_hash);
      say(`APPROVED    ${first.draft.payload.company.name}, by ${by.name} for this demo. ${d.detail}`);
      say(`\n            The full story of that one:\n${explain(kit, first.run.id).split('\n').map((l) => `            ${l}`).join('\n')}`);
    }
    say();
  }
  if (auto) { for (const k of kits.values()) { k.store.verify(); k.store.close(); } rmSync(root, { recursive: true, force: true }); return; }
  // The samples above always use the plays' own wording, so the start is quick. Claude writes from here on, if asked to.
  if (live) for (const k of kits.values()) k.writer = live(k.customer());
  const server = await startWeb(() => names, (n) => kits.get(n)!);
  say('Your turn: open that page and approve, edit or reject a draft. Then tell it some news, and open "Your rules".');
  process.once('SIGINT', () => { server.close(); server.closeAllConnections(); for (const k of kits.values()) k.store.close(); rmSync(root, { recursive: true, force: true }); process.exit(0); });
}

/** The walkthrough. A folder called "private" beside "demo" adds one more scene, and git ignores it. */
async function guided(extra: string | undefined, openBrowser: boolean): Promise<void> {
  const home = above('demo');
  const own = resolvePath(extra ?? join(home, 'private'));
  if (extra && !existsSync(own)) fail(`there is no folder ${own}`);
  const stage = await loadStage(home, existsSync(own) ? own : null);
  const server = await startWeb(() => [], () => fail('not used'), 'guided', guidedServer(stage));
  const url = `http://localhost:${process.env['PORT'] ?? 4791}/guided`;
  if (openBrowser) {
    const [command, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
    execFile(command as string, args as string[], (error) => { if (error) say(`Open this in your browser: ${url}`); });
  }
  process.once('SIGINT', () => { server.close(); server.closeAllConnections(); stage.close(); process.exit(0); });
}

main().catch((error: unknown) => {
  // Expected problems get one plain line. Anything else keeps its stack.
  if (error instanceof RulesError || error instanceof CrmError || error instanceof ModelError || error instanceof SourceError || error instanceof StoreError) console.error(`\n${error.message}`);
  // A file a person wrote that is not YAML. The message shows the line the reader tripped on, which is how to tell which file it is.
  else if (error instanceof YAMLParseError) console.error(`\nA file this command reads is not valid YAML. ${error.message.trim()}\n${quoteHint('plain')}`);
  else if (error instanceof Error && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS')) console.error(`\n${error.message}`);
  else if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') console.error(`\nPort ${process.env['PORT'] ?? 4791} is in use. Close the other page, or run with PORT=4800`);
  else console.error(error);
  process.exitCode = 1;
});
