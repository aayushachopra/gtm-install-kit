// Writes hiring-signal.json. The Code node's text lives here so it can be read and changed.
import { writeFileSync } from 'node:fs';
const code = `// Turns the newest matching job posting into one signal, as the exact text that will be signed and sent.
const TITLES = ['inspector', 'field technician'];
const COMPANY = { name: 'Cedar Water Services', domain: 'cedarwater.example' };
// Used while the Apollo step is off. Made up.
const SAMPLE = [{ id: 'sample-1', title: 'Field Inspector', url: 'https://cedarwater.example/jobs/1', posted_at: new Date(Date.now() - 3 * 86400000).toISOString() }];

const postings = $input.first().json.organization_job_postings ?? SAMPLE;
const hit = postings
  .filter((p) => TITLES.some((t) => p.title.toLowerCase().includes(t)))
  .sort((a, b) => String(b.posted_at).localeCompare(String(a.posted_at)))[0];
if (!hit) return [];

const body = JSON.stringify({
  id: 'n8n-' + hit.id,
  type: 'hiring_inspectors',
  domain: COMPANY.domain,
  detail: COMPANY.name + ' is hiring: ' + hit.title,
  source: 'Job posting, sent by n8n',
  seen_at: new Date(hit.posted_at).toISOString(),
  ref: hit.url,
});
const timestamp = String(Math.floor(Date.now() / 1000));
return [{ json: { body, timestamp, to_sign: timestamp + '.' + body } }];`;
const node = (id, name, type, typeVersion, x, parameters, more = {}) => ({ id, name, type: `n8n-nodes-base.${type}`, typeVersion, position: [x, 0], parameters, ...more });
const nodes = [
  node('a1', 'Every morning', 'scheduleTrigger', 1.2, 0, { rule: { interval: [{ field: 'days', triggerAtHour: 7 }] } }),
  node('a2', 'Job postings from Apollo (off)', 'httpRequest', 4.2, 220, {
    url: 'https://api.apollo.io/api/v1/organizations/APOLLO_ORGANIZATION_ID/job_postings', authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', options: {},
  }, { disabled: true, notes: 'Costs one Apollo credit a run. Add a Header Auth credential named x-api-key, then turn this on.' }),
  node('a3', 'Build the signal', 'code', 2, 440, { jsCode: code }),
  node('a4', 'Sign it', 'crypto', 2, 660, { action: 'hmac', type: 'SHA256', value: '={{ $json.to_sign }}', dataPropertyName: 'signature', encoding: 'hex' }),
  node('a5', 'Send it to the kit', 'httpRequest', 4.2, 880, {
    method: 'POST', url: 'http://localhost:4791/fieldnote/signals', sendHeaders: true,
    headerParameters: { parameters: [{ name: 'x-gtm-timestamp', value: '={{ $json.timestamp }}' }, { name: 'x-gtm-signature', value: '={{ $json.signature }}' }] },
    sendBody: true, contentType: 'raw', rawContentType: 'application/json', body: '={{ $json.body }}', options: {},
  }),
];
const connections = Object.fromEntries(nodes.slice(0, -1).map((n, i) => [n.name, { main: [[{ node: nodes[i + 1].name, type: 'main', index: 0 }]] }]));
writeFileSync(new URL('hiring-signal.json', import.meta.url), JSON.stringify({ name: 'Hiring signal to the sales agent', nodes, connections, settings: { executionOrder: 'v1' }, active: false }, null, 2) + '\n');
