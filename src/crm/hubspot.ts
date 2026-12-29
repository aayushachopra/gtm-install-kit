// HubSpot CRM API, version 2026-09, with a service key. Reads companies, contacts and notes; creates tasks and notes.
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { toFact, type Facts, type Write } from '../fit/rules.ts';
import { HUBSPOT_VERSION, HubSpotApi } from './hubspot-api.ts';
import { CrmError, type Company, type Contact, type Crm, type CrmWrite } from './types.ts';

const Row = z.object({ id: z.string(), properties: z.record(z.string(), z.string().nullable()) });
const Rows = z.object({ results: z.array(Row) });
const Links = z.object({
  results: z.array(z.object({ toObjectId: z.union([z.string(), z.number()]) })),
  paging: z.object({ next: z.object({ after: z.string() }).optional() }).optional(),
});
const API = `/crm/objects/${HUBSPOT_VERSION}`;
const PROPERTIES = `/crm/properties/${HUBSPOT_VERSION}`;
// HubSpot's own ids for "task to company" and "note to company".
const LINK: Record<Write, number> = { create_task: 192, log_note: 190 };
const OBJECT: Record<Write, string> = { create_task: 'tasks', log_note: 'notes' };
const BODY: Record<Write, string> = { create_task: 'hs_task_body', log_note: 'hs_note_body' };

const html = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
const plain = (text: string) => text.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').trim();

export type HubSpotOptions = { fields: Record<string, string>; doNotContactProperty: string; /** A text property with unique values, on tasks and notes. */ markerProperty: string; key: string; base?: string; retryMs?: number };

export class HubSpotCrm implements Crm {
  readonly label = 'HubSpot';
  readonly live = true;
  private readonly o: HubSpotOptions;
  private readonly api: HubSpotApi;
  private lastSearch = 0;
  constructor(options: HubSpotOptions) { this.o = options; this.api = new HubSpotApi(options); }

  async findCompany(domain: string): Promise<Company | null> {
    // Search allows five requests a second.
    const wait = this.lastSearch + 220 - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastSearch = Date.now();
    const { results } = Rows.parse(await this.api.query(`${API}/companies/search`, {
      filterGroups: [{ filters: [{ propertyName: 'domain', operator: 'EQ', value: domain }] }],
      properties: ['name', 'domain', this.o.doNotContactProperty, ...Object.values(this.o.fields)],
      limit: 2,
    }));
    if (results.length > 1) throw new CrmError(`HubSpot has more than one company for ${domain}. Merge them first`, true);
    const row = results[0];
    if (!row) return null;
    // A property nobody created is left out of the answer. Do not read that as "fine to contact".
    if (!(this.o.doNotContactProperty in row.properties)) throw new CrmError(`HubSpot has no company property "${this.o.doNotContactProperty}", so do-not-contact cannot be checked`, true);
    const facts: Facts = {};
    for (const [field, property] of Object.entries(this.o.fields)) {
      const value = row.properties[property];
      if (value !== null && value !== undefined && value !== '') facts[field] = toFact(value);
    }
    const [contacts, notes] = [await this.contacts(row.id), await this.linked(row.id, 'notes', ['hs_note_body'], 20)];
    return {
      id: row.id, name: row.properties['name'] ?? domain, domain, facts, contacts,
      doNotContact: row.properties[this.o.doNotContactProperty] === 'true',
      notes: notes.map((n) => plain(n.properties['hs_note_body'] ?? '')).filter(Boolean),
    };
  }

  private async linked(companyId: string, object: string, properties: string[], max: number) {
    const ids: string[] = [];
    for (let after = ''; ;) {
      const page = Links.parse(await this.api.get(`${API}/companies/${encodeURIComponent(companyId)}/associations/${object}?limit=100${after ? `&after=${encodeURIComponent(after)}` : ''}`));
      ids.push(...page.results.map((r) => String(r.toObjectId)));
      after = page.paging?.next?.after ?? '';
      if (!after) break;
    }
    // Newest records have the highest ids.
    const wanted = ids.sort((a, b) => (BigInt(b) > BigInt(a) ? 1 : -1)).slice(0, max);
    const rows: z.infer<typeof Row>[] = [];
    for (let i = 0; i < wanted.length; i += 100) {
      rows.push(...Rows.parse(await this.api.query(`${API}/${object}/batch/read`, { inputs: wanted.slice(i, i + 100).map((id) => ({ id })), properties })).results);
    }
    return rows;
  }

  private async contacts(companyId: string): Promise<Contact[]> {
    const rows = await this.linked(companyId, 'contacts', ['firstname', 'lastname', 'jobtitle', 'email', 'hs_email_optout'], 500);
    return rows.filter((r) => r.properties['email']).map(({ id, properties: p }) => ({
      id, name: [p['firstname'], p['lastname']].filter(Boolean).join(' ') || p['email']!, title: p['jobtitle'] ?? '', email: p['email']!,
      doNotContact: p['hs_email_optout'] === 'true',
    }));
  }

