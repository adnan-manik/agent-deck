// Connections to the laptops, and the data each one sends.
import { SealedSocket } from '/secure.js';

import { canTalk } from '/voice.js';

export const APP = window.AgentDeckApp; // set inside the Android app
export const RELAY = !!document.querySelector('meta[name=agent-deck-relay]');
const KEY = 'agent-deck.laptops';
const shown = () => (APP ? APP.isShown() : !document.hidden);
export const laptops = new Map();
const listeners = new Set();
let queued = false;
export function changed() {
  if (queued) return;
  queued = true;
  setTimeout(() => { queued = false; for (const f of [...listeners]) f(); }, 30);
}
export const subscribe = (f) => { listeners.add(f); return () => listeners.delete(f); };
const save = () => localStorage.setItem(KEY, JSON.stringify([...laptops.values()].map(({ id, name, url, token, phone, notify, online }) => ({ id, name, url, token, phone, notify, online }))));
// A notification from the phone itself: the Android app's own, or the browser's when allowed.
export function showNotice(title, body, path) {
  if (APP) return APP.show(title, body, path);
  if (window.Notification?.permission === 'granted' && document.hidden) new Notification(title, { body, icon: '/icon-192.png' });
}

const WRONG_CODE = 'That code is not right, or it was already used. Run "agent-deck pair" on the laptop to get a new one.';
function openSocket(url, me, { onEvent, onClose } = {}) {
  const address = url.replace(/^http/, 'ws');
  const ws = RELAY ? new SealedSocket(address, me) : new WebSocket(`${address}/`);
  const waiting = new Map();
  let next = 1;
  const ready = new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = (e) => reject(new Error(e.code === 4003 ? WRONG_CODE : RELAY ? "Can't reach that laptop. Check the code, and that the laptop is on and online."
      : "Can't reach Agent Deck on this laptop. Check that it's running."));
  });
  ready.catch(() => {});
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.ev) return onEvent?.(m.ev, m.data);
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (!w) return;
    if (m.e) w.reject(Object.assign(new Error(m.e), { code: m.code }));
    else w.resolve(m.r);
  };
  ws.onclose = (e) => {
    for (const w of waiting.values()) w.reject(new Error(e.code === 4003 ? WRONG_CODE : 'The connection to the laptop dropped. Try again.'));
    waiting.clear();
    onClose?.(e);
  };
  return {
    ws, ready,
    call: (m, p = {}) => new Promise((resolve, reject) => {
      if (ws.readyState !== 1) return reject(new Error("This laptop isn't connected right now."));
      const id = next++;
      waiting.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, m, p }));
    }),
  };
}

