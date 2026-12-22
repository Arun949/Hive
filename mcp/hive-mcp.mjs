#!/usr/bin/env node
// Hive MCP server: lets Claude Code (or any MCP client) read and update Hive with your own sign-in.
// Documents: search, read, create, append. CRM: list projects, list/create/update tickets, log time, comment.
// It signs in to Supabase as you, so the same rules apply as in the app (private pages, admin-only changes).
//
//   cd mcp && npm install
//   claude mcp add hive -e HIVE_EMAIL=you@company.com -e HIVE_PASSWORD=... -- node /path/to/Hive/mcp/hive-mcp.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';

const here = dirname(fileURLToPath(import.meta.url));

/* ---------- connection ---------- */
function settings() {
  let url = process.env.HIVE_SUPABASE_URL, key = process.env.HIVE_SUPABASE_KEY;
  if (!url || !key) {
    try {
      const cfg = readFileSync(join(here, '..', 'config.js'), 'utf8');
      url = url || cfg.match(/supabaseUrl:\s*'([^']+)'/)?.[1];
      key = key || cfg.match(/supabaseAnonKey:\s*'([^']+)'/)?.[1];
    } catch { /* no config.js next to us */ }
  }
  return { url, key, email: process.env.HIVE_EMAIL, password: process.env.HIVE_PASSWORD };
}
let client = null, me = '';
async function db() {
  if (client) return client;
  const s = settings();
  if (!s.url || !s.key) throw new Error('Hive connection missing: set HIVE_SUPABASE_URL and HIVE_SUPABASE_KEY, or run from the Hive repo (config.js).');
  if (!s.email || !s.password) throw new Error('Set HIVE_EMAIL and HIVE_PASSWORD (your Hive sign-in) in the MCP server settings.');
  const c = createClient(s.url, s.key, { auth: { persistSession: false, autoRefreshToken: true } });
  const { error } = await c.auth.signInWithPassword({ email: s.email, password: s.password });
  if (error) throw new Error('Hive sign-in failed: ' + error.message);
  client = c; me = s.email.toLowerCase();
  return c;
}

/* ---------- pages ---------- */
const uid = () => Date.now().toString(36).slice(-6) + Math.random().toString(36).slice(2, 12);
let cache = null, cacheAt = 0;
async function allPages(fresh = false) {
  if (cache && !fresh && Date.now() - cacheAt < 15000) return cache;
  const c = await db(); const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await c.from('pages').select('data').range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...data.map((r) => r.data));
    if (data.length < 1000) break;
  }
  cache = new Map(out.map((p) => [p.id, p])); cacheAt = Date.now();
  return cache;
}
const isTrashed = (pages, p) => { for (let x = p, n = 0; x && n < 50; x = pages.get(x.parentId), n++) if (x.trashed) return true; return false; };
async function save(list) {
  const c = await db();
  const now = Date.now();
  const rows = list.map((p) => { p.baseRev = p.rev || null; p.rev = uid(); p.updatedAt = now; p.updatedBy = me; p.clientId = 'claude-code'; return { id: p.id, data: p, updated_at: new Date(now).toISOString() }; });
  const { error } = await c.from('pages').upsert(rows);
  if (error) throw new Error(/HIVE_DENIED/.test(error.message) ? error.message.replace(/^.*HIVE_DENIED:\s*/, 'Not allowed: ') : error.message);
  if (cache) list.forEach((p) => cache.set(p.id, p));
}
function newPage(pages, data) {
  const kids = [...pages.values()].filter((x) => x.parentId === (data.parentId || null));
  const now = Date.now();
  return { id: uid(), parentId: null, kind: 'page', title: '', icon: '', cover: '', blocks: [], props: {}, favorite: false, trashed: 0,
    order: kids.length ? Math.max(...kids.map((s) => s.order ?? 0)) + 1 : 0, createdAt: now, updatedAt: now, createdBy: me, ...data };
}

