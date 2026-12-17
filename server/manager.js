import fs from 'node:fs';
import path from 'node:path';
import { zipSync, unzipSync } from 'fflate';

const MAX_EDITOR_BYTES = 1024 * 1024;
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_RAW_BYTES = 8 * 1024 * 1024;
const MAX_UNZIPPED_BYTES = 12 * 1024 * 1024;
const MAX_ZIP_FILES = 300;
const MAX_LISTED_FILES = 1000;

export class ManagerError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ManagerError';
    this.status = status;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
};

const TEXT_EXTENSIONS = new Set([
  '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.json', '.map', '.txt', '.md',
  '.xml', '.svg', '.yml', '.yaml', '.csv', '.ts', '.tsx', '.jsx', '.webmanifest',
  '.env', '.gitignore', '.htaccess',
]);

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.avif', '.woff', '.woff2',
  '.ttf', '.otf', '.eot', '.pdf', '.zip', '.mp3', '.mp4', '.webm', '.wasm',
]);

export function mimeForPath(relPath) {
  return MIME[path.extname(relPath).toLowerCase()] || 'application/octet-stream';
}

function cleanRel(input, { allowEmpty = false } = {}) {
  if (typeof input !== 'string') throw new ManagerError(400, 'A valid path is required.');
  if (input.includes('\0')) throw new ManagerError(400, 'Invalid path.');
  const normalized = input.replaceAll('\\', '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new ManagerError(400, 'Absolute paths are not allowed.');
  }
  const segments = normalized.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  if (segments.some((segment) => segment === '..')) {
    throw new ManagerError(400, 'Parent-directory paths are not allowed.');
  }
  const rel = segments.join('/');
  if (!allowEmpty && !rel) throw new ManagerError(400, 'A file path is required.');
  if (rel.length > 240) throw new ManagerError(400, 'Path is too long.');
  return rel;
}

function resolveInside(baseDir, rel, options) {
  const safe = cleanRel(rel, options);
  const target = path.resolve(baseDir, safe);
  if (target !== baseDir && !target.startsWith(baseDir + path.sep)) {
    throw new ManagerError(400, 'Path is outside the managed site.');
  }
  return { safe, target };
}

function isBinary(rel, buffer) {
  const ext = path.extname(rel).toLowerCase();
  if (TEXT_EXTENSIONS.has(ext)) return false;
  if (BINARY_EXTENSIONS.has(ext)) return true;
  return buffer.includes(0);
}

function walkFiles(baseDir, limit = MAX_LISTED_FILES) {
  const files = [];
  function walk(dir, prefix) {
    if (files.length >= limit) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= limit) return;
      if (entry.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        let stat;
        try {
          stat = fs.statSync(full);
        } catch {
          continue;
        }
        files.push({
          path: rel,
          size: stat.size,
          updatedAt: stat.mtime.toISOString(),
        });
      }
    }
  }
  walk(baseDir, '');
  return files;
}

function decodeBase64(value, limit, label) {
  if (typeof value !== 'string') throw new ManagerError(400, `Provide ${label} as base64 content.`);
  const buffer = Buffer.from(value, 'base64');
  if (buffer.length > limit) throw new ManagerError(413, `${label} is too large.`);
  return buffer;
}

