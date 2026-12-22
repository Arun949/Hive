// CRM: Team, Customers, Projects and Tickets, built on linked databases.
// The four databases live under one hidden "CRM" home page. Their properties carry a `key`
// so the app can find them even after someone renames a column.
import { uid } from './store.js';
import { h, esc, tagStyle, fmtDate } from './util.js';
import { modal, closeModal, toast } from './ui.js';
import { DatabaseView, setRelation, getVal, displayText } from './database.js';
import { appHead, btn, kpi, panel, pill, prio, avatar, field, select, chooser, greeting, segmented } from './appui.js';

export const TICKET_STATUS = [['todo', 'To do', 'gray'], ['progress', 'In progress', 'blue'], ['waiting', 'Waiting', 'yellow'], ['blocked', 'Blocked', 'red'], ['cancelled', 'Cancelled', 'brown'], ['done', 'Done', 'green']];
const PRIORITY = [['low', 'Low', 'gray'], ['medium', 'Medium', 'blue'], ['high', 'High', 'orange'], ['urgent', 'Urgent', 'red']];
const PROJECT_STATUS = [['planning', 'Planning', 'gray'], ['active', 'Active', 'blue'], ['hold', 'On hold', 'yellow'], ['done', 'Done', 'green']];
const CUSTOMER_STATUS = [['lead', 'Lead', 'yellow'], ['active', 'Active', 'green'], ['past', 'Past', 'gray']];
export const opts = (list) => list.map(([key, name, color]) => ({ id: uid(), key, name, color }));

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
export const rows = (app, db) => app.store.children(db.id).filter((r) => !app.store.isTrashed(r));
export const linked = (row, p) => (p && getVal(row, p)) || [];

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

export function newTicketDialog(app, { project = null, customer = null, status: st0 = null } = {}) {
  const c = crm(app, true); ensureMe(app);
  const meRow = me(app, c);
  const title = h('input', { class: 'big', placeholder: 'Ticket title, e.g. "Send the quote to Solar Vendée"' });
  const desc = h('textarea', { class: 'desc', rows: 3, placeholder: 'Add details, steps or links (optional)' });
  const opts = (list, none) => [['', none], ...list.map((r) => [r.id, r.title || 'Untitled'])];
  const myProjects = rows(app, c.projects).filter((p) => isAdmin(app) || linked(p, prop(c.projects, 'members')).includes(meRow?.id));
  const pSel = select(opts(myProjects, 'No project'), project || (myProjects.length === 1 ? myProjects[0].id : ''));
  const aSel = select(opts(rows(app, c.team), 'Unassigned'), meRow?.id || '');
  const cSel = select(opts(rows(app, c.customers), 'No customer'), customer || '');
  const priority = prop(c.tickets, 'priority'), status = prop(c.tickets, 'status');
  const TONES = { low: 'slate', medium: 'blue', high: 'amber', urgent: 'red', todo: 'neutral', progress: 'blue', waiting: 'amber', blocked: 'red', cancelled: 'slate', done: 'green' };
  const pr = chooser(priority.options.map((o) => [o.id, o.name, TONES[o.key]]), optId(priority, 'medium'));
  const st = chooser(status.options.filter((o) => ['todo', 'progress', 'waiting', 'blocked'].includes(o.key)).map((o) => [o.id, o.name, TONES[o.key]]), optId(status, st0 && st0 !== 'done' && st0 !== 'cancelled' ? st0 : 'todo'));
  const due = h('input', { class: 'finput', type: 'date' });
  // when a project is chosen, offer its customer
  pSel.addEventListener('change', () => { const pj = app.store.get(pSel.value); const cs = pj ? linked(pj, prop(c.projects, 'customers')) : []; if (cs.length && !cSel.value) cSel.value = cs[0]; });
  const save = () => {
    if (!title.value.trim()) { title.focus(); title.classList.add('shake'); setTimeout(() => title.classList.remove('shake'), 400); return; }
    const num = Math.max(0, ...rows(app, c.tickets).map((x) => x.num || 0)) + 1;
    const t = app.store.create({ parentId: c.tickets.id, num, title: title.value.trim(), icon: '🎫', createdBy: app.store.userName || '',
      props: { [status.id]: st.value, [priority.id]: pr.value, [prop(c.tickets, 'due').id]: due.value },
      blocks: desc.value.trim() ? desc.value.trim().split('\n').map((l) => ({ id: uid(), type: 'p', html: esc(l) })) : [] });
    if (pSel.value) setRelation(t, prop(c.tickets, 'project'), [pSel.value]);
    if (aSel.value) setRelation(t, prop(c.tickets, 'assignee'), [aSel.value]);
    if (cSel.value) setRelation(t, prop(c.tickets, 'customer'), [cSel.value]);
    closeModal(); toast('Ticket created'); app.onLocalEdit?.(t.id); app.renderPage(); app.renderSidebar();
  };
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  modal('New ticket', h('div', { class: 'aform' }, title, desc,
    h('div', { class: 'fgrid' },
      field('Project', pSel), field('Assign to', aSel),
      field('Customer', cSel), field('Due date', due),
      h('div', { class: 'ffield wide' }, h('span', { class: 'ff-l' }, 'Priority'), pr),
      h('div', { class: 'ffield wide' }, h('span', { class: 'ff-l' }, 'Status'), st)),
    h('div', { class: 'aform-foot' }, h('span', { class: 'hint' }, 'Press Enter in the title to create'), btn('Cancel', closeModal, 'ghost'), btn('Create ticket', save, 'primary'))));
  setTimeout(() => title.focus(), 0);
}