/* ---------- text <-> blocks ---------- */
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function inline(s) {
  const codes = [];
  let out = esc(s).replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => (/^(https?:|mailto:)/i.test(u) ? `<a href="${u}">${t}</a>` : t))
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<i>$2</i>').replace(/~~([^~]+)~~/g, '<s>$1</s>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}
export function mdToBlocks(md = '') {
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n'), out = [];
  const B = (type, html, extra = {}) => out.push({ id: uid(), type, html, ...extra });
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]; let m;
    if (!t.trim()) continue;
    if (t.startsWith('```')) { const code = []; for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]); B('code', esc(code.join('\n')), { lang: t.slice(3).trim() }); continue; }
    if ((m = t.match(/^(#{1,3})\s+(.*)$/))) { B('h' + m[1].length, inline(m[2])); continue; }
    if (/^(-{3,}|\*{3,})\s*$/.test(t)) { B('divider', ''); continue; }
    if ((m = t.match(/^\s*[-*+]\s+\[([ xX])\]\s*(.*)$/))) { B('todo', inline(m[2]), { checked: m[1] !== ' ' }); continue; }
    if ((m = t.match(/^\s*[-*+]\s+(.*)$/))) { B('bullet', inline(m[1])); continue; }
    if ((m = t.match(/^\s*\d+[.)]\s+(.*)$/))) { B('number', inline(m[1])); continue; }
    if ((m = t.match(/^>\s?(.*)$/))) { B('quote', inline(m[1])); continue; }
    B('p', inline(t));
  }
  return out;
}
const plain = (html = '') => String(html).replace(/<br\s*\/?>/g, '\n').replace(/<a [^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g, '[$2]($1)').replace(/<\/?(b|strong)>/g, '**').replace(/<\/?(i|em)>/g, '*').replace(/<\/?code>/g, '`')
  .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
function blocksToMd(blocks = [], pages, depth = 0) {
  const pad = '  '.repeat(depth);
  return blocks.map((b) => {
    const t = plain(b.html);
    switch (b.type) {
      case 'h1': return `# ${t}`; case 'h2': return `## ${t}`; case 'h3': return `### ${t}`;
      case 'bullet': return `${pad}- ${t}`; case 'number': return `${pad}1. ${t}`; case 'todo': return `${pad}- [${b.checked ? 'x' : ' '}] ${t}`;
      case 'quote': case 'callout': return `> ${t}`; case 'code': return '```' + (b.lang || '') + '\n' + t + '\n```'; case 'divider': return '---';
      case 'page': return `[page: ${pages.get(b.pageId)?.title || 'Untitled'}] (id ${b.pageId})`;
      case 'columns': return (b.cols || []).map((col) => blocksToMd(col, pages, depth)).join('\n');
      case 'image': return `![image](${b.src || ''})`; case 'file': return `[file: ${b.name || ''}](${b.url || ''})`;
      default: return t;
    }
  }).filter((x) => x !== '').join('\n');
}

/* ---------- CRM ---------- */
async function crm(fresh = false) {
  const pages = await allPages(fresh);
  const live = [...pages.values()].filter((p) => !isTrashed(pages, p));
  const get = (k) => live.find((p) => p.crm === k && p.kind === 'db');
  const c = { pages, team: get('team'), customers: get('customers'), projects: get('projects'), tickets: get('tickets') };
  if (!c.tickets) throw new Error('This Hive has no CRM yet. Open the CRM tab in the app once.');
  c.rows = (d) => (d ? live.filter((p) => p.parentId === d.id) : []);
  return c;
}
const prop = (d, key) => d?.db?.props.find((p) => p.key === key);
const optKey = (row, p) => p?.options?.find((o) => o.id === row.props?.[p.id])?.key || '';
const optName = (row, p) => p?.options?.find((o) => o.id === row.props?.[p.id])?.name || '';
const optByAny = (p, v) => p?.options?.find((o) => o.key === String(v).toLowerCase() || o.name.toLowerCase() === String(v).toLowerCase());
const linked = (row, p) => (p && row.props?.[p.id]) || [];
const titleOf = (c, id) => c.pages.get(id)?.title || '';
function findRow(c, d, ref) {
  if (!ref) return null;
  const rows = c.rows(d), r = String(ref).trim().replace(/^#/, '');
  return rows.find((x) => x.id === r) || rows.find((x) => String(x.num || '') === r) || rows.find((x) => (x.title || '').toLowerCase() === r.toLowerCase())
    || rows.find((x) => (x.title || '').toLowerCase().includes(r.toLowerCase())) || null;
}
function person(c, ref) {
  if (!ref) return null;
  const em = prop(c.team, 'email');
  if (ref === 'me') return c.rows(c.team).find((r) => String(r.props?.[em?.id] || '').toLowerCase() === me) || null;
  const r = ref.toLowerCase();
  return c.rows(c.team).find((x) => String(x.props?.[em?.id] || '').toLowerCase() === r) || c.rows(c.team).find((x) => (x.title || '').toLowerCase().includes(r)) || null;
}
// set a relation and keep the paired property on the other rows in step (same as the app)
function setRelation(c, row, p, ids, changed) {
  const before = new Set(row.props?.[p.id] || []), after = new Set(ids);
  row.props = row.props || {}; row.props[p.id] = [...after]; changed.add(row);
  const target = c.pages.get(p.target), pair = target?.db?.props.find((x) => x.id === p.pair);
  if (!pair) return;
  for (const id of new Set([...before, ...after])) {
    if (before.has(id) === after.has(id)) continue;
    const o = c.pages.get(id); if (!o) continue;
    o.props = o.props || {};
    const cur = (o.props[pair.id] || []).filter((x) => x !== row.id);
    if (after.has(id)) cur.push(row.id);
    o.props[pair.id] = cur; changed.add(o);
  }
}
function ticketSummary(c, t) {
  const T = c.tickets, hrs = (t.timeLog || []).reduce((s, e) => s + (+e.h || 0), 0);
  return { id: t.id, num: t.num || null, title: t.title || 'Untitled', status: optName(t, prop(T, 'status')), priority: optName(t, prop(T, 'priority')),
    due: t.props?.[prop(T, 'due')?.id] || null, project: linked(t, prop(T, 'project')).map((id) => titleOf(c, id)).join(', ') || null,
    customer: linked(t, prop(T, 'customer')).map((id) => titleOf(c, id)).join(', ') || null,
    assignee: linked(t, prop(T, 'assignee')).map((id) => titleOf(c, id)).join(', ') || null, hoursLogged: hrs || 0 };
}

/* ---------- server ---------- */
const server = new McpServer({ name: 'hive', version: '1.0.0' });
const ok = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });
const tool = (name, description, inputSchema, fn, annotations = {}) => server.registerTool(name, { description, inputSchema, annotations }, async (args) => {
  try { return ok(await fn(args)); } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] }; }
});

