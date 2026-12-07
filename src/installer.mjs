// Installs a downloaded Agent Deck over the running one, then starts it again.
// The service copies this file out of the package and runs it on its own, because npm replaces the package's files.
// It uses nothing from the package: node install.mjs <file.tgz> <service pid> <Agent Deck folder>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const [file, pid, home] = process.argv.slice(2);
const win = process.platform === 'win32';
const log = (s) => console.log(`${new Date().toISOString()} ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd) => spawnSync(cmd, { shell: true, encoding: 'utf8', windowsHide: true });
function finish(result) {
  const f = path.join(home, 'update.json');
  let old = {};
  try { old = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* none */ }
  fs.writeFileSync(f, JSON.stringify({ ...old, ...result, finished: Date.now() }, null, 2));
}

// The service stops itself, with its agents and terminals, once the phone has heard. Wait for it.
// Never stop its process tree: this installer was started by the service, so it's part of that tree.
const running = () => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; } };
log(`waiting for ${pid} to stop`);
for (let i = 0; i < 60 && running(); i++) await sleep(500);
if (running()) {
  log('it did not stop, so stopping it');
  if (win) spawnSync('taskkill', ['/PID', pid, '/F'], { windowsHide: true });
  else { try { process.kill(Number(pid), 'SIGKILL'); } catch { /* already stopped */ } }
}
await sleep(1500); // let Windows let go of its files

let r;
for (let i = 1; i <= 3; i++) {
  log(`npm install, try ${i}`);
  r = sh(`npm install -g --no-fund --no-audit --loglevel=error "${file}"`);
  log(`${r.status} ${r.stdout || ''}${r.stderr || ''}`.trim());
  if (r.status === 0) break;
  await sleep(5000);
}
const ok = r.status === 0;
const root = sh('npm root -g').stdout.trim();
const prefix = sh('npm prefix -g').stdout.trim();
// Without the .ps1 file, PowerShell uses agent-deck.cmd, which it never blocks.
if (ok && win && prefix) fs.rmSync(path.join(prefix, 'agent-deck.ps1'), { force: true });
finish(ok ? { ok: true } : { ok: false, error: `npm couldn't install it: ${`${r.stderr || r.stdout || ''}`.trim().split('\n').slice(-3).join(' ').slice(0, 400)}` });

// Start the service again, new or, if the install failed, whatever is there.
const cli = path.join(root, 'agent-deck', 'src', 'cli.js');
log(`starting ${cli}`);
const out = fs.openSync(path.join(home, 'service.log'), 'a');
spawn(process.execPath, [cli, 'start'], { detached: true, windowsHide: true, stdio: ['ignore', out, out], cwd: os.homedir() }).unref();
log('done');
