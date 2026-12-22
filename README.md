# 🐝 Hive

> **Hive has moved.** The app is at https://hive.arsaflex.com and its code is developed in a private GitLab project. This repository is an old copy: its site only sends visitors to the new address.

A team workspace for pages, notes, and databases. It runs as a static site on GitLab Pages (https://hive.arsaflex.com), and it keeps the team's data in a free Supabase project so everyone sees the same pages.

## What's in this version

- **Pages inside pages**, with a sidebar tree. Drag pages in the sidebar to nest them. Pages have icons, covers, favorites, breadcrumbs, and backlinks.
- **Block editor**: text, 3 heading sizes, bulleted, numbered and to-do lists, toggles, quotes, callouts, code, dividers, images (upload, paste or link), sub-pages and links to pages.
  - Type `/` for the block menu. Markdown shortcuts: `#`, `##`, `###`, `-`, `1.`, `[]`, `>` (toggle), `"` (quote), ```` ``` ```` (code), `---` (divider).
  - Bold, italic, underline, strikethrough, inline code, highlight and links from the selection toolbar or with shortcuts.
  - Drag blocks by the ⋮⋮ handle, which also opens turn-into, color, duplicate, and delete.
- **Databases** with Table, Board, Gallery, List and Calendar views. Property types: text, number, select, multi-select, date, checkbox, URL, person, created time, last edited time. Filter, sort, search, hide properties per view. Every row opens as a full page.
- **Linked databases**: Relation properties link rows of two databases both ways (for example CRM contacts ↔ interviews). Rollups count, sum, average or show the latest date of linked rows. Formulas calculate from other properties, e.g. `if(prop("Interviews count") >= 2, "hot", "cold")` or `dateBetween(prop("Due"), today(), "days")`. Notion relation columns become relations when imported.
- **Inline databases and columns**: type `/inline` to put a table, board or calendar right inside a page (or `/linked` to show an existing one), and `/2 columns` or `/3 columns` for side-by-side blocks. Any block's ⋮⋮ menu has *Put in columns*.
- **File attachments**: `/file`, or drop or paste files on a page. PDF, Word, Excel, PowerPoint, OpenDocument, CSV, text, ZIP, audio and video up to 25 MB, stored in Cloudflare R2. PDFs preview inside the page.
- **Documents** (📄 tab): your pages. Use "Import files" at the bottom of the tab to add .md, CSV or a Notion export.
- **CRM** (🏢 tab): Projects, Customers, Tickets and Team as linked databases. Admins create projects and add members and customers; everyone creates tickets (To do, In progress, Waiting, Blocked, Cancelled, Done) with assignee, priority and due date. The first person to open the CRM becomes Admin; change roles in Team. Roles are enforced by the database as well (run `supabase/upgrade-3.sql` once), so employees can't change projects, customers or roles even outside the app.
- **CRM screens**: a grouped CRM menu (Dashboard; Customers and Contacts; Projects, Tickets and Statistics; Team for admins). Customers list with search, status filter and a sectioned form (company ID, address, postal code, city, country). Contacts per customer with roles (Admin, Technical, Billing). Projects list with status tabs and filters; a project opens its own page with dates, team, progress and a ticket board you can drag between statuses, plus notes. Tickets screen with tabs (All, My tickets, Open, Blocked, Resolved, Not assigned, Overdue), filters, board or list, and numbered tickets (#12). Clicking a ticket opens a window with status, assignee, due date, estimate, time spent (hours + what you did), comments and attachments. "⊞ Table" shows the plain database. If you ran `upgrade-3.sql` before this update, run it again so employees can add contacts.
- **Claude Code connection** (`mcp/`): an MCP server so Claude Code can search and write Hive documents and list, create and update tickets with your own sign-in. Setup in `mcp/README.md`.
- **Stats** (📊 in the CRM): tickets created and resolved per week, plus tables by employee, customer and project (open, blocked, overdue, average time to resolve) for the last 7, 30 or 90 days or all time. Admins see everyone; employees see their own projects.
- **Account** (bottom left): your name and job title, change password, appearance and workspace settings, and a Connections list showing team sync, file storage, Google Calendar, email and the AI assistant.
- **Repeating meetings and stand-ups**: schedule a meeting every weekday, every day, weekly or every 2 weeks, pick attendees from the team, and choose "Stand-up" to get Yesterday / Today / Blockers notes for each person. Each meeting for the next two weeks appears on the calendar and sends email reminders. Only admins schedule meetings by default; an admin can switch this to everyone on the Meetings page.
- **Search** across titles, content and database values (Ctrl/⌘ K).
- **Trash** with restore. **Duplicate**, **Move to**, **Export to Markdown**, **Print / PDF**.
- **Import from Notion**: export a workspace or page as *Markdown & CSV* and drop the .zip into Import. Pages, sub-pages, databases and images come across.
- **Backup** of the whole workspace to one JSON file, and restore.
- **Team sync** through Supabase: sign-in, shared pages, live updates. Without Supabase it works in a single browser (IndexedDB).
- **Meetings**: schedule meetings (calendar, table and board views), add them to Google Calendar or Outlook/Apple (.ics), and meet by video inside Hive with camera, mic, screen share, a chat panel and automatic notes (live transcript, action items, chat log saved to the meeting page). Video calls are peer-to-peer and work best for up to about 6 people; automatic notes use the browser's speech recognition (Chrome or Edge).
- **Calendar and reminders** on any day, with email reminders and a calendar feed you can subscribe to from Google, Outlook or Apple. Your Google calendar can also be shown inside Hive.
- **Live co-editing**: several people can edit the same page; changes merge and you see who is on which page.
- **Comments and @mentions** on pages and blocks, with an Inbox and email notifications.
- **Page history** (restore older versions) and **nightly backups** to Cloudflare R2.
- **Private pages** only you can see, and **templates** for new pages.
- **Install as an app** on phone or desktop, with offline reading.
- **AI assistant (Claude)**: summarize a page or meeting, pull out action items, continue or improve writing, translate FR ⇄ EN, and ask questions across the whole workspace.
- Light and dark mode. Works on phones too.

## Set up (about 15 minutes, once)

### 1. Publish the site with GitLab Pages

1. Push these files to the `main` branch of the GitLab project. The pipeline in `.gitlab-ci.yml` publishes the site and tests it.
2. In **Settings → General → Visibility, project features, permissions**, set **Pages** to **Everyone**. The code stays private, and Hive has its own sign-in.
3. **Deploy → Pages** shows the address. To use your own domain, select **Add domain** there and add the DNS records it shows (this project uses `https://hive.arsaflex.com`).
4. For the live test, add `HIVE_TEST_EMAIL` and `HIVE_TEST_PASSWORD` (a test user) in **Settings → CI/CD → Variables**.

At this point Hive works, but each person's pages stay in their own browser. Do step 2 to share.

### 2. Create the shared database (Supabase, free)

1. Sign up at [supabase.com](https://supabase.com) and create a **New project** (pick the EU / Paris or Frankfurt region). Keep the database password somewhere safe.
2. Open **SQL Editor → New query**, paste everything from [`supabase/schema.sql`](supabase/schema.sql), and click **Run**.
3. **Authentication → Sign In / Providers**: keep **Email** on and turn **off** "Allow new users to sign up". Only people you invite can get in.
4. **Authentication → URL Configuration**: set **Site URL** to your site address from step 1.
5. **Project Settings → API**: copy the **Project URL** and the **anon public** key.
6. Edit [`config.js`](config.js) in this repo, paste both values, and commit:

   ```js
   window.HIVE_CONFIG = {
     supabaseUrl: 'https://abcd1234.supabase.co',
     supabaseAnonKey: 'eyJhbGciOi...',
   };
   ```

   The anon key is meant to be public. Your data is protected by sign-in and the row-level security rules in `schema.sql`. Never put the `service_role` key here.

### 3. Invite your team

In Supabase go to **Authentication → Users → Invite user** and enter each teammate's email. They get a link, land in Hive signed in, and can set a password under **Settings & sync → Change your password**. Next time they sign in with email and password, or ask for a sign-in link.

### Moving pages you already made in one browser

Before connecting Supabase: **Settings & sync → Download backup**. After connecting and signing in: **Import** and drop that file.

## Bringing your Notion pages over

In Notion, open **Settings → Workspace → Export all workspace content** (or a page's **⋯ → Export**). Choose **Markdown & CSV**, include subpages, and export. In Hive, open **Import** and drop the .zip. Large exports can be imported in parts.

## Good to know

- Free Supabase projects pause after a week with no activity. Opening the dashboard and clicking **Restore** wakes them. Regular team use keeps it awake.
- Images are stored inside pages (resized to at most 1600 px), so keep very large galleries to a minimum on the free tier (500 MB database).
- If two people edit the **same page at the same moment**, the last save wins for that page. Edits to different pages never clash.

## Roadmap

Next candidates, roughly in order:

1. Guests and read-only sharing per page
2. Synced blocks
3. Drag blocks between columns
5. Audit log and workspace analytics

## Project layout

```
index.html          app shell
styles.css          all styles
config.js           Supabase connection (fill in once)
js/app.js           routing, sidebar, pages, search, trash, settings, import UI
js/editor.js        block editor
js/database.js      databases and their views
js/importer.js      Notion export import
js/store.js         data store, browser and Supabase storage
js/util.js          Markdown, sanitizing, helpers
js/ui.js            menus, dialogs, pickers
supabase/schema.sql database table and access rules
vendor/             bundled JSZip and supabase-js (no CDN needed)
```

No build step: edit a file, commit, and GitLab Pages serves the new version.

## Image storage (Cloudflare R2, optional)

By default images are saved inside pages, which uses Supabase database space (500 MB free).
With file storage turned on, new images go to a Cloudflare R2 bucket (10 GB free, free downloads)
and pages only keep a link. Images load lazily.

1. Create a free Cloudflare account. Under **R2 Object Storage**, create a bucket named `hive-files`.
2. Under **Workers & Pages**, create a Worker named `hive-files`, choose **Edit code**, paste `cloudflare/worker.js`, and deploy it.
3. In the Worker's **Settings**:
   - **Bindings**: add an R2 bucket binding with variable name `BUCKET` and bucket `hive-files`.
   - **Variables**: add `SUPABASE_URL` and `SUPABASE_KEY` (same values as `config.js`), plus `ALLOWED_ORIGINS` = `https://hive.arsaflex.com` (separate several addresses with commas).
4. Add `filesUrl: 'https://hive-files.<your-subdomain>.workers.dev'` to `config.js`.
5. In Hive, open **Settings → Image storage → Move older images to file storage**.

Only signed-in team members can upload, because the Worker checks the Supabase session. Image links are random and unguessable, but anyone who has a link can open it.
(You can also deploy with `npx wrangler deploy` from `cloudflare/`.)

## Worker extras: backups, email, calendar feed, AI

The same Worker also runs nightly backups, email notifications, the calendar feed and the AI assistant.
Add these in the Worker's **Settings → Variables and Secrets** (use *Secret* for keys), then add a
**Cron Trigger** `*/15 * * * *` under **Settings → Triggers**:

| Name | What it is |
| --- | --- |
| `SUPABASE_SERVICE_KEY` | Supabase → Project Settings → API keys → secret key. Lets the Worker read pages for backups and emails. |
| `CAL_TOKEN` | Any long random text. Forms the private calendar feed link. |
| `BREVO_API_KEY`, `MAIL_FROM` | Free Brevo account (300 emails/day) and a sender address you verified there. |
| `SITE_URL` | `https://hive.arsaflex.com/` |
| `TIMEZONE` | `Europe/Paris` |
| `ANTHROPIC_API_KEY` | API key from console.anthropic.com. Turns on the AI assistant (Claude Opus 5.5, with Anthropic's automatic fallback model if a request is declined). |

Page text you send to the assistant goes to Anthropic to be answered. Only signed-in team members can use it.
