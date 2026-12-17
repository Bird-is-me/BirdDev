import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';

async function startServer({ dataDir } = {}) {
  const dir = dataDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'birddev-test-')));
  const app = createApp({ dataDir: dir });
  const server = app.listen(0, '0.0.0.0');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const call = async (route, options = {}) => {
    const res = await fetch(base + route, {
      ...options,
      headers: { 'content-type': 'application/json', ...(options.headers || {}) },
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json, text };
  };
  const stop = async () => {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    app.locals.store.close();
  };
  return { app, stop, call, dataDir: dir };
}

test('library starts empty and health reports the SQLite database', async () => {
  const { stop, call, dataDir } = await startServer();
  try {
    const health = await call('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.status, 'ok');
    assert.equal(health.json.db, 'sqlite');

    const list = await call('/api/snippets');
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.snippets, [], 'no example snippets are seeded');

    const stats = await call('/api/stats');
    assert.deepEqual(stats.json, { snippets: 0, languages: 0, tags: 0 });

    const tags = await call('/api/tags');
    assert.deepEqual(tags.json.tags, []);

    const files = await fs.readdir(dataDir);
    assert.ok(files.includes('birddev.db'), 'SQLite database file is created');
  } finally {
    await stop();
  }
});

test('CRUD endpoints persist snippets and tags in the SQLite database across restarts', async () => {
  const { stop, call, dataDir } = await startServer();
  let snippetId;
  try {
    const created = await call('/api/snippets', {
      method: 'POST',
      body: JSON.stringify({
        title: '  Trim helper ',
        language: 'JavaScript',
        tags: 'Utils, async, utils',
        code: 'export const trim = (s) => s.trim();',
        description: 'Strips whitespace.',
      }),
    });
    assert.equal(created.status, 201);
    const snippet = created.json.snippet;
    snippetId = snippet.id;
    assert.equal(snippet.title, 'Trim helper');
    assert.equal(snippet.language, 'javascript');
    assert.deepEqual(snippet.tags, ['utils', 'async']);

    const fetched = await call(`/api/snippets/${snippetId}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.snippet.code, 'export const trim = (s) => s.trim();');

    const updated = await call(`/api/snippets/${snippetId}`, {
      method: 'PUT',
      body: JSON.stringify({ title: 'Trim helper v2', tags: ['utils', 'text'] }),
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.snippet.title, 'Trim helper v2');
    assert.deepEqual(updated.json.snippet.tags, ['utils', 'text']);
    assert.equal(updated.json.snippet.code, 'export const trim = (s) => s.trim();');

    const search = await call('/api/snippets?q=trim%20helper');
    assert.equal(search.json.snippets.length, 1);

    const byTag = await call('/api/snippets?tag=text');
    assert.equal(byTag.json.snippets.length, 1);
    assert.ok(byTag.json.snippets.every((s) => s.tags.includes('text')));

    const byLanguage = await call('/api/snippets?language=javascript');
    assert.equal(byLanguage.json.snippets.length, 1);

    const stats = await call('/api/stats');
    assert.deepEqual(stats.json, { snippets: 1, languages: 1, tags: 2 });

    const tags = await call('/api/tags');
    assert.ok(tags.json.tags.some((t) => t.name === 'utils' && t.count === 1));

    const header = await fs.readFile(path.join(dataDir, 'birddev.db'));
    assert.equal(header.subarray(0, 16).toString('latin1'), 'SQLite format 3\u0000');
  } finally {
    await stop();
  }

  // Restart the server against the same data directory: data must come from SQLite.
  const reopened = await startServer({ dataDir });
  try {
    const persisted = await reopened.call(`/api/snippets/${snippetId}`);
    assert.equal(persisted.status, 200);
    assert.equal(persisted.json.snippet.title, 'Trim helper v2');
    assert.deepEqual(persisted.json.snippet.tags, ['text', 'utils']);

    const removed = await reopened.call(`/api/snippets/${snippetId}`, { method: 'DELETE' });
    assert.equal(removed.status, 204);

    const gone = await reopened.call(`/api/snippets/${snippetId}`);
    assert.equal(gone.status, 404);

    const emptyList = await reopened.call('/api/snippets');
    assert.equal(emptyList.json.snippets.length, 0);
  } finally {
    await reopened.stop();
  }
});

test('rejects invalid payloads and unknown routes with JSON errors', async () => {
  const { stop, call } = await startServer();
  try {
    const missing = await call('/api/snippets', {
      method: 'POST',
      body: JSON.stringify({ title: '   ', code: '' }),
    });
    assert.equal(missing.status, 400);
    assert.ok(missing.json.error.fields.title);
    assert.ok(missing.json.error.fields.code);

    const badUpdate = await call('/api/snippets/does-not-exist', {
      method: 'PUT',
      body: JSON.stringify({ title: 'x' }),
    });
    assert.equal(badUpdate.status, 404);

    const unknown = await call('/api/nope');
    assert.equal(unknown.status, 404);
    assert.ok(unknown.json.error.message);

    const malformed = await call('/api/snippets', {
      method: 'POST',
      body: '{"title": "broken"',
    });
    assert.equal(malformed.status, 400);
    assert.ok(malformed.json.error.message);

    const langTooLong = await call('/api/snippets', {
      method: 'POST',
      body: JSON.stringify({ title: 'Long lang', code: 'x', language: 'a'.repeat(80) }),
    });
    assert.equal(langTooLong.status, 201);
    assert.equal(langTooLong.json.snippet.language.length, 30);
  } finally {
    await stop();
  }
});
