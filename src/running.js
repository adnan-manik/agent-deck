// The apps open on the laptop, like Task Manager's list: each app with a window, with its memory and CPU use, and a way
// to close it (as if you clicked its X) or end it (forced). Windows only for now.
// The phone can only act on an app from the latest list, never on any process it names, and never on Windows itself.
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const canListApps = process.platform === 'win32';
const ps = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 });

// The windows you can see on the taskbar (visible, not owned by another window, not a tool window, with a title), like
// Task Manager's Apps list, and every process's name, memory and CPU seconds. Windows can also close a window for us.
const WINS = `Add-Type -TypeDefinition @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class AgentDeckWindows {
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, Each f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
  public static List<object> All() {
    var list = new List<object>();
    EnumWindows((h, p) => {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero || (GetWindowLong(h, -20) & 0x80) != 0) return true;
      var s = new StringBuilder(512); GetWindowText(h, s, 512); if (s.Length == 0) return true;
      int cloaked = 0; DwmGetWindowAttribute(h, 14, out cloaked, 4);
      uint pid; GetWindowThreadProcessId(h, out pid);
      // A Store app draws inside a frame window that belongs to ApplicationFrameHost: the app is the one inside.
      int inner = 0; uint own = pid;
      EnumChildWindows(h, (c, q) => { uint cp; GetWindowThreadProcessId(c, out cp); if (cp != own) { inner = (int)cp; return false; } return true; }, IntPtr.Zero);
      list.Add(new { pid = (int)pid, inner = inner, hwnd = h.ToInt64(), title = s.ToString(), cloaked = cloaked });
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
"@`;
const LIST = `${WINS}
$w = [AgentDeckWindows]::All()
$p = Get-Process | ForEach-Object { [pscustomobject]@{ id = $_.Id; name = $_.ProcessName; mem = $_.WorkingSet64; cpu = [double]$_.CPU } }
$d = @{}; foreach ($x in $w) { foreach ($i in @($x.pid, $x.inner)) { if ($i -and -not $d.ContainsKey([string]$i)) { $d[[string]$i] = (Get-Process -Id $i -ErrorAction SilentlyContinue).Description } } }
[pscustomobject]@{ windows = @($w); processes = @($p); names = $d } | ConvertTo-Json -Compress -Depth 4`;
// Parts of Windows itself: never ended from the phone.
const WINDOWS = /^(explorer|dwm|csrss|winlogon|wininit|lsass|services|smss|svchost|fontdrvhost|sihost|ctfmon|ShellExperienceHost|StartMenuExperienceHost|SearchHost|TextInputHost|LockApp|System|Idle|Registry)$/i;

let last = null; // { at, apps, cpu: Map name -> CPU seconds }
let asking = null;
let stale = false;

// Several phones looking at once share one look, a few seconds old at most.
export function openApps() {
  if (!canListApps) return Promise.reject(new Error('This works on Windows laptops for now.'));
  if (last && !stale && Date.now() - last.at < 3000) return Promise.resolve(last.apps.map(({ hwnds, titles: _, ...rest }) => rest));
  asking ??= read().finally(() => { asking = null; });
  return asking;
}

