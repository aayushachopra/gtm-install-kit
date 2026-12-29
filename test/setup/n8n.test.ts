import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { runSignal } from '../../src/workflow/engine.ts';
import { parseSignal } from '../../src/fit/rules.ts';
import { validSignature } from '../../src/screens/web.ts';
import { kitFor, REPO } from '../helpers.ts';

it('the n8n example builds a signal the kit accepts, signed the way the kit checks', async () => {
  type Node = { name: string; type: string; disabled?: boolean; parameters: Record<string, unknown> };
  const flow = JSON.parse(readFileSync(join(REPO, 'examples/n8n/hiring-signal.json'), 'utf8')) as { nodes: Node[] };
  const node = (name: string) => flow.nodes.find((n) => n.name === name)!.parameters;
  const [item] = runInNewContext(`(() => {${node('Build the signal')['jsCode'] as string}})()`, { $input: { first: () => ({ json: {} }) } }) as { json: Record<string, string> }[];
  const fill = (text: unknown, json: Record<string, string>) => String(text).replace(/^=\{\{ \$json\.(\w+) \}\}$/, (_, k: string) => json[k]!);
  const sign = node('Sign it');
  expect(sign).toMatchObject({ action: 'hmac', type: 'SHA256', encoding: 'hex' });
  const json = { ...item!.json, [sign['dataPropertyName'] as string]: createHmac('sha256', 'secret').update(fill(sign['value'], item!.json)).digest('hex') };
  const post = node('Send it to the kit') as { body: string; contentType: string; headerParameters: { parameters: { name: string; value: string }[] } };
  const header = (name: string) => fill(post.headerParameters.parameters.find((p) => p.name === name)!.value, json);
  const body = fill(post.body, json);
  expect(post.contentType).toBe('raw');
  expect(validSignature('secret', header('x-gtm-timestamp'), body, header('x-gtm-signature'), Date.now())).toBe(true);
  expect(validSignature('secret', header('x-gtm-timestamp'), `${body} `, header('x-gtm-signature'), Date.now())).toBe(false);
  const { kit } = kitFor();
  expect((await runSignal(kit, parseSignal(JSON.parse(body)))).ok).toBe(true);
  expect(flow.nodes.find((n) => n.name.includes('Apollo'))!.disabled).toBe(true);
});
