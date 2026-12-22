-- Hive upgrade 3: admin and employee roles are enforced by the database, not only by the app.
-- Run once in Supabase (SQL Editor -> New query -> paste -> Run). Safe to run again.
--
-- What it does
-- * public.roles holds who is an admin (filled from the CRM Team table). Nobody can edit it directly;
--   it changes only when an admin changes someone's Role in the Team table.
-- * Employees can still: create and edit tickets, write in project/customer pages, comment,
--   edit their own name and job title, and change database views (filters, sorting).
-- * Only admins can: create, rename, delete or re-configure projects, customers and team members,
--   change roles, change the CRM databases' columns, and change who may schedule meetings.
-- * While there is no admin yet (fresh CRM), everything is allowed, and the first person
--   who adds themselves to the Team as Admin becomes the admin.
-- * The worker (service key) and the SQL editor are not limited.

create table if not exists public.roles (
  email      text primary key,
  role       text not null check (role in ('admin', 'employee')),
  updated_at timestamptz not null default now()
);
alter table public.roles enable row level security;
drop policy if exists "members read roles" on public.roles;
create policy "members read roles" on public.roles for select to authenticated using (true);

create or replace function public.hive_me() returns text language sql stable as $$
  select lower(coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email', ''))
$$;
create or replace function public.hive_is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from roles where email = hive_me() and role = 'admin')
$$;
create or replace function public.hive_any_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from roles where role = 'admin')
$$;

-- id of the property with this key in a database page
create or replace function public.hive_prop(db jsonb, k text) returns text language sql immutable as $$
  select p ->> 'id' from jsonb_array_elements(coalesce(db -> 'db' -> 'props', '[]'::jsonb)) p where p ->> 'key' = k limit 1
$$;
-- option key ('admin' / 'employee') of a select value
create or replace function public.hive_opt_key(db jsonb, k text, val text) returns text language sql immutable as $$
  select o ->> 'key' from jsonb_array_elements(coalesce(db -> 'db' -> 'props', '[]'::jsonb)) p,
    jsonb_array_elements(coalesce(p -> 'options', '[]'::jsonb)) o
  where p ->> 'key' = k and o ->> 'id' = val limit 1
$$;
-- fields that change on every save, or that everyone may change
create or replace function public.hive_core(d jsonb, extra text[] default '{}') returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(d - (array['rev', 'baseRev', 'updatedAt', 'updatedBy', 'clientId', 'comments', 'order', 'favorite'] || extra))
$$;

create or replace function public.hive_enforce_roles() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  rec        jsonb := case when tg_op = 'DELETE' then old.data else new.data end;
  parent     jsonb;
  pkind      text;
  kind       text := rec ->> 'crm';
  me         text := hive_me();
  privileged boolean := auth.uid() is null;   -- service key / SQL editor
  admin      boolean;
  allowed    text[];
  em_id      text; role_id text; v_email text; v_role text; v_old text;
  exists_row boolean;
