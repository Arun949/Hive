-- Hive: run this once in Supabase (SQL Editor -> New query -> paste -> Run).

create table if not exists public.pages (
  id          text primary key,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid() references auth.users(id) on delete set null
);

-- Only signed-in team members can see or change pages.
alter table public.pages enable row level security;

drop policy if exists "members read"   on public.pages;
drop policy if exists "members insert" on public.pages;
drop policy if exists "members update" on public.pages;
drop policy if exists "members delete" on public.pages;

create policy "members read"   on public.pages for select to authenticated using (true);
create policy "members insert" on public.pages for insert to authenticated with check (true);
create policy "members update" on public.pages for update to authenticated using (true) with check (true);
create policy "members delete" on public.pages for delete to authenticated using (true);

-- Live updates: teammates see each other's edits without reloading.
do $$ begin
  alter publication supabase_realtime add table public.pages;
exception when duplicate_object then null; end $$;
