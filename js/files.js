import { allBlocks } from './util.js';
// Image storage. If config.js has `filesUrl` (the Hive file Worker in front of Cloudflare R2),
// images are uploaded there and pages only keep a link. Otherwise they stay inside the page.
const cfg = () => window.HIVE_CONFIG || {};
export const filesEnabled = () => !!cfg().filesUrl;

async function token() {
  const ad = window.hive?.store?.adapter;
  if (!ad?.client) return '';
  const { data } = await ad.client.auth.getSession();
  return data.session?.access_token || '';
}

// Call the Hive Worker as the signed-in user.
export async function workerFetch(path, init = {}) {
  const res = await fetch(cfg().filesUrl.replace(/\/$/, '') + path, { ...init, headers: { ...(init.headers || {}), Authorization: 'Bearer ' + (await token()) } });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || 'request failed (' + res.status + ')');
  return out;
}

export async function workerText(path) {
  const res = await fetch(cfg().filesUrl.replace(/\/$/, '') + path, { headers: { Authorization: 'Bearer ' + (await token()) } });
  const txt = await res.text();
  if (!res.ok) { let m = txt; try { m = JSON.parse(txt).error; } catch {} throw new Error(m || 'request failed (' + res.status + ')'); }
  return txt;
}

export function dataUrlToBlob(u) {
  const [head, b64] = u.split(',');
  const type = (head.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
  const bin = atob(b64); const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type });
}

// Upload a Blob; returns the public URL. Throws on failure.
export async function uploadBlob(blob) {
  const res = await fetch(cfg().filesUrl.replace(/\/$/, '') + '/upload', {
    method: 'POST',
    headers: { 'Content-Type': blob.type, Authorization: 'Bearer ' + (await token()) },
    body: blob,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.url) throw new Error(out.error || 'upload failed (' + res.status + ')');
  return out.url;
}

// Turn a picked/pasted image (already downscaled to a data URL) into what a page should store.
export async function storeImage(dataUrl) {
  if (!filesEnabled() || !dataUrl.startsWith('data:image/')) return dataUrl;
  try { return await uploadBlob(dataUrlToBlob(dataUrl)); }
  catch (e) { console.warn('Image upload failed, keeping it inside the page:', e.message); return dataUrl; }
}

// Move every image that is still inside a page (data URL) to file storage.
export async function moveImagesToStorage(store, onProgress = () => {}) {
  const jobs = [];
  for (const p of store.all()) {
    if (typeof p.cover === 'string' && p.cover.startsWith('data:image/')) jobs.push({ p, get: () => p.cover, set: (u) => { p.cover = u; } });
    for (const b of allBlocks(p.blocks)) {
      if (b.type === 'image' && typeof b.src === 'string' && b.src.startsWith('data:image/')) jobs.push({ p, get: () => b.src, set: (u) => { b.src = u; } });
    }
  }
  let done = 0, failed = 0, saved = 0;
  for (const j of jobs) {
    try { const src = j.get(); const url = await uploadBlob(dataUrlToBlob(src)); saved += src.length; j.set(url); store.touch(j.p.id, true); }
    catch (e) { failed++; console.warn(e); }
    onProgress(++done, jobs.length);
  }
  await store.flush?.();
  return { total: jobs.length, failed, savedBytes: Math.round(saved * 0.75) };
}

// Attachments (PDF, Office files, CSV…). Returns { url, name, size, type }.
export const FILE_ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.rtf,.txt,.md,.csv,.json,.zip,.mp3,.m4a,.wav,.mp4,.mov';
export async function uploadFile(file) {
  if (!filesEnabled()) throw new Error('File attachments need the shared Hive file storage.');
  if (file.size > 25 * 1024 * 1024) throw new Error('“' + file.name + '” is larger than 25 MB.');
  let res;
  try {
    res = await fetch(cfg().filesUrl.replace(/\/$/, '') + '/upload-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name), Authorization: 'Bearer ' + (await token()) },
      body: file,
    });
  } catch { throw new Error('Could not reach the file storage. If this keeps happening, the Hive Worker needs its latest code (cloudflare/worker.js).'); }
  const out = await res.json().catch(() => ({}));
  if (res.status === 404) throw new Error('The Hive Worker needs its latest code (cloudflare/worker.js) for attachments.');
  if (!res.ok || !out.url) throw new Error(out.error || 'upload failed (' + res.status + ')');
  return out;
}
export const fmtSize = (n = 0) => (n < 1024 ? n + ' B' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB');
