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

/**
 * SQLite-backed snippet repository. All reads and writes go through SQL
 * queries against the `snippets` and `snippet_tags` tables.
 */
export function createStore({ dataDir }) {
  const { db, file } = openDatabase({ dataDir });

  const q = {
    count: db.prepare('SELECT COUNT(*) AS n FROM snippets'),
    getSnippet: db.prepare('SELECT * FROM snippets WHERE id = ?'),
    tagsFor: db.prepare('SELECT tag FROM snippet_tags WHERE snippet_id = ? ORDER BY tag ASC'),
    insertSnippet: db.prepare(
      `INSERT INTO snippets (id, title, description, language, code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ),
    insertTag: db.prepare('INSERT INTO snippet_tags (snippet_id, tag) VALUES (?, ?)'),
    updateSnippet: db.prepare(
      `UPDATE snippets
       SET title = ?, description = ?, language = ?, code = ?, updated_at = ?
       WHERE id = ?`,
    ),
    deleteTags: db.prepare('DELETE FROM snippet_tags WHERE snippet_id = ?'),
    deleteSnippet: db.prepare('DELETE FROM snippets WHERE id = ?'),
    allTags: db.prepare(
      `SELECT tag AS name, COUNT(*) AS count
       FROM snippet_tags
       GROUP BY tag
       ORDER BY count DESC, name ASC`,
    ),
    stats: db.prepare(
      `SELECT
         (SELECT COUNT(*) FROM snippets) AS snippets,
         (SELECT COUNT(DISTINCT language) FROM snippets) AS languages,
         (SELECT COUNT(DISTINCT tag) FROM snippet_tags) AS tags`,
    ),
    ping: db.prepare('SELECT 1 AS ok'),
  };

  function tagsFor(id) {
    return q.tagsFor.all(id).map((row) => row.tag);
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

    list({ q: query = '', tag = '', language = '' } = {}) {
      const needle = String(query ?? '').trim().toLowerCase();
      const tagNeedle = String(tag ?? '').trim().toLowerCase();
      const langNeedle = String(language ?? '').trim().toLowerCase();
      const where = [];
      const params = [];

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
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY s.updated_at DESC, s.rowid DESC
        LIMIT ?`;
      params.push(MAX_ITEMS);
      return db
        .prepare(sql)
        .all(...params)
        .map((row) => toSnippet(row, tagsFor(row.id)));
    },

    tags() {
      return q.allTags.all().map((row) => ({ name: row.name, count: Number(row.count) }));
    },

    get(id) {
      const row = q.getSnippet.get(String(id));
      if (!row) return null;
      return toSnippet(row, tagsFor(row.id));
    },

    create(input) {
      const { n } = q.count.get();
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

    update(id, input) {
      const existing = this.get(id);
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
        q.updateSnippet.run(next.title, next.description, next.language, next.code, stamp, existing.id);
        q.deleteTags.run(existing.id);
        for (const tag of next.tags) q.insertTag.run(existing.id, tag);
      });
      return { ...existing, ...next, id: existing.id, updatedAt: stamp };
    },

    remove(id) {
      let removed = false;
      inTransaction(() => {
        const info = q.deleteSnippet.run(String(id));
        removed = Number(info.changes) > 0;
      });
      return removed;
    },

    stats() {
      const row = q.stats.get();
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

    close() {
      db.close();
    },
  };
}
