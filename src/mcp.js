// The tools any Claude session on this laptop uses to text you through Agent Deck and hear your answer.
// Claude Code starts this file for each session (see "agent-deck claude on"). It talks to the service on this machine.
// Nothing may be printed to stdout: that is where the conversation with Claude Code runs.
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { localKey, PORT } from './store.js';
import { SERVER } from './texting.js';
const LONGEST_POLL = 110_000; // under the service's own request limit; longer waits ask again

const ABOUT = 'These tools reach the user on their phone through Agent Deck, and bring back what they answer. '
  + 'Use them when it clearly helps: a long task finished, you are blocked, or you need a decision and the user is likely away from the computer. '
  + 'Otherwise ask the normal way. Don\'t send routine progress, and don\'t send the same thing twice. '
  + 'If the user asks you to text them or keep them posted on their phone, do that until they say stop. '
  + 'A tool result may say the user wrote to you from their phone; then call inbox and follow what they wrote.';

// How a voice call goes on, said to Claude after each thing they say.
const ON_CALL = "You're on a voice call with them. Reply with ask: it's read aloud, and what they say back comes to you. "
  + 'Talk as on a phone call: a few short spoken sentences, no code or lists. If they ask you something, answer it, doing any work it needs first, '
  + "and say you're on it if that takes more than a moment. When the conversation is over, say goodbye with hang_up.";
const HUNG_UP = "They hung up, so the call is over. Don't call again unless they ask; text anything else with notify.";

const DOWN = "Agent Deck isn't running on this laptop, so nothing reached their phone. Ask in the normal way instead.";

const agentOf = (name = '') => (/codex/i.test(name) ? 'Codex' : /gemini/i.test(name) ? 'Gemini' : 'Claude');

export function createServer({ port = PORT, key = localKey(), project = path.basename(process.cwd()), pid = process.pid } = {}) {
  const session = crypto.randomBytes(9).toString('base64url');
  const server = new McpServer({ name: SERVER, version: '1' }, { instructions: ABOUT });
  const who = () => ({ session, pid, project, agent: agentOf(server.server.getClientVersion()?.name) });

  async function post(method, body = {}, ms = 30_000) {
    const res = await fetch(`http://127.0.0.1:${port}/local`, {
      method: 'POST', signal: AbortSignal.timeout(ms),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method, ...who(), ...body }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Agent Deck answered ${res.status}`), { said: true });
    return data;
  }
  const text = (s) => ({ content: [{ type: 'text', text: s }] });
  // Every result says when the person has written something this session hasn't read.
  async function reply(s) {
    let n = 0;
    try { n = (await post('inbox', { peek: true })).messages.length; } catch { /* the result still stands */ }
    return text(n ? `${s}\n\nThe user also wrote to you ${n === 1 ? 'a message' : `${n} messages`} from their phone. Call inbox to read ${n === 1 ? 'it' : 'them'}.` : s);
  }
  const tool = (name, description, schema, run) => server.registerTool(name, { description, inputSchema: schema }, async (args) => {
    try { return await run(args); } catch (e) { return { ...text(e.said ? e.message : DOWN), isError: true }; }
  });

  async function waitFor(id, seconds) {
    const until = Date.now() + seconds * 1000;
    for (;;) {
      const ms = Math.max(0, Math.min(until - Date.now(), LONGEST_POLL));
      const t = await post('wait', { id, ms }, ms + 15_000);
      if (t.state !== 'open' || Date.now() >= until - 500) return t;
    }
  }
  const outcome = (t, id) => (t.hangup ? reply(HUNG_UP)
    : t.state === 'answered' ? reply(t.voice ? `They said: ${t.answer}

${ON_CALL}` : `They answered: ${t.answer}`)
    : t.state === 'open' ? reply(`No answer yet. The question is still on their phone. To keep waiting, call wait_for_answer with id "${id}".`)
      : reply("That question can't be answered any more."));

  tool('notify', 'Send a message to the user\'s phone through Agent Deck. Include everything they need (what happened, results, errors, next steps): the full text is delivered. They can reply; replies land in inbox.',
    { message: z.string().min(1).max(4000), title: z.string().max(80).optional().describe('A short title shown in bold') },
    async ({ message, title }) => { await post('notify', { body: message, title }); return reply('Sent to their phone.'); });

  tool('ask', 'Ask the user a question on their phone through Agent Deck and wait for the answer. Give options when there are clear choices; they can also type their own answer.',
    { question: z.string().min(1).max(4000), options: z.array(z.string().max(80)).max(6).optional(),
      wait_seconds: z.number().int().min(0).max(1800).optional().describe('How long to wait for the answer, 120 if left out') },
    async ({ question, options, wait_seconds: s = 120 }) => {
      const { id } = await post('ask', { body: question, options });
      return outcome(await waitFor(id, s), id);
    });

  tool('wait_for_answer', 'Keep waiting for the answer to a question you asked with ask.',
    { id: z.string().min(1), wait_seconds: z.number().int().min(0).max(1800).optional().describe('120 if left out') },
    async ({ id, wait_seconds: s = 120 }) => outcome(await waitFor(id, s), id));

  tool('inbox', 'Read what the user wrote to you from their phone that you haven\'t read yet: replies to your messages, instructions, corrections or "stop".', {},
    async () => {
      const { messages } = await post('inbox');
      return text(messages.length ? messages.map((m) => `${m.text}\n(in reply to: "${m.about}")`).join('\n\n') : 'Nothing new from the user.');
    });

  tool('call', "Ring the user's phone like a phone call, and talk with them. Only when you need them right now: they asked you to call, you're blocked on something that can't wait, or something is going wrong. "
    + 'Give `say`, what you want to tell or ask them: when they answer, the phone says it aloud and listens, and what they say back is the result. Then carry on the conversation with ask, and end it with hang_up.',
    { reason: z.string().min(1).max(200).describe('Shown on the call screen while it rings'),
      say: z.string().min(1).max(2000).optional().describe('Your first words when they answer: a question or what they need to know, in a few spoken sentences') },
    async ({ reason, say }) => {
      const r = await post('call', { reason }, 90_000);
      if (!say || (r.how !== 'talking' && r.how !== 'answered')) return reply(r.said);
      const { id } = await post('ask', { body: say });
      return outcome(await waitFor(id, 300), id);
    });

  tool('hang_up', 'End a voice call with the user: the phone says your last words, then hangs up. Use it when the conversation is over.',
    { say: z.string().min(1).max(1000).describe('Your last words, like a short goodbye or what happens next') },
    async ({ say }) => { await post('notify', { body: say, end: true }); return reply('Said, and the call is over.'); });

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await createServer().connect(new StdioServerTransport());
}
