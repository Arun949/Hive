// Comments, @mentions and the Inbox. Comments live inside the page (page.comments) so they sync
// and merge like everything else: [{ id, blockId, parent, by, text, ts, resolved }]
import { uid } from './store.js';
import { h, esc, textOf, timeAgo } from './util.js';
import { toast } from './ui.js';

const short = (email) => (email || 'someone').split('@')[0];
const MENTION_RE = /@([\w.+-]+@[\w-]+\.[\w.]+|[\w.+-]+)/g;

export class Comments {
  constructor(app) {
    this.app = app;
    this.open = false;
    this.seenKey = 'hive:inboxSeen';
  }
  get store() { return this.app.store; }
  get me() { return this.store.userName || ''; }

  // Everyone we know of: people who edited pages, wrote comments, or are meeting attendees.
  members() {
    const set = new Set();
    for (const p of this.store.all()) {
      if (p.updatedBy) set.add(p.updatedBy);
      (p.comments || []).forEach((c) => c.by && set.add(c.by));
      Object.values(p.props || {}).forEach((v) => String(v || '').split(/[\s,;]+/).forEach((x) => /^[^@\s]+@[^@\s]+\.\w+$/.test(x) && set.add(x)));
    }
    if (this.me) set.add(this.me);
    return [...set].sort();
  }
  mentions(text) {
    const out = new Set(); const members = this.members();
    for (const m of text.matchAll(MENTION_RE)) {
      const tag = m[1].toLowerCase();
      const hit = members.find((e) => e.toLowerCase() === tag || short(e).toLowerCase() === tag);
      if (hit) out.add(hit);
    }
    return [...out];
  }
  list(page) { return (page?.comments || []).slice().sort((a, b) => a.ts - b.ts); }

  add(pageId, { blockId = null, parent = null, text }) {
    const p = this.store.get(pageId); if (!p || !text.trim()) return;
    p.comments = p.comments || [];
    const c = { id: uid(), blockId, parent, by: this.me || 'guest', text: text.trim(), ts: Date.now(), resolved: false, mentions: this.mentions(text) };
    p.comments.push(c);
    this.store.touch(pageId, true);
    return c;
  }
  setResolved(pageId, threadId, resolved) {
    const p = this.store.get(pageId); const c = p?.comments?.find((x) => x.id === threadId);
    if (c) { c.resolved = resolved; this.store.touch(pageId, true); }
  }
  remove(pageId, id) {
    const p = this.store.get(pageId); if (!p?.comments) return;
    p.comments = p.comments.filter((x) => x.id !== id && x.parent !== id);
    this.store.touch(pageId, true);
  }

  /* ---------- block badges ---------- */
  decorate(editor) {
    const p = editor.page;
    editor.wrap.querySelectorAll('.cm-badge').forEach((b) => b.remove());
    const counts = {};
    for (const c of p.comments || []) if (c.blockId && !c.parent && !c.resolved) counts[c.blockId] = (counts[c.blockId] || 0) + 1 + (p.comments.filter((r) => r.parent === c.id).length);
    for (const [id, n] of Object.entries(counts)) {
      const el = editor.el(id); if (!el) continue;
      el.append(h('button', { class: 'cm-badge', title: 'Comments', contenteditable: 'false', onclick: (e) => { e.stopPropagation(); this.openPanel(p.id, id); } }, '💬 ' + n));
    }
  }

  /* ---------- side panel ---------- */
  openPanel(pageId, focusBlock = null) {
    this.app.ai?.close();
    this.open = true; this.focusBlock = focusBlock;
    this.render(pageId);
  }
  close() { this.open = false; document.getElementById('cmPanel')?.remove(); document.body.classList.remove('cm-open'); }
  refresh() { if (this.open) this.render(this.app.current); }

