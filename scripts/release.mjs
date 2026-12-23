// Publishes a GitHub release of the version in package.json. Laptops see it within a few hours and offer the update on the phone.
// Run from a clean, pushed main branch:  npm run release
// It packs agent-deck-<version>.tgz (what laptops download), makes agent-deck-setup.zip (for new laptops),
// and takes the notes from this version's section in CHANGELOG.md.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.join(import.meta.dirname, '..');
const run = (cmd, opts = {}) => {
  const r = spawnSync(cmd, { cwd: ROOT, shell: true, encoding: 'utf8', ...opts });
  if (r.status !== 0) throw new Error(`${cmd}\n${r.stderr || r.stdout}`);
  return (r.stdout || '').trim();
};
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const tag = `v${version}`;

if (run('git status --porcelain')) throw new Error('Commit your changes first.');
if (run('git rev-parse --abbrev-ref HEAD') !== 'main') throw new Error('Release from the main branch.');
run('git fetch --quiet origin main');
if (run('git rev-parse HEAD') !== run('git rev-parse origin/main')) throw new Error('Push main first, so the release matches GitHub.');
if (spawnSync(`gh release view ${tag}`, { cwd: ROOT, shell: true }).status === 0) throw new Error(`${tag} is already released. Raise the version in package.json.`);

const changes = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
const notes = changes.split(/^## /m).find((s) => s.split(/\r?\n/)[0].trim() === version)?.replace(/^.*\n/, '').trim();
if (!notes) throw new Error(`CHANGELOG.md has no "## ${version}" section.`);

console.log('Testing...');
run('npm test', { stdio: 'inherit' });

const dist = path.join(ROOT, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
const setup = path.join(dist, 'Agent Deck');
fs.mkdirSync(setup, { recursive: true });
run(`npm pack --pack-destination "${dist}" --loglevel=error`);
const tgz = path.join(dist, `agent-deck-${version}.tgz`);
fs.copyFileSync(tgz, path.join(setup, path.basename(tgz)));
for (const f of ['Install.cmd', 'Read me first.txt']) fs.copyFileSync(path.join(ROOT, 'setup', f), path.join(setup, f));
const zip = path.join(dist, 'agent-deck-setup.zip');
if (process.platform === 'win32') run(`powershell -NoProfile -Command "Compress-Archive -Path '${setup}' -DestinationPath '${zip}' -Force"`);
else run(`cd "${dist}" && zip -qr "${zip}" "Agent Deck"`);

const notesFile = path.join(dist, 'notes.md');
fs.writeFileSync(notesFile, `${notes}\n\n**New laptop:** download agent-deck-setup.zip, unzip it and run Install.cmd.\n**Already have Agent Deck 0.3.2 or newer:** tap Update in the app.\n`);
// The Android app goes with it, so the phone can download it from GitHub (see APK_DOWNLOAD in app/app.js).
run(`gh release create ${tag} "${tgz}" "${zip}" "${path.join(ROOT, 'app', 'agent-deck.apk')}" --target main --title "Agent Deck ${version}" --notes-file "${notesFile}"`, { stdio: 'inherit' });
run('git fetch --quiet --tags');
console.log(`Released ${tag}. Laptops offer it on the phone within a few hours, or right away with "Check for updates".`);
