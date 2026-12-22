# Hive for Claude Code (MCP server)

This lets Claude Code read and update Hive for you: search and read documents, write new ones, list projects, and list, create and update tickets (status, assignee, priority, due date, comments, time spent).

It signs in with **your own Hive account**, so it can do exactly what you can do in the app. Private pages stay private, and admin-only changes stay admin-only.

## Set up (once, on your computer)

You need Node.js 20 or newer and access to the Hive project on GitLab.

```bash
git clone https://gitlab.com/arsa-energy-group/hive.git
cd hive/mcp
npm install
node hive-mcp.mjs --check        # with HIVE_EMAIL and HIVE_PASSWORD set: prints what it can see
claude mcp add hive --scope user \
  -e HIVE_EMAIL=you@company.com -e HIVE_PASSWORD='your Hive password' \
  -- node "$(pwd)/hive-mcp.mjs"
```

Then, in Claude Code, try: "Show my open Hive tickets", "Create a ticket in Battery pilot to check the inverter logs, high priority", "Mark #12 done and log 1.5 hours", or "Write today's release notes as a Hive document".

The password stays in your local Claude Code settings. Never commit it. If you'd rather not store your main password, ask an admin to create a separate Hive user for Claude (Supabase → Authentication → Add user) and add it to the CRM Team.

## Tools

| Tool | What it does |
|---|---|
| `search_pages` | Find documents and rows by words |
| `list_documents` | Top-level documents, or the sub-pages of one page |
| `read_page` | A page as Markdown, with its properties, comments and time log |
| `create_page` | A new document from Markdown |
| `append_to_page` | Add Markdown to the end of a page |
| `list_projects` | Projects with status, customers, team and open tickets |
| `list_tickets` | Tickets, filtered by status (`open`, `blocked`, ...), assignee (`me`), project or customer |
| `create_ticket` | A new numbered ticket, linked to a project, customer and assignee |
| `update_ticket` | Change status, assignee, priority or due date, add a comment, log time |

Changes appear in the open app within a few seconds through live sync.