  input(placeholder, onSend) {
    const ta = h('textarea', { rows: 2, placeholder, class: 'cm-input' });
    const sug = h('div', { class: 'cm-sug hidden' });
    const update = () => {
      const m = ta.value.slice(0, ta.selectionStart).match(/@([\w.+-]*)$/);
      if (!m) { sug.classList.add('hidden'); return; }
      const q = m[1].toLowerCase();
      const opts = this.members().filter((e) => e.toLowerCase().includes(q)).slice(0, 6);
      sug.innerHTML = ''; sug.classList.toggle('hidden', !opts.length);
      opts.forEach((e) => sug.append(h('button', { onmousedown: (ev) => { ev.preventDefault();
        const before = ta.value.slice(0, ta.selectionStart).replace(/@([\w.+-]*)$/, '@' + short(e) + ' ');
        ta.value = before + ta.value.slice(ta.selectionStart); ta.focus(); ta.selectionStart = ta.selectionEnd = before.length; sug.classList.add('hidden');
      } }, h('b', {}, '@' + short(e)), h('span', {}, e))));
    };
    ta.addEventListener('input', update);
    const send = () => { if (ta.value.trim()) { onSend(ta.value); ta.value = ''; sug.classList.add('hidden'); } };
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
    return h('div', { class: 'cm-compose' }, sug, ta, h('button', { class: 'btn primary', onclick: send }, 'Send'));
  }
  textHtml(text) {
    return esc(text).replace(/@([\w.+-]+)/g, (m, n) => `<span class="cm-at">@${n}</span>`).replace(/\n/g, '<br>');
  }
  render(pageId) {
    const p = this.store.get(pageId);
    document.getElementById('cmPanel')?.remove();
    if (!p) return;
    document.body.classList.add('cm-open');
    const all = this.list(p);
    const threads = all.filter((c) => !c.parent);
    const showResolved = this.showResolved;
    const panel = h('aside', { id: 'cmPanel', class: 'cm-panel' },
      h('div', { class: 'cm-head' }, h('b', {}, '💬 Comments'),
        h('label', { class: 'cm-toggle' }, h('input', { type: 'checkbox', checked: !!showResolved, onchange: (e) => { this.showResolved = e.target.checked; this.render(pageId); } }), 'Show resolved'),
        h('button', { class: 'icon-btn', title: 'Close', onclick: () => this.close() }, '✕')));
    const body = h('div', { class: 'cm-body' });
    const visible = threads.filter((t) => showResolved || !t.resolved);
    if (!visible.length) body.append(h('div', { class: 'muted-note' }, this.focusBlock ? 'Start a comment on this block below.' : 'No comments yet. Comment on the whole page below, or on one block from its ⋮⋮ menu.'));
    for (const t of visible) {
      const blk = t.blockId && (p.blocks || []).find((b) => b.id === t.blockId);
      const msg = (c) => h('div', { class: 'cm-msg' },
        h('div', { class: 'cm-meta' }, h('b', {}, short(c.by)), h('span', {}, timeAgo(c.ts)),
          c.by === this.me ? h('button', { class: 'cm-del', title: 'Delete', onclick: () => { this.remove(pageId, c.id); this.render(pageId); } }, '🗑') : null),
        h('div', { class: 'cm-text', html: this.textHtml(c.text) }));
      const th = h('div', { class: 'cm-thread' + (t.resolved ? ' resolved' : '') + (this.focusBlock && t.blockId === this.focusBlock ? ' focus' : '') },
        blk ? h('div', { class: 'cm-quote', onclick: () => this.app.editor?.el(blk.id)?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }, '“' + (textOf(blk.html || '').slice(0, 90) || blk.type) + '”') : h('div', { class: 'cm-quote onpage' }, 'On this page'),
        msg(t), ...all.filter((r) => r.parent === t.id).map(msg),
        h('div', { class: 'cm-actions' },
          h('button', { class: 'btn', onclick: () => { this.setResolved(pageId, t.id, !t.resolved); this.render(pageId); } }, t.resolved ? '↺ Reopen' : '✓ Resolve')),
        t.resolved ? null : this.input('Reply… use @ to mention', (text) => { this.add(pageId, { blockId: t.blockId, parent: t.id, text }); this.render(pageId); }));
      body.append(th);
    }
    const fb = this.focusBlock && (p.blocks || []).find((b) => b.id === this.focusBlock);
    const newBox = h('div', { class: 'cm-new' },
      h('div', { class: 'cm-quote' + (fb ? '' : ' onpage') }, fb ? 'New comment on “' + (textOf(fb.html || '').slice(0, 60) || fb.type) + '”' : 'New comment on this page'),
      this.input('Write a comment… use @ to mention someone', (text) => {
        const c = this.add(pageId, { blockId: this.focusBlock, text });
        if (c?.mentions?.length) toast('Mentioned ' + c.mentions.map(short).join(', '));
        this.focusBlock = null; this.render(pageId); this.app.editor && this.decorate(this.app.editor);
      }));
    panel.append(body, newBox);
    document.body.append(panel);
    if (this.focusBlock) setTimeout(() => newBox.querySelector('textarea')?.focus(), 0);
    if (this.app.editor?.page?.id === pageId) this.decorate(this.app.editor);
    this.app.renderInboxBadge?.();
  }

  /* ---------- inbox ---------- */
  inbox() {
    const me = this.me; if (!me) return [];
    const items = [];
    for (const p of this.store.live()) {
      const cs = p.comments || [];
      const myThreads = new Set(cs.filter((c) => c.by === me).map((c) => c.parent || c.id));
      for (const c of cs) {
        if (c.by === me) continue;
        const mentioned = (c.mentions || []).includes(me);
        const reply = myThreads.has(c.parent || c.id);
        if (mentioned || reply) items.push({ page: p, c, why: mentioned ? 'mentioned you' : 'replied' });
      }
    }
    return items.sort((a, b) => b.c.ts - a.c.ts);
  }
  unread() { const seen = +localStorage.getItem(this.seenKey) || 0; return this.inbox().filter((x) => x.c.ts > seen).length; }
  openInbox(modal, closeModal) {
    const seen = +localStorage.getItem(this.seenKey) || 0;
    const items = this.inbox();
    localStorage.setItem(this.seenKey, Date.now());
    const body = h('div', { class: 'inbox' });
    if (!items.length) body.append(h('p', { class: 'muted' }, 'Nothing yet. When someone @mentions you or replies to your comment, it shows up here.'));
    items.slice(0, 50).forEach(({ page, c, why }) => body.append(h('button', { class: 'ib-item' + (c.ts > seen ? ' new' : ''), onclick: () => { closeModal(); this.app.go(page.id); setTimeout(() => this.openPanel(page.id, c.blockId), 200); } },
      h('div', { class: 'ib-top' }, h('b', {}, short(c.by)), ' ' + why + ' in ', h('b', {}, (page.icon ? page.icon + ' ' : '') + (page.title || 'Untitled')), h('span', { class: 'muted' }, ' · ' + timeAgo(c.ts))),
      h('div', { class: 'ib-text' }, c.text.slice(0, 160)))));
    modal('🔔 Inbox', body);
    this.app.renderInboxBadge?.();
  }
}
