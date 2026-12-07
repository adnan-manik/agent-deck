#!/usr/bin/env node
// The laptop side: set a PIN, set up the relay, pair a phone, start the service.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import qrcode from 'qrcode-terminal';
import { config, saveConfig, HOME, PORT, readJson } from './store.js';
import { setPin, newCode, newPairCode, revoke } from './auth.js';
import { VERSION, needNode, newer, relayVersion, relayExists, deploy } from './deploy.js';

const SELF = fileURLToPath(import.meta.url);
const say = (s = '') => console.log(s);

function ask(question, hidden) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.question(question, (a) => { rl.close(); if (hidden) say(); resolve(a.trim()); });
    if (hidden) rl._writeToOutput = () => {}; // typed digits are not shown
  });
}
async function askPin() {
  while (true) {
    const pin = await ask('Choose a PIN of 6 to 12 digits (it stays hidden): ', true);
    if (!/^\d{6,12}$/.test(pin)) { say('That needs to be 6 to 12 digits.'); continue; }
    if ((await ask('Type it again: ', true)) !== pin) { say("Those didn't match."); continue; }
    setPin(pin);
    return say('PIN saved.');
  }
}

/* ---------- The relay: a small program on the user's own Cloudflare account ---------- */
const spaced = (code) => code.replace(/(.{4})(?=.)/g, '$1 ');

// Any laptop holding the join code can bring the relay, and the app it hands out, up to its own version.
async function updateRelay(old) {
  const live = await relayVersion(old.url);
  if (live === null) return say(`\nCouldn't reach the relay at ${old.url} to check its version, so it wasn't updated. Run "agent-deck setup" again when this laptop is online.`);
  if (!newer(VERSION, live)) return;
  say(`\nThe relay hands out Agent Deck ${live === '0' ? '0.2' : live}, and this laptop has ${VERSION}.`);
  if (!old.version && !/^y/i.test(await ask('Update the relay now? Sign in with the Cloudflare account it was set up with. (y/n) '))) return say('Not updated. Run "agent-deck setup" again to update it later.');
  const url = await deploy(old.key);
  if (url !== old.url) {
    say(`\nThat went to a different Cloudflare account (${url}), so your phone won't see it. Sign out with "npx wrangler logout", then run "agent-deck setup" again and sign in with the account that has ${old.url}.`);
    return;
  }
  saveConfig({ relay: { ...old, version: old.version && VERSION, owner: true } }); // so later updates can send it without asking
  say('The relay is up to date. Your phone gets the new app the next time it opens.');
}

async function setupRelay() {
  const old = config().relay;
  if (old) return updateRelay(old);
  say('\nAgent Deck reaches your phone through a small relay on your own free Cloudflare account. All your laptops share one.');
  let key, url, version;
  if (/^y/i.test(await ask('Is Agent Deck 0.2 or newer already set up on another laptop of yours? (y/n) '))) {
    say('On that laptop, run "agent-deck relay". It shows an address and a join code.');
    while (!url) { try { url = new URL(await ask('Address: ')).origin; } catch { say('The address starts with https://'); } }
    key = (await ask('Join code: ')).toUpperCase().replace(/[^A-Z0-9]/g, '');
  } else {
    needNode();
    say('\nChecking your Cloudflare account. If a browser page opens, sign in or make a free account, then choose Allow.');
    const exists = relayExists(say);
    if (exists !== false) {
      say(exists ? '\nThis Cloudflare account already has an Agent Deck relay. Making a new one cuts off every laptop and phone that uses it.'
        + '\nTo join it instead, run "agent-deck relay" on a laptop that uses it, then run "agent-deck setup" here and answer y.'
        : "\nAgent Deck couldn't check whether this account already has a relay.");
      if ((await ask('To make a new relay anyway, type replace: ')).toLowerCase() !== 'replace') throw new Error('Nothing was changed.');
    }
    key = newCode(16);
    url = await deploy(key);
    version = VERSION;
  }
  saveConfig({ relay: { url, key, room: newCode(4), version, owner: !!version } });
}

async function relayReady() {
  for (let i = 0; i < 180; i++) {
    const { relay } = readJson('service.json', {});
    if (relay === 'connected') return say('This laptop is connected to the relay.');
    if (/refused/.test(relay || '')) throw new Error(`${relay} To enter it again, run "agent-deck relay forget", then "agent-deck setup".`);
    if (i === 5) say("Waiting for the relay. A new one can take a few minutes to come online...");
    await new Promise((r) => setTimeout(r, 1000));
  }
  say(`Not connected yet: ${readJson('service.json', {}).relay || 'no answer'}\nThis laptop keeps trying. Run "agent-deck relay" to check, then "agent-deck pair".`);
}

