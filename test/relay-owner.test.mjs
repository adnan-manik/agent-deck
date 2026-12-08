// The laptop that set up the relay updates it, but never after another laptop has set up a new one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.AGENT_DECK_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-deck-relay-'));
const { config, saveConfig } = await import('../src/store.js');
const { updateRelayQuietly, ownsRelay } = await import('../src/deploy.js');
const mine = { url: 'http://127.0.0.1:1', key: 'OLDKEY', room: 'ABCD', version: '0.0.1', owner: true };

test("refused by the relay, the laptop stops looking after it instead of sending its own", async () => {
  config();
  saveConfig({ relay: { ...mine } });
  assert.deepEqual(await updateRelayQuietly(() => 'The relay refused this laptop. Its join code is wrong or has changed.', 1000), { state: 'other' });
  assert.equal(ownsRelay(), false, 'later updates leave the relay alone too');
  assert.equal(config().relay.key, 'OLDKEY');
});

test('not connected to the relay, it waits, then leaves it alone', async () => {
  saveConfig({ relay: { ...mine } });
  const r = await updateRelayQuietly(() => "Can't reach the relay", 1500);
  assert.equal(r.state, 'failed');
  assert.equal(ownsRelay(), true);
});
