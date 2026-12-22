import { getCloudflareContext } from '@opennextjs/cloudflare';
import { matchesCredential } from './instance-password';
import { cookies } from 'next/headers';
import {
  createSessionValue as createSessionValueFromEnv,
  verifySecretValue,
  verifySessionValue,
} from './session';

const SESSION_COOKIE_NAME = 'bym_session';
const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

export function passwordEnvironment() {
  if (process.env.PASSWORD_SELF_SERVICE !== '1') return null;
  const { env } = getCloudflareContext();
  if (!env.INSTANCE_PASSWORD) throw new Error('Instance password is not configured');
  return env;
}

export async function verifyPassword(password) {
  if (typeof password !== 'string') return false;
  const env = passwordEnvironment();
  return env
    ? matchesCredential(password, env.INSTANCE_PASSWORD, env.PASSWORD_PEPPER)
    : verifySecretValue(password, process.env.APP_PASSWORD);
}

export async function createSessionValue() {
  return createSessionValueFromEnv(passwordEnvironment()?.INSTANCE_PASSWORD.revision);
}

// Check if request is authenticated (for API routes)
export async function isAuthenticated() {
  const cookieStore = await cookies();
  const session = cookieStore.get(SESSION_COOKIE_NAME);
  if (!session) return false;
  return verifySessionValue(session.value, passwordEnvironment()?.INSTANCE_PASSWORD.revision);
}

// Check if secure cookies should be used
// Set SECURE_COOKIES=false in .env if using HTTP (no HTTPS)
function shouldUseSecureCookies() {
  if (process.env.SECURE_COOKIES === 'false') return false;
  return process.env.NODE_ENV === 'production';
}

// Get session cookie config
export function getSessionCookieConfig(value) {
  return {
    name: SESSION_COOKIE_NAME,
    value,
    httpOnly: true,
    secure: shouldUseSecureCookies(),
    sameSite: 'lax',
    maxAge: SESSION_MAX_AGE,
    path: '/',
  };
}

// Clear session cookie config
export function getClearSessionCookieConfig() {
  return {
    name: SESSION_COOKIE_NAME,
    value: '',
    httpOnly: true,
    secure: shouldUseSecureCookies(),
    sameSite: 'lax',
    maxAge: 0,
    path: '/',
  };
}
