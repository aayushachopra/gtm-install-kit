// A number written in words is a number: it is read as its digits would be and needs the same evidence.
// Every edit below was once answered "Edit saved and checked". Each goes through the real edit path.
import { describe, expect, it } from 'vitest';
import { checkDraft, evidenceFor, quantities, templateWriter, type Brief } from '../../src/drafting/draft.ts';
import { edit } from '../../src/workflow/approval.ts';
import { runSignal } from '../../src/workflow/run.ts';
import { loadCustomer } from '../../src/fit/rules.ts';
import { kitFor, REPO } from '../helpers.ts';

const ELI = 'Eli Brandt';
/** A draft from the play's own words, waiting for a person. Paragraph 1 cites the news, paragraph 2 an approved claim. */
async function waiting() {
  const { kit, signal } = kitFor();
  const r = await runSignal(kit, signal('F01'));
  if (!r.ok) throw new Error(`no draft: ${r.detail}`);
  const first = kit.store.latestDraft(r.runId)!;
  expect(first.payload.lines[1]!.evidence).toEqual(['signal']);
  expect(first.payload.lines[2]!.evidence).toEqual(['claim:report-time']);
  /** Edits one paragraph of the draft as it stands now. */
  const change = (line: number, to: (say: string) => string) => {
    const d = kit.store.latestDraft(r.runId)!;
    return edit(kit, r.runId, ELI, d.payload_hash, d.payload.subject, d.payload.lines.map((l, i) => i === line ? to(l.say) : l.say));
  };
  return { kit, runId: r.runId, first, change };
}
const add = (sentence: string) => (say: string) => `${say} ${sentence}`;

