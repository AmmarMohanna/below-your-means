import { getPushConfig, getPushAuthVersion, normalizePushEndpoint, validatePushSubscription } from './push-config.js';
import { sendWebPush } from './web-push.js';

const MAX_DEVICES = 20;
const MAX_BODY_BYTES = 8192;

class PushRequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...(status === 429 ? { 'Retry-After': '60' } : {}) } });
}

async function readBody(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new PushRequestError(415, 'Send a JSON request.');
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) throw new PushRequestError(413, 'The request is too large.');
  if (!request.body) throw new PushRequestError(400, 'The request is empty.');
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      void reader.cancel().catch(() => {});
      reject(new PushRequestError(408, 'The request timed out. Try again.'));
    }, 10000);
  });
  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), timeout]);
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        throw new PushRequestError(413, 'The request is too large.');
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    try { return JSON.parse(new TextDecoder().decode(bytes)); }
    catch { throw new PushRequestError(400, 'The request could not be read.'); }
  } finally { clearTimeout(timer); reader.releaseLock(); }
}

export function createPushHandlers({ isAuthenticated, getEnvironment, now = Date.now, send = sendWebPush }) {
  async function handle(request, action) {
    try {
      if (!(await isAuthenticated())) return json({ error: 'Sign in again to manage notifications.' }, 401);
      if (request.method !== 'GET') {
        const origin = request.headers.get('origin');
        if ((origin && origin !== new URL(request.url).origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
          return json({ error: 'Manage notifications from this app.' }, 403);
        }
      }
      return await action(await getEnvironment());
    } catch (error) {
      if (error instanceof PushRequestError) return json({ error: error.message }, error.status);
      // Subscription URLs and encryption keys must never enter logs or responses.
      return json({ error: 'Notifications are temporarily unavailable. Try again.' }, 503);
    }
  }

  return {
    config: (request) => handle(request, async (env) => {
      const config = getPushConfig(env);
      return json({ enabled: config.enabled, publicKey: config.enabled ? config.publicKey : null });
    }),

    subscribe: (request) => handle(request, async (env) => {
      const config = getPushConfig(env);
      if (!config.enabled) throw new PushRequestError(503, 'Notifications need server setup.');
      const body = await readBody(request);
      if (body?.applicationServerKey !== config.publicKey) {
        throw new PushRequestError(409, 'Notification setup changed. Reload Settings, then reset the connection.');
      }
      let subscription;
      try { subscription = await validatePushSubscription(body); }
      catch { throw new PushRequestError(400, 'This device returned an invalid push subscription.'); }
      const version = await getPushAuthVersion(env);
      const timestamp = new Date(now()).toISOString();
      // Do not reset delivery history or the test throttle on page reloads.
      const result = await env.DB.prepare(`
        INSERT INTO push_subscriptions (endpoint, p256dh, auth, auth_version, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM push_subscriptions WHERE auth_version = ?) < ?
          OR EXISTS (SELECT 1 FROM push_subscriptions WHERE endpoint = ?)
        ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth,
          auth_version=excluded.auth_version, updated_at=excluded.updated_at
      `).bind(subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, version, timestamp, timestamp, version, MAX_DEVICES, subscription.endpoint).run();
      if (!result.meta?.changes) throw new PushRequestError(409, 'The device limit is reached. Disable notifications on another device.');
      return json({ success: true });
    }),

    unsubscribe: (request) => handle(request, async (env) => {
      const body = await readBody(request);
      let endpoint;
      try { endpoint = normalizePushEndpoint(body?.endpoint); }
      catch { throw new PushRequestError(400, 'Invalid push subscription.'); }
      await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).run();
      return json({ success: true });
    }),

    test: (request) => handle(request, async (env) => {
      if (!getPushConfig(env).enabled) throw new PushRequestError(503, 'Notifications need server setup.');
      const body = await readBody(request);
      let endpoint;
      try { endpoint = normalizePushEndpoint(body?.endpoint); }
      catch { throw new PushRequestError(400, 'Invalid push subscription.'); }
      const version = await getPushAuthVersion(env);
      const subscription = await env.DB.prepare('SELECT * FROM push_subscriptions WHERE endpoint = ? AND auth_version = ?').bind(endpoint, version).first();
      if (!subscription) throw new PushRequestError(404, 'Enable notifications on this device first.');
      const timestamp = now();
      const claim = await env.DB.prepare('UPDATE push_subscriptions SET last_test_at = ? WHERE id = ? AND last_test_at <= ?').bind(timestamp, subscription.id, timestamp - 60000).run();
      if (!claim.meta?.changes) throw new PushRequestError(429, 'Wait one minute before another test.');
      const result = await send({ endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } }, {
        title: 'BelowYourMeans', body: 'Notifications are ready on this device.', tag: 'bym-push-test', url: '/lifestyle',
      }, env);
      if (result.status === 404 || result.status === 410) {
        await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ? AND auth_version = ? AND endpoint = ? AND p256dh = ? AND auth = ?')
          .bind(subscription.id, version, endpoint, subscription.p256dh, subscription.auth).run();
        throw new PushRequestError(410, 'This subscription expired. Disable notifications, then enable them again.');
      }
      if (!result.ok) throw new PushRequestError(502, 'The push service did not accept the test. Try again later.');
      return json({ success: true });
    }),
  };
}
