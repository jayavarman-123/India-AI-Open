import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('fan', 'admin')),
      email_verified_at TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS email_challenges (
      user_id TEXT PRIMARY KEY REFERENCES users(id), challenge_id TEXT NOT NULL, digest BLOB NOT NULL,
      expires INTEGER NOT NULL, sent_at INTEGER NOT NULL, attempts INTEGER NOT NULL,
      window_start INTEGER NOT NULL, sends INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS password_reset_challenges (
      user_id TEXT PRIMARY KEY REFERENCES users(id), challenge_id TEXT NOT NULL, digest BLOB NOT NULL,
      expires INTEGER NOT NULL, sent_at INTEGER NOT NULL, attempts INTEGER NOT NULL,
      window_start INTEGER NOT NULL, sends INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS social_identities (
      provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY(provider, subject)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS social_flows (
      state_hash TEXT PRIMARY KEY, binding_hash TEXT NOT NULL, provider TEXT NOT NULL,
      verifier TEXT NOT NULL, nonce TEXT NOT NULL, expires INTEGER NOT NULL, return_path TEXT NOT NULL DEFAULT '/'
    ) STRICT;
    CREATE TABLE IF NOT EXISTS social_handoffs (
      code_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS international_feed (
      source TEXT PRIMARY KEY, fetched_at INTEGER NOT NULL, payload TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS match_archive (
      match_id TEXT NOT NULL, game INTEGER NOT NULL, seq INTEGER NOT NULL,
      finished_at TEXT NOT NULL, scorecard TEXT NOT NULL, PRIMARY KEY(match_id, game)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS balls (
      match_id TEXT NOT NULL, seq INTEGER NOT NULL, innings INTEGER NOT NULL, over INTEGER NOT NULL,
      runs INTEGER NOT NULL, payload TEXT NOT NULL, commentary TEXT NOT NULL,
      commentary_source TEXT NOT NULL, PRIMARY KEY(match_id, seq)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS balls_by_over ON balls(match_id, innings, over);
    CREATE TABLE IF NOT EXISTS generated_commentary (
      version INTEGER NOT NULL, facts TEXT NOT NULL, line TEXT NOT NULL, PRIMARY KEY(version, facts)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS predictions (
      match_id TEXT NOT NULL, innings INTEGER NOT NULL, over INTEGER NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id), bucket INTEGER NOT NULL CHECK(bucket BETWEEN 0 AND 2),
      points INTEGER CHECK(points IN (0, 3, 10)), voided INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(match_id, innings, over, user_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS prediction_rank ON predictions(match_id, user_id) WHERE points IS NOT NULL;
    CREATE TABLE IF NOT EXISTS chat (
      id INTEGER PRIMARY KEY, match_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
      text TEXT NOT NULL, at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS chat_by_match ON chat(match_id, id);
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, endpoint TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id), auth TEXT NOT NULL, p256dh TEXT NOT NULL,
      vapid_key TEXT NOT NULL, expires INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS push_identity (
      id INTEGER PRIMARY KEY CHECK(id = 1), public_key TEXT NOT NULL, private_key TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS push_subscriptions_by_key ON push_subscriptions(vapid_key, user_id);
    CREATE TABLE IF NOT EXISTS innings_summaries (
      match_id TEXT NOT NULL, innings INTEGER NOT NULL, highlights TEXT NOT NULL, source TEXT NOT NULL,
      PRIMARY KEY(match_id, innings)
    ) STRICT;
  `);
  if (!db.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'email_verified_at')) {
    db.exec('ALTER TABLE users ADD COLUMN email_verified_at TEXT');
  }
  if (!db.prepare('PRAGMA table_info(social_flows)').all().some(column => column.name === 'return_path')) {
    db.exec("ALTER TABLE social_flows ADD COLUMN return_path TEXT NOT NULL DEFAULT '/'");
  }
  const statements = new Map();
  const sql = query => {
    if (!statements.has(query)) statements.set(query, db.prepare(query));
    return statements.get(query);
  };
  const readBall = row => row && ({
    ...JSON.parse(row.payload), commentary: row.commentary, commentarySource: row.commentary_source,
  });
  const transaction = work => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  return { db, sql, readBall, transaction };
}
