// The store's address and phone number as printed on a receipt, and finding a
// merchant already in the ledger by them.
import { receiptLocation, STATES } from './receiptLocation';

const PHONE = /(?<![\d-])\(?(\d{3})\)?[-.\s]\s?(\d{3})[-.\s](\d{4})(?![\d-])/;

// "6793 Wilson Blvd": a number then a word, and no price on the line.
export const isStreetLine = (line: string): boolean =>
  /^\W{0,3}\d{1,6}\s+[A-Za-z]/.test(line) && !/\d[.,]\d{2}(?!\d)/.test(line);

const tidy = (line: string): string => line.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.]+$/g, '').replace(/\s+/g, ' ');

// Digits OCR commonly reads as letters on a receipt's dot print.
const LOOKALIKE: Record<string, string> = { f: '7', T: '7', l: '1', I: '1', '|': '1', O: '0', S: '5', B: '8', Z: '2' };

/** "f373 Boston Blvd" is "7373 Boston Blvd": one misread character in the street number. */
const repairStreetNumber = (line: string): string =>
  line.replace(/^(\W{0,3})([\dfTlI|OSBZ]{3,6})(?=\s+[A-Za-z])/, (whole, lead: string, number: string) =>
    number.replace(/\d/g, '').length === 1
      ? lead + number.replace(/\D/, letter => LOOKALIKE[letter])
      : whole);

export const findPhone = (text: string): string | undefined => {
  const match = text.match(PHONE);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
};

// "Annandale, VA" with no ZIP, allowing for specks read around the state.
const CITY_STATE = /^[^,\d]*[A-Za-z]{3}[^,\d]*,[^A-Za-z0-9]*([A-Za-z]{2})[^A-Za-z0-9]*$/;

/** Where in the lines the city is printed, or -1. */
export const cityLineIndex = (lines: string[]): number =>
  lines.findIndex((line, i) => {
    if (i >= 10 && i < lines.length - 6) return false;
    if (receiptLocation(line)) return true;
    const state = line.match(CITY_STATE)?.[1];
    if (!state || !STATES.has(state.toUpperCase())) return false;
    // A state read in small letters counts only under a street line.
    return state === state.toUpperCase() || (i > 0 && isStreetLine(lines[i - 1]));
  });

// A street line that ends the way street names do, and a line that is only a name.
const STREET_END = /\b(st|street|ave|avenue|blvd|boulevard|rd|road|dr|drive|pike|turnpike|hwy|highway|pkwy|parkway|ln|lane|ct|court|cir|circle|pl|place|plaza|way)\.?(\s+[NSEW]{1,2})?\W*$/i;
const CITY_ONLY = /^[A-Za-z][A-Za-z.'-]+( [A-Za-z.'-]+){0,2}$/;

/** Some receipts print "155 Hillwood Avenue" over "Falls Church", with no state or ZIP. */
const streetAndCity = (lines: string[]): string | undefined => {
  const at = lines.slice(0, 10).findIndex(line => isStreetLine(line) && STREET_END.test(line));
  if (at < 0) return undefined;
  const city = tidy(lines[at + 1] || '');
  return [tidy(lines[at]), CITY_ONLY.test(city) ? city : ''].filter(Boolean).join(', ');
};

/** The city line, with the street line above it when there is one. */
export const findAddress = (text: string): string | undefined => {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const city = cityLineIndex(lines);
  if (city < 0) return streetAndCity(lines);
  // Repaired only here, where the line's place above the city says it is a street.
  // Specks read before the number ("_ 1373") are dropped first.
  const above = city > 0 ? repairStreetNumber(tidy(lines[city - 1])) : '';
  const street = isStreetLine(above) ? above : undefined;
  const cityLine = lines[city].replace(CITY_STATE, (line, state) =>
    `${line.slice(0, line.indexOf(','))}, ${state.toUpperCase()}`);
  return [street, cityLine].filter(Boolean).map(l => tidy(l as string)).join(', ');
};

interface KnownContact {
  vendor: string;
  merchantAddress?: string;
  merchantPhone?: string;
}

/** A phone number identifies a store. Entries are newest first, so the latest name wins. */
export const vendorByPhone = (entries: KnownContact[], phone?: string): string | undefined =>
  phone ? entries.find(e => e.merchantPhone?.replace(/\D/g, '') === phone.replace(/\D/g, ''))?.vendor : undefined;

// Street number and ZIP stay the same however the street name is read.
const addressKey = (address?: string): string | undefined => {
  const street = address?.match(/^(\d+)\s/)?.[1];
  const zip = address?.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1];
  return street && zip ? `${street} ${zip}` : undefined;
};

const addressParts = (address = '') => {
  const [, number, street] = address.match(/^(\d+)\s+([^,]+),/) || [];
  const zip = address.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1];
  return number && zip ? { number, place: `${street.toLowerCase().replace(/[^a-z]/g, '')} ${zip}` } : undefined;
};

/** One character of the street number read as another, as 7373 read as 1373. */
const nearlySame = (a: string, b: string): boolean =>
  a.length === b.length && [...a].filter((c, i) => c !== b[i]).length <= 1;

/**
 * The address already saved for this merchant on the same street and ZIP, so a
 * correction made once carries to later receipts. The most often saved wins.
 */
export const savedAddress = (entries: KnownContact[], vendor?: string, address?: string): string | undefined => {
  const read = addressParts(address);
  if (!vendor || !read) return undefined;
  const counts = new Map<string, number>();
  for (const e of entries) {
    const saved = addressParts(e.merchantAddress);
    if (e.vendor.toLowerCase() !== vendor.toLowerCase() || saved?.place !== read.place) continue;
    if (nearlySame(saved.number, read.number)) counts.set(e.merchantAddress!, (counts.get(e.merchantAddress!) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
};

/** Only when one merchant has that address: a shopping centre can share it. */
export const vendorByAddress = (entries: KnownContact[], address?: string): string | undefined => {
  const key = addressKey(address);
  if (!key) return undefined;
  const found = entries.filter(e => addressKey(e.merchantAddress) === key).map(e => e.vendor);
  return new Set(found.map(v => v.toLowerCase())).size === 1 ? found[0] : undefined;
};
