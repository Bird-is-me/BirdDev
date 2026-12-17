import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_VERSION = 4;

export const ADMIN_EMAIL = 'birdlapenguin@gmail.com';

// The administrator credential is seeded as a scrypt hash; only the hash and
// fixed seed salt are stored in source. Change it by updating this seed once.
const ADMIN_SEED = {
  name: 'Administrator',
  passwordSalt: 'birddev-admin-seed-salt',
  passwordHash:
    '259e84faa155289c141c2e2af37ca5b120dc58822d500c65ecca6d4e37f605e42a3c5e2e71bf2fd9f7f5a1b72458e3ef76ab93a0231d66fbe67005e639dd69a6',
};

const CORE_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  email_display TEXT NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
`;

const ADMIN_SCHEMA = `
CREATE TABLE IF NOT EXISTS admin_challenges (
  challenge_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  code_salt TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_challenges_user_id ON admin_challenges(user_id);
CREATE INDEX IF NOT EXISTS idx_admin_challenges_expires_at ON admin_challenges(expires_at);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_user_id ON admin_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at ON admin_sessions(expires_at);
`;

const LEGACY_TABLE_DROPS = [
  'DROP TABLE IF EXISTS snippet_tags',
  'DROP TABLE IF EXISTS snippets',
];

function migrate(db, fromVersion) {
  if (fromVersion < 3) {
    db.exec(CORE_SCHEMA);
    for (const statement of LEGACY_TABLE_DROPS) db.exec(statement);
  } else if (fromVersion < 4) {
    const columns = db.prepare('PRAGMA table_info(users)').all();
    if (!columns.some((column) => column.name === 'is_admin')) {
      db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
    }
  }
  db.exec(ADMIN_SCHEMA);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

function seedAdmin(db) {
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(ADMIN_EMAIL);
  if (existing) {
    db.prepare(
      `UPDATE users
       SET email_display = ?, name = ?, password_hash = ?, password_salt = ?, is_admin = 1
       WHERE id = ?`,
    ).run(ADMIN_EMAIL, ADMIN_SEED.name, ADMIN_SEED.passwordHash, ADMIN_SEED.passwordSalt, existing.id);
    // Never allow the administrator account to hold a normal dashboard session.
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
    return Number(existing.id);
  }

  const info = db
    .prepare(
      `INSERT INTO users (email, email_display, name, password_hash, password_salt, is_admin, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
    )
    .run(
      ADMIN_EMAIL,
      ADMIN_EMAIL,
      ADMIN_SEED.name,
      ADMIN_SEED.passwordHash,
      ADMIN_SEED.passwordSalt,
      new Date().toISOString(),
    );
  return Number(info.lastInsertRowid);
}

/**
 * Open (or create) the SQLite database used by the BirdDev backend.
 * The database file lives inside dataDir so accounts survive process restarts.
 */
export function openDatabase({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'birddev.db');
  const db = new DatabaseSync(file);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (Number(version) < SCHEMA_VERSION) {
    db.exec('BEGIN');
    try {
      migrate(db, Number(version));
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      db.close();
      throw err;
    }
  }

  seedAdmin(db);
  return { db, file };
}
