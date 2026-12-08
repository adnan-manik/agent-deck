// Chats and tasks. The phone sees the same shape whichever agent is behind a chat.
// Claude and Codex chats are the desktop apps' own conversations: their files are the record, and Agent Deck
// only adds what the phone needs (settings, status, open questions). Gemini chats are kept by Agent Deck.
import fs from 'node:fs';
import { newId, readJson, writeJson, appendItem, replaceLog, loadItems, deleteLog } from './store.js';
import { createClaude, findClaude, claudeModels } from './agents/claude.js';
import { createCodex, findCodex } from './agents/codex.js';
import { createGemini, findGemini } from './agents/gemini.js';
import { nativeChats, transcript, renameNative, watchNative, codexModels } from './native.js';
import { withVoice } from './voice.js';
import { keepAwake } from './system.js';

const AGENTS = {
  claude: { name: 'Claude', create: createClaude, find: findClaude, models: claudeModels },
  codex: { name: 'Codex', create: createCodex, find: findCodex, models: codexModels },
  gemini: { name: 'Gemini', create: createGemini, find: findGemini, models: async () => [] },
};
const IDLE_CLOSE = 10 * 60_000; // an agent with nothing to do is closed, and picks up again on the next message
export const MODES = ['auto', 'ask', 'edits', 'plan', 'full'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const NATIVE_ID = /^(claude|codex):([\w-]{8,})$/;
const busy = (c) => c.status === 'working' || c.status === 'waiting';

export const agentList = () => Object.entries(AGENTS).map(([id, a]) => ({ id, name: a.name, installed: !!a.find() }));
export const agentName = (id) => AGENTS[id]?.name || id;

export function createChats({ broadcast, notify, viewing = () => true, listening = () => true, callUser = null }) {
  const chats = new Map(readJson('chats.json', []).map((c) => [c.id, c]));
  let tasks = readJson('tasks.json', []);
  const days = readJson('days.json', {});
  const defaults = readJson('defaults.json', {}); // agent -> { mode, model, effort } for new chats
  const running = new Map(); // chat id -> { adapter, items, idle }
  let native = []; // the desktop apps' chats, newest first

  // After a restart nothing is running any more, so say so instead of showing old states.
  for (const c of chats.values()) {
    Object.assign(c, { status: c.status === 'failed' ? 'failed' : 'idle', asks: [] });
    if (!MODES.includes(c.mode)) c.mode = 'auto';
    delete c.imported; // older versions made copies; now every chat carries on the original
  }
  const save = () => writeJson('chats.json', [...chats.values()]);
  const saveTasks = () => writeJson('tasks.json', tasks);
  const isNative = (c) => (c.agent === 'claude' || c.agent === 'codex') && !!c.nativeId;
  const byNative = (agent, nativeId) => [...chats.values()].find((c) => c.agent === agent && c.nativeId === nativeId);
  const defaultsFor = (agent) => ({ mode: 'auto', model: null, effort: null, ...defaults[agent] });

  // The desktop apps' chats that Agent Deck hasn't opened yet. Opened ones are in the chat list.
  const visibleNative = () => {
    const known = new Set([...chats.values()].map((c) => `${c.agent}:${c.nativeId}`));
    return native.filter((n) => !known.has(n.id));
  };

  function get(id) {
    let c = chats.get(id);
    if (c) return c;
    const n = NATIVE_ID.test(id || '') && native.find((x) => x.id === id);
    if (!n) throw new Error('That chat no longer exists.');
    c = byNative(n.agent, n.nativeId);
    if (c) return c;
    // First time the phone opens one of the desktop's chats.
    c = { id, agent: n.agent, cwd: n.cwd, ...defaultsFor(n.agent), title: n.title, status: 'idle', asks: [], preview: '', nativeId: n.nativeId, createdAt: n.updatedAt, updatedAt: n.updatedAt };
    chats.set(id, c);
    save();
    broadcast('chat', c);
    return c;
  }
  function update(chat, change, touch = true) {
    Object.assign(chat, change, touch ? { updatedAt: Date.now() } : {});
    save();
    broadcast('chat', chat);
  }
  function open(chat) {
    let r = running.get(chat.id);
    if (r) return r;
    const items = loadItems(chat.id);
    for (const it of items.values()) {
      if (it.state === 'open') it.state = 'expired';
      if (it.state === 'running') it.state = 'stopped';
    }
    r = { items, idle: null, stopping: false };
    // An agent may ring the phone (see calls.js). The chat it calls from opens when you answer.
    const call = callUser && ((reason) => callUser({ chat, agent: AGENTS[chat.agent].name, reason }));
    r.adapter = AGENTS[chat.agent].create({ chat, emit: (type, data) => onEvent(chat, r, type, data), call });
    running.set(chat.id, r);
    return r;
  }
  function close(chat) {
    const r = running.get(chat.id);
    if (!r) return;
    clearTimeout(r.idle);
    running.delete(chat.id);
    r.adapter.close();
  }
  function put(chat, r, item) {
    const it = { at: r.items.get(item.id)?.at || Date.now(), ...item };
    r.items.set(it.id, it);
    if (!it.live) appendItem(chat.id, it);
    broadcast('item', { chatId: chat.id, item: it });
    return it;
  }
  const openRequests = (r) => [...r.items.values()].filter((i) => i.kind === 'request' && i.state === 'open');

  // Read the conversation from the desktop app's own file, and show that.
  async function reload(chat, why) {
    if (!isNative(chat)) return null;
    const t = await transcript(chat);
    if (busy(chat)) return null; // a turn started meanwhile; its own messages are newer
    replaceLog(chat.id, t.items);
    const r = running.get(chat.id);
    if (r) r.items = new Map(t.items.map((i) => [i.id, i]));
    chat.changedAt = t.changedAt;
    if (why) broadcast('items.reset', { chatId: chat.id, items: t.items, changedAt: t.changedAt, elsewhere: why === 'elsewhere' });
    return t;
  }

  function onEvent(chat, r, type, data) {
    if (!chats.has(chat.id)) return;
    if (type === 'native') {
      chat.nativeId = data;
      save();
    } else if (type === 'settings') {
      update(chat, data, false);
    } else if (type === 'delta') {
      const it = r.items.get(data.id);
      if (it) it.text += data.text;
      broadcast('delta', { chatId: chat.id, ...data });
    } else if (type === 'item') {
      put(chat, r, data);
      if (data.kind === 'agent' && !data.live) chat.preview = data.text.replace(/[*\x60#]|^\s*[-+] /gm, '').trim().slice(0, 160);
      if (data.kind === 'request') {
        const waiting = openRequests(r);
        update(chat, { status: waiting.length ? 'waiting' : chat.status === 'waiting' ? 'working' : chat.status, asks: waiting });
        if (data.state === 'open') notify({ title: `${agentName(chat.agent)} needs you`, body: chat.title, chatId: chat.id, kind: 'ask' }, data);
      }
    } else if (type === 'turn' || type === 'closed') {
      if (type === 'closed' && chat.status === 'idle') return;
      finish(chat, r, data.error);
    }
  }

  function finish(chat, r, error) {
    for (const it of r.items.values()) {
      if (it.live) put(chat, r, { ...it, live: false });
      else if (it.state === 'running') put(chat, r, { ...it, state: 'stopped' });
    }
    const stopped = r.stopping;
    r.stopping = false;
    if (stopped) put(chat, r, { id: newId(), kind: 'note', text: 'You stopped this.' });
    else if (error) put(chat, r, { id: newId(), kind: 'note', bad: true, text: error });
    const day = new Date().toLocaleDateString('sv'); // 2026-12-03, in this laptop's time zone
    if (!error && !stopped) { days[day] = (days[day] || 0) + 1; writeJson('days.json', days); broadcast('days', days); }
    update(chat, { status: error && !stopped ? 'failed' : 'idle', asks: [] });
    const task = tasks.find((t) => t.chatId === chat.id && t.status === 'doing');
    if (task) setTask(task, { status: 'review' });
    const said = [...r.items.values()].findLast((i) => i.kind === 'agent' || i.kind === 'user');
    if (!stopped) notify({ title: error ? `${agentName(chat.agent)} hit a problem` : `${agentName(chat.agent)} finished`, body: chat.title, chatId: chat.id, kind: 'done' }, { text: error || (said?.kind === 'agent' ? said.text : '') });
    awake();
    // Show the conversation as the desktop app saved it, so the phone and the laptop match. Notes from Agent Deck stay on top.
    chat.ownUntil = Date.now() + 5000;
    if (isNative(chat) && !error && !stopped) setTimeout(() => reload(chat, 'own').catch(() => {}), 400);
    clearTimeout(r.idle);
    if (r.adapter.restartLater) close(chat); // a new effort or access level starts with the next message
    else r.idle = setTimeout(() => { if (!busy(chat)) close(chat); }, IDLE_CLOSE);
  }
  const awake = () => keepAwake([...chats.values()].some(busy));

  /* ---------- The desktop apps' chats, kept in step ---------- */
  // Listing every chat reads a lot of files, so it runs at most every 30 seconds, and only while a phone is connected.
  let listing = null, listAgain = false, listTimer = null, listedAt = 0, stale = false, sent = '';
  const LIST_EVERY = 30_000;
  async function refreshNative() {
    if (listing) { listAgain = true; return listing; }
    stale = false;
    listedAt = Date.now();
    listing = (async () => {
      native = await nativeChats();
      for (const n of native) {
        const c = byNative(n.agent, n.nativeId);
        if (c && n.updatedAt > (c.updatedAt || 0) + 1000) update(c, { updatedAt: n.updatedAt, title: n.title }, false);
      }
      const list = visibleNative();
      const now = list.map((n) => `${n.id} ${n.updatedAt} ${n.title}`).join('|');
      if (now !== sent) { sent = now; broadcast('native', list); }
    })().catch(() => {}).finally(() => { listing = null; if (listAgain) { listAgain = false; refreshNative(); } });
    return listing;
  }
  function listSoon() {
    if (!listening()) { stale = true; return; }
    if (!listTimer) listTimer = setTimeout(() => { listTimer = null; refreshNative(); }, Math.max(2500, listedAt + LIST_EVERY - Date.now()));
  }
  const changeTimers = new Map();
  const stopWatching = watchNative((agent, nativeId) => {
    listSoon();
    const chat = byNative(agent, nativeId);
    if (!chat || busy(chat) || Date.now() < (chat.ownUntil || 0) || !viewing(chat.id)) return;
    clearTimeout(changeTimers.get(chat.id));
    changeTimers.set(chat.id, setTimeout(() => {
      changeTimers.delete(chat.id);
      if (!busy(chat) && Date.now() >= (chat.ownUntil || 0)) reload(chat, 'elsewhere').catch(() => {});
    }, 800));
  });
  const ready = refreshNative();

  function setTask(task, change) {
    Object.assign(task, change, { updatedAt: Date.now() });
    saveTasks();
    broadcast('task', task);
    return task;
  }
  const getTask = (id) => {
    const t = tasks.find((x) => x.id === id);
    if (!t) throw new Error('That task no longer exists.');
    return t;
  };
  function checkSetup({ agent, cwd, mode }) {
    if (!AGENTS[agent]) throw new Error('Choose an agent.');
    if (mode !== undefined && !MODES.includes(mode)) throw new Error('Choose what the agent may do.');
    if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error(`This folder doesn't exist on the laptop: ${cwd || '(none)'}`);
  }
  function checkSettings({ mode, model, effort }) {
    if (mode !== undefined && !MODES.includes(mode)) throw new Error('Choose what the agent may do.');
    if (effort !== undefined && effort !== null && !EFFORTS.includes(effort)) throw new Error('Choose an effort level.');
    if (model !== undefined && model !== null && !/^[\w.:\-[\]/]{1,80}$/.test(model)) throw new Error('Choose a model.');
  }

  const api = {
    ready,
    // A phone that connects gets an up-to-date list if the last one is old.
    freshen: () => (stale || Date.now() - listedAt > LIST_EVERY ? refreshNative() : ready),
    list: () => [...chats.values()].filter((c) => !c.hidden),
    native: () => visibleNative(),
    refresh: () => refreshNative().then(() => visibleNative()),
    tasks: () => tasks,
    days: () => days,
    defaults: () => Object.fromEntries(Object.keys(AGENTS).map((a) => [a, defaultsFor(a)])),
    models: ({ agent }) => {
      if (!AGENTS[agent]) throw new Error('Choose an agent.');
      return AGENTS[agent].models();
    },
    items: async (id) => {
      const chat = get(id);
      let problem = null;
      if (isNative(chat) && !busy(chat)) {
        try { await reload(chat); } catch (e) { problem = e.message; }
      }
      const items = running.get(chat.id)?.items || loadItems(chat.id);
      const live = running.has(chat.id);
      const list = [...items.values()].map((i) => (live ? i : { ...i, state: { open: 'expired', running: 'stopped' }[i.state] || i.state })).slice(-300);
      if (problem && !list.length) list.push({ id: 'unreadable', kind: 'note', bad: true, text: `This chat can't be read: ${problem}` });
      return { chat, items: list, changedAt: chat.changedAt || 0 };
    },
    create({ agent, cwd, mode, model, effort, title }) {
      const d = defaultsFor(agent);
      const setup = { mode: mode ?? d.mode, model: model === undefined ? d.model : model, effort: effort === undefined ? d.effort : effort };
      checkSetup({ agent, cwd, mode: setup.mode });
      checkSettings(setup);
      const chat = { id: newId(), agent, cwd, ...setup, title: String(title || 'New chat').slice(0, 120), status: 'idle', asks: [], preview: '', nativeId: null, createdAt: Date.now(), updatedAt: Date.now() };
      chats.set(chat.id, chat);
      update(chat, {});
      return chat;
    },
    // `voice`: said on the phone, and the reply will be read aloud. The agent is told; the chat shows only what was said.
    async send({ id, text, voice = false }) {
      const chat = get(id);
      const msg = String(text || '').trim();
      if (!msg) throw new Error('Write a message first.');
      if (isNative(chat) && !fs.existsSync(chat.cwd)) throw new Error(`This chat's folder is gone from the laptop: ${chat.cwd}`);
      const r = open(chat);
      clearTimeout(r.idle);
      put(chat, r, { id: newId(), kind: 'user', text: msg });
      update(chat, { status: chat.status === 'waiting' ? 'waiting' : 'working', ...(chat.title === 'New chat' ? { title: msg.split('\n')[0].slice(0, 80) } : {}) });
      const task = tasks.find((t) => t.chatId === chat.id && t.status === 'review');
      if (task) setTask(task, { status: 'doing' });
      awake();
      // Starting an agent takes a few seconds. The phone gets an answer now and sees any problem in the chat.
      r.adapter.send(voice ? withVoice(msg) : msg).catch((e) => finish(chat, r, e.message));
    },
    answer({ id, requestId, choice, answers, note }) {
      if (!['allow', 'always', 'deny'].includes(choice)) throw new Error('Choose allow or deny.');
      if (!running.get(id)?.adapter.answer(requestId, { choice, answers, note })) throw new Error('This was already answered.');
    },
    async stop({ id }) {
      const r = running.get(id);
      const chat = get(id);
      if (!r || !busy(chat)) return;
      r.stopping = true;
      await r.adapter.interrupt();
      setTimeout(() => { if (r.stopping) { r.adapter.close(); finish(chat, r, null); } }, 8000).unref();
    },
    async setSettings({ id, mode, model, effort, asDefault }) {
      const chat = get(id);
      const change = Object.fromEntries(Object.entries({ mode, model, effort }).filter(([, v]) => v !== undefined));
      checkSettings(change);
      update(chat, change, false);
      if (asDefault) {
        defaults[chat.agent] = { mode: chat.mode, model: chat.model ?? null, effort: chat.effort ?? null };
        writeJson('defaults.json', defaults);
      }
      const r = running.get(chat.id);
      if (r) {
        await r.adapter.setSettings(change).catch(() => {});
        if (r.adapter.restartLater && !busy(chat)) close(chat);
      }
      return chat;
    },
    async rename({ id, title }) {
      const chat = get(id);
      const name = String(title || '').trim().slice(0, 120) || 'Untitled';
      if (isNative(chat)) await renameNative(chat, name);
      update(chat, { title: name }, false);
    },
    remove({ id }) {
      const chat = get(id);
      close(chat);
      // A desktop app's chat stays on the laptop. It's only taken off the phone's list.
      if (isNative(chat)) update(chat, { hidden: true }, false);
      else { chats.delete(chat.id); deleteLog(chat.id); save(); }
      broadcast('chat.gone', { id: chat.id });
      awake();
    },
    addTask({ title, notes = '', agent, cwd, mode = 'auto' }) {
      checkSetup({ agent, cwd, mode });
      if (!String(title || '').trim()) throw new Error('Give the task a name.');
      const task = { id: newId(), title: String(title).trim().slice(0, 160), notes: String(notes).slice(0, 20_000), agent, cwd, mode, status: 'todo', chatId: null, createdAt: Date.now() };
      tasks.push(task);
      return setTask(task, {});
    },
    editTask({ id, ...c }) {
      const ok = {};
      if (c.title !== undefined) ok.title = String(c.title).trim().slice(0, 160) || getTask(id).title;
      if (c.notes !== undefined) ok.notes = String(c.notes).slice(0, 20_000);
      if (['todo', 'doing', 'review', 'done'].includes(c.status)) ok.status = c.status;
      return setTask(getTask(id), ok);
    },
    async startTask({ id }) {
      const task = getTask(id);
      if (!chats.has(task.chatId)) setTask(task, { chatId: api.create({ agent: task.agent, cwd: task.cwd, mode: MODES.includes(task.mode) ? task.mode : undefined, title: task.title }).id });
      setTask(task, { status: 'doing' });
      await api.send({ id: task.chatId, text: task.notes ? `${task.title}\n\n${task.notes}` : task.title });
      return task;
    },
    removeTask({ id }) {
      getTask(id);
      tasks = tasks.filter((t) => t.id !== id);
      saveTasks();
      broadcast('task.gone', { id });
    },
    closeAll() { for (const r of running.values()) r.adapter.close(); stopWatching(); keepAwake(false); },
  };
  return api;
}
