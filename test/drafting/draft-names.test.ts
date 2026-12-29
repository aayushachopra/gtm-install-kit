// A digit inside a name is not a claimed number, when the name carries on after it with a word of its own.
// Every other name is left in and its number is checked. Everything beside a name is always checked.
import { describe, expect, it } from 'vitest';
import { checkDraft, evidenceFor, templateWriter, type Brief } from '../../src/drafting/draft.ts';
import { edit } from '../../src/workflow/approval.ts';
import { runSignal } from '../../src/workflow/run.ts';
import { runEvals } from '../../src/quality/evals.ts';
import { kitFor } from '../helpers.ts';

const ELI = 'Eli Brandt';
/** The first sample account, renamed as a CRM might hold it. */
async function briefFor(change: (b: Brief) => void = () => {}): Promise<Brief> {
  const { kit, signal } = kitFor(); const customer = kit.customer(); const company = (await kit.crm.findCompany('cedarwater.example'))!;
  const brief: Brief = { customer: { ...customer, config: { ...customer.config } }, play: { ...customer.plays[0]!, must_cite: [] }, company, contact: { ...company.contacts[0]! }, signal: signal('F01') };
  change(brief);
  return brief;
}
/** One paragraph, citing nothing unless told to, checked for this account. */
const numbers = (brief: Brief, say: string, subject = 'Hello', cite: string[] = []) =>
  checkDraft({ subject, lines: [{ say, evidence: cite }] }, evidenceFor(brief), brief.customer, brief.play).filter((p) => p.code === 'UNSUPPORTED_NUMBER').map((p) => p.detail);
const citing = (brief: Brief, say: string) => numbers(brief, say, 'Hello', ['name:company']);
const refused = (text: string) => `"${text}" is not in the evidence cited beside it`;
const named = (name: string) => briefFor((b) => { b.company.name = name; });

describe('a name that carries on after its number', () => {
  it.each(['GTM4 Birchline Dairy', 'Route 66 Foods', '3 Rivers', 'C++ 4 Labs', 'GTM5 O\'Dell Coaches', 'GTM5 "Red Kite" Buses', 'GTM5 (North) Lines', 'GTM5 d\'Arcy Buses', 'GTM5 \u201cRed Kite\u201d Buses', 'GTM5 Smith-Jones Lines'])('%s can be named in a paragraph that cites nothing', async (name) => {
    const brief = await named(name);
    expect(numbers(brief, `Would a short look at the cold stores at ${name} help?`)).toEqual([]);
    expect(numbers(brief, `A question about ${name}'s new site.`, `Temperature logs at ${name}'s new cold store`)).toEqual([]);
    expect(numbers(brief, `${name}, (${name}) and ${name}.`)).toEqual([]);
    expect(numbers(brief, `Crews at ${name} hours away still log on paper.`)).toEqual([]);
  });
  it('the play\'s own words pass for such an account', async () => {
    const brief = await named('GTM4 Birchline Dairy');
    const w = await templateWriter.write(brief);
    expect(`${w.subject} ${w.lines.map((l) => l.say).join(' ')}`).toContain('GTM4 Birchline Dairy');
    expect(checkDraft(w, evidenceFor(brief), brief.customer, brief.play)).toEqual([]);
  });
  it('the contact and the customer are held to the same rule', async () => {
    expect(numbers(await briefFor((b) => { b.contact.name = 'Agent 7 Smith'; }), 'I wrote to Agent 7 Smith last spring.')).toEqual([]);
    expect(numbers(await briefFor((b) => { b.customer.config.name = 'Fieldnote 360 Labs'; }), 'I work at Fieldnote 360 Labs.')).toEqual([]);
    const droid = await briefFor((b) => { b.contact.name = 'R2 Dee2'; });
    expect(numbers(droid, 'Hi R2,')).toEqual([refused('2,')]);
    expect(numbers(droid, 'I wrote to R2 Dee2 last spring.')).toEqual([refused('2 Dee'), refused('2 last')]);
    expect(numbers(await briefFor((b) => { b.customer.config.name = 'Fieldnote 360'; }), 'I work at Fieldnote 360.')).toEqual([refused('360')]);
  });
  it('a made-up number next to the name is refused', async () => {
    expect(numbers(await named('GTM4 Birchline Dairy'), 'GTM4 Birchline Dairy saved 4 hours.')).toEqual([refused('4 hours')]);
    expect(numbers(await named('Route 66 Foods'), 'Route 66 Foods cut costs 66%.')).toEqual([refused('66%')]);
    expect(numbers(await named('Route 66 Foods'), 'Teams at Route 66 Foods 66% faster.')).toEqual([refused('66%')]);
    expect(numbers(await named('3 Rivers'), 'In 3 days 3 Rivers could be live.')).toEqual([refused('3 days')]);
  });
  it('a number that only looks like part of the name is refused', async () => {
    // The account is not called this, whatever the draft says.
    expect(numbers(await named('Birchline Dairy'), 'Would a look at GTM4 Birchline Dairy help?')).toEqual([refused('4 Birchline')]);
    expect(numbers(await named('Route 66 Foods'), 'Is Route 67 Foods the right name?')).toEqual([refused('67 Foods')]);
    expect(numbers(await named('Route 66 Foods'), 'Is Route 66 the right road?')).toEqual([refused('66 the')]);
    expect(numbers(await named('GTM4 Birchline Dairy'), 'Is gtm4 birchline dairy the right name?')).toEqual([refused('4 birchline')]);
  });
  it('a name with no digit, or with no letter, changes nothing', async () => {
    expect(numbers(await named('Birchline Dairy'), 'Birchline Dairy saved 4 hours.')).toEqual([refused('4 hours')]);
    expect(numbers(await named('1906'), 'You could save 1906 a year.')).toEqual([refused('1906 a')]);
    expect(numbers(await briefFor((b) => { b.contact.name = 'Ten Smith'; }), 'You could save Ten percent.')).toEqual([refused('Ten percent')]);
  });
  it('an account with no digit in its name gets the same evidence as before', async () => {
    expect(Object.keys(evidenceFor(await briefFor())).filter((id) => id.startsWith('name:'))).toEqual([]);
    expect(evidenceFor(await named('Route 66 Foods'))['name:company']).toEqual({ text: 'Route 66 Foods', source: 'CRM record' });
  });
});

