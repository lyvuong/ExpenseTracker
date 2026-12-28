// Works out from a scanned receipt's address, its photo and the saved trips,
// whether it was a travel expense.
import type { PhotoInfo, Trip } from '../types';

// ZIP codes starting with these are home (Northern Virginia).
const HOME_ZIP_PREFIXES = ['201', '220', '221', '222', '223'];
const HOME_STATE = 'VA';

export const STATES = new Set(
  ('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA PR RI SC SD TN TX UT VT VA WA WV WI WY').split(' ')
);

// A country name counts only where an address would put it: ending a line.
const ABROAD = /(,\s*|^)(canada|mexico|france|italy|spain|portugal|germany|austria|switzerland|netherlands|belgium|united kingdom|england|ireland|iceland|greece|japan|korea|china|taiwan|hong kong|singapore|thailand|vietnam|viet nam|cambodia|australia|new zealand)\s*\.?$/i;

/** 'home' or 'away' from the printed address; undefined when it can't tell. */
export const receiptLocation = (text: string): 'home' | 'away' | undefined => {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  // The store's address is at the top or bottom, not among the items.
  const edges = [...lines.slice(0, 10), ...lines.slice(10).slice(-6)];

  for (const line of edges) {
    // OCR can lowercase the state ("vA"), accepted only after the city's comma.
    const match = line.match(/\b([A-Z]{2})\b[.,]?\s+(\d{5})(?:-\d{4})?\b/)
      || line.match(/,\s*([A-Za-z]{2})\b[.,]?\s+(\d{5})(?:-\d{4})?\b/);
    if (match && STATES.has(match[1].toUpperCase())) {
      return HOME_ZIP_PREFIXES.includes(match[2].slice(0, 3)) ? 'home' : 'away';
    }
  }
  for (const line of edges) {
    // "City, ST" without a ZIP. In the home state that could be anywhere.
    const state = line.match(/,\s*([A-Z]{2})\.?$/)?.[1];
    if (state && STATES.has(state) && state !== HOME_STATE) return 'away';
    if (ABROAD.test(line)) return 'away';
  }
  return undefined;
};

/**
 * Where the purchase was made. The photo's location counts only when it was
 * taken on the receipt's date: one photographed later, back at home, says
 * nothing about the store. Otherwise the printed address decides.
 */
export const purchaseLocation = (text: string, date?: string, photo?: PhotoInfo): 'home' | 'away' | undefined =>
  (date && photo?.takenLocal?.startsWith(date) ? photo.place : undefined) || receiptLocation(text);

/** The saved trip under way on that date. */
export const tripOnDate = (trips: Trip[], date?: string): Trip | undefined =>
  date ? trips.find(t => t.startDate && t.startDate <= date && date <= (t.endDate || t.startDate)) : undefined;
