import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  DUMMY_AUTH,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  SESSION_TTL_SECONDS,
  hashPassword,
  hashSessionToken,
  newSessionToken,
  parseCookies,
  sessionCookie,
  verifyPassword,
} from './auth.js';
import { createStore } from './store.js';
import { validateLogin, validateSignup, validateSnippet } from './validate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultDataDir = process.env.DATA_DIR || path.join(here, '..', 'data');
const distDir = path.resolve(here, '..', 'dist');

const INVALID_LOGIN = { error: { message: 'Invalid email or password.' } };

function requestIsSecure(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return (
    req.secure ||
    proto === 'https' ||
    process.env.NODE_ENV === 'production' ||
    process.env.COOKIE_SECURE === 'true'
  );
}

export function createApp({ dataDir = defaultDataDir } = {}) {
  const store = createStore({ dataDir });
  const app = express();
  app.locals.store = store;

  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  app.use('/api', (req, _res, next) => {
    req.user = null;
    req.sessionTokenHash = null;
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (token) {
      const tokenHash = hashSessionToken(token);
      const user = store.sessionUser(tokenHash);
      if (user) {
        req.user = user;
        req.sessionTokenHash = tokenHash;
      }
    }
    next();
  });

  const requireUser = (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: { message: 'Sign in to access your library.' } });
    }
    return next();
  };

  function startSession(req, res, userId) {
    const now = Date.now();
    store.purgeExpiredSessions(now);
    const token = newSessionToken();
    store.createSession({
      tokenHash: hashSessionToken(token),
      userId,
      expiresAt: now + SESSION_TTL_MS,
    });
    res.setHeader(
      'Set-Cookie',
      sessionCookie(token, { secure: requestIsSecure(req), maxAge: SESSION_TTL_SECONDS }),
    );
  }

  function clearSession(req, res) {
    if (req.sessionTokenHash) store.deleteSession(req.sessionTokenHash);
    res.setHeader(
      'Set-Cookie',
      sessionCookie('', { secure: requestIsSecure(req), maxAge: 0 }),
    );
  }

  app.get('/api/health', (_req, res, next) => {
    try {
      store.ping();
      res.json({ status: 'ok', service: 'birddev', db: 'sqlite', time: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/auth/me', (req, res) => {
    res.json({ user: req.user ?? null });
  });

  app.post('/api/auth/signup', (req, res, next) => {
    try {
      const { errors, value } = validateSignup(req.body);
      if (errors) {
        return res
          .status(400)
          .json({ error: { message: 'Check the account fields.', fields: errors } });
      }
      if (store.findUserCredentials(value.email)) {
        return res.status(409).json({ error: { message: 'An account with this email already exists.' } });
      }
      const { hash, salt } = hashPassword(value.password);
      let user;
      try {
        user = store.createUser({
          email: value.email,
          emailDisplay: value.emailDisplay,
          name: value.name,
          passwordHash: hash,
          passwordSalt: salt,
        });
      } catch (err) {
        if (/UNIQUE constraint failed/i.test(String(err?.message ?? ''))) {
          return res
            .status(409)
            .json({ error: { message: 'An account with this email already exists.' } });
        }
        throw err;
      }
      startSession(req, res, user.id);
      res.status(201).json({ user });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login', (req, res, next) => {
    try {
      const { errors, value } = validateLogin(req.body);
      if (errors) {
        return res
          .status(400)
          .json({ error: { message: 'Check the account fields.', fields: errors } });
      }
      const record = store.findUserCredentials(value.email);
      if (!record) {
        verifyPassword(value.password, DUMMY_AUTH.salt, DUMMY_AUTH.hash);
        return res.status(401).json(INVALID_LOGIN);
      }
      if (!verifyPassword(value.password, record.passwordSalt, record.passwordHash)) {
        return res.status(401).json(INVALID_LOGIN);
      }
      startSession(req, res, record.user.id);
      res.json({ user: record.user });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/logout', (req, res, next) => {
    try {
      clearSession(req, res);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/stats', requireUser, (req, res, next) => {
    try {
      res.json(store.stats(req.user.id));
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/tags', requireUser, (req, res, next) => {
    try {
      res.json({ tags: store.tags(req.user.id) });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/snippets', requireUser, (req, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const tag = typeof req.query.tag === 'string' ? req.query.tag : '';
      const language = typeof req.query.language === 'string' ? req.query.language : '';
      res.json({ snippets: store.list(req.user.id, { q, tag, language }) });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/snippets', requireUser, (req, res, next) => {
    try {
      const { errors, value } = validateSnippet(req.body);
      if (errors) {
        return res.status(400).json({ error: { message: 'Check the snippet fields.', fields: errors } });
      }
      const created = store.create(req.user.id, value);
      res.status(201).json({ snippet: created });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/snippets/:id', requireUser, (req, res, next) => {
    try {
      const snippet = store.get(req.user.id, req.params.id);
      if (!snippet) return res.status(404).json({ error: { message: 'Snippet not found.' } });
      res.json({ snippet });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/snippets/:id', requireUser, (req, res, next) => {
    try {
      const { errors, value } = validateSnippet(req.body, { partial: true });
      if (errors) {
        return res.status(400).json({ error: { message: 'Check the snippet fields.', fields: errors } });
      }
      const updated = store.update(req.user.id, req.params.id, value);
      if (!updated) return res.status(404).json({ error: { message: 'Snippet not found.' } });
      res.json({ snippet: updated });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/snippets/:id', requireUser, (req, res, next) => {
    try {
      const removed = store.remove(req.user.id, req.params.id);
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
  const server = app.listen(port, host, () => {
    console.log(`[birddev] listening on http://${host}:${port} (sqlite: ${app.locals.store.file})`);
  });
  const shutdown = () => {
    server.close(() => {
      app.locals.store.close();
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
