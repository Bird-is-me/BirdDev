import { openDatabase } from './db.js';

function nowIso() {
  return new Date().toISOString();
}

function toUser(row) {
  return {
    id: Number(row.id),
    email: row.email_display,
    name: row.name,
    createdAt: row.created_at,
  };
}

/**
 * SQLite-backed account repository. All reads and writes go through SQL
 * queries against the users and sessions tables.
 */
export function createStore({ dataDir }) {
  const { db, file } = openDatabase({ dataDir });

  const q = {
    ping: db.prepare('SELECT 1 AS ok'),
    insertUser: db.prepare(
      `INSERT INTO users (email, email_display, name, password_hash, password_salt, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ),
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    userBySession: db.prepare(
      `SELECT u.*
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    ),
    insertSession: db.prepare(
      'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    ),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  };

  return {
    file,

    ping() {
      q.ping.get();
      return true;
    },

    findUserCredentials(email) {
      const row = q.userByEmail.get(String(email));
      if (!row) return null;
      return {
        user: toUser(row),
        passwordHash: row.password_hash,
        passwordSalt: row.password_salt,
      };
    },

    createUser({ email, emailDisplay, name, passwordHash, passwordSalt }) {
      const stamp = nowIso();
      const info = q.insertUser.run(email, emailDisplay, name, passwordHash, passwordSalt, stamp);
      return {
        id: Number(info.lastInsertRowid),
        email: emailDisplay,
        name,
        createdAt: stamp,
      };
    },

    createSession({ tokenHash, userId, expiresAt }) {
      q.insertSession.run(String(tokenHash), userId, nowIso(), expiresAt);
    },

    sessionUser(tokenHash) {
      const row = q.userBySession.get(String(tokenHash), Date.now());
      return row ? toUser(row) : null;
    },

    deleteSession(tokenHash) {
      q.deleteSession.run(String(tokenHash));
    },

    purgeExpiredSessions(now = Date.now()) {
      q.purgeSessions.run(now);
    },

    close() {
      db.close();
    },
  };
}