/* ---------- Tailscale, the other way to connect ---------- */
function tailscale(args, opts = {}) {
  const usual = 'C:\\Program Files\\Tailscale\\tailscale.exe';
  return spawnSync(process.platform === 'win32' && fs.existsSync(usual) ? usual : 'tailscale', args, { encoding: 'utf8', windowsHide: true, ...opts });
}
function address() {
  try {
    const me = JSON.parse(tailscale(['status', '--json']).stdout).Self;
    return me?.DNSName ? `https://${me.DNSName.replace(/\.$/, '')}` : null;
  } catch { return null; }
}
function setupTailscale() {
  if (!address()) return say('Tailscale is not installed or not signed in here. Install it from https://tailscale.com/download, sign in, then run "agent-deck setup tailscale" again.');
  const r = tailscale(['serve', '--bg', String(PORT)], { stdio: 'inherit', timeout: 120_000 });
  if (r.status !== 0) say('\nTailscale could not share the app yet. Follow its message above, then run "agent-deck setup tailscale" again.');
}

const isRunning = () => fetch(`http://127.0.0.1:${PORT}/`).then((r) => r.ok, () => false);

async function stop() {
  const { pid } = readJson('service.json', {});
  if (!pid || !(await isRunning())) return false;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  else process.kill(pid);
  return true;
}
async function background() {
  await stop(); // so an update takes effect
  const log = fs.openSync(path.join(HOME, 'service.log'), 'a');
  spawn(process.execPath, [SELF, 'start'], { detached: true, windowsHide: true, stdio: ['ignore', log, log], cwd: os.homedir() }).unref();
  for (let i = 0; i < 40 && !(await isRunning()); i++) await new Promise((r) => setTimeout(r, 250));
  if (!(await isRunning())) throw new Error(`The service didn't start. See ${path.join(HOME, 'service.log')}`);
}

const startup = () => path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Agent Deck.vbs');
function autostart(on) {
  if (process.platform !== 'win32') throw new Error('Starting at sign-in is only set up for Windows so far.');
  if (!on) fs.rmSync(startup(), { force: true });
  else fs.writeFileSync(startup(), `CreateObject("WScript.Shell").Run """${process.execPath}"" ""${SELF}"" start", 0, False\r\n`);
  say(on ? 'Agent Deck will start when you sign in to Windows.' : 'Agent Deck will no longer start by itself.');
}

function showPairing() {
  const { relay } = config();
  const code = newPairCode();
  const full = relay ? relay.room + code : code;
  const url = relay ? relay.url : address();
  say(`\nPairing code:  ${spaced(full)}   (works once, for 10 minutes)`);
  if (!url) return say(`\nThis laptop isn't connected to a relay or Tailscale, so only this machine can open the app: http://localhost:${PORT}`);
  const link = relay ? `${url}/#/pair/${full}` : url;
  say(`Scan this with your phone's camera, or open ${url} on your phone.\n`);
  qrcode.generate(link, { small: true });
}

const commands = {
  async setup() {
    if (!config().pin) await askPin();
    if (process.argv[3] === 'tailscale') { saveConfig({ relay: null }); setupTailscale(); } else await setupRelay();
    await background();
    if (config().relay) await relayReady();
    if (process.platform === 'win32' && !fs.existsSync(startup()) && /^y/i.test(await ask('Start Agent Deck when you sign in to Windows? (y/n) '))) autostart(true);
    showPairing();
  },
  relay() {
    const { relay } = config();
    if (!relay) return say('This laptop has no relay. Run "agent-deck setup".');
    if (process.argv[3] === 'forget') { saveConfig({ relay: null }); return say('Forgotten. Run "agent-deck setup" to connect again.'); }
    say(`Address:    ${relay.url}\nJoin code:  ${spaced(relay.key)}   (only for your own laptops)\nStatus:     ${readJson('service.json', {}).relay || 'not running'}`);
  },
  async start() {
    const { startServer } = await import('./server.js');
    await startServer();
    say(`Agent Deck is running on http://localhost:${PORT}`);
  },
  async stop() { say((await stop()) ? 'Agent Deck has stopped. No phone can connect until you run "agent-deck setup" again.' : 'Agent Deck was not running.'); },
  pair: showPairing,
  pin: askPin,
  phones() {
    const list = config().phones;
    say(list.length ? list.map((p) => `${p.id}  ${p.name}  added ${new Date(p.added).toLocaleDateString()}`).join('\n') : 'No phones are paired.');
  },
  remove() { revoke(process.argv[3]); say('Removed.'); },
  autostart() { autostart(process.argv[3] !== 'off'); },
  help() {
    say(`agent-deck setup            set a PIN, set up the relay, start, and pair your phone
agent-deck setup tailscale  connect through Tailscale instead
agent-deck relay            show the address and join code for your other laptops
agent-deck pair             show a new pairing code
agent-deck stop             stop, so no phone can connect
agent-deck start            run in this window
agent-deck pin              change the PIN
agent-deck phones           list paired phones
agent-deck remove <id>      remove a phone
agent-deck autostart on|off start when you sign in to Windows`);
  },
};
try { await (commands[process.argv[2]] || commands.help)(); } catch (e) { console.error(e.message); process.exitCode = 1; }
