import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';

async function startServer() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'birddev-test-'));
  const app = createApp({ dataDir });
  // Bind all interfaces like the production server; clients still connect via loopback.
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
  return { server, call, dataDir };
}

test('health and seeded snippets', async () => {
  const { server, call } = await startServer();
  try {
    const health = await call('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.status, 'ok');

    const list = await call('/api/snippets');
    assert.equal(list.status, 200);
    assert.ok(list.json.snippets.length >= 3, 'expected seeded snippets');
    const first = list.json.snippets[0];
    assert.ok(first.id && first.title && first.code);
    assert.ok(Array.isArray(first.tags));

    const stats = await call('/api/stats');
    assert.equal(stats.json.snippets, list.json.snippets.length);
  } finally {
    server.close();
  }
});

test('create, read, update, delete a snippet and persist to disk', async () => {
  const { server, call, dataDir } = await startServer();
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
    assert.equal(snippet.title, 'Trim helper');
    assert.equal(snippet.language, 'javascript');
    assert.deepEqual(snippet.tags, ['utils', 'async']);

    const fetched = await call(`/api/snippets/${snippet.id}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.snippet.code, 'export const trim = (s) => s.trim();');

    const updated = await call(`/api/snippets/${snippet.id}`, {
      method: 'PUT',
      body: JSON.stringify({ title: 'Trim helper v2' }),
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.snippet.title, 'Trim helper v2');
    assert.equal(updated.json.snippet.code, 'export const trim = (s) => s.trim();');

    const search = await call('/api/snippets?q=trim%20helper');
    assert.equal(search.json.snippets.length, 1);

    const byTag = await call('/api/snippets?tag=async');
    assert.ok(byTag.json.snippets.every((s) => s.tags.includes('async')));

    const tags = await call('/api/tags');
    assert.ok(tags.json.tags.some((t) => t.name === 'utils'));

    const onDisk = JSON.parse(await fs.readFile(path.join(dataDir, 'snippets.json'), 'utf8'));
    assert.ok(onDisk.some((s) => s.id === snippet.id && s.title === 'Trim helper v2'));

    const removed = await call(`/api/snippets/${snippet.id}`, { method: 'DELETE' });
    assert.equal(removed.status, 204);

    const gone = await call(`/api/snippets/${snippet.id}`);
    assert.equal(gone.status, 404);
  } finally {
    server.close();
  }
});

test('rejects invalid payloads and unknown routes with JSON errors', async () => {
  const { server, call } = await startServer();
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

    const langTooLong = await call('/api/snippets', {
      method: 'POST',
      body: JSON.stringify({ title: 'Long lang', code: 'x', language: 'a'.repeat(80) }),
    });
    assert.equal(langTooLong.status, 201);
    assert.equal(langTooLong.json.snippet.language.length, 30);
  } finally {
    server.close();
  }
});
