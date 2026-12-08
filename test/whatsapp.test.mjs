// A stand-in for WhatsApp's agent service, with the real Agent Deck service and a stand-in agent.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startService, pairAndUnlock, fakeGemini } from './helpers.mjs';

const ME = 'user:1';
const KEY = 'a-key-for-testing';
const sent = [], inbox = [];
let next = 1, poll = null, takenOver = false;
const answer = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }).end(body ? JSON.stringify(body) : undefined); };
function deliver() {
  if (!poll || !inbox.length) return;
  answer(poll, 200, { object: 'whatsapp_agent_platform', next_offset: ++next, entry: [{ changes: [{ field: 'messages', value: { messages: inbox.splice(0) } }] }] });
  poll = null;
}
const fake = http.createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${KEY}`) return answer(res, 401, { error: { code: 190, message: 'bad key' } });
  if (req.url.startsWith('/updates')) {
    if (takenOver) return answer(res, 409, { error: { code: 1752041 } });
    if (req.url.includes('timeout=0')) return answer(res, 204);
    poll = res;
    res.on('close', () => { if (poll === res) poll = null; });
    return deliver();
  }
  let body = '';
  for await (const d of req) body += d;
  body = JSON.parse(body);
  if (req.url === '/messages') { body.id = `wamid.${sent.length}`; sent.push(body); return answer(res, 200, { messages: [{ id: body.id }] }); }
  answer(res, 200, { success: true });
});
const write = (text, about, from = ME) => { inbox.push({ from, id: `in.${Math.random()}`, type: 'text', text: { body: text }, ...(about ? { context: { id: about.id } } : {}) }); deliver(); };
async function message(match, after = 0) {
  for (let i = 0; i < 150; i++) {
    const m = sent.slice(after).find((x) => match.test(x.text.body));
    if (m) return m;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`No message like ${match}. Got: ${sent.map((m) => m.text.body).join(' | ')}`);
}

let s, c;
before(async () => {
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  s = await startService({ AGENT_DECK_GEMINI: fakeGemini(), AGENT_DECK_WHATSAPP: `http://127.0.0.1:${fake.address().port}` });
  ({ c } = await pairAndUnlock(s));
});
after(() => { c.ws.close(); s.stop(); fake.close(); fake.closeAllConnections(); });

test('a wrong key is refused, a right one links to the first person who writes', async () => {
  await assert.rejects(c.call('whatsapp.connect', { key: 'not-the-right-key' }), /refused this key/);
  assert.equal((await c.call('whatsapp.connect', { key: KEY })).state, 'link');
  write('hi');
  assert.equal((await message(/is connected/)).to, ME);
  assert.equal((await c.call('state')).whatsapp.state, 'on');
  assert.ok(!JSON.stringify(await c.call('state')).includes(KEY));
});

test('questions, answers, replies and follow-ups all work from WhatsApp', async () => {
  const chat = await c.call('chat.create', { agent: 'gemini', cwd: os.tmpdir(), title: 'Notes' });
  await c.call('chat.send', { id: chat.id, text: 'go' });
  const ask = await message(/Gemini needs you[\s\S]*Reply to this message/);
  const from = sent.length;
  write('yes', ask, 'user:2'); // a stranger
  write('maybe', ask);
  await message(/Reply with yes or no/, from);
  assert.equal((await c.call('chat.items', { id: chat.id })).items.find((i) => i.kind === 'request').state, 'open');
  write('yes'); // not a reply to any message
  await message(/Swipe right/, from);
  assert.equal((await c.call('chat.items', { id: chat.id })).items.find((i) => i.kind === 'request').state, 'open');
  write('Yes.', ask);
  await message(/^Allowed/, from);
  const done = await message(/Gemini finished[\s\S]*You chose yes/, from);
  write('yes', ask);
  await message(/already answered/, from);
  write('one more thing', done);
  await message(/^Sent/, from);
  const { items } = await c.call('chat.items', { id: chat.id });
  assert.ok(items.some((i) => i.kind === 'user' && i.text === 'one more thing'));
});

test('a question from a Claude session can be answered with a number on WhatsApp', async () => {
  const key = fs.readFileSync(path.join(s.home, 'local.key'), 'utf8').trim();
  const local = (body) => fetch(`http://127.0.0.1:${s.port}/local`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify({ session: 'a', pid: process.pid, project: 'shop', agent: 'Claude', ...body }) }).then((r) => r.json());
  const before = sent.length;
  const { id } = await local({ method: 'ask', body: 'Which payment provider?', options: ['Stripe', 'PayPal'] });
  const q = await message(/Which payment provider/, before);
  assert.ok(q.text.body.startsWith('*Claude in shop*'));
  assert.ok(q.text.body.includes('1. Stripe\n2. PayPal'));
  const answered = local({ method: 'wait', id, ms: 10_000 });
  write('2', q);
  assert.deepEqual(await answered, { state: 'answered', answer: 'PayPal', voice: false, hangup: false });
  await message(/Answer sent/, before);

  // A later reply to it isn't an answer any more; it waits in the session's inbox. (WhatsApp allows 12 sends a minute, so no more messages here.)
  write('Thanks, now use it in production', q);
  let messages = [];
  for (let i = 0; i < 50 && !messages.length; i++) { await new Promise((r) => setTimeout(r, 100)); ({ messages } = await local({ method: 'inbox' })); }
  assert.deepEqual(messages.map((m) => m.text), ['Thanks, now use it in production']);
});

test('if another program takes over the key, Agent Deck stops and says so', async () => {
  takenOver = true;
  write('wake up the waiting check');
  const ev = await c.until((m) => m.ev === 'whatsapp' && m.data.state === 'off', 20_000);
  assert.match((await c.call('state')).whatsapp.problem, /Another program/);
  assert.ok(ev);
  assert.deepEqual(await c.call('whatsapp.forget'), { state: 'none', problem: null });
  assert.ok(!fs.readFileSync(path.join(s.home, 'config.json'), 'utf8').includes(KEY));
});
