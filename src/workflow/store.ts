// What happened, in SQLite. Events can be added but never changed: triggers refuse it, and a hash chain shows it
// if someone edits the file around the triggers.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync as Database } from 'node:sqlite';
import type { Signal, Write } from '../fit/rules.ts';
import type { Score } from '../fit/score.ts';

export type Line = { say: string; evidence: string[] };
export type Payload = {
  company: { id: string; name: string; domain: string };
  contact: { id: string; name: string; title: string; email: string };
  play: { id: string; name: string };
  writes: Write[];
  subject: string;
  lines: Line[];
  /** The text behind each evidence id, as it stood when the draft was made. */
  evidence: Record<string, { text: string; source: string }>;
  /** What the seller does after the email, copied from the play. Absent when the play lists none. */
  follow_up?: { day: number; channel: 'email' | 'phone' | 'linkedin'; do: string }[];
  /** Whoever holds the budget at this account. Absent when the play names no titles or nobody matched. */
  budget_owner?: { name: string; title: string };
};
export type RunStatus = 'started' | 'skipped' | 'blocked' | 'failed' | 'waiting' | 'rejected' | 'executing' | 'done' | 'write_failed' | 'write_unknown';
export type Run = { id: string; signal_id: string; status: RunStatus; code: string | null; detail: string | null; rules_hash: string; score: Score | null; priority: number; created_at: string };
export type Draft = { id: string; run_id: string; version: number; payload: Payload; payload_hash: string; author: string; created_at: string };
export type Approval = { id: string; draft_id: string; payload_hash: string; rules_hash: string; target: string; approver: string; created_at: string; expires_at: string; spent_at: string | null };
export type Execution = { approval_id: string; kind: Write; run_id: string; status: 'started' | 'done' | 'failed' | 'unknown'; record_id: string | null; marker: string; at: string };
export type Event = { seq: number; at: string; run_id: string | null; type: string; data: Record<string, unknown> };

// Node 22 prints an "experimental" warning when SQLite loads. It would be the first thing a new user sees, so only that one is hidden.
const warn = process.emitWarning;
process.emitWarning = ((w: string | Error, ...rest: []) => { if (!String(w).includes('SQLite')) warn.call(process, w, ...rest); }) as typeof process.emitWarning;
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
process.emitWarning = warn;

