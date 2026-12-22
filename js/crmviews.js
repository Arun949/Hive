// CRM screens: Customers, Contacts, Projects (list + project page with its ticket board), Tickets (tabs, filters,
// list or board), the ticket window (time spent, comments, attachments) and Team.
import { h, esc, fmtDate } from './util.js';
import { modal, closeModal, toast } from './ui.js';
import { uid } from './store.js';
import { setRelation } from './database.js';
import { crm, prop, optKey, optId, me, isAdmin, ensureMe, rows, linked, opts, onEdit, newTicketDialog, newProjectDialog, statsPage } from './crm.js';
import { appHead, btn, kpi, panel, pill, prio, avatar, field, select, chooser, segmented } from './appui.js';
import { uploadFile, filesEnabled, fmtSize } from './files.js';

const today = () => new Date().toISOString().slice(0, 10);
const OPEN = (k) => !['done', 'cancelled'].includes(k);
const TONE = { todo: 'neutral', progress: 'blue', waiting: 'amber', blocked: 'red', cancelled: 'slate', done: 'green', low: 'slate', medium: 'blue', high: 'amber', urgent: 'red', planning: 'violet', active: 'blue', hold: 'amber', lead: 'violet', past: 'slate' };
const ui = (app, key, init) => { app.crmUi = app.crmUi || {}; return (app.crmUi[key] = app.crmUi[key] || init); };
const hours = (t) => (t.timeLog || []).reduce((s, e) => s + (+e.h || 0), 0);
export const fmtH = (n) => (n ? (Math.round(n * 10) / 10) + ' h' : '0 h');
const P = (key, name, type, extra = {}) => ({ id: uid(), key, name, type, ...extra });

/* ---------- data upgrades (admins only; the database refuses them from employees) ---------- */
export function contactsDb(app) { return app.store.live().find((p) => p.crm === 'contacts' && p.kind === 'db' && !app.store.isTrashed(p)) || null; }
export function upgradeCrm(app) {
  const c = crm(app); if (!c || !isAdmin(app)) return;
  const add = (db, list) => { let changed = false; list.forEach(([k, n, t, x]) => { if (!prop(db, k)) { db.db.props.push(P(k, n, t, x)); changed = true; } }); if (changed) app.store.touch(db.id, true); };
  add(c.customers, [['regno', 'Company ID', 'text'], ['address', 'Address', 'text'], ['postcode', 'Postal code', 'text'], ['country', 'Country', 'text']]);
  add(c.tickets, [['estimate', 'Estimate (h)', 'number']]);
  const all = rows(app, c.tickets), unnumbered = all.filter((t) => !t.num).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  if (unnumbered.length) { let n = Math.max(0, ...all.map((t) => t.num || 0)); unnumbered.forEach((t) => { t.num = ++n; app.store.touch(t.id, true); }); }
  if (!contactsDb(app)) {
    const db = app.store.create({ parentId: c.home.id, kind: 'db', crm: 'contacts', title: 'Contacts', icon: '👤', db: { props: [{ id: 'title', name: 'Name', type: 'title' },
      P('firstname', 'First name', 'text'), P('email', 'Email', 'text'), P('phone', 'Phone', 'text'),
      P('roles', 'Roles', 'multi', { options: opts([['admin', 'Admin', 'purple'], ['technical', 'Technical', 'blue'], ['billing', 'Billing', 'green']]) })],
    views: [{ id: uid(), name: 'All contacts', type: 'table', sort: null, filters: [] }] } });
    const pa = P('customer', 'Customer', 'relation', { target: c.customers.id }), pb = P('contacts', 'Contacts', 'relation', { target: db.id });
    pa.pair = pb.id; pb.pair = pa.id;
    db.db.props.push(pa); c.customers.db.props.push(pb);
    app.store.touch(db.id); app.store.touch(c.customers.id);
  }
}

