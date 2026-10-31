import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { createPushHandlers } from '../src/lib/push-server.js';
import { getPushAuthVersion, normalizePushEndpoint, validatePushSubscription } from '../src/lib/push-config.js';

function keys() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  return { publicKey: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url'), privateKey: jwk.d };
}
const vapid = keys();
const device = keys();
const subscription = { endpoint: 'https://web.push.apple.com/test-device', applicationServerKey: vapid.publicKey, keys: { p256dh: device.publicKey, auth: randomBytes(16).toString('base64url') } };
const origin = 'https://budget.example';

function request(path = 'subscriptions', body = subscription, method = 'POST', headers = {}) {
  return new Request(`${origin}/api/push/${path}`, { method, headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, ...(method !== 'GET' ? { body: JSON.stringify(body) } : {}) });
}

function setup(t, options = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  const folder = new URL('../migrations/', import.meta.url);
  for (const name of readdirSync(folder).filter((name) => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(name, folder), 'utf8'));
  t.after(() => sqlite.close());
  const DB = { prepare(sql) {
    function statement(params = []) { return {
      bind: (...values) => statement(values),
      async first() { return sqlite.prepare(sql).get(...params) || null; },
      async all() { return { results: sqlite.prepare(sql).all(...params) }; },
      async run() { return { meta: sqlite.prepare(sql).run(...params) }; },
    }; }
    return statement();
  } };
  const env = { DB, APP_PASSWORD: 'test-password', SESSION_SECRET: 'test-secret', VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: 'mailto:owner@example.com', ...options.env };
  let current = Date.parse('2026-10-26T10:00:00Z');
  let environmentReads = 0;
  const sent = [];
  const handlers = createPushHandlers({
    isAuthenticated: async () => options.authenticated !== false,
    getEnvironment: async () => { environmentReads++; return env; },
    now: () => current,
    send: async (...args) => { sent.push(args); options.onSend?.(sqlite); return options.result || { ok: true, status: 201 }; },
  });
  return { ...handlers, sqlite, env, sent, advance: (ms) => { current += ms; }, environmentReads: () => environmentReads };
}

test('push handlers authenticate and reject cross-origin mutations before accessing bindings', async (t) => {
  const denied = setup(t, { authenticated: false });
  for (const [name, method] of [['config', 'GET'], ['subscribe', 'POST'], ['unsubscribe', 'DELETE'], ['test', 'POST']]) {
    assert.equal((await denied[name](request('subscriptions', subscription, method))).status, 401);
  }
  assert.equal(denied.environmentReads(), 0);
  const server = setup(t);
  assert.equal((await server.subscribe(request('subscriptions', subscription, 'POST', { Origin: 'https://other.example' }))).status, 403);
  assert.equal(server.environmentReads(), 0);
});

test('config exposes only the public key and disables push until setup is complete', async (t) => {
  const server = setup(t);
  const response = await server.config(request('config', null, 'GET'));
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { enabled: true, publicKey: vapid.publicKey });
  const unconfigured = setup(t, { env: { VAPID_PRIVATE_KEY: '' } });
  assert.deepEqual(await (await unconfigured.config(request('config', null, 'GET'))).json(), { enabled: false, publicKey: null });
  assert.equal((await unconfigured.subscribe(request())).status, 503);
});

test('subscription updates are idempotent and keep secrets out of audit history', async (t) => {
  const server = setup(t);
  assert.equal((await server.subscribe(request())).status, 200);
  const first = server.sqlite.prepare('SELECT * FROM push_subscriptions').get();
  server.sqlite.prepare('UPDATE push_subscriptions SET last_test_at=1234').run();
  server.advance(1000);
  assert.equal((await server.subscribe(request())).status, 200);
  const rows = server.sqlite.prepare('SELECT * FROM push_subscriptions').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, first.id);
  assert.equal(rows[0].last_test_at, 1234);
  assert.equal(rows[0].auth_version, await getPushAuthVersion(server.env));
  assert.notEqual(rows[0].created_at, rows[0].updated_at);
  assert.equal(server.sqlite.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n, 0);
});

