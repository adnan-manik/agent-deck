// Small shared pieces: icons, sheets, buttons that show progress, folder picker.
import { h } from '/vendor/preact.mjs';
import { useState, useEffect, useLayoutEffect, useRef } from '/vendor/hooks.mjs';
import htm from '/vendor/htm.mjs';
import { laptops, subscribe } from '/lib.js';

export const html = htm.bind(h);

const ICONS = {
  home: 'M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z',
  chats: 'M4 6.5A1.5 1.5 0 0 1 5.5 5h13A1.5 1.5 0 0 1 20 6.5v8a1.5 1.5 0 0 1-1.5 1.5H11l-4.5 3.5V16h-1A1.5 1.5 0 0 1 4 14.5z',
  tasks: 'M4 6.5 5.5 8 8 5.2M4 12.5 5.5 14 8 11.2M4 18.5 5.5 20 8 17.2M11.5 6.5H20M11.5 12.5H20M11.5 18.5H20',
  laptop: 'M6 5.5h12A1.5 1.5 0 0 1 19.5 7v8.5h-15V7A1.5 1.5 0 0 1 6 5.5zM2.5 18.5h19',
  back: 'M14.5 5.5 8 12l6.5 6.5',
  close: 'M6 6l12 12M18 6 6 18',
  more: 'M5 12h.5M11.75 12h.5M18.5 12h.5',
  send: 'M12 19V5.5M5.5 12 12 5.5l6.5 6.5',
  stop: 'M7.5 7.5h9v9h-9z',
  folder: 'M3.5 7A1.5 1.5 0 0 1 5 5.500h4.500l2 2.500H19a1.500 1.500 0 0 1 1.500 1.500v8A1.500 1.500 0 0 1 19 19H5a1.500 1.500 0 0 1-1.500-1.500z',
  terminal: 'M5 7.5 9.5 12 5 16.5M12 17h7',
  chevron: 'm9.5 6 6 6-6 6',
  phone: 'M6.8 3.5h2.4l1.4 4-2.1 1.4a10.5 10.5 0 0 0 6.6 6.6l1.4-2.1 4 1.4v2.4a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.8 5.7a2 2 0 0 1 2-2.2z',
  branch: 'M7 4.5v10M7 14.5a2.25 2.25 0 1 0 0 4.5 2.25 2.25 0 0 0 0-4.5zM17 5a2.25 2.25 0 1 0 0 4.5A2.25 2.25 0 0 0 17 5zM17 9.5c0 3.5-10 1.5-10 5',
  attach: 'M17.5 11.5 11.8 17.2a4 4 0 0 1-5.7-5.7l6.4-6.4a2.7 2.7 0 0 1 3.8 3.8l-6.3 6.3a1.3 1.3 0 0 1-1.9-1.9l5.7-5.7',
  file: 'M7 3.5h6.5L18 8v11.5a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1zM13.5 3.5V8H18',
  download: 'M12 4v11M7 10.5l5 5 5-5M5 19.5h14',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  play: 'M8 5.5v13l10.5-6.5z',
  video: 'M3.5 6.5h12v11h-12zM15.5 10.5l5-3v9l-5-3',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9.5h.5',
  apps: 'M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z',
  mic: 'M12 3.5a2.5 2.5 0 0 1 2.5 2.5v5.5a2.5 2.5 0 0 1-5 0V6A2.5 2.5 0 0 1 12 3.5zM6.5 11a5.5 5.5 0 0 0 11 0M12 16.5v4M9 20.5h6',
  speaker: 'M4.5 9.5h3l4.5-4v13l-4.5-4h-3zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11',
  skip: 'M6 6.5 13 12l-7 5.5zM17 6.5v11',
  muted: 'M12 3.5a2.5 2.5 0 0 1 2.5 2.5v5.5a2.5 2.5 0 0 1-5 0V6A2.5 2.5 0 0 1 12 3.5zM6.5 11a5.5 5.5 0 0 0 11 0M12 16.5v4M9 20.5h6M4 4l16 16',
  keyboard: 'M3.5 6.5h17v11h-17zM7 10h.5M10.75 10h.5M14.5 10h.5M18 10h-.5M7.5 14h9',
  finger: 'M8 19.5c1.2-2 1.8-4.300 1.8-7a2.200 2.200 0 0 1 4.400 0c0 1.600-.2 3.100-.6 4.500M12 12.500c0 3-.8 5.600-2.200 7.800M16.500 18c.5-1.800.8-3.600.8-5.500a5.300 5.300 0 0 0-10.600 0c0 1.200-.3 2.300-.8 3.200M5 8.200A8 8 0 0 1 19 8',
};
export const Icon = ({ name, size = 24 }) => html`<svg class="icon" width=${size} height=${size} viewBox="0 0 24 24" aria-hidden="true"><path d=${ICONS[name]} /></svg>`;

