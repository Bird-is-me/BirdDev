const LIMITS = {
  title: 120,
  description: 300,
  language: 30,
  code: 20000,
  tags: 10,
  tagLength: 24,
};

const USER_LIMITS = {
  name: 40,
  email: 254,
  passwordMin: 8,
  passwordMax: 128,
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isPlainString(value) {
  return typeof value === 'string';
}

function cleanText(value, max) {
  return value.replace(/\r\n/g, '\n').trim().slice(0, max);
}

export function normalizeTags(input) {
  if (input === undefined || input === null) return [];
  const raw = Array.isArray(input) ? input : String(input).split(',');
  const seen = new Set();
  for (const entry of raw) {
    if (!isPlainString(entry)) continue;
    const tag = entry.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-_+.#]/g, '');
    if (!tag) continue;
    seen.add(tag.slice(0, LIMITS.tagLength));
    if (seen.size >= LIMITS.tags) break;
  }
  return [...seen];
}

/**
 * Validate a snippet payload. When `partial` is true (updates), missing fields
 * are allowed and only provided fields are validated.
 */
export function validateSnippet(body, { partial = false } = {}) {
  const errors = {};
  const out = {};

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: { body: 'Send a JSON object.' }, value: null };
  }

  const has = (key) => body[key] !== undefined;

  if (!partial || has('title')) {
    if (!isPlainString(body.title) || !body.title.trim()) {
      errors.title = 'Title is required.';
    } else {
      out.title = cleanText(body.title, LIMITS.title);
    }
  }

  if (!partial || has('code')) {
    if (!isPlainString(body.code) || !body.code.trim()) {
      errors.code = 'Code is required.';
    } else if (body.code.length > LIMITS.code) {
      errors.code = `Code must be ${LIMITS.code} characters or fewer.`;
    } else {
      out.code = body.code.replace(/\r\n/g, '\n');
    }
  }

  if (has('description')) {
    if (body.description !== null && !isPlainString(body.description)) {
      errors.description = 'Description must be text.';
    } else {
      out.description = body.description
        ? cleanText(body.description, LIMITS.description)
        : '';
    }
  } else if (!partial) {
    out.description = '';
  }

  if (has('language')) {
    if (body.language !== null && !isPlainString(body.language)) {
      errors.language = 'Language must be text.';
    } else {
      const lang = (body.language ?? '').trim().toLowerCase().slice(0, LIMITS.language);
      out.language = lang || 'text';
    }
  } else if (!partial) {
    out.language = 'text';
  }

  if (has('tags')) {
    out.tags = normalizeTags(body.tags);
  } else if (!partial) {
    out.tags = [];
  }

  if (Object.keys(errors).length > 0) return { errors, value: null };
  return { errors: null, value: out };
}

function readEmail(body, errors, out) {
  if (!isPlainString(body.email) || !body.email.trim()) {
    errors.email = 'Email is required.';
    return;
  }
  const display = body.email.trim();
  if (display.length > USER_LIMITS.email) {
    errors.email = `Email must be ${USER_LIMITS.email} characters or fewer.`;
    return;
  }
  if (!EMAIL_PATTERN.test(display)) {
    errors.email = 'Enter a valid email address.';
    return;
  }
  out.email = display.toLowerCase();
  out.emailDisplay = display;
}

export function validateSignup(body) {
  const errors = {};
  const out = {};

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: { body: 'Send a JSON object.' }, value: null };
  }

  if (!isPlainString(body.name) || !body.name.trim()) {
    errors.name = 'Name is required.';
  } else if (body.name.trim().length > USER_LIMITS.name) {
    errors.name = `Name must be ${USER_LIMITS.name} characters or fewer.`;
  } else {
    out.name = body.name.trim().replace(/\s+/g, ' ');
  }

  readEmail(body, errors, out);

  if (!isPlainString(body.password) || body.password.length === 0) {
    errors.password = 'Password is required.';
  } else if (body.password.length < USER_LIMITS.passwordMin) {
    errors.password = `Password must be at least ${USER_LIMITS.passwordMin} characters.`;
  } else if (body.password.length > USER_LIMITS.passwordMax) {
    errors.password = `Password must be ${USER_LIMITS.passwordMax} characters or fewer.`;
  } else {
    out.password = body.password;
  }

  if (Object.keys(errors).length > 0) return { errors, value: null };
  return { errors: null, value: out };
}

export function validateLogin(body) {
  const errors = {};
  const out = {};

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: { body: 'Send a JSON object.' }, value: null };
  }

  readEmail(body, errors, out);

  if (!isPlainString(body.password) || body.password.length === 0) {
    errors.password = 'Password is required.';
  } else if (body.password.length > USER_LIMITS.passwordMax) {
    errors.password = `Password must be ${USER_LIMITS.passwordMax} characters or fewer.`;
  } else {
    out.password = body.password;
  }

  if (Object.keys(errors).length > 0) return { errors, value: null };
  return { errors: null, value: out };
}

export const FIELD_LIMITS = LIMITS;
export const USER_FIELD_LIMITS = USER_LIMITS;
