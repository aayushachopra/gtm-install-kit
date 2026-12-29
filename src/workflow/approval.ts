// A person's decision on a draft: approve, reject or edit. Nothing here writes to a CRM.
import { checkDraft } from '../drafting/draft.ts';
import { approverNamed } from '../fit/policy.ts';
import { execute } from './execute.ts';
import { decidable, partlyWritten, refuse } from './gate.ts';
import { no, type Decision, type Kit } from './kit.ts';
import { hash, newId, type Payload } from './store.ts';

export const REJECT_REASONS = { account: 'Wrong account', timing: 'Wrong time', person: 'Wrong person', message: 'Wrong message' } as const;

export type RejectReason = keyof typeof REJECT_REASONS;

/** Phase one of approval: a single-use grant bound to the payload hash, rules hash, account and approver. Writes nothing to the CRM. */
export function issueApproval(kit: Kit, runId: string, by: string, seenHash: string): { ok: true; approvalId: string } | Decision {
  const customer = kit.customer();
  const approver = approverNamed(customer, by) ?? by;
  return kit.store.tx(() => {
    const checked = decidable(kit, customer, runId, approver, seenHash);
    if ('ok' in checked) return refuse(kit, runId, checked);
    const { draft } = checked;

    const id = newId();
    const expires = new Date(kit.now().getTime() + customer.limits.approval_expires_minutes * 60_000);
    kit.store.addApproval({
      id, draft_id: draft.id, payload_hash: draft.payload_hash, rules_hash: customer.rulesHash, target: draft.payload.company.id, approver,
      created_at: kit.now().toISOString(), expires_at: expires.toISOString(), spent_at: null,
    });

    kit.store.event('approved', { text: `${approver} approved version ${draft.version} of the draft.`, by: approver }, kit.now(), runId);
    return { ok: true as const, approvalId: id };
  });
}

export async function approve(kit: Kit, runId: string, by: string, seenHash: string): Promise<Decision> {
  const a = issueApproval(kit, runId, by, seenHash);
  return 'approvalId' in a ? execute(kit, runId, a.approvalId) : a;
}

export function reject(kit: Kit, runId: string, by: string, seenHash: string, reason: string, note = ''): Decision {
  const customer = kit.customer();
  by = approverNamed(customer, by) ?? by;
  return kit.store.tx(() => {
    const d = decidable(kit, customer, runId, by, seenHash);
    if ('ok' in d) return refuse(kit, runId, d);
    const part = partlyWritten(kit, runId);
    if (part) return part;
    if (!Object.hasOwn(REJECT_REASONS, reason)) return no('NEEDS_REASON', 'choose a reason, so the rules can improve');
    const why = REJECT_REASONS[reason as RejectReason];
    kit.store.setRun(runId, { status: 'rejected', code: 'REJECTED', detail: why });
    kit.store.event('rejected', { text: `${by} rejected it. ${why}.${note ? ` "${note.slice(0, 300)}"` : ''} Nothing was written.`, by, reason, note: note.slice(0, 300) }, kit.now(), runId);
    return { ok: true, detail: 'Rejected. Nothing was written.', records: [] };
  });
}

/** A person rewrites the draft. It becomes a new version, is checked like any other, and still needs approval. */
export function edit(kit: Kit, runId: string, by: string, seenHash: string, subject: string, says: string[]): Decision {
  const customer = kit.customer();
  by = approverNamed(customer, by) ?? by;
  return kit.store.tx(() => {
    const d = decidable(kit, customer, runId, by, seenHash);
    if ('ok' in d) return refuse(kit, runId, d);
    const part = partlyWritten(kit, runId);
    if (part) return part;
    const old = d.draft.payload;
    if (says.length !== old.lines.length) return no('BAD_EDIT', 'the edit does not match the draft');
    const clean = (s: string) => s.replace(/\r\n/g, '\n').trim();
    const lines = old.lines.map((l, i) => ({ say: clean(says[i]!), evidence: l.evidence })).filter((l) => l.say);
    const play = customer.plays.find((p) => p.id === old.play.id)!;
    const problems = checkDraft({ subject: clean(subject), lines }, old.evidence, customer, play);
    if (problems.length) return no(problems[0]!.code, `your edit was not saved: ${problems.map((p) => p.detail).join('; ')}`);
    const payload: Payload = { ...old, subject: clean(subject), lines };
    kit.store.addDraft({ id: newId(), run_id: runId, version: d.draft.version + 1, payload, payload_hash: hash(payload), author: by, created_at: d.draft.created_at });
    kit.store.event('edited', { text: `${by} edited the draft. Version ${d.draft.version + 1} passed the checks and needs approval.`, by }, kit.now(), runId);
    return { ok: true, detail: 'Edit saved and checked. Read it once more, then approve.', records: [] };
  });
}
