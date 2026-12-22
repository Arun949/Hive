// CRM: Team, Customers, Projects and Tickets, built on linked databases.
// The four databases live under one hidden "CRM" home page. Their properties carry a `key`
// so the app can find them even after someone renames a column.
import { uid } from './store.js';
import { h, esc, tagStyle, fmtDate } from './util.js';
import { modal, closeModal, toast } from './ui.js';
import { DatabaseView, setRelation, getVal, displayText } from './database.js';

export const TICKET_STATUS = [['todo', 'To do', 'gray'], ['progress', 'In progress', 'blue'], ['waiting', 'Waiting', 'yellow'], ['blocked', 'Blocked', 'red'], ['cancelled', 'Cancelled', 'brown'], ['done', 'Done', 'green']];
const PRIORITY = [['low', 'Low', 'gray'], ['medium', 'Medium', 'blue'], ['high', 'High', 'orange'], ['urgent', 'Urgent', 'red']];
const PROJECT_STATUS = [['planning', 'Planning', 'gray'], ['active', 'Active', 'blue'], ['hold', 'On hold', 'yellow'], ['done', 'Done', 'green']];
const CUSTOMER_STATUS = [['lead', 'Lead', 'yellow'], ['active', 'Active', 'green'], ['past', 'Past', 'gray']];
const opts = (list) => list.map(([key, name, color]) => ({ id: uid(), key, name, color }));

/* ---------- setup ---------- */
export function crm(app, create = false) {
  const s = app.store;
  let home = s.live().find((p) => p.crm === 'home' && !s.isTrashed(p));
  if (!home && !create) return null;
  if (!home) home = s.create({ title: 'CRM', icon: '🏢', crm: 'home', fullWidth: true });
  const kids = s.children(home.id);
  const get = (k) => kids.find((p) => p.crm === k && p.kind === 'db') || s.live().find((p) => p.crm === k && p.kind === 'db' && !s.isTrashed(p));
  let team = get('team'), customers = get('customers'), projects = get('projects'), tickets = get('tickets');
  if (!team || !customers || !projects || !tickets) {
    if (!create) return null;
    const mk = (crmKey, title, icon, props, views) => s.create({ parentId: home.id, kind: 'db', crm: crmKey, title, icon, db: { props: [{ id: 'title', name: 'Name', type: 'title' }, ...props], views } });
    const P = (key, name, type, extra = {}) => ({ id: uid(), key, name, type, ...extra });
    // relations are created in pairs below
    const tRole = P('role', 'Role', 'select', { options: opts([['admin', 'Admin', 'purple'], ['employee', 'Employee', 'blue']]) });
    team = team || mk('team', 'Team', '👥', [P('email', 'Email', 'text'), tRole, P('jobtitle', 'Job title', 'text')], [{ id: uid(), name: 'Team', type: 'table', sort: null, filters: [] }]);
    const cStatus = P('status', 'Status', 'select', { options: opts(CUSTOMER_STATUS) });
    customers = customers || mk('customers', 'Customers', '🤝', [cStatus, P('company', 'Company', 'text'), P('email', 'Email', 'text'), P('phone', 'Phone', 'text'), P('city', 'City', 'text')],
      [{ id: uid(), name: 'All customers', type: 'table', sort: null, filters: [] }, { id: uid(), name: 'Pipeline', type: 'board', groupBy: cStatus.id, sort: null, filters: [] }]);
    const pStatus = P('status', 'Status', 'select', { options: opts(PROJECT_STATUS) });
    const pDue = P('due', 'Due date', 'date');
    projects = projects || mk('projects', 'Projects', '📁', [pStatus, P('start', 'Start date', 'date'), pDue, P('description', 'Description', 'text')],
      [{ id: uid(), name: 'All projects', type: 'table', sort: null, filters: [] }, { id: uid(), name: 'By status', type: 'board', groupBy: pStatus.id, sort: null, filters: [] }, { id: uid(), name: 'Timeline', type: 'calendar', dateProp: pDue.id, sort: null, filters: [] }]);
    const kStatus = P('status', 'Status', 'select', { options: opts(TICKET_STATUS) });
    const kDue = P('due', 'Due date', 'date');
    tickets = tickets || mk('tickets', 'Tickets', '🎫', [kStatus, P('priority', 'Priority', 'select', { options: opts(PRIORITY) }), kDue, P('created', 'Created', 'created')],
      [{ id: uid(), name: 'Board', type: 'board', groupBy: kStatus.id, sort: null, filters: [] }, { id: uid(), name: 'All tickets', type: 'table', sort: null, filters: [] }, { id: uid(), name: 'Calendar', type: 'calendar', dateProp: kDue.id, sort: null, filters: [] }]);
    const link = (a, aKey, aName, b, bKey, bName) => {
      if (a.db.props.some((p) => p.key === aKey)) return;
      const pa = P(aKey, aName, 'relation', { target: b.id }), pb = P(bKey, bName, 'relation', { target: a.id });
      pa.pair = pb.id; pb.pair = pa.id;
      a.db.props.push(pa); b.db.props.push(pb);
    };
    link(projects, 'members', 'Members', team, 'projects', 'Projects');
    link(projects, 'customers', 'Customers', customers, 'projects', 'Projects');
    link(tickets, 'project', 'Project', projects, 'tickets', 'Tickets');
    link(tickets, 'assignee', 'Assignee', team, 'tickets', 'Tickets');
    link(tickets, 'customer', 'Customer', customers, 'tickets', 'Tickets');
    [team, customers, projects, tickets].forEach((d) => s.touch(d.id));
  }
  return { home, team, customers, projects, tickets };
}
export const prop = (db, key) => db?.db.props.find((p) => p.key === key);
export const optKey = (row, p) => p?.options?.find((o) => o.id === row.props?.[p.id])?.key || '';
export const optId = (p, key) => p?.options?.find((o) => o.key === key)?.id || '';
export const isCrmDb = (app, p) => !!(p?.crm && p.kind === 'db');
export const crmDbOf = (app, row) => { const par = row?.parentId && app.store.get(row.parentId); return par?.crm && par.kind === 'db' ? par.crm : null; };
const rows = (app, db) => app.store.children(db.id).filter((r) => !app.store.isTrashed(r));
const linked = (row, p) => (p && getVal(row, p)) || [];

