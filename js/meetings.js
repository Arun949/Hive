// Meetings: scheduling (a "Meetings" database), calendar links, in-app video calls with chat and automatic notes.
import { uid, defaultDb } from './store.js';
import { h, esc, textOf, fmtDate } from './util.js';
import { modal, closeModal, toast } from './ui.js';
import { SupabaseAdapter } from './store.js';
import { crm, isAdmin, prop as crmProp } from './crm.js';

/* ---------------- Meetings database ---------------- */
export function meetingsDb(app, create = true) {
  const s = app.store;
  let db = s.live().find((p) => p.kind === 'db' && p.meetings);
  if (db || !create) return db;
  const P = (name, type, extra = {}) => ({ id: uid(), name, type, ...extra });
  const date = P('Date', 'date'), time = P('Time', 'text'), dur = P('Duration (min)', 'number'), who = P('Attendees', 'text');
  const status = P('Status', 'select', { options: [
    { id: uid(), name: 'Scheduled', color: 'blue' }, { id: uid(), name: 'Done', color: 'green' }, { id: uid(), name: 'Cancelled', color: 'gray' }] });
  db = s.create({ title: 'Meetings', icon: '📅', kind: 'db', meetings: true, db: {
    props: [{ id: 'title', name: 'Meeting', type: 'title' }, date, time, dur, who, status],
    views: [
      { id: uid(), name: 'Calendar', type: 'calendar', dateProp: date.id, sort: null, filters: [] },
      { id: uid(), name: 'All meetings', type: 'table', sort: { prop: date.id, dir: 'desc' }, filters: [] },
      { id: uid(), name: 'By status', type: 'board', groupBy: status.id, sort: null, filters: [] },
    ] } });
  return db;
}
// "Type" (Meeting / Reminder) was added later: make sure older Meetings databases have it.
export function ensureTypeProp(app) {
  const db = meetingsDb(app, false);
  if (!db || db.db.props.some((p) => p.name === 'Type')) return db;
  db.db.props.push({ id: uid(), name: 'Type', type: 'select', options: [{ id: uid(), name: 'Meeting', color: 'blue' }, { id: uid(), name: 'Reminder', color: 'orange' }] });
  app.store.touch(db.id);
  return db;
}
export function isReminder(app, row) {
  const db = row && app.store.get(row.parentId);
  const pid = db?.db && propId(db, 'Type');
  const v = pid && row.props?.[pid];
  return !!(v && db.db.props.find((p) => p.id === pid)?.options?.find((o) => o.id === v)?.name === 'Reminder');
}
const propId = (db, name) => db.db.props.find((p) => p.name === name)?.id;
const optId = (db, prop, name) => db.db.props.find((p) => p.name === prop)?.options?.find((o) => o.name === name)?.id;

export function isMeeting(app, page) {
  const par = page?.parentId && app.store.get(page.parentId);
  return !!(par && par.meetings);
}
export function meetingInfo(app, row) {
  const db = app.store.get(row.parentId);
  const g = (n) => row.props?.[propId(db, n)];
  const date = g('Date') || '', time = (g('Time') || '').trim(), duration = +g('Duration (min)') || 30;
  let start = null;
  if (date) {
    const m = time.match(/^(\d{1,2})[:h.](\d{2})/);
    start = new Date(`${date}T${m ? m[1].padStart(2, '0') + ':' + m[2] : '09:00'}:00`);
    if (isNaN(start)) start = null;
  }
  const statusName = db.db.props.find((p) => p.name === 'Status')?.options?.find((o) => o.id === g('Status'))?.name || '';
  return { date, time, allDay: !time, reminder: isReminder(app, row), duration, start, end: start && new Date(start.getTime() + duration * 60000), attendees: g('Attendees') || '', status: statusName };
}
export function upcoming(app, n = 4) {
  const db = meetingsDb(app, false);
  if (!db) return [];
  const now = Date.now() - 60 * 60000;
  return app.store.children(db.id).map((r) => ({ r, i: meetingInfo(app, r) }))
    .filter((x) => x.i.start && (x.i.reminder ? x.i.start.getTime() + (x.i.allDay ? 86400000 : 3600000) : x.i.end.getTime()) > now && x.i.status !== 'Cancelled' && x.i.status !== 'Done')
    .sort((a, b) => a.i.start - b.i.start).slice(0, n);
}
const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const utcStamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
export const joinLink = (id) => location.origin + location.pathname + '#/call/' + id;

function createMeeting(app, { title, date, time, duration, attendees, agenda, standup = false, id, series, createdBy }) {
  const db = meetingsDb(app);
  ensureTypeProp(app);
  const props = { [propId(db, 'Date')]: date, [propId(db, 'Time')]: time, [propId(db, 'Duration (min)')]: duration, [propId(db, 'Attendees')]: attendees, [propId(db, 'Status')]: optId(db, 'Status', 'Scheduled'), [propId(db, 'Type')]: optId(db, 'Type', 'Meeting') };
  const blocks = [];
  const items = (agenda || '').split('\n').map((s) => s.trim()).filter(Boolean);
  if (standup) {
    if (items.length) { blocks.push({ id: uid(), type: 'h2', html: 'Agenda' }); items.forEach((a) => blocks.push({ id: uid(), type: 'bullet', html: esc(a) })); }
    blocks.push({ id: uid(), type: 'h2', html: 'Stand-up notes' });
    const people = attendeeNames(app, attendees);
    (people.length ? people : ['Everyone']).forEach((n) => blocks.push({ id: uid(), type: 'h3', html: esc(n) },
      { id: uid(), type: 'bullet', html: '<b>Yesterday:</b> ' }, { id: uid(), type: 'bullet', html: '<b>Today:</b> ' }, { id: uid(), type: 'bullet', html: '<b>Blockers:</b> ' }));
    blocks.push({ id: uid(), type: 'h2', html: 'Action items' }, { id: uid(), type: 'todo', html: '', checked: false });
  } else {
    blocks.push({ id: uid(), type: 'h2', html: 'Agenda' });
    (items.length ? items : ['']).forEach((a) => blocks.push({ id: uid(), type: 'bullet', html: esc(a) }));
    blocks.push({ id: uid(), type: 'h2', html: 'Notes' }, { id: uid(), type: 'p', html: '' });
  }
  return app.store.create({ ...(id ? { id } : {}), ...(series ? { series } : {}), parentId: db.id, title: title || 'Meeting', icon: standup ? '🧍' : '🎥', props, blocks, createdBy: createdBy ?? (app.store.userName || '') });
}

