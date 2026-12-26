import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { get } from 'node:http';
import test from 'node:test';
import { createMatchServer } from '../src/app.js';
import { mailConfig } from '../src/email-verification.js';

const fan = { email: 'new-fan@example.test', password: 'fixtures-only-test-password', name: 'New Fan' };

test('verification can send through HTTPS on a host without SMTP access', async () => {
  const env = { AUTH_EMAIL_MODE: 'resend', AUTH_CODE_SECRET: 'x'.repeat(32),
    RESEND_API_KEY: 'fixture-key', RESEND_FROM: 'Krikbuzz <verify@example.test>' };
  let status = 200;
  const config = mailConfig(env, async (url, init) => {
    assert.equal(url, 'https://api.resend.com/emails');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer fixture-key');
    const message = JSON.parse(init.body);
    assert.equal(message.from, env.RESEND_FROM);
    assert.deepEqual(message.to, [fan.email]);
    assert.match(message.text, /123456/);
    return new Response(null, { status });
  });
  await config.send({ email: fan.email, code: '123456' });
  status = 429;
  await assert.rejects(config.send({ email: fan.email, code: '123456' }), /rejected/);
  assert.throws(() => mailConfig({ ...env, RESEND_FROM: '' }), /RESEND_FROM/);
});

function oauthStart(app, path, origin) {
  return new Promise((resolve, reject) => {
    get(app.origin + path, { headers: { Host: new URL(origin).host }, signal: AbortSignal.timeout(3500) }, response => {
      response.resume();
      resolve(response.headers);
    }).on('error', reject);
  });
}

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

test('password recovery sends via Brevo and consumes the code with the password change', async t => {
  const outbox = new EventEmitter();
  let time = Date.now();
  let count = 0;
  const env = { AUTH_EMAIL_MODE: 'brevo', AUTH_CODE_SECRET: 'x'.repeat(32),
    BREVO_API_KEY: 'fixture-key', BREVO_FROM_EMAIL: 'verify@example.test' };
  const email = mailConfig(env, async (url, init) => {
    assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['api-key'], 'fixture-key');
    assert.equal(init.headers['Content-Type'], 'application/json');
    const message = JSON.parse(init.body);
    assert.deepEqual(message.sender, { email: env.BREVO_FROM_EMAIL, name: 'Krikbuzz Live' });
    count++;
    outbox.emit('sent', message);
    return Response.json({ messageId: 'fixture-message' }, { status: 201 });
  });
  assert.throws(() => mailConfig({ ...env, BREVO_FROM_EMAIL: 'invalid' }), /BREVO_FROM_EMAIL/);
  const app = await start(t, { email: { ...email, now: () => time } });
  const loginPage = await (await app.request('/login')).text();
  assert.match(loginPage, /Forgot password\?/);
  assert.doesNotMatch(loginPage, /Sign in with (?:Google|Facebook)/i);
  const signup = await (await app.post('/api/auth/signup', fan)).json();
  const forgot = '/api/auth/password/forgot';
  const reset = '/api/auth/password/reset';
  const sendCode = async () => {
    const sent = once(outbox, 'sent', { signal: AbortSignal.timeout(1000) });
    const response = await app.post(forgot, { email: fan.email });
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { status: 'accepted' });
    const [message] = await sent;
    assert.equal(message.subject, 'Your Krikbuzz Live password reset code');
    assert.deepEqual(message.to, [{ email: fan.email }]);
    assert.match(message.textContent, /password reset code is \d{8}\./);
    return message.textContent.match(/\b\d{8}\b/)[0];
  };
  const unknown = await app.post(forgot, { email: 'missing@example.test' });
  assert.equal(unknown.status, 202);
  assert.deepEqual(await unknown.json(), { status: 'accepted' });
  const oldCode = await sendCode();
  assert.equal((await app.post(forgot, { email: fan.email })).status, 202);
  assert.equal(count, 1);
  const password = 'changed-fixtures-password';
  const change = code => app.post(reset, { email: fan.email, password, code });
  const wrong = oldCode === '00000000' ? '00000001' : '00000000';
  for (let i = 0; i < 5; i++) assert.equal((await change(wrong)).status, 400);
  assert.equal((await change(oldCode)).status, 400);
  time += 60_001;
  const expired = await sendCode();
  time += 10 * 60_000;
  assert.equal((await change(expired)).status, 400);
  const code = await sendCode();
  const outcomes = await Promise.all([change(code), change(code)]);
  assert.deepEqual(outcomes.map(response => response.status).sort(), [204, 400]);
  assert.equal((await app.request('/api/auth/session', { token: signup.token })).status, 401);
  assert.equal((await app.post('/api/auth/login', { email: fan.email, password: fan.password })).status, 401);
  const login = await app.post('/api/auth/login', { email: fan.email, password });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).user.emailVerified, true);
});

