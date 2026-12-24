import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createMatchServer } from '../src/app.js';

const fan = { email: 'new-fan@example.test', password: 'fixtures-only-test-password', name: 'New Fan' };

async function start(t, options = {}) {
  const app = await createMatchServer({ autoSimulate: false, ...options });
  app.server.listen(0, '127.0.0.1');
  t.after(() => app.stop());
  await once(app.server, 'listening');
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  function request(path, { method = 'GET', body, token, headers = {} } = {}) {
    return fetch(origin + path, {
      method, body: body && JSON.stringify(body), redirect: 'manual',
      signal: AbortSignal.timeout(3500),
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...headers,
      },
    });
  }
  const post = (path, body, token, headers) => request(path, { method: 'POST', body, token, headers });
  return { ...app, origin, request, post };
}

test('email challenges enforce consent, attempt limits, cooldown, expiry and one-time session rotation', async t => {
  const mail = [];
  let time = Date.now();
  const app = await start(t, { email: { send: message => { mail.push(message); }, now: () => time } });
  const signup = await app.post('/api/auth/signup', fan);
  assert.equal(signup.status, 201);
  const pending = await signup.json();
  assert.equal(pending.verificationRequired, true);
  assert.equal(pending.user.emailVerified, false);

  const predictions = '/api/matches/demo/predictions';
  const postWithPending = (path, body = {}) => app.post(path, body, pending.token);
  const blocked = await postWithPending(predictions, { innings: 1, over: 1, bucket: '0-5' });
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).code, 'email_verification_required');

  const sent = await postWithPending('/api/auth/email/send');
  assert.equal(sent.status, 200);
  assert.match(mail[0].code, /^\d{6}$/);
  assert.equal(mail[0].email, fan.email);
  assert.equal(Object.hasOwn(await sent.json(), 'code'), false);
  const cooldown = await postWithPending('/api/auth/email/send');
  assert.equal(cooldown.status, 429);
  assert.equal(cooldown.headers.get('retry-after'), '60');

  const wrong = mail[0].code === '000000' ? '000001' : '000000';
  for (let attempt = 1; attempt <= 5; attempt++) {
    assert.equal((await postWithPending('/api/auth/email/verify', { code: wrong })).status, attempt === 5 ? 429 : 400);
  }
  assert.equal((await postWithPending('/api/auth/email/verify', { code: mail[0].code })).status, 429);
  time += 60_001;
  assert.equal((await postWithPending('/api/auth/email/send')).status, 200);
  time += 10 * 60_000;
  assert.equal((await postWithPending('/api/auth/email/verify', { code: mail[1].code })).status, 410);
  assert.equal((await postWithPending('/api/auth/email/send')).status, 200);

  const verifiedResponse = await postWithPending('/api/auth/email/verify', { code: mail[2].code });
  assert.equal(verifiedResponse.status, 200);
  const verified = await verifiedResponse.json();
  assert.equal(verified.user.emailVerified, true);
  assert.equal(verified.verificationRequired, false);
  assert.notEqual(verified.token, pending.token);
  assert.equal((await postWithPending('/api/auth/email/verify', { code: mail[2].code })).status, 401);
  assert.equal((await app.post(predictions, { innings: 1, over: 1, bucket: '0-5' }, verified.token)).status, 201);
});

test('social callbacks require browser-bound state, issue one handoff, and never auto-link an existing email', async t => {
  let address = 'social-fan@example.test';
  let subject = 'provider-identity-1';
  const configuredOrigin = 'http://127.0.0.1:3000';
  const adapter = {
    authorize(redirect, flow) {
      const url = new URL('https://provider.example.test/login');
      url.search = new URLSearchParams({ redirect_uri: redirect, state: flow.state });
      return url;
    },
    profile(callback, flow) {
      assert.equal(callback.searchParams.get('state'), flow.state);
      assert.equal(callback.origin, configuredOrigin);
      return { subject, email: address, name: 'Social Fan', emailVerified: true };
    },
  };
  const app = await start(t, { social: { origin: configuredOrigin, providers: { google: adapter } } });
  const startPath = '/api/auth/social/google/start';
  const completePath = '/api/auth/social/complete';
  async function flow() {
    const response = await app.request(startPath);
    const location = new URL(response.headers.get('location'));
    return {
      callback: '/api/auth/social/google/callback?code=fixture&state=' + location.searchParams.get('state'),
      cookie: response.headers.get('set-cookie').split(';')[0],
    };
  }

  const first = await flow();
  assert.equal((await app.request(first.callback)).headers.get('location'), '/login?social=expired');
  const accepted = await app.request(first.callback, { headers: { Cookie: first.cookie } });
  assert.equal(accepted.headers.get('location'), '/login?social=complete');
  const handoffCookie = accepted.headers.getSetCookie().find(cookie => cookie.startsWith('krikbuzz_handoff='));
  assert.match(handoffCookie, /HttpOnly/i);
  const cookie = handoffCookie.split(';')[0];
  assert.equal((await app.post(completePath, {}, undefined, { Cookie: cookie, Origin: 'https://unrelated.example.test' })).status, 401);
  const complete = await app.post(completePath, {}, undefined, { Cookie: cookie, Origin: configuredOrigin });
  const session = await complete.json();
  assert.equal(session.user.email, address);
  assert.equal(session.user.emailVerified, true);
  assert.equal((await app.post(completePath, {}, undefined, { Cookie: cookie, Origin: configuredOrigin })).status, 401);
  assert.equal((await app.request(first.callback, { headers: { Cookie: first.cookie } })).headers.get('location'), '/login?social=expired');

  assert.equal((await app.post('/api/auth/signup', fan)).status, 201);
  address = fan.email;
  subject = 'provider-identity-2';
  const collision = await flow();
  assert.equal((await app.request(collision.callback, { headers: { Cookie: collision.cookie } })).headers.get('location'), '/login?social=existing');
});

test('cricket hub projects completed results, scorecards, standings, and batting figures', async t => {
  const app = await start(t, { random: () => .4 });
  assert.equal((await app.request('/cricket')).status, 200);
  assert.equal((await app.request('/login')).status, 200);
  const before = await (await app.request('/api/cricket')).json();
  assert.equal(before.results.length, 0);
  assert.equal(before.dataSource, 'simulated');
  assert.ok(before.fixtures.length >= 3);
  for (let index = 0; index < 36; index++) app.simulate();
  const after = await (await app.request('/api/cricket')).json();
  assert.equal(after.sampleSize, 1);
  assert.equal(after.results[0].result, 'Match tied');
  assert.equal(after.results[0].scorecards[0].runs, 18);
  assert.equal(after.results[0].scorecards[1].runs, 18);
  assert.deepEqual(after.standings.map(row => [row.played, row.tied, row.points]), [[1, 1, 1], [1, 1, 1]]);
  assert.equal(after.batting.reduce((runs, row) => runs + row.runs, 0), 36);
  assert.equal(after.news[0].category, 'Demo match report');
});
