// Hive file storage: a tiny Cloudflare Worker in front of an R2 bucket.
// POST /upload  (signed-in Hive users only; checked against Supabase)  -> { url }
// GET  /f/<key> (public, long-cached; keys are random and unguessable)
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };

export default {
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

    if (url.pathname === '/') return new Response('Hive file storage is running.', { headers: cors });
    return new Response('Not found', { status: 404, headers: cors });
  },
};