export function createManager({ dataDir }) {
  const rootDir = path.join(dataDir, 'manager');
  const stagingDir = path.join(rootDir, 'site');
  const deployedDir = path.join(rootDir, 'deployed');
  const metaFile = path.join(rootDir, 'meta.json');

  fs.mkdirSync(stagingDir, { recursive: true });
  fs.mkdirSync(deployedDir, { recursive: true });

  const emptyMeta = () => ({ lastDeployedAt: null, deployedFiles: 0, deployedBytes: 0 });

  function readMeta() {
    try {
      const parsed = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      return {
        lastDeployedAt: typeof parsed.lastDeployedAt === 'string' ? parsed.lastDeployedAt : null,
        deployedFiles: Number.isFinite(parsed.deployedFiles) ? parsed.deployedFiles : 0,
        deployedBytes: Number.isFinite(parsed.deployedBytes) ? parsed.deployedBytes : 0,
      };
    } catch {
      return emptyMeta();
    }
  }

  function saveMeta(meta) {
    fs.mkdirSync(rootDir, { recursive: true });
    fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2), 'utf8');
  }

  function prepareTarget(baseDir, rel) {
    const { safe, target } = resolveInside(baseDir, rel);
    const existing = fs.existsSync(target) ? fs.lstatSync(target) : null;
    if (existing && existing.isDirectory()) {
      throw new ManagerError(400, 'That path is a folder, not a file.');
    }
    if (existing && existing.isSymbolicLink()) {
      throw new ManagerError(400, 'Symbolic links are not allowed.');
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    return { safe, target };
  }

  function findExistingFile(baseDir, rel, options) {
    const { safe, target } = resolveInside(baseDir, rel, options);
    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      throw new ManagerError(404, `File "${safe}" was not found.`);
    }
    if (!stat.isFile()) throw new ManagerError(400, `"${safe}" is not a file.`);
    return { safe, target, stat };
  }

  function status() {
    const staging = walkFiles(stagingDir);
    const stagingBytes = staging.reduce((sum, file) => sum + file.size, 0);
    const meta = readMeta();
    return {
      stagingFiles: staging.length,
      stagingBytes,
      deployedFiles: meta.deployedFiles,
      deployedBytes: meta.deployedBytes,
      lastDeployedAt: meta.lastDeployedAt,
      publishedUrl: '/site/',
    };
  }

  return {
    deployedDir,

    listFiles() {
      return walkFiles(stagingDir);
    },

    status,

    readEditorFile(rel) {
      const { safe, target, stat } = findExistingFile(stagingDir, rel);
      if (stat.size > MAX_EDITOR_BYTES) {
        throw new ManagerError(413, 'File is too large for the text editor.');
      }
      const buffer = fs.readFileSync(target);
      const binary = isBinary(safe, buffer);
      return {
        path: safe,
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
        binary,
        content: binary ? null : buffer.toString('utf8'),
      };
    },

    writeTextFile(rel, content) {
      if (typeof content !== 'string') throw new ManagerError(400, 'Provide file content as text.');
      const bytes = Buffer.byteLength(content, 'utf8');
      if (bytes > MAX_EDITOR_BYTES) throw new ManagerError(413, 'File content is too large.');
      const { safe, target } = prepareTarget(stagingDir, rel);
      fs.writeFileSync(target, content, 'utf8');
      const stat = fs.statSync(target);
      return {
        path: safe,
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
      };
    },

    writeBase64File(rel, contentBase64) {
      const buffer = decodeBase64(contentBase64, MAX_UPLOAD_BYTES, 'Uploaded file');
      const { safe, target } = prepareTarget(stagingDir, rel);
      fs.writeFileSync(target, buffer);
      const stat = fs.statSync(target);
      return {
        path: safe,
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
      };
    },

    createFolder(rel) {
      const { safe, target } = resolveInside(stagingDir, rel);
      if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
        throw new ManagerError(400, 'That path is a file, not a folder.');
      }
      fs.mkdirSync(target, { recursive: true });
      return { path: safe };
    },

    deleteFile(rel) {
      const { safe, target } = resolveInside(stagingDir, rel);
      let stat;
      try {
        stat = fs.lstatSync(target);
      } catch {
        throw new ManagerError(404, `File "${safe}" was not found.`);
      }
      if (stat.isDirectory()) {
        throw new ManagerError(400, 'Folders cannot be removed with the file delete action.');
      }
      if (stat.isSymbolicLink()) throw new ManagerError(400, 'Symbolic links are not allowed.');
      fs.unlinkSync(target);
      return { path: safe };
    },

    importZip(contentBase64, baseRel = '') {
      const buffer = decodeBase64(contentBase64, MAX_UPLOAD_BYTES, 'ZIP archive');
      const base = baseRel ? cleanRel(baseRel, { allowEmpty: true }) : '';
      let entries;
      try {
        entries = unzipSync(new Uint8Array(buffer));
      } catch {
        throw new ManagerError(400, 'The uploaded ZIP archive could not be read.');
      }
      const files = Object.entries(entries).filter(([name]) => !name.endsWith('/'));
      if (files.length === 0) throw new ManagerError(400, 'The ZIP archive contains no files.');
      if (files.length > MAX_ZIP_FILES) throw new ManagerError(413, 'The ZIP archive has too many files.');

      let total = 0;
      const planned = [];
      for (const [name, bytes] of files) {
        let safeName;
        try {
          safeName = cleanRel(name);
        } catch (err) {
          throw new ManagerError(400, `Unsafe path in ZIP archive: ${err.message}`);
        }
        const combined = base ? `${base}/${safeName}` : safeName;
        const { target } = resolveInside(stagingDir, combined);
        total += bytes.byteLength;
        if (total > MAX_UNZIPPED_BYTES) {
          throw new ManagerError(413, 'The ZIP archive expands beyond the allowed size.');
        }
        planned.push({ target, bytes });
      }

      for (const item of planned) {
        fs.mkdirSync(path.dirname(item.target), { recursive: true });
        fs.writeFileSync(item.target, Buffer.from(item.bytes));
      }
      return { files: planned.length, bytes: total };
    },

    exportZip() {
      const files = walkFiles(stagingDir);
      const entries = {};
      let total = 0;
      for (const file of files) {
        const buffer = fs.readFileSync(path.join(stagingDir, file.path));
        total += buffer.byteLength;
        if (total > MAX_UNZIPPED_BYTES) {
          throw new ManagerError(413, 'Managed site is too large to export.');
        }
        entries[file.path] = new Uint8Array(buffer);
      }
      return Buffer.from(zipSync(entries));
    },

    deploy() {
      fs.rmSync(deployedDir, { recursive: true, force: true });
      fs.mkdirSync(deployedDir, { recursive: true });
      fs.cpSync(stagingDir, deployedDir, { recursive: true });
      const deployed = walkFiles(deployedDir);
      const meta = {
        lastDeployedAt: new Date().toISOString(),
        deployedFiles: deployed.length,
        deployedBytes: deployed.reduce((sum, file) => sum + file.size, 0),
      };
      saveMeta(meta);
      return { ...status(), deployedAt: meta.lastDeployedAt };
    },

    readRawFile(rel, { mode = 'staging' } = {}) {
      const baseDir = mode === 'deployed' ? deployedDir : stagingDir;
      const { safe, target, stat } = findExistingFile(baseDir, rel);
      if (stat.size > MAX_RAW_BYTES) throw new ManagerError(413, 'File is too large to serve.');
      return {
        path: safe,
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
        buffer: fs.readFileSync(target),
      };
    },
  };
}
