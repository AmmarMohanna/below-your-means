const REQUEST_TIMEOUT_MS = 20_000;

export function getPushSupport(browser = window, device = navigator) {
  const isIOS = /iPad|iPhone|iPod/.test(device.userAgent || '') ||
    (device.platform === 'MacIntel' && device.maxTouchPoints > 1);
  const installed = device.standalone === true ||
    Boolean(browser.matchMedia?.('(display-mode: standalone)').matches) ||
    Boolean(browser.matchMedia?.('(display-mode: fullscreen)').matches);
  if (isIOS && !installed) return { status: 'install', isIOS, installed };
  if (!browser.isSecureContext) return { status: 'insecure', isIOS, installed };
  const supported = 'serviceWorker' in device && 'PushManager' in browser && 'Notification' in browser;
  return { status: supported ? 'supported' : 'unsupported', isIOS, installed };
}

export function decodeVapidPublicKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('Notification setup is incomplete. Please try again later.');
  }
  const padded = value.padEnd(Math.ceil(value.length / 4) * 4, '=').replaceAll('-', '+').replaceAll('_', '/');
  const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  if (bytes.length !== 65 || bytes[0] !== 4) {
    throw new Error('Notification setup is incomplete. Please try again later.');
  }
  return bytes;
}

export function subscriptionMatchesKey(subscription, publicKey) {
  const actual = subscription?.options?.applicationServerKey;
  if (!actual) return false;
  const expected = decodeVapidPublicKey(publicKey);
  const bytes = new Uint8Array(actual);
  return bytes.length === expected.length && bytes.every((value, index) => value === expected[index]);
}

async function pushRequest(path, { method = 'GET', body, signal } = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    if (response.status === 401 || response.redirected) {
      const error = new Error('Your session expired. Log in again, then check notification settings.');
      error.status = 401;
      throw error;
    }
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) {
      throw new Error(result?.error || 'Could not update notification settings. Please try again.');
    }
    return result;
  } catch (error) {
    if (error.name === 'AbortError' || error instanceof TypeError) {
      throw new Error('Could not reach the server. Check your connection and try again.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export async function getPushConfig({ signal } = {}) {
  const config = await pushRequest('/api/push/config', { signal });
  if (config.enabled !== true) return { enabled: false, publicKey: null };
  decodeVapidPublicKey(config.publicKey);
  return config;
}

function withTimeout(promise) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Notification setup took too long. Please try again.')), REQUEST_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

export async function preparePushRegistration(device = navigator) {
  await withTimeout(device.serviceWorker.register('/sw.js', { scope: '/' }));
  return withTimeout(device.serviceWorker.ready);
}

export async function savePushSubscription(subscription, { signal } = {}) {
  const key = subscription?.options?.applicationServerKey;
  if (!key) throw new Error('Notification setup changed. Reload Settings, then reset the connection.');
  const applicationServerKey = btoa(String.fromCharCode(...new Uint8Array(key)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return pushRequest('/api/push/subscriptions', {
    method: 'POST', body: { ...subscription.toJSON(), applicationServerKey }, signal,
  });
}

export async function removePushSubscription(subscription, device = navigator) {
  if (!subscription) return;
  // Remove the server record first. A failed request must not claim success.
  await pushRequest('/api/push/subscriptions', { method: 'DELETE', body: { endpoint: subscription.endpoint } });
  const removed = await withTimeout(subscription.unsubscribe());
  if (removed !== true) {
    const registration = await withTimeout(device.serviceWorker.getRegistration('/'));
    const current = registration?.pushManager ? await withTimeout(registration.pushManager.getSubscription()) : null;
    if (current) throw new Error('Could not remove this device’s notification subscription. Try Disable again.');
  }
}

export async function disablePushOnLogout(device = navigator) {
  if (!('serviceWorker' in device)) return;
  const registration = await withTimeout(device.serviceWorker.getRegistration('/'));
  if (!registration?.pushManager) return;
  const subscription = await withTimeout(registration.pushManager.getSubscription());
  await removePushSubscription(subscription, device);
}

export async function sendTestPush(subscription) {
  return pushRequest('/api/push/test', { method: 'POST', body: { endpoint: subscription.endpoint } });
}
