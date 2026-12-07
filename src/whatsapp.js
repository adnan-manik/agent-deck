// Optional: the same news on WhatsApp, through WhatsApp's own agent service (WhatsApp > Settings > Agents).
// A reply can answer an agent or carry on a chat. It can't reach the terminal, power or pairing.
import { config, saveConfig, readJson, writeJson, audit } from './store.js';

const API = process.env.AGENT_DECK_WHATSAPP || 'https://api.whatsapp.com/agent/v1';
const MAX_PARTS = 5;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function limit(perMinute) {
  const times = [];
  return async () => {
    if (times.length >= perMinute) await wait(Math.max(0, times.shift() + 60_000 - Date.now()));
    times.push(Date.now());
  };
}
const maySend = limit(11), mayCheck = limit(14); // WhatsApp allows 12 and 15

async function call(key, method, path, body, signal) {
  let res;
  try {
    res = await fetch(API + path, {
      method, signal: AbortSignal.any([AbortSignal.timeout(40_000), ...(signal ? [signal] : [])]),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify({ messaging_product: 'whatsapp', ...body }),
    });
  } catch { throw new Error("The laptop can't reach WhatsApp right now."); }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const code = data.error?.code;
  if (res.status === 409) throw Object.assign(new Error('Another program took over this WhatsApp key. Each laptop needs an agent of its own, not shared with any other program.'), { stop: true });
  if (res.status === 401 || code === 190 || (path.startsWith('/updates') && code === 100)) throw Object.assign(new Error('WhatsApp refused this key. Copy it again from the agent\'s chat info.'), { stop: true });
  throw Object.assign(new Error(data.error?.message || `WhatsApp answered ${res.status}`), { busy: res.status === 429 || code === 130429 });
}

// WhatsApp marks bold with one star and has no headings or named links.
const format = (md) => md.split(/(```[\s\S]*?```|`[^`\n]+`)/).map((part, i) => (i % 2 ? part.replace(/^```\w+\n/, '```\n') : part
  .replace(/^#{1,6} +(.+)$/gm, (_, t) => `*${t.replace(/\*\*/g, '')}*`)
  .replace(/\*\*(.+?)\*\*/g, '*$1*')
  .replace(/\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g, '$1 ($2)'))).join('');

function split(text, max = 3900) {
  const parts = [];
  while (text.length > max) {
    const line = text.lastIndexOf('\n', max);
    const at = line > max / 2 ? line : max;
    let part = text.slice(0, at);
    text = text.slice(at).replace(/^\n/, '');
    if (part.split('```').length % 2 === 0) { part += '\n```'; text = `\`\`\`\n${text}`; } // a code block that goes on
    parts.push(part);
  }
  return [...parts, text];
}

function requestText(item) {
  const code = item.body && (item.body.includes('```') ? item.body : `\`\`\`\n${item.body}\n\`\`\``);
  const questions = item.questions?.map((q) => [q.text, ...q.options.map((o, i) => `${i + 1}. ${o.label}${o.note ? `: ${o.note}` : ''}`)].join('\n'));
  const how = !item.questions ? `Reply to this message with *yes* or *no*${item.canRemember ? ', or *always* to allow it for this chat' : ''}.`
    : item.questions.length > 1 ? `Reply to this message with ${item.questions.length} lines, one answer each, or *skip*.`
      : `Reply to this message with ${item.questions[0].options.length ? 'a number or ' : ''}your own words, or *skip*.`;
  return [item.title, item.reason, code, ...(questions || []), how].filter(Boolean).join('\n\n');
}

// What a reply means for an open request. Returns null when it isn't clear, so nothing is allowed by accident.
export function readReply(item, text) {
  const word = text.toLowerCase().replace(/[.!]+$/, '');
  if (!item.questions) {
    if (['yes', 'y', 'ok', 'allow'].includes(word)) return { choice: 'allow' };
    if (word === 'always' && item.canRemember) return { choice: 'always' };
    return ['no', 'n', 'deny'].includes(word) ? { choice: 'deny' } : null;
  }
  if (word === 'skip') return { choice: 'deny' };
  const lines = item.questions.length === 1 ? [text] : text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length !== item.questions.length) return null;
  const answers = {};
  item.questions.forEach((q, i) => {
    const numbers = /^\d+([\s,]+\d+)*$/.test(lines[i]) ? lines[i].split(/[\s,]+/).map((n) => q.options[n - 1]?.label) : [];
    const picked = numbers.length && numbers.every(Boolean) && (q.multi || numbers.length === 1);
    answers[q.id] = !picked ? lines[i] : q.multi ? numbers : numbers[0];
  });
  return { choice: 'allow', answers };
}

