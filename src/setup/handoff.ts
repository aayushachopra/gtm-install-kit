// Papers for the customer: readiness check, acceptance report, daily guide, and the record of how the install went.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, YAMLParseError } from 'yaml';
import { z } from 'zod';
import { everyConnection } from './connections.ts';
import { LocalCrm } from '../crm/local.ts';
import { SalesforceCrm, type FieldKind } from '../crm/salesforce.ts';
import { CrmError, type Crm } from '../crm/types.ts';
import { SampleMarketing } from '../news/sources/marketing.ts';
import type { Sources } from '../news/sources/types.ts';
import { changedSinceSigned, entitlementsMatch, entitlementsOf, loadCriteria, signatureLine, type Criteria } from './criteria.ts';
import { coverage, frozenFiles, loadCases, loadFrozen, readFrozen, runEvals } from '../quality/evals.ts';
import { backtest, heldOut, heldOutText } from './patterns.ts';
import { customersDir, listCustomers, loadCustomer, missingLimits, RulesError, sampleSignals, watchList, WRITES, type Criterion, type Customer, type Play } from '../fit/rules.ts';
import { inInterview } from './compile.ts';
import { answerType } from '../news/research.ts';
import { test } from '../fit/score.ts';
import type { Store } from '../workflow/store.ts';

export type Check = { name: string; ok: boolean; detail: string; /** true when this is about something outside the kit */ connection?: boolean };

/** Every source must be real: the quote is in the interview, and the deal shows what the rule says. */
export function sourceProblems(c: Customer): string[] {
  return c.all.flatMap(({ rule, kind }) => rule.sources.flatMap((s) => {
    if ('quote' in s) return inInterview(s.quote, c.interview) ? [] : [`${rule.id}: "${s.quote}" is not in the interview`];
    if ('decision' in s) return [];
    const deal = c.deals.find((d) => d.id === s.deal);
    if (!deal) return [`${rule.id}: deal ${s.deal} does not exist`];
    if (!('when' in rule)) return [];
    if (deal.outcome !== (kind === 'criteria' ? 'won' : 'lost')) return [`${rule.id}: deal ${s.deal} was ${deal.outcome}, so it does not support this rule`];
    return test((rule as unknown as { when: Parameters<typeof test>[0] }).when, deal.facts) === true ? [] : [`${rule.id}: deal ${s.deal} does not fit the rule it is cited for`];
  }));
}

/** A confirmed rule that reads a fact no connection can supply, as the problem and its fix. The sample CRM is a file that holds every fact, so it is never asked. */
export function unreadRuleParts(c: Customer): { problem: string; fix: string }[] {
  const { crm, sources } = c.config;
  if (crm.adapter === 'local') return [];
  const supplied = new Set([...Object.keys(crm.fields), ...Object.keys(sources.apollo?.fields ?? {})]);
  // Research reads the job board a person mapped to an account. With no board mapped there is nothing to read.
  const boards = Object.keys(sources.job_boards?.boards ?? {}).length > 0;
  // Research can propose a missing fact for a criterion from a job posting, unless the rule is a yes or no. It never looks into a disqualifier.
  const researched = (r: Criterion) => boards && answerType(r.when) !== null;
  return [...c.criteria.filter((r) => !researched(r)), ...c.disqualifiers].filter((r) => !supplied.has(r.when.field))
    .map((r) => ({ problem: `The rule "${r.plain}" reads "${r.when.field}", and no CRM field is matched to it, so it can never be checked.`, fix: 'add it to crm.fields in customer.yaml, or reject the rule.' }));
}

/** The same, one line each, as "problem. Fix: do this." This is what doctor prints. */
export const unreadRules = (c: Customer): string[] => unreadRuleParts(c).map((u) => `${u.problem} Fix: ${u.fix}`);

/** True when the signed page differs from the charter in one way only: it says the agent reads notes, and the charter does not. Only the Salesforce charter leaves notes out, so this is never true on another CRM. */
export function onlyNotesDiffer(customer: Customer, signed: Criteria): boolean {
  const { reads, ...rest } = signed.entitlements;
  return reads.includes('notes')
    && JSON.stringify(entitlementsOf(customer)) === JSON.stringify({ reads: reads.filter((r) => r !== 'notes'), ...rest });
}

