// Every HTTP request to Salesforce goes through here: one version, one sign-in, one set of retry rules, and no customer data in errors.
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { CrmError } from './types.ts';

export const SALESFORCE_VERSION = 'v67.0';
/** A My Domain host. The shared login host is refused, because the client credentials flow does not work there. */
export const MY_DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.my\.salesforce\.com$/;
export type SalesforceApiOptions = { domain: string; clientId: string; clientSecret: string; /** For tests: where requests go instead of the real host. */ base?: string; retryMs?: number };

const Token = z.object({ access_token: z.string().min(1), instance_url: z.string() });
const Created = z.object({ id: z.string(), success: z.literal(true) });
const DATA = `/services/data/${SALESFORCE_VERSION}`;
const hostOf = (url: string) => { try { const u = new URL(url); return u.protocol === 'https:' ? u.host : ''; } catch { return ''; } };

export class SalesforceApi {
  private readonly o: SalesforceApiOptions;
  /** Held in memory only. Never written to a file, a log or an error. */
  private session: { token: string; base: string } | null = null;
  constructor(options: SalesforceApiOptions) {
    if (!MY_DOMAIN.test(options.domain)) throw new CrmError('SALESFORCE_DOMAIN is not a My Domain host. Fix: copy it from Setup > My Domain. It ends in .my.salesforce.com, with no https:// in front', true);
    this.o = options;
  }

  get(path: string) { return this.call('GET', `${DATA}${path}`, undefined, false, path); }
  /** The query text can hold a domain or a record id, so it is left out of errors. */
  query(soql: string) { return this.call('GET', `${DATA}/query?q=${encodeURIComponent(soql)}`, undefined, false, '/query'); }
  async create(object: string, body: unknown): Promise<string> {
    const made = Created.safeParse(await this.call('POST', `${DATA}/sobjects/${encodeURIComponent(object)}`, body, true, `/sobjects/${object}`, 201));
    if (!made.success) throw new CrmError('Salesforce accepted the write but did not return an id', false);
    return made.data.id;
  }

  /** Signs in with the client credentials flow. Nothing has been written when this fails, so the failure is certain. */
  private async signIn(): Promise<{ token: string; base: string }> {
    if (this.session) return this.session;
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await fetch(`${this.o.base ?? `https://${this.o.domain}`}/services/oauth2/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
          body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.o.clientId, client_secret: this.o.clientSecret }).toString(),
          signal: AbortSignal.timeout(15_000),
          redirect: 'error',
        });
      } catch {
        if (attempt >= 3) throw new CrmError('Salesforce did not answer the sign-in', true);
        await sleep((this.o.retryMs ?? 1000) * attempt);
        continue;
      }
      if (response.status >= 500 && attempt < 3) { await sleep((this.o.retryMs ?? 1000) * attempt); continue; }
      // The answer can repeat the client id, so it stays out of errors and logs.
      if (!response.ok) throw new CrmError(`Salesforce refused the sign-in (it answered ${response.status}). Fix: check SALESFORCE_CLIENT_ID and SALESFORCE_CLIENT_SECRET, tick "Enable Client Credentials Flow" on the app, and give it a Run As user`, true, response.status);
      const parsed = Token.safeParse(await response.json().catch(() => null));
      if (!parsed.success) throw new CrmError('Salesforce answered the sign-in in a shape this kit does not know', true);
      // The token is only ever sent to a Salesforce My Domain host.
      if (!MY_DOMAIN.test(hostOf(parsed.data.instance_url))) throw new CrmError('Salesforce named an instance that is not a My Domain host, so the sign-in was not used', true);
      this.session = { token: parsed.data.access_token, base: this.o.base ?? `https://${hostOf(parsed.data.instance_url)}` };
      return this.session;
    }
  }

  private async call(method: 'GET' | 'POST', path: string, body: unknown, isWrite: boolean, shown: string, expect?: number): Promise<unknown> {
    let signedInAgain = false;
    for (let attempt = 1; ; attempt++) {
      const session = await this.signIn();
      let response: Response;
      try {
        response = await fetch(`${session.base}${path}`, {
          method,
          headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json', accept: 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
          redirect: 'error',
        });
      } catch {
        // A timeout on a write might still have landed, so it is never repeated.
        if (isWrite || attempt >= 3) throw new CrmError(`Salesforce did not answer ${method} ${shown}`, !isWrite);
        await sleep((this.o.retryMs ?? 1000) * attempt);
        continue;
      }
      // 401 means the request was refused before it ran, so one more try with a new sign-in is safe even for a write.
      if (response.status === 401 && !signedInAgain) { signedInAgain = true; this.session = null; continue; }
      if (response.ok) {
        if (expect !== undefined && response.status !== expect) throw new CrmError(`Salesforce answered ${response.status} to ${method} ${shown}, and ${expect} was expected`, !isWrite);
        try { return await response.json(); } catch { throw new CrmError(`Salesforce sent an unreadable answer to ${method} ${shown}`, !isWrite); }
      }
      if (response.status >= 500 && !isWrite && attempt < 3) { await sleep((this.o.retryMs ?? 1000) * attempt); continue; }
      const why = response.status === 400 ? 'it refused the request as malformed'
        : response.status === 401 ? 'the sign-in was refused'
        : response.status === 403 ? "the Run As user lacks permission, or the org's API limit is used"
        : response.status === 404 ? 'it was not found' : `it answered ${response.status}`;
      // The response body can repeat customer data, so it stays out of errors and logs.
      throw new CrmError(`Salesforce refused ${method} ${shown}: ${why}`, !isWrite || response.status < 500, response.status);
    }
  }
}
