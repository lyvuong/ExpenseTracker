// The store's address and phone number as printed on a receipt, and finding a
// merchant already in the ledger by them.
import { receiptLocation } from './receiptLocation';

const PHONE = /(?<![\d-])\(?(\d{3})\)?[-.\s]\s?(\d{3})[-.\s](\d{4})(?![\d-])/;

// "6793 Wilson Blvd": a number then a word, and no price on the line.
export const isStreetLine = (line: string): boolean =>
  /^\W{0,3}\d{1,6}\s+[A-Za-z]/.test(line) && !/\d[.,]\d{2}(?!\d)/.test(line);

const tidy = (line: string): string => line.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.]+$/g, '').replace(/\s+/g, ' ');

export const findPhone = (text: string): string | undefined => {
  const match = text.match(PHONE);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
};

/** The city line, with the street line above it when there is one. */
export const findAddress = (text: string): string | undefined => {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const city = lines.findIndex((line, i) => (i < 10 || i >= lines.length - 6) && receiptLocation(line));
  if (city < 0) return undefined;
  const street = city > 0 && isStreetLine(lines[city - 1]) ? lines[city - 1] : undefined;
  return [street, lines[city]].filter(Boolean).map(l => tidy(l as string)).join(', ');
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