begin
  select data into parent from pages where id = rec ->> 'parentId';
  pkind := parent ->> 'crm';

  admin := privileged or hive_is_admin() or not hive_any_admin();

  if not admin then
    if tg_op = 'INSERT' then
      -- an upsert of an existing page is checked by the UPDATE trigger
      select exists (select 1 from pages where id = new.id) into exists_row;
      if not exists_row then
        if kind in ('home', 'team', 'customers', 'projects', 'tickets', 'contacts') then
          raise exception 'HIVE_DENIED: Only admins can set up the CRM.' using errcode = '42501';
        elsif pkind in ('projects', 'customers') then
          raise exception 'HIVE_DENIED: Only admins can add %.', pkind using errcode = '42501';
        elsif pkind = 'team' then
          em_id := hive_prop(parent, 'email'); role_id := hive_prop(parent, 'role');
          if lower(coalesce(new.data -> 'props' ->> em_id, '')) <> me
             or coalesce(hive_opt_key(parent, 'role', new.data -> 'props' ->> role_id), 'employee') <> 'employee' then
            raise exception 'HIVE_DENIED: Only admins can add people to the team.' using errcode = '42501';
          end if;
        end if;
      end if;

    elsif tg_op = 'UPDATE' then
      if kind in ('home', 'team', 'customers', 'projects', 'tickets', 'contacts') then
        -- views (filters, sorting) may change; columns and everything else may not
        if hive_core(old.data #- '{db,views}') is distinct from hive_core(new.data #- '{db,views}') then
          raise exception 'HIVE_DENIED: Only admins can change the CRM databases.' using errcode = '42501';
        end if;
      elsif (rec ->> 'meetings')::boolean is true then
        if (old.data -> 'scheduleBy') is distinct from (new.data -> 'scheduleBy')
           or ((old.data -> 'series') is distinct from (new.data -> 'series') and coalesce(old.data ->> 'scheduleBy', '') <> 'everyone') then
          raise exception 'HIVE_DENIED: Only admins can schedule repeating meetings.' using errcode = '42501';
        end if;
      elsif pkind in ('team', 'projects', 'customers') then
        allowed := array[coalesce(hive_prop(parent, 'tickets'), ''), coalesce(hive_prop(parent, 'contacts'), '')]; -- linking tickets and contacts is fine
        em_id := hive_prop(parent, 'email');
        if pkind = 'team' and lower(coalesce(old.data -> 'props' ->> em_id, '')) = me then
          allowed := allowed || hive_prop(parent, 'jobtitle'); -- your own job title
          if hive_core(old.data, array['props', 'title', 'icon', 'cover', 'blocks']) is distinct from hive_core(new.data, array['props', 'title', 'icon', 'cover', 'blocks']) then
            raise exception 'HIVE_DENIED: Only admins can change this team member.' using errcode = '42501';
          end if;
        elsif hive_core(old.data, array['props', 'blocks']) is distinct from hive_core(new.data, array['props', 'blocks']) then
          raise exception 'HIVE_DENIED: Only admins can change %.', pkind using errcode = '42501';
        end if;
        if jsonb_strip_nulls(coalesce(old.data -> 'props', '{}'::jsonb) - allowed) is distinct from jsonb_strip_nulls(coalesce(new.data -> 'props', '{}'::jsonb) - allowed) then
          raise exception 'HIVE_DENIED: Only admins can change %.', case when pkind = 'team' then 'roles and team details' else pkind end using errcode = '42501';
        end if;
      end if;

    elsif tg_op = 'DELETE' then
      if kind in ('home', 'team', 'customers', 'projects', 'tickets', 'contacts') or pkind in ('team', 'projects', 'customers') then
        raise exception 'HIVE_DENIED: Only admins can delete this.' using errcode = '42501';
      end if;
    end if;
  end if;

  -- keep public.roles in step with the Team table (only reached by admins, or before there is an admin)
  if pkind = 'team' then
    em_id := hive_prop(parent, 'email'); role_id := hive_prop(parent, 'role');
    v_email := lower(nullif(trim(rec -> 'props' ->> em_id), ''));
    v_role := coalesce(hive_opt_key(parent, 'role', rec -> 'props' ->> role_id), 'employee');
    if tg_op <> 'INSERT' then v_old := lower(nullif(trim(old.data -> 'props' ->> em_id), '')); end if;
    if v_old is not null and (tg_op = 'DELETE' or v_old is distinct from v_email or coalesce((new.data ->> 'trashed')::numeric, 0) > 0) then
      if exists (select 1 from roles where roles.email = v_old and roles.role = 'admin')
         and (select count(*) from roles where roles.role = 'admin') = 1 then
        raise exception 'HIVE_DENIED: Keep at least one admin. Make someone else Admin first.' using errcode = '42501';
      end if;
      delete from roles where roles.email = v_old;
    end if;
    if tg_op <> 'DELETE' and v_email is not null and coalesce((new.data ->> 'trashed')::numeric, 0) = 0 then
      if v_role <> 'admin' and exists (select 1 from roles where roles.email = v_email and roles.role = 'admin')
         and (select count(*) from roles where roles.role = 'admin') = 1 then
        raise exception 'HIVE_DENIED: Keep at least one admin. Make someone else Admin first.' using errcode = '42501';
      end if;
      insert into roles (email, role) values (v_email, v_role)
        on conflict (email) do update set role = excluded.role, updated_at = now();
    end if;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists pages_enforce_roles on public.pages;
create trigger pages_enforce_roles before insert or update or delete on public.pages
  for each row execute function public.hive_enforce_roles();

-- Fill public.roles from the Team table that already exists.
insert into public.roles (email, role)
select lower(trim(r.data -> 'props' ->> public.hive_prop(t.data, 'email'))),
       coalesce(public.hive_opt_key(t.data, 'role', r.data -> 'props' ->> public.hive_prop(t.data, 'role')), 'employee')
from public.pages t
join public.pages r on r.data ->> 'parentId' = t.id
where t.data ->> 'crm' = 'team' and t.data ->> 'kind' = 'db'
  and coalesce((r.data ->> 'trashed')::numeric, 0) = 0
  and nullif(trim(r.data -> 'props' ->> public.hive_prop(t.data, 'email')), '') is not null
on conflict (email) do update set role = excluded.role, updated_at = now();

-- Check: who is admin now?
select email, role from public.roles order by role, email;
