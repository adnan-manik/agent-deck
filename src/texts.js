// Texts: any Claude session on this laptop can message the phone, ask a question and get the answer,
// even one that wasn't started from Agent Deck. They arrive through the tools in mcp.js.
// Saved to disk, so a question asked before an update can still be answered after it.
import { readJson, writeJson, newId } from './store.js';
import { clip } from './agents/rpc.js';

const KEEP = 200;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

export function createTexts({ changed, sent }) {
  let items = readJson('texts.json', []);
  const waiters = new Map(); // id -> Set of resolve functions
  const save = () => { items = items.slice(-KEEP); writeJson('texts.json', items); };
  const find = (id) => items.find((t) => t.id === id);
  const update = (t) => { save(); changed(t); };

  function from(p) {
    return { session: String(p.session || '').slice(0, 40), pid: Number(p.pid) || null, agent: clip(String(p.agent || 'Claude'), 30), project: clip(String(p.project || ''), 80) };
  }

  // A message, or a question when `ask` is set. Returns its id.
  function add(p) {
    const body = String(p.body || '').trim();
    if (!body) throw new Error('The message is empty.');
    const options = p.ask ? (Array.isArray(p.options) ? p.options : []).map((o) => clip(String(o).trim(), 80)).filter(Boolean).slice(0, 6) : [];
    const t = { id: `text_${newId()}`, ...from(p), title: clip(String(p.title || '').trim(), 80), body: clip(body, 4000), ask: !!p.ask, options,
      state: p.ask ? 'open' : 'sent', answer: null, replies: [], at: Date.now(), ...(p.end ? { end: true } : {}) }; // end: the last words of a call
    items.push(t);
    update(t);
    sent(t);
    return t;
  }

  function settle(t) {
    for (const done of waiters.get(t.id) || []) done(t);
    waiters.delete(t.id);
  }

  // The answer to a question, or null if none came in time. Ends early if the phone answers.
  function wait(id, ms, gone) {
    const t = find(id);
    if (!t) return Promise.resolve({ state: 'unknown' });
    if (t.state !== 'open') return Promise.resolve(t);
    return new Promise((resolve) => {
      const done = (x) => { clearTimeout(timer); waiters.get(id)?.delete(done); resolve(x); };
      const timer = setTimeout(() => done(find(id)), ms);
      if (!waiters.has(id)) waiters.set(id, new Set());
      waiters.get(id).add(done);
      gone?.(() => done(find(id))); // the asker hung up
    });
  }

  function answer({ id, text, voice = false, hangup = false }) {
    const t = find(id);
    if (!t || !t.ask) throw new Error('That message is gone.');
    if (t.state !== 'open') throw new Error(t.state === 'answered' ? 'You already answered this.' : "The session that asked has ended, so there's no one to answer.");
    const said = hangup ? '(hung up)' : clip(String(text || '').trim(), 4000);
    if (!said) throw new Error('Write an answer first.');
    Object.assign(t, { state: 'answered', answer: said, answeredAt: Date.now(), voice: !!voice, hangup: !!hangup });
    update(t);
    settle(t);
    return t;
  }

  // Hanging up a call ends whatever that session is still asking, so it isn't left waiting for an answer that won't come.
  function hangup(session) {
    for (const t of items.filter((x) => x.session === session && x.ask && x.state === 'open')) answer({ id: t.id, hangup: true, voice: true });
  }

  // A reply to a message that wasn't a question: it waits in that session's inbox.
  function reply({ id, text }) {
    const t = find(id);
    if (!t) throw new Error('That message is gone.');
    if (t.ask && t.state === 'open') return answer({ id, text });
    const said = clip(String(text || '').trim(), 4000);
    if (!said) throw new Error('Write a reply first.');
    t.replies.push({ text: said, at: Date.now(), read: false });
    update(t);
    return t;
  }

  // What the person wrote to this session that it hasn't read yet. Reading marks it read.
  function inbox(session, { peek = false } = {}) {
    const out = [];
    for (const t of items) {
      if (t.session !== session) continue;
      for (const r of t.replies) {
        if (r.read) continue;
        out.push({ about: t.body.slice(0, 120), text: r.text, at: r.at });
        if (!peek) r.read = true;
      }
    }
    if (out.length && !peek) { save(); for (const t of items.filter((x) => x.session === session)) changed(t); }
    return out;
  }

  // Questions from sessions that have ended can't be answered any more.
  function sweep() {
    for (const t of items) {
      if (t.state === 'open' && t.pid && !alive(t.pid)) { t.state = 'ended'; update(t); settle(t); }
    }
  }
  setInterval(sweep, 60_000).unref();
  sweep();

  return {
    add, wait, answer, reply, hangup, inbox, find,
    list: () => items.slice(-50),
    clear() { items = items.filter((t) => t.state === 'open'); save(); return items; },
  };
}
