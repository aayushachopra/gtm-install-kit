// The only file that changes a customer's mode: into shadow, live, and back again.
// It never writes to a CRM and never approves a draft.
import { entitlementsMatch, loadCriteria, signatureLine } from './criteria.ts';
import type { Decision, Kit } from '../workflow/engine.ts';
import { approverNamed, approversListed } from '../fit/policy.ts';
import { status, type Evidence } from './status.ts';
import { bar, gradesOf, progress } from './shadow.ts';

const no = (code: string, detail: string): Decision => ({ ok: false, code, detail });
const approver = (kit: Kit, by: string): Decision | null => approverNamed(kit.customer(), by) ? null : no('NOT_AN_APPROVER', `${by || 'nobody'} is not an approver for ${kit.customer().config.name}. ${approversListed(kit.customer())}`);
/** The name as the customer file lists it, so that is what the record holds. */
const listed = (kit: Kit, by: string) => approverNamed(kit.customer(), by) ?? by;
const NOTHING = 'Nothing can be approved or written.';

export function enterShadow(kit: Kit, by: string, evidence: Evidence, root: string): Decision {
  const wrong = approver(kit, by);
  if (wrong) return wrong;
  by = listed(kit, by);
  if (kit.store.mode().mode === 'shadow') return no('NO_CHANGE', 'already in shadow');
  if (kit.store.mode().mode === 'approval') return no('NO_CHANGE', 'already live. To go back, run gtm rollback');
  const open = status(kit, evidence, root).stages.slice(0, 2).flatMap((s) => s.checks).filter((c) => c.required && c.state !== 'pass' && c.state !== 'not_needed');
  if (open.length) return no('NOT_READY', `stages 1 and 2 come first. Still open: ${open.map((c) => `${c.plain.toLowerCase()} (${c.detail})`).join('; ')}`);
  kit.store.event('mode', { mode: 'shadow', by, text: `${by} started shadow. ${NOTHING}` }, kit.now());
  return { ok: true, detail: `In shadow. The agent reads and drafts. ${NOTHING}`, records: [] };
}

export function goLive(kit: Kit, by: string, evidence: Evidence): Decision {
  const { store, now } = kit;
  return store.tx(() => {
    const wrong = approver(kit, by);
    if (wrong) return wrong;
    by = listed(kit, by);
    if (store.mode().mode !== 'shadow') return no('NOT_IN_SHADOW', 'only a customer in shadow can go live');
    const customer = kit.customer();
    const criteria = loadCriteria(customer.dir);
    if (criteria?.status !== 'confirmed') return no('NOT_READY', 'nobody has signed the acceptance criteria');
    if (!entitlementsMatch(customer, criteria)) return no('NOT_READY', signatureLine(customer, criteria).detail);
    if (evidence.rulesHash !== customer.rulesHash) return no('NOT_READY', 'the rules changed while this was being checked. Try again');
    const checks = bar(kit, criteria, evidence.evals);
    const open = checks.filter((c) => c.state !== 'pass');
    if (open.length) return no('BAR_NOT_MET', `the agreed bar is not met: ${open.map((c) => `${c.plain.toLowerCase()} (${c.detail})`).join('; ')}`);
    const p = progress(kit);
    store.event('go_live', {
      text: `${by} recorded go-live. ${p.graded} drafts graded by ${p.graders.join(' and ')}, ${Math.floor(p.rate * 100)}% good as they were or after a small edit. Back to shadow if: ${criteria.rollback_trigger}.`,
      decision: 'go', by, owner: criteria.owner, rollback_trigger: criteria.rollback_trigger, rules_hash: customer.rulesHash, evidence: { ...p, bar: checks.map((c) => ({ plain: c.plain, detail: c.detail })) },
    }, now());
    // Planted drafts, and drafts a reviewer called wrong, must not turn into something that can be approved.
    for (const run of store.runs().filter((r) => r.status === 'waiting')) {
      const why = store.planted(run.id) ? 'it was planted to check the review' : gradesOf(kit, run.id).some((e) => ['wrong_account', 'wrong_facts'].includes(e.data['as'] as string)) ? 'a reviewer graded it wrong' : null;
      if (why) { store.setRun(run.id, { status: 'blocked', code: 'CLOSED_AFTER_SHADOW', detail: why }); store.event('closed', { text: `Closed at go-live, because ${why}. Nothing was written.` }, now(), run.id); }
    }
    store.event('mode', { mode: 'approval', by, text: `${by} turned on approvals. Every CRM entry still needs a person.` }, now());
    return { ok: true, detail: 'Live. Every CRM entry still needs a person to approve it.', records: [] };
  });
}

export function noGo(kit: Kit, by: string, why: string): Decision {
  const wrong = approver(kit, by);
  if (wrong) return wrong;
  by = listed(kit, by);
  if (kit.store.mode().mode !== 'shadow') return no('NOT_IN_SHADOW', 'this decision is for a customer in shadow');
  if (why.trim().length < 5) return no('NEEDS_REASON', 'say why, so the next session knows what to fix');
  kit.store.event('no_go', { text: `${by} recorded no-go. ${why.trim()}`, decision: 'no-go', by, why: why.trim(), evidence: progress(kit) }, kit.now());
  return { ok: true, detail: 'No-go recorded. Still in shadow.', records: [] };
}

/** One command, one person, no meeting. */
export function rollback(kit: Kit, by: string, why: string): Decision {
  const { store, now } = kit;
  return store.tx(() => {
    const wrong = approver(kit, by);
    if (wrong) return wrong;
    by = listed(kit, by);
    if (store.mode().mode !== 'approval') return no('NO_CHANGE', 'not live, so there is nothing to roll back');
    if (why.trim().length < 5) return no('NEEDS_REASON', 'say what happened, in a few words');
    const voided = store.voidApprovals(now());
    store.event('rollback', { text: `${by} went back to shadow. ${why.trim()} ${voided} unused approval(s) cancelled.`, by, why: why.trim(), voided }, now());
    store.event('mode', { mode: 'shadow', by, text: `Back in shadow. ${NOTHING}` }, now());
    return { ok: true, detail: `Back in shadow. ${NOTHING}`, records: [] };
  });
}
