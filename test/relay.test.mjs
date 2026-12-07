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

test('a removed phone is cut off and stays out', async () => {
  const { call, closed, me } = await paired();
  call('phones.remove', { id: me.id }).catch(() => {});
  assert.equal(await closed, 4001);
  await assert.rejects(phone(me), /4001/);
});
