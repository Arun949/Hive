import { loadScript } from './util.js';
// Data store: keeps every page in memory and persists through an adapter.
// Adapters: LocalAdapter (IndexedDB, this browser only) and SupabaseAdapter (shared team data).

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

/* ---------- IndexedDB adapter ---------- */
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('team-workspace', 2);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains('pages')) r.result.createObjectStore('pages', { keyPath: 'id' });
      if (!r.result.objectStoreNames.contains('versions')) r.result.createObjectStore('versions', { keyPath: 'vid', autoIncrement: true }).createIndex('page', 'page_id');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

const isDenied = (e) => /HIVE_DENIED/.test(e?.message || '');
const deniedText = (e) => (e?.message || '').replace(/^.*HIVE_DENIED:\s*/, '');

export class LocalAdapter {
  label = 'Saved in this browser';
  async init() { this.db = await idb(); }
  async loadAll() {
    return new Promise((res, rej) => {
      const t = this.db.transaction('pages').objectStore('pages').getAll();
      t.onsuccess = () => res(t.result);
      t.onerror = () => rej(t.error);
    });
  }
  lastVersion = new Map();
  async save(pages) {
    return new Promise((res, rej) => {
      const tx = this.db.transaction(['pages', 'versions'], 'readwrite');
      const os = tx.objectStore('pages'), vs = tx.objectStore('versions');
      pages.forEach((p) => {
        // keep the previous state at most every 10 minutes (same rule as the Supabase trigger)
        if (Date.now() - (this.lastVersion.get(p.id) || 0) > 10 * 60000) {
          const g = os.get(p.id);
          g.onsuccess = () => { if (g.result) { vs.add({ page_id: p.id, data: g.result, created_at: new Date().toISOString() }); this.lastVersion.set(p.id, Date.now()); } };
        }
        os.put(p);
      });
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
  }
  presence(me, onChange) {
    const bc = new BroadcastChannel('hive-presence'); const peers = new Map(); let state = { ...me };
    const send = (t) => bc.postMessage({ t, id: me.id, ...state });
    bc.onmessage = (e) => { const m = e.data; if (m.t === 'bye') peers.delete(m.id); else { peers.set(m.id, { ...m, seen: Date.now() }); if (m.t === 'hi') send('here'); } onChange([...peers.values()]); };
    setInterval(() => { send('hb'); const now = Date.now(); for (const [k, v] of peers) if (now - v.seen > 12000) peers.delete(k); onChange([...peers.values()]); }, 4000);
    addEventListener('beforeunload', () => send('bye'));
    send('hi');
    return { update: (patch) => { state = { ...state, ...patch }; send('hb'); } };
  }
  async versions(pageId) {
    return new Promise((res, rej) => {
      const t = this.db.transaction('versions').objectStore('versions').index('page').getAll(pageId);
      t.onsuccess = () => res(t.result.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 60));
      t.onerror = () => rej(t.error);
    });
  }
  async remove(ids) {
    return new Promise((res, rej) => {
      const tx = this.db.transaction('pages', 'readwrite');
      ids.forEach((id) => tx.objectStore('pages').delete(id));
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
  }
  subscribe() {}
}

/* ---------- Supabase adapter ---------- */
export class SupabaseAdapter {
  constructor(url, key) { this.url = url; this.key = key; this.label = 'Synced with team'; }
  async init() {
    await loadScript('vendor/supabase.js');
    this.client = window.supabase.createClient(this.url, this.key);
    const { data } = await this.client.auth.getSession();
    this.user = data.session?.user || null;
  }
  get signedIn() { return !!this.user; }
  async signIn(email, password) {
    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    this.user = data.user;
  }
  async magicLink(email) {
    const { error } = await this.client.auth.signInWithOtp({
      email, options: { emailRedirectTo: location.href.split('#')[0], shouldCreateUser: false },
    });
    if (error) throw error;
  }
  async signOut() { await this.client.auth.signOut(); this.user = null; }
  async loadAll() {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.client.from('pages').select('data').range(from, from + 999);
      if (error) throw error;
      out.push(...data.map((r) => r.data));
      if (data.length < 1000) break;
    }
    return out;
  }
  async save(pages) {
    const rows = pages.map((p) => ({ id: p.id, data: p, updated_at: new Date().toISOString(), updated_by: this.user?.id }));
    const { error } = await this.client.from('pages').upsert(rows);
    if (error) throw error;
  }
  presence(me, onChange) {
    const ch = this.client.channel('hive-presence', { config: { presence: { key: me.id } } });
    let state = { ...me };
    ch.on('presence', { event: 'sync' }, () => {
      const all = Object.entries(ch.presenceState()).filter(([k]) => k !== me.id).map(([, v]) => v[v.length - 1]);
      onChange(all);
    }).subscribe((s) => { if (s === 'SUBSCRIBED') ch.track(state); });
    return { update: (patch) => { state = { ...state, ...patch }; ch.track(state).catch(() => {}); } };
  }
  async versions(pageId) {
    const { data, error } = await this.client.from('page_versions').select('id, data, created_at').eq('page_id', pageId).order('created_at', { ascending: false }).limit(60);
    if (error) throw new Error(/page_versions/.test(error.message) ? 'Version history is not set up yet (run supabase/upgrade-2.sql).' : error.message);
    return data;
  }
  async remove(ids) {
    const { error } = await this.client.from('pages').delete().in('id', ids);
    if (error) throw error;
  }
  async fetch(ids) {
    const { data, error } = await this.client.from('pages').select('data').in('id', ids);
    if (error) throw error;
    return data.map((r) => r.data);
  }
  // admin / employee roles kept by the database (supabase/upgrade-3.sql); null when that isn't set up yet
  async roles() {
    const { data, error } = await this.client.from('roles').select('email, role');
    if (error) return null;
    return new Map(data.map((r) => [r.email.toLowerCase(), r.role]));
  }
  subscribe(onRemote) {
    this.client
      .channel('pages-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pages' }, (ev) => {
        if (ev.eventType === 'DELETE') onRemote({ deleted: ev.old.id });
        else onRemote({ page: ev.new.data });
      })
      .subscribe();
  }
}

export const CLIENT_ID = uid();
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Three-way merge so two people editing the same page don't overwrite each other.
// base = last version both sides agreed on, local = my unsaved copy, remote = what just arrived.
export function mergePage(base, local, remote) {
  base = base || {};
  const out = {};
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    if (k === 'blocks' || k === 'props' || k === 'comments') continue;
    out[k] = !same(local[k], base[k]) ? local[k] : remote[k];
  }
  // properties: per field
  const bp = base.props || {}, lp = local.props || {}, rp = remote.props || {};
  out.props = {};
  for (const k of new Set([...Object.keys(lp), ...Object.keys(rp)])) {
    const v = !same(lp[k], bp[k]) ? lp[k] : rp[k];
    if (v !== undefined) out.props[k] = v;
  }
  // blocks: per block, keeping both sides' new blocks
  const map = (arr) => new Map((arr || []).map((b) => [b.id, b]));
  const B = map(base.blocks), L = map(local.blocks), R = map(remote.blocks);
  const changedL = (id) => !same(L.get(id), B.get(id));
  const changedR = (id) => !same(R.get(id), B.get(id));
  const res = [];
  for (const rb of remote.blocks || []) {
    if (L.has(rb.id)) res.push(changedL(rb.id) ? L.get(rb.id) : rb);
    else if (!B.has(rb.id) || changedR(rb.id)) res.push(rb); // new on their side, or they edited what I deleted
  }
  const lb = local.blocks || [];
  lb.forEach((b, i) => {
    if (res.some((x) => x.id === b.id)) return;
    const newHere = !B.has(b.id);
    if (!newHere && !changedL(b.id)) return; // they deleted it and I didn't touch it
    let at = 0;
    for (let j = i - 1; j >= 0; j--) { const k = res.findIndex((x) => x.id === lb[j].id); if (k >= 0) { at = k + 1; break; } }
    res.splice(at, 0, b);
  });
  out.blocks = res;
  // comments: keep everyone's, prefer my copy of one I changed (resolve/edit), drop ones deleted on one side only if untouched
  const cm = (arr) => new Map((arr || []).map((c) => [c.id, c]));
  const CB = cm(base.comments), CL = cm(local.comments), CR = cm(remote.comments);
  const comments = [];
  for (const id of new Set([...CL.keys(), ...CR.keys()])) {
    const l = CL.get(id), r = CR.get(id), b = CB.get(id);
    if (l && r) comments.push(!same(l, b) ? l : r);
    else if (l && (!b || !same(l, b))) comments.push(l);
    else if (r && (!b || !same(r, b))) comments.push(r);
  }
  if (comments.length || local.comments || remote.comments) out.comments = comments.sort((a, b) => a.ts - b.ts);
  return out;
}
const replaceInPlace = (obj, data) => { for (const k of Object.keys(obj)) if (!(k in data)) delete obj[k]; Object.assign(obj, data); };

