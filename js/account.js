// Account area: the button at the bottom left of the sidebar and the Account window
// (profile, password, settings, connections).
import { h } from './util.js';
import { menu, modal, closeModal, toast, passwordField } from './ui.js';
import { SupabaseAdapter } from './store.js';
import { filesEnabled, workerFetch } from './files.js';
import { getIcalUrl } from './calsync.js';
import { crm, me, prop, isAdmin } from './crm.js';

const COLORS = ['#ef4444', '#f59e0b', '#10b981', '#0ea5e9', '#8b5cf6', '#ec4899', '#14b8a6'];
const signedIn = (app) => app.store.adapter instanceof SupabaseAdapter && app.store.adapter.signedIn;
const email = (app) => (signedIn(app) ? app.store.adapter.user.email : '');
export const displayName = (app) => app.prefs.displayName || (email(app) ? email(app).split('@')[0] : 'You');
const initials = (n) => n.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
const colorOf = (n) => { let x = 0; for (const ch of n) x = (x + ch.charCodeAt(0)) % COLORS.length; return COLORS[x]; };
const avatar = (n, cls = 'acct-av') => h('span', { class: cls, style: `background:${colorOf(n)}` }, initials(n));

function teamRow(app) { try { return crm(app) ? me(app) : null; } catch { return null; } }
function roleLabel(app) {
  const r = teamRow(app); if (!r) return signedIn(app) ? 'Member' : 'This browser only';
  return isAdmin(app) ? 'Admin' : 'Employee';
}

// called once after sign-in: pick up the name saved on the account (shared across devices)
export function initAccount(app) {
  const meta = signedIn(app) ? app.store.adapter.user.user_metadata || {} : {};
  if (meta.full_name && meta.full_name !== app.prefs.displayName) { app.prefs.displayName = meta.full_name; app.savePrefs(); }
  renderAccountButton(app);
}

export function renderAccountButton(app) {
  const box = document.getElementById('accountBox');
  if (!box) return;
  const n = displayName(app);
  box.innerHTML = '';
  box.classList.remove('hidden');
  const btn = h('button', { class: 'acct-btn', id: 'accountBtn', title: 'Account', onclick: (e) => openAccountMenu(app, e.currentTarget) },
    avatar(n), h('span', { class: 'acct-txt' }, h('b', {}, n), h('small', {}, email(app) || roleLabel(app))), h('span', { class: 'acct-more' }, '⋯'));
  box.append(btn);
}

function openAccountMenu(app, anchor) {
  const items = [
    { icon: '👤', label: 'Profile', action: () => openAccount(app, 'profile') },
    signedIn(app) ? { icon: '🔑', label: 'Change password', action: () => openAccount(app, 'password') } : null,
    { icon: '⚙️', label: 'Settings', action: () => openAccount(app, 'settings') },
    { icon: '🔌', label: 'Connections', action: () => openAccount(app, 'connections') },
    signedIn(app) ? { icon: '⎋', label: 'Sign out', action: async () => { await app.store.flush(); await app.store.adapter.signOut(); location.reload(); } } : null,
  ].filter(Boolean);
  menu.open(items, anchor, { width: 220 });
}

export function openAccount(app, tab = 'profile') {
  const tabs = [['profile', '👤 Profile'], ...(signedIn(app) ? [['password', '🔑 Password']] : []), ['settings', '⚙️ Settings'], ['connections', '🔌 Connections']];
  const pane = h('div', { class: 'acct-pane' });
  const nav = h('div', { class: 'acct-nav' });
  const show = (t) => {
    tab = t;
    nav.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.t === t));
    pane.innerHTML = '';
    pane.append(({ profile, password, settings, connections })[t](app, () => show(tab)));
  };
  tabs.forEach(([t, l]) => nav.append(h('button', { 'data-t': t, onclick: () => show(t) }, l)));
  modal('Account', h('div', { class: 'acct' }, nav, pane));
  show(tab);
}

