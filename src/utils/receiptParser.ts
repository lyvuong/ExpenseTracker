// Plain rules that pick expense fields out of the raw text OCR reads from a
// printed English receipt. Anything not found is left undefined so the form
// keeps whatever it already had.

export interface ReceiptFields {
  vendor?: string;
  date?: string; // YYYY-MM-DD
  time?: string; // HH:MM
  total?: number;
  currency?: string; // ISO 4217, only when the receipt clearly isn't USD
  cardLast4?: string;
  refund?: boolean; // money back, not a purchase
  totalConfirmed?: boolean; // a second figure on the receipt agrees
}

// 1,234.56 / 1.234,56 / 12.50 — always two decimals, so item counts and
// reference numbers aren't mistaken for money.
const AMOUNT = /(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d{1,3}(?:\.\d{3})+|\d+)\s?[.,]\s?(\d{2})(?![\d%]|[.,]\d)/g;

const amountsIn = (line: string): number[] =>
  Array.from(line.matchAll(AMOUNT), m => Number(`${m[1].replace(/[.,]/g, '')}.${m[2]}`));

// "Total" lines that aren't what was paid.
const NOT_TOTAL = /sub\s*-?\s*total|total\s+(savings|saved|discounts?|tax|items?|number|qty|points)|(savings|discount|tax|items?)\s+total/i;
const TENDER = /cash|change|tender|savings|discount/i;

const cents = (value: number): number => Math.round(value * 100);

/** Subtotal plus tax, when the receipt prints both. */
const sumOfParts = (lines: string[]): number | undefined => {
  const figure = (label: RegExp) => lines.filter(l => label.test(l)).flatMap(amountsIn).pop();
  const subtotal = figure(/sub\s*-?\s*total/i);
  const tax = figure(/^\W*(sales\s+)?tax\b/i);
  return subtotal === undefined || tax === undefined ? undefined : (cents(subtotal) + cents(tax)) / 100;
};

/**
 * OCR sometimes reads "$" as "5", turning $228.71 into 5228.71. Undo that only
 * when the shorter figure is backed up: it is subtotal plus tax, or it is also
 * printed elsewhere and nothing else on the receipt is larger.
 */
const dollarFixer = (lines: string[]) => {
  const all = lines.flatMap(amountsIn);
  const expected = sumOfParts(lines);
  return (value: number): number => {
    const digits = value.toFixed(2);
    const shorter = Number(digits.slice(1));
    if (digits[0] !== '5' || digits[1] === '.' || shorter === 0 || value === expected) return value;
    if (shorter === expected) return shorter;
    const othersSmaller = all.every(a => a === value || a <= shorter);
    return all.includes(shorter) && othersSmaller ? shorter : value;
  };
};

// A line saying how the bill was paid repeats the total.
const PAID_BY = /^\W*(amount|paid|debit|credit|visa|master\s?card|amex|discover)\b|\b(visa|debit card)\b/i;

/**
 * True when a "$" figure OCR garbled ("$ 18.495") is bigger than the best clean
 * one, which is then probably an item price rather than the total.
 */
const hasBiggerGarbledFigure = (lines: string[], best: number): boolean =>
  lines.some(l => Array.from(l.replace(AMOUNT, ' ').matchAll(/\$\s?(\d+)/g)).some(m => Number(m[1]) > best));

