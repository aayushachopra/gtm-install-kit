// Drives headless Chrome over its own protocol, so the checks need no browser library.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function openBrowser() {
  const profile = mkdtempSync(join(tmpdir(), 'gtm-chrome-'));
  const chrome = spawn(process.env.CHROME ?? 'google-chrome', ['--headless=new', '--no-sandbox', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const debug = await new Promise((done, fail) => { let t = ''; chrome.once('error', fail); chrome.stderr.on('data', (d) => { t += d; const m = t.match(/ws:\/\/[^\s]+/); if (m) done(m[0]); }); });
  const host = new URL(debug).host;
  const tab = async () => {
    const target = await (await fetch(`http://${host}/json/new?about:blank`, { method: 'PUT' })).json();
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => { socket.onopen = r; });
    let id = 0; const open = new Map(); let loaded = () => {};
    socket.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { open.get(d.id)(d.result ?? d); open.delete(d.id); } else if (d.method === 'Page.loadEventFired') loaded(); };
    const send = (method, params = {}) => new Promise((r) => { open.set(++id, r); socket.send(JSON.stringify({ id, method, params })); });
    const load = async (act) => { const p = new Promise((r) => { loaded = r; }); await act(); await Promise.race([p, wait(8000).then(() => { throw new Error('a page took over 8 seconds'); })]); };
    await send('Page.enable');
    return {
      send, load,
      size: (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }),
      go: (url) => load(() => send('Page.navigate', { url })),
      run: async (js) => { const r = await send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result?.value; },
      shot: async (path, full = false) => writeFileSync(path, Buffer.from((await send('Page.captureScreenshot', { captureBeyondViewport: full })).data, 'base64')),
      key: async (key, code = key) => { const vk = { Tab: 9, Enter: 13 }[key] ?? key.toUpperCase().charCodeAt(0); const text = key === 'Enter' ? '\r' : key.length === 1 ? key : undefined; for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, ...(type === 'keyDown' && text ? { text } : {}) }); },
    };
  };
  const close = async () => { const gone = new Promise((r) => chrome.once('exit', r)); chrome.kill(); await gone;
    // Chrome's helpers can write for a moment after it exits.
    for (let i = 0; ; i++) { try { rmSync(profile, { recursive: true, force: true }); return; } catch (e) { if (i > 20) throw e; await wait(100); } }
  };
  return { tab, close };
}
