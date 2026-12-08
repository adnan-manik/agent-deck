// An agent can call you: your phone rings like a call until you answer, decline, or a minute passes.
// The agent hears which, so it knows whether you're there.
import { newId } from './store.js';
import { clip } from './agents/rpc.js';

const RING_FOR = 60_000;
const SAME_CHAT_GAP = 3 * 60_000; // a chat can't call again within 3 minutes
const PER_HOUR = 6; // and no more than 6 calls an hour in all

export function createCalls({ allowed, ring, end }) {
  const live = new Map(); // id -> the call, while it rings
  const made = []; // { at, chatId }
  const shown = ({ res, timer, key, ...c }) => c;

  function finish(id, how, voice = false) {
    const c = live.get(id);
    if (!c) return false;
    live.delete(id);
    clearTimeout(c.timer);
    end({ id, how });
    c.res(voice && how === 'answered' ? 'talking' : how);
    return true;
  }

  // `outside`: a session that wasn't started from Agent Deck, so there's no chat to open, and it reaches the phone with its texting tools.
  // With `detail`, the answer comes with how the call went: { said, how }.
  async function call({ chat, agent, reason, test = false, outside = false, session = null, detail = false }) {
    const told = (said, how = 'not rung') => (detail ? { said, how } : said);
    const write = outside ? 'Text them what you need with notify or ask instead' : 'Write what you need in the chat instead; it reaches their phone';
    if (!allowed()) return told(`Calls are turned off on this laptop, so the phone did not ring. ${write}.`);
    const now = Date.now();
    while (made.length && made[0].at < now - 3600_000) made.shift();
    if (made.some((m) => m.chatId === chat.id && m.at > now - SAME_CHAT_GAP) || [...live.values()].some((c) => c.key === chat.id)) {
      return told(`You called them a moment ago, so the phone did not ring again. ${write}.`);
    }
    if (made.length >= PER_HOUR) return told(`There were already ${PER_HOUR} calls this hour, so the phone did not ring. ${write}.`);
    made.push({ at: now, chatId: chat.id });
    const id = `call_${newId()}`;
    const how = new Promise((res) => {
      const c = { id, key: chat.id, chatId: test || outside ? null : chat.id, session: outside ? session : null, test, chat: chat.title, agent, reason: clip(String(reason || 'needs you').trim(), 200), at: now, res };
      c.timer = setTimeout(() => finish(id, 'missed'), RING_FOR);
      live.set(id, c);
      ring(shown(c));
    });
    if (outside) {
      const went = await how;
      return told({
        answered: 'They answered. Ask what you need with ask, which waits for their answer.',
        talking: "They answered, and you're on a voice call with them. Talk with ask: it's read aloud, and what they say back comes to you. A few short spoken sentences at a time; if they ask you something, answer it. When the conversation is over, say goodbye with hang_up.",
        declined: "They declined the call, so they can't talk now. Text what you need with notify; they'll read it later. Don't call again for the same thing.",
        missed: "They didn't answer within a minute. Text what you need with notify. Don't call again for the same thing.",
      }[went], went);
    }
    return {
      answered: 'They answered and are opening this chat now. Say what you need in your reply.',
      talking: 'They answered and are talking with you by voice in this chat: your reply is read aloud, and they answer by speaking. Say what you need in a few short spoken sentences.',
      declined: "They declined the call, so they can't talk now. Leave what you need in your reply; they'll read it later. Don't call again for the same thing.",
      missed: "They didn't answer within a minute. Leave what you need in your reply; it reaches their phone. Don't call again for the same thing.",
    }[await how];
  }

  return {
    call,
    answer: ({ id, answer, voice }) => finish(id, answer ? 'answered' : 'declined', !!voice),
    live: () => [...live.values()].map(shown),
    endAll: () => { for (const id of [...live.keys()]) finish(id, 'missed'); },
  };
}