test('password recovery reports when mail delivery has not been configured', async t => {
  const app = await start(t);
  assert.equal((await (await app.request('/api/auth/options')).json()).passwordReset, false);
  assert.equal((await app.post('/api/auth/password/forgot', { email: fan.email })).status, 503);
});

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

test('browser session survives navigation, rotates on email verification and requires same-origin writes', async t => {
  const mail = [];
  const app = await start(t, { email: { send: message => { mail.push(message); } } });
  const signup = await app.post('/api/auth/signup', fan, undefined, { Origin: app.origin });
  const cookieFrom = response => {
    const cookie = response.headers.get('set-cookie');
    assert.match(cookie, /; Max-Age=86400;/i);
    assert.match(cookie, /; Path=\/api;/i);
    assert.match(cookie, /; HttpOnly; SameSite=Lax/i);
    return cookie.split(';')[0];
  };
  const pendingCookie = cookieFrom(signup);
  const pending = await signup.json();
  const sessionPath = '/api/auth/session';
  const pendingSession = await app.request(sessionPath, { headers: { Cookie: pendingCookie } });
  assert.deepEqual(await pendingSession.json(), { user: pending.user, verificationRequired: true });
  const browserPost = (path, cookie, body) => app.post(path, body, undefined, { Origin: app.origin, Cookie: cookie });

  assert.equal((await browserPost('/api/auth/email/send', pendingCookie)).status, 200);
  const verification = await browserPost('/api/auth/email/verify', pendingCookie, { code: mail[0].code });
  const cookie = cookieFrom(verification);
  assert.notEqual(cookie, pendingCookie);
  assert.equal((await app.request(sessionPath, { headers: { Cookie: pendingCookie } })).status, 401);
  const restored = await app.request(sessionPath, { headers: { Cookie: cookie } });
  assert.equal(restored.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await restored.json(), { user: { ...pending.user, emailVerified: true }, verificationRequired: false });

  const path = '/api/matches/demo/predictions';
  const prediction = { innings: 1, over: 1, bucket: '0-5' };
  assert.equal((await app.post(path, prediction, undefined, { Origin: 'https://elsewhere.example', Cookie: cookie })).status, 403);
  assert.equal((await browserPost(path, cookie, prediction)).status, 201);
  const logout = await browserPost('/api/auth/logout', cookie);
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get('set-cookie'), /^krikbuzz_session=;/);
  assert.equal((await app.request(sessionPath, { headers: { Cookie: cookie } })).status, 401);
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
  async function flow(next = '') {
    const headers = await oauthStart(app, startPath + (next ? '?next=' + encodeURIComponent(next) : ''), configuredOrigin);
    const location = new URL(headers.location);
    return {
      callback: '/api/auth/social/google/callback?code=fixture&state=' + location.searchParams.get('state'),
      cookie: headers['set-cookie'][0].split(';')[0],
    };
  }

  const alias = await app.request(startPath + '?next=' + encodeURIComponent('/demo#fan-chat'));
  assert.equal(alias.headers.get('location'), configuredOrigin + startPath + '?next=%2Fdemo%23fan-chat');
  assert.equal(alias.headers.get('set-cookie'), null);
  const unsafe = await app.request(startPath + '?next=' + encodeURIComponent('//unrelated.example.test'));
  assert.equal(unsafe.headers.get('location'), configuredOrigin + startPath);
  const first = await flow('/demo#fan-chat');
  assert.equal((await app.request(first.callback)).headers.get('location'), '/login?social=expired');
  const accepted = await app.request(first.callback, { headers: { Cookie: first.cookie } });
  assert.equal(accepted.headers.get('location'), '/login?social=complete&next=%2Fdemo%23fan-chat');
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

test('configured Google and Facebook starts use the canonical callback and Facebook requires email verification', async t => {
  const origin = 'http://127.0.0.1:3000';
  const google = { clientId: 'google-fixture', clientSecret: 'google-fixture-secret' };
  const facebook = {
    clientId: 'facebook-fixture', clientSecret: 'facebook-fixture-secret',
    async fetcher(url, request) {
      if (url.pathname.endsWith('/oauth/access_token')) {
        assert.equal(url.searchParams.get('redirect_uri'), origin + '/api/auth/social/facebook/callback');
        return Response.json({ access_token: 'test-token' });
      }
      assert.match(url.pathname, /\/me$/);
      assert.equal(request.headers.Authorization, 'Bearer test-token');
      return Response.json({ id: 'facebook-user', name: 'Facebook Fan', email: 'facebook-fan@example.test' });
    },
  };
  const configured = { origin, google, facebook };
  const app = await start(t, { social: configured, email: { send() {} } });
  const options = await (await app.request('/api/auth/options')).json();
  assert.deepEqual(options.providers, ['google', 'facebook']);
  assert.deepEqual(options.socialSignIn.statuses, { google: 'ready', facebook: 'ready' });
  assert.doesNotMatch(JSON.stringify(options), /fixture-secret/);

  const googleStart = new URL((await oauthStart(app, '/api/auth/social/google/start', origin)).location);
  assert.equal(googleStart.origin, 'https://accounts.google.com');
  assert.equal(googleStart.searchParams.get('redirect_uri'), origin + '/api/auth/social/google/callback');
  assert.equal(googleStart.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(googleStart.searchParams.get('nonce'));

  const initiated = await oauthStart(app, '/api/auth/social/facebook/start', origin);
  const facebookStart = new URL(initiated.location);
  assert.equal(facebookStart.origin, 'https://www.facebook.com');
  assert.equal(facebookStart.searchParams.get('redirect_uri'), origin + '/api/auth/social/facebook/callback');
  const state = facebookStart.searchParams.get('state');
  const binding = initiated['set-cookie'][0].split(';')[0];
  const accepted = await app.request('/api/auth/social/facebook/callback?code=fixture&state=' + state,
    { headers: { Cookie: binding } });
  assert.equal(accepted.headers.get('location'), '/login?social=complete');
  const handoff = accepted.headers.getSetCookie().find(cookie => cookie.startsWith('krikbuzz_handoff=')).split(';')[0];
  const session = await (await app.post('/api/auth/social/complete', {}, undefined, { Cookie: handoff, Origin: origin })).json();
  assert.equal(session.user.email, 'facebook-fan@example.test');
  assert.equal(session.user.emailVerified, false);
  assert.equal(session.verificationRequired, true);

  const withoutMail = await start(t, { social: configured });
  const pending = await (await withoutMail.request('/api/auth/options')).json();
  assert.deepEqual(pending.providers, ['google']);
  assert.equal(pending.socialSignIn.statuses.facebook, 'email');
  const invalidOrigin = await start(t, { social: { ...configured, origin: 'http://public.example.test' } });
  const invalid = await (await invalidOrigin.request('/api/auth/options')).json();
  assert.deepEqual(invalid.providers, []);
  assert.deepEqual(invalid.socialSignIn.statuses, { google: 'origin', facebook: 'origin' });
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