/* ---------- people and roles ---------- */
export function me(app, c = crm(app)) {
  if (!c) return null;
  const email = (app.store.userName || '').toLowerCase();
  const em = prop(c.team, 'email');
  return rows(app, c.team).find((r) => email && String(r.props?.[em?.id] || '').toLowerCase() === email) || null;
}
// Make sure the signed-in person is on the Team. The first person becomes Admin.
export function ensureMe(app) {
  const c = crm(app); if (!c) return null;
  const email = app.store.userName; if (!email) return null;
  let row = me(app, c);
  if (row) return row;
  const role = prop(c.team, 'role'), em = prop(c.team, 'email');
  const anyAdmin = rows(app, c.team).some((r) => optKey(r, role) === 'admin');
  row = app.store.create({ parentId: c.team.id, title: app.prefs.displayName || email.split('@')[0], props: { [em.id]: email, [role.id]: optId(role, anyAdmin ? 'employee' : 'admin') } });
  return row;
}
export function isAdmin(app) {
  const c = crm(app); if (!c) return true;
  const row = me(app, c);
  if (!app.store.userName) return true; // single-browser mode: you are the admin
  // the database's list of roles wins once it has an admin (supabase/upgrade-3.sql)
  const sr = app.serverRoles;
  if (sr && [...sr.values()].includes('admin')) return sr.get(app.store.userName.toLowerCase()) === 'admin';
  return !!row && optKey(row, prop(c.team, 'role')) === 'admin';
}

/* ---------- automatic fields ---------- */
// When a ticket moves to Done (or back), remember when it was resolved; used by the stats.
export function onEdit(app, id) {
  const row = app.store.get(id);
  if (crmDbOf(app, row) !== 'tickets') return;
  const c = crm(app); const st = optKey(row, prop(c.tickets, 'status'));
  if (st === 'done' && !row.resolvedAt) { row.resolvedAt = Date.now(); row.resolvedBy = app.store.userName || ''; app.store.touch(id, true); }
  if (st !== 'done' && row.resolvedAt) { delete row.resolvedAt; delete row.resolvedBy; app.store.touch(id, true); }
}

/* ---------- UI helpers ---------- */
const chip = (r, icon = '') => h('a', { class: 'rel-chip', href: '#/' + r.id }, (r.icon || icon) + ' ' + (r.title || 'Untitled'));
const tag = (row, p) => { const o = p?.options?.find((x) => x.id === row.props?.[p.id]); return o ? h('span', { class: 'tag', style: tagStyle(o.color) }, o.name) : null; };
const OPEN = (k) => !['done', 'cancelled'].includes(k);

