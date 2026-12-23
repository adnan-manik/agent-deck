// Shows an agent's Markdown. It builds elements directly and never inserts HTML, so a reply can't run code in the app.
// Given { path }, every file path in the text goes to path(text, { label, block, code }), which returns what to show
// for it: a link to tap, or (block) a picture, a video or a card. It may return null to show the text as usual.
import { h } from '/vendor/preact.mjs';

// A path on its own: C:\x\y.png or C:/x, /home/x/y.png, ~/x, ./x, ..\x, or (inside `code`) x/y.js and y.js.
const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\\s]+\\|~[\\/]|\.{1,2}[\\/]|\/(?=[^/\s]+\/)|\/[^/\s]+\.\w{1,8}$)/;
const RELATIVE = /^(?:[\w@.+-]+[\\/])*[\w@+-][\w@.+ -]*\.[A-Za-z0-9]{1,8}$/;
export const looksLikePath = (s, inCode = false) => {
  const t = String(s || '').trim();
  if (!t || t.length > 400 || /[\n<>"|*?`]|^\w+:\/\//.test(t)) return false;
  return ABSOLUTE.test(t) ? !/\s/.test(t) || inCode : inCode && RELATIVE.test(t) && !/^\d+(\.\d+)+$/.test(t);
};
// Paths written in a sentence: absolute or ./ ones, ending before a space or a closing quote, bracket or full stop.
const BARE = String.raw`(?:[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|\/(?=[\w.@-]+\/))[^\s<>"'\`|*?()\[\]]*[^\s<>"'\`|*?()\[\].,;:!]`;
const INLINE = new RegExp(String.raw`(\`+)([\s\S]+?)\1|\*\*([\s\S]+?)\*\*|\*(?!\s)([^*\n]+?)\*|(!?)\[([^\]\n]*)\]\(<?([^)<>\n]+?)>?\)|(https?:\/\/[^\s<>)"'\`]+[^\s<>)"'\`.,;:!?])|(${BARE})`, 'g');

function inline(text, o) {
  const out = [];
  let at = 0;
  const file = (p, extra) => (o?.path ? o.path(p.trim(), extra) : null);
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1]) {
      const code = m[2].trim();
      out.push((looksLikePath(code, true) && file(code, { label: code, code: true })) || h('code', null, code));
    } else if (m[3]) out.push(h('strong', null, inline(m[3], o)));
    else if (m[4]) out.push(h('em', null, inline(m[4], o)));
    else if (m[7]) {
      const href = m[7].trim(), label = m[6];
      if (/^https?:\/\//.test(href)) out.push(h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label || href));
      else out.push((looksLikePath(href.replace(/^file:\/\/\/?/, ''), true) && file(decodeURI(href.replace(/^file:\/\/\/?/, '')), { label: label || href, block: !!m[5] })) || h('code', null, label || href));
    } else if (m[8]) out.push(h('a', { href: m[8], target: '_blank', rel: 'noopener noreferrer' }, m[8]));
    // A "/" right after a letter or another path ("and/or", "src/app") doesn't start a path. Checked here, because
    // older iPhones can't read a regular expression that looks behind.
    else if (m[9].startsWith('/') && /[\w:/.]/.test(text[m.index - 1] || '')) out.push(m[9]);
    else out.push(file(m[9], { label: m[9] }) || m[9]);
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
// A paragraph that is only a path (bare, in `code`, or a Markdown picture): a picture, a video or a card of its own.
function alone(text, o) {
  if (!o?.path) return null;
  const t = text.trim();
  const pic = t.match(/^!?\[([^\]\n]*)\]\(<?([^)<>\n]+?)>?\)$/);
  const p = pic ? decodeURI(pic[2].trim().replace(/^file:\/\/\/?/, '')) : t.replace(/^`+|`+$/g, '').trim();
  if (!looksLikePath(p, pic || /^`/.test(t))) return null;
  return o.path(p, { label: pic?.[1] || p, block: true });
}
const ITEM = /^\s*([-*+]|\d+[.)])\s+/;
const depth = (l) => l.match(/^\s*/)[0].length;
const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

export function markdown(text, o) {
  const lines = String(text || '').split('\n');
  const out = [];
  let i = 0;
  const take = (test) => { const got = []; while (i < lines.length && test(lines[i])) got.push(lines[i++]); return got; };
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      i++;
      const code = take((l) => !l.trim().startsWith(fence[1]));
      i++;
      out.push(h('pre', { tabIndex: 0 }, h('code', null, code.join('\n'))));
    } else if (!line.trim()) i++;
    else if (/^#{1,6}\s/.test(line)) { out.push(h('h3', null, inline(line.replace(/^#+\s*/, ''), o))); i++; }
    else if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) { out.push(h('hr')); i++; }
    else if (/^\s*>/.test(line)) out.push(h('blockquote', null, markdown(take((l) => /^\s*>/.test(l)).map((l) => l.replace(/^\s*>\s?/, '')).join('\n'), o)));
    else if (line.includes('|') && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1] || '')) {
      const [head, , ...rows] = take((l) => l.includes('|'));
      out.push(h('div', { class: 'table', tabIndex: 0 }, h('table', null,
        h('thead', null, h('tr', null, cells(head).map((c) => h('th', null, inline(c, o))))),
        h('tbody', null, rows.map((r) => h('tr', null, cells(r).map((c) => h('td', null, inline(c, o)))))))));
    } else if (ITEM.test(line)) {
      const indent = depth(line), number = line.match(/^\s*(\d+)/);
      const same = (l) => ITEM.test(l) && depth(l) < indent + 2 && depth(l) >= indent && !!l.match(/^\s*\d/) === !!number;
      const items = [];
      while (i < lines.length) {
        const l = lines[i];
        const next = lines.slice(i).find((x) => x.trim()) || '';
        if (same(l)) items.push([l.replace(ITEM, '')]);
        else if (l.trim() ? depth(l) > indent : depth(next) > indent || same(next)) items.at(-1).push(l);
        else break;
        i++;
      }
      out.push(h(number ? 'ol' : 'ul', number ? { start: Number(number[1]) } : null, items.map(([first, ...rest]) => {
        const by = Math.min(...rest.filter((l) => l.trim()).map(depth), 99);
        const inside = markdown([first, ...rest.map((l) => l.slice(by))].join('\n'), o);
        return h('li', null, inside[0]?.type === 'p' ? [inside[0].props.children, inside.slice(1)] : inside);
      })));
    } else {
      const para = [lines[i++], ...take((l) => l.trim() && !/^\s*(```|~~~|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(l))];
      // Paths one per line, each on its own: pictures and cards, one under the other.
      const own = para.map((l) => alone(l, o));
      if (own.every(Boolean)) out.push(...own);
      else out.push(h('p', null, inline(para.join('\n'), o)));
    }
  }
  return out;
}
