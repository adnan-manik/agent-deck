// Texts: a Claude session on the laptop messages the phone through its tools in mcp.js, asks, and hears the answer.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { startService, pairAndUnlock } from './helpers.mjs';

process.env.AGENT_DECK_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-deck-mcp-')); // this process never touches the real one
const { createServer } = await import('../src/mcp.js');

let s, phone;
before(async () => { s = await startService(); ({ c: phone } = await pairAndUnlock(s)); });
after(() => { phone.ws.close(); s.stop(); });

async function session(opts = {}) {
  const server = createServer({ port: s.port, key: fs.readFileSync(path.join(s.home, 'local.key'), 'utf8').trim(), project: 'my-app', ...opts });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'claude-code', version: '2' });
  await client.connect(b);
  const use = async (name, args = {}) => (await client.callTool({ name, arguments: args })).content[0].text;
  return { client, use };
}
const textEvent = (test) => phone.until((m) => m.ev === 'text' && test(m.data));

test('the tools are there, with instructions on when to use them', async () => {
  const { client } = await session();
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), ['ask', 'call', 'hang_up', 'inbox', 'notify', 'wait_for_answer']);
  assert.match(client.getInstructions(), /phone through Agent Deck/);
  await client.close();
});

test('a message reaches the phone, and a reply waits in the inbox', async () => {
  const { client, use } = await session();
  assert.equal(await use('notify', { message: 'The build **passed**', title: 'Build done' }), 'Sent to their phone.');
  const { data: t } = await textEvent((t) => t.body === 'The build **passed**');
  assert.deepEqual([t.agent, t.project, t.title, t.ask], ['Claude', 'my-app', 'Build done', false]);
  assert.ok(phone.events.some((m) => m.ev === 'notice' && m.data.text === t.id && m.data.title === 'Claude in my-app'));

  await phone.call('text.reply', { id: t.id, text: 'Now deploy it' });
  assert.match(await use('notify', { message: 'Deploying' }), /wrote to you a message from their phone\. Call inbox/);
  assert.match(await use('inbox'), /^Now deploy it\n\(in reply to: "The build \*\*passed\*\*"\)$/);
  assert.equal(await use('inbox'), 'Nothing new from the user.');
  await client.close();
});

test('a question waits for the answer from the phone', async () => {
  const { client, use } = await session();
  const asked = use('ask', { question: 'Which database?', options: ['Postgres', 'SQLite'], wait_seconds: 30 });
  const { data: t } = await textEvent((t) => t.body === 'Which database?');
  assert.deepEqual([t.ask, t.state, t.options], [true, 'open', ['Postgres', 'SQLite']]);
  assert.equal((await phone.call('state')).texts.filter((x) => x.state === 'open').length, 1, 'a phone that opens later sees it');
  await phone.call('text.answer', { id: t.id, text: 'Postgres' });
  assert.equal(await asked, 'They answered: Postgres');
  await assert.rejects(phone.call('text.answer', { id: t.id, text: 'SQLite' }), /already answered/);
  await client.close();
});

test('without an answer in time it says so, and wait_for_answer picks it up later', async () => {
  const { client, use } = await session();
  const first = await use('ask', { question: 'Ship it?', wait_seconds: 0 });
  const id = first.match(/id "(text_[\w-]+)"/)[1];
  assert.match(first, /^No answer yet/);
  const later = use('wait_for_answer', { id, wait_seconds: 30 });
  await new Promise((r) => setTimeout(r, 200));
  await phone.call('text.answer', { id, text: 'yes' });
  assert.equal(await later, 'They answered: yes');
  await client.close();
});

test('a call from a session rings the phone and opens no chat', async () => {
  const { client, use } = await session();
  const called = use('call', { reason: 'Tests are failing' });
  const ring = await phone.until((m) => m.ev === 'call' && m.data.reason === 'Tests are failing');
  assert.deepEqual([ring.data.chatId, ring.data.chat, ring.data.agent], [null, 'my-app', 'Claude']);
  await phone.call('call.answer', { id: ring.data.id, answer: true });
  assert.match(await called, /^They answered\. Ask what you need with ask/);
  await client.close();
});

test('an answer said out loud tells the session to keep it short', async () => {
  const { client, use } = await session();
  const asked = use('ask', { question: 'Release it today?', wait_seconds: 30 });
  const t = await phone.until((m) => m.ev === 'text' && m.data.body === 'Release it today?' && m.data.state === 'open');
  assert.ok(t.data.session, 'the phone knows which session asked, to talk with it');
  await phone.call('text.answer', { id: t.data.id, text: 'Wait', voice: true });
  assert.match(await asked, /^They said: Wait\s+You're on a voice call/);
  await client.close();
});

test('a call is a conversation: it says its first words when answered, hears the reply, and hanging up ends it', async () => {
  const { client, use } = await session();
  const called = use('call', { reason: 'A question about the laptops', say: 'Are your other laptops on?' });
  const ring = await phone.until((m) => m.ev === 'call' && m.data.reason === 'A question about the laptops');
  assert.ok(ring.data.session, 'answering opens a conversation with this session');
  await phone.call('call.answer', { id: ring.data.id, answer: true, voice: true });
  const first = await textEvent((t) => t.body === 'Are your other laptops on?' && t.state === 'open');
  await phone.call('text.answer', { id: first.data.id, text: 'Not sure. What are they doing?', voice: true });
  assert.match(await called, /^They said: Not sure\. What are they doing\?\s+You're on a voice call/);

  const next = use('ask', { question: 'They seem to be off. Anything else?' });
  const second = await textEvent((t) => t.body.startsWith('They seem to be off') && t.state === 'open');
  await phone.call('text.hangup', { session: second.data.session });
  assert.match(await next, /^They hung up/);

  assert.match(await use('hang_up', { say: 'Bye for now.' }), /call is over/);
  const bye = await textEvent((t) => t.body === 'Bye for now.');
  assert.equal(bye.data.end, true, 'the phone hangs up after saying it');
  await client.close();
});

test('only the tools get in: no key, a wrong key or a web page is refused', async () => {
  const url = `http://127.0.0.1:${s.port}/local`;
  const body = JSON.stringify({ method: 'notify', body: 'x', session: 'a' });
  const key = fs.readFileSync(path.join(s.home, 'local.key'), 'utf8').trim();
  assert.equal((await fetch(url, { method: 'POST', body })).status, 403);
  assert.equal((await fetch(url, { method: 'POST', body, headers: { Authorization: 'Bearer nope' } })).status, 403);
  assert.equal((await fetch(url, { method: 'POST', body, headers: { Authorization: `Bearer ${key}`, Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await fetch(url, { method: 'POST', body, headers: { Authorization: `Bearer ${key}` } })).status, 200);
});

test("with Agent Deck stopped, the tool says so instead of failing", async () => {
  const { client } = await session({ port: 1 });
  const r = await client.callTool({ name: 'notify', arguments: { message: 'hello' } });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Agent Deck isn't running/);
  await client.close();
});
