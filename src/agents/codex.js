// Codex, through its app server. It ships with the Codex desktop app, so a separate install isn't needed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { newId } from '../store.js';
import { rpcProcess, pendingRequests, clip } from './rpc.js';

// What Codex may do without asking. "Auto" is Codex's own default: it works in the folder and asks for anything more.
export const MODES = {
  auto: { approvalPolicy: 'on-request', sandbox: 'workspace-write', sandboxPolicy: { type: 'workspaceWrite' } },
  ask: { approvalPolicy: 'untrusted', sandbox: 'workspace-write', sandboxPolicy: { type: 'workspaceWrite' } },
  edits: { approvalPolicy: 'on-request', sandbox: 'workspace-write', sandboxPolicy: { type: 'workspaceWrite' } },
  plan: { approvalPolicy: 'on-request', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly' } },
  full: { approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } },
};
const modeOf = (chat) => MODES[chat.mode] || MODES.auto;

// The app keeps each version in its own folder, so look for the newest one every time.
export function findCodex() {
  if (process.env.AGENT_DECK_CODEX !== undefined) return process.env.AGENT_DECK_CODEX || null; // used by the tests
  const dir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'OpenAI', 'Codex', 'bin');
  try {
    const found = fs.readdirSync(dir).map((d) => path.join(dir, d, 'codex.exe')).filter((f) => fs.existsSync(f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (found[0]) return found[0];
  } catch { /* the app isn't installed */ }
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['codex'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const hits = out.split(/\r?\n/).filter(Boolean);
    return hits.find((f) => /\.(exe|cmd)$/i.test(f)) || hits[0] || null;
  } catch { return null; }
}

function phoneBridgeOff() {
  try {
    const toml = fs.readFileSync(path.join(os.homedir(), '.codex', 'config.toml'), 'utf8');
    return /^\[mcp_servers\.phone\]/m.test(toml) ? { 'mcp_servers.phone.enabled': false } : null;
  } catch { return null; }
}

const shortCommand = (c) => c.replace(/^"?[^"]*powershell(\.exe)?"?( -NoProfile)? -Command /i, '').replace(/^(['"])([\s\S]*)\1$/, '$2');

export function toItem(it) {
  if (it.type === 'agentMessage') return { id: it.id, kind: 'agent', text: it.text };
  const state = { inProgress: 'running', completed: 'done', failed: 'failed', declined: 'failed' }[it.status] || 'done';
  if (it.type === 'commandExecution') return { id: it.id, kind: 'tool', title: 'Run command', detail: clip(shortCommand(it.command), 300), body: it.command, output: clip(it.aggregatedOutput, 4000), state };
  if (it.type === 'fileChange') {
    const files = it.changes.map((c) => path.basename(c.path)).join(', ');
    return { id: it.id, kind: 'tool', title: 'Edit', detail: clip(files, 300), body: clip(it.changes.map((c) => `${c.path}\n${c.diff || ''}`).join('\n\n'), 6000), state, ...(it.changes.length === 1 ? { file: it.changes[0].path } : {}) };
  }
  if (it.type === 'mcpToolCall') return { id: it.id, kind: 'tool', title: `${it.server}: ${it.tool}`, detail: '', body: clip(it.arguments, 3000), state };
  if (it.type === 'webSearch') return { id: it.id, kind: 'tool', title: 'Search the web', detail: clip(it.query, 300), state: 'done' };
  if (it.type === 'imageView') return { id: it.id, kind: 'tool', title: 'Look at image', detail: path.basename(it.path || ''), state: 'done', file: it.path };
  if (it.type === 'plan' && it.text) return { id: it.id, kind: 'tool', title: 'Update plan', detail: '', body: clip(it.text, 4000), state: 'done' };
  return null;
}

