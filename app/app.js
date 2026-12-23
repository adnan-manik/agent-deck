// The screens: home, chats, tasks, laptops, terminal, pairing.
import { h, render } from '/vendor/preact.mjs';
import { useState, useEffect, useRef, useLayoutEffect } from '/vendor/hooks.mjs';
import { APP, RELAY, laptops, pairLaptop, pushSupported, pushOn, setPush, fetchFile, sendFile, mediaFile, saveFile, canSave, copyText, toBase64, toDataUrl, bioReady, bioLaptops, bioUnlock, bioRemember, bioForget, appOutdated, newApp, answerCall } from '/lib.js';
import { markdown } from '/md.js';
import { Talk, Mic } from '/talk.js';
import { canTalk } from '/voice.js';
import { useRelayList, JoinRequests, RelayLaptops } from '/relaylist.js';
import { html, Icon, Act, Danger, Sheet, Choice, Code, FolderPicker, useStore, ago, folderName, MODES, AGENTS, EFFORTS, modeName, noFolder, projectName } from '/ui.js';

const go = (to) => { location.hash = to; };
const all = (list, key) => list.flatMap((l) => l[key].map((x) => ({ l, x })));
const newest = (a, b) => b.x.updatedAt - a.x.updatedAt;
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const STATUS = { working: 'Working', waiting: 'Needs you', failed: 'Problem' };
const LAPTOP_STATE = { ready: 'Online', locked: 'Locked', offline: 'Offline', connecting: 'Connecting', unpaired: 'Not paired' };

