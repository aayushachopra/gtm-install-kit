// Every HTTP request to HubSpot goes through here: one version, one set of retry rules, and no customer data in errors.
import { setTimeout as sleep } from 'node:timers/promises';
import { CrmError } from './types.ts';

export const HUBSPOT_VERSION = '2026-09';
export type ApiOptions = { key: string; base?: string; retryMs?: number };

export class HubSpotApi {
  private readonly o: ApiOptions;
  constructor(options: ApiOptions) { this.o = options; }
  /** `shown` replaces the path in error messages, for paths that carry an email address. */
  get(path: string, shown = path) { return this.call('GET', path, undefined, false, shown); }
  /** A POST that only reads, such as a search. */
  query(path: string, body: unknown) { return this.call('POST', path, body, false, path); }
  create(path: string, body: unknown) { return this.call('POST', path, body, true, path); }

  private async call(method: 'GET' | 'POST', path: string, body: unknown, isWrite: boolean, shown: string): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await fetch(`${this.o.base ?? 'https://api.hubapi.com'}${path}`, {
          method,
          headers: { authorization: `Bearer ${this.o.key}`, 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
          redirect: 'error',
        });
      } catch {
        // A timeout on a write might still have landed, so it is never repeated.
        if (isWrite || attempt >= 3) throw new CrmError(`HubSpot did not answer ${method} ${shown}`, !isWrite);
        await sleep((this.o.retryMs ?? 1000) * attempt);
        continue;
      }
      if (response.ok) {
        try { return await response.json(); } catch { throw new CrmError(`HubSpot sent an unreadable answer to ${method} ${shown}`, !isWrite); }
      }
      // 429 means HubSpot refused the request, so trying again is safe even for a write.
      if (response.status === 429 && attempt < 4) { await sleep((this.o.retryMs ?? 1000) * 2 ** attempt); continue; }
      if (response.status >= 500 && !isWrite && attempt < 3) { await sleep((this.o.retryMs ?? 1000) * attempt); continue; }
      const why = response.status === 401 ? 'the service key is wrong or was revoked'
        : response.status === 403 ? 'the service key is missing a scope'
        : response.status === 429 ? 'the rate limit was reached' : `it answered ${response.status}`;
      // The response body can repeat customer data, so it stays out of errors and logs.
      throw new CrmError(`HubSpot refused ${method} ${shown}: ${why}`, !isWrite || response.status < 500, response.status);
    }
  }
}
