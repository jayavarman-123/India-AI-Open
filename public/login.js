import { safeAccountReturn } from './account-return.js';

const $ = id => document.getElementById(id);
const accountKey = 'krikbuzz-account-v1';
const pendingKey = 'krikbuzz-email-pending-v1';
const returnKey = 'krikbuzz-auth-return-v1';
const params = new URLSearchParams(location.search);
const requested = params.get('next');
if (requested) sessionStorage.setItem(returnKey, safeAccountReturn(requested));
const next = safeAccountReturn(sessionStorage.getItem(returnKey));
$('guest-link').href = next;
let options = {};
let mode = 'login';
let pending;
let resendUntil = 0;
let resendTimer;

try {
  pending = JSON.parse(sessionStorage.getItem(pendingKey));
} catch {}

function notice(message = '', error = false) {
  const target = $('account-feedback');
  target.hidden = !message;
  target.dataset.error = String(error);
  target.textContent = message;
}

async function request(path, { body, token, method = 'POST' } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch('/api/auth/' + path, {
    method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(16_000),
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(payload.error || 'Could not complete the request. Try again.');
    error.status = response.status;
    error.retryAfter = Number(response.headers.get('Retry-After')) || 0;
    throw error;
  }
  return payload;
}

function showMode(nextMode) {
  const signup = nextMode === 'signup';
  const verifying = nextMode === 'verify';
  mode = nextMode;
  const fields = $('credentials').elements;
  $('credentials').hidden = verifying;
  $('name-field').hidden = !signup;
  fields.name.required = signup;
  fields.password.minLength = signup ? 10 : 0;
  fields.password.autocomplete = signup ? 'new-password' : 'current-password';
  $('account-title').textContent = verifying
    ? (options.localMailbox ? 'Check the test mailbox.' : 'Check your inbox.')
    : signup ? 'Join Krikbuzz Live.' : 'Welcome back.';
  $('account-description').textContent = verifying
    ? 'Enter the six-digit code for ' + pending.user.email + '.'
    : signup ? 'Create an account to start predicting and chatting.' : 'Sign in to make predictions and join fan chat.';
  $('local-mode-note').hidden = !options.localMailbox || verifying;
  $('credentials-submit').textContent = signup ? 'Create account' : 'Sign in';
  $('email-divider').hidden = verifying;
  $('social-options').hidden = verifying;
  $('provider-note').hidden = verifying || options.providers?.length === 2;
  $('verify-form').hidden = !verifying;
  $('mailbox-note').hidden = !options.localMailbox;
  $('account-switch').hidden = verifying;
  $('switch-label').textContent = signup ? 'Already have an account?' : 'New to Krikbuzz?';
  $('switch-mode').textContent = signup ? 'Sign in' : 'Create an account';
  notice();
}

function updateResend() {
  const time = Math.max(0, Math.ceil((resendUntil - Date.now()) / 1000));
  $('resend').disabled = time > 0;
  $('resend').textContent = time ? 'Send another code in ' + time + 's' : 'Send another code';
  clearTimeout(resendTimer);
  if (time) resendTimer = setTimeout(updateResend, 1000);
}

async function sendCode() {
  if (!pending || $('resend').disabled) return;
  $('resend').disabled = true;
  const token = pending.token;
  try {
    const result = await request('email/send', { token });
    if (pending?.token !== token) return;
    if (result.status === 'verified') {
      return complete(await request('email/verify', { token, body: { code: '' } }));
    }
    resendUntil = Date.now() + result.retryAfter * 1000;
    notice(options.localMailbox ? 'Code created in the local email preview.' : 'Verification code sent.');
    $('verify-form').elements.code.focus();
  } catch (error) {
    if (pending?.token !== token) return;
    if (error.status === 401) {
      resetVerification();
      notice('Your verification session expired. Sign in again to get a code.', true);
      return;
    }
    resendUntil = Date.now() + (error.retryAfter ?? 0) * 1000;
    notice(error.message || 'The verification service is unavailable.', true);
  } finally {
    if (pending?.token === token) updateResend();
  }
}

async function complete(result) {
  if (result.verificationRequired) {
    pending = result;
    sessionStorage.setItem(pendingKey, JSON.stringify(result));
    showMode('verify');
    await sendCode();
    return;
  }
  sessionStorage.removeItem(pendingKey);
  sessionStorage.removeItem(returnKey);
  sessionStorage.setItem(accountKey, JSON.stringify(result));
  location.replace(next);
}

$('switch-mode').addEventListener('click', () => {
  showMode(mode === 'signup' ? 'login' : 'signup');
  $('credentials').elements[mode === 'signup' ? 'name' : 'email'].focus();
});
$('password-toggle').addEventListener('click', event => {
  const input = $('credentials').elements.password;
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  event.currentTarget.setAttribute('aria-pressed', String(show));
  event.currentTarget.textContent = show ? 'Hide' : 'Show';
});
$('credentials').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('credentials-submit');
  if (button.disabled) return;
  button.disabled = true;
  $('switch-mode').disabled = true;
  notice('Connecting…');
  try {
    await complete(await request(mode, { body: Object.fromEntries(new FormData(event.currentTarget)) }));
  } catch (error) {
    notice(error.message || 'Unable to reach Krikbuzz. Try again.', true);
  } finally {
    button.disabled = false;
    $('switch-mode').disabled = false;
  }
});
$('verify-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type=submit]');
  if (!pending || submit.disabled) return;
  submit.disabled = true;
  const token = pending.token;
  try {
    const result = await request('email/verify', { token, body: { code: form.elements.code.value.trim() } });
    if (pending?.token === token) await complete(result);
  } catch (error) {
    if (pending?.token !== token) return;
    if (error.status === 401) {
      resetVerification();
      notice('Your verification session expired. Sign in again to get a code.', true);
    } else {
      notice(error.message || 'Unable to verify the code.', true);
    }
  } finally {
    submit.disabled = false;
  }
});
$('resend').addEventListener('click', () => { void sendCode(); });
function resetVerification() {
  pending = undefined;
  sessionStorage.removeItem(pendingKey);
  resendUntil = 0;
  updateResend();
  showMode('login');
  $('credentials').elements.email.focus();
}

