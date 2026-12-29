// Runs the built reader against a pretend Immich and the real endpoint code,
// with Google faked. The photo is drawn here, so no real receipt is involved.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import worker from '../worker/index.ts';

const reader = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist', 'reader.js');
const GOOD = '11111111-1111-4111-8111-111111111111';
const BROKEN = '22222222-2222-4222-8222-222222222222';
const VIDEO = '33333333-3333-4333-8333-333333333333';
const ALBUM = '44444444-4444-4444-8444-444444444444';
const SHARED = '55555555-5555-4555-8555-555555555555';
const OWNER = '66666666-6666-4666-8666-666666666666';
const OTHER = '77777777-7777-4777-8777-777777777777';
const SECRET = 'test-secret';

const receiptPhoto = () => {
  const canvas = createCanvas(900, 1300);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, 900, 1300);
  context.fillStyle = '#000';
  context.font = '42px sans-serif';
  ['CORNER MARKET', '123 Main Street', 'Springfield, VA 22150', '', 'Milk          3.49',
    'Bread         2.51', 'SUBTOTAL      6.00', 'TAX           0.36', 'TOTAL         6.36', '', '12/26/2026 17:05']
    .forEach((line, i) => context.fillText(line, 80, 100 + i * 70));
  return canvas.toBuffer('image/jpeg');
};

const listen = handler => new Promise(resolve => {
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    try {
      const [status, body] = await handler(request, Buffer.concat(chunks));
      response.writeHead(status).end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    } catch (err) {
      console.error(err);
      response.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
});

test('reads new album photos once and sends drafts the endpoint accepts', async t => {
  const drafts = new Map();
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  const env = {
    RECEIPT_SECRET: SECRET,
    HOUSEHOLD_CODE: 'home',
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: 'demo', client_email: 'a@b.c', private_key: privateKey })
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/')) return Response.json({ access_token: 'token' });
    const id = new URL(url).searchParams.get('documentId');
    if (drafts.has(id)) return new Response('', { status: 409 });
    drafts.set(id, JSON.parse(options.body).fields);
    return Response.json({});
  });

  const downloads = [];
  const asset = (id, type) => ({ id, type, isTrashed: false, fileCreatedAt: '2026-12-26T22:05:00.000Z' });
  const immich = await listen((request, body) => {
    if (request.headers['x-api-key'] !== 'good-key') return [401, {}];
    const url = new URL(request.url, 'http://immich');
    if (url.pathname === '/api/albums') return [200, [{ id: ALBUM, albumName: 'Receipts', albumUsers: [{ user: { id: OWNER }, role: 'owner' }] }]];
    if (url.pathname === '/api/search/metadata') {
      const { filter, cursor } = JSON.parse(body);
      assert.deepEqual(filter.albumIds.any, [ALBUM]);
      const items = cursor ? [asset(BROKEN, 'IMAGE'), asset(VIDEO, 'VIDEO')] : [asset(GOOD, 'IMAGE'), asset(SHARED, 'IMAGE')];
      return [200, { assets: { items, nextCursor: cursor ? null : 'page-2' } }];
    }
    const [, , , id, original] = url.pathname.split('/');
    if (!original) {
      // Taken at 17:05 in Richmond, about 100 miles from the pretend home.
      if (id === SHARED) return [200, { ownerId: OTHER, owner: { name: 'jsmith', email: 'Jane@Example.com' } }];
      return [200, id !== GOOD ? {} : {
        ownerId: OWNER,
        owner: { name: 'pat.immich', email: 'pat@example.com' },
        localDateTime: '2026-12-26T17:05:00.000Z',
        exifInfo: { latitude: 37.54, longitude: -77.43, city: 'Richmond', state: 'Virginia', country: 'United States of America', timeZone: 'America/New_York' }
      }];
    }
    downloads.push(id);
    return [200, id !== BROKEN ? receiptPhoto() : Buffer.from('not a picture')];
  });
  const app = await listen(async (request, body) => {
    const response = await worker.fetch(
      new Request(`http://app${request.url}`, { method: request.method, headers: request.headers, body }), env);
    return [response.status, await response.json()];
  });

  const dataDir = await mkdtemp(path.join(tmpdir(), 'receipt-reader-'));
  t.after(async () => {
    immich.server.close();
    app.server.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  await writeFile(path.join(dataDir, 'accounts.json'), JSON.stringify([
    { member: 'Wrong Key', apiKey: 'bad-key' },
    { member: 'Pat', apiKey: 'good-key', uploaders: { 'jane@example.com': 'Jane' } }
  ]));

  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [reader], {
      env: { ...process.env, IMMICH_URL: immich.url, TRACKER_URL: app.url, RECEIPT_SECRET: SECRET, DATA_DIR: dataDir, HOME_LOCATION: '38.90,-77.04', ONCE: '1' }
    });
    let output = '';
    child.stdout.on('data', d => { output += d; });
    child.stderr.on('data', d => { output += d; });
    child.on('error', reject);
    child.on('close', code => (code === 0 ? resolve(output) : reject(new Error(output))));
  });

  const first = await run();
  assert.match(first, /Wrong Key: \/api\/albums answered 401/, first);
  assert.deepEqual([...drafts.keys()], [GOOD, SHARED], first);
  assert.equal(drafts.get(SHARED).member.stringValue, 'Jane', 'a shared photo belongs to whoever added it');
  const good = drafts.get(GOOD);
  assert.equal(good.member.stringValue, 'Pat');
  assert.equal(good.status.stringValue, 'new');
  assert.equal(good.fields.mapValue.fields.total.doubleValue, 6.36, good.text.stringValue);
  assert.deepEqual(good.photo.mapValue.fields, {
    place: { stringValue: 'away' },
    city: { stringValue: 'Richmond, Virginia' },
    takenLocal: { stringValue: '2026-12-26T17:05' }
  });
  assert.doesNotMatch(first, /CORNER MARKET/i, 'receipt text stays out of the log');
  assert.doesNotMatch(first, /38\.9|37\.54/, 'coordinates stay out of the log');

  await run();
  assert.equal(drafts.size, 2, 'an unreadable photo waits for its third try');
  const third = await run();
  assert.equal(drafts.get(BROKEN)?.error.stringValue, 'The photo could not be read.', third);
  await run();
  assert.equal(downloads.filter(id => id === GOOD).length, 1, 'a sent photo is not read again');
  assert.equal(downloads.filter(id => id === BROKEN).length, 3);
  assert.equal(downloads.includes(VIDEO), false);
});