export class StoreError extends Error {}
export const newId = () => randomBytes(5).toString('hex');
export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const GENESIS = '0'.repeat(64);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS signals (id TEXT PRIMARY KEY, payload TEXT NOT NULL, received_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, signal_id TEXT NOT NULL REFERENCES signals(id), status TEXT NOT NULL, code TEXT, detail TEXT, rules_hash TEXT NOT NULL, score TEXT, priority INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), version INTEGER NOT NULL, payload TEXT NOT NULL, payload_hash TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (run_id, version));
CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, draft_id TEXT NOT NULL REFERENCES drafts(id), payload_hash TEXT NOT NULL, rules_hash TEXT NOT NULL, target TEXT NOT NULL, approver TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, spent_at TEXT);
CREATE TABLE IF NOT EXISTS executions (approval_id TEXT NOT NULL REFERENCES approvals(id), kind TEXT NOT NULL, run_id TEXT NOT NULL, status TEXT NOT NULL, record_id TEXT, marker TEXT NOT NULL UNIQUE, at TEXT NOT NULL, PRIMARY KEY (run_id, kind));
CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, at TEXT NOT NULL, run_id TEXT, type TEXT NOT NULL, data TEXT NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events cannot be deleted'); END;
`;

type Row = Record<string, string | number | null>;

export class Store {
  readonly db: Database;
  private depth = 0;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA);
  }
  close() { this.db.close(); }

  /** One writer at a time, across processes. Nothing inside may await. */
  tx<T>(work: () => T): T {
    if (this.depth > 0) return work();
    this.db.exec('BEGIN IMMEDIATE');
    this.depth++;
    try { const out = work(); this.db.exec('COMMIT'); return out; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
    finally { this.depth--; }
  }
  private all(sql: string, ...args: (string | number | null)[]) { return this.db.prepare(sql).all(...args) as Row[]; }
  private one(sql: string, ...args: (string | number | null)[]) { return this.db.prepare(sql).get(...args) as Row | undefined; }
  private go(sql: string, ...args: (string | number | null)[]) { return this.db.prepare(sql).run(...args); }

  event(type: string, data: Record<string, unknown>, now: Date, runId: string | null = null) {
    this.tx(() => {
      const prev = (this.one('SELECT hash FROM events ORDER BY seq DESC LIMIT 1')?.['hash'] as string | undefined) ?? GENESIS;
      const at = now.toISOString();
      const text = JSON.stringify(data);
      this.go('INSERT INTO events (at, run_id, type, data, prev, hash) VALUES (?, ?, ?, ?, ?, ?)', at, runId, type, text, prev, hash([at, runId, type, text, prev]));
    });
  }
  events(runId?: string): Event[] {
    const rows = runId ? this.all('SELECT * FROM events WHERE run_id = ? ORDER BY seq', runId) : this.all('SELECT * FROM events ORDER BY seq');
    return rows.map((r) => ({ seq: r['seq'] as number, at: r['at'] as string, run_id: r['run_id'] as string | null, type: r['type'] as string, data: JSON.parse(r['data'] as string) }));
  }
  eventsOf(type: string): Event[] { return this.all('SELECT * FROM events WHERE type = ? ORDER BY seq', type).map((r) => ({ seq: r['seq'] as number, at: r['at'] as string, run_id: r['run_id'] as string | null, type, data: JSON.parse(r['data'] as string) })); }
  /** Returns how many events there are, or throws at the first one that does not fit the chain. */
  verify(): number {
    let prev = GENESIS;
    const rows = this.all('SELECT * FROM events ORDER BY seq');
    rows.forEach((r, i) => {
      if (r['seq'] !== i + 1 || r['prev'] !== prev || r['hash'] !== hash([r['at'], r['run_id'], r['type'], r['data'], prev])) throw new StoreError(`history entry ${i + 1} was changed or removed after it was written`);
      prev = r['hash'] as string;
    });
    return rows.length;
  }

  paused(): { by: string; reason: string } | null {
    const last = this.one("SELECT type, data FROM events WHERE type IN ('paused', 'resumed') ORDER BY seq DESC LIMIT 1");
    return last?.['type'] === 'paused' ? JSON.parse(last['data'] as string) : null;
  }

  /** Kept in the history, not in a file, so it cannot be switched quietly. */
  mode(): { mode: 'sample' | 'shadow' | 'approval'; by: string | null; at: string | null } {
    const last = this.one("SELECT at, data FROM events WHERE type = 'mode' ORDER BY seq DESC LIMIT 1");
    return last ? { mode: 'shadow', ...JSON.parse(last['data'] as string), at: last['at'] as string } : { mode: 'sample', by: null, at: null };
  }
  /** Where the latest shadow period starts in the history, or null if there has not been one. */
  shadowFrom(): number | null { return (this.one("SELECT seq FROM events WHERE type = 'mode' AND json_extract(data, '$.mode') = 'shadow' ORDER BY seq DESC LIMIT 1")?.['seq'] as number | undefined) ?? null; }
  planted(runId: string): { kind: string; why: string } | null { const e = this.one("SELECT data FROM events WHERE type = 'planted' AND run_id = ?", runId); return e ? JSON.parse(e['data'] as string) : null; }

  /** false when this signal id was already received. */
  addSignal(signal: Signal, now: Date): boolean {
    return this.go('INSERT OR IGNORE INTO signals (id, payload, received_at) VALUES (?, ?, ?)', signal.id, JSON.stringify(signal), now.toISOString()).changes === 1;
  }
  signal(id: string): Signal | null { const r = this.one('SELECT payload FROM signals WHERE id = ?', id); return r ? JSON.parse(r['payload'] as string) : null; }
  signals(): Signal[] { return this.all('SELECT payload FROM signals ORDER BY received_at, rowid').map((r) => JSON.parse(r['payload'] as string)); }

  private toRun = (r: Row): Run => ({ ...(r as unknown as Run), score: r['score'] ? JSON.parse(r['score'] as string) : null });
  addRun(run: Omit<Run, 'score' | 'code' | 'detail' | 'priority'>) {
    this.go('INSERT INTO runs (id, signal_id, status, rules_hash, created_at) VALUES (?, ?, ?, ?, ?)', run.id, run.signal_id, run.status, run.rules_hash, run.created_at);
  }
  setRun(id: string, change: { status: RunStatus; code?: string; detail?: string; score?: Score; priority?: number }) {
    this.go('UPDATE runs SET status = ?, code = ?, detail = ?, score = COALESCE(?, score), priority = COALESCE(?, priority) WHERE id = ?',
      change.status, change.code ?? null, change.detail ?? null, change.score ? JSON.stringify(change.score) : null, change.priority ?? null, id);
  }
  run(id: string): Run | null { const r = this.one('SELECT * FROM runs WHERE id = ?', id); return r ? this.toRun(r) : null; }
  runs(): Run[] { return this.all('SELECT * FROM runs ORDER BY created_at, rowid').map(this.toRun); }
  runsFor(signalId: string): Run[] { return this.all('SELECT * FROM runs WHERE signal_id = ? ORDER BY rowid', signalId).map(this.toRun); }

  addDraft(d: Draft) { this.go('INSERT INTO drafts VALUES (?, ?, ?, ?, ?, ?, ?)', d.id, d.run_id, d.version, JSON.stringify(d.payload), d.payload_hash, d.author, d.created_at); }
  drafts(runId: string): Draft[] { return this.all('SELECT * FROM drafts WHERE run_id = ? ORDER BY version', runId).map((r) => ({ ...(r as unknown as Draft), payload: JSON.parse(r['payload'] as string) })); }
  latestDraft(runId: string): Draft | null { return this.drafts(runId).at(-1) ?? null; }

  addApproval(a: Approval) { this.go('INSERT INTO approvals VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', a.id, a.draft_id, a.payload_hash, a.rules_hash, a.target, a.approver, a.created_at, a.expires_at, a.spent_at); }
  approval(id: string): Approval | null { return (this.one('SELECT * FROM approvals WHERE id = ?', id) as unknown as Approval) ?? null; }
  /** Spends every unused approval, so none can be used after a rollback. */
  voidApprovals(now: Date): number { return Number(this.go('UPDATE approvals SET spent_at = ? WHERE spent_at IS NULL', now.toISOString()).changes); }
  approvalsFor(runId: string): Approval[] { return this.all('SELECT a.* FROM approvals a JOIN drafts d ON d.id = a.draft_id WHERE d.run_id = ? ORDER BY a.rowid', runId) as unknown as Approval[]; }
  /** true for exactly one caller, ever. */
  spend(id: string, now: Date): boolean { return this.go('UPDATE approvals SET spent_at = ? WHERE id = ? AND spent_at IS NULL', now.toISOString(), id).changes === 1; }

/** Refuses if this run already has this write under way or done. Only a write known to have failed can be replaced. */
  startExecution(e: Execution) {
    const { changes } = this.go(`INSERT INTO executions VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (run_id, kind) DO UPDATE SET
      approval_id = excluded.approval_id, status = excluded.status, record_id = NULL, marker = excluded.marker, at = excluded.at WHERE executions.status = 'failed'`,
      e.approval_id, e.kind, e.run_id, e.status, e.record_id, e.marker, e.at);
    if (changes !== 1) throw new StoreError('this write was already made or is under way');
  }
  finishExecution(runId: string, kind: Write, status: Execution['status'], recordId: string | null) { this.go('UPDATE executions SET status = ?, record_id = ? WHERE run_id = ? AND kind = ?', status, recordId, runId, kind); }
  executions(runId?: string): Execution[] { return (runId ? this.all('SELECT * FROM executions WHERE run_id = ? ORDER BY rowid', runId) : this.all('SELECT * FROM executions ORDER BY rowid')) as unknown as Execution[]; }
}