/* ---------------- Who may schedule, team picker, repeating meetings ---------------- */
// Admins schedule meetings for the team. An admin can switch this to "everyone" (stored on the Meetings database).
export function canSchedule(app) {
  const c = crm(app); if (!c) return true; // no CRM / roles yet
  return isAdmin(app) || meetingsDb(app, false)?.scheduleBy === 'everyone';
}
function teamPeople(app) {
  const c = crm(app); if (!c) return [];
  const em = crmProp(c.team, 'email');
  return app.store.children(c.team.id).filter((r) => !app.store.isTrashed(r)).map((r) => ({ name: r.title || 'Untitled', email: String(r.props?.[em?.id] || '').trim() }));
}
export function attendeeNames(app, attendees) {
  const team = teamPeople(app);
  return String(attendees || '').split(/[,;]+/).map((x) => x.trim()).filter(Boolean).map((x) => team.find((t) => t.email && t.email.toLowerCase() === x.toLowerCase())?.name || x);
}
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const REPEATS = [['none', 'Does not repeat'], ['weekdays', 'Every weekday (Mon–Fri)'], ['daily', 'Every day'], ['weekly', 'Every week'], ['biweekly', 'Every 2 weeks']];
export function repeatLabel(sr) {
  const t = sr.time ? ' at ' + sr.time : '';
  const wd = DAY_NAMES[new Date(sr.start + 'T00:00').getDay()];
  return ({ weekdays: 'Every weekday', daily: 'Every day', weekly: 'Every ' + wd, biweekly: 'Every other ' + wd })[sr.repeat] + t + (sr.until ? ' until ' + fmtDate(sr.until) : '');
}
const AHEAD_DAYS = 14;
function occurs(sr, d) {
  const ds = isoDate(d);
  if (ds < sr.start || (sr.until && ds > sr.until) || (sr.skip || []).includes(ds)) return false;
  const dow = d.getDay(), days = Math.round((new Date(ds + 'T00:00') - new Date(sr.start + 'T00:00')) / 864e5);
  if (sr.repeat === 'daily') return true;
  if (sr.repeat === 'weekdays') return dow >= 1 && dow <= 5;
  if (sr.repeat === 'weekly') return days % 7 === 0;
  if (sr.repeat === 'biweekly') return days % 14 === 0;
  return false;
}
// Repeating meetings are kept as a rule on the Meetings database; each occurrence for the next two weeks is a normal
// meeting page (so calendar, email reminders and the calendar feed work unchanged). Ids are fixed per day, so two
// browsers creating the same occurrence at once end up with one page.
export function fillSeries(app) {
  const db = meetingsDb(app, false); if (!db?.series?.length) return 0;
  let made = 0;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  for (const sr of db.series) {
    if (sr.stopped) continue;
    for (let i = 0; i <= AHEAD_DAYS; i++) {
      const d = new Date(today.getTime() + i * 864e5);
      if (!occurs(sr, d)) continue;
      const id = 'ms' + sr.id + isoDate(d).replace(/-/g, '');
      if (app.store.get(id)) continue;
      createMeeting(app, { ...sr, date: isoDate(d), id, series: sr.id, createdBy: sr.createdBy });
      made++;
    }
  }
  return made;
}
export function seriesOf(app, row) { return row?.series ? (meetingsDb(app, false)?.series || []).find((x) => x.id === row.series) : null; }
export function stopSeries(app, sr) {
  const db = meetingsDb(app, false); if (!db) return;
  sr.stopped = true; sr.until = isoDate(new Date());
  app.store.touch(db.id);
  // remove future occurrences that nobody has written in yet
  const today = isoDate(new Date());
  app.store.children(db.id).filter((r) => r.series === sr.id && !app.store.isTrashed(r) && meetingInfo(app, r).date > today && !r.comments?.length && (r.updatedAt || 0) - (r.createdAt || 0) < 5000).forEach((r) => app.store.trash?.(r.id));
}
function teamPicker(app, input) {
  const team = teamPeople(app).filter((t) => t.email);
  if (!team.length) return null;
  const sel = () => new Set(input.value.split(/[,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean));
  const box = h('div', { class: 'team-pick' });
  const draw = () => {
    const s0 = sel(); box.innerHTML = '';
    box.append(h('button', { type: 'button', class: 'tp-chip tp-all', onclick: () => { const others = input.value.split(/[,;]+/).map((x) => x.trim()).filter((x) => x && !team.some((t) => t.email.toLowerCase() === x.toLowerCase())); input.value = [...team.map((t) => t.email), ...others].join(', '); draw(); } }, 'Whole team'));
    team.forEach((t) => box.append(h('button', { type: 'button', class: 'tp-chip' + (s0.has(t.email.toLowerCase()) ? ' on' : ''), title: t.email, onclick: () => {
      const list = input.value.split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
      const i = list.findIndex((x) => x.toLowerCase() === t.email.toLowerCase());
      if (i >= 0) list.splice(i, 1); else list.push(t.email);
      input.value = list.join(', '); draw();
    } }, t.name)));
  };
  input.addEventListener('input', draw);
  draw();
  return box;
}

export function scheduleDialog(app, { instant = false, day = null, standup = false } = {}) {
  if (!instant && !canSchedule(app)) { toast('Only admins can schedule meetings. You can still start a meeting now.'); return; }
  const now = new Date();
  now.setMinutes(Math.ceil(now.getMinutes() / 15) * 15, 0, 0);
  if (day) { const [y, mo, d] = day.split('-').map(Number); now.setFullYear(y, mo - 1, d); if (day !== isoDate(new Date())) now.setHours(10, 0, 0, 0); }
  const title = h('input', { type: 'text', placeholder: 'Weekly sync', value: '' });
  const date = h('input', { type: 'date', value: isoDate(now), style: 'padding:8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-soft)' });
  const time = h('input', { type: 'time', value: hhmm(now), style: 'padding:8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-soft)' });
  const dur = h('select', { style: 'padding:8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-soft)' },
    ...[15, 30, 45, 60, 90, 120].map((m) => h('option', { value: m, selected: m === 30 }, m + ' min')));
  const who = h('input', { type: 'text', placeholder: 'Names or emails, comma separated' });
  const agenda = h('textarea', { rows: 4, placeholder: 'One agenda item per line' });
  const fld = 'padding:8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-soft)';
  const repeat = h('select', { style: fld }, ...REPEATS.map(([k, l]) => h('option', { value: k, selected: k === (standup ? 'weekdays' : 'none') }, l)));
  const until = h('input', { type: 'date', style: fld });
  const kind = h('select', { style: fld }, h('option', { value: 'meeting' }, 'Meeting'), h('option', { value: 'standup', selected: standup }, 'Stand-up (yesterday / today / blockers notes)'));
  const untilWrap = h('div', {}, h('label', {}, 'Until (optional)'), until);
  const syncRepeat = () => untilWrap.classList.toggle('hidden', repeat.value === 'none');
  repeat.onchange = syncRepeat; syncRepeat();
  if (standup) { title.value = 'Daily stand-up'; dur.value = '15'; if (!day) { now.setDate(now.getDate() + (now.getHours() >= 10 ? 1 : 0)); now.setHours(9, 30, 0, 0); date.value = isoDate(now); time.value = '09:30'; } }
  const go = (startNow) => {
    const base = { title: title.value.trim() || (startNow ? 'Instant meeting' : kind.value === 'standup' ? 'Daily stand-up' : 'Meeting'), time: startNow ? hhmm(new Date()) : time.value, duration: +dur.value, attendees: who.value.trim(), agenda: agenda.value, standup: kind.value === 'standup' };
    if (!startNow && repeat.value !== 'none') {
      if (until.value && until.value < date.value) { toast('"Until" is before the first meeting'); return; }
      const db = meetingsDb(app); ensureTypeProp(app);
      const sr = { id: uid(), ...base, repeat: repeat.value, start: date.value, until: until.value || '', createdBy: app.store.userName || '' };
      db.series = [...(db.series || []), sr]; app.store.touch(db.id);
      fillSeries(app);
      closeModal();
      const first = app.store.children(db.id).filter((r) => r.series === sr.id).sort((a, b) => meetingInfo(app, a).date < meetingInfo(app, b).date ? -1 : 1)[0];
      if (first) app.go(first.id); else app.renderPage();
      toast('Repeating meeting scheduled: ' + repeatLabel(sr));
      return;
    }
    const m = createMeeting(app, { ...base, date: startNow ? isoDate(new Date()) : date.value });
    closeModal();
    if (startNow) app.go(m.id, { call: true }); else { app.go(m.id); toast('Meeting scheduled'); }
  };
  modal(standup ? 'Schedule a daily stand-up' : 'Schedule a meeting', h('div', {},
    h('label', {}, 'Title'), title,
    h('div', { style: 'display:flex;gap:10px;flex-wrap:wrap' },
      h('div', {}, h('label', {}, 'Date'), date), h('div', {}, h('label', {}, 'Start time'), time), h('div', {}, h('label', {}, 'Duration'), dur)),
    h('div', { style: 'display:flex;gap:10px;flex-wrap:wrap' }, h('div', {}, h('label', {}, 'Repeats'), repeat), untilWrap, h('div', {}, h('label', {}, 'Kind'), kind)),
    h('label', {}, 'Attendees'), teamPicker(app, who), who,
    h('label', {}, 'Agenda'), agenda,
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn primary', onclick: () => go(false) }, 'Schedule'),
      h('button', { class: 'btn', onclick: () => go(true) }, '🎥 Start now instead'))));
  if (instant) go(true); else title.focus();
}

