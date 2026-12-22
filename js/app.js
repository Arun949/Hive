import { Store, LocalAdapter, SupabaseAdapter, uid, CLIENT_ID } from './store.js';
import { h, esc, textOf, blocksToMd, timeAgo, safeUrl, allBlocks } from './util.js';
import { menu, modal, closeModal, modalOpen, toast, emojiPicker, textPrompt, confirmBox, passwordField } from './ui.js';
import { Editor, imageFileToSrc } from './editor.js';
import { filesEnabled, moveImagesToStorage, workerFetch } from './files.js';
import { Comments } from './comments.js';
import { AI } from './ai.js';
import { crmScreenFor, isProjectRow, projectDetail, upgradeCrm } from './crmviews.js';
import { crm, isAdmin as isAdminUser, crmHome, crmStats, recordPanel, renderCrmPane, inCrm, onEdit as crmOnEdit } from './crm.js';
import { templateChooser, isBlank } from './templates.js';
import { appHead, panel, avatar, segmented, relDay } from './appui.js';
import { initAccount, openAccount, displayName } from './account.js';
import { getIcalUrl, setIcalUrl, loadExternal } from './calsync.js';
import { DatabaseView, displayText, useStore } from './database.js';
import { collectFiles, buildPages } from './importer.js';
import { meetingsDb, isMeeting, meetingCard, scheduleDialog, startInstant, openCall, upcoming, reminderDialog, reminderCard, isReminder, ensureTypeProp, startReminderWatch, fillSeries, canSchedule, repeatLabel, stopSeries, attendeeNames, seriesOf } from './meetings.js';

const $ = (id) => document.getElementById(id);
const CFG_KEY = 'hive:config';
const PREF_KEY = 'hive:prefs';

// Built-in cover images (original SVG art in /assets/covers)
const COVER_IMAGES = [
  ['aurora', 'Aurora'], ['honeycomb', 'Honeycomb'], ['waves', 'Ocean waves'], ['mountains', 'Sunset mountains'], ['blueprint', 'Blueprint'],
  ['sunrise', 'Sunrise'], ['forest', 'Green hills'], ['dots', 'Violet dots'], ['night', 'Night sky'], ['paper', 'Soft shapes'],
].map(([k, name]) => ({ src: `assets/covers/${k}.svg`, name }));
// Pages without a chosen cover get one automatically (picked from the title, else from the page id).
// cover: 'none' means the person removed it on purpose.
const COVER_HINTS = [
  [/meet|call|sync|standup/i, 'aurora'], [/strategy|plan|vision|roadmap|blueprint|master/i, 'mountains'],
  [/operat|process|system|ops|architecture|tech/i, 'blueprint'], [/customer|crm|interview|insight|user/i, 'sunrise'],
  [/idea|backlog|brainstorm|product/i, 'dots'], [/competit|market|audit|marketing/i, 'night'],
  [/finance|money|budget|pricing|sales/i, 'forest'], [/team|hiring|people|founder/i, 'honeycomb'],
  [/note|journal|doc|wiki/i, 'paper'], [/energy|solar|battery|water|ocean/i, 'waves'],
];
export function autoCover(p) {
  if (p.cover === 'none') return '';
  if (p.cover) return p.cover;
  if (p.meetings) return 'assets/covers/aurora.svg';
  const t = p.title || '';
  const hit = COVER_HINTS.find(([re]) => re.test(t));
  if (hit) return `assets/covers/${hit[1]}.svg`;
  let n = 0; for (const ch of String(p.id)) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return COVER_IMAGES[n % COVER_IMAGES.length].src;
}
const COVERS = [
  'linear-gradient(135deg,#0f766e,#5eead4)', 'linear-gradient(135deg,#7c3aed,#f472b6)', 'linear-gradient(135deg,#f59e0b,#ef4444)',
  'linear-gradient(135deg,#1e3a8a,#38bdf8)', 'linear-gradient(135deg,#14532d,#a3e635)', 'linear-gradient(135deg,#334155,#94a3b8)',
];



// Company branding from config.js: the company name under the app name, and its colours.
function applyBrand() {
  const c = window.HIVE_CONFIG || {};
  if (c.company) {
    const el = document.getElementById('wsName');
    if (el && !document.getElementById('wsCo')) {
      const wrap = Object.assign(document.createElement('div'), { className: 'ws-titles' });
      el.before(wrap); wrap.append(el, Object.assign(document.createElement('div'), { id: 'wsCo', className: 'ws-co', textContent: c.company }));
    }
  }
  if (c.accent || c.accentDark) {
    const st = document.getElementById('brandCss') || document.head.appendChild(Object.assign(document.createElement('style'), { id: 'brandCss' }));
    st.textContent = (c.accent ? `:root:not(.dark){--accent:${c.accent};--accent-soft:color-mix(in srgb,${c.accent} 16%,#fff)}` : '') +
      (c.accentDark ? `:root.dark{--accent:${c.accentDark};--accent-soft:color-mix(in srgb,${c.accentDark} 22%,#111)}` : '');
  }
}

class App {
  store = new Store();
  current = null;
  expanded = new Set(JSON.parse(localStorage.getItem('hive:expanded') || '[]'));
  prefs = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');

