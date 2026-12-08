// Calls: an agent rings the phone, hears whether you answered, and can't ring again and again.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startService, pairAndUnlock, connect } from './helpers.mjs';

const { createCalls } = await import('../src/calls.js');
const chat = (id) => ({ id, title: `Chat ${id}` });

test('the agent hears whether the call was answered, declined or missed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rang = [], ended = [];
  const calls = createCalls({ allowed: () => true, ring: (c) => rang.push(c), end: (e) => ended.push(e) });
  const a = calls.call({ chat: chat('a'), agent: 'Claude', reason: 'The deploy is failing' });
  assert.equal(rang[0].reason, 'The deploy is failing');
  assert.equal(rang[0].chatId, 'a');
  assert.equal(calls.live().length, 1);
  calls.answer({ id: rang[0].id, answer: true });
  assert.match(await a, /answered/);
  assert.deepEqual(ended, [{ id: rang[0].id, how: 'answered' }]);

  const b = calls.call({ chat: chat('b'), agent: 'Claude', reason: 'Pick a database' });
  calls.answer({ id: rang[1].id, answer: false });
  assert.match(await b, /declined/);

  const c = calls.call({ chat: chat('c'), agent: 'Claude', reason: 'Done' });
  t.mock.timers.tick(60_000);
  assert.match(await c, /didn't answer/);
  assert.equal(calls.live().length, 0);
});

test('answered to talk, the agent is told to keep it short and spoken', async () => {
  const rang = [];
  const calls = createCalls({ allowed: () => true, ring: (c) => rang.push(c), end: () => {} });
  const a = calls.call({ chat: chat('a'), agent: 'Claude', reason: 'Pick one' });
  calls.answer({ id: rang[0].id, answer: true, voice: true });
  assert.match(await a, /talking with you by voice in this chat/);
  const b = calls.call({ chat: chat('b'), agent: 'Claude', reason: 'Tests fail', outside: true, session: 'abc' });
  assert.deepEqual([rang[1].chatId, rang[1].session], [null, 'abc']);
  calls.answer({ id: rang[1].id, answer: true, voice: true });
  assert.match(await b, /on a voice call with them\. Talk with ask/);
  const c = calls.call({ chat: chat('c'), agent: 'Claude', reason: 'x' });
  calls.answer({ id: rang[2].id, answer: false, voice: true });
  assert.match(await c, /declined/, 'declining is declining, by voice or not');
});

test("a chat can't ring again for 3 minutes, and no more than 6 calls ring in an hour", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const rang = [];
  const calls = createCalls({ allowed: () => true, ring: (c) => rang.push(c), end: () => {} });
  const first = calls.call({ chat: chat('a'), agent: 'Claude', reason: 'one' });
  assert.match(await calls.call({ chat: chat('a'), agent: 'Claude', reason: 'two' }), /a moment ago/, 'not while it rings');
  calls.answer({ id: rang[0].id, answer: false });
  await first;
  assert.match(await calls.call({ chat: chat('a'), agent: 'Claude', reason: 'three' }), /a moment ago/);
  assert.equal(rang.length, 1);
  for (const id of ['b', 'c', 'd', 'e', 'f']) { const p = calls.call({ chat: chat(id), agent: 'Claude', reason: id }); calls.answer({ id: rang.at(-1).id, answer: true }); await p; }
  assert.equal(rang.length, 6);
  assert.match(await calls.call({ chat: chat('g'), agent: 'Claude', reason: 'seventh' }), /already 6 calls/);
  t.mock.timers.tick(3600_001);
  const later = calls.call({ chat: chat('g'), agent: 'Claude', reason: 'an hour later' });
  assert.equal(rang.length, 7);
  calls.endAll();
  assert.match(await later, /didn't answer/);
});

test('with calls turned off, nothing rings and the agent is told to write instead', async () => {
  const rang = [];
  const calls = createCalls({ allowed: () => false, ring: (c) => rang.push(c), end: () => {} });
  assert.match(await calls.call({ chat: chat('a'), agent: 'Claude', reason: 'x' }), /turned off/);
  assert.equal(rang.length, 0);
});

let s;
before(async () => { s = await startService(); });
after(() => s.stop());

test('a test call rings every paired phone, even a locked one, and answering stops it everywhere', async () => {
  const { c } = await pairAndUnlock(s);
  assert.ok((await c.call('state')).device.features.includes('calls'));
  assert.deepEqual(await c.call('calls.set', { on: true }), { on: true });
  // A second phone that is paired but locked still rings, like a phone's call screen.
  const { token } = await pairAndUnlock(s);
  const locked = await connect(s.port);
  await locked.call('hello', { token });
  await locked.call('lock');
  await c.call('calls.test');
  const [rang, rangLocked] = await Promise.all([c.until((m) => m.ev === 'call'), locked.until((m) => m.ev === 'call')]);
  assert.equal(rang.data.reason, 'This is a test call');
  assert.equal(rangLocked.data.id, rang.data.id);
  assert.equal(rang.data.chatId, null, 'a test call opens no chat');
  assert.equal((await c.call('state')).ringing.length, 1, 'a phone that connects while it rings sees the call');
  await locked.call('call.answer', { id: rang.data.id, answer: false }); // declining works without the PIN
  const [end] = await Promise.all([c.until((m) => m.ev === 'call.end'), locked.until((m) => m.ev === 'call.end')]);
  assert.deepEqual(end.data, { id: rang.data.id, how: 'declined' });
  assert.equal((await c.call('state')).ringing.length, 0);
});

test('turning calls off is kept, and then nothing rings', async () => {
  const { c } = await pairAndUnlock(s);
  assert.deepEqual(await c.call('calls.set', { on: false }), { on: false });
  assert.deepEqual((await c.call('state')).calls, { on: false });
  await c.call('calls.test');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(c.events.filter((m) => m.ev === 'call').length, 0);
  await c.call('calls.set', { on: true });
});
