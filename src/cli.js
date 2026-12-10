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
import { checkCode } from './relay.js';

// What the running service last wrote about itself. Only a status note: if a crash left it unreadable, it says nothing.
const service = () => { try { return readJson('service.json', {}) || {}; } catch { return {}; } };

const LISTS = '0.3.7'; // relays from this version on keep a list of laptops, and approve new ones from the phone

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
  if (/^y/i.test(await ask('Is Agent Deck already set up on another laptop of yours? (y/n) '))) return joinRelay();
  needNode();
  say('\nChecking your Cloudflare account. If a browser page opens, sign in or make a free account, then choose Allow.');
  const exists = relayExists(say);
  if (exists !== false) {
    say(exists ? '\nThis Cloudflare account already has an Agent Deck relay. Sending it again from this laptop keeps the laptops that are on it.'
      + ` Laptops set up with Agent Deck older than ${LISTS} ask to join again: approve them on your phone.`
      : "\nAgent Deck couldn't check whether this account already has a relay.");
    if (!/^y/i.test(await ask('Send the relay from this laptop? (y/n) '))) throw new Error('Nothing was changed. To join the relay instead, run "agent-deck setup" again and answer y.');
  }
  const key = newCode(16);
  const url = await deploy(key);
  saveConfig({ relay: { url, key, room: newCode(4), version: VERSION, owner: true } });
}

// A laptop joins with a key of its own, and you approve it on your phone. Older relays still need the shared join code.
async function joinRelay() {
  say('\nThe relay\'s address is the one the Agent Deck app opens on your phone, like https://agent-deck.you.workers.dev');
  let url;
  while (!url) { try { url = new URL(await ask('Address: ')).origin; } catch { say('The address starts with https://'); } }
  const live = await relayVersion(url);
  if (live === null) throw new Error(`Couldn't reach the relay at ${url}. Check the address and that this laptop is online, then run "agent-deck setup" again.`);
  if (newer(LISTS, live)) {
    say('That relay is from an older Agent Deck, so it needs its join code. On a laptop that uses it, run "agent-deck relay".');
    const key = (await ask('Join code: ')).toUpperCase().replace(/[^A-Z0-9]/g, '');
    return saveConfig({ relay: { url, key, room: newCode(4) } });
  }
  const key = newCode(16);
  saveConfig({ relay: { url, key, room: newCode(4) } });
  say(`\nThis laptop asks to join your relay. On your phone, open Agent Deck and approve "${config().name}" on Home.`);
  say(`The phone shows a check code: it should be ${checkCode(key)}.`);
}

async function relayReady() {
  let asked = false;
  for (let i = 0; i < 900; i++) {
    const { relay } = service();
    if (relay === 'connected') return say('This laptop is connected to the relay.');
    if (/refused/.test(relay || '')) {
      throw new Error(`${relay} If you removed it on the phone by mistake, open Laptops on the phone, find it under "Removed", and let it ask again.`
        + ' If another laptop set up a new relay, run "agent-deck relay forget", then "agent-deck setup", and answer y.');
    }
    if (/^Waiting for approval/.test(relay || '') && !asked) { asked = true; say('\nWaiting for you to approve it on your phone...'); }
    if (i === 5 && !asked) say('Waiting for the relay. A new one can take a few minutes to come online...');
    if (i === 180 && !asked) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  say(`Not connected yet: ${service().relay || 'no answer'}\nThis laptop keeps trying. Run "agent-deck relay" to check, then "agent-deck pair".`);
}

const isRunning = () => fetch(`http://127.0.0.1:${PORT}/`).then((r) => r.ok, () => false);

async function stop() {
  const { pid } = service();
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
  const url = relay?.url;
  say(`\nPairing code:  ${spaced(full)}   (works once, for 10 minutes)`);
  if (!url) return say(`\nThis laptop isn't connected to a relay yet, so only this machine can open the app: http://localhost:${PORT}`);
  const link = `${url}/#/pair/${full}`;
  say(`Scan this with your phone's camera, or open ${url} on your phone.\n`);
  qrcode.generate(link, { small: true });
}

const commands = {
  async setup() {
    if (!config().pin) await askPin();
    await setupRelay();
    await background();
    if (config().relay) await relayReady();
    if (process.platform === 'win32' && !fs.existsSync(startup()) && /^y/i.test(await ask('Start Agent Deck when you sign in to Windows? (y/n) '))) autostart(true);
    showPairing();
  },
  relay() {
    const { relay } = config();
    if (!relay) return say('This laptop has no relay. Run "agent-deck setup".');
    if (process.argv[3] === 'forget') { saveConfig({ relay: null }); return say('Forgotten. Run "agent-deck setup" to connect again.'); }
    if (process.argv[3] === 'code') return say(`Join code:  ${spaced(relay.key)}   (only for laptops with Agent Deck older than ${LISTS}; keep it to yourself)`);
    say(`Address:     ${relay.url}\nCheck code:  ${checkCode(relay.key)}\nStatus:      ${service().relay || 'not running'}`);
    say('\nTo add a laptop: run Install.cmd on it, answer y, give it this address, then approve it on your phone.');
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
  async claude() {
    const on = process.argv[3] !== 'off';
    const { connectClaude } = await import('./texting.js');
    await connectClaude(on);
    say(on ? 'Claude sessions on this laptop can now text you through Agent Deck. Sessions already open pick it up when they restart.'
      : 'Claude sessions on this laptop can no longer text you through Agent Deck.');
  },
  help() {
    say(`agent-deck setup            set a PIN, set up the relay, start, and pair your phone
agent-deck relay            show the relay's address, for adding a laptop
agent-deck relay forget     leave the relay, to join it again or set up another
agent-deck pair             show a new pairing code
agent-deck stop             stop, so no phone can connect
agent-deck start            run in this window
agent-deck pin              change the PIN
agent-deck phones           list paired phones
agent-deck remove <id>      remove a phone
agent-deck autostart on|off start when you sign in to Windows
agent-deck claude on|off    let every Claude session here text you and hear your answer`);
  },
};
try { await (commands[process.argv[2]] || commands.help)(); } catch (e) { console.error(e.message); process.exitCode = 1; }
