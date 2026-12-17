import { useCallback, useEffect, useState } from 'react';
import { api, type DashboardSummary, type User } from '../lib/api';

type Props = {
  user: User;
  onOpenAccount: () => void;
  onLogout: () => Promise<void>;
  loggingOut: boolean;
};

function formatLongDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function DashboardPage({ user, onOpenAccount, onLogout, loggingOut }: Props) {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setSummary(await api.dashboard());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard, user.id]);

  return (
    <div className="dashboard" aria-busy={loading}>
      <section className="panel dash-hero" aria-labelledby="dashboard-heading">
        <div>
          <p className="eyebrow">Overview</p>
          <h2 id="dashboard-heading">Welcome back, {user.name}</h2>
          <p className="muted">A quick overview of your BirdDev account and service status.</p>
        </div>
        <div className="dash-actions">
          <button type="button" className="btn btn-primary" onClick={onOpenAccount}>
            View account
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void onLogout()}
            disabled={loggingOut}
          >
            {loggingOut ? 'Signing out…' : 'Log out'}
          </button>
        </div>
      </section>

      {error && (
        <p className="alert" role="alert">
          {error}
          <button type="button" className="link" onClick={() => void loadDashboard()}>
            Retry
          </button>
        </p>
      )}

      <section className="metric-grid" aria-label="Account stats">
        <article className="panel metric-card">
          <span className="metric-label">Days active</span>
          <strong className="metric-value">{summary ? summary.stats.daysActive : '—'}</strong>
          <span className="metric-note">Calendar days since joining</span>
        </article>
        <article className="panel metric-card">
          <span className="metric-label">Account status</span>
          <strong className="metric-value metric-text">
            {summary ? summary.stats.accountStatus : '—'}
          </strong>
          <span className="metric-note">Account access is enabled</span>
        </article>
        <article className="panel metric-card">
          <span className="metric-label">Member since</span>
          <strong className="metric-value metric-date">
            {summary ? formatLongDate(summary.stats.memberSince) : '—'}
          </strong>
          <span className="metric-note">Based on your account record</span>
        </article>
      </section>

      <div className="dash-grid">
        <section className="panel dash-card" aria-labelledby="summary-heading">
          <div className="dash-card-head">
            <h3 id="summary-heading">Account summary</h3>
            <button type="button" className="link dash-link" onClick={onOpenAccount}>
              Details
            </button>
          </div>
          <dl className="info-list">
            <div>
              <dt>Name</dt>
              <dd>{user.name}</dd>
            </div>
            <div>
              <dt>Email</dt>
              <dd>{user.email}</dd>
            </div>
            <div>
              <dt>Member since</dt>
              <dd>{formatLongDate(user.createdAt)}</dd>
            </div>
          </dl>
        </section>

        <section className="panel dash-card" aria-labelledby="system-heading">
          <div className="dash-card-head">
            <h3 id="system-heading">System status</h3>
            <span className="status-pill">{loading ? 'Checking…' : summary?.system.apiStatus ?? 'Unavailable'}</span>
          </div>
          <dl className="info-list">
            <div>
              <dt>API</dt>
              <dd>{summary?.system.apiStatus ?? '—'}</dd>
            </div>
            <div>
              <dt>Database</dt>
              <dd>{summary?.system.database ?? '—'}</dd>
            </div>
            <div>
              <dt>Server time</dt>
              <dd>{summary ? formatDateTime(summary.system.serverTime) : '—'}</dd>
            </div>
          </dl>
        </section>
      </div>
    </div>
  );
}