describe('a name that stops at its number is left in, so the number is checked', () => {
  it.each([
    ['Area 51', 'Is Area 51 the right place to start?', '51 the'],
    ['Area 51', 'A question for Area 51.', '51'],
    ['Area 51', 'Teams at Area 51 per cent faster.', '51 per'],
    ['Area 51', 'Up Area 51 percentage points.', '51 percentage'],
    ['Area 51', 'Up Area 51 basis points.', '51 basis'],
    ['Area 51', 'Paid at Area 51/hour.', '51'],
    ['Area 51', 'Back in Area 51 working days.', '51 working'],
    ['Area 51', 'Crews get back Area 51 or more hours.', '51 or'],
    ['Area 51', 'Crews get back Area 51 plus hours.', '51 plus'],
    ['Area 51', 'It saves Area 51 man-hours.', '51 man'],
    ['Area 51', 'Teams save Area 51 mil a year.', '51 mil'],
    ['Area 51', 'Teams save Area 51 MM a year.', '51 MM'],
    ['Area 51', 'Teams save Area 51 grand a year.', '51 grand'],
    ['Area 51', 'Teams save Area 51 lakh a year.', '51 lakh'],
    ['Area 51', 'Teams save Area 51 CAD a year.', '51 CAD'],
    ['Area 51', 'Teams save Area 51 yen a year.', '51 yen'],
    ['Area 51', 'Crews get back Area 51 h a week.', '51 h'],
    ['Area 51', 'Faults fell by Area 51 pc.', '51 pc'],
    ['Area 51', 'Crews get back Area 51 hours a week.', '51 hours'],
    ['Area 51', 'Teams at Area 51% faster.', '51%'],
    ['Area 51', 'Teams like yours save Area 51\u20ac a year.', '51'],
    ['Area 51', 'Teams run Area 51 \u00d7 faster.', '51'],
    ['Studio54', 'Is Studio54 still on paper?', '54 still'],
    ['Studio54', 'Crews get back Studio54 hours a week.', '54 hours'],
    ['B52s Band', 'Is B52s Band still on paper?', '52s'],
    ['Area 51 h', 'Crews get back Area 51 h a week.', '51 h'],
    ['X2', 'We grew pipeline X2 last year.', '2 last'],
    ['x10', 'Teams run x10 faster.', '10 faster'],
    ['R500', 'You could save R500 a month.', '500 a'],
    ['Rs 500', 'You could save Rs 500 a month.', '500 a'],
    ['USD 500', 'You could save USD 500 a month.', '500 a'],
    ['Team (51)', 'Team (51)% faster.', '51'],
    ['Save 500', 'You could Save 500 quid a month.', '500 quid'],
    ['Up 37%', 'Teams like yours are Up 37% in a year.', '37%'],
    ['3M', 'Would a short look at the cold stores at 3M help?', '3M'],
    ['3M', 'Teams like yours save 3M a year.', '3M'],
  ])('the account %s: "%s" is refused', async (name, say, text) => {
    expect(numbers(await named(name), say)).toEqual([refused(text)]);
  });
  it('the contact is held to it too', async () => {
    const brief = await briefFor((b) => { b.contact.name = '10x Bob'; });
    expect(numbers(brief, 'Teams run 10x faster.')).toEqual([refused('10x')]);
    expect(numbers(brief, 'Teams run 10x Bob faster.')).toEqual([refused('10x')]);
  });
});

