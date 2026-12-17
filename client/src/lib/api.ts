export type Snippet = {
  id: string;
  title: string;
  description: string;
  language: string;
  tags: string[];
  code: string;
  createdAt: string;
  updatedAt: string;
};

export type SnippetInput = {
  title: string;
  description: string;
  language: string;
  tags: string[];
  code: string;
};

export type Stats = { snippets: number; languages: number; tags: number };

export type User = {
  id: number;
  email: string;
  name: string;
  createdAt: string;
};

export type SignupInput = { name: string; email: string; password: string };
export type LoginInput = { email: string; password: string };

export class ApiError extends Error {
  fields?: Record<string, string>;
  constructor(message: string, fields?: Record<string, string>) {
    super(message);
    this.name = 'ApiError';
    this.fields = fields;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      window.dispatchEvent(new Event('birddev:unauthorized'));
    }
    const error = (payload as { error?: { message?: string; fields?: Record<string, string> } } | null)?.error;
    throw new ApiError(error?.message ?? `Request failed (${res.status})`, error?.fields);
  }
  return payload as T;
}

export const api = {
  me: () => request<{ user: User | null }>('/api/auth/me').then((r) => r.user),
  signup: (input: SignupInput) =>
    request<{ user: User }>('/api/auth/signup', { method: 'POST', body: JSON.stringify(input) }).then(
      (r) => r.user,
    ),
  login: (input: LoginInput) =>
    request<{ user: User }>('/api/auth/login', { method: 'POST', body: JSON.stringify(input) }).then(
      (r) => r.user,
    ),
  logout: () => request<void>('/api/auth/logout', { method: 'POST' }),
  listSnippets: (params: { q?: string; tag?: string } = {}) => {
    const search = new URLSearchParams();
    if (params.q) search.set('q', params.q);
    if (params.tag) search.set('tag', params.tag);
    const query = search.toString();
    return request<{ snippets: Snippet[] }>(`/api/snippets${query ? `?${query}` : ''}`).then((r) => r.snippets);
  },
  tags: () => request<{ tags: { name: string; count: number }[] }>('/api/tags').then((r) => r.tags),
  stats: () => request<Stats>('/api/stats'),
  createSnippet: (input: SnippetInput) =>
    request<{ snippet: Snippet }>('/api/snippets', { method: 'POST', body: JSON.stringify(input) }).then(
      (r) => r.snippet,
    ),
  updateSnippet: (id: string, input: Partial<SnippetInput>) =>
    request<{ snippet: Snippet }>(`/api/snippets/${id}`, { method: 'PUT', body: JSON.stringify(input) }).then(
      (r) => r.snippet,
    ),
  deleteSnippet: (id: string) => request<void>(`/api/snippets/${id}`, { method: 'DELETE' }),
};
