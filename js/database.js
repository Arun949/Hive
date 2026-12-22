import { uid } from './store.js';
import { h, esc, tagStyle, colorNames, fmtDate, textOf } from './util.js';
import { menu, textPrompt, confirmBox, toast, modal, closeModal } from './ui.js';
import { compile, evaluate, formatResult, fmtNum, FORMULA_HELP } from './formula.js';

export const PROP_TYPES = {
  text: { label: 'Text', icon: '≡' },
  number: { label: 'Number', icon: '#' },
  select: { label: 'Select', icon: '▾' },
  multi: { label: 'Multi-select', icon: '☰' },
  date: { label: 'Date', icon: '📅' },
  checkbox: { label: 'Checkbox', icon: '☑' },
  url: { label: 'URL', icon: '🔗' },
  person: { label: 'Person', icon: '👤' },
  created: { label: 'Created time', icon: '⏱' },
  updated: { label: 'Last edited time', icon: '⏱' },
  relation: { label: 'Relation', icon: '↗', special: true },
  rollup: { label: 'Rollup', icon: '🔍', special: true },
  formula: { label: 'Formula', icon: 'ƒ', special: true },
};
export const ROLLUP_FNS = {
  show: 'Show original', count: 'Count', count_values: 'Count values', count_unique: 'Count unique values', empty: 'Count empty',
  sum: 'Sum', avg: 'Average', min: 'Min', max: 'Max', earliest: 'Earliest date', latest: 'Latest date',
  checked: 'Checked', percent_checked: 'Percent checked',
};
const COMPUTED = new Set(['rollup', 'formula']);

// The store, for values that look across rows (relations, rollups, formulas).
let STORE = null;
export function useStore(store) { STORE = store; }
const liveRow = (id) => { const r = STORE?.get(id); return r && !STORE.isTrashed(r) ? r : null; };
export const dbOf = (row) => STORE?.get(row?.parentId)?.db;
const VIEW_TYPES = { table: '▦ Table', board: '▥ Board', gallery: '▣ Gallery', list: '☰ List', calendar: '📅 Calendar' };

/* ---------- values ---------- */
export function getVal(row, prop, depth = 0) {
  if (prop.type === 'title') return row.title || '';
  if (prop.type === 'created') return row.createdAt;
  if (prop.type === 'updated') return row.updatedAt;
  if (prop.type === 'relation') return (row.props?.[prop.id] || []).filter((id) => liveRow(id));
  if (prop.type === 'rollup') return rollupVal(row, prop, depth);
  if (prop.type === 'formula') return formulaVal(row, prop, depth);
  return row.props?.[prop.id];
}
// A property value in plain form (names, titles, dates, numbers) for formulas and rollups.
export function plainVal(row, prop, depth = 0) {
  const v = getVal(row, prop, depth);
  switch (prop.type) {
    case 'select': return prop.options?.find((o) => o.id === v)?.name || '';
    case 'multi': return (v || []).map((id) => prop.options?.find((o) => o.id === id)?.name).filter(Boolean);
    case 'relation': return v.map((id) => STORE.get(id)?.title || 'Untitled');
    case 'date': return v ? new Date(v + (v.length === 10 ? 'T00:00:00' : '')) : '';
    case 'created': case 'updated': return v ? new Date(v) : '';
    case 'checkbox': return !!v;
    case 'number': return v === '' || v == null ? '' : +v;
    default: return v ?? '';
  }
}
function rollupVal(row, prop, depth) {
  if (depth > 6) return '';
  const rel = dbOf(row)?.props.find((p) => p.id === prop.relation);
  if (!rel || rel.type !== 'relation') return '';
  const target = STORE.get(rel.target)?.db; const tp = target?.props.find((p) => p.id === prop.targetProp);
  const rows = getVal(row, rel).map((id) => STORE.get(id));
  if (prop.fn === 'count' || !tp) return rows.length;
  const vals = rows.map((r) => plainVal(r, tp, depth + 1)).flat();
  const filled = vals.filter((x) => !(x === '' || x == null || x === false));
  const nums = filled.map((x) => (x instanceof Date ? NaN : +x)).filter((x) => !isNaN(x));
  const dates = filled.filter((x) => x instanceof Date && !isNaN(x)).sort((a, b) => a - b);
  switch (prop.fn) {
    case 'count_values': return filled.length;
    case 'count_unique': return new Set(filled.map(String)).size;
    case 'empty': return vals.length - filled.length;
    case 'sum': return nums.reduce((a, b) => a + b, 0);
    case 'avg': return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : '';
    case 'min': return nums.length ? Math.min(...nums) : '';
    case 'max': return nums.length ? Math.max(...nums) : '';
    case 'earliest': return dates[0] || '';
    case 'latest': return dates.at(-1) || '';
    case 'checked': return vals.filter((x) => x === true).length;
    case 'percent_checked': return vals.length ? Math.round((vals.filter((x) => x === true).length / vals.length) * 100) + '%' : '';
    default: return vals;
  }
}
function formulaVal(row, prop, depth) {
  if (depth > 6) return '';
  const c = compile(prop.expr || '');
  if (c.error) return '';
  const props = dbOf(row)?.props || [];
  try {
    return evaluate(c.ast, (name) => {
      const p = props.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
      if (!p) throw new Error(`no property "${name}"`);
      return p.id === prop.id ? '' : plainVal(row, p, depth + 1);
    });
  } catch { return ''; }
}
function sortKey(row, prop) {
  const v = getVal(row, prop);
  if (prop.type === 'select') { const i = (prop.options || []).findIndex((o) => o.id === v); return i < 0 ? 1e9 : i; }
  if (prop.type === 'multi') return (v || []).length;
  if (prop.type === 'number') return v === '' || v == null ? -Infinity : +v;
  if (prop.type === 'checkbox') return v ? 1 : 0;
  if (prop.type === 'relation') return v.length;
  if (COMPUTED.has(prop.type)) return typeof v === 'number' ? v : v instanceof Date ? +v : typeof v === 'boolean' ? +v : formatResult(v).toLowerCase();
  return (v ?? '').toString().toLowerCase();
}
export function displayText(row, prop) {
  const v = getVal(row, prop);
  switch (prop.type) {
    case 'select': return prop.options?.find((o) => o.id === v)?.name || '';
    case 'multi': return (v || []).map((id) => prop.options?.find((o) => o.id === id)?.name).filter(Boolean).join(', ');
    case 'checkbox': return v ? 'Yes' : 'No';
    case 'date': return fmtDate(v);
    case 'created': case 'updated': return v ? new Date(v).toLocaleString() : '';
    case 'relation': return v.map((id) => STORE.get(id)?.title || 'Untitled').join(', ');
    case 'rollup': case 'formula': return Array.isArray(v) ? v.map(formatResult).filter(Boolean).join(', ') : formatResult(v);
    default: return v == null ? '' : String(v);
  }
}
function matches(row, f, db) {
  const prop = db.props.find((p) => p.id === f.prop);
  if (!prop) return true;
  const v = getVal(row, prop);
  switch (f.op) {
    case 'is': return prop.type === 'multi' ? (v || []).includes(f.value) : v === f.value;
    case 'empty': return v == null || v === '' || (Array.isArray(v) && !v.length);
    case 'checked': return !!v;
    case 'unchecked': return !v;
    default: return displayText(row, prop).toLowerCase().includes((f.value || '').toLowerCase());
  }
}

