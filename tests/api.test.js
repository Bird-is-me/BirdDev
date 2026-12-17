import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/index.js';

async function startServer({ dataDir } = {}) {
  const dir = dataDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'birddev-test-')));
  const app = createApp({ dataDir: dir });
  const server = app.listen(0, '0.0.0.0');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const client = () => {
    const jar = new Map();
    const call = async (route, options = {}) => {
      const headers = { 'content-type': 'application/json', ...(options.headers || {}) };
      if (options.cookie) {
        headers.cookie = options.cookie;
      } else if (jar.size) {
        headers.cookie = [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
      }
      const res = await fetch(base + route, { ...options, headers });
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      for (const raw of setCookies) {
        const [pair, ...attrs] = raw.split(';');
        const index = pair.indexOf('=');
        if (index < 0) continue;
        const name = pair.slice(0, index).trim();
        const value = pair.slice(index + 1).trim();
        const expired = value === '' || attrs.some((attr) => /^\s*max-age=0\s*$/i.test(attr));
        if (expired) jar.delete(name);
        else jar.set(name, value);
      }
      return { status: res.status, json, text, headers: res.headers, setCookies };
    };
    return { call, jar };
  };

  const stop = async () => {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    app.locals.store.close();
  };
  return { app, stop, client, dataDir: dir };
}

const account = (overrides = {}) => ({
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  password: 'correct-horse-8',
  ...overrides,
});

const post = (body) => ({ method: 'POST', body: JSON.stringify(body) });

async function signup(call, overrides = {}) {
  return call('/api/auth/signup', post(account(overrides)));
}

