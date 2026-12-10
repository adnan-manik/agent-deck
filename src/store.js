// Files on disk: settings, paired phones, chats and tasks. Everything lives in ~/.agent-deck.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const HOME = process.env.AGENT_DECK_HOME || path.join(os.homedir(), '.agent-deck');
export const PORT = Number(process.env.AGENT_DECK_PORT || 47400);
const CHATS = path.join(HOME, 'chats');
fs.mkdirSync(CHATS, { recursive: true });

export const newId = (n = 9) => crypto.randomBytes(n).toString('base64url');

export function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(HOME, name), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`${name} in ${HOME} can't be read: ${e.message}`);
  }
}

// Write to a temporary file first, and onto the disk before it takes the old one's place, so a crash or a power cut
// never leaves a half-written file, or one full of zeros.
export function writeJson(name, value) {
  const file = path.join(HOME, name);
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// Settings are re-read when the file changes, so the command line and the service stay in step.
const cache = { at: 0, value: null };
export function config() {
  let at = 0;
  try { at = fs.statSync(path.join(HOME, 'config.json')).mtimeMs; } catch { /* first run */ }
  if (!cache.value || cache.at !== at) {
    cache.value = readJson('config.json', null) || {};
    cache.at = at;
    if (!cache.value.id) saveConfig({ id: newId(), name: os.hostname(), phones: [] });
  }
  return cache.value;
}
export function saveConfig(change) {
  cache.value = { ...cache.value, ...change };
  writeJson('config.json', cache.value);
  cache.at = fs.statSync(path.join(HOME, 'config.json')).mtimeMs;
  return cache.value;
}

// A chat's messages are one JSON line each. A later line with the same id replaces the earlier one.
const logFile = (id) => path.join(CHATS, `${id}.jsonl`);
export const appendItem = (chatId, item) => fs.appendFileSync(logFile(chatId), JSON.stringify(item) + '\n', { mode: 0o600 });
export const replaceLog = (chatId, items) => fs.writeFileSync(logFile(chatId), items.map((i) => JSON.stringify(i) + '\n').join(''), { mode: 0o600 });
export const deleteLog = (chatId) => fs.rmSync(logFile(chatId), { force: true });
export function loadItems(chatId) {
  const items = new Map();
  let text = '';
  try { text = fs.readFileSync(logFile(chatId), 'utf8'); } catch { return items; }
  for (const line of text.split('\n')) {
    if (!line) continue;
    try { const it = JSON.parse(line); items.set(it.id, it); } catch { /* a line cut off by a crash */ }
  }
  return items;
}

export function audit(what, detail = '') {
  fs.appendFileSync(path.join(HOME, 'activity.log'), `${new Date().toISOString()}  ${what}  ${detail}\n`, { mode: 0o600 });
}

// A child process must not think it runs inside another agent's session.
export function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDE|ANTHROPIC_|AGENT_DECK)/i.test(k) && k !== 'ANTHROPIC_API_KEY') delete env[k];
  return env;
}

// A secret that lets this laptop's own programs (the texting tools in mcp.js) reach the service.
// Made once and never changed, so sessions that are open during an update keep working.
export function localKey() {
  const file = path.join(HOME, 'local.key');
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { /* not made yet */ }
  const key = crypto.randomBytes(32).toString('hex');
  try { fs.writeFileSync(file, key, { flag: 'wx', mode: 0o600 }); return key; } catch { return fs.readFileSync(file, 'utf8').trim(); }
}
