// The store's address and phone number as printed on a receipt, and finding a
// merchant already in the ledger by them.
import { receiptLocation, STATES } from './receiptLocation';

const PHONE = /(?<![\d-])\(?(\d{3})\)?[-.\s]\s?(\d{3})[-.\s](\d{4})(?![\d-])/;

// "6793 Wilson Blvd": a number then a word, and no price on the line.
export const isStreetLine = (line: string): boolean =>
  /^\W{0,3}\d{1,6}\s+[A-Za-z]/.test(line) && !/\d[.,]\d{2}(?!\d)/.test(line);

const tidy = (line: string): string => line.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.]+$/g, '').replace(/\s+/g, ' ');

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

/** The city line, with the street line above it when there is one. */
export const findAddress = (text: string): string | undefined => {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const city = cityLineIndex(lines);
  if (city < 0) return undefined;
  const street = city > 0 && isStreetLine(lines[city - 1]) ? lines[city - 1] : undefined;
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

/** Only when one merchant has that address: a shopping centre can share it. */
export const vendorByAddress = (entries: KnownContact[], address?: string): string | undefined => {
  const key = addressKey(address);
  if (!key) return undefined;
  const found = entries.filter(e => addressKey(e.merchantAddress) === key).map(e => e.vendor);
  return new Set(found.map(v => v.toLowerCase())).size === 1 ? found[0] : undefined;
};
