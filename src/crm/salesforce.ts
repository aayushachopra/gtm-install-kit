// Salesforce REST API with the client credentials flow. Reads accounts and contacts; creates tasks. Account notes are not read.
import { z } from 'zod';
import { cleanHost, toFact, type Facts, type Write } from '../fit/rules.ts';
import type { SalesforceApi } from './salesforce-api.ts';
import { CrmError, type Company, type Contact, type Crm, type CrmWrite } from './types.ts';

const Records = z.object({ records: z.array(z.record(z.string(), z.unknown())) });
const Describe = z.object({ fields: z.array(z.looseObject({
  name: z.string(), type: z.string().optional(), filterable: z.boolean().optional(), createable: z.boolean().optional(),
  picklistValues: z.array(z.looseObject({ value: z.string(), active: z.boolean().optional() })).optional(),
})) });

// Everything that goes into a query is checked against one of these first, then escaped.
const DOMAIN = /^[a-z0-9.-]{3,200}$/;
const RECORD_ID = /^[a-zA-Z0-9]{15,18}$/;
const MARKER = /^\[gtm-kit [a-z0-9-]+\]$/;
const FIELD = /^[A-Za-z][A-Za-z0-9_]*$/;
/** For a value inside quotes in SOQL. Inside LIKE, % and _ are wildcards, so they are escaped as well. */
const quoted = (value: string, like = false) => { const safe = value.replace(/\\/g, '\\\\').replace(/'/g, "\\'"); return like ? safe.replace(/%/g, '\\%').replace(/_/g, '\\_') : safe; };
const checked = (value: string, shape: RegExp, what: string) => { if (!shape.test(value)) throw new CrmError(`${what} is not in a form Salesforce can be asked about, so nothing was sent`, true); return value; };
/** "https://www.Example.com/about" -> "example.com". Read the same way as a signal's domain. */
const hostOf = (website: unknown) => cleanHost(website) ?? '';
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

/** What kind of field a mapped name is in this org: Salesforce's own type word, and for a picklist the values in use. */
export type FieldKind = { column: string; type: string; values: string[] };
export type SalesforceOptions = { fields: Record<string, string>; doNotContactField: string; /** A text field on Activity, so a write can be found again. */ markerField: string; api: SalesforceApi };

export class SalesforceCrm implements Crm {
  readonly label = 'Salesforce';
  readonly live = true;
  private readonly o: SalesforceOptions;
  constructor(options: SalesforceOptions) {
    for (const name of [options.doNotContactField, options.markerField, ...Object.values(options.fields)]) checked(name, FIELD, `the field name "${name.slice(0, 60)}"`);
    this.o = options;
  }

  async findCompany(domain: string): Promise<Company | null> {
    checked(domain, DOMAIN, 'the domain');
    const dnc = this.o.doNotContactField;
    const columns = [...new Set(['Id', 'Name', 'Website', dnc, ...Object.values(this.o.fields)])];
    const { records } = Records.parse(await this.o.api.query(`SELECT ${columns.join(', ')} FROM Account WHERE Website LIKE '%${quoted(domain, true)}%' LIMIT 20`));
    // LIKE also finds "notexample.com" and "example.com.evil.example", so the host is compared exactly here.
    const rows = records.filter((r) => hostOf(r['Website']) === domain);
    if (rows.length > 1) throw new CrmError(`Salesforce has more than one account for ${domain}. Merge them first`, true);
    const row = rows[0];
    if (!row) return null;
    // A field the Run As user cannot see is left out of the answer. Do not read that as "fine to contact".
    if (typeof row[dnc] !== 'boolean') throw new CrmError(`Salesforce did not return a checkbox "${dnc}" on Account, so do-not-contact cannot be checked`, true);
    const id = checked(text(row['Id']), RECORD_ID, 'the account id Salesforce returned');
    const facts: Facts = {};
    for (const [field, column] of Object.entries(this.o.fields)) {
      const value = row[column];
      if (typeof value === 'number' || typeof value === 'boolean') facts[field] = value;
      else if (typeof value === 'string' && value.trim() !== '') facts[field] = toFact(value);
    }
    return { id, name: text(row['Name']) || domain, domain, facts, contacts: await this.contacts(id), doNotContact: row[dnc] === true, notes: [] };
  }

  private async contacts(accountId: string): Promise<Contact[]> {
    const { records } = Records.parse(await this.o.api.query(`SELECT Id, FirstName, LastName, Title, Email, HasOptedOutOfEmail FROM Contact WHERE AccountId = '${quoted(accountId)}' AND Email != null LIMIT 500`));
    return records.filter((r) => text(r['Email'])).map((r) => {
      if (typeof r['HasOptedOutOfEmail'] !== 'boolean') throw new CrmError('Salesforce did not return "Email Opt Out" for a contact, so an opt-out cannot be checked', true);
      return { id: text(r['Id']), name: [text(r['FirstName']), text(r['LastName'])].filter(Boolean).join(' ') || text(r['Email']), title: text(r['Title']), email: text(r['Email']), doNotContact: r['HasOptedOutOfEmail'] === true };
    });
  }

  async write(write: CrmWrite): Promise<string> {
    checked(write.companyId, RECORD_ID, 'the account id');
    checked(write.marker, MARKER, 'the marker');
    const note = write.kind === 'log_note';
    // The marker is in the text as well, so a person can see where the entry came from. It is never cut off.
    const tail = `\n\n${write.marker}`;
    return this.o.api.create('Task', {
      Subject: `${note ? 'Note: ' : ''}${write.title}`.slice(0, 255),
      Description: `${write.body.slice(0, 32_000 - tail.length)}${tail}`,
      WhatId: write.companyId,
      ActivityDate: write.dueAt.toISOString().slice(0, 10),
      Status: note ? 'Completed' : 'Not Started',
      Priority: 'Normal',
      [this.o.markerField]: write.marker,
    });
  }

  async findWrite(companyId: string, _kind: Write, marker: string): Promise<string | null> {
    checked(companyId, RECORD_ID, 'the account id');
    checked(marker, MARKER, 'the marker');
    const { records } = Records.parse(await this.o.api.query(`SELECT Id FROM Task WHERE WhatId = '${quoted(companyId)}' AND ${this.o.markerField} = '${quoted(marker)}' LIMIT 2`));
    if (records.length > 1) throw new CrmError('two Salesforce tasks carry the same marker', true);
    return records[0] ? text(records[0]['Id']) : null;
  }

  async diagnose(): Promise<string[]> {
    const fieldsOf = async (object: string) => new Map(Describe.parse(await this.o.api.get(`/sobjects/${object}/describe`)).fields.map((f) => [f.name, f]));
    let account, contact, task;
    try { [account, contact, task] = [await fieldsOf('Account'), await fieldsOf('Contact'), await fieldsOf('Task')]; } catch (error) {
      if (!(error instanceof CrmError)) throw error;
      return [`${error.message}. Fix: check the three SALESFORCE_ values in .env, and that the Run As user can use the API and read Account, Contact and Task.`];
    }
    const problems: string[] = [];
    for (const [field, column] of Object.entries(this.o.fields)) {
      if (!account.has(column)) problems.push(`"${field}" points at the Account field "${column}", which does not exist or is hidden from the Run As user. Fix: correct it under crm.fields in customer.yaml, or give the Run As user's profile read access to it.`);
    }
    const dnc = account.get(this.o.doNotContactField);
    if (!dnc) problems.push(`Salesforce has no Account field "${this.o.doNotContactField}" that the Run As user can see. Fix: create it as a checkbox on Account, or correct do_not_contact_field in customer.yaml.`);
    else if (dnc.type !== 'boolean') problems.push(`The Account field "${this.o.doNotContactField}" is not a checkbox. Fix: point do_not_contact_field in customer.yaml at a checkbox field.`);
    if (!contact.has('HasOptedOutOfEmail')) problems.push('The Run As user cannot see "Email Opt Out" on Contact, so an opt-out cannot be checked. Fix: give the Run As user\'s profile read access to the Email Opt Out field on Contact.');
    const marker = task.get(this.o.markerField);
    if (!marker || marker.type !== 'string' || marker.filterable !== true || marker.createable !== true) {
      problems.push(`Salesforce tasks have no text field "${this.o.markerField}" that can be set and searched, so an entry could be written twice. Fix: In Setup > Object Manager > Activity > Fields & Relationships, add a Text field of length 255 named Gtm_Marker, and give the Run As user's profile edit access.`);
    }
    const statuses = new Set((task.get('Status')?.picklistValues ?? []).filter((v) => v.active !== false).map((v) => v.value));
    for (const status of ['Not Started', 'Completed']) {
      if (!statuses.has(status)) problems.push(`The Task status "${status}" is missing or inactive. Fix: in Setup > Object Manager > Task > Fields & Relationships > Status, add it back or make it active.`);
    }
    return problems;
  }

  /** For "gtm doctor" only: the kind of each mapped Account field, by the name the rules use. A field the org does not show is left out, and diagnose() reports it. It only reads. */
  async fieldKinds(): Promise<Record<string, FieldKind>> {
    const account = new Map(Describe.parse(await this.o.api.get('/sobjects/Account/describe')).fields.map((f) => [f.name, f]));
    return Object.fromEntries(Object.entries(this.o.fields).flatMap(([field, column]) => {
      const found = account.get(column);
      return found?.type ? [[field, { column, type: found.type, values: (found.picklistValues ?? []).filter((v) => v.active !== false).map((v) => v.value) }]] : [];
    }));
  }

  // For "gtm verify" only. Nothing in the engine calls it.
  async account(): Promise<{ id: string; sandbox: boolean; type: string }> {
    const org = z.object({ records: z.array(z.object({ Id: z.string(), IsSandbox: z.boolean(), OrganizationType: z.string() })).length(1) }).safeParse(await this.o.api.query('SELECT Id, IsSandbox, OrganizationType FROM Organization LIMIT 1'));
    if (!org.success) throw new CrmError('Salesforce did not say what kind of org this is', true);
    const [row] = org.data.records;
    return { id: row!.Id, sandbox: row!.IsSandbox, type: row!.OrganizationType };
  }
}