test('invalid endpoints and keys are rejected before storage or sending', async (t) => {
  const server = setup(t);
  for (const endpoint of [
    'https://127.0.0.1/internal', 'https://evil.example/push', 'http://web.push.apple.com/a',
    'https://web.push.apple.com.evil.example/a', 'https://fcm.googleapis.com:8443/a',
    'https://user:pass@web.push.apple.com/a', 'https://web.push.apple.com/a#fragment',
  ]) {
    assert.throws(() => normalizePushEndpoint(endpoint));
    assert.equal((await server.subscribe(request('subscriptions', { ...subscription, endpoint }))).status, 400);
  }
  for (const badKeys of [{ p256dh: 'bad', auth: subscription.keys.auth }, { p256dh: device.publicKey, auth: 'bad' }, { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url'), auth: subscription.keys.auth }]) {
    await assert.rejects(validatePushSubscription({ ...subscription, keys: badKeys }));
  }
  assert.equal(server.sent.length, 0);
  assert.equal(server.sqlite.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 0);
});

test('request limits reject oversized JSON and malformed bodies', async (t) => {
  const server = setup(t);
  assert.equal((await server.subscribe(request('subscriptions', { ...subscription, extra: 'x'.repeat(9000) }))).status, 413);
  assert.equal((await server.subscribe(new Request(`${origin}/api/push/subscriptions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' }))).status, 400);
  assert.equal((await server.subscribe(request('subscriptions', subscription, 'POST', { 'Content-Type': 'text/plain' }))).status, 415);
});

test('test notification requires a saved device, rate limits repeats, and never changes reminders', async (t) => {
  const server = setup(t);
  assert.equal((await server.test(request('test', { endpoint: subscription.endpoint }))).status, 404);
  await server.subscribe(request());
  assert.equal((await server.test(request('test', { endpoint: subscription.endpoint }))).status, 200);
  assert.equal(server.sent.length, 1);
  assert.equal(server.sent[0][1].body, 'Notifications are ready on this device.');
  assert.equal((await server.test(request('test', { endpoint: subscription.endpoint }))).status, 429);
  server.advance(60001);
  assert.equal((await server.test(request('test', { endpoint: subscription.endpoint }))).status, 200);
  assert.equal(server.sqlite.prepare('SELECT COUNT(*) AS n FROM reminders').get().n, 0);
});

test('expired subscriptions are removed and transient test failures remain retryable', async (t) => {
  for (const status of [404, 410, 503]) {
    const server = setup(t, { result: { ok: false, status } });
    await server.subscribe(request());
    assert.equal((await server.test(request('test', { endpoint: subscription.endpoint }))).status, status === 503 ? 502 : 410);
    assert.equal(server.sqlite.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, status === 503 ? 1 : 0);
  }
});

test('password and VAPID changes invalidate device authorization', async (t) => {
  const server = setup(t);
  const initial = await getPushAuthVersion(server.env);
  assert.notEqual(await getPushAuthVersion({ ...server.env, APP_PASSWORD: 'new-password' }), initial);
  assert.notEqual(await getPushAuthVersion({ ...server.env, VAPID_PUBLIC_KEY: keys().publicKey }), initial);
  assert.notEqual(await getPushAuthVersion({ ...server.env, SESSION_SECRET: 'new-secret' }), initial);
});

test('a stale VAPID key cannot register as the current server configuration', async (t) => {
  const server = setup(t);
  const response = await server.subscribe(request('subscriptions', { ...subscription, applicationServerKey: keys().publicKey }));
  assert.equal(response.status, 409);
  assert.equal(server.sqlite.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 0);
});

test('an expired test response cannot delete a refreshed device registration', async (t) => {
  const server = setup(t, { result: { ok: false, status: 410 }, onSend: (sqlite) => {
    sqlite.prepare('UPDATE push_subscriptions SET auth = ?').run(randomBytes(16).toString('base64url'));
  } });
  await server.subscribe(request());
  assert.equal((await server.test(request('test', { endpoint: subscription.endpoint }))).status, 410);
  assert.equal(server.sqlite.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 1);
});

test('device removal and reminder import clear delivery markers through foreign keys', async (t) => {
  const server = setup(t);
  await server.subscribe(request());
  server.sqlite.exec(`INSERT INTO reminders(id,title,interval_hours,next_due_at) VALUES (1,'Test',1,'2026-10-26T09:00:00Z');
    INSERT INTO push_deliveries(subscription_id,reminder_id,due_at) VALUES (1,1,'2026-10-26T09:00:00Z');
    DELETE FROM reminders;`);
  assert.equal(server.sqlite.prepare('SELECT COUNT(*) AS n FROM push_deliveries').get().n, 0);
  assert.equal(server.sqlite.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 1);
  assert.equal((await server.unsubscribe(request('subscriptions', { endpoint: subscription.endpoint }, 'DELETE'))).status, 200);
  assert.equal(server.sqlite.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 0);
});

test('device cap permits updates but rejects more registrations', async (t) => {
  const server = setup(t);
  for (let i = 0; i < 20; i++) assert.equal((await server.subscribe(request('subscriptions', { ...subscription, endpoint: `${subscription.endpoint}-${i}` }))).status, 200);
  assert.equal((await server.subscribe(request())).status, 409);
  assert.equal((await server.subscribe(request('subscriptions', { ...subscription, endpoint: `${subscription.endpoint}-0` }))).status, 200);
});