function profile(app) {
  const n = displayName(app), r = teamRow(app);
  const c = r ? crm(app) : null, jp = c && prop(c.team, 'jobtitle');
  const name = h('input', { type: 'text', value: n, placeholder: 'Your name', autocomplete: 'name' });
  const job = h('input', { type: 'text', value: (jp && r.props?.[jp.id]) || '', placeholder: 'e.g. Sales engineer' });
  const save = h('button', { class: 'btn primary', onclick: async () => {
    const v = name.value.trim(); if (!v) { toast('Enter your name'); return; }
    save.disabled = true;
    app.prefs.displayName = v; app.savePrefs();
    if (r) { r.title = v; if (jp) r.props[jp.id] = job.value.trim(); app.store.touch(r.id); }
    if (signedIn(app)) { const { error } = await app.store.adapter.client.auth.updateUser({ data: { full_name: v } }); if (error) { toast(error.message); save.disabled = false; return; } }
    renderAccountButton(app); app.renderSidebar(); toast('Profile saved'); save.disabled = false;
    big.replaceWith(big = avatar(v, 'acct-av big')); nameEl.textContent = v;
  } }, 'Save');
  let big = avatar(n, 'acct-av big');
  const nameEl = h('div', { class: 'acct-name' }, n);
  return h('div', {},
    h('div', { class: 'acct-head' }, big, h('div', {}, nameEl, h('div', { class: 'muted' }, email(app) || 'Not signed in (pages are saved in this browser only)'),
      h('span', { class: 'acct-role' }, roleLabel(app)))),
    h('label', {}, 'Name'), name,
    r && jp ? h('div', {}, h('label', {}, 'Job title'), job) : null,
    h('p', { class: 'muted', style: 'font-size:12px' }, 'Your name shows on comments, meetings, presence and in the CRM team list.' + (r ? '' : ' Open the CRM once to join the team list.')),
    h('div', { class: 'btn-row' }, save));
}

function password(app) {
  const { input: a, wrap: aw } = passwordField('New password', 'new-password');
  const { input: b, wrap: bw } = passwordField('Repeat new password', 'new-password');
  const msg = h('p', { class: 'muted', style: 'font-size:12px' }, 'At least 8 characters. You stay signed in on this device.');
  const go = h('button', { class: 'btn primary', onclick: async () => {
    if (a.value.length < 8) { msg.textContent = 'Use at least 8 characters.'; return; }
    if (a.value !== b.value) { msg.textContent = 'The two passwords are different.'; return; }
    go.disabled = true;
    const { error } = await app.store.adapter.client.auth.updateUser({ password: a.value });
    go.disabled = false;
    if (error) { msg.textContent = error.message; return; }
    a.value = b.value = ''; msg.textContent = '✅ Password changed.'; toast('Password updated');
  } }, 'Change password');
  return h('div', {}, h('h3', {}, 'Change password'), h('div', { class: 'muted' }, 'Signed in as ' + email(app)), h('label', {}, 'New password'), aw, h('label', {}, 'Repeat it'), bw, msg, h('div', { class: 'btn-row' }, go));
}

function settings(app, redraw) {
  const theme = app.prefs.theme || 'system';
  const ws = h('input', { type: 'text', value: app.prefs.wsName || 'Hive' });
  return h('div', {},
    h('h3', {}, 'Appearance'),
    h('div', { class: 'btn-row' }, ...['light', 'dark', 'system'].map((t) => h('button', { class: 'btn' + (theme === t ? ' primary' : ''), onclick: () => { app.prefs.theme = t === 'system' ? '' : t; app.savePrefs(); app.applyTheme(); app.renderPage(); redraw(); } }, t[0].toUpperCase() + t.slice(1)))),
    h('h3', {}, 'Workspace name'),
    ws, h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => { app.prefs.wsName = ws.value.trim() || 'Hive'; app.savePrefs(); document.getElementById('wsName').textContent = app.prefs.wsName; document.title = app.prefs.wsName; toast('Saved'); } }, 'Save')),
    h('h3', {}, 'Storage, backups and import'),
    h('p', { class: 'muted' }, 'Where pages are kept, nightly backups, moving images to file storage, and importing from Notion.'),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => { closeModal(); app.openSettings(); } }, 'Open storage & backups'), h('button', { class: 'btn', onclick: () => { closeModal(); app.openImport(); } }, 'Import')));
}

