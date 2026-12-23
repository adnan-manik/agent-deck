// Answers the phone app. Phones arrive through the relay; the server itself only listens on this machine.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { config, saveConfig, writeJson, PORT, audit, localKey, HOME } from './store.js';
import * as auth from './auth.js';
import { createChats, agentList } from './chats.js';
import { createTerminals } from './terminal.js';
import { watchSystem, status, power } from './system.js';
import { pushKey, subscribe, sendPush } from './push.js';
import { createWhatsApp } from './whatsapp.js';
import { readFile, headers, ROOT } from './site.js';
import { listFiles, readFile as readPiece, receive, fileInfo } from './files.js';
import { listApps, openApp } from './apps.js';
import { openApps, closeApp, canListApps } from './running.js';
import { connectRelay, relayLaptops, relaySignal } from './relay.js';
import { createUpdates } from './update.js';
import { createCalls } from './calls.js';
import { createTexts } from './texts.js';
import { texting, connectClaude } from './texting.js';
import { clip } from './agents/rpc.js';

const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
// What this laptop can do, so a newer phone app hides what an older laptop lacks.
const FEATURES = ['native', 'settings', 'files', 'upload', 'apps', 'bio', 'alerts', 'update', 'calls', 'texts', 'voice', 'laptops', 'fileinfo', ...(canListApps ? ['running'] : [])];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.apk': 'application/vnd.android.package-archive', '.webmanifest': 'application/manifest+json' };
const HEADERS = headers('ws://localhost:* ws://127.0.0.1:*');

