// A voice call with an agent, like a phone call: it speaks when it has something to say, and listens all the time,
// so you can answer, ask something new, or talk over it. talk.js shows it; this decides what happens.
// Three kinds: an Agent Deck chat, a Claude session elsewhere on the laptop (its texts), or the test call (an echo).
// `v` is app/voice.js, passed in so tests can use a stand-in voice.

const AFTER = 800; // what you start saying this soon after it stops speaking may still be its own echo
const short = (title) => (!title || title.length > 70 || /[`{}<>|$]/.test(title) ? 'a step that is on the screen' : title);
const options = (list) => list.map((o, i) => `Option ${i + 1}: ${o}.`).join(' ');

export function createCall({ l, kind, id, from, v, agent = 'Claude', onChange = () => {}, leave = () => {} }) {
  const s = { line: '', heard: '', note: '', log: [], muted: false, route: '', speaking: false, working: false, waitingForYou: false, ended: false, startedAt: Date.now() };
  const done = new Set(); // what was already read out, or was there before the call
  let cid = id, ear = null, pending = null, lastText = null, held = [], heardFrom = 0, heardOver = false, barged = false, paused = false, started = false;
  let queue = Promise.resolve(), gen = 0, n = 0;
  const show = () => { s.waitingForYou = !!pending; onChange({ ...s }); };
  const add = (who, text) => { s.log = [...s.log.slice(-7), { who, text, key: `${Date.now()}-${++n}` }]; show(); };
  const note = (text) => { s.note = text; show(); };
  const act = async (job) => { try { await job(); } catch (e) { note(e.message); } };

  // ---------- speaking: one thing after another; talking over it stops it and what was waiting ----------
  function say(text) {
    const mine = gen;
    const p = queue.then(async () => {
      if (s.ended || mine !== gen || !text) return false;
      s.speaking = true;
      s.line = text;
      show();
      const ok = await v.speak(text);
      s.speaking = v.voiceNow.speaking;
      show();
      return ok;
    });
    queue = p.catch(() => false);
    return p;
  }
  function hush() { gen++; v.stopSpeaking(); s.speaking = false; show(); }

  // ---------- hearing ----------
  function onEar(how, text) {
    if (s.ended) return;
    if (how === 'partial') {
      if (!heardFrom) { heardFrom = Date.now(); heardOver = v.voiceNow.speaking || Date.now() - v.voiceNow.endedAt < AFTER; }
      const recent = v.recentlySaid();
      // You, talking over it: it stops. On the speaker its own voice comes back too loud to tell apart, so not there.
      if (v.voiceNow.speaking && s.route !== 'speaker' && v.talksOver(text, recent)) { barged = true; hush(); }
      if (!v.isEcho(text, recent)) { s.heard = text; show(); }
      return;
    }
    if (how === 'done') {
      const at = heardFrom || Date.now();
      const over = heardFrom ? heardOver : v.voiceNow.speaking || Date.now() - v.voiceNow.endedAt < AFTER;
      const cut = barged;
      heardFrom = 0;
      barged = false;
      s.heard = '';
      show();
      said(String(text || '').trim(), at, over, cut);
      return;
    }
    if (how === 'nothing') { heardFrom = 0; barged = false; if (s.heard) { s.heard = ''; show(); } return; }
    if (how === 'paused') { ear = null; paused = true; show(); return; } // the app left the screen; resume() when it's back
    if (how === 'denied' || how === 'error') {
      ear = null;
      s.muted = true;
      note(how === 'denied' ? "Agent Deck needs the microphone. Allow it in the phone's settings, then tap Unmute."
        : "The phone's speech recognition stopped. Tap Unmute to start it again.");
    }
  }

  async function said(text, at, over, barged = false) {
    if (!text || s.muted || v.filler(text)) return;
    if (over && v.isEcho(text, v.recentlySaid(10_000))) return; // its own voice, heard back
    if (pending && !pending.open()) pending = null; // answered on the screen meanwhile
    const p = pending;
    const strict = p && (p.kind === 'permission' || p.options.length > 0);
    if (strict && p.askedAt === Infinity) {
      // Its question wasn't heard yet. Said over it, it may be its own voice: nothing. But you talked over it (it
      // stopped), or spoke before it got there: that goes on as usual, and the question is asked again after.
      if (over && !barged) return;
      if (p.cut) p.play(); else p.replay = true;
    } else if (p) {
      // A yes, or a read-out option, only counts once the question was heard, never over its own words.
      if (strict && (over || at < p.askedAt + AFTER)) return;
      add('me', text);
      if (p.kind === 'permission') {
        const answer = v.yesOrNo(text);
        if (answer) { pending = null; s.working = true; show(); return act(() => p.answer(answer)); }
        if (++p.tries < 2) { p.askedAt = Infinity; return p.play('Please say yes or no.'); }
        pending = null;
        show();
        return say("I'll leave it on the screen for you.");
      }
      pending = null;
      s.working = true;
      show();
      return act(() => p.answer(v.choiceFrom(text, p.options)));
    }
    // On the speaker the end of its own sentence can come back a moment after it stopped: not a message.
    if (text.split(/\s+/).length >= 3 && v.isEcho(text, v.recentlySaid(4000))) return;
    add('me', text);
    if (kind === 'test') return say(`You said: ${text}.`);
    if (kind === 'chat') return send(text);
    if (!lastText) return note('Nothing to reply to yet.');
    s.working = true;
    show();
    return act(() => l.call('text.reply', { id: lastText, text }));
  }

  // ---------- an Agent Deck chat ----------
  // Gemini takes one message at a time, so what you say while it works waits until it's done.
  async function send(text) {
    const c = l.findChat(cid);
    if (c?.agent === 'gemini' && c.status === 'working') { held.push(text); return; }
    s.working = true;
    show();
    await act(() => l.call('chat.send', { id: cid, text, voice: true }));
  }
  function ask(c, item) {
    const open = () => !!l.findChat(cid)?.asks?.some((a) => a.id === item.id);
    const answerWith = (body) => l.call('chat.answer', { id: cid, requestId: item.id, ...body });
    let p, words;
    if (item.questions?.length === 1) {
      const q = item.questions[0];
      const list = q.options.map((o) => o.label);
      p = { kind: 'question', options: list, open, answer: (pick) => answerWith({ choice: 'allow', answers: { [q.id]: q.multi ? [pick] : pick } }) };
      words = v.spoken(`${q.text} ${options(list)}`);
    } else if (item.questions) {
      return say(`${agent} has ${item.questions.length} questions for you. Answer them on the screen.`);
    } else {
      // A permission: only a clear yes or no counts, and never "always".
      p = { kind: 'permission', options: [], open, answer: (a) => answerWith({ choice: a === 'yes' ? 'allow' : 'deny' }) };
      words = `${agent} asks to go ahead with ${short(item.title)}. Say yes to allow it, or no.`;
    }
    return arm(p, words);
  }
  // A question counts as asked only once it was heard in full. Cut off, or skipped because you talked over what came
  // before it, it waits, and is asked again after what you said.
  function arm(p, words) {
    Object.assign(p, { askedAt: Infinity, tries: 0, cut: false });
    p.play = (w = words) => {
      p.cut = false;
      return say(w).then((ok) => {
        if (pending !== p) return;
        if (ok) { p.askedAt = Date.now(); return; }
        p.cut = true;
        if (p.replay) { p.replay = false; p.play(); }
      });
    };
    pending = p;
    show();
    return p.play();
  }
  function chatTick() {
    const c = l.findChat(cid);
    if (!c) return;
    const working = c.status === 'working';
    if (working) { if (!s.working) { s.working = true; show(); } return; }
    if (held.length) { const text = held.join(' '); held = []; send(text); return; }
    // Its reply is read out once it's done, all of it together.
    const fresh = [...(l.items.get(cid)?.values() || [])].filter((i) => i.kind === 'agent' && i.text.trim() && !done.has(i.id));
    for (const i of fresh) done.add(i.id);
    if (fresh.length) { const text = fresh.map((i) => i.text).join('\n\n'); add('agent', text); say(v.spoken(text)); }
    const request = c.asks?.find((a) => !done.has(a.id));
    if (request) { done.add(request.id); ask(c, request); }
    if (s.working) { s.working = false; show(); }
  }

  // ---------- a Claude session elsewhere on the laptop ----------
  function sessionTick() {
    const next = l.texts.filter((t) => t.session === id && !done.has(t.id) && ((t.ask && t.state === 'open') || t.at >= s.startedAt - 5000))
      .sort((a, b) => a.at - b.at);
    for (const t of next) {
      done.add(t.id);
      lastText = t.id;
      s.working = false;
      add('agent', t.title ? `${t.title}\n\n${t.body}` : t.body);
      const words = v.spoken(t.title ? `${t.title}. ${t.body}` : t.body);
      if (t.end) { say(words).then(() => hangUp(false)); continue; } // its goodbye
      const open = () => l.texts.find((x) => x.id === t.id)?.state === 'open';
      if (!t.ask || !open()) { say(words); continue; }
      const p = { kind: 'text', options: t.options || [], open, answer: (pick) => l.call('text.answer', { id: t.id, text: pick, voice: true }) };
      arm(p, p.options.length ? `${words} ${options(p.options)}` : words);
    }
  }

  // ---------- the call ----------
  function openMic() { if (!ear && !s.muted && !s.ended) ear = v.openEar(onEar); }
  function end() {
    if (s.ended) return;
    s.ended = true;
    hush();
    ear?.close();
    ear = null;
    v.callAudio(false);
    v.keepAwake(false);
    if (kind === 'chat') { l.call('chat.view', { id: null }).catch(() => {}); l.items.delete(cid); }
  }
  // Hanging up ends what a session is still asking, so it knows the call is over. Its own goodbye needs no telling.
  function hangUp(tell) {
    if (s.ended) return;
    if (tell && kind === 'session') l.call('text.hangup', { session: id }).catch(() => {});
    end();
    show();
    leave();
  }

  return {
    get state() { return { ...s, waitingForYou: !!pending }; },
    async start() {
      if (started) return;
      started = true;
      v.keepAwake(true);
      v.callAudio(true);
      s.route = v.setSpeaker(false) || 'earpiece';
      openMic();
      show();
      if (kind === 'test') { say('This is a test call from Agent Deck. Say something, and I will say it back.'); return; }
      if (kind === 'session') { s.working = true; sessionTick(); return; }
      const c = await l.loadItems(id);
      cid = c.id;
      l.call('chat.view', { id: c.id }).catch(() => {});
      for (const i of l.items.get(c.id)?.values() || []) done.add(i.id); // what was there before isn't read out
      if (c.asks?.[0]) done.delete(c.asks[0].id);
      s.working = c.status === 'working' || from === 'call';
      chatTick();
    },
    // The laptop sent something: its reply, a question, or a change of state.
    tick() {
      if (!started || s.ended) return;
      if (pending && !pending.open()) { pending = null; show(); }
      if (kind === 'chat') chatTick(); else if (kind === 'session') sessionTick();
    },
    mute(on) {
      s.muted = on;
      if (on) { ear?.close(); ear = null; s.heard = ''; } else { s.note = ''; openMic(); }
      show();
    },
    speaker() { const to = s.route !== 'speaker'; s.route = v.setSpeaker(to) || (to ? 'speaker' : 'earpiece'); show(); },
    skip: () => hush(),
    // The app came back on screen after the phone stopped the call's sound and microphone.
    resume() {
      if (!paused || s.ended) return;
      paused = false;
      v.callAudio(true);
      s.route = v.setSpeaker(s.route === 'speaker') || s.route;
      openMic();
      show();
    },
    hangUp,
    end,
  };
}
