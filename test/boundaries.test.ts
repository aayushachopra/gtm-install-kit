// The safety claims in the README depend on who may call what. These tests read the source and hold it to that.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { buildServer, TOOLS } from '../src/mcp.ts';
import { REPO } from './helpers.ts';

const files = readdirSync(join(REPO, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
const source = Object.fromEntries(files.map((f) => [f, readFileSync(join(REPO, 'src', f), 'utf8')]));
const using = (pattern: RegExp) => files.filter((f) => pattern.test(source[f]!)).sort();
/** Every file in a folder of src/. Finding none fails, so a folder that moves cannot leave its test checking nothing. */
const inFolder = (folder: string) => {
  const found = files.filter((f) => f.startsWith(`${folder}/`));
  expect(found.length, `no files found in src/${folder}`).toBeGreaterThan(0);
  return found;
};
/** The text of one file. A name that matches no file fails, for the same reason. */
const read = (file: string) => {
  expect(files, `src/${file} is not there`).toContain(file);
  return source[file]!;
};

describe('boundaries', () => {
  it('only the engine writes to a CRM, and in one place', () => {
    // verify.ts is the one exception: a single task, only on a test or sandbox account, only from the terminal.
    expect(using(/\bcrm\.write\(/)).toEqual(['setup/verify.ts', 'workflow/execute.ts']);
    expect(read('setup/verify.ts').match(/crm\.write\(/g)).toHaveLength(1);
    expect(read('setup/verify.ts').indexOf('TEST_ACCOUNTS.includes')).toBeLessThan(read('setup/verify.ts').indexOf('crm.write('));
    expect(read('setup/verify.ts').indexOf('SF_TEST_TYPES.includes')).toBeLessThan(read('setup/verify.ts').indexOf('crm.write('));
    expect(using(/from '[^']*\/verify\.ts'/)).toEqual(['cli.ts']);
    expect(read('workflow/execute.ts').match(/crm\.write\(/g)).toHaveLength(1);
  });
  it('a write is reached only through an approval', () => {
    // The charter tests call it directly, to prove that it refuses.
    expect(using(/import \{[^}]*\bexecute\b[^}]*\} from '[^']*\/execute\.ts'/)).toEqual(['quality/evals.ts', 'workflow/approval.ts']);
    expect(read('workflow/approval.ts')).not.toMatch(/\bcrm\b/);
  });
  it('the queue, the wording and the story of a run change nothing', () => {
    for (const f of ['workflow/queue.ts', 'workflow/message.ts', 'workflow/story.ts']) expect(read(f)).not.toMatch(/\.(event|tx|setRun|addRun|addDraft|addSignal|addApproval|spend|voidApprovals|startExecution|finishExecution|write)\(/);
  });
  it('only one file talks to a model', () => expect(using(/@anthropic-ai\/sdk|spawn\(/)).toEqual(['drafting/model.ts']));
  it('a model is only ever asked through a charter', () => expect(using(/\.ask\(/)).toEqual(['drafting/agents.ts']));
  it('only four files make web requests: one each for HubSpot, Salesforce, Apollo and job boards', () => expect(using(/\bfetch\(/)).toEqual(['crm/hubspot-api.ts', 'crm/salesforce-api.ts', 'news/sources/apollo.ts', 'news/sources/jobboards.ts']));
  it('sources only read: no writing, no approving, no change to a CRM', () => {
    const sources = inFolder('news/sources');
    expect(sources.length).toBeGreaterThan(3);
    for (const f of sources) {
      expect(source[f]).not.toMatch(/\b(execute|approve|issueApproval|decideRule)\(|\.write\(|\.create\(|\.query\(|method:/);
      expect(source[f]).not.toMatch(/from '[^']*\/(workflow\/(?!store\.ts)[\w-]+|crm\/(hubspot|local|index))\.ts'/);
    }
  });
  it('only "gtm verify" can say a connection is verified live', () => expect(using(/\bsaveVerified\(/)).toEqual(['setup/connections.ts', 'setup/verify.ts']));
  it('pulling signals hands them to the engine and nothing else', () => expect(read('news/pull.ts')).not.toMatch(/\b(approve|issueApproval|execute|decideRule)\(|\.write\(/));
  it("the plugin gives Claude the kit's own server and no other", () => {
    expect(Object.keys((JSON.parse(readFileSync(join(REPO, 'plugin/.mcp.json'), 'utf8')) as { mcpServers: object }).mcpServers)).toEqual(['gtm']);
  });
  it('deciding uses no model, file, network or CRM connection', () => {
    for (const f of ['fit/policy.ts', 'fit/score.ts']) for (const line of read(f).split('\n').filter((l) => /^import /.test(l) && !/^import type/.test(l))) expect(line).toMatch(/'\.\/(rules|score)\.ts'/);
  });
  it('only go-live, no-go and rollback change the mode', () => expect(using(/event\('mode'/)).toEqual(['quality/evals.ts', 'setup/golive.ts']));
  it('the install status, criteria and shadow grading cannot approve, write or change the mode', () => {
    for (const f of ['setup/status.ts', 'setup/criteria.ts', 'setup/shadow.ts', 'setup/golive.ts', 'quality/misfire.ts', 'quality/insights.ts']) expect(read(f)).not.toMatch(/\b(approve|issueApproval|execute|decideRule|setPaused)\(|\.write\((?!brief)/);
    expect(read('setup/status.ts')).not.toMatch(/\.event\(|enterShadow|goLive|rollback\(/);
    expect(read('setup/shadow.ts')).not.toMatch(/event\('mode'/);
  });
  it('the pages only show things: every change goes through web.ts', () => {
    for (const f of inFolder('screens/ui')) expect(source[f]).not.toMatch(/\b(approve|issueApproval|execute|reject|edit|resolve|setPaused|decideRule|goLive|noGo|rollback|grade|reportMisfire|runSignal)\(|\.event\(|\.write\(|writeFile/);
  });
  it('nothing here can send email', () => expect(using(/nodemailer|smtp|sendgrid|mailgun|\/emails?\b.*POST/i)).toEqual([]));
  it('no customer is named in the engine', () => {
    const names = readdirSync(join(REPO, 'customers'));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(using(new RegExp(name.split('-')[0]!, 'i'))).toEqual([]);
  });
  it('MCP offers exactly five tools, and none approves or writes', async () => {
    expect(read('mcp.ts')).not.toMatch(/\b(approve|issueApproval|execute|reject|edit|resolve|setPaused|decideRule)\(/);
    const [client, server] = InMemoryTransport.createLinkedPair();
    const replies: { id?: number; result?: { tools?: { name: string }[] } }[] = [];
    client.onmessage = (m) => { replies.push(m as never); };
    await buildServer(REPO).connect(server);
    await client.start();
    await client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await client.send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    await expect.poll(() => replies.find((r) => r.id === 2)?.result?.tools?.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
  });
});
