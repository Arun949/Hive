// AI assistant: a side panel that asks Claude (through the Hive Worker, which holds the API key)
// to summarize, pull out action items, continue, improve or translate the current page, or to
// answer a question from the whole workspace. Results can be inserted into the page as blocks.
import { h, sanitize, blocksToMd, mdToBlocks } from './util.js';
import { toast } from './ui.js';
import { filesEnabled, workerFetch } from './files.js';
import { displayText } from './database.js';

const QUICK = [
  ['summary', '📝 Summarize'],
  ['actions', '✅ Action items'],
  ['continue', '✍️ Continue writing'],
  ['improve', '✨ Improve writing'],
  ['translate', '🌍 Translate FR ⇄ EN'],
];
const cfg = () => window.HIVE_CONFIG || {};

async function token() {
  const ad = window.hive?.store?.adapter;
  if (!ad?.client) return '';
  const { data } = await ad.client.auth.getSession();
  return data.session?.access_token || '';
}

export class AI {
  constructor(app) {
    this.app = app;
    this.open = false;
    this.status = null; // null = unknown, {enabled, model}
    this.busy = false;
    this.text = '';
    this.scope = 'page';
  }
  get store() { return this.app.store; }

  pageMd(p) {
    if (!p) return '';
    const title = (pid) => this.store.get(pid)?.title || 'Untitled';
    let md = '';
    if (this.store.isRow(p)) {
      const par = this.store.get(p.parentId);
      md += par.db.props.map((x) => { const v = displayText(p, x); return v ? `${x.name}: ${v}` : ''; }).filter(Boolean).join('\n') + '\n\n';
    }
    if (p.kind === 'db') {
      const props = p.db.props;
      md += this.store.children(p.id).filter((r) => !this.store.isTrashed(r)).map((r) => '- ' + props.map((x) => `${x.name}: ${displayText(r, x)}`).join(' · ')).join('\n');
    } else md += blocksToMd(p.blocks || [], title);
    return md.replace(/\(data:image\/[^)]+\)/g, '(embedded-image)');
  }
  workspace() {
    const me = this.store.adapter.user?.id || 'local';
    return this.store.all()
      .filter((p) => !this.store.isTrashed(p) && !p.template && (!p.private || p.owner === me))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map((p) => ({ title: (p.icon ? p.icon + ' ' : '') + (p.title || 'Untitled'), md: this.pageMd(p) }))
      .filter((d) => d.md.trim() || d.title !== 'Untitled');
  }

  async checkStatus() {
    if (!filesEnabled()) { this.status = { enabled: false, reason: 'local' }; return; }
    try { this.status = await workerFetch('/ai'); }
    catch { this.status = { enabled: false, reason: 'worker' }; }
  }

  toggle(pageId) { if (this.open) this.close(); else this.openPanel(pageId); }
  close() { this.open = false; document.getElementById('aiPanel')?.remove(); document.body.classList.remove('cm-open'); }
  async openPanel(pageId) {
    this.app.comments?.close();
    this.open = true; this.pageId = pageId;
    document.body.classList.add('cm-open');
    this.render();
    if (!this.status) { await this.checkStatus(); if (this.open) this.render(); }
  }

  render() {
    document.getElementById('aiPanel')?.remove();
    const p = this.store.get(this.app.current);
    this.pageId = p?.id;
    const panel = h('aside', { id: 'aiPanel', class: 'cm-panel ai-panel' },
      h('div', { class: 'cm-head' }, h('b', {}, '✨ AI assistant'), h('button', { class: 'icon-btn', title: 'Close', onclick: () => this.close() }, '✕')));
    const body = h('div', { class: 'cm-body' });
    panel.append(body);
    document.body.append(panel);

    if (!this.status) { body.append(h('div', { class: 'muted-note' }, 'Checking the assistant…')); return; }
    if (!this.status.enabled) {
      body.append(h('div', { class: 'ai-setup' },
        h('p', {}, h('b', {}, 'The AI assistant is not switched on yet.')),
        h('p', {}, this.status.reason === 'local'
          ? 'It needs the shared Hive setup (Supabase and the Hive file Worker).'
          : 'Add an Anthropic API key to the Hive Worker in Cloudflare (Settings → Variables and Secrets → ANTHROPIC_API_KEY), then reopen this panel.'),
        h('button', { class: 'btn', onclick: async () => { this.status = null; this.render(); await this.checkStatus(); this.render(); } }, '↻ Check again')));
      return;
    }

    const quick = h('div', { class: 'ai-quick' }, ...QUICK.map(([task, label]) =>
      h('button', { class: 'btn', disabled: this.busy || !p, 'data-task': task, onclick: () => this.run({ task }) }, label)));
    body.append(h('div', { class: 'ai-label' }, p ? 'On “' + (p.title || 'Untitled') + '”' : 'Open a page to use quick actions'), quick);

    const out = h('div', { class: 'ai-out' + (this.text || this.busy ? '' : ' hidden') });
    this.outEl = out;
    this.paintOut();
    body.append(out);
    if (this.text && !this.busy) {
      body.append(h('div', { class: 'cm-actions ai-actions' },
        p && p.kind !== 'db' ? h('button', { class: 'btn primary', onclick: () => this.insert(false) }, '➕ Insert into page') : null,
        p && p.kind !== 'db' && this.lastTask === 'improve' ? h('button', { class: 'btn', onclick: () => this.insert(true) }, '↻ Replace page') : null,
        h('button', { class: 'btn', onclick: () => { navigator.clipboard?.writeText(this.text); toast('Copied'); } }, '📋 Copy'),
        h('button', { class: 'btn', onclick: () => { this.text = ''; this.render(); } }, 'Clear')));
    }

    const ta = h('textarea', { rows: 3, class: 'cm-input', id: 'aiAsk', placeholder: this.scope === 'all' ? 'Ask anything about your workspace…' : 'Ask about this page, or tell Claude what to write…' });
    ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
    const send = () => { const q = ta.value.trim(); if (q) this.run({ prompt: q }); };
    const scope = h('div', { class: 'ai-scope' },
      ...[['page', 'This page'], ['all', 'Whole workspace']].map(([v, l]) =>
        h('label', {}, h('input', { type: 'radio', name: 'aiScope', value: v, checked: this.scope === v, onchange: () => { this.scope = v; ta.placeholder = v === 'all' ? 'Ask anything about your workspace…' : 'Ask about this page, or tell Claude what to write…'; } }), ' ' + l)));
    panel.append(h('div', { class: 'cm-new' }, scope,
      h('div', { class: 'cm-compose' }, ta, h('button', { class: 'btn primary', disabled: this.busy, onclick: send }, this.busy ? '…' : 'Ask')),
      h('div', { class: 'ai-foot' }, 'Claude can make mistakes. Check important facts. Page text is sent to Anthropic to answer.')));
  }

  paintOut() {
    const out = this.outEl; if (!out) return;
    out.innerHTML = '';
    if (this.busy && !this.text) { out.append(h('div', { class: 'ai-thinking' }, h('span', { class: 'ai-dot' }), ' Claude is thinking…')); return; }
    for (const b of mdToBlocks(this.text)) {
      const tag = { h1: 'h3', h2: 'h4', h3: 'h5', quote: 'blockquote', code: 'pre' }[b.type] || 'div';
      const pre = b.type === 'bullet' ? '• ' : b.type === 'todo' ? (b.checked ? '☑ ' : '☐ ') : b.type === 'number' ? '› ' : '';
      const el = h(tag, { class: 'ai-b ai-' + b.type });
      el.innerHTML = (pre ? `<span class="ai-mk">${pre}</span>` : '') + sanitize(b.html || '');
      out.append(el);
    }
    if (this.busy) out.append(h('span', { class: 'ai-caret' }));
    out.scrollTop = out.scrollHeight;
  }

  async run({ task = null, prompt = '' }) {
    if (this.busy) return;
    const p = this.store.get(this.app.current);
    const payload = { task, prompt };
    if (p && (task || this.scope === 'page')) payload.page = { title: p.title || 'Untitled', md: this.pageMd(p) };
    if (!task && this.scope === 'all') payload.workspace = this.workspace();
    this.busy = true; this.text = ''; this.lastTask = task; this.render();
    try {
      const res = await fetch(cfg().filesUrl.replace(/\/$/, '') + '/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (await token()) },
        body: JSON.stringify(payload),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || 'AI request failed (' + res.status + ')'); }
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          const m = JSON.parse(line);
          if (m.t) this.text += m.t;
          else if (m.reset) this.text = '';
          else if (m.stop === 'refusal') { this.text = ''; throw new Error('Claude declined this request. Try rephrasing it.'); }
          else if (m.error) throw new Error(m.error);
          else if (m.done && m.stop === 'max_tokens') this.text += '\n\n_(The answer was cut off because it got too long.)_';
        }
        this.paintOut();
      }
      if (!this.text.trim()) throw new Error('Claude returned an empty answer.');
    } catch (e) {
      toast(e.message);
      if (!this.text) this.lastTask = null;
    } finally {
      this.busy = false;
      if (this.open) this.render();
    }
  }

  insert(replace) {
    const p = this.store.get(this.pageId); if (!p || !this.text) return;
    const blocks = mdToBlocks(this.text);
    if (replace) p.blocks = blocks;
    else {
      const label = { summary: 'Summary', actions: 'Action items', translate: 'Translation' }[this.lastTask];
      if (label && !/^h[123]$/.test(blocks[0]?.type)) blocks.unshift({ ...mdToBlocks('### ✨ ' + label)[0] });
      p.blocks = (p.blocks || []).filter((b) => !(b.type === 'p' && !b.html)).concat(blocks);
    }
    this.store.touch(p.id, true);
    this.app.renderPage();
    toast(replace ? 'Page replaced. Use Page history to undo.' : 'Added to the page');
  }
}