const ANSI = /\x1b\[[\d;?]*[A-Za-z]/g; // terminal colours

// Code, with added and removed lines marked when it is a change to a file.
export function Code({ text, title = '', class: cls }) {
  const isChange = /^@@ /m.test(text) || /\bEdit\b/.test(title);
  const mark = (line) => ({ '+': 'add', '-': 'del' })[line[0]];
  text = text.trimEnd();
  if (cls === 'out') text = text.replace(ANSI, '');
  return html`<pre tabindex="0" class=${cls}>${isChange ? text.split('\n').map((line) => h('span', { class: mark(line) }, `${line}\n`)) : text}</pre>`;
}

export function useStore() {
  const [, set] = useState(0);
  // Listen before the first paint, then draw once more: a fast laptop may already have answered.
  useLayoutEffect(() => {
    const update = () => set((n) => n + 1);
    update();
    return subscribe(update);
  }, []);
  return [...laptops.values()];
}

// A button that shows it's busy and reports a failure next to itself.
export function Act({ run, children, class: cls = 'btn', label, disabled }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const click = async () => {
    setBusy(true);
    setError('');
    try { await run(); } catch (e) { if (alive.current) setError(e.message); }
    if (alive.current) setBusy(false);
  };
  return html`<button type="button" class=${cls} aria-label=${label} disabled=${busy || disabled} aria-busy=${busy} onClick=${click}>${children}</button>
    ${error && html`<p class="error" role="alert">${error}</p>`}`;
}

// A delete button that asks once more before it acts.
export function Danger({ label, warning, confirm, run }) {
  const [sure, setSure] = useState(false);
  return sure ? html`<p>${warning}</p><${Act} class="btn danger wide" run=${run}>${confirm}<//>`
    : html`<button type="button" class="btn danger wide" onClick=${() => setSure(true)}>${label}…</button>`;
}

export function Sheet({ title, onClose, children }) {
  const ref = useRef();
  useEffect(() => { const d = ref.current; d.showModal(); return () => d.close(); }, []);
  return html`<dialog ref=${ref} class="sheet" aria-label=${title}
      onCancel=${(e) => { e.preventDefault(); onClose(); }} onClick=${(e) => e.target === ref.current && onClose()}>
    <div class="sheet-in">
      <header><h2>${title}</h2><button type="button" class="round" aria-label="Close" onClick=${onClose}><${Icon} name="close" /></button></header>
      ${children}
    </div></dialog>`;
}

export function Choice({ legend, options, value, onChange }) {
  const note = options.find((o) => o.value === value)?.note;
  return html`<fieldset class="choice"><legend>${legend}</legend>
    <div>${options.map((o) => html`<label key=${o.value} class=${o.disabled ? 'off' : ''}>
      <input type="radio" name=${legend} checked=${o.value === value} disabled=${o.disabled} onChange=${() => onChange(o.value)} /><span>${o.label}</span></label>`)}</div>
    ${note && html`<p class="hint">${note}</p>`}</fieldset>`;
}

export const MODES = [
  { value: 'auto', label: 'Auto', note: 'Gets on with safe steps by itself and only asks about risky ones.' },
  { value: 'ask', label: 'Ask first', note: 'Asks before it changes files or runs commands.' },
  { value: 'edits', label: 'Edit freely', note: 'Changes files in the folder without asking. Riskier commands still ask.' },
  { value: 'plan', label: 'Plan only', note: 'Reads and plans, but changes nothing.' },
  { value: 'full', label: 'Full access', note: 'Never asks. It can change or delete anything this laptop account can, so use it only for work you trust.' },
];
export const modeName = (v) => MODES.find((m) => m.value === v)?.label || 'Auto';
export const EFFORTS = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
// The desktop apps' scratch and temporary folders aren't projects.
export const noFolder = (p = '') => /scratch-workspaces|[\\/]AppData[\\/]Local[\\/]Temp(?:[\\/]|$)|^\/tmp(?:\/|$)/i.test(p);
export const projectName = (p) => (noFolder(p) ? 'No folder' : folderName(p));
export const AGENTS = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };
export const folderName = (p = '') => p.split(/[\\/]/).filter(Boolean).pop() || p;

export function ago(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  if (s < 6 * 86400) return new Date(t).toLocaleDateString(undefined, { weekday: 'short' });
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function FolderPicker({ laptop, value, onChange }) {
  const [at, setAt] = useState(null);
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(!value);
  useEffect(() => {
    let live = true;
    setError('');
    laptop.call('folders', { path: at }).then((r) => { if (live) setList(r); }, (e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [laptop.id, at]);
  const choose = (p) => { onChange(p); setOpen(false); };
  if (!open) {
    return html`<div class="field"><span class="label">Folder</span>
      <button type="button" class="pick" onClick=${() => setOpen(true)}><${Icon} name="folder" size="20" /><span><b>${folderName(value)}</b><small>${value}</small></span><em>Change</em></button></div>`;
  }
  return html`<div class="field"><span class="label">Folder</span><div class="folders">
    ${at && html`<div class="here"><button type="button" class="round" aria-label="Up one folder" onClick=${() => setAt(list?.parent || null)}><${Icon} name="back" size="20" /></button>
      <small>${at}</small><button type="button" class="btn small" onClick=${() => choose(at)}>Use this</button></div>`}
    ${error && html`<p class="error">${error}</p>`}
    <ul>
      ${list?.recent.map((d) => html`<li key=${`recent ${d}`}><button type="button" onClick=${() => choose(d)}><${Icon} name="folder" size="20" /><span><b>${folderName(d)}</b><small>${d}</small></span></button></li>`)}
      ${list?.dirs.map((d) => html`<li key=${d}><button type="button" onClick=${() => setAt(d)}><${Icon} name="folder" size="20" /><span>${at ? folderName(d) : d}</span><${Icon} name="chevron" size="18" /></button></li>`)}
      ${list && !list.dirs.length && html`<li class="hint">No folders inside this one.</li>`}
    </ul></div></div>`;
}
