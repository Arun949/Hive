// Import Notion exports ("Markdown & CSV" zip), loose .md / .csv files, and Hive JSON backups.
import { uid } from './store.js';
import { mdToBlocks, parseCsv, colorNames, loadScript } from './util.js';

const ID_RE = /\s+[0-9a-f]{32}$|\s+[0-9a-f]{20,31}$/i;
const cleanTitle = (name) => name.replace(/\.(md|csv)$/i, '').replace(/_all$/, '').replace(ID_RE, '').trim();
const dirname = (p) => p.split('/').slice(0, -1).join('/');
const stripExt = (p) => p.replace(/(_all)?\.(md|csv)$/i, '');
const normPath = (p) => {
  const out = [];
  p.split('/').forEach((s) => { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); });
  return out.join('/');
};
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };

async function readZip(blob, prefix = '', out = []) {
  await loadScript('vendor/jszip.min.js');
  const zip = await window.JSZip.loadAsync(blob);
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const path = prefix + entry.name;
    const ext = path.split('.').pop().toLowerCase();
    if (ext === 'zip') await readZip(await entry.async('blob'), '', out);
    else if (ext === 'md' || ext === 'csv') out.push({ path, text: await entry.async('string') });
    else if (MIME[ext]) {
      const b64 = await entry.async('base64');
      if (b64.length < 2_800_000) out.push({ path, dataUrl: `data:${MIME[ext]};base64,${b64}` });
    }
  }
  return out;
}

export async function collectFiles(fileList) {
  const out = [];
  for (const f of fileList) {
    const ext = f.name.split('.').pop().toLowerCase();
    const path = f.webkitRelativePath || f.name;
    if (ext === 'zip') await readZip(f, '', out);
    else if (ext === 'json') out.push({ path, json: JSON.parse(await f.text()) });
    else if (ext === 'md' || ext === 'csv' || ext === 'txt') out.push({ path: path.replace(/\.txt$/i, '.md'), text: await f.text() });
    else if (MIME[ext]) {
      const dataUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
      out.push({ path, dataUrl });
    }
  }
  return out;
}

