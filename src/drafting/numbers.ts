// Reads the numbers in a sentence, written as digits or as words, so the draft check can compare them with the evidence.
// It only reads. What to do about a number nobody can back up is decided in draft.ts.
// A number written in words is a number. These are the words, with the value each one stands for.
const SMALL: Record<string, number> = Object.fromEntries('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ').map((w, i) => [w, i]));
const TENS: Record<string, number> = Object.fromEntries('twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').map((w, i) => [w, (i + 2) * 10]));
const BIG: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9 };
/** Words that are a whole amount alone: the number they stand for and, for "twice", the unit they carry. */
const ALONE: Record<string, [number: string, unit?: string]> = {
  half: ['1/2'], couple: ['2'], twice: ['2', 'time'], thrice: ['3', 'time'],
  ...Object.fromEntries(['halved', 'halves', 'halving'].map((w) => [w, ['1/2']])),
  ...Object.fromEntries(['double', 'doubled', 'doubles', 'doubling'].map((w) => [w, ['2', 'time']])),
  ...Object.fromEntries(['triple', 'tripled', 'triples', 'tripling'].map((w) => [w, ['3', 'time']])),
  ...Object.fromEntries(['quadruple', 'quadrupled', 'quadruples', 'quadrupling'].map((w) => [w, ['4', 'time']])),
};
const ORDINAL: Record<string, number> = Object.fromEntries('first second third fourth fifth sixth seventh eighth ninth tenth'.split(' ').map((w, i) => [w, i + 1]));
/** Every cardinal number word but "one", which is far too common to read as a number wherever it stands. */
const WORDS = [...Object.keys(SMALL).filter((w) => w !== 'one'), ...Object.keys(TENS), 'tens', 'hundred', 'hundreds', 'dozen', 'dozens', ...Object.keys(BIG), ...Object.keys(BIG).map((w) => `${w}s`), ...Object.keys(ALONE).map((w) => w.startsWith('doubl') ? `${w}(?![\\s-]check)` : w)].join('|');
const DIGITS = /([$\u20ac\u00a3])?\s?(\d[\d,]*(?:\.\d+)?)(?:\s*(%)|[\s-]*([a-z]+))?/gi;
// One number as it is spoken: "forty", "two hundred", "twenty-five". "one" counts only next to another number word.
const RUN = `(?:one[\\s-]*)?(?:${WORDS})(?:[\\s-]*(?:one|${WORDS}))*(?:ish|something)?`;
// "one in three", "two out of five", "one of every four". The only places a lone "one" opens a number.
const RATIO = new RegExp(`\\b(one|${RUN})\\s+(?:in|out\\s+of|of\\s+every|in\\s+every)\\s+(one|${RUN})\\b`, 'gi');
// "a third of", "an eighth of", "by a quarter", "one fifth", "one half". Not "a second of", which is time.
const PART: Record<string, string> = { half: '1/2', third: '1/3', quarter: '1/4', fourth: '1/4', fifth: '1/5', sixth: '1/6', seventh: '1/7', eighth: '1/8', ninth: '1/9', tenth: '1/10' };
const PARTS = Object.keys(PART).join('|');
const FRACTION = new RegExp(`\\b(?:(?:a|an)\\s+(${PARTS})(?=\\s+of\\b)|(?<=\\bby\\s)(?:a|an)\\s+(${PARTS})|one[\\s-]+(${PARTS}))\\b`, 'gi');
// A number that is neither a digit nor an English word: "½", "Ⅻ", "四十". Nothing but the same sign backs it.
const SIGN = /[\p{No}\p{Nl}\u3007\u96f6\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341\u767e\u5343\u4e07]+/gu;
// "tenfold", "four-fold".
const FOLD = new RegExp(`\\b(${Object.keys(SMALL).join('|')})[\\s-]?fold\\b`, 'gi');
const SPELLED = new RegExp(`\\b(?:${RUN}|number\\s+one|one(?=\\s+of\\s+every\\b|\\s*%|\\s+(?:percent|per\\s?cent|hours?|minutes?)\\b))\\b`, 'gi');
// "your third recall" counts recalls. "I first saw", "first of all" and "the first quarter" count nothing.
const NTH = new RegExp(`(?<!\\b(?:i|we|you|they|he|she|it|who|at)\\s+)\\b(${Object.keys(ORDINAL).join('|')})\\b`, 'gi');
/** A word as the check compares it: lower case, without a plural "s". */
const singular = (raw: string) => raw.toLowerCase().replace(/(?<=..)s$/, '');
const TIME_WORD = new Set(['quarter', 'week', 'month', 'year', 'day', 'time', 'step', 'thing', 'call', 'meeting', 'session', 'look', 'pass'].map(singular));
const NOT_A_NOUN = new Set(['of', 'to', 'in', 'on', 'at', 'for', 'from', 'and', 'or', 'but', 'is', 'are', 'was', 'were', 'has', 'had', 'i', 'we', 'you', 'the', 'a', 'an', 'that', 'this', 'if', 'as', 'with', 'by', 'so', 'than', 'then'].map(singular));
/** A fresh pattern for any number in a name: a digit, a number word, or "first" to "tenth". */
export const NUMBER_IN_NAME = () => new RegExp(`\\d|\\b(?:one|${WORDS}|${Object.keys(ORDINAL).join('|')})\\b`, 'gi');