/* ---------- Store ---------- */
export class Store {
  pages = new Map();
  listeners = new Set();
  dirty = new Set();
  timer = null;
  status = '';

  async init(adapter) {
    this.adapter = adapter;
    await adapter.init();
  }
  async load() {
    const all = await this.adapter.loadAll();
    this.pages = new Map(all.map((p) => [p.id, p]));
    this.base = new Map(all.map((p) => [p.id, clone(p)]));
    this.revs = new Map(); all.forEach((p) => this.remember(p));
    this.adapter.subscribe((ev) => {
      if (ev.deleted) { this.pages.delete(ev.deleted); this.base.delete(ev.deleted); }
      else if (ev.page && ev.page.clientId !== CLIENT_ID) {
        const r = ev.page, cur = this.pages.get(r.id), base = this.base.get(r.id);
        this.remember(r);
        if (!cur) this.pages.set(r.id, r);
        else {
          const mine = this.dirty.has(r.id) || this.inFlight?.has(r.id);
          const missedMine = base?.rev && r.baseRev !== base.rev; // they edited an older copy than my latest save
          if (mine || missedMine) {
            // merge from the version both of us started from, keep both sides' edits
            const anc = (r.baseRev && this.revs.get(r.baseRev)) || base;
            const merged = mergePage(anc, cur, r);
            const META = new Set(['rev', 'baseRev', 'updatedAt', 'updatedBy', 'clientId']);
            const changed = [...new Set([...Object.keys(merged), ...Object.keys(r)])].some((k) => !META.has(k) && !same(merged[k], r[k]));
            if (changed) { replaceInPlace(cur, { ...merged, rev: r.rev, updatedAt: Date.now(), clientId: CLIENT_ID }); this.dirty.add(r.id); this.schedule(); }
            else replaceInPlace(cur, r);
          } else replaceInPlace(cur, r); // keep the same object so open editors stay attached
        }
        this.base.set(r.id, clone(r));
      }
      this.emit({ remote: true, id: ev.deleted || ev.page?.id });
    });
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { this.listeners.forEach((f) => f(ev)); }
  setStatus(s, err = false) { this.status = s; this.emit({ status: s, err }); }

  get(id) { return this.pages.get(id); }
  all() { return [...this.pages.values()]; }
  live() { return this.all().filter((p) => !p.trashed); }
  children(parentId) {
    return this.live()
      .filter((p) => (p.parentId || null) === (parentId || null))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt - b.createdAt));
  }
  ancestors(id) {
    const out = [];
    let p = this.get(id);
    while (p && p.parentId) { p = this.get(p.parentId); if (p) out.unshift(p); }
    return out;
  }
  isRow(p) { const par = p && p.parentId && this.get(p.parentId); return !!(par && par.kind === 'db'); }

  create(data = {}) {
    const now = Date.now();
    const siblings = this.children(data.parentId);
    const p = {
      id: uid(), parentId: null, kind: 'page', title: '', icon: '', cover: '',
      blocks: [], props: {}, favorite: false, trashed: 0,
      order: siblings.length ? Math.max(...siblings.map((s) => s.order ?? 0)) + 1 : 0,
      createdAt: now, updatedAt: now, ...data,
    };
    if (p.kind === 'db' && !p.db) p.db = defaultDb();
    const parent = p.parentId && this.pages.get(p.parentId);
    if (parent?.private && !('private' in data)) { p.private = true; p.owner = parent.owner; } // children of a private page stay private
    this.pages.set(p.id, p);
    this.touch(p.id);
    return p;
  }
  update(id, patch, { silent = false } = {}) {
    const p = this.get(id);
    if (!p) return;
    Object.assign(p, patch);
    this.touch(id, silent);
    return p;
  }
  // mark a page changed (after in-place mutation)
  touch(id, silent = false) {
    const p = this.get(id);
    if (p) { p.updatedAt = Date.now(); p.clientId = CLIENT_ID; }
    this.dirty.add(id);
    this.schedule();
    if (!silent) this.emit({ id });
  }
  descendants(id) {
    const out = [];
    const walk = (pid) => this.all().filter((p) => p.parentId === pid).forEach((c) => { out.push(c); walk(c.id); });
    walk(id);
    return out;
  }
  trash(id) {
    const now = Date.now();
    this.update(id, { trashed: now });
  }
  restore(id) {
    const p = this.get(id);
    if (p.parentId && (!this.get(p.parentId) || this.get(p.parentId).trashed)) p.parentId = null;
    this.update(id, { trashed: 0 });
  }
  async destroy(id) {
    const ids = [id, ...this.descendants(id).map((p) => p.id)];
    ids.forEach((i) => { this.pages.delete(i); this.dirty.delete(i); });
    this.emit({ id });
    try { await this.adapter.remove(ids); } catch (e) { if (isDenied(e)) await this.restoreFromServer(ids, deniedText(e)); else this.setStatus('Delete failed: ' + e.message, true); }
  }
  isTrashed(p) {
    while (p) { if (p.trashed) return true; p = p.parentId && this.get(p.parentId); }
    return false;
  }
  schedule() {
    clearTimeout(this.timer);
    this.setStatus('Saving…');
    this.timer = setTimeout(() => this.flush(), 600);
  }
  // remember recent versions by revision id, so merges can find the common starting point
  remember(p) {
    if (!p?.rev || !this.revs) return;
    this.revs.set(p.rev, clone(p));
    if (this.revs.size > 400) this.revs.delete(this.revs.keys().next().value);
  }
  async flush() {
    if (!this.dirty.size) return;
    const pages = [...this.dirty].map((id) => this.get(id)).filter(Boolean);
    this.dirty.clear();
    this.inFlight = new Set(pages.map((p) => p.id));
    pages.forEach((p) => { p.baseRev = this.base?.get(p.id)?.rev || p.rev || null; p.rev = uid(); });
    const snap = pages.map((p) => clone(p));
    snap.forEach((p) => this.remember(p));
    try {
      await this.adapter.save(pages);
      snap.forEach((p) => this.base?.set(p.id, p));
      this.inFlight = null;
      this.setStatus(this.adapter.label);
    } catch (e) {
      this.inFlight = null;
      if (isDenied(e)) return this.saveEach(pages, snap);
      pages.forEach((p) => this.dirty.add(p.id));
      this.setStatus('Not saved: ' + e.message, true);
    }
  }
  // The database refused part of a save (a role rule). Save page by page; put refused pages back to the server's copy.
  async saveEach(pages, snap) {
    const refused = []; let msg = '';
    for (let i = 0; i < pages.length; i++) {
      try { await this.adapter.save([pages[i]]); this.base?.set(pages[i].id, snap[i]); } catch (e) {
        if (isDenied(e)) { refused.push(pages[i].id); msg = deniedText(e); } else { this.dirty.add(pages[i].id); this.setStatus('Not saved: ' + e.message, true); return; }
      }
    }
    if (refused.length) await this.restoreFromServer(refused, msg);
    this.setStatus(this.adapter.label);
  }
  async restoreFromServer(ids, msg) {
    try {
      const fresh = await this.adapter.fetch(ids);
      fresh.forEach((p) => { this.pages.set(p.id, p); this.base?.set(p.id, clone(p)); this.dirty.delete(p.id); });
    } catch (e) { console.warn(e); }
    this.emit({ denied: msg || 'Only admins can change this.' });
  }
  async replaceAll(pages) {
    this.pages = new Map(pages.map((p) => [p.id, p]));
    pages.forEach((p) => this.dirty.add(p.id));
    await this.flush();
    this.emit({});
  }
}

export function defaultDb() {
  const status = uid();
  return {
    props: [
      { id: 'title', name: 'Name', type: 'title' },
      { id: status, name: 'Status', type: 'select', options: [
        { id: uid(), name: 'Not started', color: 'gray' },
        { id: uid(), name: 'In progress', color: 'blue' },
        { id: uid(), name: 'Done', color: 'green' },
      ] },
      { id: uid(), name: 'Date', type: 'date' },
    ],
    views: [{ id: uid(), name: 'Table', type: 'table', sort: null, filters: [] },
            { id: uid(), name: 'Board', type: 'board', groupBy: status, sort: null, filters: [] }],
  };
}
