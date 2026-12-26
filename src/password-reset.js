import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { hashPassword } from './auth.js';

const lifetime = 10 * 60_000;
const sendWindow = 60 * 60_000;
const cooldown = 60_000;
const maxSends = 5;
const maxAttempts = 5;

export function createPasswordReset({ sql, transaction }, auth, { send, secret, now = Date.now } = {}) {
  const key = secret || randomBytes(32);
  const digest = (userId, challengeId, code) => createHmac('sha256', key)
    .update('password-reset:' + userId + ':' + challengeId + ':' + code).digest();
  const read = userId => sql('SELECT * FROM password_reset_challenges WHERE user_id = ?').get(userId);
  let inFlight = 0;

  return {
    enabled: Boolean(send),
    async issue(email) {
      if (!send || inFlight >= 8) return;
      const user = auth.find(email);
      if (!user) return;
      const time = now();
      const id = randomBytes(16).toString('hex');
      const code = String(randomInt(100_000_000)).padStart(8, '0');
      const reserved = transaction(() => {
        const previous = read(user.id);
        const sameWindow = previous && time - previous.window_start < sendWindow;
        if ((previous && time - previous.sent_at < cooldown) || (sameWindow && previous.sends >= maxSends)) return false;
        sql(`INSERT INTO password_reset_challenges(user_id, challenge_id, digest, expires, sent_at, attempts, window_start, sends)
          VALUES (?, ?, ?, ?, ?, 0, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET challenge_id = excluded.challenge_id, digest = excluded.digest,
            expires = excluded.expires, sent_at = excluded.sent_at, attempts = 0,
            window_start = excluded.window_start, sends = excluded.sends`)
          .run(user.id, id, digest(user.id, id, code), time + lifetime, time,
            sameWindow ? previous.window_start : time, sameWindow ? previous.sends + 1 : 1);
        return true;
      });
      if (!reserved) return;
      inFlight++;
      try {
        await send({ email: user.email, code, purpose: 'password-reset' });
      } catch {
        sql('UPDATE password_reset_challenges SET expires = 0 WHERE user_id = ? AND challenge_id = ?')
          .run(user.id, id);
        console.warn(JSON.stringify({ event: 'password_reset_delivery_failed' }));
      } finally {
        inFlight--;
      }
    },
    async reset(email, code, password) {
      const user = auth.find(email);
      const row = user && read(user.id);
      if (!send || !row || row.expires <= now() || row.attempts >= maxAttempts) return false;
      if (!timingSafeEqual(digest(user.id, row.challenge_id, code), row.digest)) {
        sql('UPDATE password_reset_challenges SET attempts = attempts + 1 WHERE user_id = ? AND challenge_id = ?')
          .run(user.id, row.challenge_id);
        return false;
      }
      const hash = await hashPassword(password);
      return transaction(() => {
        const time = now();
        const consumed = sql(`UPDATE password_reset_challenges SET expires = 0 WHERE user_id = ?
          AND challenge_id = ? AND expires > ? AND attempts < ?`).run(user.id, row.challenge_id, time, maxAttempts);
        if (!consumed.changes) return false;
        sql('UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?')
          .run(hash, new Date(time).toISOString(), user.id);
        sql('DELETE FROM sessions WHERE user_id = ?').run(user.id);
        sql('DELETE FROM email_challenges WHERE user_id = ?').run(user.id);
        sql('DELETE FROM social_handoffs WHERE user_id = ?').run(user.id);
        return true;
      });
    },
    clean(time) {
      sql('DELETE FROM password_reset_challenges WHERE window_start <= ? AND expires <= ?').run(time - sendWindow, time);
    },
  };
}