function inferType(values) {
  const vals = values.map((v) => v.trim()).filter(Boolean);
  if (!vals.length) return 'text';
  if (vals.some((v) => /\.md\)/.test(v))) return 'text'; // links to other pages (relations)
  if (vals.every((v) => /^(yes|no)$/i.test(v))) return 'checkbox';
  if (vals.every((v) => /^-?[\d.,]+$/.test(v) && !isNaN(+v.replace(/,/g, '')))) return 'number';
  if (vals.every((v) => /^https?:\/\//.test(v))) return 'url';
  if (vals.every((v) => /\d{4}|\w+ \d{1,2}, \d{4}/.test(v) && !isNaN(new Date(v.split(' → ')[0].replace(/\s*\(.*\)$/, ''))))) return 'date';
  const distinct = new Set(vals);
  if (vals.some((v) => v.includes(', ')) && distinct.size > 1) {
    const parts = vals.flatMap((v) => v.split(', '));
    if (new Set(parts).size <= Math.max(12, parts.length / 2)) return 'multi';
  }
  if (distinct.size <= Math.max(10, vals.length / 2) && distinct.size < vals.length) return 'select';
  return 'text';
}
function convert(type, raw, prop) {
  const v = (raw || '').trim();
  if (!v) return type === 'checkbox' ? false : type === 'multi' ? [] : '';
  const opt = (name) => {
    let o = prop.options.find((x) => x.name === name);
    if (!o) { o = { id: uid(), name, color: colorNames[prop.options.length % colorNames.length] }; prop.options.push(o); }
    return o.id;
  };
  switch (type) {
    case 'checkbox': return /^yes$/i.test(v);
    case 'number': return +v.replace(/,/g, '');
    case 'date': { const d = new Date(v.split(' → ')[0].replace(/\s*\(.*\)$/, '')); return isNaN(d) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
    case 'select': return opt(v);
    case 'multi': return v.split(', ').map(opt);
    default: return v;
  }
}

// Returns an array of new pages ready to be added to the store.
export function buildPages(files, { parentId = null, now = Date.now() } = {}) {
  const images = new Map(files.filter((f) => f.dataUrl).map((f) => [normPath(f.path), f.dataUrl]));
  let docs = files.filter((f) => f.text != null);
  // prefer "X_all.csv" over "X.csv" when both exist
  const allCsv = new Set(docs.filter((f) => /_all\.csv$/i.test(f.path)).map((f) => stripExt(f.path)));
  docs = docs.filter((f) => !(/\.csv$/i.test(f.path) && !/_all\.csv$/i.test(f.path) && allCsv.has(stripExt(f.path))));

  const nodes = new Map(); // key (path without ext) -> node
  docs.forEach((f) => {
    const key = stripExt(normPath(f.path));
    if (nodes.has(key) && /\.md$/i.test(f.path)) { nodes.get(key).md = f.text; return; } // db page with its own .md
    const isCsv = /\.csv$/i.test(f.path);
    nodes.set(key, { key, id: uid(), title: cleanTitle(f.path.split('/').pop()), csv: isCsv ? f.text : null, md: isCsv ? null : f.text, dir: dirname(normPath(f.path)) });
  });
  const parentOf = (n) => {
    let d = n.dir;
    while (d) { if (nodes.has(d) && nodes.get(d) !== n) return nodes.get(d); d = dirname(d); }
    return null;
  };
  const pages = [];
  let order = 0;
  const base = (n, extra) => ({ id: n.id, parentId: null, kind: 'page', title: n.title, icon: '', cover: '', blocks: [], props: {}, favorite: false, trashed: 0, order: order++, createdAt: now, updatedAt: now, ...extra });

  // databases first, so their rows can be matched
  const dbs = new Map();
  for (const n of nodes.values()) {
    if (!n.csv) continue;
    const rows = parseCsv(n.csv);
    if (!rows.length) continue;
    const [head, ...data] = rows;
    const props = head.map((name, i) => i === 0 ? { id: 'title', name: name || 'Name', type: 'title' } : { id: uid(), name, type: inferType(data.map((r) => r[i] || '')), options: [] });
    props.forEach((p) => { if (p.type !== 'select' && p.type !== 'multi') delete p.options; });
    const sel = props.find((p) => p.type === 'select');
    const db = { props, views: [{ id: uid(), name: 'Table', type: 'table', sort: null, filters: [] }] };
    if (sel) db.views.push({ id: uid(), name: 'Board', type: 'board', groupBy: sel.id, sort: null, filters: [] });
    if (props.some((p) => p.type === 'date')) db.views.push({ id: uid(), name: 'Calendar', type: 'calendar', sort: null, filters: [] });
    const page = base(n, { kind: 'db', db });
    pages.push(page);
    dbs.set(n.key, { n, page, head, data, props });
  }
  // row pages: CSV rows, matched to row .md files by title
  const rowNodeFor = new Map();
  const d_rows = new Map(); // db page id -> its row pages
  for (const { n, page, data, props } of dbs.values()) {
    const rowMds = [...nodes.values()].filter((x) => x.md != null && !x.csv && x.dir === n.key);
    const used = new Set();
    data.forEach((r) => {
      const title = (r[0] || '').trim();
      const md = rowMds.find((x) => !used.has(x) && x.title === title);
      if (md) used.add(md);
      const rowProps = {};
      props.forEach((p, i) => { if (i > 0) rowProps[p.id] = convert(p.type, r[i], p); });
      const id = md ? md.id : uid();
      const rp = { id, parentId: page.id, kind: 'page', title, icon: '', cover: '', blocks: [], props: rowProps, favorite: false, trashed: 0, order: order++, createdAt: now, updatedAt: now };
      pages.push(rp);
      (d_rows.get(page.id) || d_rows.set(page.id, []).get(page.id)).push(rp);
      if (md) rowNodeFor.set(md.key, rp);
    });
  }
  linkRelations([...dbs.values()], d_rows);
  // plain pages
  for (const n of nodes.values()) {
    if (n.csv || rowNodeFor.has(n.key)) continue;
    pages.push(base(n));
  }
  const byId = new Map(pages.map((p) => [p.id, p]));
  // parents
  for (const n of nodes.values()) {
    const p = byId.get(n.id);
    if (!p || p.parentId) continue;
    const par = parentOf(n);
    p.parentId = par ? par.id : parentId;
  }
  // blocks
  for (const n of nodes.values()) {
    if (n.md == null) continue;
    const p = byId.get(n.id);
    if (!p) continue;
    let md = n.md.replace(/\r\n?/g, '\n');
    const m = md.match(/^\s*#\s+(.+)\n?/);
    if (m) { if (!p.title || p.title === cleanTitle(n.key.split('/').pop())) p.title = m[1].trim(); md = md.slice(m[0].length); }
    // drop Notion's "Property: value" header lines on database rows
    const dbInfo = p.parentId && [...dbs.values()].find((d) => d.page.id === p.parentId);
    if (dbInfo) {
      const names = new Set(dbInfo.head.map((x) => x.trim()));
      const lines = md.replace(/^\n+/, '').split('\n');
      let k = 0;
      while (k < lines.length && lines[k].includes(':') && names.has(lines[k].split(':')[0].trim())) k++;
      md = lines.slice(k).join('\n');
    }
    const resolve = (href) => normPath((n.dir ? n.dir + '/' : '') + href.replace(/[?#].*$/, ''));
    p.blocks = mdToBlocks(md, {
      resolveLink: (href) => { const node = nodes.get(stripExt(resolve(href))); return node ? node.id : null; },
      resolveImage: (src) => images.get(resolve(src)) || null,
    });
    if (!p.icon && p.title) {
      const em = p.title.match(/^(\p{Extended_Pictographic}️?)\s+/u);
      if (em) { p.icon = em[1]; p.title = p.title.slice(em[0].length); }
    }
  }
  // link sub-pages from their parent page if the parent doesn't already link them
  for (const p of pages) {
    if (!p.parentId || p.kind === 'db') continue;
    const par = byId.get(p.parentId);
    if (!par || par.kind === 'db') continue;
    if (!par.blocks.some((b) => b.type === 'page' && b.pageId === p.id)) par.blocks.push({ id: uid(), type: 'page', pageId: p.id, html: '' });
  }
  for (const d of dbs.values()) {
    const par = byId.get(d.page.parentId);
    if (par && par.kind !== 'db' && !par.blocks.some((b) => b.type === 'page' && b.pageId === d.page.id)) par.blocks.push({ id: uid(), type: 'page', pageId: d.page.id, html: '' });
  }
  return pages;
}

// Notion exports relation columns as "Title (path/Title id.md), Other (…)" or just "Title, Other".
// Turn a column into a Relation when its values are the titles of rows of one database.
function relationItems(cell) {
  const v = (cell || '').trim(); if (!v) return [];
  const withPaths = [...v.matchAll(/([^,()]+?)\s*\(([^)]*?\.md)\)/g)].map((m) => m[1].trim());
  if (withPaths.length) return withPaths;
  return v.split(/,\s*/).map((x) => x.trim()).filter(Boolean);
}
const norm = (t) => (t || '').trim().replace(/\s+/g, ' ').toLowerCase();
export function linkRelations(dbList, rowsByDb) {
  const titles = new Map(dbList.map((d) => [d.page.id, new Map((rowsByDb.get(d.page.id) || []).map((r) => [norm(r.title), r.id]))]));
  const made = [];
  for (const d of dbList) {
    d.props.forEach((p, i) => {
      if (i === 0 || !['text', 'multi', 'select', 'url'].includes(p.type)) return;
      const cells = d.data.map((r) => relationItems(r[i]));
      const items = cells.flat(); if (items.length < 1) return;
      let best = null;
      for (const e of dbList) {
        const t = titles.get(e.page.id); if (!t.size) continue;
        const hit = items.filter((x) => t.has(norm(x))).length;
        if (hit / items.length >= 0.8 && (!best || hit > best.hit)) best = { e, hit };
      }
      if (!best) return;
      const t = titles.get(best.e.page.id);
      const rows = rowsByDb.get(d.page.id) || [];
      d.data.forEach((r, k) => { if (rows[k]) rows[k].props[p.id] = cells[k].map((x) => t.get(norm(x))).filter(Boolean); });
      p.type = 'relation'; p.target = best.e.page.id; delete p.options;
      made.push({ d, p });
    });
  }
  // pair two-way relations (A -> B and B -> A)
  for (const { d, p } of made) {
    if (p.pair || p.target === d.page.id) continue;
    const back = made.find((m) => m.d.page.id === p.target && m.p.target === d.page.id && !m.p.pair);
    if (back) {
      p.pair = back.p.id; back.p.pair = p.id;
      // make both sides agree (union of the links each side listed)
      const A = rowsByDb.get(d.page.id) || [], B = rowsByDb.get(back.d.page.id) || [];
      const byId = new Map([...A, ...B].map((r) => [r.id, r]));
      const add = (r, prop, id) => { const l = r.props[prop] || (r.props[prop] = []); if (!l.includes(id)) l.push(id); };
      A.forEach((a) => (a.props[p.id] || []).forEach((id) => byId.get(id) && add(byId.get(id), back.p.id, a.id)));
      B.forEach((b) => (b.props[back.p.id] || []).forEach((id) => byId.get(id) && add(byId.get(id), p.id, b.id)));
    }
  }
  return made.length;
}
