// Hive file storage: a tiny Cloudflare Worker in front of an R2 bucket.
// POST /upload  (signed-in Hive users only; checked against Supabase)  -> { url }
// GET  /f/<key> (public, long-cached; keys are random and unguessable)
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };

// ---------- helpers shared by the scheduled jobs ----------
async function supa(env, path, init = {}) {
  const r = await fetch(env.SUPABASE_URL + '/rest/v1/' + path, { ...init, headers: { apikey: env.SUPABASE_SERVICE_KEY, Authorization: 'Bearer ' + env.SUPABASE_SERVICE_KEY, ...(init.headers || {}) } });
  if (!r.ok) throw new Error('Supabase ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return r;
}
async function allPages(env) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const rows = await (await supa(env, 'pages?select=data', { headers: { Range: `${from}-${from + 999}` } })).json();
    out.push(...rows.map((r) => r.data));
    if (rows.length < 1000) break;
  }
  return out;
}
async function signedInUser(req, env) {
  const auth = req.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const who = await fetch(env.SUPABASE_URL + '/auth/v1/user', { headers: { Authorization: auth, apikey: env.SUPABASE_KEY } });
  return who.ok ? who.json() : null;
}
const visibleTo = (user) => (p) => !p.private || p.owner === user.id;

// Nightly backup of every page into R2 (backups/YYYY-MM-DD.json), keeping the last 30.
async function backup(env) {
  if (!env.SUPABASE_SERVICE_KEY) return 'no service key';
  const pages = await allPages(env);
  const day = new Date().toISOString().slice(0, 10);
  await env.BUCKET.put(`backups/${day}.json`, JSON.stringify({ app: 'hive', version: 1, at: new Date().toISOString(), pages }), { httpMetadata: { contentType: 'application/json' } });
  const list = await env.BUCKET.list({ prefix: 'backups/' });
  const old = list.objects.map((o) => o.key).sort().slice(0, -30);
  for (const k of old) await env.BUCKET.delete(k);
  return `backed up ${pages.length} pages`;
}

// ---------- Email notifications (Brevo): reminders, meetings starting soon, @mentions ----------
const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isEmail = (x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x || '');
// "2026-12-10" + "09:00" in the team's time zone -> Date
function localTime(date, time, tz) {
  const [y, mo, d] = date.split('-').map(Number); const [hh, mm] = (time || '08:00').split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, hh, mm);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const asLocal = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return new Date(guess - (asLocal - guess));
}
async function sendMail(env, to, subject, html) {
  if (!env.BREVO_API_KEY || !env.MAIL_FROM) throw new Error('email is not set up (BREVO_API_KEY / MAIL_FROM)');
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST', headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { email: env.MAIL_FROM, name: 'Hive' }, to: [{ email: to }], subject, htmlContent: html }),
  });
  if (!r.ok) throw new Error('Brevo ' + r.status + ' ' + (await r.text()).slice(0, 200));
}
const mailHtml = (title, lines, link, button) => `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:20px;border:1px solid #eee;border-radius:12px">
  <div style="font-size:13px;color:#b45309;font-weight:bold">🐝 Hive</div><h2 style="margin:8px 0 12px">${esc(title)}</h2>
  ${lines.map((l) => `<p style="margin:6px 0;color:#374151">${l}</p>`).join('')}
  ${link ? `<p style="margin-top:18px"><a href="${link}" style="background:#0d9488;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">${esc(button)}</a></p>` : ''}</div>`;

