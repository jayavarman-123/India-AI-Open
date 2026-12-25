import { ECDH } from 'node:crypto';
import webPush from 'web-push';

const recipientsPerBatch = 16;
const notificationLifetime = 45_000;
const maximumPerAccount = 5;
const maximumActive = 1000;
const providerPaths = new Map([
  ['fcm.googleapis.com', /^\/(?:fcm\/send|wp)\/[\w:-]+$/],
  ['updates.push.services.mozilla.com', /^\/wpush\/v[12]\/[\w-]+$/],
  ['web.push.apple.com', /^\/[\w-]+$/],
]);

function decodeKey(value, bytes) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+={0,2}$/.test(value) ||
      value.length > Math.ceil(bytes / 3) * 4) return null;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.length === bytes && decoded.toString('base64url') === value.replace(/=+$/, '') ? decoded : null;
}

function subscriptionAddress(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\]/.test(value)) return null;
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password ||
      url.search || url.hash || !providerPaths.get(url.hostname)?.test(url.pathname)) return null;
  return url.href;
}

function subscriptionFrom(value, now) {
  const endpoint = subscriptionAddress(value?.endpoint);
  const auth = decodeKey(value?.keys?.auth, 16);
  const publicKey = decodeKey(value?.keys?.p256dh, 65);
  const expires = value?.expirationTime ?? null;
  if (!endpoint || !auth || publicKey?.[0] !== 4 ||
      (expires !== null && (!Number.isSafeInteger(expires) || expires <= now))) return null;
  try {
    ECDH.convertKey(publicKey, 'prime256v1');
  } catch {
    return null;
  }
  return { endpoint, auth: auth.toString('base64url'), p256dh: publicKey.toString('base64url'), expires };
}

function persistedIdentity({ sql, transaction }) {
  return transaction(() => {
    const found = sql('SELECT public_key AS publicKey, private_key AS privateKey FROM push_identity WHERE id = 1').get();
    if (found) return found;
    const generated = webPush.generateVAPIDKeys();
    sql('INSERT INTO push_identity VALUES (1, ?, ?)').run(generated.publicKey, generated.privateKey);
    return generated;
  });
}

export function createPushService(store, { publicKey, privateKey, subject, provision = false, send = webPush.sendNotification } = {}) {
  const { sql } = store;
  if (provision && !publicKey && !privateKey) {
    if (!subject) throw new Error('Set a Web Push contact subject before provisioning a push identity.');
    ({ publicKey, privateKey } = persistedIdentity(store));
  }
  const enabled = Boolean(publicKey || privateKey || subject);
  if (enabled) webPush.getVapidHeaders('https://web.push.apple.com', subject, publicKey, privateKey, 'aes128gcm');

  let stopped = false;
  let running = false;
  let pending;
  const expire = now => sql('DELETE FROM push_subscriptions WHERE expires <= ?').run(now);

  async function deliver(event) {
    const { ball, expires } = event;
    const { lastId } = sql('SELECT MAX(id) AS lastId FROM push_subscriptions').get();
    if (lastId === null) return;
    const { score } = ball;
    const payload = JSON.stringify({
      type: 'wicket', seq: ball.seq, title: 'Wicket · ' + score.team,
      body: ball.batter + ' is out. ' + score.team + ' ' + score.runs + '/' + score.wickets + ' (' + score.overs + ' ov).',
    });
    let cursor = 0;
    let failed = 0;
    while (!stopped && Date.now() < expires) {
      const rows = sql(`
        SELECT id, endpoint, auth, p256dh FROM push_subscriptions
        WHERE id > ? AND id <= ? AND vapid_key = ? AND (expires IS NULL OR expires > ?)
        ORDER BY id LIMIT ?
      `).all(cursor, lastId, publicKey, Date.now(), recipientsPerBatch);
      if (!rows.length) break;
      cursor = rows.at(-1).id;
      await Promise.all(rows.map(async row => {
        try {
          await send({ endpoint: row.endpoint, keys: { auth: row.auth, p256dh: row.p256dh } }, payload, {
            vapidDetails: { subject, publicKey, privateKey },
            TTL: Math.max(0, Math.ceil((expires - Date.now()) / 1000)),
            urgency: 'normal', timeout: 3500,
          });
        } catch (error) {
          if (stopped) return;
          if (error.statusCode === 404 || error.statusCode === 410) {
            sql('DELETE FROM push_subscriptions WHERE id = ? AND vapid_key = ? AND auth = ? AND p256dh = ?')
              .run(row.id, publicKey, row.auth, row.p256dh);
          } else {
            failed++;
          }
        }
      }));
    }
    if (failed) console.warn(JSON.stringify({ event: 'wicket_push_failed', seq: ball.seq, failed }));
  }

  async function drain() {
    try {
      while (pending && !stopped) {
        const event = pending;
        pending = null;
        await deliver(event);
      }
    } catch {
      console.warn(JSON.stringify({ event: 'wicket_push_dispatch_failed' }));
    } finally {
      running = false;
    }
  }

  return {
    publicKey: enabled ? publicKey : null,
    subscribe(userId, value) {
      if (!enabled) return 'unavailable';
      const now = Date.now();
      const subscription = subscriptionFrom(value, now);
      if (!subscription) return 'invalid';
      expire(now);
      const { endpoint, auth, p256dh, expires } = subscription;
      const existing = sql('SELECT user_id, auth, vapid_key FROM push_subscriptions WHERE endpoint = ?').get(endpoint);
      if (existing && (existing.auth !== auth || existing.user_id !== userId)) return 'conflict';
      if (existing?.vapid_key !== publicKey) {
        const all = sql('SELECT COUNT(*) AS count FROM push_subscriptions WHERE vapid_key = ?').get(publicKey).count;
        const own = sql('SELECT COUNT(*) AS count FROM push_subscriptions WHERE vapid_key = ? AND user_id = ?')
          .get(publicKey, userId).count;
        if (all >= maximumActive || own >= maximumPerAccount) return 'capacity';
      }
      sql(`
        INSERT INTO push_subscriptions(endpoint, user_id, auth, p256dh, vapid_key, expires) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, vapid_key = excluded.vapid_key, expires = excluded.expires
      `).run(endpoint, userId, auth, p256dh, publicKey, expires);
      return 'saved';
    },
    unsubscribe(value) {
      const endpoint = subscriptionAddress(value?.endpoint);
      const auth = decodeKey(value?.keys?.auth, 16);
      if (!endpoint || !auth) return false;
      sql('DELETE FROM push_subscriptions WHERE endpoint = ? AND auth = ?').run(endpoint, auth.toString('base64url'));
      return true;
    },
    publish(ball) {
      if (!enabled || stopped || !ball.wicket) return;
      pending = { ball, expires: Date.now() + notificationLifetime };
      if (running) return;
      running = true;
      setImmediate(() => { void drain(); });
    },
    expire,
    stop() {
      stopped = true;
      pending = null;
    },
  };
}