function ticketLine(app, c, t) {
  const st = prop(c.tickets, 'status'), pr = prop(c.tickets, 'priority'), due = prop(c.tickets, 'due');
  const proj = linked(t, prop(c.tickets, 'project')).map((id) => app.store.get(id)?.title).filter(Boolean).join(', ');
  const d = t.props?.[due?.id];
  const late = d && OPEN(optKey(t, st)) && d < new Date().toISOString().slice(0, 10);
  return h('a', { class: 'crm-ticket', href: '#/' + t.id }, tag(t, st), h('span', { class: 'ct-title' }, t.title || 'Untitled ticket'),
    proj ? h('span', { class: 'ct-sub' }, '📁 ' + proj) : null, tag(t, pr), d ? h('span', { class: 'ct-sub' + (late ? ' late' : '') }, '📅 ' + fmtDate(d)) : null);
}

export function newTicketDialog(app, { project = null, customer = null } = {}) {
  const c = crm(app, true); ensureMe(app);
  const meRow = me(app, c);
  const title = h('input', { class: 'minput', placeholder: 'What needs to be done?' });
  const sel = (list, cur, none) => { const s = h('select', { class: 'minput' }, none ? h('option', { value: '' }, none) : null, ...list.map((r) => h('option', { value: r.id }, r.title || 'Untitled'))); s.value = cur || ''; return s; };
  const myProjects = rows(app, c.projects).filter((p) => isAdmin(app) || linked(p, prop(c.projects, 'members')).includes(meRow?.id));
  const pSel = sel(myProjects, project, '— No project —');
  const aSel = sel(rows(app, c.team), meRow?.id, '— Unassigned —');
  const cSel = sel(rows(app, c.customers), customer, '— No customer —');
  const priority = prop(c.tickets, 'priority');
  const prSel = h('select', { class: 'minput' }, ...priority.options.map((o) => h('option', { value: o.id }, o.name))); prSel.value = optId(priority, 'medium');
  const due = h('input', { class: 'minput', type: 'date' });
  const desc = h('textarea', { class: 'cm-input', rows: 3, placeholder: 'Details (optional)' });
  const save = () => {
    if (!title.value.trim()) { title.focus(); return; }
    const st = prop(c.tickets, 'status');
    const t = app.store.create({ parentId: c.tickets.id, title: title.value.trim(), icon: '🎫', createdBy: app.store.userName || '',
      props: { [st.id]: optId(st, 'todo'), [priority.id]: prSel.value, [prop(c.tickets, 'due').id]: due.value },
      blocks: desc.value.trim() ? desc.value.trim().split('\n').map((l) => ({ id: uid(), type: 'p', html: esc(l) })) : [] });
    if (pSel.value) setRelation(t, prop(c.tickets, 'project'), [pSel.value]);
    if (aSel.value) setRelation(t, prop(c.tickets, 'assignee'), [aSel.value]);
    if (cSel.value) setRelation(t, prop(c.tickets, 'customer'), [cSel.value]);
    closeModal(); toast('Ticket created'); app.renderPage(); app.renderSidebar();
  };
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  const row = (label, el) => h('label', { class: 'crm-field' }, h('span', {}, label), el);
  modal('🎫 New ticket', h('div', { class: 'crm-form' }, title, row('Project', pSel), row('Assignee', aSel), row('Customer', cSel), row('Priority', prSel), row('Due date', due), desc,
    h('div', { class: 'crm-actions' }, h('button', { class: 'btn', onclick: closeModal }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, 'Create ticket'))));
  setTimeout(() => title.focus(), 0);
}