function connections(app) {
  const list = h('div', { class: 'conn-list' });
  const row = (icon, name, desc, ok, actionLabel, action, id) => {
    const st = h('span', { class: 'conn-st ' + (ok === true ? 'on' : ok === false ? 'off' : 'wait') }, ok === true ? 'Connected' : ok === false ? 'Not connected' : 'Checking…');
    list.append(h('div', { class: 'conn', 'data-conn': id }, h('span', { class: 'conn-ic' }, icon), h('div', { class: 'conn-txt' }, h('b', {}, name), h('small', {}, desc)), st,
      action ? h('button', { class: 'btn small-btn', onclick: action }, actionLabel) : null));
    return st;
  };
  const toSettings = () => { closeModal(); app.openSettings(); };
  const si = signedIn(app);
  row('☁️', 'Team sync (Supabase)', si ? 'Pages are shared with your team.' : 'Pages are saved in this browser only.', si, si ? null : 'Set up', si ? null : toSettings, 'supabase');
  row('🗂️', 'File storage (Cloudflare R2)', 'Images and attached files.', filesEnabled(), filesEnabled() ? null : 'How', filesEnabled() ? null : toSettings, 'files');
  row('📅', 'Google Calendar → Hive', getIcalUrl() ? 'Your Google events show on the Hive calendar.' : 'Show your Google events on the Hive calendar.', !!getIcalUrl(), getIcalUrl() ? 'Change' : 'Connect', toSettings, 'gcal');
  if (si && filesEnabled()) {
    const cal = row('🔗', 'Hive → Google Calendar', 'Subscribe to the team calendar link in Google.', null, 'Get link', toSettings, 'feed');
    workerFetch('/calendar/link').then(() => { cal.className = 'conn-st on'; cal.textContent = 'Ready'; }).catch(() => { cal.className = 'conn-st off'; cal.textContent = 'Not set up'; });
    row('✉️', 'Email notifications (Brevo)', 'Reminders, meetings and @mentions by email to ' + email(app) + '.', true, 'Send test', async (e) => {
      e.target.disabled = true; try { const r = await workerFetch('/notify/test', { method: 'POST' }); toast('Test email sent to ' + r.to); } catch (err) { toast('Email not working yet: ' + err.message); } e.target.disabled = false;
    }, 'email');
    row('✨', 'AI assistant (Claude)', 'Ask, summarise and write inside pages.', true, null, null, 'ai');
  }
  const cc = row('⌨️', 'Claude Code', 'Let Claude Code read and update your documents and tickets.', null, 'Set up', () => claudeCodeSetup(app), 'claudecode');
  cc.className = 'conn-st wait'; cc.textContent = 'On your computer';
  return h('div', {}, h('h3', {}, 'Connected services'), list);
}

// How to connect Claude Code to Hive (mcp/hive-mcp.mjs runs on the person's own computer).
function claudeCodeSetup(app) {
  const mail = email(app) || 'you@company.com';
  const cmd = `git clone https://gitlab.com/arsa-energy-group/hive.git && cd hive/mcp && npm install
claude mcp add hive --scope user -e HIVE_EMAIL=${mail} -e HIVE_PASSWORD='your Hive password' -- node "$(pwd)/hive-mcp.mjs"`;
  const pre = h('pre', { class: 'cc-cmd' }, cmd);
  modal('Connect Claude Code', h('div', {},
    h('p', {}, 'Claude Code can then search and write Hive documents, list your projects, and create or update tickets (status, comments, time spent), with your own sign-in and permissions.'),
    h('p', {}, h('b', {}, '1. '), 'In a terminal on your computer (needs Node.js 20+ and Claude Code):'), pre,
    h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => navigator.clipboard.writeText(cmd).then(() => toast('Copied')) }, 'Copy commands')),
    h('p', {}, h('b', {}, '2. '), 'Restart Claude Code and ask: “Show my open Hive tickets”.'),
    h('p', { class: 'muted-note' }, 'Your password stays in your local Claude Code settings. Never paste it in a chat or commit it.')));
}
