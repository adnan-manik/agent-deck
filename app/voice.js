// Talking with an agent: its words are read aloud, and what you say is written down and sent.
// The Android app does both with the phone's own speech (Voice.java). setVoice() swaps in a stand-in, for testing.
const NATIVE = window.AgentDeckApp;
let n = 0;
const saying = new Map(), hearing = new Map();
window.voiceSaid = (id, ok) => { const f = saying.get(id); saying.delete(id); f?.(ok); };
window.voiceHeard = (id, text, how) => hearing.get(id)?.(text, how);

// Stopping settles what the page waits on here too, so nothing hangs if the phone doesn't report it.
const settleSaying = () => { for (const [id, f] of saying) { saying.delete(id); f(false); } };
const settleHearing = (id) => hearing.get(id)?.('', 'cancelled');

const android = {
  can: () => !!(NATIVE?.hear && NATIVE.canTalk()),
  say: (text) => new Promise((done) => { const id = `say${++n}`; saying.set(id, done); NATIVE.speak(id, text); }),
  quiet: () => { NATIVE.stopSpeaking(); settleSaying(); },
  // update(how, text) hears "ready" and "partial"; the promise ends with { text, how }: done, nothing, denied, cancelled or error.
  hear(update) {
    const id = `hear${++n}`;
    const done = new Promise((end) => hearing.set(id, (text, how) => {
      if (how === 'ready' || how === 'partial') { update?.(how, text || ''); return; }
      hearing.delete(id);
      end({ text: (text || '').trim(), how });
    }));
    NATIVE.hear(id);
    return { done, finish: () => NATIVE.stopHearing(true), cancel: () => { NATIVE.stopHearing(false); settleHearing(id); } };
  },
  awake: (on) => NATIVE.awake?.(on),
  // A call (app 0.3.10 and later): the earpiece or speaker, and an ear that listens all the time, even while it speaks.
  open: NATIVE?.openEar ? (onEvent) => {
    const id = `ear${++n}`;
    hearing.set(id, (text, how) => onEvent(how, text || ''));
    NATIVE.openEar(id);
    return { close: () => { hearing.delete(id); NATIVE.closeEar(); } };
  } : null,
  call: (on) => NATIVE.callAudio?.(on),
  speaker: (on) => (NATIVE.speaker ? NATIVE.speaker(on) : ''),
};

let use = android;
export const setVoice = (stand) => { use = stand; };
export const canTalk = () => { try { return !!use.can(); } catch { return false; } };

// Long words are read a piece at a time; stopSpeaking() stops the rest.
// What was said lately is kept for a few seconds, so an open ear can tell its own echo from you.
let round = 0;
export const voiceNow = { speaking: false, endedAt: 0, said: [] }; // said: { text, until } (until: Infinity while speaking)
const quietWaiters = new Set();
export async function speak(text) {
  const mine = ++round;
  const entry = { text, until: Infinity };
  voiceNow.said = [...voiceNow.said.filter((s) => s.until > Date.now() - 10_000), entry];
  voiceNow.speaking = true;
  pausedEar?.(); // an ear that can't listen while it speaks stops for now
  try {
    for (const piece of pieces(text)) {
      if (mine !== round) return false;
      if (!(await use.say(piece)) || mine !== round) return false;
    }
    return true;
  } finally {
    entry.until = Date.now();
    if (mine === round) { voiceNow.speaking = false; voiceNow.endedAt = Date.now(); for (const f of quietWaiters) f(); quietWaiters.clear(); }
  }
}
export function stopSpeaking() {
  round++;
  try { use.quiet(); } catch { /* nothing was speaking */ }
  if (voiceNow.speaking) {
    voiceNow.speaking = false;
    voiceNow.endedAt = Date.now();
    for (const s of voiceNow.said) if (s.until === Infinity) s.until = Date.now();
    for (const f of quietWaiters) f();
    quietWaiters.clear();
  }
}
const quiet = () => (voiceNow.speaking ? new Promise((r) => quietWaiters.add(r)) : Promise.resolve());
export const recentlySaid = (ms = 6000) => voiceNow.said.filter((s) => s.until > Date.now() - ms).map((s) => s.text);

// ---------- A call ----------
export const callAudio = (on) => { try { use.call?.(on); } catch { /* not in the app */ } };
export const setSpeaker = (on) => { try { return use.speaker?.(on) || ''; } catch { return ''; } };
export const fullDuplex = () => !!use.open;

