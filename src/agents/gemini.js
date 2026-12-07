// Gemini CLI, through its Agent Client Protocol mode.
import { execFileSync } from 'node:child_process';
import { newId } from '../store.js';
import { rpcProcess, pendingRequests, clip } from './rpc.js';

const MODES = { auto: 'autoEdit', ask: 'default', edits: 'autoEdit', plan: 'plan', full: 'yolo' };

export function findGemini() {
  if (process.env.AGENT_DECK_GEMINI) return process.env.AGENT_DECK_GEMINI; // used by the tests
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['gemini'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const hits = out.split(/\r?\n/).filter(Boolean);
    return hits.find((f) => /\.(exe|cmd)$/i.test(f)) || hits[0] || null;
  } catch { return null; }
}

const contentText = (content = []) => content.map((c) => (c.type === 'diff' ? `${c.path}\n\n${(c.oldText || '').replace(/^/gm, '- ')}\n${(c.newText || '').replace(/^/gm, '+ ')}` : c.content?.text || '')).join('\n');

export function createGemini({ chat, emit }) {
  let rpc = null, ready = null, live = null, loading = false;
  const requests = pendingRequests(emit);
  const tools = new Map();

  const finishText = () => { if (live) emit('item', { id: live.id, kind: 'agent', text: live.text }); live = null; };

  function onNotify(method, p) {
    if (method !== 'session/update' || loading) return;
    const u = p.update;
    if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
      if (!live) { live = { id: newId(), text: '' }; emit('item', { id: live.id, kind: 'agent', text: '', live: true }); }
      live.text += u.content.text;
      emit('delta', { id: live.id, text: u.content.text });
    } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
      finishText();
      const old = tools.get(u.toolCallId) || { id: u.toolCallId, kind: 'tool', title: 'Step', detail: '', state: 'running' };
      const state = { pending: 'running', in_progress: 'running', completed: 'done', failed: 'failed' }[u.status] || old.state;
      const it = { ...old, title: u.title || old.title, state, ...(u.content?.length ? { output: clip(contentText(u.content), 4000) } : {}) };
      tools.set(it.id, it);
      emit('item', it);
    }
  }

  async function onRequest(method, p) {
    if (method !== 'session/request_permission') throw new Error(`Agent Deck can't answer ${method}`);
    finishText();
    const pick = (kind) => p.options.find((o) => o.kind === kind)?.optionId;
    const a = await requests.open({
      id: `req_${newId()}`, title: clip(p.toolCall?.title || 'Use a tool', 200),
      body: clip(contentText(p.toolCall?.content) || p.toolCall?.rawInput || '', 5000), canRemember: !!pick('allow_always'),
    });
    const optionId = a.choice === 'deny' ? pick('reject_once') || pick('reject_always') : a.choice === 'always' ? pick('allow_always') : pick('allow_once');
    return { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } };
  }

  async function start() {
    const exe = findGemini();
    if (!exe) throw new Error("Gemini CLI isn't installed on this laptop. Install it with: npm install -g @google/gemini-cli");
    const shell = !/\.exe$/i.test(exe) && process.platform === 'win32';
    rpc = rpcProcess(exe, ['--acp'], {
      cwd: chat.cwd, shell, onNotify, onRequest,
      onExit: (e) => { rpc = null; ready = null; requests.dropAll(); emit('closed', { error: e.message }); },
    });
    const init = await rpc.call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } } });
    if (chat.nativeId && init.agentCapabilities?.loadSession) {
      loading = true; // it replays the old messages, which the phone already has
      try { await rpc.call('session/load', { sessionId: chat.nativeId, cwd: chat.cwd, mcpServers: [] }); } finally { loading = false; }
    } else emit('native', (await rpc.call('session/new', { cwd: chat.cwd, mcpServers: [] })).sessionId);
    await rpc.call('session/set_mode', { sessionId: chat.nativeId, modeId: MODES[chat.mode] || 'autoEdit' }).catch(() => {});
  }

  return {
    async send(text) {
      if (!rpc) ready = start();
      try { await ready; } catch (e) {
        this.close();
        throw /auth/i.test(e.message) ? new Error(`${e.message}\n\nOn the laptop, run "gemini" once and sign in.`) : e;
      }
      rpc.call('session/prompt', { sessionId: chat.nativeId, prompt: [{ type: 'text', text }] })
        .then(() => { finishText(); emit('turn', { error: null }); })
        .catch((e) => { finishText(); if (rpc) emit('turn', { error: e.message }); });
    },
    async interrupt() { requests.dropAll(); rpc?.notify('session/cancel', { sessionId: chat.nativeId }); },
    async setSettings({ mode }) { if (mode && rpc && chat.nativeId) await rpc.call('session/set_mode', { sessionId: chat.nativeId, modeId: MODES[mode] || 'autoEdit' }).catch(() => {}); },
    answer: (id, a) => requests.answer(id, a),
    close() { const old = rpc; rpc = null; ready = null; requests.dropAll(); old?.kill(); },
  };
}
