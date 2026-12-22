import { hmacHex, verifySecretValue } from './session.js';

// A new revision invalidates signed sessions and notification subscriptions.
export async function readCredential(db) {
  const row = await db.prepare('SELECT revision, salt, verifier FROM instance_password WHERE id = 1').first();
  if (!row?.revision || !row.salt || !row.verifier) throw new Error('Missing instance credential');
  return row;
}

async function derive(password, salt, pepper) {
  if (!pepper) throw new Error('Missing password pepper');
  const bytes = new TextEncoder();
  const keyed = await hmacHex(pepper, password);
  const key = await crypto.subtle.importKey('raw', bytes.encode(keyed), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', salt: bytes.encode(salt), iterations: 100000,
  }, key, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}

export async function makeCredential(password, pepper) {
  if (typeof password !== 'string' || password.trim().length < 12 || password.length > 128) {
    throw new RangeError('Use 12 to 128 characters.');
  }
  const salt = crypto.randomUUID();
  return { revision: crypto.randomUUID(), salt, verifier: await derive(password, salt, pepper) };
}

export async function matchesCredential(password, record, pepper) {
  if (typeof password !== 'string' || !password || password.length > 128) return false;
  return verifySecretValue(await derive(password, record.salt, pepper), record.verifier);
}

export async function changeCredential(env, currentPassword, newPassword) {
  const record = env.INSTANCE_PASSWORD;
  if (!await matchesCredential(currentPassword, record, env.PASSWORD_PEPPER)) {
    return { error: 'Incorrect current password.', status: 403 };
  }
  if (currentPassword === newPassword) return { error: 'Choose a different password.', status: 400 };
  let next;
  try {
    next = await makeCredential(newPassword, env.PASSWORD_PEPPER);
  } catch (error) {
    if (error instanceof RangeError) return { error: error.message, status: 400 };
    throw error;
  }
  const result = await env.DB.prepare(
    'UPDATE instance_password SET revision = ?, salt = ?, verifier = ? WHERE id = 1 AND revision = ?'
  ).bind(next.revision, next.salt, next.verifier, record.revision).run();
  if (result.meta.changes !== 1) return { error: 'Password already changed. Sign in again.', status: 409 };
  return { revision: next.revision };
}
