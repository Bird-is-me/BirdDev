import { randomUUID } from 'node:crypto';
import { openDatabase } from './db.js';

const MAX_ITEMS = 500;

function nowIso() {
  return new Date().toISOString();
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function toSnippet(row, tags) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    language: row.language,
    tags,
    code: row.code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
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
 * SQLite-backed snippet and account repository. All reads and writes go
 * through SQL queries against the users, sessions, snippets and snippet_tags
 * tables.
 */
export function createStore({ dataDir }) {
  const { db, file } = openDatabase({ dataDir });

  const q = {
    countUserSnippets: db.prepare('SELECT COUNT(*) AS n FROM snippets WHERE user_id = ?'),
    getSnippet: db.prepare('SELECT * FROM snippets WHERE id = ? AND user_id = ?'),
    tagsFor: db.prepare(
      'SELECT tag FROM snippet_tags WHERE snippet_id = ? ORDER BY tag ASC',
    ),
    insertSnippet: db.prepare(
      `INSERT INTO snippets (id, user_id, title, description, language, code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    insertTag: db.prepare('INSERT INTO snippet_tags (snippet_id, tag) VALUES (?, ?)'),
    updateSnippet: db.prepare(
      `UPDATE snippets
       SET title = ?, description = ?, language = ?, code = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ),
    deleteTags: db.prepare('DELETE FROM snippet_tags WHERE snippet_id = ?'),
    deleteSnippet: db.prepare('DELETE FROM snippets WHERE id = ? AND user_id = ?'),
    allTags: db.prepare(
      `SELECT t.tag AS name, COUNT(*) AS count
       FROM snippet_tags t
       JOIN snippets s ON s.id = t.snippet_id
       WHERE s.user_id = ?
       GROUP BY t.tag
       ORDER BY count DESC, name ASC`,
    ),
    stats: db.prepare(
      `SELECT
         (SELECT COUNT(*) FROM snippets WHERE user_id = ?) AS snippets,
         (SELECT COUNT(DISTINCT language) FROM snippets WHERE user_id = ?) AS languages,
         (SELECT COUNT(DISTINCT t.tag) FROM snippet_tags t
           JOIN snippets s ON s.id = t.snippet_id
          WHERE s.user_id = ?) AS tags`,
    ),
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

  function tagsFor(id) {
    return q.tagsFor.all(id).map((row) => row.tag);
  }

  function getSnippet(userId, id) {
    const row = q.getSnippet.get(String(id), userId);
    if (!row) return null;
    return toSnippet(row, tagsFor(row.id));
  }

  function inTransaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  return {
    file,

    list(userId, { q: query = '', tag = '', language = '' } = {}) {
      const needle = String(query ?? '').trim().toLowerCase();
      const tagNeedle = String(tag ?? '').trim().toLowerCase();
      const langNeedle = String(language ?? '').trim().toLowerCase();
      const where = ['s.user_id = ?'];
      const params = [userId];

      if (tagNeedle) {
        where.push('EXISTS (SELECT 1 FROM snippet_tags t WHERE t.snippet_id = s.id AND t.tag = ?)');
        params.push(tagNeedle);
      }
      if (langNeedle) {
        where.push('s.language = ?');
        params.push(langNeedle);
      }
      if (needle) {
        const like = `%${escapeLike(needle)}%`;
        where.push(
          `(lower(s.title) LIKE ? ESCAPE '\\'
            OR lower(s.description) LIKE ? ESCAPE '\\'
            OR lower(s.code) LIKE ? ESCAPE '\\'
            OR EXISTS (
              SELECT 1 FROM snippet_tags t
              WHERE t.snippet_id = s.id AND t.tag LIKE ? ESCAPE '\\'
            ))`,
        );
        params.push(like, like, like, like);
      }

      const sql = `SELECT s.* FROM snippets s
        WHERE ${where.join(' AND ')}
        ORDER BY s.updated_at DESC, s.rowid DESC
        LIMIT ?`;
      params.push(MAX_ITEMS);
      return db
        .prepare(sql)
        .all(...params)
        .map((row) => toSnippet(row, tagsFor(row.id)));
    },

    tags(userId) {
      return q.allTags.all(userId).map((row) => ({ name: row.name, count: Number(row.count) }));
    },

    get(userId, id) {
      return getSnippet(userId, id);
    },

    create(userId, input) {
      const { n } = q.countUserSnippets.get(userId);
      if (Number(n) >= MAX_ITEMS) {
        const err = new Error(`Snippet limit reached (${MAX_ITEMS}). Delete a snippet to add more.`);
        err.status = 409;
        throw err;
      }
      const stamp = nowIso();
      const item = {
        id: randomUUID(),
        title: input.title,
        description: input.description ?? '',
        language: input.language ?? 'text',
        tags: input.tags ?? [],
        code: input.code,
        createdAt: stamp,
        updatedAt: stamp,
      };
      inTransaction(() => {
        q.insertSnippet.run(
          item.id,
          userId,
          item.title,
          item.description,
          item.language,
          item.code,
          stamp,
          stamp,
        );
        for (const tag of item.tags) q.insertTag.run(item.id, tag);
      });
      return item;
    },

    update(userId, id, input) {
      const existing = getSnippet(userId, id);
      if (!existing) return null;
      const next = {
        title: input.title ?? existing.title,
        description: input.description ?? existing.description,
        language: input.language ?? existing.language,
        tags: input.tags ?? existing.tags,
        code: input.code ?? existing.code,
      };
      const stamp = nowIso();
      inTransaction(() => {
        q.updateSnippet.run(
          next.title,
          next.description,
          next.language,
          next.code,
          stamp,
          existing.id,
          userId,
        );
        q.deleteTags.run(existing.id);
        for (const tag of next.tags) q.insertTag.run(existing.id, tag);
      });
      return { ...existing, ...next, id: existing.id, updatedAt: stamp };
    },

    remove(userId, id) {
      let removed = false;
      inTransaction(() => {
        const info = q.deleteSnippet.run(String(id), userId);
        removed = Number(info.changes) > 0;
      });
      return removed;
    },

    stats(userId) {
      const row = q.stats.get(userId, userId, userId);
      return {
        snippets: Number(row.snippets),
        languages: Number(row.languages),
        tags: Number(row.tags),
      };
    },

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
