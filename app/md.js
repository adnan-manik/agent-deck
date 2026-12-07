// Shows an agent's Markdown. It builds elements directly and never inserts HTML, so a reply can't run code in the app.
import { h } from '/vendor/preact.mjs';

const INLINE = /(`+)([\s\S]+?)\1|\*\*([\s\S]+?)\*\*|\*(?!\s)([^*\n]+?)\*|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>)"'`]+[^\s<>)"'`.,;:!?])/g;
function inline(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1]) out.push(h('code', null, m[2].trim()));
    else if (m[3]) out.push(h('strong', null, inline(m[3])));
    else if (m[4]) out.push(h('em', null, inline(m[4])));
    else {
      const href = m[6] || m[7];
      out.push(/^https?:\/\//.test(href) ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, m[5] || href) : h('code', null, m[5]));
    }
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
const ITEM = /^\s*([-*+]|\d+[.)])\s+/;
const depth = (l) => l.match(/^\s*/)[0].length;
const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

export function markdown(text) {
  const lines = text.split('\n');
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
    else if (/^#{1,6}\s/.test(line)) { out.push(h('h3', null, inline(line.replace(/^#+\s*/, '')))); i++; } 
    else if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) { out.push(h('hr')); i++; } 
    else if (/^\s*>/.test(line)) out.push(h('blockquote', null, markdown(take((l) => /^\s*>/.test(l)).map((l) => l.replace(/^\s*>\s?/, '')).join('\n'))));
    else if (line.includes('|') && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1] || '')) {
      const [head, , ...rows] = take((l) => l.includes('|'));
      out.push(h('div', { class: 'table', tabIndex: 0 }, h('table', null,
        h('thead', null, h('tr', null, cells(head).map((c) => h('th', null, inline(c))))),
        h('tbody', null, rows.map((r) => h('tr', null, cells(r).map((c) => h('td', null, inline(c)))))))));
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
        const inside = markdown([first, ...rest.map((l) => l.slice(by))].join('\n'));
        return h('li', null, inside[0]?.type === 'p' ? [inside[0].props.children, inside.slice(1)] : inside);
      })));
    } else {
      const para = [lines[i++], ...take((l) => l.trim() && !/^\s*(```|~~~|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(l))];
      out.push(h('p', null, inline(para.join('\n'))));
    }
  }
  return out;
}
