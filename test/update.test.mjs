// Updates: a newer GitHub release shows on the phone, and Update downloads it, checks it and hands it to the installer.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { startService, pairAndUnlock } from './helpers.mjs';

// A stand-in for GitHub: one release, whose checksum can be made wrong.
const pkg = Buffer.from('pretend this is agent-deck-9.9.9.tgz');
const github = { status: 200, digest: `sha256:${crypto.createHash('sha256').update(pkg).digest('hex')}`, downloads: 0 };
const server = http.createServer((req, res) => {
  const base = `http://127.0.0.1:${server.address().port}`;
  if (req.url === '/repos/me/deck/releases/latest') {
    if (github.status !== 200) return res.writeHead(github.status).end('{}');
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      tag_name: 'v9.9.9', body: '- **Faster** chats', html_url: `${base}/release`,
      assets: [{ name: 'agent-deck-9.9.9.tgz', size: pkg.length, digest: github.digest, browser_download_url: `${base}/download/agent-deck-9.9.9.tgz` }],
    }));
  }
  if (req.url === '/download/agent-deck-9.9.9.tgz') { github.downloads++; return res.writeHead(200).end(pkg); }
  res.writeHead(404).end();
});
// The installer stand-in only notes what it was given, instead of replacing this checkout and stopping the service.
const fakeInstaller = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'deck-installer-')), 'install.mjs');
fs.writeFileSync(fakeInstaller, `import fs from 'node:fs'; import path from 'node:path';
const [file, pid, home] = process.argv.slice(2);
fs.writeFileSync(path.join(home, 'installer-ran.json'), JSON.stringify({ file, pid, data: fs.readFileSync(file, 'utf8') }));\n`);

let s;
before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  s = await startService({ AGENT_DECK_GITHUB: `http://127.0.0.1:${server.address().port}`, AGENT_DECK_REPO: 'me/deck', AGENT_DECK_INSTALLER: fakeInstaller, AGENT_DECK_UPDATE_DELAY: '100' });
});
after(() => { s.stop(); server.close(); });

const waitFor = async (check, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) { const v = await check(); if (v) return v; }
  throw new Error('Timed out');
};

test('a newer release on GitHub shows on the phone, with its notes', async () => {
  const { c } = await pairAndUnlock(s);
  assert.ok((await c.call('state')).device.features.includes('update'));
  const u = await c.call('update.check');
  assert.equal(u.latest, '9.9.9');
  assert.equal(u.available, true);
  assert.equal(u.notes, '- **Faster** chats');
  assert.equal(u.repo, 'me/deck');
  assert.equal(u.owner, false, 'a laptop that did not set up the relay never sends it');
  assert.equal((await c.call('state')).update.latest, '9.9.9');
});

test("a download that doesn't match GitHub's checksum is not installed", async () => {
  const { c } = await pairAndUnlock(s);
  github.digest = `sha256:${'0'.repeat(64)}`;
  const u = await c.call('update.install');
  assert.equal(u.state, 'failed');
  assert.match(u.error, /didn't match/);
  assert.equal(fs.existsSync(path.join(s.home, 'installer-ran.json')), false);
});

test('no release yet is said plainly', async () => {
  const { c } = await pairAndUnlock(s);
  github.status = 404;
  const u = await c.call('update.check');
  assert.match(u.problem, /no releases yet/);
  github.status = 200;
});

// Last, because the service then stops itself so the installer can replace it.
test('Update downloads the release, hands it to the installer and stops the service', async () => {
  const { c } = await pairAndUnlock(s);
  github.digest = `sha256:${crypto.createHash('sha256').update(pkg).digest('hex')}`;
  const events = [];
  c.ws.on('message', (d) => { const m = JSON.parse(d); if (m.ev === 'update') events.push(m.data.state); });
  const u = await c.call('update.install');
  assert.equal(u.state, 'installing');
  assert.ok(events.includes('downloading'), 'the phone hears that it is downloading');
  const ran = await waitFor(() => { try { return JSON.parse(fs.readFileSync(path.join(s.home, 'installer-ran.json'), 'utf8')); } catch { return null; } });
  assert.equal(ran.data, pkg.toString());
  assert.equal(path.basename(ran.file), 'agent-deck-9.9.9.tgz');
  assert.match(ran.pid, /^\d+$/);
  const note = JSON.parse(fs.readFileSync(path.join(s.home, 'update.json'), 'utf8'));
  assert.equal(note.to, '9.9.9');
  assert.equal(note.sha256, github.digest);
  await waitFor(async () => !(await fetch(`http://127.0.0.1:${s.port}/`).then(() => true, () => false)));
});

