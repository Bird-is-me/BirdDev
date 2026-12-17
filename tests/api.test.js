import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/index.js';
import { hashPassword } from '../server/auth.js';

async function startServer(dataDir) {
  const app = createApp({ dataDir });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let closed = false;
  return {
    base,
    store: app.locals.store,
    async stop() {
      if (closed) return;
      closed = true;
      await new Promise((resolve) => server.close(resolve));
      app.locals.store.close();
    },
  };
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'birddev-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function serverFor(t, dataDir) {
  const srv = await startServer(dataDir);
  t.after(() => srv.stop());
  return srv;
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookie = null;
  }

  updateCookies(setCookies) {
    for (const header of setCookies) {
      const pair = header.split(';')[0].trim();
      const eq = pair.indexOf('=');
      if (eq === -1) continue;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (name === 'birddev_session') this.cookie = value ? `${name}=${value}` : null;
    }
  }

  async call(pathname, { method = 'GET', body, rawBody, headers = {} } = {}) {
    const reqHeaders = { ...headers };
    if (this.cookie) reqHeaders.cookie = this.cookie;
    let payload;
    if (rawBody !== undefined) {
      payload = rawBody;
      reqHeaders['content-type'] ??= 'application/json';
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      reqHeaders['content-type'] = 'application/json';
    }
    const res = await fetch(`${this.base}${pathname}`, { method, headers: reqHeaders, body: payload });
    const setCookies = res.headers.getSetCookie?.() ?? [];
    this.updateCookies(setCookies);
    const text = await res.text();
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { status: res.status, json, setCookies, headers: res.headers };
  }

  signup(name, email, password) {
    return this.call('/api/auth/signup', { method: 'POST', body: { name, email, password } });
  }

  login(email, password) {
    return this.call('/api/auth/login', { method: 'POST', body: { email, password } });
  }
}

function readTables(file) {
  const db = new DatabaseSync(file);
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name);
  const version = db.prepare('PRAGMA user_version').get().user_version;
  db.close();
  return { tables, version: Number(version) };
}

