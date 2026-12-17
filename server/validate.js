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

export const USER_FIELD_LIMITS = USER_LIMITS;
