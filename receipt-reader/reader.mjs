// Watches the "Receipts" albums in Immich, shared ones included, reads new photos with the
// app's own scanner and sends the drafts to ExpenseTracker. Opens no ports and
// changes nothing in Immich. A photo's coordinates are used here and never sent. See docs/RECEIPT_READER_DESIGN.md.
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

// Optional: "latitude,longitude". Without it no photo is marked home or away.
const readHome = () => {
  const value = process.env.HOME_LOCATION?.trim();
  if (!value) return undefined;
  const [lat, lon, ...rest] = value.split(',').map(part => (part.trim() ? Number(part) : NaN));
  if (rest.length || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) {
    throw new Error('HOME_LOCATION must be "latitude,longitude", for example "38.9,-77.04".');
  }
  return { lat, lon };
};
const home = readHome();
const homeRadiusMiles = Number(process.env.HOME_RADIUS_MILES) || 50;

/** Great-circle distance. */
const milesBetween = (a, b) => {
  const rad = degrees => degrees * Math.PI / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(h));
};

/** Where and when the photo was taken, as far as Immich knows. */
const photoInfo = ({ exifInfo, localDateTime }) => {
  const { latitude, longitude, city, state, country, timeZone } = exifInfo || {};
  const info = {};
  // localDateTime is the wall clock where the photo was taken, despite its "Z".
  // With no time zone it is only a guess, so it is left out.
  if (timeZone && localDateTime) info.takenLocal = localDateTime.slice(0, 16);
  if (typeof latitude === 'number' && typeof longitude === 'number') {
    if (home) info.place = milesBetween(home, { lat: latitude, lon: longitude }) <= homeRadiusMiles ? 'home' : 'away';
    const region = country === 'United States of America' ? state : country;
    if (city) info.city = [city, region].filter(Boolean).join(', ').slice(0, 100);
  }
  return Object.keys(info).length ? info : undefined;
};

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
    throw new Error('accounts.json must be a list of { "member", "apiKey", "album", "uploaders" }.');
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

/** Every photo in the account's album and who owns it, or undefined if there's no such album. */
const albumPhotos = async ({ apiKey, album = 'Receipts' }) => {
  const headers = { 'x-api-key': apiKey, Accept: 'application/json' };
  const query = new URLSearchParams({ name: album, isOwned: 'true' });
  const albums = await (await call(`${immich}/albums?${query}`, { headers })).json();
  const named = albums.filter(a => a.albumName === album);
  if (named.length === 0) return undefined;
  const ids = named.map(a => a.id);
  // Immich lists an album's owner first.
  const ownerId = named[0].albumUsers?.[0]?.user?.id;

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
  return { ownerId, photos };
};

/**
 * Whose receipt it is. A shared album also holds other people's photos: those go
 * to the name "uploaders" gives their Immich email or name, or else to their Immich name.
 */
const memberFor = ({ member, uploaders = {} }, ownerId, { ownerId: uploaderId, owner }) => {
  if (!ownerId || !uploaderId || uploaderId === ownerId) return member;
  const keys = [owner?.email, owner?.name].filter(Boolean).map(key => key.toLowerCase());
  const listed = Object.entries(uploaders).find(([key]) => keys.includes(key.trim().toLowerCase()));
  return listed?.[1] || owner?.name?.trim() || member;
};

// The first run downloads the language data. Checked before any photo is read,
// so being offline doesn't count against the photos.
let engineReady = false;
const checkEngine = async () => {
  if (engineReady) return;
  await (await createWorker('eng')).terminate();
  engineReady = true;
};

const handle = async (account, ownerId, asset, state) => {
  const headers = { 'x-api-key': account.apiKey };
  const details = await (await call(`${immich}/assets/${asset.id}`, { headers })).json();
  const download = await call(`${immich}/assets/${asset.id}/original`, { headers });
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

  const member = memberFor(account, ownerId, details);
  const { created } = await (await call(`${tracker}/api/receipts`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      assetId: asset.id,
      member,
      takenAt: asset.fileCreatedAt,
      text,
      fields: parseReceipt(text),
      photo: photoInfo(details),
      error
    })
  })).json();

  // Only now, so anything that failed above is tried again next time.
  state.done[asset.id] = true;
  delete state.failures[asset.id];
  await saveState(state);
  log(`${created ? 'Sent' : 'Already there'}: ${asset.id} from ${member}`);
};

const cycle = async () => {
  const state = await loadState();
  for (const account of await readAccounts()) {
    try {
      const found = await albumPhotos(account);
      if (!found) {
        log(`${account.member}: no album named "${account.album || 'Receipts'}" yet.`);
        continue;
      }
      for (const asset of found.photos.filter(a => !state.done[a.id])) {
        try {
          await handle(account, found.ownerId, asset, state);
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
log(home ? `Photos within ${homeRadiusMiles} miles of home count as local.` : 'HOME_LOCATION is not set, so photos are not marked home or away.');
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
