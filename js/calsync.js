// Show events from your own Google / Outlook / iCloud calendar on the Hive calendar (read-only).
// The calendar's secret iCal link is kept in this browser only (it is private to you).
import { workerText } from './files.js';

const KEY = 'hive:icalUrl';
export const getIcalUrl = () => localStorage.getItem(KEY) || '';
export const setIcalUrl = (u) => (u ? localStorage.setItem(KEY, u) : localStorage.removeItem(KEY));

const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function parseDate(val, params) {
  if (/VALUE=DATE(;|$)/.test(params) || /^\d{8}$/.test(val)) return { d: new Date(+val.slice(0, 4), +val.slice(4, 6) - 1, +val.slice(6, 8)), allDay: true };
  const m = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (z) return { d: new Date(Date.UTC(+y, mo - 1, +d, +h, +mi, +s)), allDay: false };
  const tz = (params.match(/TZID=([^;:]+)/) || [])[1];
  if (!tz) return { d: new Date(+y, mo - 1, +d, +h, +mi, +s), allDay: false };
  // wall time in another zone -> real instant
  const guess = Date.UTC(+y, mo - 1, +d, +h, +mi, +s);
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
    const asLocal = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    return { d: new Date(guess - (asLocal - guess)), allDay: false };
  } catch { return { d: new Date(guess), allDay: false }; }
}

export function parseICS(text, { from = new Date(Date.now() - 62 * 86400000), to = new Date(Date.now() + 370 * 86400000) } = {}) {
  const lines = text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const events = []; let ev = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { ev = {}; continue; }
    if (line === 'END:VEVENT') { if (ev) events.push(ev); ev = null; continue; }
    if (!ev) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const [name, ...rest] = line.slice(0, i).split(';');
    const params = rest.join(';'), val = line.slice(i + 1);
    if (name === 'SUMMARY') ev.title = val.replace(/\\([,;\\])/g, '$1').replace(/\\n/gi, ' ');
    else if (name === 'DTSTART') ev.start = parseDate(val, params);
    else if (name === 'DTEND') ev.end = parseDate(val, params);
    else if (name === 'RRULE') ev.rrule = Object.fromEntries(val.split(';').map((x) => x.split('=')));
    else if (name === 'STATUS') ev.status = val;
    else if (name === 'EXDATE') (ev.ex = ev.ex || []).push(...val.split(',').map((v) => parseDate(v, params)?.d?.getTime()));
  }
  const out = [];
  const push = (e, d) => {
    if (d < from || d > to || (e.ex || []).includes(d.getTime())) return;
    out.push({ date: isoDate(d), time: e.start.allDay ? '' : hhmm(d), title: e.title || '(no title)', allDay: e.start.allDay });
  };
  for (const e of events) {
    if (!e.start || e.status === 'CANCELLED') continue;
    const r = e.rrule;
    if (!r) { push(e, e.start.d); continue; }
    // simple recurrence: DAILY / WEEKLY (with BYDAY) / MONTHLY / YEARLY, with INTERVAL, COUNT, UNTIL
    const step = +r.INTERVAL || 1, until = r.UNTIL ? parseDate(r.UNTIL, '')?.d : to, max = +r.COUNT || 1000;
    const days = r.BYDAY ? r.BYDAY.split(',').map((x) => ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'].indexOf(x.slice(-2))) : null;
    let n = 0; const d = new Date(e.start.d);
    for (let guard = 0; guard < 2000 && d <= until && d <= to && n < max; guard++) {
      if (r.FREQ === 'WEEKLY' && days) {
        const weekStart = new Date(d); weekStart.setDate(d.getDate() - d.getDay());
        for (const wd of days.sort()) { const x = new Date(weekStart); x.setDate(weekStart.getDate() + wd); x.setHours(e.start.d.getHours(), e.start.d.getMinutes(), 0, 0); if (x >= e.start.d && x <= until && n < max) { push(e, x); n++; } }
        d.setDate(d.getDate() + 7 * step); continue;
      }
      push(e, new Date(d)); n++;
      if (r.FREQ === 'DAILY') d.setDate(d.getDate() + step);
      else if (r.FREQ === 'WEEKLY') d.setDate(d.getDate() + 7 * step);
      else if (r.FREQ === 'MONTHLY') d.setMonth(d.getMonth() + step);
      else if (r.FREQ === 'YEARLY') d.setFullYear(d.getFullYear() + step);
      else break;
    }
  }
  return out;
}

export async function loadExternal(app) {
  const url = getIcalUrl();
  if (!url) { app.externalEvents = []; return; }
  try { app.externalEvents = parseICS(await workerText('/ical?url=' + encodeURIComponent(url))); }
  catch (e) { console.warn('Calendar link failed:', e.message); app.externalEvents = []; app.externalError = e.message; }
}
