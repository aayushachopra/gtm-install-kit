import { describe, expect, it } from 'vitest';
import type { Contact } from '../../src/crm/types.ts';
import { plan } from '../../src/fit/policy.ts';
import { kitFor } from '../helpers.ts';

const LEAD = 'nobody who can be contacted holds one of these titles: ';
/** The plan for a real sample account whose contacts are swapped for the ones given. */
async function withContacts(make: (title: string) => Contact[]) {
  const { kit, signal } = kitFor(); const c = kit.customer(); const company = (await kit.crm.findCompany('cedarwater.example'))!;
  const play = c.plays.find((p) => p.signal === signal('F01').type)!;
  company.contacts = make(play.audience[0]!);
  return { stop: plan(c, signal('F01'), company, kit.now()), titles: play.audience.join(', '), play: play.id };
}
const person = (id: string, title: string, doNotContact: boolean): Contact => ({ id, name: `Person ${id}`, title, email: `${id}@cedarwater.example`, doNotContact });

describe('the reason nobody can be contacted', () => {
  it('says how many people with the right title have opted out of email', async () => {
    const one = await withContacts((t) => [person('a', t, true), person('b', 'Receptionist', false)]);
    expect(one.stop).toEqual({ result: 'skipped', code: 'NO_CONTACT', detail: `${LEAD}${one.titles}. 1 has opted out of email`, rule: one.play });
    const two = await withContacts((t) => [person('a', t, true), person('b', t, true)]);
    expect(two.stop).toMatchObject({ code: 'NO_CONTACT', detail: `${LEAD}${two.titles}. 2 have opted out of email` });
  });
  it('does not count an opt-out by someone whose title is not on the list', async () => {
    const r = await withContacts(() => [person('a', 'Receptionist', true)]);
    expect(r.stop).toMatchObject({ code: 'NO_CONTACT', detail: `${LEAD}${r.titles}. The CRM has nobody with one of these titles and an email address` });
  });
  it('says the CRM has nobody with the title and an email address when no contact came back', async () => {
    // HubSpot and Salesforce leave out a contact with no email address, so that account arrives here with no contacts.
    const r = await withContacts(() => []);
    expect(r.stop).toMatchObject({ result: 'skipped', code: 'NO_CONTACT', detail: `${LEAD}${r.titles}. The CRM has nobody with one of these titles and an email address` });
  });
  it('still picks a person who can be contacted, whoever else opted out', async () => {
    const r = await withContacts((t) => [person('a', t, true), person('b', t, false)]);
    expect('contact' in r.stop && r.stop.contact.id).toBe('b');
  });
});