/* ---------------- Reminders ---------------- */
export function reminderDialog(app, { day = null } = {}) {
  const dayVal = day || isoDate(new Date());
  const fld = 'padding:8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-soft)';
  const title = h('input', { type: 'text', placeholder: 'Call the installer, send pilot agreement…' });
  const date = h('input', { type: 'date', value: dayVal, style: fld });
  const time = h('input', { type: 'time', value: '09:00', style: fld });
  const allDay = h('input', { type: 'checkbox' });
  allDay.onchange = () => { time.disabled = allDay.checked; };
  const note = h('textarea', { rows: 3, placeholder: 'Details (optional)' });
  const save = () => {
    const db = ensureTypeProp(app) || meetingsDb(app);
    ensureTypeProp(app);
    const props = { [propId(db, 'Date')]: date.value, [propId(db, 'Time')]: allDay.checked ? '' : time.value, [propId(db, 'Duration (min)')]: 0, [propId(db, 'Status')]: optId(db, 'Status', 'Scheduled'), [propId(db, 'Type')]: optId(db, 'Type', 'Reminder') };
    const blocks = [{ id: uid(), type: 'p', html: esc(note.value.trim()) }];
    app.store.create({ parentId: db.id, title: title.value.trim() || 'Reminder', icon: '🔔', props, blocks, createdBy: app.store.userName || '' });
    closeModal();
    toast('Reminder set for ' + new Date(date.value + 'T00:00').toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + (allDay.checked ? '' : ' at ' + time.value));
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
    app.renderPage?.();
  };
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  modal('Add a reminder', h('div', {},
    h('label', {}, 'Remind me to'), title,
    h('div', { style: 'display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end' },
      h('div', {}, h('label', {}, 'Date'), date), h('div', {}, h('label', {}, 'Time'), time),
      h('label', { style: 'display:flex;gap:6px;align-items:center;margin-bottom:8px' }, allDay, 'All day')),
    h('label', {}, 'Note'), note,
    h('p', { class: 'muted', style: 'font-size:12px' }, 'Hive pops up the reminder while it is open, and emails you at that time once email is set up. It is shared with your team.'),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', onclick: save }, '🔔 Save reminder'))));
  title.focus();
}
export function reminderCard(app, row) {
  const i = meetingInfo(app, row);
  const db = app.store.get(row.parentId);
  const done = i.status === 'Done';
  const when = i.start ? i.start.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + (i.allDay ? ' · all day' : ' · ' + i.time) : 'No date set';
  const gcal = i.start ? `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent('🔔 ' + (row.title || 'Reminder'))}&dates=${i.allDay ? i.date.replace(/-/g, '') + '/' + isoDate(new Date(i.start.getTime() + 86400000)).replace(/-/g, '') : utcStamp(i.start) + '/' + utcStamp(new Date(i.start.getTime() + 15 * 60000))}` : null;
  return h('div', { class: 'meet-card rem-card' },
    h('div', { class: 'meet-when' }, '🔔 ' + when + (done ? ' · done' : '')),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn' + (done ? '' : ' primary'), onclick: () => { row.props[propId(db, 'Status')] = optId(db, 'Status', done ? 'Scheduled' : 'Done'); app.store.touch(row.id); app.renderPage(); } }, done ? '↺ Mark not done' : '✓ Mark done'),
      gcal && h('a', { class: 'btn', href: gcal, target: '_blank', rel: 'noopener' }, '📆 Add to Google Calendar')));
}
// Pops up reminders that are due while Hive is open.
export function startReminderWatch(app) {
  const KEY = 'hive:reminded';
  const seen = new Set(JSON.parse(localStorage.getItem(KEY) || '[]'));
  const check = () => {
    const db = meetingsDb(app, false); if (!db) return;
    const now = Date.now();
    for (const r of app.store.children(db.id)) {
      if (seen.has(r.id) || !isReminder(app, r)) continue;
      const i = meetingInfo(app, r);
      if (!i.start || i.status === 'Done' || i.status === 'Cancelled') continue;
      const t = i.start.getTime();
      if (t > now || now - t > 12 * 3600000) continue;
      seen.add(r.id); localStorage.setItem(KEY, JSON.stringify([...seen].slice(-300)));
      toast('🔔 ' + (r.title || 'Reminder'));
      if ('Notification' in window && Notification.permission === 'granted') {
        try { const n = new Notification('🔔 ' + (r.title || 'Reminder'), { body: 'Hive reminder' + (i.allDay ? ' for today' : ' · ' + i.time), tag: r.id }); n.onclick = () => { window.focus(); app.go(r.id); }; } catch {}
      }
    }
  };
  setTimeout(check, 3000);
  setInterval(check, 30000);
}

export function startInstant(app) {
  const m = createMeeting(app, { title: 'Instant meeting ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), date: isoDate(new Date()), time: hhmm(new Date()), duration: 30, attendees: '', agenda: '' });
  app.go(m.id, { call: true });
}

/* ---------------- Meeting header card ---------------- */
export function meetingCard(app, row) {
  const i = meetingInfo(app, row);
  const when = i.start ? `${fmtDate(i.date)} · ${hhmm(i.start)}–${hhmm(i.end)}` : 'No date set';
  const details = `Join in Hive: ${joinLink(row.id)}`;
  const gcal = i.start ? `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(row.title || 'Meeting')}&dates=${utcStamp(i.start)}/${utcStamp(i.end)}&details=${encodeURIComponent(details)}${i.attendees.includes('@') ? '&add=' + encodeURIComponent(i.attendees.split(/[,;\s]+/).filter((x) => x.includes('@')).join(',')) : ''}` : null;
  const ics = () => {
    if (!i.start) return toast('Set a date first');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hive//Meetings//EN', 'BEGIN:VEVENT', `UID:${row.id}@hive`, `DTSTAMP:${utcStamp(new Date())}`,
      `DTSTART:${utcStamp(i.start)}`, `DTEND:${utcStamp(i.end)}`, `SUMMARY:${(row.title || 'Meeting').replace(/[,;\n]/g, ' ')}`, `DESCRIPTION:${details}`, `URL:${joinLink(row.id)}`, 'END:VEVENT', 'END:VCALENDAR'];
    app.download((row.title || 'meeting') + '.ics', lines.join('\r\n'), 'text/calendar');
  };
  const live = (row.meeting?.liveUntil || 0) > Date.now();
  return h('div', { class: 'meet-card' },
    h('div', { class: 'meet-when' }, h('div', { class: 'meet-big' }, '🎥 ' + when), live ? h('span', { class: 'tag', style: 'background:#dcfce7;color:#166534' }, '● In progress') : null),
    (() => { const sr = seriesOf(app, row); if (!sr) return null;
      return h('div', { class: 'meet-series' }, '🔁 ' + (sr.stopped ? 'Was a repeating meeting (stopped)' : repeatLabel(sr)),
        !sr.stopped && canSchedule(app) ? h('button', { class: 'btn small-btn', onclick: () => { if (!confirm('Stop repeating "' + (sr.title || 'Meeting') + '"? Future meetings that have no notes yet are removed. Past notes stay.')) return; stopSeries(app, sr); toast('Stopped repeating'); app.renderPage(); app.renderSidebar(); } }, 'Stop repeating') : null); })(),
    h('div', { class: 'btn-row', style: 'margin-top:8px' },
      h('button', { class: 'btn primary', onclick: () => openCall(app, row.id) }, live ? 'Join meeting' : 'Start / join meeting'),
      h('button', { class: 'btn', onclick: () => { navigator.clipboard?.writeText(joinLink(row.id)); toast('Invite link copied'); } }, '🔗 Copy invite link'),
      gcal ? h('a', { class: 'btn', href: gcal, target: '_blank', rel: 'noopener' }, '📆 Add to Google Calendar') : null,
      h('button', { class: 'btn', onclick: ics }, '⬇ Outlook / Apple (.ics)')));
}

/* ---------------- Signaling transport ---------------- */
class Transport {
  constructor(app, room, onMsg) {
    this.onMsg = onMsg;
    const a = app.store.adapter;
    if (a instanceof SupabaseAdapter && a.client) {
      this.ch = a.client.channel('hive-call-' + room, { config: { broadcast: { self: false } } });
      this.ch.on('broadcast', { event: 'm' }, ({ payload }) => this.onMsg(payload));
      this.ready = new Promise((res, rej) => this.ch.subscribe((s) => { if (s === 'SUBSCRIBED') res(); else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') rej(new Error('Could not connect to the meeting (' + s + ')')); }));
    } else {
      this.bc = new BroadcastChannel('hive-call-' + room);
      this.bc.onmessage = (e) => this.onMsg(e.data);
      this.ready = Promise.resolve();
    }
  }
  send(p) { if (this.ch) this.ch.send({ type: 'broadcast', event: 'm', payload: p }); else this.bc.postMessage(p); }
  close() { if (this.ch) this.ch.unsubscribe(); else this.bc.close(); }
}

/* ---------------- Call ---------------- */
const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
const ACTION_RE = /\b(action items?|to-?do|follow[- ]up|i will|i'll|we will|we'll|you will|need to|needs to|let's|deadline|by (?:monday|tuesday|wednesday|thursday|friday|tomorrow|next week|end of (?:day|week))|je vais|on va|il faut|à faire|on doit)\b/i;
let activeCall = null;

export function openCall(app, rowId) {
  if (activeCall) { activeCall.show(); return; }
  const row = app.store.get(rowId);
  if (!row) return toast('Meeting not found');
  activeCall = new Call(app, row);
}

class Call {
  constructor(app, row) {
    this.app = app; this.row = row; this.store = app.store;
    this.me = uid();
    this.joined = Date.now();
    this.name = app.prefs.displayName || (app.store.userName ? app.store.userName.split('@')[0] : 'Guest ' + this.me.slice(-3));
    this.peers = new Map();
    this.chat = [...(row.meeting?.chat || [])];
    this.transcript = [...(row.meeting?.transcript || [])];
    this.seen = new Set([...this.chat, ...this.transcript].map((x) => x.id));
    this.participants = new Set([...(row.meeting?.participants || []), this.name]);
    this.notesOn = false;
    this.lang = app.prefs.speechLang || (navigator.language?.startsWith('fr') ? 'fr-FR' : 'en-US');
    this.buildUI();
    this.start();
  }

  /* ---- UI ---- */
  buildUI() {
    this.grid = h('div', { class: 'call-grid' });
    this.localVideo = h('video', { autoplay: true, muted: true, playsinline: true });
    this.micMeter = h('span', { class: 'mic-meter' }, h('i'));
    this.localTile = h('div', { class: 'tile me' }, this.localVideo, h('div', { class: 'tile-name' }, this.micMeter, this.name + ' (you)'));
    this.grid.append(this.localTile);
    const btn = (label, title, fn) => { const b = h('button', { class: 'cbtn', title }, label); b.onclick = fn; return b; };
    this.micBtn = btn('🎤', 'Mute / unmute', () => this.toggleMic());
    this.camBtn = btn('📷', 'Camera on / off', () => this.toggleCam());
    this.shareBtn = btn('🖥️', 'Share your screen', () => this.toggleShare());
    this.notesBtn = btn('📝', 'Automatic notes (live transcript)', () => this.toggleNotes());
    this.addBtn = btn('👥', 'Add people', () => this.showPeople());
    this.devBtn = btn('⚙️', 'Microphone, camera and sound settings', () => this.deviceDialog());
    this.copyBtn = btn('🔗', 'Copy invite link', () => { navigator.clipboard?.writeText(joinLink(this.row.id)); toast('Invite link copied'); });
    const leave = h('button', { class: 'cbtn leave', title: 'Leave meeting', onclick: () => this.leave() }, 'Leave');
    this.clock = h('span', { class: 'call-clock' });
    const controls = h('div', { class: 'call-controls' }, this.micBtn, this.camBtn, this.shareBtn, this.notesBtn, this.addBtn, this.copyBtn, this.devBtn, leave);

    // right panel
    this.chatList = h('div', { class: 'chat-list' });
    const input = h('input', { class: 'chat-input', placeholder: 'Message everyone…' });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && input.value.trim()) { this.sendChat(input.value.trim()); input.value = ''; } });
    this.chatPane = h('div', { class: 'pane' }, this.chatList, h('div', { class: 'chat-box' }, input, h('button', { class: 'btn primary', onclick: () => { if (input.value.trim()) { this.sendChat(input.value.trim()); input.value = ''; } } }, 'Send')));
    this.transList = h('div', { class: 'chat-list' });
    this.interim = h('div', { class: 'interim' });
    const langSel = h('select', { class: 'lang' }, h('option', { value: 'en-US' }, 'English'), h('option', { value: 'fr-FR' }, 'Français'), h('option', { value: 'te-IN' }, 'Telugu'), h('option', { value: 'hi-IN' }, 'Hindi'));
    langSel.value = this.lang;
    langSel.onchange = () => { this.lang = langSel.value; this.app.prefs.speechLang = this.lang; this.app.savePrefs(); if (this.notesOn) { this.stopRec(); this.startRec(); } };
    this.notesInfo = h('div', { class: 'notes-info' });
    this.notesPane = h('div', { class: 'pane hidden' }, h('div', { class: 'notes-head' }, this.notesInfo, langSel), this.transList, this.interim);
    this.peopleList = h('div', { class: 'chat-list' });
    this.peoplePane = h('div', { class: 'pane hidden' }, this.addPeopleBox(), this.peopleList);
    const tab = (label, pane) => { const t = h('button', { class: 'ptab' }, label); t.onclick = () => { [this.chatPane, this.notesPane, this.peoplePane].forEach((p) => p.classList.toggle('hidden', p !== pane)); this.tabs.querySelectorAll('.ptab').forEach((x) => x.classList.toggle('on', x === t)); if (pane === this.chatPane) this.unread(0); }; return t; };
    this.chatTab = tab('Chat', this.chatPane); this.chatTab.classList.add('on');
    this.peopleTab = tab('People', this.peoplePane);
    this.tabs = h('div', { class: 'ptabs' }, this.chatTab, tab('Notes', this.notesPane), this.peopleTab);
    const side = h('aside', { class: 'call-side' }, this.tabs, this.chatPane, this.notesPane, this.peoplePane);

    this.el = h('div', { class: 'call' },
      h('div', { class: 'call-main' },
        h('div', { class: 'call-top' }, h('b', {}, this.row.title || 'Meeting'), this.clock,
          h('button', { class: 'icon-btn', title: 'Minimize (keep the call running)', onclick: () => this.el.classList.add('hidden'), style: 'color:#ddd;margin-left:auto' }, '▁')),
        this.grid, controls),
      side);
    document.body.append(this.el);
    this.renderChat(); this.renderTranscript(); this.renderPeople();
    this.tick = setInterval(() => { const s = Math.floor((Date.now() - this.joined) / 1000); this.clock.textContent = `${Math.floor(s / 60)}:${pad(s % 60)}`; }, 1000);
  }
  show() { this.el.classList.remove('hidden'); }
  unread(n) { this.unreadN = n; this.chatTab.textContent = n ? `Chat (${n})` : 'Chat'; }

  /* ---- start / media ---- */
  async start() {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      try { this.stream = await navigator.mediaDevices.getUserMedia({ audio: true }); toast('No camera found, joining with audio only'); }
      catch (e2) { this.stream = new MediaStream(); toast('No microphone or camera access. You can still chat and listen.'); }
    }
    this.localVideo.srcObject = this.stream;
    this.updateButtons();
    this.startMeter();
    this.t = new Transport(this.app, this.row.id, (m) => this.onMsg(m));
    try { await this.t.ready; } catch (e) { toast(e.message); }
    this.t.send({ t: 'hello', from: this.me, name: this.name, joined: this.joined });
    this.hb = setInterval(() => this.heartbeat(), 4000);
    this.saveT = setInterval(() => this.save(false), 20000);
    this.markLive();
    if (navigator.brave) this.notesInfo.textContent = 'Brave does not support live transcripts. Use Chrome or Edge for automatic notes. Chat is still saved.';
    else if (window.SpeechRecognition || window.webkitSpeechRecognition) this.toggleNotes(true);
    else this.notesInfo.textContent = 'Automatic notes need Chrome or Edge. Chat is still saved to the meeting page.';
    window.addEventListener('beforeunload', this.unload = () => { this.save(true); this.t.send({ t: 'bye', from: this.me }); });
  }
  markLive() { this.row.meeting = { ...(this.row.meeting || {}), liveUntil: Date.now() + 30000 }; this.store.touch(this.row.id, true); }
  heartbeat() {
    this.t.send({ t: 'hb', from: this.me, name: this.name, joined: this.joined, mic: this.micOn() });
    const now = Date.now();
    for (const [id, p] of this.peers) if (now - p.seen > 15000) this.dropPeer(id);
    if (this.isScribe()) this.markLive();
  }
  isScribe() {
    let best = { id: this.me, joined: this.joined };
    for (const [id, p] of this.peers) if (p.joined < best.joined || (p.joined === best.joined && id < best.id)) best = { id, joined: p.joined };
    return best.id === this.me;
  }

  /* ---- messages ---- */
  onMsg(m) {
    if (!m || m.from === this.me || (m.to && m.to !== this.me)) return;
    const p = this.peers.get(m.from);
    if (p) p.seen = Date.now();
    switch (m.t) {
      case 'hello':
        this.t.send({ t: 'here', from: this.me, to: m.from, name: this.name, joined: this.joined });
        if (this.isScribe()) this.t.send({ t: 'hist', from: this.me, to: m.from, chat: this.chat, transcript: this.transcript, participants: [...this.participants] });
        this.addPeer(m);
        toast(`${m.name} joined`);
        break;
      case 'here': case 'hb': case 'mic':
        if (!p && m.t !== 'mic') this.addPeer(m);
        if (p && 'mic' in m) { p.mic = m.mic; p.tile.classList.toggle('muted', m.mic === false); }
        break;
      case 'bye': this.dropPeer(m.from); break;
      case 'sig': this.onSignal(m); break;
      case 'chat': this.addChat(m); break;
      case 'cap': this.addCaption(m); break;
      case 'hist':
        (m.chat || []).forEach((x) => this.addChat(x, true));
        (m.transcript || []).forEach((x) => this.addCaption(x, true));
        (m.participants || []).forEach((n) => this.participants.add(n));
        this.renderChat(); this.renderTranscript(); this.renderPeople();
        break;
    }
  }
  addPeer(m) {
    if (this.peers.has(m.from)) return;
    const video = h('video', { autoplay: true, playsinline: true });
    const tile = h('div', { class: 'tile' }, video, h('div', { class: 'tile-name' }, h('span', { class: 'mute-ic', title: 'Microphone off' }, '🔇 '), m.name));
    this.grid.append(tile);
    const pc = new RTCPeerConnection({ iceServers: ICE });
    const peer = { id: m.from, name: m.name, joined: m.joined, seen: Date.now(), pc, video, tile, pending: [] };
    this.peers.set(m.from, peer);
    this.participants.add(m.name);
    const tracks = this.stream.getTracks();
    tracks.forEach((t) => pc.addTrack(t, this.stream));
    if (!tracks.some((t) => t.kind === 'audio')) pc.addTransceiver('audio', { direction: 'recvonly' });
    if (!tracks.some((t) => t.kind === 'video')) pc.addTransceiver('video', { direction: 'recvonly' });
    if (this.screen) { const sender = pc.getSenders().find((s) => s.track?.kind === 'video'); sender?.replaceTrack(this.screen.getVideoTracks()[0]); }
    pc.onicecandidate = (e) => { if (e.candidate) this.t.send({ t: 'sig', from: this.me, to: m.from, ice: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      const st = e.streams[0] || new MediaStream([e.track]);
      if (video.srcObject !== st) video.srcObject = st;
      video.muted = false;
      video.play().catch(() => this.soundBlocked());
    };
    pc.onconnectionstatechange = () => { tile.classList.toggle('weak', ['failed', 'disconnected'].includes(pc.connectionState)); };
    this.layout(); this.renderPeople();
    if (this.me < m.from) this.offer(peer);
  }
  async offer(peer) {
    const offer = await peer.pc.createOffer();
    await peer.pc.setLocalDescription(offer);
    this.t.send({ t: 'sig', from: this.me, to: peer.id, sdp: peer.pc.localDescription.toJSON() });
  }
  async onSignal(m) {
    let peer = this.peers.get(m.from);
    if (!peer) { this.addPeer({ from: m.from, name: m.name || 'Guest', joined: Date.now() }); peer = this.peers.get(m.from); }
    const pc = peer.pc;
    try {
      if (m.sdp) {
        if (m.sdp.type === 'offer' && pc.signalingState !== 'stable') {
          if (this.me < m.from) return; // glare: the smaller id keeps its own offer
          await pc.setLocalDescription({ type: 'rollback' });
        }
        await pc.setRemoteDescription(m.sdp);
        for (const c of peer.pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        if (m.sdp.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer());
          this.t.send({ t: 'sig', from: this.me, to: m.from, sdp: pc.localDescription.toJSON() });
        }
      } else if (m.ice) {
        if (pc.remoteDescription) await pc.addIceCandidate(m.ice).catch(() => {});
        else peer.pending.push(m.ice);
      }
    } catch (e) { console.warn('signal error', e); }
  }
  dropPeer(id) {
    const p = this.peers.get(id);
    if (!p) return;
    p.pc.close(); p.tile.remove(); this.peers.delete(id);
    toast(`${p.name} left`);
    this.layout(); this.renderPeople();
    if (this.isScribe()) this.save(false);
  }
  layout() {
    const n = this.peers.size + 1;
    this.grid.style.gridTemplateColumns = `repeat(${n <= 1 ? 1 : n <= 4 ? 2 : 3}, 1fr)`;
    this.localTile.classList.toggle('solo', n === 1);
  }

  /* ---- controls ---- */
  updateButtons() {
    const a = this.stream.getAudioTracks()[0], v = this.stream.getVideoTracks()[0];
    this.micBtn.classList.toggle('off', !a || !a.enabled); this.micBtn.textContent = a && a.enabled ? '🎤' : '🔇';
    this.camBtn.classList.toggle('off', !v || !v.enabled);
    this.shareBtn.classList.toggle('on', !!this.screen);
    this.notesBtn.classList.toggle('on', this.notesOn);
    this.localTile.classList.toggle('nocam', !v || !v.enabled);
  }
  micOn() { const a = this.stream?.getAudioTracks()[0]; return !!(a && a.enabled && a.readyState === 'live'); }
  soundBlocked() {
    if (this.soundBar) return;
    this.soundBar = h('button', { class: 'sound-bar', onclick: () => {
      for (const p of this.peers.values()) { p.video.muted = false; p.video.play().catch(() => {}); }
      this.soundBar.remove(); this.soundBar = null;
    } }, '🔊 Your browser paused the sound. Click here to hear the others.');
    this.el.querySelector('.call-main')?.prepend(this.soundBar) || this.grid.before(this.soundBar);
  }
  startMeter() {
    try { this.meterCtx?.close(); } catch {}
    clearInterval(this.meterT);
    const a = this.stream.getAudioTracks()[0];
    if (!a) { this.micMeter.classList.add('none'); return; }
    this.micMeter.classList.remove('none');
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const an = ctx.createAnalyser(); an.fftSize = 512;
    ctx.createMediaStreamSource(new MediaStream([a])).connect(an);
    this.meterCtx = ctx;
    const buf = new Uint8Array(an.fftSize); let silentFor = 0, warned = false;
    this.meterT = setInterval(() => {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      an.getByteTimeDomainData(buf);
      let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      const lvl = Math.min(1, peak / 50);
      this.micMeter.firstChild.style.height = Math.round((a.enabled ? lvl : 0) * 100) + '%';
      silentFor = a.enabled && peak < 2 ? silentFor + 1 : 0;
      if (silentFor === 80 && !warned) { warned = true; toast("Hive isn't getting any sound from your microphone. Click ⚙️ to pick another microphone."); }
    }, 100);
  }
  async deviceDialog() {
    let devs = [];
    try { devs = await navigator.mediaDevices.enumerateDevices(); } catch {}
    const cur = (k) => this.stream.getTracks().find((t) => t.kind === k)?.getSettings().deviceId;
    const sel = (kind, k) => {
      const list = devs.filter((d) => d.kind === kind);
      const s = h('select', { class: 'dev-sel' }, ...list.map((d, i) => h('option', { value: d.deviceId }, d.label || `${kind === 'audioinput' ? 'Microphone' : kind === 'videoinput' ? 'Camera' : 'Speaker'} ${i + 1}`)));
      if (k && cur(k)) s.value = cur(k);
      if (!list.length) s.append(h('option', {}, 'None found'));
      return s;
    };
    const mic = sel('audioinput', 'audio'), cam = sel('videoinput', 'video'), spk = sel('audiooutput');
    if (this.sinkId) spk.value = this.sinkId;
    const level = h('div', { class: 'dev-level' }, h('i'));
    const mirror = setInterval(() => { level.firstChild.style.width = this.micMeter.firstChild.style.height || '0%'; }, 100);
    modal('Microphone, camera and sound', h('div', {},
      h('label', {}, 'Microphone'), mic, level,
      h('p', { class: 'muted', style: 'font-size:12px;margin:4px 0 10px' }, 'Speak: the green bar should move. If it does not, pick another microphone, or check that your system lets this browser use the mic.'),
      h('label', {}, 'Camera'), cam,
      'setSinkId' in HTMLMediaElement.prototype ? [h('label', {}, 'Speaker'), spk] : null,
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', onclick: async () => {
        await this.switchDevice('audio', mic.value); await this.switchDevice('video', cam.value);
        if ('setSinkId' in HTMLMediaElement.prototype && spk.value) { this.sinkId = spk.value; for (const p of this.peers.values()) p.video.setSinkId(spk.value).catch(() => {}); }
        closeModal();
      } }, 'Done'))), { onClose: () => clearInterval(mirror) });
  }
  async switchDevice(kind, deviceId) {
    const old = this.stream.getTracks().find((t) => t.kind === kind);
    if (!deviceId || deviceId === 'None found' || old?.getSettings().deviceId === deviceId) return;
    try {
      const c = kind === 'audio' ? { audio: { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true } } : { video: { deviceId: { exact: deviceId }, width: 1280, height: 720 } };
      const track = (await navigator.mediaDevices.getUserMedia(c)).getTracks()[0];
      if (old) { track.enabled = old.enabled; this.stream.removeTrack(old); old.stop(); }
      this.stream.addTrack(track);
      for (const p of this.peers.values()) {
        const tr = p.pc.getTransceivers().find((t) => (t.sender.track?.kind || t.receiver.track?.kind) === kind);
        if (tr) { if (tr.direction === 'recvonly') { tr.direction = 'sendrecv'; await tr.sender.replaceTrack(track); this.offer(p); } else await tr.sender.replaceTrack(track); }
      }
      if (kind === 'audio') { this.startMeter(); if (this.notesOn) this.startRec(); }
      if (kind === 'video' && !this.screen) this.localVideo.srcObject = this.stream;
      this.updateButtons(); toast(kind === 'audio' ? 'Microphone switched' : 'Camera switched');
    } catch (e) { toast('Could not switch: ' + e.message); }
  }
  toggleMic() {
    const a = this.stream.getAudioTracks()[0];
    if (!a) return toast('No microphone available');
    a.enabled = !a.enabled;
    if (this.notesOn) { a.enabled ? this.startRec() : this.stopRec(); }
    this.updateButtons();
    this.t?.send({ t: 'mic', from: this.me, mic: a.enabled });
  }
  toggleCam() {
    const v = this.stream.getVideoTracks()[0];
    if (!v) return toast('No camera available');
    v.enabled = !v.enabled; this.updateButtons();
  }
  async toggleShare() {
    if (this.screen) return this.stopShare();
    try { this.screen = await navigator.mediaDevices.getDisplayMedia({ video: true }); } catch { return; }
    const track = this.screen.getVideoTracks()[0];
    track.onended = () => this.stopShare();
    for (const p of this.peers.values()) {
      const sender = p.pc.getSenders().find((s) => s.track?.kind === 'video') || p.pc.getTransceivers().find((t) => t.receiver.track.kind === 'video')?.sender;
      if (sender) {
        const tr = p.pc.getTransceivers().find((t) => t.sender === sender);
        if (tr && tr.direction === 'recvonly') { tr.direction = 'sendrecv'; await sender.replaceTrack(track); if (this.me < p.id || true) this.offer(p); }
        else await sender.replaceTrack(track);
      }
    }
    this.localVideo.srcObject = this.screen;
    this.updateButtons();
  }
  stopShare() {
    if (!this.screen) return;
    this.screen.getTracks().forEach((t) => t.stop());
    this.screen = null;
    const cam = this.stream.getVideoTracks()[0] || null;
    for (const p of this.peers.values()) { const s = p.pc.getSenders().find((x) => x.track?.kind === 'video'); s?.replaceTrack(cam); }
    this.localVideo.srcObject = this.stream;
    this.updateButtons();
  }

  /* ---- chat ---- */
  sendChat(text) {
    const m = { t: 'chat', id: uid(), from: this.me, name: this.name, text: text.slice(0, 2000), ts: Date.now() };
    this.t.send(m);
    this.addChat(m);
  }
  addChat(m, quiet = false) {
    if (this.seen.has(m.id)) return;
    this.seen.add(m.id);
    this.chat.push({ id: m.id, name: m.name, text: m.text, ts: m.ts });
    this.chat.sort((a, b) => a.ts - b.ts);
    if (!quiet) {
      this.renderChat();
      if (m.from !== this.me && this.chatPane.classList.contains('hidden')) this.unread((this.unreadN || 0) + 1);
    }
  }
  renderChat() {
    this.chatList.innerHTML = '';
    if (!this.chat.length) this.chatList.append(h('div', { class: 'muted-note' }, 'Messages are visible to everyone in the call and saved to the meeting notes.'));
    this.chat.forEach((c) => this.chatList.append(h('div', { class: 'msg' + (c.name === this.name ? ' mine' : '') },
      h('div', { class: 'msg-h' }, h('b', {}, c.name), ' ', h('span', {}, new Date(c.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))),
      h('div', { class: 'msg-t' }, c.text))));
    this.chatList.scrollTop = this.chatList.scrollHeight;
  }

  /* ---- automatic notes (speech to text) ---- */
  toggleNotes(force) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast('Automatic notes need Chrome or Edge'); return; }
    this.notesOn = force ?? !this.notesOn;
    if (this.notesOn) this.startRec(); else this.stopRec();
    this.notesInfo.textContent = this.notesOn ? '● Taking notes from what you say. Each person\'s browser transcribes their own voice.' : 'Automatic notes are paused.';
    this.updateButtons();
  }
  startRec() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const a = this.stream.getAudioTracks()[0];
    if (!SR || !a || !a.enabled) return;
    this.stopRec();
    const r = new SR();
    r.continuous = true; r.interimResults = true; r.lang = this.lang;
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) {
          const text = res[0].transcript.trim();
          if (text) { const m = { t: 'cap', id: uid(), from: this.me, name: this.name, text, ts: Date.now() }; this.t.send(m); this.addCaption(m); }
        } else interim += res[0].transcript;
      }
      this.interim.textContent = interim ? `${this.name}: ${interim}…` : '';
    };
    r.onerror = (e) => {
      if (['network', 'service-not-allowed', 'audio-capture', 'language-not-supported'].includes(e.error)) {
        this.notesOn = false; this.rec = null; this.updateButtons();
        this.notesInfo.textContent = e.error === 'language-not-supported' ? 'This language is not supported for live transcripts here. Pick another language and turn notes on again.' : 'Live transcript is not available in this browser (' + e.error + '). Chat is still saved.';
        return;
      }
      if (e.error === 'not-allowed') { this.notesOn = false; this.notesInfo.textContent = 'Microphone permission is needed for automatic notes.'; this.updateButtons(); } };
    r.onend = () => { if (this.rec === r && this.notesOn) setTimeout(() => { if (this.rec === r) try { r.start(); } catch {} }, 300); };
    this.rec = r;
    try { r.start(); } catch {}
  }
  stopRec() { const r = this.rec; this.rec = null; try { r?.stop(); } catch {} this.interim.textContent = ''; }
  addCaption(m, quiet = false) {
    if (this.seen.has(m.id)) return;
    this.seen.add(m.id);
    this.transcript.push({ id: m.id, name: m.name, text: m.text, ts: m.ts });
    this.transcript.sort((a, b) => a.ts - b.ts);
    if (!quiet) this.renderTranscript();
  }
  renderTranscript() {
    this.transList.innerHTML = '';
    if (!this.transcript.length) this.transList.append(h('div', { class: 'muted-note' }, 'The live transcript appears here and is saved to the meeting page with action items when the call ends.'));
    this.transcript.forEach((c) => this.transList.append(h('div', { class: 'msg' + (ACTION_RE.test(c.text) ? ' action' : '') },
      h('div', { class: 'msg-h' }, h('b', {}, c.name), ' ', h('span', {}, new Date(c.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))),
      h('div', { class: 'msg-t' }, c.text))));
    this.transList.scrollTop = this.transList.scrollHeight;
  }
  showPeople() { this.peopleTab.click(); setTimeout(() => this.inviteInput?.focus(), 0); }
  inviteText() {
    const title = this.row.title || 'Meeting', link = joinLink(this.row.id);
    return { subject: 'Join my Hive meeting: ' + title,
      body: `Hi,\n\n${this.name} invited you to join "${title}" on Hive.\n\nJoin here: ${link}\n\nOpen the link in Chrome or Edge, sign in to Hive, and allow camera and microphone.\n` };
  }
  inviteEmails() {
    const list = (this.inviteInput.value || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
    const bad = list.filter((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
    if (!list.length) { toast('Type at least one email address'); this.inviteInput.focus(); return null; }
    if (bad.length) { toast('Check this address: ' + bad[0]); this.inviteInput.focus(); return null; }
    return list;
  }
  addAttendees(list) {
    try {
      const db = meetingsDb(this.app, false), row = this.store.get(this.row.id);
      const prop = db?.db?.props.find((x) => x.name === 'Attendees');
      if (!row || !prop) return;
      row.props = row.props || {};
      const cur = String(row.props[prop.id] || '').split(/[\s,;]+/).filter(Boolean);
      const all = [...new Set([...cur, ...list])];
      if (all.length !== cur.length) { row.props[prop.id] = all.join(', '); this.store.touch(row.id, true); }
    } catch (e) { console.warn(e); }
  }
  addPeopleBox() {
    this.inviteInput = h('input', { class: 'chat-input', type: 'email', multiple: true, placeholder: 'Email addresses, separated by commas' });
    const send = (gmail) => {
      const list = this.inviteEmails(); if (!list) return;
      const { subject, body } = this.inviteText(), to = list.join(',');
      const url = gmail
        ? 'https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(to) + '&su=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body)
        : 'mailto:' + to.split(',').map(encodeURIComponent).join(',') + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
      if (gmail) window.open(url, '_blank', 'noopener'); else { const a = h('a', { href: url }); a.click(); }
      this.addAttendees(list);
      this.inviteInput.value = '';
      toast('Invite ready in your email app');
    };
    this.inviteInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(false); });
    const link = h('input', { class: 'chat-input invite-link', readonly: true, value: joinLink(this.row.id) });
    link.onclick = () => link.select();
    return h('div', { class: 'add-people' },
      h('div', { class: 'ap-title' }, '👥 Add people'),
      h('div', { class: 'ap-label' }, 'Invite by email'),
      this.inviteInput,
      h('div', { class: 'ap-row' },
        h('button', { class: 'btn primary', onclick: () => send(false) }, '✉️ Send invite'),
        h('button', { class: 'btn', title: 'Open a new email in Gmail', onclick: () => send(true) }, 'Gmail')),
      h('div', { class: 'ap-label' }, 'Or share the link'),
      h('div', { class: 'ap-row' }, link,
        h('button', { class: 'btn', onclick: () => { navigator.clipboard?.writeText(joinLink(this.row.id)); toast('Invite link copied'); } }, '🔗 Copy')));
  }
  renderPeople() {
    this.peopleList.innerHTML = '';
    this.peopleList.append(h('div', { class: 'msg' }, '🟢 ' + this.name + ' (you)'));
    for (const p of this.peers.values()) this.peopleList.append(h('div', { class: 'msg' }, '🟢 ' + p.name));
    this.peopleList.append(h('div', { class: 'muted-note' }, 'Best for up to about 6 people. Teammates need a Hive account to join.'));
  }

  /* ---- save notes into the meeting page ---- */
  save(final) {
    const row = this.store.get(this.row.id);
    if (!row) return;
    if (!this.chat.length && !this.transcript.length && !final) return;
    const started = Math.min(this.joined, ...(this.transcript.concat(this.chat).map((x) => x.ts)));
    const meeting = { ...(row.meeting || {}), chat: this.chat, transcript: this.transcript, participants: [...this.participants], startedAt: row.meeting?.startedAt || started, endedAt: Date.now() };
    if (final && this.peers.size === 0) meeting.liveUntil = 0;
    row.meeting = meeting;
    const keep = (row.blocks || []).filter((b) => b.auto !== 'meeting');
    row.blocks = keep.concat(autoBlocks(meeting));
    if (final && this.peers.size === 0) {
      const db = this.store.get(row.parentId);
      const sid = propId(db, 'Status'), done = optId(db, 'Status', 'Done');
      if (sid && done) row.props = { ...(row.props || {}), [sid]: done };
    }
    this.store.touch(row.id, true);
    if (final) this.store.flush();
  }
  leave() {
    const scribe = this.isScribe();
    if (scribe || this.peers.size === 0) this.save(true);
    this.t?.send({ t: 'bye', from: this.me });
    this.stopRec(); this.stopShare(); clearInterval(this.meterT); try { this.meterCtx?.close(); } catch {}
    this.stream?.getTracks().forEach((t) => t.stop());
    for (const p of this.peers.values()) p.pc.close();
    clearInterval(this.hb); clearInterval(this.saveT); clearInterval(this.tick);
    window.removeEventListener('beforeunload', this.unload);
    setTimeout(() => this.t?.close(), 300);
    this.el.remove();
    activeCall = null;
    if (location.hash.startsWith('#/call/')) history.replaceState(null, '', '#/' + this.row.id);
    this.app.go(this.row.id);
    if (this.transcript.length || this.chat.length) toast('Meeting notes saved to this page');
  }
}

