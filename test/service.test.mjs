import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService, connect, pairAndUnlock, fakeGemini } from './helpers.mjs';

let s;
before(async () => { s = await startService({ AGENT_DECK_GEMINI: fakeGemini() }); });
after(() => s.stop());
const code = (c) => (e) => e.code === c;

test('nothing works before pairing or before the PIN', async () => {
  const c = await connect(s.port);
  await assert.rejects(c.call('state'), code('unpaired'));
  await assert.rejects(c.call('hello', { token: 'guess' }), code('unpaired'));
  const { locked } = await c.call('pair', { code: await s.newCode(), name: 'x' });
  assert.equal(locked, true);
  for (const m of ['state', 'term.open', 'chat.create', 'power', 'phones']) await assert.rejects(c.call(m, {}), code('locked'));
  c.ws.close();
});

test('a pairing code works once, and wrong guesses use it up', async () => {
  const a = await connect(s.port);
  const first = await s.newCode();
  await a.call('pair', { code: first, name: 'x' });
  await assert.rejects(a.call('pair', { code: first, name: 'y' }));
  const second = await s.newCode();
  for (let i = 0; i < 5; i++) await assert.rejects(a.call('pair', { code: 'AAAAAAAA', name: 'z' }));
  await assert.rejects(a.call('pair', { code: second, name: 'z' }), /no active pairing code/);
  a.ws.close();
});

test('wrong PINs make the phone wait', async () => {
  const c = await connect(s.port);
  await c.call('pair', { code: await s.newCode(), name: 'x' });
  for (let i = 0; i < 5; i++) await assert.rejects(c.call('unlock', { pin: '000000' }), code('pin'));
  await assert.rejects(c.call('unlock', { pin: s.pin }), code('wait'));
  c.ws.close();
});

test('other websites, other hosts and public sharing are refused', async () => {
  await assert.rejects(connect(s.port, { origin: 'https://evil.example' }));
  await assert.rejects(connect(s.port, { host: 'evil.example' }));
  // Tailscale addresses are refused too: phones only come through the relay.
  await assert.rejects(connect(s.port, { host: 'pc.mine.ts.net', origin: 'https://pc.mine.ts.net' }));
  for (const p of ['/..%2fpackage.json', '/%2e%2e/package.json', '/..%5cpackage.json']) assert.equal((await fetch(`http://127.0.0.1:${s.port}${p}`)).status, 404);
});

test('a task runs, asks permission, and lands in review', async () => {
  const { c } = await pairAndUnlock(s);
  const t = await c.call('task.add', { title: 'Write notes', agent: 'gemini', cwd: os.tmpdir() });
  const { chatId } = await c.call('task.start', { id: t.id });
  const ask = await c.until((m) => m.ev === 'item' && m.data.item.state === 'open');
  await c.until((m) => m.ev === 'chat' && m.data.status === 'waiting');
  await c.call('chat.answer', { id: chatId, requestId: ask.data.item.id, choice: 'allow' });
  await c.until((m) => m.ev === 'task' && m.data.status === 'review');
  assert.deepEqual(c.events.filter((m) => m.ev === 'notice').map((m) => m.data.kind), ['ask']);
  await c.until((m) => m.ev === 'notice' && m.data.kind === 'done');
  const { items, chat } = await c.call('chat.items', { id: chatId });
  assert.equal(chat.status, 'idle');
  assert.deepEqual(items.filter((i) => i.kind === 'agent').map((i) => i.text), ['Working on it.', 'You chose yes.']);
  assert.equal(items.find((i) => i.kind === 'request').state, 'allowed');
  await assert.rejects(c.call('chat.answer', { id: chatId, requestId: ask.data.item.id, choice: 'allow' }), /already/);
  c.ws.close();
});

test('a spoken message reaches the agent with its note, and shows without it', async () => {
  const { c } = await pairAndUnlock(s);
  const chat = await c.call('chat.create', { agent: 'gemini', cwd: os.tmpdir() });
  await c.call('chat.send', { id: chat.id, text: 'Write notes', voice: true });
  const ask = await c.until((m) => m.ev === 'item' && m.data.chatId === chat.id && m.data.item.state === 'open');
  await c.call('chat.answer', { id: chat.id, requestId: ask.data.item.id, choice: 'deny' });
  await c.until((m) => m.ev === 'chat' && m.data.id === chat.id && m.data.status === 'idle');
  const { items } = await c.call('chat.items', { id: chat.id });
  assert.deepEqual(items.filter((i) => i.kind === 'user').map((i) => i.text), ['Write notes']);
  assert.equal(items.find((i) => i.kind === 'agent').text, 'Working on it. (heard it was spoken)');
  assert.equal((await c.call('chat.items', { id: chat.id })).chat.title, 'Write notes');
  c.ws.close();
});

test('a terminal runs commands and remembers its output', async () => {
  const { c } = await pairAndUnlock(s);
  const t = await c.call('term.open', { cwd: os.tmpdir(), cols: 60, rows: 20 });
  await c.call('term.write', { id: t.id, data: 'echo ("deck" + "-ok")\r' });
  await c.until((m) => m.ev === 'term' && m.data.data.includes('deck-ok'), 20_000);
  assert.match((await c.call('term.read', { id: t.id })).buffer, /deck-ok/);
  await c.call('term.close', { id: t.id });
  await c.until((m) => m.ev === 'term.gone');
  c.ws.close();
});

test('removing a phone disconnects it', async () => {
  const { c } = await pairAndUnlock(s);
  const me = (await c.call('phones')).find((p) => p.me);
  const closed = new Promise((r) => c.ws.on('close', r));
  c.call('phones.remove', { id: me.id }).catch(() => {});
  assert.equal(await closed, 4001);
});
test('removing a phone on the laptop cuts it off at once', async () => {
  const { c } = await pairAndUnlock(s);
  const closed = new Promise((r) => c.ws.on('close', r));
  const file = path.join(s.home, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), phones: [] }));
  assert.equal(await closed, 4001);
});