/* ---------- Requests: the one place an agent waits for the person ---------- */
function Request({ l, chat, item, showChat }) {
  const [picked, setPicked] = useState({});
  const answer = (choice, answers) => l.call('chat.answer', { id: chat.id, requestId: item.id, choice, answers });
  if (item.state !== 'open') {
    const said = { allowed: 'You allowed', denied: 'You said no to', answered: 'You answered', expired: 'No longer needed' }[item.state];
    const given = item.answer && Object.values(item.answer).flat().join(', ');
    return html`<p class="settled"><b>${said}:</b> ${given || item.title}</p>`;
  }
  const qs = item.questions;
  const ready = qs?.every((q) => [].concat(picked[q.id] || []).join('').trim());
  return html`<section class="request">
    ${showChat && html`<a class="from" href=${`#/chat/${l.id}/${chat.id}`}>${AGENTS[chat.agent]} · ${chat.title}</a>`}
    <h3>${item.title}</h3>
    ${item.reason && html`<p class="hint">${item.reason}</p>`}
    ${item.body && html`<${Code} text=${item.body} title=${item.title} />`}
    ${qs?.map((q) => {
      const now = [].concat(picked[q.id] || []);
      const labels = q.options.map((o) => o.label);
      const toggle = (v) => setPicked({ ...picked, [q.id]: !q.multi ? v : now.includes(v) ? now.filter((x) => x !== v) : [...now, v] });
      return html`<fieldset class="question" key=${q.id}><legend>${q.text}</legend>
        ${q.options.map((o) => html`<label key=${o.label}>
          <input type=${q.multi ? 'checkbox' : 'radio'} name=${item.id + q.id} checked=${now.includes(o.label)} onChange=${() => toggle(o.label)} />
          <span><b>${o.label}</b>${o.note && html`<small>${o.note}</small>`}</span></label>`)}
        <input class="input" aria-label="Your own answer" placeholder="Or type your own answer" value=${now.find((x) => !labels.includes(x)) || ''}
          onInput=${(e) => setPicked({ ...picked, [q.id]: e.target.value })} /></fieldset>`;
    })}
    <div class="row">${qs
      ? html`<${Act} class="btn main" disabled=${!ready} run=${() => answer('allow', picked)}>Send answer<//><${Act} run=${() => answer('deny')}>Skip<//>`
      : html`<${Act} class="btn main" run=${() => answer('allow')}>Allow<//><${Act} run=${() => answer('deny')}>Deny<//>
        ${item.canRemember && html`<${Act} class="btn quiet" run=${() => answer('always')}>${chat.agent === 'claude' ? 'Always allow in this project' : 'Allow for this chat'}<//>`}`}</div>
  </section>`;
}

/* ---------- Texts: what Claude sessions on the laptops send with their texting tools ---------- */
const openText = (t) => t.ask && t.state === 'open';
function TextCard({ l, t, many }) {
  const [said, setSaid] = useState('');
  const open = openText(t);
  const send = async (text) => { await l.call(open ? 'text.answer' : 'text.reply', { id: t.id, text }); setSaid(''); };
  return html`<section class=${open ? 'request' : 'card text'}>
    <p class="from">${t.agent} in ${t.project || 'a session'}${many ? ` on ${l.name}` : ''} · ${ago(t.at)}</p>
    ${t.title && html`<h3>${t.title}</h3>`}
    <div class="reply doc">${markdown(t.body)}</div>
    ${t.state === 'answered' && html`<p class="settled"><b>You answered:</b> ${t.answer}</p>`}
    ${t.replies.map((r) => html`<p class="settled" key=${r.at}><b>You replied:</b> ${r.text}</p>`)}
    ${t.state === 'ended' && html`<p class="settled">The session that asked has ended.</p>`}
    ${open && t.options.length > 0 && html`<div class="row">${t.options.map((o) => html`<${Act} key=${o} run=${() => send(o)}>${o}<//>`)}</div>`}
    ${t.state !== 'ended' && html`<div class="row reply-box"><input class="input" aria-label=${open ? 'Your answer' : 'Reply'} placeholder=${open ? (t.options.length ? 'Or type your answer' : 'Your answer') : 'Reply'}
      value=${said} onInput=${(e) => setSaid(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && said.trim()) send(said); }} />
      <${Mic} value=${said} onText=${setSaid} />
      <${Act} class="btn main" disabled=${!said.trim()} run=${() => send(said)}>Send<//></div>`}
    ${t.state !== 'ended' && t.session && l.has('voice') && canTalk() && html`<a class="btn quiet wide" href=${`#/talk/${l.id}/session/${encodeURIComponent(t.session)}`}><${Icon} name="mic" size="18" />Talk with ${t.agent}</a>`}
  </section>`;
}

const Badge = ({ agent }) => html`<span class="agent" aria-hidden="true">${{ claude: 'Cl', codex: 'Cx', gemini: 'Ge' }[agent]}</span>`;

function ChatRow({ l, x: c, many, short }) {
  return html`<li><a class="item" href=${`#/chat/${l.id}/${c.id}`}>${!short && html`<${Badge} agent=${c.agent} />`}
    <span class="grow"><b>${c.title}</b>${c.preview && html`<small>${c.preview}</small>`}${!short && html`<small>${AGENTS[c.agent]} in ${projectName(c.cwd)}${many ? ` on ${l.name}` : ''}</small>`}</span>
    <span class="side">${STATUS[c.status] ? html`<span class=${`state ${c.status}`}>${STATUS[c.status]}</span>` : html`<small>${ago(c.updatedAt)}</small>`}</span></a></li>`;
}

/* ---------- Updates: from GitHub, one tap for every laptop, the relay and the app ---------- */
const newerThan = (a, b) => { // is version a newer than b?
  const [x, y] = [a, b].map((v) => String(v || '0').split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
const names = (ls) => ls.map((l) => l.name).join(' and ');
const BUSY = { downloading: 'Downloading', installing: 'Installing' };
const working = (l) => l.allChats().some((c) => c.status === 'working');
async function updateLaptops(ls) {
  const busy = ls.filter(working);
  if (busy.length && !confirm(`An agent is working on ${names(busy)}. Updating stops it. Update anyway?`)) return;
  const failed = [];
  await Promise.all(ls.map((l) => l.call('update.install').catch((e) => failed.push(`${l.name}: ${e.message}`))));
  if (failed.length) throw new Error(failed.join('\n'));
}
function Notes({ u }) {
  if (!u?.notes) return null;
  return html`<details class="notes"><summary>What's new in ${u.latest}</summary><div class="reply doc">${markdown(u.notes)}</div></details>`;
}
function Updates({ list }) {
  const ready = list.filter((l) => l.state === 'ready');
  const latest = ready.map((l) => l.update?.latest).filter(Boolean).sort((a, b) => (newerThan(a, b) ? -1 : 1))[0];
  const can = ready.filter((l) => l.update?.available && !BUSY[l.update.state]);
  const busy = list.filter((l) => BUSY[l.update?.state]);
  const old = ready.filter((l) => l.has('native') && !l.has('update') && latest && newerThan(latest, l.version));
  const done = ready.filter((l) => l.update?.last);
  const relay = ready.find((l) => l.update?.relay?.state === 'failed');
  const failed = ready.filter((l) => l.update?.state === 'failed');
  const notes = can.map((l) => l.update).find((u) => u.latest === latest);
  return html`
    ${newApp && html`<div class="card notice update"><b>The app was updated</b><small>Load the new version now. Anything you were typing is kept.</small>
      <button type="button" class="btn main" onClick=${() => location.reload()}>Load it</button></div>`}
    ${busy.map((l) => html`<div class="card notice update" key=${`busy ${l.id}`} role="status"><b>${BUSY[l.update.state]} ${l.update.to} on ${l.name}</b>
      <small>${l.update.state === 'installing' ? "It goes offline for a minute or two while it installs, then comes back by itself." : 'Getting it from GitHub.'}</small></div>`)}
    ${can.length > 0 && html`<div class="card notice update"><b>Agent Deck ${latest} is out</b>
      <small>For ${names(can)}, which ${can.length === 1 ? 'has' : 'have'} ${[...new Set(can.map((l) => l.update.current))].join(' and ')}.${can.some((l) => l.update.owner) ? ' The relay and the app on your phone are updated too.' : ''}</small>
      <${Notes} u=${notes} />
      <${Act} class="btn main" run=${() => updateLaptops(can)}>Update ${can.length > 1 ? 'all' : ''}<//></div>`}
    ${old.length > 0 && html`<div class="card notice"><b>Update Agent Deck on ${names(old)} once by hand</b><small>Run the new Install.cmd there. After that, it updates from here.</small></div>`}
    ${failed.map((l) => html`<div class="card notice update" key=${`failed ${l.id}`}><b>${l.name} couldn't update</b><small>${l.update.error}</small>
      <${Act} class="btn" run=${() => updateLaptops([l])}>Try again<//></div>`)}
    ${done.map((l) => html`<div class="card notice update" key=${`done ${l.id}`}><b>${l.update.last.ok ? `${l.name} has Agent Deck ${l.update.last.to}` : `${l.name} couldn't update to ${l.update.last.to}`}</b>
      ${!l.update.last.ok && html`<small>${l.update.last.error}</small>`}
      <${Act} class="btn" run=${() => l.call('update.seen')}>OK<//></div>`)}
    ${relay && html`<div class="card notice"><b>The relay wasn't updated</b><small>${relay.update.relay.error}</small></div>`}`;
}
function Version({ l }) {
  const u = l.update;
  if (!u) return null;
  return html`<section><h2>Version</h2><div class="card version">
    <p><b>Agent Deck ${u.current}</b><small>${u.available ? `${u.latest} is out.` : u.problem ? `Couldn't check: ${u.problem}` : u.checkedAt ? `The newest version. Checked ${ago(u.checkedAt)}${ago(u.checkedAt) === 'now' ? '' : ' ago'}.` : 'Checks GitHub every few hours.'}</small></p>
    ${BUSY[u.state] && html`<p class="hint" role="status">${BUSY[u.state]} ${u.to}…</p>`}
    ${u.state === 'failed' && html`<p class="error">${u.error}</p>`}
    <${Notes} u=${u.available ? u : null} />
    <div class="row">${u.available && !BUSY[u.state] && html`<${Act} class="btn main" run=${() => updateLaptops([l])}>Update to ${u.latest}<//>`}
      <${Act} class="btn" run=${() => l.call('update.check')}>Check for updates<//></div>
    <p class="hint">${u.owner ? 'This laptop also updates the relay, and with it the app on your phone.' : 'The laptop that set up the relay updates it, and with it the app on your phone.'}${' '}Updates come from <a href=${`https://github.com/${u.repo}/releases`} target="_blank" rel="noopener">github.com/${u.repo}</a>.</p></div></section>`;
}

/* ---------- Home ---------- */
function Week({ list }) {
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - 6 + i);
    const key = d.toLocaleDateString('sv');
    return { key, name: d.toLocaleDateString(undefined, { weekday: 'short' }), long: d.toLocaleDateString(undefined, { weekday: 'long' }), n: list.reduce((s, l) => s + (l.days[key] || 0), 0) };
  });
  const [on, setOn] = useState(6);
  const top = Math.max(...days.map((d) => d.n));
  if (!top) return null;
  return html`<section><h2>Replies finished this week</h2><div class="card week">
    <p><b class="num">${days[on].n}</b>${on === 6 ? 'today' : `on ${days[on].long}`}</p>
    <div class="bars" onPointerLeave=${(e) => e.pointerType === 'mouse' && setOn(6)}>${days.map((d, i) => html`<button type="button" key=${d.key} aria-pressed=${i === on} aria-label=${`${d.long}: ${d.n}`} onClick=${() => setOn(i)} onPointerEnter=${(e) => e.pointerType === 'mouse' && setOn(i)}>
      <i style=${{ height: `${(d.n / top) * 100}%` }}></i><small>${d.name}</small></button>`)}</div></div></section>`;
}

const Meter = ({ label, value, text, low }) => html`<div class=${`meter ${(low ? value < 20 : value > 90) ? 'bad' : ''}`}>
  <span>${label}</span><b>${text || `${Math.round(value)}%`}</b><i><u style=${{ width: `${Math.max(2, Math.min(100, value))}%` }}></u></i></div>`;

function LaptopCard({ l }) {
  const s = l.state === 'ready' && l.status;
  return html`<a class="card laptop" href=${`#/laptop/${l.id}`}>
    <header><${Icon} name="laptop" /><b class="grow">${l.name}</b><span class=${`state ${l.state}`}>${LAPTOP_STATE[l.state]}</span></header>
    ${s && html`<div class="meters"><${Meter} label="CPU" value=${s.cpu} /><${Meter} label="Memory" value=${(100 * s.memory.used) / s.memory.total} />
      ${s.battery ? html`<${Meter} label=${s.battery.charging ? 'Charging' : 'Battery'} value=${s.battery.percent} low />` : s.disk && html`<${Meter} label="Disk" value=${(100 * s.disk.used) / s.disk.total} />`}</div>`}</a>`;
}

function Home({ list, add }) {
  const chats = all(list, 'chats');
  const many = list.length > 1;
  const asks = chats.flatMap(({ l, x }) => (l.state === 'ready' ? x.asks.map((item) => ({ l, chat: x, item })) : []));
  const texts = list.flatMap((l) => (l.state === 'ready' ? l.texts.map((t) => ({ l, t })) : [])).sort((a, b) => b.t.at - a.t.at);
  const questions = texts.filter(({ t }) => openText(t));
  const day = Date.now() - 86_400_000;
  const messages = texts.filter(({ t }) => !openText(t) && Math.max(t.at, t.answeredAt || 0, ...t.replies.map((r) => r.at)) > day).slice(0, 6);
  const relay = useRelayList(list);
  const waiting = asks.length + questions.length + (relay.data?.asking?.length || 0);
  const working = chats.filter(({ l, x }) => l.state === 'ready' && x.status === 'working').sort(newest);
  const review = all(list, 'tasks').filter(({ x }) => x.status === 'review').sort(newest);
  const ready = list.some((l) => l.state === 'ready');
  const headline = waiting ? `${plural(waiting, 'request')} waiting for you`
    : working.length ? `${plural(working.length, 'agent')} working`
    : ready ? 'All quiet' : list.some((l) => l.state === 'connecting') ? 'Connecting' : 'No laptop is online';
  const old = list.filter((l) => l.state === 'ready' && !l.has('native'));
  return html`<main class="page">
    ${appOutdated() && html`<a class="card notice" href=${APK_DOWNLOAD}><b>Update the Android app</b><small>A new version of the app itself is ready. Tap to download it, then install it over this one.</small></a>`}
    ${old.length > 0 && html`<div class="card notice"><b>Update Agent Deck on ${old.map((l) => l.name).join(' and ')}</b><small>Run the new Install.cmd there to get the desktop apps' chats, settings and files.</small></div>`}
    <${Updates} list=${list} />
    <h1 class="hero">${headline}</h1>
    <${JoinRequests} relay=${relay} />
    ${asks.map(({ l, chat, item }) => html`<${Request} key=${item.id} l=${l} chat=${chat} item=${item} showChat />`)}
    ${questions.map(({ l, t }) => html`<${TextCard} key=${t.id} l=${l} t=${t} many=${many} />`)}
    ${messages.length > 0 && html`<section><h2>Messages</h2>${messages.map(({ l, t }) => html`<${TextCard} key=${t.id} l=${l} t=${t} many=${many} />`)}</section>`}
    ${working.length > 0 && html`<section><h2>Working now</h2><ul class="list">${working.map((c) => html`<${ChatRow} key=${c.x.id} ...${c} many=${many} />`)}</ul></section>`}
    ${review.length > 0 && html`<section><h2>Finished tasks to check</h2><ul class="list">${review.map((t) => html`<${TaskRow} key=${t.x.id} ...${t} many=${many} />`)}</ul></section>`}
    ${ready && !waiting && !working.length && html`<div class="row"><button type="button" class="btn main" onClick=${() => add('chat')}>Start a chat</button><button type="button" class="btn" onClick=${() => add('task')}>Add a task</button></div>`}
    <section><h2>Laptops</h2>${list.map((l) => html`<${LaptopCard} key=${l.id} l=${l} />`)}</section>
    ${ready && html`<${Week} list=${list} />`}</main>`;
}

/* ---------- Chats: laptop, then app, then project ---------- */
const SHOWN = 3; // chats per project before "show more"
const MORE = 15; // chats added by each "show more"
const PROJECTS = 8; // projects before "show more projects"
const stored = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
function useFolded(key) { // which groups are folded away, kept between visits
  const [folded, setFolded] = useState(() => stored(key, {}));
  const toggle = (k) => { const next = { ...folded, [k]: !folded[k] }; setFolded(next); localStorage.setItem(key, JSON.stringify(next)); };
  return [folded, toggle];
}
// A worktree's chats go with its project: D:\repo\.claude\worktrees\name belongs to D:\repo.
function projectOf(cwd = '') {
  if (noFolder(cwd)) return { key: '', name: 'No folder', path: '' };
  let m = cwd.match(/^(.*?)[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/i);
  if (m) return { key: m[1].toLowerCase(), name: folderName(m[1]), path: m[1], tree: m[2] };
  m = cwd.match(/[\\/]\.codex[\\/]worktrees[\\/]([^\\/]+)[\\/]([^\\/]+)/i);
  if (m) return { key: `codex worktree ${m[2].toLowerCase()}`, name: m[2], path: cwd, tree: m[1] };
  return { key: cwd.replace(/[\\/]+$/, '').toLowerCase(), name: folderName(cwd), path: cwd };
}
function byProject(chats) {
  const out = new Map(); // chats come newest first, so projects do too
  for (const c of chats) {
    const p = projectOf(c.cwd);
    if (!out.has(p.key)) out.set(p.key, { ...p, chats: [] });
    out.get(p.key).chats.push({ c, tree: p.tree });
  }
  const list = [...out.values()];
  return [...list.filter((p) => p.key), ...list.filter((p) => !p.key)]; // "No folder" last
}
const busyOf = (chats) => (chats.some((c) => c.status === 'waiting') ? 'waiting' : chats.some((c) => c.status === 'working') ? 'working' : '');
function ProjectChat({ l, c, tree }) {
  const note = tree ? html`<small class="tree"><${Icon} name="branch" size="13" />${tree}</small>` : c.preview && html`<small>${c.preview}</small>`;
  return html`<li><a class="item" href=${`#/chat/${l.id}/${c.id}`}><span class="grow"><b>${c.title}</b>${note}</span>
    <span class="side">${STATUS[c.status] ? html`<span class=${`state ${c.status}`}>${STATUS[c.status]}</span>` : html`<small>${ago(c.updatedAt)}</small>`}</span></a></li>`;
}
function Project({ l, p, searching, folded, toggle }) {
  const [shown, setShown] = useState(SHOWN);
  const key = `${l.id} ${p.chats[0].c.agent} ${p.key}`;
  const open = searching || !folded[key];
  const list = searching ? p.chats : p.chats.slice(0, shown);
  const left = p.chats.length - list.length;
  const busy = busyOf(p.chats.map((x) => x.c));
  return html`<div class="project">
    <button type="button" class="project-head" aria-expanded=${open} title=${p.path} onClick=${() => toggle(key)}>
      <${Icon} name="folder" size="18" /><b class="grow">${p.name}</b>${busy && html`<i class=${`pip ${busy}`} title=${STATUS[busy]}></i>`}
      <small class="num">${p.chats.length}</small><${Icon} name="chevron" size="16" /></button>
    ${open && html`<ul>${list.map(({ c, tree }) => html`<${ProjectChat} key=${c.id} l=${l} c=${c} tree=${tree} />`)}
      ${left > 0 && html`<li><button type="button" class="more" onClick=${() => setShown(shown + MORE)}>${left > MORE ? html`Show ${MORE} more <small>${left} left</small>` : `Show ${left} more`}</button></li>`}</ul>`}</div>`;
}
function LaptopChats({ l, find, folded, toggle }) {
  const [app, setApp] = useState(() => stored(`agent-deck.app.${l.id}`, 'claude'));
  const [everything, setEverything] = useState(false);
  const open = !folded[l.id] || !!find;
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const chats = l.state === 'ready' ? l.allChats().filter((x) => words.every((w) => `${x.title} ${x.preview || ''} ${x.cwd}`.toLowerCase().includes(w))) : [];
  const apps = Object.keys(AGENTS).map((a) => ({ a, chats: chats.filter((c) => c.agent === a) })).filter((x) => x.chats.length);
  const on = apps.find((x) => x.a === app) || apps[0];
  const pick = (a) => { setApp(a); setEverything(false); localStorage.setItem(`agent-deck.app.${l.id}`, JSON.stringify(a)); };
  const projects = on ? byProject(on.chats) : [];
  const shown = find || everything ? projects : projects.slice(0, PROJECTS);
  const empty = l.state !== 'ready' ? (l.state === 'locked' ? 'Unlock this laptop to see its chats.' : `This laptop is ${LAPTOP_STATE[l.state].toLowerCase()}.`)
    : !chats.length && (find ? 'No chats here match that.' : 'No chats on this laptop yet.');
  return html`<section class="laptop-chats">
    <header class="laptop-head">
      <button type="button" class="laptop-name" aria-expanded=${open} onClick=${() => toggle(l.id)}>
        <${Icon} name="laptop" size="20" /><b class="grow">${l.name}</b><span class=${`state ${l.state}`}>${LAPTOP_STATE[l.state]}</span><${Icon} name="chevron" size="16" /></button>
      ${open && apps.length > 0 && html`<div class="seg" role="tablist" aria-label=${`Apps on ${l.name}`}>${apps.map((x) => {
        const busy = busyOf(x.chats);
        return html`<button type="button" role="tab" key=${x.a} aria-selected=${x === on} onClick=${() => pick(x.a)}>
          ${AGENTS[x.a]}<small class="num">${x.chats.length}</small>${busy && html`<i class=${`pip ${busy}`} title=${STATUS[busy]}></i>`}</button>`;
      })}</div>`}
    </header>
    ${open && (empty ? html`<p class="hint">${empty}</p>` : html`<div class="projects">
      ${shown.map((p) => html`<${Project} key=${`${on.a} ${p.key}`} l=${l} p=${p} searching=${!!find} folded=${folded} toggle=${toggle} />`)}
      ${projects.length > shown.length && html`<button type="button" class="btn wide quiet" onClick=${() => setEverything(true)}>Show ${plural(projects.length - shown.length, 'more project')}</button>`}</div>`)}
  </section>`;
}
function Chats({ list, add }) {
  const [find, setFind] = useState('');
  const [folded, toggle] = useFolded('agent-deck.folded');
  return html`<main class="page chats-page"><header class="top"><h1>Chats</h1><button type="button" class="btn main small" onClick=${() => add('chat')}>New chat</button></header>
    <input class="input" type="search" aria-label="Search chats" placeholder="Search all chats" value=${find} onInput=${(e) => setFind(e.target.value)} />
    ${list.map((l) => html`<${LaptopChats} key=${l.id} l=${l} find=${find} folded=${folded} toggle=${toggle} />`)}
    <p class="hint">Chats from the Claude and Codex desktop apps show up here by themselves. Messages you send carry on the same chat on the laptop.</p></main>`;
}

function Tool({ item, view }) {
  const [open, setOpen] = useState(false);
  return html`<div class=${`tool ${item.state}`}>
    <button type="button" aria-expanded=${open} onClick=${() => setOpen(!open)}><span class="grow"><b>${item.title}</b> <code>${item.detail}</code></span>
      <small>${{ running: 'Running', failed: 'Failed' }[item.state] || ''}</small><${Icon} name="chevron" size="16" /></button>
    ${open && html`<div>${item.file && html`<button type="button" class="btn small" onClick=${() => view(item.file)}><${Icon} name="file" size="18" />Open ${folderName(item.file)}</button>`}
      ${item.body && html`<${Code} text=${item.body} title=${item.title} />`}${item.output && html`<${Code} text=${item.output} class="out" />`}</div>`}</div>`;
}
// What a run of steps did, in a few words: "Edited app.js and 2 more, ran 3 commands".
function summary(steps) {
  const count = new Map();
  for (const t of steps) count.set(t.title, [...(count.get(t.title) || []), t]);
  const verbs = { Edit: 'edited', Write: 'wrote', Read: 'read', 'Run command': 'ran', Search: 'searched', 'Find files': 'looked for files' };
  return [...count.entries()].slice(0, 3).map(([title, list]) => {
    const v = verbs[title];
    if (title === 'Run command') return `ran ${plural(list.length, 'command')}`;
    if (v && list[0].detail && list.length === 1) return `${v} ${list[0].detail}`;
    if (v) return `${v} ${list.length}${title === 'Edit' || title === 'Write' || title === 'Read' ? ' files' : ' times'}`;
    return list.length > 1 ? `${title} ×${list.length}` : title;
  }).join(', ').replace(/^./, (c) => c.toUpperCase());
}
function Steps({ steps, view }) {
  const running = steps.find((t) => t.state === 'running');
  const failed = steps.filter((t) => t.state === 'failed').length;
  const [open, setOpen] = useState(false);
  if (steps.length === 1 && !running) return html`<${Tool} item=${steps[0]} view=${view} />`;
  return html`<div class="steps-group">
    <button type="button" class="steps-line" aria-expanded=${open} onClick=${() => setOpen(!open)}>
      <span class="grow">${running ? html`<b>${running.title}</b> <code>${running.detail}</code>` : summary(steps)}</span>
      <small>${plural(steps.length, 'step')}${failed ? `, ${failed} failed` : ''}</small><${Icon} name="chevron" size="16" /></button>
    ${open && html`<div class="steps-list">${steps.map((t) => html`<${Tool} key=${t.id} item=${t} view=${view} />`)}</div>`}</div>`;
}
// Consecutive steps become one group. Questions and requests are never folded away.
function groupSteps(items) {
  const out = [];
  for (const it of items) {
    if (it.kind === 'tool' && out.at(-1)?.kind === 'steps') out.at(-1).steps.push(it);
    else if (it.kind === 'tool') out.push({ kind: 'steps', id: `steps ${it.id}`, steps: [it] });
    else out.push(it);
    // A picture it looked at shows right there, after the step.
    if (it.kind === 'tool' && it.file && it.state !== 'failed' && /^(Read|Look at image|View image)$/.test(it.title) && /^image\//.test(guessType(it.file))) {
      out.push({ kind: 'media', id: `media ${it.id}`, path: it.file });
    }
  }
  return out;
}

// Inside the Android app a link on the page's own site stays in the app, which can't download, so the update comes from
// the release on GitHub: a link elsewhere opens in the phone's browser, which downloads it. Every release carries it.
const APK_DOWNLOAD = APP ? 'https://github.com/adnan-manik/agent-deck/releases/latest/download/agent-deck.apk' : '/agent-deck.apk';

/* ---------- Files: open one, or look through a project ---------- */
const TEXTY = /^text\/|json|xml|javascript|svg/;
const SHOWS = /^image\/(png|jpeg|gif|webp|bmp|svg\+xml|x-icon|avif)$/; // pictures the phone can show itself
const isVideo = (type) => /^video\//.test(type || '');
const MB = 1048576;
const EXT_TYPE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', avif: 'image/avif',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
const guessType = (p) => EXT_TYPE[(String(p).match(/\.(\w+)$/)?.[1] || '').toLowerCase()] || '';
const kindIcon = (type) => (SHOWS.test(type) || /^image\//.test(type) ? 'image' : isVideo(type) ? 'video' : 'file');
const typeName = (info) => {
  const ext = (info.name.match(/\.(\w+)$/)?.[1] || '').toUpperCase();
  return /^image\//.test(info.type) ? `${ext || 'Picture'} picture` : isVideo(info.type) ? `${ext || ''} video`.trim() : ext ? `${ext} file` : 'File';
};
// What a laptop path is: from the laptop when it can say, otherwise guessed from the name.
const infoOf = (l, p, cwd) => (l.has('fileinfo') ? l.fileInfo(p, cwd)
  : Promise.resolve({ kind: 'file', full: p, name: folderName(p), type: guessType(p), size: null }));

// A file of the laptop's: a picture or video shows, and you can save it on the phone or copy where it is.
function FileView({ l, path, onClose }) {
  const [info, setInfo] = useState(null);
  const [got, setGot] = useState(null);
  const [done, setDone] = useState(0);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [broken, setBroken] = useState(false);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);
  const load = (i) => {
    setError('');
    const progress = (p) => live.current && setDone(p);
    const shown = SHOWS.test(i.type) || isVideo(i.type)
      ? mediaFile(l, i.full, progress).then((f) => ({ url: f.url, blob: f.blob }))
      : fetchFile(l, i.full, progress).then(async (f) => ({ blob: f.blob, text: TEXTY.test(f.type) ? await f.blob.text() : undefined }));
    shown.then((g) => live.current && setGot(g), (e) => live.current && setError(e.message));
  };
  useEffect(() => {
    infoOf(l, path).then((i) => {
      if (!live.current) return;
      if (i.kind === 'folder') return setError('That is a folder.');
      if (i.kind === 'none') return setError("This file isn't on the laptop any more.");
      const known = i.kind === 'file' ? i : { kind: 'file', full: path, name: folderName(path), type: guessType(path), size: null };
      setInfo(known);
      // Pictures and text open by themselves; a video waits for Play, since it can be big.
      const small = (limit) => known.size == null || known.size <= limit;
      if ((SHOWS.test(known.type) && small(15 * MB)) || (TEXTY.test(known.type) && small(2 * MB))) load(known);
    });
  }, [path]);
  const download = async () => {
    setNote('');
    const name = await saveFile(l, info.full, got?.blob ? { blob: got.blob, name: info.name, type: info.type } : {}, (p) => live.current && setDone(p));
    if (live.current) setNote(APP ? `Saved ${name} in Downloads.` : `Downloading ${name}.`);
  };
  const copy = async () => { await copyText(info.full); if (live.current) setNote('Copied where the file is.'); };
  const openElsewhere = async () => {
    const blob = got?.blob || (await fetchFile(l, info.full, (p) => live.current && setDone(p))).blob;
    const problem = APP.openFile(info.name, info.type, await toBase64(blob));
    if (problem) throw new Error(problem);
  };
  const isMd = /\.(md|markdown)$/i.test(path);
  const tooBig = info?.size > 50 * MB;
  const video = info && isVideo(info.type);
  return html`<${Sheet} title=${info?.name || folderName(path)} onClose=${onClose}>
    ${error && html`<p class="error" role="alert">${error}</p>`}
    ${info && html`<div class="file-card static"><span class="file-icon"><${Icon} name=${kindIcon(info.type)} size="26" /></span>
      <span class="grow"><b>${info.name}</b><small>${[typeName(info), info.size != null && size(info.size)].filter(Boolean).join(' · ')}</small><small class="where">${info.full}</small></span></div>`}
    ${info && !got && !error && (got === null && done > 0) && html`<p class="busy" role="status">Getting the file ${Math.round(done * 100)}%</p>`}
    ${got?.url && !broken && (video
      ? html`<video class="preview" src=${got.url} controls autoplay playsinline onError=${() => setBroken(true)}></video>`
      : html`<img class="preview" src=${got.url} alt=${info.name} onError=${() => setBroken(true)} />`)}
    ${broken && html`<p class="hint">This phone can't show this ${video ? 'video' : 'picture'} itself. Download it to open it in another app.</p>`}
    ${video && !got && !tooBig && done === 0 && html`<button type="button" class="btn wide" onClick=${() => load(info)}><${Icon} name="play" size="20" />Play here</button>`}
    ${got?.text !== undefined && (isMd ? html`<div class="reply doc">${markdown(got.text)}</div>` : html`<${Code} text=${got.text} />`)}
    ${tooBig && html`<p class="hint">It's ${size(info.size)}: the phone can get files up to 50 MB. You can still copy where it is.</p>`}
    ${note && html`<p class="ok" role="status">${note}</p>`}
    ${info && html`<div class="file-actions">
      ${!tooBig && (canSave() ? html`<${Act} class="btn main" run=${download}><${Icon} name="download" size="20" />Download<//>`
        : html`<${Act} class="btn main" run=${openElsewhere}>Open in another app<//>`)}
      <${Act} class="btn" run=${copy}><${Icon} name="copy" size="20" />Copy path<//>
      ${!tooBig && canSave() && APP?.openFile && !got?.url && got?.text === undefined && html`<${Act} class="btn quiet" run=${openElsewhere}>Open in another app<//>`}</div>`}<//>`;
}

// A file path in a reply. In a sentence it's a link to tap; on its own line a picture or video shows, or a card.
// A path that isn't a file on the laptop (a folder, or nothing) stays as it was written.
function FileRef({ l, cwd, p, label, block, code, open }) {
  const [info, setInfo] = useState(null);
  useEffect(() => { let live = true; infoOf(l, p, cwd).then((i) => live && setInfo(i)); return () => { live = false; }; }, [p, cwd]);
  const plain = code ? html`<code>${label}</code>` : label;
  if (!info || info.kind !== 'file') return block ? html`<p>${plain}</p>` : plain;
  // A link rather than a button, so a long path wraps like the words around it.
  if (!block) return html`<a href="#" role="button" class=${code ? 'path-link code' : 'path-link'} onClick=${(e) => { e.preventDefault(); open(info.full); }}>${label}</a>`;
  return html`<${FileBlock} l=${l} info=${info} open=${open} />`;
}
function FileBlock({ l, info, open }) {
  const [url, setUrl] = useState(null);
  const [done, setDone] = useState(0);
  const [broken, setBroken] = useState(false);
  const [error, setError] = useState('');
  const box = useRef();
  const picture = SHOWS.test(info.type) && (info.size == null || info.size <= 15 * MB);
  const video = isVideo(info.type) && (info.size == null || info.size <= 50 * MB);
  const get = () => mediaFile(l, info.full, setDone).then((f) => setUrl(f.url), (e) => setError(e.message));
  // A picture loads once it scrolls into view; a video when you tap Play.
  useEffect(() => {
    if (!picture) return;
    const seen = new IntersectionObserver(([e]) => { if (e.isIntersecting) { seen.disconnect(); get(); } }, { rootMargin: '300px' });
    seen.observe(box.current);
    return () => seen.disconnect();
  }, [info.full]);
  const caption = html`<button type="button" class="media-caption" onClick=${() => open(info.full)}><span class="grow">${info.name}</span>
    <small>${info.size != null ? size(info.size) : ''}</small><${Icon} name="more" size="18" /></button>`;
  if ((picture || video) && !broken && !error) {
    return html`<figure class="media" ref=${box}>
      ${url ? (video ? html`<video src=${url} controls autoplay playsinline onError=${() => setBroken(true)}></video>`
        : html`<button type="button" class="media-open" aria-label=${`Open ${info.name}`} onClick=${() => open(info.full)}><img src=${url} alt=${info.name} onError=${() => setBroken(true)} /></button>`)
      : video && done === 0 ? html`<button type="button" class="media-wait play" aria-label=${`Play ${info.name}`} onClick=${get}><${Icon} name="play" size="34" /></button>`
      : html`<div class="media-wait" role="status">${done > 0 ? `${Math.round(done * 100)}%` : ''}</div>`}
      ${caption}</figure>`;
  }
  return html`<button type="button" class="file-card" onClick=${() => open(info.full)}><span class="file-icon"><${Icon} name=${kindIcon(info.type)} size="26" /></span>
    <span class="grow"><b>${info.name}</b><small>${[typeName(info), info.size != null && size(info.size)].filter(Boolean).join(' · ')}</small></span>
    <${Icon} name="download" size="20" /></button>`;
}
const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
function Files({ l, start, onClose }) {
  const [at, setAt] = useState(start);
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [view, setView] = useState(null);
  useEffect(() => { setError(''); l.call('files.list', { path: at }).then(setList, (e) => setError(e.message)); }, [at]);
  if (view) return html`<${FileView} l=${l} path=${view} onClose=${() => setView(null)} />`;
  return html`<${Sheet} title=${folderName(at)} onClose=${onClose}>
    <div class="here"><button type="button" class="round" aria-label="Up one folder" disabled=${!list?.parent} onClick=${() => setAt(list.parent)}><${Icon} name="back" size="20" /></button><small>${at}</small></div>
    ${error && html`<p class="error">${error}</p>`}
    <ul class="list files">${list?.entries.map((e) => html`<li key=${e.path}><button type="button" class="item" onClick=${() => (e.dir ? setAt(e.path) : setView(e.path))}>
      <${Icon} name=${e.dir ? 'folder' : 'file'} size="20" /><span class="grow"><b>${e.name}</b></span><span class="side"><small>${e.dir ? '' : size(e.size)}</small></span></button></li>`)}
      ${list && !list.entries.length && html`<li class="hint">This folder is empty.</li>`}</ul><//>`;
}

function Chat({ l, id }) {
  const chat = l?.findChat(id);
  const cid = chat?.id || id; // a desktop chat gets its Agent Deck id when it's first opened
  const [text, setText] = useState(() => sessionStorage.getItem(`draft.${id}`) || '');
  const [menu, setMenu] = useState(null);
  const [error, setError] = useState('');
  const [files, setFiles] = useState([]); // attached: { name, path, done }
  const [view, setView] = useState(null);
  const scroll = useRef(), box = useRef(), stick = useRef(true), picker = useRef();
  useEffect(() => {
    if (l?.state !== 'ready') return undefined;
    l.loadItems(id).then((c) => { if (c.id !== id) history.replaceState(null, '', `#/chat/${l.id}/${c.id}`); l.call('chat.view', { id: c.id }).catch(() => {}); }, (e) => setError(e.message));
    return () => { l.call('chat.view', { id: null }).catch(() => {}); };
  }, [l, id, l?.state]);
  useEffect(() => () => l?.items.delete(cid), [l, cid]);
  useLayoutEffect(() => { if (stick.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; });
  useLayoutEffect(() => { const t = box.current; if (t) { t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight + 2, 160)}px`; } }, [text]);
  if (!chat) {
    return html`<main class="page"><a class="back" href="#/chats"><${Icon} name="back" />Chats</a><p class="empty">${l?.state === 'ready' ? 'This chat was deleted.' : 'Waiting for the laptop.'}</p></main>`;
  }
  const items = [...(l.items.get(cid)?.values() || [])];
  const busy = chat.status === 'working' || chat.status === 'waiting';
  const change = l.changes.get(cid);
  const elsewhere = !busy && change?.elsewhere && Date.now() - change.changedAt < 5 * 60_000;
  const type = (v) => { setText(v); sessionStorage.setItem(`draft.${id}`, v); };
  const uploading = files.some((f) => !f.done);
  const attach = async (list) => {
    for (const file of list) {
      const entry = { key: `${file.name} ${Date.now()}`, name: file.name, done: false, part: 0 };
      setFiles((now) => [...now, entry]);
      try {
        entry.path = await sendFile(l, cid, file, (p) => setFiles((now) => now.map((x) => (x.key === entry.key ? { ...x, part: p } : x))));
        setFiles((now) => now.map((x) => (x.key === entry.key ? { ...x, path: entry.path, done: true } : x)));
      } catch (e) {
        setError(e.message);
        setFiles((now) => now.filter((x) => x.key !== entry.key));
      }
    }
  };
  const send = async () => {
    const said = text.trim();
    const sent = files.filter((f) => f.done);
    if ((!said && !sent.length) || uploading) return;
    // Someone is typing in this chat on the laptop too: both messages would land in the same chat.
    if (elsewhere && Date.now() - change.changedAt < 60_000 && !confirm('This chat changed on the laptop in the last minute. Send anyway?')) return;
    const msg = sent.length ? `${said}\n\nAttached on the phone:\n${sent.map((f) => `- ${f.path}`).join('\n')}`.trim() : said;
    type('');
    setFiles([]);
    setError('');
    stick.current = true;
    try { await l.call('chat.send', { id: cid, text: msg }); } catch (e) { type(said); setFiles(sent); setError(e.message); }
  };
  // File paths in its replies: tap one to save it or copy it; pictures and videos show.
  const paths = l.has('fileinfo') ? { path: (p, o) => html`<${FileRef} l=${l} cwd=${chat.cwd} p=${p} label=${o.label} block=${o.block} code=${o.code} open=${setView} />` } : undefined;
  const settings = [chat.model && (l.models?.[chat.agent]?.find((m) => m.value === chat.model)?.label || chat.model), chat.effort && EFFORTS[chat.effort], modeName(chat.mode)].filter(Boolean).join(' · ');
  return html`<div class="chat">
    <header class="bar"><a class="round" href="#/chats" aria-label="Back to chats"><${Icon} name="back" /></a>
      <div class="grow"><h1>${chat.title}</h1><small>${AGENTS[chat.agent]} in ${projectName(chat.cwd)} on ${l.name}${l.state === 'ready' ? '' : ` (${LAPTOP_STATE[l.state].toLowerCase()})`}</small></div>
      ${l.has('voice') && canTalk() && html`<a class="round" href=${`#/talk/${l.id}/chat/${cid}`} aria-label=${`Talk with ${AGENTS[chat.agent]}`}><${Icon} name="mic" /></a>`}
      <button type="button" class="round" aria-label="Chat options" onClick=${() => setMenu('menu')}><${Icon} name="more" /></button></header>
    ${l.has('settings') && html`<button type="button" class="settings-chip" onClick=${() => setMenu('settings')}>${settings}<${Icon} name="chevron" size="14" /></button>`}
    <div class="stream" ref=${scroll} onScroll=${(e) => { const s = e.target; stick.current = s.scrollHeight - s.scrollTop - s.clientHeight < 60; }}><div>
      ${groupSteps(items).map((it) => (it.kind === 'user' ? html`<div class="mine reply" key=${it.id}>${markdown(it.text, paths)}</div>`
        : it.kind === 'agent' ? html`<div class="reply" key=${it.id}>${markdown(it.text, paths)}</div>`
        : it.kind === 'media' ? html`<div class="reply" key=${it.id}><${FileRef} l=${l} p=${it.path} label=${it.path} block open=${setView} /></div>`
        : it.kind === 'steps' ? html`<${Steps} key=${it.id} steps=${it.steps} view=${setView} />`
        : it.kind === 'request' ? html`<${Request} key=${it.id} l=${l} chat=${chat} item=${it} />`
        : html`<p key=${it.id} class=${it.bad ? 'note bad' : 'note'}>${it.text}</p>`))}
      ${chat.status === 'working' && html`<p class="busy" role="status">${AGENTS[chat.agent]} is working</p>`}
      ${!items.length && !busy && html`<p class="empty">Tell ${AGENTS[chat.agent]} what to do in ${projectName(chat.cwd)}.</p>`}</div></div>
    ${elsewhere && html`<p class="note elsewhere">This chat changed on the laptop ${ago(change.changedAt) === 'now' ? 'just now' : `${ago(change.changedAt)} ago`}. What you send here goes into the same chat.</p>`}
    <form class="compose" onSubmit=${(e) => { e.preventDefault(); send(); }}>${error && html`<p class="error" role="alert">${error}</p>`}
      ${files.length > 0 && html`<div class="attached">${files.map((f) => html`<span key=${f.key} class=${f.done ? 'chip' : 'chip busy'}>${f.name}${f.done ? '' : ` ${Math.round(f.part * 100)}%`}
        <button type="button" aria-label=${`Remove ${f.name}`} onClick=${() => setFiles(files.filter((x) => x.key !== f.key))}><${Icon} name="close" size="14" /></button></span>`)}</div>`}
      ${l.has('upload') && html`<button type="button" class="go quiet" aria-label="Attach a photo or file" onClick=${() => picker.current.click()}><${Icon} name="attach" /></button>
        <input ref=${picker} type="file" multiple hidden onChange=${(e) => { attach([...e.target.files]); e.target.value = ''; }} />`}
      <${Mic} value=${text} onText=${type} />
      <textarea ref=${box} rows="1" aria-label="Message" placeholder=${busy ? 'Add something' : 'Message'} value=${text} onInput=${(e) => type(e.target.value)}
        onKeyDown=${(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send(); }}></textarea>
      ${busy && !text.trim() && !files.length ? html`<${Act} class="go stop" label="Stop" run=${() => l.call('chat.stop', { id: cid })}><${Icon} name="stop" /><//>`
        : html`<button class="go" aria-label="Send" disabled=${(!text.trim() && !files.some((f) => f.done)) || uploading}><${Icon} name="send" /></button>`}</form>
    ${menu === 'menu' && html`<${ChatMenu} l=${l} chat=${chat} onClose=${() => setMenu(null)} settings=${() => setMenu('settings')} files=${() => setMenu('files')} />`}
    ${menu === 'settings' && html`<${Settings} l=${l} chat=${chat} onClose=${() => setMenu(null)} />`}
    ${menu === 'files' && html`<${Files} l=${l} start=${chat.cwd} onClose=${() => setMenu(null)} />`}
    ${view && html`<${FileView} l=${l} path=${view} onClose=${() => setView(null)} />`}</div>`;
}

function ChatMenu({ l, chat, onClose, settings, files }) {
  const [title, setTitle] = useState(chat.title);
  const [apps, setApps] = useState([]);
  useEffect(() => { if (l.has('apps')) l.call('apps.list').then(setApps, () => {}); }, []);
  const desktop = chat.agent !== 'gemini' && !!chat.nativeId;
  const here = noFolder(chat.cwd) ? 'its folder' : folderName(chat.cwd);
  return html`<${Sheet} title="Chat options" onClose=${onClose}>
    <label class="field"><span class="label">Name</span><input class="input" value=${title} onInput=${(e) => setTitle(e.target.value)} /></label>
    ${title.trim() && title !== chat.title && html`<${Act} run=${async () => { await l.call('chat.rename', { id: chat.id, title }); onClose(); }}>Save name${desktop ? ' (the desktop app shows it too)' : ''}<//>`}
    ${l.has('settings') ? html`<button type="button" class="btn wide" onClick=${settings}>Model, effort and permissions</button>`
      : html`<${Choice} legend="What it may do" options=${MODES.filter((m) => ['ask', 'edits', 'plan'].includes(m.value))} value=${chat.mode} onChange=${(mode) => l.call('chat.mode', { id: chat.id, mode })} />`}
    ${l.has('files') && html`<button type="button" class="btn wide" onClick=${files}><${Icon} name="file" size="18" />Files in ${here}</button>`}
    <${Act} class="btn wide" run=${() => openTerminal(l, chat.cwd)}>Open a terminal in ${here}<//>
    ${apps.filter((a) => a.folder && a.id !== 'terminal').map((a) => html`<${Act} key=${a.id} class="btn wide" run=${() => l.call('apps.open', { id: a.id, action: 'folder', folder: chat.cwd })}>Open ${here} in ${a.name} on the laptop<//>`)}
    ${apps.filter((a) => a.cli && a.id === chat.agent).map((a) => html`<${Act} key=${`cli ${a.id}`} class="btn wide" run=${() => l.call('apps.open', { id: a.id, action: 'cli', folder: chat.cwd })}>Start ${a.name} in a terminal on the laptop<//>`)}
    <${Danger} label=${desktop ? 'Remove from Agent Deck' : 'Delete chat'} confirm=${desktop ? 'Remove' : 'Delete chat'}
      warning=${desktop ? `This only takes it off the phone. The chat stays in the ${AGENTS[chat.agent]} app on the laptop.` : 'This deletes the chat from Agent Deck. Files the agent changed stay as they are.'}
      run=${async () => { await l.call('chat.remove', { id: chat.id }); go('/chats'); }} /><//>`;
}

// Model, effort and what the agent may do, for one chat, and optionally for every new chat with that agent.
function Settings({ l, chat, onClose }) {
  const [models, setModels] = useState(l.models?.[chat.agent] || null);
  const [error, setError] = useState('');
  const [asDefault, setAsDefault] = useState(false);
  const [pick, setPick] = useState({ model: chat.model ?? null, effort: chat.effort ?? null, mode: chat.mode });
  useEffect(() => {
    if (chat.agent === 'gemini') return;
    l.call('models', { agent: chat.agent }).then((m) => { l.models = { ...l.models, [chat.agent]: m }; setModels(m); }, (e) => setError(e.message));
  }, []);
  const model = models?.find((m) => m.value === pick.model) || models?.find((m) => m.isDefault) || null;
  const efforts = model?.efforts?.length ? model.efforts : chat.agent === 'gemini' ? [] : Object.keys(EFFORTS);
  const modes = chat.agent === 'codex' ? MODES.filter((m) => m.value !== 'edits') : MODES;
  const save = async () => {
    await l.call('chat.settings', { id: chat.id, ...pick, effort: efforts.includes(pick.effort) ? pick.effort : null, asDefault });
    onClose();
  };
  const busy = chat.status === 'working' || chat.status === 'waiting';
  return html`<${Sheet} title="Model and permissions" onClose=${onClose}>
    ${error && html`<p class="error" role="alert">${error}</p>`}
    ${chat.agent !== 'gemini' && (models ? html`<${Choice} legend="Model" options=${[{ value: null, label: 'Default', note: "The model set in the app on the laptop." }, ...models.map((m) => ({ value: m.value, label: m.label, note: m.note }))]}
        value=${pick.model} onChange=${(v) => setPick({ ...pick, model: v })} />` : !error && html`<p class="busy" role="status">Asking the laptop which models it has</p>`)}
    ${efforts.length > 0 && html`<${Choice} legend="Effort" options=${[{ value: null, label: 'Default' }, ...efforts.map((e) => ({ value: e, label: EFFORTS[e] || e }))]}
      value=${efforts.includes(pick.effort) ? pick.effort : null} onChange=${(v) => setPick({ ...pick, effort: v })} />`}
    <${Choice} legend="What it may do" options=${modes} value=${pick.mode} onChange=${(v) => setPick({ ...pick, mode: v })} />
    <label class="check"><input type="checkbox" checked=${asDefault} onChange=${(e) => setAsDefault(e.target.checked)} /><span>Use these for new ${AGENTS[chat.agent]} chats</span></label>
    ${busy && chat.agent === 'claude' && html`<p class="hint">A new effort applies from your next message.</p>`}
    <${Act} class="btn main wide" run=${save}>Save<//><//>`;
}

/* ---------- Tasks ---------- */
const LANES = [['todo', 'To do'], ['doing', 'Working'], ['review', 'Check'], ['done', 'Done']];
const NONE = {
  todo: 'Nothing to do yet. Add a task and start it whenever you like.', doing: 'No agent is working on a task.',
  review: 'Nothing to check. Finished tasks land here first.', done: 'Tasks you mark as done show up here.',
};
function TaskRow({ l, x: t, many }) {
  const [open, setOpen] = useState(false);
  const set = (status) => async () => { await l.call('task.edit', { id: t.id, status }); setOpen(false); };
  const chat = l.chats.find((c) => c.id === t.chatId);
  return html`<li><button type="button" class="item" onClick=${() => setOpen(true)}><${Badge} agent=${t.agent} />
      <span class="grow"><b>${t.title}</b><small>${AGENTS[t.agent]} in ${folderName(t.cwd)}${many ? ` on ${l.name}` : ''}</small></span><span class="side"><small>${ago(t.updatedAt)}</small></span></button>
    ${open && html`<${Sheet} title=${t.title} onClose=${() => setOpen(false)}>
      ${t.notes && html`<p class="notes">${t.notes}</p>`}<p class="hint">${AGENTS[t.agent]} in ${t.cwd} on ${l.name}</p>
      ${t.status === 'todo' && html`<${Act} class="btn main wide" run=${async () => { const r = await l.call('task.start', { id: t.id }); go(`/chat/${l.id}/${r.chatId}`); }}>Start now<//>`}
      ${chat && html`<a class="btn main wide" href=${`#/chat/${l.id}/${chat.id}`}>Open the chat</a>`}
      ${t.status === 'review' && html`<${Act} class="btn wide" run=${set('done')}>Mark as done<//>`}
      ${t.status === 'done' && html`<${Act} class="btn wide" run=${set('review')}>Not done yet<//>`}
      <${Danger} label="Delete task" confirm="Delete task" warning="This deletes the task. Its chat stays." run=${() => l.call('task.remove', { id: t.id })} /><//>`}</li>`;
}
function Tasks({ list, add }) {
  const tasks = all(list, 'tasks');
  const count = (s) => tasks.filter(({ x }) => x.status === s).length;
  const [lane, setLane] = useState(() => (count('review') ? 'review' : count('doing') ? 'doing' : 'todo'));
  const shown = tasks.filter(({ x }) => x.status === lane).sort(newest);
  return html`<main class="page"><header class="top"><h1>Tasks</h1><button type="button" class="btn main small" onClick=${() => add('task')}>New task</button></header>
    <div class="lanes" role="group" aria-label="Show">${LANES.map(([id, name]) => html`<button type="button" key=${id} aria-pressed=${id === lane} onClick=${() => setLane(id)}><b class="num">${count(id)}</b>${name}</button>`)}</div>
    ${shown.length ? html`<ul class="list">${shown.map((t) => html`<${TaskRow} key=${t.x.id} ...${t} many=${list.length > 1} />`)}</ul>` : html`<p class="empty">${NONE[lane]}</p>`}</main>`;
}

/* ---------- New chat, new task, earlier chats ---------- */
function Create({ kind, list, onClose }) {
  const ready = list.filter((l) => l.state === 'ready');
  const last = JSON.parse(localStorage.getItem('agent-deck.last') || '{}');
  const [id, setId] = useState(ready.some((l) => l.id === last.id) ? last.id : ready[0]?.id);
  const [agentPick, setAgent] = useState(last.agent);
  const [cwds, setCwds] = useState({ [last.id]: last.cwd });
  const [modePick, setMode] = useState(null);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const task = kind === 'task';
  const heading = task ? 'New task' : 'New chat';
  const l = ready.find((x) => x.id === id);
  if (!l) return html`<${Sheet} title=${heading} onClose=${onClose}><p>No laptop is online and unlocked right now.</p><//>`;
  const usable = l.agents.filter((a) => a.installed);
  const agent = usable.some((a) => a.id === agentPick) ? agentPick : usable[0]?.id;
  const cwd = cwds[id];
  const mode = modePick || l.defaults?.[agent]?.mode || (l.has('settings') ? 'auto' : 'ask');
  const modes = !l.has('settings') ? MODES.filter((m) => ['ask', 'edits', 'plan'].includes(m.value)) : agent === 'codex' ? MODES.filter((m) => m.value !== 'edits') : MODES;
  const submit = async (start) => {
    const setup = { agent, cwd, mode };
    localStorage.setItem('agent-deck.last', JSON.stringify({ id, agent, cwd }));
    let chatId;
    if (task) {
      const t = await l.call('task.add', { ...setup, title, notes: text });
      if (start) chatId = (await l.call('task.start', { id: t.id })).chatId;
    } else {
      const c = await l.call('chat.create', setup);
      l.put('chats', c);
      await l.call('chat.send', { id: c.id, text });
      chatId = c.id;
    }
    onClose();
    go(chatId ? `/chat/${id}/${chatId}` : '/tasks');
  };
  const missing = !cwd || !agent || !(task ? title : text).trim();
  return html`<${Sheet} title=${heading} onClose=${onClose}>
    ${task && html`<label class="field"><span class="label">Task</span><input class="input" value=${title} placeholder="Fix the login error" onInput=${(e) => setTitle(e.target.value)} /></label>`}
    <label class="field"><span class="label">${task ? 'Details (optional)' : 'What should it do?'}</span><textarea class="input" rows="3" value=${text} onInput=${(e) => setText(e.target.value)}></textarea></label>
    ${ready.length > 1 && html`<${Choice} legend="Laptop" options=${ready.map((x) => ({ value: x.id, label: x.name }))} value=${id} onChange=${setId} />`}
    <${Choice} legend="Agent" options=${l.agents.map((a) => ({ value: a.id, label: a.installed ? a.name : `${a.name} (not installed)`, disabled: !a.installed }))} value=${agent} onChange=${setAgent} />
    <${FolderPicker} key=${id} laptop=${l} value=${cwd} onChange=${(p) => setCwds({ ...cwds, [id]: p })} />
    <${Choice} legend="What it may do" options=${modes} value=${mode} onChange=${setMode} />
    <div class="row">${task
      ? html`<${Act} class="btn main" disabled=${missing} run=${() => submit(false)}>Add task<//><${Act} disabled=${missing} run=${() => submit(true)}>Add and start<//>`
      : html`<${Act} class="btn main wide" disabled=${missing} run=${() => submit(true)}>Start chat<//>`}</div><//>`;
}

/* ---------- Laptops ---------- */
const gb = (n) => `${Math.round(n / 1e9)} GB`;
async function openTerminal(l, cwd) {
  const t = await l.call('term.open', { cwd, cols: 60, rows: 24 });
  l.put('terminals', t);
  go(`/term/${l.id}/${t.id}`);
}

function CpuChart({ data }) {
  const [at, setAt] = useState(null);
  if (data.length < 2) return html`<p class="hint">The CPU chart fills in over the next few minutes.</p>`;
  const X = (i) => (i / (data.length - 1)) * 300;
  const Y = (v) => 78 - v * 0.76;
  const i = Math.min(at ?? data.length - 1, data.length - 1);
  const back = Math.round(((data.length - 1 - i) * 10) / 60);
  const move = (e) => {
    const b = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(data.length - 1, Math.round(((e.clientX - b.left) / b.width) * (data.length - 1)))));
  };
  return html`<figure class="cpu"><figcaption>CPU <b class="num">${data[i]}%</b> <small>${back ? `${back} min ago` : 'now'}</small></figcaption>
    <svg viewBox="0 0 300 80" preserveAspectRatio="none" role="img" aria-label=${`CPU use over the last ${Math.ceil(data.length / 6)} minutes, now ${data.at(-1)}%`}
      onPointerMove=${move} onPointerDown=${move} onPointerLeave=${() => setAt(null)}>
      <path class="grid" d="M0 2H300M0 40H300M0 78H300" /><path class="line" d=${`M${data.map((v, n) => `${X(n)} ${Y(v)}`).join('L')}`} /><path class="cross" d=${`M${X(i)} 0V80`} /></svg></figure>`;
}

function Power({ l }) {
  const [step, setStep] = useState(null);
  const act = (action) => l.call('power', { action });
  if (!step) {
    return html`<div class="row three"><${Act} run=${() => act('lock')}>Lock screen<//><button type="button" class="btn" onClick=${() => setStep('sleep')}>Sleep</button><button type="button" class="btn" onClick=${() => setStep('restart')}>Restart</button></div>`;
  }
  return html`<div class="card"><p>${{
    sleep: "Sleep pauses every agent, and you can't wake the laptop from here.",
    restart: 'Restart closes everything after 30 seconds. Unsaved work on the laptop is lost.',
    restarting: 'Restarting in 30 seconds.',
  }[step]}</p><div class="row">${step === 'restarting'
    ? html`<${Act} run=${async () => { await act('cancel-restart'); setStep(null); }}>Cancel restart<//>`
    : html`<${Act} class="btn danger" key=${step} run=${async () => { await act(step); setStep(step === 'restart' ? 'restarting' : null); }}>${step === 'sleep' ? 'Sleep now' : 'Restart'}<//>
      <button type="button" class="btn" onClick=${() => setStep(null)}>Keep it on</button>`}</div></div>`;
}

function WhatsApp({ l }) {
  const [key, setKey] = useState('');
  const { state, problem } = l.whatsapp;
  const turn = (on) => l.call('whatsapp.turn', { on });
  return html`<section><h2>WhatsApp</h2>
    ${problem && html`<p class="error" role="alert">${problem}</p>`}
    ${state === 'none' && html`<p class="hint">Get the agents' questions and replies on WhatsApp too, and answer them there. They pass through Meta's service, which can read them. A reply there can approve an agent's step without your PIN.</p>
      <ol class="steps"><li>In WhatsApp, open Settings, then Agents, and add an agent for this laptop.</li><li>Open its chat info, copy the API key and paste it here.</li></ol>
      <label class="field"><span class="label">API key</span><input class="input" type="password" autocomplete="off" value=${key} onInput=${(e) => setKey(e.target.value)} /></label>
      <${Act} class="btn wide" disabled=${!key.trim()} run=${async () => { await l.call('whatsapp.connect', { key }); setKey(''); }}>Connect WhatsApp<//>`}
    ${state === 'link' && html`<p>Now send your new agent any message in WhatsApp, such as "hi". It answers when it's connected.</p>`}
    ${state === 'on' && html`<p class="hint">Messages also go to WhatsApp. Swipe right on one there to reply to it.</p><${Act} class="btn wide" run=${() => turn(false)}>Turn off WhatsApp<//>`}
    ${state === 'off' && html`<${Act} class="btn wide" run=${() => turn(true)}>Turn on WhatsApp<//>`}
    ${['link', 'off'].includes(state) && html`<${Act} class="btn quiet wide" run=${() => l.call('whatsapp.forget')}>Remove the key<//>`}</section>`;
}

function Apps({ l }) {
  const [apps, setApps] = useState(null);
  useEffect(() => { l.call('apps.list').then(setApps, () => setApps([])); }, []);
  if (!apps?.length) return null;
  return html`<section><h2>Apps on this laptop</h2><div class="apps">${apps.map((a) => html`<${Act} key=${a.id} class="btn" run=${() => l.call('apps.open', { id: a.id })}><${Icon} name="apps" size="18" />${a.name}<//>`)}</div>
    <p class="hint">They open on the laptop's screen. To open a project in one, use a chat's options.</p></section>`;
}
// The apps open on the laptop, like Task Manager: biggest first. It looks again every 10 seconds while you watch.
const memory = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : `${Math.round(n / 1048576)} MB`);
function RunningApps({ l }) {
  const [apps, setApps] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const [ending, setEnding] = useState(null);
  const look = () => l.call('running.list').then((a) => { setApps(a); setError(''); }, (e) => setError(e.message));
  useEffect(() => {
    look();
    const t = setInterval(() => { if (document.visibilityState === 'visible' && (!APP || APP.isShown?.() !== false)) look(); }, 10_000);
    return () => clearInterval(t);
  }, [l]);
  const act = async (a, how) => { await l.call('running.close', { id: a.id, key: a.key, how }); setOpen(null); setEnding(null); setTimeout(look, 1500); };
  return html`<section><h2>Open apps${apps?.length ? html` <small class="num">${apps.length}</small>` : ''}</h2>
    ${error && html`<p class="error" role="alert">${error}</p>`}
    ${!apps && !error && html`<p class="busy" role="status">Looking at the laptop</p>`}
    ${apps && !apps.length && html`<p class="hint">No app has a window open.</p>`}
    ${apps?.length > 0 && html`<ul class="list running">${apps.map((a) => html`<li key=${a.key}>
      <button type="button" class="item" aria-expanded=${open === a.key} onClick=${() => { setOpen(open === a.key ? null : a.key); setEnding(null); }}>
        <span class="grow"><b>${a.name}</b><small>${a.windows > 1 ? `${a.windows} windows · ` : ''}${a.title}</small></span>
        <span class="side"><small class="num">${memory(a.memory)}</small><small class="num">${a.cpu == null ? '' : `${a.cpu}% CPU`}</small></span></button>
      ${open === a.key && html`<div class="running-acts">${a.self ? html`<p class="hint">This is Agent Deck itself.</p>`
        : ending === a.key ? html`<p>End ${a.name} now? Anything unsaved in it is lost.</p>
            <div class="row"><${Act} class="btn danger" run=${() => act(a, 'end')}>End task<//><button type="button" class="btn" onClick=${() => setEnding(null)}>Keep it</button></div>`
        : html`<div class="row"><${Act} class="btn" run=${() => act(a, 'close')}>Close<//>
            ${!a.windowsPart && html`<button type="button" class="btn danger" onClick=${() => setEnding(a.key)}>End task…</button>`}</div>`}</div>`}</li>`)}</ul>
      <p class="hint">Close asks an app to close, like clicking its X: it may ask on the laptop's screen to save first. End task stops it at once.</p>`}</section>`;
}
function Alerts({ l, push, setPushNow }) {
  return html`<section><h2>Notifications</h2>${pushSupported()
    ? html`<${Act} class="btn wide" run=${async () => { await setPush(l, !push); setPushNow(!push); }}>${push ? 'Turn off agent notifications' : 'Notify me when an agent needs me'}<//>`
    : html`<p class="hint">On iPhone, add Agent Deck to your home screen and open it from there to get notifications.</p>`}
    ${(RELAY || l.has('alerts')) && html`<${Act} class="btn wide" run=${() => l.setOnline(!l.online)}>${l.online ? "Stop telling me when it's on" : 'Tell me when this laptop turns on'}<//>
      ${l.online && html`<p class="hint">${APP ? 'The app tells you' : 'You get a notification while Agent Deck is open'}${l.whatsapp?.state === 'on' ? ', and so does WhatsApp' : ''}.</p>`}`}</section>`;
}
function Calls({ l }) {
  if (!l.has('calls')) return null;
  const how = APP?.bellRooms ? 'Your phone rings like a call for up to a minute, even when the app is closed.'
    : APP?.ring ? 'Your phone rings like a call, for up to a minute.'
    : APP ? 'Update the Android app to have it ring like a call. Until then you get a notification.'
      : "You get a notification, and this page rings while it's open.";
  return html`<section><h2>Calls</h2>
    <label class="check"><input type="checkbox" checked=${l.calls.on} onChange=${(e) => l.call('calls.set', { on: e.target.checked }).then((r) => { l.calls = r; })} />Let Claude call me when it really needs me</label>
    <p class="hint">${how}${l.whatsapp?.state === 'on' ? ' WhatsApp gets a message too.' : ''} You can also tell Claude "call me when it's done". It calls at most once every 3 minutes from a chat, and 6 times an hour.</p>
    ${l.calls.on && html`<${Act} class="btn wide" run=${() => l.call('calls.test')}><${Icon} name="phone" size="18" />Ring my phone now, as a test<//>`}
    ${l.calls.on && html`<${RingSetup} />`}</section>`;
}
// What still keeps a call from ringing, or from showing its screen, while the app is closed: each with the way to its setting.
function RingSetup() {
  if (!APP?.callSetup) return null;
  let s = {};
  try { s = JSON.parse(APP.callSetup()); } catch { /* an older app */ }
  const open = (which) => APP.openSetup(which);
  const missing = [
    s.notifications === false && ['notifications', 'Allow notifications', 'Calls arrive as a notification.'],
    s.battery === false && ['battery', 'Let Agent Deck run in the background', 'Choose Allow, so the phone keeps it listening while it sleeps.'],
    s.fullScreen === false && ['fullScreen', 'Allow the call screen', 'Turn on full screen notifications, so a call opens like a phone call.'],
  ].filter(Boolean);
  if (!missing.length && !s.xiaomi) return null;
  return html`<div class="ring-setup"><h3>So calls ring with the app closed</h3>
    ${missing.map(([which, label, hint]) => html`<button key=${which} class="btn wide" onClick=${() => open(which)}>${label}</button><p class="hint">${hint}</p>`)}
    ${s.xiaomi && html`<p class="hint">Xiaomi phones stop apps in the background unless you allow them. In Agent Deck's settings: turn on <b>Autostart</b>, set <b>Battery saver</b> to <b>No restrictions</b>, and under <b>Other permissions</b> allow <b>Show on Lock screen</b> and <b>Display pop-up windows while running in the background</b>.</p>
      <div class="row"><button class="btn" onClick=${() => open('autostart')}>Autostart</button><button class="btn" onClick=${() => open('xiaomi')}>Other permissions</button><button class="btn" onClick=${() => open('app')}>App settings</button></div>`}</div>`;
}
function Texting({ l }) {
  if (!l.has('texts')) return null;
  return html`<section><h2>Texts from Claude</h2>
    <label class="check"><input type="checkbox" checked=${l.texting.on} onChange=${(e) => l.call('texting.set', { on: e.target.checked }).then((r) => { l.texting = r; }, (err) => { e.target.checked = !e.target.checked; alert(err.message); })} />Let every Claude session on this laptop text me</label>
    <p class="hint">Even sessions you started on the laptop, in the terminal or the desktop app, can message you, ask you something and hear your answer. They show on Home${l.whatsapp?.state === 'on' ? ', and on WhatsApp' : ''}. A session that's already open picks this up when it restarts.</p></section>`;
}
function CallScreen({ l, c }) {
  return html`<main class="calling" role="alertdialog" aria-labelledby="calling-who" aria-describedby="calling-why">
    <header class="caller"><span class="avatar" aria-hidden="true">${c.agent[0]}</span>
      <h1 id="calling-who">${c.agent}</h1><p class="where">${c.chat ? `${c.chat} · ` : ''}${l.name}</p>
      <p class="why" id="calling-why">${c.reason}</p></header>
    <div class="spacer"></div>
    <div class="picks">
      <button type="button" onClick=${() => answerCall(l, c, false)}><span class="hangup"><${Icon} name="phone" size="32" /></span>Decline</button>
      <button type="button" onClick=${() => answerCall(l, c, true)}><span class="pick answer"><${Icon} name="phone" size="32" /></span>Answer</button></div></main>`;
}
function Fingerprint({ l }) {
  if (!bioReady() || !l.has('bio')) return null;
  return html`<section><h2>Fingerprint</h2>${l.bio
    ? html`<p class="hint">You can unlock this laptop with your fingerprint.</p><${Act} class="btn wide" run=${() => bioForget(l)}>Use the PIN only<//>`
    : html`<${Act} class="btn wide" run=${() => bioRemember([l])}><${Icon} name="finger" size="18" />Unlock with my fingerprint<//>`}</section>`;
}
function LaptopPage({ l }) {
  const [phones, setPhones] = useState([]);
  const [push, setPushState] = useState(false);
  const ready = l?.state === 'ready';
  const reload = () => l.call('phones').then(setPhones, () => {});
  useEffect(() => { if (ready) { reload(); pushOn(l).then(setPushState, () => {}); } }, [l, ready]);
  const back = html`<a class="back" href="#/laptops"><${Icon} name="back" />Laptops</a>`;
  if (!l) return html`<main class="page">${back}<p class="empty">This laptop was removed.</p></main>`;
  const s = l.status;
  const remove = () => {
    const me = phones.find((p) => p.me);
    if (ready && me) l.call('phones.remove', { id: me.id }).catch(() => {});
    l.forget();
    go('/laptops');
  };
  return html`<main class="page">${back}<header class="top"><h1>${l.name}</h1><span class=${`state ${l.state}`}>${LAPTOP_STATE[l.state]}</span></header>
    ${l.state === 'locked' && html`<${Pin} l=${l} />`}
    ${l.state === 'offline' && html`<p class="hint">It may be asleep, off, or not online. This updates by itself when it's back.</p>
      ${RELAY && html`<${Act} class="btn wide" run=${() => l.setOnline(!l.online)}>${l.online ? "Stop telling me when it's on" : 'Tell me when it turns on'}<//>`}`}
    ${l.state === 'unpaired' && html`<p class="hint">This phone was removed on the laptop. Remove it here, then pair it again.</p>`}
    ${ready && s && html`<section class="card"><${CpuChart} data=${s.cpuHistory} />
        <div class="meters"><${Meter} label="Memory" value=${(100 * s.memory.used) / s.memory.total} text=${`${gb(s.memory.total - s.memory.used)} free`} />
          ${s.disk && html`<${Meter} label="Disk" value=${(100 * s.disk.used) / s.disk.total} text=${`${gb(s.disk.total - s.disk.used)} free`} />`}
          ${s.battery && html`<${Meter} label=${s.battery.charging ? 'Charging' : 'Battery'} value=${s.battery.percent} low />`}</div>
        <p class="hint">${s.os}, on for ${s.uptime > 172800 ? `${Math.floor(s.uptime / 86400)} days` : plural(Math.max(1, Math.floor(s.uptime / 3600)), 'hour')}</p></section>
      <section><h2>Terminals</h2>
        ${l.terminals.length > 0 && html`<ul class="list">${l.terminals.map((t) => html`<li key=${t.id}><a class="item" href=${`#/term/${l.id}/${t.id}`}><${Icon} name="terminal" /><span class="grow"><b>${t.title}</b><small>${t.cwd}</small></span></a></li>`)}</ul>`}
        <${Act} class="btn wide" run=${() => openTerminal(l)}>Open a terminal<//></section>
      ${s.power && html`<section><h2>Power</h2><${Power} l=${l} /></section>`}
      ${l.has('apps') && html`<${Apps} l=${l} />`}
      ${l.has('running') && html`<${RunningApps} l=${l} />`}
      <${Alerts} l=${l} push=${push} setPushNow=${setPushState} />
      <${Calls} l=${l} />
      <${Texting} l=${l} />
      <${Fingerprint} l=${l} />
      ${l.whatsapp && html`<${WhatsApp} l=${l} />`}
      <${Version} l=${l} />
      <section><h2>Paired phones</h2><ul class="list">${phones.map((p) => html`<li key=${p.id} class="item"><span class="grow"><b>${p.name}</b><small>${p.me ? 'This phone' : `Added ${new Date(p.added).toLocaleDateString()}`}</small></span>
        ${!p.me && html`<${Act} class="btn small" run=${async () => { await l.call('phones.remove', { id: p.id }); await reload(); }}>Remove<//>`}</li>`)}</ul>
        <${Act} class="btn wide" run=${async () => { await l.call('lock'); l.onEvent('locked'); }}>Lock Agent Deck now<//></section>`}
    <${Danger} label="Remove this laptop from the phone" confirm="Remove laptop" warning="You'll need a new pairing code to add it again." run=${remove} /></main>`;
}

function Laptops({ list, add }) {
  const relay = useRelayList(list);
  return html`<main class="page"><header class="top"><h1>Laptops</h1><button type="button" class="btn main small" onClick=${() => add('pair')}>Add laptop</button></header>
    ${list.map((l) => html`<${LaptopCard} key=${l.id} l=${l} />`)}
    <${JoinRequests} relay=${relay} />
    <${RelayLaptops} relay=${relay} /></main>`;
}

/* ---------- Terminal ---------- */
const KEYS = [['Esc', '\x1b'], ['Tab', '\t'], ['Ctrl', null], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'], ['Ctrl C', '\x03'], ['|', '|'], ['/', '/'], ['-', '-'], ['~', '~']];
function Terminal({ l, id }) {
  const box = useRef(), term = useRef(), ctrl = useRef(false);
  const [held, setHeld] = useState(false);
  const [gone, setGone] = useState('');
  const write = (data) => l.call('term.write', { id, data }).catch((e) => setGone(e.message));
  const hold = (on) => { ctrl.current = on; setHeld(on); };
  useEffect(() => {
    if (l?.state !== 'ready') return undefined;
    let off = () => {}, live = true;
    (async () => {
      const [{ Terminal: X }, { FitAddon }] = await Promise.all([import('/vendor/xterm.mjs'), import('/vendor/fit.mjs'), document.fonts.load('13px "JetBrains Mono"')]);
      if (!live) return;
      const t = new X({ fontFamily: '"JetBrains Mono", monospace', fontSize: 13, cursorBlink: true, scrollback: 3000, theme: { background: '#0b100e', foreground: '#dfe7e3', cursor: '#56c596', brightBlack: '#8b9993' } });
      term.current = t;
      const fit = new FitAddon();
      t.loadAddon(fit);
      t.open(box.current);
      const resize = () => { fit.fit(); l.call('term.resize', { id, cols: t.cols, rows: t.rows }).catch(() => {}); };
      const watch = new ResizeObserver(resize);
      let shown = false; // output that arrives before this is already in the saved text below
      const on = (ev, d) => { if (d.id !== id) return; if (ev === 'term.gone') setGone('This terminal has closed.'); else if (shown) t.write(d.data); };
      l.termListeners.add(on);
      off = () => { l.termListeners.delete(on); watch.disconnect(); t.dispose(); };
      t.onData((d) => {
        if (ctrl.current && /^[a-z]$/i.test(d)) { hold(false); write(String.fromCharCode(d.toUpperCase().charCodeAt(0) - 64)); }
        else if (shown) write(d);
      });
      fit.fit();
      try {
        const r = await l.call('term.read', { id });
        t.write(r.buffer, () => { shown = true; });
        watch.observe(box.current);
        t.focus();
      } catch (e) { setGone(e.message); }
    })();
    return () => { live = false; off(); };
  }, [l, id, l?.state]);
  return html`<div class="term"><header class="bar"><a class="round" href=${`#/laptop/${l?.id}`} aria-label="Back to the laptop"><${Icon} name="back" /></a>
      <div class="grow"><h1>Terminal</h1><small>${l?.name}</small></div>${!gone && html`<${Act} class="btn small" run=${async () => { await l.call('term.close', { id }); go(`/laptop/${l.id}`); }}>Close<//>`}</header>
    ${gone && html`<p class="note">${gone}</p>`}<div class="screen" ref=${box}></div>
    <div class="keys">${KEYS.map(([name, seq]) => html`<button type="button" key=${name} aria-pressed=${seq === null ? held : undefined} onPointerDown=${(e) => e.preventDefault()}
      onClick=${() => { if (seq === null) hold(!held); else write(seq); term.current?.focus(); }}>${name}</button>`)}</div></div>`;
}

/* ---------- Pairing and PIN ---------- */
const THIS_PHONE = /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : /Android/.test(navigator.userAgent) ? 'Android phone' : 'Computer';
// Opening another QR code while the app is already open has to start over with the new code.
addEventListener('hashchange', () => { if (location.hash.startsWith('#/pair/')) location.reload(); });
const inBrowser = () => !APP && !matchMedia('(display-mode: standalone)').matches;

function AndroidApp({ skip }) {
  const link = `intent://pair#Intent;scheme=agentdeck;package=app.agentdeck;S.link=${encodeURIComponent(location.href)};end`;
  return html`<div class="form"><p><b>Get the Android app first.</b> Come back here after you install it.</p>
    <a class="btn wide" href="/agent-deck.apk">1. Download and install</a>
    <a class="btn main wide" href=${link}>2. Open the app and pair</a>
    <p class="hint">Your phone may ask you to allow installs from this browser. This app comes from your own laptop, not the Play Store.</p>
    <button type="button" class="btn quiet wide" onClick=${skip}>Use it in this browser instead</button></div>`;
}

function PairForm({ first, onDone }) {
  const [browser, setBrowser] = useState(false);
  const [code, setCode] = useState(() => (location.hash.match(/^#\/pair\/(\w+)/)?.[1] || '').replace(/(.{4})(?=.)/g, '$1 ')); // filled in by the QR code
  const length = RELAY ? 12 : 8;
  // Without the relay, this page is the laptop's own, so it can only pair this laptop.
  if (!first && !RELAY) return html`<p class="hint">Other laptops join through your relay. Open Agent Deck from the relay's address to add them.</p>`;
  if (first && THIS_PHONE === 'Android phone' && inBrowser() && !browser) return html`<${AndroidApp} skip=${() => setBrowser(true)} />`;
  if (first && THIS_PHONE === 'iPhone' && inBrowser()) {
    return html`<div><p><b>Add Agent Deck to your home screen first.</b></p>
      <p>In Safari, tap Share, then Add to Home Screen. Open Agent Deck from there and pair it. iPhone keeps the two separate, so pairing here wouldn't carry over.</p></div>`;
  }
  return html`<div class="form">
    <label class="field"><span class="label">Pairing code</span><input class="input code" autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck="false" maxlength=${length * 1.25} placeholder=${RELAY ? 'XXXX XXXX XXXX' : 'XXXX XXXX'} value=${code} onInput=${(e) => setCode(e.target.value)} /></label>
    <p class="hint">On the laptop, run <code>agent-deck pair</code> to see the code.</p>
    <${Act} class="btn main wide" disabled=${code.replace(/\W/g, '').length < length}
      run=${async () => { await pairLaptop(location.origin, code, THIS_PHONE); if (/^#\/pair/.test(location.hash)) go('/'); onDone?.(); }}>Pair laptop<//></div>`;
}

let bioTried = false; // ask for the fingerprint by itself once per start, never in a loop
function Pin({ l, gate }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [remember, setRemember] = useState(true);
  const canBio = bioReady() && bioLaptops().includes(l.id);
  const offerBio = bioReady() && l.has('bio') && !bioLaptops().includes(l.id);
  const finger = async () => {
    setBusy(true);
    setError('');
    try { await bioUnlock(); } catch (x) { setError(x.message); }
    setBusy(false);
  };
  useEffect(() => { if (gate && canBio && !bioTried) { bioTried = true; finger(); } }, []);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await l.unlock(pin);
      if (offerBio && remember) await bioRemember([l]).catch((x) => setError(x.message));
    } catch (x) { setError(x.message); setPin(''); }
    setBusy(false);
  };
  return html`<form class="form" onSubmit=${submit}>
    ${canBio && html`<button type="button" class="btn main wide" disabled=${busy} onClick=${finger}><${Icon} name="finger" />Unlock with fingerprint</button>`}
    <label class="field"><span class="label">PIN for ${l.name}</span><input class="input code" type="password" inputmode="numeric" autocomplete="off" maxlength="12" value=${pin} onInput=${(e) => setPin(e.target.value.replace(/\D/g, ''))} /></label>
    ${offerBio && html`<label class="check"><input type="checkbox" checked=${remember} onChange=${(e) => setRemember(e.target.checked)} /><span>Use my fingerprint next time</span></label>`}
    ${error && html`<p class="error" role="alert">${error}</p>`}<button class=${canBio ? 'btn wide' : 'btn main wide'} disabled=${pin.length < 6 || busy}>Unlock</button></form>`;
}

/* ---------- App ---------- */
const TABS = [['', 'Home', 'home'], ['chats', 'Chats', 'chats'], ['tasks', 'Tasks', 'tasks'], ['laptops', 'Laptops', 'laptop']];
const Gate = ({ title, children }) => html`<main class="page gate"><img src="/icon-192.png" width="72" height="72" alt="" /><h1>${title}</h1>${children}</main>`;

function App() {
  const list = useStore();
  const [path, setPath] = useState(location.hash.slice(2));
  const [sheet, setSheet] = useState(() => (/^#\/pair/.test(location.hash) && list.length ? 'pair' : null));
  const close = () => setSheet(null);
  useEffect(() => {
    const f = () => { setPath(location.hash.slice(2)); scrollTo(0, 0); };
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  const ringing = list.flatMap((l) => l.ringing.map((c) => ({ l, c })))[0];
  if (ringing) return html`<${CallScreen} key=${ringing.c.id} ...${ringing} />`;
  if (!list.length) return html`<${Gate} title="Agent Deck"><p>Run the coding agents on your laptops from your phone.</p><${PairForm} first /><//>`;
  const locked = list.filter((l) => l.state === 'locked');
  if (locked.length && !list.some((l) => l.state === 'ready')) return html`<${Gate} title="Locked"><${Pin} key=${locked[0].id} l=${locked[0]} gate /><//>`;
  const [page, lid, id] = path.split('/');
  const l = laptops.get(lid);
  if (page === 'chat') return html`<${Chat} key=${id} l=${l} id=${id} />`;
  if (page === 'term') return html`<${Terminal} key=${id} l=${l} id=${id} />`;
  if (page === 'talk') { const [, , kind, who, from] = path.split('/'); return html`<${Talk} key=${`${path} ${l?.state === 'ready'}`} l=${l} kind=${kind} id=${decodeURIComponent(who || '')} from=${from} Request=${Request} />`; }
  const Page = { chats: Chats, tasks: Tasks, laptops: Laptops }[page] || Home;
  const tab = page === 'laptop' ? 'laptops' : page || '';
  const asks = all(list, 'chats').reduce((n, { x }) => n + x.asks.length, 0) + list.reduce((n, l) => n + l.texts.filter(openText).length, 0);
  return html`${page === 'laptop' ? html`<${LaptopPage} key=${lid} l=${l} />` : html`<${Page} list=${list} add=${setSheet} />`}
    <nav aria-label="Main">${TABS.map(([to, name, icon]) => html`<a key=${to} href=${`#/${to}`} aria-current=${tab === to ? 'page' : undefined}><${Icon} name=${icon} />${name}
      ${!to && asks > 0 && html`<span class="dot">${asks}<span class="sr"> waiting</span></span>`}</a>`)}</nav>
    ${(sheet === 'chat' || sheet === 'task') && html`<${Create} kind=${sheet} list=${list} onClose=${close} />`}
    ${sheet === 'pair' && html`<${Sheet} title="Add a laptop" onClose=${close}><${PairForm} onDone=${close} /><//>`}`;
}
render(h(App), document.getElementById('app'));

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js');
  navigator.serviceWorker.addEventListener('message', (e) => { if (/^#\/chat\//.test(e.data?.go || '')) go(e.data.go.slice(1)); });
}
