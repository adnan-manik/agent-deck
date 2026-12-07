// Builds app/agent-deck.apk with the Android tools on this PC. ANDROID_TOOLS is a folder with SDK and OpenJDK in it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HERE = import.meta.dirname;
const TOOLS = process.env.ANDROID_TOOLS || 'C:/Program Files/Unity/Hub/Editor/6000.6.6f1/Editor/Data/PlaybackEngines/AndroidPlayer';
const exe = process.platform === 'win32' ? '.exe' : '';
const java = path.join(TOOLS, 'OpenJDK/bin', `java${exe}`);
const build = path.join(TOOLS, 'SDK/build-tools/36.0.0');
const android = path.join(TOOLS, 'SDK/platforms/android-34/android.jar');
const key = process.env.ANDROID_KEY || path.join(os.homedir(), '.agent-deck', 'android-key.p12'); // keep this file: updates only install over an app signed with the same key
const version = JSON.parse(fs.readFileSync(path.join(HERE, '../package.json'), 'utf8')).version;
const code = version.split('.').reduce((n, x) => n * 1000 + Number(x), 0);

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-apk-'));
const at = (f) => path.join(out, f);
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] });
const files = (dir, end) => fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(end)).map((f) => path.join(dir, f));

try {
  fs.cpSync(path.join(HERE, 'res'), at('res'), { recursive: true });
  fs.mkdirSync(at('res/drawable-nodpi'), { recursive: true });
  fs.copyFileSync(path.join(HERE, '../app/icon-512.png'), at('res/drawable-nodpi/picture.png'));
  fs.copyFileSync(path.join(HERE, '../app/badge.png'), at('res/drawable-nodpi/badge.png'));
  run(path.join(build, `aapt2${exe}`), 'compile', '--dir', at('res'), '-o', at('res.zip'));
  run(path.join(build, `aapt2${exe}`), 'link', '-I', android, '--manifest', path.join(HERE, 'AndroidManifest.xml'), '--java', at('gen'), '-o', at('app.apk'),
    '--min-sdk-version', '29', '--target-sdk-version', '34', '--version-code', String(code), '--version-name', version, at('res.zip'));
  run(path.join(TOOLS, 'OpenJDK/bin', `javac${exe}`), '-nowarn', '--release', '11', '-classpath', android, '-d', at('classes'), ...files(path.join(HERE, 'java'), '.java'), ...files(at('gen'), '.java'));
  run(java, '-cp', path.join(build, 'lib/d8.jar'), 'com.android.tools.r8.D8', '--release', '--min-api', '29', '--lib', android, '--output', out, ...files(at('classes'), '.class'));
  run(path.join(TOOLS, 'OpenJDK/bin', `jar${exe}`), 'uf', at('app.apk'), '-C', out, 'classes.dex');
  run(path.join(build, `zipalign${exe}`), '-f', '4', at('app.apk'), at('aligned.apk'));
  if (!fs.existsSync(key)) run(path.join(TOOLS, 'OpenJDK/bin', `keytool${exe}`), '-genkeypair', '-keystore', key, '-storetype', 'PKCS12', '-storepass', 'agent-deck', '-alias', 'app', '-keyalg', 'RSA', '-keysize', '3072', '-validity', '20000', '-dname', 'CN=Agent Deck');
  run(java, '-jar', path.join(build, 'lib/apksigner.jar'), 'sign', '--ks', key, '--ks-pass', 'pass:agent-deck', '--v4-signing-enabled', 'false', '--out', path.join(HERE, '../app/agent-deck.apk'), at('aligned.apk'));
  // The phone compares this with its own build, and offers the new app only when this changed.
  fs.writeFileSync(path.join(HERE, '../app/apk.json'), JSON.stringify({ version, code }));
  console.log(`agent-deck.apk ${version}, ${Math.round(fs.statSync(path.join(HERE, '../app/agent-deck.apk')).size / 1024)} KB`);
} finally { fs.rmSync(out, { recursive: true, force: true }); }
