import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function worker(windows = [], fetchImpl = async () => new Response(null, { status: 401 })) {
  const listeners = new Map();
  const notifications = [];
  const opened = [];
  const self = {
    location: { origin: 'https://budget.example' },
    addEventListener: (type, listener) => listeners.set(type, listener),
    skipWaiting: async () => {},
    registration: { showNotification: async (...args) => notifications.push(args) },
    clients: { claim: async () => {}, matchAll: async () => windows, openWindow: async (url) => opened.push(url) },
  };
  vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), { self, URL, btoa, fetch: fetchImpl });
  return { notifications, opened, async fire(type, data = {}) {
    let pending;
    listeners.get(type)({ ...data, waitUntil: (promise) => { pending = promise; } });
    await pending;
  } };
}

test('service worker always displays a notification, including malformed payloads', async () => {
  const sw = worker();
  await sw.fire('push', { data: { json: () => ({ title: 'Reminder due', body: 'Water plants', tag: 'reminder-1' }) } });
  assert.equal(sw.notifications[0][1].body, 'Water plants');
  assert.equal(sw.notifications[0][1].tag, 'reminder-1');
  await sw.fire('push', { data: { json: () => { throw new Error('Invalid JSON'); } } });
  await sw.fire('push');
  assert.equal(sw.notifications.length, 3);
  assert.equal(sw.notifications[1][1].body, 'Open the app to check your reminders.');
});

test('notification click focuses an existing app window and ignores foreign payload URLs', async () => {
  const actions = [];
  const sw = worker([{ url: 'https://budget.example/dashboard', navigate: async (url) => actions.push(url), focus: async () => actions.push('focus') }]);
  await sw.fire('notificationclick', { notification: { close: () => actions.push('close'), data: { url: 'https://evil.example' } } });
  assert.deepEqual(actions, ['close', 'https://budget.example/lifestyle', 'focus']);
  assert.equal(sw.opened.length, 0);
});

test('notification click opens Life when no app window exists', async () => {
  const sw = worker();
  await sw.fire('notificationclick', { notification: { close() {} } });
  assert.deepEqual(sw.opened, ['https://budget.example/lifestyle']);
});

test('browser-supplied subscription renewal saves the new device before removing the old endpoint', async () => {
  const calls = [];
  const publicBytes = new Uint8Array([4, ...Array(64).fill(7)]);
  const publicKey = Buffer.from(publicBytes).toString('base64url');
  const sw = worker([], async (url, options) => {
    calls.push({ url, ...options });
    return Response.json(url.endsWith('/config') ? { enabled: true, publicKey } : { success: true });
  });
  await sw.fire('pushsubscriptionchange', {
    newSubscription: { endpoint: 'https://web.push.apple.com/new', options: { applicationServerKey: publicBytes.buffer }, toJSON: () => ({ endpoint: 'https://web.push.apple.com/new', keys: {} }) },
    oldSubscription: { endpoint: 'https://web.push.apple.com/old' },
  });
  assert.deepEqual(calls.map((call) => call.method || 'GET'), ['GET', 'POST', 'DELETE']);
  assert.equal(JSON.parse(calls[1].body).applicationServerKey, publicKey);
  assert.equal(JSON.parse(calls[2].body).endpoint, 'https://web.push.apple.com/old');
});

test('renewal with an expired login does not save or remove any subscription', async () => {
  let calls = 0;
  const sw = worker([], async () => { calls++; return new Response(null, { status: 401 }); });
  await sw.fire('pushsubscriptionchange', { newSubscription: { options: { applicationServerKey: new Uint8Array([4]).buffer } } });
  await sw.fire('pushsubscriptionchange', { newSubscription: null });
  assert.equal(calls, 1);
});
