// When the agent gets one wrong: freeze exactly what it saw, write a test that fails today,
// and keep the misfire open until that test passes. It reads the history and writes files. It never writes to a CRM.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import type { Company } from '../crm/types.ts';
import type { Kit } from '../workflow/engine.ts';
import { judge, loadFrozen, replay, type Frozen } from './evals.ts';
import { RulesError, type Customer } from '../fit/rules.ts';

export const CAUSES = { model: 'The writer', context: 'What the agent was given', tools: 'A connection', controls: 'A rule or check' } as const;
export const BELONGS = { customer_rules: "This customer's rules", engine: 'The shared engine', platform: 'The future platform' } as const;
/** Every code a replay can end as: a stop from the plan in policy.ts, a problem from the draft check in draft.ts, and the one stop a replay can meet before either. test/setup/installer.test.ts reads those files and fails if this list and they differ. */
export const STOP_CODES = [
  'FORBIDDEN_ACTION', 'DO_NOT_CONTACT', 'NO_CRM_RECORD', 'DISQUALIFIED', 'UNKNOWN_SIGNAL', 'BAD_SIGNAL_DATE', 'STALE_SIGNAL', 'POOR_FIT', 'NEEDS_RESEARCH', 'NO_PLAY', 'NO_CONTACT',
  'EMPTY_DRAFT', 'HIDDEN_TEXT', 'UNFILLED_TEMPLATE', 'LINK', 'TOO_LONG', 'BANNED_PHRASE', 'UNKNOWN_EVIDENCE', 'UNSUPPORTED_NUMBER', 'NAME_HAS_NUMBER', 'UNSUPPORTED_CLAIM', 'NO_WHY_NOW', 'NO_WHY_US', 'NO_WHY_CARE',
  'SUSPICIOUS_SIGNAL',
] as const;
/** What --expect may say, as it is saved. A word no replay can end as would make a test that can never pass, so it is refused. "ok" is another way to say "waiting". */
export function expectOf(asked: string): string {
  const word = asked.trim();
  if (['ok', 'waiting'].includes(word.toLowerCase())) return 'waiting';
  if (word.toLowerCase() === 'stopped') return 'stopped';
  if ((STOP_CODES as readonly string[]).includes(word.toUpperCase())) return word.toUpperCase();
  throw new RulesError(`--expect "${word.slice(0, 60)}" is not a way a run can end, so its test could never pass. Nothing was saved. Use ok (a draft reaches a person), stopped (any refusal), or one exact code: ${STOP_CODES.join(', ')}`);
}
const folder = (c: Customer) => join(c.dir, 'evals/misfires');
const keyOf = <T extends object>(list: T, key: string, what: string): keyof T => { if (!Object.hasOwn(list, key)) throw new RulesError(`add ${what}: ${Object.keys(list).join(', ')}`); return key as keyof T; };

/** The decision as it happened, from the history alone. Email addresses stay behind: no test needs them. */
export function freeze(kit: Kit, runId: string): Pick<Frozen, 'signal' | 'age_days' | 'company' | 'draft' | 'record'> {
  const { store } = kit;
  const run = store.run(runId);
  if (!run) throw new RulesError(`there is no run "${runId}"`);
  const looked = store.events(runId).find((e) => e.type === 'looked_up');
  if (!looked && run.code !== 'NO_CRM_RECORD') throw new RulesError(run.code === 'SUSPICIOUS_SIGNAL' || run.code === 'CRM_FAILED' ? 'the agent stopped before it read the CRM, so there is no account to replay' : 'this run is from before the kit kept what the CRM said, so it cannot be replayed. The company record as it was read is missing');
  const { seen_at, ...signal } = store.signal(run.signal_id)!;
  const company = (looked?.data['company'] as Company | undefined) ?? null;
  const drafts = store.drafts(runId);
  const last = drafts.at(-1);
  return {
    signal, age_days: Math.max(0, Math.floor((new Date(run.created_at).getTime() - new Date(seen_at).getTime()) / 8_640_000) / 10),
    company: company && { ...company, contacts: company.contacts.map((c) => ({ ...c, email: `withheld@${company.domain}` })) },
    draft: last ? { subject: last.payload.subject, lines: last.payload.lines } : null,
    record: { status: run.status, ...(run.code ? { code: run.code } : {}), rules: run.rules_hash.slice(0, 12), approved_by: store.approvalsFor(runId).map((a) => a.approver), written: store.executions(runId).filter((x) => x.status === 'done').map((x) => x.kind) },
  };
}

export type Report = { by: string; what: string; cause: string; belongs: string; expect?: string };
export async function reportMisfire(kit: Kit, root: string, runId: string, r: Report): Promise<Frozen> {
  const c = kit.customer();
  if (!r.by.trim()) throw new RulesError('add --by, so it is clear who reported it');
  if (r.what.trim().length < 10) throw new RulesError('add --what, and say what went wrong in a sentence');
  const cause = keyOf(CAUSES, r.cause, '--cause');
  const belongs = keyOf(BELONGS, r.belongs, '--belongs');
  const asked = r.expect ? expectOf(r.expect) : '';
  if (loadFrozen(c, 'misfires').some((m) => m.run === runId)) throw new RulesError('this run already has a misfire report');
  const seen = freeze(kit, runId);
  const n = loadFrozen(c, 'misfires').length + 1;
  const made: Frozen = {
    id: `m${n}`, run: runId, status: 'open', what: r.what.trim(), by: r.by.trim(), on: kit.now().toISOString().slice(0, 10), cause, belongs,
    // A draft that should not exist must be stopped. An account wrongly left alone must reach the queue.
    expect: asked || (seen.draft ? 'stopped' : 'waiting'), ...seen,
  };
  const now = await replay(c, made);
  if (judge(made, now)) throw new RulesError(`replayed today, this already ends as "${now}", which is what was asked for. Nothing was saved`);
  save(c, made);
  kit.store.event('misfire', { text: `${made.by} reported a misfire (${made.id}): ${made.what}`, id: made.id, by: made.by }, kit.now(), runId);
  if (belongs === 'platform') platformNote(root, `- ${made.what} (${c.config.name}, misfire ${made.id}, ${made.on})`);
  return made;
}