export function createCodex({ chat, emit }) {
  let rpc = null, turnId = null, ready = null, model = null;
  const requests = pendingRequests(emit);
  const items = new Map(); // what each running step is, so an approval can show it
  const byServerId = new Map();

  function onNotify(method, p) {
    if (method === 'item/started' || method === 'item/completed') {
      const it = toItem(p.item);
      if (!it) return;
      items.set(it.id, it);
      const unfinished = method === 'item/started' && it.kind === 'agent';
      emit('item', unfinished ? { ...it, live: true } : it);
    } else if (method === 'item/agentMessage/delta') emit('delta', { id: p.itemId, text: p.delta });
    else if (method === 'turn/started') turnId = p.turn.id;
    else if (method === 'turn/completed') {
      turnId = null;
      items.clear();
      emit('turn', { error: p.turn.status === 'failed' ? p.turn.error?.message || 'Codex stopped with an error.' : null });
    } else if (method === 'serverRequest/resolved') {
      const id = byServerId.get(p.requestId);
      if (id) requests.drop(id);
    }
  }

  async function onRequest(method, p, serverId) {
    const id = `req_${newId()}`;
    byServerId.set(serverId, id);
    const decide = (a) => ({ decision: a.choice === 'deny' ? 'decline' : a.choice === 'always' ? 'acceptForSession' : 'accept' });
    if (method === 'item/commandExecution/requestApproval') {
      return decide(await requests.open({ id, title: 'Run a command', reason: p.reason || '', body: p.command || items.get(p.itemId)?.body || '', canRemember: true }));
    }
    if (method === 'item/fileChange/requestApproval') {
      return decide(await requests.open({ id, title: 'Change files', reason: p.reason || '', body: items.get(p.itemId)?.body || '', canRemember: true }));
    }
    if (method === 'item/permissions/requestApproval') {
      const a = await requests.open({ id, title: 'Codex wants more access', reason: p.reason || '', body: clip(p.permissions, 4000), canRemember: true });
      const asked = Object.fromEntries(Object.entries(p.permissions).filter(([, v]) => v != null));
      return { permissions: a.choice === 'deny' ? {} : asked, scope: a.choice === 'always' ? 'session' : 'turn' };
    }
    if (method === 'item/tool/requestUserInput') {
      const questions = p.questions.map((x) => ({ id: x.id, text: x.question, options: (x.options || []).map((o) => ({ label: o.label, note: o.description })) }));
      const a = await requests.open({ id, title: 'Codex has a question', questions });
      return { answers: Object.fromEntries(p.questions.map((x) => [x.id, { answers: [].concat(a.answers?.[x.id] ?? []) }])) };
    }
    if (method === 'mcpServer/elicitation/request') return { action: 'decline', content: null, _meta: null };
    throw new Error(`Agent Deck can't answer ${method}`);
  }

  async function start() {
    const exe = findCodex();
    if (!exe) throw new Error("Codex isn't installed on this laptop.");
    rpc = rpcProcess(exe, ['app-server'], {
      cwd: chat.cwd, shell: /\.cmd$/i.test(exe), onNotify, onRequest,
      onExit: (e) => { rpc = null; ready = null; requests.dropAll(); emit('closed', { error: e.message }); },
    });
    await rpc.call('initialize', { clientInfo: { name: 'agent-deck', title: 'Agent Deck', version: '0.3.12' }, capabilities: null });
    rpc.notify('initialized');
    const { approvalPolicy, sandbox } = modeOf(chat);
    const setup = { cwd: chat.cwd, approvalPolicy, sandbox, config: phoneBridgeOff() };
    // The same thread the Codex app shows, carried on, never a copy.
    const r = chat.nativeId ? await rpc.call('thread/resume', { threadId: chat.nativeId, ...setup }) : await rpc.call('thread/start', setup);
    emit('native', r.thread.id);
    // The model in Codex's settings may not be part of this account's plan.
    const { data } = await rpc.call('model/list', {});
    const fallback = data.find((m) => m.isDefault);
    model = fallback && r.model && !chat.model && !data.some((m) => m.model === r.model) ? fallback.model : null;
    if (model) emit('item', { id: `model_${r.thread.id}`, kind: 'note', text: `Using ${model}, because ${r.model} isn't available on this Codex account.` });
  }

  return {
    async send(text) {
      if (!rpc) ready = start();
      await ready;
      const input = [{ type: 'text', text, text_elements: [] }];
      if (turnId) return rpc.call('turn/steer', { threadId: chat.nativeId, expectedTurnId: turnId, input });
      const { approvalPolicy, sandboxPolicy } = modeOf(chat);
      const use = chat.model || model;
      const r = await rpc.call('turn/start', { threadId: chat.nativeId, input, approvalPolicy, sandboxPolicy, ...(use ? { model: use } : {}), ...(chat.effort ? { effort: chat.effort } : {}) });
      turnId = r.turn.id;
    },
    async interrupt() { requests.dropAll(); if (turnId) await rpc.call('turn/interrupt', { threadId: chat.nativeId, turnId }); },
    async setSettings() {}, // each message sends the chat's current model, effort and limits
    answer: (id, a) => requests.answer(id, a),
    close() { const old = rpc; rpc = null; ready = null; turnId = null; requests.dropAll(); old?.kill(); },
  };
}
