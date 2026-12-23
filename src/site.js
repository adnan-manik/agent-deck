// The phone app's files, served by this laptop (on this machine only) and uploaded to the relay.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = {
  'preact.mjs': 'preact/dist/preact.mjs', 'hooks.mjs': 'preact/hooks/dist/hooks.mjs', 'htm.mjs': 'htm/dist/htm.mjs',
  'xterm.mjs': '@xterm/xterm/lib/xterm.mjs', 'xterm.css': '@xterm/xterm/css/xterm.css', 'fit.mjs': '@xterm/addon-fit/lib/addon-fit.mjs',
  'text.woff2': '@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2',
  'mono.woff2': '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2',
};
export const headers = (connect) => ({
  'Content-Security-Policy': `default-src 'self'; connect-src 'self' ${connect}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache',
});

// Returns null when there is no such file.
export function readFile(name) {
  const vendor = name.startsWith('vendor/') && VENDOR[name.slice(7)];
  const file = vendor ? path.join(ROOT, 'node_modules', vendor) : path.join(ROOT, 'app', name);
  if (!vendor && !file.startsWith(path.join(ROOT, 'app') + path.sep)) return null;
  let data;
  try { data = fs.readFileSync(file); } catch { return null; }
  // This file imports "preact" by name, which browsers can't look up.
  return name === 'vendor/hooks.mjs' ? data.toString().replace(/from\s*"preact"/g, 'from"/vendor/preact.mjs"') : data;
}

// Everything Cloudflare needs, in one folder.
export function buildRelay(dir, keyHash) {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const site = path.join(dir, 'site');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(site, 'vendor'), { recursive: true });
  for (const name of [...fs.readdirSync(path.join(ROOT, 'app')), ...Object.keys(VENDOR).map((v) => `vendor/${v}`)]) fs.writeFileSync(path.join(site, name), readFile(name));
  // Tells the app that it talks to the laptops through the relay, and which version it is: written into the page, that
  // is known even if the phone was offline as the page loaded.
  fs.writeFileSync(path.join(site, 'index.html'), readFile('index.html').toString()
    .replace('<head>', `<head>\n  <meta name="agent-deck-relay">\n  <meta name="agent-deck-version" content="${version}">`));
  fs.writeFileSync(path.join(site, '_headers'), `/*\n${Object.entries(headers('wss://*.workers.dev')).map(([k, v]) => `  ${k}: ${v}\n`).join('')}/agent-deck.apk\n  Content-Type: application/vnd.android.package-archive\n`);
  fs.writeFileSync(path.join(site, 'version.json'), JSON.stringify({ version })); // lets any laptop see if the relay is older than itself
  fs.copyFileSync(path.join(ROOT, 'relay', 'worker.js'), path.join(dir, 'worker.js'));
  fs.writeFileSync(path.join(dir, 'wrangler.json'), JSON.stringify({
    name: 'agent-deck', main: 'worker.js', compatibility_date: '2026-11-01', workers_dev: true,
    assets: { directory: 'site', run_worker_first: ['/ws/*'] },
    durable_objects: { bindings: [{ name: 'ROOM', class_name: 'Room' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['Room'] }],
    vars: { KEY_HASH: keyHash },
  }, null, 2));
}
