// Runs the real relay on this machine (wrangler dev) with a real laptop service and a phone that uses the app's own code.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import WS from 'ws';
import { startService } from './helpers.mjs';
import { buildRelay } from '../src/site.js';
import { SealedSocket } from '../app/secure.js';

const KEY = 'TESTJOINCODE2345';
const ROOM = 'TEST';
const port = 28000 + crypto.randomInt(900);
const URL_ = `http://127.0.0.1:${port}`;
const seen = []; // everything that passes through the relay
globalThis.WebSocket = class extends WS {
  constructor(url) { super(url, { origin: URL_ }); this.on('message', (d) => seen.push(Buffer.from(d))); this.on('error', () => {}); }
  send(d) { seen.push(Buffer.from(d)); super.send(d); }
};

let relay, s;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-relay-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function startRelay() {
  const args = ['dev', '--port', String(port), '--ip', '127.0.0.1', '--config', path.join(dir, 'wrangler.json'), '--show-interactive-dev-session=false', '--inspector-port', String(port + 1000)];
  const own = process.env.WRANGLER; // path to wrangler.js, to skip the download
  relay = own ? spawn(process.execPath, [own, ...args], { cwd: dir, stdio: process.env.SHOW ? 'inherit' : 'ignore' })
    : spawn('npx', ['--yes', 'wrangler@4', ...args], { cwd: dir, shell: true, stdio: 'ignore' });
  for (let i = 0; i < 240; i++) { if (await fetch(URL_).then((r) => r.ok, () => false)) return; await sleep(500); }
  throw new Error('The relay did not start');
}
async function stopRelay() {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(relay.pid), '/T', '/F']); else relay.kill();
  for (let i = 0; i < 40 && await fetch(URL_).then(() => true, () => false); i++) await sleep(250);
}
async function phone(me) {
  const ws = new SealedSocket(`${URL_.replace('http', 'ws')}/ws/phone/${ROOM}`, me);
  const waiting = new Map(), events = [];
  let n = 0;
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.ev) events.push(m); else { const w = waiting.get(m.id); if (m.e) w.no(Object.assign(new Error(m.e), { code: m.code })); else w.ok(m.r); } };
  const closed = new Promise((r) => { ws.onclose = (e) => { for (const w of waiting.values()) w.no(new Error(`closed ${e.code}`)); r(e.code); }; });
  const call = (m, p) => new Promise((ok, no) => { waiting.set(++n, { ok, no }); ws.send(JSON.stringify({ id: n, m, p })); });
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = (e) => no(new Error(`refused ${e.code}`)); });
  return { ws, call, closed, events };
}
async function connected(me) {
  for (let i = 0; ; i++) { try { return await phone(me); } catch (e) { if (i > 60) throw e; await sleep(500); } }
}
async function paired() {
  const code = await s.newCode();
  const p = await phone({ code });
  const { token, phone: id } = await p.call('pair', { code, name: 'Relay phone' });
  await p.call('unlock', { pin: s.pin });
  return { ...p, me: { id, token }, code };
}

before(async () => {
  buildRelay(dir, crypto.createHash('sha256').update(KEY).digest('hex'));
  await startRelay();
  s = await startService({}, undefined, { url: URL_, key: KEY, room: ROOM });
  (await connected({ code: await s.newCode() })).ws.close();
});
after(async () => { s?.stop(); await stopRelay(); });

