// Compares samples/results.json with the correct values in samples/truth.json.
import { readFileSync } from 'node:fs';

const load = name => JSON.parse(readFileSync(new URL(`samples/${name}`, import.meta.url)));
const truth = load('truth.json');
const results = load('results.json');
const plain = v => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const score = {};

for (const [key, want] of Object.entries(truth)) {
  const got = results.find(r => r.name.includes(key))?.fields ?? {};
  for (const [field, value] of Object.entries(want)) {
    const s = score[field] ??= { right: 0, blank: 0, wrong: 0 };
    const read = got[field];
    if (plain(read) === plain(value)) s.right++;
    else if (read === undefined) s.blank++;
    else { s.wrong++; console.log(`${key} ${field}: read ${read}, is ${value}`); }
  }
}
console.table(score);
