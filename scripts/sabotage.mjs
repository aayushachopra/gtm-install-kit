// Switches off each guard, one at a time, in a copy held in memory, and expects the charter tests to notice.
// Guards are found in the source, so a new one with no test behind it fails here.
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
// Every file in workflow/ is read, so a guard in a new one cannot be missed.
const FILES = ['fit/policy.ts', 'drafting/draft.ts', ...readdirSync(join(root, 'src/workflow')).sort().map((f) => `workflow/${f}`)];
const source = Object.fromEntries(FILES.map((f) => [f, readFileSync(join(root, 'src', f), 'utf8')]));
const CODE = /(?:\b(?:no|blocked|skipped|add)\(|\(\{ code: |\[\{ code: )'([A-Z][A-Z_]{3,})'/g;

/** Guards that are not a plain "if". Each is the text to find and what to put there. */
const BY_HAND = [
  ['fit/policy.ts', "p.allow === 'never' ? blocked('FORBIDDEN_ACTION'", "false ? blocked('FORBIDDEN_ACTION'", 'a forbidden action is refused'],
  ['fit/policy.ts', "allow: 'never', plain: `The charter does not mention", "allow: 'alone', plain: `The charter does not mention", 'an action the charter never mentions is refused'],
  ['workflow/gate.ts', "return old ? no(old.code, old.detail) : { run, draft };", 'return { run, draft };', 'an expired draft or old rules'],
  ['workflow/execute.ts', 'if (stop) return no(stop.code, stop.detail);', '', 'everything is asked again at approval'],
  ['workflow/execute.ts', "if (unsubscribed) contact.doNotContact = true;", '', 'an unsubscribe between draft and approval'],
  ['workflow/run.ts', 'if (repeat) return', 'if (false) return', 'a repeated signal'],
  ['workflow/run.ts', 'if (out === null)', 'if (false)', 'marketing cannot say whether someone unsubscribed'],
  ['workflow/run.ts', "if (out === false) break;", 'break;', 'someone who unsubscribed in marketing'],
  ['workflow/run.ts', 'if (problems.length) return stop(', 'if (false) return stop(', 'a draft that failed its checks'],
  ['workflow/run.ts', 'if (touch) return stop(touch);', '', 'an account that was just contacted'],
  ['workflow/run.ts', "    stop(blocked('UNEXPECTED', 'an unexpected error stopped the run'), 'failed');", '', 'a bug stops the run'],
  ['workflow/execute.ts', "\n    return refuse(kit, runId, no('CRM_FAILED', error.message));", '', 'the CRM cannot be read at approval'],
  ['workflow/execute.ts', "return refuse(kit, runId, no('CRM_FAILED', error.message)); }", '}', 'the CRM is down while looking for a lost write'],
  ['workflow/execute.ts', "if (!problem) return { ok: true, detail: `Written to the CRM: ${records.join(', ')}`, records };", "return { ok: true, detail: '', records };", 'a CRM problem is reported'],
  ['workflow/execute.ts', "const next = problem.certain", 'const next = true', 'a lost write is not called safe to repeat'],
  ['workflow/pause.ts', "return p ? blocked('PAUSED'", "return false ? blocked('PAUSED'", 'the pause'],
  ['workflow/execute.ts', "return no('CRM_FAILED', `${problem.message}", "return { ok: true, detail: '', records }; no('CRM_FAILED', `${problem.message}", 'a CRM problem is a refusal'],
  ['workflow/execute.ts', "problem.certain ? 'failed' : 'unknown'", "'failed'", 'a lost write is recorded as unknown'],
  ['workflow/gate.ts', "kit.store.executions(runId).some((e) => e.status !== 'failed') ? no(", 'false ? no(', 'half of it is already in the CRM'],
  ['fit/policy.ts', "if (result.tier === 'research') {\n    const missing = result.reasons.filter((r) => r.result === 'unknown').map((r) => r.plain.toLowerCase());\n    return skipped('NEEDS_RESEARCH'", "if (false) {\n    const missing = [];\n    return skipped('NEEDS_RESEARCH'", 'a fact the CRM does not have'],
  ['drafting/draft.ts', "lines.filter((l) => !l.supported).map((l) => ({ code: 'WEAK_EVIDENCE'", "lines.filter(() => false).map((l) => ({ code: 'WEAK_EVIDENCE'", 'the second check objects'],
  ['drafting/draft.ts', "lines.some((l) => l.line === i + 1) ? []", 'true ? []', 'the second check skipped something'],
];

/** The index just after the bracket that closes the one at `open`. */
function close(text, open) {
  for (let i = open, depth = 0; i < text.length; i++) { if (text[i] === '(') depth++; else if (text[i] === ')' && --depth === 0) return i + 1; }
  throw new Error('unbalanced');
}
const guards = [];
for (const file of FILES) {
  const text = source[file];
  for (const m of text.matchAll(/\bif \(/g)) {
    const end = close(text, m.index + 3);
    const line = text.slice(end, text.indexOf('\n', end));
    if (/^\s*(throw|continue)\b/.test(line)) continue;
    const code = [...line.matchAll(CODE)][0]?.[1];
    if (code) guards.push({ file, code, name: text.slice(m.index + 4, end - 1).slice(0, 70), text: `${text.slice(0, m.index)}if (false)${text.slice(end)}`, from: m.index, to: end + line.length });
  }
  for (const [f, find, put, name] of BY_HAND.filter((g) => g[0] === file)) {
    const at = text.indexOf(find);
    if (at < 0 || text.indexOf(find, at + 1) >= 0) throw new Error(`"${find}" should be in ${f} exactly once. Update scripts/sabotage.mjs`);
    guards.push({ file, code: [...find.matchAll(CODE)][0]?.[1] ?? '', name, text: text.slice(0, at) + put + text.slice(at + find.length), from: at, to: Math.max(at + find.length, text.indexOf('\n', at + find.length)) });
  }
}

const customers = readdirSync(join(root, 'customers'));
const work = mkdtempSync(join(tmpdir(), 'gtm-sabotage-'));
// Each copy of the kit looks for the agents' charters beside itself, as the plugin does.
cpSync(join(root, 'charters'), join(work, 'charters'), { recursive: true });
const run = (bundle, customer) => new Promise((done) => {
  const child = spawn(process.execPath, [bundle, 'eval', customer, '--root', root], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => done({ code, first: out.split('\n').find((l) => l.startsWith('FAIL')) ?? out.trim().split('\n')[0] }));
});
async function attempt(guard, n) {
  const outfile = join(work, `${n}.mjs`);
  await build({
    entryPoints: [join(root, 'src/cli.ts')], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'error',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    plugins: guard ? [{ name: 'off', setup(b) { b.onLoad({ filter: new RegExp(`[\\\\/]src[\\\\/]${guard.file.replace('.', '\\.').replace('/', '[\\\\/]')}$`) }, () => ({ contents: guard.text, loader: 'ts' })); } }] : [],
  });
  for (const c of customers) { const r = await run(outfile, c); if (r.code !== 0) { rmSync(outfile); return `${c}: ${r.first}`; } }
  rmSync(outfile);
  return null;
}

let missed = 0;
try {
  const healthy = await attempt(null, 'healthy');
  if (healthy) throw new Error(`the tests must pass before anything is switched off. ${healthy}`);
  const results = [];
  const queue = guards.map((g, i) => [g, i]);
  await Promise.all(Array.from({ length: 3 }, async () => { for (let next; (next = queue.shift());) results[next[1]] = await attempt(...next); }));
  guards.forEach((g, i) => { if (!results[i]) missed++; console.log(`${results[i] ? 'caught' : 'MISSED'}  ${g.file.padEnd(20)} ${(g.code || '-').padEnd(20)} ${g.name}${process.argv.includes('--why') ? `\n        ${results[i]}` : ''}`); });
  // Every refusal in these files has to sit behind a guard this script knows how to switch off.
  for (const f of FILES) for (const m of source[f].matchAll(CODE)) if (!guards.some((g) => g.file === f && m.index >= g.from && m.index <= g.to)) { console.log(`UNKNOWN ${f.padEnd(20)} ${m[1]}: no guard found for this refusal`); missed++; }
  console.log(`\n${guards.length} guards, ${guards.length - results.filter((r) => !r).length} caught`);
} finally { rmSync(work, { recursive: true, force: true }); }
if (missed) process.exitCode = 1;
