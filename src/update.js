// New versions come from this project's GitHub releases. The phone shows when one is out, and installs it when you tap Update.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { HOME, readJson, writeJson, audit } from './store.js';
import { ROOT } from './site.js';
import { VERSION, newer, ownsRelay, updateRelayQuietly } from './deploy.js';

const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
// A fork that changes "repository" in package.json gets its updates from its own releases.
export const REPO = process.env.AGENT_DECK_REPO || String(PKG.repository?.url || PKG.repository || '').match(/github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/)?.[1] || 'adnan-manik/agent-deck';
const API = process.env.AGENT_DECK_GITHUB || 'https://api.github.com';
const EVERY = 6 * 3600_000;
const DIR = path.join(HOME, 'updates');

export function createUpdates({ changed, shutdown, relayLink = () => 'connected' }) {
  let latest = null, checkedAt = 0, checking = null, problem = null;
  let job = { state: 'idle' }; // idle, downloading, installing, failed
  let relay = { state: ownsRelay() ? 'checking' : 'other' };
  const last = readJson('update.json', null); // how the last update went, kept until a phone has seen it
  const info = () => ({
    current: VERSION, repo: REPO, latest: latest?.version || null, notes: latest?.notes || '', url: latest?.url || null,
    available: !!(latest?.asset && newer(latest.version, VERSION)), checkedAt, problem, ...job, relay, owner: ownsRelay(),
    last: last?.finished ? { from: last.from, to: last.to, ok: last.ok, error: last.error, at: last.finished } : null,
  });
  const tell = () => changed(info());

  async function check() {
    if (checking) return checking;
    checking = (async () => {
      try {
        const r = await fetch(`${API}/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'agent-deck' }, signal: AbortSignal.timeout(20_000) });
        if (!r.ok) throw new Error(r.status === 404 ? `${REPO} has no releases yet.` : `GitHub answered ${r.status}.`);
        const rel = await r.json();
        const version = String(rel.tag_name || '').replace(/^v/, '');
        const asset = (rel.assets || []).find((a) => a.name === `agent-deck-${version}.tgz`);
        latest = { version, notes: String(rel.body || '').slice(0, 4000), url: rel.html_url, asset: asset && { url: asset.browser_download_url, size: asset.size, digest: asset.digest || null } };
        problem = null;
      } catch (e) { problem = e.name === 'TimeoutError' ? "GitHub didn't answer." : e.message; }
      checkedAt = Date.now();
      tell();
      return info();
    })().finally(() => { checking = null; });
    return checking;
  }

  async function install(by) {
    if (job.state === 'downloading' || job.state === 'installing') return info();
    await check();
    if (!info().available) throw new Error(problem || `${VERSION} is the newest version.`);
    const { version, asset } = latest;
    job = { state: 'downloading', to: version };
    tell();
    try {
      const r = await fetch(asset.url, { headers: { 'User-Agent': 'agent-deck' }, signal: AbortSignal.timeout(5 * 60_000) });
      if (!r.ok) throw new Error(`The download failed (${r.status}).`);
      const data = Buffer.from(await r.arrayBuffer());
      const sum = `sha256:${crypto.createHash('sha256').update(data).digest('hex')}`;
      if ((asset.size && data.length !== asset.size) || (asset.digest && asset.digest !== sum)) throw new Error("The download didn't match the release on GitHub, so it wasn't installed.");
      fs.rmSync(DIR, { recursive: true, force: true });
      fs.mkdirSync(DIR, { recursive: true });
      const file = path.join(DIR, `agent-deck-${version}.tgz`);
      fs.writeFileSync(file, data);
      writeJson('update.json', { from: VERSION, to: version, sha256: sum, started: Date.now() });
      // The installed files can't be replaced while this service runs from them, so a copy of the installer runs on its own.
      const helper = path.join(DIR, 'install.mjs');
      fs.copyFileSync(process.env.AGENT_DECK_INSTALLER || path.join(ROOT, 'src', 'installer.mjs'), helper);
      const log = fs.openSync(path.join(DIR, 'install.log'), 'w');
      spawn(process.execPath, [helper, file, String(process.pid), HOME], { detached: true, windowsHide: true, stdio: ['ignore', log, log], cwd: os.homedir() }).unref();
      audit(`update to ${version} started`, by);
      job = { state: 'installing', to: version };
      // Stop cleanly (agents, terminals) once the phone has heard, so the installer can replace the files.
      // The installer waits for this; it can't stop the service itself, because it would stop with it.
      setTimeout(shutdown, 1500);
    } catch (e) {
      job = { state: 'failed', to: version, error: e.name === 'TimeoutError' ? 'The download took too long.' : e.message };
    }
    tell();
    return info();
  }

  // The phone has shown how the last update went.
  function seen() { if (last?.finished) { fs.rmSync(path.join(HOME, 'update.json'), { force: true }); last.finished = null; tell(); } }

  // Check a minute after starting, then every 6 hours. After an update, the laptop that looks after the relay updates it too.
  setTimeout(check, Number(process.env.AGENT_DECK_UPDATE_DELAY ?? 60_000)).unref();
  setInterval(check, EVERY).unref();
  if (ownsRelay()) {
    setTimeout(async () => {
      relay = { state: 'checking' };
      try { relay = await updateRelayQuietly(relayLink); } catch (e) { relay = { state: 'failed', error: e.message }; }
      tell();
    }, Number(process.env.AGENT_DECK_RELAY_DELAY ?? 5_000)).unref();
  }
  return { info, check, install, seen };
}