async function reminders(env) {
  if (!env.SUPABASE_SERVICE_KEY || !env.BREVO_API_KEY) return 'email not configured';
  const tz = env.TIMEZONE || 'Europe/Paris', site = (env.SITE_URL || '').replace(/\/?$/, '/');
  const stateObj = await env.BUCKET.get('state/notify.json');
  const state = stateObj ? await stateObj.json() : { lastRun: Date.now() - 15 * 60000, sent: {} };
  const now = Date.now(), sent = state.sent || {}, out = [];
  const send = async (key, to, subject, html) => { if (sent[key + to]) return; try { await sendMail(env, to, subject, html); sent[key + to] = now; out.push(key); } catch (e) { out.push('ERR ' + e.message); } };

  // meetings and reminders
  const dbs = await (await supa(env, 'pages?select=data&data->>meetings=eq.true')).json();
  for (const { data: db } of dbs) {
    const pid = (n) => db.db?.props?.find((p) => p.name === n)?.id;
    const opt = (n, id) => db.db?.props?.find((p) => p.name === n)?.options?.find((o) => o.id === id)?.name;
    const rows = await (await supa(env, `pages?select=data&data->>parentId=eq.${encodeURIComponent(db.id)}`)).json();
    for (const { data: r } of rows) {
      if (r.trashed) continue;
      const g = (n) => r.props?.[pid(n)];
      const date = g('Date'), time = String(g('Time') || '').trim(), status = opt('Status', g('Status')), type = opt('Type', g('Type'));
      if (!date || status === 'Done' || status === 'Cancelled') continue;
      const start = localTime(date, time.match(/^\d{1,2}:\d{2}/) ? time : '', tz);
      const reminder = type === 'Reminder';
      const due = reminder ? start.getTime() : start.getTime() - 15 * 60000;
      if (due > now || now - due > 2 * 3600000) continue;
      const owner = r.createdBy || r.updatedBy;
      const link = site + '#/' + r.id;
      if (reminder) {
        if (isEmail(owner)) await send('rem:' + r.id + ':' + date + time, owner, '🔔 Reminder: ' + (r.title || 'Reminder'),
          mailHtml(r.title || 'Reminder', [time ? `Today at <b>${esc(time)}</b>` : 'Today'], link, 'Open in Hive'));
      } else {
        const people = new Set(String(g('Attendees') || '').split(/[\s,;]+/).filter(isEmail)); if (isEmail(owner)) people.add(owner);
        for (const to of people) await send('meet:' + r.id + ':' + date + time, to, '📅 Starting in 15 min: ' + (r.title || 'Meeting'),
          mailHtml(r.title || 'Meeting', [`Starts at <b>${esc(time || '')}</b> (${esc(tz)})`], site + '#/call/' + r.id, 'Join the call'));
      }
    }
  }
  // @mentions in comments written since the last run
  const since = new Date(state.lastRun - 60000).toISOString();
  const changed = await (await supa(env, `pages?select=data&updated_at=gt.${since}`)).json();
  for (const { data: p } of changed) {
    for (const c of p.comments || []) {
      if (c.ts < state.lastRun - 60000) continue;
      for (const to of c.mentions || []) {
        if (to === c.by || !isEmail(to) || (p.private && p.owner)) continue;
        await send('men:' + c.id, to, `${(c.by || 'Someone').split('@')[0]} mentioned you in ${p.title || 'a page'}`,
          mailHtml(`${(c.by || 'Someone').split('@')[0]} mentioned you`, [`In <b>${esc((p.icon || '') + ' ' + (p.title || 'Untitled'))}</b>:`, `<i>“${esc(c.text).slice(0, 400)}”</i>`], site + '#/' + p.id, 'Open the comment'));
      }
    }
  }
  for (const k of Object.keys(sent)) if (now - sent[k] > 3 * 86400000) delete sent[k];
  await env.BUCKET.put('state/notify.json', JSON.stringify({ lastRun: now, sent }));
  return out.length ? out.join(', ') : 'nothing due';
}

