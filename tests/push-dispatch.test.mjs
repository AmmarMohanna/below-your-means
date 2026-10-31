import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { hkdfSync } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dispatchReminders } from '../src/lib/push-dispatch.js';
import { sendWebPush } from '../src/lib/web-push.js';
import { getPushAuthVersion } from '../src/lib/push-config.js';

const NOW = Date.parse('2026-10-26T10:00:00.000Z');
const DUE = '2026-10-26T09:00:00.000Z';
const FUTURE = '2026-10-27T09:00:00.000Z';
const base64url = (value) => Buffer.from(value).toString('base64url');
const testKeys = (async () => {
  const vapid = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const browser = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  return {
    env: {
      APP_PASSWORD: 'synthetic-password', SESSION_SECRET: 'synthetic-session-secret',
      VAPID_PUBLIC_KEY: base64url(await crypto.subtle.exportKey('raw', vapid.publicKey)),
      VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey('jwk', vapid.privateKey)).d,
      VAPID_SUBJECT: 'mailto:test@example.com',
    },
    subscription: {
      endpoint: 'https://web.push.apple.com/synthetic-device', expirationTime: null,
      keys: { p256dh: base64url(await crypto.subtle.exportKey('raw', browser.publicKey)), auth: base64url(crypto.getRandomValues(new Uint8Array(16))) },
    },
    browser,
    vapid,
  };
})();

