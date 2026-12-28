// Each payment method can list the last four digits of the cards behind it, so a
// scanned receipt can be matched to one. A payment may have several: a replaced
// card, or a phone wallet that prints a different number.
import type { PaymentTypeItem } from '../types';
import { normalizeMemberName } from './transactions';

/** The four-digit numbers in what was typed, such as "0477, 5330". */
export const parseCardDigits = (input: string): string[] =>
  Array.from(new Set(input.split(/\D+/).filter(part => part.length === 4)));

export const paymentForCard = (paymentTypes: PaymentTypeItem[], cardLast4: string): string | undefined =>
  paymentTypes.find(p => p.cardDigits?.includes(cardLast4))?.name;

/**
 * The payment methods to save after a card was paid with `name`. The digits
 * move there from any other method, so correcting the payment once is enough.
 * Nothing changes for cash or a name that isn't in the list.
 */
export const learnCard = (paymentTypes: PaymentTypeItem[], name: string, cardLast4: string): PaymentTypeItem[] => {
  const chosen = paymentTypes.find(p => p.name === name);
  if (!chosen || name.toLowerCase() === 'cash') return [];
  return paymentTypes.flatMap(p => {
    const digits = p.cardDigits || [];
    if (p === chosen) return digits.includes(cardLast4) ? [] : [{ ...p, cardDigits: [...digits, cardLast4] }];
    return digits.includes(cardLast4) ? [{ ...p, cardDigits: digits.filter(d => d !== cardLast4) }] : [];
  });
};

/**
 * The household member a payment belongs to, going by the name in it: "VISA -
 * Citi Costco - Huong Pham" or "HSA - Huong". Uses the app's own aliases, so
 * "Anh Vuong" is Ly Vuong. Undefined when it names nobody.
 */
export const memberForPayment = (payment: string, members: string[]): string | undefined =>
  payment.split(/\s+-\s+/).filter(Boolean).reverse()
    .map(normalizeMemberName)
    .find(name => members.includes(name));
