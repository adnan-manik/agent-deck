// The call screen: like a phone call with the agent. It speaks, and listens all the time; call.js decides what happens.
import { useState, useEffect, useRef } from '/vendor/hooks.mjs';
import { html, Icon, AGENTS, projectName } from '/ui.js';
import { markdown } from '/md.js';
import * as voice from '/voice.js';
import { canTalk, listen } from '/voice.js';
import { createCall } from '/call.js';

const clock = (ms) => { const t = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const onScreen = () => (window.AgentDeckApp?.isShown ? window.AgentDeckApp.isShown() : !document.hidden);

export function Talk({ l, kind, id, from, Request }) {
  const [state, setState] = useState(null);
  const [, setTick] = useState(0);
  const log = useRef(null);
  const chat = kind === 'chat' ? l?.findChat(id) : null;
  const cid = chat?.id || id;
  const agent = kind === 'test' ? 'Agent Deck' : chat ? AGENTS[chat.agent] : l?.texts.find((t) => t.session === id)?.agent || 'Claude';
  const back = kind === 'chat' ? `#/chat/${l?.id}/${cid}` : '#/';
  const call = useRef(null);
  if (!call.current && l?.state === 'ready' && canTalk()) {
    call.current = createCall({ l, kind, id, from, v: voice, agent, onChange: setState, leave: () => { location.hash = back; } });
  }
  useEffect(() => {
    const c = call.current;
    if (!c) return undefined; // shown again once the laptop is back
    c.start().catch((e) => setState({ ...c.state, note: e.message }));
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => { clearInterval(timer); c.end(); };
  }, []);
  // Each change from the laptop: its reply, a question, or a new state. And the app back on screen after a pause.
  useEffect(() => { call.current?.tick(); if (onScreen()) call.current?.resume(); });
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' }); }, [state?.log.length, state?.heard]);

  if (l?.state !== 'ready' || !canTalk()) {
    return html`<main class="incall"><header class="caller"><span class="avatar">${(agent || 'A')[0]}</span><h1>${agent}</h1>
      <p class="status">${!l ? "That laptop isn't paired." : l.state !== 'ready' ? 'Waiting for the laptop…' : 'Talking needs the latest Android app. Update it from Home.'}</p></header>
      <div class="spacer"></div><div class="end"><a class="hangup" href=${back} aria-label="Leave"><${Icon} name="phone" size="32" /></a></div></main>`;
  }
  const s = state || call.current.state;
  const c = call.current;
  const where = kind === 'chat' ? projectName(chat?.cwd || '') : kind === 'session' ? l.texts.find((t) => t.session === id)?.project || 'A session' : 'Test call';
  const status = s.muted ? 'Muted' : s.speaking ? 'Speaking' : s.heard ? 'Listening' : s.waitingForYou ? 'Your turn' : s.working ? 'Working on it' : 'Listening';
  const live = s.muted ? 'muted' : s.speaking ? 'speaking' : s.heard ? 'hearing' : s.working ? 'working' : 'listening';
  const request = kind === 'chat' && chat?.asks?.[0];
  const onSpeaker = s.route === 'speaker';
  return html`<main class="incall" data-live=${live}>
    <header class="caller">
      <span class="avatar" aria-hidden="true">${agent[0]}</span>
      <h1>${agent}</h1>
      <p class="where">${where} · ${l.name}</p>
      <p class="status" role="status"><span class="live-dot"></span>${status}<span class="time">${clock(Date.now() - s.startedAt)}</span></p>
    </header>
    <div class="transcript" ref=${log} aria-live="polite">
      ${s.log.length === 0 && !s.heard && html`<p class="hint">${kind === 'test' ? 'Say something.' : `Talk whenever you like. ${agent} hears you, even while it speaks.`}</p>`}
      ${s.log.map((m) => html`<div key=${m.key} class=${`said ${m.who === 'me' ? 'me' : 'them'}`}>${m.who === 'me' ? m.text : markdown(m.text)}</div>`)}
      ${s.heard && html`<div class="said me live">${s.heard}</div>`}
    </div>
    ${s.note && html`<p class="note" role="alert">${s.note}</p>`}
    ${request && Request && html`<div class="request-on-call"><${Request} l=${l} chat=${chat} item=${request} /></div>`}
    ${s.speaking && html`<button type="button" class="skip" onClick=${() => c.skip()}><${Icon} name="skip" size="16" />Skip</button>`}
    <div class="controls">
      <button type="button" class=${s.muted ? 'ctl on' : 'ctl'} aria-pressed=${s.muted} onClick=${() => c.mute(!s.muted)}><span><${Icon} name=${s.muted ? 'muted' : 'mic'} size="26" /></span>${s.muted ? 'Unmute' : 'Mute'}</button>
      ${voice.fullDuplex() && html`<button type="button" class=${onSpeaker ? 'ctl on' : 'ctl'} aria-pressed=${onSpeaker} onClick=${() => c.speaker()}><span><${Icon} name="speaker" size="26" /></span>Speaker</button>`}
      <a class="ctl" href=${back}><span><${Icon} name="keyboard" size="26" /></span>${kind === 'chat' ? 'Chat' : 'Text'}</a>
    </div>
    <div class="end"><button type="button" class="hangup" aria-label="Hang up" onClick=${() => c.hangUp(true)}><${Icon} name="phone" size="32" /></button></div>
  </main>`;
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
