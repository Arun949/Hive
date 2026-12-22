// Hive file storage: a tiny Cloudflare Worker in front of an R2 bucket.
// POST /upload  (signed-in Hive users only; checked against Supabase)  -> { url }
// GET  /f/<key> (public, long-cached; keys are random and unguessable)
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };
// Attachments, allowed by file extension. No HTML or SVG: they could run scripts from this domain.
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const FILE_TYPES = {
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', csv: 'text/csv; charset=utf-8', json: 'application/json',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation',
  rtf: 'application/rtf', zip: 'application/zip', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', mp4: 'video/mp4', mov: 'video/quicktime',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
};
const INLINE_OK = new Set(['pdf', 'txt', 'md', 'csv', 'json', 'mp3', 'm4a', 'wav', 'mp4', 'mov', 'jpg', 'jpeg', 'png', 'gif', 'webp']);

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

// ---------- AI assistant (Claude) ----------
// The Worker is pasted into the Cloudflare dashboard with no build step, so it calls the
// Anthropic Messages API with plain fetch instead of the npm SDK.
const AI_MODEL = 'claude-opus-5-5';
const AI_MAX_CHARS = 400000; // about 100k tokens of page text
const AI_TASKS = {
  summary: 'Summarize this page in a few short paragraphs, then list the key points as bullets.',
  actions: 'List every action item, decision and owner you can find in this page as a Markdown to-do list ("- [ ] ..."). Put the owner and due date in brackets when the page mentions them. If there are none, say so.',
  continue: 'Continue writing this page from where it ends, in the same voice, language and format. Return only the new text.',
  improve: 'Rewrite this page so it is clearer and better organised, keeping every fact and the same language. Return the full rewritten page.',
  translate: 'Translate this page. If it is in French, translate to English; otherwise translate to French. Keep the Markdown structure.',
};
const AI_SYSTEM = `You are the assistant inside Hive, a small team workspace (pages, databases, meetings).
Answer in Markdown that Hive can turn into blocks: headings (#, ##, ###), paragraphs, "- " bullets, "1. " lists, "- [ ] " to-dos, "> " quotes and fenced code. No tables, no HTML.
Reply in the language of the user's request unless they ask otherwise. Be concise and concrete.
When answering from workspace pages, name the page titles you used. If the pages do not contain the answer, say so plainly instead of guessing.`;

function aiPrompt(body) {
  const clip = (s, n) => (s.length > n ? s.slice(0, n) + '\n\n[... cut for length ...]' : s);
  const parts = [];
  if (Array.isArray(body.workspace) && body.workspace.length) {
    let budget = AI_MAX_CHARS; const docs = [];
    for (const d of body.workspace) {
      const text = `<page title="${String(d.title || 'Untitled').replace(/"/g, "'")}">\n${String(d.md || '')}\n</page>`;
      if (text.length > budget) break;
      budget -= text.length; docs.push(text);
    }
    parts.push('<workspace>\n' + docs.join('\n') + '\n</workspace>');
  }
  if (body.page) parts.push(`<current_page title="${String(body.page.title || 'Untitled').replace(/"/g, "'")}">\n${clip(String(body.page.md || ''), AI_MAX_CHARS)}\n</current_page>`);
  const ask = AI_TASKS[body.task] || String(body.prompt || '').slice(0, 4000);
  if (body.task && body.prompt) parts.push('Extra instructions: ' + String(body.prompt).slice(0, 4000));
  parts.push(ask);
  return parts.join('\n\n');
}

