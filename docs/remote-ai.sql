-- Run this complete file in Supabase SQL Editor. Existing projects/accounts are preserved.
begin;
create table if not exists public.home3d_ai_worker (
  id boolean primary key default true check(id), instance uuid,
  heartbeat timestamptz, available boolean not null default false
);
insert into public.home3d_ai_worker(id) values(true) on conflict do nothing;
alter table public.home3d_ai_worker add column if not exists wan_available boolean not null default false;
alter table public.home3d_ai_worker enable row level security;
revoke all on public.home3d_ai_worker from public, anon, authenticated;

create table if not exists public.home3d_ai_jobs (
  id uuid primary key, owner_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check(kind in ('understand','render')),
  status text not null default 'uploading' check(status in ('uploading','queued','running','succeeded','failed','cancelled')),
  input_path text not null unique, result_path text,
  created_at timestamptz not null default clock_timestamp(), started_at timestamptz,
  expires_at timestamptz not null default (clock_timestamp()+interval '24 hours'),
  cancel_requested boolean not null default false, worker uuid, lease uuid, error text,
  check(input_path = owner_id::text || '/' || id::text || '/input.json'),
  check(result_path is null or result_path = owner_id::text || '/' || id::text || '/result.json')
);
create index if not exists home3d_ai_jobs_queue on public.home3d_ai_jobs(status,created_at);
create index if not exists home3d_ai_jobs_owner on public.home3d_ai_jobs(owner_id,created_at);
alter table public.home3d_ai_jobs enable row level security;
revoke all on public.home3d_ai_jobs from public, anon, authenticated;
grant select on public.home3d_ai_jobs to authenticated;
grant all on public.home3d_ai_jobs, public.home3d_ai_worker to service_role;
drop policy if exists home3d_ai_jobs_own on public.home3d_ai_jobs;
create policy home3d_ai_jobs_own on public.home3d_ai_jobs for select to authenticated using(owner_id=(select auth.uid()));
drop policy if exists home3d_ai_jobs_guard on public.home3d_ai_jobs;
create policy home3d_ai_jobs_guard on public.home3d_ai_jobs as restrictive for all to public
  using(owner_id=(select auth.uid())) with check(false);

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values('home3d-ai','home3d-ai',false,33554432,array['application/json'])
  on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
drop policy if exists home3d_ai_files_read on storage.objects;
create policy home3d_ai_files_read on storage.objects for select to authenticated
  using(bucket_id='home3d-ai' and (storage.foldername(name))[1]=(select auth.uid())::text);
drop policy if exists home3d_ai_files_insert on storage.objects;
create policy home3d_ai_files_insert on storage.objects for insert to authenticated
  with check(bucket_id='home3d-ai' and exists(select 1 from public.home3d_ai_jobs j
    where j.owner_id=(select auth.uid()) and j.status='uploading' and j.input_path=name));
drop policy if exists home3d_ai_files_read_guard on storage.objects;
create policy home3d_ai_files_read_guard on storage.objects as restrictive for select to public
  using(bucket_id<>'home3d-ai' or (storage.foldername(name))[1]=(select auth.uid())::text);
drop policy if exists home3d_ai_files_insert_guard on storage.objects;
create policy home3d_ai_files_insert_guard on storage.objects as restrictive for insert to authenticated
  with check(bucket_id<>'home3d-ai' or exists(select 1 from public.home3d_ai_jobs j
    where j.owner_id=(select auth.uid()) and j.status='uploading' and j.input_path=name));
drop policy if exists home3d_ai_files_insert_anon_guard on storage.objects;
create policy home3d_ai_files_insert_anon_guard on storage.objects as restrictive for insert to anon
  with check(bucket_id<>'home3d-ai');
drop policy if exists home3d_ai_files_update_guard on storage.objects;
create policy home3d_ai_files_update_guard on storage.objects as restrictive for update to public
  using(bucket_id<>'home3d-ai') with check(bucket_id<>'home3d-ai');
drop policy if exists home3d_ai_files_delete_guard on storage.objects;
create policy home3d_ai_files_delete_guard on storage.objects as restrictive for delete to public using(bucket_id<>'home3d-ai');

create or replace function public.home3d_ai_status() returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null then raise insufficient_privilege using message='Sign in required'; end if;
  return (select jsonb_build_object('online',heartbeat>clock_timestamp()-interval '45 seconds','available',available,'wan_available',wan_available)
    from public.home3d_ai_worker where id=true);
end; $$;

create or replace function public.home3d_ai_reserve(p_id uuid,p_kind text) returns jsonb language plpgsql security definer set search_path='' as $$
declare caller uuid:=auth.uid(); w public.home3d_ai_worker; j public.home3d_ai_jobs;
begin
  if caller is null or not exists(select 1 from auth.users where id=caller and email_confirmed_at is not null) then
    raise insufficient_privilege using message='Verified account required'; end if;
  if p_id is null or p_kind is null or p_kind not in ('understand','render') then raise invalid_parameter_value; end if;
  -- The worker row serializes reservations, quotas, and execution claims.
  select * into w from public.home3d_ai_worker where id=true for update;
  select * into j from public.home3d_ai_jobs where id=p_id and owner_id=caller;
  if j.id is not null then return to_jsonb(j); end if;
  if w.heartbeat is null or w.heartbeat<clock_timestamp()-interval '45 seconds' or not (w.available or w.wan_available) then
    raise sqlstate 'P0001' using message='AI_OFFLINE'; end if;
  if exists(select 1 from public.home3d_ai_jobs where owner_id=caller and status in ('uploading','queued','running')) then
    raise sqlstate 'P0001' using message='AI_ACTIVE'; end if;
  if (select count(*) from public.home3d_ai_jobs where owner_id=caller and created_at>clock_timestamp()-interval '24 hours')>=10
    or (select count(*) from public.home3d_ai_jobs where created_at>clock_timestamp()-interval '24 hours')>=50 then
    raise sqlstate 'P0001' using message='AI_LIMIT'; end if;
  if (select count(*) from public.home3d_ai_jobs where status in ('uploading','queued','running'))>=20 then
    raise sqlstate 'P0001' using message='AI_QUEUE_FULL'; end if;
  insert into public.home3d_ai_jobs(id,owner_id,kind,input_path)
    values(p_id,caller,p_kind,caller::text||'/'||p_id::text||'/input.json') returning * into j;
  return to_jsonb(j);