export function newProjectDialog(app) {
  if (!isAdmin(app)) return toast('Only admins can create projects');
  const c = crm(app, true);
  const name = h('input', { class: 'minput', placeholder: 'Project name' });
  const desc = h('input', { class: 'minput', placeholder: 'Short description (optional)' });
  const due = h('input', { class: 'minput', type: 'date' });
  const pick = (list, label) => h('div', { class: 'crm-pick' }, h('div', { class: 'crm-pick-label' }, label),
    list.length ? h('div', { class: 'crm-pick-list' }, ...list.map((r) => h('label', {}, h('input', { type: 'checkbox', value: r.id }), ' ' + (r.title || 'Untitled')))) : h('div', { class: 'muted-note' }, 'None yet'));
  const members = pick(rows(app, c.team), 'Members'), custs = pick(rows(app, c.customers), 'Customers');
  const save = () => {
    if (!name.value.trim()) { name.focus(); return; }
    const st = prop(c.projects, 'status');
    const p = app.store.create({ parentId: c.projects.id, title: name.value.trim(), icon: '📁', createdBy: app.store.userName || '',
      props: { [st.id]: optId(st, 'active'), [prop(c.projects, 'due').id]: due.value, [prop(c.projects, 'description').id]: desc.value.trim(), [prop(c.projects, 'start').id]: new Date().toISOString().slice(0, 10) } });
    const ids = (box) => [...box.querySelectorAll('input:checked')].map((i) => i.value);
    setRelation(p, prop(c.projects, 'members'), ids(members));
    setRelation(p, prop(c.projects, 'customers'), ids(custs));
    closeModal(); app.go(p.id);
  };
  modal('📁 New project', h('div', { class: 'crm-form' }, name, desc, h('label', { class: 'crm-field' }, h('span', {}, 'Due date'), due), members, custs,
    h('div', { class: 'crm-actions' }, h('button', { class: 'btn', onclick: closeModal }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, 'Create project'))));
  setTimeout(() => name.focus(), 0);
}

function quickAdd(app, db, label) {
  const name = h('input', { class: 'minput', placeholder: label + ' name' });
  const save = () => { if (!name.value.trim()) return; const r = app.store.create({ parentId: db.id, title: name.value.trim(), createdBy: app.store.userName || '' }); closeModal(); app.go(r.id); };
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  modal('New ' + label.toLowerCase(), h('div', { class: 'crm-form' }, name, h('div', { class: 'crm-actions' }, h('button', { class: 'btn primary', onclick: save }, 'Create'))));
  setTimeout(() => name.focus(), 0);
}

/* ---------- CRM home ---------- */
export function crmHome(app) {
  const c = crm(app, true); ensureMe(app);
  const admin = isAdmin(app), meRow = me(app, c);
  const st = prop(c.tickets, 'status'), asg = prop(c.tickets, 'assignee');
  const allT = rows(app, c.tickets);
  const mine = allT.filter((t) => linked(t, asg).includes(meRow?.id) && OPEN(optKey(t, st)));
  const projects = rows(app, c.projects).filter((p) => admin || linked(p, prop(c.projects, 'members')).includes(meRow?.id));
  const box = h('div', { class: 'crm-home' });
  box.append(h('div', { class: 'crm-top' },
    h('div', { class: 'crm-hello' }, `Hello ${meRow?.title || (app.store.userName || 'there').split('@')[0]}`, h('span', { class: 'tag', style: tagStyle(admin ? 'purple' : 'blue') }, admin ? 'Admin' : 'Employee')),
    h('div', { class: 'crm-buttons' },
      h('button', { class: 'btn primary', onclick: () => newTicketDialog(app) }, '＋ New ticket'),
      admin ? h('button', { class: 'btn', onclick: () => newProjectDialog(app) }, '＋ New project') : null,
      admin ? h('button', { class: 'btn', onclick: () => quickAdd(app, c.customers, 'Customer') }, '＋ New customer') : null,
      h('button', { class: 'btn', onclick: () => app.go(statsPage(app).id) }, '📊 Stats'))));
  // counters
  const count = (k) => allT.filter((t) => optKey(t, st) === k).length;
  box.append(h('div', { class: 'crm-stats' }, ...[['My open tickets', mine.length, 'blue'], ['In progress', count('progress'), 'blue'], ['Waiting', count('waiting'), 'yellow'], ['Blocked', count('blocked'), 'red'], ['Done', count('done'), 'green']]
    .map(([l, n, col]) => h('div', { class: 'crm-stat' }, h('b', { style: `color:var(--c-${col}, inherit)` }, String(n)), h('span', {}, l)))));
  // my tickets
  const mt = h('div', { class: 'crm-section' }, h('h3', {}, '✅ My tickets'));
  if (!mine.length) mt.append(h('div', { class: 'muted-note' }, 'Nothing assigned to you. Nice!'));
  mine.sort((a, b) => String(a.props?.[prop(c.tickets, 'due').id] || '9').localeCompare(String(b.props?.[prop(c.tickets, 'due').id] || '9'))).forEach((t) => mt.append(ticketLine(app, c, t)));
  // projects
  const pj = h('div', { class: 'crm-section' }, h('h3', {}, '📁 ' + (admin ? 'Projects' : 'My projects')));
  if (!projects.length) pj.append(h('div', { class: 'muted-note' }, admin ? 'No projects yet. Create one and add your team.' : 'You are not in a project yet. An admin can add you.'));
  const grid = h('div', { class: 'crm-cards' });
  projects.forEach((p) => {
    const ts = linked(p, prop(c.projects, 'tickets')).map((id) => app.store.get(id)).filter(Boolean);
    const done = ts.filter((t) => optKey(t, st) === 'done').length, live = ts.filter((t) => optKey(t, st) !== 'cancelled').length;
    const pct = live ? Math.round((done / live) * 100) : 0;
    const blocked = ts.filter((t) => optKey(t, st) === 'blocked').length;
    grid.append(h('a', { class: 'crm-card', href: '#/' + p.id },
      h('div', { class: 'crm-card-top' }, h('b', {}, (p.icon || '📁') + ' ' + (p.title || 'Untitled')), tag(p, prop(c.projects, 'status'))),
      h('div', { class: 'crm-bar' }, h('span', { style: `width:${pct}%` })),
      h('div', { class: 'ct-sub' }, `${done}/${live} tickets done` + (blocked ? ` · ${blocked} blocked` : '')),
      h('div', { class: 'ct-sub' }, `👥 ${linked(p, prop(c.projects, 'members')).length} · 🤝 ${linked(p, prop(c.projects, 'customers')).length}`)));
  });
  pj.append(grid);
  // shortcuts to the full databases
  const dbs = h('div', { class: 'crm-section' }, h('h3', {}, '🗂 All data'), h('div', { class: 'crm-links' },
    ...[c.tickets, c.projects, c.customers, c.team].filter((d) => admin || d !== c.team).map((d) => h('a', { class: 'btn', href: '#/' + d.id }, (d.icon || '▦') + ' ' + d.title))));
  box.append(mt, pj, dbs);
  return box;
}

