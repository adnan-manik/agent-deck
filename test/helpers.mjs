import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import WebSocket from 'ws';

const ROOT = path.join(import.meta.dirname, '..');
// On Windows the stand-in agent runs through a .cmd file, the same way the real Gemini CLI does.
export function fakeGemini() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake gemini '));
  const fake = path.join(import.meta.dirname, 'fake-acp.mjs');
  const exe = path.join(dir, process.platform === 'win32' ? 'gemini.cmd' : 'gemini');
  fs.writeFileSync(exe, process.platform === 'win32' ? `@"${process.execPath}" "${fake}"
` : `#!/bin/sh
exec "${process.execPath}" "${fake}"
`, { mode: 0o755 });
  return exe;
}
// A Claude Code chat as the desktop app saves it, in a Claude folder of its own so the real one is never touched.
export function claudeFixture(cwd, sessionId = crypto.randomUUID()) {
  const config = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-deck-claude-'));
  const dir = path.join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sessionId}.jsonl`);
  const base = { sessionId, cwd, version: '2.1.0', gitBranch: '', userType: 'external', isSidechain: false };
  let parent = null;
  const add = (m) => {
    const uuid = crypto.randomUUID();
    fs.appendFileSync(file, JSON.stringify({ ...base, ...m, uuid, parentUuid: parent, timestamp: new Date().toISOString() }) + '\n');
    parent = uuid;
  };
  const user = (text) => add({ type: 'user', message: { role: 'user', content: text } });
  const agent = (text) => add({ type: 'assistant', message: { id: `msg_${crypto.randomUUID()}`, type: 'message', role: 'assistant', model: 'claude-test', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } });
  return { config, sessionId, file, user, agent };
}
export async function startService(extra = {}, port = 48000 + crypto.randomInt(1500), relay) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-deck-test-'));
  const claude = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-deck-claude-'));
  const env = { ...process.env, AGENT_DECK_HOME: home, AGENT_DECK_PORT: String(port), CLAUDE_CONFIG_DIR: claude, AGENT_DECK_CODEX: '', ...extra };
  const pin = String(crypto.randomInt(100000, 999999));
  const run = (code) => new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, env });
    let out = '', err = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('exit', (s) => (s ? reject(new Error(err)) : resolve(out.trim())));
  });
  await run(`import {setPin} from './src/auth.js'; import {config, saveConfig} from './src/store.js'; config(); saveConfig({relay: ${JSON.stringify(relay)}}); setPin('${pin}')`);
  let child;
  const start = async () => {
    child = spawn(process.execPath, ['src/cli.js', 'start'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((r, no) => { child.stdout.once('data', r); child.once('exit', () => no(new Error('The service did not start'))); });
  };
  await start();
  return { port, pin, home, newCode: () => run(`import {config} from './src/store.js'; import {newPairCode} from './src/auth.js'; config(); console.log(newPairCode())`), start, stop: () => child.kill() };
}
export function connect(port, headers = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`, { headers: { origin: `http://127.0.0.1:${port}`, ...headers } });
  const waiting = new Map(), events = [], hooks = new Set();
  let n = 0;
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.ev) { events.push(m); for (const h of hooks) h(m); return; }
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.e) w.reject(Object.assign(new Error(m.e), { code: m.code })); else w.resolve(m.r);
  });
  const c = {
    ws, events,
    call: (m, p) => new Promise((resolve, reject) => { waiting.set(++n, { resolve, reject }); ws.send(JSON.stringify({ id: n, m, p })); }),
    until: (test, ms = 10_000) => new Promise((resolve, reject) => {
      const old = events.find(test);
      if (old) return resolve(old);
      const h = (m) => { if (test(m)) { hooks.delete(h); clearTimeout(t); resolve(m); } };
      const t = setTimeout(() => { hooks.delete(h); reject(new Error('Timed out waiting for an event')); }, ms);
      hooks.add(h);
    }),
  };
  return new Promise((resolve, reject) => { ws.on('open', () => resolve(c)); ws.on('error', reject); });
}
export async function pairAndUnlock(s) {
  const c = await connect(s.port);
  const { token } = await c.call('pair', { code: await s.newCode(), name: 'Test phone' });
  await c.call('unlock', { pin: s.pin });
  return { c, token };
}
