import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterAll } from 'vitest';
import { join, resolve } from 'node:path';
import { openKit, type Kit } from '../src/workflow/engine.ts';
import { sampleSignals, type Signal } from '../src/fit/rules.ts';

export const REPO = resolve(import.meta.dirname, '..');
const made: string[] = [];
// Each copy is thousands of files, and the temp folder has a file limit, so they are removed when each test file ends.
afterAll(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });
/** An empty throwaway folder, removed when the test file ends. */
export function temp(prefix: string): string { const dir = mkdtempSync(join(tmpdir(), prefix)); made.push(dir); return dir; }
/** A throwaway copy of the customers folder. */
export function copy(): string {
  const root = mkdtempSync(join(tmpdir(), 'gtm-test-'));
  made.push(root);
  cpSync(join(REPO, 'customers'), join(root, 'customers'), { recursive: true, filter: (p) => !/[\\/]\.state([\\/]|$)/.test(p) });
  return root;
}
export function kitFor(id = 'fieldnote', root = copy()): { kit: Kit; root: string; signal: (id: string) => Signal } {
  const kit = openKit(root, id);
  return { kit, root, signal: (s) => sampleSignals(kit.customer(), kit.now()).find((x) => x.id === s)! };
}
