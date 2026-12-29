// Has this person unsubscribed? Asked before a draft is written and again before anything reaches the CRM.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { HUBSPOT_VERSION, HubSpotApi, type ApiOptions } from '../../crm/hubspot-api.ts';
import { CrmError } from '../../crm/types.ts';
import type { MarketingSource } from './types.ts';

const Answer = z.object({ status: z.literal('COMPLETE'), results: z.array(z.object({ status: z.enum(['SUBSCRIBED', 'UNSUBSCRIBED', 'NOT_SPECIFIED']) })) });

export class HubSpotMarketing implements MarketingSource {
  readonly label = 'HubSpot email preferences'; readonly live = true;
  private readonly get: HubSpotApi['get'] | null;
  /** null when there is no key. It then answers "cannot tell" to everything. */
  constructor(options: ApiOptions | null) { const api = options && new HubSpotApi(options); this.get = api && api.get.bind(api); }
  private async preference(email: string): Promise<boolean | null> {
    const at = (who: string) => `/communication-preferences/${HUBSPOT_VERSION}/statuses/${who}/unsubscribe-all?channel=EMAIL`;
    // An answer in any other shape is not a "no".
    const parsed = Answer.safeParse(await this.get!(at(encodeURIComponent(email)), at('(one contact)')));
    return parsed.success ? parsed.data.results.some((r) => r.status === 'UNSUBSCRIBED') : null;
  }
  async optedOut(email: string) {
    if (!this.get) return null;
    try { return await this.preference(email); } catch (error) { if (error instanceof CrmError) return null; throw error; }
  }
  async diagnose() {
    if (!this.get) return ['HUBSPOT_SERVICE_KEY is not set, so unsubscribes cannot be checked. Fix: add the key to .env.'];
    try { return await this.preference('install-check@example.com') === null ? ['HubSpot answered in a shape this kit does not know. Fix: compare it with the communication preferences reference.'] : []; } catch (error) {
      if (!(error instanceof CrmError)) throw error;
      return [`${error.message}. Fix: add the communication preferences read scope to the service key.`];
    }
  }
}

/** The stand-in: a file listing who unsubscribed. */
export class SampleMarketing implements MarketingSource {
  readonly label = 'sample unsubscribe list (a file on this computer)'; readonly live = false;
  private readonly path: string;
  constructor(customerDir: string) { this.path = join(customerDir, 'samples/marketing.json'); }
  /** The list, or null when the file is missing, is not JSON or is not a list of addresses. Null is "cannot tell", so nothing is drafted. */
  private list(): string[] | null {
    if (!existsSync(this.path)) return null;
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(this.path, 'utf8')); } catch (error) { if (!(error instanceof SyntaxError)) throw error; return null; }
    const list = z.object({ unsubscribed: z.array(z.string()) }).safeParse(raw);
    return list.success ? list.data.unsubscribed : null;
  }
  async optedOut(email: string) {
    const list = this.list();
    return list ? list.some((e) => e.toLowerCase() === email.toLowerCase()) : null;
  }
  async diagnose() {
    if (!existsSync(this.path)) return ['samples/marketing.json is missing, so unsubscribes cannot be checked. Fix: add it, or set sources.marketing in customer.yaml.'];
    return this.list() ? [] : ['samples/marketing.json cannot be read as a list of who unsubscribed, so unsubscribes cannot be checked and nothing will be drafted. Fix: make it valid JSON that reads { "unsubscribed": [ "name@example.com" ] }. An empty list is [ ].'];
  }
}
