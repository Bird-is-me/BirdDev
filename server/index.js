import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.js';
import { validateSnippet } from './validate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultDataDir = process.env.DATA_DIR || path.join(here, '..', 'data');
const distDir = path.resolve(here, '..', 'dist');

export function createApp({ dataDir = defaultDataDir } = {}) {
  const store = createStore({ dataDir });
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'birddev', time: new Date().toISOString() });
  });

  app.get('/api/stats', async (_req, res, next) => {
    try {
      res.json(await store.stats());
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/tags', async (_req, res, next) => {
    try {
      res.json({ tags: await store.tags() });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/snippets', async (req, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const tag = typeof req.query.tag === 'string' ? req.query.tag : '';
      res.json({ snippets: await store.list({ q, tag }) });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/snippets', async (req, res, next) => {
    try {
      const { errors, value } = validateSnippet(req.body);
      if (errors) {
        return res.status(400).json({ error: { message: 'Check the snippet fields.', fields: errors } });
      }
      const created = await store.create(value);
      res.status(201).json({ snippet: created });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/snippets/:id', async (req, res, next) => {
    try {
      const snippet = await store.get(req.params.id);
      if (!snippet) return res.status(404).json({ error: { message: 'Snippet not found.' } });
      res.json({ snippet });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/snippets/:id', async (req, res, next) => {
    try {
      const { errors, value } = validateSnippet(req.body, { partial: true });
      if (errors) {
        return res.status(400).json({ error: { message: 'Check the snippet fields.', fields: errors } });
      }
      const updated = await store.update(req.params.id, value);
      if (!updated) return res.status(404).json({ error: { message: 'Snippet not found.' } });
      res.json({ snippet: updated });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/snippets/:id', async (req, res, next) => {
    try {
      const removed = await store.remove(req.params.id);
      if (!removed) return res.status(404).json({ error: { message: 'Snippet not found.' } });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { message: 'Unknown API route.' } });
  });

  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { index: false, maxAge: '1h' }));
    const indexFile = path.join(distDir, 'index.html');
    app.use((req, res, next) => {
      if (req.method !== 'GET' || !fs.existsSync(indexFile)) return next();
      res.sendFile(indexFile);
    });
  } else {
    app.get('/', (_req, res) => {
      res
        .status(503)
        .type('text/plain')
        .send('BirdDev client bundle is not built yet. Run `npm run build`.');
    });
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err.status || (err.type === 'entity.too.large' ? 413 : 500);
    if (status === 500) console.error('[birddev] request failed:', err);
    res.status(status).json({
      error: { message: status === 500 ? 'Something went wrong on the server.' : err.message },
    });
  });

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const host = '0.0.0.0';
  const app = createApp();
  app.listen(port, host, () => {
    console.log(`[birddev] listening on http://${host}:${port}`);
  });
}
