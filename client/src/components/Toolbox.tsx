import { useState } from 'react';

function fail(message: string) {
  return { output: '', error: message };
}

function ok(output: string) {
  return { output, error: '' };
}

export function Toolbox() {
  return (
    <div className="toolbox">
      <JsonTool />
      <EncodingTool />
      <TimestampTool />
      <UuidTool />
      <HashTool />
    </div>
  );
}

function JsonTool() {
  const [input, setInput] = useState('');
  const [result, setResult] = useState({ output: '', error: '' });

  const run = (mode: 'pretty' | 'minify' | 'validate') => {
    const raw = input.trim();
    if (!raw) {
      setResult(fail('Paste some JSON first.'));
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      setResult(fail(err instanceof Error ? err.message : 'Invalid JSON.'));
      return;
    }
    if (mode === 'validate') {
      setResult(ok('Valid JSON ✓'));
      return;
    }
    setResult(ok(mode === 'pretty' ? JSON.stringify(parsed, null, 2) : JSON.stringify(parsed)));
  };

  return (
    <section className="panel tool" aria-labelledby="json-tool">
      <h2 id="json-tool">JSON formatter</h2>
      <p className="muted">Format, minify, or validate a JSON payload locally in your browser.</p>
      <textarea
        rows={7}
        spellCheck={false}
        value={input}
        onChange={(event) => setInput(event.target.value)}
        placeholder='{"hello":"world","nums":[1,2,3]}'
        aria-label="JSON input"
      />
      <div className="tool-actions">
        <button type="button" className="btn btn-primary" onClick={() => run('pretty')}>
          Format
        </button>
        <button type="button" className="btn" onClick={() => run('minify')}>
          Minify
        </button>
        <button type="button" className="btn" onClick={() => run('validate')}>
          Validate
        </button>
      </div>
      {result.error && (
        <p className="alert" role="alert">
          {result.error}
        </p>
      )}
      {result.output && (
        <pre className="code" aria-live="polite">
          <code>{result.output}</code>
        </pre>
      )}
    </section>
  );
}

function EncodingTool() {
  const [mode, setMode] = useState<'base64' | 'url'>('base64');
  const [direction, setDirection] = useState<'encode' | 'decode'>('encode');
  const [input, setInput] = useState('');
  const [result, setResult] = useState({ output: '', error: '' });

  const run = () => {
    if (!input) {
      setResult(fail('Enter some text to transform.'));
      return;
    }
    try {
      if (mode === 'base64') {
        if (direction === 'encode') {
          const bytes = new TextEncoder().encode(input);
          let binary = '';
          bytes.forEach((byte) => {
            binary += String.fromCharCode(byte);
          });
          setResult(ok(btoa(binary)));
        } else {
          const binary = atob(input.trim());
          const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
          setResult(ok(new TextDecoder().decode(bytes)));
        }
      } else {
        setResult(ok(direction === 'encode' ? encodeURIComponent(input) : decodeURIComponent(input.trim())));
      }
    } catch {
      setResult(fail(mode === 'base64' ? 'Not valid base64 input.' : 'Not valid URL-encoded input.'));
    }
  };

  return (
    <section className="panel tool" aria-labelledby="encoding-tool">
      <h2 id="encoding-tool">Base64 &amp; URL encoding</h2>
      <p className="muted">Encode or decode text as Base64 or percent-encoded URL text.</p>
      <div className="segmented" role="group" aria-label="Encoding type">
        <button
          type="button"
          className={mode === 'base64' ? 'seg-active' : ''}
          onClick={() => setMode('base64')}
        >
          Base64
        </button>
        <button type="button" className={mode === 'url' ? 'seg-active' : ''} onClick={() => setMode('url')}>
          URL
        </button>
      </div>
      <div className="segmented" role="group" aria-label="Direction">
        <button
          type="button"
          className={direction === 'encode' ? 'seg-active' : ''}
          onClick={() => setDirection('encode')}
        >
          Encode
        </button>
        <button
          type="button"
          className={direction === 'decode' ? 'seg-active' : ''}
          onClick={() => setDirection('decode')}
        >
          Decode
        </button>
      </div>
      <textarea
        rows={4}
        spellCheck={false}
        value={input}
        onChange={(event) => setInput(event.target.value)}
        placeholder="Type or paste text…"
        aria-label="Text to transform"
      />
      <div className="tool-actions">
        <button type="button" className="btn btn-primary" onClick={run}>
          {direction === 'encode' ? 'Encode' : 'Decode'}
        </button>
      </div>
      {result.error && (
        <p className="alert" role="alert">
          {result.error}
        </p>
      )}
      {result.output && (
        <pre className="code" aria-live="polite">
          <code>{result.output}</code>
        </pre>
      )}
    </section>
  );
}

