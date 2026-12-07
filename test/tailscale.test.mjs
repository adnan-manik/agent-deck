// Phones paired through Tailscale by older versions are forgotten, so their browser stops showing notifications.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-deck-tailscale-'));
process.env.AGENT_DECK_HOME = home;
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ id: 'laptop', name: 'Laptop',
  phones: [
    { id: 'old', name: 'Android phone', hash: '00', login: 'me@example.com', push: { endpoint: 'https://fcm.googleapis.com/x' } },
    { id: 'relay', name: 'Android phone', hash: '11', login: null },
  ],
}));
const auth = await import('../src/auth.js');
const { config } = await import('../src/store.js');

test('phones paired through Tailscale are removed, and only once', () => {
  assert.equal(auth.forgetTailscalePhones(), 1);
  assert.deepEqual(config().phones.map((p) => p.id), ['relay']);
  assert.equal(auth.forgetTailscalePhones(), 0);
  assert.match(fs.readFileSync(path.join(home, 'activity.log'), 'utf8'), /removed phones paired through Tailscale/);
});
