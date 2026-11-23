-- Execute this complete file in Supabase SQL Editor. Existing accounts/projects are preserved.
begin;
create table if not exists public.home3d_models (
  id uuid primary key, owner_id uuid not null references auth.users(id),
  name text not null check(char_length(btrim(name)) between 1 and 100),
  category text not null check(category in ('BEDS','SEATING','LIGHTING','TABLES','STORAGE','KITCHEN','BATHROOM','DECOR','OTHER')),
  thumbnail text not null check(char_length(thumbnail)<=120000 and thumbnail ~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$'),
  object_path text not null unique, byte_size bigint not null check(byte_size between 1 and 52428800),
  created_at timestamptz not null default clock_timestamp(),
  check(object_path=owner_id::text||'/'||id::text||'.json')
);
-- Rows shared before moderation stay published. Only the initial ADD backfills them.
alter table public.home3d_models add column if not exists review_status text not null default 'published'
  check(review_status in ('pending','published','rejected','offline'));
alter table public.home3d_models alter column review_status set default 'pending';
alter table public.home3d_models add column if not exists review_reason text not null default '';
alter table public.home3d_models add column if not exists review_revision bigint not null default 0;
-- Until the operations migration installs its reviewer-aware policy, fail closed.
do $$ begin
  if to_regprocedure('public.home3d_ops_roles()') is null then
    drop policy if exists home3d_models_moderated on public.home3d_models;
    create policy home3d_models_moderated on public.home3d_models as restrictive for select to public
      using(review_status='published' or owner_id=(select auth.uid()));
  end if;
end $$;
create index if not exists home3d_models_created on public.home3d_models(created_at desc,id);
alter table public.home3d_models enable row level security;
revoke all on public.home3d_models from public,anon,authenticated;
grant select on public.home3d_models to authenticated;
drop policy if exists home3d_models_read on public.home3d_models;
create policy home3d_models_read on public.home3d_models for select to authenticated using(true);
drop policy if exists home3d_models_guard on public.home3d_models;
create policy home3d_models_guard on public.home3d_models as restrictive for all to public
  using((select auth.uid()) is not null) with check(false);

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values('home3d-models','home3d-models',false,52428800,array['application/json'])
  on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
drop policy if exists home3d_models_files_read on storage.objects;
create policy home3d_models_files_read on storage.objects for select to authenticated
  using(bucket_id='home3d-models' and ((storage.foldername(name))[1]=(select auth.uid())::text
    or exists(select 1 from public.home3d_models m where m.object_path=storage.objects.name)));
drop policy if exists home3d_models_files_insert on storage.objects;
create policy home3d_models_files_insert on storage.objects for insert to authenticated
  with check(bucket_id='home3d-models' and name ~ ('^'||(select auth.uid())::text||'/[0-9a-f-]{36}\.json$'));
drop policy if exists home3d_models_files_delete on storage.objects;
create policy home3d_models_files_delete on storage.objects for delete to authenticated
  using(bucket_id='home3d-models' and (storage.foldername(name))[1]=(select auth.uid())::text
    and not exists(select 1 from public.home3d_models m where m.object_path=storage.objects.name));
drop policy if exists home3d_models_files_read_guard on storage.objects;
create policy home3d_models_files_read_guard on storage.objects as restrictive for select to authenticated
  using(bucket_id<>'home3d-models' or ((select auth.uid()) is not null and
    ((storage.foldername(name))[1]=(select auth.uid())::text or exists(select 1 from public.home3d_models m where m.object_path=storage.objects.name))));
drop policy if exists home3d_models_files_insert_guard on storage.objects;
create policy home3d_models_files_insert_guard on storage.objects as restrictive for insert to public
  with check(bucket_id<>'home3d-models' or ((select auth.uid()) is not null
    and name ~ ('^'||(select auth.uid())::text||'/[0-9a-f-]{36}\.json$')));
drop policy if exists home3d_models_files_update_guard on storage.objects;
create policy home3d_models_files_update_guard on storage.objects as restrictive for update to public
  using(bucket_id<>'home3d-models') with check(bucket_id<>'home3d-models');
drop policy if exists home3d_models_files_delete_guard on storage.objects;
create policy home3d_models_files_delete_guard on storage.objects as restrictive for delete to authenticated
  using(bucket_id<>'home3d-models' or ((storage.foldername(name))[1]=(select auth.uid())::text
    and not exists(select 1 from public.home3d_models m where m.object_path=storage.objects.name)));
drop policy if exists home3d_models_files_anon_read on storage.objects;
create policy home3d_models_files_anon_read on storage.objects as restrictive for select to anon using(bucket_id<>'home3d-models');
drop policy if exists home3d_models_files_anon_delete on storage.objects;
create policy home3d_models_files_anon_delete on storage.objects as restrictive for delete to anon using(bucket_id<>'home3d-models');

create or replace function public.publish_home3d_model(p_id uuid,p_name text,p_category text,p_thumbnail text,p_byte_size bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare caller uuid:=auth.uid(); path text; saved public.home3d_models;
begin
  if caller is null or not exists(select 1 from auth.users where id=caller and email_confirmed_at is not null)
    then raise insufficient_privilege; end if;
  path:=caller::text||'/'||p_id::text||'.json';
  perform 1 from storage.objects where bucket_id='home3d-models' and name=path
    and (metadata->>'size')::bigint=p_byte_size for update;
  if not found then raise invalid_parameter_value using message='Model upload missing'; end if;
  insert into public.home3d_models(id,owner_id,name,category,thumbnail,object_path,byte_size)
    values(p_id,caller,btrim(p_name),p_category,p_thumbnail,path,p_byte_size) on conflict(id) do nothing;
  select * into saved from public.home3d_models where id=p_id and owner_id=caller and object_path=path
    and name=btrim(p_name) and category=p_category and thumbnail=p_thumbnail and byte_size=p_byte_size;
  if saved.id is null then raise insufficient_privilege; end if;
  return to_jsonb(saved);
end; $$;
create or replace function public.delete_home3d_model(p_id uuid) returns boolean language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if exists(select 1 from public.home3d_models where id=p_id and owner_id<>auth.uid()) then raise insufficient_privilege; end if;
  delete from public.home3d_models where id=p_id and owner_id=auth.uid();
  return found;
end; $$;
revoke all on function public.publish_home3d_model(uuid,text,text,text,bigint),public.delete_home3d_model(uuid) from public,anon;
grant execute on function public.publish_home3d_model(uuid,text,text,text,bigint),public.delete_home3d_model(uuid) to authenticated;
commit;
