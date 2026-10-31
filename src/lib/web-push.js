import { encryptNotification, vapidHeaders } from '@block65/webcrypto-web-push';
import { getPushConfig, validatePushSubscription } from './push-config.js';

const encoder = new TextEncoder();
const authorizationCache = new Map();
const AUTHORIZATION_CACHE_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10000;
const MAX_PAYLOAD_BYTES = 3993;

async function getAuthorization(subscription, config) {
  const origin = new URL(subscription.endpoint).origin;
  const key = JSON.stringify([origin, config.publicKey, config.subject]);
  const cached = authorizationCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.authorization;
  // Reuse a VAPID token for one hour, including several devices at one provider.
  for (const [cacheKey, value] of authorizationCache) {
    if (value.expiresAt <= Date.now()) authorizationCache.delete(cacheKey);
  }
  const authorization = vapidHeaders(subscription, config).then(({ headers }) => headers.authorization);
  authorizationCache.set(key, { authorization, expiresAt: Date.now() + AUTHORIZATION_CACHE_MS });
  try { return await authorization; }
  catch (error) { authorizationCache.delete(key); throw error; }
}

function retryAfterSeconds(value) {
  if (!value) return null;
  const seconds = /^\d+$/.test(value.trim())
    ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isFinite(seconds) ? Math.max(0, Math.min(seconds, 86400)) : null;
}

async function notificationTopic(payload) {
  if (typeof payload?.tag !== 'string' || !payload.tag) return null;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(payload.tag)));
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 32);
}

/** Send an encrypted Web Push message without exposing endpoints or provider errors. */
export async function sendWebPush(subscription, payload, env, { fetchImpl = fetch } = {}) {
  const config = getPushConfig(env);
  if (!config.enabled) return { ok: false, status: 503, retryAfterSeconds: null };
  let normalized;
  let bytes;
  try {
    normalized = await validatePushSubscription(subscription);
    bytes = encoder.encode(JSON.stringify(payload));
    if (bytes.byteLength > MAX_PAYLOAD_BYTES) return { ok: false, status: 413, retryAfterSeconds: null };
  } catch {
    return { ok: false, status: 400, retryAfterSeconds: null };
  }

  let body;
  let authorization;
  let topic;
  try {
    [body, authorization, topic] = await Promise.all([
      encryptNotification(normalized, bytes), getAuthorization(normalized, config), notificationTopic(payload),
    ]);
  } catch {
    return { ok: false, status: 503, retryAfterSeconds: null };
  }

  try {
    const response = await fetchImpl(normalized.endpoint, {
      method: 'POST',
      headers: {
        authorization,
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        TTL: '3600',
        Urgency: 'normal',
        ...(topic ? { Topic: topic } : {}),
      },
      body,
      // Never follow a redirect to an address that subscription validation did not check.
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const result = {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      retryAfterSeconds: retryAfterSeconds(response.headers.get('retry-after')),
    };
    await response.body?.cancel().catch(() => {});
    return result;
  } catch {
    return { ok: false, status: 0, retryAfterSeconds: null };
  }
}
