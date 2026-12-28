// Run with: npm run test:worker
// Google is faked, so nothing leaves the machine.
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { test } from 'node:test';
import worker from './index.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = {
  ASSETS: { fetch: async () => new Response('app') },
  RECEIPT_SECRET: 'test-secret',
  HOUSEHOLD_CODE: ' test01 ',
  FIREBASE_SERVICE_ACCOUNT: JSON.stringify({
    project_id: 'demo-project',
    client_email: 'reader@demo-project.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' })
  })
};
const draft = {
  assetId: '0b7e6c2a-1111-4222-8333-944455556666',
  member: 'Sam',
  takenAt: '2026-12-26T18:31:00Z',
  text: 'CORNER MARKET\nTOTAL $22.23',
  fields: { vendor: 'Corner Market', total: 22.23, refund: false, extra: 'dropped' }
};

let calls = [];
let firestoreStatus = 200;
globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), init });
  return String(url).includes('oauth2')
    ? Response.json({ access_token: 'token' })
    : new Response('{}', { status: firestoreStatus });
};

const send = (body, { secret = 'test-secret', method = 'POST', path = '/api/receipts', using = env } = {}) => {
  calls = [];
  return worker.fetch(new Request(`https://app.example${path}`, {
    method,
    headers: { Authorization: `Bearer ${secret}` },
    body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  }), using);
};

test('creates a draft in the household', async () => {
  firestoreStatus = 200;
  const response = await send(draft);
  assert.equal(response.status, 201);
  const [signIn, write] = calls;

  const [header, claims, signature] = signIn.init.body.get('assertion').split('.');
  assert.ok(verify('RSA-SHA256', Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, 'base64url')));

  assert.equal(write.url, 'https://firestore.googleapis.com/v1/projects/demo-project/databases/(default)'
    + `/documents/households/TEST01/receiptDrafts?documentId=${draft.assetId}`);
  const { fields } = JSON.parse(write.init.body);
  assert.deepEqual(fields.status, { stringValue: 'new' });
  assert.deepEqual(fields.error, { nullValue: null });
  assert.deepEqual(fields.fields.mapValue.fields.total, { doubleValue: 22.23 });
  assert.equal(fields.fields.mapValue.fields.extra, undefined);
});

test('keeps what the photo says, but never coordinates', async () => {
  firestoreStatus = 200;
  await send({ ...draft, photo: { place: 'away', city: 'Richmond, Virginia', takenLocal: '2026-12-26T13:31', latitude: 37.5, longitude: -77.4 } });
  const { fields } = JSON.parse(calls[1].init.body);
  assert.deepEqual(fields.photo.mapValue.fields, {
    place: { stringValue: 'away' },
    city: { stringValue: 'Richmond, Virginia' },
    takenLocal: { stringValue: '2026-12-26T13:31' }
  });

  await send({ ...draft, photo: { place: 'nearby', takenLocal: 'yesterday' } });
  assert.equal(JSON.parse(calls[1].init.body).fields.photo, undefined);
});

test('a repeat changes nothing', async () => {
  firestoreStatus = 409;
  const response = await send(draft);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { created: false });
});

test('a database failure asks the reader to retry', async () => {
  firestoreStatus = 500;
  assert.equal((await send(draft)).status, 502);
});

test('refuses bad requests without calling Google', async () => {
  const cases = [
    [401, draft, { secret: 'wrong' }],
    [405, draft, { method: 'GET' }],
    [503, draft, { using: { ASSETS: env.ASSETS } }],
    [400, 'not json', {}],
    [400, 'null', {}],
    [400, { ...draft, assetId: '../metadata/info' }, {}],
    [400, { ...draft, member: '' }, {}],
    [413, { ...draft, text: 'x'.repeat(70_000) }, {}],
    [404, draft, { path: '/api/other' }]
  ];
  for (const [status, body, options] of cases) {
    assert.equal((await send(body, options)).status, status, JSON.stringify(options));
    assert.equal(calls.length, 0);
  }
});

test('leaves other paths to the app', async () => {
  assert.equal(await (await send(draft, { method: 'GET', path: '/about' })).text(), 'app');
});
