-- Run after operations.sql, in the same Supabase project's SQL Editor.
begin;
create table if not exists public.home3d_textures (
  id uuid primary key, owner_id uuid not null references auth.users(id),
  name text not null check(length(btrim(name)) between 1 and 100),
  surface text not null check(surface in ('wall','floor','ceiling')),
  width_m numeric not null check(width_m between 0.1 and 5),
  thumbnail text not null check(length(thumbnail)<=120000 and thumbnail ~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$'),
  object_path text not null unique check(object_path=owner_id::text||'/'||id::text||'.jpg'),
  byte_size bigint not null check(byte_size between 1 and 10485760),
  review_status text not null default 'pending' check(review_status in ('pending','published','rejected','offline')),
  review_reason text not null default '', review_revision bigint not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists home3d_textures_created on public.home3d_textures(created_at desc,id);
alter table public.home3d_textures enable row level security;
revoke all on public.home3d_textures from public,anon,authenticated;
grant select on public.home3d_textures to authenticated;

-- Keep policy helpers private and independent of operations.sql's schema-wide revokes.
create schema if not exists home3d_texture_private;
revoke all on schema home3d_texture_private from public,anon,authenticated;
create or replace function home3d_texture_private.texture_user() returns uuid
language sql stable security definer set search_path='' as $$
  select u.id from auth.users u where u.id=auth.uid() and u.email_confirmed_at is not null
$$;
drop policy if exists textures_read on public.home3d_textures;
create policy textures_read on public.home3d_textures for select to authenticated using(true);
drop policy if exists textures_visibility on public.home3d_textures;
create policy textures_visibility on public.home3d_textures as restrictive for select to authenticated using(
  (select home3d_texture_private.texture_user()) is not null and
  (review_status='published' or owner_id=(select auth.uid()) or (select public.home3d_ops_roles()) && array['review','admin'])
);

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values('home3d-textures','home3d-textures',false,10485760,array['image/jpeg'])
  on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;

-- A JPEG is immutable. An unreferenced upload is visible only to its author for cleanup.
create or replace function home3d_texture_private.texture_file(p_path text,p_action text) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare caller uuid:=home3d_texture_private.texture_user(); owned boolean:=split_part(p_path,'/',1)=caller::text;
begin
  if caller is null then return false; end if;
  case p_action
    when 'insert' then return owned and p_path ~ '^[^/]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$';
    when 'select' then return not storage.allow_any_operation(array['object.sign','object.sign_many']) and (owned or exists(
      select from public.home3d_textures t where t.object_path=p_path and (t.review_status='published' or home3d_ops.allowed('review'))));
    when 'delete' then return owned and not exists(select from public.home3d_textures t where t.object_path=p_path);
    else return false;
  end case;
end $$;
grant execute on function home3d_texture_private.texture_user(),home3d_texture_private.texture_file(text,text) to anon,authenticated;
-- Bucket guards also apply when another application already has broad Storage policies.
do $$ declare cmd text; clause text; begin
  foreach cmd in array array['select','insert','delete','update'] loop
    clause:=case cmd when 'insert' then 'with check' else 'using' end;
    execute format('drop policy if exists %I on storage.objects','textures_guard_'||cmd);
    execute format('create policy %I on storage.objects as restrictive for %s to public %s (bucket_id<>%L or home3d_texture_private.texture_file(name,%L))',
      'textures_guard_'||cmd,cmd,clause,'home3d-textures',cmd);
    if cmd<>'update' then
      execute format('drop policy if exists %I on storage.objects','textures_'||cmd);
      execute format('create policy %I on storage.objects for %s to authenticated %s (bucket_id=%L)',
        'textures_'||cmd,cmd,clause,'home3d-textures');
    end if;
  end loop;
end $$;

create or replace function public.publish_home3d_texture(
  p_id uuid,p_name text,p_surface text,p_width_m numeric,p_thumbnail text,p_byte_size bigint
) returns jsonb language plpgsql security definer set search_path='' as $$
declare caller uuid:=home3d_texture_private.texture_user(); path text:=caller::text||'/'||p_id::text||'.jpg'; saved public.home3d_textures;
begin
  if caller is null then raise insufficient_privilege; end if;
  perform 1 from storage.objects where bucket_id='home3d-textures' and name=path
    and (metadata->>'size')::bigint=p_byte_size and metadata->>'mimetype'='image/jpeg' for update;
  if not found then raise invalid_parameter_value using message='贴图文件缺失、类型或大小不符'; end if;
  insert into public.home3d_textures(id,owner_id,name,surface,width_m,thumbnail,object_path,byte_size)
    values(p_id,caller,trim(p_name),p_surface,p_width_m,p_thumbnail,path,p_byte_size) on conflict(id) do nothing;
  if found then perform home3d_ops.log('texture.submit',p_id); end if;
  select * into saved from public.home3d_textures where id=p_id and owner_id=caller and name=trim(p_name)
    and surface=p_surface and width_m=p_width_m and thumbnail=p_thumbnail and byte_size=p_byte_size;
  if not found then raise exception '贴图记录已存在，请刷新'; end if;
  return to_jsonb(saved);
end $$;

create or replace function public.home3d_ops_review_texture(p_id uuid,p_revision bigint,p_state text,p_reason text default '')
returns void language plpgsql security definer set search_path='' as $$
declare item public.home3d_textures; caller uuid:=home3d_texture_private.texture_user(); reason text:=coalesce(trim(p_reason),'');
begin
  if caller is null then raise insufficient_privilege; end if;
  select * into strict item from public.home3d_textures where id=p_id for update;
  if caller<>item.owner_id or p_state is distinct from 'pending' then perform home3d_ops.require_role('review'); end if;
  if p_revision is distinct from item.review_revision then raise exception '审核状态已变化，请刷新'; end if;
  if p_state is null or not ((item.review_status='pending' and p_state in ('published','rejected')) or
    (item.review_status='published' and p_state='offline') or (item.review_status in ('rejected','offline') and p_state='pending'))
    then raise exception '当前状态不支持此操作'; end if;
  if length(reason)>500 or (p_state in ('offline','rejected') and reason='') then raise exception '请填写原因（最多 500 字）'; end if;
  update public.home3d_textures set review_status=p_state,review_reason=reason,review_revision=review_revision+1 where id=p_id;
  perform home3d_ops.log('texture.'||p_state,p_id,item.review_status||' → '||p_state||' '||reason);
end $$;

-- Remove the catalog row first. The client then removes the JPEG through Storage's API.
create or replace function public.delete_home3d_texture(p_id uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare caller uuid:=home3d_texture_private.texture_user();
begin
  if caller is null or exists(select from public.home3d_textures where id=p_id and owner_id<>caller) then raise insufficient_privilege; end if;
  delete from public.home3d_textures where id=p_id and owner_id=caller;
  if not found then return false; end if;
  perform home3d_ops.log('texture.delete',p_id);
  return true;
end $$;
revoke all on function public.publish_home3d_texture(uuid,text,text,numeric,text,bigint),
  public.home3d_ops_review_texture(uuid,bigint,text,text),public.delete_home3d_texture(uuid) from public,anon;
grant execute on function public.publish_home3d_texture(uuid,text,text,numeric,text,bigint),
  public.home3d_ops_review_texture(uuid,bigint,text,text),public.delete_home3d_texture(uuid) to authenticated;
commit;