const readTotal = (lines: string[]): number | undefined => {
  const fix = dollarFixer(lines);
  const candidates: number[] = [];
  lines.forEach((raw, i) => {
    // Some stores space the word out: "T O T A L".
    const line = raw.replace(/t\s*o\s*t\s*a\s*l/gi, 'total');
    if (!/total|amount\s+(due|paid)|balance\s+due/i.test(line) || NOT_TOTAL.test(line)) return;
    let found = amountsIn(line);
    // Some layouts print the figure on the line under the label.
    if (found.length === 0) found = amountsIn(lines[i + 1] || '');
    if (found.length > 0) candidates.push(found[found.length - 1]);
  });
  // The largest total wins, so a restaurant's total with tip beats the one before it.
  if (candidates.length > 0) return Math.max(...candidates.map(fix));

  // No readable total line: trust subtotal plus tax if that figure is printed too.
  const expected = sumOfParts(lines);
  if (expected !== undefined && lines.flatMap(amountsIn).map(fix).includes(expected)) return expected;

  const paid = lines.filter(l => PAID_BY.test(l) && !/change|savings|discount/i.test(l)).flatMap(amountsIn);
  if (paid.length > 0) return Math.max(...paid.map(fix));

  // Tax and rate lines are never the total.
  const rest = lines.filter(l => !TENDER.test(l) && !/tax|%/i.test(l)).flatMap(amountsIn);
  if (rest.length === 0) return undefined;
  const largest = Math.max(...rest.map(fix));
  // Better to leave the amount blank than to fill in a wrong one.
  return hasBiggerGarbledFigure(lines, largest) ? undefined : largest;
};

/**
 * The subtotal, unless it was misread: one the items above it come nowhere near
 * adding up to, as when "18.27" reads "184.97".
 */
const believableSubtotal = (lines: string[], fix: (value: number) => number): number | undefined => {
  let at = lines.length - 1;
  while (at >= 0 && !(/sub\s*-?\s*total/i.test(lines[at]) && amountsIn(lines[at]).length)) at--;
  if (at < 0) return undefined;
  const subtotal = fix(amountsIn(lines[at]).pop()!);
  const above = lines.slice(0, at).flatMap(amountsIn).map(fix);
  // With only a figure or two above it, there are no items to judge by.
  return above.length >= 3 && above.reduce((sum, v) => sum + v, 0) < subtotal / 2 ? undefined : subtotal;
};