export function newProjectDialog(app) {
  if (!isAdmin(app)) return toast('Only admins can create projects');
  const c = crm(app, true);
  const name = h('input', { class: 'big', placeholder: 'Project name' });
  const desc = h('textarea', { class: 'desc', rows: 2, placeholder: 'What is this project about? (optional)' });
  const start = h('input', { class: 'finput', type: 'date', value: new Date().toISOString().slice(0, 10) });
  const due = h('input', { class: 'finput', type: 'date' });
  const pick = (list, empty) => list.length ? h('div', { class: 'checks' }, ...list.map((r) => h('label', {}, h('input', { type: 'checkbox', value: r.id }), r.title || 'Untitled'))) : h('div', { class: 'ff-h' }, empty);
  const members = pick(rows(app, c.team), 'No team members yet.'), custs = pick(rows(app, c.customers), 'No customers yet. Add one from the CRM page.');
  const save = () => {
    if (!name.value.trim()) { name.focus(); return; }
    const st = prop(c.projects, 'status');
    const p = app.store.create({ parentId: c.projects.id, title: name.value.trim(), icon: '📁', createdBy: app.store.userName || '',
      props: { [st.id]: optId(st, 'active'), [prop(c.projects, 'due').id]: due.value, [prop(c.projects, 'description').id]: desc.value.trim(), [prop(c.projects, 'start').id]: start.value } });
    const ids = (box) => [...box.querySelectorAll?.('input:checked') || []].map((i) => i.value);
    setRelation(p, prop(c.projects, 'members'), ids(members));
    setRelation(p, prop(c.projects, 'customers'), ids(custs));
    closeModal(); app.go(p.id);
  };
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  modal('New project', h('div', { class: 'aform' }, name, desc,
    h('div', { class: 'fgrid' }, field('Start date', start), field('Due date', due),
      h('div', { class: 'ffield wide' }, h('span', { class: 'ff-l' }, 'Team members'), members),
      h('div', { class: 'ffield wide' }, h('span', { class: 'ff-l' }, 'Customers'), custs)),
    h('div', { class: 'aform-foot' }, h('span', { class: 'hint' }), btn('Cancel', closeModal, 'ghost'), btn('Create project', save, 'primary'))));
  setTimeout(() => name.focus(), 0);
}

