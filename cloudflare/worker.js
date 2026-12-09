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

    if (url.pathname === '/') return new Response('Hive file storage is running.', { headers: cors });
    return new Response('Not found', { status: 404, headers: cors });
  },
};
