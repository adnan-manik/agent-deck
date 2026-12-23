// The desktop apps' own chats: listed, read, followed live and renamed in place, never copied.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService, connect, pairAndUnlock, claudeFixture } from './helpers.mjs';

const project = fs.mkdtempSync(path.join(os.tmpdir(), 'deck project '));
const desktop = claudeFixture(project);
desktop.user('Make the **header** blue');
desktop.agent('Done. The header is now `#1d4ed8`.');
// The Codex app server is replaced by a stand-in that answers at once and logs what it was asked.
const codexLog = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'deck-codex-')), 'requests.jsonl');
function fakeCodex() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake codex '));
  const fake = path.join(import.meta.dirname, 'fake-codex.mjs');
  const exe = path.join(dir, process.platform === 'win32' ? 'codex.cmd' : 'codex');
  fs.writeFileSync(exe, process.platform === 'win32' ? `@"${process.execPath}" "${fake}"\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${fake}"\n`, { mode: 0o755 });
  return exe;
}
const asked = () => fs.readFileSync(codexLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
let s;
before(async () => { s = await startService({ CLAUDE_CONFIG_DIR: desktop.config, AGENT_DECK_CODEX: fakeCodex(), FAKE_CODEX_LOG: codexLog, FAKE_CODEX_CWD: project }); });
after(() => s.stop());

test("the desktop app's chats are listed and read from its own files", async () => {
  const { c } = await pairAndUnlock(s);
  const state = await c.call('state');
  const n = state.native.find((x) => x.nativeId === desktop.sessionId);
  assert.ok(n, 'the chat is listed');
  assert.equal(n.id, `claude:${desktop.sessionId}`);
  assert.equal(n.cwd, project);
  assert.deepEqual(state.device.features.includes('native'), true);

  const { chat, items } = await c.call('chat.items', { id: n.id });
  assert.equal(chat.nativeId, desktop.sessionId);
  assert.equal(chat.mode, 'auto');
  assert.deepEqual(items.map((i) => [i.kind, i.text]), [['user', 'Make the **header** blue'], ['agent', 'Done. The header is now `#1d4ed8`.']]);
  const again = await c.call('state');
  assert.ok(again.chats.some((x) => x.id === n.id), 'opened chats move to the chat list');
  assert.ok(!again.native.some((x) => x.id === n.id), 'and are not listed twice');

  // Something said on the laptop reaches the phone that has the chat open.
  await c.call('visible', { on: true });
  await c.call('chat.view', { id: n.id });
  desktop.user('And the footer too');
  const reset = await c.until((e) => e.ev === 'items.reset' && e.data.chatId === n.id, 15_000);
  assert.equal(reset.data.elsewhere, true);
  assert.equal(reset.data.items.at(-1).text, 'And the footer too');

  // A new name is written where the desktop app reads it.
  await c.call('chat.rename', { id: n.id, title: 'Blue header' });
  assert.match(fs.readFileSync(desktop.file, 'utf8'), /Blue header/);

  // Removing only takes it off the phone; the desktop app's file stays.
  await c.call('chat.remove', { id: n.id });
  assert.ok(fs.existsSync(desktop.file));
  const after = await c.call('state');
  assert.ok(!after.chats.some((x) => x.id === n.id) && !after.native.some((x) => x.id === n.id));
  c.ws.close();
});

test('model, effort and permission are set per chat, and can become the default', async () => {
  const { c } = await pairAndUnlock(s);
  const chat = await c.call('chat.create', { agent: 'claude', cwd: project });
  assert.equal(chat.mode, 'auto');
  await assert.rejects(c.call('chat.settings', { id: chat.id, effort: 'huge' }), /effort/);
  await assert.rejects(c.call('chat.settings', { id: chat.id, mode: 'anything' }), /may do/);
  const set = await c.call('chat.settings', { id: chat.id, mode: 'plan', model: 'sonnet', effort: 'high', asDefault: true });
  assert.deepEqual([set.mode, set.model, set.effort], ['plan', 'sonnet', 'high']);
  const next = await c.call('chat.create', { agent: 'claude', cwd: project });
  assert.deepEqual([next.mode, next.model, next.effort], ['plan', 'sonnet', 'high']);
  assert.equal((await c.call('state')).defaults.claude.mode, 'plan');
  c.ws.close();
});

test('files open in pieces, and attachments arrive in the uploads folder', async () => {
  const { c } = await pairAndUnlock(s);
  const big = Buffer.alloc(600 * 1024, 7);
  fs.writeFileSync(path.join(project, 'photo.png'), big);
  fs.writeFileSync(path.join(project, 'notes.md'), '# Notes');
  const list = await c.call('files.list', { path: project });
  assert.deepEqual(list.entries.filter((e) => !e.dir).map((e) => e.name), ['notes.md', 'photo.png']);
  const parts = [];
  for (let offset = 0, done = false; !done;) {
    const r = await c.call('file.read', { path: path.join(project, 'photo.png'), offset });
    assert.equal(r.type, 'image/png');
    parts.push(Buffer.from(r.data, 'base64'));
    offset += parts.at(-1).length;
    done = r.done;
  }
  assert.ok(parts.length >= 3);
  assert.deepEqual(Buffer.concat(parts), big);

  // Paths an agent mentions: files (looked up in the chat's folder when relative), folders, and what isn't there.
  const info = await c.call('file.info', { cwd: project, paths: ['photo.png', path.join(project, 'notes.md'), project, '/api/users', 'nope.txt'] });
  assert.deepEqual(info.map((i) => i.kind), ['file', 'file', 'folder', 'none', 'none']);
  assert.equal(info[0].full, path.join(project, 'photo.png'));
  assert.deepEqual([info[0].type, info[0].size, info[0].name], ['image/png', big.length, 'photo.png']);
  assert.equal(info[1].type, 'text/plain');

  const first = await c.call('file.put', { chatId: 'abc', name: '../../evil.txt', data: Buffer.from('hello ').toString('base64') });
  const last = await c.call('file.put', { upload: first.upload, data: Buffer.from('world').toString('base64'), done: true });
  assert.equal(last.path, first.path);
  assert.ok(last.path.startsWith(path.join(s.home, 'uploads')), last.path);
  assert.equal(fs.readFileSync(last.path, 'utf8'), 'hello world');
  await assert.rejects(c.call('file.put', { upload: first.upload, data: 'aGk=' }), /expired/);
  c.ws.close();
});

test('fingerprint unlock uses a key the laptop can check, and a new PIN ends it', async () => {
  const { c, token } = await pairAndUnlock(s);
  const { key } = await c.call('bio.enable', {});
  assert.equal((await c.call('state')).bio, true);
  await c.call('lock', {});
  c.ws.close();
  const d = await connect(s.port);
  await d.call('hello', { token });
  await assert.rejects(d.call('unlock', { bio: 'wrong' }), (e) => e.code === 'pin');
  await d.call('unlock', { bio: key });
  await d.call('state');
  await d.call('lock', {});
  const env = { ...process.env, AGENT_DECK_HOME: s.home };
  const { execFileSync } = await import('node:child_process');
  execFileSync(process.execPath, ['--input-type=module', '-e', "import {setPin} from './src/auth.js'; setPin('24681357')"], { cwd: path.join(import.meta.dirname, '..'), env });
  s.pin = '24681357';
  await assert.rejects(d.call('unlock', { bio: key }), (e) => e.code === 'nobio');
  d.ws.close();
});

test("a Codex chat carries on the same thread, with the chat's settings", async () => {
  const { c } = await pairAndUnlock(s);
  let state = await c.call('state');
  for (let i = 0; i < 20 && !state.native.some((x) => x.agent === 'codex'); i++) { await new Promise((r) => setTimeout(r, 300)); state = await c.call('state'); }
  const n = state.native.find((x) => x.agent === 'codex');
  assert.ok(n, 'the Codex thread is listed');
  assert.equal(n.title, 'Cart total');
  const { chat, items } = await c.call('chat.items', { id: n.id });
  assert.deepEqual(items.map((i) => i.kind), ['user', 'tool', 'agent']);
  assert.deepEqual((await c.call('models', { agent: 'codex' })).map((m) => m.value), ['gpt-test']);
  await c.call('chat.settings', { id: chat.id, mode: 'full', effort: 'high', model: 'gpt-test' });
  await c.call('chat.send', { id: chat.id, text: 'Add a test' });
  const reset = await c.until((e) => e.ev === 'items.reset' && e.data.chatId === chat.id, 15_000);
  assert.equal(reset.data.items.at(-1).text, 'You said: Add a test');
  const calls = asked();
  assert.ok(calls.some((m) => m.method === 'thread/resume' && m.params.threadId === n.nativeId), 'resumed, not forked');
  assert.ok(!calls.some((m) => m.method === 'thread/fork' || m.method === 'thread/start'));
  const turn = calls.find((m) => m.method === 'turn/start');
  assert.deepEqual([turn.params.approvalPolicy, turn.params.sandboxPolicy.type, turn.params.effort, turn.params.model], ['never', 'dangerFullAccess', 'high', 'gpt-test']);
  c.ws.close();
});
