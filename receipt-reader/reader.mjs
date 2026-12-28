// Watches each person's "Receipts" album in Immich, reads new photos with the
// app's own scanner and sends the drafts to ExpenseTracker. Opens no ports and
// changes nothing in Immich. See docs/RECEIPT_READER_DESIGN.md.
//
// Built with `npm run build`; runs as dist/reader.js.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import convertHeic from 'heic-convert';
import { createWorker } from 'tesseract.js';
import { readReceiptText, setImagePlatform } from '../src/utils/receiptOcr';
import { parseReceipt } from '../src/utils/receiptParser';

const MAX_READS = 3;
const MAX_TEXT = 20_000; // what the endpoint accepts

const need = name => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set the ${name} environment variable.`);
  return value;
};
const immich = `${need('IMMICH_URL').replace(/\/+$/, '').replace(/\/api$/, '')}/api`;
const tracker = need('TRACKER_URL').replace(/\/+$/, '');
const secret = need('RECEIPT_SECRET');
const pollSeconds = Math.max(30, Number(process.env.POLL_SECONDS) || 300);
const dataDir = path.resolve(process.env.DATA_DIR || '/data');

const log = (...parts) => console.log(new Date().toISOString(), ...parts);

setImagePlatform({
  createCanvas,
  toOcrInput: canvas => canvas.toBuffer('image/png'),
  loadImage: async file => {
    let bytes = Buffer.from(await file.arrayBuffer());
    if (/^ftyp(hei|hev|mif1|msf1)/.test(bytes.toString('latin1', 4, 12))) { // HEIC, as iPhones save
      bytes = Buffer.from(await convertHeic({ buffer: bytes, format: 'JPEG', quality: 0.95 }));
    }
    return Object.assign(await loadImage(bytes), { close() {} });
  }
});

const call = async (url, options = {}) => {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${new URL(url).pathname} answered ${response.status}`);
  return response;
};

const readAccounts = async () => {
  const list = JSON.parse(await readFile(path.join(dataDir, 'accounts.json'), 'utf8'));
  if (!Array.isArray(list) || list.some(a => !a?.member || !a?.apiKey)) {
    throw new Error('accounts.json must be a list of { "member", "apiKey", "album" }.');
  }
  return list;
};

const statePath = path.join(dataDir, 'state.json');
const loadState = async () => {
  try {
    const { done = {}, failures = {} } = JSON.parse(await readFile(statePath, 'utf8'));
    return { done, failures };
  } catch (err) {
    // A damaged file is safe to drop: the endpoint never overwrites a draft.
    if (err.code !== 'ENOENT') log('Starting over, state.json is unreadable:', err.message);
    return { done: {}, failures: {} };
  }
};
const saveState = async state => {
  await writeFile(`${statePath}.tmp`, JSON.stringify(state));
  await rename(`${statePath}.tmp`, statePath);
};

/** Every photo in the account's album, or undefined if there's no such album. */
const albumPhotos = async ({ apiKey, album = 'Receipts' }) => {
  const headers = { 'x-api-key': apiKey, Accept: 'application/json' };
  const query = new URLSearchParams({ name: album, isOwned: 'true' });
  const albums = await (await call(`${immich}/albums?${query}`, { headers })).json();
  const ids = albums.filter(a => a.albumName === album).map(a => a.id);
  if (ids.length === 0) return undefined;

  const photos = [];
  let cursor;
  do {
    const { assets } = await (await call(`${immich}/search/metadata`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ filter: { albumIds: { any: ids } }, size: 250, ...(cursor && { cursor }) })
    })).json();
    photos.push(...assets.items.filter(a => a.type === 'IMAGE' && !a.isTrashed));
    cursor = assets.nextCursor;
  } while (cursor);
  return photos;
};

// The first run downloads the language data. Checked before any photo is read,
// so being offline doesn't count against the photos.
let engineReady = false;
const checkEngine = async () => {
  if (engineReady) return;
  await (await createWorker('eng')).terminate();
  engineReady = true;
};

const handle = async (account, asset, state) => {
  const download = await call(`${immich}/assets/${asset.id}/original`, { headers: { 'x-api-key': account.apiKey } });
  const photo = new Blob([await download.arrayBuffer()]);
  await checkEngine();

  let text = '';
  let error = null;
  try {
    text = (await readReceiptText(photo)).slice(0, MAX_TEXT);
  } catch (err) {
    const tries = (state.failures[asset.id] || 0) + 1;
    state.failures[asset.id] = tries;
    await saveState(state);
    log(`Could not read ${asset.id} (try ${tries} of ${MAX_READS}):`, err.message || String(err));
    if (tries < MAX_READS) return;
    error = 'The photo could not be read.';
  }

  const { created } = await (await call(`${tracker}/api/receipts`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      assetId: asset.id,
      member: account.member,
      takenAt: asset.fileCreatedAt,
      text,
      fields: parseReceipt(text),
      error
    })
  })).json();

  // Only now, so anything that failed above is tried again next time.
  state.done[asset.id] = true;
  delete state.failures[asset.id];
  await saveState(state);
  log(`${created ? 'Sent' : 'Already there'}: ${asset.id} from ${account.member}`);
};

const cycle = async () => {
  const state = await loadState();
  for (const account of await readAccounts()) {
    try {
      const photos = await albumPhotos(account);
      if (!photos) {
        log(`${account.member}: no album named "${account.album || 'Receipts'}" yet.`);
        continue;
      }
      for (const asset of photos.filter(a => !state.done[a.id])) {
        try {
          await handle(account, asset, state);
        } catch (err) {
          log(`${account.member}: ${asset.id} will be tried again:`, err.message);
        }
      }
    } catch (err) {
      log(`${account.member}:`, err.message);
    }
  }
};

process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));

await mkdir(dataDir, { recursive: true });
process.chdir(dataDir); // Tesseract keeps its language data in the working folder
log(`Checking Immich every ${pollSeconds} seconds.`);
for (;;) {
  try {
    await cycle();
  } catch (err) {
    log('Check failed:', err.message);
  }
  if (process.env.ONCE) break;
  await new Promise(resolve => setTimeout(resolve, pollSeconds * 1000));
}
// Only reached with ONCE. The OCR worker would keep Node running; the pause lets
// sockets finish closing, which Node on Windows needs before an exit.
setTimeout(() => process.exit(0), 500);