// Set a relation's rows and keep the paired property on the other database in step.
export function setRelation(row, prop, ids) {
  ids = [...new Set(ids)];
  const before = new Set(row.props?.[prop.id] || []);
  row.props = row.props || {};
  row.props[prop.id] = ids;
  STORE.touch(row.id, true);
  if (!prop.pair) return;
  const pairProp = STORE.get(prop.target)?.db?.props.find((p) => p.id === prop.pair);
  if (!pairProp) return;
  const after = new Set(ids);
  for (const id of new Set([...before, ...after])) {
    if (before.has(id) === after.has(id)) continue;
    const other = STORE.get(id); if (!other) continue;
    other.props = other.props || {};
    const cur = (other.props[pairProp.id] || []).filter((x) => x !== row.id);
    if (after.has(id)) cur.push(row.id);
    other.props[pairProp.id] = cur;
    STORE.touch(other.id, true);
  }
}

/* ---------- Database view ---------- */
export class DatabaseView {
  // scope: { prop, id } shows only rows linked to one record (e.g. the tickets of one project) and links new rows to it.
  constructor(root, dbPage, app, { inline = false, scope = null, viewType = null } = {}) {
    this.root = root; this.page = dbPage; this.app = app; this.store = app.store; this.inline = inline || !!scope; this.scope = scope;
    useStore(app.store);
    this.q = '';
    const want = viewType || (dbPage.meetings && (app.wantView || 'table')); if (!viewType) app.wantView = null;
    this.viewId = (want && dbPage.db.views.find((v) => v.type === want)?.id) || dbPage.db.views[0]?.id;
    this.month = new Date(); this.month.setDate(1);
    this.render();
  }
  get db() { return this.page.db; }
  get view() { return this.db.views.find((v) => v.id === this.viewId) || this.db.views[0]; }
  saveDb(rerender = true) { this.store.touch(this.page.id, true); this.app.onLocalEdit(this.page.id); if (rerender) this.render(); }
  rows() {
    let rows = this.store.children(this.page.id);
    if (this.scope) rows = rows.filter((r) => (r.props?.[this.scope.prop] || []).includes(this.scope.id));
    const v = this.view;
    (v.filters || []).forEach((f) => { rows = rows.filter((r) => matches(r, f, this.db)); });
    if (this.q) {
      const q = this.q.toLowerCase();
      rows = rows.filter((r) => this.db.props.some((p) => displayText(r, p).toLowerCase().includes(q)));
    }
    if (v.sort) {
      const prop = this.db.props.find((p) => p.id === v.sort.prop);
      if (prop) rows = [...rows].sort((a, b) => { const x = sortKey(a, prop), y = sortKey(b, prop); return (x > y ? 1 : x < y ? -1 : 0) * (v.sort.dir === 'desc' ? -1 : 1); });
    }
    return rows;
  }
  newRow(props = {}, open = false) {
    const row = this.store.create({ parentId: this.page.id, props, createdBy: this.store.userName || '' });
    if (this.scope) { const sp = this.db.props.find((p) => p.id === this.scope.prop); if (sp) setRelation(row, sp, [this.scope.id]); }
    if (open) this.app.go(row.id, { focusTitle: true });
    else this.render(row.id);
    return row;
  }