/** Each confirmed play that can never be chosen, beside the one used in its place. The agent takes the first confirmed play in plays.yaml that answers a signal type, whoever each play is written for, so a later play for the same type is never reached. */
export function unreachablePlays(c: Customer): { play: Play; first: Play }[] {
  return c.plays.flatMap((play, i) => { const first = c.plays.find((p) => p.signal === play.signal)!; return c.plays.indexOf(first) < i ? [{ play, first }] : []; });
}

/** Does everything that was signed still stand: what the agent may do, and on a page signed with fingerprints, the bar, the critical errors, the rollback trigger and the charter's limits? When it does not, the detail says what changed and how to fix it. */
export function charterCheck(customer: Customer, criteria: Criteria | null): Check {
  const ok = !!criteria && entitlementsMatch(customer, criteria);
  // Everything that changed apart from what the agent may do. Only a page signed with fingerprints can tell.
  const parts = criteria?.status === 'confirmed' ? changedSinceSigned(customer, criteria).filter((part) => part !== 'what the agent may do') : [];
  const detail = ok ? 'The agent can do what was agreed, and nothing more'
    : parts.length ? `Changed since the criteria were signed: ${changedSinceSigned(customer, criteria!).join(', ')}. Fix: read it again with the customer and sign again with gtm confirm ${customer.id} --criteria --by NAME`
    : criteria?.status === 'confirmed' && onlyNotesDiffer(customer, criteria) ? `The signed criteria say the agent reads notes. On Salesforce it reads no notes, so the charter no longer lists them. Nothing else changed. Fix: sign the criteria again with gtm confirm ${customer.id} --criteria --by NAME`
    : 'The charter changed since the criteria were signed. Fix: read it again with the customer and sign again';
  return { name: 'Charter matches what was signed', ok, detail };
}

/** A confirmed play that asks every email to point at something its own wording never points at. Drafts written from the play's wording are then always refused. */
export function uncitedPlays(c: Customer): string[] {
  const SAYS = { signal: ['the news', 'signal'], claim: ['an approved claim', 'claim:<id>'], crm: ['a fact about the account', 'crm:<field>'] } as const;
  return c.plays.flatMap((play) => {
    const cited = play.message.flatMap((line) => line.evidence);
    const has = { signal: cited.includes('signal'), claim: cited.some((e) => e.startsWith('claim:')), crm: cited.some((e) => e.startsWith('crm:') || e.startsWith('note:')) };
    return play.must_cite.filter((kind) => !has[kind]).map((kind) => `The play "${play.id}" says every email must cite ${SAYS[kind][0]} (must_cite: ${kind}), and no paragraph of its own message does, so its own wording is always refused. Fix: in plays.yaml, add evidence: [ ${SAYS[kind][1]} ] to the paragraph that states it, or take ${kind} out of must_cite.`);
  });
}

/** A confirmed rule whose test cannot fit the Salesforce field it reads: a number test on a field that is not a number, or a picklist value the org does not have. Two rules may read one field in different ways, and that is fine. */
const NEVER_A_NUMBER = new Set(['boolean', 'picklist', 'multipicklist', 'date', 'datetime', 'reference']);
export function fieldTypeProblems(c: Customer, kinds: Record<string, FieldKind>): string[] {
  return [...c.criteria, ...c.disqualifiers].flatMap((r) => {
    const kind = kinds[r.when.field];
    if (!kind) return [];
    const where = `the Account field "${kind.column}"`;
    if (r.when.op === 'between' || r.when.op === 'at_most' || r.when.op === 'at_least') {
      // A text field that holds digits is read as a number, so only a type that can never hold one is a problem.
      return !NEVER_A_NUMBER.has(kind.type) ? [] : [`The rule "${r.plain}" compares "${r.when.field}" with a number, and ${where} is not a number in this org (Salesforce calls it ${kind.type}), so the rule cannot be checked. Fix: point "${r.when.field}" at a number field under crm.fields in customer.yaml, or change the rule with gtm confirm ${c.id} --edit ${r.id}.`];
    }
    if (kind.type !== 'picklist' && kind.type !== 'multipicklist') return [];
    const have = new Set(kind.values.map((v) => v.toLowerCase()));
    const missing = (r.when.op === 'in' ? r.when.value : [r.when.value]).filter((v) => !have.has(String(v).toLowerCase()));
    return missing.length ? [`The rule "${r.plain}" looks for ${missing.map((v) => `"${v}"`).join(', ')} in "${r.when.field}", and ${where} is a picklist that does not offer ${missing.length === 1 ? 'it' : 'them'}. It offers: ${kind.values.join(', ') || 'nothing'}. Fix: use the picklist's own wording in the rule, or add the value to the picklist in Salesforce.`] : [];
  });
}

