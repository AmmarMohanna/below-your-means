import { mockFeed } from './mock-feed.mjs';
import { createHmac } from 'node:crypto';
import { test, expect } from '@playwright/test';

const session = createHmac('sha256', 'voice-tests-only-session-secret')
  .update('authenticated:voice-tests-only').digest('hex');
const publicKey = Buffer.from([4, ...Array(64).fill(7)]).toString('base64url');

async function setup(page, options = {}) {
  const state = { calls: [], unexpected: [] };
  await page.context().addCookies([
    { name: 'bym_session', value: session, url: 'http://127.0.0.1:4308', httpOnly: true },
  ]);
  await page.addInitScript(({ installed, permission, existing, oldKey, unsupported, unsubscribeFalse }) => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' });
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'iPhone' });
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: installed });
    window.__pushCalls = [];
    let currentPermission = permission;
    const key = (old) => new Uint8Array([4, ...Array(64).fill(old ? 8 : 7)]).buffer;
    const makeSubscription = (old = false) => ({
      endpoint: 'https://web.push.apple.com/test-device',
      options: { applicationServerKey: key(old) },
      toJSON() {
        return { endpoint: this.endpoint, expirationTime: null, keys: { p256dh: 'test-key', auth: 'test-auth' } };
      },
      async unsubscribe() {
        window.__pushCalls.push({ action: 'unsubscribe' });
        if (unsubscribeFalse) return false;
        subscription = null;
        return true;
      },
    });
    let subscription = existing ? makeSubscription(oldKey) : null;
    class MockNotification {
      static get permission() { return currentPermission; }
      static requestPermission() {
        window.__pushCalls.push({ action: 'permission', active: navigator.userActivation?.isActive });
        currentPermission = 'granted';
        return Promise.resolve('granted');
      }
    }
    const registration = {
      pushManager: {
        async getSubscription() { return subscription; },
        subscribe(options) {
          window.__pushCalls.push({ action: 'subscribe', active: navigator.userActivation?.isActive, visible: options.userVisibleOnly });
          currentPermission = 'granted';
          subscription = makeSubscription();
          return Promise.resolve(subscription);
        },
      },
    };
    Object.defineProperty(window, 'Notification', { configurable: true, value: MockNotification });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: class {} });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
      register(path, options) {
        window.__pushCalls.push({ action: 'register', path, scope: options.scope });
        return Promise.resolve(registration);
      },
      ready: Promise.resolve(registration),
      getRegistration: async () => registration,
    } });
    if (unsupported) delete window.PushManager;
  }, {
    installed: options.installed !== false,
    permission: options.permission || 'default',
    existing: options.existing || false,
    oldKey: options.oldKey || false,
    unsupported: options.unsupported || false,
    unsubscribeFalse: options.unsubscribeFalse || false,
  });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const method = request.method();
    state.calls.push({ method, pathname, body: method === 'GET' ? null : request.postDataJSON() });
    if (method === 'GET' && pathname === '/api/history') return route.fulfill({ json: [] });
    if (method === 'GET' && pathname === '/api/transactions') return route.fulfill({ json: mockFeed(route.request()) });
    if (method === 'GET' && pathname === '/api/reminders') return route.fulfill({ json: [] });
    if (method === 'GET' && pathname === '/api/auth/check') return route.fulfill({ json: { authenticated: false } });
    if (method === 'GET' && pathname === '/api/push/config') {
      return route.fulfill({ json: { enabled: options.configured !== false, publicKey } });
    }
    if (pathname === '/api/push/subscriptions' && ['POST', 'DELETE'].includes(method)) {
      if ((method === 'POST' && options.failSave) || (method === 'DELETE' && options.failDelete)) {
        return route.fulfill({ status: 503, json: { error: 'Could not save notification settings.' } });
      }
      return route.fulfill({ json: { success: true } });
    }
    if (method === 'POST' && pathname === '/api/push/test') return route.fulfill({ json: { success: true } });
    if (method === 'POST' && pathname === '/api/auth/logout') return route.fulfill({ json: { success: true } });
    state.unexpected.push(`${method} ${pathname}`);
    return route.fulfill({ status: 501, json: { error: 'Unexpected mocked request' } });
  });
  const path = options.path || '/settings';
  await page.goto(path);
  await expect(page.getByRole('heading', { name: path === '/dashboard' ? 'Entries' : 'Reminder notifications', exact: true })).toBeVisible();
  return state;
}

