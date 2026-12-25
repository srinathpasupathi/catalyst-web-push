const API = '/server/push_api';
const $ = (id) => document.getElementById(id);
let registration;
let publicKey;

function show(message, { on = false, off = false, bad = false } = {}) {
  $('status').textContent = message;
  $('status').classList.toggle('bad', bad);
  $('on').hidden = !on;
  $('off').hidden = !off;
}

async function api(path, body) {
  const response = await fetch(API + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || 'The server is busy. Please try again.');
  return data;
}

const toBytes = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const toText = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

const ON = 'Notifications are on for this browser.';
const OFF = 'Notifications are off for this browser.';
const BLOCKED = 'Notifications are blocked for this site. Allow them in the site settings of your browser, then reload this page.';

async function turnOn() {
  // Ask only after a click. Browsers may ignore the question otherwise, and people say no to it.
  if (await Notification.requestPermission() !== 'granted') {
    show(Notification.permission === 'denied' ? BLOCKED : OFF, { on: Notification.permission !== 'denied', bad: true });
    return;
  }
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey) });
  try {
    await api('/subscriptions', subscription);
  } catch (err) {
    // The server does not know this browser, so do not leave it half subscribed.
    await subscription.unsubscribe();
    throw err;
  }
  show(ON, { off: true });
}

async function turnOff() {
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) {
    // The browser first: from here on nothing arrives, even if the server cannot be reached.
    await subscription.unsubscribe();
    // If this fails, the server finds out at the next message and removes the row then.
    await api('/subscriptions/remove', { endpoint: subscription.endpoint }).catch(() => {});
  }
  show(OFF, { on: true });
}

const wire = (button, action) => button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    await action();
  } catch (err) {
    show(err.message, { on: button === $('on'), off: button === $('off'), bad: true });
  } finally {
    button.disabled = false;
  }
});

async function start() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    show('This browser cannot receive notifications here. On an iPhone or iPad, first add this page to the Home Screen from the share menu, then open it from there.', { bad: true });
    return;
  }
  if (Notification.permission === 'denied') {
    show(BLOCKED, { bad: true });
    return;
  }
  ({ publicKey } = await api('/config'));
  await navigator.serviceWorker.register('sw.js');
  registration = await navigator.serviceWorker.ready;
  wire($('on'), turnOn);
  wire($('off'), turnOff);

  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    show(OFF, { on: true });
  } else if (toText(subscription.options.applicationServerKey) !== publicKey) {
    // The site has a new VAPID key. A subscription made with the old one no longer works.
    await turnOff();
  } else {
    // Send it again on each visit. That repairs a row that was lost on the server.
    await api('/subscriptions', subscription);
    show(ON, { off: true });
  }
}

start().catch((err) => show(err.message, { bad: true }));