  render(focusRowId) {
    this.root.innerHTML = '';
    const v = this.view;
    if (!v) return;
    const bar = h('div', { class: 'db-bar' });
    this.db.views.forEach((vw) => {
      const tab = h('button', { class: 'view-tab' + (vw.id === v.id ? ' active' : ''), onclick: () => { if (vw.id === this.viewId) this.viewMenu(vw, tab); else { this.viewId = vw.id; this.render(); } } }, (VIEW_TYPES[vw.type] || '').split(' ')[0] + ' ' + vw.name);
      bar.append(tab);
    });
    bar.append(h('button', { class: 'view-tab', title: 'Add view', onclick: (e) => this.addView(e.currentTarget) }, '+'));
    const search = h('input', { placeholder: 'Search…', value: this.q });
    search.addEventListener('input', () => { this.q = search.value; this.renderBody(); });
    const tools = h('div', { class: 'db-tools' },
      h('button', { class: v.filters?.length ? 'on' : '', onclick: (e) => this.filterMenu(e.currentTarget) }, 'Filter' + (v.filters?.length ? ` (${v.filters.length})` : '')),
      h('button', { class: v.sort ? 'on' : '', onclick: (e) => this.sortMenu(e.currentTarget) }, 'Sort'),
      search,
      h('button', { class: 'btn primary', onclick: () => this.newRow({}, !this.inline) }, 'New'));
    bar.append(tools);
    this.root.append(bar);
    if (v.filters?.length) {
      const chips = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px' });
      v.filters.forEach((f, i) => {
        const prop = this.db.props.find((p) => p.id === f.prop);
        if (!prop) return;
        const label = f.op === 'is' ? (prop.options?.find((o) => o.id === f.value)?.name || f.value) : f.op === 'contains' ? `contains "${f.value}"` : f.op;
        chips.append(h('span', { class: 'tag', style: tagStyle('blue') }, `${prop.name}: ${label} `,
          h('button', { onclick: () => { v.filters.splice(i, 1); this.saveDb(); } }, '×')));
      });
      this.root.append(chips);
    }
    this.body = h('div');
    this.root.append(this.body);
    this.renderBody(focusRowId);
  }
  renderBody(focusRowId) {
    this.body.innerHTML = '';
    const rows = this.rows();
    const t = this.view.type;
    if (t === 'board') this.renderBoard(rows);
    else if (t === 'gallery') this.renderGallery(rows);
    else if (t === 'calendar') this.renderCalendar(rows);
    else if (t === 'list') this.renderList(rows);
    else this.renderTable(rows, focusRowId);
  }

  /* ---- table ---- */
  renderTable(rows, focusRowId) {
    const props = this.visibleProps();
    const table = h('table', { class: 'dbt' });
    const hr = h('tr');
    props.forEach((p) => hr.append(h('th', {}, h('button', { onclick: (e) => this.propMenu(p, e.currentTarget) },
      h('span', {}, p.type === 'title' ? 'Aa' : PROP_TYPES[p.type]?.icon), p.name))));
    hr.append(h('th', {}, h('button', { title: 'Add property', onclick: (e) => this.addProp(e.currentTarget) }, '+')));
    table.append(h('thead', {}, hr));
    const tb = h('tbody');
    rows.forEach((r) => {
      const tr = h('tr');
      props.forEach((p) => {
        const td = h('td', { class: p.type === 'title' ? 'title-cell' : '' }, this.cell(r, p));
        if (p.type === 'title') td.append(h('button', { class: 'open-row', onclick: () => this.app.go(r.id) }, 'Open'));
        tr.append(td);
      });
      tr.append(h('td', { style: 'min-width:40px' }, h('button', { class: 'icon-btn small', title: 'Delete row', onclick: () => { this.store.trash(r.id); this.render(); } }, '🗑')));
      tb.append(tr);
    });
    table.append(tb);
    this.body.append(h('div', { class: 'table-wrap' }, table),
      h('div', { class: 'add-row', onclick: () => this.newRow(this.defaultsFromFilters()) }, '+ New'),
      h('div', { class: 'db-count' }, `${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`));
    if (focusRowId) {
      const c = [...tb.querySelectorAll('tr')][rows.findIndex((r) => r.id === focusRowId)]?.querySelector('.cell[contenteditable]');
      c?.focus();
    }
  }
  visibleProps() { const hidden = this.view.hidden || []; return this.db.props.filter((p) => !hidden.includes(p.id)); }
  defaultsFromFilters() {
    const out = {};
    (this.view.filters || []).forEach((f) => { if (f.op === 'is') { const p = this.db.props.find((x) => x.id === f.prop); out[f.prop] = p?.type === 'multi' ? [f.value] : f.value; } if (f.op === 'checked') out[f.prop] = true; });
    return out;
  }