const deviceCalls = (page) => page.evaluate(() => window.__pushCalls);
const postCalls = (state) => state.calls.filter((call) => call.method === 'POST');

test('iPhone browser explains Home Screen installation without asking permission', async ({ page }) => {
  const state = await setup(page, { installed: false });
  await expect(page.getByText('Home Screen app required', { exact: true })).toBeVisible();
  await expect(page.getByText('Safari → Share → Add to Home Screen.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enable reminders', exact: true })).toHaveCount(0);
  expect(await deviceCalls(page)).toEqual([]);
  expect(postCalls(state)).toEqual([]);
  expect(state.unexpected).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('installed iPhone enables from a direct click, sends a test, then disables this device', async ({ page }) => {
  const state = await setup(page);
  const enable = page.getByRole('button', { name: 'Enable reminders', exact: true });
  await expect(enable).toBeVisible();
  expect(await deviceCalls(page)).toEqual([{ action: 'register', path: '/sw.js', scope: '/' }]);
  expect(postCalls(state)).toEqual([]);
  await enable.click();
  await expect(page.getByText('On for this device', { exact: true })).toBeVisible();
  const calls = await deviceCalls(page);
  expect(calls.map((call) => call.action)).toEqual(['register', 'subscribe']);
  if (calls[1].active !== undefined) expect(calls[1].active).toBe(true);
  expect(calls[1].visible).toBe(true);
  expect(postCalls(state)[0]).toEqual({ method: 'POST', pathname: '/api/push/subscriptions', body: {
    endpoint: 'https://web.push.apple.com/test-device', expirationTime: null, keys: { p256dh: 'test-key', auth: 'test-auth' },
    applicationServerKey: publicKey,
  } });
  await page.getByRole('button', { name: 'Send test notification', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Test notification sent.');
  expect(postCalls(state).at(-1)).toMatchObject({ pathname: '/api/push/test', body: { endpoint: 'https://web.push.apple.com/test-device' } });
  await page.getByRole('button', { name: 'Disable on this device', exact: true }).click();
  await expect(page.getByText('Off on this device', { exact: true })).toBeVisible();
  expect(state.calls.at(-1)).toMatchObject({ method: 'DELETE', pathname: '/api/push/subscriptions', body: { endpoint: 'https://web.push.apple.com/test-device' } });
  expect((await deviceCalls(page)).at(-1).action).toBe('unsubscribe');
  expect(state.unexpected).toEqual([]);
});

test('blocked permission shows device instructions without prompting again', async ({ page }) => {
  const state = await setup(page, { permission: 'denied' });
  await expect(page.getByText('Blocked on this device', { exact: true })).toBeVisible();
  await expect(page.getByText(/Allow notifications in device Settings → Notifications → BelowYourMeans/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enable reminders', exact: true })).toHaveCount(0);
  expect((await deviceCalls(page)).some((call) => call.action === 'permission')).toBe(false);
  expect(postCalls(state)).toEqual([]);
});

test('missing server setup explains why notifications cannot be enabled', async ({ page }) => {
  const state = await setup(page, { configured: false });
  await expect(page.getByText('Setup required', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enable reminders', exact: true })).toHaveCount(0);
  expect(await deviceCalls(page)).toEqual([]);
  expect(postCalls(state)).toEqual([]);
});

test('unsupported installed browser gives update instructions', async ({ page }) => {
  const state = await setup(page, { unsupported: true });
  await expect(page.getByText('Not supported on this device', { exact: true })).toBeVisible();
  await expect(page.getByText(/Update iOS or iPadOS to version 16.4 or later/)).toBeVisible();
  expect(await deviceCalls(page)).toEqual([]);
  expect(postCalls(state)).toEqual([]);
});

test('existing subscription is enabled only after the server accepts it', async ({ page }) => {
  const state = await setup(page, { permission: 'granted', existing: true, failSave: true });
  await expect(page.locator('#notifications').getByRole('alert')).toHaveText('Could not save notification settings.');
  await expect(page.getByText('On for this device', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send test notification', exact: true })).toHaveCount(0);
  expect(postCalls(state)).toHaveLength(1);
  expect((await deviceCalls(page)).map((call) => call.action)).toEqual(['register']);
});

test('a changed public key requires reset and a new explicit enable click', async ({ page }) => {
  const state = await setup(page, { permission: 'granted', existing: true, oldKey: true });
  await expect(page.getByText('Connection update required', { exact: true })).toBeVisible();
  expect(postCalls(state)).toEqual([]);
  await page.getByRole('button', { name: 'Reset notification connection', exact: true }).click();
  const enable = page.getByRole('button', { name: 'Enable reminders', exact: true });
  await expect(enable).toBeVisible();
  expect((await deviceCalls(page)).map((call) => call.action)).toEqual(['register', 'unsubscribe']);
  await enable.click();
  await expect(page.getByText('On for this device', { exact: true })).toBeVisible();
  const calls = await deviceCalls(page);
  expect(calls.map((call) => call.action)).toEqual(['register', 'unsubscribe', 'subscribe']);
  if (calls[2].active !== undefined) expect(calls[2].active).toBe(true);
  expect(postCalls(state)).toHaveLength(1);
});

test('logout stops push before ending the session', async ({ page }) => {
  const state = await setup(page, { permission: 'granted', existing: true });
  await expect(page.getByText('On for this device', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  const writes = state.calls.filter((call) => call.method !== 'GET');
  expect(writes.map((call) => `${call.method} ${call.pathname}`)).toEqual([
    'POST /api/push/subscriptions', 'DELETE /api/push/subscriptions', 'POST /api/auth/logout',
  ]);
});

test('failed push removal keeps logout pending and reports that the session remains active', async ({ page }) => {
  const state = await setup(page, { permission: 'granted', existing: true, failDelete: true });
  await expect(page.getByText('On for this device', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'You are still logged in.' })).toHaveText('Could not save notification settings. You are still logged in.');
  await expect(page).toHaveURL(/\/settings$/);
  expect(state.calls.some((call) => call.pathname === '/api/auth/logout')).toBe(false);
  expect((await deviceCalls(page)).some((call) => call.action === 'unsubscribe')).toBe(false);
});

test('disable does not claim success when the browser retains its subscription', async ({ page }) => {
  const state = await setup(page, { permission: 'granted', existing: true, unsubscribeFalse: true });
  await expect(page.getByText('On for this device', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Disable on this device', exact: true }).click();
  await expect(page.locator('#notifications').getByRole('alert')).toHaveText('Could not remove this device’s notification subscription. Try Disable again.');
  await expect(page.getByText('Off on this device', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Reminder notifications are off on this device.', { exact: true })).toHaveCount(0);
  expect(state.calls.at(-1)).toMatchObject({ method: 'DELETE', pathname: '/api/push/subscriptions' });
});

test('Entries refreshes existing push on startup and foreground without permission or subscription calls', async ({ page }) => {
  const state = await setup(page, { path: '/dashboard', permission: 'granted', existing: true });
  await expect.poll(() => postCalls(state).length).toBe(1);
  expect(postCalls(state)[0]).toMatchObject({ pathname: '/api/push/subscriptions', body: { applicationServerKey: publicKey } });
  expect(await deviceCalls(page)).toEqual([]);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => postCalls(state).length).toBe(2);
  expect(await deviceCalls(page)).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test('Entries does not create a subscription when permission was granted without one', async ({ page }) => {
  const state = await setup(page, { path: '/dashboard', permission: 'granted' });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(await deviceCalls(page)).toEqual([]);
  expect(postCalls(state)).toEqual([]);
  expect(state.calls.some((call) => call.pathname === '/api/push/config')).toBe(false);
  expect(state.unexpected).toEqual([]);
});

test('Entries leaves an old public key unchanged for explicit Settings repair', async ({ page }) => {
  const state = await setup(page, { path: '/dashboard', permission: 'granted', existing: true, oldKey: true });
  await expect.poll(() => state.calls.filter((call) => call.pathname === '/api/push/config').length).toBe(1);
  expect(await deviceCalls(page)).toEqual([]);
  expect(postCalls(state)).toEqual([]);
  expect(state.unexpected).toEqual([]);
});