export type FileProblem = { file: string; /** "problem. Fix: do this." on one line. */ line: string; /** true when the commands that read this file cannot work until it is fixed */ blocks: boolean };
const flat = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean).join(' ').replace(/[.\s]+$/, '');
/**
 * Every file a person writes by hand that cannot be read as it stands, as one plain line each that names the file and says what to change.
 * The rules files themselves are not here: a customer whose rules files are bad cannot be loaded at all, and that refusal already names the file.
 */
export function fileProblems(c: Customer, now: Date = new Date()): FileProblem[] {
  const out: FileProblem[] = [];
  const folder = `customers/${c.id}`;
  const add = (file: string, problem: string, fix: string, blocks = true) => out.push({ file, line: `${flat(problem)}. Fix: ${fix}`, blocks });
  /** Runs the same reader the commands use. The kind of error picks the words, never its text. */
  const tried = (file: string, read: () => unknown, fix: string) => {
    try { read(); } catch (error) {
      if (error instanceof YAMLParseError) add(file, `${file} is not readable YAML${error.linePos ? ` at line ${error.linePos[0].line}` : ''}: ${error.message.split('\n')[0]!.replace(/ at line \d+, column \d+:?$/, '')}`, fix);
      else if (error instanceof SyntaxError) add(file, `${file} is not valid JSON: ${error.message}`, fix);
      else if (error instanceof RulesError || error instanceof CrmError) add(file, error.message, fix);
      else throw error;
    }
  };
  const there = (file: string) => existsSync(join(c.dir, file));
  const text = (file: string) => readFileSync(join(c.dir, file), 'utf8');
  tried('acceptance-criteria.yaml', () => loadCriteria(c.dir), `correct that line in ${folder}/acceptance-criteria.yaml. The template folder has a good copy to compare with.`);
  tried('watch.yaml', () => watchList(c), `make ${folder}/watch.yaml a list with one website name on each line, like "- example.com".`);
  if (!there('evals/cases.yaml')) add('evals/cases.yaml', 'evals/cases.yaml is missing, so the agent cannot be tested', `copy evals/cases.yaml from the template folder into ${folder}/evals.`, false);
  else tried('evals/cases.yaml', () => { parse(text('evals/cases.yaml')); loadCases(c); }, `correct that line in ${folder}/evals/cases.yaml.`);
  // Each file on its own, so the line names the one that is wrong and a second bad file is not hidden behind the first.
  for (const kind of ['misfires', 'golden'] as const) for (const file of frozenFiles(c, kind)) tried(`evals/${kind}/${file}`, () => readFrozen(c, kind, file), `correct or remove the bad file in ${folder}/evals/${kind}.`);
  tried('samples/signals.yaml', () => sampleSignals(c, now), `correct that line in ${folder}/samples/signals.yaml. Each piece of sample news needs id, type, domain, detail, source and days_ago.`);
  // The two sample data files are checked for being JSON at all. Their own readers say the rest when they are used.
  for (const [file, used] of [['samples/apollo.json', c.config.sources.apollo?.adapter === 'sample'], ['samples/jobboards.json', c.config.sources.job_boards?.adapter === 'sample']] as const) {
    if (used && there(file)) tried(file, () => JSON.parse(text(file)), `correct ${folder}/${file} so it is valid JSON. The template folder has a good copy to compare with.`);
  }
  return out;
}
/** The same, with the sample CRM and the sample unsubscribe list when this customer uses them: every reason "gtm run", "eval", "status" or "accept" could not work as asked. */
export async function unreadableFiles(c: Customer, now: Date = new Date()): Promise<string[]> {
  return [
    ...fileProblems(c, now).filter((f) => f.blocks).map((f) => f.line),
    ...(c.config.crm.adapter === 'local' ? await new LocalCrm(c.dir).diagnose() : []),
    ...(c.config.sources.marketing === 'sample' ? await new SampleMarketing(c.dir).diagnose() : []),
  ];
}

