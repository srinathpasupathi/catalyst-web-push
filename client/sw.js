// The service worker. The browser starts it when a message arrives, also when no page is open.
const API = '/server/push_api';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let message = {};
  try { message = event.data.json(); } catch { /* shown as a plain message below */ }
  // A notification must be shown for every push. Browsers can take the permission away otherwise.
  event.waitUntil(self.registration.showNotification(message.title || 'News', {
    body: message.body || '',
    icon: 'icon.png',
    // A second notification with the same tag replaces the first instead of adding one.
    tag: message.id,
    data: { url: message.url || './' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data?.url));
});

async function open(target) {
  const home = self.registration.scope;
  let url = new URL(target || './', home);
  if (url.origin !== self.location.origin) url = new URL(home); // only pages of this site
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const existing = windows.find((client) => client.url === url.href);
  return existing ? existing.focus() : self.clients.openWindow(url.href);
}

// Some browsers replace a subscription on their own and fire this event. Pages also send theirs again on each visit.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const subscription = event.newSubscription || await self.registration.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey: event.oldSubscription?.options.applicationServerKey,
    });
    const post = (path, body) => fetch(API + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    await post('/subscriptions', subscription);
    if (event.oldSubscription) await post('/subscriptions/remove', { endpoint: event.oldSubscription.endpoint });
  })());
});