function TimestampTool() {
  const [value, setValue] = useState('');
  const [out, setOut] = useState<{ label: string; value: string }[]>([]);

  const convert = () => {
    const raw = value.trim();
    if (!raw) {
      setOut([]);
      return;
    }
    let date: Date | null = null;
    if (/^\d{9,13}$/.test(raw)) {
      const num = Number(raw);
      date = new Date(raw.length <= 10 ? num * 1000 : num);
    } else {
      const parsed = new Date(raw);
      if (!Number.isNaN(parsed.getTime())) date = parsed;
    }
    if (!date || Number.isNaN(date.getTime())) {
      setOut([{ label: 'Error', value: 'Could not parse that date or timestamp.' }]);
      return;
    }
    const seconds = Math.floor(date.getTime() / 1000);
    setOut([
      { label: 'Unix (seconds)', value: String(seconds) },
      { label: 'Unix (milliseconds)', value: String(date.getTime()) },
      { label: 'ISO 8601', value: date.toISOString() },
      { label: 'UTC', value: date.toUTCString() },
      { label: 'Local', value: date.toLocaleString() },
    ]);
  };

  return (
    <section className="panel tool" aria-labelledby="timestamp-tool">
      <h2 id="timestamp-tool">Unix timestamp converter</h2>
      <p className="muted">Enter a Unix timestamp (seconds or ms) or a date string.</p>
      <div className="tool-actions">
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="1700000000 or 2025-01-01T12:00:00Z"
          aria-label="Timestamp or date"
        />
        <button type="button" className="btn btn-primary" onClick={convert}>
          Convert
        </button>
        <button type="button" className="btn" onClick={() => setValue(String(Math.floor(Date.now() / 1000)))}>
          Now
        </button>
      </div>
      {out.length > 0 && (
        <dl className="kv" aria-live="polite">
          {out.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function UuidTool() {
  const [ids, setIds] = useState<string[]>([]);
  const generate = (count: number) => {
    const next: string[] = [];
    for (let i = 0; i < count; i += 1) next.push(crypto.randomUUID());
    setIds(next);
  };

  return (
    <section className="panel tool" aria-labelledby="uuid-tool">
      <h2 id="uuid-tool">UUID generator</h2>
      <p className="muted">Generate cryptographically random v4 UUIDs.</p>
      <div className="tool-actions">
        <button type="button" className="btn btn-primary" onClick={() => generate(1)}>
          Generate 1
        </button>
        <button type="button" className="btn" onClick={() => generate(5)}>
          Generate 5
        </button>
      </div>
      {ids.length > 0 && (
        <pre className="code" aria-live="polite">
          <code>{ids.join('\n')}</code>
        </pre>
      )}
    </section>
  );
}

function HashTool() {
  const [input, setInput] = useState('');
  const [digest, setDigest] = useState<{ sha256?: string; error?: string }>({});

  const run = async () => {
    if (!input) {
      setDigest({ error: 'Enter text to hash.' });
      return;
    }
    if (!globalThis.crypto?.subtle) {
      setDigest({ error: 'Web Crypto is not available in this context.' });
      return;
    }
    const bytes = new TextEncoder().encode(input);
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const hex = [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    setDigest({ sha256: hex });
  };

  return (
    <section className="panel tool" aria-labelledby="hash-tool">
      <h2 id="hash-tool">SHA-256 hash</h2>
      <p className="muted">Hash text with SHA-256 using the browser Web Crypto API.</p>
      <textarea
        rows={3}
        value={input}
        onChange={(event) => setInput(event.target.value)}
        placeholder="Text to hash…"
        aria-label="Text to hash"
      />
      <div className="tool-actions">
        <button type="button" className="btn btn-primary" onClick={() => void run()}>
          Hash
        </button>
      </div>
      {digest.error && (
        <p className="alert" role="alert">
          {digest.error}
        </p>
      )}
      {digest.sha256 && (
        <pre className="code" aria-live="polite">
          <code>{digest.sha256}</code>
        </pre>
      )}
    </section>
  );
}