const isLocal = (h) => h === 'localhost' || h === '127.0.0.1';
const hostOf = (req) => (req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
// Only this machine. Phones elsewhere come through the relay, which this laptop connects out to.
const hostAllowed = (req) => isLocal(hostOf(req));
function originAllowed(req) {
  let from;
  try { from = new URL(req.headers.origin).hostname; } catch { return false; }
  const here = hostOf(req);
  return from === here || (isLocal(from) && isLocal(here));
}

function serveFile(req, res) {
  const url = new URL(req.url, 'http://x');
  const name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  const data = readFile(name);
  if (!data) return res.writeHead(404, HEADERS).end('Not found');
  res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream' }).end(data);
}

async function folders({ path: dir }, chats) {
  if (!dir) {
    const used = [...chats.list(), ...chats.native()].sort((a, b) => b.updatedAt - a.updatedAt).map((c) => c.cwd);
    const recent = [...new Set(used)].filter((d) => !d.includes('scratch-workspaces') && fs.existsSync(d)).slice(0, 8);
    const drives = process.platform === 'win32' ? [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:\\`).filter((d) => fs.existsSync(d)) : ['/'];
    return { path: null, parent: null, recent, dirs: [os.homedir(), ...drives] };
  }
  const full = path.resolve(dir);
  const dirs = fs.readdirSync(full, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !/^[.$]/.test(d.name) && d.name !== 'node_modules').map((d) => path.join(full, d.name)).sort((a, b) => a.localeCompare(b));
  const up = path.dirname(full);
  return { path: full, parent: up === full ? null : up, recent: [], dirs: dirs.slice(0, 500) };
}

// When each phone connects, leaves, or goes to the background: so a call that didn't ring can be explained.
const CONNECTIONS = path.join(HOME, 'connections.log');
function logConnection(ws, what) {
  try {
    if (fs.statSync(CONNECTIONS, { throwIfNoEntry: false })?.size > 200_000) fs.renameSync(CONNECTIONS, `${CONNECTIONS}.old`);
    fs.appendFileSync(CONNECTIONS, `${new Date().toISOString()}  ${ws.phone?.name || 'a phone'} (${ws.tag})  ${what}\n`);
  } catch { /* the log is only a help */ }
}

export function startServer() {
  auth.forgetTailscalePhones();
  const sockets = new Set();
  const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const broadcast = (ev, data) => {
    const text = JSON.stringify({ ev, data });
    for (const ws of sockets) if (ws.phone && auth.isUnlocked(ws.phone.id) && ws.readyState === 1) ws.send(text);
  };
  const watching = (phoneId) => [...sockets].some((ws) => ws.phone?.id === phoneId && ws.visible && auth.isUnlocked(phoneId));
  // A chat counts as watched while a phone has it open on screen.
  const viewing = (chatId) => [...sockets].some((ws) => ws.viewing === chatId && ws.visible && ws.phone && auth.isUnlocked(ws.phone.id));
  const listening = () => [...sockets].some((ws) => ws.phone && auth.isUnlocked(ws.phone.id));
  // Like notices, calls reach every paired phone, locked or not, and say only who is calling and why.
  const toPhones = (ev, data) => { for (const ws of sockets) if (ws.phone) { send(ws, { ev, data }); if (ev === 'call') logConnection(ws, `call sent${ws.visible ? '' : ', app in background'}`); } };
  const calls = createCalls({
    allowed: () => config().calls?.on !== false,
    ring(c) {
      toPhones('call', c);
      relaySignal(c.id);
      const m = { title: `${c.agent} is calling you`, body: c.reason, chatId: c.chatId, kind: 'call', call: c.id };
      sendPush(m, () => false);
      whatsapp.notify({ title: `📞 ${m.title}`, body: c.chat, chatId: c.chatId }, { text: `${c.reason}

Open Agent Deck to answer, or reply here.` });
      audit(`${c.agent} called: ${c.reason}`, c.chat);
    },
    end: (e) => { toPhones('call.end', e); relaySignal(e.id, true); },
  });
  const chats = createChats({ broadcast, viewing, listening, callUser: (p) => calls.call(p), notify(m, detail) {
    sendPush(m, watching);
    whatsapp.notify(m, detail);
    // The Android app shows its own notifications. Like the others, these arrive while Agent Deck is locked and never include code.
    for (const ws of sockets) if (ws.phone && !watching(ws.phone.id)) send(ws, { ev: 'notice', data: m });
  } });
  // Texts from Claude sessions on this laptop, including ones not started from Agent Deck (see mcp.js).
  const texts = createTexts({
    changed: (t) => broadcast('text', t),
    sent(t) {
      const m = { title: `${t.agent} in ${t.project || 'a session'}${t.ask ? ' asks' : ''}`, body: clip(t.title || t.body, 180), kind: t.ask ? 'ask' : 'text', text: t.id, chatId: null };
      sendPush(m, watching);
      whatsapp.text(t);
      for (const ws of sockets) if (ws.phone && !watching(ws.phone.id)) send(ws, { ev: 'notice', data: m });
    },
  });
  const whatsapp = createWhatsApp({ chats, texts, changed: (s) => broadcast('whatsapp', s) });
  const terms = createTerminals({ broadcast });
  let relayNow = null; // this laptop's connection to the relay, as connectRelay reports it
  const updates = createUpdates({ changed: (u) => broadcast('update', u), shutdown: () => stop(), relayLink: () => relayNow });
  watchSystem((s) => broadcast('status', s));

  const device = () => ({ id: config().id, name: config().name, version: VERSION, features: FEATURES });
  const alerts = () => ({ online: !!config().alerts?.online });
  const callSettings = () => ({ on: config().calls?.on !== false });
  const methods = {
    state: async (_, ws) => {
      await Promise.race([chats.freshen(), new Promise((r) => setTimeout(r, 4000))]); // the desktop apps' chats, if they come quickly
      return {
        device: device(), agents: agentList(), chats: chats.list(), native: chats.native(), defaults: chats.defaults(), tasks: chats.tasks(), days: chats.days(),
        terminals: terms.list(), status: await status(), pushKey: pushKey(), whatsapp: whatsapp.status(), alerts: alerts(), update: updates.info(), calls: callSettings(), ringing: calls.live(),
        texts: texts.list(), texting: texting(),
        bio: !!config().phones.find((p) => p.id === ws.phone.id)?.bio,
      };
    },
    touch: () => {},
    lock: (_, ws) => { auth.lock(ws.phone.id); },
    visible: (p, ws) => { if (ws.visible !== !!p.on) logConnection(ws, p.on ? 'app on screen' : 'app in background'); ws.visible = !!p.on; },
    'device.rename': (p) => { saveConfig({ name: String(p.name || '').trim().slice(0, 40) || os.hostname() }); broadcast('device', device()); },
    'push.subscribe': (p, ws) => subscribe(ws.phone.id, p.subscription),
    'whatsapp.connect': (p) => whatsapp.connect(p), 'whatsapp.turn': (p) => whatsapp.turn(p), 'whatsapp.forget': () => whatsapp.forget(),
    phones: (_, ws) => config().phones.map((p) => ({ id: p.id, name: p.name, added: p.added, me: p.id === ws.phone.id })),
    // The relay's list of laptops: approving a new one, or removing one, is done from the phone through a laptop already on it.
    'relay.laptops': () => relayLaptops(),
    'relay.approve': async (p, ws) => { const r = await relayLaptops({ do: 'approve', hash: String(p.hash), replace: !!p.replace }); audit('approved a laptop on the relay', ws.phone.name); return r; },
    'relay.decline': async (p, ws) => { const r = await relayLaptops({ do: 'decline', hash: String(p.hash) }); audit('declined a laptop on the relay', ws.phone.name); return r; },
    'relay.remove': async (p, ws) => { const r = await relayLaptops({ do: 'remove', room: String(p.room) }); audit('removed a laptop from the relay', ws.phone.name); return r; },
    'relay.allow': (p) => relayLaptops({ do: 'allow-asking', hash: String(p.hash) }),
    'phones.remove': (p) => { auth.revoke(p.id); for (const ws of sockets) if (ws.phone?.id === p.id) ws.close(4001, 'removed'); },
    folders: (p) => folders(p, chats),
    'chat.create': (p) => chats.create(p), 'chat.items': (p) => chats.items(p.id), 'chat.send': (p) => chats.send(p), 'chat.answer': (p) => chats.answer(p),
    'chat.stop': (p) => chats.stop(p), 'chat.settings': (p) => chats.setSettings(p), 'chat.mode': (p) => chats.setSettings({ id: p.id, mode: p.mode }),
    'chat.rename': (p) => chats.rename(p), 'chat.remove': (p) => chats.remove(p),
    'chat.view': (p, ws) => { ws.viewing = p.id || null; },
    'chats.refresh': () => chats.refresh(), models: (p) => chats.models(p),
    'files.list': (p) => listFiles(p), 'file.read': (p) => readPiece(p), 'file.info': (p) => fileInfo(p), 'file.put': (p) => receive(p),
    'apps.list': () => listApps(),
    'apps.open': async (p, ws) => { await openApp(p); audit(`opened ${p.id}${p.action && p.action !== 'open' ? ` (${p.action})` : ''}`, ws.phone.name); },
    'running.list': () => openApps(),
    'running.close': async (p, ws) => { const app = await closeApp(p); audit(`${p.how === 'end' ? 'ended' : 'closed'} ${app.name} on the laptop`, ws.phone.name); },
    'bio.enable': (_, ws) => ({ key: auth.bioEnable(ws.phone.id) }), 'bio.disable': (_, ws) => { auth.bioDisable(ws.phone.id); },
    'alerts.set': (p) => { saveConfig({ alerts: { ...config().alerts, online: !!p.online } }); broadcast('alerts', alerts()); return alerts(); },
    'task.add': (p) => chats.addTask(p), 'task.edit': (p) => chats.editTask(p), 'task.start': (p) => chats.startTask(p), 'task.remove': (p) => chats.removeTask(p),
    'term.open': (p, ws) => terms.open(p, ws.phone), 'term.read': (p) => terms.read(p), 'term.write': (p) => terms.write(p), 'term.resize': (p) => terms.resize(p), 'term.close': (p) => terms.close(p),
    // Rings this phone and any other, the way an agent would. It doesn't wait for the answer.
    'calls.test': (_, ws) => { calls.call({ chat: { id: 'test', title: '' }, agent: 'Agent Deck', reason: 'This is a test call', test: true }).catch(() => {}); audit('test call', ws.phone.name); },
    'calls.set': (p) => { saveConfig({ calls: { ...config().calls, on: !!p.on } }); broadcast('calls', callSettings()); return callSettings(); },
    'text.answer': (p, ws) => { texts.answer(p); audit('answered a question from the phone', ws.phone.name); },
    'text.reply': (p) => { texts.reply(p); },
    'text.hangup': (p) => { texts.hangup(String(p.session)); },
    'texts.clear': () => { const left = texts.clear(); broadcast('texts', left); },
    'texting.set': async (p) => { const t = await connectClaude(!!p.on); broadcast('texting', t); return t; },
    'update.check': () => updates.check(), 'update.install': (_, ws) => updates.install(ws.phone.name), 'update.seen': () => updates.seen(),
    power: (p, ws) => { audit(`power: ${p.action}`, ws.phone.name); return power(p.action); },
  };

  async function handle(ws, m, p) {
    if (m === 'pair') {
      const { token, phone } = auth.pair(p.code, p.name);
      ws.phone = phone;
      return { token, phone: phone.id, device: device(), locked: true };
    }
    if (m === 'hello') {
      ws.phone = auth.findPhone(p.token);
      logConnection(ws, 'connected');
      return { device: device(), locked: !auth.isUnlocked(ws.phone.id) };
    }
    if (!ws.phone) throw new auth.AuthError('Connect first.', 'unpaired');
    if (!config().phones.some((x) => x.id === ws.phone.id)) throw new auth.AuthError('This phone was removed from this laptop.', 'unpaired');
    if (m === 'call.answer') { calls.answer(p); return {}; }
    if (m === 'unlock') { auth.unlock(ws.phone.id, p.pin, p.bio); ws.wasLocked = false; return {}; }
    if (!auth.isUnlocked(ws.phone.id)) throw new auth.AuthError('Enter your PIN.', 'locked');
    if (!Object.hasOwn(methods, m)) throw new Error(`Unknown request: ${m}`);
    if (!['visible', 'lock', 'state', 'chat.view'].includes(m)) auth.touch(ws.phone.id);
    return methods[m](p, ws);
  }

  function accept(ws) {
    ws.alive = true;
    sockets.add(ws);
    const tooSlow = setTimeout(() => { if (!ws.phone) ws.close(4000, 'no sign-in'); }, 120_000);
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    ws.tag = crypto.randomBytes(2).toString('hex');
    ws.on('close', (code) => { clearTimeout(tooSlow); sockets.delete(ws); if (ws.phone) logConnection(ws, `disconnected (${code})`); });
    ws.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      try { send(ws, { id: msg.id, r: (await handle(ws, msg.m, msg.p || {})) ?? null }); } catch (e) { send(ws, { id: msg.id, e: e.message, code: e.code }); }
    });
  }

  // The texting tools (mcp.js) of the Claude sessions on this laptop. Never a web page: those send an Origin, and can't read the key.
  async function local(req, res) {
    const done = (code, data) => { if (!res.writableEnded) res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(data)); };
    const given = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer /, ''));
    const key = Buffer.from(localKey());
    if (req.headers.origin || given.length !== key.length || !crypto.timingSafeEqual(given, key)) return done(403, { error: 'Not allowed' });
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 64 * 1024) return done(413, { error: 'That message is too long.' }); }
    let p;
    try { p = JSON.parse(body); } catch { return done(400, { error: 'Bad request' }); }
    try {
      if (p.method === 'notify' || p.method === 'ask') return done(200, { id: texts.add({ ...p, ask: p.method === 'ask' }).id });
      if (p.method === 'wait') {
        const t = await texts.wait(String(p.id), Math.min(Math.max(Number(p.ms) || 0, 0), 110_000), (f) => res.on('close', f));
        return done(200, { state: t.state, answer: t.answer || null, voice: !!t.voice, hangup: !!t.hangup });
      }
      if (p.method === 'inbox') return done(200, { messages: texts.inbox(String(p.session), { peek: !!p.peek }) });
      if (p.method === 'call') {
        const r = await calls.call({ chat: { id: `session:${p.session}`, title: String(p.project || '') }, agent: String(p.agent || 'Claude'), reason: p.reason, outside: true, session: String(p.session || ''), detail: true });
        return done(200, r);
      }
      done(404, { error: 'Unknown request' });
    } catch (e) { done(400, { error: e.message }); }
  }

  const server = http.createServer((req, res) => {
    if (!hostAllowed(req)) return res.writeHead(403).end('Not allowed');
    if (req.method === 'POST' && req.url === '/local') return local(req, res).catch(() => res.end());
    if (req.method !== 'GET') return res.writeHead(405).end();
    try { serveFile(req, res); } catch { res.writeHead(400).end(); }
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (!hostAllowed(req) || !originAllowed(req)) return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    wss.handleUpgrade(req, socket, head, (ws) => accept(ws));
  });
  setInterval(() => {
    for (const ws of sockets) {
      if (!ws.phone) continue;
      if (!config().phones.some((p) => p.id === ws.phone.id)) { ws.close(4001, 'removed'); continue; }
      const locked = !auth.isUnlocked(ws.phone.id);
      if (locked && ws.wasLocked === false) send(ws, { ev: 'locked' });
      ws.wasLocked = locked;
    }
  }, 1000).unref();
  setInterval(() => { for (const ws of sockets) { if (!ws.alive) ws.terminate(); else { ws.alive = false; ws.ping(); } } }, 30_000).unref();

  const stop = () => { calls.endAll(); chats.closeAll(); terms.closeAll(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return new Promise((resolve, reject) => {
    server.once('error', (e) => reject(e.code === 'EADDRINUSE' ? new Error(`Agent Deck is already running (port ${PORT} is in use).`) : e));
    server.listen(PORT, '127.0.0.1', () => {
      localKey(); // so the texting tools find it before anything is sent
      const note = (relay) => { relayNow = relay ?? null; writeJson('service.json', { pid: process.pid, relay }); };
      note();
      if (config().relay) connectRelay(accept, note);
      // The real install gives Claude Code the texting tools once, unless they were turned off. Tests use a home of their own and never do.
      if (!process.env.AGENT_DECK_HOME && config().texting === undefined) {
        connectClaude(true).then((t) => broadcast('texting', t), (e) => audit('texting not set up', e.message));
      }
      // "This laptop is on", by WhatsApp and web push. The phone app also hears it from the relay.
      if (config().alerts?.online) {
        const m = { title: `${config().name} is on`, body: 'Agent Deck is running', kind: 'online' };
        setTimeout(() => { sendPush(m, () => false); whatsapp.notify(m, { text: '' }); }, 20_000).unref();
      }
      resolve(server);
    });
  });
}
