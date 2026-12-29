// The words a person and the CRM task see: the email, the seller's next steps and who holds the budget.
import type { Play, Write } from '../fit/rules.ts';
import type { Payload } from './store.ts';

const ACTION: Record<Write, string> = { create_task: 'a task to send this email', log_note: 'a note on the company record' };

export const describeWrites = (writes: Write[]) => writes.map((w) => ACTION[w]).join(' and ');

export const bodyText = (payload: Payload) => payload.lines.map((l) => l.say).join('\n\n');

/** What comes after the email, for the approver and for the task: the seller's own next steps, and who holds the budget. */
export function afterEmail(payload: Payload, play: Play | undefined): { steps: string[]; budget: string } {
  const steps = (payload.follow_up ?? []).map((s) => `Day ${s.day}, ${s.channel}: ${s.do}`);
  const budget = payload.budget_owner ? `Budget owner on record: ${payload.budget_owner.name}, ${payload.budget_owner.title}. This draft goes to ${payload.contact.name}.`
    // Nobody else holds the budget, and the person this goes to has one of the play's own budget titles.
    : play?.budget_owner.some((t) => payload.contact.title.toLowerCase().includes(t.toLowerCase())) ? `This draft goes to the budget owner on record: ${payload.contact.name}, ${payload.contact.title}.`
    : play?.budget_owner.length ? `No budget owner on record. Titles to look for: ${play.budget_owner.join(', ')}.` : '';
  return { steps, budget };
}

const AFTER = 'After this email (yours to do; nothing here is sent for you):';

export function afterText(payload: Payload, play: Play | undefined): string {
  const { steps, budget } = afterEmail(payload, play);
  return [steps.length ? `${AFTER}\n${steps.map((s) => `- ${s}`).join('\n')}` : '', budget].filter(Boolean).map((part) => `\n\n${part}`).join('');
}
