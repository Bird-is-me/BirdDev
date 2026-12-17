import { useState, type FormEvent } from 'react';
import { api, ApiError, type User } from '../lib/api';

export type AuthMode = 'login' | 'signup';

type Props = {
  mode: AuthMode;
  onModeChange: (mode: AuthMode) => void;
  onAuthenticated: (user: User) => void;
};

export function AuthPage({ mode, onModeChange, onAuthenticated }: Props) {
  const isSignup = mode === 'signup';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const switchMode = () => {
    setFieldErrors({});
    setError(null);
    setPassword('');
    onModeChange(isSignup ? 'login' : 'signup');
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setFieldErrors({});
    setError(null);
    try {
      const user = isSignup
        ? await api.signup({ name, email, password })
        : await api.login({ email, password });
      onAuthenticated(user);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.fields) setFieldErrors(err.fields);
        setError(err.message);
      } else {
        setError('Could not reach the server. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="app auth-page">
      <main className="auth-shell">
        <div className="auth-brand">
          <img className="logo" src="/bird.png" alt="BirdDev logo" width={48} height={48} />
          <div>
            <span className="auth-logo-text">BirdDev</span>
            <p className="muted">Your personal snippet library</p>
          </div>
        </div>

        <section className="panel auth-card" aria-labelledby="auth-heading">
          <h2 id="auth-heading">{isSignup ? 'Create your account' : 'Sign in to BirdDev'}</h2>
          <p className="muted auth-sub">
            {isSignup
              ? 'Save and organise your own code snippets in one place.'
              : 'Welcome back. Sign in to open your snippet library.'}
          </p>

          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            {isSignup && (
              <label>
                <span>Name</span>
                <input
                  name="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  autoComplete="name"
                  maxLength={40}
                  placeholder="Your name"
                />
                {fieldErrors.name && <em className="field-error">{fieldErrors.name}</em>}
              </label>
            )}

            <label>
              <span>Email</span>
              <input
                name="email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete={isSignup ? 'email' : 'username'}
                maxLength={254}
                placeholder="you@example.com"
              />
              {fieldErrors.email && <em className="field-error">{fieldErrors.email}</em>}
            </label>

            <label>
              <span>Password</span>
              <input
                name="password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete={isSignup ? 'new-password' : 'current-password'}
                maxLength={128}
                placeholder={isSignup ? 'At least 8 characters' : 'Your password'}
              />
              {fieldErrors.password && <em className="field-error">{fieldErrors.password}</em>}
              {isSignup && !fieldErrors.password && (
                <small className="hint">Use at least 8 characters.</small>
              )}
            </label>

            {error && (
              <p className="alert" role="alert">
                {error}
              </p>
            )}

            <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
              {busy ? (isSignup ? 'Creating account…' : 'Signing in…') : isSignup ? 'Create account' : 'Sign in'}
            </button>
          </form>

          <p className="auth-switch">
            {isSignup ? 'Already have an account?' : 'New to BirdDev?'}
            <button type="button" className="link auth-link" onClick={switchMode}>
              {isSignup ? 'Sign in' : 'Create an account'}
            </button>
          </p>
        </section>

        <footer className="footer muted">
          Accounts and snippets are stored in the server&apos;s SQLite database.
        </footer>
      </main>
    </div>
  );
}
