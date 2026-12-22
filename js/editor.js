import { uid } from './store.js';
import { storeImage, uploadFile, fmtSize, FILE_ACCEPT, filesEnabled } from './files.js';
import { h, esc, sanitize, textOf, safeUrl, mdToBlocks, colorNames, COLORS } from './util.js';
import { menu, emojiPicker, textPrompt, toast } from './ui.js';
import { DatabaseView } from './database.js';

export const TYPES = {
  p: { label: 'Text', icon: 'Aa', ph: "Type '/' for commands", kw: 'paragraph plain' },
  h1: { label: 'Heading 1', icon: 'H1', ph: 'Heading 1', kw: 'title big' },
  h2: { label: 'Heading 2', icon: 'H2', ph: 'Heading 2', kw: 'subtitle' },
  h3: { label: 'Heading 3', icon: 'H3', ph: 'Heading 3', kw: 'small' },
  bullet: { label: 'Bulleted list', icon: '•', ph: 'List', kw: 'ul unordered' },
  number: { label: 'Numbered list', icon: '1.', ph: 'List', kw: 'ol ordered' },
  todo: { label: 'To-do list', icon: '☑', ph: 'To-do', kw: 'task checkbox check' },
  toggle: { label: 'Toggle', icon: '▸', ph: 'Toggle', kw: 'collapse details' },
  quote: { label: 'Quote', icon: '❝', ph: 'Quote', kw: 'blockquote' },
  callout: { label: 'Callout', icon: '💡', ph: 'Callout', kw: 'note info tip' },
  code: { label: 'Code', icon: '</>', ph: 'Code', kw: 'snippet pre' },
  divider: { label: 'Divider', icon: '—', kw: 'line hr separator' },
  image: { label: 'Image', icon: '🖼', kw: 'picture photo upload' },
  table: { label: 'Table', icon: '▦', kw: 'grid rows columns simple table' },
  file: { label: 'File', icon: '📎', kw: 'attachment upload pdf word excel powerpoint document doc docx xlsx pptx csv zip audio video' },
};
const UPLOADING = new Set(); // file blocks being uploaded from this browser
const STRUCTURAL = new Set(['dbview', 'columns']);
// events inside an inline database or a column belong to that part, not to this editor
const ISOLATE = ['input', 'keydown', 'paste', 'click', 'dragstart', 'dragover', 'drop', 'dragend'];
const isolate = (el) => { ISOLATE.forEach((t) => el.addEventListener(t, (e) => e.stopPropagation())); return el; };
const TEXTUAL = new Set(['p', 'h1', 'h2', 'h3', 'bullet', 'number', 'todo', 'toggle', 'quote', 'callout', 'code']);
const CONTINUES = new Set(['bullet', 'number', 'todo']);

/* ---- caret helpers ---- */
function caretOffset(el) {
  const s = getSelection();
  if (!s.rangeCount || !el.contains(s.anchorNode)) return -1;
  const r = s.getRangeAt(0).cloneRange();
  r.selectNodeContents(el);
  r.setEnd(s.getRangeAt(0).startContainer, s.getRangeAt(0).startOffset);
  return r.toString().length;
}
function setCaret(el, offset = 'end') {
  el.focus();
  const s = getSelection();
  const r = document.createRange();
  if (offset === 'end' || offset == null) { r.selectNodeContents(el); r.collapse(false); }
  else {
    let left = offset, done = false;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      if (left <= n.length) { r.setStart(n, left); done = true; break; }
      left -= n.length;
    }
    if (!done) { r.selectNodeContents(el); r.collapse(offset === 0); }
    else r.collapse(true);
  }
  s.removeAllRanges();
  s.addRange(r);
}
function deleteFromStart(el, n) {
  const r = document.createRange();
  r.setStart(el, 0);
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = n, t;
  while ((t = walker.nextNode())) { if (left <= t.length) { r.setEnd(t, left); break; } left -= t.length; }
  r.deleteContents();
}
const onFirstLine = (el) => {
  const s = getSelection();
  if (!s.rangeCount) return true;
  const rect = s.getRangeAt(0).getClientRects()[0];
  if (!rect) return true;
  return rect.top - el.getBoundingClientRect().top < 18;
};
const onLastLine = (el) => {
  const s = getSelection();
  if (!s.rangeCount) return true;
  const rects = s.getRangeAt(0).getClientRects();
  const rect = rects[rects.length - 1];
  if (!rect) return true;
  return el.getBoundingClientRect().bottom - rect.bottom < 18;
};
const cleanHtml = (html) => (textOf(html).trim() === '' && !/<img/i.test(html) ? '' : html.replace(/<br>$/, ''));

export const fileToDataUrl = (file) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(r.result);
  r.onerror = rej;
  r.readAsDataURL(file);
});
// downscale big images so pages stay small
export async function imageFileToSrc(file, max = 1600) {
  return storeImage(await shrinkImage(file, max));
}
async function shrinkImage(file, max) {
  const url = await fileToDataUrl(file);
  if (file.type === 'image/gif' || file.size < 300_000) return url;
  const img = await new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = url; });
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}

/* ---- Editor ---- */
export class Editor {
  constructor(root, page, app) {
    this.root = root;
    this.page = page;
    this.app = app;
    this.store = app.store;
    this.slash = null;
    if (!page.blocks.length) page.blocks.push({ id: uid(), type: 'p', html: '' });
    this.wrap = h('div', { class: 'blocks' });
    this.hint = h('div', { class: 'add-block-hint', onclick: () => this.appendEmpty() }, 'Click to add a block');
    root.append(this.wrap, this.hint);
    this.bind();
    this.render();
  }
  get blocks() { return this.page.blocks; }
  idx(id) { return this.blocks.findIndex((b) => b.id === id); }
  save() { this.store.touch(this.page.id, true); this.app.onLocalEdit(this.page.id); }

