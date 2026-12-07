// Real terminals on the laptop. They keep running when the phone disconnects.
import fs from 'node:fs';
import os from 'node:os';
import pty from 'node-pty';
import { newId, cleanEnv, audit } from './store.js';

const KEEP = 200_000; // characters of earlier output shown again when the phone reconnects

export function createTerminals({ broadcast }) {
  const terms = new Map();
  const info = (t) => ({ id: t.id, title: t.title, cwd: t.cwd, createdAt: t.createdAt });
  const get = (id) => { const t = terms.get(id); if (!t) throw new Error('That terminal has closed.'); return t; };
  const size = (n, low, high) => Math.max(low, Math.min(high, Math.round(Number(n)) || low));
  return {
    list: () => [...terms.values()].map(info),
    open({ cwd, cols, rows }, phone) {
      const dir = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
      const shell = process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || 'bash';
      const p = pty.spawn(shell, process.platform === 'win32' ? ['-NoLogo'] : [], { name: 'xterm-256color', cwd: dir, env: cleanEnv(), cols: size(cols, 20, 300), rows: size(rows, 5, 200) });
      const t = { id: newId(), pty: p, title: dir.split(/[\\/]/).pop() || dir, cwd: dir, buffer: '', createdAt: Date.now() };
      terms.set(t.id, t);
      audit('terminal opened', `${phone.name}  ${dir}`);
      p.onData((data) => { t.buffer = (t.buffer + data).slice(-KEEP); broadcast('term', { id: t.id, data }); });
      p.onExit(() => { terms.delete(t.id); broadcast('term.gone', { id: t.id }); });
      return info(t);
    },
    read: ({ id }) => ({ ...info(get(id)), buffer: get(id).buffer }),
    write: ({ id, data }) => { get(id).pty.write(String(data)); },
    resize: ({ id, cols, rows }) => { get(id).pty.resize(size(cols, 20, 300), size(rows, 5, 200)); },
    close: ({ id }) => { get(id).pty.kill(); },
    closeAll() { for (const t of terms.values()) t.pty.kill(); },
  };
}