async function makeDatabase(t, { devices = 1, afterRun } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  const migrations = new URL('../migrations/', import.meta.url);
  for (const name of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(new URL(name, migrations), 'utf8'));
  }
  t.after(() => sqlite.close());
  const { env: config, subscription } = await testKeys;
  const version = await getPushAuthVersion(config);
  const queries = [];
  const db = {
    prepare(sql) {
      const create = (params = []) => ({
        bind(...values) { return create(values); },
        async run() {
          queries.push(sql);
          const result = sqlite.prepare(sql).run(...params);
          if (afterRun) await afterRun(sql, sqlite);
          return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
        },
        async all() { queries.push(sql); return { success: true, results: sqlite.prepare(sql).all(...params) }; },
        async first() { queries.push(sql); return sqlite.prepare(sql).get(...params) || null; },
      });
      return create();
    },
  };
  for (let index = 1; index <= devices; index++) {
    sqlite.prepare(`INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, auth_version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(index, `${subscription.endpoint}-${index}`, subscription.keys.p256dh,
      subscription.keys.auth, version, DUE, DUE);
  }
  sqlite.prepare('INSERT INTO reminders (id, title, interval_hours, next_due_at, is_active) VALUES (1, ?, 24, ?, 1)')
    .run('Review the week', DUE);
  return { sqlite, env: { ...config, DB: db }, queries };
}

const rows = (sqlite, table) => sqlite.prepare(`SELECT * FROM ${table}`).all().map((value) => ({ ...value }));
const accepted = async () => ({ ok: true, status: 201 });

test('sends each active due occurrence once per device and permits the next occurrence', async (t) => {
  const { sqlite, env } = await makeDatabase(t, { devices: 2 });
  sqlite.prepare('INSERT INTO reminders (id, title, interval_hours, next_due_at, is_active) VALUES (2, ?, 24, ?, 0), (3, ?, 24, ?, 1)')
    .run('Paused', DUE, 'Future', FUTURE);
  const messages = [];
  const sendPush = async (subscription, payload) => { messages.push({ subscription, payload }); return accepted(); };
  const first = await dispatchReminders(env, { now: NOW, sendPush });
  assert.equal(first.sent, 2);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].payload.tag, messages[1].payload.tag);
  assert.equal(messages[0].payload.reminderId, 1);
  assert.equal(messages[0].payload.dueAt, DUE);
  assert.equal(messages[0].payload.url, '/lifestyle');
  await dispatchReminders(env, { now: NOW + 60000, sendPush });
  assert.equal(messages.length, 2);
  sqlite.prepare('UPDATE reminders SET next_due_at = ? WHERE id = 1').run(FUTURE);
  await dispatchReminders(env, { now: NOW + 120000, sendPush });
  assert.equal(messages.length, 2);
  sqlite.prepare('DELETE FROM reminders WHERE id = 3').run();
  await dispatchReminders(env, { now: Date.parse(FUTURE) + 1000, sendPush });
  assert.equal(messages.length, 4);
  assert.notEqual(messages[0].payload.tag, messages[2].payload.tag);
  assert.equal(rows(sqlite, 'push_deliveries').filter((row) => row.sent_at).length, 4);
});

test('concurrent dispatchers cannot send the same device occurrence twice', async (t) => {
  const { env, sqlite } = await makeDatabase(t);
  let sends = 0;
  const sendPush = async () => { sends++; await new Promise((resolve) => setImmediate(resolve)); return accepted(); };
  const results = await Promise.all([
    dispatchReminders(env, { now: NOW, sendPush }), dispatchReminders(env, { now: NOW, sendPush }),
  ]);
  assert.equal(sends, 1);
  assert.equal(results.reduce((sum, result) => sum + result.sent, 0), 1);
  assert.equal(rows(sqlite, 'push_deliveries')[0].attempts, 1);
});

test('an active lease blocks sends and an expired lease can recover', async (t) => {
  const { env, sqlite } = await makeDatabase(t);
  sqlite.prepare(`INSERT INTO push_deliveries (subscription_id, reminder_id, due_at, attempts, lease_until, claim_token)
    VALUES (1, 1, ?, 1, ?, 'old-claim')`).run(DUE, NOW + 30000);
  let sends = 0;
  const sendPush = async () => { sends++; return accepted(); };
  await dispatchReminders(env, { now: NOW, sendPush });
  assert.equal(sends, 0);
  await dispatchReminders(env, { now: NOW + 30001, sendPush });
  assert.equal(sends, 1);
  assert.equal(rows(sqlite, 'push_deliveries')[0].attempts, 2);
});

test('a stale claim cannot overwrite a newer claim after provider completion', async (t) => {
  const { env, sqlite } = await makeDatabase(t);
  const result = await dispatchReminders(env, { now: NOW, sendPush: async () => {
    sqlite.prepare("UPDATE push_deliveries SET claim_token = 'new-owner', lease_until = ?").run(NOW + 120000);
    return accepted();
  } });
  assert.equal(result.sent, 0);
  assert.equal(rows(sqlite, 'push_deliveries')[0].sent_at, null);
  assert.equal(rows(sqlite, 'push_deliveries')[0].claim_token, 'new-owner');
});

test('pause, completion, deletion, and rescheduling after claim prevent a send', async (t) => {
  const actions = [
    "UPDATE reminders SET is_active = 0 WHERE id = 1",
    `UPDATE reminders SET last_done_at = '${DUE}', next_due_at = '${FUTURE}' WHERE id = 1`,
    'DELETE FROM reminders WHERE id = 1',
    `UPDATE reminders SET next_due_at = '${FUTURE}' WHERE id = 1`,
  ];
  for (const action of actions) {
    const { env } = await makeDatabase(t, { afterRun(sql, sqlite) {
      if (sql.includes('INSERT INTO push_deliveries')) sqlite.exec(action);
    } });
    let sends = 0;
    const result = await dispatchReminders(env, { now: NOW, sendPush: async () => { sends++; return accepted(); } });
    assert.equal(sends, 0, action);
    assert.equal(result.skipped, 1);
  }
});

test('transient failure waits for Retry-After, then records a successful retry', async (t) => {
  const { env, sqlite } = await makeDatabase(t);
  let sends = 0;
  const sendPush = async () => ++sends === 1 ? { ok: false, status: 429, retryAfterSeconds: 120 } : accepted();
  const first = await dispatchReminders(env, { now: NOW, sendPush });
  assert.equal(first.retried, 1);
  assert.equal(rows(sqlite, 'push_deliveries')[0].next_attempt_at, NOW + 120000);
  await dispatchReminders(env, { now: NOW + 119999, sendPush });
  assert.equal(sends, 1);
  const second = await dispatchReminders(env, { now: NOW + 120000, sendPush });
  assert.equal(second.sent, 1);
  assert.equal(sends, 2);
  await dispatchReminders(env, { now: NOW + 3600000, sendPush });
  assert.equal(sends, 2);
});

test('network failure retries, while permanent provider failures do not loop', async (t) => {
  for (const status of [0, 408, 425, 500, 503, 400, 401, 403, 413, 302]) {
    const { env, sqlite } = await makeDatabase(t);
    const result = await dispatchReminders(env, { now: NOW, sendPush: async () => {
      if (status === 0) throw new Error('A private provider error');
      return { ok: false, status };
    } });
    const retryable = [0, 408, 425, 500, 503].includes(status);
    assert.equal(result.retried, retryable ? 1 : 0, String(status));
    assert.equal(result.failed, retryable ? 0 : 1, String(status));
    assert.equal(rows(sqlite, 'push_deliveries')[0].last_status, status);
    let sends = 0;
    await dispatchReminders(env, { now: NOW + 3600000, sendPush: async () => { sends++; return accepted(); } });
    assert.equal(sends, retryable ? 1 : 0);
  }
});

test('retry cap stops one failed occurrence but allows the next reminder occurrence', async (t) => {
  const { env, sqlite } = await makeDatabase(t);
  let sends = 0;
  const sendPush = async () => { sends++; return { ok: false, status: 503 }; };
  for (let attempt = 0; attempt < 10; attempt++) {
    await dispatchReminders(env, { now: NOW + attempt * 3600000, sendPush });
  }
  assert.equal(sends, 6);
  assert.equal(rows(sqlite, 'push_deliveries')[0].attempts, 6);
  assert.equal(rows(sqlite, 'push_deliveries')[0].next_attempt_at, 0);
  sqlite.prepare('UPDATE reminders SET next_due_at = ? WHERE id = 1').run(FUTURE);
  const result = await dispatchReminders(env, { now: Date.parse(FUTURE) + 1000, sendPush: accepted });
  assert.equal(result.sent, 1);
  assert.equal(rows(sqlite, 'push_deliveries').find((row) => row.due_at === FUTURE).attempts, 1);
});

test('each run stays bounded and later runs deliver the remaining devices', async (t) => {
  const { env, queries } = await makeDatabase(t, { devices: 12 });
  const first = await dispatchReminders(env, { now: NOW, sendPush: accepted });
  assert.equal(first.sent, 8);
  assert.ok(queries.length + first.sent < 50, 'SQL and provider calls stay below 50');
  const second = await dispatchReminders(env, { now: NOW, sendPush: accepted });
  assert.equal(second.sent, 4);
});

test('cleanup removes old superseded occurrences without re-alerting an old current occurrence', async (t) => {
  const { env, sqlite } = await makeDatabase(t);
  const old = '2026-08-01T09:00:00.000Z';
  const older = '2026-07-01T09:00:00.000Z';
  sqlite.prepare('UPDATE reminders SET next_due_at = ? WHERE id = 1').run(old);
  sqlite.prepare(`INSERT INTO push_deliveries (subscription_id, reminder_id, due_at, sent_at, attempts)
    VALUES (1, 1, ?, ?, 1), (1, 1, ?, ?, 1)`).run(old, old, older, older);
  let sends = 0;
  await dispatchReminders(env, { now: NOW, sendPush: async () => { sends++; return accepted(); } });
  assert.equal(sends, 0);
  assert.deepEqual(rows(sqlite, 'push_deliveries').map((row) => row.due_at), [old]);
});

test('404 and 410 remove only the expired device and its delivery records', async (t) => {
  for (const status of [404, 410]) {
    const { env, sqlite } = await makeDatabase(t, { devices: 2 });
    const result = await dispatchReminders(env, { now: NOW, sendPush: async (subscription) =>
      subscription.endpoint.endsWith('-1') ? { ok: false, status } : accepted() });
    assert.equal(result.removed, 1);
    assert.equal(result.sent, 1);
    assert.deepEqual(rows(sqlite, 'push_subscriptions').map((row) => row.id), [2]);
    assert.deepEqual(rows(sqlite, 'push_deliveries').map((row) => row.subscription_id), [2]);
  }
});

test('an old expired response cannot delete refreshed subscription keys', async (t) => {
  const { env, sqlite } = await makeDatabase(t);
  await dispatchReminders(env, { now: NOW, sendPush: async () => {
    sqlite.prepare("UPDATE push_subscriptions SET auth = 'new-auth' WHERE id = 1").run();
    return { ok: false, status: 410 };
  } });
  assert.equal(rows(sqlite, 'push_subscriptions').length, 1);
});

test('auth rotation removes previous registrations and missing configuration sends nothing', async (t) => {
  const { env, sqlite, queries } = await makeDatabase(t, { devices: 2 });
  sqlite.prepare("UPDATE push_subscriptions SET auth_version = 'old-version' WHERE id = 1").run();
  const result = await dispatchReminders(env, { now: NOW, sendPush: accepted });
  assert.equal(result.sent, 1);
  assert.deepEqual(rows(sqlite, 'push_subscriptions').map((row) => row.id), [2]);
  const before = queries.length;
  const disabled = await dispatchReminders({ ...env, VAPID_PRIVATE_KEY: '' }, { now: NOW, sendPush: accepted });
  assert.equal(disabled.enabled, false);
  assert.equal(queries.length, before);
});

test('transport produces a valid VAPID signature and a browser-decryptable aes128gcm payload', async () => {
  const { env, subscription, browser, vapid } = await testKeys;
  const payload = { title: 'Below Your Means', body: 'تذكير', tag: 'test-occurrence', url: '/dashboard' };
  let request;
  const result = await sendWebPush(subscription, payload, env, { fetchImpl: async (url, options) => {
    request = { url, ...options };
    return new Response(null, { status: 201 });
  } });
  assert.equal(result.ok, true);
  assert.equal(request.url, subscription.endpoint);
  assert.equal(request.redirect, 'manual');
  assert.equal(request.headers['content-encoding'], 'aes128gcm');
  assert.equal(request.headers.TTL, '3600');
  assert.match(request.headers.Topic, /^[A-Za-z0-9_-]{32}$/);
  assert.ok(request.signal instanceof AbortSignal);
  const authorization = request.headers.authorization;
  assert.ok(authorization.endsWith(`, k=${env.VAPID_PUBLIC_KEY}`));
  const jwt = authorization.slice('vapid t='.length).split(', k=')[0];
  const [header, claims, signature] = jwt.split('.');
  const decoded = JSON.parse(Buffer.from(claims, 'base64url').toString());
  assert.equal(decoded.aud, new URL(subscription.endpoint).origin);
  assert.equal(decoded.sub, env.VAPID_SUBJECT);
  assert.ok(decoded.exp > Date.now() / 1000);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, vapid.publicKey,
    Buffer.from(signature, 'base64url'), new TextEncoder().encode(`${header}.${claims}`)));

  // Independently decode RFC 8188 framing and derive the receiver's RFC 8291 keys.
  const body = Buffer.from(request.body);
  assert.equal(body.length, 4096);
  assert.equal(body.readUInt32BE(16), 4096);
  const serverPublicBytes = body.subarray(21, 21 + body[20]);
  const serverPublic = await crypto.subtle.importKey('raw', serverPublicBytes, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: serverPublic }, browser.privateKey, 256);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(subscription.keys.p256dh, 'base64url'), serverPublicBytes]);
  const ikm = hkdfSync('sha256', Buffer.from(shared), Buffer.from(subscription.keys.auth, 'base64url'), info, 32);
  const keyBytes = hkdfSync('sha256', Buffer.from(ikm), body.subarray(0, 16), Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdfSync('sha256', Buffer.from(ikm), body.subarray(0, 16), Buffer.from('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  const plaintext = Buffer.from(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, aes, body.subarray(21 + body[20])));
  let delimiter = plaintext.length - 1;
  while (plaintext[delimiter] === 0) delimiter--;
  assert.equal(plaintext[delimiter], 2);
  assert.deepEqual(JSON.parse(plaintext.subarray(0, delimiter).toString()), payload);
});

test('transport rejects untrusted endpoints, invalid keys, and oversized messages before fetching', async () => {
  const { env, subscription } = await testKeys;
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response(null, { status: 201 }); };
  for (const endpoint of ['http://web.push.apple.com/x', 'https://127.0.0.1/x', 'https://web.push.apple.com.attacker.test/x']) {
    const result = await sendWebPush({ ...subscription, endpoint }, {}, env, { fetchImpl });
    assert.equal(result.status, 400);
  }
  assert.equal((await sendWebPush({ ...subscription, keys: { auth: 'invalid', p256dh: 'invalid' } }, {}, env, { fetchImpl })).status, 400);
  assert.equal((await sendWebPush(subscription, { body: 'x'.repeat(5000) }, env, { fetchImpl })).status, 413);
  assert.equal(calls, 0);
});

test('transport does not follow redirects and returns only sanitized failure data', async () => {
  const { env, subscription } = await testKeys;
  let calls = 0;
  const redirected = await sendWebPush(subscription, {}, env, { fetchImpl: async (_url, options) => {
    calls++;
    assert.equal(options.redirect, 'manual');
    return new Response('private response body', { status: 302, headers: { location: 'https://127.0.0.1/private' } });
  } });
  assert.deepEqual(redirected, { ok: false, status: 302, retryAfterSeconds: null });
  assert.equal(calls, 1);
  const failed = await sendWebPush(subscription, {}, env, { fetchImpl: async () => { throw new Error(subscription.endpoint); } });
  assert.deepEqual(failed, { ok: false, status: 0, retryAfterSeconds: null });
  const limited = await sendWebPush(subscription, {}, env, { fetchImpl: async () => new Response(null, { status: 429, headers: { 'retry-after': '120' } }) });
  assert.deepEqual(limited, { ok: false, status: 429, retryAfterSeconds: 120 });
});
