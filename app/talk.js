// Talking with an agent, hands free: it speaks, you answer out loud, it hears you, and round again until you hang up.
// Three kinds: an Agent Deck chat, a Claude session elsewhere on the laptop (its texts), or the test call (an echo).
import { useState, useEffect, useRef } from '/vendor/hooks.mjs';
import { html, Icon, AGENTS, projectName } from '/ui.js';
import { markdown } from '/md.js';
import { canTalk, speak, stopSpeaking, listen, keepAwake, spoken, yesOrNo, choiceFrom } from '/voice.js';

const LABEL = { starting: 'Starting', speaking: 'Speaking', listening: 'Listening', sending: 'Sending', waiting: 'Working', idle: 'Tap Talk to speak' };
const short = (title) => (!title || title.length > 70 || /[`{}<>|$]/.test(title) ? 'a step that is on the screen' : title);

export function Talk({ l, kind, id, from, Request }) {
  const [phase, setPhase] = useState('starting');
  const [line, setLine] = useState(''); // being said or heard now
  const [note, setNote] = useState('');
  const [log, setLog] = useState([]);
  const [, setTick] = useState(0); // looks again for the agent's turn once a step is over
  const r = useRef({ on: true, busy: false, ear: null, done: new Set(), sawWorking: false, startedAt: Date.now(), lastText: null, spokeAfter: null }).current;
  const chat = kind === 'chat' ? l?.findChat(id) : null;
  const cid = chat?.id || id;
  const agent = chat ? AGENTS[chat.agent] : l?.texts.find((t) => t.session === id)?.agent || 'Claude';
  const back = kind === 'chat' ? `#/chat/${l?.id}/${cid}` : '#/';
  const add = (who, text) => setLog((x) => [...x.slice(-5), { who, text, key: `${Date.now()} ${Math.random()}` }]);

  // ---------- speaking and hearing ----------
  async function say(text) {
    if (!r.on || !text) return;
    setPhase('speaking');
    setLine(text);
    await speak(text);
  }
  async function hear() {
    if (!r.on) return null;
    setPhase('listening');
    setLine('');
    setNote('');
    const ear = listen((how, text) => { if (how === 'partial') setLine(text); });
    r.ear = ear;
    const { text, how } = await ear.done;
    r.ear = null;
    r.how = how;
    if (!r.on) return null;
    if (how === 'done' && text) { add('me', text); setLine(text); return text; }
    setPhase('idle');
    setLine('');
    setNote(how === 'denied' ? 'Agent Deck needs the microphone. Allow it when the phone asks, then tap Talk.'
      : how === 'cancelled' ? '' : how === 'error' ? "The phone's speech recognition didn't work. Tap Talk to try again." : "I didn't catch that. Tap Talk and say it again.");
    return null;
  }
  const waitForAgent = () => { r.sawWorking = false; setPhase('waiting'); setLine(''); };
  // Hears the answer to a question that can also be answered on the screen: tapping it there stops the listening.
  async function hearAnswer(stillOpen) {
    r.stillOpen = stillOpen;
    const text = await hear();
    r.stillOpen = null;
    if (!text && r.on && (!stillOpen() || (kind === 'session' && r.how === 'nothing'))) { if (!stillOpen()) waitForAgent(); else setNote(''); return null; }
    return text;
  }

  // ---------- an Agent Deck chat ----------
  async function sendToChat(text) {
    setPhase('sending');
    try { await l.call('chat.send', { id: cid, text, voice: true }); } catch (e) { setNote(e.message); setPhase('idle'); return; }
    r.spokeAfter = null;
    waitForAgent();
  }
  async function agentTurn() {
    const c = l.findChat(cid);
    const items = [...(l.items.get(cid)?.values() || [])];
    const lastUser = items.findLastIndex((i) => i.kind === 'user');
    const said = items.slice(lastUser + 1).filter((i) => i.kind === 'agent' && i.text.trim());
    const fresh = said.filter((i) => !r.done.has(i.id));
    for (const i of said) r.done.add(i.id);
    if (fresh.length) {
      const text = fresh.map((i) => i.text).join('\n\n');
      add('agent', text);
      await say(spoken(text));
    }
    if (!r.on) return;
    const open = c?.asks?.find((a) => !r.done.has(a.id));
    if (open) return answerRequest(c, open);
    const text = await hear();
    if (text) await sendToChat(text);
  }
  async function answerRequest(c, item) {
    r.done.add(item.id); // asked once; after that it stays on the screen
    const name = AGENTS[c.agent];
    const open = () => !!l.findChat(cid)?.asks?.some((a) => a.id === item.id);
    if (item.questions?.length === 1) {
      const q = item.questions[0];
      const options = q.options.map((o) => o.label);
      await say(spoken(`${q.text} ${options.map((o, i) => `Option ${i + 1}: ${o}.`).join(' ')}`));
      const text = await hearAnswer(open);
      if (!text) return;
      const pick = choiceFrom(text, options);
      await l.call('chat.answer', { id: cid, requestId: item.id, choice: 'allow', answers: { [q.id]: q.multi ? [pick] : pick } }).catch((e) => setNote(e.message));
      return waitForAgent();
    }
    if (item.questions) { await say(`${name} has ${item.questions.length} questions for you. Answer them on the screen.`); setPhase('idle'); return; }
    // A permission: only a clear yes or no counts, and never "always".
    await say(`${name} asks to go ahead with ${short(item.title)}. Say yes to allow it, or no.`);
    for (let tries = 0; tries < 2; tries++) {
      const text = await hearAnswer(open);
      if (!text) return;
      const answer = yesOrNo(text);
      if (answer) {
        await l.call('chat.answer', { id: cid, requestId: item.id, choice: answer === 'yes' ? 'allow' : 'deny' }).catch((e) => setNote(e.message));
        return waitForAgent();
      }
      if (!tries) await say('Please say yes or no.');
    }
    await say("I'll leave it on the screen for you.");
    setPhase('idle');
  }

  // ---------- a Claude session elsewhere on the laptop ----------
  const nextText = () => l.texts.filter((t) => t.session === id && !r.done.has(t.id) && ((t.ask && t.state === 'open') || t.at >= r.startedAt - 5000))
    .sort((a, b) => a.at - b.at)[0];
  async function textTurn(t) {
    r.done.add(t.id);
    r.lastText = t.id;
    add('agent', t.title ? `${t.title}\n\n${t.body}` : t.body);
    await say(spoken(t.title ? `${t.title}. ${t.body}` : t.body));
    if (!r.on) return;
    if (t.end) { hangUp(false); return; } // its goodbye
    const open = () => l.texts.find((x) => x.id === t.id)?.state === 'open';
    if (!t.ask || !open()) {
      // A message, not a question: whatever they say back reaches the session, which reads it when it next checks.
      const text = await hearAnswer(() => true);
      if (text) await l.call('text.reply', { id: t.id, text }).catch((e) => setNote(e.message));
      return waitForAgent();
    }
    if (t.options.length) await say(t.options.map((o, i) => `Option ${i + 1}: ${o}.`).join(' '));
    for (let tries = 0; tries < 3; tries++) {
      const text = await hearAnswer(open);
      if (text) {
        await l.call('text.answer', { id: t.id, text: choiceFrom(text, t.options), voice: true }).catch((e) => setNote(e.message));
        return waitForAgent();
      }
      if (!r.on || !open() || r.how !== 'nothing') return;
      if (tries < 2) await say("Sorry, I didn't catch that.");
    }
  }
  async function replyToSession() {
    const text = await hear();
    if (!text || !r.lastText) { if (text) setNote('Nothing to reply to yet.'); return; }
    await l.call('text.reply', { id: r.lastText, text }).catch((e) => setNote(e.message));
    await say('Sent. It reads it the next time it checks.');
    waitForAgent();
  }

  // Hanging up ends what a session is still asking, so it knows the call is over. Its own goodbye needs no telling.
  function hangUp(tell) {
    if (tell && kind === 'session') l.call('text.hangup', { session: id }).catch(() => {});
    location.hash = back;
  }

  // ---------- the test call ----------
  async function echo() {
    const text = await hear();
    if (text) await say(`You said: ${text}. Talking works. Hang up when you're done.`);
    if (r.on) setPhase('idle');
  }

  const run = (job) => { if (r.busy || !r.on) return; r.busy = true; job().catch((e) => { setNote(e.message); setPhase('idle'); }).finally(() => { r.busy = false; setTick((n) => n + 1); }); };

  useEffect(() => {
    if (l?.state !== 'ready' || !canTalk()) return undefined; // shown again once the laptop is back
    keepAwake(true);
    run(async () => {
      if (kind === 'test') { await say('This is a test call from Agent Deck. Say something, and I will read it back to you.'); return echo(); }
      if (kind === 'session') return waitForAgent();
      const c = await l.loadItems(id);
      l.call('chat.view', { id: c.id }).catch(() => {});
      for (const i of l.items.get(c.id)?.values() || []) r.done.add(i.id); // what was there before isn't read out
      if (c.status === 'working' || from === 'call') return waitForAgent();
      if (c.asks?.[0]) { r.done.delete(c.asks[0].id); return answerRequest(c, c.asks[0]); }
      const text = await hear();
      if (text) await sendToChat(text);
    });
    return () => {
      r.on = false;
      r.ear?.cancel();
      stopSpeaking();
      keepAwake(false);
      if (kind === 'chat') { l?.call('chat.view', { id: null }).catch(() => {}); l?.items.delete(cid); }
    };
  }, []);

  // The agent's turn starts when it stops working (chat), or when its next text arrives (session).
  useEffect(() => {
    if (phase === 'listening' && r.stillOpen && !r.stillOpen()) r.ear?.cancel(); // answered on the screen
    if (phase !== 'waiting' || r.busy || !r.on) return;
    if (kind === 'chat') {
      if (chat?.status === 'working') { r.sawWorking = true; return; }
      // It may have finished before this screen saw it working: a reply it hasn't read out counts too.
      const fresh = [...(l.items.get(cid)?.values() || [])].some((i) => i.kind === 'agent' && !r.done.has(i.id));
      if (r.sawWorking || fresh || chat?.asks?.some((a) => !r.done.has(a.id))) run(agentTurn);
    } else if (kind === 'session') {
      const t = nextText();
      if (t) run(() => textTurn(t));
    }
  });

  if (l?.state !== 'ready') return html`<main class="talking"><div class="now"><p class="phase">${l ? 'Waiting for the laptop' : "That laptop isn't paired."}</p></div><div class="answer"><a class="btn wide" href="#/">Home</a></div></main>`;
  if (!canTalk()) {
    return html`<main class="talking"><div class="now"><p class="phase">Talking needs the latest Android app</p>
      <p class="line">Update it from Home ("Update the Android app"), then try again.</p></div>
      <div class="answer"><a class="btn wide" href=${kind === 'chat' ? `#/chat/${l.id}/${cid}` : '#/'}>Back</a></div></main>`;
  }
  const where = kind === 'chat' ? `${agent} in ${projectName(chat?.cwd || '')}` : kind === 'session' ? `${agent} in ${l.texts.find((t) => t.session === id)?.project || 'a session'}` : 'Test call';
  const request = kind === 'chat' && chat?.asks?.[0];
  const primary = phase === 'speaking' ? ['Skip', () => stopSpeaking()]
    : phase === 'listening' ? ['Done', () => r.ear?.finish()]
      : ['Talk', () => run(kind === 'chat' ? async () => { const t = await hear(); if (t) await sendToChat(t); } : kind === 'session' ? replyToSession : echo)];
  const working = phase === 'waiting' && kind === 'chat' && chat?.status === 'working';
  return html`<main class="talking" aria-live="polite">
    <header class="who"><b>${where}</b><small>${l.name}</small><a class="switch" href=${back}>Switch to text</a></header>
    <div class="now">
      <span class=${`orb ${phase}`}><${Icon} name=${phase === 'listening' ? 'mic' : 'speaker'} size="38" /></span>
      <p class="phase">${phase === 'waiting' ? (working ? `${agent} is working` : `Waiting for ${agent}`) : phase === 'speaking' ? `${agent} is speaking` : LABEL[phase]}</p>
      ${line && html`<p class="line">${line}</p>`}
      ${note && html`<p class="note bad" role="alert">${note}</p>`}
    </div>
    ${log.length > 0 && html`<div class="log">${log.map((m) => html`<div key=${m.key} class=${m.who === 'me' ? 'mine reply' : 'reply'}>${markdown(m.text)}</div>`)}</div>`}
    ${request && Request && html`<${Request} l=${l} chat=${chat} item=${request} />`}
    <div class="answer">
      <button type="button" class="decline" onClick=${() => hangUp(true)}><span><${Icon} name="close" size="30" /></span>Hang up</button>
      <button type="button" class="accept" disabled=${phase === 'starting' || phase === 'sending'} onClick=${primary[1]}><span><${Icon} name=${phase === 'speaking' ? 'skip' : 'mic'} size="30" /></span>${primary[0]}</button>
    </div></main>`;
}

// A microphone button that writes what you say into a text box, for typing by voice.
export function Mic({ value, onText }) {
  const [ear, setEar] = useState(null);
  useEffect(() => () => ear?.cancel(), [ear]);
  if (!canTalk()) return null;
  const start = () => {
    const before = value.trim() ? `${value.trim()} ` : '';
    const e = listen((how, text) => { if (how === 'partial' && text) onText(before + text); });
    setEar(e);
    e.done.then(({ text, how }) => { setEar(null); if (how === 'done' && text) onText(before + text); });
  };
  return html`<button type="button" class=${ear ? 'go quiet hearing' : 'go quiet'} aria-label=${ear ? 'Stop listening' : 'Say it instead of typing'} aria-pressed=${!!ear}
    onClick=${() => (ear ? ear.finish() : start())}><${Icon} name="mic" /></button>`;
}