  render(focus) {
    this.wrap.innerHTML = '';
    let n = 0;
    this.blocks.forEach((b) => {
      n = b.type === 'number' ? n + 1 : 0;
      this.wrap.append(this.renderBlock(b, n));
    });
    this.wrap.classList.toggle('single', this.blocks.length === 1);
    const only = this.blocks.length === 1 && this.blocks[0].type === 'p' && !this.blocks[0].html;
    this.wrap.firstChild?.classList.toggle('only', only);
    if (focus) this.focus(focus.id, focus.offset);
    this.app.comments?.decorate(this);
  }
  // Redraw after a teammate's change without disturbing the block I'm typing in.
  remoteRefresh() {
    const act = document.activeElement;
    let blk = act && this.wrap.contains(act) ? act.closest('.block') : null;
    while (blk && blk.parentElement !== this.wrap) blk = blk.parentElement?.closest('.block'); // the top-level block (e.g. the columns around it)
    const keepId = blk?.dataset.id, keepEl = keepId && this.el(keepId);
    const off = keepEl && act.isContentEditable ? caretOffset(act) : null;
    this.wrap.innerHTML = '';
    let n = 0;
    this.blocks.forEach((b) => {
      n = b.type === 'number' ? n + 1 : 0;
      this.wrap.append(b.id === keepId && keepEl ? keepEl : this.renderBlock(b, n));
    });
    this.wrap.classList.toggle('single', this.blocks.length === 1);
    if (keepEl && off != null && document.contains(act)) { act.focus(); setCaret(act, off); }
    this.app.comments?.decorate(this);
  }
  el(id) { return this.wrap.querySelector(`.block[data-id="${id}"]`); }
  focus(id, offset = 'end') {
    const bc = this.el(id)?.querySelector('.bc');
    if (bc) setCaret(bc, offset);
  }

  renderBlock(b, n) {
    const t = TYPES[b.type] || STRUCTURAL.has(b.type) ? b.type : (b.type === 'page' ? 'page' : 'p');
    const el = h('div', { class: `block b-${t}${b.checked ? ' checked' : ''}${b.open ? ' open' : ''}`, 'data-id': b.id });
    if (b.color && COLORS[b.color]) el.style.cssText = `background:${document.documentElement.classList.contains('dark') ? COLORS[b.color][1] : COLORS[b.color][0]};border-radius:4px`;
    const handle = h('div', { class: 'handle' },
      h('button', { title: 'Add block below', onclick: () => this.insertAfter(b.id, { type: 'p' }, true) }, '+'),
      h('button', { class: 'drag', title: 'Drag to move, click for options', draggable: 'true', onclick: (e) => this.blockMenu(b, e.currentTarget) }, '⋮⋮'));
    el.append(handle);
    const bc = () => h('div', { class: 'bc', contenteditable: 'true', 'data-ph': TYPES[t]?.ph || '', html: b.type === 'code' ? esc(textOf(b.html)) : sanitize(b.html || '') });

    switch (t) {
      case 'bullet': el.append(h('div', { class: 'marker' }, '•'), bc()); break;
      case 'number': el.append(h('div', { class: 'marker' }, n + '.'), bc()); break;
      case 'todo': {
        const cb = h('input', { type: 'checkbox' });
        cb.checked = !!b.checked;
        cb.addEventListener('change', () => { b.checked = cb.checked; el.classList.toggle('checked', cb.checked); this.save(); });
        el.append(h('div', { class: 'marker' }, cb), bc());
        break;
      }
      case 'toggle': {
        const body = h('div', { class: 'bc toggle-body', contenteditable: 'true', 'data-ph': 'Empty toggle. Write something inside.', 'data-field': 'body', html: sanitize(b.body || '') });
        if (!b.open) body.classList.add('hidden');
        el.append(h('div', { class: 'marker', onclick: () => { b.open = !b.open; this.save(); this.render(); } }, '▶'),
          h('div', { style: 'flex:1;min-width:0' }, bc(), body));
        break;
      }
      case 'callout':
        el.append(h('div', { class: 'marker', onclick: (e) => emojiPicker(e.currentTarget, (em) => { b.icon = em || '💡'; this.save(); this.render(); }, { allowRemove: false }) }, b.icon || '💡'), bc());
        break;
      case 'divider': el.append(h('hr')); break;
      case 'image': el.append(this.renderImage(b)); break;
      case 'file': el.append(this.renderFile(b)); break;
      case 'table': el.append(this.renderTable(b)); break;
      case 'page': {
        const p = this.store.get(b.pageId);
        el.append(h('a', { class: 'pagelink', href: '#/' + b.pageId },
          h('span', {}, p?.icon || (p?.kind === 'db' ? '▦' : '📄')),
          h('span', {}, p ? (p.title || 'Untitled') + (p.trashed ? ' (in trash)' : '') : 'Missing page')));
        break;
      }
      case 'dbview': el.append(this.renderInlineDb(b)); break;
      case 'columns': el.append(this.renderColumns(b)); break;
      default: el.append(bc());
    }
    return el;
  }