function quickAdd(app, db, label) {
  const name = h('input', { class: 'big', placeholder: label + ' name' });
  const extra = db.crm === 'customers' ? ['company', 'email', 'phone', 'city'].map((k) => [k, h('input', { class: 'finput', type: k === 'email' ? 'email' : 'text' })]) : [];
  const save = () => {
    if (!name.value.trim()) return name.focus();
    const props = {};
    extra.forEach(([k, el]) => { const p = prop(db, k); if (p && el.value.trim()) props[p.id] = el.value.trim(); });
    if (db.crm === 'customers') { const s0 = prop(db, 'status'); if (s0) props[s0.id] = optId(s0, 'active'); }
    const r = app.store.create({ parentId: db.id, title: name.value.trim(), icon: db.crm === 'customers' ? '🤝' : '', props, createdBy: app.store.userName || '' });
    closeModal(); app.go(r.id);
  };
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  const L = { company: 'Company', email: 'Email', phone: 'Phone', city: 'City' };
  modal('New ' + label.toLowerCase(), h('div', { class: 'aform' }, name,
    extra.length ? h('div', { class: 'fgrid' }, ...extra.map(([k, el]) => field(L[k], el))) : null,
    h('div', { class: 'aform-foot' }, h('span', { class: 'hint' }), btn('Cancel', closeModal, 'ghost'), btn('Create', save, 'primary'))));
  setTimeout(() => name.focus(), 0);
}