// Streams the answer back as NDJSON lines: {t:"text"} | {reset:true} | {stop:"refusal"} | {error:"..."} | {done:true}
async function aiStream(env, body) {
  const upstream = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: AI_MODEL,
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      fallbacks: 'default', // if Claude Opus 5.5 declines, Anthropic re-runs it on its recommended fallback model
      system: AI_SYSTEM,
      messages: [{ role: 'user', content: aiPrompt(body) }],
      stream: true,
    }),
  });
  const enc = new TextEncoder();
  const line = (o) => enc.encode(JSON.stringify(o) + '\n');
  if (!upstream.ok) {
    let msg = 'Claude answered ' + upstream.status;
    try { msg = (await upstream.json()).error?.message || msg; } catch {}
    return new ReadableStream({ start(c) { c.enqueue(line({ error: msg })); c.close(); } });
  }
  const reader = upstream.body.getReader(); const dec = new TextDecoder();
  return new ReadableStream({
    async start(c) {
      let buf = ''; let stop = null;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const evt = buf.slice(0, i); buf = buf.slice(i + 2);
            const data = evt.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
            if (!data) continue;
            let e; try { e = JSON.parse(data); } catch { continue; }
            if (e.type === 'content_block_start' && e.content_block?.type === 'fallback') c.enqueue(line({ reset: true }));
            else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') c.enqueue(line({ t: e.delta.text }));
            else if (e.type === 'message_delta' && e.delta?.stop_reason) stop = e.delta.stop_reason;
            else if (e.type === 'error') c.enqueue(line({ error: e.error?.message || 'Claude stream error' }));
          }
        }
        if (stop === 'refusal') c.enqueue(line({ stop: 'refusal' }));
        else c.enqueue(line({ done: true, stop }));
      } catch (err) { c.enqueue(line({ error: String(err.message || err) })); }
      c.close();
    },
  });
}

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
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Filename',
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

    if (req.method === 'POST' && url.pathname === '/upload-file') {
      if (allowed.length && !allowed.includes(origin)) return json({ error: 'origin not allowed' }, 403);
      const user = await signedInUser(req, env);
      if (!user) return json({ error: 'sign in first' }, 401);
      let name = ''; try { name = decodeURIComponent(req.headers.get('X-Filename') || ''); } catch {}
      name = name.replace(/[\\/\u0000-\u001f"<>|:*?]+/g, '_').trim().slice(0, 150) || 'file';
      const ext = (name.match(/\.([a-z0-9]{1,5})$/i) || [])[1]?.toLowerCase();
      if (!ext || !FILE_TYPES[ext]) return json({ error: 'this file type is not allowed (use PDF, Word, Excel, PowerPoint, OpenDocument, CSV, text, ZIP, audio or video)' }, 415);
      const body = await req.arrayBuffer();
      if (body.byteLength > MAX_FILE_BYTES) return json({ error: 'file is larger than 25 MB' }, 413);
      const d = new Date();
      const key = `files/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${crypto.randomUUID()}.${ext}`;
      const disp = `${INLINE_OK.has(ext) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`;
      await env.BUCKET.put(key, body, { httpMetadata: { contentType: FILE_TYPES[ext], contentDisposition: disp, cacheControl: 'public, max-age=31536000, immutable' }, customMetadata: { by: user.email || user.id, name } });
      return json({ url: `${url.origin}/f/${key}`, name, size: body.byteLength, type: FILE_TYPES[ext].split(';')[0] });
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
      if (!url.pathname.endsWith('.pdf')) headers.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox"); // files can never run scripts (PDF viewers break under sandbox; PDFs can't run page scripts anyway)
      headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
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

    if (req.method === 'GET' && url.pathname === '/ai') return json({ enabled: !!env.ANTHROPIC_API_KEY, model: AI_MODEL });
    if (req.method === 'POST' && url.pathname === '/ai') {
      const user = await signedInUser(req, env);
      if (!user) return json({ error: 'sign in first' }, 401);
      if (!env.ANTHROPIC_API_KEY) return json({ error: 'The AI assistant is not set up yet (ANTHROPIC_API_KEY is missing on the Worker).' }, 503);
      let body; try { body = await req.json(); } catch { return json({ error: 'bad request' }, 400); }
      if (!body.task && !String(body.prompt || '').trim()) return json({ error: 'ask something' }, 400);
      return new Response(await aiStream(env, body), { headers: { ...cors, 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' } });
    }

    if (url.pathname === '/') return new Response('Hive file storage is running.', { headers: cors });
    return new Response('Not found', { status: 404, headers: cors });
  },
};
