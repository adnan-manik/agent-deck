import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.AGENT_DECK_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-deck-test-'));
const { ownWords } = await import('../src/agents/claude.js');
const { VOICE_NOTE } = await import('../src/voice.js');
const from = (content, more) => ownWords({ type: 'user', message: { content }, ...more });

test('only what the person wrote counts as their message', () => {
  assert.equal(from('fix the **login** page'), 'fix the **login** page');
  assert.equal(from([{ type: 'text', text: '<system-reminder>notes <b>x</b></system-reminder>' }, { type: 'text', text: 'why is it slow?' }]), 'why is it slow?');
  assert.equal(from('<system-reminder>one</system-reminder>\n<system-reminder>two</system-reminder>\nhello'), 'hello');
  assert.equal(from('<pasted_content id="ab">an email</pasted_content>\nsummarise this'), 'an email\nsummarise this');
  assert.equal(from(`fix the tests${VOICE_NOTE}`), 'fix the tests', 'a spoken message shows without the note for the agent');
  assert.equal(from('<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>the login page</command-args>'), '/review the login page');
  for (const m of [from('This session is being continued', { isCompactSummary: true }), from('x', { is_meta: true }), from('x', { origin: { kind: 'task-notification' } }),
    from('<task-notification>done</task-notification>'), from('[Request interrupted by user for tool use]'), from([{ type: 'tool_result', content: 'x' }])]) assert.equal(m, '');
});