describe('a name that reads as an amount is left in, even though it carries on', () => {
  it.each([
    ['5 Mil', 'You could save 5 Mil a year.', '5 Mil'],
    ['50 Grand', 'You could save 50 Grand a year.', '50 Grand'],
    ['24 Hours', 'You get back 24 Hours every week.', '24 Hours'],
    ['Nine 2 Billion', 'You could save Nine 2 Billion a year.', '2 Billion'],
    ['Top 10 Best Hours', 'You get back Top 10 Best Hours.', '10 Best'],
    ['Save \u00a5500 Now', 'You could Save \u00a5500 Now.', '500 Now'],
    ['Up 37\uFF05 Club', 'Teams like yours are Up 37\uFF05 Club.', '37'],
  ])('the account %s: "%s" is refused', async (name, say, text) => {
    expect(numbers(await named(name), say)).toEqual([refused(text)]);
  });
  it.each(['million', 'mil', 'mm', 'mn', 'billion', 'bn', 'trillion', 'grand', 'k', 'lakh', 'crore', 'percent', 'pct', 'pc', 'hour', 'hours', 'hr', 'hrs', 'day', 'days', 'week', 'weeks', 'month', 'months', 'year', 'years', 'minute', 'minutes', 'min', 'mins', 'second', 'seconds', 'times', 'fold', 'x', 'points', 'usd', 'eur', 'gbp', 'dollars', 'euros', 'pounds'])('"Area 51 %s Ltd" is left in', async (word) => {
    expect(numbers(await named(`Area 51 ${word} Ltd`), `Teams like yours get Area 51 ${word} Ltd back.`)).toHaveLength(1);
  });
  it('the customer is held to it too', async () => {
    expect(numbers(await briefFor((b) => { b.customer.config.name = '24 Hours'; }), 'You get back 24 Hours every week.')).toEqual([refused('24 Hours')]);
  });
});