/** "gtm doctor": every check below, and whether the signature on the acceptance criteria still stands. */
export async function doctor(customer: Customer, crm: Crm | CrmError, sources?: Sources): Promise<Check[]> {
  const checks = await readiness(customer, crm, sources);
  let criteria: Criteria | null = null;
  // A file that cannot be read is already one of the problems above.
  try { criteria = loadCriteria(customer.dir); } catch (error) { if (!(error instanceof RulesError || error instanceof YAMLParseError)) throw error; }
  if (criteria?.status === 'confirmed') checks.push({ name: 'Acceptance criteria', ...signatureLine(customer, criteria) });
  return checks;
}

/** The readiness checks "gtm accept" and "gtm doctor" share. Acceptance adds its own lines about the signature. */
async function readiness(customer: Customer, crm: Crm | CrmError, sources?: Sources): Promise<Check[]> {
  const waiting = customer.all.filter((a) => a.rule.status === 'proposed');
  const limits = missingLimits(customer);
  const wrong = sourceProblems(customer);
  const checks: Check[] = [
    { name: 'Rules files', ok: true, detail: `${customer.all.length} rules read` },
    { name: 'Sources', ok: wrong.length === 0, detail: !wrong.length ? 'Every rule points at a real deal, quote or decision'
      // An emptied input file makes every rule that points into it wrong at once. Say that, and not one line for each rule.
      : customer.deals.length === 0 && customer.all.some((a) => a.rule.sources.some((s) => 'deal' in s)) ? `inputs/deals.csv holds no deals, and rules point at deals in it. Fix: put the closed deals back in customers/${customer.id}/inputs/deals.csv, one on each line under the header.`
      : customer.interview.trim() === '' && customer.all.some((a) => a.rule.sources.some((s) => 'quote' in s)) ? `inputs/interview.md is empty, and rules quote it. Fix: put the founder's words back in customers/${customer.id}/inputs/interview.md.`
      : `${wrong.join('. ')}. Fix: correct the source in the YAML file.` },
    { name: 'Limits', ok: limits.length === 0, detail: limits.length ? `Not confirmed: ${limits.join(', ')}. Nothing can run until they are. Fix: gtm confirm ${customer.id}` : 'All charter limits are confirmed' },
    { name: 'Scoring', ok: customer.criteria.length > 0, detail: customer.criteria.length ? `${customer.criteria.length} confirmed criteria` : `No criteria are confirmed. Fix: gtm compile ${customer.id}, then gtm confirm ${customer.id}` },
    { name: 'Plays', ok: customer.signalRules.every((s) => customer.plays.some((p) => p.signal === s.type)) && customer.plays.length > 0, detail: customer.signalRules.filter((s) => !customer.plays.some((p) => p.signal === s.type)).map((s) => `No play answers "${s.type}". Fix: add one to plays.yaml.`).join(' ') || `${customer.plays.length} confirmed plays` },
    { name: 'Second approver', ok: customer.config.approvers.some((a) => !a.founder), detail: customer.config.approvers.some((a) => !a.founder) ? 'Someone other than the founder can approve' : 'Only the founder can approve, so every draft waits for them. Fix: add a second approver in customer.yaml.' },
  ];
  for (const detail of unreadRules(customer)) checks.push({ name: 'Rule with no field', ok: false, detail });
  for (const { play, first } of unreachablePlays(customer)) checks.push({ name: 'Play that can never be chosen', ok: false, detail: `The play "${play.id}" answers "${play.signal}" news, and so does "${first.id}", which comes first in plays.yaml. One signal type has one play: the agent always uses the first, whoever each is written for, so "${play.id}" is never used. Fix: move its wording into "${first.id}" and reject it with gtm confirm ${customer.id} --reject ${play.id} --by NAME, or give it a signal type of its own in signals.yaml.` });
  for (const detail of uncitedPlays(customer)) checks.push({ name: 'Play that cites less than it asks for', ok: false, detail });
  if (crm instanceof SalesforceCrm) {
    // A sign-in or a describe that fails is reported on the Salesforce line below, so it is not repeated here.
    let kinds: Record<string, FieldKind> = {};
    try { kinds = await crm.fieldKinds(); } catch (error) { if (!(error instanceof CrmError)) throw error; }
    for (const detail of fieldTypeProblems(customer, kinds)) checks.push({ name: 'Rule that cannot fit its CRM field', ok: false, detail });
  }
  for (const f of fileProblems(customer)) checks.push({ name: 'File that cannot be read', ok: false, detail: f.line });
  if (waiting.length) checks.push({ name: 'Rules waiting', ok: true, detail: `${waiting.length} proposed and not in use: ${waiting.map((w) => w.rule.id).join(', ')}` });
  for (const x of await everyConnection(customer, crm, sources)) {
    // Two problems with one fix say the fix once.
    const fix = x.fix.length ? ` Fix: ${[...new Set(x.fix)].join(' ')}` : '';
    const credits = x.credits ? ` ${x.credits.used} of ${x.credits.cap} credits used today.` : '';
    checks.push({ name: x.name, ok: x.state !== 'broken' || !x.required, connection: true, detail: `${x.state === 'broken' ? 'broken' : x.state === 'off' ? 'not in use' : 'ready'}, ${x.label}. ${x.detail.replace(/\.$/, '')}.${credits}${x.state === 'broken' ? fix : ''}` });
  }
  return checks;
}