$('restart').addEventListener('click', () => {
  const token = pending?.token;
  if (token) void fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }).catch(() => {});
  resetVerification();
});

async function initialize() {
  try { options = await request('options', { method: 'GET' }); } catch {}
  const providerNames = { google: 'Google', facebook: 'Facebook' };
  const problems = {
    credentials: 'needs app credentials',
    origin: 'needs a registered callback URL',
    email: 'needs an email verification service',
    configuration: 'needs its app configuration checked',
  };
  const pendingProviders = [];
  for (const link of document.querySelectorAll('[data-provider]')) {
    const provider = link.dataset.provider;
    if (options.providers?.includes(provider)) {
      const start = new URL('/api/auth/social/' + provider + '/start', options.socialSignIn?.origin ?? location.origin);
      if (next !== '/') start.searchParams.set('next', next);
      link.href = start.href;
      link.removeAttribute('aria-disabled');
    } else {
      const problem = problems[options.socialSignIn?.statuses?.[provider]];
      if (problem) pendingProviders.push(providerNames[provider] + ' ' + problem + '.');
    }
  }
  $('provider-note').textContent = pendingProviders.length ? pendingProviders.join(' ') + ' You can continue with email.'
    : 'Social sign-in is temporarily unavailable. You can continue with email.';
  const social = params.get('social');
  if (social) history.replaceState(null, '', '/login');
  if (social === 'complete') {
    try { await complete(await request('social/complete', { body: {} })); }
    catch (error) {
      showMode('login');
      notice(error.message || 'Social sign-in failed.', true);
    }
    return;
  }
  if (pending?.token && pending?.user?.email) {
    showMode('verify');
    return;
  }
  showMode('login');
  const messages = {
    cancelled: 'Sign-in was cancelled. You can try again.',
    email: 'The provider did not share an eligible email address.',
    existing: 'This email already has a Krikbuzz account. Use its original sign-in method.',
    expired: 'This sign-in attempt expired. Start again.',
    failed: 'The provider could not finish sign-in. Try again.',
    unavailable: 'That provider is unavailable on this instance.',
  };
  if (messages[social]) notice(messages[social], true);
}

void initialize();