/* ---------- panels on record pages ---------- */
export function recordPanel(app, row) {
  const kind = crmDbOf(app, row); if (!kind) return null;
  const c = crm(app); if (!c) return null;
  const box = h('div', { class: 'crm-record' });
  const scoped = (title, p, opts2 = {}) => {
    const holder = h('div', { class: 'db inline' });
    box.append(h('h3', {}, title), holder);
    new DatabaseView(holder, c.tickets, app, { scope: { prop: p.id, id: row.id }, viewType: opts2.view || 'board' });
  };
  if (kind === 'projects') {
    const st = prop(c.tickets, 'status');
    const ts = linked(row, prop(c.projects, 'tickets')).map((id) => app.store.get(id)).filter(Boolean);
    const by = (k) => ts.filter((t) => optKey(t, st) === k).length;
    box.append(h('div', { class: 'crm-stats small' }, ...TICKET_STATUS.map(([k, name, col]) => h('div', { class: 'crm-stat' }, h('b', {}, String(by(k))), h('span', { class: 'tag', style: tagStyle(col) }, name)))));
    box.append(h('div', { class: 'crm-buttons' }, h('button', { class: 'btn primary', onclick: () => newTicketDialog(app, { project: row.id }) }, '＋ New ticket in this project')));
    scoped('🎫 Tickets', prop(c.tickets, 'project'));
  } else if (kind === 'customers') {
    box.append(h('div', { class: 'crm-buttons' }, h('button', { class: 'btn primary', onclick: () => newTicketDialog(app, { customer: row.id }) }, '＋ New ticket for this customer')));
    scoped('🎫 Tickets for this customer', prop(c.tickets, 'customer'), { view: 'table' });
  } else if (kind === 'team') {
    scoped('🎫 Assigned tickets', prop(c.tickets, 'assignee'));
  } else if (kind === 'tickets') {
    const by = row.createdBy ? 'Created by ' + row.createdBy.split('@')[0] : '';
    const res = row.resolvedAt ? ' · resolved ' + new Date(row.resolvedAt).toLocaleString() + (row.resolvedBy ? ' by ' + row.resolvedBy.split('@')[0] : '') : '';
    if (by || res) box.append(h('div', { class: 'muted-note' }, by + res));
    return box;
  }
  return box;
}

