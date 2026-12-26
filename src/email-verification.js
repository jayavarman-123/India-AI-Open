import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import nodemailer from 'nodemailer';
import { emailAddress } from './auth.js';

const cooldown = 60_000;
const validFor = 10 * 60_000;
const maxAttempts = 5;
const maxPerWindow = 5;
const sendWindow = 60 * 60_000;

function codeMessage(code, purpose) {
  const label = purpose === 'password-reset' ? 'password reset' : 'verification';
  return {
    subject: 'Your Krikbuzz Live ' + label + ' code',
    text: 'Your Krikbuzz Live ' + label + ' code is ' + code + '. It expires in 10 minutes. If you did not request it, you can ignore this email.',
  };
}

async function sendViaApi(fetcher, url, headers, message) {
  const response = await fetcher(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(message),
  });
  await response.body?.cancel().catch(() => {});
  if (!response.ok) throw new Error('Email provider rejected the verification message.');
}

export function mailConfig(env, fetcher = fetch) {
  const mode = env.AUTH_EMAIL_MODE || 'off';
  if (mode === 'off') return {};
  if (mode === 'local') {
    if (env.NODE_ENV === 'production') throw new Error('Local mail cannot run in production.');
    const mailbox = env.AUTH_LOCAL_MAILBOX || './data/email-preview.jsonl';
    return {
      local: true,
      async send(message) {
        await mkdir(dirname(mailbox), { recursive: true });
        await appendFile(mailbox, JSON.stringify({ ...message, at: new Date().toISOString() }) + '\n', { mode: 0o600 });
      },
    };
  }
  const { AUTH_CODE_SECRET, RESEND_API_KEY, RESEND_FROM, SMTP_HOST, SMTP_USER, SMTP_PASSWORD, SMTP_FROM } = env;
  if (mode === 'brevo') {
    const apiKey = env.BREVO_API_KEY?.trim();
    const from = emailAddress(env.BREVO_FROM_EMAIL);
    if (!apiKey || !from || !AUTH_CODE_SECRET || AUTH_CODE_SECRET.length < 32) {
      throw new Error('BREVO_API_KEY, BREVO_FROM_EMAIL and AUTH_CODE_SECRET (at least 32 characters) are required.');
    }
    return {
      secret: AUTH_CODE_SECRET,
      send({ email, code, purpose }) {
        const { subject, text } = codeMessage(code, purpose);
        return sendViaApi(fetcher, 'https://api.brevo.com/v3/smtp/email', { 'api-key': apiKey }, {
          sender: { email: from, name: 'Krikbuzz Live' },
          to: [{ email }], subject, textContent: text,
        });
      },
    };
  }
  if (mode === 'resend') {
    if (!RESEND_API_KEY?.trim() || !RESEND_FROM?.trim() || !AUTH_CODE_SECRET || AUTH_CODE_SECRET.length < 32) {
      throw new Error('RESEND_API_KEY, RESEND_FROM and AUTH_CODE_SECRET (at least 32 characters) are required.');
    }
    return {
      secret: AUTH_CODE_SECRET,
      send({ email, code, purpose }) {
        return sendViaApi(fetcher, 'https://api.resend.com/emails', { Authorization: 'Bearer ' + RESEND_API_KEY }, {
          from: RESEND_FROM, to: [email], ...codeMessage(code, purpose),
        });
      },
    };
  }
  if (mode !== 'smtp') throw new Error('AUTH_EMAIL_MODE must be off, local, smtp, resend or brevo.');
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASSWORD || !SMTP_FROM || !AUTH_CODE_SECRET || AUTH_CODE_SECRET.length < 32) {
    throw new Error('SMTP settings and AUTH_CODE_SECRET (at least 32 characters) are required.');
  }
  const port = Number(env.SMTP_PORT || 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SMTP port.');
  const mailer = nodemailer.createTransport({
    host: SMTP_HOST, port, secure: port === 465, requireTLS: port !== 465,
    auth: { user: SMTP_USER, pass: SMTP_PASSWORD },
    connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10_000,
  });
  return {
    secret: AUTH_CODE_SECRET,
    async send({ email, code, purpose }) {
      await mailer.sendMail({
        from: SMTP_FROM, to: { address: email, name: '' }, ...codeMessage(code, purpose),
      });
    },
  };
}

export function createEmailVerification({ sql, transaction }, { send, secret, local = false, now = Date.now } = {}) {
  const key = secret || randomBytes(32);
  const digest = (userId, code, challengeId) => createHmac('sha256', key)
    .update(userId + ':' + challengeId + ':' + code).digest();
  return {
    enabled: Boolean(send), local,
    async issue(user) {
      if (!send) return { status: 'disabled' };
      if (user.email_verified_at) return { status: 'verified' };
      const time = now();
      const code = String(randomInt(1_000_000)).padStart(6, '0');
      const challengeId = randomBytes(16).toString('hex');
      const result = transaction(() => {
        const row = sql('SELECT * FROM email_challenges WHERE user_id = ?').get(user.id);
        const sameWindow = row && time - row.window_start < sendWindow;
        if (row && time - row.sent_at < cooldown) {
          return { status: 'limited', seconds: Math.ceil((cooldown - time + row.sent_at) / 1000) };
        }
        if (sameWindow && row.sends >= maxPerWindow) {
          return { status: 'limited', seconds: Math.ceil((sendWindow - time + row.window_start) / 1000) };
        }
        sql(`
          INSERT INTO email_challenges(user_id, challenge_id, digest, expires, sent_at, attempts, window_start, sends)
          VALUES (?, ?, ?, ?, ?, 0, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET challenge_id = excluded.challenge_id, digest = excluded.digest,
            expires = excluded.expires, sent_at = excluded.sent_at, attempts = 0,
            window_start = excluded.window_start, sends = excluded.sends
        `).run(user.id, challengeId, digest(user.id, code, challengeId), time + validFor, time,
          sameWindow ? row.window_start : time, sameWindow ? row.sends + 1 : 1);
        return { status: 'send' };
      });
      if (result.status !== 'send') return result;
      try {
        await send({ email: user.email, code });
        return { status: 'sent', seconds: cooldown / 1000 };
      } catch {
        // Preserve the send window to avoid a retry storm during a provider outage.
        console.warn(JSON.stringify({ event: 'verification_delivery_failed' }));
        return { status: 'unavailable', seconds: cooldown / 1000 };
      }
    },
    verify(user, code) {
      if (user.email_verified_at) return 'verified';
      if (!send || typeof code !== 'string' || !/^\d{6}$/.test(code)) return 'invalid';
      return transaction(() => {
        const row = sql('SELECT * FROM email_challenges WHERE user_id = ?').get(user.id);
        if (!row || row.expires <= now()) return 'expired';
        if (row.attempts >= maxAttempts) return 'locked';
        const valid = timingSafeEqual(digest(user.id, code, row.challenge_id), row.digest);
        if (!valid) {
          sql('UPDATE email_challenges SET attempts = attempts + 1 WHERE user_id = ?').run(user.id);
          return row.attempts + 1 >= maxAttempts ? 'locked' : 'invalid';
        }
        sql('UPDATE users SET email_verified_at = ? WHERE id = ?')
          .run(new Date(now()).toISOString(), user.id);
        sql('DELETE FROM email_challenges WHERE user_id = ?').run(user.id);
        return 'verified';
      });
    },
    clean(time) {
      sql('DELETE FROM email_challenges WHERE window_start <= ?').run(time - sendWindow);
    },
  };
}