  async start() {
    applyBrand();
    useStore(this.store);
    this.applyTheme();
    this.bindChrome();
    const cfg = this.config();
    let adapter;
    if (cfg.mode === 'supabase' && cfg.url && cfg.key) {
      adapter = new SupabaseAdapter(cfg.url, cfg.key);
      try {
        await this.store.init(adapter);
      } catch (e) {
        return this.fatal('Could not reach Supabase: ' + e.message);
      }
      if (/access_token|error_description/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
      if (!adapter.signedIn) return this.signInScreen(adapter);
      this.store.userName = adapter.user.email;
    } else {
      adapter = new LocalAdapter();
      await this.store.init(adapter);
    }
    try { await this.store.load(); } catch (e) { return this.fatal('Could not load pages: ' + e.message); }
    this.store.setStatus(adapter.label);
    if (!this.store.all().length) this.seed();
    $('wsName').textContent = this.prefs.wsName || 'Hive';
    document.title = this.prefs.wsName || 'Hive';
    this.store.on((ev) => this.onStoreEvent(ev));
    if (this.store.status) this.onStoreEvent({ status: this.store.status });
    window.addEventListener('hashchange', () => this.route());
    window.addEventListener('beforeunload', (e) => { if (this.store.dirty.size) { this.store.flush(); e.preventDefault(); } });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.store.flush(); });
    startReminderWatch(this);
    this.comments = new Comments(this);
    this.ai = new AI(this);
    if (filesEnabled() && adapter instanceof SupabaseAdapter) loadExternal(this).then(() => { if (this.store.get(this.current)?.meetings) this.renderPage(); });
    await this.loadRoles();
    setInterval(() => this.loadRoles(), 60e3);
    initAccount(this);
    try { fillSeries(this); } catch (e) { console.warn(e); }
    setInterval(() => { try { if (fillSeries(this)) this.renderSidebar(); } catch (e) { console.warn(e); } }, 3600e3);
    this.startPresence();
    this.renderSidebar();
    this.route();
  }

  config() {
    const fromFile = window.HIVE_CONFIG || {};
    const local = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
    // The team connection in config.js always wins, so nobody gets stuck in browser-only mode by accident.
    if (fromFile.supabaseUrl && fromFile.supabaseAnonKey && !(local.mode === 'supabase' && local.url)) return { mode: 'supabase', url: fromFile.supabaseUrl, key: fromFile.supabaseAnonKey, fromFile: true };
    if (local.mode) return local;
    return { mode: 'local' };
  }
  // server-side roles (supabase/upgrade-3.sql). Stays null until that SQL has been run.
  async loadRoles() {
    const a = this.store.adapter;
    if (!(a instanceof SupabaseAdapter)) return;
    const before = JSON.stringify([...(this.serverRoles || new Map())]);
    try { this.serverRoles = await a.roles(); } catch { this.serverRoles = null; }
    if (before !== JSON.stringify([...(this.serverRoles || new Map())]) && this.serverRolesLoaded) { this.renderSidebar(); if (inCrm(this, this.store.get(this.current)) || this.store.get(this.current)?.meetings) this.renderPage(); }
    this.serverRolesLoaded = true;
  }
  savePrefs() { localStorage.setItem(PREF_KEY, JSON.stringify(this.prefs)); }
  applyTheme() {
    const dark = this.prefs.theme ? this.prefs.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.classList.toggle('dark', dark);
  }
  fatal(msg) {
    $('content').innerHTML = '';
    $('content').append(h('div', { class: 'page' }, h('h2', {}, 'Something went wrong'), h('p', {}, msg),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => location.reload() }, 'Retry'),
        h('button', { class: 'btn', onclick: () => this.openSettings() }, 'Settings'))));
  }

  signInScreen(adapter) {
    $('sidebar').classList.add('hidden');
    const email = h('input', { type: 'text', placeholder: 'you@company.com', autocomplete: 'email' });
    const { input: pass, wrap: passWrap } = passwordField('Password', 'current-password');
    const msg = h('p', { style: 'color:var(--muted);min-height:1.5em' });
    const go = async () => {
      msg.textContent = 'Signing in…';
      try { await adapter.signIn(email.value.trim(), pass.value); location.reload(); }
      catch (e) { msg.textContent = e.message; }
    };
    pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    $('content').innerHTML = '';
    $('content').append(h('div', { class: 'signin-wrap' }, h('div', { class: 'page signin-form' },
      h('img', { src: 'assets/logo.svg', class: 'signin-logo', alt: 'Hive' }),
      h('h1', {}, 'Sign in to ' + (this.prefs.wsName || 'Hive')),
      window.HIVE_CONFIG?.company ? h('p', { class: 'signin-co' }, window.HIVE_CONFIG.company + ' team workspace') : null,
      h('div', { class: 'modal-body', style: 'padding:0' },
        h('label', {}, 'Email'), email, h('label', {}, 'Password'), passWrap),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary', onclick: go }, 'Sign in'),
        h('button', { class: 'btn', onclick: async () => {
          if (!email.value.trim()) { msg.textContent = 'Type your email first.'; return; }
          try { await adapter.magicLink(email.value.trim()); msg.textContent = 'Check your inbox for a sign-in link.'; }
          catch (e) { msg.textContent = e.message; }
        } }, 'Email me a sign-in link')),
      msg,
      h('p', { style: 'font-size:13px;color:var(--muted)' }, 'No account? Ask your workspace admin to invite you.'),
      (this.config().fromFile ? null : h('button', { class: 'btn', style: 'font-size:13px', onclick: () => this.openSettings() }, 'Connection settings'))),
      h('div', { class: 'signin-art' }, h('img', { src: 'assets/signin.svg', alt: '' }),
        h('div', { class: 'signin-tag' }, h('b', {}, 'Pages, meetings and plans in one place.'), h('span', {}, 'Write docs, run video calls with automatic notes, and keep your team calendar together.')))));
    email.focus();
  }

  seed() {
    const welcome = this.store.create({ title: 'Welcome to Hive', icon: '🐝', cover: 'assets/covers/honeycomb.svg' });
    const tasks = this.store.create({ title: 'Team tasks', icon: '✅', kind: 'db', parentId: welcome.id });
    welcome.blocks = [
      { id: uid(), type: 'p', html: 'This is your team workspace. Everything here is a <b>page</b>, and pages can hold other pages.' },
      { id: uid(), type: 'h2', html: 'Getting started' },
      { id: uid(), type: 'todo', html: "Type <code>/</code> in any line to add headings, lists, to-dos, toggles, images, sub-pages or databases", checked: false },
      { id: uid(), type: 'todo', html: 'Use Markdown shortcuts: <code>#</code> heading, <code>-</code> list, <code>[]</code> to-do, <code>&gt;</code> toggle, <code>```</code> code', checked: false },
      { id: uid(), type: 'todo', html: 'Drag the ⋮⋮ handle to move blocks, click it for more options', checked: false },
      { id: uid(), type: 'todo', html: 'Press <b>Ctrl K</b> to search every page', checked: false },
      { id: uid(), type: 'todo', html: 'Bring your Notion pages over with <b>Import</b> in the sidebar', checked: false },
      { id: uid(), type: 'callout', icon: '💡', html: 'Click your name at the bottom left → <b>Settings</b> to connect team sync, so your whole team shares the same workspace.' },
      { id: uid(), type: 'toggle', html: 'Keyboard shortcuts', body: 'Ctrl+B bold · Ctrl+I italic · Ctrl+U underline · Ctrl+E code · Ctrl+K link · Ctrl+Shift+H highlight · Ctrl+D duplicate block · Shift+Enter line break', open: false },
      { id: uid(), type: 'page', pageId: tasks.id, html: '' },
    ];
    const st = tasks.db.props.find((p) => p.type === 'select');
    const dt = tasks.db.props.find((p) => p.type === 'date');
    const today = new Date().toISOString().slice(0, 10);
    [['Try the board view', 1], ['Invite the team', 0], ['Import Notion pages', 0]].forEach(([t, s]) =>
      this.store.create({ parentId: tasks.id, title: t, props: { [st.id]: st.options[s].id, [dt.id]: today } }));
    this.store.touch(welcome.id, true);
  }

  /* ---------- events ---------- */
  onStoreEvent(ev) {
    if (ev.denied) { toast('🔒 ' + ev.denied, 4500); this.loadRoles(); this.renderSidebar(); this.renderPage(); return; }
    if (ev.status != null) {
      const s = $('syncStatus');
      s.textContent = ev.status;
      s.classList.toggle('err', !!ev.err);
      return;
    }
    clearTimeout(this.sbT);
    this.sbT = setTimeout(() => this.renderSidebar(), 50);
    if (ev.remote) {
      const cur = this.current && this.store.get(this.current);
      const par = this.store.get(ev.id)?.parentId;
      const affects = !ev.id || ev.id === this.current || (cur && (cur.kind === 'db' || par === this.current || (par && this.store.get(par)?.kind === 'db' && this.store.get(par)?.parentId === this.current))); // incl. rows of a database shown inline
      if (ev.id === this.current && this.comments?.open && !document.getElementById('cmPanel')?.contains(document.activeElement)) this.comments.refresh();
      if (affects && ev.id === this.current && this.editor && cur && cur.kind !== 'db') {
        this.editor.remoteRefresh();
        const t = document.querySelector('.page-title');
        if (t && document.activeElement !== t && t.textContent !== (cur.title || '')) t.textContent = cur.title || '';
        $('updatedAt').textContent = 'Edited just now' + (cur.updatedBy ? ' by ' + cur.updatedBy.split('@')[0] : '');
      } else if (affects) {
        if (document.activeElement && $('content').contains(document.activeElement) && document.activeElement.isContentEditable) this.pendingRemote = true;
        else this.renderPage();
      }
    }
  }
  startPresence() {
    const name = this.store.userName ? displayName(this) : 'Guest ' + CLIENT_ID.slice(-3);
    const colors = ['#ef4444', '#f59e0b', '#10b981', '#0ea5e9', '#8b5cf6', '#ec4899', '#14b8a6'];
    let n = 0; for (const ch of name) n = (n + ch.charCodeAt(0)) % colors.length;
    this.me = { id: CLIENT_ID, name, color: colors[n], page: this.current || '' };
    this.peers = [];
    try { this.presence = this.store.adapter.presence?.(this.me, (peers) => { this.peers = peers; this.renderPresence(); }); } catch (e) { console.warn(e); }
  }
  renderInboxBadge() {
    const n = this.comments?.unread() || 0;
    const b = $('inboxCount'); if (b) { b.textContent = n || ''; b.classList.toggle('hidden', !n); }
    const p = this.store.get(this.current);
    const open = (p?.comments || []).filter((c) => !c.parent && !c.resolved).length;
    const cb = $('commentsBtn'); if (cb) cb.textContent = open ? '💬 ' + open : '💬';
  }
  renderPresence() {
    const box = $('presence'); if (!box) return;
    box.innerHTML = '';
    const here = (this.peers || []).filter((p) => p.page === this.current);
    const seen = new Set();
    here.filter((p) => !seen.has(p.name) && seen.add(p.name)).slice(0, 5).forEach((p) => box.append(h('span', { class: 'pr-av', title: p.name + ' is on this page', style: `background:${p.color}` }, p.name[0].toUpperCase())));
    if (here.length) box.title = here.map((p) => p.name).join(', ') + ' on this page';
    // sidebar: small dot next to pages where teammates are
    document.querySelectorAll('.tree-row .pr-dot').forEach((d) => d.remove());
    for (const p of this.peers || []) {
      const row = document.querySelector(`.tree-row[data-id="${p.page}"]`);
      if (row && !row.querySelector('.pr-dot')) row.append(h('span', { class: 'pr-dot', title: p.name, style: `background:${p.color}` }));
    }
  }
  onLocalEdit(id) {
    const p = this.store.get(id);
    if (p) { p.updatedBy = this.store.userName || ''; crmOnEdit(this, id); }
    if (p && !isBlank(p)) document.querySelector('.tpl-chooser')?.remove();
    $('updatedAt').textContent = 'Edited just now';
  }

  bindChrome() {
    $('collapseSidebar').onclick = () => { $('app').classList.add('sb-hidden'); };
    $('expandSidebar').onclick = () => { $('app').classList.remove('sb-hidden'); };
    $('newRootPage').onclick = $('newPageBottom').onclick = () => { const p = this.store.create({}); this.go(p.id, { focusTitle: true }); };
    $('newPrivPage').onclick = () => { const p = this.store.create({ private: true, owner: this.store.adapter.user?.id || 'local' }); this.go(p.id, { focusTitle: true }); };
    $('newDbBottom').onclick = () => { const p = this.store.create({ kind: 'db', title: '' }); this.go(p.id, { focusTitle: true }); };
    $('openSearch').onclick = () => this.openSearch();
    $('openTrash').onclick = () => this.openTrash();
    $('importDocs').onclick = () => this.openImport();
    // Each tab opens its own section. Clicking the tab you are already in goes to that section's start page.
    for (const [tab, el] of [['pages', 'tabPages'], ['meetings', 'tabMeetings'], ['crm', 'tabCrm']]) $(el).onclick = () => this.openSection(tab);
    $('themeBtn').onclick = () => { this.prefs.theme = document.documentElement.classList.contains('dark') ? 'light' : 'dark'; this.savePrefs(); this.applyTheme(); this.renderPage(); };
    $('commentsBtn').onclick = () => { if (this.comments?.open) this.comments.close(); else { this.ai?.close(); this.comments?.openPanel(this.current); } };
    $('aiBtn').onclick = () => this.ai.toggle(this.current);
    $('openInbox').onclick = () => this.comments?.openInbox(modal, closeModal);
    $('favBtn').onclick = () => { const p = this.store.get(this.current); if (p) { this.store.update(p.id, { favorite: !p.favorite }); this.renderTopbar(); } };
    $('moreBtn').onclick = (e) => this.pageMenu(e.currentTarget);
    $('wsName').onclick = (e) => textPrompt(e.currentTarget, { value: this.prefs.wsName || 'Hive', placeholder: 'Workspace name', onSubmit: (v) => { this.prefs.wsName = v || 'Hive'; this.savePrefs(); $('wsName').textContent = this.prefs.wsName; document.title = this.prefs.wsName; } });
    document.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key === 'k' || e.key === 'p') && !e.target.closest?.('.bc')) { e.preventDefault(); this.openSearch(); }
      if (mod && e.key === '\\') { e.preventDefault(); $('app').classList.toggle('sb-hidden'); }
      if (mod && e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); $('newRootPage').click(); }
    });
    document.addEventListener('focusout', () => {
      setTimeout(() => { if (this.pendingRemote && !(document.activeElement?.isContentEditable)) { this.pendingRemote = false; this.renderPage(); } }, 100);
    });
  }

  /* ---------- routing ---------- */
  sectionOf(p) { return !p ? 'pages' : (p.meetings || isMeeting(this, p)) ? 'meetings' : inCrm(this, p) ? 'crm' : 'pages'; }
  sectionHome(tab) {
    if (tab === 'crm') return crm(this, true).home.id;
    if (tab === 'meetings') { const db = meetingsDb(this); ensureTypeProp(this); return db.id; }
    const doc = this.store.children(null).find((p) => !p.meetings && !p.crm && !p.template && !p.private && !this.store.isTrashed(p)) || this.store.create({ title: '' });
    return doc.id;
  }
  openSection(tab) {
    const cur = this.store.get(this.current);
    const here = this.sectionOf(cur) === tab;
    this.last = this.last || {};
    const back = this.last[tab] && this.store.get(this.last[tab]);
    const target = !here && back && !this.store.isTrashed(back) && this.sectionOf(back) === tab ? back.id : this.sectionHome(tab);
    this.setTab(tab);
    if (target !== this.current) this.go(target); else this.renderSidebar();
  }
  route() {
    const callMatch = location.hash.match(/^#\/call\/(.+)$/);
    const id = callMatch ? callMatch[1] : location.hash.replace(/^#\/?/, '');
    const p = id && this.store.get(id);
    if (p) { this.current = id; this.last = this.last || {}; this.last[this.sectionOf(p)] = id; }
    else {
      const first = this.store.children(null).find((x) => !x.meetings && !x.crm && !x.template && !this.store.isTrashed(x)) || this.store.children(null)[0];
      if (first) { location.replace('#/' + first.id); return; }
      this.current = null;
    }
    if (p) this.store.ancestors(id).forEach((a) => this.expanded.add(a.id));
    this.renderSidebar();
    this.renderPage();
    this.presence?.update({ page: this.current || '' }); this.renderPresence?.();
    if (this.comments?.open) this.comments.render(this.current);
    if (this.ai?.open && !this.ai.busy && this.ai.pageId !== this.current) { this.ai.text = ''; this.ai.render(); }
    if (this.focusTitleNext) { this.focusTitleNext = false; this.focusTitle(); }
    if (callMatch && p) openCall(this, id);
    if (innerWidth < 760) $('app').classList.add('sb-hidden');
  }
  go(id, { focusTitle = false, call = false } = {}) {
    this.focusTitleNext = focusTitle;
    if (call) { location.hash = '#/call/' + id; return; }
    if (location.hash === '#/' + id) this.route();
    else location.hash = '#/' + id;
  }
  focusTitle() {
    const t = $('content').querySelector('.page-title, .db-title');
    if (!t) return;
    t.focus();
    const r = document.createRange(); r.selectNodeContents(t); r.collapse(false);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  }

  /* ---------- sidebar ---------- */
  setTab(tab) {
    this.tab = tab;
    $('panePages').classList.toggle('hidden', tab !== 'pages');
    $('paneMeetings').classList.toggle('hidden', tab !== 'meetings');
    $('paneCrm').classList.toggle('hidden', tab !== 'crm');
    $('tabCrm').classList.toggle('on', tab === 'crm');
    $('tabPages').classList.toggle('on', tab === 'pages');
    $('tabMeetings').classList.toggle('on', tab === 'meetings');
  }
  renderSidebar() {
    const tree = $('pageTree');
    tree.innerHTML = '';
    const allRoots = this.store.children(null).filter((p) => !p.meetings && !p.template && !p.crm);
    const privRoots = allRoots.filter((p) => p.private);
    const roots = allRoots.filter((p) => !p.private);
    $('privSection').classList.toggle('hidden', !privRoots.length);
    $('privTree').innerHTML = '';
    privRoots.forEach((p) => $('privTree').append(this.treeNode(p, 0)));
    if (!roots.length) tree.append(h('div', { class: 'tree-empty' }, 'No pages yet'));
    roots.forEach((p) => tree.append(this.treeNode(p, 0)));
    const favs = this.store.live().filter((p) => p.favorite && !this.store.isTrashed(p));
    $('favSection').classList.toggle('hidden', !favs.length);
    $('favList').innerHTML = '';
    favs.forEach((p) => $('favList').append(this.treeNode(p, 0, true)));
    localStorage.setItem('hive:expanded', JSON.stringify([...this.expanded]));
    setTimeout(() => { this.renderPresence?.(); this.renderInboxBadge(); }, 0);
    const cur = this.store.get(this.current);
    this.setTab(cur ? this.sectionOf(cur) : this.tab || 'pages');
    renderCrmPane(this, $('paneCrm'));
    const up = upcoming(this, 4);
    $('upList').innerHTML = '';
    if (!up.length) $('upList').append(h('div', { class: 'tree-empty' }, 'Nothing scheduled'));
    up.forEach(({ r, i }) => {
      const today = i.start.toDateString() === new Date().toDateString();
      const label = (today ? 'Today ' : i.start.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' ') + i.start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const live = (r.meeting?.liveUntil || 0) > Date.now();
      if (i.reminder) {
        $('upList').append(h('div', { class: 'tree-row' + (r.id === this.current ? ' active' : ''), onclick: () => this.go(r.id) },
          h('span', { class: 'ti' }, '🔔'),
          h('span', { class: 'tt' }, h('div', {}, r.title || 'Reminder'), h('div', { style: 'font-size:11px;color:var(--muted)' }, i.allDay ? (today ? 'Today' : i.start.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })) + ' · all day' : label))));
        return;
      }
      $('upList').append(h('div', { class: 'tree-row' + (r.id === this.current ? ' active' : ''), onclick: () => this.go(r.id) },
        h('span', { class: 'ti' }, live ? '🔴' : '🎥'),
        h('span', { class: 'tt' }, h('div', {}, r.title || 'Meeting'), h('div', { style: 'font-size:11px;color:var(--muted)' }, live ? 'In progress · join' : label))));
    });
    const mdb = meetingsDb(this, false);
    const notes = mdb ? this.store.children(mdb.id).filter((r) => !isReminder(this, r)).filter((r) => r.meeting?.endedAt || (r.series ? (r.updatedAt || 0) - (r.createdAt || 0) > 5000 : (r.blocks || []).some((b) => b.html))).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 12) : [];
    $('notesList').innerHTML = '';
    if (!notes.length) $('notesList').append(h('div', { class: 'tree-empty' }, 'Notes appear here after meetings'));
    notes.forEach((r) => $('notesList').append(h('div', { class: 'tree-row' + (r.id === this.current ? ' active' : ''), onclick: () => this.go(r.id) },
      h('span', { class: 'ti' }, r.icon || '📝'), h('span', { class: 'tt' }, (r.title || 'Meeting') + (r.series ? ' · ' + new Date(r.id.slice(-8).replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3') + 'T00:00').toLocaleDateString([], { day: 'numeric', month: 'short' }) : '')))));
  }
  treeNode(p, depth, flat = false) {
    const wrap = h('div');
    const kids = p.kind === 'db' ? [] : this.store.children(p.id).filter((k) => !k.template);
    const open = !flat && p.kind !== 'db' && this.expanded.has(p.id);
    const row = h('div', { class: 'tree-row' + (p.id === this.current ? ' active' : ''), 'data-id': p.id, style: `padding-left:${4 + depth * 14}px`, draggable: flat ? null : 'true' });
    const tw = h('span', { class: 'tw' }, p.kind === 'db' ? '' : open ? '▼' : '▶');
    tw.onclick = (e) => { e.stopPropagation(); if (p.kind === 'db') return; open ? this.expanded.delete(p.id) : this.expanded.add(p.id); this.renderSidebar(); };
    row.append(tw, h('span', { class: 'ti' }, p.icon || (p.kind === 'db' ? '▦' : '📄')), h('span', { class: 'tt' }, p.title || (p.kind === 'db' ? 'Untitled database' : 'Untitled')));
    const acts = h('span', { class: 'ta' },
      h('button', { class: 'icon-btn small', title: 'More', onclick: (e) => { e.stopPropagation(); this.pageMenu(e.currentTarget, p.id); } }, '⋯'),
      p.kind === 'db' ? null : h('button', { class: 'icon-btn small', title: 'Add a page inside', onclick: (e) => { e.stopPropagation(); this.addChild(p.id); } }, '＋'));
    row.append(acts);
    row.onclick = () => this.go(p.id);
    if (!flat) {
      row.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/page', p.id); e.stopPropagation(); });
      row.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('text/page') && p.kind !== 'db') { e.preventDefault(); row.classList.add('drop-in'); } });
      row.addEventListener('dragleave', () => row.classList.remove('drop-in'));
      row.addEventListener('drop', (e) => {
        e.preventDefault(); row.classList.remove('drop-in');
        const id = e.dataTransfer.getData('text/page');
        this.movePage(id, p.id);
      });
    }
    wrap.append(row);
    if (open) {
      if (!kids.length) wrap.append(h('div', { class: 'tree-empty', style: `padding-left:${30 + depth * 14}px` }, 'No pages inside'));
      kids.forEach((k) => wrap.append(this.treeNode(k, depth + 1)));
    }
    return wrap;
  }
  addChild(parentId) {
    const parent = this.store.get(parentId);
    const p = this.store.create({ parentId });
    parent.blocks.push({ id: uid(), type: 'page', pageId: p.id, html: '' });
    this.store.touch(parentId, true);
    this.expanded.add(parentId);
    this.go(p.id, { focusTitle: true });
  }
  movePage(id, newParent) {
    if (!id || id === newParent) return;
    if (newParent && (this.store.ancestors(newParent).some((a) => a.id === id))) { toast("Can't move a page inside itself"); return; }
    const p = this.store.get(id);
    const old = p.parentId && this.store.get(p.parentId);
    if (old && old.blocks) { old.blocks = old.blocks.filter((b) => !(b.type === 'page' && b.pageId === id)); this.store.touch(old.id, true); }
    const np = newParent && this.store.get(newParent);
    if (np && np.kind !== 'db') { np.blocks.push({ id: uid(), type: 'page', pageId: id, html: '' }); this.store.touch(np.id, true); this.expanded.add(newParent); }
    const sibs = this.store.children(newParent || null);
    this.store.update(id, { parentId: newParent || null, order: sibs.length ? Math.max(...sibs.map((s) => s.order ?? 0)) + 1 : 0 });
    toast('Moved');
    this.renderPage();
  }

  /* ---------- page view ---------- */
  renderTopbar() {
    const p = this.store.get(this.current);
    const bc = $('breadcrumbs');
    bc.innerHTML = '';
    if (!p) return;
    if (p.private) bc.append(h('span', { class: 'priv-badge', title: 'Only you can see this page' }, '🔒 Private'));
    const chain = [...this.store.ancestors(p.id), p];
    chain.forEach((a, i) => {
      if (i) bc.append(h('span', { class: 'sep' }, '/'));
      bc.append(h('a', { href: '#/' + a.id }, (a.icon ? a.icon + ' ' : '') + (a.title || 'Untitled')));
    });
    $('favBtn').textContent = p.favorite ? '★' : '☆';
    $('favBtn').title = p.favorite ? 'Remove from favorites' : 'Add to favorites';
    $('updatedAt').textContent = p.updatedAt ? 'Edited ' + timeAgo(p.updatedAt) + (p.updatedBy ? ' by ' + p.updatedBy.split('@')[0] : '') : '';
  }
  renderPage() {
    const c = $('content');
    const scroll = c.scrollTop;
    c.innerHTML = '';
    this.renderTopbar();
    const p = this.store.get(this.current);
    if (!p) { c.append(h('div', { class: 'page' }, h('p', { style: 'color:var(--muted)' }, 'Select or create a page.'))); return; }
    if (this.store.isTrashed(p)) {
      c.append(h('div', { style: 'background:var(--danger);color:#fff;padding:8px;text-align:center' }, 'This page is in the trash. ',
        h('button', { class: 'btn', style: 'margin-left:8px', onclick: () => { this.store.restore(p.id); this.renderPage(); } }, 'Restore'),
        h('button', { class: 'btn', style: 'margin-left:8px', onclick: () => confirmBox('Delete forever', 'This cannot be undone.', 'Delete', async () => { await this.store.destroy(p.id); location.hash = ''; }) }, 'Delete forever')));
    }
    // App screens (CRM home, Stats, Meetings) have their own header instead of a cover, icon and editable title.
    const screen = this.rawView === p.id ? null : crmScreenFor(this, p);
    const projRow = !screen && isProjectRow(this, p);
    if (p.crm === 'home' || p.crm === 'stats' || p.meetings || screen || projRow) {
      const page = h('div', { class: 'page wide app-page' });
      c.append(page);
      this.editor = null; this.dbView = null;
      if (screen) {
        const el = screen(this);
        el.querySelector('.app-actions')?.prepend(h('button', { class: 'abtn ghost', title: 'Edit as a plain table (columns, views)', onclick: () => { this.rawView = p.id; this.renderPage(); } }, '⊞ Table'));
        page.append(el);
      } else if (projRow) {
        page.append(projectDetail(this, p));
        const holder = h('div', { class: 'apanel pd-notes' });
        page.append(holder);
        this.editor = new Editor(holder, p, this);
      } else if (p.crm === 'home') page.append(crmHome(this));
      else if (p.crm === 'stats') page.append(crmStats(this));
      else {
        page.append(this.meetingsHome());
        const holder = h('div', { class: 'apanel flush mt-db' });
        page.append(holder);
        this.dbView = new DatabaseView(holder, p, this);
      }
      c.scrollTop = scroll;
      return;
    }
    const cover = this.store.isRow(p) && !p.cover ? '' : autoCover(p);
    if (cover) c.append(h('div', { class: 'cover', style: `margin:0;background:${cover.startsWith('linear') ? cover : `url("${esc(safeUrl(cover))}") center/cover`}` }));
    const wide = p.kind === 'db' || p.fullWidth;
    const page = h('div', { class: 'page' + (wide ? ' wide' : '') });
    c.append(page);

    const actions = h('div', { class: 'page-meta-actions' },
      !p.icon ? h('button', { onclick: (e) => emojiPicker(e.currentTarget, (em) => { this.store.update(p.id, { icon: em }); this.renderPage(); }) }, '☺ Add icon') : null,
      !cover ? h('button', { onclick: () => { this.store.update(p.id, { cover: COVER_IMAGES[Math.floor(Math.random() * COVER_IMAGES.length)].src }); this.renderPage(); } }, '🖼 Add cover')
        : h('button', { onclick: (e) => this.coverMenu(p, e.currentTarget) }, '🖼 Change cover'));
    if (p.icon) page.append(h('div', { class: 'page-icon', onclick: (e) => emojiPicker(e.currentTarget, (em) => { this.store.update(p.id, { icon: em }); this.renderPage(); }) }, p.icon));
    page.append(actions);

    if (this.rawView === p.id && crmScreenFor(this, p)) page.append(h('button', { class: 'btn', style: 'margin-bottom:8px', onclick: () => { this.rawView = null; this.renderPage(); } }, '← Back to the ' + (p.title || 'CRM') + ' screen'));
    const title = h('div', { class: p.kind === 'db' ? 'db-title' : 'page-title', contenteditable: 'true', spellcheck: 'false' });
    title.textContent = p.title;
    title.addEventListener('input', () => { p.title = title.textContent; this.store.touch(p.id, true); this.onLocalEdit(p.id); clearTimeout(this.titleT); this.titleT = setTimeout(() => { this.renderSidebar(); this.renderTopbar(); }, 300); });
    title.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || (e.key === 'ArrowDown')) {
        e.preventDefault();
        if (this.editor) {
          const first = this.editor.blocks[0];
          if (e.key === 'Enter' && first && (first.html || first.type !== 'p')) {
            const nb = { id: uid(), type: 'p', html: '' };
            this.editor.blocks.unshift(nb);
            this.editor.save();
            this.editor.render({ id: nb.id, offset: 0 });
          } else if (first) this.editor.focus(first.id, 0);
        }
      }
    });
    title.addEventListener('paste', (e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain').replace(/\n/g, ' ')); });
    page.append(title);
    this.editor = null;
    this.dbView = null;

    if (p.meetings) page.append(this.meetingsHome());
    if (p.crm === 'home') { page.append(crmHome(this)); c.scrollTop = scroll; return; }
    if (p.crm === 'stats') { page.append(crmStats(this)); c.scrollTop = scroll; return; }
    if (p.kind === 'db') {
      const holder = h('div');
      page.append(holder);
      this.dbView = new DatabaseView(holder, p, this);
    } else {
      if (isMeeting(this, p)) page.append(isReminder(this, p) ? reminderCard(this, p) : meetingCard(this, p));
      if (this.store.isRow(p)) page.append(this.rowProps(p));
      const panel = recordPanel(this, p); if (panel) page.append(panel);
      if (p.template) page.append(h('div', { class: 'tpl-banner' }, '🧩 This page is a template. It shows up when someone starts a new page. ', h('button', { class: 'btn', onclick: () => { this.store.update(p.id, { template: false }); this.renderPage(); this.renderSidebar(); } }, 'Stop using as template')));
      if (isBlank(p) && !this.store.isRow(p)) page.append(templateChooser(this, p));
      const holder = h('div');
      page.append(holder);
      this.editor = new Editor(holder, p, this);
      const backlinks = this.store.live().filter((x) => x.id !== p.id && x.parentId !== p.id && (x.blocks || []).some((b) => b.type === 'page' && b.pageId === p.id));
      if (backlinks.length) {
        page.append(h('div', { style: 'margin-top:40px;border-top:1px solid var(--border);padding-top:10px;font-size:13px;color:var(--muted)' },
          `${backlinks.length} backlink${backlinks.length > 1 ? 's' : ''}: `,
          ...backlinks.map((b) => h('a', { href: '#/' + b.id, style: 'color:var(--text);margin-right:10px' }, (b.icon || '📄') + ' ' + (b.title || 'Untitled')))));
      }
    }
    c.scrollTop = scroll;
  }
  openCalendar() {
    const db = meetingsDb(this); ensureTypeProp(this);
    this.wantView = 'calendar';
    if (this.current === db.id) this.renderPage(); else this.go(db.id);
  }
  calendarDayMenu(day, anchor) {
    menu.open([
      { heading: new Date(day + 'T00:00').toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }) },
      { label: 'Schedule a meeting', icon: '🎥', action: () => scheduleDialog(this, { day }) },
      { label: 'Add a reminder', icon: '🔔', action: () => reminderDialog(this, { day }) },
    ], anchor);
  }
  meetingsHome() {
    const up = upcoming(this, 8);
    const db = meetingsDb(this, false);
    const sched = canSchedule(this);
    const live = (r) => (r.meeting?.liveUntil || 0) > Date.now();
    // upcoming, grouped by day
    const groups = [];
    up.forEach((x) => { const d = relDay(x.i.start); let g = groups.find((y) => y.d === d); if (!g) groups.push(g = { d, items: [] }); g.items.push(x); });
    const upBody = groups.flatMap((g) => [h('div', { class: 'mday' }, g.d), ...g.items.map(({ r, i }) => {
      const tone = i.reminder ? 't-amber' : r.series && seriesOf(this, r)?.standup ? 't-violet' : 't-blue';
      const t = i.allDay ? h('span', { class: 'mtime' }, h('b', {}, 'All day')) : h('span', { class: 'mtime' }, h('b', {}, i.start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })), i.reminder ? '' : i.duration + ' min');
      const names = i.attendees ? attendeeNames(this, i.attendees) : [];
      return h('div', { class: 'arow', onclick: () => this.go(r.id), style: 'cursor:pointer' }, h('span', { class: 'mkind ' + tone }), t,
        h('span', { class: 'ar-t' }, (i.reminder ? '🔔 ' : '') + (r.title || (i.reminder ? 'Reminder' : 'Meeting')), r.series ? h('span', { class: 'ar-m', style: 'margin-left:8px' }, '🔁') : null),
        names.length ? h('span', { class: 'avs' }, ...names.slice(0, 4).map((n) => avatar(n, 22))) : null,
        i.reminder ? null : h('button', { class: 'abtn sm' + (live(r) ? ' primary' : ''), onclick: (e) => { e.stopPropagation(); this.go(r.id, { call: true }); } }, live(r) ? '● Join' : 'Start'));
    })]);
    const today = up.filter((x) => relDay(x.i.start) === 'Today' && !x.i.reminder).length;
    const series = (db?.series || []).filter((sr) => !sr.stopped);
    const seriesRows = series.map((sr) => h('div', { class: 'arow' }, h('span', { class: 'mkind ' + (sr.standup ? 't-violet' : 't-blue') }),
      h('span', { class: 'ar-t' }, (sr.standup ? '🧍 ' : '') + (sr.title || 'Meeting'), h('div', { class: 'ar-m' }, repeatLabel(sr) + ' · ' + sr.duration + ' min')),
      sched ? h('button', { class: 'abtn sm ghost', onclick: () => { if (!confirm('Stop repeating "' + (sr.title || 'Meeting') + '"? Future meetings without notes are removed.')) return; stopSeries(this, sr); this.renderPage(); this.renderSidebar(); } }, 'Stop') : null));
    const notes = db ? this.store.children(db.id).filter((r) => !isReminder(this, r) && !this.store.isTrashed(r) && (r.meeting?.endedAt || (r.series ? (r.updatedAt || 0) - (r.createdAt || 0) > 5000 : (r.blocks || []).some((b) => b.html))))
      .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6) : [];
    const noteRows = notes.map((r) => h('a', { class: 'arow', href: '#/' + r.id }, h('span', {}, r.icon || '📝'), h('span', { class: 'ar-t' }, r.title || 'Meeting'), h('span', { class: 'ar-m' }, timeAgo(r.updatedAt))));
    const perm = db && crm(this) && isAdminUser(this) ? h('div', { class: 'mh-perm', style: 'padding:6px 8px 10px' }, h('span', { class: 'ar-m' }, 'Who can schedule'),
      segmented([['admins', 'Admins only'], ['everyone', 'Everyone']], db.scheduleBy === 'everyone' ? 'everyone' : 'admins', (k) => { db.scheduleBy = k; this.store.touch(db.id); this.renderPage(); })) : null;
    return h('div', {},
      appHead('Meetings', today ? `${today} meeting${today > 1 ? 's' : ''} today` : 'Video calls, daily stand-ups and reminders', [
        h('button', { class: 'abtn', onclick: () => this.openCalendar() }, '📆 Calendar'),
        h('button', { class: 'abtn', onclick: () => reminderDialog(this) }, '🔔 Reminder'),
        sched ? h('button', { class: 'abtn', onclick: () => scheduleDialog(this, { standup: true }) }, '🧍 Daily stand-up') : null,
        sched ? h('button', { class: 'abtn', onclick: () => scheduleDialog(this) }, '🗓 Schedule') : null,
        h('button', { class: 'abtn primary', onclick: () => startInstant(this) }, '🎥 Start a meeting now')]),
      h('div', { class: 'agrid' },
        h('div', {}, panel('Upcoming', upBody, { empty: sched ? 'Nothing scheduled. Set up a daily stand-up or schedule a meeting.' : 'Nothing scheduled yet.' })),
        h('div', {},
          panel('Repeating meetings', [...seriesRows, perm], { empty: sched ? 'No repeating meetings. Try a daily stand-up.' : 'None yet.' }),
          panel('Recent notes', noteRows, { empty: 'Notes appear here after meetings.' }))),
      h('div', { class: 'app-section-t' }, this.wantView === 'calendar' ? 'Calendar · click a day to add a meeting or reminder' : 'All meetings'));
  }
  rowProps(row) {
    const db = this.store.get(row.parentId);
    const view = new DatabaseView(h('div'), db, this);
    const box = h('div', { class: 'row-props' });
    const computed = [];
    db.db.props.filter((pr) => pr.type !== 'title').forEach((pr) => {
      const holder = h('div', { class: 'pv' });
      const draw = () => { holder.innerHTML = ''; holder.append(view.cell(row, pr, { onChange: () => { if (['select', 'multi', 'checkbox', 'date', 'relation'].includes(pr.type)) draw(); computed.forEach((f) => f()); } })); };
      if (pr.type === 'rollup' || pr.type === 'formula') computed.push(draw);
      draw();
      box.append(h('div', { class: 'row-prop' }, h('div', { class: 'pn' }, pr.name), holder));
    });
    return box;
  }
  coverMenu(p, anchor) {
    const pick = (cover) => { this.store.update(p.id, { cover }); this.renderPage(); };
    const cur = autoCover(p);
    const gallery = h('div', { class: 'cover-gallery' }, ...COVER_IMAGES.map((c) => h('button', { class: 'cg-item' + (cur === c.src ? ' on' : ''), title: c.name, onclick: () => { closeModal(); pick(c.src); } },
      h('img', { src: c.src, alt: c.name, loading: 'lazy' }), h('span', {}, c.name))));
    const grads = h('div', { class: 'cover-gallery grads' }, ...COVERS.map((g, i) => h('button', { class: 'cg-item' + (p.cover === g ? ' on' : ''), title: 'Gradient ' + (i + 1), onclick: () => { closeModal(); pick(g); } },
      h('div', { class: 'cg-grad', style: `background:${g}` }))));
    modal('Choose a cover', h('div', {}, gallery, h('div', { class: 'cg-label' }, 'Colors'), grads,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', onclick: () => { closeModal(); this.pickFile('image/*', false, async ([f]) => pick(await imageFileToSrc(f, 2000))); } }, '⬆ Upload image'),
        h('button', { class: 'btn', onclick: () => { const u = prompt('Image link (https://…)'); if (u && safeUrl(u)) { closeModal(); pick(u); } } }, '🔗 Image link'),
        h('button', { class: 'btn', onclick: () => { closeModal(); pick(this.store.isRow(p) ? '' : 'none'); } }, 'Remove cover'))));
  }
  pickFile(accept, multiple, cb, dir = false) {
    const fi = $('fileInput');
    fi.accept = accept; fi.multiple = multiple; fi.value = '';
    if (dir) fi.setAttribute('webkitdirectory', ''); else fi.removeAttribute('webkitdirectory');
    fi.onchange = () => fi.files.length && cb([...fi.files]);
    fi.click();
  }

  /* ---------- page menu ---------- */
  pageMenu(anchor, id = this.current) {
    const p = this.store.get(id);
    if (!p) return;
    const items = [
      { label: p.favorite ? 'Remove from favorites' : 'Add to favorites', icon: '★', action: () => { this.store.update(id, { favorite: !p.favorite }); this.renderTopbar(); } },
      { label: 'Duplicate', icon: '⧉', action: () => { const c = this.duplicate(id, p.parentId); this.go(c.id); } },
      { label: 'Move to…', icon: '↪', action: () => this.pagePicker(anchor, (target) => this.movePage(id, target), { exclude: id, allowRoot: true, onlyPages: true }) },
      { label: 'Copy link', icon: '🔗', action: () => { navigator.clipboard?.writeText(location.href.split('#')[0] + '#/' + id); toast('Link copied'); } },
      p.kind !== 'db' ? { label: p.fullWidth ? 'Normal width' : 'Full width', icon: '↔', action: () => { this.store.update(id, { fullWidth: !p.fullWidth }); this.renderPage(); } } : null,
      { label: 'Version history', icon: '🕘', action: () => this.openHistory(id) },
      !p.parentId || !this.store.get(p.parentId)?.private ? (p.private
        ? { label: 'Share with team', icon: '👥', action: () => this.setPrivate(id, false) }
        : { label: 'Make private (only me)', icon: '🔒', action: () => this.setPrivate(id, true) }) : null,
      p.kind !== 'db' && !p.template ? { label: 'Save as template', icon: '🧩', action: () => { const c = this.duplicate(id, null); this.store.update(c.id, { template: true, title: (p.title || 'Untitled') + ' template', favorite: false }); toast('Saved as a template. It now appears on every new page.'); } } : null,
      { label: 'Export as Markdown', icon: '⬇', action: () => this.exportMd(id) },
      { label: 'Print / save as PDF', icon: '🖨', action: () => { if (id !== this.current) this.go(id); setTimeout(() => print(), 300); } },
      { sep: true },
      { label: 'Move to trash', icon: '🗑', danger: true, action: () => { this.store.trash(id); toast('Moved to trash'); if (id === this.current || this.store.ancestors(this.current).some((a) => a.id === id)) { location.hash = p.parentId && !this.store.get(p.parentId)?.trashed ? '#/' + p.parentId : ''; } } },
    ].filter(Boolean);
    menu.open(items, anchor);
  }
  setPrivate(id, priv) {
    const owner = this.store.adapter.user?.id || 'local';
    const ids = [id, ...this.store.descendants(id).map((d) => d.id)];
    for (const i of ids) { const p = this.store.get(i); if (priv) { p.private = true; p.owner = owner; } else { delete p.private; delete p.owner; } this.store.touch(i, true); }
    this.renderSidebar(); this.renderPage();
    toast(priv ? `Private: only you can see this page${ids.length > 1 ? ` and its ${ids.length - 1} sub-page${ids.length > 2 ? 's' : ''}` : ''}.` : 'Shared with your team again.');
  }
  async openHistory(id) {
    const p = this.store.get(id);
    if (!p) return;
    const list = h('div', { class: 'vh-list' }, h('div', { class: 'muted-note' }, 'Loading…'));
    const preview = h('div', { class: 'vh-preview' });
    modal('Version history · ' + (p.title || 'Untitled'), h('div', { class: 'vh' }, list, preview));
    let versions = [];
    try { versions = await this.store.adapter.versions?.(id) || []; }
    catch (e) { list.innerHTML = ''; list.append(h('p', {}, e.message)); return; }
    list.innerHTML = '';
    const show = (v, row) => {
      list.querySelectorAll('.vh-item').forEach((x) => x.classList.toggle('on', x === row));
      const d = v.data;
      preview.innerHTML = '';
      const lines = (d.blocks || []).map((b) => {
        const t = textOf(b.html || '');
        if (b.type === 'image') return h('div', { class: 'vh-b muted' }, '🖼 image');
        if (!t) return null;
        return h('div', { class: 'vh-b ' + (b.type || 'p') }, (b.type === 'todo' ? (b.checked ? '☑ ' : '☐ ') : b.type === 'bullet' ? '• ' : '') + t);
      }).filter(Boolean);
      preview.append(
        h('div', { class: 'vh-title' }, (d.icon ? d.icon + ' ' : '') + (d.title || 'Untitled')),
        h('div', { class: 'vh-meta' }, new Date(v.created_at).toLocaleString() + (d.updatedBy ? ' · last edited by ' + d.updatedBy.split('@')[0] : '')),
        h('div', { class: 'vh-body' }, ...(lines.length ? lines : [h('div', { class: 'muted' }, d.kind === 'db' ? 'Database settings (views and columns)' : 'Empty page')])),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', onclick: () => {
          const keep = ['title', 'icon', 'cover', 'blocks', 'props', 'db', 'fullWidth'];
          const patch = {}; keep.forEach((k) => { if (k in d) patch[k] = JSON.parse(JSON.stringify(d[k])); });
          this.store.update(id, patch); closeModal(); this.renderPage(); this.renderSidebar(); toast('Version restored. The version before it is kept in history too.');
        } }, 'Restore this version')));
    };
    if (!versions.length) { list.append(h('p', { class: 'muted' }, 'No earlier versions yet. Hive keeps one every 10 minutes while a page is being edited.')); return; }
    versions.forEach((v, i) => {
      const row = h('button', { class: 'vh-item' }, h('b', {}, timeAgo(new Date(v.created_at).getTime())), h('span', {}, (v.data.updatedBy || '').split('@')[0] || ''));
      row.onclick = () => show(v, row);
      list.append(row);
      if (i === 0) show(v, row);
    });
  }
  duplicate(id, parentId, top = true) {
    const src = this.store.get(id);
    const copy = JSON.parse(JSON.stringify(src));
    delete copy.id; delete copy.order; delete copy.createdAt;
    (copy.db?.props || []).forEach((pr) => { if (pr.type === 'relation') delete pr.pair; }); // a copy links one way, so it never edits the original's links
    const kids = this.store.children(id);
    const map = {};
    const np = this.store.create({ ...copy, parentId, title: top ? (src.title || 'Untitled') + ' (copy)' : src.title, favorite: false });
    kids.forEach((k) => { map[k.id] = this.duplicate(k.id, np.id, false).id; });
    (np.blocks || []).forEach((b) => { b.id = uid(); if (b.type === 'page' && map[b.pageId]) b.pageId = map[b.pageId]; });
    this.store.touch(np.id, true);
    return np;
  }
  exportMd(id) {
    const p = this.store.get(id);
    let md = `# ${p.title || 'Untitled'}\n\n`;
    if (p.kind === 'db') {
      const props = p.db.props;
      const rows = this.store.children(id);
      md += '| ' + props.map((x) => x.name).join(' | ') + ' |\n|' + props.map(() => ' --- |').join('') + '\n';
      rows.forEach((r) => { md += '| ' + props.map((x) => displayText(r, x).replace(/\|/g, '\\|')).join(' | ') + ' |\n'; });
    } else md += blocksToMd(p.blocks || [], (pid) => this.store.get(pid)?.title || 'Untitled');
    this.download((p.title || 'Untitled') + '.md', md, 'text/markdown');
  }
  download(name, text, type) {
    const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name.replace(/[\\/:*?"<>|]/g, '-') });
    document.body.append(a); a.click(); a.remove();
  }

  /* ---------- pickers & search ---------- */
  pagePicker(anchor, onPick, { exclude, allowRoot = false, onlyPages = false } = {}) {
    const pages = this.store.live().filter((p) => p.id !== exclude && !this.store.isRow(p) && !(onlyPages && p.kind === 'db') && !(exclude && this.store.ancestors(p.id).some((a) => a.id === exclude)));
    const items = pages.map((p) => ({ label: p.title || 'Untitled', icon: p.icon || (p.kind === 'db' ? '▦' : '📄'), sub: this.store.ancestors(p.id).map((a) => a.title || 'Untitled').join(' / '), action: () => onPick(p.id) }));
    if (allowRoot) items.unshift({ label: 'Top level (no parent)', icon: '⌂', action: () => onPick(null) });
    menu.open(items, anchor, { input: 'Search pages…', width: 320 });
  }
  openSearch() {
    const input = h('input', { class: 'search-input', placeholder: 'Search pages and content…' });
    const results = h('div', { class: 'search-results' });
    let idx = 0, hits = [];
    const run = () => {
      const q = input.value.trim().toLowerCase();
      const all = this.store.live().filter((p) => !this.store.isTrashed(p));
      hits = [];
      if (!q) hits = [...all].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 12).map((p) => ({ p, snip: 'Edited ' + timeAgo(p.updatedAt) }));
      else for (const p of all) {
        const t = (p.title || '').toLowerCase();
        let score = t.includes(q) ? (t.startsWith(q) ? 3 : 2) : 0;
        let snip = '';
        const texts = allBlocks(p.blocks).map((b) => textOf(b.html || '') + ' ' + (b.name || '') + ' ' + textOf(b.body || '') + ' ' + (b.rows || []).flat().map((c) => textOf(c)).join(' '));
        if (this.store.isRow(p)) { const db = this.store.get(p.parentId); texts.push(...db.db.props.map((pr) => displayText(p, pr))); }
        for (const tx of texts) {
          const i = tx.toLowerCase().indexOf(q);
          if (i >= 0) { score = score || 1; snip = esc(tx.slice(Math.max(0, i - 40), i)) + '<b>' + esc(tx.slice(i, i + q.length)) + '</b>' + esc(tx.slice(i + q.length, i + q.length + 80)); break; }
        }
        if (score) hits.push({ p, score, snip });
      }
      if (q) hits.sort((a, b) => b.score - a.score || b.p.updatedAt - a.p.updatedAt);
      hits = hits.slice(0, 50);
      idx = 0;
      draw();
    };
    const draw = () => {
      results.innerHTML = '';
      if (!hits.length) results.append(h('div', { class: 'sr' }, 'No results'));
      hits.forEach((x, i) => {
        const path = this.store.ancestors(x.p.id).map((a) => a.title || 'Untitled').join(' / ');
        const el = h('div', { class: 'sr' + (i === idx ? ' active' : ''), onclick: () => { closeModal(); this.go(x.p.id); } },
          h('div', { class: 'sr-t' }, (x.p.icon || (x.p.kind === 'db' ? '▦' : '📄')) + ' ' + (x.p.title || 'Untitled'), path ? h('span', { style: 'color:var(--muted);font-weight:400;font-size:12px;margin-left:8px' }, path) : null),
          h('div', { class: 'sr-s', html: x.snip }));
        results.append(el);
      });
    };
    input.addEventListener('input', run);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); idx = Math.min(hits.length - 1, idx + 1); draw(); results.children[idx]?.scrollIntoView({ block: 'nearest' }); }
      if (e.key === 'ArrowUp') { e.preventDefault(); idx = Math.max(0, idx - 1); draw(); results.children[idx]?.scrollIntoView({ block: 'nearest' }); }
      if (e.key === 'Enter' && hits[idx]) { closeModal(); this.go(hits[idx].p.id); }
    });
    modal('', h('div', { style: 'display:flex;flex-direction:column;max-height:70vh' }, input, results), { bare: true });
    run();
    input.focus();
  }

  /* ---------- trash ---------- */
  openTrash() {
    const body = h('div');
    const draw = () => {
      body.innerHTML = '';
      const items = this.store.all().filter((p) => p.trashed).sort((a, b) => b.trashed - a.trashed);
      if (!items.length) body.append(h('p', { style: 'color:var(--muted)' }, 'Trash is empty.'));
      items.forEach((p) => body.append(h('div', { class: 'trash-row' },
        h('span', {}, p.icon || '📄'), h('span', { class: 'tt' }, p.title || 'Untitled', h('span', { style: 'color:var(--muted);font-size:12px;margin-left:8px' }, timeAgo(p.trashed))),
        h('button', { class: 'btn', onclick: () => { this.store.restore(p.id); draw(); this.renderPage(); } }, 'Restore'),
        h('button', { class: 'btn danger', onclick: async () => { await this.store.destroy(p.id); draw(); } }, 'Delete forever'))));
      if (items.length) body.append(h('div', { class: 'btn-row' }, h('button', { class: 'btn danger', onclick: () => confirmBox('Empty trash', `Permanently delete ${items.length} page(s)?`, 'Empty trash', async () => { for (const p of items) await this.store.destroy(p.id); this.openTrash(); }) }, 'Empty trash')));
    };
    draw();
    modal('Trash', body);
  }

  /* ---------- import ---------- */
  openImport() {
    const status = h('p', { style: 'color:var(--muted)' });
    const drop = h('div', { class: 'dropzone' }, 'Drop .md files, a Notion export (.zip) or CSV files here');
    const handle = async (files) => {
      status.textContent = 'Reading files…';
      try {
        const collected = await collectFiles(files);
        const backup = collected.find((f) => f.json);
        if (backup) {
          const pages = backup.json.pages || backup.json;
          if (!Array.isArray(pages)) throw new Error('Not a Hive backup file');
          confirmBox('Restore backup', `Add ${pages.length} pages from this backup? Pages with the same id are replaced.`, 'Restore', async () => {
            pages.forEach((p) => { this.store.pages.set(p.id, p); this.store.dirty.add(p.id); });
            await this.store.flush(); this.renderSidebar(); this.route(); toast('Backup restored');
          });
          return;
        }
        const pages = buildPages(collected, { parentId: null });
        if (!pages.length) { status.textContent = 'No Markdown or CSV pages found. In Notion choose Export → "Markdown & CSV".'; return; }
        pages.forEach((p) => { this.store.pages.set(p.id, p); this.store.dirty.add(p.id); });
        await this.store.flush();
        closeModal();
        toast(`Imported ${pages.length} pages`);
        this.renderSidebar();
        const top = pages.find((p) => !p.parentId);
        if (top) this.go(top.id);
      } catch (e) {
        console.error(e);
        status.textContent = 'Import failed: ' + e.message;
      }
    };
    drop.onclick = () => this.pickFile('.zip,.md,.csv,.txt,.json,image/*', true, handle);
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); handle([...e.dataTransfer.files]); });
    modal('Import into Documents', h('div', {},
      h('p', {}, 'Each Markdown (.md) or text file becomes a document, named after the file. You can rename it afterwards by clicking its title. CSV files become tables.'),
      drop, status,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary', onclick: () => this.pickFile('.md,.markdown,.txt,.csv', true, handle) }, '📄 Choose .md files'),
        h('button', { class: 'btn', onclick: () => this.pickFile('.zip', false, handle) }, 'Notion export (.zip)'),
        h('button', { class: 'btn', onclick: () => this.pickFile('', true, handle, true) }, 'A whole folder')),
      h('p', { class: 'muted', style: 'font-size:12px' }, 'From Notion: Settings → Workspace → Export (or a page\'s ⋯ → Export), choose Markdown & CSV with subpages, and drop the .zip here. Sub-pages, databases and images come across.')));
  }

  /* ---------- settings ---------- */
  openSettings() {
    const cfg = this.config();
    const url = h('input', { type: 'text', placeholder: 'https://xxxx.supabase.co', value: cfg.url || '' });
    const key = h('input', { type: 'text', placeholder: 'eyJhbGciOi… (anon public key)', value: cfg.key || '' });
    const adapter = this.store.adapter;
    const signedIn = adapter instanceof SupabaseAdapter && adapter.signedIn;
    const body = h('div', {},
      h('h3', { style: 'margin-top:0' }, 'Where your pages are stored'),
      h('p', {}, cfg.mode === 'supabase' ? '✅ Team sync with Supabase' + (signedIn ? ` (signed in as ${adapter.user.email})` : '') : '💻 This browser only. Teammates can\'t see these pages yet.'),
      
      cfg.fromFile ? null : h('div', {},
        h('label', {}, 'Supabase project URL'), url,
        h('label', {}, 'Supabase anon public key'), key,
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn primary', onclick: () => {
            if (!url.value.trim() || !key.value.trim()) { toast('Fill in both fields'); return; }
            localStorage.setItem(CFG_KEY, JSON.stringify({ mode: 'supabase', url: url.value.trim(), key: key.value.trim() }));
            location.reload();
          } }, 'Connect Supabase'),
          cfg.fromFile ? null : h('button', { class: 'btn', onclick: () => { localStorage.setItem(CFG_KEY, JSON.stringify({ mode: 'local' })); location.reload(); } }, 'Use this browser only'))),
      filesEnabled() && signedIn ? h('div', {},
        h('h3', {}, 'Calendar sync'),
        h('p', {}, h('b', {}, 'See Hive in Google Calendar: '), 'subscribe to the team calendar link. Meetings and reminders appear in Google and update by themselves.'),
        (() => { const out = h('div'); const btn = h('button', { class: 'btn', onclick: async () => {
          try { const { url } = await workerFetch('/calendar/link'); out.innerHTML = '';
            const inp = h('input', { type: 'text', readonly: true, value: url, onclick: (e) => e.target.select() });
            out.append(inp, h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => { navigator.clipboard?.writeText(url); toast('Calendar link copied'); } }, '🔗 Copy link'),
              h('a', { class: 'btn', href: 'https://calendar.google.com/calendar/r/settings/addbyurl', target: '_blank', rel: 'noopener' }, 'Open Google Calendar → From URL')),
              h('p', { class: 'muted', style: 'font-size:12px' }, 'Paste the link there and click Add calendar. Google refreshes it every few hours. Keep the link to your team.'));
          } catch (e) { out.innerHTML = ''; out.append(h('p', { class: 'muted' }, 'Not set up yet (' + e.message + ').')); }
        } }, 'Get my calendar link'); return h('div', {}, btn, out); })(),
        h('p', { style: 'margin-top:14px' }, h('b', {}, 'See Google Calendar in Hive: '), 'paste your calendar\'s secret iCal address. Its events show on the Hive calendar (only for you).'),
        (() => { const inp = h('input', { type: 'text', placeholder: 'https://calendar.google.com/calendar/ical/…/basic.ics', value: getIcalUrl() });
          return h('div', {}, inp, h('div', { class: 'btn-row' },
            h('button', { class: 'btn', onclick: async () => { setIcalUrl(inp.value.trim()); await loadExternal(this); toast(this.externalError && inp.value ? 'Could not read it: ' + this.externalError : (inp.value ? `Loaded ${this.externalEvents.length} events` : 'Removed')); this.externalError = null; } }, 'Save'),
            h('a', { class: 'btn', href: 'https://calendar.google.com/calendar/r/settings', target: '_blank', rel: 'noopener' }, 'Where do I find it?')),
            h('p', { class: 'muted', style: 'font-size:12px' }, 'Google Calendar → Settings → click your calendar → Integrate calendar → "Secret address in iCal format".')); })(),
        h('h3', {}, 'Email notifications'),
        h('p', {}, 'Hive emails you for your reminders, 15 minutes before meetings you attend, and when someone @mentions you.'),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: async (e) => { e.target.disabled = true; try { const r = await workerFetch('/notify/test', { method: 'POST' }); toast('Test email sent to ' + r.to); } catch (err) { toast('Email not working yet: ' + err.message); } e.target.disabled = false; } }, 'Send me a test email'))) : null,
      h('h3', {}, 'Image storage'),
      (() => {
        const inPages = this.store.all().reduce((n, p) => n + (String(p.cover || '').startsWith('data:image/') ? 1 : 0) + (p.blocks || []).filter((b) => b.type === 'image' && String(b.src || '').startsWith('data:image/')).length, 0);
        if (!filesEnabled()) return h('p', {}, 'Images are saved inside pages (uses database space). Add file storage in config.js to keep them separately.');
        const status = h('p', {}, `✅ New images go to file storage. ${inPages ? inPages + ' older image' + (inPages > 1 ? 's are' : ' is') + ' still inside pages.' : 'No images left inside pages.'}`);
        const btn = h('button', { class: 'btn', disabled: !inPages || !signedIn, onclick: async () => {
          btn.disabled = true;
          const r = await moveImagesToStorage(this.store, (d, t) => { btn.textContent = `Moving ${d} / ${t}…`; });
          btn.textContent = 'Done';
          status.textContent = r.failed ? `Moved ${r.total - r.failed} of ${r.total}. ${r.failed} failed, try again later.` : `✅ Moved ${r.total} image${r.total === 1 ? '' : 's'} and freed about ${(r.savedBytes / 1048576).toFixed(1)} MB of database space.`;
          this.renderPage();
        } }, 'Move older images to file storage');
        return h('div', {}, status, inPages ? h('div', { class: 'btn-row' }, btn) : null);
      })(),
      h('h3', {}, 'Backup'),
      h('p', {}, 'Download every page as one file, or move pages from this browser into Supabase by exporting here and importing after connecting.'),
      filesEnabled() && signedIn ? (() => {
        const box = h('div', { class: 'bk-list' }, h('div', { class: 'muted-note' }, 'Loading nightly backups…'));
        const load = async () => {
          try {
            const { backups } = await workerFetch('/backups');
            box.innerHTML = '';
            if (!backups.length) box.append(h('p', { class: 'muted' }, 'No nightly backups yet. They run every night at 3 AM (Paris time).'));
            backups.slice(0, 7).forEach((b) => box.append(h('div', { class: 'bk-row' }, h('span', {}, '🗄 ' + b.name.replace('.json', '')), h('span', { class: 'muted' }, (b.size / 1048576).toFixed(1) + ' MB'),
              h('button', { class: 'btn', onclick: async () => { const data = await workerFetch('/backups/' + b.name); this.download('hive-backup-' + b.name, JSON.stringify(data), 'application/json'); } }, 'Download'))));
          } catch (e) { box.innerHTML = ''; box.append(h('p', { class: 'muted' }, 'Nightly backups are not set up yet (' + e.message + ').')); }
        };
        load();
        return h('div', {}, h('p', {}, 'Hive saves a full copy of the workspace to Cloudflare every night and keeps 30 days.'), box,
          h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: async (e) => { e.target.disabled = true; try { const r = await workerFetch('/backups/run', { method: 'POST' }); toast('Backup done: ' + r.result); load(); } catch (err) { toast(err.message); } e.target.disabled = false; } }, 'Back up now')));
      })() : null,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', onclick: () => this.download(`hive-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ app: 'hive', version: 1, pages: this.store.all() }), 'application/json') }, 'Download backup'),
        h('button', { class: 'btn', onclick: () => { closeModal(); this.openImport(); } }, 'Restore / import')));
    modal('Storage, sync & backups', body);
  }
}

// Installable app + offline support
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
let installPrompt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; document.getElementById('installApp')?.classList.remove('hidden'); });
addEventListener('appinstalled', () => { document.getElementById('installApp')?.classList.add('hidden'); toast('Hive is installed. Open it from your apps or home screen.'); });
window.hiveInstall = async () => {
  if (installPrompt) { installPrompt.prompt(); installPrompt = null; return; }
  const ios = /iphone|ipad/i.test(navigator.userAgent);
  modal('Install Hive as an app', h('div', {},
    h('p', {}, ios ? 'On iPhone or iPad: tap the Share button in Safari, then "Add to Home Screen".' : 'In Chrome or Edge: open the browser menu (⋮) and choose "Install Hive" or "Save and share → Install page as app".'),
    h('p', { class: 'muted' }, 'On Android: browser menu (⋮) → "Add to Home screen". Brave: menu → "Install Hive".')));
};

const app = new App();
window.hive = app;
app.start();
