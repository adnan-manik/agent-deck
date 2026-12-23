// The apps open on the laptop: listed with their memory, and only an app from the latest list can be closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openApps, closeApp, canListApps } from '../src/running.js';

test('open apps are listed, and nothing outside the list can be closed', { skip: !canListApps && 'Windows only' }, async () => {
  const apps = await openApps();
  assert.ok(Array.isArray(apps));
  for (const a of apps) {
    assert.equal(typeof a.name, 'string');
    assert.ok(a.memory >= 0 && a.windows >= 1, a.name);
    assert.ok(!/\.exe$/i.test(a.name), a.name);
  }
  await assert.rejects(closeApp({ id: 999999, how: 'end' }), /no longer in the list/);
});