export async function closeMisfire(kit: Kit, id: string, by: string, fix: string): Promise<Frozen> {
  const c = kit.customer();
  const m = loadFrozen(c, 'misfires').find((x) => x.id === id);
  if (!m) throw new RulesError(`there is no misfire "${id}" for ${c.config.name}`);
  if (m.status === 'closed') throw new RulesError(`${id} is already closed`);
  if (!by.trim() || fix.trim().length < 5) throw new RulesError('add --by, and --fix with what was changed');
  const got = await replay(c, m);
  if (!judge(m, got)) throw new RulesError(`${id} still goes wrong. Replayed today it ends as "${got}", and it should end as "${m.expect}". Fix a rule or a check first`);
  const closed: Frozen = { ...m, status: 'closed', fix: fix.trim(), closed_by: by.trim(), closed_on: kit.now().toISOString().slice(0, 10), caught_as: got };
  save(c, closed);
  kit.store.event('misfire_closed', { text: `${closed.closed_by} closed misfire ${id}: ${closed.fix}`, id, by: closed.closed_by }, kit.now(), kit.store.run(m.run) ? m.run : null);
  return closed;
}

function save(c: Customer, m: Frozen): void {
  mkdirSync(folder(c), { recursive: true });
  writeFileSync(join(folder(c), `${m.id}.yaml`), `# A real run that went wrong, replayed by "gtm eval ${c.id}". Written by the kit.\n${stringify(m, { lineWidth: 0 })}`);
  mkdirSync(join(c.dir, 'handoff'), { recursive: true });
  writeFileSync(join(c.dir, 'handoff/misfires.md'), `# Misfires: ${c.config.name}

What went wrong while the agent was running here, and the test that now catches each one.
${loadFrozen(c, 'misfires').map((x) => `
## ${x.id}. ${x.what}

- **What happened:** ${x.draft ? `The agent drafted "${x.draft.subject}" for ${x.company?.name ?? x.signal.domain}.` : `The agent left ${x.company?.name ?? x.signal.domain} alone (${(x.record.code ?? 'no code').toLowerCase().replace(/_/g, ' ')}).`} ${x.record.written.length ? 'It was approved and written to the CRM.' : 'Nothing was written to the CRM.'} Reported by ${x.by} on ${x.on}.
- **Cause:** ${CAUSES[x.cause as keyof typeof CAUSES]}. Belongs to: ${BELONGS[x.belongs as keyof typeof BELONGS].toLowerCase()}.
- **Fix:** ${x.fix ? `${x.fix} Closed by ${x.closed_by} on ${x.closed_on}.` : '**Open.**'}
- **Caught by:** \`evals/misfires/${x.id}.yaml\`${x.caught_as ? `, which now ends as "${x.caught_as.toLowerCase().replace(/_/g, ' ')}"` : ', which fails until this is fixed'}.
`).join('')}`);
}

function platformNote(root: string, line: string): void {
  const docs = join(root, 'docs');
  const path = existsSync(docs) ? join(docs, 'PLATFORM-NOTES.md') : join(root, 'PLATFORM-NOTES.md');
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '# Platform notes\n\n';
  writeFileSync(path, `${text.trimEnd()}\n${line}\n`);
}

/** Saves a graded shadow draft as a case that must keep going the same way, or must now be stopped. */
export async function saveGolden(kit: Kit, runId: string): Promise<{ made: Frozen; passes: boolean }> {
  const c = kit.customer();
  if (kit.store.planted(runId)) throw new RulesError('this draft was planted, so it is not real work');
  const graded = kit.store.events(runId).filter((e) => e.type === 'graded').at(-1);
  if (!graded) throw new RulesError('only a graded shadow draft can be saved');
  if (loadFrozen(c, 'golden').some((g) => g.run === runId)) throw new RulesError('this one is already saved');
  const as = graded.data['as'] as string;
  const made: Frozen = {
    id: `g${loadFrozen(c, 'golden').length + 1}`, run: runId, status: 'closed', what: `${as.replace(/_/g, ' ')}${graded.data['why'] ? `: ${graded.data['why']}` : ''}`, by: graded.data['by'] as string, on: graded.at.slice(0, 10),
    grade: as, expect: as === 'wrong_account' || as === 'wrong_facts' ? 'stopped' : 'waiting', ...freeze(kit, runId),
  };
  mkdirSync(join(c.dir, 'evals/golden'), { recursive: true });
  writeFileSync(join(c.dir, 'evals/golden', `${made.id}.yaml`), `# A graded shadow draft, replayed by "gtm eval ${c.id}". Written by the kit.\n${stringify(made, { lineWidth: 0 })}`);
  return { made, passes: judge(made, await replay(c, made)) };
}
