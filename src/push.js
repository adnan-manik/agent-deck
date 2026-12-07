// Notifications when the app is closed. The text is encrypted for the phone and never includes code or commands.
import * as webpush from 'web-push';
import { config, saveConfig, audit } from './store.js';
import { updatePhone } from './auth.js';

export function pushKey() {
  if (!config().vapid) saveConfig({ vapid: webpush.generateVAPIDKeys() });
  return config().vapid.publicKey;
}

// Only the browsers' own notification services may be contacted.
const SERVICES = /^https:\/\/([a-z0-9.-]+\.)?(googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)\//;
export function subscribe(phoneId, sub) {
  if (sub && !SERVICES.test(sub.endpoint || '')) throw new Error('This browser uses a notification service that Agent Deck does not support.');
  updatePhone(phoneId, { push: sub || null });
}

export function sendPush(message, skip) {
  const { vapid, name, id } = config();
  const payload = JSON.stringify({ ...message, body: `${message.body} · ${name}`, deviceId: id });
  for (const phone of config().phones) {
    if (!phone.push || skip(phone.id)) continue;
    webpush.sendNotification(phone.push, payload, { TTL: message.kind === 'call' ? 60 : 3600, urgency: message.kind === 'ask' || message.kind === 'call' ? 'high' : 'normal', vapidDetails: { subject: 'https://example.com', publicKey: vapid.publicKey, privateKey: vapid.privateKey } })
      .catch((e) => {
        if (e.statusCode === 404 || e.statusCode === 410) updatePhone(phone.id, { push: null }); // the phone turned notifications off
        else audit('notification failed', `${phone.name}  ${e.statusCode || e.message}`);
      });
  }
}
