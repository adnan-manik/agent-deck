// Sending the relay to Cloudflare, from the command line or, after an update, from the service on its own.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { HOME, config, saveConfig } from './store.js';
import { ROOT, buildRelay } from './site.js';

export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const WRANGLER = 'npx --yes wrangler@4';

export function needNode() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12)) throw new Error('Setting up the relay needs Node.js 22.12 or newer. Install the current version from https://nodejs.org, then run this again.');
}
export const newer = (a, b) => { // is version a newer than b?
  const [x, y] = [a, b].map((v) => String(v || '0').split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
// The version of the app the relay hands out, or null when the relay can't be reached.
export async function relayVersion(url) {
  try {
    const r = await fetch(`${url}/version.json`, { signal: AbortSignal.timeout(15_000), cache: 'no-store' });
    return r.ok ? (await r.json()).version || '0' : r.status === 404 ? '0' : null;
  } catch { return null; }
}
// Whether this Cloudflare account already has a relay, so a second laptop doesn't replace it by mistake.
export function relayExists(say) {
  const r = spawnSync(`${WRANGLER} deployments list --name agent-deck --json`, { shell: true, encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  const out = `${r.stdout}\n${r.stderr}`;
  if (r.status === 0) { try { return JSON.parse(r.stdout.slice(r.stdout.indexOf('['))).length > 0; } catch { return true; } }
  if (/10007|does not exist/i.test(out)) return false;
  say(out.trim().split('\n').slice(-5).join('\n'));
  return null;
}

// Builds the relay and sends it. With quiet, nobody is there to sign in, so Cloudflare's saved sign-in has to work.
export async function deploy(key, { quiet = false, account = null } = {}) {
  needNode();
  const dir = path.join(HOME, 'relay');
  const report = path.join(HOME, 'relay-setup.txt');
  buildRelay(dir, crypto.createHash('sha256').update(key).digest('hex'));
  fs.rmSync(report, { force: true });
  const env = { ...process.env, WRANGLER_OUTPUT_FILE_PATH: report, WRANGLER_SEND_METRICS: 'false', ...(quiet ? { CI: '1' } : {}), ...(account ? { CLOUDFLARE_ACCOUNT_ID: account } : {}) };
  const status = await new Promise((resolve) => {
    const c = spawn(`${WRANGLER} deploy`, { cwd: dir, shell: true, windowsHide: true, env, stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let out = '';
    c.stdout?.on('data', (d) => { out += d; });
    c.stderr?.on('data', (d) => { out += d; });
    const late = setTimeout(() => c.kill(), 10 * 60_000);
    c.on('error', () => resolve({ code: 1, out }));
    c.on('exit', (code) => { clearTimeout(late); resolve({ code, out }); });
  });
  const lines = fs.existsSync(report) ? fs.readFileSync(report, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const url = lines.find((l) => l.type === 'deploy')?.targets?.find((t) => /^https:|^http:..127/.test(t));
  fs.rmSync(report, { force: true });
  if (status.code !== 0 || !url) {
    const why = status.out.trim().split('\n').filter((l) => /error|login|auth|token/i.test(l)).slice(-2).join(' ');
    throw new Error(quiet ? `The relay wasn't updated: Cloudflare needs you to sign in again. On ${config().name}, run "agent-deck setup".${why ? `\n${why.slice(0, 300)}` : ''}`
      : '\nThe relay was not set up. See the message above, then run "agent-deck setup" again.');
  }
  return url.replace(/\/$/, '');
}

// Whether this laptop looks after the relay: it set it up, or it updated it once with the same Cloudflare account.
// Other laptops never send it, because they may be signed in to a different account that has a relay of its own.
export const ownsRelay = (relay = config().relay) => !!(relay && (relay.owner || relay.version));

// A sign-in can cover several Cloudflare accounts, and without anyone to ask, wrangler can't pick one.
// This finds the account that has the relay: the one where a worker called agent-deck exists.
export function relayAccount() {
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
  const who = spawnSync(`${WRANGLER} whoami`, { shell: true, encoding: 'utf8', windowsHide: true, env });
  const ids = [...new Set(`${who.stdout}`.match(/\b[0-9a-f]{32}\b/g) || [])];
  if (ids.length < 2) return ids[0] || null;
  return ids.find((id) => spawnSync(`${WRANGLER} deployments list --name agent-deck --json`, { shell: true, encoding: 'utf8', windowsHide: true, env: { ...env, CLOUDFLARE_ACCOUNT_ID: id } }).status === 0) || null;
}

// After an update, the laptop that looks after the relay brings it, and the phone app it hands out, up to this version.
// Only while the relay still takes this laptop's key: if another laptop has set up a new relay since, sending ours would
// cut off every laptop that joined the new one. `link()` is this laptop's connection to the relay: connected, refused or other.
export async function updateRelayQuietly(link = () => 'connected', waitMs = 120_000) {
  const relay = config().relay;
  if (!ownsRelay(relay)) return { state: 'other' };
  for (const end = Date.now() + waitMs; link() !== 'connected' && !/refused/.test(link() || '') && Date.now() < end;) await new Promise((r) => setTimeout(r, 1000));
  if (/refused/.test(link() || '')) {
    saveConfig({ relay: { ...relay, owner: false, version: null } }); // another laptop looks after the relay now
    return { state: 'other' };
  }
  if (link() !== 'connected') return { state: 'failed', error: "Couldn't connect to the relay, so it wasn't updated." };
  const live = await relayVersion(relay.url);
  if (live === null) return { state: 'failed', error: "Couldn't reach the relay to check its version." };
  if (!newer(VERSION, live)) return { state: 'current', version: live };
  const account = relay.account || relayAccount();
  if (account && account !== relay.account) saveConfig({ relay: { ...config().relay, account } });
  if (config().relay?.key !== relay.key) return { state: 'other' }; // forgotten or joined elsewhere meanwhile
  const url = await deploy(relay.key, { quiet: true, account });
  if (url !== relay.url) return { state: 'failed', error: `Cloudflare is signed in to a different account here (${url}). On ${config().name}, run "agent-deck setup" and sign in with the account that has ${relay.url}.` };
  saveConfig({ relay: { ...config().relay, owner: true } });
  return { state: 'updated', version: VERSION };
}