test('health is public while library endpoints require a signed-in user', async () => {
  const { stop, client, dataDir } = await startServer();
  const api = client();
  try {
    const health = await api.call('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.status, 'ok');
    assert.equal(health.json.db, 'sqlite');

    const me = await api.call('/api/auth/me');
    assert.equal(me.status, 200);
    assert.deepEqual(me.json, { user: null });

    for (const [route, method] of [
      ['/api/snippets', 'GET'],
      ['/api/stats', 'GET'],
      ['/api/tags', 'GET'],
      ['/api/snippets', 'POST'],
    ]) {
      const res = await api.call(route, { method });
      assert.equal(res.status, 401, `${method} ${route} requires auth`);
      assert.equal(res.json.error.message, 'Sign in to access your library.');
    }

    const files = await fs.readdir(dataDir);
    assert.ok(files.includes('birddev.db'), 'SQLite database file is created');
  } finally {
    await stop();
  }
});

test('signup, login, logout and password security work with SQLite-backed accounts', async () => {
  const { stop, client, dataDir } = await startServer();
  const api = client();
  let userId;
  try {
    const invalid = await api.call(
      '/api/auth/signup',
      post({ name: ' ', email: 'not-an-email', password: 'short' }),
    );
    assert.equal(invalid.status, 400);
    assert.ok(invalid.json.error.fields.name);
    assert.ok(invalid.json.error.fields.email);
    assert.ok(invalid.json.error.fields.password);

    const created = await signup(api.call, {
      name: 'Ada Lovelace',
      email: 'Ada@Example.com',
      password: 'correct-horse-8',
    });
    assert.equal(created.status, 201);
    userId = created.json.user.id;
    assert.equal(created.json.user.name, 'Ada Lovelace');
    assert.equal(created.json.user.email, 'Ada@Example.com');
    assert.ok(created.json.user.createdAt);
    assert.equal(created.json.user.password, undefined);
    assert.equal(created.json.user.passwordHash, undefined);

    const setCookie = created.setCookies.join('\n');
    assert.match(setCookie, /birddev_session=[^;]+/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Path=\//);

    const me = await api.call('/api/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.json.user.id, userId);
    assert.equal(me.json.user.email, 'Ada@Example.com');

    const duplicate = await signup(api.call, {
      name: 'Ada Again',
      email: '  ADA@example.com ',
      password: 'another-secret-9',
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.json.error.message, 'An account with this email already exists.');

    const db = new DatabaseSync(path.join(dataDir, 'birddev.db'));
    const row = db
      .prepare('SELECT email, password_hash, password_salt FROM users WHERE id = ?')
      .get(userId);
    db.close();
    assert.equal(row.email, 'ada@example.com');
    assert.ok(!String(row.password_hash).includes('correct-horse-8'));
    assert.match(row.password_hash, /^[0-9a-f]{128}$/);
    assert.match(row.password_salt, /^[0-9a-f]{32}$/);

    const loggedOut = await api.call('/api/auth/logout', { method: 'POST' });
    assert.equal(loggedOut.status, 204);
    const afterLogout = await api.call('/api/auth/me');
    assert.deepEqual(afterLogout.json, { user: null });
    const denied = await api.call('/api/snippets');
    assert.equal(denied.status, 401);

    const wrongPassword = await api.call(
      '/api/auth/login',
      post({ email: 'ada@example.com', password: 'wrong-password' }),
    );
    assert.equal(wrongPassword.status, 401);
    assert.equal(wrongPassword.json.error.message, 'Invalid email or password.');

    const unknownEmail = await api.call(
      '/api/auth/login',
      post({ email: 'ghost@example.com', password: 'wrong-password' }),
    );
    assert.equal(unknownEmail.status, 401);
    assert.equal(unknownEmail.json.error.message, wrongPassword.json.error.message);

    const login = await api.call(
      '/api/auth/login',
      post({ email: '  ADA@Example.com ', password: 'correct-horse-8' }),
    );
    assert.equal(login.status, 200);
    assert.equal(login.json.user.id, userId);
    assert.equal(login.json.user.email, 'Ada@Example.com');
    assert.match(login.setCookies.join('\n'), /HttpOnly/i);

    const meAgain = await api.call('/api/auth/me');
    assert.equal(meAgain.json.user.id, userId);
  } finally {
    await stop();
  }
});

test('snippets persist in SQLite and are isolated per user across restarts', async () => {
  const { stop, client, dataDir } = await startServer();
  const ada = client();
  const grace = client();
  let snippetId;

  try {
    const adaSignup = await signup(ada.call, { name: 'Ada', email: 'ada@example.com' });
    assert.equal(adaSignup.status, 201);
    const graceSignup = await signup(grace.call, {
      name: 'Grace',
      email: 'grace@example.com',
      password: 'compiler-1952',
    });
    assert.equal(graceSignup.status, 201);

    const created = await ada.call(
      '/api/snippets',
      post({
        title: '  Trim helper ',
        language: 'JavaScript',
        tags: 'Utils, async, utils',
        code: 'export const trim = (s) => s.trim();',
        description: 'Strips whitespace.',
      }),
    );
    assert.equal(created.status, 201);
    const snippet = created.json.snippet;
    snippetId = snippet.id;
    assert.equal(snippet.title, 'Trim helper');
    assert.equal(snippet.language, 'javascript');
    assert.deepEqual(snippet.tags, ['utils', 'async']);

    const fetched = await ada.call(`/api/snippets/${snippetId}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.snippet.code, 'export const trim = (s) => s.trim();');

    const updated = await ada.call(`/api/snippets/${snippetId}`, {
      method: 'PUT',
      body: JSON.stringify({ title: 'Trim helper v2', tags: ['utils', 'text'] }),
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.snippet.title, 'Trim helper v2');
    assert.equal(updated.json.snippet.code, 'export const trim = (s) => s.trim();');

    const search = await ada.call('/api/snippets?q=trim%20helper');
    assert.equal(search.json.snippets.length, 1);

    const byTag = await ada.call('/api/snippets?tag=text');
    assert.equal(byTag.json.snippets.length, 1);
    assert.ok(byTag.json.snippets.every((item) => item.tags.includes('text')));

    const byLanguage = await ada.call('/api/snippets?language=javascript');
    assert.equal(byLanguage.json.snippets.length, 1);

    const stats = await ada.call('/api/stats');
    assert.deepEqual(stats.json, { snippets: 1, languages: 1, tags: 2 });

    const tags = await ada.call('/api/tags');
    assert.ok(tags.json.tags.some((tag) => tag.name === 'utils' && tag.count === 1));

    // Second user sees an empty library and cannot read, edit or delete Ada's snippet.
    const graceList = await grace.call('/api/snippets');
    assert.equal(graceList.status, 200);
    assert.deepEqual(graceList.json.snippets, []);
    const graceStats = await grace.call('/api/stats');
    assert.deepEqual(graceStats.json, { snippets: 0, languages: 0, tags: 0 });
    const graceTags = await grace.call('/api/tags');
    assert.deepEqual(graceTags.json.tags, []);
    assert.equal((await grace.call(`/api/snippets/${snippetId}`)).status, 404);
    assert.equal(
      (
        await grace.call(`/api/snippets/${snippetId}`, {
          method: 'PUT',
          body: JSON.stringify({ title: 'Stolen' }),
        })
      ).status,
      404,
    );
    assert.equal(
      (await grace.call(`/api/snippets/${snippetId}`, { method: 'DELETE' })).status,
      404,
    );
    const stillThere = await ada.call(`/api/snippets/${snippetId}`);
    assert.equal(stillThere.status, 200);
    assert.equal(stillThere.json.snippet.title, 'Trim helper v2');

    const header = await fs.readFile(path.join(dataDir, 'birddev.db'));
    assert.equal(header.subarray(0, 16).toString('latin1'), 'SQLite format 3\u0000');
  } finally {
    await stop();
  }

  // Restart the server against the same data directory: snippets and accounts come from SQLite.
  const reopened = await startServer({ dataDir });
  const ada2 = reopened.client();
  const grace2 = reopened.client();
  try {
    const loginAda = await ada2.call(
      '/api/auth/login',
      post({ email: 'ada@example.com', password: 'correct-horse-8' }),
    );
    assert.equal(loginAda.status, 200);
    const loginGrace = await grace2.call(
      '/api/auth/login',
      post({ email: 'grace@example.com', password: 'compiler-1952' }),
    );
    assert.equal(loginGrace.status, 200);

    const persisted = await ada2.call(`/api/snippets/${snippetId}`);
    assert.equal(persisted.status, 200);
    assert.equal(persisted.json.snippet.title, 'Trim helper v2');
    assert.deepEqual(persisted.json.snippet.tags, ['text', 'utils']);

    assert.equal((await grace2.call(`/api/snippets/${snippetId}`)).status, 404);

    const removed = await ada2.call(`/api/snippets/${snippetId}`, { method: 'DELETE' });
    assert.equal(removed.status, 204);
    assert.equal((await ada2.call(`/api/snippets/${snippetId}`)).status, 404);
    const emptyList = await ada2.call('/api/snippets');
    assert.deepEqual(emptyList.json.snippets, []);
  } finally {
    await reopened.stop();
  }
});

test('rejects invalid payloads and unknown routes with JSON errors', async () => {
  const { stop, client } = await startServer();
  const api = client();
  try {
    const signedUp = await signup(api.call);
    assert.equal(signedUp.status, 201);

    const missing = await api.call('/api/snippets', post({ title: '   ', code: '' }));
    assert.equal(missing.status, 400);
    assert.ok(missing.json.error.fields.title);
    assert.ok(missing.json.error.fields.code);

    const badUpdate = await api.call('/api/snippets/does-not-exist', {
      method: 'PUT',
      body: JSON.stringify({ title: 'x' }),
    });
    assert.equal(badUpdate.status, 404);

    const unknown = await api.call('/api/nope');
    assert.equal(unknown.status, 404);
    assert.ok(unknown.json.error.message);

    const malformed = await api.call('/api/snippets', {
      method: 'POST',
      body: '{"title": "broken"',
    });
    assert.equal(malformed.status, 400);
    assert.ok(malformed.json.error.message);

    const langTooLong = await api.call(
      '/api/snippets',
      post({ title: 'Long lang', code: 'x', language: 'a'.repeat(80) }),
    );
    assert.equal(langTooLong.status, 201);
    assert.equal(langTooLong.json.snippet.language.length, 30);

    const badLogin = await client().call(
      '/api/auth/login',
      post({ email: 'bad', password: '' }),
    );
    assert.equal(badLogin.status, 400);
    assert.ok(badLogin.json.error.fields.email);
    assert.ok(badLogin.json.error.fields.password);

    const longName = await signup(client().call, {
      name: 'a'.repeat(41),
      email: 'other@example.com',
    });
    assert.equal(longName.status, 400);
    assert.ok(longName.json.error.fields.name);
  } finally {
    await stop();
  }
});

test('migrates an existing version 1 database without failing', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'birddev-v1-'));
  const legacy = new DatabaseSync(path.join(dir, 'birddev.db'));
  legacy.exec(`
    CREATE TABLE snippets (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT 'text',
      code TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE snippet_tags (
      snippet_id TEXT NOT NULL REFERENCES snippets(id) ON DELETE CASCADE,
      tag TEXT NOT NULL,
      PRIMARY KEY (snippet_id, tag)
    );
    PRAGMA user_version = 1;
  `);
  legacy
    .prepare(
      `INSERT INTO snippets (id, title, description, language, code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run('legacy-1', 'Legacy snippet', '', 'text', 'old code', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  legacy.close();

  const { stop, client } = await startServer({ dataDir: dir });
  const api = client();
  try {
    const health = await api.call('/api/health');
    assert.equal(health.status, 200);

    const created = await signup(api.call, { email: 'migrated@example.com' });
    assert.equal(created.status, 201);

    const list = await api.call('/api/snippets');
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.snippets, [], 'legacy rows are not exposed to new accounts');
    assert.equal((await api.call('/api/snippets/legacy-1')).status, 404);

    const fresh = await api.call('/api/snippets', post({ title: 'New', code: 'const x = 1;' }));
    assert.equal(fresh.status, 201);
    assert.equal((await api.call('/api/snippets')).json.snippets.length, 1);
  } finally {
    await stop();
  }
});
