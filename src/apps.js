// Desktop apps the phone can open on the laptop. Only apps from this fixed list, and only ones Windows says are installed.
// Nothing the phone sends becomes shell text: app ids are looked up here, and a folder is passed as one argument.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { findClaude } from './agents/claude.js';
import { findCodex } from './agents/codex.js';

const LOCAL = process.env.LOCALAPPDATA || '';
const KNOWN = [
  { id: 'claude', name: 'Claude', match: /^Claude$/ },
  { id: 'codex', name: 'Codex', match: /^(ChatGPT|Codex)$/, appId: /^OpenAI\.Codex/ },
  { id: 'antigravity', name: 'Antigravity', match: /^Antigravity$/, exe: path.join(LOCAL, 'Programs', 'antigravity', 'Antigravity.exe') },
  { id: 'vscode', name: 'VS Code', match: /^Visual Studio Code$/, exe: path.join(LOCAL, 'Programs', 'Microsoft VS Code', 'Code.exe') },
  { id: 'cursor', name: 'Cursor', match: /^Cursor$/, exe: path.join(LOCAL, 'Programs', 'cursor', 'Cursor.exe') },
  { id: 'windsurf', name: 'Windsurf', match: /^Windsurf$/, exe: path.join(LOCAL, 'Programs', 'Windsurf', 'Windsurf.exe') },
  { id: 'terminal', name: 'Terminal', match: /^Terminal$/, appId: /^Microsoft\.WindowsTerminal/ },
];

let found = null;
function startApps() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-Command', 'Get-StartApps | ConvertTo-Json -Compress'],
    { windowsHide: true, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
      try { resolve(err ? [] : [].concat(JSON.parse(out))); } catch { resolve([]); }
    }));
}
export async function listApps() {
  if (!found || found.at < Date.now() - 10 * 60_000) {
    const start = await startApps();
    const apps = [];
    for (const k of KNOWN) {
      const hit = start.find((a) => k.match.test(a.Name) && (!k.appId || k.appId.test(a.AppID)));
      if (hit) apps.push({ ...k, appId: hit.AppID, folder: !!(k.exe && fs.existsSync(k.exe)) || k.id === 'terminal' });
    }
    found = { at: Date.now(), apps };
  }
  return found.apps.map(({ id, name, folder }) => ({ id, name, folder, cli: (id === 'claude' && !!findClaude()) || (id === 'codex' && !!findCodex()) }));
}

const run = (exe, args) => new Promise((resolve, reject) => {
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.once('error', (e) => reject(new Error(`It didn't open: ${e.message}`)));
  child.once('spawn', () => { child.unref(); resolve(); });
});

// action: 'open' (the app), 'folder' (the app, in a project folder), or 'cli' (the agent's command line, in a terminal in that folder).
export async function openApp({ id, folder, action = 'open' }) {
  await listApps();
  const app = found.apps.find((a) => a.id === id);
  if (!app) throw new Error("That app isn't installed on this laptop.");
  const dir = folder && path.resolve(String(folder));
  if (action !== 'open' && (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory())) throw new Error(`This folder doesn't exist on the laptop: ${folder || '(none)'}`);
  if (action === 'cli') {
    const exe = id === 'claude' ? findClaude() : id === 'codex' ? findCodex() : null;
    if (!exe) throw new Error(`${app.name}'s command line isn't installed on this laptop.`);
    return run('wt.exe', ['-d', dir, exe]);
  }
  if (action === 'folder') {
    if (id === 'terminal') return run('wt.exe', ['-d', dir]);
    if (!app.exe || !fs.existsSync(app.exe)) throw new Error(`${app.name} can't open a folder from here.`);
    return run(app.exe, [dir]);
  }
  return run('explorer.exe', [`shell:AppsFolder\\${app.appId}`]);
}