/* ---------- sidebar pane ---------- */
export function renderCrmPane(app, el) {
  el.innerHTML = '';
  const c = crm(app);
  const admin = isAdmin(app);
  el.append(
    h('button', { class: 'sb-item', id: 'openCrm', onclick: () => app.go(crm(app, true).home.id) }, h('span', {}, '🏢'), ' CRM home'),
    h('button', { class: 'sb-item', onclick: () => newTicketDialog(app) }, h('span', {}, '🎫'), ' New ticket'),
    h('button', { class: 'sb-item', onclick: () => app.go(statsPage(app).id) }, h('span', {}, '📊'), ' Stats'),
    ...(admin ? [h('button', { class: 'sb-item', onclick: () => newProjectDialog(app) }, h('span', {}, '📁'), ' New project')] : []));
  if (!c) return;
  const meRow = me(app, c);
  const st = prop(c.tickets, 'status');
  const projects = rows(app, c.projects).filter((p) => admin || linked(p, prop(c.projects, 'members')).includes(meRow?.id));
  const sec = (label, list, icon) => {
    const s = h('div', { class: 'sb-section' }, h('div', { class: 'sb-label' }, label));
    if (!list.length) s.append(h('div', { class: 'tree-empty' }, 'None yet'));
    list.forEach((r) => s.append(h('div', { class: 'tree-row' + (r.id === app.current ? ' active' : ''), onclick: () => app.go(r.id) }, h('span', { class: 'ti' }, r.icon || icon), h('span', { class: 'tt' }, r.title || 'Untitled'))));
    return s;
  };
  const mine = rows(app, c.tickets).filter((t) => linked(t, prop(c.tickets, 'assignee')).includes(meRow?.id) && OPEN(optKey(t, st))).slice(0, 8);
  el.append(sec('My tickets', mine, '🎫'), sec(admin ? 'Projects' : 'My projects', projects, '📁'),
    h('div', { class: 'sb-section' }, h('div', { class: 'sb-label' }, 'Data'),
      ...[c.tickets, c.projects, c.customers, ...(admin ? [c.team] : [])].map((d) => h('div', { class: 'tree-row' + (d.id === app.current ? ' active' : ''), onclick: () => app.go(d.id) }, h('span', { class: 'ti' }, d.icon), h('span', { class: 'tt' }, d.title)))));
}
export const inCrm = (app, p) => !!p && (p.crm || !!crmDbOf(app, p));
export { displayText };

/* ---------- stats ---------- */
const DAY = 864e5;
export function statsPage(app) {
  const c = crm(app, true);
  let p = app.store.children(c.home.id).find((x) => x.crm === 'stats');
  if (!p) p = app.store.create({ parentId: c.home.id, title: 'Stats', icon: '📊', crm: 'stats', fullWidth: true });
  return p;
}
const fmtDur = (ms) => { if (!ms && ms !== 0) return '–'; const h2 = ms / 36e5; return h2 < 1 ? Math.max(1, Math.round(ms / 6e4)) + ' min' : h2 < 48 ? Math.round(h2) + ' h' : (h2 / 24).toFixed(1) + ' d'; };

