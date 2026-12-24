import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const tokenHash = value => createHash('sha256').update(value).digest('hex');
const sessionTime = 24 * 60 * 60 * 1000;
const fakeSalt = randomBytes(16);

export function emailAddress(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export const validPassword = (value, min = 10) =>
  typeof value === 'string' && value.length >= min && value.length <= 128;

export function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

export function createAuth({ sql }) {
  const find = email => sql('SELECT * FROM users WHERE email = ?').get(email);
  return {
    find,
    async add(email, password, name, role = 'fan') {
      const salt = randomBytes(16);
      const hash = await derive(password, salt, 64);
      const id = randomUUID();
      const wrote = sql(`
        INSERT INTO users(id, email, name, password_hash, role) VALUES(?, ?, ?, ?, ?)
        ON CONFLICT(email) DO NOTHING
      `).run(id, email, name, salt.toString('hex') + ':' + hash.toString('hex'), role);
      return wrote.changes ? { id, email, name, role } : null;
    },
    async check(email, password) {
      const user = find(email ?? '');
      const [salt, hash] = user ? user.password_hash.split(':').map(value => Buffer.from(value, 'hex')) : [fakeSalt, Buffer.alloc(64)];
      const actual = await derive(password, salt, 64);
      return timingSafeEqual(actual, hash) && user ? user : null;
    },
    issue(user) {
      const token = randomBytes(32).toString('base64url');
      const now = Date.now();
      sql('INSERT INTO sessions(token_hash, user_id, expires) VALUES(?, ?, ?)')
        .run(tokenHash(token), user.id, now + sessionTime);
      return { token, user: publicUser(user) };
    },
    lookup(header) {
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? '')?.[1];
      if (!token) return null;
      return sql(`
        SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
        WHERE sessions.token_hash = ? AND sessions.expires > ?
      `).get(tokenHash(token), Date.now());
    },
    revoke(header) {
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? '')?.[1];
      if (token) sql('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
    },
    clean(now) {
      sql('DELETE FROM sessions WHERE expires <= ?').run(now);
    },
  };
}

export function rateLimit(limit, windowMs) {
  const entries = new Map();
  return {
    take(key, now = Date.now()) {
      const times = (entries.get(key) ?? []).filter(time => now - time < windowMs);
      entries.set(key, times);
      if (times.length >= limit) return Math.max(1, Math.ceil((times[0] + windowMs - now) / 1000));
      times.push(now);
      return 0;
    },
    clean(now) {
      for (const [key, times] of entries) if (now - times.at(-1) >= windowMs) entries.delete(key);
    },
  };
}
