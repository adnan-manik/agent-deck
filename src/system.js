// Laptop status, power controls, and staying awake while an agent works.
import os from 'node:os';
import fs from 'node:fs/promises';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const win = process.platform === 'win32';
const ps = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20_000 });

let last = os.cpus();
const history = []; // CPU %, one value every 10 seconds, for the last 10 minutes
let battery = null;

function cpuNow() {
  const now = os.cpus();
  let idle = 0, total = 0;
  now.forEach((c, i) => {
    const before = last[i]?.times || c.times;
    for (const k of Object.keys(c.times)) total += c.times[k] - before[k];
    idle += c.times.idle - before.idle;
  });
  last = now;
  return total ? Math.round(100 * (1 - idle / total)) : 0;
}

async function readBattery() {
  if (!win) return;
  try {
    const { stdout } = await ps('Get-CimInstance Win32_Battery | Select-Object -First 1 EstimatedChargeRemaining,BatteryStatus | ConvertTo-Json -Compress');
    const b = stdout.trim() ? JSON.parse(stdout) : null;
    // BatteryStatus 1, 4 and 5 mean it is running on battery.
    battery = b ? { percent: Math.min(100, b.EstimatedChargeRemaining), charging: ![1, 4, 5].includes(b.BatteryStatus) } : null;
  } catch { battery = null; }
}

export function watchSystem(onSample) {
  const sample = async () => {
    history.push(cpuNow());
    if (history.length > 60) history.shift();
    onSample(await status());
  };
  readBattery();
  setInterval(sample, 10_000).unref();
  setInterval(readBattery, 60_000).unref();
}

export async function status() {
  let disk = null;
  try {
    const d = await fs.statfs(os.homedir());
    disk = { total: d.blocks * d.bsize, used: (d.blocks - d.bavail) * d.bsize };
  } catch { /* not available */ }
  return { cpu: history.at(-1) ?? 0, cpuHistory: history, memory: { total: os.totalmem(), used: os.totalmem() - os.freemem() }, disk, battery, uptime: os.uptime(), os: win ? os.version() : `${os.type()} ${os.release()}`, power: win };
}

export async function power(action) {
  if (!win) throw new Error('Power controls only work on Windows laptops for now.');
  if (action === 'lock') return void run('rundll32.exe', ['user32.dll,LockWorkStation']);
  if (action === 'sleep') return void ps("Start-Sleep 2; Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)").catch(() => {});
  if (action === 'restart') return void (await run('shutdown.exe', ['/r', '/t', '30', '/c', 'Restart requested from Agent Deck']));
  if (action === 'cancel-restart') return void (await run('shutdown.exe', ['/a']));
  throw new Error('Unknown action.');
}

// Windows stays awake for as long as this helper process is running. The screen can still turn off.
let helper = null;
export function keepAwake(on) {
  if (!win || on === !!helper) return;
  if (!on) { helper.kill(); helper = null; return; }
  const script = `$s = Add-Type -PassThru -Name Awake -Namespace AgentDeck -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { [void]$s::SetThreadExecutionState(1); Start-Sleep 25 }`;
  helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: 'ignore' });
  helper.on('exit', () => { helper = null; });
}
