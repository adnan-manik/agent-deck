// The laptop's own Claude Code and Codex chats: listed, read and watched where those apps keep them,
// so the phone shows the same conversations as the desktop apps instead of copies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listSessions, getSessionInfo, renameSession } from '@anthropic-ai/claude-agent-sdk';
import { claudeTranscript } from './agents/claude.js';
import { findCodex, toItem } from './agents/codex.js';
import { rpcProcess, clip } from './agents/rpc.js';
import { withoutVoice } from './voice.js';

const CLAUDE_DIR = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
const CODEX_DIR = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
const READER_IDLE = 3 * 60_000;
export const nativeKey = (agent, nativeId) => `${agent}:${nativeId}`;

/* ---------- Claude Code ---------- */
async function claudeList(limit) {
  const list = await listSessions({ limit });
  return list.filter((s) => s.cwd).map((s) => ({
    id: nativeKey('claude', s.sessionId), agent: 'claude', nativeId: s.sessionId, cwd: s.cwd, updatedAt: s.lastModified,
    title: clip((s.customTitle || s.summary || withoutVoice(s.firstPrompt) || 'Untitled').replace(/\s+/g, ' '), 120),
  }));
}

/* ---------- Codex, through one app server kept for reading ---------- */
let reader = null, readerIdle = null;
async function codex(method, params) {
  clearTimeout(readerIdle);
  readerIdle = setTimeout(() => { reader?.rpc.kill(); reader = null; }, READER_IDLE);
  readerIdle.unref?.();
  if (!reader) {
    const exe = findCodex();
    if (!exe) throw new Error("Codex isn't installed on this laptop.");
    const rpc = rpcProcess(exe, ['app-server'], {
      cwd: os.homedir(), shell: /\.cmd$/i.test(exe), onNotify() {}, onRequest() { throw new Error('read only'); },
      onExit: () => { if (reader?.rpc === rpc) reader = null; },
    });
    reader = { rpc, ready: rpc.call('initialize', { clientInfo: { name: 'agent-deck', title: 'Agent Deck', version: '0.3.12' }, capabilities: null }).then(() => rpc.notify('initialized')) };
  }
  const { rpc, ready } = reader;
  await ready;
  return rpc.call(method, params);
}
async function codexList(limit) {
  const { data } = await codex('thread/list', { limit, sortKey: 'updated_at', sourceKinds: ['cli', 'vscode', 'exec', 'appServer'] });
  return data.filter((t) => t.cwd && !t.ephemeral).map((t) => ({
    id: nativeKey('codex', t.id), agent: 'codex', nativeId: t.id, cwd: t.cwd, updatedAt: t.updatedAt * 1000,
    title: clip((t.name || withoutVoice(t.preview) || 'Untitled').replace(/\s+/g, ' '), 120),
  }));
}
const userText = (content = []) => withoutVoice(content.map((c) => (c.type === 'text' ? c.text : c.path ? `[${path.basename(c.path)}]` : '')).filter(Boolean).join('\n'));
export async function codexTranscript(threadId) {
  const { thread } = await codex('thread/read', { threadId, includeTurns: true });
  const out = [];
  for (const turn of thread.turns || []) {
    for (const it of turn.items || []) {
      if (it.type === 'userMessage') { const text = userText(it.content); if (text.trim()) out.push({ id: it.id, kind: 'user', text }); continue; }
      const item = toItem(it);
      if (item) out.push(item.state === 'running' ? { ...item, state: turn.status === 'inProgress' ? 'running' : 'stopped' } : item);
    }
  }
  return { items: out.slice(-300), changedAt: thread.updatedAt * 1000 };
}
export const codexModels = () => codex('model/list', {}).then((r) => r.data.filter((m) => !m.hidden).map((m) => ({
  value: m.model, label: m.displayName, note: m.description, isDefault: m.isDefault,
  efforts: (m.supportedReasoningEfforts || []).map((e) => e.reasoningEffort), defaultEffort: m.defaultReasoningEffort,
})));

/* ---------- Both ---------- */
// Every chat on this laptop, newest first. An app that isn't installed, or fails, just adds nothing.
export async function nativeChats({ claude = 300, codex: c = 150 } = {}) {
  const [a, b] = await Promise.all([claudeList(claude).catch(() => []), codexList(c).catch(() => [])]);
  return [...a, ...b].sort((x, y) => y.updatedAt - x.updatedAt);
}

export async function transcript(chat) {
  if (chat.agent === 'codex') return codexTranscript(chat.nativeId);
  const [items, info] = await Promise.all([claudeTranscript(chat.nativeId, chat.cwd), getSessionInfo(chat.nativeId, { dir: chat.cwd }).catch(() => null)]);
  return { items, changedAt: info?.lastModified || 0 };
}

// A new name shows in the desktop app too.
export async function renameNative(chat, title) {
  if (chat.agent === 'claude') await renameSession(chat.nativeId, title, { dir: chat.cwd });
  else if (chat.agent === 'codex') await codex('thread/name/set', { threadId: chat.nativeId, name: title });
}

// Calls back with (agent, nativeId) when a chat file changes, or (null) when it can't tell which.
export function watchNative(changed) {
  const watchers = [];
  const watch = (dir, agent, idOf) => {
    try {
      watchers.push(fs.watch(dir, { recursive: true }, (_, file) => {
        const id = file && idOf(String(file));
        if (id) changed(agent, id);
      }));
    } catch { /* the app isn't installed, or this system can't watch folders */ }
  };
  watch(CLAUDE_DIR, 'claude', (f) => f.match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i)?.[1] || null);
  watch(CODEX_DIR, 'codex', (f) => f.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i)?.[1] || null);
  return () => { for (const w of watchers) w.close(); reader?.rpc.kill(); };
}
