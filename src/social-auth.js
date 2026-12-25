import { createHash, createHmac, randomBytes } from 'node:crypto';
import * as oidc from 'openid-client';
import express from 'express';
import { emailAddress } from './auth.js';
import { safeAccountReturn } from '../public/account-return.js';

const id = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const isId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const flowLifetime = 10 * 60_000;
const handoffLifetime = 90_000;

function googleProvider({ clientId, clientSecret, allowExternal }) {
  const config = new oidc.Configuration({
    issuer: 'https://accounts.google.com',
    authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    token_endpoint: 'https://oauth2.googleapis.com/token',
    jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
    id_token_signing_alg_values_supported: ['RS256'],
  }, clientId, { client_secret: clientSecret, id_token_signed_response_alg: 'RS256' });
  config.timeout = 7;
  oidc.enableNonRepudiationChecks(config);
  return {
    async authorize(redirect, { state, verifier, nonce }) {
      return oidc.buildAuthorizationUrl(config, {
        redirect_uri: redirect, scope: 'openid email profile', state, nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
      });
    },
    async profile(callback, { state, verifier, nonce }) {
      const tokens = await oidc.authorizationCodeGrant(config, callback, {
        expectedState: state, expectedNonce: nonce, pkceCodeVerifier: verifier, idTokenExpected: true,
      });
      const claims = tokens.claims();
      const email = emailAddress(claims?.email);
      if (!email || claims.email_verified !== true) return null;
      const domain = email.split('@')[1];
      const authoritative = domain === 'gmail.com' || domain === claims.hd;
      if (!authoritative && !allowExternal) return null;
      return { subject: claims.sub, name: claims.name, email, emailVerified: authoritative };
    },
  };
}

function facebookProvider({ clientId, clientSecret, graphVersion = 'v25.0', fetcher = fetch }) {
  if (!/^v\d+\.0$/.test(graphVersion)) throw new Error('Invalid Facebook Graph API version.');
  const graph = 'https://graph.facebook.com/' + graphVersion + '/';
  const web = 'https://www.facebook.com/' + graphVersion + '/dialog/oauth';
  async function read(url, headers = {}) {
    const response = await fetcher(url, { headers, redirect: 'error', signal: AbortSignal.timeout(7000) });
    if (!response.ok) throw new Error('Facebook provider is unavailable.');
    return response.json();
  }
  return {
    authorize(redirect, { state }) {
      const url = new URL(web);
      url.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirect, state, response_type: 'code', scope: 'public_profile,email',
      });
      return url;
    },
    async profile(callback) {
      const code = callback.searchParams.get('code');
      if (!code) return null;
      const redirect = new URL(callback);
      redirect.search = '';
      const tokenUrl = new URL('oauth/access_token', graph);
      tokenUrl.search = new URLSearchParams({
        client_id: clientId, client_secret: clientSecret, redirect_uri: redirect.href, code,
      });
      const result = await read(tokenUrl);
      if (typeof result.access_token !== 'string') return null;
      const profile = new URL('me', graph);
      profile.search = new URLSearchParams({
        fields: 'id,name,email',
        appsecret_proof: createHmac('sha256', clientSecret).update(result.access_token).digest('hex'),
      });
      const { id, name, email } = await read(profile, { Authorization: 'Bearer ' + result.access_token });
      return { subject: id, name, email, emailVerified: false };
    },
  };
}

function cookieValue(header, name) {
  const value = (header ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1);
  return isId(value) ? value : null;
}

