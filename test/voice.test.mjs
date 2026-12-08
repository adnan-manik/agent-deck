// Voice: what the phone reads aloud, how it understands yes and no, and the note only the agent sees.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withVoice, withoutVoice } from '../src/voice.js';

globalThis.window = {}; // app/voice.js runs in the phone's page
const { spoken, yesOrNo, choiceFrom, setVoice, canTalk, speak, stopSpeaking } = await import('../app/voice.js');

test('markdown is read as plain sentences, without code, tables or links', () => {
  assert.equal(spoken('## Done\nI fixed **two** bugs in `auth.js`:\n- the login\n- the logout'), 'Done. I fixed two bugs in auth.js: the login. the logout.');
  assert.equal(spoken('Run this:\n```sh\nnpm test\n```\nThen tell me.'), 'Run this: Then tell me. There is code in the chat.');
  assert.equal(spoken('| a | b |\n|---|---|\n| 1 | 2 |\nAbove are the numbers.'), 'Above are the numbers. There is a table in the chat.');
  assert.equal(spoken('See [the docs](https://example.com/x) or https://example.com/y'), 'See the docs or a link.');
  const long = spoken('This is a sentence. '.repeat(100));
  assert.ok(long.length < 960 && long.endsWith('The rest is in the chat.'));
});

test('only a clear yes or no counts as an answer to a permission', () => {
  for (const s of ['yes', 'Yes.', 'yeah go ahead', 'OK', 'allow it', 'sure']) assert.equal(yesOrNo(s), 'yes', s);
  for (const s of ['no', 'No!', "don't", 'deny', 'cancel that', 'stop']) assert.equal(yesOrNo(s), 'no', s);
  for (const s of ['maybe later', 'yes but not yet', 'wait', 'what is it', 'I said no idea', '']) assert.equal(yesOrNo(s), null, s);
});

test('a spoken choice is matched by its number or its words, or kept as said', () => {
  const options = ['Ship it', 'Wait'];
  assert.equal(choiceFrom('number two', options), 'Wait');
  assert.equal(choiceFrom('Option 1.', options), 'Ship it');
  assert.equal(choiceFrom('2', options), 'Wait');
  assert.equal(choiceFrom("let's ship it", options), 'Ship it');
  assert.equal(choiceFrom('three', options), 'three');
  assert.equal(choiceFrom('ask me tomorrow', options), 'ask me tomorrow');
});

test('speaking goes a piece at a time, and stopping drops the rest', async () => {
  const said = [];
  setVoice({ can: () => true, say: async (t) => { said.push(t); if (said.length === 1) stopSpeaking(); return true; }, quiet() {} });
  assert.equal(canTalk(), true);
  assert.equal(await speak(`${'One sentence here. '.repeat(200)}`), false);
  assert.equal(said.length, 1);
  assert.ok(said[0].length <= 2500);
  setVoice({ can: () => { throw new Error('no bridge'); } });
  assert.equal(canTalk(), false);
});

test("the agent's voice note comes off wherever the message is shown again", () => {
  const sent = withVoice('Fix the tests');
  assert.match(sent, /Said by voice on the phone/);
  assert.equal(withoutVoice(sent), 'Fix the tests');
  assert.equal(withoutVoice('[Said by voice] is only stripped at the end, in full'), '[Said by voice] is only stripped at the end, in full');
});

test('the Android bridge: words heard so far, the answer, and stopping never leaves the page waiting', async () => {
  const calls = [];
  // Like Voice.java, but it says nothing back when stopped, so the page must not count on it.
  window.AgentDeckApp = {
    canTalk: () => true, awake() {},
    speak: (id) => calls.push(['speak', id]), stopSpeaking: () => calls.push(['stopSpeaking']),
    hear: (id) => calls.push(['hear', id]), stopHearing: (keep) => calls.push(['stopHearing', keep]),
  };
  const v = await import('../app/voice.js?bridge');
  assert.equal(v.canTalk(), true);

  const seen = [];
  const ear = v.listen((how, text) => seen.push([how, text]));
  const id = calls.at(-1)[1];
  window.voiceHeard(id, null, 'ready');
  window.voiceHeard(id, 'ship', 'partial');
  window.voiceHeard(id, ' ship it ', 'done');
  assert.deepEqual(await ear.done, { text: 'ship it', how: 'done' });
  assert.deepEqual(seen, [['ready', ''], ['partial', 'ship']]);
  window.voiceHeard(id, 'late', 'done'); // a late word for a finished listen is ignored

  const said = v.speak('Hello there.');
  window.voiceSaid(calls.at(-1)[1], true);
  assert.equal(await said, true);

  const skipped = v.speak('A long reply.');
  v.stopSpeaking();
  assert.equal(await skipped, false, 'Skip settles even though the phone said nothing');

  const cancelled = v.listen();
  cancelled.cancel();
  assert.deepEqual(await cancelled.done, { text: '', how: 'cancelled' });
  assert.deepEqual(calls.filter(([m]) => m.startsWith('stop')), [['stopSpeaking'], ['stopHearing', false]]);
});