function createLegacyV2Database(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      email_display TEXT NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE snippets (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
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
    CREATE INDEX idx_snippets_user_id ON snippets(user_id);
    CREATE INDEX idx_snippet_tags_tag ON snippet_tags(tag);
    PRAGMA user_version = 2;
  `);
  const { hash, salt } = hashPassword('legacy-pass-9');
  db.prepare(
    `INSERT INTO users (id, email, email_display, name, password_hash, password_salt, created_at)
     VALUES (7, ?, ?, ?, ?, ?, ?)`,
  ).run('legacy@example.com', 'Legacy@Example.com', 'Legacy User', hash, salt, '2025-01-05T00:00:00.000Z');
  db.prepare(
    `INSERT INTO snippets (id, user_id, title, description, language, code, created_at, updated_at)
     VALUES ('s1', 7, 'Old snippet', 'Legacy row', 'javascript', 'console.log(1)', ?, ?)`,
  ).run('2025-02-01T00:00:00.000Z', '2025-02-01T00:00:00.000Z');
  db.prepare("INSERT INTO snippet_tags (snippet_id, tag) VALUES ('s1', 'legacy')").run();
  db.close();
}

test('health is public while dashboard requires auth and snippet routes are gone', async (t) => {
  const dir = tempDir(t);
  const srv = await serverFor(t, dir);
  const anon = new Client(srv.base);

  const health = await anon.call('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.status, 'ok');
  assert.equal(health.json.db, 'sqlite');

  const me = await anon.call('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.user, null);

  const denied = await anon.call('/api/dashboard');
  assert.equal(denied.status, 401);
  assert.equal(denied.json.error.message, 'Sign in to access your dashboard.');

  for (const [method, pathname] of [
    ['GET', '/api/snippets'],
    ['POST', '/api/snippets'],
    ['GET', '/api/snippets/s1'],
    ['PUT', '/api/snippets/s1'],
    ['DELETE', '/api/snippets/s1'],
    ['GET', '/api/stats'],
    ['GET', '/api/tags'],
  ]) {
    const res = await anon.call(pathname, { method });
    assert.equal(res.status, 404, `${method} ${pathname} should be removed`);
    assert.equal(res.json.error.message, 'Unknown API route.');
  }

  const { tables, version } = readTables(srv.store.file);
  assert.equal(version, 3);
  assert.ok(tables.includes('users'));
  assert.ok(tables.includes('sessions'));
  assert.ok(!tables.includes('snippets'));
  assert.ok(!tables.includes('snippet_tags'));
});

test('signup, secure session cookies, logout, login and dashboard summary', async (t) => {
  const dir = tempDir(t);
  const srv = await serverFor(t, dir);
  const api = new Client(srv.base);

  const signup = await api.signup('Ada Lovelace', 'Ada@Example.com', 'correct-horse-42');
  assert.equal(signup.status, 201);
  assert.equal(signup.json.user.email, 'ada@example.com');
  assert.equal(signup.json.user.name, 'Ada Lovelace');
  const userId = signup.json.user.id;
  assert.equal(typeof userId, 'number');
  assert.ok(signup.json.user.createdAt);
  assert.ok(!('passwordHash' in signup.json.user));
  assert.ok(!('passwordSalt' in signup.json.user));

  const cookieHeader = signup.setCookies.join('\n');
  assert.match(cookieHeader, /^birddev_session=/m);
  assert.match(cookieHeader, /HttpOnly/i);
  assert.match(cookieHeader, /SameSite=Lax/i);
  assert.match(cookieHeader, /Max-Age=2592000/i);
  assert.match(cookieHeader, /Path=\//i);
  assert.ok(api.cookie?.startsWith('birddev_session='));

  const me = await api.call('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.user.id, userId);

  const db = new DatabaseSync(srv.store.file);
  const stored = db
    .prepare('SELECT password_hash, password_salt FROM users WHERE email = ?')
    .get('ada@example.com');
  db.close();
  assert.ok(stored.password_hash.length >= 32);
  assert.ok(stored.password_salt.length >= 16);
  assert.notEqual(stored.password_hash, 'correct-horse-42');
  assert.notEqual(stored.password_salt, 'correct-horse-42');

  const dashboard = await api.call('/api/dashboard');
  assert.equal(dashboard.status, 200);
  const summary = dashboard.json.dashboard;
  assert.equal(summary.user.id, userId);
  assert.equal(summary.user.email, 'ada@example.com');
  assert.deepEqual(Object.keys(summary.stats).sort(), ['accountStatus', 'daysActive', 'memberSince']);
  assert.equal(summary.stats.daysActive, 1);
  assert.equal(summary.stats.accountStatus, 'Active');
  assert.equal(summary.stats.memberSince, signup.json.user.createdAt);
  assert.deepEqual(Object.keys(summary.system).sort(), ['apiStatus', 'database', 'serverTime']);
  assert.equal(summary.system.apiStatus, 'Online');
  assert.equal(summary.system.database, 'SQLite');
  assert.ok(!Number.isNaN(Date.parse(summary.system.serverTime)));
  assert.ok(!JSON.stringify(summary).includes('correct-horse-42'));

  const logout = await api.call('/api/auth/logout', { method: 'POST' });
  assert.equal(logout.status, 204);
  assert.equal(api.cookie, null);
  assert.match(logout.setCookies.join('\n'), /Max-Age=0/i);

  const afterLogout = await api.call('/api/auth/me');
  assert.equal(afterLogout.json.user, null);
  const dashboardAfterLogout = await api.call('/api/dashboard');
  assert.equal(dashboardAfterLogout.status, 401);

  const wrongPassword = await api.login('ada@example.com', 'wrong-password-1');
  assert.equal(wrongPassword.status, 401);
  assert.equal(wrongPassword.json.error.message, 'Invalid email or password.');

  const login = await api.login('ADA@example.com', 'correct-horse-42');
  assert.equal(login.status, 200);
  assert.equal(login.json.user.id, userId);
  assert.equal(login.json.user.email, 'ada@example.com');
  assert.ok(login.setCookies.join('\n').includes('birddev_session='));

  const dashboardAgain = await api.call('/api/dashboard');
  assert.equal(dashboardAgain.status, 200);
  assert.equal(dashboardAgain.json.dashboard.user.id, userId);
});

test('dashboard stays per-user and accounts plus sessions survive a server restart', async (t) => {
  const dir = tempDir(t);
  const first = await startServer(dir);

  const ada = new Client(first.base);
  const grace = new Client(first.base);
  const adaSignup = await ada.signup('Ada Lovelace', 'ada@example.com', 'ada-password-1');
  const graceSignup = await grace.signup('Grace Hopper', 'grace@example.com', 'grace-password-1');
  assert.equal(adaSignup.status, 201);
  assert.equal(graceSignup.status, 201);
  assert.notEqual(adaSignup.json.user.id, graceSignup.json.user.id);
  const adaCookie = ada.cookie;
  const adaId = adaSignup.json.user.id;
  const graceId = graceSignup.json.user.id;

  const adaDash = await ada.call('/api/dashboard');
  const graceDash = await grace.call('/api/dashboard');
  assert.equal(adaDash.json.dashboard.user.id, adaId);
  assert.equal(adaDash.json.dashboard.user.name, 'Ada Lovelace');
  assert.equal(graceDash.json.dashboard.user.id, graceId);
  assert.equal(graceDash.json.dashboard.user.name, 'Grace Hopper');

  await first.stop();
  const second = await serverFor(t, dir);

  const anon = new Client(second.base);
  assert.equal((await anon.call('/api/auth/me')).json.user, null);
  assert.equal((await anon.call('/api/dashboard')).status, 401);

  const persistedSession = new Client(second.base);
  persistedSession.cookie = adaCookie;
  const meAfterRestart = await persistedSession.call('/api/auth/me');
  assert.equal(meAfterRestart.json.user.id, adaId);

  const adaReopened = new Client(second.base);
  const login = await adaReopened.login('ada@example.com', 'ada-password-1');
  assert.equal(login.status, 200);
  assert.equal(login.json.user.id, adaId);
  const reopenedDash = await adaReopened.call('/api/dashboard');
  assert.equal(reopenedDash.status, 200);
  assert.equal(reopenedDash.json.dashboard.user.id, adaId);
});

test('invalid auth payloads, duplicates and unknown routes return clean errors', async (t) => {
  const dir = tempDir(t);
  const srv = await serverFor(t, dir);
  const api = new Client(srv.base);

  const signedUp = await api.signup('Ada Lovelace', 'ada@example.com', 'correct-horse-42');
  assert.equal(signedUp.status, 201);

  const duplicate = await new Client(srv.base).signup(
    'Another Ada',
    'ADA@example.com',
    'another-pass-123',
  );
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.json.error.message, 'An account with this email already exists.');

  const badSignup = await new Client(srv.base).signup('', 'not-an-email', 'short');
  assert.equal(badSignup.status, 400);
  assert.equal(badSignup.json.error.message, 'Check the account fields.');
  assert.ok(badSignup.json.error.fields.name);
  assert.ok(badSignup.json.error.fields.email);
  assert.ok(badSignup.json.error.fields.password);

  const longName = await new Client(srv.base).signup(
    'x'.repeat(41),
    'long@example.com',
    'long-name-pass-1',
  );
  assert.equal(longName.status, 400);
  assert.ok(longName.json.error.fields.name);

  const badLogin = await new Client(srv.base).login('nope', '');
  assert.equal(badLogin.status, 400);
  assert.ok(badLogin.json.error.fields.email);
  assert.ok(badLogin.json.error.fields.password);

  const unknownLogin = await new Client(srv.base).login('ghost@example.com', 'some-password-1');
  assert.equal(unknownLogin.status, 401);
  assert.equal(unknownLogin.json.error.message, 'Invalid email or password.');

  const unknownRoute = await api.call('/api/not-real');
  assert.equal(unknownRoute.status, 404);
  assert.equal(unknownRoute.json.error.message, 'Unknown API route.');

  const malformed = await api.call('/api/auth/login', {
    method: 'POST',
    rawBody: '{"email":',
  });
  assert.equal(malformed.status, 400);
  assert.ok(malformed.json.error.message);

  const dashboard = await api.call('/api/dashboard');
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.json.dashboard.user.email, 'ada@example.com');
});

test('version 2 database migrates to dashboard schema and keeps existing accounts', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'birddev.db');
  createLegacyV2Database(file);

  const srv = await serverFor(t, dir);
  const api = new Client(srv.base);

  const legacyLogin = await api.login('legacy@example.com', 'legacy-pass-9');
  assert.equal(legacyLogin.status, 200);
  assert.equal(legacyLogin.json.user.id, 7);
  assert.equal(legacyLogin.json.user.name, 'Legacy User');
  assert.equal(legacyLogin.json.user.createdAt, '2025-01-05T00:00:00.000Z');

  const dashboard = await api.call('/api/dashboard');
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.json.dashboard.user.id, 7);
  assert.ok(dashboard.json.dashboard.stats.daysActive >= 1);
  assert.equal(dashboard.json.dashboard.stats.memberSince, '2025-01-05T00:00:00.000Z');

  assert.equal((await api.call('/api/snippets')).status, 404);
  assert.equal((await api.call('/api/stats')).status, 404);

  const fresh = new Client(srv.base);
  const newAccount = await fresh.signup('New User', 'new@example.com', 'brand-new-pass-1');
  assert.equal(newAccount.status, 201);

  const { tables, version } = readTables(file);
  assert.equal(version, 3);
  assert.ok(!tables.includes('snippets'));
  assert.ok(!tables.includes('snippet_tags'));
  assert.ok(tables.includes('users'));
  assert.ok(tables.includes('sessions'));

  const db = new DatabaseSync(file);
  const users = db.prepare('SELECT email FROM users ORDER BY id').all().map((r) => r.email);
  db.close();
  assert.deepEqual(users, ['legacy@example.com', 'new@example.com']);
});

test('version 1 database cold-starts into the dashboard schema', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'birddev.db');
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE snippets (id TEXT PRIMARY KEY, title TEXT NOT NULL, code TEXT NOT NULL);
    CREATE TABLE snippet_tags (snippet_id TEXT NOT NULL, tag TEXT NOT NULL);
    PRAGMA user_version = 1;
  `);
  db.prepare("INSERT INTO snippets (id, title, code) VALUES ('s1', 'Old', 'x')").run();
  db.close();

  const srv = await serverFor(t, dir);
  const api = new Client(srv.base);
  assert.equal((await api.call('/api/dashboard')).status, 401);
  const signup = await api.signup('Fresh User', 'fresh@example.com', 'fresh-password-1');
  assert.equal(signup.status, 201);
  assert.equal((await api.call('/api/dashboard')).status, 200);

  const { tables, version } = readTables(file);
  assert.equal(version, 3);
  assert.ok(!tables.includes('snippets'));
  assert.ok(!tables.includes('snippet_tags'));
  assert.ok(tables.includes('users'));
});
