import { useCallback, useEffect, useState } from 'react';
import { AccountPage } from './components/AccountPage';
import { AuthPage, type AuthMode } from './components/AuthPage';
import { DashboardPage } from './components/DashboardPage';
import { api, type User } from './lib/api';

type PathName = '/' | '/login' | '/signup' | '/account';

function readPath(): PathName {
  if (typeof window === 'undefined') return '/';
  const pathname = window.location.pathname;
  if (pathname === '/login' || pathname === '/signup' || pathname === '/account') return pathname;
  return '/';
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  const [path, setPath] = useState<PathName>(readPath);
  const [loggingOut, setLoggingOut] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const navigate = useCallback((to: PathName, replace = false) => {
    if (typeof window !== 'undefined') {
      if (replace) {
        window.history.replaceState(null, '', to);
      } else if (window.location.pathname !== to) {
        window.history.pushState(null, '', to);
      }
    }
    setPath(to);
  }, []);

  useEffect(() => {
    const onPop = () => setPath(readPath());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    let active = true;
    void api
      .me()
      .then((current) => {
        if (active) setUser(current);
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      setUser(null);
    };
    window.addEventListener('birddev:unauthorized', onUnauthorized);
    return () => window.removeEventListener('birddev:unauthorized', onUnauthorized);
  }, []);

  useEffect(() => {
    if (checking) return;
    if (!user) {
      if (path !== '/login' && path !== '/signup') navigate('/login', true);
    } else if (path === '/login' || path === '/signup') {
      navigate('/', true);
    }
  }, [checking, user, path, navigate]);

  const handleLogout = useCallback(async () => {
    setLoggingOut(true);
    setActionError(null);
    try {
      await api.logout();
      setUser(null);
      navigate('/login', true);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not sign out.');
    } finally {
      setLoggingOut(false);
    }
  }, [navigate]);

  if (checking) {
    return (
      <div className="app auth-page">
        <main className="auth-shell" role="status" aria-live="polite">
          <div className="auth-brand">
            <img className="logo" src="/bird.png" alt="BirdDev logo" width={48} height={48} />
            <span className="auth-logo-text">BirdDev</span>
          </div>
          <p className="muted center">Loading your account…</p>
        </main>
      </div>
    );
  }

  if (!user) {
    const mode: AuthMode = path === '/signup' ? 'signup' : 'login';
    return (
      <AuthPage
        mode={mode}
        onModeChange={(next) => navigate(next === 'signup' ? '/signup' : '/login')}
        onAuthenticated={(nextUser) => {
          setUser(nextUser);
          setActionError(null);
          navigate('/', true);
        }}
      />
    );
  }

  const initial = user.name.trim().charAt(0).toUpperCase() || '?';

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img className="logo" src="/bird.png" alt="BirdDev logo" width={40} height={40} />
          <div>
            <h1>BirdDev</h1>
            <p className="muted">Dashboard</p>
          </div>
        </div>
        <div className="topbar-right">
          <div className="topbar-user">
            <button
              type="button"
              className={`user-chip ${path === '/account' ? 'user-chip-active' : ''}`}
              onClick={() => navigate('/account')}
              aria-label={`Account for ${user.name}`}
              title="Open account"
            >
              <span className="avatar" aria-hidden="true">
                {initial}
              </span>
              <span className="user-text">
                <span className="user-name">{user.name}</span>
                <span className="user-email">{user.email}</span>
              </span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void handleLogout()}
              disabled={loggingOut}
            >
              {loggingOut ? 'Signing out…' : 'Log out'}
            </button>
          </div>
        </div>
      </header>

      <main className="content">
        {actionError && (
          <p className="alert" role="alert">
            {actionError}
          </p>
        )}
        {path === '/account' ? (
          <AccountPage
            user={user}
            onBack={() => navigate('/')}
            onLogout={handleLogout}
            loggingOut={loggingOut}
          />
        ) : (
          <DashboardPage
            user={user}
            onOpenAccount={() => navigate('/account')}
            onLogout={handleLogout}
            loggingOut={loggingOut}
          />
        )}
      </main>

      <footer className="footer muted">
        Accounts are stored in the server&apos;s SQLite database and served by the BirdDev backend.
      </footer>
    </div>
  );
}
