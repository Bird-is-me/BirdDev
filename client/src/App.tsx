import { useCallback, useEffect, useState } from 'react';
import { SnippetLibrary } from './components/SnippetLibrary';
import { api, type Stats } from './lib/api';

export default function App() {
  const [stats, setStats] = useState<Stats | null>(null);

  const loadStats = useCallback(async () => {
    try {
      setStats(await api.stats());
    } catch {
      setStats(null);
    }
  }, []);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img className="logo" src="/bird.png" alt="BirdDev logo" width={40} height={40} />
          <div>
            <h1>BirdDev</h1>
            <p className="muted">Snippet library</p>
          </div>
        </div>
        {stats && (
          <dl className="statbar" aria-label="Library stats">
            <div>
              <dt>Snippets</dt>
              <dd>{stats.snippets}</dd>
            </div>
            <div>
              <dt>Languages</dt>
              <dd>{stats.languages}</dd>
            </div>
            <div>
              <dt>Tags</dt>
              <dd>{stats.tags}</dd>
            </div>
          </dl>
        )}
      </header>

      <main className="content">
        <SnippetLibrary onLibraryChange={() => void loadStats()} />
      </main>

      <footer className="footer muted">
        Snippets are stored in the server's SQLite database and served by the BirdDev backend.
      </footer>
    </div>
  );
}
