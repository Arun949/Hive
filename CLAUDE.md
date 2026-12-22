# Hive: notes for Claude Code

Hive is an all-in-one company app for employees: Notion-like pages and databases, a CRM (projects, customers, tickets, team), stats, meetings with daily stand-ups, and an account area. It is a static site on GitLab Pages (https://hive.arsaflex.com), and the code is in the private GitLab project gitlab.com/arsa-energy-group/hive. The old GitHub repo and its site (https://arunkumaraluru.dev/Hive/) are no longer the source. Shared data lives in Supabase. Files live in Cloudflare R2 through a Worker.

## Stack and layout

- Plain HTML, CSS and ES modules. There's no build step and no framework. Vendored libraries are in `vendor/` (supabase-js, JSZip). Don't add a CDN or a bundler.
- `index.html` loads `js/app.js?v=N` and `styles.css?v=N`. **Bump `v=N` in index.html and `CACHE = 'hive-vN'` in `sw.js` on every release**, or browsers keep the old files. Add any new js file to the SHELL list in `sw.js`.
- **Never `import './app.js'` from another module.** index.html loads it with `?v=N`, so a plain import loads the app twice and freezes the page. Shared helpers go in `ui.js` or `util.js`.
- Main modules:
  - `store.js`: the Store, plus a LocalAdapter (IndexedDB, used when not signed in) and a SupabaseAdapter (team sync, three-way merge, revisions, presence).
  - `app.js`: sidebar, routing, page rendering and settings.
  - `editor.js`: the block editor (columns, inline databases, file blocks).
  - `database.js`: views, relations, rollups and formulas (`formula.js`, no eval).
  - `crm.js`: CRM and stats.
  - `crmviews.js`: CRM screens (Customers, Contacts, Projects list and project page with its ticket board, Tickets with tabs and filters, ticket window with time log, comments, attachments, Team). `renderPage` routes the CRM databases and project rows here; "⊞ Table" shows the plain database. `upgradeCrm()` (admins) adds the Contacts db, extra customer fields, ticket estimate and ticket numbers.
  - `appui.js`: shared app-screen pieces (header, buttons, KPIs, panels, pills, avatars, form fields).
  - `meetings.js`: meetings, video calls, reminders, repeating meetings and stand-ups.
  - `account.js`: the account button and window at the bottom left.
  - Others: `ai.js`, `comments.js`, `files.js`, `calsync.js`, `importer.js`, `templates.js`.
- `mcp/hive-mcp.mjs`: MCP server for Claude Code (Node, its own package.json and node_modules; signs in with the user's Hive account through supabase-js). Writes must set `rev`/`baseRev`/`updatedAt` like the Store does. Keep its block types (`p`, `h1`-`h3`, `bullet`, `number`, `todo`, `quote`, `code`, `divider`) in step with `util.js`.
- Everything is a "page" object: `{id, parentId, kind:'page'|'db', title, blocks, props, ...}`. Databases are pages with `kind:'db'` and `db.props` / `db.views`. Rows are child pages.
- The CRM uses hidden pages marked `crm:'home'|'team'|'customers'|'projects'|'tickets'|'stats'`. Find CRM properties by their `key`, never by name.
- The Meetings database is the page with `meetings:true`. Repeating meetings are rules in `db.series`. `fillSeries()` creates the next 14 days of meetings, with fixed ids `ms<seriesId><yyyymmdd>`.

## Roles

- The first person to open the CRM becomes Admin. Roles are set in the CRM Team table.
- Only admins create projects and schedule meetings. An admin can let everyone schedule (`meetingsDb.scheduleBy = 'everyone'`).
- The database enforces roles too (`supabase/upgrade-3.sql`): table `public.roles` (email → admin/employee), kept in step with the Team table by the `pages_enforce_roles` trigger. Employees may create and edit tickets, write and comment in project/customer pages, edit their own name and job title, and change views. Everything else in the CRM, plus `scheduleBy`/`series` on the Meetings database, is admin only. A refused save raises `HIVE_DENIED: ...`; the Store then saves page by page, puts refused pages back to the server copy and shows the message.
- When you change what employees may do, change both the app (`isAdmin`, `canSchedule`) and the trigger, and test the SQL against a local Postgres.

## Run and test

- Local: `python3 -m http.server 8000`, then open http://localhost:8000. With no sign-in it runs in browser-only mode.
- Live check: the `live-test` job (`.gitlab-ci.yml`, `tests/live/live.mjs`, Playwright) runs after each publish from main, on a pipeline schedule, and on demand. It uses the group's runners on the team's Macs, so one must be on. It signs in as a test user (GitLab CI/CD variables HIVE_TEST_EMAIL and HIVE_TEST_PASSWORD) and runs 24 checks. It deliberately doesn't open the CRM, because the test user would become Admin.
- Pushing to `main` publishes through the `pages` job, which copies only the site files. Add new top-level site files to its list.

## Rules

- Never commit secrets: no keys, tokens or passwords. Only the Supabase URL and publishable key in `config.js` are public by design.
- Worker secrets (SUPABASE_SERVICE_KEY, BREVO_API_KEY, ANTHROPIC_API_KEY, CAL_TOKEN, ...) live only in Cloudflare. `cloudflare/worker.js` changes must be pasted into the Cloudflare dashboard (worker "hive-files") by the owner.
- Database changes go in a new `supabase/upgrade-N.sql` that the owner runs in the Supabase SQL editor.
- Keep private startup documents (Strategy / Operations imports) out of this repo.
- Update the README's feature list when you add a feature.