  // editable cell for any property type (also used on row pages)
  cell(row, prop, { onChange } = {}) {
    const set = (val, rerender = true) => {
      if (prop.type === 'title') row.title = val; else { row.props = row.props || {}; row.props[prop.id] = val; }
      this.store.touch(row.id, true);
      this.app.onLocalEdit(row.id);
      onChange?.();
      if (rerender && !onChange) this.renderBody();
      else if (!rerender) document.querySelectorAll(`.cell.computed[data-row="${row.id}"]`).forEach((el) => { const pp = this.db.props.find((x) => x.id === el.dataset.prop); if (pp) el.textContent = displayText(row, pp); });
    };
    const v = getVal(row, prop);
    switch (prop.type) {
      case 'title': case 'text': case 'url': case 'person': case 'number': {
        const c = h('div', { class: 'cell', contenteditable: 'true' });
        c.textContent = v ?? '';
        if (prop.type === 'title' && !v) c.setAttribute('data-ph', 'Untitled');
        c.addEventListener('input', () => {
          let t = c.textContent;
          if (prop.type === 'number') t = t.trim() === '' ? '' : (isNaN(+t) ? t : +t);
          set(t, false);
        });
        c.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); c.blur(); } });
        c.addEventListener('blur', () => { if (prop.type === 'title') this.app.renderSidebar(); });
        if (prop.type === 'url' && v) {
          return h('div', { style: 'display:flex;align-items:center' }, c, h('a', { href: /^https?:/i.test(v) ? v : 'https://' + v, target: '_blank', rel: 'noopener', class: 'icon-btn small', title: 'Open link' }, '↗'));
        }
        return c;
      }
      case 'checkbox': {
        const cb = h('input', { type: 'checkbox' });
        cb.checked = !!v;
        cb.addEventListener('change', () => set(cb.checked));
        return h('div', { class: 'cell' }, cb);
      }
      case 'date': {
        const d = h('input', { type: 'date', class: 'plain', value: v || '' });
        d.addEventListener('change', () => set(d.value));
        return h('div', { class: 'cell' }, d);
      }
      case 'select': case 'multi': {
        const c = h('div', { class: 'cell', style: 'cursor:pointer' });
        const ids = prop.type === 'multi' ? (v || []) : (v ? [v] : []);
        ids.forEach((id) => { const o = prop.options?.find((x) => x.id === id); if (o) c.append(h('span', { class: 'tag', style: tagStyle(o.color) }, o.name)); });
        c.addEventListener('click', () => this.optionPicker(prop, c, ids, (next) => set(prop.type === 'multi' ? next : next[0] || '')));
        return c;
      }
      case 'created': case 'updated':
        return h('div', { class: 'cell', style: 'color:var(--muted)' }, v ? new Date(v).toLocaleString() : '');
      case 'relation': {
        const c = h('div', { class: 'cell rel-cell', style: 'cursor:pointer' });
        v.forEach((id) => { const r = STORE.get(id); c.append(h('a', { class: 'rel-chip', href: '#/' + id, onclick: (e) => e.stopPropagation() }, (r.icon || '📄') + ' ' + (r.title || 'Untitled'))); });
        if (!STORE.get(prop.target)) c.append(h('span', { class: 'muted-note' }, 'linked database was deleted'));
        c.addEventListener('click', () => this.relationPicker(row, prop, c, () => { if (onChange) onChange(); else this.renderBody(); }));
        return c;
      }
      case 'rollup': case 'formula': {
        const text = displayText(row, prop);
        const c = h('div', { class: 'cell computed' + (typeof v === 'number' ? ' num' : ''), 'data-row': row.id, 'data-prop': prop.id }, text);
        if (prop.type === 'formula' && compile(prop.expr || '').error) { c.textContent = '⚠ formula error'; c.title = compile(prop.expr || '').error; }
        return c;
      }
    }
    return h('div', { class: 'cell' });
  }
  // Link rows of another database. Keeps the other side's paired property in step (two-way).
  relationPicker(row, prop, anchor, done) {
    const target = STORE.get(prop.target);
    if (!target) return toast('The linked database was deleted');
    const rect = anchor.getBoundingClientRect(); // the cell is redrawn after each pick
    const draw = (filter = '') => {
      const cur = new Set(getVal(row, prop));
      const rows = STORE.children(target.id).filter((r) => !STORE.isTrashed(r));
      const items = rows.map((r) => ({ label: r.title || 'Untitled', icon: cur.has(r.id) ? '✓' : (r.icon || '📄'), keep: true,
        action: () => { setRelation(row, prop, cur.has(r.id) ? [...cur].filter((x) => x !== r.id) : [...cur, r.id]); const f = menu.filter || ''; done(); draw(f); } }));
      items.push({ label: 'New row in ' + (target.title || 'Untitled'), icon: '＋', action: () => textPrompt(rect, { placeholder: 'Name', onSubmit: (t) => {
        if (!t) return; const nr = STORE.create({ parentId: target.id, title: t }); setRelation(row, prop, [...cur, nr.id]); done(); } }) });
      menu.open(items, rect, { input: true, width: 300, filter });
    };
    draw();
  }
  optionPicker(prop, anchor, selected, onPick) {
    prop.options = prop.options || [];
    const items = prop.options.map((o) => ({
      label: o.name, icon: selected.includes(o.id) ? '✓' : ' ',
      action: () => {
        let next = prop.type === 'multi' ? (selected.includes(o.id) ? selected.filter((x) => x !== o.id) : [...selected, o.id]) : (selected.includes(o.id) ? [] : [o.id]);
        onPick(next);
      },
    }));
    menu.open(items, anchor, { input: 'Search or create an option, then press Enter', width: 280 });
    const inp = menu.el.querySelector('input.minput');
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && inp.value.trim() && !menu.shown.length) {
        e.stopPropagation();
        const o = { id: uid(), name: inp.value.trim(), color: colorNames[prop.options.length % colorNames.length] };
        prop.options.push(o);
        this.store.touch(this.page.id, true);
        menu.close();
        onPick(prop.type === 'multi' ? [...selected, o.id] : [o.id]);
      }
    }, true);
  }

  /* ---- board ---- */
  renderBoard(rows) {
    let prop = this.db.props.find((p) => p.id === this.view.groupBy && p.type === 'select') || this.db.props.find((p) => p.type === 'select');
    if (!prop) {
      this.body.append(h('p', { style: 'color:var(--muted)' }, 'A board groups rows by a Select property. ',
        h('button', { class: 'btn', onclick: () => { const p = { id: uid(), name: 'Status', type: 'select', options: [] }; this.db.props.push(p); this.view.groupBy = p.id; this.saveDb(); } }, 'Add a Status property')));
      return;
    }
    this.view.groupBy = prop.id;
    const board = h('div', { class: 'board' });
    const groups = [{ id: '', name: 'No ' + prop.name, color: 'gray' }, ...(prop.options || [])];
    groups.forEach((g) => {
      const items = rows.filter((r) => (getVal(r, prop) || '') === g.id);
      if (!g.id && !items.length) return;
      const col = h('div', { class: 'board-col', 'data-g': g.id },
        h('div', { class: 'board-col-h' }, h('span', { class: 'tag', style: tagStyle(g.color) }, g.name), h('span', { class: 'cnt' }, items.length)));
      items.forEach((r) => {
        const card = h('div', { class: 'card', draggable: 'true', onclick: () => this.app.go(r.id) },
          h('div', { class: 'card-t' }, (r.icon ? r.icon + ' ' : '') + (r.title || 'Untitled')),
          ...this.cardProps(r, [prop.id]));
        card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/row', r.id); });
        col.append(card);
      });
      col.append(h('div', { class: 'board-add', onclick: () => this.newRow({ ...this.defaultsFromFilters(), [prop.id]: g.id }, true) }, '+ New'));
      col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('over'); });
      col.addEventListener('dragleave', () => col.classList.remove('over'));
      col.addEventListener('drop', (e) => {
        e.preventDefault();
        const id = e.dataTransfer.getData('text/row');
        const r = this.store.get(id);
        if (r) { r.props = r.props || {}; r.props[prop.id] = g.id; this.store.touch(id, true); this.app.onLocalEdit(id); this.renderBody(); }
      });
      board.append(col);
    });
    board.append(h('div', { class: 'board-add', style: 'width:200px;flex-shrink:0', onclick: (e) => textPrompt(e.currentTarget, { placeholder: 'New group name', onSubmit: (name) => { if (!name) return; prop.options.push({ id: uid(), name, color: colorNames[prop.options.length % colorNames.length] }); this.saveDb(); } }) }, '+ Add group'));
    this.body.append(board);
  }
  cardProps(r, skip = []) {
    return this.visibleProps().filter((p) => p.type !== 'title' && !skip.includes(p.id) && !['created', 'updated'].includes(p.type)).map((p) => {
      const v = getVal(r, p);
      if (v == null || v === '' || (Array.isArray(v) && !v.length) || (p.type === 'checkbox' && !v)) return null;
      if (p.type === 'select' || p.type === 'multi') {
        const ids = p.type === 'multi' ? v : [v];
        return h('div', {}, ...ids.map((id) => { const o = p.options?.find((x) => x.id === id); return o ? h('span', { class: 'tag', style: tagStyle(o.color) }, o.name) : null; }));
      }
      return h('div', { class: 'card-p' }, (p.type === 'checkbox' ? '☑ ' + p.name : displayText(r, p)));
    }).filter(Boolean);
  }

  /* ---- gallery / list ---- */
  renderGallery(rows) {
    const g = h('div', { class: 'gallery' });
    rows.forEach((r) => {
      const img = r.cover || (r.blocks || []).find((b) => b.type === 'image')?.src;
      const prev = h('div', { class: 'gprev' });
      if (img) { prev.style.cssText = `background:url("${esc(img)}") center/cover`; }
      else prev.textContent = (r.blocks || []).slice(0, 6).map((b) => textOf(b.html || '')).join('\n');
      g.append(h('div', { class: 'card', onclick: () => this.app.go(r.id) }, prev,
        h('div', { class: 'gbody' }, h('div', { class: 'card-t' }, (r.icon ? r.icon + ' ' : '') + (r.title || 'Untitled')), ...this.cardProps(r))));
    });
    g.append(h('div', { class: 'card', style: 'display:flex;align-items:center;justify-content:center;min-height:150px;color:var(--muted)', onclick: () => this.newRow({}, true) }, '+ New'));
    this.body.append(g);
  }
  renderList(rows) {
    rows.forEach((r) => this.body.append(h('div', { class: 'tree-row', style: 'padding:6px', onclick: () => this.app.go(r.id) },
      h('span', { class: 'ti' }, r.icon || '📄'), h('span', { class: 'tt' }, r.title || 'Untitled'),
      h('span', { style: 'display:flex;gap:6px' }, ...this.cardProps(r).slice(0, 3)))));
    this.body.append(h('div', { class: 'add-row', onclick: () => this.newRow({}, true) }, '+ New'));
  }

  /* ---- calendar ---- */
  renderCalendar(rows) {
    let prop = this.db.props.find((p) => p.id === this.view.dateProp && p.type === 'date') || this.db.props.find((p) => p.type === 'date');
    if (!prop) {
      this.body.append(h('p', {}, 'A calendar needs a Date property. ', h('button', { class: 'btn', onclick: () => { this.db.props.push({ id: uid(), name: 'Date', type: 'date' }); this.saveDb(); } }, 'Add a Date property')));
      return;
    }
    const m = this.month;
    const label = m.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    this.body.append(h('div', { class: 'cal-nav' },
      h('button', { class: 'icon-btn', onclick: () => { m.setMonth(m.getMonth() - 1); this.renderBody(); } }, '‹'),
      h('span', {}, label),
      h('button', { class: 'icon-btn', onclick: () => { m.setMonth(m.getMonth() + 1); this.renderBody(); } }, '›'),
      h('button', { class: 'btn', style: 'font-size:12px;padding:2px 8px', onclick: () => { this.month = new Date(); this.month.setDate(1); this.renderBody(); } }, 'Today')));
    const cal = h('div', { class: 'cal' });
    ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].forEach((d) => cal.append(h('div', { class: 'cal-h' }, d)));
    const start = new Date(m);
    start.setDate(1 - ((m.getDay() + 6) % 7));
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const today = iso(new Date());
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const key = iso(d);
      const cell = h('div', { class: 'cal-d' + (d.getMonth() !== m.getMonth() ? ' other' : '') + (key === today ? ' today' : '') }, h('span', { class: 'dn' }, d.getDate()));
      const timeProp = this.page.meetings && this.db.props.find((p) => p.name === 'Time');
      const tm = (r) => (timeProp && String(r.props?.[timeProp.id] || '').trim()) || '';
      rows.filter((r) => (getVal(r, prop) || '').slice(0, 10) === key).sort((a, b) => (tm(a) || '00').localeCompare(tm(b) || '00')).forEach((r) =>
        cell.append(h('div', { class: 'cal-item' + (r.icon === '🔔' ? ' rem' : ''), title: r.title || '', onclick: (e) => { e.stopPropagation(); this.app.go(r.id); } }, (tm(r) ? tm(r) + ' ' : '') + (r.icon ? r.icon + ' ' : '') + (r.title || 'Untitled'))));
      if (this.page.meetings) for (const x of (this.app.externalEvents || []).filter((x) => x.date === key))
        cell.append(h('div', { class: 'cal-item ext', title: 'From your own calendar' }, (x.time ? x.time + ' ' : '') + '📆 ' + x.title));
      if (this.page.meetings && this.app.calendarDayMenu) {
        cell.addEventListener('click', () => this.app.calendarDayMenu(key, cell));
        cell.title = 'Click to add a meeting or reminder';
      } else {
        cell.addEventListener('dblclick', () => this.newRow({ [prop.id]: key }, true));
        cell.title = 'Double-click to add';
      }
      cal.append(cell);
    }
    this.body.append(cal);
  }

  /* ---- menus ---- */
  addView(anchor) {
    menu.open(Object.entries(VIEW_TYPES).map(([type, label]) => ({
      label, action: () => {
        const v = { id: uid(), name: label.split(' ').slice(1).join(' '), type, sort: null, filters: [] };
        this.db.views.push(v); this.viewId = v.id; this.saveDb();
      },
    })), anchor);
  }
  viewMenu(v, anchor) {
    const items = [
      { label: 'Rename view', icon: '✎', action: () => textPrompt(anchor, { value: v.name, onSubmit: (n) => { if (n) { v.name = n; this.saveDb(); } } }) },
      { heading: 'Layout' },
      ...Object.entries(VIEW_TYPES).map(([type, label]) => ({ label, icon: v.type === type ? '✓' : ' ', action: () => { v.type = type; this.saveDb(); } })),
    ];
    if (v.type === 'board') {
      items.push({ heading: 'Group by' }, ...this.db.props.filter((p) => p.type === 'select').map((p) => ({ label: p.name, icon: v.groupBy === p.id ? '✓' : ' ', action: () => { v.groupBy = p.id; this.saveDb(); } })));
    }
    if (v.type === 'calendar') {
      items.push({ heading: 'Show by date' }, ...this.db.props.filter((p) => p.type === 'date').map((p) => ({ label: p.name, icon: v.dateProp === p.id ? '✓' : ' ', action: () => { v.dateProp = p.id; this.saveDb(); } })));
    }
    items.push({ heading: 'Properties shown' }, ...this.db.props.filter((p) => p.type !== 'title').map((p) => {
      const hidden = (v.hidden || []).includes(p.id);
      return { label: p.name, icon: hidden ? ' ' : '👁', action: () => { v.hidden = hidden ? v.hidden.filter((x) => x !== p.id) : [...(v.hidden || []), p.id]; this.saveDb(); } };
    }));
    items.push({ sep: true }, { label: 'Duplicate view', icon: '⧉', action: () => { const c = { ...JSON.parse(JSON.stringify(v)), id: uid(), name: v.name + ' copy' }; this.db.views.push(c); this.viewId = c.id; this.saveDb(); } });
    if (this.db.views.length > 1) items.push({ label: 'Delete view', icon: '🗑', danger: true, action: () => { this.db.views = this.db.views.filter((x) => x.id !== v.id); this.viewId = this.db.views[0].id; this.saveDb(); } });
    menu.open(items, anchor);
  }
  sortMenu(anchor) {
    const v = this.view;
    const items = [];
    this.db.props.forEach((p) => {
      items.push({ label: `${p.name} ↑ ascending`, icon: v.sort?.prop === p.id && v.sort.dir === 'asc' ? '✓' : ' ', action: () => { v.sort = { prop: p.id, dir: 'asc' }; this.saveDb(); } });
      items.push({ label: `${p.name} ↓ descending`, icon: v.sort?.prop === p.id && v.sort.dir === 'desc' ? '✓' : ' ', action: () => { v.sort = { prop: p.id, dir: 'desc' }; this.saveDb(); } });
    });
    if (v.sort) items.unshift({ label: 'Remove sort', icon: '✕', action: () => { v.sort = null; this.saveDb(); } }, { sep: true });
    menu.open(items, anchor, { input: true });
  }
  filterMenu(anchor) {
    const v = this.view;
    v.filters = v.filters || [];
    const add = (f) => { v.filters.push(f); this.saveDb(); };
    const items = [];
    this.db.props.forEach((p) => {
      if (p.type === 'select' || p.type === 'multi') (p.options || []).forEach((o) => items.push({ label: `${p.name} is ${o.name}`, action: () => add({ prop: p.id, op: 'is', value: o.id }) }));
      else if (p.type === 'checkbox') { items.push({ label: `${p.name} is checked`, action: () => add({ prop: p.id, op: 'checked' }) }, { label: `${p.name} is unchecked`, action: () => add({ prop: p.id, op: 'unchecked' }) }); }
      else items.push({ label: `${p.name} contains…`, action: () => textPrompt(anchor, { placeholder: `${p.name} contains`, onSubmit: (t) => t && add({ prop: p.id, op: 'contains', value: t }) }) });
      if (p.type !== 'title' && p.type !== 'checkbox') items.push({ label: `${p.name} is empty`, action: () => add({ prop: p.id, op: 'empty' }) });
    });
    if (v.filters.length) items.unshift({ label: 'Clear all filters', icon: '✕', action: () => { v.filters = []; this.saveDb(); } }, { sep: true });
    menu.open(items, anchor, { input: true, width: 300 });
  }
  addProp(anchor) {
    menu.open(Object.entries(PROP_TYPES).map(([type, t]) => ({
      label: t.label, icon: t.icon, sub: { relation: 'Link rows of another database', rollup: 'Count, sum or show values of linked rows', formula: 'Calculate from other properties' }[type],
      action: () => type === 'relation' ? this.addRelation(anchor) : type === 'rollup' ? this.editRollup(null, anchor) : type === 'formula' ? this.editFormula(null) : textPrompt(anchor, { placeholder: 'Property name', value: t.label, onSubmit: (name) => {
        this.db.props.push({ id: uid(), name: name || t.label, type, options: type === 'select' || type === 'multi' ? [] : undefined });
        this.saveDb();
      } }),
    })), anchor);
  }
  addRelation(anchor) {
    const rect = anchor.getBoundingClientRect();
    const dbs = STORE.all().filter((p) => p.kind === 'db' && !STORE.isTrashed(p) && !p.template);
    menu.open(dbs.map((d) => ({ label: (d.title || 'Untitled') + (d.id === this.page.id ? ' (this database)' : ''), icon: d.icon || '🗂️', action: () => {
      textPrompt(rect, { placeholder: 'Property name', value: d.title || 'Related', onSubmit: (name) => {
        const prop = { id: uid(), name: name || d.title || 'Related', type: 'relation', target: d.id };
        if (d.id !== this.page.id) { // two-way: add the matching property on the other database
          const pair = { id: uid(), name: this.page.title || 'Related', type: 'relation', target: this.page.id, pair: prop.id };
          prop.pair = pair.id;
          d.db.props.push(pair);
          STORE.touch(d.id);
        }
        this.db.props.push(prop);
        this.saveDb();
        toast(d.id !== this.page.id ? `Linked. “${d.title || 'Untitled'}” now has a “${this.page.title || 'Related'}” column too.` : 'Relation added');
      } });
    } })), rect, { input: 'Link to which database?', width: 300 });
  }
  editRollup(p, anchor) {
    const rect = anchor.getBoundingClientRect();
    const rels = this.db.props.filter((x) => x.type === 'relation');
    if (!rels.length) return toast('Add a Relation property first, then roll up values from it.');
    const pickFn = (rel, tp) => menu.open(Object.entries(ROLLUP_FNS)
      .filter(([fn]) => tp || ['count'].includes(fn))
      .filter(([fn]) => !['sum', 'avg', 'min', 'max'].includes(fn) || ['number', 'formula', 'rollup'].includes(tp?.type))
      .filter(([fn]) => !['earliest', 'latest'].includes(fn) || ['date', 'created', 'updated', 'formula', 'rollup'].includes(tp?.type))
      .filter(([fn]) => !['checked', 'percent_checked'].includes(fn) || ['checkbox', 'formula'].includes(tp?.type))
      .map(([fn, label]) => ({ label, action: () => {
        const pre = { sum: 'Total ', avg: 'Average ', min: 'Lowest ', max: 'Highest ', earliest: 'First ', latest: 'Latest ', count_values: 'Count of ', count_unique: 'Unique ', empty: 'Missing ', checked: 'Checked ', percent_checked: '% ' }[fn] || '';
        const name = p?.name || (fn === 'count' ? rel.name + ' count' : pre + (tp?.name || 'Rollup'));
        if (p) Object.assign(p, { relation: rel.id, targetProp: tp?.id || null, fn });
        else this.db.props.push({ id: uid(), name, type: 'rollup', relation: rel.id, targetProp: tp?.id || null, fn });
        this.saveDb();
      } })), rect, { input: 'Calculate', width: 280 });
    const pickProp = (rel) => {
      const target = STORE.get(rel.target)?.db;
      if (!target) return toast('That relation points to a deleted database');
      menu.open([{ label: 'Count linked rows', icon: '#', action: () => pickFn(rel, null) }, { sep: true },
        ...target.props.filter((x) => x.id !== p?.id).map((tp) => ({ label: tp.name, icon: tp.type === 'title' ? 'Aa' : PROP_TYPES[tp.type]?.icon, action: () => pickFn(rel, tp) }))], rect, { input: 'Which property of the linked rows?', width: 280 });
    };
    if (rels.length === 1) pickProp(rels[0]);
    else menu.open(rels.map((r) => ({ label: r.name, icon: '↗', action: () => pickProp(r) })), rect, { input: 'Roll up through which relation?', width: 280 });
  }
  editFormula(p) {
    const sample = this.rows()[0];
    const name = h('input', { class: 'minput', value: p?.name || 'Formula', placeholder: 'Property name' });
    const ta = h('textarea', { class: 'cm-input formula-input', rows: 3, spellcheck: false, placeholder: 'prop("Price") * prop("Qty")' });
    ta.value = p?.expr || '';
    const out = h('div', { class: 'formula-preview' });
    const chips = h('div', { class: 'formula-props' }, ...this.db.props.filter((x) => x.id !== p?.id).map((x) => h('button', { class: 'tag', onclick: () => { ta.setRangeText(`prop("${x.name}")`, ta.selectionStart, ta.selectionEnd, 'end'); ta.focus(); preview(); } }, x.name)));
    const preview = () => {
      const c = compile(ta.value.trim());
      if (!ta.value.trim()) { out.textContent = ''; return; }
      if (c.error) { out.textContent = '⚠ ' + c.error; out.className = 'formula-preview err'; return; }
      if (!sample) { out.textContent = 'Looks good'; out.className = 'formula-preview'; return; }
      const tmp = { id: p?.id || '_new', type: 'formula', expr: ta.value.trim() };
      try {
        const props = this.db.props;
        const val = evaluate(c.ast, (n) => { const q = props.find((x) => x.name.toLowerCase() === String(n).toLowerCase()); if (!q) throw new Error(`no property "${n}"`); return plainVal(sample, q); });
        out.textContent = `On “${sample.title || 'Untitled'}”: ${formatResult(val) || '(empty)'}`; out.className = 'formula-preview';
      } catch (e) { out.textContent = '⚠ ' + e.message; out.className = 'formula-preview err'; }
      return tmp;
    };
    ta.addEventListener('input', preview);
    const save = () => {
      const expr = ta.value.trim(); const c = compile(expr);
      if (!expr || c.error) { preview(); return; }
      if (p) Object.assign(p, { name: name.value.trim() || p.name, expr });
      else this.db.props.push({ id: uid(), name: name.value.trim() || 'Formula', type: 'formula', expr });
      closeModal(); this.saveDb();
    };
    modal(p ? 'Edit formula' : 'New formula', h('div', { class: 'formula-box' }, name, h('div', { class: 'muted-note' }, 'Click a property to insert it:'), chips, ta, out,
      h('div', { class: 'muted-note' }, FORMULA_HELP),
      h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' }, h('button', { class: 'btn', onclick: closeModal }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, 'Save'))));
    setTimeout(() => ta.focus(), 0); preview();
  }
  deleteProp(p) {
    const extra = p.type === 'relation' && p.pair ? ' The matching column on the linked database is removed too.' : '';
    confirmBox('Delete property', `Delete "${p.name}" and its values from every row?${extra}`, 'Delete', () => {
      if (p.type === 'relation' && p.pair) {
        const other = STORE.get(p.target);
        if (other?.db) { other.db.props = other.db.props.filter((x) => x.id !== p.pair); STORE.touch(other.id); }
      }
      this.db.props = this.db.props.filter((x) => x.id !== p.id);
      this.saveDb();
    });
  }
  propMenu(p, anchor) {
    const v = this.view;
    const items = [
      { label: 'Rename', icon: '✎', action: () => textPrompt(anchor, { value: p.name, onSubmit: (n) => { if (n) { p.name = n; this.saveDb(); } } }) },
      { label: 'Sort ascending', icon: '↑', action: () => { v.sort = { prop: p.id, dir: 'asc' }; this.saveDb(); } },
      { label: 'Sort descending', icon: '↓', action: () => { v.sort = { prop: p.id, dir: 'desc' }; this.saveDb(); } },
    ];
    if (p.type !== 'title') {
      items.push({ label: 'Hide in this view', icon: '🙈', action: () => { v.hidden = [...(v.hidden || []), p.id]; this.saveDb(); } });
      if (p.type === 'relation') items.push({ label: 'Linked to ' + (STORE.get(p.target)?.title || 'a deleted database'), icon: '↗', action: () => STORE.get(p.target) && this.app.go(p.target) });
      if (p.type === 'rollup') items.push({ label: 'Edit rollup', icon: '🔍', action: () => this.editRollup(p, anchor) });
      if (p.type === 'formula') items.push({ label: 'Edit formula', icon: 'ƒ', action: () => this.editFormula(p) });
      if (!PROP_TYPES[p.type]?.special) items.push({ heading: 'Type' }, ...Object.entries(PROP_TYPES).filter(([, t]) => !t.special).map(([type, t]) => ({ label: t.label, icon: p.type === type ? '✓' : t.icon, action: () => this.changeType(p, type) })));
      if (p.type === 'select' || p.type === 'multi') {
        items.push({ heading: 'Options' }, ...(p.options || []).map((o) => ({ label: o.name, icon: h('span', { class: 'tag', style: tagStyle(o.color) + ';padding:0 6px' }, ' '), action: () => this.optionMenu(p, o, anchor) })));
      }
      items.push({ sep: true }, { label: 'Delete property', icon: '🗑', danger: true, action: () => this.deleteProp(p) });
    }
    menu.open(items, anchor);
  }
  optionMenu(p, o, anchor) {
    menu.open([
      { label: 'Rename option', icon: '✎', action: () => textPrompt(anchor, { value: o.name, onSubmit: (n) => { if (n) { o.name = n; this.saveDb(); } } }) },
      { heading: 'Color' },
      ...colorNames.map((c) => ({ label: c, icon: h('span', { class: 'tag', style: tagStyle(c) + ';padding:0 6px' }, ' '), action: () => { o.color = c; this.saveDb(); } })),
      { sep: true },
      { label: 'Delete option', icon: '🗑', danger: true, action: () => { p.options = p.options.filter((x) => x.id !== o.id); this.saveDb(); } },
    ], anchor);
  }
  changeType(p, type) {
    const rows = this.store.children(this.page.id);
    rows.forEach((r) => {
      const text = displayText(r, p);
      let nv;
      if (type === 'select' || type === 'multi') {
        p.options = p.options || [];
        const names = (p.type === 'multi' || type === 'multi') ? text.split(',').map((s) => s.trim()).filter(Boolean) : (text ? [text] : []);
        const ids = names.map((n) => { let o = p.options.find((x) => x.name === n); if (!o) { o = { id: uid(), name: n, color: colorNames[p.options.length % colorNames.length] }; p.options.push(o); } return o.id; });
        nv = type === 'multi' ? ids : ids[0] || '';
      } else if (type === 'checkbox') nv = /^(yes|true|1|x|✓)$/i.test(text);
      else if (type === 'number') nv = text === '' || isNaN(+text) ? '' : +text;
      else if (type === 'date') { const d = new Date(r.props?.[p.id] || text); nv = isNaN(d) ? '' : d.toISOString().slice(0, 10); }
      else nv = text;
      r.props = r.props || {};
      r.props[p.id] = nv;
      this.store.touch(r.id, true);
    });
    p.type = type;
    this.saveDb();
    toast('Property type changed');
  }
}
