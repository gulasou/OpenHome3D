-- Run once in the project's Supabase SQL Editor. No application admin key is required.
begin;

create table if not exists public.home3d_projects (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 80),
  object_path text not null unique,
  byte_size bigint not null check (byte_size between 1 and 52428800),
  revision bigint not null default 1 check (revision > 0),
  updated_at timestamptz not null default now(),
  constraint home3d_project_path check (
    object_path ~ ('^' || owner_id::text || '/' || id::text || '/[0-9a-f-]{36}\.home3d$')
  )
);
create index if not exists home3d_projects_owner_updated on public.home3d_projects(owner_id, updated_at desc, id);
alter table public.home3d_projects enable row level security;
revoke all on public.home3d_projects from anon, authenticated;
grant select on public.home3d_projects to authenticated;
drop policy if exists home3d_projects_read_own on public.home3d_projects;
create policy home3d_projects_read_own on public.home3d_projects for select to authenticated
  using (owner_id = (select auth.uid()));
drop policy if exists home3d_projects_owner_guard on public.home3d_projects;
create policy home3d_projects_owner_guard on public.home3d_projects as restrictive for all to public
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
  values ('home3d-projects', 'home3d-projects', false, 52428800, array['application/json'])
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists home3d_objects_read_own on storage.objects;
create policy home3d_objects_read_own on storage.objects for select to authenticated
  using (bucket_id = 'home3d-projects' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists home3d_objects_insert_own on storage.objects;
create policy home3d_objects_insert_own on storage.objects for insert to authenticated
  with check (bucket_id = 'home3d-projects' and name ~ ('^' || (select auth.uid())::text || '/[0-9a-f-]{36}/[0-9a-f-]{36}\.home3d$'));
-- Files are immutable: no UPDATE policy. A published file cannot be deleted before its metadata is replaced/deleted.
drop policy if exists home3d_objects_delete_unused on storage.objects;
create policy home3d_objects_delete_unused on storage.objects for delete to authenticated
  using (bucket_id = 'home3d-projects' and (storage.foldername(name))[1] = (select auth.uid())::text
    and not exists (select 1 from public.home3d_projects p where p.object_path = name));

-- Restrictive guards keep unrelated permissive Storage policies from exposing this private bucket.
drop policy if exists home3d_objects_read_guard on storage.objects;
create policy home3d_objects_read_guard on storage.objects as restrictive for select to public
  using (bucket_id <> 'home3d-projects' or (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists home3d_objects_insert_guard on storage.objects;
create policy home3d_objects_insert_guard on storage.objects as restrictive for insert to public
  with check (bucket_id <> 'home3d-projects' or name ~ ('^' || (select auth.uid())::text || '/[0-9a-f-]{36}/[0-9a-f-]{36}\.home3d$'));
drop policy if exists home3d_objects_update_guard on storage.objects;
create policy home3d_objects_update_guard on storage.objects as restrictive for update to public
  using (bucket_id <> 'home3d-projects') with check (bucket_id <> 'home3d-projects');
drop policy if exists home3d_objects_delete_guard on storage.objects;
create policy home3d_objects_delete_guard on storage.objects as restrictive for delete to public
  using (bucket_id <> 'home3d-projects' or ((storage.foldername(name))[1] = (select auth.uid())::text
    and not exists (select 1 from public.home3d_projects p where p.object_path = name)));

-- Definer functions are the only write path. Every branch checks the calling user explicitly.
create or replace function public.publish_home3d_project(
  p_id uuid, p_title text, p_object_path text, p_byte_size bigint, p_expected_revision bigint default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  previous public.home3d_projects;
  saved public.home3d_projects;
begin
  if caller is null then raise insufficient_privilege using message = 'Sign in required'; end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 80
    or p_id is null or p_object_path is null or p_byte_size is null or p_byte_size not between 1 and 52428800
    or p_object_path !~ ('^' || caller::text || '/' || p_id::text || '/[0-9a-f-]{36}\.home3d$') then
    raise invalid_parameter_value using message = 'Invalid project';
  end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'home3d-projects' and o.name = p_object_path
      and (o.metadata->>'size')::bigint = p_byte_size) then
    raise invalid_parameter_value using message = 'Upload incomplete';
  end if;
  if p_expected_revision is null then
    insert into public.home3d_projects(id, owner_id, title, object_path, byte_size)
      values (p_id, caller, btrim(p_title), p_object_path, p_byte_size)
      on conflict (id) do nothing returning * into saved;
    if saved.id is null then raise serialization_failure using message = 'Project changed'; end if;
  else
    select * into previous from public.home3d_projects where id = p_id and owner_id = caller for update;
    if previous.id is null then raise no_data_found using message = 'Project not found'; end if;
    if previous.revision <> p_expected_revision then raise serialization_failure using message = 'Project changed'; end if;
    update public.home3d_projects set title = btrim(p_title), object_path = p_object_path, byte_size = p_byte_size,
      revision = revision + 1, updated_at = clock_timestamp() where id = p_id and owner_id = caller returning * into saved;
  end if;
  return jsonb_build_object('project', to_jsonb(saved), 'previous_path', previous.object_path);
end;
$$;

create or replace function public.rename_home3d_project(p_id uuid, p_title text, p_expected_revision bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare saved public.home3d_projects;
begin
  if auth.uid() is null then raise insufficient_privilege using message = 'Sign in required'; end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 80 then raise invalid_parameter_value using message = 'Invalid name'; end if;
  update public.home3d_projects set title = btrim(p_title), revision = revision + 1, updated_at = clock_timestamp()
    where id = p_id and owner_id = auth.uid() and revision = p_expected_revision returning * into saved;
  if saved.id is null then raise serialization_failure using message = 'Project changed or not found'; end if;
  return to_jsonb(saved);
end;
$$;

create or replace function public.delete_home3d_project(p_id uuid, p_expected_revision bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare removed public.home3d_projects;
begin
  if auth.uid() is null then raise insufficient_privilege using message = 'Sign in required'; end if;
  delete from public.home3d_projects where id = p_id and owner_id = auth.uid() and revision = p_expected_revision returning * into removed;
  if removed.id is null then raise serialization_failure using message = 'Project changed or not found'; end if;
  return jsonb_build_object('previous_path', removed.object_path);
end;
$$;

revoke all on function public.publish_home3d_project(uuid,text,text,bigint,bigint) from public, anon;
revoke all on function public.rename_home3d_project(uuid,text,bigint) from public, anon;
revoke all on function public.delete_home3d_project(uuid,bigint) from public, anon;
grant execute on function public.publish_home3d_project(uuid,text,text,bigint,bigint) to authenticated;
grant execute on function public.rename_home3d_project(uuid,text,bigint) to authenticated;
grant execute on function public.delete_home3d_project(uuid,bigint) to authenticated;
commit;