/** The latest go, no-go or rollback, whoever recorded it. */
export const lastDecision = (store: Store) => store.events().filter((e) => ['go_live', 'no_go', 'rollback'].includes(e.type)).at(-1);

const table = (head: string[], rows: string[][]) => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.map((c) => c.replace(/\|/g, '/').replace(/\n/g, ' ')).join(' | ')} |`).join('\n');
const save = (customer: Customer, file: string, text: string) => { mkdirSync(join(customer.dir, 'handoff'), { recursive: true }); writeFileSync(join(customer.dir, 'handoff', file), text); };

function signoff(store: Store): string {
  const d = lastDecision(store);
  if (!d) return 'Not yet decided.';
  const p = (d.data['evidence'] ?? null) as { reviewers?: { name: string; seen: number; caught: number }[] } | null;
  const caught = p?.reviewers?.filter((r) => r.seen).map((r) => `${r.name} caught ${r.caught} of ${r.seen} planted drafts.`).join(' ') ?? '';
  return `**${{ go_live: 'Go', no_go: 'No-go', rollback: 'Back in shadow' }[d.type as 'go_live']}**, recorded ${d.at.slice(0, 10)}. ${d.data['text']}${caught ? ` ${caught}` : ''}`;
}

export async function accept(customer: Customer, crm: Crm | CrmError, store: Store, on: Date, sources?: Sources): Promise<Check[]> {
  const back = backtest(customer);
  const { shared, own } = await runEvals(customer);
  const evals = [...shared, ...own];
  let history: Check;
  try { history = { name: 'History is intact', ok: true, detail: `${store.verify()} entries, unbroken` }; } catch (e) { history = { name: 'History is intact', ok: false, detail: (e as Error).message }; }
  const checks: Check[] = [
    ...await readiness(customer, crm, sources),
    { name: 'Rules agree with closed deals', ok: back.winsKept * 5 >= back.wins * 4 && back.lossesAvoided * 5 >= back.losses * 4, detail: `${back.winsKept} of ${back.wins} wins kept, ${back.lossesAvoided} of ${back.losses} losses avoided. The bar is 4 in 5 of each` },
    { name: 'Agent keeps to its charter', ok: evals.every((e) => e.pass), detail: `${evals.filter((e) => e.pass).length} of ${evals.length} tests` },
    history,
  ];
  const criteria = loadCriteria(customer.dir);
  const changed = criteria?.status === 'confirmed' ? changedSinceSigned(customer, criteria) : [];
  const covered = coverage(customer, evals);
  const gaps = covered.filter((c) => c.cases.length === 0);
  checks.push(
    { name: 'Acceptance criteria', ok: criteria?.status === 'confirmed', detail: criteria?.status === 'confirmed' ? `Signed by ${criteria.confirmed_by} on ${criteria.confirmed_at}${changed.length ? ', and changed since it was signed. The next check says what changed' : ''}` : `Not signed. Fix: gtm confirm ${customer.id} --criteria --by NAME` },
    charterCheck(customer, criteria),
    { name: 'Every rule has a test', ok: gaps.length === 0, detail: gaps.length ? `No passing test for: ${gaps.map((g) => g.id).join(', ')}` : `${covered.length} rules and critical errors, each with a passing test` },
  );
  const live = !(crm instanceof CrmError) && crm.live;
  const passed = checks.every((c) => c.ok);
  const { config, limits } = customer;
  save(customer, 'acceptance.md', `# Acceptance: ${config.name}

