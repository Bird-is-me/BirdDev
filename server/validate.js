const LIMITS = {
  title: 120,
  description: 300,
  language: 30,
  code: 20000,
  tags: 10,
  tagLength: 24,
};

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

export const FIELD_LIMITS = LIMITS;
