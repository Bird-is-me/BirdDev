import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_MS,
  ADMIN_SESSION_TTL_SECONDS,
  DUMMY_AUTH,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  SESSION_TTL_SECONDS,
  adminSessionCookie,
  hashPassword,
  hashSecret,
  hashSessionToken,
  newSessionToken,
  parseCookies,
  sessionCookie,
  verifyPassword,
} from './auth.js';
import { createStore } from './store.js';
import { validateLogin, validateSignup } from './validate.js';
import { BsqlError, createBsql } from './bsql.js';
import { ManagerError, createManager, mimeForPath } from './manager.js';
import { createSmtpMailerFromEnv } from './admin-mailer.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultDataDir = process.env.DATA_DIR || path.join(here, '..', 'data');
const distDir = path.resolve(here, '..', 'dist');

const INVALID_LOGIN = { error: { message: 'Invalid email or password.' } };
const INVALID_ADMIN_LOGIN = { error: { message: 'Invalid administrator email or password.' } };
const CODE_INVALID = { error: { message: 'Invalid or expired verification code.' } };

const CODE_TTL_MS = 5 * 60 * 1000;
const CODE_RESEND_COOLDOWN_MS = 30 * 1000;
const CODE_MAX_ATTEMPTS = 5;
const PREVIEW_TOKEN_TTL_MS = 10 * 60 * 1000;

// Preview and published sites run in a sandboxed opaque origin. This lets
// their static assets execute while preventing access to the admin session.
const SITE_SANDBOX_CSP =
  'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads;';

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

function daysActiveSince(createdAt, now = new Date()) {
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return 0;
  const createdDay = Date.UTC(created.getUTCFullYear(), created.getUTCMonth(), created.getUTCDate());
  const nowDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.max(1, Math.floor((nowDay - createdDay) / 86400000) + 1);
}

