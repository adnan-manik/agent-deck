// JSON-RPC over a child process's stdin and stdout, one message per line. Codex and Gemini both use it.
import { spawn } from 'node:child_process';
import { cleanEnv } from '../store.js';

export function rpcProcess(cmd, args, { cwd, shell, onNotify, onRequest, onExit }) {
  // .cmd files need a shell. The path comes from this laptop, never from the phone, and the arguments are fixed.
  const options = { cwd, shell, env: cleanEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] };
  const child = shell ? spawn(`"${cmd}" ${args.join(' ')}`, options) : spawn(cmd, args, options);
  const waiting = new Map();
  let next = 1, buffer = '', errors = '', dead = false;
  const write = (msg) => { if (!dead) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n'); };

  const end = (why) => {
    if (dead) return;
    dead = true;
    const err = new Error(why);
    for (const { reject } of waiting.values()) reject(err);
    waiting.clear();
    onExit?.(err);
  };
  child.on('error', (e) => end(e.code === 'ENOENT' ? `${cmd} isn't installed on this laptop.` : e.message));
  child.on('exit', (code) => end(errors.trim().split('\n').slice(-3).join('\n') || `The agent stopped (code ${code}).`));
  child.stdin.on('error', () => {});
  child.stderr.on('data', (d) => { errors = (errors + d).slice(-2000); });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buffer += d;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('{')) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.method && m.id !== undefined) {
        Promise.resolve(onRequest(m.method, m.params || {}, m.id))
          .then((result) => write({ id: m.id, result }))
          .catch((e) => write({ id: m.id, error: { code: -32601, message: e.message } }));
      } else if (m.method) onNotify(m.method, m.params || {});
      else if (waiting.has(m.id)) {
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        if (m.error) w.reject(new Error(m.error.data?.details || m.error.message || 'The agent returned an error.'));
        else w.resolve(m.result);
      }
    }
  });

  return {
    get dead() { return dead; },
    notify: (method, params) => write({ method, params }),
    call: (method, params) => new Promise((resolve, reject) => {
      if (dead) return reject(new Error('The agent is not running.'));
      const id = next++;
      waiting.set(id, { resolve, reject });
      write({ id, method, params });
    }),
    kill() {
      if (dead) return;
      // A .cmd launcher starts the real program as its own child, so end the whole tree on Windows.
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      else child.kill();
    },
  };
}

// Questions the agent is waiting on. `open` shows one on the phone and resolves with the answer.
export function pendingRequests(emit) {
  const open = new Map();
  return {
    open(item) {
      return new Promise((resolve) => {
        open.set(item.id, { item, resolve });
        emit('item', { ...item, kind: 'request', state: 'open' });
      });
    },
    answer(id, answer) {
      const r = open.get(id);
      if (!r) return false;
      open.delete(id);
      const state = answer.choice === 'deny' ? 'denied' : r.item.questions ? 'answered' : 'allowed';
      emit('item', { ...r.item, kind: 'request', state, answer: answer.answers || null });
      r.resolve(answer);
      return true;
    },
    drop(id) { // the agent no longer needs the answer
      const r = open.get(id);
      if (!r) return;
      open.delete(id);
      emit('item', { ...r.item, kind: 'request', state: 'expired' });
      r.resolve({ choice: 'deny' });
    },
    dropAll() { for (const id of [...open.keys()]) this.drop(id); },
  };
}

export const clip = (s, n = 6000) => {
  const t = typeof s === 'string' ? s : s == null ? '' : JSON.stringify(s, null, 2);
  return t.length > n ? `${t.slice(0, n)}\n… ${t.length - n} more characters` : t;
};
