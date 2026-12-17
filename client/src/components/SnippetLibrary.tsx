import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError, type Snippet, type SnippetInput } from '../lib/api';

type Draft = {
  title: string;
  description: string;
  language: string;
  tagsText: string;
  code: string;
};

const LANGUAGES = ['javascript', 'typescript', 'python', 'sql', 'bash', 'go', 'html', 'css', 'json', 'text'];

const EMPTY_DRAFT: Draft = { title: '', description: '', language: 'javascript', tagsText: '', code: '' };

function draftFrom(snippet: Snippet): Draft {
  return {
    title: snippet.title,
    description: snippet.description,
    language: snippet.language,
    tagsText: snippet.tags.join(', '),
    code: snippet.code,
  };
}

function parseTags(text: string): string[] {
  return text
    .split(',')
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean);
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function SnippetLibrary({ onLibraryChange }: { onLibraryChange: () => void }) {
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  const [tags, setTags] = useState<{ name: string; count: number }[]>([]);
  const [query, setQuery] = useState('');
  const [activeTag, setActiveTag] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [list, tagList] = await Promise.all([
        api.listSnippets({ q: query, tag: activeTag }),
        api.tags(),
      ]);
      setSnippets(list);
      setTags(tagList);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load snippets.');
    } finally {
      setLoading(false);
    }
  }, [query, activeTag]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void refresh();
    }, 200);
    return () => clearTimeout(timer);
  }, [refresh]);

  const openCreate = () => {
    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setFieldErrors({});
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (snippet: Snippet) => {
    setEditingId(snippet.id);
    setDraft(draftFrom(snippet));
    setFieldErrors({});
    setFormError(null);
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setFieldErrors({});
    setFormError(null);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setFieldErrors({});
    setFormError(null);
    const payload: SnippetInput = {
      title: draft.title,
      description: draft.description,
      language: draft.language,
      tags: parseTags(draft.tagsText),
      code: draft.code,
    };
    try {
      if (editingId) {
        await api.updateSnippet(editingId, payload);
      } else {
        await api.createSnippet(payload);
      }
      closeForm();
      await refresh();
      onLibraryChange();
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFieldErrors(err.fields);
      setFormError(err instanceof Error ? err.message : 'Could not save the snippet.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (snippet: Snippet) => {
    if (!window.confirm(`Delete "${snippet.title}"? This cannot be undone.`)) return;
    try {
      await api.deleteSnippet(snippet.id);
      if (editingId === snippet.id) closeForm();
      await refresh();
      onLibraryChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the snippet.');
    }
  };

  const handleCopy = async (snippet: Snippet) => {
    try {
      await navigator.clipboard.writeText(snippet.code);
      setCopiedId(snippet.id);
      setTimeout(() => setCopiedId((current) => (current === snippet.id ? null : current)), 1600);
    } catch {
      setError('Clipboard access was blocked by the browser.');
    }
  };

  const heading = useMemo(() => {
    if (loading) return 'Loading snippets…';
    const count = snippets.length;
    const total = tags.reduce((sum, tag) => sum, 0);
    void total;
    if (query || activeTag) {
      return `${count} matching snippet${count === 1 ? '' : 's'}`;
    }
    return `${count} snippet${count === 1 ? '' : 's'} in your library`;
  }, [loading, snippets.length, query, activeTag, tags]);

  return (
    <section className="panel" aria-labelledby="snippets-heading">
      <div className="panel-head">
        <div>
          <h2 id="snippets-heading">Snippet Library</h2>
          <p className="muted">{heading}</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openCreate}>
          + New snippet
        </button>
      </div>

      <div className="filters">
        <label className="search">
          <span className="sr-only">Search snippets</span>
          <input
            type="search"
            placeholder="Search title, code, or tags…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="tag-filter" role="group" aria-label="Filter by tag">
          <button
            type="button"
            className={`chip ${activeTag === '' ? 'chip-active' : ''}`}
            onClick={() => setActiveTag('')}
          >
            All
          </button>
          {tags.map((tag) => (
            <button
              key={tag.name}
              type="button"
              className={`chip ${activeTag === tag.name ? 'chip-active' : ''}`}
              onClick={() => setActiveTag(activeTag === tag.name ? '' : tag.name)}
            >
              {tag.name}
              <span className="chip-count">{tag.count}</span>
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p className="alert" role="alert">
          {error}
          <button type="button" className="link" onClick={() => void refresh()}>
            Retry
          </button>
        </p>
      )}

      {formOpen && (
        <form className="snippet-form" onSubmit={handleSubmit}>
          <h3>{editingId ? 'Edit snippet' : 'New snippet'}</h3>
          <div className="form-grid">
            <label>
              <span>Title</span>
              <input
                value={draft.title}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                required
                maxLength={120}
                placeholder="e.g. Debounce helper"
              />
              {fieldErrors.title && <em className="field-error">{fieldErrors.title}</em>}
            </label>
            <label>
              <span>Language</span>
              <select
                value={LANGUAGES.includes(draft.language) ? draft.language : '__other'}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    language: event.target.value === '__other' ? '' : event.target.value,
                  })
                }
              >
                {LANGUAGES.map((lang) => (
                  <option key={lang} value={lang}>
                    {lang}
                  </option>
                ))}
                <option value="__other">other…</option>
              </select>
              {(draft.language === '' || !LANGUAGES.includes(draft.language)) && (
                <input
                  value={draft.language}
                  onChange={(event) => setDraft({ ...draft, language: event.target.value })}
                  placeholder="custom language"
                  maxLength={30}
                />
              )}
            </label>
            <label className="full">
              <span>Description</span>
              <input
                value={draft.description}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                maxLength={300}
                placeholder="What does this snippet do?"
              />
            </label>
            <label className="full">
              <span>Tags (comma separated)</span>
              <input
                value={draft.tagsText}
                onChange={(event) => setDraft({ ...draft, tagsText: event.target.value })}
                placeholder="utils, async"
              />
            </label>
            <label className="full">
              <span>Code</span>
              <textarea
                value={draft.code}
                onChange={(event) => setDraft({ ...draft, code: event.target.value })}
                required
                rows={10}
                spellCheck={false}
                placeholder="Paste your code here…"
              />
              {fieldErrors.code && <em className="field-error">{fieldErrors.code}</em>}
            </label>
          </div>
          {formError && (
            <p className="alert" role="alert">
              {formError}
            </p>
          )}
          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : editingId ? 'Save changes' : 'Create snippet'}
            </button>
            <button type="button" className="btn" onClick={closeForm} disabled={saving}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {!loading && snippets.length === 0 ? (
        <p className="empty">
          {query || activeTag ? 'No snippets match that filter.' : 'Your library is empty. Add your first snippet.'}
        </p>
      ) : (
        <ul className="snippet-list">
          {snippets.map((snippet) => (
            <li key={snippet.id} className="snippet">
              <div className="snippet-head">
                <div>
                  <h3>{snippet.title}</h3>
                  {snippet.description && <p className="muted">{snippet.description}</p>}
                </div>
                <div className="snippet-actions">
                  <button type="button" className="btn btn-sm" onClick={() => void handleCopy(snippet)}>
                    {copiedId === snippet.id ? 'Copied' : 'Copy'}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => openEdit(snippet)}>
                    Edit
                  </button>
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => void handleDelete(snippet)}>
                    Delete
                  </button>
                </div>
              </div>
              <pre className="code">
                <code>{snippet.code}</code>
              </pre>
              <div className="snippet-meta">
                <span className="lang">{snippet.language}</span>
                {snippet.tags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className="chip chip-sm"
                    onClick={() => setActiveTag(tag)}
                    title={`Filter by ${tag}`}
                  >
                    #{tag}
                  </button>
                ))}
                <span className="muted">Updated {formatDate(snippet.updatedAt)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