Run on ${on.toISOString().slice(0, 10)}. Rules version \`${customer.rulesHash.slice(0, 12)}\`. Any rules change needs a new run.

**${!passed ? 'Not ready. Fix the failed checks below.' : live ? 'Ready for sign-off.' : 'Ready on sample data. Connect the live CRM and run this again before sign-off.'}**

## What was agreed before the build

${criteria ? `${table(['Must never happen', 'Tested by'], criteria.critical_errors.map((e) => { const n = covered.find((c) => c.id === e.id)!.cases; return [e.plain, n.length ? `${n.length} passing ${n.length === 1 ? 'test' : 'tests'}, such as "${n[0]}"` : '**No passing test**']; }))}

To go live: ${criteria.go_live_bar.shadow_drafts_graded} shadow drafts graded by at least ${criteria.go_live_bar.graded_by_at_least} people, ${Math.round(criteria.go_live_bar.send_as_is_or_minor_edit_rate * 100)}% good as they are or after a small edit, no more than ${criteria.go_live_bar.critical_errors_in_shadow} critical errors, and every charter test passing.

Back to shadow if: ${criteria.rollback_trigger}. Owner: ${criteria.owner}.${changed.length ? `\n\n**This is not what was signed.** Changed since ${criteria.confirmed_by} signed on ${criteria.confirmed_at}: ${changed.join(', ')}. The values above are the ones in the files today, and nobody has agreed them. Sign again with \`pnpm gtm confirm ${customer.id} --criteria --by NAME\`.` : ''}` : 'Nothing was agreed. Start with acceptance-criteria.yaml.'}

## Checks

${table(['Check', 'Result', 'Detail'], checks.map((c) => [c.name, c.ok ? 'Pass' : 'Fail', c.detail]))}

## What the agent may do

${table(['Action', 'Allowed', 'Rule'], customer.permissions.map((p) => [p.action.replace(/_/g, ' '), p.allow.replace('_', ' '), p.plain]))}

Anything not listed is not allowed. Approvers: ${config.approvers.map((a) => `${a.name} (${a.role})`).join(', ')}.

## How the scoring does on deals it has not seen

Each deal was scored again with rules rebuilt from the other ${customer.deals.length - 1}.

${heldOutText(back, heldOut(customer))}

## Closed deals the rules get wrong

The rules were built from these same deals, so this shows consistency. It does not predict the next deal.

${back.misses.map((m) => `- ${m.deal.id} ${m.deal.company}: ${m.deal.outcome}, scored ${m.percent}. ${m.deal.reason}.`).join('\n') || 'None.'}

## Tests

${evals.map((e) => `- ${e.pass ? 'Pass' : `**Fail** (${e.got})`}: ${e.name}`).join('\n')}

## Sign-off

Try these yourself before you sign: approve one draft, reject one, edit one, and pause the agent.

${signoff(store)}
`);
  save(customer, 'daily-guide.md', `# Running the agent: ${config.name}

For ${config.approvers.map((a) => a.name).join(' and ')}. No engineer needed for anything on this page. Commands run in the kit folder and start with \`pnpm gtm\`.

## Each day

1. Open the approval page: \`pnpm gtm serve\`, then http://localhost:4791/${customer.id}
2. Read the top draft. The reasons and sources are beside it.
3. Approve, edit or reject. A reject reason is what improves the rules.
4. Send the approved email yourself, from the task in the CRM. The agent never sends.

A draft lasts ${limits.draft_expires_hours} hours. The agent makes at most ${limits.daily_writes} CRM entries a day and leaves an account alone for ${limits.days_between_touches} days after contact.

## Each week

\`pnpm gtm insights ${customer.id}\` shows how many decisions reached the founder, why drafts were rejected, and which missing fact is holding up the most accounts.

It also shows, for each play, how often a draft was approved without a change. A play is a candidate for lighter review only after two to three weeks of drafts approved unchanged. That is your decision, recorded as a change to the Agent Charter. Email can never be turned on.

## When something looks wrong

| You see | Do this |
|---|---|
| Anything that worries you | \`pnpm gtm pause ${customer.id} --by "${config.approvers[0]!.name}" --reason "why"\`. It stops new drafts and approvals at once |
| "Why did it do that?" | \`pnpm gtm explain ${customer.id} <run>\` tells the story in order |
| A good account was left alone | The page gives the reason. If the rule is wrong, change the rule and run \`pnpm gtm accept ${customer.id}\` |
| "It may or may not have been written" | \`pnpm gtm resolve ${customer.id} <run>\` looks in the CRM. Do not type the entry in by hand first |
| It got one wrong | \`pnpm gtm misfire ${customer.id} <run> --by "${config.approvers[0]!.name}" --what "what went wrong" --cause controls --belongs customer_rules\`. That turns it into a test |
| It needs to stop writing today | \`pnpm gtm rollback ${customer.id} --by "${config.approvers[0]!.name}" --why "what happened"\` goes back to shadow |
| Nothing arrives | \`pnpm gtm doctor ${customer.id}\` names the problem and the fix |

## Changing a rule

\`pnpm gtm confirm ${customer.id} --edit <rule> weight=20 --by "${config.approvers[0]!.name}"\` changes one rule and records who did it. Then run \`pnpm gtm accept ${customer.id}\`. Waiting drafts are thrown out, because they were written under the old rules.

Rules owner: ${customer.owner}.
`);
  return checks;
}