export function crmStats(app) {
  const c = crm(app, true); ensureMe(app);
  const admin = isAdmin(app), meRow = me(app, c);
  const box = h('div', { class: 'crm-home crm-statspage' });
  const period = app.prefs.statsPeriod ?? 30;
  const since = period ? Date.now() - period * DAY : 0;
  const ctl = h('div', { class: 'crm-period' }, ...[[7, '7 days'], [30, '30 days'], [90, '90 days'], [0, 'All time']].map(([d, l]) =>
    h('button', { class: 'view-tab' + (period === d ? ' active' : ''), onclick: () => { app.prefs.statsPeriod = d; app.savePrefs(); app.renderPage(); } }, l)));
  box.append(h('div', { class: 'crm-top' }, h('div', { class: 'crm-hello' }, admin ? 'Company stats' : 'My stats'), ctl));

  const T = (k) => prop(c.tickets, k);
  const st = T('status'), due = T('due');
  const team = rows(app, c.team), emailOf = (r) => String(r.props?.[prop(c.team, 'email')?.id] || '').toLowerCase();
  let tickets = rows(app, c.tickets);
  if (!admin) { // employees see their own projects' tickets
    const mine = new Set(rows(app, c.projects).filter((p) => linked(p, prop(c.projects, 'members')).includes(meRow?.id)).map((p) => p.id));
    tickets = tickets.filter((t) => linked(t, T('project')).some((id) => mine.has(id)) || linked(t, T('assignee')).includes(meRow?.id));
  }
  const today = new Date().toISOString().slice(0, 10);
  const k = (t) => optKey(t, st);
  const created = tickets.filter((t) => (t.createdAt || 0) >= since);
  const resolved = tickets.filter((t) => t.resolvedAt && t.resolvedAt >= since);
  const open = tickets.filter((t) => OPEN(k(t)));
  const overdue = open.filter((t) => t.props?.[due?.id] && t.props[due.id] < today);
  const avg = (list) => (list.length ? list.reduce((s, t) => s + (t.resolvedAt - t.createdAt), 0) / list.length : null);
  box.append(h('div', { class: 'crm-stats' }, ...[
    ['Created', created.length], ['Resolved', resolved.length], ['Open now', open.length],
    ['Blocked now', open.filter((t) => k(t) === 'blocked').length], ['Overdue', overdue.length], ['Avg. time to resolve', fmtDur(avg(resolved))],
  ].map(([l, n]) => h('div', { class: 'crm-stat' }, h('b', {}, String(n)), h('span', {}, l)))));

  box.append(weeklyChart(tickets));

  const table = (title, head, data, empty) => {
    const s = h('div', { class: 'crm-section' }, h('h3', {}, title));
    if (!data.length) { s.append(h('div', { class: 'muted-note' }, empty)); return s; }
    s.append(h('div', { class: 'tblk-wrap' }, h('table', { class: 'crm-table' },
      h('thead', {}, h('tr', {}, ...head.map((x, i) => h('th', { class: i ? 'num' : '' }, x)))),
      h('tbody', {}, ...data.map((r) => h('tr', {}, ...r.map((x, i) => h('td', { class: i ? 'num' : '' }, typeof x === 'number' ? String(x) : x))))))));
    return s;
  };
  // per employee
  const people = admin ? team : team.filter((r) => r.id === meRow?.id);
  box.append(table('👥 By employee', ['Employee', 'Created', 'Resolved', 'Open', 'Blocked', 'Overdue', 'Avg. resolve'],
    people.map((r) => {
      const em = emailOf(r);
      const asg = tickets.filter((t) => linked(t, T('assignee')).includes(r.id));
      const res = resolved.filter((t) => linked(t, T('assignee')).includes(r.id) || (em && String(t.resolvedBy || '').toLowerCase() === em && !linked(t, T('assignee')).length));
      return [chip(r, '👤'), created.filter((t) => em && String(t.createdBy || '').toLowerCase() === em).length, res.length, asg.filter((t) => OPEN(k(t))).length,
        asg.filter((t) => k(t) === 'blocked').length, asg.filter((t) => overdue.includes(t)).length, fmtDur(avg(res))];
    }).sort((a, b) => b[2] - a[2]), 'No team members yet.'));
  // per customer
  box.append(table('🤝 By customer', ['Customer', 'Tickets', 'Open', 'Blocked', 'Resolved', 'Projects'],
    rows(app, c.customers).map((r) => {
      const ts = tickets.filter((t) => linked(t, T('customer')).includes(r.id));
      if (!admin && !ts.length) return null;
      return [chip(r, '🤝'), ts.filter((t) => (t.createdAt || 0) >= since).length, ts.filter((t) => OPEN(k(t))).length, ts.filter((t) => k(t) === 'blocked').length,
        resolved.filter((t) => ts.includes(t)).length, linked(r, prop(c.customers, 'projects')).length];
    }).filter(Boolean).sort((a, b) => b[2] - a[2]), 'No customers yet.'));
  // per project
  const projs = rows(app, c.projects).filter((p) => admin || linked(p, prop(c.projects, 'members')).includes(meRow?.id));
  box.append(table('📁 By project', ['Project', 'Progress', 'Open', 'Blocked', 'Overdue', 'Members'],
    projs.map((p) => {
      const ts = tickets.filter((t) => linked(t, T('project')).includes(p.id));
      const live = ts.filter((t) => k(t) !== 'cancelled'), done = live.filter((t) => k(t) === 'done');
      return [chip(p, '📁'), live.length ? Math.round((done.length / live.length) * 100) + '%' : '–', ts.filter((t) => OPEN(k(t))).length,
        ts.filter((t) => k(t) === 'blocked').length, ts.filter((t) => overdue.includes(t)).length, linked(p, prop(c.projects, 'members')).length];
    }), 'No projects yet.'));
  return box;
}

