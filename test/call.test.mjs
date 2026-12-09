// A voice call: it listens all the time, never takes its own voice for yours, stops when you talk over it,
// and sends what you say to the right place.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = {}; // app/voice.js runs in the phone's page
const v = await import('../app/voice.js?call');
const { createCall } = await import('../app/call.js');

// The phone: what it says waits until the test lets it finish; the ear is the test's to speak into.
function phone() {
  const p = { said: [], audio: [], ear: null, speaking: null };
  v.setVoice({
    can: () => true,
    say: (text) => new Promise((done) => { p.said.push(text); p.speaking = done; }),
    quiet: () => { p.speaking?.(false); p.speaking = null; },
    awake() {},
    open: (onEvent) => { p.ear = onEvent; return { close: () => { p.ear = null; } }; },
    call: (on) => p.audio.push(on),
    speaker: (on) => (on ? 'speaker' : 'earpiece'),
  });
  p.finish = async () => { p.speaking?.(true); p.speaking = null; await settle(); };
  p.hear = async (text) => { p.ear('partial', text); p.ear('done', text); await settle(); };
  return p;
}
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
// The clock moves on without waiting.
const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;
const later = (ms = 1500) => { skew += ms; };

function laptop({ chat, items = [], texts = [] } = {}) {
  const l = {
    state: 'ready', calls: [], texts, items: new Map(),
    call: async (m, p) => { l.calls.push([m, p]); return {}; },
    findChat: (id) => (chat && chat.id === id ? chat : null),
    loadItems: async () => { l.items.set(chat.id, new Map(items.map((i) => [i.id, i]))); return chat; },
  };
  return l;
}
const sent = (l, m) => l.calls.filter((c) => c[0] === m).map((c) => c[1]);

test('a permission is never answered by its own voice, only by a yes said after the question', async () => {
  const p = phone();
  const chat = { id: 'c1', agent: 'claude', status: 'waiting', asks: [{ id: 'r1', title: 'Run npm test' }] };
  const l = laptop({ chat });
  const call = createCall({ l, kind: 'chat', id: 'c1', v, agent: 'Claude' });
  await call.start();
  await settle();
  assert.match(p.said[0], /Say yes to allow it, or no/);
  // While it asks, the phone hears its own words, "yes" among them.
  p.ear('partial', 'say yes to allow');
  await p.hear('yes');
  await p.finish();
  await p.hear('yes'); // right after: could still be its echo
  assert.deepEqual(sent(l, 'chat.answer'), []);
  later();
  await p.hear('yes');
  assert.deepEqual(sent(l, 'chat.answer'), [{ id: 'c1', requestId: 'r1', choice: 'allow' }]);
  call.end();
});

test('talking over its reply skips the question after it, which is asked again before any yes counts', async () => {
  const p = phone();
  const chat = { id: 'c4', agent: 'claude', status: 'working', asks: [] };
  const l = laptop({ chat });
  const call = createCall({ l, kind: 'chat', id: 'c4', v, agent: 'Claude' });
  await call.start();
  // Done: a reply, and a permission queued behind it.
  chat.status = 'waiting';
  l.items.get('c4').set('a1', { id: 'a1', kind: 'agent', text: 'I updated the config file for production.' });
  chat.asks = [{ id: 'r9', title: 'Deploy to production' }];
  call.tick();
  await settle();
  assert.equal(p.said.length, 1, 'the reply first');
  // You talk over the reply: it stops, and the question behind it is skipped for now.
  p.ear('partial', 'hold on one second');
  p.ear('done', 'hold on one second');
  await settle();
  assert.deepEqual(sent(l, 'chat.send'), [{ id: 'c4', text: 'hold on one second', voice: true }], 'what you said goes on as a message');
  later();
  await p.hear('yes'); // meant for something else: the question wasn't heard yet
  assert.deepEqual(sent(l, 'chat.answer'), []);
  // The question is asked again after what you said, and only a yes after it counts.
  await settle();
  assert.match(p.said.at(-1), /Deploy to production\. Say yes/);
  await p.finish();
  later();
  await p.hear('yes');
  assert.deepEqual(sent(l, 'chat.answer'), [{ id: 'c4', requestId: 'r9', choice: 'allow' }]);
  call.end();
});

test('the end of its own sentence, heard just after it stopped, is not sent', async () => {
  const p = phone();
  const chat = { id: 'c5', agent: 'claude', status: 'idle', asks: [] };
  const l = laptop({ chat });
  const call = createCall({ l, kind: 'chat', id: 'c5', v, agent: 'Claude' });
  await call.start();
  l.items.get('c5').set('a1', { id: 'a1', kind: 'agent', text: 'The migration ran and every table is up to date.' });
  call.tick();
  await settle();
  await p.finish();
  later(1000); // past the moment right after, but its words are still fresh
  await p.hear('every table is up to date');
  assert.deepEqual(sent(l, 'chat.send'), []);
  await p.hear('great thanks'); // short, and yours
  assert.deepEqual(sent(l, 'chat.send'), [{ id: 'c5', text: 'great thanks', voice: true }]);
  call.end();
});

