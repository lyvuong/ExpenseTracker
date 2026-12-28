import type { LedgerEntry, ReceiptDraft } from '../types';
import { parseReceipt } from './receiptParser';
import type { ReceiptFields } from './receiptParser';

const plain = (name = ''): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** An unread name on either side can't rule a match out. */
const similar = (a?: string, b?: string): boolean =>
  !plain(a) || !plain(b) || plain(a).includes(plain(b)) || plain(b).includes(plain(a));

const matches = (receipt: ReceiptFields, date?: string, total?: number, vendor?: string): boolean =>
  Boolean(receipt.total && receipt.date) && receipt.date === date &&
  Math.round(receipt.total! * 100) === Math.round(Math.abs(total || 0) * 100) &&
  similar(receipt.vendor, vendor);

/**
 * A warning for each draft that shares its total, date and vendor with an entry
 * or with another draft. Only a warning: nothing is ever dropped for it.
 */
export const duplicateWarnings = (drafts: ReceiptDraft[], entries: LedgerEntry[]): Map<string, string> => {
  const read = drafts.map(d => ({ id: d.id, receipt: parseReceipt(d.text) }));
  const warnings = new Map<string, string>();
  for (const { id, receipt } of read) {
    if (entries.some(e => matches(receipt, e.date, e.amount, e.vendor))) {
      warnings.set(id, 'Possible duplicate of an expense already entered.');
    } else if (read.some(o => o.id !== id && matches(receipt, o.receipt.date, o.receipt.total, o.receipt.vendor))) {
      warnings.set(id, 'Possible duplicate of another receipt waiting here.');
    }
  }
  return warnings;
};