// Units where the very next word must match. Anything else is a count of things.
const MEASURE = new Set(['%', '$', 'minute', 'hour', 'day', 'week', 'month', 'year', 'time', 'x', 'point', 'percent', 'hundred', 'thousand', 'million', 'k', 'm', 'dozen', 'score', 'gross', 'pair', 'billion', 'trillion', 'fold']);
export type Quantity = { number: string; unit: string; text: string; /** The next few words, to see what is being counted. */ things: string[]; /** For a number written in words, the same number in digits. Absent when it is not one plain number, so only the same words can back it. */ value?: string };

/** The digits a spoken number stands for, or null when it is not one plain number ("nineteen ninety", "hundreds"). */
function spoken(words: string[]): string | null {
  if (words.length === 1 && ALONE[words[0]!]) return ALONE[words[0]!]![0];
  let total = 0, part = 0, last = '';
  for (const w of words) {
    if (w in SMALL) { if (last === 'small' || (last === 'tens' && (SMALL[w]! > 9 || SMALL[w] === 0))) return null; part += SMALL[w]!; last = 'small'; }
    else if (w in TENS) { if (last === 'small' || last === 'tens') return null; part += TENS[w]!; last = 'tens'; }
    else if (w === 'hundred') { if (part > 99 || last === 'big') return null; part = (part || 1) * 100; last = 'hundred'; }
    else if (w === 'dozen') { if (last === 'dozen') return null; part = (part || 1) * 12; last = 'dozen'; }
    else if (w in BIG) { if (last === 'big') return null; total += (part || 1) * BIG[w]!; part = 0; last = 'big'; }
    else return null;
  }
  return String(total + part);
}