describe('an edit that adds a number written in words is not saved', () => {
  it.each([
    ['beside the news', 1, add('It is your third recall this year.'), 'third recall'],
    ['inside the approved claim', 2, (say: string) => say.replace('each report', 'each report and ten others'), 'ten others'],
    ['after the claim', 2, add('Half of the bakeries in New York already work with us.'), 'Half of'],
    ['after the claim', 2, add('A dozen makers near you already work with us.'), 'dozen makers'],
    ['after the claim', 2, add('Makers twice your size already work with us.'), 'twice your'],
    ['after the claim', 2, add('We have done this since nineteen ninety.'), 'nineteen ninety'],
    ['after the claim', 2, add('Forty makers already use it.'), 'Forty makers'],
    ['after the claim', 2, add('We print two hundred labels a day.'), 'two hundred labels'],
    ['after the claim', 2, add('One in three had a recall.'), 'One in three had'],
    ['in a paragraph that cites nothing', 3, add('A third of makers ask for this.'), 'A third of'],
    ['in a paragraph that cites nothing', 3, add('A quarter of makers ask for this.'), 'A quarter of'],
    ['in a paragraph that cites nothing', 3, add('Hundreds of makers ask for this.'), 'Hundreds of'],
    ['in a paragraph that cites nothing', 3, add('We are number one in Ohio.'), 'number one in'],
    ['in a paragraph that cites nothing', 3, add('Makers get back twenty-five hours.'), 'twenty-five hours'],
    ['a number word before "check"', 3, add('We run forty checks a day.'), 'forty checks'],
    ['a fraction', 3, add('A fifth of makers use it.'), 'A fifth of'],
    ['a fraction', 3, add('One fifth of makers use it.'), 'One fifth of'],
    ['a fraction', 3, add('An eighth of makers use it.'), 'An eighth of'],
    ['a fraction', 3, add('It cut the time by a third.'), 'a third'],
    ['a multiple', 3, add('Doubled output last year.'), 'Doubled output'],
    ['a multiple', 3, add('It tripled output.'), 'tripled output'],
    ['a multiple', 3, add('It halved the time.'), 'halved the'],
    ['a multiple', 3, add('It quadrupled output.'), 'quadrupled output'],
    ['a multiple', 3, add('Tenfold growth.'), 'Tenfold growth'],
    ['a multiple', 3, add('Double the output.'), 'Double the'],
    ['digits in another script', 3, add('\uFF14\uFF10 makers use it.'), '\uFF14\uFF10 makers'],
    ['digits in another script', 3, add('\u0664\u0660 makers use it.'), '\u0664\u0660 makers'],
    ['letters in another width', 3, add('\uFF26\uFF4F\uFF52\uFF54\uFF59 makers use it.'), '\uFF26\uFF4F\uFF52\uFF54\uFF59 makers'],
    ['a ranking', 3, add('We are first in Ohio.'), 'first in'],
    ['one with a measure', 3, add('One percent of makers use it.'), 'One percent'],
    ['one with a measure', 3, add('Makers save one hour a day.'), 'one hour'],
    ['a vague count', 3, add('Tens of makers use it.'), 'Tens of'],
    ['a vague count', 3, add('Thousands of makers use it.'), 'Thousands of'],
    ['a vague count', 3, add('Dozens of makers use it.'), 'Dozens of'],
    ['a ratio', 3, add('One in every three makers asks.'), 'One in every three makers'],
    ['run together', 3, add('We serve fortyfive kitchens.'), 'fortyfive kitchens'],
    ['run together', 3, add('We serve twentyone kitchens.'), 'twentyone kitchens'],
    ['run together', 3, add('We serve onehundred kitchens.'), 'onehundred kitchens'],
    ['roughly', 3, add('We serve sixtyish kitchens.'), 'sixtyish kitchens'],
    ['a sign that is not a digit', 3, add('We serve \u00be of its diners.'), '\u00be'],
    ['a sign that is not a digit', 3, add('We serve \u216b kitchens.'), '\u216b'],
    ['a sign that is not a digit', 3, add('We serve \u56db\u5341 kitchens.'), '\u56db\u5341'],
    ['in the subject', -1, (say: string) => say, 'Forty makers'],
  ])('%s: %s', async (_where, line, to, text) => {
    const { kit, runId, first, change } = await waiting();
    const r = line < 0
      ? edit(kit, runId, ELI, first.payload_hash, `Forty makers and ${first.payload.subject}`, first.payload.lines.map((l) => l.say))
      : change(line, to);
    expect(r).toMatchObject({ ok: false, code: 'UNSUPPORTED_NUMBER' });
    expect(r.detail).toContain(`"${text}" is not in the evidence cited beside it`);
    // The draft a person approves is still the one that was checked.
    expect(kit.store.latestDraft(runId)!.payload_hash).toBe(first.payload_hash);
  });
  it('the same edits were about a different claim than the one cited: the claim backs only its own number', async () => {
    const { change } = await waiting();
    expect(change(2, (say) => say.replace('two days', 'three days'))).toMatchObject({ ok: false, code: 'UNSUPPORTED_NUMBER' });
    expect(change(2, (say) => say.replace('two days', 'two weeks'))).toMatchObject({ ok: false, code: 'UNSUPPORTED_NUMBER' });
  });
});

describe('a number in words is backed by the same number in the evidence, however either is written', () => {
  it('an edit may spell out the number the news gives, or write the claim\'s number as digits', async () => {
    const { change } = await waiting();
    // The news says "12 field inspectors". The claim says "two days".
    expect(change(1, () => 'I noticed that Cedar Water Services is hiring twelve inspectors.')).toMatchObject({ ok: true });
    expect(change(2, (say) => say.replace('two days', '2 days'))).toMatchObject({ ok: true });
  });
  it('but not a different number, or the same number of something else', async () => {
    const { change } = await waiting();
    expect(change(1, () => 'I noticed that Cedar Water Services is hiring thirteen inspectors.')).toMatchObject({ ok: false, code: 'UNSUPPORTED_NUMBER' });
    expect(change(1, () => 'I noticed that Cedar Water Services has had twelve recalls.')).toMatchObject({ ok: false, code: 'UNSUPPORTED_NUMBER' });
    expect(change(1, () => 'I noticed that Cedar Water Services grew twelve percent.')).toMatchObject({ ok: false, code: 'UNSUPPORTED_NUMBER' });
    // "One in twelve" is a share, not a count of twelve.
    expect(change(1, () => 'I noticed that one in twelve inspectors at Cedar Water Services is new.')).toMatchObject({ ok: false, code: 'UNSUPPORTED_NUMBER' });
  });
});