test('the relay serves the app', async () => {
  const page = await fetch(URL_);
  assert.match(await page.text(), /agent-deck-relay/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  for (const f of ['app.js', 'secure.js', 'sw.js', 'vendor/preact.mjs', 'vendor/xterm.mjs', 'vendor/text.woff2']) assert.equal((await fetch(`${URL_}/${f}`)).status, 200, f);
  const { version } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'));
  assert.deepEqual(await (await fetch(`${URL_}/version.json`)).json(), { version }); // how other laptops see that the relay needs an update
  assert.equal((await fetch(`${URL_}/wrangler.json`)).status, 404);
});

test('a phone pairs, unlocks and uses a terminal, and the relay can read none of it', async () => {
  const p = await paired();
  const t = await p.call('term.open', { cwd: os.tmpdir(), cols: 80, rows: 20 });
  await p.call('term.write', { id: t.id, data: 'echo ("sealed" + "-words")\r' });
  for (let i = 0; i < 100 && !p.events.some((m) => m.ev === 'term' && m.data.data.includes('sealed-words')); i++) await sleep(100);
  assert.ok(p.events.some((m) => m.ev === 'term' && m.data.data.includes('sealed-words')));
  await p.call('term.close', { id: t.id });
  const all = Buffer.concat(seen).toString('latin1');
  assert.ok(seen.length > 5);
  for (const secret of [p.me.token, s.pin, p.code, 'sealed', 'unlock', 'powershell']) assert.ok(!all.includes(secret), secret);
  p.ws.close();
});

test('wrong codes use up the pairing code', async () => {
  const code = await s.newCode();
  for (let i = 0; i < 5; i++) {
    const p = await phone({ code: 'AAAAAAAA' });
    await assert.rejects(p.call('pair', { code: 'AAAAAAAA', name: 'x' }), /4003/);
  }
  await assert.rejects(phone({ code }), /4003/);
});

test('strangers are refused', async () => {
  const refused = (url, headers) => new Promise((r) => { const ws = new WS(url, { headers }); ws.on('open', () => r('open')); ws.on('error', (e) => r(e.message)); });
  const base = URL_.replace('http', 'ws');
  assert.match(await refused(`${base}/ws/laptop/${ROOM}`, { Authorization: 'Bearer WRONG' }), /403/);
  assert.match(await refused(`${base}/ws/laptop/${ROOM}`, {}), /403/);
  assert.match(await refused(`${base}/ws/phone/${ROOM}`, { Origin: 'https://evil.example' }), /403/);
  assert.match(await refused(`${base}/ws/phone/NONE`, { Origin: URL_ }), /503/);
  assert.match(await refused(`${base}/ws/wait/${ROOM}`, { Origin: 'https://evil.example' }), /403/);
  await assert.rejects(phone({ id: 'nobody', token: 'guess' }), /4001/);
});

test('a phone with the right id but the wrong key gets nothing', async () => {
  const { me, ws } = await paired();
  ws.close();
  const p = await phone({ id: me.id, token: 'guess' });
  await assert.rejects(p.call('hello', { token: 'guess' }), /4003/);
  assert.equal(p.events.length, 0);
});

test('a changed or repeated message ends the connection', async () => {
  const { ws, closed } = await paired();
  ws.ws.send(seen.at(-1));
  assert.equal(await closed, 4003);
});

test('the phone reconnects after the laptop, or the relay, was off', async () => {
  const { me, closed } = await paired();
  // A phone waiting in the room hears when the laptop goes off and comes back, and nothing else.
  const heard = [];
  const wait = new WS(`${URL_.replace('http', 'ws')}/ws/wait/${ROOM}`, { origin: URL_ });
  wait.on('message', (d) => heard.push(String(d)));
  await new Promise((r) => wait.on('open', r));
  for (let i = 0; i < 40 && !heard.length; i++) await sleep(100);
  assert.deepEqual(heard, ['online']);
  wait.send('ping');
  s.stop();
  assert.equal(await closed, 4002);
  for (let i = 0; i < 40 && heard.length < 3; i++) await sleep(100);
  assert.deepEqual(heard, ['online', 'pong', 'offline']);
  await assert.rejects(phone(me));
  await s.start();
  for (let i = 0; i < 100 && heard.length < 4; i++) await sleep(100);
  assert.deepEqual(heard, ['online', 'pong', 'offline', 'online']);
  wait.close();
  const b = await connected(me);
  assert.equal((await b.call('hello', { token: me.token })).locked, true);
  await stopRelay();
  await b.closed;
  await startRelay();
  const c = await connected(me);
  assert.ok((await c.call('hello', { token: me.token })).device);
  c.ws.close();
});

const until = async (test, ms = 70_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await test()) return; throw new Error('Timed out'); };
const hash = (k) => crypto.createHash('sha256').update(k).digest('hex');