/** A digit is a digit in any script: full-width and other scripts' digits are read as 0 to 9, so "４０ makers" is 40 makers. */
function plainDigits(text: string): string {
  return text.replace(/[^\x00-\x7f]/gu, (c) => {
    // Full-width and styled letters and digits are read as the plain ones. Signs are left as written.
    const plain = c.normalize('NFKC');
    if (/^[a-z0-9]$/i.test(plain)) return plain;
    if (!/\p{Nd}/u.test(c)) return c;
    // Every script's digits sit in a row from its zero, so the place in the row is the value.
    const at = c.codePointAt(0)!; let zero = at;
    while (at - zero < 9 && /\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
    return String(at - zero);
  });
}

/** Numbers with their unit, because approving "30 minutes" says nothing about "30%". Written as digits or as words. */
export function quantities(written: string): Quantity[] {
  const text = plainDigits(written);
  const one = singular;
  const unit = (raw: string) => one(raw).replace(/^percent$/, '%').replace(/^dollar$/, '$');
  const things = (from: number, within = text) => (within.slice(from).split(/[.,;:?!\n]/)[0]!.match(/[a-z]+/gi) ?? []).slice(0, 3).map(one);
  const found: Quantity[] = [];
  // What one pass has read is blanked for the next, so no word is counted twice.
  let rest = text;
  const take = (pattern: RegExp, read: (m: RegExpExecArray, after: number) => Quantity | null) => {
    const from = rest;
    for (const m of from.matchAll(pattern)) {
      const q = read(m, m.index + m[0].length);
      // What is shown back is what was written, where the two line up character for character.
      if (q && written.length === text.length) { const start = m.index + m[0].length - m[0].trimStart().length; q.text = written.slice(start, start + q.text.length); }
      if (q) { found.push(q); rest = rest.slice(0, m.index) + ' '.repeat(m[0].length - 1) + ',' + rest.slice(m.index + m[0].length); }
    }
  };
  const split = (words: string) => words.toLowerCase().split(/[\s-]+/);
  const said = (words: string) => split(words).join(' ');
  const value = (words: string) => spoken(split(words)) ?? said(words);
  /** The word, or the percent sign, straight after a spoken number: what it counts. */
  const next = (after: number) => /^(?:\s*(%)|[\s-]*([a-z]+))/i.exec(text.slice(after));
  const withNext = (m: RegExpExecArray, after: number, digits: string | null, fixed?: string): Quantity => {
    const n = next(after);
    return { number: said(m[0]), unit: fixed ?? unit(n?.[1] ?? n?.[2] ?? ''), text: `${m[0]}${n ? n[0] : ''}`.trim(), things: things(after), ...(digits === null ? {} : { value: digits }) };
  };
  /** Where a number word ends that leads straight into digits. It is read with them. */
  const led = new Set<number>();
  take(DIGITS, (m) => {
    // "nine 2 billion" is one number, and no evidence is written that way, so nothing backs it.
    const lead = new RegExp(`\\b(${WORDS})[\\s-]+[$\u20ac\u00a3]?\\s?$`, 'i').exec(text.slice(0, m.index + m[0].indexOf(m[2]!)));
    if (lead) led.add(lead.index + lead[1]!.length);
    return { number: `${lead ? `${lead[1]!.toLowerCase()} ` : ''}${m[2]!.replace(/,/g, '')}`, unit: m[1] ? '$' : unit(m[3] ?? m[4] ?? ''), text: m[0].trim(), things: things(m.index + (m[1] ?? '').length + m[0].indexOf(m[2]!) + m[2]!.length) };
  });
  take(SIGN, (m, after) => ({ number: m[0], unit: '', text: m[0], things: things(after) }));
  take(RATIO, (m, after) => withNext(m, after, `${value(m[1]!)}/${value(m[2]!)}`));
  take(FRACTION, (m, after) => withNext(m, after, PART[(m[1] ?? m[2] ?? m[3])!.toLowerCase()]!));
  take(FOLD, (m, after) => withNext(m, after, String(SMALL[m[1]!.toLowerCase()]), 'time'));
  take(SPELLED, (m, after) => {
    if (led.has(after)) return null;
    const words = split(m[0]);
    return /^number$/.test(words[0]!) ? withNext(m, after, '1') : withNext(m, after, spoken(words), words.length === 1 ? ALONE[words[0]!]?.[1] : undefined);
  });
  take(NTH, (m, after) => {
    const ahead = things(after, rest).slice(0, 2);
    // "first in Ohio" and "third among makers" are a ranking, which is a claim.
    const ranking = ahead[0] === 'in' || ahead[0] === 'among';
    return ahead.length === 0 || (NOT_A_NOUN.has(ahead[0]!) && !ranking) || ahead.some((w) => TIME_WORD.has(w)) ? null : withNext(m, after, String(ORDINAL[m[1]!.toLowerCase()]));
  });
  return found;
}
/** "12 new inspectors" matches "12 field inspectors". "12 customers" and "12%" do not. */
export const amount = (q: Quantity) => q.value ?? q.number;
export const sameQuantity = (a: Quantity, b: Quantity) => amount(a) === amount(b)
  && (a.unit === b.unit || (!MEASURE.has(a.unit) && !MEASURE.has(b.unit) && a.things.some((t) => b.things.includes(t))));

// A currency sign or a percent-like sign anywhere in a name makes it read as an amount.
const AMOUNT_SIGN = /[%\uFF05\uFE6A\u066A\u2030\u2031\p{Sc}]/u;
// Words that turn the number before them into an amount, on top of MEASURE. Only ever used to leave a name alone.
const AMOUNT_WORD = new Set(['mil', 'mm', 'mn', 'billion', 'bn', 'b', 'trillion', 'grand', 'lakh', 'crore', 'pct', 'pc', 'pp', 'bp', 'hr', 'yr', 'wk', 'mo', 'min', 'second', 'sec', 'quarter', 'decade', 'fold', 'usd', 'eur', 'gbp', 'dollar', 'euro', 'pound', 'cent', 'buck']);
/** "24 Hours", "5 Mil", "Up 37%" and "Save $500" read as an amount all by themselves. */
export const readsAsAmount = (name: string) => AMOUNT_SIGN.test(name) || /\bone\b/i.test(name) || (/\d/.test(name) && new RegExp(`\\b(?:${WORDS})\\b`, 'i').test(name)) || quantities(name).some((q) => [q.unit, ...q.things].some((w) => MEASURE.has(w) || AMOUNT_WORD.has(w)));
/**
 * After its last number the name goes on with a word of its own: "Route 66 Foods", "GTM5 O'Dell Coaches", "GTM5 (North) Lines"
 * and "Three Rivers Dairy" do. "Area 51", "Studio54", "3M", "Unit 4 A" and "7 Eleven" do not.
 */
export function carriesOn(name: string): boolean {
  const last = [...name.matchAll(NUMBER_IN_NAME())].at(-1);
  // A space, then any opening quote or bracket, then a word of two or more characters. An apostrophe or hyphen inside the word is part of it.
  return !!last && /^\s+[\p{Pi}\p{Ps}"']*\p{L}[\p{L}\p{M}'\u2019-]*\p{L}/u.test(name.slice(last.index + last[0].length));
}
