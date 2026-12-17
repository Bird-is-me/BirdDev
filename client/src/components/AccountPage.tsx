import type { User } from '../lib/api';

type Props = {
  user: User;
  onBack: () => void;
  onLogout: () => Promise<void>;
  loggingOut: boolean;
};

function formatJoined(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
}

export function AccountPage({ user, onBack, onLogout, loggingOut }: Props) {
  const initial = user.name.trim().charAt(0).toUpperCase() || '?';

  return (
    <section className="panel account-card" aria-labelledby="account-heading">
      <div className="account-head">
        <span className="avatar avatar-lg" aria-hidden="true">
          {initial}
        </span>
        <div>
          <h2 id="account-heading">User account</h2>
          <p className="muted">Profile details for {user.name}</p>
        </div>
      </div>

      <dl className="account-grid">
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
          <dd>{formatJoined(user.createdAt)}</dd>
        </div>
      </dl>

      <div className="account-actions">
        <button type="button" className="btn" onClick={onBack} disabled={loggingOut}>
          Back to dashboard
        </button>
        <button type="button" className="btn btn-danger" onClick={() => void onLogout()} disabled={loggingOut}>
          {loggingOut ? 'Signing out…' : 'Log out'}
        </button>
      </div>
    </section>
  );
}