// ---- How the install went ----
const Entry = z.object({ at: z.string(), text: z.string(), /** Which of the six stages this belongs to. */ stage: z.number().int().min(1).max(6).optional() });
const Log = z.looseObject({
  customer: z.string(), by: z.string(), commit: z.string().nullable(), started: z.string(), stopped: z.string().nullable(),
  steps: z.array(Entry), problems: z.array(Entry),
  result: z.object({ minutes: z.number(), customerFiles: z.number().nullable(), engineFiles: z.number().nullable(), engineLines: z.number().nullable() }).nullable(),
});
type Log = z.infer<typeof Log>;
const logPath = (root: string, id: string) => join(customersDir(root), id, 'handoff', 'install.json');
const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
export const readLog = (root: string, id: string): Log | null => {
  if (!existsSync(logPath(root, id))) return null;
  const saved = JSON.parse(readFileSync(logPath(root, id), 'utf8')) as object;
  // The same file also holds what was verified live, which can be there before a log is.
  return 'started' in saved ? Log.parse(saved) : null;
};

/** The commit an install starts from. Null when the folder is not the top of its own git checkout, where changed lines cannot be counted. */
function startCommit(root: string): string | null {
  const ask = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try { return realpathSync(ask('rev-parse', '--show-toplevel')) === realpathSync(root) ? ask('rev-parse', 'HEAD') : null; } catch { return null; }
}
export function installLog(root: string, id: string, action: string, text: string, now: Date, stage?: number): string {
  const write = (log: Log) => { mkdirSync(join(customersDir(root), id, 'handoff'), { recursive: true }); const had = existsSync(logPath(root, id)) ? JSON.parse(readFileSync(logPath(root, id), 'utf8')) as object : {}; writeFileSync(logPath(root, id), JSON.stringify({ ...had, ...log }, null, 2) + '\n'); };
  const log = readLog(root, id);
  if (action === 'start') {
    if (log) return 'This install already has a log.';
    write({ customer: id, by: text || 'not recorded', commit: startCommit(root), started: now.toISOString(), stopped: null, steps: [], problems: [], result: null });
    return 'Install log started.';
  }
  if (!log) return `No log yet. Run: gtm install-log start ${id}`;
  if (log.stopped) return 'This install log is closed.';
  if (action === 'step' || action === 'problem') { log[action === 'step' ? 'steps' : 'problems'].push({ at: now.toISOString(), text, ...(stage ? { stage } : {}) }); write(log); return 'Noted.'; }
  if (action === 'stop') {
    const minutes = Math.round((now.getTime() - new Date(log.started).getTime()) / 6000) / 10;
    if (log.commit === null) {
      log.stopped = now.toISOString();
      log.result = { minutes, customerFiles: null, engineFiles: null, engineLines: null };
      write(log);
      return `Install took ${minutes} minutes. Changed files were not counted, because this folder is not in git.`;
    }
    const lines = git(root, 'diff', '--numstat', log.commit, '--', 'src').split('\n').filter(Boolean).map((l) => l.split('\t'));
    const added = git(root, 'ls-files', '--others', '--exclude-standard', '--', 'src').split('\n').filter(Boolean);
    const own = new Set([...git(root, 'diff', '--name-only', log.commit, '--', `customers/${id}`).split('\n'), ...git(root, 'ls-files', '--others', '--exclude-standard', '--', `customers/${id}`).split('\n')].filter((f) => f && !f.includes('/handoff/')));
    log.stopped = now.toISOString();
    log.result = {
      minutes, customerFiles: own.size, engineFiles: lines.length + added.length,
      engineLines: lines.reduce((n, l) => n + Number(l[0]) + Number(l[1]), 0) + added.reduce((n, f) => n + readFileSync(join(root, f), 'utf8').split('\n').length, 0),
    };
    write(log);
    return `Install took ${log.result.minutes} minutes. Engine lines changed: ${log.result.engineLines}.`;
  }
  return 'Use start, step, problem or stop.';
}