describe('citing the name changes nothing', () => {
  it('a company that stops at its number is refused wherever the name stands, cited or not', async () => {
    const brief = await named('Area 51');
    for (const say of ['A question for Area 51.', 'Is this a fair read of Area 51?', 'Thanks to all at Area 51!'])
      expect(citing(brief, say), say).toEqual([refused('51')]);
    expect(citing(brief, 'Crews get back Area 51 hours a week.')).toEqual([refused('51 hours')]);
    expect(citing(brief, 'Crews get back 51.')).toEqual([refused('51')]);
  });
  it('a name that reads as an amount is refused, cited or not', async () => {
    expect(citing(await named('3M'), 'A question for 3M.')).toEqual([refused('3M')]);
    expect(citing(await named('3M'), 'Teams like yours save 3M a year.')).toEqual([refused('3M')]);
    expect(citing(await named('24 Hours'), 'You get back 24 Hours.')).toEqual([refused('24 Hours')]);
  });
  it('a name that carries on backs no number either', async () => {
    const brief = await named('Route 66 Foods');
    expect(citing(brief, 'Crews get back 66.')).toEqual([refused('66')]);
    expect(citing(brief, 'Route 66 Foods saved 66 hours.')).toEqual([refused('66 hours')]);
  });
});
describe('a name that ends in a number word is left in', () => {
  it.each([['7 Eleven', 'Crews get back 7 Eleven hours a week.'], ['24 Seven', 'Faults fell 24 Seven percent.'], ['Studio 54 Fifty', 'Faults fell Studio 54 Fifty percent.'], ['Group 4 Two', 'You get back Group 4 Two days a week.'], ['Formula 1 One Labs', 'You get back Formula 1 One Labs.']])('%s', async (name, say) => {
    expect(numbers(await named(name), say)).not.toEqual([]);
  });
});
describe('a name inside cited evidence backs no number', () => {
  it('the contact', async () => {
    const brief = await briefFor((b) => { b.contact.name = 'Agent 7 Smith'; });
    expect(numbers(brief, 'Crews get back 7 hours a week.', 'Hello', ['crm:contact'])).toEqual([refused('7 hours')]);
    expect(numbers(brief, 'I wrote to Agent 7 Smith last spring.', 'Hello', ['crm:contact'])).toEqual([]);
  });
  it('the customer', async () => {
    const brief = await briefFor((b) => { b.customer.config.name = 'Fieldnote 360 Labs'; });
    const us = Object.keys(evidenceFor(brief)).filter((id) => evidenceFor(brief)[id]!.text.includes('Fieldnote 360 Labs'));
    expect(us).not.toEqual([]);
    expect(numbers(brief, 'We now run 360 labs.', 'Hello', us)).toEqual([refused('360 labs')]);
  });
});
describe('only the exact name, standing on its own', () => {
  it('a name inside a longer word is not the name', async () => {
    const brief = await named('3 Rivers');
    expect(numbers(brief, 'Is 3 Rivers open?')).toEqual([]);
    expect(numbers(brief, 'Is 3 Riverside open?')).toEqual([refused('3 Riverside')]);
    expect(numbers(brief, 'Is 3 Rivers2 open?')).toEqual([refused('3 Rivers'), refused('2 open')]);
    expect(numbers(brief, 'Is 23 Rivers open?')).toEqual([refused('23 Rivers')]);
    expect(numbers(brief, 'Is B3 Rivers open?')).toEqual([refused('3 Rivers')]);
  });
  it('a name joined to what comes before it by a dot, comma or dash is not the name', async () => {
    const brief = await named('3 Rivers');
    expect(numbers(brief, 'Is X-3 Rivers open?')).toEqual([refused('3 Rivers')]);
    expect(numbers(brief, 'Is X.3 Rivers open?')).toEqual([refused('3 Rivers')]);
    expect(numbers(brief, 'Is X,3 Rivers open?')).toEqual([refused('3 Rivers')]);
  });
  it('a name that follows a yen or rupee sign is not the name', async () => {
    for (const sign of ['\u00a5', '\u20b9 ']) expect(numbers(await named('3 Rivers'), `You could save ${sign}3 Rivers a year.`), sign).not.toEqual([]);
  });
  it('a name that follows a currency sign is not the name', async () => {
    const brief = await named('3 Rivers');
    for (const sign of ['$', '$ ', '\u20ac', '\u00a3 '])
      expect(numbers(brief, `You could save ${sign}3 Rivers a year.`), sign).toEqual([refused(`${sign}3 Rivers`)]);
  });
  it('a name that follows a number and a space is not the name', async () => {
    expect(numbers(await named('3 Rivers'), 'Is 2 3 Rivers right?')).toEqual([refused('2'), refused('3 Rivers')]);
  });
  it('a name joined to a number after it by a dot, comma or dash is not the name', async () => {
    const brief = await named('3 Rivers'); const offer = brief.play.offers.join(' ').match(/(\d+)[\s-]*([a-z]+)/i)!;
    // Without the name the rest is an offer the play allows, so these are refused only because the name stays.
    expect(numbers(brief, `A ${offer[1]} ${offer[2]} call?`)).toEqual([]);
    for (const join of ['.', ',', '-'])
      expect(numbers(brief, `3 Rivers${join}${offer[1]} ${offer[2]} call?`), join).toEqual([refused('3 Rivers')]);
  });
  it('a name with signs a pattern would read as its own is matched letter for letter', async () => {
    expect(numbers(await named('C++ 4 Labs'), 'Is C++ 4 Labs open?')).toEqual([]);
    expect(numbers(await named('C++ 4 Labs'), 'Is CCC 4 Labs open?')).toEqual([refused('4 Labs')]);
    expect(numbers(await named('A.1 West (UK)'), 'Is A.1 West (UK) open?')).toEqual([]);
    expect(numbers(await named('A.1 West (UK)'), 'Is AX1 West UK open?')).toEqual([refused('1 West')]);
  });
  it('the longer of two names is taken out first', async () => {
    const brief = await briefFor((b) => { b.company.name = 'Route 6 West'; b.customer.config.name = 'Route 6 West 7 Group'; });
    expect(numbers(brief, 'I work at Route 6 West 7 Group.')).toEqual([]);
    expect(numbers(brief, 'Is Route 6 West the right name?')).toEqual([]);
  });
  it('taking the name out does not join the words around it into a backed number', async () => {
    const brief = await named('GTM4 Birchline Dairy'); const offer = brief.play.offers.join(' ').match(/(\d+)[\s-]*([a-z]+)/i)!;
    expect(numbers(brief, `A ${offer[1]} ${offer[2]} call?`)).toEqual([]);
    expect(numbers(brief, `A ${offer[1]} GTM4 Birchline Dairy ${offer[2]} call?`)).toEqual([refused(`${offer[1]} GTM`), refused('4 Birchline')]);
    // Two spaces: the name is taken out here, and the mark left behind keeps the number and its unit apart.
    expect(numbers(brief, `A ${offer[1]}  GTM4 Birchline Dairy ${offer[2]} call?`)).toEqual([refused(offer[1]!)]);
  });
});

