import { uid } from './store.js';

export const esc = (s = '') =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  kids.flat().forEach((k) => k != null && k !== false && el.append(k.nodeType ? k : document.createTextNode(k)));
  return el;
};

/* ---- Sanitizer: only simple inline formatting survives (protects teammates from injected HTML) ---- */
const ALLOWED = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'CODE', 'A', 'MARK', 'BR', 'SPAN']);
export function sanitize(html = '') {
  const t = document.createElement('template');
  t.innerHTML = html;
  const walk = (node) => {
    [...node.childNodes].forEach((n) => {
      if (n.nodeType === 3) return;
      if (n.nodeType !== 1 || !ALLOWED.has(n.tagName)) {
        if (n.nodeType === 1 && ['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT'].includes(n.tagName)) { n.remove(); return; }
        if (n.nodeType === 1) { walk(n); n.replaceWith(...n.childNodes); if (/^(DIV|P)$/.test(n.tagName)) {} }
        else n.remove();
        return;
      }
      [...n.attributes].forEach((a) => {
        const keep = n.tagName === 'A' && a.name === 'href' && /^(https?:|mailto:|#)/i.test(a.value.trim());
        if (!keep) n.removeAttribute(a.name);
      });
      if (n.tagName === 'A') { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noopener'); }
      walk(n);
    });
  };
  walk(t.content);
  return t.innerHTML;
}
export const textOf = (html = '') => {
  const t = document.createElement('template');
  t.innerHTML = html.replace(/<br\s*\/?>/gi, '\n');
  return t.content.textContent;
};
export const safeUrl = (u = '') => (/^(https?:|data:image\/|assets\/[\w\/-]+\.(svg|png|jpg|webp)$)/i.test(u.trim()) ? u.trim() : '');

/* ---- Markdown inline ---- */
export function mdInline(s) {
  let out = esc(s);
  const codes = [];
  out = out.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  out = out
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => {
      const url = u.replace(/&amp;/g, '&');
      return /^(https?:|mailto:)/i.test(url) ? `<a href="${esc(url)}">${t}</a>` : t;
    })
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/__([^_]+)__/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<i>$2</i>')
    .replace(/(^|[^_\w])_([^_\n]+)_/g, '$1<i>$2</i>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>')
    .replace(/==([^=]+)==/g, '<mark>$1</mark>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}
export function htmlToMd(html = '') {
  const t = document.createElement('template');
  t.innerHTML = html;
  const walk = (n) => [...n.childNodes].map((c) => {
    if (c.nodeType === 3) return c.textContent;
    if (c.nodeType !== 1) return '';
    const inner = walk(c);
    switch (c.tagName) {
      case 'B': case 'STRONG': return inner.trim() ? `**${inner}**` : inner;
      case 'I': case 'EM': return inner.trim() ? `*${inner}*` : inner;
      case 'S': case 'STRIKE': case 'DEL': return `~~${inner}~~`;
      case 'CODE': return '`' + inner + '`';
      case 'MARK': return `==${inner}==`;
      case 'A': return `[${inner}](${c.getAttribute('href') || ''})`;
      case 'BR': return '\n';
      default: return inner;
    }
  }).join('');
  return walk(t.content);
}

/* ---- Markdown -> blocks ---- */
// resolveLink(href) may return a page id (for links between imported pages); resolveImage(src) may return a data URL.
export function mdToBlocks(md, { resolveLink, resolveImage } = {}) {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  const B = (type, html = '', extra = {}) => blocks.push({ id: uid(), type, html, ...extra });
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    let m;
    if (!t) { i++; continue; }
    if (t.startsWith('```')) {
      const lang = t.slice(3).trim();
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) buf.push(lines[i++]);
      i++;
      B('code', esc(buf.join('\n')), { lang });
      continue;
    }
    if (/^<aside>/i.test(t)) {
      const buf = [];
      let first = t.replace(/^<aside>/i, '').replace(/<\/aside>$/i, '').trim();
      if (first) buf.push(first);
      if (!/<\/aside>$/i.test(t)) {
        i++;
        while (i < lines.length && !/<\/aside>/i.test(lines[i])) { if (lines[i].trim()) buf.push(lines[i].trim()); i++; }
        const last = (lines[i] || '').replace(/<\/aside>/i, '').trim();
        if (last) buf.push(last);
      }
      i++;
      let icon = '💡';
      if (buf.length && /^\p{Extended_Pictographic}/u.test(buf[0])) {
        const mm = buf[0].match(/^(\p{Extended_Pictographic}️?)\s*/u);
        icon = mm[1]; buf[0] = buf[0].slice(mm[0].length);
      }
      B('callout', buf.filter(Boolean).map(mdInline).join('<br>'), { icon });
      continue;
    }
    if (/^<details>/i.test(t)) {
      const buf = [];
      let summary = '';
      i++;
      while (i < lines.length && !/<\/details>/i.test(lines[i])) {
        const s = lines[i].match(/<summary>(.*?)<\/summary>/i);
        if (s) summary = s[1]; else if (lines[i].trim()) buf.push(mdInline(lines[i].trim()));
        i++;
      }
      i++;
      B('toggle', mdInline(summary), { body: buf.join('<br>') });
      continue;
    }
    if ((m = t.match(/^(#{1,6})\s+(.*)$/))) { B('h' + Math.min(m[1].length, 3), mdInline(m[2])); i++; continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { B('divider'); i++; continue; }
    if ((m = t.match(/^!\[([^\]]*)\]\(([^)]+)\)$/))) {
      const src = decodeURIComponent(m[2].replace(/\s+".*"$/, ''));
      const resolved = (resolveImage && resolveImage(src)) || safeUrl(src);
      if (resolved) B('image', '', { src: resolved, caption: esc(m[1]) });
      i++; continue;
    }
    if ((m = t.match(/^[-*+]\s+\[([ xX])\]\s*(.*)$/))) { B('todo', mdInline(m[2]), { checked: m[1] !== ' ' }); i++; continue; }
    if ((m = t.match(/^[-*+]\s+(.*)$/))) { B('bullet', mdInline(m[1])); i++; continue; }
    if ((m = t.match(/^\d+[.)]\s+(.*)$/))) { B('number', mdInline(m[1])); i++; continue; }
    if (t.startsWith('>')) {
      const buf = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) buf.push(lines[i++].trim().replace(/^>\s?/, ''));
      B('quote', buf.map(mdInline).join('<br>'));
      continue;
    }
    if (t.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const cells = lines[i++].trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim());
        if (!cells.every((c) => /^:?-{3,}:?$/.test(c))) rows.push(cells.map(mdInline));
      }
      B('table', '', { rows, header: true });
      continue;
    }
    // page link on its own line: [Title](Title%20abc.md)
    if ((m = t.match(/^\[([^\]]+)\]\(([^)]+)\)$/)) && resolveLink) {
      const pid = resolveLink(decodeURIComponent(m[2]));
      if (pid) { B('page', '', { pageId: pid }); i++; continue; }
    }
    // paragraph: consecutive non-special lines
    const buf = [t];
    i++;
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|\||<aside|<details|!\[)/.test(lines[i].trim())) buf.push(lines[i++].trim());
    B('p', buf.map(mdInline).join('<br>'));
  }
  return blocks;
}

