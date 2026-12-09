-- Hive upgrade 2: version history + private pages.
-- Run once in Supabase (SQL Editor -> New query -> paste -> Run). Safe to run again.

/* ---------- Version history ---------- */
create table if not exists public.page_versions (
  id          bigserial primary key,
  page_id     text not null,
  data        jsonb not null,
  created_at  timestamptz not null default now(),
  created_by  uuid
);
create index if not exists page_versions_page on public.page_versions (page_id, created_at desc);
alter table public.page_versions enable row level security;
drop policy if exists "members read versions" on public.page_versions;
create policy "members read versions" on public.page_versions for select to authenticated
  using (coalesce((data->>'private')::boolean, false) = false or data->>'owner' = auth.uid()::text);

-- Before a page changes, keep its previous state (at most every 10 minutes per person, last 60 per page).
create or replace function public.keep_page_version() returns trigger
language plpgsql security definer set search_path = public as $$
declare last_at timestamptz; last_by uuid;
begin
  if tg_op = 'UPDATE' and old.data is not distinct from new.data then return new; end if;
  select created_at, created_by into last_at, last_by
    from page_versions where page_id = old.id order by created_at desc limit 1;
  if tg_op = 'DELETE' or last_at is null or last_at < now() - interval '10 minutes'
     or last_by is distinct from old.updated_by then
    insert into page_versions (page_id, data, created_by) values (old.id, old.data, old.updated_by);
    delete from page_versions where page_id = old.id and id not in
      (select id from page_versions where page_id = old.id order by created_at desc limit 60);
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists pages_keep_version on public.pages;
create trigger pages_keep_version before update or delete on public.pages
  for each row execute function public.keep_page_version();

/* ---------- Private pages ---------- */
-- A page with data.private = true is only visible to its owner (data.owner = user id).
drop policy if exists "members read"   on public.pages;
drop policy if exists "members update" on public.pages;
drop policy if exists "members delete" on public.pages;
create policy "members read" on public.pages for select to authenticated
  using (coalesce((data->>'private')::boolean, false) = false or data->>'owner' = auth.uid()::text);
create policy "members update" on public.pages for update to authenticated
  using (coalesce((data->>'private')::boolean, false) = false or data->>'owner' = auth.uid()::text)
  with check (true);
create policy "members delete" on public.pages for delete to authenticated
  using (coalesce((data->>'private')::boolean, false) = false or data->>'owner' = auth.uid()::text);