/* ---------- shared bits ---------- */
const st = (c) => prop(c.tickets, 'status');
const keyOf = (c, t) => optKey(t, st(c));
function setStatus(app, c, t, key) {
  t.props = t.props || {};
  t.props[st(c).id] = optId(st(c), key);
  app.store.touch(t.id);
  onEdit(app, t.id);
}
const titles = (app, ids) => ids.map((id) => app.store.get(id)).filter((x) => x && !app.store.isTrashed(x)).map((x) => x.title || 'Untitled');
function searchBox(placeholder, value, onInput) {
  const i = h('input', { class: 'finput search', type: 'search', placeholder, value: value || '' });
  i.addEventListener('input', () => onInput(i.value));
  return h('div', { class: 'searchwrap' }, h('span', { class: 'si' }, '🔍'), i);
}
const tabs = (list, cur, onPick) => h('div', { class: 'atabs' }, ...list.map(([k, l, n]) => h('button', { class: k === cur ? 'on' : '', onclick: () => onPick(k) }, l, n != null ? h('span', { class: 'cnt' }, String(n)) : null)));
function filterSelect(label, options, value, onPick) {
  const s = h('select', { class: 'finput filt' }, h('option', { value: '' }, label + ': all'), ...options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = value || ''; s.onchange = () => onPick(s.value);
  return s;
}
// a list screen whose body redraws in place (so typing in search keeps focus)
function screen(app, { title, sub, actions, top = [], draw }) {
  const body = h('div');
  const box = h('div', { class: 'crm-app' }, appHead(title, sub, actions), ...top.filter(Boolean), body);
  box.redraw = () => { body.innerHTML = ''; body.append(...[].concat(draw()).filter(Boolean)); };
  box.redraw();
  return box;
}
const backLink = (label, id) => h('a', { class: 'backlink', href: '#/' + id }, '← ' + label);

/* ---------- ticket card / row ---------- */
function ticketCard(app, c, t, { project = true } = {}) {
  const k = keyOf(c, t), pr = prop(c.tickets, 'priority'), due = prop(c.tickets, 'due');
  const who = titles(app, linked(t, prop(c.tickets, 'assignee')));
  const sub = (project ? titles(app, linked(t, prop(c.tickets, 'project'))) : []).concat(titles(app, linked(t, prop(c.tickets, 'customer')))).join(' · ');
  const d = t.props?.[due?.id], late = d && OPEN(k) && d < today();
  const sel = h('select', { class: 'finput sm', onclick: (e) => e.stopPropagation() }, ...st(c).options.map((o) => h('option', { value: o.key }, o.name)));
  sel.value = k || 'todo';
  sel.onchange = () => { setStatus(app, c, t, sel.value); app.renderPage(); };
  const card = h('div', { class: 'tcard', draggable: 'true', onclick: () => ticketWindow(app, t) },
    h('div', { class: 'tc-t' }, t.num ? h('span', { class: 'tc-n' }, '#' + t.num + ' ') : null, t.title || 'Untitled ticket'),
    sub ? h('div', { class: 'tc-s' }, sub) : null,
    h('div', { class: 'tc-m' }, prio(optKey(t, pr)), d ? h('span', { class: 'ar-m' + (late ? ' late' : '') }, (late ? 'Overdue · ' : '') + fmtDate(d)) : null,
      hours(t) ? h('span', { class: 'ar-m' }, '⏱ ' + fmtH(hours(t))) : null, h('span', { style: 'flex:1' }),
      who.length ? h('span', { class: 'avs' }, ...who.slice(0, 3).map((n) => avatar(n, 22))) : h('span', { class: 'ar-m' }, 'Unassigned')),
    sel);
  card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/hive-ticket', t.id); card.classList.add('dragging'); });
  card.addEventListener('dragend', () => card.classList.remove('dragging'));
  return card;
}
function ticketListRow(app, c, t) {
  const k = keyOf(c, t), o = st(c).options.find((x) => x.key === k), due = prop(c.tickets, 'due');
  const who = titles(app, linked(t, prop(c.tickets, 'assignee')));
  const d = t.props?.[due?.id], late = d && OPEN(k) && d < today();
  return h('tr', { onclick: () => ticketWindow(app, t) },
    h('td', { class: 'num muted' }, t.num ? '#' + t.num : ''),
    h('td', {}, h('b', { class: 'tl-t' }, t.title || 'Untitled ticket')),
    h('td', {}, pill(o?.name || 'To do', k || 'todo')),
    h('td', {}, prio(optKey(t, prop(c.tickets, 'priority')))),
    h('td', { class: 'muted' }, titles(app, linked(t, prop(c.tickets, 'project'))).join(', ')),
    h('td', { class: 'muted' }, titles(app, linked(t, prop(c.tickets, 'customer'))).join(', ')),
    h('td', {}, who.length ? h('span', { class: 'pcell' }, avatar(who[0], 22), who[0]) : h('span', { class: 'muted' }, 'Unassigned')),
    h('td', { class: late ? 'late' : 'muted' }, d ? fmtDate(d) : ''));
}
function board(app, c, list, { project = null, showProject = true } = {}) {
  const cols = st(c).options.map((o) => ({ o, items: list.filter((t) => (keyOf(c, t) || 'todo') === o.key) }));
  return h('div', { class: 'kanban' }, ...cols.map(({ o, items }) => {
    const col = h('div', { class: 'kcol t-' + (TONE[o.key] || 'neutral') },
      h('div', { class: 'kcol-h' }, h('i'), o.name, h('span', { class: 'cnt' }, String(items.length)),
        h('button', { class: 'kadd', title: 'New ticket here', onclick: () => newTicketDialog(app, { project, status: o.key }) }, '＋')),
      h('div', { class: 'kcol-b' }, ...(items.length ? items.map((t) => ticketCard(app, c, t, { project: showProject })) : [h('div', { class: 'kempty' }, 'None')])));
    col.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/hive-ticket')) { e.preventDefault(); col.classList.add('over'); } });
    col.addEventListener('dragleave', () => col.classList.remove('over'));
    col.addEventListener('drop', (e) => { e.preventDefault(); col.classList.remove('over'); const t = app.store.get(e.dataTransfer.getData('text/hive-ticket')); if (t) { setStatus(app, c, t, o.key); app.renderPage(); } });
    return col;
  }));
}

/* ---------- Tickets screen ---------- */
export function ticketsScreen(app) {
  const c = crm(app, true); ensureMe(app); upgradeCrm(app);
  const admin = isAdmin(app), meRow = me(app, c);
  const s = ui(app, 'tickets', { tab: 'all', q: '', view: 'board', customer: '', priority: '', assignee: '' });
  const asg = prop(c.tickets, 'assignee'), due = prop(c.tickets, 'due');
  const myProjects = new Set(rows(app, c.projects).filter((p) => linked(p, prop(c.projects, 'members')).includes(meRow?.id)).map((p) => p.id));
  const all = rows(app, c.tickets).filter((t) => admin || linked(t, asg).includes(meRow?.id) || linked(t, prop(c.tickets, 'project')).some((id) => myProjects.has(id)));
  const k = (t) => keyOf(c, t) || 'todo';
  const TABS = [['all', 'All tickets', (t) => true], ['mine', 'My tickets', (t) => linked(t, asg).includes(meRow?.id)], ['open', 'Open', (t) => OPEN(k(t))],
    ['blocked', 'Blocked', (t) => k(t) === 'blocked'], ['done', 'Resolved', (t) => k(t) === 'done'], ['unassigned', 'Not assigned', (t) => !linked(t, asg).length && OPEN(k(t))],
    ['late', 'Overdue', (t) => OPEN(k(t)) && t.props?.[due?.id] && t.props[due.id] < today()]];
  let box;
  const redraw = () => box.redraw();
  const top = [
    tabs(TABS.map(([key, l, f]) => [key, l, all.filter(f).length]), s.tab, (v) => { s.tab = v; app.renderPage(); }),
    h('div', { class: 'filters' }, searchBox('Search tickets…', s.q, (v) => { s.q = v; redraw(); }),
      filterSelect('Customer', rows(app, c.customers).map((r) => [r.id, r.title || 'Untitled']), s.customer, (v) => { s.customer = v; redraw(); }),
      filterSelect('Priority', prop(c.tickets, 'priority').options.map((o) => [o.key, o.name]), s.priority, (v) => { s.priority = v; redraw(); }),
      filterSelect('Assigned', rows(app, c.team).map((r) => [r.id, r.title || 'Untitled']), s.assignee, (v) => { s.assignee = v; redraw(); }),
      h('span', { style: 'flex:1' }),
      segmented([['board', '▦ Board'], ['list', '☰ List']], s.view, (v) => { s.view = v; app.renderPage(); }))];
  box = screen(app, { title: 'Tickets', sub: `${all.length} ticket${all.length === 1 ? '' : 's'}`, actions: [btn('＋ New ticket', () => newTicketDialog(app), 'primary')], top,
    draw: () => {
      const f = TABS.find((x) => x[0] === s.tab)?.[2] || (() => true);
      const q = s.q.trim().toLowerCase();
      const list = all.filter(f).filter((t) => !q || (t.title || '').toLowerCase().includes(q) || String(t.num || '') === q.replace('#', ''))
        .filter((t) => !s.customer || linked(t, prop(c.tickets, 'customer')).includes(s.customer))
        .filter((t) => !s.priority || optKey(t, prop(c.tickets, 'priority')) === s.priority)
        .filter((t) => !s.assignee || linked(t, asg).includes(s.assignee))
        .sort((a, b) => (b.num || 0) - (a.num || 0) || (b.createdAt || 0) - (a.createdAt || 0));
      if (s.view === 'board') return board(app, c, list);
      return h('section', { class: 'apanel flush' }, list.length ? h('table', { class: 'atable click' },
        h('thead', {}, h('tr', {}, ...['#', 'Ticket', 'Status', 'Priority', 'Project', 'Customer', 'Assigned to', 'Due'].map((x) => h('th', {}, x)))),
        h('tbody', {}, ...list.map((t) => ticketListRow(app, c, t)))) : h('div', { class: 'aempty' }, 'No tickets match.'));
    } });
  return box;
}

/* ---------- Projects screen ---------- */
export function projectsScreen(app) {
  const c = crm(app, true); ensureMe(app);
  const admin = isAdmin(app), meRow = me(app, c);
  const s = ui(app, 'projects', { tab: 'all', q: '', customer: '' });
  const pst = prop(c.projects, 'status');
  const all = rows(app, c.projects).filter((p) => admin || linked(p, prop(c.projects, 'members')).includes(meRow?.id));
  const TABS = [['all', 'All', null], ...pst.options.map((o) => [o.key, o.name, o.key])];
  let box;
  const top = [
    tabs(TABS.map(([k, l, key]) => [k, l, all.filter((p) => !key || optKey(p, pst) === key).length]), s.tab, (v) => { s.tab = v; app.renderPage(); }),
    h('div', { class: 'filters' }, searchBox('Search projects…', s.q, (v) => { s.q = v; box.redraw(); }),
      filterSelect('Customer', rows(app, c.customers).map((r) => [r.id, r.title || 'Untitled']), s.customer, (v) => { s.customer = v; box.redraw(); }))];
  box = screen(app, { title: 'Projects', sub: `${all.length} project${all.length === 1 ? '' : 's'}`, actions: [admin ? btn('＋ New project', () => newProjectDialog(app), 'primary') : null], top,
    draw: () => {
      const q = s.q.trim().toLowerCase();
      const list = all.filter((p) => s.tab === 'all' || optKey(p, pst) === s.tab).filter((p) => !q || (p.title || '').toLowerCase().includes(q))
        .filter((p) => !s.customer || linked(p, prop(c.projects, 'customers')).includes(s.customer));
      if (!list.length) return h('section', { class: 'apanel' }, h('div', { class: 'aempty' }, all.length ? 'No projects match.' : admin ? 'No projects yet. Create one and add your team.' : 'You are not in a project yet. An admin can add you.'));
      return h('div', { class: 'pgrid' }, ...list.map((p) => projectCard(app, c, p)));
    } });
  return box;
}
function projectStats(app, c, p) {
  const ts = linked(p, prop(c.projects, 'tickets')).map((id) => app.store.get(id)).filter((t) => t && !app.store.isTrashed(t));
  const k = (t) => keyOf(c, t) || 'todo';
  const live = ts.filter((t) => k(t) !== 'cancelled'), done = live.filter((t) => k(t) === 'done');
  return { ts, live, done, pct: live.length ? Math.round((done.length / live.length) * 100) : 0, blocked: ts.filter((t) => k(t) === 'blocked').length, open: ts.filter((t) => OPEN(k(t))).length, hrs: ts.reduce((s0, t) => s0 + hours(t), 0) };
}
function projectCard(app, c, p) {
  const pst = prop(c.projects, 'status'), po = pst.options.find((o) => o.id === p.props?.[pst.id]);
  const x = projectStats(app, c, p);
  const people = titles(app, linked(p, prop(c.projects, 'members')));
  const cust = titles(app, linked(p, prop(c.projects, 'customers'))).join(', ');
  const due = p.props?.[prop(c.projects, 'due')?.id];
  return h('a', { class: 'pcard boxed', href: '#/' + p.id },
    cust ? h('div', { class: 'pc-cust' }, cust) : null,
    h('div', { class: 'pcard-top' }, h('b', {}, p.title || 'Untitled'), po ? pill(po.name, po.key) : null),
    h('div', { class: 'pbar' }, h('span', { style: `width:${x.pct}%` })),
    h('div', { class: 'pcard-m' }, h('span', {}, `${x.pct}% · ${x.open} open` + (x.blocked ? ` · ${x.blocked} blocked` : '') + (due ? ` · due ${fmtDate(due)}` : '')),
      h('span', { class: 'avs' }, ...people.slice(0, 4).map((n) => avatar(n, 22)))));
}

/* ---------- Project page: details on top, its ticket board below ---------- */
export function projectDetail(app, p) {
  const c = crm(app, true);
  const admin = isAdmin(app);
  const pst = prop(c.projects, 'status'), po = pst.options.find((o) => o.id === p.props?.[pst.id]);
  const g = (k) => p.props?.[prop(c.projects, k)?.id] || '';
  const x = projectStats(app, c, p);
  const people = linked(p, prop(c.projects, 'members')).map((id) => app.store.get(id)).filter(Boolean);
  const custs = linked(p, prop(c.projects, 'customers')).map((id) => app.store.get(id)).filter(Boolean);
  const statusSel = admin ? (() => { const sel = h('select', { class: 'finput sm' }, h('option', { value: '' }, 'No status'), ...pst.options.map((o) => h('option', { value: o.id }, o.name))); sel.value = p.props?.[pst.id] || ''; sel.onchange = () => { p.props[pst.id] = sel.value; app.store.touch(p.id); app.renderPage(); }; return sel; })() : (po ? pill(po.name, po.key) : null);
  const head = h('section', { class: 'apanel' }, h('div', { class: 'pd' },
    h('div', { class: 'pd-top' }, h('h1', {}, p.title || 'Untitled project'), statusSel, h('span', { style: 'flex:1' }),
      admin ? btn('✎ Edit', () => editProject(app, c, p), 'sm') : null,
      admin ? btn('Delete', () => { if (confirm('Move "' + (p.title || 'this project') + '" to the trash? Its tickets stay.')) { app.store.trash(p.id); app.go(c.projects.id); } }, 'sm danger') : null),
    h('div', { class: 'pd-meta' },
      custs.length ? h('span', {}, 'Customer ', ...custs.map((cu) => h('a', { class: 'chip', href: '#/' + cu.id }, cu.title || 'Untitled'))) : null,
      g('start') ? h('span', {}, 'Start ', h('b', {}, fmtDate(g('start')))) : null,
      g('due') ? h('span', {}, 'Due ', h('b', { class: g('due') < today() && optKey(p, pst) !== 'done' ? 'late' : '' }, fmtDate(g('due')))) : null,
      h('span', { class: 'pd-team' }, 'Team ', people.length ? h('span', { class: 'avs' }, ...people.map((r) => avatar(r.title, 24))) : h('span', { class: 'muted' }, 'nobody yet'))),
    g('description') ? h('p', { class: 'pd-desc' }, g('description')) : null));
  return h('div', { class: 'crm-app' }, backLink('Projects', c.projects.id), head,
    h('div', { class: 'kpis' }, kpi('Progress', x.pct + '%', 'green', `${x.done.length} of ${x.live.length} done`), kpi('Open tickets', x.open, 'blue'), kpi('Blocked', x.blocked, 'red'), kpi('Time spent', fmtH(x.hrs), 'violet', 'logged on tickets')),
    h('div', { class: 'sec-h' }, h('h2', {}, 'Tickets ', h('span', { class: 'cnt' }, String(x.ts.length))), btn('＋ New ticket', () => newTicketDialog(app, { project: p.id, customer: custs[0]?.id || null }), 'primary sm')),
    board(app, c, x.ts, { project: p.id, showProject: false }),
    h('div', { class: 'sec-h' }, h('h2', {}, 'Notes')));
}
function editProject(app, c, p) {
  const g = (k) => p.props?.[prop(c.projects, k)?.id] || '';
  const name = h('input', { class: 'big', value: p.title || '' });
  const desc = h('textarea', { class: 'desc', rows: 3 }); desc.value = g('description');
  const start = h('input', { class: 'finput', type: 'date', value: g('start') }), due = h('input', { class: 'finput', type: 'date', value: g('due') });
  const pick = (list, cur) => h('div', { class: 'checks' }, ...list.map((r) => h('label', {}, h('input', { type: 'checkbox', value: r.id, checked: cur.includes(r.id) }), r.title || 'Untitled')));
  const members = pick(rows(app, c.team), linked(p, prop(c.projects, 'members'))), custs = pick(rows(app, c.customers), linked(p, prop(c.projects, 'customers')));
  const save = () => {
    p.title = name.value.trim() || p.title;
    p.props[prop(c.projects, 'description').id] = desc.value.trim(); p.props[prop(c.projects, 'start').id] = start.value; p.props[prop(c.projects, 'due').id] = due.value;
    const ids = (b) => [...b.querySelectorAll('input:checked')].map((i) => i.value);
    setRelation(p, prop(c.projects, 'members'), ids(members)); setRelation(p, prop(c.projects, 'customers'), ids(custs));
    app.store.touch(p.id); closeModal(); app.renderPage(); app.renderSidebar();
  };
  modal('Edit project', h('div', { class: 'aform' }, name, desc, h('div', { class: 'fgrid' }, field('Start date', start), field('Due date', due),
    h('div', { class: 'ffield wide' }, h('span', { class: 'ff-l' }, 'Team members'), members), h('div', { class: 'ffield wide' }, h('span', { class: 'ff-l' }, 'Customers'), custs)),
    h('div', { class: 'aform-foot' }, h('span', { class: 'hint' }), btn('Cancel', closeModal, 'ghost'), btn('Save', save, 'primary'))));
}

/* ---------- Customers ---------- */
export function customersScreen(app) {
  const c = crm(app, true); upgradeCrm(app);
  const admin = isAdmin(app);
  const s = ui(app, 'customers', { q: '', status: '' });
  const cst = prop(c.customers, 'status');
  const all = rows(app, c.customers);
  let box;
  const top = [h('div', { class: 'filters' }, searchBox('Search customers…', s.q, (v) => { s.q = v; box.redraw(); }),
    filterSelect('Status', cst.options.map((o) => [o.key, o.name]), s.status, (v) => { s.status = v; box.redraw(); }))];
  box = screen(app, { title: 'Customers', sub: `${all.length} customer${all.length === 1 ? '' : 's'}`, actions: [btn('⬇ Export CSV', () => exportCsv(app, c.customers, 'customers')), admin ? btn('＋ New customer', () => customerDialog(app), 'primary') : null], top,
    draw: () => {
      const q = s.q.trim().toLowerCase();
      const list = all.filter((r) => !q || [(r.title || ''), ...Object.values(r.props || {}).filter((v) => typeof v === 'string')].join(' ').toLowerCase().includes(q)).filter((r) => !s.status || optKey(r, cst) === s.status)
        .sort((a, b) => (a.title || '').localeCompare(b.title || ''));
      const g = (r, k) => r.props?.[prop(c.customers, k)?.id] || '';
      const cdb = contactsDb(app);
      return h('section', { class: 'apanel flush' }, list.length ? h('table', { class: 'atable click' },
        h('thead', {}, h('tr', {}, ...['Company', 'Status', 'City', 'Contacts', 'Projects', 'Open tickets', ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, ...list.map((r) => {
          const o = cst.options.find((x) => x.id === r.props?.[cst.id]);
          const openT = linked(r, prop(c.customers, 'tickets')).map((id) => app.store.get(id)).filter((t) => t && !app.store.isTrashed(t) && OPEN(keyOf(c, t))).length;
          return h('tr', { onclick: () => app.go(r.id) }, h('td', {}, h('b', {}, r.title || 'Untitled'), g(r, 'company') ? h('div', { class: 'muted sm' }, g(r, 'company')) : null),
            h('td', {}, o ? pill(o.name, o.key) : ''), h('td', { class: 'muted' }, g(r, 'city')),
            h('td', { class: 'muted' }, cdb ? String(linked(r, prop(c.customers, 'contacts')).length) : ''),
            h('td', { class: 'muted' }, String(linked(r, prop(c.customers, 'projects')).length)), h('td', {}, openT ? h('b', {}, String(openT)) : h('span', { class: 'muted' }, '0')),
            h('td', { class: 'row-act' }, admin ? h('button', { class: 'abtn sm ghost', title: 'Edit', onclick: (e) => { e.stopPropagation(); customerDialog(app, r); } }, '✎') : null));
        }))) : h('div', { class: 'aempty' }, all.length ? 'No customers match.' : 'No customers yet.'));
    } });
  return box;
}
export function customerDialog(app, r = null) {
  const c = crm(app, true); upgradeCrm(app);
  const db = c.customers, g = (k) => (r && r.props?.[prop(db, k)?.id]) || '';
  const inp = (k, type = 'text') => h('input', { class: 'finput', type, value: g(k) });
  const name = h('input', { class: 'finput', value: r?.title || '', placeholder: 'e.g. Solar Vendée' });
  const f = { regno: inp('regno'), company: inp('company'), email: inp('email', 'email'), phone: inp('phone', 'tel'), address: inp('address'), postcode: inp('postcode'), city: inp('city'), country: inp('country') };
  if (!r) f.country.value = 'France';
  const active = h('input', { type: 'checkbox', checked: !r || optKey(r, prop(db, 'status')) !== 'past' });
  const save = () => {
    if (!name.value.trim()) { name.focus(); return; }
    const row = r || app.store.create({ parentId: db.id, title: '', icon: '🤝', props: {}, createdBy: app.store.userName || '' });
    row.title = name.value.trim(); row.props = row.props || {};
    Object.entries(f).forEach(([k, el]) => { const p0 = prop(db, k); if (p0) row.props[p0.id] = el.value.trim(); });
    const s0 = prop(db, 'status'); if (s0 && (!r || !active.checked || optKey(row, s0) === 'past')) row.props[s0.id] = optId(s0, active.checked ? 'active' : 'past');
    app.store.touch(row.id); closeModal(); toast(r ? 'Customer saved' : 'Customer created'); app.renderPage(); app.renderSidebar();
  };
  const sec = (t) => h('div', { class: 'fsec' }, t);
  modal(r ? 'Edit customer' : 'New customer', h('div', { class: 'aform' },
    sec('Identity'), h('div', { class: 'fgrid' }, field('Company name *', name), field('Company ID (SIRET)', f.regno), field('Group / legal name', f.company), field('Main email', f.email)),
    sec('Address'), h('div', { class: 'fgrid' }, h('div', { class: 'ffield wide' }, h('span', { class: 'ff-l' }, 'Address'), f.address), field('Postal code', f.postcode), field('City', f.city), field('Country', f.country), field('Phone', f.phone)),
    sec('Status'), h('label', { class: 'checkline' }, active, ' Active customer'),
    h('div', { class: 'aform-foot' }, h('span', { class: 'hint' }), btn('Cancel', closeModal, 'ghost'), btn(r ? 'Save' : 'Create', save, 'primary'))));
  setTimeout(() => name.focus(), 0);
}

/* ---------- Contacts ---------- */
export function contactsScreen(app) {
  const c = crm(app, true); upgradeCrm(app);
  const db = contactsDb(app);
  if (!db) return h('div', { class: 'crm-app' }, appHead('Contacts', ''), panel(null, [], { empty: 'An admin needs to open Contacts once to set it up.' }));
  const s = ui(app, 'contacts', { q: '', customer: '' });
  const all = rows(app, db);
  const g = (r, k) => r.props?.[prop(db, k)?.id] || '';
  let box;
  const top = [h('div', { class: 'filters' }, searchBox('Search contacts…', s.q, (v) => { s.q = v; box.redraw(); }),
    filterSelect('Customer', rows(app, c.customers).map((r) => [r.id, r.title || 'Untitled']), s.customer, (v) => { s.customer = v; box.redraw(); }))];
  box = screen(app, { title: 'Contacts', sub: 'People at your customers', actions: [btn('⬇ Export CSV', () => exportCsv(app, db, 'contacts')), btn('＋ New contact', () => contactDialog(app), 'primary')], top,
    draw: () => {
      const q = s.q.trim().toLowerCase();
      const list = all.filter((r) => !q || [r.title, g(r, 'firstname'), g(r, 'email'), g(r, 'phone')].join(' ').toLowerCase().includes(q)).filter((r) => !s.customer || linked(r, prop(db, 'customer')).includes(s.customer));
      const roles = prop(db, 'roles');
      return h('section', { class: 'apanel flush' }, list.length ? h('table', { class: 'atable click' },
        h('thead', {}, h('tr', {}, ...['Name', 'Customer', 'Email', 'Phone', 'Roles'].map((x) => h('th', {}, x)))),
        h('tbody', {}, ...list.map((r) => {
          const full = [g(r, 'firstname'), r.title].filter(Boolean).join(' ');
          const rl = [].concat(r.props?.[roles?.id] || []).map((id) => roles.options.find((o) => o.id === id)).filter(Boolean);
          return h('tr', { onclick: () => contactDialog(app, r) }, h('td', {}, h('span', { class: 'pcell' }, avatar(full, 24), full || 'Unnamed')),
            h('td', { class: 'muted' }, titles(app, linked(r, prop(db, 'customer'))).join(', ')),
            h('td', {}, g(r, 'email') ? h('a', { href: 'mailto:' + g(r, 'email'), onclick: (e) => e.stopPropagation() }, g(r, 'email')) : ''),
            h('td', { class: 'muted' }, g(r, 'phone')), h('td', {}, ...rl.map((o) => pill(o.name, { admin: 'lead', technical: 'active', billing: 'done' }[o.key]))));
        }))) : h('div', { class: 'aempty' }, all.length ? 'No contacts match.' : 'No contacts yet. Add the people you work with at each customer.'));
    } });
  return box;
}
export function contactDialog(app, r = null, { customer = null } = {}) {
  const c = crm(app, true); upgradeCrm(app);
  const db = contactsDb(app); if (!db) return toast('An admin needs to open Contacts once first');
  const g = (k) => (r && r.props?.[prop(db, k)?.id]) || '';
  const cust = select([['', 'Choose…'], ...rows(app, c.customers).map((x) => [x.id, x.title || 'Untitled'])], (r && linked(r, prop(db, 'customer'))[0]) || customer || '');
  const first = h('input', { class: 'finput', value: g('firstname') }), last = h('input', { class: 'finput', value: r?.title || '' });
  const email = h('input', { class: 'finput', type: 'email', value: g('email') }), phone = h('input', { class: 'finput', type: 'tel', value: g('phone') });
  const roles = prop(db, 'roles'), cur = [].concat(g('roles') || []);
  const rl = h('div', { class: 'checks' }, ...roles.options.map((o) => h('label', {}, h('input', { type: 'checkbox', value: o.id, checked: cur.includes(o.id) }), o.name)));
  const save = () => {
    if (!cust.value) { cust.focus(); toast('Choose the customer'); return; }
    if (!last.value.trim() && !first.value.trim()) { last.focus(); return; }
    const row = r || app.store.create({ parentId: db.id, title: '', icon: '👤', props: {}, createdBy: app.store.userName || '' });
    row.title = last.value.trim(); row.props = row.props || {};
    row.props[prop(db, 'firstname').id] = first.value.trim(); row.props[prop(db, 'email').id] = email.value.trim(); row.props[prop(db, 'phone').id] = phone.value.trim();
    row.props[roles.id] = [...rl.querySelectorAll('input:checked')].map((i) => i.value);
    setRelation(row, prop(db, 'customer'), [cust.value]);
    app.store.touch(row.id); closeModal(); toast(r ? 'Contact saved' : 'Contact added'); app.renderPage();
  };
  modal(r ? 'Edit contact' : 'New contact', h('div', { class: 'aform' },
    h('div', { class: 'fgrid' }, h('div', { class: 'ffield wide' }, h('span', { class: 'ff-l' }, 'Customer *'), cust), field('First name', first), field('Last name *', last), field('Email', email), field('Phone', phone),
      h('div', { class: 'ffield wide' }, h('span', { class: 'ff-l' }, 'Role at the customer'), rl)),
    h('div', { class: 'aform-foot' }, r ? btn('Delete', () => { app.store.trash(r.id); closeModal(); app.renderPage(); }, 'ghost danger') : null, h('span', { class: 'hint' }), btn('Cancel', closeModal, 'ghost'), btn(r ? 'Save' : 'Create', save, 'primary'))));
}

/* ---------- Team (admins) ---------- */
export function teamScreen(app) {
  const c = crm(app, true); ensureMe(app);
  const admin = isAdmin(app);
  const role = prop(c.team, 'role'), em = prop(c.team, 'email'), jt = prop(c.team, 'jobtitle');
  const all = rows(app, c.team);
  const body = all.map((r) => {
    const sel = h('select', { class: 'finput sm', disabled: !admin }, ...role.options.map((o) => h('option', { value: o.id }, o.name)));
    sel.value = r.props?.[role.id] || optId(role, 'employee');
    sel.onchange = () => { r.props[role.id] = sel.value; app.store.touch(r.id); toast('Role changed'); };
    const open = linked(r, prop(c.team, 'tickets')).map((id) => app.store.get(id)).filter((t) => t && !app.store.isTrashed(t) && OPEN(keyOf(c, t))).length;
    return h('tr', {}, h('td', {}, h('a', { class: 'pcell', href: '#/' + r.id }, avatar(r.title, 28), h('span', {}, h('b', {}, r.title || 'Unnamed'), h('div', { class: 'muted sm' }, r.props?.[jt?.id] || '')))),
      h('td', { class: 'muted' }, r.props?.[em?.id] || ''), h('td', {}, String(open)), h('td', {}, sel));
  });
  const add = () => {
    const name = h('input', { class: 'finput' }), email = h('input', { class: 'finput', type: 'email' }), job = h('input', { class: 'finput' });
    const rs = select(role.options.map((o) => [o.id, o.name]), optId(role, 'employee'));
    modal('Add a team member', h('div', { class: 'aform' }, h('div', { class: 'fgrid' }, field('Name', name), field('Email (their Hive sign-in)', email), field('Job title', job), field('Role', rs)),
      h('p', { class: 'ff-h' }, 'They also need a Hive account with this email (Supabase → Authentication → Add user).'),
      h('div', { class: 'aform-foot' }, h('span', { class: 'hint' }), btn('Cancel', closeModal, 'ghost'), btn('Add', () => {
        if (!email.value.includes('@')) return email.focus();
        app.store.create({ parentId: c.team.id, title: name.value.trim() || email.value.split('@')[0], props: { [em.id]: email.value.trim().toLowerCase(), [role.id]: rs.value, [jt.id]: job.value.trim() } });
        closeModal(); app.renderPage();
      }, 'primary'))));
  };
  return h('div', { class: 'crm-app' }, appHead('Team', `${all.length} member${all.length === 1 ? '' : 's'} · admins create projects, manage customers and schedule meetings`, [admin ? btn('＋ Add member', add, 'primary') : null]),
    h('section', { class: 'apanel flush' }, h('table', { class: 'atable' }, h('thead', {}, h('tr', {}, ...['Name', 'Email', 'Open tickets', 'Role'].map((x) => h('th', {}, x)))), h('tbody', {}, ...body))));
}

/* ---------- Ticket window ---------- */
export function ticketWindow(app, t) {
  const c = crm(app, true);
  const draw = () => {
    const k = keyOf(c, t) || 'todo', due = prop(c.tickets, 'due'), est = prop(c.tickets, 'estimate');
    const statusSel = select(st(c).options.map((o) => [o.key, o.name]), k);
    statusSel.onchange = () => { setStatus(app, c, t, statusSel.value); redraw(); };
    const asSel = select([['', 'Unassigned'], ...rows(app, c.team).map((r) => [r.id, r.title || 'Untitled'])], linked(t, prop(c.tickets, 'assignee'))[0] || '');
    asSel.onchange = () => { setRelation(t, prop(c.tickets, 'assignee'), asSel.value ? [asSel.value] : []); app.store.touch(t.id); redraw(); };
    const prSel = chooser(prop(c.tickets, 'priority').options.map((o) => [o.id, o.name, TONE[o.key]]), t.props?.[prop(c.tickets, 'priority').id]);
    prSel.addEventListener('click', () => setTimeout(() => { if (t.props[prop(c.tickets, 'priority').id] !== prSel.value) { t.props[prop(c.tickets, 'priority').id] = prSel.value; app.store.touch(t.id); } }, 0));
    const dueIn = h('input', { class: 'finput', type: 'date', value: t.props?.[due?.id] || '' });
    dueIn.onchange = () => { t.props[due.id] = dueIn.value; app.store.touch(t.id); };
    const estIn = est ? h('input', { class: 'finput', type: 'number', min: 0, step: 0.5, value: t.props?.[est.id] ?? '', placeholder: 'h' }) : null;
    if (estIn) estIn.onchange = () => { t.props[est.id] = estIn.value === '' ? '' : +estIn.value; app.store.touch(t.id); };
    const desc = h('textarea', { class: 'desc', rows: 5, placeholder: 'Describe the ticket…' });
    desc.value = (t.blocks || []).map((b) => (b.html || '').replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')).join('\n');
    desc.onchange = () => { t.blocks = desc.value.split('\n').map((l) => ({ id: uid(), type: 'p', html: esc(l) })); app.store.touch(t.id); };
    // time spent
    const hIn = h('input', { class: 'finput', type: 'number', min: 0, step: 0.25, placeholder: 'Hours' }), why = h('input', { class: 'finput', placeholder: 'What did you do?' });
    const addTime = () => { const v = +hIn.value; if (!(v > 0)) return hIn.focus(); t.timeLog = [...(t.timeLog || []), { id: uid(), h: v, note: why.value.trim(), by: app.store.userName || app.prefs.displayName || '', at: Date.now() }]; app.store.touch(t.id); redraw(); };
    why.addEventListener('keydown', (e) => { if (e.key === 'Enter') addTime(); });
    const log = (t.timeLog || []).slice().reverse().map((e) => h('div', { class: 'tkw-li' }, h('b', {}, fmtH(e.h)), h('span', {}, e.note || ''), h('span', { class: 'muted sm' }, (e.by || '').split('@')[0] + ' · ' + new Date(e.at).toLocaleDateString())));
    // comments
    const cm = h('textarea', { class: 'desc', rows: 2, placeholder: 'Write a comment… use @name to notify someone' });
    const addComment = () => { if (!cm.value.trim()) return; app.comments?.add(t.id, { text: cm.value }); cm.value = ''; redraw(); };
    cm.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) addComment(); });
    const comments = (t.comments || []).filter((x) => !x.resolved).sort((a, b) => a.ts - b.ts).map((x) => h('div', { class: 'tkw-c' }, avatar((x.by || '').split('@')[0], 24),
      h('div', {}, h('div', { class: 'muted sm' }, (x.by || 'someone').split('@')[0] + ' · ' + new Date(x.ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })), h('div', { class: 'tkw-ct' }, x.text))));
    // attachments
    const files = (t.attachments || []).map((f) => h('a', { class: 'tkw-file', href: f.url, target: '_blank', rel: 'noopener' }, '📎 ' + f.name, h('span', { class: 'muted sm' }, fmtSize(f.size))));
    const attach = () => app.pickFile('', true, async (list) => {
      for (const file of list) { try { toast('Uploading ' + file.name + '…'); const out = await uploadFile(file); t.attachments = [...(t.attachments || []), { name: file.name, url: out.url, size: file.size, by: app.store.userName || '', at: Date.now() }]; app.store.touch(t.id); } catch (e) { toast(e.message); } }
      redraw();
    });
    const proj = titles(app, linked(t, prop(c.tickets, 'project'))).join(', '), cust = titles(app, linked(t, prop(c.tickets, 'customer'))).join(', ');
    const title = h('input', { class: 'big', value: t.title || '' });
    title.onchange = () => { t.title = title.value.trim() || t.title; app.store.touch(t.id); };
    return h('div', { class: 'tkw' },
      h('div', { class: 'tkw-l' },
        h('div', { class: 'tkw-crumb muted sm' }, (t.num ? '#' + t.num + ' · ' : '') + [proj, cust].filter(Boolean).join(' · ')),
        title,
        h('div', { class: 'fgrid' }, field('Status', statusSel), field('Assigned to', asSel), field('Due date', dueIn), estIn ? field('Estimate (hours)', estIn) : h('span'),
          h('div', { class: 'ffield wide' }, h('span', { class: 'ff-l' }, 'Priority'), prSel)),
        field('Description', desc),
        h('div', { class: 'tkw-foot' }, btn('Open as page ↗', () => { closeModal(); app.go(t.id); }, 'ghost sm'), h('span', { style: 'flex:1' }),
          btn('Delete', () => { if (confirm('Move this ticket to the trash?')) { app.store.trash(t.id); closeModal(); app.renderPage(); } }, 'ghost sm danger'))),
      h('div', { class: 'tkw-r' },
        h('div', { class: 'tkw-sec' }, h('h3', {}, '⏱ Time spent ', h('span', { class: 'cnt' }, fmtH(hours(t)) + (est && t.props?.[est.id] ? ' / ' + t.props[est.id] + ' h' : ''))),
          h('div', { class: 'tkw-add' }, hIn, why, btn('Add', addTime, 'primary sm')), ...(log.length ? log : [h('div', { class: 'muted sm' }, 'No time logged yet.')])),
        h('div', { class: 'tkw-sec' }, h('h3', {}, '💬 Comments ', h('span', { class: 'cnt' }, String(comments.length))), ...comments, cm, h('div', { style: 'text-align:right' }, btn('Comment', addComment, 'sm'))),
        h('div', { class: 'tkw-sec' }, h('h3', {}, '📎 Attachments ', h('span', { class: 'cnt' }, String(files.length)), h('span', { style: 'flex:1' }), filesEnabled() ? btn('＋ Add', attach, 'sm') : null),
          ...(files.length ? files : [h('div', { class: 'muted sm' }, filesEnabled() ? 'No files yet.' : 'Files need the shared file storage (sign in to the team workspace).')]))));
  };
  let body = draw();
  const holder = h('div', {}, body);
  const redraw = () => { const n = draw(); holder.replaceChildren(n); };
  modal('Ticket', holder, { onClose: () => { app.renderPage(); app.renderSidebar(); } });
  document.querySelector('.modal')?.classList.add('modal-wide');
}