/* ---------- CRM home ---------- */
const today = () => new Date().toISOString().slice(0, 10);
function ticketRow(app, c, t) {
  const st = prop(c.tickets, 'status'), pr = prop(c.tickets, 'priority'), due = prop(c.tickets, 'due');
  const k = optKey(t, st), o = st.options.find((x) => x.key === k);
  const proj = linked(t, prop(c.tickets, 'project')).map((id) => app.store.get(id)?.title).filter(Boolean).join(', ');
  const who = linked(t, prop(c.tickets, 'assignee')).map((id) => app.store.get(id)?.title).filter(Boolean);
  const d = t.props?.[due?.id], late = d && OPEN(k) && d < today();
  return h('a', { class: 'arow', href: '#/' + t.id }, pill(o?.name || 'To do', k || 'todo'),
    h('span', { class: 'ar-t' }, t.title || 'Untitled ticket'),
    proj ? h('span', { class: 'ar-m' }, proj) : null, prio(optKey(t, pr)),
    d ? h('span', { class: 'ar-m' + (late ? ' late' : '') }, (late ? 'Overdue · ' : '') + fmtDate(d)) : null,
    who.length ? h('span', { class: 'avs' }, ...who.slice(0, 3).map((n) => avatar(n))) : null);
}
export function crmHome(app) {
  const c = crm(app, true); ensureMe(app);
  const admin = isAdmin(app), meRow = me(app, c);
  const st = prop(c.tickets, 'status'), asg = prop(c.tickets, 'assignee'), due = prop(c.tickets, 'due');
  const allT = rows(app, c.tickets);
  const visible = admin ? allT : allT.filter((t) => linked(t, asg).includes(meRow?.id) || linked(t, prop(c.tickets, 'project')).some((id) => linked(app.store.get(id) || {}, prop(c.projects, 'members')).includes(meRow?.id)));
  const mine = allT.filter((t) => linked(t, asg).includes(meRow?.id) && OPEN(optKey(t, st)));
  const projects = rows(app, c.projects).filter((p) => admin || linked(p, prop(c.projects, 'members')).includes(meRow?.id));
  const k = (t) => optKey(t, st);
  const weekAgo = Date.now() - 7 * 864e5;
  const name = (meRow?.title || app.prefs.displayName || (app.store.userName || 'there').split('@')[0]).split(' ')[0];
  const box = h('div', { class: 'crm-app' });
  box.append(appHead('CRM', [greeting() + ', ' + name, h('span', { class: 'role-badge ' + (admin ? 't-violet' : 't-blue') }, admin ? 'Admin' : 'Employee')], [
    btn('📊 Stats', () => app.go(statsPage(app).id)),
    admin ? btn('New customer', () => import('./crmviews.js').then((m) => m.customerDialog(app))) : null,
    admin ? btn('New project', () => newProjectDialog(app)) : null,
    btn('＋ New ticket', () => newTicketDialog(app), 'primary')]));
  const open = (t) => app.go(c.tickets.id);
  box.append(h('div', { class: 'kpis' },
    kpi('Assigned to me', mine.length, 'violet', mine.filter((t) => t.props?.[due?.id] && t.props[due.id] < today()).length ? mine.filter((t) => t.props?.[due?.id] && t.props[due.id] < today()).length + ' overdue' : 'open tickets'),
    kpi('In progress', visible.filter((t) => k(t) === 'progress').length, 'blue', '', open),
    kpi('Waiting', visible.filter((t) => k(t) === 'waiting').length, 'amber', '', open),
    kpi('Blocked', visible.filter((t) => k(t) === 'blocked').length, 'red', '', open),
    kpi('Done this week', visible.filter((t) => k(t) === 'done' && (t.resolvedAt || 0) > weekAgo).length, 'green', visible.filter((t) => k(t) === 'done').length + ' done in total')));
  // left: my tickets + latest activity; right: projects
  const byDue = (a, b) => String(a.props?.[due?.id] || '9999').localeCompare(String(b.props?.[due?.id] || '9999'));
  const left = h('div', {},
    panel('My tickets', mine.sort(byDue).slice(0, 10).map((t) => ticketRow(app, c, t)), { empty: 'Nothing assigned to you right now.', actions: [btn('＋ New', () => newTicketDialog(app), 'sm')] }),
    panel('Recently updated', visible.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 6).map((t) => ticketRow(app, c, t)), { empty: 'No tickets yet. Create the first one.', actions: [h('a', { class: 'abtn sm ghost', href: '#/' + c.tickets.id }, 'All tickets →')] }));
  const cards = projects.map((p) => {
    const ts = linked(p, prop(c.projects, 'tickets')).map((id) => app.store.get(id)).filter((t) => t && !app.store.isTrashed(t));
    const done = ts.filter((t) => k(t) === 'done').length, live = ts.filter((t) => k(t) !== 'cancelled').length;
    const pct = live ? Math.round((done / live) * 100) : 0, blocked = ts.filter((t) => k(t) === 'blocked').length;
    const pst = prop(c.projects, 'status'), po = pst.options.find((o) => o.id === p.props?.[pst.id]);
    const people = linked(p, prop(c.projects, 'members')).map((id) => app.store.get(id)?.title).filter(Boolean);
    return h('a', { class: 'pcard', href: '#/' + p.id },
      h('div', { class: 'pcard-top' }, h('b', {}, p.title || 'Untitled'), po ? pill(po.name, po.key) : null),
      h('div', { class: 'pbar' }, h('span', { style: `width:${pct}%` })),
      h('div', { class: 'pcard-m' }, h('span', {}, `${pct}% · ${done}/${live} done` + (blocked ? ` · ${blocked} blocked` : '')), h('span', { class: 'avs' }, ...people.slice(0, 4).map((n) => avatar(n, 20)))));
  });
  const right = h('div', {}, panel(admin ? 'Projects' : 'My projects', cards, { empty: admin ? 'No projects yet. Create one and add your team.' : 'You are not in a project yet. An admin can add you.', actions: [admin ? btn('＋ New', () => newProjectDialog(app), 'sm') : null] }));
  box.append(h('div', { class: 'agrid' }, left, right));
  const count = (d) => rows(app, d).length;
  box.append(h('div', { class: 'app-section-t' }, 'Browse'), h('div', { class: 'tiles' },
    ...[[c.tickets, '🎫'], [c.projects, '📁'], [c.customers, '🤝'], ...(admin ? [[c.team, '👥']] : [])].map(([d, i]) => h('a', { class: 'tile', href: '#/' + d.id }, h('span', { class: 'tile-i' }, i), d.title, h('b', {}, String(count(d)))))));
  return box;
}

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
  if (!c) { el.append(h('div', { class: 'tree-empty' }, 'Open the CRM to get started')); return; }
  const cur = app.store.get(app.current);
  const curDb = cur && (cur.kind === 'db' ? cur.crm : crmDbOf(app, cur));
  const contacts = app.store.live().find((p) => p.crm === 'contacts' && p.kind === 'db' && !app.store.isTrashed(p));
  const item = (icon, label, on, go) => h('div', { class: 'tree-row nav' + (on ? ' active' : ''), onclick: go }, h('span', { class: 'ti' }, icon), h('span', { class: 'tt' }, label));
  const group = (label, ...items) => h('div', { class: 'sb-section' }, label ? h('div', { class: 'sb-label' }, label) : null, ...items.filter(Boolean));
  const openContacts = () => { if (!contacts) { import('./crmviews.js').then((m) => { m.upgradeCrm(app); const d = m.contactsDb(app); if (d) app.go(d.id); }); } else app.go(contacts.id); };
  el.append(...[
    group(null, item('🏠', 'Dashboard', cur?.crm === 'home', () => app.go(c.home.id))),
    group('Customer relations', item('🤝', 'Customers', curDb === 'customers', () => app.go(c.customers.id)),
      contacts || admin ? item('👤', 'Contacts', curDb === 'contacts', openContacts) : null),
    group('Activity', item('📁', admin ? 'Projects' : 'My projects', curDb === 'projects', () => app.go(c.projects.id)),
      item('🎫', 'Tickets', curDb === 'tickets', () => app.go(c.tickets.id)),
      item('📊', 'Statistics', cur?.crm === 'stats', () => app.go(statsPage(app).id))),
    admin ? group('Admin', item('👥', 'Team', curDb === 'team', () => app.go(c.team.id))) : null].filter(Boolean));
  const meRow = me(app, c);
  const projects = rows(app, c.projects).filter((p) => admin || linked(p, prop(c.projects, 'members')).includes(meRow?.id))
    .filter((p) => optKey(p, prop(c.projects, 'status')) !== 'done').slice(0, 8);
  if (projects.length) el.append(group('Open projects', ...projects.map((r) => item(r.icon || '📁', r.title || 'Untitled', r.id === app.current, () => app.go(r.id)))));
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
  const box = h('div', { class: 'crm-app crm-statspage' });
  const period = app.prefs.statsPeriod ?? 30;
  const since = period ? Date.now() - period * DAY : 0;
  const ctl = segmented([[7, '7 days'], [30, '30 days'], [90, '90 days'], [0, 'All time']], period, (d) => { app.prefs.statsPeriod = d; app.savePrefs(); app.renderPage(); });
  box.append(appHead('Stats', admin ? 'How the whole team is doing: tickets created and resolved, by person, customer and project.' : 'Your tickets and your projects.', [ctl, btn('← CRM', () => app.go(c.home.id), 'ghost')]));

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
  const pl = period ? 'last ' + period + ' days' : 'all time';
  box.append(h('div', { class: 'kpis' },
    kpi('Created', created.length, 'blue', pl), kpi('Resolved', resolved.length, 'green', pl), kpi('Open now', open.length, 'neutral'),
    kpi('Blocked now', open.filter((t) => k(t) === 'blocked').length, 'red'), kpi('Overdue', overdue.length, 'amber'), kpi('Avg. time to resolve', fmtDur(avg(resolved)), 'violet', pl)));

  box.append(weeklyChart(tickets));

  const table = (title, head, data, empty) => {
    const s = h('section', { class: 'apanel crm-section' }, h('div', { class: 'apanel-h' }, h('h2', {}, title)));
    if (!data.length) { s.append(h('div', { class: 'aempty' }, empty)); return s; }
    s.append(h('div', { class: 'tblk-wrap' }, h('table', { class: 'crm-table' },
      h('thead', {}, h('tr', {}, ...head.map((x, i) => h('th', { class: i ? 'num' : '' }, x)))),
      h('tbody', {}, ...data.map((r) => h('tr', {}, ...r.map((x, i) => h('td', { class: i ? 'num' : '' }, typeof x === 'number' ? String(x) : x))))))));
    return s;
  };
  // per employee
  const people = admin ? team : team.filter((r) => r.id === meRow?.id);
  box.append(table('By employee', ['Employee', 'Created', 'Resolved', 'Open', 'Blocked', 'Overdue', 'Avg. resolve'],
    people.map((r) => {
      const em = emailOf(r);
      const asg = tickets.filter((t) => linked(t, T('assignee')).includes(r.id));
      const res = resolved.filter((t) => linked(t, T('assignee')).includes(r.id) || (em && String(t.resolvedBy || '').toLowerCase() === em && !linked(t, T('assignee')).length));
      return [h('a', { class: 'pcell', href: '#/' + r.id }, avatar(r.title), r.title || 'Untitled'), created.filter((t) => em && String(t.createdBy || '').toLowerCase() === em).length, res.length, asg.filter((t) => OPEN(k(t))).length,
        asg.filter((t) => k(t) === 'blocked').length, asg.filter((t) => overdue.includes(t)).length, fmtDur(avg(res))];
    }).sort((a, b) => b[2] - a[2]), 'No team members yet.'));
  // per customer
  box.append(table('By customer', ['Customer', 'Tickets', 'Open', 'Blocked', 'Resolved', 'Projects'],
    rows(app, c.customers).map((r) => {
      const ts = tickets.filter((t) => linked(t, T('customer')).includes(r.id));
      if (!admin && !ts.length) return null;
      return [h('a', { class: 'pcell', href: '#/' + r.id }, r.title || 'Untitled'), ts.filter((t) => (t.createdAt || 0) >= since).length, ts.filter((t) => OPEN(k(t))).length, ts.filter((t) => k(t) === 'blocked').length,
        resolved.filter((t) => ts.includes(t)).length, linked(r, prop(c.customers, 'projects')).length];
    }).filter(Boolean).sort((a, b) => b[2] - a[2]), 'No customers yet.'));
  // per project
  const projs = rows(app, c.projects).filter((p) => admin || linked(p, prop(c.projects, 'members')).includes(meRow?.id));
  box.append(table('By project', ['Project', 'Progress', 'Open', 'Blocked', 'Overdue', 'Members'],
    projs.map((p) => {
      const ts = tickets.filter((t) => linked(t, T('project')).includes(p.id));
      const live = ts.filter((t) => k(t) !== 'cancelled'), done = live.filter((t) => k(t) === 'done');
      return [h('a', { class: 'pcell', href: '#/' + p.id }, p.title || 'Untitled'), live.length ? Math.round((done.length / live.length) * 100) + '%' : '–', ts.filter((t) => OPEN(k(t))).length,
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
  return h('section', { class: 'apanel crm-section viz-root' },
    h('div', { class: 'apanel-h crm-chart-head' }, h('h2', {}, 'Tickets per week'),
      h('div', { class: 'crm-legend' }, h('span', {}, h('i', { class: 'sw s1' }), 'Created'), h('span', {}, h('i', { class: 'sw s2' }), 'Resolved')), toggle),
    h('div', { class: 'crm-chart-wrap' }, svg, tip), tbl);
}
