import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'birddev_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
export const ADMIN_SESSION_COOKIE = 'birddev_admin_session';
export const ADMIN_SESSION_TTL_SECONDS = 60 * 60 * 8;
export const ADMIN_SESSION_TTL_MS = ADMIN_SESSION_TTL_SECONDS * 1000;

const KEY_LENGTH = 64;

export function hashSecret(value, salt) {
  return scryptSync(String(value), String(salt), KEY_LENGTH).toString('hex');
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, KEY_LENGTH).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password, salt, expectedHash) {
  try {
    if (typeof salt !== 'string' || typeof expectedHash !== 'string') return false;
    const expected = Buffer.from(expectedHash, 'hex');
    if (expected.length !== KEY_LENGTH) return false;
    const actual = scryptSync(password, salt, KEY_LENGTH);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// Used to keep failed logins for unknown emails doing comparable work.
export const DUMMY_AUTH = hashPassword('birddev-invalid-login-placeholder');

export function newSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name || name in cookies) continue;
    let value = part.slice(index + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep the raw value if it is not URL encoded.
    }
    cookies[name] = value;
  }
  return cookies;
}

export function sessionCookie(
  token,
  {
    secure = false,
    maxAge = SESSION_TTL_SECONDS,
    name = SESSION_COOKIE,
    sameSite = 'Lax',
  } = {},
) {
  const parts = [
    `${name}=${token}`,
    'HttpOnly',
    'Path=/',
    `SameSite=${sameSite}`,
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function adminSessionCookie(
  token,
  { secure = false, maxAge = ADMIN_SESSION_TTL_SECONDS } = {},
) {
  return sessionCookie(token, {
    secure,
    maxAge,
    name: ADMIN_SESSION_COOKIE,
    sameSite: 'Strict',
  });
}