  async write(write: CrmWrite): Promise<string> {
    const body = html(`${write.body}\n\n${write.marker}`);
    // The marker is in the text as well, so a person can see where the entry came from and older entries can be found.
    const marker = { [this.o.markerProperty]: write.marker };
    const properties = write.kind === 'log_note'
      ? { ...marker, hs_timestamp: new Date().toISOString(), hs_note_body: body }
      : { ...marker, hs_timestamp: write.dueAt.toISOString(), hs_task_subject: write.title, hs_task_body: body, hs_task_status: 'NOT_STARTED', hs_task_type: 'EMAIL' };
    const created = await this.api.create(`${API}/${OBJECT[write.kind]}`, {
      properties,
      associations: [{ to: { id: write.companyId }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: LINK[write.kind] }] }],
    });
    const parsed = z.object({ id: z.string() }).safeParse(created);
    if (!parsed.success) throw new CrmError('HubSpot accepted the write but did not return an id', false);
    return parsed.data.id;
  }

  async findWrite(companyId: string, kind: Write, marker: string) {
    try {
      const found = Row.safeParse(await this.api.get(`${API}/${OBJECT[kind]}/${encodeURIComponent(marker)}?idProperty=${encodeURIComponent(this.o.markerProperty)}`));
      if (found.success) return found.data.id;
    } catch (error) {
      // 404: no record has it. 400: the property is not there. Both mean look the slow way. Anything else is a real failure.
      if (!(error instanceof CrmError) || (error.status !== 404 && error.status !== 400)) throw error;
    }
    const rows = await this.linked(companyId, OBJECT[kind], [BODY[kind]], 500);
    return rows.find((r) => r.properties[BODY[kind]]?.includes(marker))?.id ?? null;
  }

  async diagnose(): Promise<string[]> {
    const problems: string[] = [];
    let names = new Set<string>();
    try {
      const list = z.object({ results: z.array(z.object({ name: z.string() })) }).parse(await this.api.get(`${PROPERTIES}/companies`));
      names = new Set(list.results.map((p) => p.name));
    } catch (error) {
      if (!(error instanceof CrmError)) throw error;
      return [`${error.message}. Fix: open Development > Keys > Service keys in HubSpot, check the key, and add crm.schemas.companies.read.`];
    }
    if (!names.has(this.o.doNotContactProperty)) problems.push(`HubSpot has no company property "${this.o.doNotContactProperty}". Fix: create it as a single checkbox, correct do_not_contact_property in customer.yaml, or run gtm verify with --create-marker-property.`);
    for (const [field, property] of Object.entries(this.o.fields)) {
      if (!names.has(property)) problems.push(`"${field}" points at the HubSpot property "${property}", which does not exist. Fix: correct it under crm.fields in customer.yaml.`);
    }
    for (const object of ['companies', 'contacts', 'notes', 'tasks']) {
      try { await this.api.get(`${API}/${object}?limit=1`); } catch (error) {
        if (!(error instanceof CrmError)) throw error;
        problems.push(`The key cannot read ${object} (${error.message}). Fix: add the scope for ${object} to the service key.`);
      }
    }
    for (const object of ['tasks', 'notes']) if (!(await this.hasMarker(object).catch((e) => { if (e instanceof CrmError) return true; throw e; }))) {
      problems.push(`HubSpot ${object} have no text property "${this.o.markerProperty}" with unique values, so an entry could be written twice. Fix: create it in Settings > Properties and tick "require unique values", or run gtm verify with --create-marker-property.`);
    }
    return problems;
  }

  private async hasMarker(object: string): Promise<boolean> {
    const list = z.object({ results: z.array(z.object({ name: z.string(), hasUniqueValue: z.boolean().optional() })) }).parse(await this.api.get(`${PROPERTIES}/${object}`));
    return list.results.some((p) => p.name === this.o.markerProperty && p.hasUniqueValue === true);
  }

  // The two below are for "gtm verify" only. Nothing in the engine calls them.
  async account(): Promise<{ type: string; portal: string }> {
    const a = z.object({ accountType: z.string(), portalId: z.number() }).safeParse(await this.api.get(`/account-info/${HUBSPOT_VERSION}/details`));
    if (!a.success) throw new CrmError('HubSpot did not say what kind of account this is', true);
    return { type: a.data.accountType, portal: String(a.data.portalId) };
  }
  /** Adds the marker property, and the do-not-contact checkbox, where they are missing. A change to settings, not to anyone's records. */
  async createMarker(): Promise<string[]> {
    const made: string[] = [];
    for (const object of ['tasks', 'notes']) {
      if (await this.hasMarker(object)) continue;
      const groups = z.object({ results: z.array(z.object({ name: z.string() })) }).parse(await this.api.get(`${PROPERTIES}/${object}/groups`));
      if (!groups.results[0]) throw new CrmError(`HubSpot lists no property group for ${object}, so the property has to be created by hand`, true);
      await this.api.create(`${PROPERTIES}/${object}`, { groupName: groups.results[0].name, name: this.o.markerProperty, label: 'GTM kit marker', type: 'string', fieldType: 'text', hasUniqueValue: true });
      made.push(`${this.o.markerProperty} on ${object}`);
    }
    const companies = z.object({ results: z.array(z.object({ name: z.string() })) }).parse(await this.api.get(`${PROPERTIES}/companies`));
    if (!companies.results.some((p) => p.name === this.o.doNotContactProperty)) {
      await this.api.create(`${PROPERTIES}/companies`, { groupName: 'companyinformation', name: this.o.doNotContactProperty, label: 'Do not contact', type: 'enumeration', fieldType: 'booleancheckbox', options: [{ label: 'Yes', value: 'true', displayOrder: 0 }, { label: 'No', value: 'false', displayOrder: 1 }] });
      made.push(`${this.o.doNotContactProperty} on companies`);
    }
    return made;
  }
}
