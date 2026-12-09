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
  async versions(pageId) {
    const { data, error } = await this.client.from('page_versions').select('id, data, created_at').eq('page_id', pageId).order('created_at', { ascending: false }).limit(60);
    if (error) throw new Error(/page_versions/.test(error.message) ? 'Version history is not set up yet (run supabase/upgrade-2.sql).' : error.message);
    return data;
  }
  async remove(ids) {
    const { error } = await this.client.from('pages').delete().in('id', ids);
    if (error) throw error;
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

const CLIENT_ID = uid();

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
    this.adapter.subscribe((ev) => {
      if (ev.deleted) this.pages.delete(ev.deleted);
      else if (ev.page && ev.page.clientId !== CLIENT_ID) {
        const cur = this.pages.get(ev.page.id);
        if (!cur || (ev.page.updatedAt || 0) >= (cur.updatedAt || 0)) this.pages.set(ev.page.id, ev.page);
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
    try { await this.adapter.remove(ids); } catch (e) { this.setStatus('Delete failed: ' + e.message, true); }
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
  async flush() {
    if (!this.dirty.size) return;
    const pages = [...this.dirty].map((id) => this.get(id)).filter(Boolean);
    this.dirty.clear();
    try {
      await this.adapter.save(pages);
      this.setStatus(this.adapter.label);
    } catch (e) {
      pages.forEach((p) => this.dirty.add(p.id));
      this.setStatus('Not saved: ' + e.message, true);
    }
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