// Tickets created vs resolved per week, last 8 weeks (grouped bars, with hover and a table view).
function weeklyChart(tickets) {
  const weeks = [];
  const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - ((start.getDay() + 6) % 7)); // Monday
  for (let i = 7; i >= 0; i--) { const a = new Date(start.getTime() - i * 7 * DAY); weeks.push({ a: +a, b: +a + 7 * DAY, label: a.toLocaleDateString([], { day: 'numeric', month: 'short' }) }); }
  weeks.forEach((w) => { w.created = tickets.filter((t) => t.createdAt >= w.a && t.createdAt < w.b).length; w.resolved = tickets.filter((t) => t.resolvedAt >= w.a && t.resolvedAt < w.b).length; });
  const max = Math.max(1, ...weeks.flatMap((w) => [w.created, w.resolved]));
  const W = 640, H = 200, padL = 28, padB = 26, padT = 10, gw = (W - padL) / weeks.length, bw = Math.min(18, gw / 3);
  const y = (v) => H - padB - (v / max) * (H - padB - padT);
  const ticks = [...new Set([0, Math.ceil(max / 2), max])];
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'crm-chart', role: 'img', 'aria-label': 'Tickets created and resolved per week' });
  ticks.forEach((t) => { svg.append(el('line', { x1: padL, x2: W, y1: y(t), y2: y(t), class: 'grid' })); const tx = el('text', { x: padL - 6, y: y(t) + 4, 'text-anchor': 'end', class: 'axis' }); tx.textContent = t; svg.append(tx); });
  const tip = h('div', { class: 'crm-tip hidden' });
  // rounded top, square bottom on the baseline
  const bar = (x, v, cls) => { const top = y(v), bot = H - padB, r = Math.min(4, (bot - top) / 2, bw / 2); return el('path', { class: cls, d: v ? `M${x},${bot} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${bot} Z` : '' }); };
  weeks.forEach((w, i) => {
    const gx = padL + i * gw + gw / 2;
    svg.append(bar(gx - bw - 1, w.created, 's1'), bar(gx + 1, w.resolved, 's2'));
    const lb = el('text', { x: gx, y: H - 8, 'text-anchor': 'middle', class: 'axis' }); lb.textContent = w.label; svg.append(lb);
    const hit = el('rect', { x: padL + i * gw, y: 0, width: gw, height: H - padB, class: 'hit' });
    hit.addEventListener('mouseenter', (e) => { tip.innerHTML = `<b>Week of ${esc(w.label)}</b><br><i class="sw s1"></i> Created ${w.created}<br><i class="sw s2"></i> Resolved ${w.resolved}`; tip.classList.remove('hidden'); });
    hit.addEventListener('mousemove', (e) => { const r = svg.getBoundingClientRect(); tip.style.left = (e.clientX - r.left + 12) + 'px'; tip.style.top = (e.clientY - r.top - 10) + 'px'; });
    hit.addEventListener('mouseleave', () => tip.classList.add('hidden'));
    svg.append(hit);
  });
  const tbl = h('table', { class: 'crm-table hidden' }, h('thead', {}, h('tr', {}, h('th', {}, 'Week of'), h('th', { class: 'num' }, 'Created'), h('th', { class: 'num' }, 'Resolved'))),
    h('tbody', {}, ...weeks.map((w) => h('tr', {}, h('td', {}, w.label), h('td', { class: 'num' }, String(w.created)), h('td', { class: 'num' }, String(w.resolved))))));
  const toggle = h('button', { class: 'btn small-btn', onclick: () => { tbl.classList.toggle('hidden'); toggle.textContent = tbl.classList.contains('hidden') ? 'Show table' : 'Hide table'; } }, 'Show table');
  return h('div', { class: 'crm-section viz-root' },
    h('div', { class: 'crm-chart-head' }, h('h3', {}, '📈 Tickets per week'),
      h('div', { class: 'crm-legend' }, h('span', {}, h('i', { class: 'sw s1' }), 'Created'), h('span', {}, h('i', { class: 'sw s2' }), 'Resolved')), toggle),
    h('div', { class: 'crm-chart-wrap' }, svg, tip), tbl);
}
