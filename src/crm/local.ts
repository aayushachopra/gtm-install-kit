// The demo CRM: one JSON file.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { cleanHost, type Write } from '../fit/rules.ts';
import { CrmError, type Company, type Crm, type CrmWrite } from './types.ts';

// What a sample account must hold. A person writes this file by hand, so it is checked as it is read. Lines the kit does not know are kept.
const Fact = z.union([z.string(), z.number(), z.boolean()]);
const SampleFile = z.looseObject({ companies: z.array(z.looseObject({
  id: z.string().min(1), name: z.string().min(1), domain: z.string().min(1), doNotContact: z.boolean(), facts: z.record(z.string(), Fact), notes: z.array(z.string()).optional(),
  contacts: z.array(z.looseObject({ id: z.string().min(1), name: z.string(), title: z.string(), email: z.string(), doNotContact: z.boolean() })),
})) });
const WANTED = 'Each account needs id, name, domain, doNotContact (true or false), facts and contacts, and each contact needs id, name, title, email and doNotContact. The template folder has a good copy to compare with.';

type Data = { companies: Company[]; activity: (Omit<CrmWrite, 'dueAt'> & { id: string; dueAt: string })[] };

export class LocalCrm implements Crm {
  readonly label = 'sample CRM (a file on this computer)';
  readonly live = false;
  private readonly seed: string;
  private readonly file: string;
  constructor(customerDir: string) {
    this.seed = join(customerDir, 'samples', 'crm.json');
    this.file = join(customerDir, '.state', 'crm.json');
  }
  /** A file that is not JSON, or not in the shape above, is refused in one line that names it. It is never read as "no such account". */
  private load(): Data {
    const state = existsSync(this.file);
    const path = state ? this.file : this.seed;
    if (!existsSync(path)) return { companies: [], activity: [] };
    const name = state ? '.state/crm.json' : 'samples/crm.json';
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new CrmError(`${name} is not valid JSON (${error.message}). Fix: correct it. A missing comma, quote or bracket is the usual cause`, true);
    }
    const parsed = SampleFile.safeParse(raw);
    if (!parsed.success) throw new CrmError(`${name} is not in the form the sample CRM reads: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'the file'}: ${i.message}`).join('; ')}. Fix: ${WANTED}`, true);
    return { activity: [], ...(parsed.data as unknown as Partial<Data> & Pick<Data, 'companies'>) };
  }
  async findCompany(domain: string) {
    const found = this.load().companies.find((c) => (cleanHost(c.domain) ?? c.domain) === domain);
    return found ? { ...found, notes: found.notes ?? [] } : null;
  }
  list() { return this.load().companies.map(({ name, domain }) => ({ name, domain })); }
  async write(write: CrmWrite) {
    const data = this.load();
    const id = `${write.kind === 'log_note' ? 'note' : 'task'}-${data.activity.length + 1}`;
    data.activity.push({ ...write, id, dueAt: write.dueAt.toISOString() });
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(data, null, 2));
    return id;
  }
  async findWrite(companyId: string, kind: Write, marker: string) {
    return this.load().activity.find((a) => a.companyId === companyId && a.kind === kind && a.marker === marker)?.id ?? null;
  }
  async diagnose() {
    if (!existsSync(this.seed)) return ['samples/crm.json is missing. Add sample accounts or connect a live CRM.'];
    try { this.load(); return []; } catch (error) { if (!(error instanceof CrmError)) throw error; return [error.message]; }
  }
}