export function createSocial({ sql }, auth, email, {
  origin: originValue, google, facebook, providers: supplied,
} = {}) {
  const parsed = originValue ? URL.parse(originValue) : null;
  const loopback = parsed?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  const origin = parsed && parsed.origin === originValue && (parsed.protocol === 'https:' || loopback) ? parsed : null;
  const providers = new Map();
  const statuses = {};
  for (const [name, settings] of [['google', google], ['facebook', facebook]]) {
    const override = supplied?.[name];
    if (!override && !(settings?.clientId?.trim() && settings?.clientSecret?.trim())) {
      statuses[name] = 'credentials';
    } else if (!origin) {
      statuses[name] = 'origin';
    } else if (!override && name === 'facebook' && !email.enabled) {
      statuses[name] = 'email';
    } else {
      try {
        const adapter = override ?? (name === 'google' ? googleProvider({ ...settings, allowExternal: email.enabled })
          : facebookProvider(settings));
        providers.set(name, adapter);
        statuses[name] = 'ready';
      } catch {
        statuses[name] = 'configuration';
        console.warn(JSON.stringify({ event: 'social_configuration_failed', provider: name }));
      }
    }
  }
  const cookie = { httpOnly: true, sameSite: 'lax', secure: origin?.protocol === 'https:', path: '/api/auth/social' };
  const router = express.Router();
  const outcome = (res, notice, returnPath = '/') => {
    const query = new URLSearchParams({ social: notice });
    if (returnPath !== '/') query.set('next', returnPath);
    return res.redirect(303, '/login?' + query);
  };
  const callbackUrl = provider => new URL('/api/auth/social/' + provider + '/callback', origin);
  const signInResponse = user => ({ ...auth.issue(user), verificationRequired: email.enabled && !user.email_verified_at });

  router.get('/:provider/start', async (req, res) => {
    const { provider } = req.params;
    const adapter = providers.get(provider);
    const returnPath = safeAccountReturn(req.query.next);
    if (!adapter) return outcome(res, 'unavailable', returnPath);
    if (req.protocol + '://' + req.get('host') !== origin.origin) {
      const canonical = new URL('/api/auth/social/' + provider + '/start', origin);
      if (returnPath !== '/') canonical.searchParams.set('next', returnPath);
      return res.redirect(303, canonical.href);
    }
    const state = id();
    const binding = id();
    const verifier = oidc.randomPKCECodeVerifier();
    const nonce = oidc.randomNonce();
    try {
      const redirect = await adapter.authorize(callbackUrl(provider).href, { state, verifier, nonce });
      sql('INSERT INTO social_flows(state_hash, binding_hash, provider, verifier, nonce, expires, return_path) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(digest(state), digest(binding), provider, verifier, nonce, Date.now() + flowLifetime, returnPath);
      res.cookie('krikbuzz_social', binding, { ...cookie, maxAge: flowLifetime });
      return res.redirect(303, redirect.href);
    } catch {
      console.warn(JSON.stringify({ event: 'social_start_failed', provider }));
      return outcome(res, 'failed', returnPath);
    }
  });

  router.get('/:provider/callback', async (req, res) => {
    const { provider } = req.params;
    const adapter = providers.get(provider);
    const binding = cookieValue(req.headers.cookie, 'krikbuzz_social');
    const state = req.query.state;
    if (!adapter || !binding || !isId(state)) return outcome(res, 'expired');
    const flow = sql(`
      DELETE FROM social_flows WHERE state_hash = ? AND binding_hash = ? AND provider = ? AND expires > ?
      RETURNING verifier, nonce, return_path AS returnPath
    `).get(digest(state), digest(binding), provider, Date.now());
    if (!flow) return outcome(res, 'expired');
    res.clearCookie('krikbuzz_social', cookie);
    if (req.query.error) return outcome(res, 'cancelled', flow.returnPath);
    try {
      const callback = callbackUrl(provider);
      callback.search = new URL(req.originalUrl, origin).search;
      const profile = await adapter.profile(callback, { ...flow, state });
      const address = emailAddress(profile?.email);
      if (!address || typeof profile.subject !== 'string' || !profile.subject || profile.subject.length > 255) {
        return outcome(res, 'email', flow.returnPath);
      }
      const name = (typeof profile.name === 'string' ? profile.name.replace(/[\x00-\x1f]/g, '').trim().slice(0, 40) : '') || 'Cricket Fan';
      const user = auth.fromProvider({ ...profile, provider, name, email: address });
      if (!user) return outcome(res, 'existing', flow.returnPath);
      const handoff = id();
      sql('INSERT INTO social_handoffs VALUES (?, ?, ?)').run(digest(handoff), user.id, Date.now() + handoffLifetime);
      res.cookie('krikbuzz_handoff', handoff, { ...cookie, sameSite: 'strict', maxAge: handoffLifetime });
      outcome(res, 'complete', flow.returnPath);
    } catch {
      console.warn(JSON.stringify({ event: 'social_callback_failed', provider }));
      outcome(res, 'failed', flow.returnPath);
    }
  });

  router.post('/complete', (req, res) => {
    const handoff = cookieValue(req.headers.cookie, 'krikbuzz_handoff');
    if (!handoff || req.get('origin') !== origin?.origin) return res.status(401).json({ error: 'This sign-in attempt expired.' });
    const row = sql('DELETE FROM social_handoffs WHERE code_hash = ? AND expires > ? RETURNING user_id')
      .get(digest(handoff), Date.now());
    res.clearCookie('krikbuzz_handoff', { ...cookie, sameSite: 'strict' });
    if (!row) return res.status(401).json({ error: 'This sign-in attempt expired.' });
    res.json(signInResponse(auth.byId(row.user_id)));
  });

  return {
    router, providers: [...providers.keys()], statuses, origin: origin?.origin ?? null,
    clean(now) {
      sql('DELETE FROM social_flows WHERE expires <= ?').run(now);
      sql('DELETE FROM social_handoffs WHERE expires <= ?').run(now);
    },
  };
}
