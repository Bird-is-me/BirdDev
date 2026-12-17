import { useCallback, useEffect, useState } from 'react';
import { SnippetLibrary } from './components/SnippetLibrary';
import { Toolbox } from './components/Toolbox';
import { api, type Stats } from './lib/api';

type Tab = 'snippets' | 'toolbox';

export default function App() {
  const [tab, setTab] = useState<Tab>('snippets');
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
            <p className="muted">Developer toolbox</p>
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

      <nav className="tabs" role="tablist" aria-label="Sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'snippets'}
          className={tab === 'snippets' ? 'tab tab-active' : 'tab'}
          onClick={() => setTab('snippets')}
        >
          Snippets
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'toolbox'}
          className={tab === 'toolbox' ? 'tab tab-active' : 'tab'}
          onClick={() => setTab('toolbox')}
        >
          Toolbox
        </button>
      </nav>

      <main className="content">
        {tab === 'snippets' ? <SnippetLibrary onLibraryChange={() => void loadStats()} /> : <Toolbox />}
      </main>

      <footer className="footer muted">
        BirdDev keeps your snippets on the server in a JSON store. Tools run entirely in your browser.
      </footer>
    </div>
  );
}