class Laptop {
  constructor(info) {
    Object.assign(this, info, { state: 'connecting', chats: [], native: [], defaults: {}, alerts: {}, calls: { on: true }, ringing: [], texts: [], texting: { on: false }, features: [], bio: false, tasks: [], terminals: [], agents: [], days: {}, status: null, items: new Map(), changes: new Map(), termListeners: new Set() });
    this.tries = 0;
  }
  connect() {
    clearTimeout(this.retry);
    if (this.sock && this.sock.ws.readyState < 2) return;
    const s = (this.sock = openSocket(this.url, { id: this.phone, token: this.token }, {
      onEvent: (ev, d) => this.onEvent(ev, d),
      onClose: (e) => {
        if (this.sock !== s) return;
        if (e.code === 4001) this.state = 'unpaired';
        if (this.state !== 'unpaired') {
          this.state = 'offline';
          this.waitOnline();
          this.retry = setTimeout(() => this.connect(), Math.min(15_000, 1000 * 2 ** this.tries++));
        }
        changed();
      },
    }));
    s.ready.then(async () => {
      const r = await s.call('hello', { token: this.token });
      this.tries = 0;
      this.features = r.device.features || [];
      this.version = r.device.version || '0.2';
      this.setName(r.device.name);
      this.stopWaiting();
      if (r.locked) { this.state = 'locked'; changed(); } else await this.load();
    }).catch((e) => { if (e.code === 'unpaired') { this.state = 'unpaired'; changed(); } });
  }
  async load() {
    const s = await this.call('state');
    Object.assign(this, {
      chats: s.chats, native: s.native || [], defaults: s.defaults || {}, alerts: s.alerts || {}, bio: !!s.bio, tasks: s.tasks, terminals: s.terminals,
      agents: s.agents, days: s.days, status: s.status, pushKey: s.pushKey, whatsapp: s.whatsapp, update: s.update || null, calls: s.calls || { on: true }, texts: s.texts || [], texting: s.texting || { on: false }, state: 'ready',
    });
    this.setName(s.device.name);
    for (const c of s.ringing || []) if (!this.ringing.some((x) => x.id === c.id)) this.onEvent('call', c);
    this.call('visible', { on: shown() }).catch(() => {});
    listen();
    for (const id of this.items.keys()) this.loadItems(id).catch(() => {});
    checkApp();
    changed();
  }
  async call(m, p) {
    try { return await this.sock.call(m, p); } catch (e) {
      if (e.code === 'locked' || e.code === 'unpaired') { this.state = e.code; changed(); }
      throw e;
    }
  }
  has(feature) { return this.features.includes(feature); }
  // What a path an agent mentioned is on this laptop: { kind: 'file' | 'folder' | 'none', full, name, size, type }.
  // The paths on a screen are asked for together, once.
  fileInfo(p, cwd = '') {
    const key = `${cwd}\n${p}`;
    this.infos ??= new Map();
    if (this.infos.has(key)) return this.infos.get(key);
    const asked = new Promise((ok) => {
      this.infoQueue ??= [];
      this.infoQueue.push({ p, cwd, ok });
      clearTimeout(this.infoTimer);
      this.infoTimer = setTimeout(() => {
        const queue = this.infoQueue;
        this.infoQueue = [];
        const byFolder = new Map();
        for (const q of queue) byFolder.set(q.cwd, [...(byFolder.get(q.cwd) || []), q]);
        for (const [dir, list] of byFolder) {
          this.call('file.info', { cwd: dir, paths: list.map((q) => q.p) })
            .then((r) => list.forEach((q, i) => {
              const got = r[i] || { kind: 'none' };
              // Not there (yet): an agent may name a file before it makes it, so ask again later.
              if (got.kind === 'none') setTimeout(() => this.infos.delete(`${q.cwd}\n${q.p}`), 30_000);
              q.ok(got);
            }), () => list.forEach((q) => { this.infos.delete(`${q.cwd}\n${q.p}`); q.ok({ kind: 'unknown' }); }));
        }
      }, 40);
    });
    this.infos.set(key, asked);
    return asked;
  }
  async unlock(pin) { await this.call('unlock', { pin }); await this.load(); }
  async unlockBio(key) { await this.call('unlock', { bio: key }); await this.load(); }
  async loadItems(id) {
    const r = await this.call('chat.items', { id });
    // A chat from the desktop app gets its Agent Deck id when it's first opened.
    if (r.chat.id !== id) this.items.delete(id);
    this.items.set(r.chat.id, new Map(r.items.map((i) => [i.id, i])));
    this.changes.set(r.chat.id, { changedAt: r.changedAt, elsewhere: false });
    this.put('chats', r.chat);
    changed();
    return r.chat;
  }
  // A whole chat or project, newest first: the chats Agent Deck knows, and the desktop apps' chats it hasn't opened yet.
  allChats() {
    const known = new Set(this.chats.map((c) => `${c.agent}:${c.nativeId}`));
    return [...this.chats, ...this.native.filter((n) => !known.has(n.id))].sort((a, b) => b.updatedAt - a.updatedAt);
  }
  findChat(id) { return this.chats.find((c) => c.id === id || `${c.agent}:${c.nativeId}` === id) || this.native.find((n) => n.id === id); }
  setName(name) { if (name !== this.name) { this.name = name; save(); listen(); } }
  put(list, value) {
    const i = this[list].findIndex((x) => x.id === value.id);
    this[list] = i < 0 ? [...this[list], value] : this[list].map((x) => (x.id === value.id ? value : x));
  }
  onEvent(ev, d) {
    if (ev === 'call') {
      // Answered or declined in the Android app's own call notification, before this page could hear it.
      const already = APP?.takeAnswer?.(d.id);
      if (already) return answerCall(this, d, already === 'yes');
      this.ringing = [...this.ringing.filter((c) => c.id !== d.id), d];
      ring(this, d);
    }
    else if (ev === 'call.end') { this.ringing = this.ringing.filter((c) => c.id !== d.id); stopRinging(d.id); }
    else if (ev === 'calls') { this.calls = d; listen(); }
    if (ev === 'notice') { if (APP && this.notify) APP.show(d.title, `${d.body} · ${this.name}`, d.text ? '/' : `/chat/${this.id}/${d.chatId}`); return; }
    if (ev === 'text') this.put('texts', d);
    else if (ev === 'texts') this.texts = d;
    else if (ev === 'texting') this.texting = d;
    if (ev === 'chat') this.put('chats', d);
    else if (ev === 'task') this.put('tasks', d);
    else if (ev === 'chat.gone') { this.chats = this.chats.filter((c) => c.id !== d.id); this.items.delete(d.id); }
    else if (ev === 'task.gone') this.tasks = this.tasks.filter((t) => t.id !== d.id);
    else if (ev === 'item') this.items.get(d.chatId)?.set(d.item.id, d.item);
    else if (ev === 'native') this.native = d;
    else if (ev === 'alerts') this.alerts = d;
    else if (ev === 'update') { this.update = d; checkApp(); }
    else if (ev === 'items.reset') {
      if (this.items.has(d.chatId)) this.items.set(d.chatId, new Map(d.items.map((i) => [i.id, i])));
      this.changes.set(d.chatId, { changedAt: d.changedAt, elsewhere: d.elsewhere });
    }
    else if (ev === 'delta') { const it = this.items.get(d.chatId)?.get(d.id); if (it) it.text += d.text; }
    else if (ev === 'status' || ev === 'days' || ev === 'whatsapp') this[ev] = d;
    else if (ev === 'device') this.setName(d.name);
    else if (ev === 'locked') { this.state = 'locked'; this.items.clear(); this.chats = []; this.native = []; this.tasks = []; this.texts = []; }
    else if (ev === 'term' || ev === 'term.gone') {
      for (const f of this.termListeners) f(ev, d);
      if (ev === 'term') return;
      this.terminals = this.terminals.filter((t) => t.id !== d.id);
    }
    changed();
  }
  // A phone that changes network can keep a dead connection that still looks open.
  check() {
    const s = this.sock;
    if (s?.ws.readyState !== 1) return;
    const late = setTimeout(() => s.ws.close(), 12_000);
    s.call('hello', { token: this.token }).catch(() => {}).then(() => clearTimeout(late));
  }
  // While the laptop is off, wait in its relay room to hear when it comes on.
  waitOnline() {
    if (!RELAY || !this.online || this.waiting) return;
    const room = this.url.split('/').pop();
    let ws, ping;
    try { ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws/wait/${room}`); } catch { return; }
    this.waiting = ws;
    let wasOff = this.state !== 'ready';
    ws.onmessage = (e) => {
      if (e.data === 'offline') wasOff = true;
      if (e.data !== 'online') return;
      if (wasOff && this.state !== 'ready') showNotice(`${this.name} is on`, 'Agent Deck can reach it again.', `/laptop/${this.id}`);
      wasOff = false;
      this.tries = 0;
      this.connect();
    };
    ping = setInterval(() => { if (ws.readyState === 1) ws.send('ping'); }, 50_000);
    ws.onclose = () => {
      clearInterval(ping);
      if (this.waiting !== ws) return;
      this.waiting = null;
      if (this.state !== 'ready' && this.online) setTimeout(() => this.waitOnline(), 30_000); // the relay may be updating, or the phone changed network
    };
  }
  stopWaiting() { const w = this.waiting; this.waiting = null; w?.close(); }
  async setOnline(on) {
    if (on && !APP && window.Notification && (await Notification.requestPermission()) !== 'granted') throw new Error("Notifications are blocked for this app. Allow them in your phone's settings.");
    if (on && APP) await new Promise((ok, no) => { window.notifyAnswer = (yes) => (yes ? ok() : no(new Error("Notifications are blocked for this app. Allow them in your phone's settings."))); APP.askToNotify(); });
    this.online = on;
    save();
    listen();
    if (this.state === 'ready' && this.has('alerts')) this.alerts = await this.call('alerts.set', { online: on });
    changed();
  }
  forget() {
    clearTimeout(this.retry);
    this.stopWaiting();
    this.state = 'unpaired';
    this.sock?.ws.close();
    laptops.delete(this.id);
    save();
    changed();
  }
}

export async function pairLaptop(address, code, phoneName) {
  let url;
  if (RELAY) { // the first four characters say which laptop
    const all = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
    url = `${location.origin}/ws/phone/${all.slice(0, 4)}`;
    code = all.slice(4);
  } else {
    url = address; // the page this laptop serves to itself
  }
  const s = openSocket(url, { code });
  await s.ready;
  try {
    const { token, phone, device } = await s.call('pair', { code, name: phoneName });
    laptops.get(device.id)?.forget();
    const l = new Laptop({ id: device.id, name: device.name, url, token, phone });
    laptops.set(l.id, l);
    save();
    l.connect();
    return l;
  } finally { s.ws.close(); }
}

for (const info of JSON.parse(localStorage.getItem(KEY) || '[]')) laptops.set(info.id, new Laptop(info));
for (const l of laptops.values()) l.connect();
setInterval(() => { for (const l of laptops.values()) l.check(); }, 55_000);
// The Android app keeps running in the background while a laptop may notify or call, and its bell listens in
// each laptop's relay room for calls: some phones freeze this page in the background, and the bell still rings.
function listen() {
  if (!APP) return;
  APP.listen([...laptops.values()].some((l) => l.notify || l.online || l.calls?.on !== false));
  const rooms = RELAY ? [...laptops.values()].filter((l) => l.calls?.on !== false && /\/ws\/phone\/[A-Z2-9]{4}$/.test(l.url))
    .map((l) => ({ origin: location.origin, room: l.url.split('/').pop(), name: l.name })) : [];
  APP.bellRooms?.(JSON.stringify(rooms));
}
listen();

// The laptops only send a notification when the app isn't on screen.
window.shownChanged = () => {
  for (const l of laptops.values()) {
    if (shown() && l.state !== 'offline') l.check(); // the phone may have kept a dead connection while the app was away
    if (l.state === 'ready') l.call('visible', { on: shown() }).catch(() => {});
    else if (shown() && l.state === 'offline') { l.tries = 0; l.connect(); }
  }
  if (shown()) {
    checkApp();
    // Just opened, with a newer app on the relay: load it now, unless a call is on.
    if (newApp && !/^#\/(talk|call)/.test(location.hash) && ![...laptops.values()].some((l) => l.ringing.length)) location.reload();
  }
  changed(); // a setting changed while the app was away
};
if (!APP) document.addEventListener('visibilitychange', window.shownChanged); // the Android app calls it by itself
let touched = 0;
addEventListener('pointerdown', () => {
  if (Date.now() - touched < 60_000) return;
  touched = Date.now();
  for (const l of laptops.values()) if (l.state === 'ready') l.call('touch').catch(() => {});
}, { passive: true });

// Notifications. Each laptop gets its own subscription, so they never share keys.
export const pushSupported = () => !!APP || 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const scopeOf = (l) => `/push/${l.id}/`;
export async function pushOn(l) {
  if (APP) return !!l.notify;
  const reg = pushSupported() && await navigator.serviceWorker.getRegistration(scopeOf(l));
  return !!(reg && reg.scope.endsWith(scopeOf(l)) && await reg.pushManager.getSubscription());
}
const BLOCKED = "Notifications are blocked for this app. Allow them in your phone's settings.";
export async function setPush(l, on) {
  if (APP) {
    if (on) await new Promise((ok, no) => { window.notifyAnswer = (yes) => (yes ? ok() : no(new Error(BLOCKED))); APP.askToNotify(); });
    l.notify = on;
    save();
    return listen();
  }
  if (!on) {
    const reg = await navigator.serviceWorker.getRegistration(scopeOf(l));
    await (await reg?.pushManager.getSubscription())?.unsubscribe();
    return l.call('push.subscribe', { subscription: null });
  }
  if ((await Notification.requestPermission()) !== 'granted') throw new Error(BLOCKED);
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: scopeOf(l) });
  const worker = reg.active || reg.installing || reg.waiting;
  if (worker.state !== 'activated') await new Promise((r) => worker.addEventListener('statechange', () => worker.state === 'activated' && r()));
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: l.pushKey });
  await l.call('push.subscribe', { subscription: sub.toJSON() });
}

/* ---------- Files, in pieces small enough for the relay ---------- */
export async function fetchFile(l, path, progress) {
  const parts = [];
  let first, offset = 0;
  for (let done = false; !done;) {
    const r = await l.call('file.read', { path, offset });
    first ??= r;
    const bytes = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
    parts.push(bytes);
    offset += bytes.length;
    done = r.done || !bytes.length;
    progress?.(r.size ? offset / r.size : 1);
  }
  return { name: first.name, path: first.path, type: first.type, size: first.size, blob: new Blob(parts, { type: first.type }) };
}
// Pictures and videos shown in a chat, kept while the page is open so they aren't fetched again. At most ~80 MB.
const media = new Map();
export function mediaFile(l, full, progress) {
  const key = `${l.id}\n${full}`;
  if (media.has(key)) { const m = media.get(key); media.delete(key); media.set(key, m); return m.got; }
  const m = { size: 0 };
  m.got = fetchFile(l, full, progress).then((f) => {
    m.size = f.size;
    m.url = URL.createObjectURL(f.blob);
    let total = [...media.values()].reduce((n, x) => n + x.size, 0);
    for (const [k, x] of media) { if (total <= 80 * 1048576 || x === m) break; if (x.url) URL.revokeObjectURL(x.url); total -= x.size; media.delete(k); }
    return { ...f, url: m.url };
  }, (e) => { media.delete(key); throw e; });
  media.set(key, m);
  return m.got;
}
// Saves a laptop's file on the phone. The Android app writes it to Downloads piece by piece; a browser downloads it.
export const canSave = () => !APP || !!APP.saveStart;
export async function saveFile(l, full, { blob, name, type } = {}, progress) {
  if (APP?.saveStart) {
    let id = '';
    const piece = async (b64) => { const problem = APP.saveChunk(id, b64); if (problem) throw new Error(problem); };
    try {
      if (blob) {
        id = APP.saveStart(name, type || 'application/octet-stream');
        if (id.startsWith('!')) throw new Error(id.slice(1));
        for (let at = 0; at < blob.size; at += 192 * 1024) { await piece(await toBase64(blob.slice(at, at + 192 * 1024))); progress?.(Math.min(1, (at + 192 * 1024) / blob.size)); }
      } else {
        for (let offset = 0, done = false; !done;) {
          const r = await l.call('file.read', { path: full, offset });
          if (!id) { id = APP.saveStart(r.name, r.type); if (id.startsWith('!')) throw new Error(id.slice(1)); name = r.name; }
          if (r.data) await piece(r.data);
          offset += atob(r.data).length;
          done = r.done || !r.data;
          progress?.(r.size ? offset / r.size : 1);
        }
      }
      const problem = APP.saveEnd(id, true);
      if (problem) throw new Error(problem);
      return name;
    } catch (e) { if (id && !id.startsWith('!')) APP.saveEnd(id, false); throw e; }
  }
  const f = blob ? { blob, name } : await fetchFile(l, full, progress);
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(f.blob), download: f.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  return f.name;
}
export async function copyText(text) {
  if (APP?.copy) { APP.copy(text); return; }
  try { await navigator.clipboard.writeText(text); return; } catch { /* not allowed here: the old way */ }
  const box = Object.assign(document.createElement('textarea'), { value: text });
  document.body.append(box);
  box.select();
  const ok = document.execCommand('copy');
  box.remove();
  if (!ok) throw new Error("The phone didn't let the app copy it.");
}
export const toBase64 = (blob) => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1] || '');
  r.onerror = () => no(new Error("The phone couldn't read that file."));
  r.readAsDataURL(blob);
});
export const toDataUrl = (blob) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
// Sends a file from the phone to the laptop. Returns where the laptop saved it.
export async function sendFile(l, chatId, file, progress) {
  if (file.size > 10 * 1024 * 1024) throw new Error(`${file.name} is bigger than 10 MB.`);
  const PIECE = 192 * 1024;
  let upload = null, path = '';
  for (let at = 0; at < file.size || at === 0; at += PIECE) {
    const data = await toBase64(file.slice(at, at + PIECE));
    const done = at + PIECE >= file.size;
    const r = await l.call('file.put', { chatId, upload, name: file.name, data, done });
    upload = r.upload;
    path = r.path;
    progress?.(Math.min(1, (at + PIECE) / Math.max(1, file.size)));
    if (done) break;
  }
  return path;
}

/* ---------- Fingerprint unlock, through the Android app ---------- */
const BIO = 'agent-deck.bio'; // which laptops have a key behind the fingerprint; the keys stay in the phone's keystore
export const bioReady = () => APP?.bioState?.() === 'ready';
export const bioLaptops = () => JSON.parse(localStorage.getItem(BIO) || '[]').filter((id) => laptops.has(id));
/* ---------- Calls: an agent rings the phone ---------- */
// The Android app rings like a phone call. Elsewhere the page plays a ring while it's open, and the laptop also sends a notification.
let tone = null;
function ring(l, c) {
  const title = `${c.agent} is calling`, body = `${c.reason} · ${l.name}`, path = `/chat/${l.id}/${c.chatId}`;
  if (APP?.ring) APP.ring(c.id, title, body, path);
  else if (APP) APP.show(title, body, path);
  else {
    showNotice(title, body, path);
    navigator.vibrate?.([800, 400, 800, 400, 800]);
    if (!tone) {
      try {
        const ctx = new AudioContext();
        const beep = () => { for (const at of [0, 0.4]) { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = 440 + at * 200; g.gain.value = 0.15; o.connect(g).connect(ctx.destination); o.start(ctx.currentTime + at); o.stop(ctx.currentTime + at + 0.3); } };
        beep();
        tone = { ctx, timer: setInterval(beep, 2000) };
      } catch { /* this browser won't play sound before a tap */ }
    }
  }
  changed();
}
function stopRinging(id) {
  APP?.stopRing?.(id);
  if (tone && ![...laptops.values()].some((l) => l.ringing.length)) { clearInterval(tone.timer); tone.ctx.close().catch(() => {}); tone = null; }
  changed();
}
// Answer opens a voice conversation with the agent that called, where the phone can talk; otherwise the chat that called.
// Both tell the agent, which is waiting to hear, and whether it's being spoken to.
export async function answerCall(l, c, yes) {
  l.ringing = l.ringing.filter((x) => x.id !== c.id);
  stopRinging(c.id);
  const where = c.test ? 'test/call' : c.chatId ? `chat/${c.chatId}/call` : c.session ? `session/${encodeURIComponent(c.session)}` : null;
  const talk = yes && !!where && l.has('voice') && canTalk();
  if (talk) location.hash = `/talk/${l.id}/${where}`;
  else if (yes && c.chatId) location.hash = `/chat/${l.id}/${c.chatId}`;
  await l.sock?.call('call.answer', { id: c.id, answer: yes, voice: talk }).catch(() => {});
}
// The Android app's own Answer and Decline buttons.
window.callAnswered = (id, yes) => {
  for (const l of laptops.values()) { const c = l.ringing.find((x) => x.id === id); if (c) { APP?.takeAnswer?.(id); return answerCall(l, c, !!yes); } }
  return null;
};

// The Android app is updated only when its own part changed: apk.json says which build the relay hands out.
// In the Android app this page runs for days in the background, so it looks again each time it comes on screen.
let apkWanted = 0, apkAt = 0;
function checkApk() {
  if (Date.now() - apkAt < 60_000) return;
  apkAt = Date.now();
  fetch('/apk.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {})).then((a) => {
    const code = Number(a.code) || 0;
    if (code !== apkWanted) { apkWanted = code; changed(); }
  }, () => { apkAt = 0; });
}
checkApk();
const apkHere = () => (APP?.version ? Number(APP.version()) : 3000);
export const appOutdated = () => !!APP && (!APP.bioState || apkHere() < apkWanted);

// The app this page came with. When a laptop updates the relay, the phone offers to load the new one.
const appVersion = () => fetch('/version.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {})).then((v) => v.version || null, () => null);
const loadedApp = Promise.resolve(document.querySelector('meta[name=agent-deck-version]')?.content || null).then((v) => v || appVersion());
export let newApp = false;
let checkingApp = null;
export function checkApp() {
  checkApk();
  if (checkingApp || newApp) return;
  checkingApp = Promise.all([loadedApp, appVersion()]).then(([was, now]) => {
    if (was && now && was !== now) { newApp = true; changed(); }
  }).finally(() => { checkingApp = null; });
}
const bioAsk = (call) => new Promise((ok, no) => {
  window.bioDone = (json, error) => (json ? ok(JSON.parse(json)) : no(new Error(error || 'Not unlocked.')));
  call();
});
// One touch unlocks every laptop that has a key.
export async function bioUnlock() {
  const keys = await bioAsk(() => APP.bioLoad());
  const left = [];
  await Promise.all([...laptops.values()].map(async (l) => {
    const key = keys[l.id];
    if (!key || l.state !== 'locked') { if (key) left.push(l.id); return; }
    try { await l.unlockBio(key); left.push(l.id); } catch (e) { if (e.code !== 'nobio' && e.code !== 'unpaired') left.push(l.id); }
  }));
  localStorage.setItem(BIO, JSON.stringify(left));
  if (!left.length) throw new Error('Fingerprint unlock was turned off. Enter your PIN, and it asks to turn it on again.');
}
// Asks each unlocked laptop for a key and keeps them behind the fingerprint.
export async function bioRemember(list) {
  const keys = {};
  for (const l of list) if (l.state === 'ready' && l.has('bio')) keys[l.id] = (await l.call('bio.enable')).key;
  if (!Object.keys(keys).length) return;
  await bioAsk(() => APP.bioSave(JSON.stringify(keys)));
  localStorage.setItem(BIO, JSON.stringify([...new Set([...bioLaptops(), ...Object.keys(keys)])]));
  for (const l of list) if (keys[l.id]) l.bio = true;
  changed();
}
export async function bioForget(l) {
  if (l.state === 'ready') await l.call('bio.disable');
  l.bio = false;
  localStorage.setItem(BIO, JSON.stringify(bioLaptops().filter((id) => id !== l.id)));
  APP?.bioRemove?.(l.id);
  changed();
}