// ---------- Calendar: Hive -> any calendar app (subscribe URL), and fetch a Google/Outlook iCal feed ----------
const icsText = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (c) => '\\' + c);
const icsStamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
async function calendarFeed(env) {
  const tz = env.TIMEZONE || 'Europe/Paris', site = (env.SITE_URL || '').replace(/\/?$/, '/');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hive//Team calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Hive', 'X-PUBLISHED-TTL:PT30M'];
  const dbs = await (await supa(env, 'pages?select=data&data->>meetings=eq.true')).json();
  for (const { data: db } of dbs) {
    const pid = (n) => db.db?.props?.find((p) => p.name === n)?.id;
    const opt = (n, id) => db.db?.props?.find((p) => p.name === n)?.options?.find((o) => o.id === id)?.name;
    const rows = await (await supa(env, `pages?select=data&data->>parentId=eq.${encodeURIComponent(db.id)}`)).json();
    for (const { data: r } of rows) {
      if (r.trashed || r.private) continue;
      const g = (n) => r.props?.[pid(n)];
      const date = g('Date'); if (!date) continue;
      const time = String(g('Time') || '').trim().match(/^\d{1,2}:\d{2}/)?.[0];
      const status = opt('Status', g('Status')), reminder = opt('Type', g('Type')) === 'Reminder';
      if (status === 'Cancelled') continue;
      const ev = ['BEGIN:VEVENT', `UID:${r.id}@hive`, `DTSTAMP:${icsStamp(new Date(r.updatedAt || Date.now()))}`, `SUMMARY:${icsText((reminder ? '🔔 ' : '') + (r.title || 'Meeting'))}`];
      if (time) {
        const start = localTime(date, time, tz), mins = reminder ? 15 : (+g('Duration (min)') || 30);
        ev.push(`DTSTART:${icsStamp(start)}`, `DTEND:${icsStamp(new Date(start.getTime() + mins * 60000))}`);
      } else {
        const d = date.replace(/-/g, ''), next = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + 1)).toISOString().slice(0, 10).replace(/-/g, '');
        ev.push(`DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${next}`);
      }
      ev.push(`URL:${site}#/${reminder ? '' : 'call/'}${r.id}`, `DESCRIPTION:${icsText((reminder ? 'Hive reminder' : 'Join in Hive: ' + site + '#/call/' + r.id) + (g('Attendees') ? '\nAttendees: ' + g('Attendees') : ''))}`, 'END:VEVENT');
      lines.push(...ev);
    }
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}
const ICAL_HOSTS = /(^|\.)(calendar\.google\.com|outlook\.office365\.com|outlook\.live\.com|icloud\.com)$/;

