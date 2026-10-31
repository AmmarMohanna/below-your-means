const encoder = new TextEncoder();

export function decodePushKey(value, length) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
    return bytes.length === length ? bytes : null;
  } catch { return null; }
}

export function getPushConfig(env = {}) {
  const publicKey = env.VAPID_PUBLIC_KEY || '';
  const privateKey = env.VAPID_PRIVATE_KEY || '';
  const subject = env.VAPID_SUBJECT || '';
  const publicBytes = decodePushKey(publicKey, 65);
  let validSubject = false;
  try {
    const url = new URL(subject);
    validSubject = (url.protocol === 'mailto:' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(url.pathname)) ||
      (url.protocol === 'https:' && !!url.hostname && url.hostname !== 'localhost' && !url.username && !url.password);
  } catch { /* Missing configuration keeps push disabled. */ }
  return {
    enabled: Boolean(publicBytes?.[0] === 4 && decodePushKey(privateKey, 32) && validSubject && env.APP_PASSWORD && env.SESSION_SECRET),
    publicKey, privateKey, subject,
  };
}

// This is not a session token. Password, session-secret, or VAPID-key changes
// revoke old device registrations without putting those secrets in D1.
export async function getPushAuthVersion(env) {
  if (!env.APP_PASSWORD || !env.SESSION_SECRET) throw new Error('Push authentication is not configured');
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = await crypto.subtle.sign('HMAC', key, encoder.encode(`push-device:${JSON.stringify([env.APP_PASSWORD, env.VAPID_PUBLIC_KEY || ''])}`));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function normalizePushEndpoint(value) {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Invalid push subscription');
  let url;
  try { url = new URL(value); } catch { throw new Error('Invalid push subscription'); }
  const host = url.hostname;
  const trusted = host === 'web.push.apple.com' || host.endsWith('.push.apple.com') ||
    host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' || host.endsWith('.push.services.mozilla.com');
  if (!trusted || url.protocol !== 'https:' || (url.port && url.port !== '443') || url.username || url.password || url.hash || url.pathname === '/') {
    throw new Error('Unsupported push service');
  }
  return url.href;
}

export async function validatePushSubscription(value) {
  const endpoint = normalizePushEndpoint(value?.endpoint);
  const p256dh = value?.keys?.p256dh;
  const auth = value?.keys?.auth;
  const publicBytes = decodePushKey(p256dh, 65);
  if (publicBytes?.[0] !== 4 || !decodePushKey(auth, 16)) throw new Error('Invalid push subscription');
  try {
    await crypto.subtle.importKey('raw', publicBytes, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  } catch { throw new Error('Invalid push subscription'); }
  return { endpoint, expirationTime: null, keys: { p256dh, auth } };
}