function autoBlocks(m) {
  const B = (type, html = '', extra = {}) => ({ id: uid(), type, html, auto: 'meeting', ...extra });
  const t = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const mins = Math.max(1, Math.round(((m.endedAt || Date.now()) - (m.startedAt || Date.now())) / 60000));
  const out = [B('divider'), B('h2', 'Meeting notes (automatic)'),
    B('p', `<b>When:</b> ${esc(new Date(m.startedAt).toLocaleString())} · about ${mins} min<br><b>Participants:</b> ${esc((m.participants || []).join(', '))}`)];
  const lines = [...(m.transcript || []).map((x) => ({ ...x, src: 'said' })), ...(m.chat || []).map((x) => ({ ...x, src: 'chat' }))].sort((a, b) => a.ts - b.ts);
  const actions = lines.filter((x) => ACTION_RE.test(x.text));
  out.push(B('h3', 'Action items'));
  if (actions.length) actions.forEach((a) => out.push(B('todo', `<b>${esc(a.name)}:</b> ${esc(a.text)}`, { checked: false })));
  else out.push(B('p', '<i>No action items detected. Phrases like "I will…", "we need to…", "follow up…" become action items automatically.</i>'));
  const words = (m.transcript || []).reduce((n, x) => n + x.text.split(/\s+/).length, 0);
  if (m.transcript?.length) {
    const by = {};
    m.transcript.forEach((x) => { by[x.name] = (by[x.name] || 0) + x.text.split(/\s+/).length; });
    out.push(B('h3', 'Highlights'));
    Object.entries(by).forEach(([n, w]) => out.push(B('bullet', `${esc(n)} spoke about ${Math.round((w / words) * 100)}% of the time`)));
    m.transcript.filter((x) => x.text.split(/\s+/).length >= 12).slice(0, 5).forEach((x) => out.push(B('bullet', `<b>${esc(x.name)}:</b> ${esc(x.text)}`)));
    out.push(B('toggle', `Full transcript (${m.transcript.length} lines)`, { body: m.transcript.map((x) => `<b>${esc(x.name)}</b> ${t(x.ts)}: ${esc(x.text)}`).join('<br>'), open: false }));
  }
  if (m.chat?.length) out.push(B('toggle', `Chat (${m.chat.length} messages)`, { body: m.chat.map((x) => `<b>${esc(x.name)}</b> ${t(x.ts)}: ${esc(x.text)}`).join('<br>'), open: false }));
  return out;
}