/* ---------- CSV export ---------- */
function exportCsv(app, db, name) {
  const props = db.db.props.filter((p) => !['relation', 'rollup', 'formula'].includes(p.type) || p.type === 'relation');
  const val = (r, p) => {
    if (p.type === 'title') return r.title || '';
    const v = r.props?.[p.id];
    if (p.type === 'relation') return titles(app, linked(r, p)).join('; ');
    if (p.options) return [].concat(v || []).map((id) => p.options.find((o) => o.id === id)?.name || '').join('; ');
    return v ?? '';
  };
  const q = (x) => '"' + String(x).replace(/"/g, '""') + '"';
  const csv = [props.map((p) => q(p.name)).join(','), ...rows(app, db).map((r) => props.map((p) => q(val(r, p))).join(','))].join('\r\n');
  app.download(name + '-' + today() + '.csv', '\ufeff' + csv, 'text/csv');
}

/* ---------- which CRM screen a page is ---------- */
export function crmScreenFor(app, p) {
  if (!p) return null;
  if (p.kind === 'db' && p.crm === 'tickets') return ticketsScreen;
  if (p.kind === 'db' && p.crm === 'projects') return projectsScreen;
  if (p.kind === 'db' && p.crm === 'customers') return customersScreen;
  if (p.kind === 'db' && p.crm === 'contacts') return contactsScreen;
  if (p.kind === 'db' && p.crm === 'team') return teamScreen;
  return null;
}
export const isProjectRow = (app, p) => { const par = p?.parentId && app.store.get(p.parentId); return par?.crm === 'projects' && par.kind === 'db'; };