tool('search_pages', 'Search Hive documents and database rows by title and text. Returns ids to use with read_page.',
  { query: z.string().describe('Words to look for'), limit: z.number().int().min(1).max(50).optional() },
  async ({ query, limit = 15 }) => {
    const pages = await allPages(), q = query.toLowerCase();
    const hits = [];
    for (const p of pages.values()) {
      if (isTrashed(pages, p)) continue;
      const title = (p.title || '').toLowerCase(), body = (p.blocks || []).map((b) => plain(b.html)).join(' ').toLowerCase();
      const score = title.includes(q) ? 2 : body.includes(q) ? 1 : 0;
      if (score) hits.push({ score, p, body });
    }
    hits.sort((a, b) => b.score - a.score || (b.p.updatedAt || 0) - (a.p.updatedAt || 0));
    return hits.slice(0, limit).map(({ p, body }) => ({ id: p.id, title: p.title || 'Untitled', kind: p.kind, in: titleOf({ pages }, p.parentId) || null,
      snippet: body.includes(q) ? '…' + body.slice(Math.max(0, body.indexOf(q) - 60), body.indexOf(q) + 100) + '…' : null }));
  }, { readOnlyHint: true });

tool('list_documents', 'List top-level Hive documents (the Documents tab), or the sub-pages of one page.',
  { parentId: z.string().optional().describe('Page id; leave out for the top level') },
  async ({ parentId }) => {
    const pages = await allPages();
    return [...pages.values()].filter((p) => (p.parentId || null) === (parentId || null) && !p.crm && !p.meetings && !isTrashed(pages, p))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((p) => ({ id: p.id, title: p.title || 'Untitled', kind: p.kind, children: [...pages.values()].filter((x) => x.parentId === p.id).length }));
  }, { readOnlyHint: true });