test('talking over it stops it, and what you said is sent; its own words heard back are not', async () => {
  const p = phone();
  const chat = { id: 'c2', agent: 'claude', status: 'working', asks: [] };
  const items = [{ id: 'old', kind: 'agent', text: 'Before the call.' }];
  const l = laptop({ chat, items });
  const call = createCall({ l, kind: 'chat', id: 'c2', v, agent: 'Claude' });
  await call.start();
  assert.equal(call.state.working, true);
  // Done working: its reply is read out, once.
  chat.status = 'idle';
  l.items.get('c2').set('a1', { id: 'a1', kind: 'agent', text: 'All the tests pass now, and I pushed the branch.' });
  call.tick();
  call.tick();
  await settle();
  assert.equal(p.said.length, 1);
  assert.match(p.said[0], /All the tests pass now/);
  // Its own voice, heard back while it speaks: nothing is sent, and it keeps speaking.
  await p.hear('the tests pass now');
  assert.deepEqual(sent(l, 'chat.send'), []);
  assert.equal(call.state.speaking, true);
  // You, talking over it.
  p.ear('partial', 'wait what about the docs');
  assert.equal(call.state.speaking, false, 'it stopped');
  p.ear('done', 'wait what about the docs');
  await settle();
  assert.deepEqual(sent(l, 'chat.send'), [{ id: 'c2', text: 'wait what about the docs', voice: true }]);
  // A filler word is nothing to send.
  later();
  await p.hear('um');
  assert.equal(sent(l, 'chat.send').length, 1);
  call.end();
});

test('while it works you can still talk to it; Gemini hears it once it is done', async () => {
  const p = phone();
  const chat = { id: 'c3', agent: 'gemini', status: 'working', asks: [] };
  const l = laptop({ chat });
  const call = createCall({ l, kind: 'chat', id: 'c3', v, agent: 'Gemini' });
  await call.start();
  later();
  await p.hear('also check the readme');
  assert.deepEqual(sent(l, 'chat.send'), [], 'held while Gemini works');
  chat.status = 'idle';
  call.tick();
  await settle();
  assert.deepEqual(sent(l, 'chat.send'), [{ id: 'c3', text: 'also check the readme', voice: true }]);

  chat.agent = 'claude';
  chat.status = 'working';
  later();
  await p.hear('and the changelog');
  assert.equal(sent(l, 'chat.send').length, 2, 'Claude takes it while it works');
  call.end();
});

test('a session: its question is answered by voice, a reply goes to its last message, and its goodbye hangs up', async () => {
  const p = phone();
  const texts = [{ id: 't1', session: 's1', ask: true, state: 'open', title: 'Which branch?', body: 'Pick one.', options: ['main', 'dev'], at: Date.now() }];
  const l = laptop({ texts });
  let left = 0;
  const call = createCall({ l, kind: 'session', id: 's1', v, agent: 'Claude', leave: () => { left++; } });
  await call.start();
  await settle();
  assert.match(p.said[0], /Which branch\?\. Pick one\. Option 1: main\. Option 2: dev\./);
  await p.hear('option two'); // over its own words: not an answer
  await p.finish();
  later();
  await p.hear('option two');
  assert.deepEqual(sent(l, 'text.answer'), [{ id: 't1', text: 'dev', voice: true }]);
  texts[0].state = 'answered';
  later();
  await p.hear('thanks, ship it after that');
  assert.deepEqual(sent(l, 'text.reply'), [{ id: 't1', text: 'thanks, ship it after that' }]);

  texts.push({ id: 't2', session: 's1', ask: false, state: 'open', body: 'Done. Goodbye!', options: [], end: true, at: Date.now() });
  call.tick();
  await settle();
  assert.equal(p.said.at(-1), 'Done. Goodbye!');
  await p.finish();
  assert.equal(left, 1, 'hung up after its goodbye');
  assert.deepEqual(sent(l, 'text.hangup'), [], 'its own goodbye needs no telling');
  assert.deepEqual(p.audio, [true, false], 'call sound on, then back to normal');
});

test('mute closes the microphone, the speaker switches, and hanging up tells the session and puts the sound back', async () => {
  const p = phone();
  const l = laptop({ texts: [] });
  let left = 0;
  const call = createCall({ l, kind: 'session', id: 's2', v, agent: 'Claude', leave: () => { left++; } });
  await call.start();
  assert.equal(call.state.route, 'earpiece');
  assert.ok(p.ear);
  call.mute(true);
  assert.equal(p.ear, null);
  call.mute(false);
  assert.ok(p.ear);
  call.speaker();
  assert.equal(call.state.route, 'speaker');
  call.speaker();
  assert.equal(call.state.route, 'earpiece');
  call.hangUp(true);
  assert.equal(p.ear, null);
  assert.deepEqual(p.audio, [true, false]);
  assert.deepEqual(sent(l, 'text.hangup'), [{ session: 's2' }]);
  assert.equal(left, 1);
  call.hangUp(true);
  assert.equal(left, 1, 'once');
});

test('without an open ear, it listens in the pauses between its own words', async () => {
  const said = [], heard = [];
  let speaking, hearing = 0;
  v.setVoice({
    can: () => true,
    say: (text) => new Promise((done) => { said.push(text); speaking = done; }),
    quiet: () => speaking?.(false),
    hear: () => { hearing++; let end; const done = new Promise((r) => { end = r; }); heard.push(end); return { done, cancel: () => end({ text: '', how: 'cancelled' }) }; },
  });
  const events = [];
  const ear = v.openEar((how, text) => events.push([how, text]));
  await settle();
  assert.equal(hearing, 1);
  const talking = v.speak('Hello.');
  await settle();
  assert.equal(hearing, 1, 'stopped hearing to speak');
  speaking(true);
  await talking;
  await settle();
  assert.equal(hearing, 2, 'listening again after');
  heard.at(-1)({ text: 'hi there', how: 'done' });
  await settle();
  assert.deepEqual(events, [['done', 'hi there']]);
  ear.close();
});