test('a laptop the relay does not know asks to join, the phone approves it, and it stays on when the relay is sent again', async () => {
  const other = await startService({}, undefined, { url: URL_, key: 'ANOTHERKEY234567', room: 'OLDA' });
  const status = () => { try { return JSON.parse(fs.readFileSync(path.join(other.home, 'service.json'), 'utf8')).relay; } catch { return null; } };
  try {
    await until(() => /^Waiting for approval/.test(status() || ''));
    let p = await paired();
    let list = await p.call('relay.laptops');
    assert.deepEqual(list.laptops.map((l) => [l.room, l.you]), [[ROOM, true]], 'the laptop that sent the relay put itself on the list');
    const asking = list.asking.find((x) => x.room === 'OLDA');
    assert.ok(asking && !asking.taken);
    assert.equal(asking.check, hash('ANOTHERKEY234567').slice(0, 8));

    // Someone else asking for a place that's taken needs an explicit replace.
    const ws = new WS(`${URL_.replace('http', 'ws')}/ws/laptop/${ROOM}`, { headers: { Authorization: 'Bearer STRANGERKEY23456' } });
    assert.match(await new Promise((r) => { ws.on('open', () => r('open')); ws.on('error', (e) => r(e.message)); }), /423/);
    const stranger = (await p.call('relay.laptops')).asking.find((x) => x.hash === hash('STRANGERKEY23456'));
    assert.equal(stranger.taken, true);
    await assert.rejects(p.call('relay.approve', { hash: stranger.hash }), /already has this place/);
    await p.call('relay.decline', { hash: stranger.hash });

    list = await p.call('relay.approve', { hash: asking.hash });
    assert.deepEqual(list.laptops.map((l) => l.room).sort(), ['OLDA', ROOM]);
    await until(() => status() === 'connected');
    p.ws.close();

    // Sent again with another laptop's key: the list stays, and both laptops get back on.
    await stopRelay();
    const conf = JSON.parse(fs.readFileSync(path.join(dir, 'wrangler.json'), 'utf8')); // only the sender's key changes; its storage stays, as on Cloudflare
    fs.writeFileSync(path.join(dir, 'wrangler.json'), JSON.stringify({ ...conf, vars: { KEY_HASH: hash('SOMEOTHERSENDER9') } }));
    await startRelay();
    await until(() => status() === 'connected');
    p = await connected({ code: await s.newCode() }).then(async (c) => { c.ws.close(); return paired(); });
    await assert.rejects(p.call('relay.remove', { room: ROOM }), /can't remove itself/);

    // Removed: cut off at once, and it doesn't come back asking.
    list = await p.call('relay.remove', { room: 'OLDA' });
    assert.deepEqual(list.laptops.map((l) => l.room), [ROOM]);
    await until(() => /refused/.test(status() || ''));
    await sleep(3000);
    list = await p.call('relay.laptops');
    assert.ok(!list.asking.some((x) => x.room === 'OLDA'));
    assert.ok(list.removed.some((x) => x.room === 'OLDA'));
    // Let back in by mistake-proofing: it may ask again, and then be approved.
    await p.call('relay.allow', { hash: hash('ANOTHERKEY234567') });
    await until(async () => (await p.call('relay.laptops')).asking.some((x) => x.room === 'OLDA'));
    p.ws.close();
  } finally { other.stop(); }
});

test('phones waiting in the room hear a call ring and stop, and nothing else about it', async () => {
  const p = await paired();
  const listen = async () => {
    const heard = [], ws = new WS(`${URL_.replace('http', 'ws')}/ws/wait/${ROOM}`, { origin: URL_ });
    ws.on('message', (d) => heard.push(String(d)));
    await new Promise((r) => ws.on('open', r));
    return { ws, heard };
  };
  const one = await listen();
  await p.call('calls.test');
  await until(async () => one.heard.some((h) => h.startsWith('ring ')), 10_000);
  const id = one.heard.find((h) => h.startsWith('ring ')).slice(5);
  assert.match(id, /^call_[\w-]+$/);
  assert.ok(p.events.some((e) => e.ev === 'call' && e.data.id === id));
  const late = await listen(); // connects while it rings, and still hears it
  await until(async () => late.heard.includes(`ring ${id}`), 10_000);
  await p.call('call.answer', { id, answer: false });
  await until(async () => one.heard.includes(`ring-end ${id}`), 10_000);
  assert.deepEqual(one.heard, ['online', `ring ${id}`, `ring-end ${id}`]);
  const after = await listen(); // once it ended, a new phone hears only that the laptop is on
  await sleep(500);
  assert.deepEqual(after.heard, ['online']);
  for (const x of [one, late, after]) x.ws.close();
  p.ws.close();
});

test('the list of laptops is only for laptops on the relay', async () => {
  const ask = (headers) => fetch(`${URL_}/ws/laptops`, { headers }).then((r) => r.status);
  assert.equal(await ask({ Authorization: 'Bearer NOTONTHELIST2345' }), 403);
  assert.equal(await ask({ Authorization: `Bearer ${KEY}`, Origin: URL_ }), 403, 'never from a web page');
  assert.equal(await ask({ Authorization: `Bearer ${KEY}` }), 200);
});

test('a removed phone is cut off and stays out', async () => {
  const { call, closed, me } = await paired();
  call('phones.remove', { id: me.id }).catch(() => {});
  assert.equal(await closed, 4001);
  await assert.rejects(phone(me), /4001/);
});