tool('read_page', 'Read one Hive page as Markdown, with its properties and comments.',
  { id: z.string() },
  async ({ id }) => {
    const pages = await allPages(true), p = pages.get(id);
    if (!p) throw new Error('No page with id ' + id);
    const par = pages.get(p.parentId);
    const props = {};
    for (const pr of par?.db?.props || []) {
      if (pr.type === 'title') continue;
      const v = p.props?.[pr.id]; if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue;
      props[pr.name] = pr.type === 'relation' ? [].concat(v).map((x) => titleOf({ pages }, x)) : pr.options ? [].concat(v).map((x) => pr.options.find((o) => o.id === x)?.name || x).join(', ') : v;
    }
    const kids = [...pages.values()].filter((x) => x.parentId === p.id && !x.trashed).map((x) => ({ id: x.id, title: x.title || 'Untitled' }));
    return [`# ${p.title || 'Untitled'}`, `id: ${p.id}${par ? ` · in: ${par.title}` : ''}${p.num ? ` · #${p.num}` : ''}`,
      Object.keys(props).length ? 'Properties: ' + JSON.stringify(props) : '', '', blocksToMd(p.blocks || [], pages),
      p.timeLog?.length ? '\nTime spent:\n' + p.timeLog.map((e) => `- ${e.h} h ${e.note || ''} (${e.by || ''})`).join('\n') : '',
      (p.comments || []).filter((x) => !x.resolved).length ? '\nComments:\n' + p.comments.filter((x) => !x.resolved).map((x) => `- ${x.by}: ${x.text}`).join('\n') : '',
      kids.length ? '\nSub-pages:\n' + kids.map((k) => `- ${k.title} (id ${k.id})`).join('\n') : ''].filter((x) => x !== '').join('\n');
  }, { readOnlyHint: true });

tool('create_page', 'Create a Hive document from Markdown. Leave parentId out to add it to the top of Documents.',
  { title: z.string(), markdown: z.string().optional(), parentId: z.string().optional(), icon: z.string().optional() },
  async ({ title, markdown = '', parentId, icon = '📄' }) => {
    const pages = await allPages(true);
    if (parentId && !pages.get(parentId)) throw new Error('No page with id ' + parentId);
    const p = newPage(pages, { title, icon, parentId: parentId || null, blocks: mdToBlocks(markdown) });
    await save([p]);
    return { created: p.id, title };
  });

tool('append_to_page', 'Add Markdown to the end of an existing Hive page.',
  { id: z.string(), markdown: z.string() },
  async ({ id, markdown }) => {
    const pages = await allPages(true), p = pages.get(id);
    if (!p) throw new Error('No page with id ' + id);
    p.blocks = [...(p.blocks || []), ...mdToBlocks(markdown)];
    await save([p]);
    return { updated: id, blocks: p.blocks.length };
  });

tool('list_projects', 'List CRM projects with status, customers, team and open tickets.', {},
  async () => {
    const c = await crm(true), P = c.projects;
    return c.rows(P).map((p) => {
      const ts = linked(p, prop(P, 'tickets')).map((id) => c.pages.get(id)).filter(Boolean);
      return { id: p.id, title: p.title, status: optName(p, prop(P, 'status')), customers: linked(p, prop(P, 'customers')).map((id) => titleOf(c, id)),
        team: linked(p, prop(P, 'members')).map((id) => titleOf(c, id)), due: p.props?.[prop(P, 'due')?.id] || null,
        openTickets: ts.filter((t) => !['done', 'cancelled'].includes(optKey(t, prop(c.tickets, 'status')))).length, tickets: ts.length };
    });
  }, { readOnlyHint: true });

tool('list_tickets', 'List CRM tickets. Filter by status (todo, progress, waiting, blocked, cancelled, done, or "open"), assignee ("me", a name or email), project or customer.',
  { status: z.string().optional(), assignee: z.string().optional(), project: z.string().optional(), customer: z.string().optional(), limit: z.number().int().min(1).max(200).optional() },
  async ({ status, assignee, project, customer, limit = 50 }) => {
    const c = await crm(true), T = c.tickets;
    let list = c.rows(T);
    if (status) list = list.filter((t) => { const k = optKey(t, prop(T, 'status')) || 'todo'; return status === 'open' ? !['done', 'cancelled'].includes(k) : k === (optByAny(prop(T, 'status'), status)?.key || status); });
    if (assignee) { const who = person(c, assignee); list = who ? list.filter((t) => linked(t, prop(T, 'assignee')).includes(who.id)) : []; }
    if (project) { const p = findRow(c, c.projects, project); list = p ? list.filter((t) => linked(t, prop(T, 'project')).includes(p.id)) : []; }
    if (customer) { const cu = findRow(c, c.customers, customer); list = cu ? list.filter((t) => linked(t, prop(T, 'customer')).includes(cu.id)) : []; }
    return list.sort((a, b) => (b.num || 0) - (a.num || 0)).slice(0, limit).map((t) => ticketSummary(c, t));
  }, { readOnlyHint: true });

