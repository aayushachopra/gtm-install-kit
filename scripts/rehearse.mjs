// Clicks through "gtm demo --guided" in a real browser, the way a person would, and saves a picture of each scene.
// node scripts/rehearse.mjs <pictures folder> [seconds to stay on each scene]
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openBrowser } from './browser.mjs';
const [out = 'docs/demo', stay = '0'] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const port = String(4800 + Math.floor(Math.random() * 900));
mkdirSync(out, { recursive: true });
const began = Date.now();
const kit = spawn(process.execPath, [resolve('plugin/gtm.mjs'), 'demo', '--guided', '--no-open'], { env: { ...process.env, PORT: port, ANTHROPIC_API_KEY: '', HUBSPOT_SERVICE_KEY: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
const browser = await openBrowser();
const problems = [];
const check = (ok, what) => { if (!ok) problems.push(what); };
try {
  await new Promise((done, fail) => { kit.stdout.on('data', (d) => String(d).includes('http') && done()); kit.once('exit', () => fail(new Error('the demo did not start'))); });
  const { load, run, size, shot: picture, go } = await browser.tab();
  await size(1280, 800);
  await go(`http://localhost:${port}/`);
  const ready = (Date.now() - began) / 1000;
  const shot = async (name) => {
    const over = await run('document.documentElement.scrollHeight - innerHeight');
    check(over <= 0, `${name}: ${over}px is below the fold`);
    await picture(join(out, `${name}.png`));
    await wait(Number(stay) * 1000);
  };
  const click = (label, nth = 0) => load(async () => { const ok = await run(`(() => { const e = [...document.querySelectorAll('a,button')].filter((x) => x.textContent.trim() === ${JSON.stringify(label)})[${nth}]; if (!e) return false; e.click(); return true; })()`); if (!ok) throw new Error(`there is no "${label}" to click`); });
  const has = async (text) => (await run('document.body.innerText')).includes(text);
  const total = Number((await run('document.body.innerText')).match(/1 of (\d)/)[1]);
  await shot('1-founder-challenged'); check(await has('Recorded'), 'scene 1 is not labelled');
  await click('Next'); await shot('2-rules-with-receipts'); check(await has('Not in use'), 'scene 2 hides the unconfirmed rule');
  await click('Next'); await shot('3-signal-arrives'); check(await has('Recorded'), 'scene 3 is not labelled');
  await click('Next'); await shot('4-agent-stopped'); check(await has('Blocked'), 'scene 4 blocks nothing');
  await click('Next'); await shot('5a-before-approval'); check(!(await has('New task')), 'a task exists before approval');
  await click('Approve'); await shot('5b-after-approval'); check(await has('New task in the sample CRM'), 'no task after approval');
  await click('Next'); await shot('6-second-customer');
  await click('Next'); await shot('7-install-status'); check(await has('Fix in production'), 'scene 7 has no stages');
  if (total === 8) {
    await click('Next'); await shot('8a-extra-customer');
    await click('Confirm', 0); await click('Reject', 1); await shot('8b-decided');
    check(await has('Confirmed by') && await has('Rejected by'), 'scene 8 did not record both decisions');
  }
  const clicked = (Date.now() - began) / 1000;
  await click('Reset'); check(await has(`1 of ${total}`), 'reset did not go back to scene 1');
  for (let i = 0; i < 4; i++) await click('Next');
  check(!(await has('New task')), 'reset kept the old approval');
  console.log(`${total} scenes. First page after ${ready.toFixed(1)}s, whole run ${clicked.toFixed(1)}s. ${problems.length ? `PROBLEMS: ${problems.join('; ')}` : 'No problems.'}`);
  if (problems.length) process.exitCode = 1;
} finally { kit.kill('SIGINT'); await browser.close(); }
