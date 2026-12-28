// The only server code in ExpenseTracker. It runs for /api/* and takes drafts
// from the receipt reader at home; everything else is the static app.
// See docs/RECEIPT_READER_DESIGN.md.

export interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  // All three are secrets. Until they are set the endpoint stays off.
  RECEIPT_SECRET?: string;
  HOUSEHOLD_CODE?: string;
  FIREBASE_SERVICE_ACCOUNT?: string; // the service account's JSON key file
}

const MAX_BODY_BYTES = 64 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Draft {
  assetId: string;
  member: string;
  takenAt: string;
  text: string;
  fields: Record<string, string | number | boolean>;
  photo?: Record<string, string>;
  error: string | null;
}

const reply = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const sha256 = async (value: string): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));

/** Compares hashes, every byte, so timing says nothing about the secret. */
const sameSecret = async (given: string, expected: string): Promise<boolean> => {
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  return a.reduce((difference, byte, i) => difference | (byte ^ b[i]), 0) === 0;
};

/** The body as text, or undefined once it passes the limit. */
const readLimited = async (request: Request): Promise<string | undefined> => {
  const decoder = new TextDecoder();
  let size = 0;
  let body = '';
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return undefined;
    }
    body += decoder.decode(value, { stream: true });
  }
  return body + decoder.decode();
};

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

const FIELD_NAMES = ['vendor', 'date', 'time', 'total', 'currency', 'cardLast4', 'refund', 'totalConfirmed'];

/** What the reader learned from the photo itself. Coordinates are not accepted. */
const toPhoto = (input: unknown): Draft['photo'] => {
  const { place, city, takenLocal } = (input ?? {}) as Record<string, unknown>;
  const kept: Record<string, string> = {};
  if (place === 'home' || place === 'away') kept.place = place;
  if (isText(city, 100) && city) kept.city = city;
  if (isText(takenLocal, 16) && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(takenLocal)) kept.takenLocal = takenLocal;
  return Object.keys(kept).length ? kept : undefined;
};

/** Only the expected keys, each of the expected kind. Anything else is dropped. */
const toDraft = (input: unknown): Draft | undefined => {
  if (typeof input !== 'object' || input === null) return undefined;
  const { assetId, member, takenAt, text, fields, photo, error } = input as Record<string, unknown>;
  if (!isText(assetId, 36) || !UUID.test(assetId)) return undefined;
  if (!isText(member, 80) || !member.trim()) return undefined;
  if (!isText(takenAt, 40) || Number.isNaN(Date.parse(takenAt))) return undefined;
  if (!isText(text, 20_000)) return undefined;
  if (error !== undefined && error !== null && !isText(error, 500)) return undefined;

  const kept: Draft['fields'] = {};
  for (const [name, value] of Object.entries((fields ?? {}) as Record<string, unknown>)) {
    if (!FIELD_NAMES.includes(name)) continue;
    if (isText(value, 200) || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      kept[name] = value;
    }
  }
  const where = toPhoto(photo);
  return { assetId: assetId.toLowerCase(), member: member.trim(), takenAt, text, fields: kept, ...(where && { photo: where }), error: error ?? null };
};

const base64url = (data: string | ArrayBuffer): string => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  return btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

/** Signs in as the service account and returns a short-lived token for Firestore. */
const accessToken = async (account: ServiceAccount): Promise<string> => {
  const der = atob(account.private_key.replace(/-----[^-]+-----|\s/g, ''));
  const key = await crypto.subtle.importKey(
    'pkcs8', Uint8Array.from(der, c => c.charCodeAt(0)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const unsigned = [
    { alg: 'RS256', typ: 'JWT' },
    {
      iss: account.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 600
    }
  ].map(part => base64url(JSON.stringify(part))).join('.');
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${base64url(signature)}`
    })
  });
  if (!response.ok) throw new Error(`Sign-in failed with ${response.status}`);
  return ((await response.json()) as { access_token: string }).access_token;
};

/** A plain value in the shape Firestore's REST API expects. */
const toValue = (value: unknown): Record<string, unknown> => {
  if (value === null) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return { doubleValue: value };
  return { mapValue: { fields: toFields(value as Record<string, unknown>) } };
};

const toFields = (record: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(record).map(([name, value]) => [name, toValue(value)]));

/**
 * Creates the draft under its photo's ID and never overwrites, so a draft that
 * was saved or dismissed does not come back when the reader sends it again.
 */
const createDraft = async (account: ServiceAccount, household: string, draft: Draft): Promise<boolean> => {
  const token = await accessToken(account);
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}`
    + `/databases/(default)/documents/households/${encodeURIComponent(household)}/receiptDrafts`
    + `?documentId=${draft.assetId}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: toFields({ ...draft, status: 'new', createdAt: new Date().toISOString() })
    })
  });
  if (response.status === 409) return false; // already there
  if (!response.ok) throw new Error(`Firestore answered ${response.status}`);
  return true;
};

const receiveReceipt = async (request: Request, env: Env): Promise<Response> => {
  const { RECEIPT_SECRET, HOUSEHOLD_CODE, FIREBASE_SERVICE_ACCOUNT } = env;
  if (!RECEIPT_SECRET || !HOUSEHOLD_CODE || !FIREBASE_SERVICE_ACCOUNT) {
    return reply(503, { error: 'Receipt upload is not set up.' });
  }
  if (request.method !== 'POST') return reply(405, { error: 'Use POST.' });
  const given = request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!given || !(await sameSecret(given, RECEIPT_SECRET))) return reply(401, { error: 'Not allowed.' });

  const body = await readLimited(request);
  if (body === undefined) return reply(413, { error: 'Too large.' });
  let draft: Draft | undefined;
  try {
    draft = toDraft(JSON.parse(body));
  } catch {
    draft = undefined;
  }
  if (!draft) return reply(400, { error: 'Not a receipt draft.' });

  try {
    const account = JSON.parse(FIREBASE_SERVICE_ACCOUNT) as ServiceAccount;
    const created = await createDraft(account, HOUSEHOLD_CODE.trim().toUpperCase(), draft);
    return reply(created ? 201 : 200, { created });
  } catch (err) {
    // The message only: the draft holds receipt text and stays out of the logs.
    console.error('[Receipts] Could not save a draft:', err instanceof Error ? err.message : 'unknown error');
    return reply(502, { error: 'Could not save the draft. Try again later.' });
  }
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/receipts') return receiveReceipt(request, env);
    if (pathname.startsWith('/api/')) return reply(404, { error: 'Not found.' });
    return env.ASSETS.fetch(request);
  }
};