tool('create_ticket', 'Create a CRM ticket. project, customer and assignee accept a name; assignee also accepts "me" or an email.',
  { title: z.string(), description: z.string().optional(), project: z.string().optional(), customer: z.string().optional(), assignee: z.string().optional(),
    priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(), status: z.enum(['todo', 'progress', 'waiting', 'blocked']).optional(), due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() },
  async (a) => {
    const c = await crm(true), T = c.tickets, changed = new Set();
    const num = Math.max(0, ...c.rows(T).map((x) => x.num || 0)) + 1;
    const t = newPage(c.pages, { parentId: T.id, num, title: a.title, icon: '🎫', blocks: mdToBlocks(a.description || ''),
      props: { [prop(T, 'status').id]: optByAny(prop(T, 'status'), a.status || 'todo')?.id || '', [prop(T, 'priority').id]: optByAny(prop(T, 'priority'), a.priority || 'medium')?.id || '', [prop(T, 'due').id]: a.due || '' } });
    c.pages.set(t.id, t);
    const proj = a.project && findRow(c, c.projects, a.project); if (a.project && !proj) throw new Error('No project matches "' + a.project + '"');
    let cust = a.customer && findRow(c, c.customers, a.customer); if (a.customer && !cust) throw new Error('No customer matches "' + a.customer + '"');
    if (!cust && proj) cust = c.pages.get(linked(proj, prop(c.projects, 'customers'))[0]);
    const who = person(c, a.assignee || 'me'); if (a.assignee && !who) throw new Error('No team member matches "' + a.assignee + '"');
    changed.add(t);
    if (proj) setRelation(c, t, prop(T, 'project'), [proj.id], changed);
    if (cust) setRelation(c, t, prop(T, 'customer'), [cust.id], changed);
    if (who) setRelation(c, t, prop(T, 'assignee'), [who.id], changed);
    await save([...changed]);
    return { created: ticketSummary(c, t) };
  });

tool('update_ticket', 'Update a CRM ticket by #number, id or title: status, assignee, priority, due date; add a comment; log time spent.',
  { ticket: z.string().describe('#12, the id, or the title'), status: z.enum(['todo', 'progress', 'waiting', 'blocked', 'cancelled', 'done']).optional(),
    assignee: z.string().optional(), priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(), due: z.string().optional().describe('YYYY-MM-DD, or "" to clear'),
    comment: z.string().optional(), hours: z.number().positive().optional().describe('Time spent to log'), hoursNote: z.string().optional() },
  async (a) => {
    const c = await crm(true), T = c.tickets, t = findRow(c, T, a.ticket), changed = new Set();
    if (!t) throw new Error('No ticket matches "' + a.ticket + '"');
    t.props = t.props || {};
    if (a.status) {
      t.props[prop(T, 'status').id] = optByAny(prop(T, 'status'), a.status).id;
      if (a.status === 'done' && !t.resolvedAt) { t.resolvedAt = Date.now(); t.resolvedBy = me; }
      if (a.status !== 'done') { delete t.resolvedAt; delete t.resolvedBy; }
    }
    if (a.priority) t.props[prop(T, 'priority').id] = optByAny(prop(T, 'priority'), a.priority).id;
    if (a.due !== undefined) t.props[prop(T, 'due').id] = a.due;
    if (a.assignee !== undefined) { const who = a.assignee ? person(c, a.assignee) : null; if (a.assignee && !who) throw new Error('No team member matches "' + a.assignee + '"'); setRelation(c, t, prop(T, 'assignee'), who ? [who.id] : [], changed); }
    if (a.comment) t.comments = [...(t.comments || []), { id: uid(), blockId: null, parent: null, by: me, text: a.comment.trim(), ts: Date.now(), resolved: false, mentions: [] }];
    if (a.hours) t.timeLog = [...(t.timeLog || []), { id: uid(), h: a.hours, note: a.hoursNote || '', by: me, at: Date.now() }];
    changed.add(t);
    await save([...changed]);
    return { updated: ticketSummary(c, t) };
  });

if (process.argv.includes('--check')) {
  // quick self-test: sign in and count what we can see
  const c = await crm(true).catch((e) => { console.error(e.message); process.exit(1); });
  console.log(`Signed in as ${me}. ${c.pages.size} pages, ${c.rows(c.projects).length} projects, ${c.rows(c.tickets).length} tickets.`);
  process.exit(0);
}
await server.connect(new StdioServerTransport());
