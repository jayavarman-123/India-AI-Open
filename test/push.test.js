import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import webPush from 'web-push';
import { createMatchServer } from '../src/app.js';

const generated = webPush.generateVAPIDKeys();
const voter = { name: 'Fan', email: 'push-fan@example.test', password: 'fixture-passphrase' };
const route = '/api/matches/demo/push';

function device(token, host = 'https://fcm.googleapis.com/fcm/send/') {
  const keys = createECDH('prime256v1');
  return {
    endpoint: host + token,
    keys: {
      p256dh: keys.generateKeys().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  };
}

async function waitFor(callback) {
  for (let count = 0; count < 200; count++) {
    if (callback()) return;
    await delay(10);
  }
  assert.fail('Push dispatch did not finish');
}

test('wicket push persists consent, skips ordinary balls, validates providers and prunes expired devices', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'krikbuzz-push-'));
  const databasePath = join(folder, 'app.sqlite');
  const sends = [];
  let roll = .5;
  let releaseDelivery;
  const slowDelivery = new Promise(resolve => { releaseDelivery = resolve; });
  const services = [];
  t.after(async () => {
    releaseDelivery();
    await Promise.all(services.map(service => service.stop()));
    await rm(folder, { recursive: true, force: true });
  });
  const config = {
    databasePath, autoSimulate: false, random: () => roll,
    push: {
      ...generated, subject: 'mailto:test@example.test',
      async send(subscription, payload, options) {
        const { headers } = webPush.generateRequestDetails(subscription, payload, options);
        assert.equal(headers['Content-Encoding'], 'aes128gcm');
        sends.push({ endpoint: subscription.endpoint, notification: JSON.parse(payload) });
        if (subscription.endpoint.endsWith('/expired')) throw Object.assign(new Error('Removed'), { statusCode: 410 });
        if (subscription.endpoint.endsWith('/slow')) await slowDelivery;
      },
    },
  };
  async function start() {
    const app = await createMatchServer(config);
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    services.push(app);
    const base = 'http://127.0.0.1:' + app.server.address().port;
    const call = (path, { method = 'GET', body, token } = {}) => fetch(base + path, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(3000),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    });
    return { ...app, call };
  }

  let running = await start();
  const settings = await running.call(route);
  assert.deepEqual(await settings.json(), { publicKey: generated.publicKey });
  const signup = await running.call('/api/auth/signup', { method: 'POST', body: voter });
  assert.equal(signup.status, 201);
  const { token } = await signup.json();
  const live = device('slow');
  const dead = device('expired', 'https://updates.push.services.mozilla.com/wpush/v2/');
  const register = body => running.call(route, { method: 'POST', token, body });
  assert.equal((await running.call(route, { method: 'POST', body: live })).status, 401);
  for (const endpoint of [
    'https://fcm.googleapis.com.example.test/fcm/send/token',
    'https://fcm.googleapis.com:8443/fcm/send/token',
    'https://fcm.googleapis.com/redirect/token',
    'https://fcm.googleapis.com/fcm/send/token?url=elsewhere',
  ]) {
    assert.equal((await register({ ...live, endpoint })).status, 400);
  }
  assert.equal((await register({ ...live, keys: { ...live.keys, p256dh: 'bad' } })).status, 400);
  assert.equal((await register(live)).status, 204);
  assert.equal((await register(live)).status, 204);
  assert.equal((await register(dead)).status, 204);
  assert.equal((await register({ ...live, keys: { ...live.keys, auth: dead.keys.auth } })).status, 409);

  await running.stop();
  running = await start();
  assert.equal(running.simulate().wicket, false);
  await delay(30);
  assert.equal(sends.length, 0);
  roll = .12;
  const wicket = running.simulate();
  assert.equal(wicket.wicket, true);
  await waitFor(() => sends.length === 2);
  assert.equal((await running.call('/api/matches/demo/head')).status, 200);
  assert.deepEqual(sends.find(send => send.endpoint === live.endpoint).notification, {
    type: 'wicket', seq: wicket.seq, title: 'Wicket · IND',
    body: wicket.batter + ' is out. IND ' + wicket.score.runs + '/' + wicket.score.wickets + ' (' + wicket.score.overs + ' ov).',
  });

  const fakeOff = await running.call(route, { method: 'DELETE', body: { ...live, keys: { auth: dead.keys.auth } } });
  assert.equal(fakeOff.status, 204);
  releaseDelivery();
  running.simulate();
  await waitFor(() => sends.length === 3);
  assert.equal(sends[2].endpoint, live.endpoint);

  const off = await running.call(route, { method: 'DELETE', body: live });
  assert.equal(off.status, 204);
  running.simulate();
  await delay(40);
  assert.equal(sends.length, 3);
});

test('push is disabled without a configured VAPID identity', async t => {
  const app = await createMatchServer({ autoSimulate: false });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.stop());
  const response = await fetch('http://127.0.0.1:' + app.server.address().port + route);
  assert.deepEqual(await response.json(), { publicKey: null });
});

test('the hosted push identity is created once and survives a restart', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'krikbuzz-push-identity-'));
  const options = {
    databasePath: join(folder, 'app.sqlite'), autoSimulate: false,
    push: { provision: true, subject: 'https://krikbuzz.example.test' },
  };
  let app;
  t.after(async () => {
    await app?.stop();
    await rm(folder, { recursive: true, force: true });
  });
  async function readKey() {
    app = await createMatchServer(options);
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const response = await fetch('http://127.0.0.1:' + app.server.address().port + route);
    assert.equal(response.status, 200);
    return response.json();
  }
  const key = await readKey();
  assert.match(key.publicKey, /^[A-Za-z0-9_-]{87}$/);
  assert.deepEqual(Object.keys(key), ['publicKey']);
  await app.stop();
  assert.deepEqual(await readKey(), key);
});

test('the service worker displays wicket pushes and focuses the match on click', async () => {
  const { readFile } = await import('node:fs/promises');
  const { runInNewContext } = await import('node:vm');
  const handlers = new Map();
  const shown = [];
  let focused = false;
  let closed = false;
  const self = {
    addEventListener: (type, handler) => handlers.set(type, handler),
    registration: { showNotification: async (title, options) => shown.push({ title, options }) },
    location: { origin: 'https://krikbuzz.example.test' },
    clients: {
      matchAll: async () => [{
        url: 'https://krikbuzz.example.test/demo#match', focus() { focused = true; },
      }],
    },
  };
  const source = await readFile(new URL('../public/service-worker.js', import.meta.url), 'utf8');
  runInNewContext(source, { self, URL });
  let task;
  const waitUntil = promise => { task = promise; };
  handlers.get('push')({ data: { json: () => ({ type: 'other' }) }, waitUntil });
  assert.equal(shown.length, 0);
  handlers.get('push')({
    data: { json: () => ({ type: 'wicket', seq: 8, title: 'Wicket · IND', body: 'India 10/1' }) }, waitUntil,
  });
  await task;
  assert.equal(shown[0].title, 'Wicket · IND');
  assert.equal(shown[0].options.tag, 'wicket-8');
  handlers.get('notificationclick')({ notification: { close() { closed = true; } }, waitUntil });
  await task;
  assert.equal(closed && focused, true);
});
