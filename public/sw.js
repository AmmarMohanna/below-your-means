/* Push delivery only. Do not cache authenticated pages or financial data. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('pushsubscriptionchange', (event) => {
  // Refresh only a subscription supplied by the browser. Never ask permission
  // or create a new subscription outside a user action.
  const subscription = event.newSubscription;
  if (!subscription?.options?.applicationServerKey) return;
  event.waitUntil((async () => {
    try {
      const configResponse = await fetch('/api/push/config', { credentials: 'same-origin', cache: 'no-store' });
      if (!configResponse.ok) return;
      const config = await configResponse.json();
      const applicationServerKey = btoa(String.fromCharCode(...new Uint8Array(subscription.options.applicationServerKey)))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      if (!config.enabled || applicationServerKey !== config.publicKey) return;
      const saved = await fetch('/api/push/subscriptions', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...subscription.toJSON(), applicationServerKey }),
      });
      if (saved.ok && event.oldSubscription?.endpoint && event.oldSubscription.endpoint !== subscription.endpoint) {
        await fetch('/api/push/subscriptions', {
          method: 'DELETE', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: event.oldSubscription.endpoint }),
        });
      }
    } catch { /* App startup retries existing subscriptions after reconnecting. */ }
  })());
});

self.addEventListener('push', (event) => {
  let payload = {};
  try { payload = event.data?.json() || {}; } catch { /* Always show a visible notification. */ }
  const title = typeof payload.title === 'string' ? payload.title.slice(0, 100) : 'BelowYourMeans';
  const body = typeof payload.body === 'string' ? payload.body.slice(0, 240) : 'Open the app to check your reminders.';
  const tag = typeof payload.tag === 'string' ? payload.tag.slice(0, 100) : 'bym-reminder';
  event.waitUntil(self.registration.showNotification(title, {
    body, tag, icon: '/icons/icon-192x192.png', badge: '/icons/favicon-32x32.png',
    data: { url: '/lifestyle' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // A notification cannot navigate outside this app, even with a bad payload.
  const target = new URL('/lifestyle', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      await client.navigate(target);
      return client.focus();
    }
    return self.clients.openWindow(target);
  })());
});