// The open ear: onEvent(how, text) hears "ready", "partial", "done" (one thing said), "nothing", "paused" (the app
// left the screen), "denied" and "error" (it stopped). Where the phone can't listen while it speaks, it listens in
// the pauses between its words instead.
let pausedEar = null;
export function openEar(onEvent) {
  if (use.open) return use.open(onEvent);
  let on = true, ear = null, fails = 0;
  pausedEar = () => ear?.cancel();
  (async () => {
    while (on) {
      if (voiceNow.speaking) { await quiet(); continue; }
      ear = use.hear((how, text) => { if (on) onEvent(how, text); });
      const { text, how } = await ear.done;
      ear = null;
      if (!on) break;
      if (how === 'done' && text) { fails = 0; onEvent('done', text); } else if (how === 'nothing') { fails = 0; onEvent('nothing', ''); } else if (how === 'cancelled') { /* stopped so it could speak */ } else if (how === 'denied') { onEvent('denied', ''); break; } else if (++fails > 3) { onEvent('error', ''); break; } else await new Promise((r) => setTimeout(r, 800));
    }
  })();
  return { close() { on = false; pausedEar = null; ear?.cancel(); } };
}

// ---------- Telling you from its own echo ----------
const wordsOf = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}']+/gu, ' ').split(' ').filter(Boolean);
// Most of what was heard is words it just said: the phone heard itself.
export function isEcho(heard, said) {
  const w = wordsOf(heard);
  if (!w.length) return true;
  const bag = new Set(said.flatMap(wordsOf));
  return w.filter((x) => bag.has(x)).length / w.length >= 0.6;
}
// Words heard while it speaks that it isn't saying: you, talking over it.
export function talksOver(heard, said) {
  const bag = new Set(said.flatMap(wordsOf));
  return wordsOf(heard).filter((x) => !bag.has(x)).length >= 2;
}
export const filler = (s) => /^(um+|uh+|hmm+|mm+|ah+|er+|erm|oh|huh)$/i.test(String(s).replace(/[.!?,]/g, '').trim());
export const listen = (update) => use.hear(update);
export const keepAwake = (on) => { try { use.awake(on); } catch { /* not in the app */ } };

function pieces(text, max = 2500) {
  const out = [];
  let rest = text.trim();
  while (rest.length > max) {
    const cut = Math.max(rest.lastIndexOf('. ', max), rest.lastIndexOf('\n', max));
    const at = cut > max / 3 ? cut + 1 : max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  return rest ? [...out, rest] : out;
}

// Markdown as it should sound: no code, tables, links or symbols, and not too long to listen to.
export function spoken(md, longest = 900) {
  let code = false, table = false;
  let text = String(md || '')
    .replace(/```[\s\S]*?(```|$)/g, () => { code = true; return '\n'; })
    .split('\n').filter((line) => { if (/^\s*\|.*\|\s*$/.test(line)) { table = true; return false; } return true; }).join('\n')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/`([^`]+)`/g, (_, c) => (c.length > 40 ? 'some code' : c))
    .replace(/^\s{0,3}#{1,6}\s+(.*)$/gm, '$1.')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*(\d+)\.\s+/gm, '$1, ')
    .replace(/\*\*|__|~~|(?<=\s|^)[*_](?=\S)|(?<=\S)[*_](?=\s|$|[.,!?])/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
  // Sentences without a full stop at the end of a line run together when read; give each line its stop.
  text = text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => (/[.!?:;,]$/.test(l) ? l : `${l}.`)).join(' ');
  if (text.length > longest) {
    const cut = text.lastIndexOf('. ', longest);
    text = `${text.slice(0, cut > longest / 3 ? cut + 1 : longest)} The rest is in the chat.`;
  }
  const extra = [code && 'There is code in the chat.', table && 'There is a table in the chat.'].filter(Boolean).join(' ');
  return [text, extra].filter(Boolean).join(' ');
}

// A spoken yes or no, strictly: anything unclear is neither, so nothing is allowed by a misheard word.
export function yesOrNo(said) {
  const s = said.toLowerCase().replace(/[.!,?]/g, ' ').trim();
  if (/\b(no|not|don't|dont|deny|stop|cancel|never|wait)\b/.test(s)) return /^(no|nope|deny|don't|dont|do not|cancel|stop)\b/.test(s) ? 'no' : null;
  return /^(yes|yeah|yep|yup|sure|okay|ok|allow|allow it|go ahead|do it|approved?)\b/.test(s) ? 'yes' : null;
}

// Which of the choices was said: its number ("two", "option 2") or its words. Otherwise the words themselves.
const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six'];
export function choiceFrom(said, options) {
  const s = said.toLowerCase().replace(/[.!,?]/g, ' ').replace(/\s+/g, ' ').trim();
  const num = s.match(/^(?:option |number |the )?(\d|one|two|three|four|five|six)(?: one| option)?$/);
  if (num) { const i = /\d/.test(num[1]) ? Number(num[1]) - 1 : NUMBERS.indexOf(num[1]); if (options[i]) return options[i]; }
  const hit = options.filter((o) => s.includes(o.toLowerCase().replace(/[.!,?]/g, '').trim()));
  return hit.length === 1 ? hit[0] : said;
}
