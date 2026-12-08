// A stand-in for `gemini --acp`: replies, asks permission once, then reports what was decided.
import readline from 'node:readline';
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const update = (u) => out({ method: 'session/update', params: { sessionId: 's1', update: u } });
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
let prompt;
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  else if (m.method === 'session/new') out({ id: m.id, result: { sessionId: 's1' } });
  else if (m.method === 'session/prompt') {
    prompt = m.id;
    say('Working '); say('on it.');
    if (JSON.stringify(m.params.prompt).includes('Said by voice on the phone')) say(' (heard it was spoken)');
    out({ id: 'p1', method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 't1', title: 'Write notes.txt' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } });
  } else if (m.id === 'p1') {
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Write notes.txt', status: m.result.outcome.optionId === 'yes' ? 'completed' : 'failed' });
    say(`You chose ${m.result.outcome.optionId}.`);
    out({ id: prompt, result: { stopReason: 'end_turn' } });
  } else if (m.id !== undefined) out({ id: m.id, result: {} });
});
