import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_ITEMS = 500;

const SEED = [
  {
    title: 'Debounce helper',
    description: 'Trailing-edge debounce with cancel support.',
    language: 'javascript',
    tags: ['utils', 'async'],
    code: `export function debounce(fn, wait = 200) {
  let timer;
  const debounced = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  debounced.cancel = () => clearTimeout(timer);
  return debounced;
}`,
  },
  {
    title: 'SQL: latest row per group',
    description: 'Pick the newest row for each key using DISTINCT ON.',
    language: 'sql',
    tags: ['sql', 'postgres'],
    code: `SELECT DISTINCT ON (user_id) user_id, event, created_at
FROM events
ORDER BY user_id, created_at DESC;`,
  },
  {
    title: 'curl with status and timing',
    description: 'Print the HTTP status code and total request time.',
    language: 'bash',
    tags: ['cli', 'http'],
    code: `curl -sS -o /dev/null -w "%{http_code} %{time_total}s\\n" https://example.com`,
  },
];

function nowIso() {
  return new Date().toISOString();
}

/**
 * File-backed snippet store. Data lives in a single JSON file inside dataDir
 * so it survives process restarts. Writes are queued to avoid interleaving.
 */
export function createStore({ dataDir }) {
  const file = path.join(dataDir, 'snippets.json');
  let items = null; // null until first load
  let loading = null;
  let writeChain = Promise.resolve();

  async function persist() {
    const snapshot = JSON.stringify(items ?? [], null, 2);
    writeChain = writeChain
      .then(async () => {
        await fs.mkdir(dataDir, { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        await fs.writeFile(tmp, snapshot, 'utf8');
        await fs.rename(tmp, file);
      })
      .catch(() => {});
    return writeChain;
  }

  async function load() {
    if (items) return items;
    if (loading) return loading;
    loading = (async () => {
      try {
        const raw = await fs.readFile(file, 'utf8');
        const parsed = JSON.parse(raw);
        items = Array.isArray(parsed) ? parsed : [];
      } catch {
        items = SEED.map((seed, index) => ({
          id: randomUUID(),
          ...seed,
          createdAt: nowIso(),
          updatedAt: nowIso(),
          order: index,
        }));
        await persist();
      }
      return items;
    })();
    return loading;
  }

  return {
    async list({ q = '', tag = '' } = {}) {
      const all = await load();
      const needle = q.trim().toLowerCase();
      const tagNeedle = tag.trim().toLowerCase();
      return all
        .filter((item) => {
          if (tagNeedle && !item.tags.includes(tagNeedle)) return false;
          if (!needle) return true;
          return (
            item.title.toLowerCase().includes(needle) ||
            item.description.toLowerCase().includes(needle) ||
            item.code.toLowerCase().includes(needle) ||
            item.tags.some((t) => t.includes(needle))
          );
        })
        .sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0));
    },

    async tags() {
      const all = await load();
      const counts = new Map();
      for (const item of all) {
        for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
      return [...counts.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    },

    async get(id) {
      const all = await load();
      return all.find((item) => item.id === id) ?? null;
    },

    async create(input) {
      const all = await load();
      if (all.length >= MAX_ITEMS) {
        const err = new Error(`Snippet limit reached (${MAX_ITEMS}). Delete a snippet to add more.`);
        err.status = 409;
        throw err;
      }
      const stamp = nowIso();
      const item = {
        id: randomUUID(),
        ...input,
        createdAt: stamp,
        updatedAt: stamp,
      };
      all.unshift(item);
      await persist();
      return item;
    },

    async update(id, input) {
      const all = await load();
      const index = all.findIndex((item) => item.id === id);
      if (index === -1) return null;
      const updated = { ...all[index], ...input, id, updatedAt: nowIso() };
      all[index] = updated;
      await persist();
      return updated;
    },

    async remove(id) {
      const all = await load();
      const index = all.findIndex((item) => item.id === id);
      if (index === -1) return false;
      all.splice(index, 1);
      await persist();
      return true;
    },

    async stats() {
      const all = await load();
      const languages = new Set(all.map((item) => item.language));
      const tagSet = new Set(all.flatMap((item) => item.tags));
      return { snippets: all.length, languages: languages.size, tags: tagSet.size };
    },
  };
}