describe('reading a number written in words', () => {
  const read = (text: string) => quantities(text).map((q) => [q.value ?? q.number, q.unit]);
  it.each([
    ['Forty makers', [['40', 'maker']]],
    ['two hundred labels', [['200', 'label']]],
    ['twenty five labels', [['25', 'label']]],
    ['twenty-five labels', [['25', 'label']]],
    ['three thousand four hundred labels', [['3400', 'label']]],
    ['a hundred labels', [['100', 'label']]],
    ['A dozen makers', [['12', 'maker']]],
    ['two dozen makers', [['24', 'maker']]],
    ['a couple of makers', [['2', 'of']]],
    ['zero recalls', [['0', 'recall']]],
    ['seventeen trucks', [['17', 'truck']]],
    ['forty percent', [['40', '%']]],
    ['Half of the bakeries', [['1/2', 'of']]],
    ['one half of the bakeries', [['1/2', 'of']]],
    ['a third of the bakeries', [['1/3', 'of']]],
    ['one quarter of the bakeries', [['1/4', 'of']]],
    ['One in three makers', [['1/3', 'maker']]],
    ['two out of five makers', [['2/5', 'maker']]],
    ['one of every four makers', [['1/4', 'maker']]],
    ['twice your size', [['2', 'time']]],
    ['triple the output', [['3', 'time']]],
    ['your third recall this year', [['3', 'recall']]],
    ['a second building', [['2', 'building']]],
    ['number one in Ohio', [['1', 'in']]],
    ['half a dozen makers', [['1/2', 'a'], ['12', 'maker']]],
    // Not one plain number, so only the same words in the evidence can back these.
    ['since nineteen ninety', [['nineteen ninety', '']]],
    ['hundreds of makers', [['hundreds', 'of']]],
    // A number word that runs into digits is one number nothing backs.
    ['nine 2 billion a year', [['nine 2', 'billion']]],
  ])('%s', (text, expected) => { expect(read(text)).toEqual(expected); });
  it.each([
    'Your first quarter at Blue Ridge Bearings', 'The first step was a one-page map.', 'This is the second time we have written.', 'A second look might help.',
    'When I first saw the news, I thought of you.', 'First of all, congratulations.', 'At first glance it looks like more forms.', 'You were first.', 'Got a second to chat?',
    'If you send me the new one blank, I will set it up.', 'Is there one person who owns this?', 'Would a one-page comparison be useful?', 'We have one in Ohio.',
    'I can double-check that for you.', 'It runs once a quarter.', 'Someone on your team may know.', 'Often the paperwork follows.',
  ])('no number in: %s', (text) => { expect(quantities(text)).toEqual([]); });
});

