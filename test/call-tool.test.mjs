// The call_user tool Claude gets: its name, what it asks for, and that its answer is what the call module says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { callServer, CALL_TOOL } from '../src/agents/claude.js';

test('Claude can call through Agent Deck: one tool, a short reason, and the outcome comes back', async () => {
  const asked = [];
  const server = callServer(async (reason) => { asked.push(reason); return 'They answered and are opening this chat now.'; });
  assert.equal(server.type, 'sdk');
  assert.equal(`mcp__${server.name}__call_user`, CALL_TOOL);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.instance.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ['call_user']);
  assert.deepEqual(tools[0].inputSchema.required, ['reason']);
  assert.match(tools[0].description, /only when you need them right now/);
  const r = await client.callTool({ name: 'call_user', arguments: { reason: 'The deploy is failing' } });
  assert.deepEqual(asked, ['The deploy is failing']);
  assert.equal(r.content[0].text, 'They answered and are opening this chat now.');
  const tooLong = await client.callTool({ name: 'call_user', arguments: { reason: 'x'.repeat(300) } });
  assert.equal(tooLong.isError, true, 'a reason too long for the call screen is refused');
  assert.equal(asked.length, 1);
  await client.close();
});