describe('a name whose word after the number starts with a quote, a bracket or one letter and an apostrophe', () => {
  it.each([
    ['Unit 4 A', 'Is Unit 4 A still on paper?', '4 A'],
    ['Unit 4 "A"', 'Is Unit 4 "A" still on paper?', '4'],
    ['Unit 4 (9)', 'Is Unit 4 (9) still on paper?', '4'],
    ['Unit 4 O\'', 'Is Unit 4 O\' still on paper?', '4 O'],
    ['Unit 4 - Coaches', 'Is Unit 4 - Coaches still on paper?', '4 - Coaches'],
  ])('the account %s is still left in: "%s"', async (name, say, text) => {
    expect(numbers(await named(name), say)[0]).toEqual(refused(text));
  });
  it('a made-up number beside such a name is still refused', async () => {
    expect(numbers(await named('GTM5 O\'Dell Coaches'), 'GTM5 O\'Dell Coaches saved 5 hours.')).toEqual([refused('5 hours')]);
    expect(numbers(await named('GTM5 "Red Kite" Buses'), 'Is GTM5 "Red Kite" Buses 5% faster?')).toEqual([refused('5%')]);
    expect(numbers(await named('GTM5 O\'Dell Coaches'), 'Is GTM5 O\'Dowd Coaches the right name?')).toEqual([refused('5 O')]);
  });
});

describe('a name with a number written as a word is held to the same rule', () => {
  it.each(['Three Rivers Dairy', 'First National Bank', 'Twelve Oaks Bakery', 'Half Moon Bakery', 'Second Street Bakery'])('%s carries on, so it can be named', async (name) => {
    const brief = await named(name);
    expect(evidenceFor(brief)['name:company']).toEqual({ text: name, source: 'CRM record' });
    expect(numbers(brief, `Would a short look at the cold stores at ${name} help?`, `Temperature logs at ${name}`)).toEqual([]);
    const w = await templateWriter.write(brief);
    expect(checkDraft(w, evidenceFor(brief), brief.customer, brief.play)).toEqual([]);
  });
  it('a made-up number beside it, or one that only looks like the name, is refused', async () => {
    expect(numbers(await named('Three Rivers Dairy'), 'Three Rivers Dairy saved three hours.')).toEqual([refused('three hours')]);
    expect(numbers(await named('Three Rivers Dairy'), 'Is Three Rivers the right name?')).toEqual([refused('Three Rivers')]);
    expect(numbers(await named('Rivers Dairy'), 'Is Three Rivers Dairy the right name?')).toEqual([refused('Three Rivers')]);
    expect(citing(await named('Three Rivers Dairy'), 'We run three rivers.')).toEqual([refused('three rivers')]);
  });
  it.each([
    ['Dairy Twelve', 'Crews at Dairy Twelve hours away still log on paper.', 'Twelve hours'],
    ['Seven Day Dental', 'You get back Seven Day Dental.', 'Seven Day'],
    ['Fifty Percent Club', 'Faults fell Fifty Percent Club.', 'Fifty Percent'],
    ['Area 51 dozen Ltd', 'Teams like yours get Area 51 dozen Ltd back.', '51 dozen'],
    ['Area 51 Zero Ltd', 'Teams like yours get Area 51 Zero Ltd back.', '51 Zero'],
  ])('the account %s stops at its number or reads as an amount, so it is left in: "%s"', async (name, say, text) => {
    expect(numbers(await named(name), say)).toEqual([refused(text)]);
  });
});