  // A database shown inside the page (its rows live in the database, which is a child page)
  renderInlineDb(b) {
    const db = this.store.get(b.pageId);
    if (!db || db.kind !== 'db' || this.store.isTrashed(db)) return h('div', { class: 'inline-db missing' }, db ? 'This database is in the trash.' : 'This database was deleted.');
    const box = isolate(h('div', { class: 'inline-db' }));
    const title = h('div', { class: 'inline-db-title', contenteditable: 'true', 'data-ph': 'Untitled database' });
    title.textContent = db.title || '';
    title.addEventListener('input', () => { db.title = title.textContent; this.store.touch(db.id, true); this.app.renderSidebar?.(); });
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); title.blur(); } });
    const head = h('div', { class: 'inline-db-head' }, h('span', { class: 'inline-db-ic' }, db.icon || '▦'), title,
      h('a', { class: 'icon-btn small', href: '#/' + db.id, title: 'Open as full page' }, '↗'));
    const root = h('div', { class: 'db inline' });
    box.append(head, root);
    new DatabaseView(root, db, this.app, { inline: true });
    return box;
  }

  // Side-by-side columns; each column is its own little editor over the column's blocks
  renderColumns(b) {
    if (!Array.isArray(b.cols) || !b.cols.length) b.cols = [[], []];
    const row = isolate(h('div', { class: 'cols', style: `grid-template-columns:repeat(${b.cols.length}, minmax(0, 1fr))` }));
    b.cols.forEach((col, i) => {
      const cell = h('div', { class: 'col' });
      row.append(cell);
      const outer = this;
      // look the column up each time, so edits land in the page's current blocks even after a teammate's change
      const view = { id: this.page.id, get blocks() { const cb = outer.blocks.find((x) => x.id === b.id); if (cb && !cb.cols[i]) cb.cols[i] = []; return cb ? cb.cols[i] : col; } };
      const ed = new Editor(cell, view, this.app);
      ed.parent = this; ed.colOf = b; ed.colIndex = i;
    });
    return row;
  }

  renderTable(b) {
    if (!b.rows || !b.rows.length) b.rows = [['', '', ''], ['', '', ''], ['', '', '']];
    const table = h('table', { class: 'tblk' + (b.header !== false ? ' has-head' : '') });
    b.rows.forEach((row, r) => {
      const tr = h('tr');
      row.forEach((cell, c) => {
        const td = h(r === 0 && b.header !== false ? 'th' : 'td', { contenteditable: 'true', html: sanitize(cell || '') });
        td.addEventListener('input', () => { b.rows[r][c] = td.innerHTML; this.save(); });
        td.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Tab') {
            e.preventDefault();
            const cells = [...table.querySelectorAll('th,td')];
            const next = cells[cells.indexOf(td) + (e.shiftKey ? -1 : 1)];
            if (next) setCaret(next, 'end');
            else { b.rows.push(b.rows[0].map(() => '')); this.save(); this.render(); this.el(b.id).querySelectorAll('td')[b.rows[0].length * (b.rows.length - 2)]?.focus(); }
          }
        });
        tr.append(td);
      });
      table.append(tr);
    });
    const tools = h('div', { class: 'tblk-tools' },
      h('button', { onclick: () => { b.rows.push(b.rows[0].map(() => '')); this.save(); this.render(); } }, '+ Row'),
      h('button', { onclick: () => { b.rows.forEach((r) => r.push('')); this.save(); this.render(); } }, '+ Column'),
      h('button', { onclick: () => { if (b.rows.length > 1) { b.rows.pop(); this.save(); this.render(); } } }, '− Row'),
      h('button', { onclick: () => { if (b.rows[0].length > 1) { b.rows.forEach((r) => r.pop()); this.save(); this.render(); } } }, '− Column'),
      h('button', { onclick: () => { b.header = b.header === false; this.save(); this.render(); } }, b.header === false ? 'Header row: off' : 'Header row: on'));
    return h('div', { style: 'flex:1;min-width:0' }, h('div', { class: 'tblk-wrap' }, table), tools);
  }

  renderFile(b) {
    if (b.uploading && !UPLOADING.has(b.id)) return h('div', { class: 'file-card empty' }, h('span', { class: 'file-ic' }, '⚠'), h('div', { class: 'file-meta' }, h('div', { class: 'file-name' }, b.name), h('div', { class: 'file-sub' }, 'Upload did not finish. Delete this block and attach the file again.')));
    if (b.uploading) return h('div', { class: 'file-card uploading' }, h('span', { class: 'file-ic' }, '⏳'), h('div', { class: 'file-meta' }, h('div', { class: 'file-name' }, b.name), h('div', { class: 'file-sub' }, 'Uploading… ' + fmtSize(b.size))));
    if (!b.src) {
      const pick = h('input', { type: 'file', accept: FILE_ACCEPT, multiple: true, class: 'hidden' });
      pick.addEventListener('change', () => { if (pick.files.length) this.attachFiles([...pick.files], b.id, true); });
      return h('div', { class: 'file-card empty', onclick: () => pick.click() }, h('span', { class: 'file-ic' }, '📎'),
        h('div', { class: 'file-meta' }, h('div', { class: 'file-name' }, 'Attach a file'), h('div', { class: 'file-sub' }, 'PDF, Word, Excel, PowerPoint, CSV, ZIP, audio or video · up to 25 MB · or drop files on the page')), pick);
    }
    const ext = (b.name.match(/\.(\w+)$/) || [])[1]?.toLowerCase() || '';
    const icon = { pdf: '📕', doc: '📘', docx: '📘', odt: '📘', rtf: '📘', xls: '📗', xlsx: '📗', ods: '📗', csv: '📗', ppt: '📙', pptx: '📙', odp: '📙', zip: '🗜', mp3: '🎵', m4a: '🎵', wav: '🎵', mp4: '🎬', mov: '🎬' }[ext] || '📄';
    const url = safeUrl(b.src);
    const box = h('div', { class: 'file-wrap' });
    const card = h('div', { class: 'file-card' }, h('span', { class: 'file-ic' }, icon),
      h('div', { class: 'file-meta' }, h('a', { class: 'file-name', href: url, target: '_blank', rel: 'noopener' }, b.name), h('div', { class: 'file-sub' }, [ext.toUpperCase(), fmtSize(b.size)].filter(Boolean).join(' · '))),
      ext === 'pdf' ? h('button', { class: 'btn', onclick: () => { b.preview = !b.preview; this.save(); this.render(); } }, b.preview ? 'Hide preview' : 'Preview') : null,
      h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener', download: b.name }, '⬇ Open'));
    box.append(card);
    if (ext === 'pdf' && b.preview) box.append(h('iframe', { class: 'file-preview', src: url, title: b.name, loading: 'lazy' }));
    if (['mp3', 'm4a', 'wav'].includes(ext)) box.append(h('audio', { controls: true, preload: 'none', src: url, class: 'file-media' }));
    if (['mp4', 'mov'].includes(ext)) box.append(h('video', { controls: true, preload: 'metadata', src: url, class: 'file-media' }));
    return box;
  }
  // Upload files and put a file block (or image block) for each after `afterId`.
  async attachFiles(files, afterId, replaceEmpty = false) {
    if (!filesEnabled()) { toast('File attachments need the shared Hive file storage.'); return; }
    let prev = afterId;
    for (const f of files) {
      if (f.type.startsWith('image/') && !/heic/i.test(f.type)) {
        const src = await imageFileToSrc(f);
        const nb = this.insertAfter(prev, { type: 'image', src }, false); prev = nb.id; continue;
      }
      let b;
      const cur = this.blocks.find((x) => x.id === prev);
      if (replaceEmpty && cur && (cur.type === 'file' && !cur.src || cur.type === 'p' && !textOf(cur.html).trim())) { b = cur; b.type = 'file'; b.html = ''; replaceEmpty = false; }
      else { b = { id: uid(), type: 'file', html: '' }; this.blocks.splice(this.idx(prev) + 1, 0, b); }
      Object.assign(b, { name: f.name, size: f.size, uploading: true });
      UPLOADING.add(b.id);
      prev = b.id;
      this.render();
      try {
        const out = await uploadFile(f);
        Object.assign(b, { src: out.url, name: out.name, size: out.size, mime: out.type });
        delete b.uploading; UPLOADING.delete(b.id);
        this.save();
      } catch (e) {
        toast(e.message, 5000); UPLOADING.delete(b.id);
        const i = this.idx(b.id); if (i >= 0) this.blocks.splice(i, 1);
        if (!this.blocks.length) this.blocks.push({ id: uid(), type: 'p', html: '' });
      }
      this.render();
    }
  }

  renderImage(b) {
    if (b.src) {
      const cap = h('div', { class: 'bc-cap', contenteditable: 'true', 'data-field': 'caption', html: sanitize(b.caption || '') });
      cap.addEventListener('input', () => { b.caption = cap.innerHTML; this.save(); });
      return h('div', { style: 'flex:1' }, h('img', { src: safeUrl(b.src), loading: 'lazy', alt: textOf(b.caption || '') }), cap);
    }
    const file = h('input', { type: 'file', accept: 'image/*', class: 'hidden' });
    file.addEventListener('change', async () => {
      if (!file.files[0]) return;
      b.src = await imageFileToSrc(file.files[0]);
      this.save(); this.render();
    });
    const url = h('input', { type: 'text', placeholder: 'Paste an image link and press Enter', style: 'flex:1;padding:6px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg)' });
    url.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { const u = safeUrl(url.value); if (u) { b.src = u; this.save(); this.render(); } else toast('Use an https:// image link'); }
    });
    return h('div', { style: 'flex:1;display:flex;gap:8px;background:var(--bg-soft);padding:12px;border-radius:6px' },
      h('button', { class: 'btn', onclick: () => file.click() }, 'Upload'), url, file);
  }

  /* ---- structure ops ---- */
  insertAfter(id, data, focus = true, openSlash = false) {
    const nb = { id: uid(), html: '', ...data };
    const i = id ? this.idx(id) : this.blocks.length - 1;
    this.blocks.splice(i + 1, 0, nb);
    this.save();
    this.render(focus && TEXTUAL.has(nb.type) ? { id: nb.id, offset: 0 } : null);
    if (openSlash) this.openSlash(nb.id);
    return nb;
  }
  appendEmpty() {
    const last = this.blocks[this.blocks.length - 1];
    if (last && last.type === 'p' && !last.html) return this.focus(last.id);
    this.insertAfter(last?.id, { type: 'p' });
  }
  removeBlock(id) {
    const i = this.idx(id);
    if (i < 0) return;
    this.blocks.splice(i, 1);
    if (!this.blocks.length) this.blocks.push({ id: uid(), type: 'p', html: '' });
    this.save();
  }
  setType(b, type) {
    if (b.type === 'code' && type !== 'code') b.html = esc(textOf(b.html));
    b.type = type;
    if (type === 'callout' && !b.icon) b.icon = '💡';
    if (!TEXTUAL.has(type)) b.html = '';
    this.save();
    this.render(TEXTUAL.has(type) ? { id: b.id } : null);
  }

  /* ---- events ---- */
  bind() {
    const w = this.wrap;
    w.addEventListener('input', (e) => this.onInput(e));
    w.addEventListener('keydown', (e) => this.onKey(e));
    w.addEventListener('paste', (e) => this.onPaste(e));
    w.addEventListener('click', (e) => {
      const a = e.target.closest('a[href]');
      if (!a || !(a.closest('.bc') || a.closest('.tblk'))) return;
      const internal = (a.getAttribute('href') || '').startsWith('#');
      if (internal) { e.preventDefault(); location.hash = a.getAttribute('href'); return; }
      if (e.ctrlKey || e.metaKey || !a.closest('[contenteditable=true]:focus')) { window.open(a.href, '_blank', 'noopener'); e.preventDefault(); }
    });
    // drag to reorder
    let dragId = null;
    w.addEventListener('dragstart', (e) => {
      const blk = e.target.closest?.('.block');
      if (!blk || !e.target.classList?.contains('drag')) return;
      dragId = blk.dataset.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', 'block');
      e.dataTransfer.setDragImage(blk, 0, 0);
    });
    w.addEventListener('dragover', (e) => {
      if (!dragId) return;
      e.preventDefault();
      w.querySelectorAll('.drop-above,.drop-below').forEach((x) => x.classList.remove('drop-above', 'drop-below'));
      const blk = e.target.closest('.block');
      if (!blk) return;
      const r = blk.getBoundingClientRect();
      blk.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-above' : 'drop-below');
    });
    w.addEventListener('dragover', (e) => { if (!dragId && e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
    w.addEventListener('drop', (e) => {
      if (!dragId && e.dataTransfer?.files?.length) {
        e.preventDefault();
        const blk = e.target.closest('.block');
        this.attachFiles([...e.dataTransfer.files], blk?.dataset.id || this.blocks.at(-1)?.id);
        return;
      }
      if (!dragId) return;
      e.preventDefault();
      const blk = e.target.closest('.block');
      const above = blk?.classList.contains('drop-above');
      if (blk && blk.dataset.id !== dragId) {
        const [moved] = this.blocks.splice(this.idx(dragId), 1);
        let j = this.idx(blk.dataset.id);
        this.blocks.splice(above ? j : j + 1, 0, moved);
        this.save();
      }
      dragId = null;
      this.render();
    });
    w.addEventListener('dragend', () => { dragId = null; w.querySelectorAll('.drop-above,.drop-below').forEach((x) => x.classList.remove('drop-above', 'drop-below')); });
    // floating format bar on selection
    const onSel = () => {
      if (!this.wrap.isConnected) { document.removeEventListener('selectionchange', onSel); return; }
      clearTimeout(this.selT);
      this.selT = setTimeout(() => this.maybeFormatBar(), 180);
    };
    document.addEventListener('selectionchange', onSel);
  }

  blockOf(target) {
    const el = target.closest?.('.block');
    if (!el) return {};
    const b = this.blocks.find((x) => x.id === el.dataset.id);
    return { el, b, bc: target.closest('.bc') };
  }

  onInput(e) {
    const { b, bc } = this.blockOf(e.target);
    if (!b || !bc) return;
    const field = bc.dataset.field;
    if (field === 'body') b.body = bc.innerHTML;
    else if (field === 'caption') return;
    else b.html = b.type === 'code' ? esc(bc.innerText) : bc.innerHTML;
    if (!field) {
      b.html = cleanHtml(b.html);
      // markdown shortcuts
      if (e.inputType === 'insertText' && e.data === ' ' && b.type !== 'code') {
        const off = caretOffset(bc);
        const before = bc.textContent.slice(0, off - 1);
        const map = { '#': 'h1', '##': 'h2', '###': 'h3', '-': 'bullet', '*': 'bullet', '+': 'bullet', '[]': 'todo', '[ ]': 'todo', '>': 'toggle', '"': 'quote', '|': 'quote', '```': 'code', '!': 'callout' };
        let type = map[before] || (/^\d+[.)]$/.test(before) ? 'number' : null);
        if (type && b.type === 'p') {
          deleteFromStart(bc, off);
          b.html = cleanHtml(bc.innerHTML);
          this.setType(b, type);
          this.focus(b.id, 0);
          return;
        }
      }
      if (e.inputType === 'insertText' && e.data === '-' && bc.textContent === '---' && b.type === 'p') {
        b.html = '';
        b.type = 'divider';
        const nb = this.insertAfter(b.id, { type: 'p' });
        this.focus(nb.id, 0);
        return;
      }
      if (this.slash && this.slash.id === b.id) this.updateSlash(bc);
      else if (e.inputType === 'insertText' && e.data === '/') {
        const off = caretOffset(bc);
        const prev = bc.textContent[off - 2];
        if (!prev || /\s/.test(prev)) this.openSlash(b.id, off - 1);
      }
    }
    this.save();
  }

  onKey(e) {
    const { b, bc, el } = this.blockOf(e.target);
    if (!b || !bc || bc.dataset.field === 'caption') return;
    if (this.slash && menu.isOpen && menu.key(e)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'e') { e.preventDefault(); this.wrapSel('code'); return; }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'h') { e.preventDefault(); this.wrapSel('mark'); return; }
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopPropagation(); this.linkPrompt(bc); return; }
    if (mod && e.key === 'd') { e.preventDefault(); this.duplicate(b); return; }
    if (mod && e.key === 'Enter' && b.type === 'todo') { e.preventDefault(); b.checked = !b.checked; this.save(); this.render({ id: b.id, offset: caretOffset(bc) }); return; }
    if (bc.dataset.field === 'body') return; // toggle body: plain multi-line editing

    if (b.type === 'code') {
      if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); return; }
      if (e.key === 'Enter' && !e.shiftKey && !mod) { e.preventDefault(); document.execCommand('insertText', false, '\n'); return; }
      if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); this.insertAfter(b.id, { type: 'p' }); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && b.type !== 'code') {
      e.preventDefault();
      if (!textOf(b.html).trim() && b.type !== 'p') { this.setType(b, 'p'); return; }
      const off = caretOffset(bc);
      if (off === 0 && textOf(b.html).length) {
        // insert an empty block above, keep caret here
        const nb = { id: uid(), type: CONTINUES.has(b.type) ? b.type : 'p', html: '' };
        this.blocks.splice(this.idx(b.id), 0, nb);
        this.save(); this.render({ id: b.id, offset: 0 });
        return;
      }
      const s = getSelection();
      const r = s.getRangeAt(0);
      r.deleteContents();
      const after = document.createRange();
      after.setStart(r.endContainer, r.endOffset);
      after.setEnd(bc, bc.childNodes.length);
      const tmp = document.createElement('div');
      tmp.append(after.extractContents());
      b.html = cleanHtml(bc.innerHTML);
      const type = CONTINUES.has(b.type) ? b.type : 'p';
      if (b.type === 'toggle' && !b.open) { b.open = false; }
      this.insertAfter(b.id, { type, html: cleanHtml(tmp.innerHTML) });
      return;
    }
    if (e.key === 'Backspace' && caretOffset(bc) === 0 && getSelection().isCollapsed) {
      const i = this.idx(b.id);
      if (b.type !== 'p') { e.preventDefault(); this.setType(b, 'p'); this.focus(b.id, 0); return; }
      const prev = this.blocks[i - 1];
      if (!prev) return;
      e.preventDefault();
      if (!TEXTUAL.has(prev.type)) {
        if (!b.html) { this.removeBlock(b.id); this.render(); }
        else { this.removeBlock(prev.id); this.render({ id: b.id, offset: 0 }); }
        return;
      }
      const joinAt = textOf(prev.html).length;
      prev.html = cleanHtml((prev.html || '') + (b.html || ''));
      this.removeBlock(b.id);
      this.render({ id: prev.id, offset: joinAt });
      return;
    }
    if (e.key === 'Delete' && getSelection().isCollapsed && caretOffset(bc) === bc.textContent.length) {
      const next = this.blocks[this.idx(b.id) + 1];
      if (next && TEXTUAL.has(next.type)) {
        e.preventDefault();
        const at = textOf(b.html).length;
        b.html = cleanHtml((b.html || '') + (next.html || ''));
        this.removeBlock(next.id);
        this.render({ id: b.id, offset: at });
      }
      return;
    }
    if (e.key === 'ArrowUp' && !e.shiftKey && onFirstLine(bc)) {
      const prev = this.prevTextual(b.id);
      if (prev) { e.preventDefault(); this.focus(prev.id, 'end'); }
      else { e.preventDefault(); this.app.focusTitle(); }
      return;
    }
    if (e.key === 'ArrowDown' && !e.shiftKey && onLastLine(bc)) {
      const next = this.nextTextual(b.id);
      if (next) { e.preventDefault(); this.focus(next.id, 0); }
      return;
    }
    if (e.key === 'Tab') e.preventDefault();
    if (e.key === 'Escape') bc.blur();
  }
  prevTextual(id) { for (let i = this.idx(id) - 1; i >= 0; i--) if (TEXTUAL.has(this.blocks[i].type)) return this.blocks[i]; }
  nextTextual(id) { for (let i = this.idx(id) + 1; i < this.blocks.length; i++) if (TEXTUAL.has(this.blocks[i].type)) return this.blocks[i]; }

  async onPaste(e) {
    const { b, bc } = this.blockOf(e.target);
    if (!b || !bc) return;
    const items = [...(e.clipboardData?.items || [])];
    const img = items.find((i) => i.type.startsWith('image/'));
    if (img) {
      e.preventDefault();
      const src = await imageFileToSrc(img.getAsFile());
      this.insertAfter(b.id, { type: 'image', src }, false);
      return;
    }
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); this.attachFiles(files, b.id); return; }
    const text = e.clipboardData.getData('text/plain');
    e.preventDefault();
    if (!text) return;
    if (b.type === 'code' || bc.dataset.field || !text.includes('\n')) {
      document.execCommand('insertText', false, text);
      return;
    }
    const nbs = mdToBlocks(text);
    if (!nbs.length) return;
    let i = this.idx(b.id);
    if (!b.html && b.type === 'p') { this.blocks.splice(i, 1, ...nbs); }
    else this.blocks.splice(i + 1, 0, ...nbs);
    this.save();
    const last = nbs[nbs.length - 1];
    this.render(TEXTUAL.has(last.type) ? { id: last.id } : null);
  }

  /* ---- slash menu ---- */
  slashItems(b) {
    const turn = (type) => () => this.applySlash(b, type);
    const items = [{ heading: 'Basic blocks' }];
    for (const [type, t] of Object.entries(TYPES)) items.push({ label: t.label, icon: t.icon, keywords: t.kw + ' ' + type, action: turn(type) });
    items.push({ heading: 'Pages & data' },
      { label: 'Page', icon: '📄', sub: 'Create a sub-page inside this page', keywords: 'subpage new', action: () => this.applySlash(b, 'newpage') },
      { label: 'Database – inline', icon: '▦', sub: 'A table, board or calendar right here on this page', keywords: 'table board kanban calendar gallery db inline embed', action: () => this.applySlash(b, 'inlinedb') },
      { label: 'Database – full page', icon: '🗂', sub: 'A new database as its own sub-page', keywords: 'table board kanban calendar gallery db', action: () => this.applySlash(b, 'newdb') },
      { label: 'Linked view of database', icon: '↗▦', sub: 'Show an existing database here', keywords: 'linked embed existing database view db', action: () => this.applySlash(b, 'linkdb') },
      { label: 'Link to page', icon: '↗', sub: 'Link an existing page', keywords: 'mention reference', action: () => this.applySlash(b, 'link') },
      { heading: 'Layout' },
      { label: '2 columns', icon: '◫', sub: 'Put blocks side by side', keywords: 'columns layout side grid', action: () => this.applySlash(b, 'cols2') },
      { label: '3 columns', icon: '▥', sub: 'Three blocks side by side', keywords: 'columns layout side grid', action: () => this.applySlash(b, 'cols3') });
    return items;
  }
  openSlash(id, offset = 0) {
    const b = this.blocks.find((x) => x.id === id);
    const el = this.el(id);
    if (!b || !el) return;
    this.slash = { id, offset };
    const sel = getSelection();
    const rect = sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
    const anchor = rect && rect.width + rect.height > 0 ? rect : el.querySelector('.bc') || el;
    menu.open(this.slashItems(b), anchor, { onClose: () => { this.slash = null; } });
  }
  updateSlash(bc) {
    const text = bc.textContent;
    const { offset } = this.slash;
    if (text[offset] !== '/') return menu.close();
    const q = text.slice(offset + 1, caretOffset(bc));
    if (q.length > 24 || /\s{2}/.test(q)) return menu.close();
    menu.render(q);
    if (!menu.shown.length && q.length > 3) menu.close();
  }
  applySlash(b, type) {
    const bc = this.el(b.id)?.querySelector('.bc');
    const { offset = 0 } = this.slash || {};
    this.slash = null;
    if (bc) {
      // strip "/query" from the block
      const text = bc.textContent;
      const q = menu.filter || '';
      let end = offset + 1;
      if (q && text.slice(offset + 1, offset + 1 + q.length) === q) end += q.length; // the typed query, spaces included
      else while (end < text.length && !/\s/.test(text[end])) end++;
      const r = document.createRange();
      const pos = (o) => {
        const walker = document.createTreeWalker(bc, NodeFilter.SHOW_TEXT);
        let n, left = o;
        while ((n = walker.nextNode())) { if (left <= n.length) return [n, left]; left -= n.length; }
        return [bc, bc.childNodes.length];
      };
      r.setStart(...pos(offset)); r.setEnd(...pos(end));
      r.deleteContents();
      b.html = cleanHtml(b.type === 'code' ? esc(bc.innerText) : bc.innerHTML);
    }
    const empty = !textOf(b.html).trim();
    if (type === 'inlinedb' || type === 'linkdb' || type === 'cols2' || type === 'cols3') {
      const put = (nb) => {
        if (empty && b.type === 'p') { const i = this.idx(b.id); this.blocks.splice(i, 1, nb); }
        else this.blocks.splice(this.idx(b.id) + 1, 0, nb);
        if (this.idx(nb.id) === this.blocks.length - 1) this.blocks.push({ id: uid(), type: 'p', html: '' }); // room to keep typing below
        this.save(); this.render();
      };
      if (type === 'cols2' || type === 'cols3') {
        const n = type === 'cols2' ? 2 : 3;
        put({ id: uid(), type: 'columns', html: '', cols: Array.from({ length: n }, () => [{ id: uid(), type: 'p', html: '' }]) });
        return;
      }
      if (type === 'inlinedb') {
        const db = this.store.create({ parentId: this.page.id, kind: 'db', title: '' });
        put({ id: uid(), type: 'dbview', pageId: db.id, html: '' });
        setTimeout(() => this.el(this.blocks.find((x) => x.pageId === db.id)?.id)?.querySelector('.inline-db-title')?.focus(), 50);
        return;
      }
      const dbs = this.store.all().filter((p) => p.kind === 'db' && !this.store.isTrashed(p) && !p.template && !p.meetings);
      const anchor = bc || this.el(b.id);
      menu.open([...dbs.map((d) => ({ label: d.title || 'Untitled', icon: d.icon || '▦', action: () => put({ id: uid(), type: 'dbview', pageId: d.id, html: '' }) })),
        ...this.store.all().filter((p) => p.meetings).map((d) => ({ label: d.title || 'Meetings', icon: '📅', action: () => put({ id: uid(), type: 'dbview', pageId: d.id, html: '' }) }))],
      anchor, { input: 'Which database?', width: 300 });
      return;
    }
    if (type === 'newpage' || type === 'newdb' || type === 'link') {
      const place = (pageId) => {
        if (empty && b.type === 'p') { b.type = 'page'; b.pageId = pageId; b.html = ''; }
        else this.blocks.splice(this.idx(b.id) + 1, 0, { id: uid(), type: 'page', pageId, html: '' });
        this.save();
      };
      if (type === 'link') {
        this.app.pagePicker(bc || this.el(b.id), (pid) => { place(pid); this.render(); });
        return;
      }
      const np = this.store.create({ parentId: this.page.id, kind: type === 'newdb' ? 'db' : 'page' });
      place(np.id);
      this.app.go(np.id, { focusTitle: true });
      return;
    }
    if (empty || !TEXTUAL.has(type)) {
      if (empty) this.setType(b, type);
      else this.insertAfter(b.id, { type });
      if (type === 'divider') this.insertAfter(b.id, { type: 'p' });
      if (type === 'image' || type === 'file') this.render();
      if (type === 'file') { const nb = empty ? b : this.blocks[this.idx(b.id) + 1]; setTimeout(() => this.el(nb?.id)?.querySelector('.file-card.empty input')?.click(), 0); }
    } else {
      this.insertAfter(b.id, { type, icon: type === 'callout' ? '💡' : undefined });
    }
  }

  /* ---- block menu ---- */
  blockMenu(b, anchor) {
    const target = (b.type === 'page' || b.type === 'dbview') && this.store.get(b.pageId);
    const extra = [];
    if (b.type === 'page' && target?.kind === 'db') extra.push({ label: 'Show database inline', icon: '▦', action: () => { b.type = 'dbview'; this.save(); this.render(); } });
    if (b.type === 'dbview') extra.push({ label: 'Show as a page link', icon: '↗', action: () => { b.type = 'page'; this.save(); this.render(); } }, { label: 'Open as full page', icon: '⤢', action: () => this.app.go(b.pageId) });
    if (b.type === 'columns') extra.push(
      { label: 'Add a column', icon: '＋', action: () => { if (b.cols.length < 5) b.cols.push([{ id: uid(), type: 'p', html: '' }]); this.save(); this.render(); } },
      { label: 'Remove last column', icon: '－', action: () => { if (b.cols.length > 1) { const last = b.cols.pop(); b.cols[b.cols.length - 1].push(...last.filter((x) => x.type !== 'p' || textOf(x.html).trim())); } this.save(); this.render(); } },
      { label: 'Undo columns (stack blocks)', icon: '☰', action: () => this.unwrapColumns(b) });
    if (this.colOf) extra.push({ label: 'Move to next column', icon: '→', action: () => this.moveToColumn(b, 1) }, { label: 'Move to previous column', icon: '←', action: () => this.moveToColumn(b, -1) });
    if (!this.colOf && !STRUCTURAL.has(b.type)) extra.push({ label: 'Put in columns', icon: '◫', sub: 'This block on the left, an empty column on the right', action: () => {
      const i = this.idx(b.id); this.blocks.splice(i, 1, { id: uid(), type: 'columns', html: '', cols: [[b], [{ id: uid(), type: 'p', html: '' }]] }); this.save(); this.render(); } });
    const items = [
      ...extra, ...(extra.length ? [{ sep: true }] : []),
      { label: 'Comment', icon: '💬', action: () => this.app.comments?.openPanel(this.page.id, b.id) },
      { label: 'Delete', icon: '🗑', danger: true, action: () => { this.removeBlock(b.id); this.render(); } },
      { label: 'Duplicate', icon: '⧉', sub: 'Ctrl+D', action: () => this.duplicate(b) },
      { label: 'Move up', icon: '↑', action: () => this.move(b, -1) },
      { label: 'Move down', icon: '↓', action: () => this.move(b, 1) },
      { heading: 'Turn into' },
      ...Object.entries(TYPES).filter(([t]) => TEXTUAL.has(t)).map(([type, t]) => ({ label: t.label, icon: t.icon, keywords: 'turn ' + t.kw, action: () => this.setType(b, type) })),
      { heading: 'Background' },
      { label: 'Default', icon: ' ', keywords: 'color', action: () => { delete b.color; this.save(); this.render(); } },
      ...colorNames.map((c) => ({ label: c[0].toUpperCase() + c.slice(1), icon: h('span', { style: `display:block;width:16px;height:16px;border-radius:3px;background:${COLORS[c][0]}` }), keywords: 'color background', action: () => { b.color = c; this.save(); this.render(); } })),
    ];
    menu.open(items, anchor, { input: 'Search actions…' });
  }
  unwrapColumns(b) {
    const i = this.idx(b.id);
    const flat = b.cols.flat().filter((x) => x.type !== 'p' || textOf(x.html).trim());
    this.blocks.splice(i, 1, ...(flat.length ? flat : [{ id: uid(), type: 'p', html: '' }]));
    this.save(); this.render();
  }
  moveToColumn(b, d) {
    const cols = this.colOf.cols, j = this.colIndex + d;
    if (j < 0 || j >= cols.length) return toast(d > 0 ? 'This is the last column' : 'This is the first column');
    this.removeBlock(b.id);
    const dest = cols[j];
    if (dest.length === 1 && dest[0].type === 'p' && !textOf(dest[0].html).trim()) dest.splice(0, 1, b); else dest.push(b);
    this.save(); this.parent.render();
  }
  duplicate(b) {
    const copy = JSON.parse(JSON.stringify(b));
    copy.id = uid();
    this.blocks.splice(this.idx(b.id) + 1, 0, copy);
    this.save();
    this.render(TEXTUAL.has(copy.type) ? { id: copy.id } : null);
  }
  move(b, d) {
    const i = this.idx(b.id), j = i + d;
    if (j < 0 || j >= this.blocks.length) return;
    [this.blocks[i], this.blocks[j]] = [this.blocks[j], this.blocks[i]];
    this.save(); this.render();
  }

  /* ---- inline formatting ---- */
  wrapSel(tag) {
    const s = getSelection();
    if (!s.rangeCount || s.isCollapsed) return;
    const r = s.getRangeAt(0);
    const parent = (r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement).closest(tag);
    if (parent) { parent.replaceWith(...parent.childNodes); }
    else {
      const w = document.createElement(tag);
      w.append(r.extractContents());
      r.insertNode(w);
    }
    const bc = (r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement)?.closest('.bc');
    bc?.dispatchEvent(new InputEvent('input', { bubbles: true }));
  }
  linkPrompt(bc) {
    const s = getSelection();
    if (!s.rangeCount || s.isCollapsed) { toast('Select some text first'); return; }
    const range = s.getRangeAt(0).cloneRange();
    textPrompt(range.getBoundingClientRect(), {
      placeholder: 'Paste link (https://…) and press Enter',
      onSubmit: (url) => {
        s.removeAllRanges(); s.addRange(range);
        if (!url) document.execCommand('unlink');
        else if (/^(https?:|mailto:)/i.test(url) || /^[\w.-]+\.[a-z]{2,}/i.test(url)) document.execCommand('createLink', false, /^[a-z]+:/i.test(url) ? url : 'https://' + url);
        else toast('That does not look like a link');
        bc.dispatchEvent(new InputEvent('input', { bubbles: true }));
      },
    });
  }
  maybeFormatBar() {
    const s = getSelection();
    const bar = document.getElementById('fmtbar') || document.body.appendChild(h('div', { id: 'fmtbar', class: 'popup hidden', style: 'display:flex;gap:2px;padding:4px;min-width:0' }));
    if (!s.rangeCount || s.isCollapsed || !this.wrap.isConnected) { bar.classList.add('hidden'); return; }
    const node = s.anchorNode?.nodeType === 1 ? s.anchorNode : s.anchorNode?.parentElement;
    const bc = node?.closest('.bc');
    if (!bc || bc.closest('.blocks') !== this.wrap || this.blockOf(bc).b?.type === 'code') { if (!bc || !this.wrap.contains(bc)) bar.classList.add('hidden'); return; }
    bar.innerHTML = '';
    const btn = (label, title, fn, style = '') => {
      const x = h('button', { class: 'icon-btn', title, style }, label);
      x.addEventListener('mousedown', (e) => { e.preventDefault(); fn(); bc.dispatchEvent(new InputEvent('input', { bubbles: true })); });
      bar.append(x);
    };
    btn('B', 'Bold (Ctrl+B)', () => document.execCommand('bold'), 'font-weight:700');
    btn('i', 'Italic (Ctrl+I)', () => document.execCommand('italic'), 'font-style:italic');
    btn('U', 'Underline (Ctrl+U)', () => document.execCommand('underline'), 'text-decoration:underline');
    btn('S', 'Strikethrough', () => document.execCommand('strikeThrough'), 'text-decoration:line-through');
    btn('</>', 'Inline code (Ctrl+E)', () => this.wrapSel('code'), 'font-family:var(--mono);font-size:12px');
    btn('🖍', 'Highlight (Ctrl+Shift+H)', () => this.wrapSel('mark'));
    btn('🔗', 'Link (Ctrl+K)', () => { bar.classList.add('hidden'); this.linkPrompt(bc); });
    const r = s.getRangeAt(0).getBoundingClientRect();
    bar.classList.remove('hidden');
    bar.style.top = Math.max(8, r.top - 42) + 'px';
    bar.style.left = Math.max(8, Math.min(innerWidth - bar.offsetWidth - 8, r.left + r.width / 2 - bar.offsetWidth / 2)) + 'px';
  }
}