async function read() {
  const { stdout } = await ps(LIST);
  const got = JSON.parse(stdout || '{}');
  const procs = [].concat(got.processes || []), wins = [].concat(got.windows || []), names = got.names || {};
  const at = Date.now();
  const nameOf = new Map(procs.map((p) => [p.id, p.name]));
  // An app is all the processes of one name (a browser has dozens): their memory and CPU add up.
  const byName = new Map();
  for (const p of procs) {
    const g = byName.get(p.name) || { mem: 0, cpu: 0, windows: [] };
    g.mem += p.mem || 0;
    g.cpu += p.cpu || 0;
    byName.set(p.name, g);
  }
  const frames = []; // Store apps' frames with no app inside (it's suspended): each one alone, closed by its window only
  for (const w0 of wins) {
    // A Store app's frame counts as the app inside it, so Calculator and Photos are two apps, not one shared host.
    const framed = nameOf.get(w0.pid) === 'ApplicationFrameHost';
    const w = framed && w0.inner && nameOf.has(w0.inner) ? { ...w0, pid: w0.inner } : w0;
    const name = nameOf.get(w.pid);
    if (!name || w.title === 'Program Manager') continue;
    if (framed && w === w0) { frames.push(w); continue; }
    // Parts of Windows (the input panel), but not File Explorer's windows.
    if (WINDOWS.test(name) && !(name === 'explorer' && !w.cloaked)) continue;
    byName.get(name)?.windows.push(w);
  }
  const cores = os.cpus().length || 1;
  const apps = [];
  for (const [name, g] of byName) {
    if (!g.windows.length) continue;
    const before = last?.cpu.get(name);
    const seconds = (at - (last?.at || at)) / 1000;
    const main = g.windows[0];
    apps.push({
      id: main.pid, key: name,
      // Store apps run as ApplicationFrameHost: the window's title is the better name.
      name: name === 'ApplicationFrameHost' ? main.title : String(names[main.pid] || name).replace(/\.exe$/i, ''),
      title: g.windows.map((w) => w.title).join(' · ').slice(0, 300),
      windows: g.windows.length,
      hwnds: g.windows.map((w) => w.hwnd),
      titles: g.windows.map((w) => w.title),
      memory: g.mem,
      cpu: before != null && seconds > 0.5 ? Math.max(0, Math.min(100, Math.round(((g.cpu - before) / seconds / cores) * 100))) : null,
      windowsPart: WINDOWS.test(name),
      self: g.windows.some((w) => w.pid === process.pid),
    });
  }
  // Store app frames whose app is asleep: one row each; their shared host is never ended.
  const listed = new Set(apps.flatMap((a) => a.titles));
  for (const w of frames) {
    if (listed.has(w.title)) continue;
    apps.push({ id: w.pid, key: `frame ${w.hwnd}`, name: w.title, title: w.title, windows: 1, hwnds: [w.hwnd], memory: 0, cpu: null, windowsPart: true, self: false, frame: true });
  }
  apps.sort((a, b) => b.memory - a.memory);
  stale = false;
  last = { at, apps, cpu: new Map([...byName].map(([n, g]) => [n, g.cpu])) };
  return apps.map(({ hwnds, titles: _, ...rest }) => rest);
}

// how: 'close' asks the app to close, like clicking its X (it may ask on the laptop to save first); 'end' forces it.
export async function closeApp({ id, key, how = 'close' }) {
  if (!canListApps) throw new Error('This works on Windows laptops for now.');
  const app = last && Date.now() - last.at < 5 * 60_000 && last.apps.find((a) => (key ? a.key === key : a.id === Number(id)));
  if (!app) throw new Error('That app is no longer in the list. Look again.');
  if (app.self) throw new Error("That's Agent Deck itself.");
  if (how === 'end') {
    if (app.windowsPart) throw new Error(`${app.name} is part of Windows, so it isn't ended from the phone.`);
    await run('taskkill.exe', ['/PID', String(app.id), '/T', '/F'], { windowsHide: true, timeout: 20_000 }).catch((e) => {
      throw new Error(/not found/i.test(String(e.stderr)) ? `${app.name} has already closed.` : `${app.name} couldn't be ended: ${String(e.stderr || e.message).trim()}`);
    });
  } else {
    // Each of its windows gets what clicking its X sends: the app may still ask, on the laptop, to save first.
    const { stdout } = await ps(`${WINS}
${app.hwnds.map((h) => `[void][AgentDeckWindows]::PostMessage([IntPtr]${Number(h)}, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)`).join('; ')}
if (Get-Process -Id ${Number(app.id)} -ErrorAction SilentlyContinue) { 'asked' } else { 'gone' }`);
    if (!/asked|gone/.test(stdout)) throw new Error(`${app.name} didn't close. Try End task.`);
  }
  stale = true; // the next look is a fresh one, but the list still holds for another close meanwhile
  return app;
}