/** Figures stated as what was owed or paid, and whether two of them agree. */
const findTotal = (lines: string[]): { total?: number; confirmed: boolean } => {
  const fix = dollarFixer(lines);
  const stated = lines
    .map(l => l.replace(/t\s*o\s*t\s*a\s*l/gi, 'total'))
    .filter(l => (/[t[]?otal|amount|balance|purchase|to pay|mast\w*\W?card/i.test(l) || PAID_BY.test(l)) && !NOT_TOTAL.test(l) && !/change|savings|discount/i.test(l))
    .flatMap(l => amountsIn(l).slice(-1))
    .map(fix);
  const parts = sumOfParts(lines);
  const agreed = (value: number) => value === parts || stated.filter(v => v === value).length >= 2;
  // Well under the subtotal is a part of the bill (a split payment) or lost digits.
  const subtotal = believableSubtotal(lines, fix);
  const tooSmall = (value: number) => subtotal !== undefined && value < subtotal * 0.7;
  const backed = stated.filter(v => v > 0 && !tooSmall(v) && agreed(v));
  const best = backed.length > 0 ? Math.max(...backed) : undefined;

  let total = readTotal(lines);
  // Far above a figure the receipt repeats is a misread, not a tip.
  if (best !== undefined && (total === undefined || total > best * 1.35 || total < best)) total = best;
  // Blank is better than wrong.
  if (total !== undefined && tooSmall(total)) total = undefined;

  return { total, confirmed: total !== undefined && agreed(total) };
};

/** A trailing minus on a payment or total, or a line that says refund or return. */
const isRefund = (text: string): boolean =>
  /^.*\b(visa|master\s?card|amex|discover|sub\s?total|total|mdse)\b.*\d[.,]\d{2}\s?-(?![\w])/im.test(text) ||
  /\brefund\s+(total|amount)\b|\bthis return\b|\breturn tax\b/i.test(text);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const toISODate = (year: number, month: number, day: number): string | undefined => {
  const fullYear = year < 100 ? 2000 + year : year;
  const date = new Date(fullYear, month - 1, day);
  if (date.getMonth() !== month - 1 || date.getDate() !== day) return undefined;
  // A date in the future or years old is almost always a misread.
  const now = Date.now();
  const ageDays = (now - date.getTime()) / 86_400_000;
  if (ageDays < -1 || ageDays > 365 * 5) return undefined;
  return `${fullYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

const findDate = (printed: string): string | undefined => {
  // OCR can split "12/26/26" into "1 2/26/26", which would read as February.
  const text = printed.replace(/(^|\s)1 ([0-2])(?=\/\d{2}\/\d{2})/g, '$11$2');
  const month = `(${MONTHS.join('|')})[a-z]*\\.?`;
  const patterns: [RegExp, (m: RegExpMatchArray) => string | undefined][] = [
    [/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/g, m => toISODate(+m[1], +m[2], +m[3])],
    [/\b(\d{1,2})([-/.])(\d{1,2})\2(20\d{2}|\d{2})\b/g, m => {
      const first = +m[1];
      const second = +m[3];
      // US month/day unless that's impossible (or the European dotted form).
      return first > 12 || m[2] === '.'
        ? toISODate(+m[4], second, first)
        : toISODate(+m[4], first, second);
    }],
    [new RegExp(`\\b${month}\\s*(\\d{1,2}),?\\s*(20\\d{2}|\\d{2})\\b`, 'gi'),
      m => toISODate(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2])],
    [new RegExp(`\\b(\\d{1,2})[\\s-]*${month}[\\s-]*(20\\d{2}|\\d{2})\\b`, 'gi'),
      m => toISODate(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1])]
  ];

  for (const [pattern, read] of patterns) {
    const found = Array.from(text.matchAll(pattern), read).filter((iso): iso is string => Boolean(iso));
    // A date is often printed more than once. The reading seen most wins; a tie goes to the first.
    const seen = (date: string) => found.filter(d => d === date).length;
    if (found.length > 0) return found.reduce((best, date) => (seen(date) > seen(best) ? date : best));
  }
  return undefined;
};

// Opening hours are not when the purchase happened.
const HOURS = /\bopen\b|\bdaily\b|\bhours\b|[ap]\.?m\.?\s*(to|-)\s*\d/i;

const findTime = (printed: string): string | undefined => {
  const lines = printed.split('\n').filter(l => !HOURS.test(l));
  // The time beside a date is the most dependable.
  const dated = lines.filter(l => /\d{1,2}[-/]\d{1,2}[-/]\d{2}/.test(l));
  const text = [...dated, ...lines].join('\n');
  const match = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\s*([ap])?\.?(?:m\b)?/i);
  if (!match) return undefined;
  let hour = Number(match[1]);
  const meridiem = match[3]?.toLowerCase();
  if (meridiem === 'p' && hour < 12) hour += 12;
  if (meridiem === 'a' && hour === 12) hour = 0;
  return `${String(hour).padStart(2, '0')}:${match[2]}`;
};

// A symbol or code only counts next to a figure: OCR noise turns stray marks
// into "¥". "$" is used by many currencies, so it is treated as USD, and a
// receipt that shows it needs a written code to count as anything else.
const CODES = 'EUR|GBP|JPY|CAD|AUD|MXN|CHF|CNY|HKD|SGD|KRW|THB|INR|NZD';
const CODE_BY_AMOUNT = new RegExp(`\\b(${CODES})\\b[\\s:$)]{0,3}\\d|\\d\\s?(${CODES})\\b`);
const SYMBOLS: [string, RegExp][] = [
  ['EUR', /€\s?\d|\d\s?€/],
  ['GBP', /£\s?\d|\d\s?£/],
  ['JPY', /¥\s?\d|\d\s?¥/]
];

const findCurrency = (text: string): string | undefined => {
  const code = text.match(CODE_BY_AMOUNT);
  if (code) return code[1] || code[2];
  if (text.includes('$')) return undefined;
  return SYMBOLS.find(([, pattern]) => pattern.test(text))?.[0];
};

// Big chains, whose logos OCR often garbles but whose name or website is printed elsewhere.
const CHAINS: [string, RegExp][] = [
  ['Aldi', /\baldi\.us\b|^\W*aldi\W*$/im],
  ['Lidl', /\b[l1i]idl\.com\b|\blidl plus\b/i],
  ['Costco', /\bcostco\b/i],
  ['Harris Teeter', /harris\s?teeter/i],
  ['Trader Joe\'s', /tra[dc]er\s?joe|traderjoes/i],
  ['Kohl\'s', /\bkohl\s?['’]s\b/i]
];

const findChain = (text: string): string | undefined => CHAINS.find(([, pattern]) => pattern.test(text))?.[0];

const NOT_VENDOR = /take\s?out|dine\s?in|welcome|thank|receipt|invoice|order|store\s*#|cashier|server|table|www\.|https?:|@|\b(street|st\.|avenue|ave\.?|road|rd\.|blvd|suite|drive|dr\.)\b|\b[A-Z]{2}\s+\d{5}\b|\d{3}[-.)\s]\s?\d{3}[-.\s]\d{4}/i;

// The item table's headings. The store's name is always above them.
const COLUMN_HEADINGS = /\b(description|qty|quantity|amount|sub\s*-?\s*total)\b|^tax\b/i;

// OCR noise: symbols no store puts in its name, or a string of tiny fragments.
const isNoise = (line: string): boolean =>
  /[~|=<>{}\\_“”«»¢§®©]/.test(line) || (line.split(/\s+/).length >= 3 && !/[a-z]{3}/i.test(line));

const findVendor = (lines: string[]): string | undefined => {
  const headings = lines.findIndex(l => COLUMN_HEADINGS.test(l));
  const header = lines.slice(0, headings >= 0 ? Math.min(headings, 6) : 6);
  const line = header.find(l => {
    const letters = l.replace(/[^a-z]/gi, '').length;
    return letters >= 3 && letters >= l.replace(/\s/g, '').length * 0.6 && !NOT_VENDOR.test(l) && !isNoise(l);
  });
  if (!line) return undefined;
  const clean = line.replace(/^[^a-z0-9]+|[^a-z0-9.)']+$/gi, '').replace(/\s+/g, ' ');
  // Receipts shout in capitals; the ledger doesn't.
  return clean === clean.toUpperCase()
    ? clean.toLowerCase().replace(/(^|[\s&/-])([a-z])/g, (_, gap, c) => gap + c.toUpperCase())
    : clean;
};

const squash = (value: string): string => value.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Number of single-character edits that turn one string into the other. */
const editDistance = (a: string, b: string): number => {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[b.length];
};

// A store prints its name at the top or bottom. Looking only there stops a
// misread word among the items or card details from matching a vendor.
const edgeLines = (text: string): string[] => {
  const lines = text.split('\n').map(squash).filter(Boolean);
  return [...lines.slice(0, 8), ...lines.slice(8).slice(-4)];
};

/**
 * The ledger vendor closest to a name on those lines, allowing for a misread letter or two ("Racelay" for "RaceWay").
 */
const closestVendor = (text: string, vendors: string[]): string | undefined => {
  const edges = edgeLines(text).map(l => l.split(' '));
  let best: { vendor: string; distance: number; length: number } | undefined;

  for (const vendor of vendors) {
    const words = squash(vendor).split(' ');
    const name = words.join('');
    // Short names are too easily confused with ordinary words.
    if (name.length < 5) continue;
    const allowed = name.length < 7 ? 1 : 2;

    for (const line of edges) {
      for (let i = 0; i + words.length <= line.length; i++) {
        const seen = line.slice(i, i + words.length).join('');
        if (Math.abs(seen.length - name.length) > allowed) continue;
        // A logo often loses its first letter ("Ostco", "HANH oON TOFU"). That
        // counts as one of the allowed misreads; otherwise it must agree.
        let distance: number;
        if (seen[0] === name[0]) distance = editDistance(seen, name);
        else if (name.length >= 6) distance = 1 + editDistance(seen, name.slice(1));
        else continue;
        if (distance > allowed) continue;
        if (!best || distance < best.distance || (distance === best.distance && name.length > best.length)) {
          best = { vendor, distance, length: name.length };
        }
      }
    }
  }
  return best?.vendor;
};

/**
 * A vendor already in the ledger that appears on the receipt. More dependable
 * than the top line, which is often a logo OCR can't read cleanly.
 */
export const matchKnownVendor = (text: string, vendors: string[]): string | undefined => {
  const edges = edgeLines(text).map(l => ` ${l} `);
  const exact = vendors
    .filter(v => squash(v).length >= 4 && edges.some(l => l.includes(` ${squash(v)} `)))
    .sort((a, b) => b.length - a.length)[0];
  return exact || closestVendor(text, vendors);
};

// OCR often reads a digit as a look-alike letter ("04TT" for "0477").
const LOOK_ALIKE: Record<string, string> = { O: '0', I: '1', l: '1', T: '7', S: '5', B: '8' };

/** The digits after a run of masking characters, when at most two were misread. */
const maskedDigits = (text: string): string | undefined => {
  for (const [, seen] of text.matchAll(/(?:[*•]{2,}|[x#XN]{3,})[ \t-]*([0-9OIlTSB]{4})\b/g)) {
    if (seen.replace(/\D/g, '').length >= 2) return seen.replace(/\D/g, c => LOOK_ALIKE[c]);
  }
  return undefined;
};

export const parseReceipt = (text: string): ReceiptFields => {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  // Member, rewards and terminal numbers are masked like cards but aren't one.
  const paying = lines.filter(l => !/rewards|member|merchant\s*id|\b[mt]id\b/i.test(l)).join('\n');
  // OCR often misreads the masking asterisks, so also accept the four digits
  // ending a line that names a card.
  const cardLast4 = maskedDigits(paying) || (
    paying.match(/(?:[*•]{2,}|[x#]{3,}|ending(?:\s+in)?)[\s-]*(\d{4})\b/i) ||
    paying.match(/\b(?:visa|master\s?card|amex|discover|debit|credit|card)\b.*?(\d{4})[^\S\n]*$/im)
  )?.[1];
  const { total, confirmed } = findTotal(lines);
  const refund = isRefund(text);
  // A return also prints when the item was first sold. That isn't this receipt.
  const purchase = refund ? text.split('\n').filter(l => !/^\W*sale\s*:/i.test(l)).join('\n') : text;
  return {
    vendor: findChain(text) || findVendor(lines),
    date: findDate(purchase) || findDate(text),
    // Without its own time, a return is better left blank than given the sale's.
    time: findTime(purchase),
    total,
    totalConfirmed: confirmed,
    refund,
    currency: findCurrency(text),
    cardLast4
  };
};

/**
 * The entry to copy for a merchant: the newest one in the category used most
 * among the last ten, so a single unusual purchase doesn't decide it.
 * Entries are newest first.
 */
export const usualEntry = <T extends { target?: string; label: string }>(entries: T[]): T | undefined => {
  const recent = entries.slice(0, 10);
  const key = (e: T) => `${e.target}|${e.label}`;
  const uses = new Map<string, number>();
  recent.forEach(e => uses.set(key(e), (uses.get(key(e)) || 0) + 1));
  // A tie goes to the newer entry.
  return recent.reduce<T | undefined>((best, e) => (!best || uses.get(key(e))! > uses.get(key(best))! ? e : best), undefined);
};

// Lines a restaurant prints and a shop doesn't. "Order #" and "Cashier" are on both.
const RESTAURANT = /\btable\s*#?\s*\d|\bgratuity\b|\bserver\b\s*[:#]|\bguests?\b\s*[:#]?\s*\d|\bdine[\s-]?in\b|\btake[\s-]?out\b|^\s*tip\b\s*[:$_]/im;

export const isRestaurantReceipt = (text: string): boolean => RESTAURANT.test(text);

/**
 * A misread year, put right from the photo: "12/11/2024" photographed on
 * 2026-12-27 is this year's. Only when that lands in the two months before.
 */
export const yearFromPhoto = (date?: string, taken?: string): string | undefined => {
  if (!date || !taken) return date;
  const daysBefore = (value: string) => (Date.parse(taken) - Date.parse(value)) / 86_400_000;
  if (!(daysBefore(date) > 300)) return date;
  const year = Number(taken.slice(0, 4));
  return [year, year - 1]
    .map(y => `${y}${date.slice(4)}`)
    .find(candidate => daysBefore(candidate) >= 0 && daysBefore(candidate) <= 60) || date;
};