function safeHeaderFilename(fileName) {
  const base = path.basename(String(fileName));
  const fallback = base.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(base)}`;
}

export function createApp({
  dataDir = defaultDataDir,
  mailer = createSmtpMailerFromEnv(),
  adminCodeTtlMs = CODE_TTL_MS,
  adminCodeCooldownMs = CODE_RESEND_COOLDOWN_MS,
} = {}) {
  const store = createStore({ dataDir });
  const bsql = createBsql(store.database);
  const manager = createManager({ dataDir });
  const previewTokens = new Map();
  const app = express();
  app.locals.store = store;
  app.locals.bsql = bsql;
  app.locals.manager = manager;

  app.disable('x-powered-by');

  // Large admin bodies are limited to file upload/import routes.
  app.use(
    ['/api/admin/manager/import', '/api/admin/manager/upload'],
    express.json({ limit: '8mb' }),
  );
  app.use(express.json({ limit: '2mb' }));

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
    req.admin = null;
    req.adminSessionTokenHash = null;
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    if (token) {
      const tokenHash = hashSessionToken(token);
      const user = store.sessionUser(tokenHash);
      if (user) {
        req.user = user;
        req.sessionTokenHash = tokenHash;
      }
    }
    const adminToken = cookies[ADMIN_SESSION_COOKIE];
    if (adminToken) {
      const tokenHash = hashSessionToken(adminToken);
      const admin = store.adminSessionUser(tokenHash);
      if (admin) {
        req.admin = admin;
        req.adminSessionTokenHash = tokenHash;
      }
    }
    next();
  });

  const requireUser = (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: { message: 'Sign in to access your dashboard.' } });
    }
    return next();
  };

  const requireAdmin = (req, res, next) => {
    if (!req.admin) {
      return res
        .status(401)
        .json({ error: { message: 'Administrator authentication required.' } });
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

  function startAdminSession(req, res, userId) {
    const now = Date.now();
    store.purgeAdminExpired(now);
    const token = newSessionToken();
    const expiresAt = now + ADMIN_SESSION_TTL_MS;
    store.createAdminSession({
      tokenHash: hashSessionToken(token),
      userId,
      expiresAt,
    });
    res.setHeader(
      'Set-Cookie',
      adminSessionCookie(token, {
        secure: requestIsSecure(req),
        maxAge: ADMIN_SESSION_TTL_SECONDS,
      }),
    );
    return expiresAt;
  }

  function clearAdminSession(req, res) {
    if (req.adminSessionTokenHash) store.deleteAdminSession(req.adminSessionTokenHash);
    res.setHeader(
      'Set-Cookie',
      adminSessionCookie('', { secure: requestIsSecure(req), maxAge: 0 }),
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

  app.get('/api/dashboard', requireUser, (req, res, next) => {
    try {
      const now = new Date();
      res.json({
        dashboard: {
          user: req.user,
          stats: {
            daysActive: daysActiveSince(req.user.createdAt, now),
            accountStatus: 'Active',
            memberSince: req.user.createdAt,
          },
          system: {
            apiStatus: 'Online',
            database: 'SQLite',
            serverTime: now.toISOString(),
          },
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // --- Administrator authentication (password + emailed 6-digit code) ---

  app.get('/api/admin/auth/me', (req, res) => {
    res.json({ admin: req.admin ?? null });
  });

  app.post('/api/admin/auth/login', async (req, res, next) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!email || !password) {
        return res
          .status(400)
          .json({ error: { message: 'Enter the administrator email and password.' } });
      }
      const now = Date.now();
      store.purgeAdminExpired(now);
      const record = store.findAdminCredentials(email);
      if (!record) {
        verifyPassword(password, DUMMY_AUTH.salt, DUMMY_AUTH.hash);
        return res.status(401).json(INVALID_ADMIN_LOGIN);
      }
      if (!verifyPassword(password, record.passwordSalt, record.passwordHash)) {
        return res.status(401).json(INVALID_ADMIN_LOGIN);
      }

      const latest = store.latestAdminChallengeCreatedAt(record.user.id);
      if (latest && adminCodeCooldownMs > 0) {
        const created = Date.parse(latest);
        if (Number.isFinite(created) && now - created < adminCodeCooldownMs) {
          const retryAfter = Math.max(
            1,
            Math.ceil((adminCodeCooldownMs - (now - created)) / 1000),
          );
          res.setHeader('Retry-After', String(retryAfter));
          return res.status(429).json({
            error: {
              message: `A verification code was sent recently. Wait ${retryAfter} seconds before requesting a new one.`,
              retryAfterSeconds: retryAfter,
            },
          });
        }
      }

      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      const codeSalt = newSessionToken();
      const challengeToken = newSessionToken();
      const challengeHash = hashSessionToken(challengeToken);
      const expiresAt = now + adminCodeTtlMs;
      store.createAdminChallenge({
        challengeHash,
        userId: record.user.id,
        codeHash: hashSecret(code, codeSalt),
        codeSalt,
        expiresAt,
      });

      const activeMailer = mailer ?? createSmtpMailerFromEnv();
      try {
        await activeMailer.sendAdminCode({ to: record.user.email, code, expiresAt });
      } catch (err) {
        store.deleteAdminChallenge(challengeHash);
        if (err?.status === 503 || err?.code === 'MAIL_NOT_CONFIGURED') {
          return res.status(503).json({ error: { message: err.message } });
        }
        console.error('[birddev] admin verification email failed:', {
          code: err?.code,
          responseCode: err?.responseCode,
          command: err?.command,
        });
        return res.status(502).json({
          error: {
            message:
              'Could not send the verification email. Check the mail server settings and try again.',
          },
        });
      }

      res.json({
        challengeToken,
        email: record.user.email,
        expiresAt,
        expiresInSeconds: Math.round(adminCodeTtlMs / 1000),
        mailSent: true,
        message: 'A verification code was sent to the administrator email.',
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/auth/verify', (req, res, next) => {
    try {
      const challengeToken =
        typeof req.body?.challengeToken === 'string' ? req.body.challengeToken.trim() : '';
      const code =
        typeof req.body?.code === 'string' ? req.body.code.trim().replace(/\s+/g, '') : '';
      if (!challengeToken || !/^\d{6}$/.test(code)) {
        return res.status(401).json(CODE_INVALID);
      }
      const now = Date.now();
      store.purgeAdminExpired(now);
      const challengeHash = hashSessionToken(challengeToken);
      const challenge = store.findAdminChallenge(challengeHash);
      if (!challenge) return res.status(401).json(CODE_INVALID);
      if (challenge.expiresAt <= now) {
        store.deleteAdminChallenge(challengeHash);
        return res.status(401).json(CODE_INVALID);
      }
      if (challenge.attempts >= CODE_MAX_ATTEMPTS) {
        store.deleteAdminChallenge(challengeHash);
        return res.status(429).json({
          error: { message: 'Too many incorrect attempts. Request a new verification code.' },
        });
      }
      if (!verifyPassword(code, challenge.codeSalt, challenge.codeHash)) {
        const attempts = store.incrementAdminChallengeAttempts(challengeHash);
        if (attempts >= CODE_MAX_ATTEMPTS) {
          store.deleteAdminChallenge(challengeHash);
          return res.status(429).json({
            error: { message: 'Too many incorrect attempts. Request a new verification code.' },
          });
        }
        return res.status(401).json(CODE_INVALID);
      }
      const admin = store.findAdminById(challenge.userId);
      if (!admin) {
        store.deleteAdminChallenge(challengeHash);
        return res.status(401).json(CODE_INVALID);
      }
      store.deleteAdminChallenge(challengeHash);
      const expiresAt = startAdminSession(req, res, admin.id);
      res.json({ admin, expiresAt });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/auth/logout', (req, res, next) => {
    try {
      clearAdminSession(req, res);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  // --- Administrator-only tools ---

  app.use('/api/admin/bsql', requireAdmin);
  app.use('/api/admin/manager', requireAdmin);

  app.get('/api/admin/bsql/tables', (_req, res) => {
    res.json({ tables: bsql.listTables() });
  });

  app.post('/api/admin/bsql/query', (req, res) => {
    const sql = typeof req.body?.sql === 'string' ? req.body.sql : '';
    res.json({ result: bsql.query(sql) });
  });

  app.get('/api/admin/bsql/table', (req, res) => {
    const table = typeof req.query.table === 'string' ? req.query.table.trim() : '';
    if (!table) throw new BsqlError(400, 'A table name is required.');
    res.json(bsql.tableRows(table, { limit: req.query.limit, offset: req.query.offset }));
  });

  app.post('/api/admin/bsql/table', (req, res) => {
    const table = typeof req.body?.table === 'string' ? req.body.table.trim() : '';
    if (!table) throw new BsqlError(400, 'A table name is required.');
    res.status(201).json({ inserted: bsql.insertRow(table, req.body?.values) });
  });

  app.delete('/api/admin/bsql/table/row', (req, res) => {
    const table = typeof req.query.table === 'string' ? req.query.table.trim() : '';
    if (!table) throw new BsqlError(400, 'A table name is required.');
    res.json({ deleted: bsql.deleteRow(table, req.query.rowid) });
  });

  app.get('/api/admin/bsql/table/export', (req, res) => {
    const table = typeof req.query.table === 'string' ? req.query.table.trim() : '';
    if (!table) throw new BsqlError(400, 'A table name is required.');
    res.json(bsql.exportTable(table));
  });

  app.get('/api/admin/manager/files', (_req, res) => {
    res.json({ files: manager.listFiles(), status: manager.status() });
  });

  app.get('/api/admin/manager/status', (_req, res) => {
    res.json({ status: manager.status() });
  });

  app.post('/api/admin/manager/preview-token', (req, res) => {
    const mode = req.body?.mode === undefined ? 'staging' : req.body.mode;
    if (mode !== 'staging' && mode !== 'deployed') {
      throw new ManagerError(400, 'Preview mode must be staging or deployed.');
    }
    const now = Date.now();
    for (const [key, entry] of previewTokens) {
      if (entry.expiresAt <= now) previewTokens.delete(key);
    }
    const token = newSessionToken();
    const expiresAt = now + PREVIEW_TOKEN_TTL_MS;
    previewTokens.set(hashSessionToken(token), { mode, expiresAt });
    res.json({
      preview: {
        token,
        mode,
        expiresAt,
        urlBase: `/api/admin/preview/${token}/`,
      },
    });
  });

  app.get('/api/admin/manager/file', (req, res) => {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json({ file: manager.readEditorFile(filePath) });
  });

  app.put('/api/admin/manager/file', (req, res) => {
    const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
    res.json({ file: manager.writeTextFile(filePath, req.body?.content) });
  });

  app.post('/api/admin/manager/upload', (req, res) => {
    const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
    res.status(201).json({
      file: manager.writeBase64File(filePath, req.body?.contentBase64),
    });
  });

  app.post('/api/admin/manager/import', (req, res) => {
    const basePath = typeof req.body?.basePath === 'string' ? req.body.basePath : '';
    res.status(201).json({
      result: manager.importZip(req.body?.contentBase64, basePath),
    });
  });

  app.post('/api/admin/manager/delete', (req, res) => {
    const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
    res.json({ deleted: manager.deleteFile(filePath) });
  });

  app.post('/api/admin/manager/folder', (req, res) => {
    const folderPath = typeof req.body?.path === 'string' ? req.body.path : '';
    res.status(201).json({ folder: manager.createFolder(folderPath) });
  });

  app.get('/api/admin/manager/download', (req, res) => {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    const file = manager.readRawFile(filePath, { mode: 'staging' });
    res.setHeader('Content-Type', mimeForPath(file.path));
    res.setHeader('Content-Length', String(file.buffer.byteLength));
    res.setHeader('Content-Disposition', safeHeaderFilename(file.path));
    res.end(file.buffer);
  });

  app.get('/api/admin/manager/export', (_req, res) => {
    const archive = manager.exportZip();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(archive.byteLength));
    res.setHeader('Content-Disposition', safeHeaderFilename('birddev-managed-site.zip'));
    res.end(archive);
  });

  app.post('/api/admin/manager/deploy', (_req, res) => {
    res.json({ deployed: manager.deploy() });
  });

  // Capability-token previews of a managed site. The token is issued only to
  // an authenticated administrator and grants read-only access for 10 minutes.
  app.use('/api/admin/preview', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(405).json({ error: { message: 'Preview links are read-only.' } });
    }
    const raw = String(req.url || '').split('?')[0].replace(/^\/+/, '');
    const slash = raw.indexOf('/');
    const tokenPart = slash === -1 ? raw : raw.slice(0, slash);
    const relPart = slash === -1 ? '' : raw.slice(slash + 1);
    let token;
    let rel;
    try {
      token = decodeURIComponent(tokenPart);
      rel = decodeURIComponent(relPart).replace(/^\/+/, '') || 'index.html';
    } catch {
      return res.status(400).type('text/plain').send('Invalid preview path.');
    }
    const hash = hashSessionToken(token);
    const entry = previewTokens.get(hash);
    if (!entry || entry.expiresAt <= Date.now()) {
      if (entry) previewTokens.delete(hash);
      return res
        .status(404)
        .type('text/plain')
        .send('This preview link is expired. Open the preview again from Manager.');
    }
    try {
      const file = manager.readRawFile(rel, { mode: entry.mode });
      res.setHeader('Content-Type', mimeForPath(file.path));
      res.setHeader('Content-Length', String(file.buffer.byteLength));
      res.setHeader('Content-Security-Policy', SITE_SANDBOX_CSP);
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.end(file.buffer);
    } catch (err) {
      if (err instanceof ManagerError && (err.status === 404 || err.status === 400)) {
        return res.status(404).type('text/plain').send('Preview file not found.');
      }
      return next(err);
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { message: 'Unknown API route.' } });
  });

  // Published site output from Manager's deploy action.
  app.get('/site', (_req, res) => res.redirect(301, '/site/'));
  app.use('/site', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const raw = String(req.url || '').split('?')[0].replace(/^\/+/, '');
    let rel;
    try {
      rel = decodeURIComponent(raw) || 'index.html';
    } catch {
      return res.status(400).type('text/plain').send('Invalid file path.');
    }
    try {
      const file = manager.readRawFile(rel, { mode: 'deployed' });
      res.setHeader('Content-Type', mimeForPath(file.path));
      res.setHeader('Content-Length', String(file.buffer.byteLength));
      res.setHeader('Content-Security-Policy', SITE_SANDBOX_CSP);
      res.end(file.buffer);
    } catch (err) {
      if (err instanceof ManagerError && (err.status === 404 || err.status === 400)) {
        return res
          .status(404)
          .type('text/plain')
          .send('No deployed site file was found at this path.');
      }
      return next(err);
    }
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
    if (status >= 500) {
      console.error('[birddev] request failed:', {
        name: err.name,
        code: err.code,
        message: err.message,
      });
    }
    res.status(status).json({
      error: { message: status >= 500 ? 'Something went wrong on the server.' : err.message },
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
