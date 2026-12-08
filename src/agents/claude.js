// Claude Code, through the official Agent SDK and the `claude` installed on this laptop.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withoutVoice } from '../voice.js';
import { execFileSync } from 'node:child_process';
import { query, getSessionMessages, createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { cleanEnv, newId } from '../store.js';
import { uploadDir } from '../files.js';
import { pendingRequests, clip } from './rpc.js';

// What the agent may do without asking. Each agent has its own words for the same choices.
export const MODES = { auto: 'auto', ask: 'default', edits: 'acceptEdits', plan: 'plan', full: 'bypassPermissions' };
const NOTE = 'The user is talking to you from the Agent Deck phone app. Your replies and questions already reach their phone there, '
  + 'so ignore any instructions to text, ping or message them through other tools. Keep replies short enough to read on a phone.';

// Claude can ring the person's phone, through Agent Deck, when it truly needs them.
// Not "agent-deck": that name is the texting tools (mcp.js), which these chats don't need, since they already reach the phone.
export const CALL_TOOL = 'mcp__deck-chat__call_user';
const CALL_ABOUT = "Ring the user's phone like a phone call, through the Agent Deck app (and WhatsApp, if they set it up). "
  + 'Use it only when you need them right now: they asked you to call them (for example "call me when it\'s done"), '
  + "you are blocked on a decision that can't wait, or something is going wrong that they must see (lost data, a failing deploy, money being spent). "
  + 'Never for routine progress or questions that can wait: those reach their phone anyway. '
  + 'It rings for up to a minute and tells you whether they answered, declined or missed it. Say why in a few words; it shows on their screen.';
export function callServer(call) {
  return createSdkMcpServer({
    name: 'deck-chat', version: '1.0.0',
    tools: [tool('call_user', CALL_ABOUT, { reason: z.string().max(200).describe('Why you are calling, in a few words, for example "The deploy is failing" or "Done: the report is ready"') },
      async ({ reason }) => ({ content: [{ type: 'text', text: await call(reason) }] }))],
  });
}

export function findClaude() {
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const usual = path.join(os.homedir(), '.local', 'bin', exe);
  if (fs.existsSync(usual)) return usual;
  try {
    const found = execFileSync(process.platform === 'win32' ? 'where' : 'which', [exe], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return found.split(/\r?\n/)[0].trim() || null;
  } catch { return null; }
}

// One line that says what a tool call is doing.
export function describe(name, input = {}) {
  const base = (p) => (p ? path.basename(String(p)) : '');
  const t = {
    Bash: ['Run command', input.command], PowerShell: ['Run command', input.command],
    Read: ['Read', base(input.file_path)], Edit: ['Edit', base(input.file_path)], Write: ['Write', base(input.file_path)],
    Glob: ['Find files', input.pattern], Grep: ['Search', input.pattern], WebFetch: ['Open page', input.url],
    WebSearch: ['Search the web', input.query], Task: ['Start helper', input.description], Agent: ['Start helper', input.description],
    TodoWrite: ['Update plan', ''], ExitPlanMode: ['Plan ready', ''], [CALL_TOOL]: ['Called you', input.reason], 'mcp__agent-deck__call_user': ['Called you', input.reason],
  }[name];
  return t ? { title: t[0], detail: clip(t[1] || '', 300) } : { title: name.replace(/^mcp__/, '').replace(/__/g, ': '), detail: '' };
}
function body(name, input = {}) {
  if (name === 'Edit') return `${input.file_path}\n\n${clip(input.old_string, 2500).replace(/^/gm, '- ')}\n${clip(input.new_string, 2500).replace(/^/gm, '+ ')}`;
  if (name === 'Write') return `${input.file_path}\n\n${clip(input.content, 5000)}`;
  if (name === 'Bash' || name === 'PowerShell') return clip(input.command, 5000);
  if (name === 'ExitPlanMode') return clip(input.plan, 9000);
  return clip(input, 5000);
}

export function createClaude({ chat, emit, call = null }) {
  let q = null, inbox = null, streamed = [], live = null, warned = false, started = null, restartLater = false;
  let said = false, last = null, fellBack = false; // whether this turn produced anything, and its message, for one retry without Auto
  // If Claude refuses Auto before doing anything, carry on asking first instead, and keep that for this chat.
  function fallBack(why) {
    if (fellBack || said || chat.mode !== 'auto' || !last || !/auto|permission|classifier/i.test(why || '')) return false;
    fellBack = true;
    emit('settings', { mode: 'ask' });
    emit('item', { id: `mode_${newId()}`, kind: 'note', text: `Auto isn't available here, so this chat asks first now. You can change it in the chat's settings.\n${clip(why, 300)}` });
    const old = q;
    q = null;
    inbox?.end();
    old?.close?.();
    start();
    inbox.push(last);
    return true;
  }
  const requests = pendingRequests(emit);
  const tools = new Map();

  async function canUseTool(name, input, o) {
    const id = `req_${newId()}`;
    o.signal.addEventListener('abort', () => requests.drop(id));
    if (name === 'AskUserQuestion') {
      const questions = (input.questions || []).map((x) => ({
        id: x.question, text: x.question, multi: !!x.multiSelect, options: (x.options || []).map((y) => ({ label: y.label, note: y.description })),
      }));
      const a = await requests.open({ id, title: 'Claude has a question', questions });
      if (a.choice === 'deny') return { behavior: 'deny', message: 'The user skipped this question.' };
      const answers = Object.fromEntries(Object.entries(a.answers || {}).map(([k, v]) => [k, [].concat(v).join(', ')]));
      return { behavior: 'allow', updatedInput: { ...input, answers } };
    }
    const d = describe(name, input);
    const a = await requests.open({
      id, title: name === 'ExitPlanMode' ? 'Start on this plan?' : o.title || `${d.title} ${d.detail}`.trim(), reason: o.decisionReason || '',
      body: body(name, input), canRemember: !!o.suggestions?.length && !o.suppressAlwaysAllowRule,
    });
    if (a.choice === 'deny') return { behavior: 'deny', message: a.note || 'The user said no to this. Ask them what to do instead.' };
    // "Always" is saved for this project only, in its .claude/settings.local.json, so the desktop app stops asking too.
    const project = (o.suggestions || []).map((s) => (s.type === 'setMode' ? s : { ...s, destination: 'localSettings' }));
    return { behavior: 'allow', updatedInput: input, ...(a.choice === 'always' ? { updatedPermissions: project } : {}) };
  }

  function onMessage(m) {
    if (m.session_id && m.session_id !== chat.nativeId) emit('native', m.session_id);
    if (m.type === 'system' && m.subtype === 'init') {
      // Auto needs a plan and model that offer it. If it was refused, say so once and ask before each step instead.
      if (chat.mode === 'auto' && m.permissionMode !== 'auto' && !warned) {
        warned = true;
        emit('item', { id: `mode_${newId()}`, kind: 'note', text: `Auto isn't available here, so Claude asks before risky steps. (${m.permissionMode})` });
      }
      return;
    }
    if (m.parent_tool_use_id) return; // a helper agent's own steps
    if (m.type === 'stream_event' || m.type === 'assistant') said = true;
    if (m.type === 'stream_event') {
      const e = m.event;
      if (e.type === 'content_block_start' && e.content_block.type === 'text') {
        live = { id: newId(), kind: 'agent', text: '' };
        streamed.push(live.id);
        emit('item', { ...live, live: true });
      } else if (e.type === 'content_block_delta' && e.delta.type === 'text_delta' && live) emit('delta', { id: live.id, text: e.delta.text });
      else if (e.type === 'content_block_stop') live = null;
    } else if (m.type === 'assistant') {
      if (m.error === 'authentication_failed') return; // the result says the same
      for (const b of m.message.content) {
        if (b.type === 'text' && b.text.trim()) emit('item', { id: streamed.shift() || newId(), kind: 'agent', text: b.text });
        if (b.type === 'tool_use' && b.name !== 'AskUserQuestion') {
          const it = { id: b.id, kind: 'tool', ...describe(b.name, b.input), body: body(b.name, b.input), state: 'running', ...(b.input?.file_path ? { file: b.input.file_path } : {}) };
          tools.set(b.id, it);
          emit('item', it);
        }
      }
    } else if (m.type === 'user' && Array.isArray(m.message.content)) {
      for (const b of m.message.content) {
        const it = b.type === 'tool_result' && tools.get(b.tool_use_id);
        if (!it) continue;
        tools.delete(b.tool_use_id);
        const out = Array.isArray(b.content) ? b.content.map((c) => c.text || `[${c.type}]`).join('\n') : b.content;
        emit('item', { ...it, state: b.is_error ? 'failed' : 'done', output: clip(out, 4000) });
      }
    } else if (m.type === 'result') {
      streamed = [];
      const error = m.is_error ? (m.errors?.join('\n') || m.result || 'Claude stopped with an error.') : null;
      if (error && fallBack(error)) return;
      emit('turn', { error: error && (/authenticat|OAuth|log ?in/i.test(error) ? "Claude isn't signed in on this laptop. Open a terminal there and run: claude auth login" : error) });
    }
  }

  function start() {
    const exe = findClaude();
    if (!exe) throw new Error("Claude Code isn't installed on this laptop.");
    inbox = messageQueue();
    const mine = (q = query({
      prompt: inbox,
      options: {
        cwd: chat.cwd, env: cleanEnv(), pathToClaudeCodeExecutable: exe, includePartialMessages: true, canUseTool,
        permissionMode: MODES[chat.mode] || 'auto', allowDangerouslySkipPermissions: chat.mode === 'full',
        additionalDirectories: [uploadDir(chat.id)], // photos and files sent from the phone
        settingSources: ['user', 'project', 'local'], disallowedTools: ['mcp__phone', 'mcp__agent-deck'],
        ...(call ? { mcpServers: { 'deck-chat': callServer(call) }, allowedTools: [CALL_TOOL] } : {}),
        systemPrompt: { type: 'preset', preset: 'claude_code', append: NOTE },
        ...(chat.model ? { model: chat.model } : {}), ...(chat.effort ? { effort: chat.effort } : {}),
        // The same conversation the desktop app shows, carried on, never a copy.
        ...(chat.nativeId ? { resume: chat.nativeId } : {}),
      },
    }));
    started = { effort: chat.effort, full: chat.mode === 'full' };
    (async () => {
      let problem = null;
      try { for await (const m of mine) onMessage(m); } catch (e) { problem = e.message; }
      if (q !== mine) return;
      if (problem && fallBack(problem)) return;
      q = null;
      requests.dropAll();
      emit('closed', { error: problem });
    })();
  }

  return {
    async send(text) {
      if (!q) start();
      said = false;
      last = { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
      inbox.push(last);
    },
    async interrupt() { requests.dropAll(); await q?.interrupt(); },
    // Model and mode change at once. Effort, and switching to or from full access, apply from the next message.
    async setSettings({ mode, model, effort }) {
      if (!q) return;
      if (model !== undefined) await q.setModel(model || undefined);
      if (mode !== undefined && (mode === 'full') === started.full) await q.setPermissionMode(MODES[mode] || 'auto');
      if ((effort !== undefined && effort !== started.effort) || (mode !== undefined && (mode === 'full') !== started.full)) restartLater = true;
    },
    get restartLater() { return restartLater; },
    answer: (id, a) => requests.answer(id, a),
    close() { const old = q; q = null; restartLater = false; requests.dropAll(); inbox?.end(); old?.close?.(); },
  };
}

function messageQueue() {
  const items = [];
  let wake = null, ended = false;
  return {
    push(m) { items.push(m); wake?.(); },
    end() { ended = true; wake?.(); },
    async *[Symbol.asyncIterator]() {
      while (true) {
        while (items.length) yield items.shift();
        if (ended) return;
        await new Promise((r) => { wake = r; });
      }
    },
  };
}

// Claude Code stores its own notes, summaries and events as messages from the user. This leaves what the person wrote, or ''.
export function ownWords(m) {
  if (m.isCompactSummary || m.is_meta || (m.origin && m.origin.kind !== 'human')) return '';
  const c = m.message?.content;
  const text = (typeof c === 'string' ? [c] : (c || []).filter((b) => b.type === 'text').map((b) => b.text))
    .filter((t) => !/^\s*<system-reminder>[\s\S]*<\/system-reminder>\s*$/.test(t))
    .map((t) => t.replace(/^(\s*<system-reminder>[\s\S]*?<\/system-reminder>)+/, '')).join('\n').trim();
  const command = text.match(/<command-name>(.*?)<\/command-name>/)?.[1];
  if (command && /^<command-/.test(text)) return `${command} ${text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] || ''}`.trim();
  if (/^(<(local-command|task-notification|ci-monitor-event|side-sessions-event|agent-message|create-pr-command)|\[Request interrupted by user|Tool loaded\.$)/.test(text)) return '';
  return withoutVoice(text.replace(/<\/?pasted_content[^>]*>/g, '')).trim();
}
export async function claudeTranscript(nativeId, cwd) {
  const out = [];
  const tools = new Map();
  for (const m of await getSessionMessages(nativeId, { dir: cwd })) {
    if (m.parent_tool_use_id) continue;
    const c = m.message?.content;
    if (m.type === 'user' && Array.isArray(c)) {
      for (const b of c) {
        const it = b.type === 'tool_result' && tools.get(b.tool_use_id);
        if (!it) continue;
        const res = Array.isArray(b.content) ? b.content.map((x) => x.text || `[${x.type}]`).join('\n') : b.content;
        Object.assign(it, { state: b.is_error ? 'failed' : 'done', output: clip(res, 3000) });
      }
    }
    const text = m.type === 'user' ? ownWords(m) : typeof c === 'string' ? c : (c || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    if (text.trim()) out.push({ id: m.uuid, kind: m.type === 'user' ? 'user' : 'agent', text });
    if (m.type === 'assistant' && Array.isArray(c)) {
      for (const b of c) {
        if (b.type !== 'tool_use' || b.name === 'AskUserQuestion') continue;
        const it = { id: b.id, kind: 'tool', ...describe(b.name, b.input), body: body(b.name, b.input), state: 'stopped' };
        if (b.input?.file_path) it.file = b.input.file_path;
        tools.set(b.id, it);
        out.push(it);
      }
    }
  }
  return out.slice(-300);
}

// The models this account can use, asked once from Claude Code without sending a message.
let models = null;
export async function claudeModels() {
  if (models && models.at > Date.now() - 6 * 3600_000) return models.list;
  const exe = findClaude();
  if (!exe) throw new Error("Claude Code isn't installed on this laptop.");
  const never = { async *[Symbol.asyncIterator]() { await new Promise(() => {}); } };
  const q = query({ prompt: never, options: { cwd: os.homedir(), env: cleanEnv(), pathToClaudeCodeExecutable: exe, settingSources: ['user'] } });
  try {
    const list = await Promise.race([q.supportedModels(), new Promise((_, no) => setTimeout(() => no(new Error('Claude Code took too long to answer.')), 30_000))]);
    models = { at: Date.now(), list: list.filter((m) => m.value !== 'default').map((m) => ({ value: m.value, label: m.displayName, note: m.description, efforts: m.supportsEffort ? m.supportedEffortLevels || ['low', 'medium', 'high'] : [] })) };
    return models.list;
  } finally { q.close?.(); }
}
