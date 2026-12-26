import { safeAccountReturn } from './account-return.js';
import { currentAccount } from './browser-account.js';

const $ = id => document.getElementById(id);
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

function notice(message = '', error = false) {
  const target = $('account-feedback');
  target.hidden = !message;
  target.dataset.error = String(error);
  target.textContent = message;
}

async function request(path, { body, method = 'POST' } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/auth/' + path, {
    method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(16_000),
  });
  const payload = response.status === 204 ? {} : await response.json();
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
  const attempt = pending;
  try {
    const result = await request('email/send');
    if (pending !== attempt) return;
    if (result.status === 'verified') {
      return complete(await request('email/verify', { body: { code: '' } }));
    }
    resendUntil = Date.now() + result.retryAfter * 1000;
    notice(options.localMailbox ? 'Code created in the local email preview.' : 'Verification code sent.');
    $('verify-form').elements.code.focus();
  } catch (error) {
    if (pending !== attempt) return;
    if (error.status === 401) {
      resetVerification();
      notice('Your verification session expired. Sign in again to get a code.', true);
      return;
    }
    resendUntil = Date.now() + (error.retryAfter ?? 0) * 1000;
    notice(error.message || 'The verification service is unavailable.', true);
  } finally {
    if (pending === attempt) updateResend();
  }
}

async function complete(result) {
  if (result.verificationRequired) {
    pending = result;
    showMode('verify');
    await sendCode();
    return;
  }
  sessionStorage.removeItem(returnKey);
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
  const attempt = pending;
  try {
    const result = await request('email/verify', { body: { code: form.elements.code.value.trim() } });
    if (pending === attempt) await complete(result);
  } catch (error) {
    if (pending !== attempt) return;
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
  resendUntil = 0;
  updateResend();
  showMode('login');
  $('credentials').elements.email.focus();
}

$('restart').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await request('logout');
    resetVerification();
  } catch (error) {
    if (error.status === 401) resetVerification();
    else notice('Could not sign out. Try again.', true);
  } finally {
    button.disabled = false;
  }
});

async function initialize() {
  try { options = await request('options', { method: 'GET' }); } catch {}
  if (mode !== 'login') return;
  try {
    const account = await currentAccount();
    if (mode !== 'login') return;
    if (account?.verificationRequired) {
      pending = account;
      showMode('verify');
    } else if (account) {
      return complete(account);
    }
  } catch {}
  if (mode === 'login' && options.localMailbox) $('local-mode-note').hidden = false;
}

void initialize();
