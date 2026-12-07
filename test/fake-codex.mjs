// A stand-in for "codex app-server": one saved thread, and turns that answer at once.
// Every request is written to CODEX_LOG, so tests can see what Agent Deck asked for.
import fs from 'node:fs';
import readline from 'node:readline';

const log = (m) => { if (process.env.FAKE_CODEX_LOG) fs.appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify(m) + '\n'); };
const cwd = process.env.FAKE_CODEX_CWD;
const THREAD = '01a00000-0000-7000-8000-000000000001';
const store = process.env.FAKE_CODEX_LOG ? process.env.FAKE_CODEX_LOG + '.thread.json' : null; // shared, like the real Codex files
const saved = () => (store && fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, 'utf8')) : null);
const first = [{ id: 't1', status: 'completed', items: [
  { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'Fix the cart total' }] },
  { type: 'commandExecution', id: 'c1', command: 'node test.js', aggregatedOutput: 'ok', status: 'completed' },
  { type: 'agentMessage', id: 'a1', text: 'The total is fixed.' },
] }];
const turnsNow = () => saved() || first;
const thread = () => ({ id: THREAD, cwd, name: 'Cart total', preview: 'Fix the cart total', updatedAt: 1796000000, ephemeral: false, turns: turnsNow() });
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method) log({ method: m.method, params: m.params });
  if (m.id === undefined) return;
  const ok = (result) => send({ id: m.id, result });
  switch (m.method) {
    case 'initialize': return ok({});
    case 'thread/list': return ok({ data: [{ ...thread(), turns: [] }], nextCursor: null });
    case 'thread/read': return ok({ thread: thread() });
    case 'thread/resume': return ok({ thread: thread(), model: 'gpt-test' });
    case 'thread/start': return ok({ thread: { ...thread(), id: '01a00000-0000-7000-8000-000000000002', turns: [] }, model: 'gpt-test' });
    case 'model/list': return ok({ data: [{ model: 'gpt-test', displayName: 'GPT Test', description: '', isDefault: true, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], defaultReasoningEffort: 'low' }] });
    case 'thread/name/set': return ok({});
    case 'turn/start': {
      const text = m.params.input[0].text;
      ok({ turn: { id: 't2' } });
      const turns = turnsNow();
      turns.push({ id: 't2', status: 'completed', items: [{ type: 'userMessage', id: 'u2', content: [{ type: 'text', text }] }, { type: 'agentMessage', id: 'a2', text: `You said: ${text}` }] });
      if (store) fs.writeFileSync(store, JSON.stringify(turns));
      send({ method: 'turn/started', params: { turn: { id: 't2' } } });
      send({ method: 'item/completed', params: { item: { type: 'agentMessage', id: 'a2', text: `You said: ${text}` } } });
      return send({ method: 'turn/completed', params: { turn: { id: 't2', status: 'completed' } } });
    }
    default: return send({ id: m.id, error: { code: -32601, message: `fake codex has no ${m.method}` } });
  }
});
