import { openDatabase } from './db.js';

function nowIso() {
  return new Date().toISOString();
}

function toUser(row) {
  return {
    id: Number(row.id),
    email: row.email_display,
    name: row.name,
    isAdmin: Boolean(row.is_admin),
    createdAt: row.created_at,
  };
}

function toChallenge(row) {
  if (!row) return null;
  return {
    challengeHash: row.challenge_hash,
    userId: Number(row.user_id),
    codeHash: row.code_hash,
    codeSalt: row.code_salt,
    expiresAt: Number(row.expires_at),
    attempts: Number(row.attempts),
    createdAt: row.created_at,
  };
}

/**
 * SQLite-backed account and admin-session repository.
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
    adminByEmail: db.prepare('SELECT * FROM users WHERE email = ? AND is_admin = 1'),
    adminById: db.prepare('SELECT * FROM users WHERE id = ? AND is_admin = 1'),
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

    adminBySession: db.prepare(
      `SELECT u.*
       FROM admin_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_admin = 1`,
    ),
    insertAdminSession: db.prepare(
      'INSERT INTO admin_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    ),
    deleteAdminSession: db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?'),
    purgeAdminSessions: db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?'),

    deleteAdminChallengesForUser: db.prepare('DELETE FROM admin_challenges WHERE user_id = ?'),
    insertAdminChallenge: db.prepare(
      `INSERT INTO admin_challenges
       (challenge_hash, user_id, code_hash, code_salt, expires_at, attempts, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    ),
    adminChallengeByHash: db.prepare('SELECT * FROM admin_challenges WHERE challenge_hash = ?'),
    incrementAdminChallengeAttempts: db.prepare(
      'UPDATE admin_challenges SET attempts = attempts + 1 WHERE challenge_hash = ?',
    ),
    adminChallengeAttempts: db.prepare(
      'SELECT attempts FROM admin_challenges WHERE challenge_hash = ?',
    ),
    deleteAdminChallenge: db.prepare('DELETE FROM admin_challenges WHERE challenge_hash = ?'),
    latestAdminChallengeForUser: db.prepare(
      'SELECT created_at FROM admin_challenges WHERE user_id = ? ORDER BY created_at DESC LIMIT 1',
    ),
    purgeAdminChallenges: db.prepare('DELETE FROM admin_challenges WHERE expires_at <= ?'),
  };

  return {
    file,
    database: db,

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

    findAdminCredentials(email) {
      const row = q.adminByEmail.get(String(email));
      if (!row) return null;
      return {
        user: toUser(row),
        passwordHash: row.password_hash,
        passwordSalt: row.password_salt,
      };
    },

    findAdminById(id) {
      const row = q.adminById.get(Number(id));
      return row ? toUser(row) : null;
    },

    createUser({ email, emailDisplay, name, passwordHash, passwordSalt }) {
      const stamp = nowIso();
      const info = q.insertUser.run(email, emailDisplay, name, passwordHash, passwordSalt, stamp);
      return {
        id: Number(info.lastInsertRowid),
        email: emailDisplay,
        name,
        isAdmin: false,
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

    createAdminSession({ tokenHash, userId, expiresAt }) {
      q.insertAdminSession.run(String(tokenHash), userId, nowIso(), expiresAt);
    },

    adminSessionUser(tokenHash) {
      const row = q.adminBySession.get(String(tokenHash), Date.now());
      return row ? toUser(row) : null;
    },

    deleteAdminSession(tokenHash) {
      q.deleteAdminSession.run(String(tokenHash));
    },

    purgeAdminExpired(now = Date.now()) {
      q.purgeAdminSessions.run(now);
      q.purgeAdminChallenges.run(now);
    },

    createAdminChallenge({
      challengeHash,
      userId,
      codeHash,
      codeSalt,
      expiresAt,
    }) {
      q.deleteAdminChallengesForUser.run(userId);
      q.insertAdminChallenge.run(
        String(challengeHash),
        userId,
        String(codeHash),
        String(codeSalt),
        expiresAt,
        nowIso(),
      );
    },

    findAdminChallenge(challengeHash) {
      return toChallenge(q.adminChallengeByHash.get(String(challengeHash)));
    },

    incrementAdminChallengeAttempts(challengeHash) {
      q.incrementAdminChallengeAttempts.run(String(challengeHash));
      const row = q.adminChallengeAttempts.get(String(challengeHash));
      return row ? Number(row.attempts) : 0;
    },

    deleteAdminChallenge(challengeHash) {
      q.deleteAdminChallenge.run(String(challengeHash));
    },

    latestAdminChallengeCreatedAt(userId) {
      const row = q.latestAdminChallengeForUser.get(userId);
      return row ? row.created_at : null;
    },

    close() {
      db.close();
    },
  };
}