describe('through the engine'
, () => {
  const renamed = async () => {
    const { kit, signal } = kitFor(); const customer = kit.customer(); kit.customer = () => ({ ...customer, plays: customer.plays.map((p) => ({ ...p, must_cite: [] })) });
    const company = (await kit.crm.findCompany('cedarwater.example'))!; const find = kit.crm.findCompany.bind(kit.crm);
    kit.crm.findCompany = async (d) => { const c = await find(d); return c && c.id === company.id ? { ...c, name: 'GTM4 Birchline Dairy' } : c; };
    return { kit, signal };
  };
  it('a clean account with a digit in its name reaches a person, and an edit is held to the same check', async () => {
    const { kit, signal } = await renamed();
    kit.writer = { label: 'test', write: async (b) => { const w = await templateWriter.write(b); return { ...w, lines: [...w.lines.slice(0, 1), { say: 'Would a short look at the cold stores at GTM4 Birchline Dairy help?', evidence: [] }, ...w.lines.slice(1)] }; } };
    const r = await runSignal(kit, signal('F01'));
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    const d = kit.store.latestDraft(r.runId)!; const says = d.payload.lines.map((l) => l.say);
    const worse = edit(kit, r.runId, ELI, d.payload_hash, d.payload.subject, says.map((s, i) => i === 1 ? 'GTM4 Birchline Dairy could save 4 hours.' : s));
    expect(worse).toMatchObject({ ok: false, code: 'UNSUPPORTED_NUMBER' });
    expect(edit(kit, r.runId, ELI, d.payload_hash, d.payload.subject, says.map((s, i) => i === 1 ? 'Is GTM4 Birchline Dairy still on paper?' : s))).toMatchObject({ ok: true });
  });
});

describe('the shared charter tests', () => {
  it('hold both halves for a sample customer', async () => {
    const { shared } = await runEvals(kitFor().kit.customer());
    const mine = shared.filter((r) => /company's own name|beside such a name/.test(r.name));
    expect(mine.map((r) => [r.name, r.pass])).toEqual([['a number inside the company\'s own name is not a claim', true], ['a made-up number beside such a name is still refused', true]]);
  });
});

describe('when the refused number is the account\'s own name, the reason says so', () => {
  const note = (brief: Brief, say: string) => checkDraft({ subject: 'Hello', lines: [{ say, evidence: [] }] }, evidenceFor(brief), brief.customer, brief.play).filter((p) => p.code === 'NAME_HAS_NUMBER').map((p) => p.detail);
  it.each(['GTM5 Depot 9', 'GTM5 24 Hours Coaches', 'Area 51'])('%s', async (name) => {
    const brief = await named(name);
    expect(note(brief, `A question for ${name} about its plans.`)).toEqual([`the account's name, "${name}", has a number the check cannot tell apart from a claim, so this account cannot be named in a draft`]);
  });
  it('says nothing when the name is not in the draft, or when the name can be named', async () => {
    expect(note(await named('Area 51'), 'Teams save 40 hours.')).toEqual([]);
    expect(note(await named('Route 66 Foods'), 'Teams at Route 66 Foods save 40 hours.')).toEqual([]);
    expect(note(await named('Area 51'), 'A question for you.')).toEqual([]);
  });
});

describe('a person whose first name is a number word can be greeted', () => {
  it.each(['Seven Okoro', 'Ten Boom', 'First Lastname'])('%s', async (name) => {
    const brief = await briefFor((b) => { b.contact.name = name; });
    const first = name.split(' ')[0]!;
    expect(numbers(brief, `Hi ${first},`)).toEqual([]);
    // Only the greeting. The same word anywhere else is a number.
    expect(numbers(brief, `We serve ${first} kitchens.`)).not.toEqual([]);
  });
});