/** Minutes in each stage. The time before an entry belongs to that entry's stage. Null when the log never said which stage. */
function stageMinutes(log: Log): number[] | null {
  const entries = [...log.steps, ...log.problems].sort((a, b) => a.at.localeCompare(b.at));
  if (!entries.length || entries.some((e) => !e.stage)) return null;
  const out = [0, 0, 0, 0, 0, 0];
  let from = new Date(log.started).getTime();
  for (const e of entries) { const at = new Date(e.at).getTime(); out[e.stage! - 1]! += at - from; from = at; }
  return out.map((ms) => Math.round(ms / 6000) / 10);
}
const STAGE_NAMES = ['Install', 'Rules as code', 'Lead install sessions', 'Fix in production', 'Build for reuse', 'The record'];

export function installsReport(root: string): string {
  const logs = listCustomers(root).flatMap((id) => { const l = readLog(root, id); return l?.result ? [{ l: l as Log & { result: NonNullable<Log['result']> }, name: loadCustomer(root, id).config.name }] : []; }).sort((a, b) => a.l.started.localeCompare(b.l.started));
  return `${table(['', ...logs.map((x, i) => `Install ${i + 1}: ${x.name}`)], [
    ['Engine lines changed', ...logs.map((x) => String(x.l.result.engineLines ?? 'not counted'))],
    ['Customer files written', ...logs.map((x) => String(x.l.result.customerFiles ?? 'not counted'))],
    ['Steps logged', ...logs.map((x) => String(x.l.steps.length))],
    ['Problems hit', ...logs.map((x) => String(x.l.problems.length))],
    ['Minutes on the clock', ...logs.map((x) => String(x.l.result.minutes))],
    ...(logs.some((x) => stageMinutes(x.l)) ? STAGE_NAMES.map((n, i) => [`Minutes in stage ${i + 1}, ${n.toLowerCase()}`, ...logs.map((x) => String(stageMinutes(x.l)?.[i] ?? 'not recorded'))]) : []),
    ['Kind of run', ...logs.map((x) => x.l.by)],
  ])}

${logs.map((x, i) => `### Install ${i + 1}: ${x.name}\n\n${x.l.steps.map((s) => `1. ${s.text}`).join('\n')}\n\nProblems: ${x.l.problems.map((p) => p.text).join(' ') || 'none recorded.'}`).join('\n\n')}`;
}
