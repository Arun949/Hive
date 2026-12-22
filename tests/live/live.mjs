// Automated check of the LIVE Hive site. Runs in GitHub Actions (.github/workflows/live-test.yml) and GitLab CI (.gitlab-ci.yml).
// Without HIVE_TEST_EMAIL / HIVE_TEST_PASSWORD it only checks that the site loads cleanly.
// With them it signs in twice (two browsers), starts a call, checks video + chat + Add people,
// then deletes the test meeting it created.
import { chromium } from 'playwright';
import fs from 'node:fs';

const SITE = process.env.HIVE_URL || 'https://arunkumaraluru.dev/Hive/';
const EMAIL = process.env.HIVE_TEST_EMAIL, PASS = process.env.HIVE_TEST_PASSWORD;
const OUT = 'shots'; fs.mkdirSync(OUT, { recursive: true });
const results = []; const errors = [];
let expected403 = 0; // refusals the test causes on purpose
const ok = (name, pass, info = '') => { results.push({ name, pass, info }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (info ? ' - ' + info : '')); };

const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const ctx = () => browser.newContext({ viewport: { width: 1400, height: 850 }, permissions: ['camera', 'microphone'] });
const watch = (page, tag) => {
  page.on('pageerror', (e) => errors.push(`${tag} page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${tag} console: ${m.text()}`); });
};
let firstCtx = null;
async function open(tag) {
  // Each person gets their own browser profile. Local mode shares one (IndexedDB is per profile).
  const c = (process.env.HIVE_LOCAL && firstCtx) || await ctx(); firstCtx = firstCtx || c;
  const p = await c.newPage(); watch(p, tag);
  await p.goto(SITE + '?t=' + Date.now(), { waitUntil: 'networkidle' });
  return p;
}
async function signIn(p) {
  // Wait until either the sign-in form or the signed-in sidebar is visible.
  await p.waitForFunction(() => {
    const vis = (el) => el && el.offsetParent !== null;
    return vis(document.querySelector('input[autocomplete=email]')) || vis(document.querySelector('#tabMeetings'));
  }, null, { timeout: 20000 });
  if (!(await p.isVisible('input[autocomplete=email]'))) return; // local mode / already signed in
  await p.fill('input[autocomplete=email]', EMAIL);
  await p.fill('input[type=password]', PASS);
  await p.click('button:has-text("Sign in")');
  try { await p.waitForSelector('#tabMeetings', { state: 'visible', timeout: 20000 }); }
  catch (e) {
    const msg = await p.evaluate(() => [...document.querySelectorAll('#content p')].map((x) => x.textContent.trim()).filter(Boolean).join(' | '));
    throw new Error('Sign-in did not finish. Message on screen: ' + (msg || '(none)'));
  }
}
let meetingId = null, coPage = null, A, B;
try {
  // 1. Smoke test
  A = await open('A');
  await A.waitForTimeout(3000);
  const signInShown = await A.$('input[autocomplete=email]');
  ok('site loads', !!(signInShown || await A.$('#tabMeetings')), await A.title());
  if (!process.env.HIVE_LOCAL) ok('sign-in page shown to visitors', !!signInShown);
  await A.screenshot({ path: `${OUT}/1-start.png` });

  if (!EMAIL || !PASS) {
    console.log('No HIVE_TEST_EMAIL / HIVE_TEST_PASSWORD secrets: skipping sign-in and call tests.');
  } else {
    // 2. Sign in
    await signIn(A);
    ok('sign in works', true);
    await A.waitForSelector('#syncStatus');
    await A.waitForTimeout(2000);
    if (!process.env.HIVE_LOCAL) ok('synced with team', /team|synced/i.test(await A.textContent('#syncStatus')), await A.textContent('#syncStatus'));
    await A.screenshot({ path: `${OUT}/2-signed-in.png` });

    // 2b. Image storage (Cloudflare Worker + R2)
    const files = await A.evaluate(async () => {
      const base = window.HIVE_CONFIG.filesUrl;
      if (!base) return { skipped: true };
      const out = {};
      try { out.root = (await (await fetch(base + '/')).text()).slice(0, 60); } catch (e) { out.root = 'ERR ' + e.message; }
      try {
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
        const { uploadBlob } = await import('./js/files.js');
        out.url = await uploadBlob(new Blob([png], { type: 'image/png' }));
        const r = await fetch(out.url); out.get = r.status + ' ' + r.headers.get('content-type');
      } catch (e) { out.err = e.message; }
      try {
        const { uploadFile } = await import('./js/files.js');
        const f = await uploadFile(new File(['Hive automated test attachment'], 'hive-test.txt', { type: 'text/plain' }));
        const r = await fetch(f.url); out.att = r.status + ' ' + (await r.text()).slice(0, 12);
      } catch (e) { out.attErr = e.message; }
      try { const r = await fetch(base + '/upload', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: 'x' }); out.anon = r.status; } catch (e) { out.anon = 'ERR ' + e.message; }
      return out;
    });
    if (!files.skipped) {
      ok('file storage Worker is running', /running/.test(files.root || ''), files.root);
      ok('signed-in image upload works', !!files.url && /^200 image\/png/.test(files.get || ''), files.err || files.get || '');
      ok('file attachments upload (PDF, docs…)', /^200 Hive automat/.test(files.att || ''), files.attErr || files.att || '');
      ok('upload without sign-in is refused', files.anon === 401, String(files.anon));
    }

    // 2b2. Worker extras: backups (service key), calendar feed (CAL_TOKEN), email (Brevo)
    const extras = await A.evaluate(async (sendMail) => {
      if (!window.HIVE_CONFIG.filesUrl) return { skipped: true };
      const { workerFetch } = await import('./js/files.js');
      const out = {};
      const t = async (k, f) => { try { out[k] = await f(); } catch (e) { out[k] = { error: e.message }; } };
      await t('backup', () => workerFetch('/backups/run', { method: 'POST' }));
      await t('list', () => workerFetch('/backups'));
      await t('cal', () => workerFetch('/calendar/link'));
      if (sendMail) await t('mail', () => workerFetch('/notify/test', { method: 'POST' }));
      return out;
    }, ![process.env.GITHUB_EVENT_NAME, process.env.CI_PIPELINE_SOURCE].includes('schedule'));
    if (!extras.skipped) {
      if (extras.cal?.url) { try { const r = await fetch(extras.cal.url); extras.ics = { status: r.status, ok: (await r.text()).startsWith('BEGIN:VCALENDAR') }; } catch (e) { extras.ics = { status: e.message }; } } // like a calendar app would, not from the page
      ok('nightly backup can run (service key works)', !!extras.backup?.ok, extras.backup?.result || extras.backup?.error || '');
      ok('backups are listed', Array.isArray(extras.list?.backups) && extras.list.backups.length > 0, extras.list?.backups ? extras.list.backups.length + ' backups' : extras.list?.error || '');
      ok('calendar feed works', !!extras.ics?.ok, extras.ics ? 'HTTP ' + extras.ics.status : extras.cal?.error || '');
      if ('mail' in extras) ok('email sending works (Brevo)', !!extras.mail?.ok, extras.mail?.to ? 'sent to test user' : extras.mail?.error || '');
    }

    // 2c. AI assistant panel (does not call Claude, to avoid spending on every run)
    await A.click('#aiBtn');
    await A.waitForFunction(() => document.querySelector('#aiPanel .ai-quick, #aiPanel .ai-setup'), null, { timeout: 15000 }).catch(() => {});
    const ai = await A.evaluate(() => (document.querySelector('#aiPanel .ai-quick') ? 'switched on' : document.querySelector('#aiPanel .ai-setup') ? 'not set up yet' : ''));
    ok('AI assistant panel opens', !!ai, ai);
    await A.click('#aiBtn');

    // 3. Start a meeting
    await A.click('#tabMeetings'); await A.click('.app-actions button:has-text("Start a meeting now")');
    await A.waitForSelector('.call', { timeout: 15000 });
    meetingId = (await A.evaluate(() => location.hash)).replace('#/call/', '');
    await A.evaluate((id) => window.hive.store.update(id, { title: '[Automated test] ' + new Date().toISOString().slice(0, 16) }), meetingId);
    ok('start meeting', !!meetingId, meetingId);
    await A.waitForFunction(() => window.hive.store.dirty.size === 0, null, { timeout: 15000 }); // saved to the team
    await A.waitForTimeout(1000);

    // 4. Second person joins with the invite link
    B = await open('B'); await signIn(B);
    await B.goto(SITE + '#/call/' + meetingId); await B.waitForSelector('.call', { timeout: 15000 });
    const remote = async (p) => p.evaluate(() => [...document.querySelectorAll('.call video')].some((v) => !v.muted && v.videoWidth > 0));
    let connected = false;
    for (let i = 0; i < 30 && !connected; i++) { await A.waitForTimeout(1000); connected = (await remote(A)) && (await remote(B)); }
    ok('video connects both ways', connected);
    const people = await A.textContent('.call-side');
    await A.click('.ptab:has-text("People")');
    ok('People tab lists 2 people', (await A.$$eval('.call-side .chat-list .msg', (e) => e.length)) >= 2);

    // 5. Chat
    await B.click('.ptab:has-text("Chat")');
    await B.fill('.chat-box .chat-input', 'Hello from the automated test');
    await B.keyboard.press('Enter');
    await A.click('.ptab:has-text("Chat")');
    let got = false;
    for (let i = 0; i < 10 && !got; i++) { await A.waitForTimeout(500); got = (await A.textContent('.call-side')).includes('Hello from the automated test'); }
    ok('chat delivered', got);

    // 6. Add people
    await A.click('.cbtn[title="Add people"]');
    const link = await A.inputValue('.invite-link');
    ok('Add people panel + invite link', link.endsWith('#/call/' + meetingId), link);
    await A.screenshot({ path: `${OUT}/3-call.png` });
    await B.screenshot({ path: `${OUT}/4-call-second-person.png` });

    // 7. Leave
    await B.click('.cbtn.leave'); await A.waitForTimeout(1500);
    await A.click('.cbtn.leave'); await A.waitForTimeout(3000);
    await A.screenshot({ path: `${OUT}/5-after-call.png` });

    // 8. Live co-editing: both edit the same page at once, nothing is lost
    coPage = await A.evaluate(() => window.hive.store.create({ title: '[Automated test] co-editing', blocks: [{ id: 'b1', type: 'p', html: 'first' }, { id: 'b2', type: 'p', html: 'second' }] }).id);
    await A.waitForFunction(() => window.hive.store.dirty.size === 0, null, { timeout: 15000 });
    await B.waitForFunction((id) => !!window.hive.store.get(id), coPage, { timeout: 15000 });
    await A.evaluate((id) => window.hive.go(id), coPage); await B.evaluate((id) => window.hive.go(id), coPage);
    await A.waitForTimeout(1500);
    await Promise.all([
      A.evaluate((id) => { const s = window.hive.store; s.get(id).blocks[0].html = 'first edited by A'; s.touch(id); }, coPage),
      B.evaluate((id) => { const s = window.hive.store; s.get(id).blocks[1].html = 'second edited by B'; s.touch(id); }, coPage),
    ]);
    let merged = false;
    for (let i = 0; i < 20 && !merged; i++) {
      await A.waitForTimeout(500);
      const [a, b] = await Promise.all([A, B].map((p) => p.evaluate((id) => window.hive.store.get(id).blocks.map((x) => x.html).join('|'), coPage)));
      merged = a === b && a.includes('edited by A') && a.includes('edited by B');
      if (i === 19) console.log('A:', a, 'B:', b);
    }
    ok('two people editing one page: both edits kept', merged);
    ok('see who else is on the page', (await A.$$eval('.pr-av', (e) => e.length)) >= 1);
    const hist = await A.evaluate(async (id) => { try { return { n: (await window.hive.store.adapter.versions(id)).length }; } catch (e) { return { error: e.message }; } }, coPage);
    ok('page history is saved', hist.n > 0, hist.error || hist.n + ' versions');

    // Account area (bottom left): shows the signed-in email; Connections shows team sync on. Never changes the password.
    try {
      const acct = (await A.innerText('#accountBtn')).toLowerCase();
      await A.click('#accountBtn'); await A.click('.popup .mi:has-text("Connections")'); await A.waitForSelector('.conn[data-conn="supabase"]');
      const sync = await A.innerText('.conn[data-conn="supabase"] .conn-st');
      const hasPw = await A.$('.acct-nav button:has-text("Password")');
      await A.keyboard.press('Escape');
      ok('account area at the bottom left', acct.includes(process.env.HIVE_TEST_EMAIL.toLowerCase().split('@')[0]) && sync === 'Connected' && !!hasPw, 'team sync: ' + sync);
    } catch (e) { ok('account area at the bottom left', false, e.message.split('\n')[0]); }

    // Server-side roles (supabase/upgrade-3.sql): the test user is not an admin, so the database must refuse
    // a change to a CRM database. Skipped until the SQL has been run. Never changes real data (reverts if not refused).
    const rl = await A.evaluate(async () => {
      const ad = window.hive.store.adapter;
      const roles = await ad.roles();
      if (!roles) return { skip: 'upgrade-3.sql not run yet' };
      if (![...roles.values()].includes('admin')) return { skip: 'no admin yet' };
      const db = window.hive.store.all().find((p) => p.crm === 'projects' && p.kind === 'db');
      if (!db) return { skip: 'no CRM yet' };
      const { data } = await ad.client.from('pages').select('data').eq('id', db.id).single();
      const { error } = await ad.client.from('pages').update({ data: { ...data.data, liveTestProbe: Date.now() } }).eq('id', db.id);
      if (!error) await ad.client.from('pages').update({ data: data.data }).eq('id', db.id);
      return { refused: !!error && /HIVE_DENIED/.test(error.message), msg: error?.message || 'change was accepted' };
    }).catch((e) => ({ refused: false, msg: e.message }));
    if (rl.skip) console.log('SKIP server roles: ' + rl.skip);
    else { ok('database refuses CRM changes from non-admins', rl.refused, rl.msg); if (rl.refused) expected403++; } // the browser logs that refusal as a 403

    // 9. Comments sync between people
    await A.evaluate((id) => window.hive.comments.add(id, { blockId: 'b1', text: 'Automated test comment @hive-test' }), coPage);
    let seen = false;
    for (let i = 0; i < 30 && !seen; i++) { await B.waitForTimeout(500); seen = await B.evaluate((id) => (window.hive.store.get(id).comments || []).some((c) => c.text.startsWith('Automated test comment')), coPage); }
    if (!seen) console.log('DEBUG', JSON.stringify(await A.evaluate((id) => { const s = window.hive.store, p = s.get(id); return { aComments: (p.comments || []).length, dirty: [...s.dirty], status: s.status, rev: p.rev, baseRev: p.baseRev }; }, coPage)),
      JSON.stringify(await B.evaluate((id) => { const s = window.hive.store, p = s.get(id); return { bComments: (p.comments || []).length, dirty: [...s.dirty], rev: p.rev, base: s.base.get(id)?.rev }; }, coPage)));
    ok('comments reach teammates', seen);
  }
} catch (e) {
  ok('test run finished without crashing', false, e.message.split('\n')[0]);
  for (const [p, n] of [[A, 'A'], [B, 'B']]) if (p) await p.screenshot({ path: `${OUT}/crash-${n}.png` }).catch(() => {});
} finally {
  if (coPage && A) { await A.evaluate((id) => window.hive.store.destroy(id), coPage).catch(() => {}); }
  if (meetingId && A) {
    await A.evaluate((id) => window.hive.store.destroy(id), meetingId).catch(() => {});
    await A.waitForTimeout(2000);
    console.log('Cleaned up test meeting ' + meetingId);
  }
  const ignorable = /favicon|Failed to load resource: the server responded with a status of (404|401)/i; // 401 = our own "upload without sign-in" check
  let real = errors.filter((e) => !ignorable.test(e));
  real = real.filter((e) => !(/status of 403/.test(e) && expected403-- > 0));
  ok('no JavaScript errors', real.length === 0, real.slice(0, 5).join(' | '));
  await browser.close();
  const failed = results.filter((r) => !r.pass);
  const md = ['## Hive live test', '', `Site: ${SITE}`, '', ...results.map((r) => `- ${r.pass ? '✅' : '❌'} ${r.name}${r.info ? ` (${r.info})` : ''}`)].join('\n');
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
  fs.writeFileSync(`${OUT}/results.md`, md + '\n');
  process.exit(failed.length ? 1 : 0);
}