export default {
  async scheduled(event, env, ctx) {
    const d = new Date(event.scheduledTime);
    const jobs = [];
    if (d.getUTCHours() === 2 && d.getUTCMinutes() < 15) jobs.push(backup(env));
    if (typeof reminders === 'function') jobs.push(reminders(env));
    ctx.waitUntil(Promise.allSettled(jobs).then((r) => console.log(JSON.stringify(r))));
  },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const origin = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : (allowed[0] || '*'),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });

    if (req.method === 'POST' && url.pathname === '/upload') {
      if (allowed.length && !allowed.includes(origin)) return json({ error: 'origin not allowed' }, 403);
      const auth = req.headers.get('Authorization') || '';
      if (!auth.startsWith('Bearer ')) return json({ error: 'sign in first' }, 401);
      const who = await fetch(env.SUPABASE_URL + '/auth/v1/user', { headers: { Authorization: auth, apikey: env.SUPABASE_KEY } });
      if (!who.ok) return json({ error: 'sign in first' }, 401);
      const type = (req.headers.get('Content-Type') || '').split(';')[0];
      if (!TYPES[type]) return json({ error: 'only JPEG, PNG, GIF or WebP images' }, 415);
      const body = await req.arrayBuffer();
      if (body.byteLength > MAX_BYTES) return json({ error: 'image is larger than 10 MB' }, 413);
      const d = new Date();
      const key = `img/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${crypto.randomUUID()}.${TYPES[type]}`;
      await env.BUCKET.put(key, body, { httpMetadata: { contentType: type, cacheControl: 'public, max-age=31536000, immutable' } });
      return json({ url: `${url.origin}/f/${key}` });
    }

    if (req.method === 'GET' && url.pathname.startsWith('/f/')) {
      const cache = caches.default;
      const hit = await cache.match(req);
      if (hit) return hit;
      const obj = await env.BUCKET.get(decodeURIComponent(url.pathname.slice(3)));
      if (!obj) return new Response('Not found', { status: 404, headers: cors });
      const headers = new Headers(cors);
      obj.writeHttpMetadata(headers);
      headers.set('ETag', obj.httpEtag);
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      headers.set('X-Content-Type-Options', 'nosniff');
      const res = new Response(obj.body, { headers });
      ctx.waitUntil(cache.put(req, res.clone()));
      return res;
    }

    if (req.method === 'GET' && url.pathname === '/backups') {
      const user = await signedInUser(req, env);
      if (!user) return json({ error: 'sign in first' }, 401);
      const list = await env.BUCKET.list({ prefix: 'backups/' });
      return json({ backups: list.objects.map((o) => ({ name: o.key.slice(8), size: o.size })).sort((a, b) => b.name.localeCompare(a.name)) });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/backups/')) {
      const user = await signedInUser(req, env);
      if (!user) return json({ error: 'sign in first' }, 401);
      const obj = await env.BUCKET.get('backups/' + url.pathname.slice(9).replace(/[^\w.-]/g, ''));
      if (!obj) return json({ error: 'not found' }, 404);
      const b = await obj.json();
      b.pages = b.pages.filter(visibleTo(user)); // never hand out someone else's private pages
      return json(b);
    }
    if (req.method === 'POST' && url.pathname === '/backups/run') {
      const user = await signedInUser(req, env);
      if (!user) return json({ error: 'sign in first' }, 401);
      try { return json({ ok: true, result: await backup(env) }); } catch (e) { return json({ error: e.message }, 500); }
    }

    if (req.method === 'GET' && url.pathname.startsWith('/calendar/') && url.pathname.endsWith('.ics')) {
      if (!env.CAL_TOKEN || url.pathname !== `/calendar/${env.CAL_TOKEN}.ics`) return new Response('Not found', { status: 404 });
      try { return new Response(await calendarFeed(env), { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'max-age=600' } }); }
      catch (e) { return new Response('Calendar error: ' + e.message, { status: 500 }); }
    }
    if (req.method === 'GET' && url.pathname === '/calendar/link') {
      const user = await signedInUser(req, env);
      if (!user) return json({ error: 'sign in first' }, 401);
      if (!env.CAL_TOKEN || !env.SUPABASE_SERVICE_KEY) return json({ error: 'calendar feed is not set up (CAL_TOKEN)' }, 501);
      return json({ url: `${url.origin}/calendar/${env.CAL_TOKEN}.ics` });
    }
    if (req.method === 'GET' && url.pathname === '/ical') {
      const user = await signedInUser(req, env);
      if (!user) return json({ error: 'sign in first' }, 401);
      let src; try { src = new URL(url.searchParams.get('url').replace(/^webcal:/, 'https:')); } catch { return json({ error: 'bad link' }, 400); }
      if (src.protocol !== 'https:' || !ICAL_HOSTS.test(src.hostname)) return json({ error: 'use a Google, Outlook or iCloud calendar link' }, 400);
      const r = await fetch(src.toString(), { cf: { cacheTtl: 300 } });
      if (!r.ok) return json({ error: 'calendar answered ' + r.status }, 502);
      return new Response(await r.text(), { headers: { ...cors, 'Content-Type': 'text/calendar; charset=utf-8' } });
    }
    if (req.method === 'POST' && url.pathname === '/notify/test') {
      const user = await signedInUser(req, env);
      if (!user) return json({ error: 'sign in first' }, 401);
      try { await sendMail(env, user.email, '🐝 Hive email test', mailHtml('Email notifications work', ['You will get emails for your reminders, meetings starting soon, and when someone @mentions you.'], env.SITE_URL, 'Open Hive')); return json({ ok: true, to: user.email }); }
      catch (e) { return json({ error: e.message }, 500); }
    }

    if (url.pathname === '/') return new Response('Hive file storage is running.', { headers: cors });
    return new Response('Not found', { status: 404, headers: cors });
  },
};
