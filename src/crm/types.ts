import type { Facts, Write } from '../fit/rules.ts';
import type { Provenance } from '../news/sources/types.ts';

export type Contact = { id: string; name: string; title: string; email: string; doNotContact: boolean };
export type Company = { id: string; name: string; domain: string; doNotContact: boolean; facts: Facts; notes: string[]; contacts: Contact[]; /** Where a fact came from, when it was not the CRM. */ provenance?: Record<string, Provenance> };
/** marker is unique to one approved write, so a write that timed out can be looked for later. */
export type CrmWrite = { kind: Write; companyId: string; title: string; body: string; dueAt: Date; marker: string };

/** There is no update, delete or send here, and that is the point. */
export interface Crm {
  readonly label: string;
  readonly live: boolean;
  findCompany(domain: string): Promise<Company | null>;
  write(write: CrmWrite): Promise<string>;
  /** The record carrying this marker, or null if the CRM has none. */
  findWrite(companyId: string, kind: Write, marker: string): Promise<string | null>;
  /** Names and domains to pick from on the page. Only the sample CRM offers this. */
  list?(): { name: string; domain: string }[];
  /** One plain-English line per problem. Empty means ready. */
  diagnose(): Promise<string[]>;
}

export class CrmError extends Error {
  /** true: the CRM said no, so nothing was written. false: we cannot tell. */
  readonly certain: boolean;
  /** The HTTP status, when there was one. */
  readonly status: number | null;
  constructor(message: string, certain: boolean, status: number | null = null) { super(message); this.certain = certain; this.status = status; }
}