describe('what already passed still passes', () => {
  it.each(['fieldnote', 'larkspur', 'ridgeline'])('every play of %s, in its own words, for every sample account it fits', async (id) => {
    const { kit, signal } = kitFor(id); const customer = loadCustomer(REPO, id); let drafted = 0;
    for (const play of customer.plays) expect(checkDraft({ subject: play.subject.replace(/\{\{[\w.-]+\}\}/g, 'Acme'), lines: [{ say: 'Hi Sam,', evidence: [] }] }, {}, customer, play).filter((p) => p.code === 'UNSUPPORTED_NUMBER')).toEqual([]);
    for (const s of ['F01', 'F02', 'F03', 'F04', 'K01', 'K02', 'K03', 'K09', 'S01', 'S02', 'S04', 'S06'].map(signal).filter(Boolean)) {
      const company = await kit.crm.findCompany(s.domain); const play = customer.plays.find((p) => p.signal === s.type);
      if (!company?.contacts[0] || !play) continue;
      const brief: Brief = { customer, play, company, contact: company.contacts[0], signal: s };
      expect(checkDraft(await templateWriter.write(brief), evidenceFor(brief), customer, play).filter((p) => p.code.startsWith('UNSUPPORTED')), s.id).toEqual([]);
      drafted++;
    }
    expect(drafted).toBeGreaterThanOrEqual(2);
  });
  it('a number the play itself says may be said again, and only that number of that thing', async () => {
    const customer = loadCustomer(REPO, 'ridgeline'); const play = customer.plays.find((p) => p.id === 'play-acquisition')!;
    const numbers = (say: string) => checkDraft({ subject: 'Hello', lines: [{ say, evidence: [] }] }, {}, customer, play).filter((p) => p.code === 'UNSUPPORTED_NUMBER').map((p) => p.detail);
    expect(numbers('Is your team keying orders into two places?')).toEqual([]);
    expect(numbers('Is your team keying orders into three places?')).toEqual(['"three places" is not in the evidence cited beside it']);
    expect(numbers('We saved two million.')).toEqual(['"two million" is not in the evidence cited beside it']);
  });
});

describe('a number of dozens is not that number', () => {
  it('"two dozen days" is not backed by a claim of two days', async () => {
    const { change } = await waiting();
    expect(change(2, (say) => say.replace('two days', '2 dozen days'))).toMatchObject({ ok: false, code: 'UNSUPPORTED_NUMBER' });
  });
});

describe('a ranking or a clean record is a result, and needs an approved claim', () => {
  it.each(['We are the No. One servicer in Ohio.', 'We are the number-one servicer in Ohio.', 'We are the largest servicer in Ohio.', 'We have never had a client fail an inspection.', 'Every single client passed.', 'The majority of makers use it.'])('%s', async (sentence) => {
    const { change } = await waiting();
    expect(change(3, add(sentence))).toMatchObject({ ok: false, code: 'UNSUPPORTED_CLAIM' });
  });
});

describe('a link without https or www is still a link', () => {
  it.each(['See fieldnote-reports.example/pricing.', 'See fieldnote.example for more.'])('%s', async (sentence) => {
    const { change } = await waiting();
    expect(change(3, add(sentence))).toMatchObject({ ok: false, code: 'LINK' });
  });
  it.each(['See x.com for more.', 'It is at t.co/abc today.'])('%s, with a one-letter name', async (sentence) => {
    const { change } = await waiting();
    expect(change(3, add(sentence))).toMatchObject({ ok: false, code: 'LINK' });
  });
  it.each(['Reports go out by 9 a.m. each day.', 'Tools, e.g. tablets, are covered.'])('%s is not one', async (sentence) => {
    const { change } = await waiting();
    const r = change(3, add(sentence));
    expect(r.ok ? 'saved' : r.code).not.toBe('LINK');
  });
});

describe('what an edit may still say', () => {
  it.each(['We will double-check every report.', 'It first shipped in May.', 'At first it was slow.', 'Would one of these help?', 'One thing to add.', 'Happy to take a second look.'])('%s', async (sentence) => {
    const { change } = await waiting();
    expect(change(3, add(sentence))).toMatchObject({ ok: true });
  });
});

describe('known limit: an invented result with no number, in a paragraph that cites a claim', () => {
  // The first check cannot tell this sentence from an honest one. The second reviewer model and the approver are the
  // guard. If this starts to fail because the check now catches it, move the sentence to the refused edits above.
  it('"Nobody we work with has had a recall since." is not caught by this check', async () => {
    const { change } = await waiting();
    expect(change(2, add('Nobody we work with has had a recall since.'))).toMatchObject({ ok: true });
  });
  it('the same sentence anywhere else needs an approved claim', async () => {
    const { change } = await waiting();
    expect(change(3, add('Other customers have had no recall since.'))).toMatchObject({ ok: false, code: 'UNSUPPORTED_CLAIM' });
  });
});