end; $$;

create or replace function public.home3d_ai_submit(p_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.home3d_ai_jobs;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  select * into j from public.home3d_ai_jobs where id=p_id and owner_id=auth.uid() for update;
  if j.id is null then raise no_data_found; end if;
  if j.status<>'uploading' then return to_jsonb(j); end if;
  if not exists(select 1 from storage.objects where bucket_id='home3d-ai' and name=j.input_path
    and (metadata->>'size')::bigint between 1 and 16777216) then raise invalid_parameter_value using message='Upload incomplete'; end if;
  update public.home3d_ai_jobs set status='queued' where id=p_id returning * into j;
  return to_jsonb(j);
end; $$;

create or replace function public.home3d_ai_cancel(p_id uuid) returns boolean language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  update public.home3d_ai_jobs set cancel_requested=true,
    status=case when status='running' then status else 'cancelled' end
    where id=p_id and owner_id=auth.uid() and status in ('uploading','queued','running');
  return found;
end; $$;

-- Only the local executor's server credential can use these functions.
drop function if exists public.home3d_ai_heartbeat(uuid,boolean);
create or replace function public.home3d_ai_heartbeat(p_worker uuid,p_available boolean,p_wan_available boolean default false) returns boolean language plpgsql security definer set search_path='' as $$
declare w public.home3d_ai_worker;
begin
  if p_worker is null then raise invalid_parameter_value; end if;
  select * into w from public.home3d_ai_worker where id=true for update;
  if w.instance is distinct from p_worker and w.heartbeat>clock_timestamp()-interval '45 seconds' then return false; end if;
  if w.instance is distinct from p_worker then
    update public.home3d_ai_jobs set status='failed',error='执行端中断，请重新提交',cancel_requested=true where status='running';
  end if;
  update public.home3d_ai_worker set instance=p_worker,heartbeat=clock_timestamp(),available=coalesce(p_available,false),wan_available=coalesce(p_wan_available,false) where id=true;
  return true;
end; $$;

create or replace function public.home3d_ai_claim(p_worker uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare w public.home3d_ai_worker; j public.home3d_ai_jobs;
begin
  select * into w from public.home3d_ai_worker where id=true for update;
  if w.instance is distinct from p_worker or w.heartbeat<clock_timestamp()-interval '45 seconds' or not (w.available or w.wan_available) then raise insufficient_privilege; end if;
  update public.home3d_ai_jobs set status='failed',error='上传或排队超时，请重新提交'
    where (status='uploading' and created_at<clock_timestamp()-interval '3 minutes')
       or (status='queued' and created_at<clock_timestamp()-interval '20 minutes');
  if exists(select 1 from public.home3d_ai_jobs where status='running') then return null; end if;
  select * into j from public.home3d_ai_jobs where status='queued' order by created_at,id limit 1 for update skip locked;
  if j.id is null then return null; end if;
  update public.home3d_ai_jobs set status='running',started_at=clock_timestamp(),worker=p_worker,lease=gen_random_uuid()
    where id=j.id returning * into j;
  return to_jsonb(j);
end; $$;

create or replace function public.home3d_ai_finish(p_worker uuid,p_id uuid,p_lease uuid,p_success boolean,p_error text default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare j public.home3d_ai_jobs;
begin
  if not exists(select 1 from public.home3d_ai_worker where id=true and instance=p_worker and heartbeat>clock_timestamp()-interval '45 seconds') then raise insufficient_privilege; end if;
  select * into j from public.home3d_ai_jobs where id=p_id and worker=p_worker and lease=p_lease and status='running' for update;
  if j.id is null then return false; end if;
  if p_success and not j.cancel_requested and not exists(select 1 from storage.objects where bucket_id='home3d-ai'
    and name=j.owner_id::text||'/'||j.id::text||'/result.json' and (metadata->>'size')::bigint between 1 and 33554432) then raise invalid_parameter_value; end if;
  update public.home3d_ai_jobs set status=case when j.cancel_requested then 'cancelled' when p_success then 'succeeded' else 'failed' end,
    result_path=case when p_success and not j.cancel_requested then j.owner_id::text||'/'||j.id::text||'/result.json' else null end,
    error=case when j.cancel_requested then null else left(p_error,200) end where id=p_id;
  return true;
end; $$;

revoke all on function public.home3d_ai_status() from public,anon;
revoke all on function public.home3d_ai_reserve(uuid,text) from public,anon;
revoke all on function public.home3d_ai_submit(uuid) from public,anon;
revoke all on function public.home3d_ai_cancel(uuid) from public,anon;
grant execute on function public.home3d_ai_status(),public.home3d_ai_reserve(uuid,text),public.home3d_ai_submit(uuid),public.home3d_ai_cancel(uuid) to authenticated;
revoke all on function public.home3d_ai_heartbeat(uuid,boolean,boolean),public.home3d_ai_claim(uuid),public.home3d_ai_finish(uuid,uuid,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.home3d_ai_heartbeat(uuid,boolean,boolean),public.home3d_ai_claim(uuid),public.home3d_ai_finish(uuid,uuid,uuid,boolean,text) to service_role;
commit;