/* ---- blocks -> Markdown ---- */
export function blocksToMd(blocks, getTitle = () => '') {
  let n = 0;
  return blocks.map((b) => {
    const md = htmlToMd(b.html || '');
    if (b.type !== 'number') n = 0;
    switch (b.type) {
      case 'h1': return `# ${md}`;
      case 'h2': return `## ${md}`;
      case 'h3': return `### ${md}`;
      case 'bullet': return `- ${md}`;
      case 'number': return `${++n}. ${md}`;
      case 'todo': return `- [${b.checked ? 'x' : ' '}] ${md}`;
      case 'quote': return md.split('\n').map((l) => `> ${l}`).join('\n');
      case 'code': return '```' + (b.lang || '') + '\n' + textOf(b.html) + '\n```';
      case 'divider': return '---';
      case 'callout': return `> ${b.icon || '💡'} ${md}`;
      case 'toggle': return `<details>\n<summary>${md}</summary>\n\n${htmlToMd(b.body || '')}\n</details>`;
      case 'image': return `![${textOf(b.caption || '')}](${b.src && b.src.startsWith('data:') ? 'embedded-image' : b.src})`;
      case 'page': return `[${getTitle(b.pageId)}](#${b.pageId})`;
      case 'file': return `[📎 ${b.name || 'file'}](${b.src || ''})`;
      case 'dbview': return `[▦ ${getTitle(b.pageId)}](#${b.pageId})`;
      case 'columns': return (b.cols || []).map((c) => blocksToMd(c, getTitle)).filter(Boolean).join('\n\n');
      case 'table': return (b.rows || []).map((r, i) => '| ' + r.map((c) => htmlToMd(c).replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ') + ' |' + (i === 0 ? '\n|' + r.map(() => ' --- |').join('') : '')).join('\n');
      default: return md;
    }
  }).join('\n\n');
}

// Every block on a page, including those inside columns.
export const allBlocks = (blocks = []) => blocks.flatMap((b) => (b.type === 'columns' ? allBlocks((b.cols || []).flat()) : [b]));

/* ---- CSV ---- */
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

export const COLORS = {
  gray: ['#e3e2e0', '#373530'], brown: ['#eee0da', '#4a3228'], orange: ['#fadec9', '#5c3b23'],
  yellow: ['#fdecc8', '#564328'], green: ['#dbeddb', '#243d30'], blue: ['#d3e5ef', '#143a4e'],
  purple: ['#e8deee', '#3c2d49'], pink: ['#f5e0e9', '#4e2c3c'], red: ['#ffe2dd', '#522e2a'],
};
export const colorNames = Object.keys(COLORS);
export const tagStyle = (color) => {
  const dark = document.documentElement.classList.contains('dark');
  const c = COLORS[color] || COLORS.gray;
  return `background:${dark ? c[1] : c[0]}`;
};

export const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso + (iso.length === 10 ? 'T00:00:00' : ''));
  return isNaN(d) ? iso : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};
export const timeAgo = (ts) => {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return new Date(ts).toLocaleDateString();
};

export const EMOJIS = '📄📝📌📎📁🗂️📊📈📉🗓️✅☑️⭐🔥💡🚀🎯🧠💬📣🔋☀️⚡🌱🍞🥐🏭🏠💶💰🧾📦🛠️⚙️🔧🔍🔒🔑🧪🤖💻📱🌍🗺️✈️🎉❤️👍👥🙋📚🎓🏆⏰🧭🛒🧩🎨🍀🌟'.match(/\p{Extended_Pictographic}️?/gu);

// load a vendored classic script once (keeps the site free of CDN dependencies)
const loaded = {};
export function loadScript(src) {
  if (!loaded[src]) loaded[src] = new Promise((res, rej) => {
    const el = document.createElement('script');
    el.src = new URL('../' + src, import.meta.url).href;
    el.onload = res; el.onerror = () => rej(new Error('Could not load ' + src));
    document.head.append(el);
  });
  return loaded[src];
}
