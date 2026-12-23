// Files for the phone: browse a project, open a file in pieces, and receive photos and files to attach to a message.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, newId } from './store.js';

const PIECE = 256 * 1024; // the relay carries at most 512 KB per message, and base64 adds a third
export const MAX_FILE = 10 * 1024 * 1024; // what the phone can send
export const MAX_READ = 50 * 1024 * 1024; // what the phone can open: a phone video is often bigger than 10 MB
const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon',
  pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', apk: 'application/vnd.android.package-archive',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', avi: 'video/x-msvideo', '3gp': 'video/3gpp',
  heic: 'image/heic', avif: 'image/avif',
};
const TEXT = /^(txt|md|markdown|json|jsonl|js|mjs|cjs|ts|tsx|jsx|css|scss|html?|xml|ya?ml|toml|ini|cfg|conf|env|log|csv|tsv|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|bash|ps1|psm1|bat|cmd|sql|gitignore|dockerfile|lock|gradle|properties|vue|svelte|swift|dart|lua|r|tex)$/i;
export function typeOf(file) {
  const ext = path.extname(file).slice(1).toLowerCase() || path.basename(file).toLowerCase();
  return TYPES[ext] || (TEXT.test(ext) ? 'text/plain' : 'application/octet-stream');
}

// A folder's folders and files, folders first.
export function listFiles({ path: dir }) {
  const full = path.resolve(String(dir || ''));
  const entries = fs.readdirSync(full, { withFileTypes: true }).filter((d) => !/^(\$|node_modules$|\.git$)/.test(d.name));
  const out = entries.map((d) => {
    const p = path.join(full, d.name);
    let size = 0, modified = 0;
    try { const st = fs.statSync(p); size = st.size; modified = st.mtimeMs; } catch { /* a broken link */ }
    return { name: d.name, path: p, dir: d.isDirectory(), size, modified };
  }).sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const up = path.dirname(full);
  return { path: full, parent: up === full ? null : up, entries: out.slice(0, 1000) };
}

// What the paths an agent mentions are: a file (with its size and kind), a folder, or nothing at all. A path that isn't
// absolute is looked up in the chat's folder. The phone makes the files among them something you can tap.
export function fileInfo({ paths, cwd }) {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  return (Array.isArray(paths) ? paths : []).slice(0, 200).map((given) => {
    const p = String(given || '').trim();
    const full = p.startsWith('~') ? path.join(home, p.slice(1)) : path.resolve(String(cwd || home), p);
    try {
      const st = fs.statSync(full);
      if (st.isDirectory()) return { path: p, full, kind: 'folder' };
      return { path: p, full, kind: 'file', name: path.basename(full), size: st.size, type: typeOf(full), modified: st.mtimeMs };
    } catch { return { path: p, kind: 'none' }; }
  });
}

// One piece of a file, as base64. The phone asks for the next piece until it has the whole file.
export function readFile({ path: file, offset = 0 }) {
  const full = path.resolve(String(file || ''));
  const st = fs.statSync(full);
  if (st.isDirectory()) throw new Error('That is a folder.');
  if (st.size > MAX_READ) throw new Error(`This file is ${(st.size / 1048576).toFixed(1)} MB. The phone can open files up to ${MAX_READ / 1048576} MB.`);
  const fd = fs.openSync(full, 'r');
  try {
    const buf = Buffer.alloc(Math.min(PIECE, Math.max(0, st.size - offset)));
    const n = fs.readSync(fd, buf, 0, buf.length, offset);
    return { name: path.basename(full), path: full, size: st.size, type: typeOf(full), offset, data: buf.subarray(0, n).toString('base64'), done: offset + n >= st.size };
  } finally { fs.closeSync(fd); }
}

// Photos and files sent from the phone go to ~/.agent-deck/uploads/<chat>, and the message names where they are.
export const uploadDir = (chatId) => path.join(HOME, 'uploads', String(chatId || 'misc').replace(/[^\w-]/g, ''));
const uploads = new Map(); // upload id -> { file, size }
export function receive({ chatId, upload, name, data, done }) {
  let u = upload && uploads.get(upload);
  if (!u) {
    if (upload) throw new Error('That upload expired. Attach the file again.');
    const safe = String(name || 'file').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(-100) || 'file';
    const dir = uploadDir(chatId);
    fs.mkdirSync(dir, { recursive: true });
    let file = path.join(dir, safe);
    if (fs.existsSync(file)) file = path.join(dir, `${Date.now()}-${safe}`);
    u = { file, size: 0, id: newId() };
    uploads.set(u.id, u);
    fs.writeFileSync(file, '', { mode: 0o600 });
  }
  const buf = Buffer.from(String(data || ''), 'base64');
  u.size += buf.length;
  if (u.size > MAX_FILE) { uploads.delete(u.id); fs.rmSync(u.file, { force: true }); throw new Error('Files can be up to 10 MB.'); }
  fs.appendFileSync(u.file, buf);
  if (done) uploads.delete(u.id);
  return { upload: u.id, path: u.file };
}