export function createWhatsApp({ chats, texts, changed }) {
  const saved = { offset: null, sent: {}, ...readJson('whatsapp.json', {}) }; // sent: WhatsApp message id -> what it was about
  const settings = () => config().whatsapp || {};
  let problem = null, polling = null, sending = Promise.resolve();

  const status = () => {
    const { key, to, on } = settings();
    return { state: !key ? 'none' : !on ? 'off' : to ? 'on' : 'link', problem };
  };
  const set = (change) => { saveConfig({ whatsapp: { ...settings(), ...change } }); changed(status()); };
  const trouble = (text) => { if (text !== problem) { problem = text; changed(status()); } };

  // One message at a time, so long ones arrive in order.
  function send(text, about, replyTo) {
    const job = async () => {
      let parts = split(text);
      if (parts.length > MAX_PARTS) parts = [...parts.slice(0, MAX_PARTS), 'The rest is in Agent Deck.'];
      for (const body of parts) {
        for (let tries = 0; ; tries++) {
          const { key, to, on } = settings();
          if (!on || !to) return;
          await maySend();
          try {
            const r = await call(key, 'POST', '/messages', { to, type: 'text', text: { body }, ...(replyTo ? { context: { message_id: replyTo } } : {}) });
            if (about) saved.sent[r.messages[0].id] = about;
            break;
          } catch (e) {
            if (e.stop || tries === 2) throw e;
            await wait(e.busy ? 15_000 : 3000);
          }
        }
      }
      saved.sent = Object.fromEntries(Object.entries(saved.sent).slice(-500));
      writeJson('whatsapp.json', saved);
    };
    sending = sending.then(job).catch((e) => { audit('WhatsApp message not sent', e.message); trouble(e.message); });
  }

  async function receive(m) {
    const { key, to } = settings();
    if (!to) {
      if (!String(m.from).startsWith('user:')) return;
      set({ to: m.from }); // WhatsApp only lets the person who made the agent write to it
      return send(`Agent Deck on ${config().name} is connected. You'll get a message here when an agent needs you or finishes. Reply to one of them to answer it.`, null, m.id);
    }
    if (m.from !== to || m.type === 'reaction') return;
    call(key, 'POST', '/statuses', { status: 'read', message_id: m.id }).catch(() => {});
    const say = (text) => send(text, null, m.id);
    const text = m.text?.body?.trim();
    if (!text) return say('I can only pass on text.');
    const about = saved.sent[m.context?.id];
    if (!about) return say('Swipe right on one of my messages and reply to it, so I know which chat you mean.');
    try {
      if (about.textId) { // a text from a Claude session: answers its question, or waits in its inbox
        const t = texts.find(about.textId);
        if (!t) return say('That message is gone.');
        const open = t.ask && t.state === 'open';
        const n = open && /^\d$/.test(text) ? t.options[Number(text) - 1] : null;
        texts.reply({ id: t.id, text: n || text });
        if (open) audit('answered on WhatsApp', t.project);
        return say(open ? 'Answer sent.' : t.ask && t.state !== 'answered' ? 'Sent.' : 'Sent. It reads it when it next checks.');
      }
      if (!about.requestId) {
        await chats.send({ id: about.chatId, text });
        audit('message from WhatsApp', about.chatId);
        return say('Sent.');
      }
      const item = chats.list().find((c) => c.id === about.chatId)?.asks.find((a) => a.id === about.requestId);
      if (!item) return say('This was already answered, or is no longer needed.');
      const answer = readReply(item, text);
      if (!answer) return say(item.questions ? `I need ${item.questions.length} answers, one per line.` : `Reply with yes or no${item.canRemember ? ', or always' : ''}.`);
      chats.answer({ id: about.chatId, requestId: item.id, ...answer });
      audit(`answered on WhatsApp: ${answer.choice}`, item.title);
      say(answer.choice === 'deny' ? (item.questions ? 'Skipped.' : 'Not allowed.') : item.questions ? 'Answer sent.' : 'Allowed.');
    } catch (e) { say(e.message); }
  }

  async function poll() {
    polling?.abort();
    const { key, on } = settings();
    if (!key || !on) return;
    const me = (polling = new AbortController());
    while (!me.signal.aborted) {
      await mayCheck();
      if (me.signal.aborted) return;
      try {
        const r = await call(key, 'GET', `/updates?timeout=25&limit=50${saved.offset === null ? '' : `&offset=${saved.offset}`}`, undefined, me.signal);
        if (me.signal.aborted) return;
        trouble(null);
        if (r) {
          saved.offset = r.next_offset;
          writeJson('whatsapp.json', saved); // first, so a crash never makes an answer count twice
          for (const m of (r.entry || []).flatMap((e) => e.changes || []).flatMap((c) => c.value?.messages || [])) await receive(m);
        }
      } catch (e) {
        if (me.signal.aborted) return;
        trouble(e.message);
        if (e.stop) return set({ on: false }); // trying again would cut off the other program
        await wait(10_000);
      }
    }
  }
  poll();

  return {
    status,
    async connect({ key }) {
      const k = String(key || '').trim();
      if (!/^\S{8,}$/.test(k)) throw new Error("That doesn't look like a WhatsApp agent key.");
      polling?.abort();
      let first;
      try { first = await call(k, 'GET', '/updates?timeout=0&limit=1'); } catch (e) { poll(); throw e; }
      Object.assign(saved, { offset: first?.next_offset ?? null, sent: {} });
      writeJson('whatsapp.json', saved);
      problem = null;
      set({ key: k, to: null, on: true });
      audit('WhatsApp connected');
      poll();
      return status();
    },
    turn({ on }) { problem = null; set({ on: !!on }); poll(); return status(); },
    forget() { polling?.abort(); problem = null; saveConfig({ whatsapp: null }); changed(status()); return status(); },
    // A text from a Claude session: the whole message, with its choices numbered.
    text(t) {
      const choices = t.options.map((o, i) => `${i + 1}. ${o}`).join('\n');
      const how = t.ask ? `Reply to this message with ${t.options.length ? 'a number or ' : ''}your answer.` : 'Reply to this message to answer it.';
      send([`*${t.agent} in ${t.project || 'a session'}*${t.title ? `\n_${t.title}_` : ''}`, format(t.body), choices, how].filter(Boolean).join('\n\n'), { textId: t.id });
    },
    // `detail` is the request that is waiting, or the agent's last reply.
    notify(message, detail) {
      const text = detail?.kind === 'request' ? requestText(detail) : format(detail?.text || '');
      send(`*${message.title}*\n_${message.body}_\n\n${text}`, { chatId: message.chatId, requestId: detail?.kind === 'request' ? detail.id : null });
    },
  };
}
