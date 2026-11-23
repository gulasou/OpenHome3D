-- Run after cloud-models.sql and remote-ai.sql in the same Supabase project.
begin;
-- Rows shared before moderation stay published. Only the initial ADD backfills them.
alter table public.home3d_models add column if not exists review_status text not null default 'published'
  check(review_status in ('pending','published','rejected','offline'));
alter table public.home3d_models alter column review_status set default 'pending';
alter table public.home3d_models add column if not exists review_reason text not null default '';
alter table public.home3d_models add column if not exists review_revision bigint not null default 0;
create schema if not exists home3d_ops;
revoke all on schema home3d_ops from public, anon, authenticated;

create table if not exists home3d_ops.roles (
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check(role in ('admin','review','support','release','audit')),
  primary key(user_id,role)
);
create table if not exists home3d_ops.audit (
  id bigint generated always as identity primary key, at timestamptz not null default now(),
  actor uuid, action text not null, target uuid not null, detail text not null default ''
);
create index if not exists ops_audit_time on home3d_ops.audit(at desc,id desc);
create table if not exists home3d_ops.tickets (
  id uuid primary key, owner_id uuid not null, title text not null check(length(btrim(title)) between 1 and 160),
  state text not null default 'open' check(state in ('open','working','closed')), assignee uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists home3d_ops.messages (
  id uuid primary key, ticket uuid not null references home3d_ops.tickets(id), author uuid not null,
  staff boolean not null, body text not null check(length(btrim(body)) between 1 and 4000),
  files text[] not null check(cardinality(files)<=3), created_at timestamptz not null default now()
);
create index if not exists ops_messages_ticket on home3d_ops.messages(ticket,created_at);
create index if not exists ops_ticket_files on home3d_ops.messages using gin(files);
create table if not exists home3d_ops.releases (
  id uuid primary key default gen_random_uuid(), version text not null check(version ~ '^(0|[1-9][0-9]{0,5})([.](0|[1-9][0-9]{0,5})){2}$'),
  platform text not null check(platform in ('web','windows')), notes text not null check(length(btrim(notes)) between 1 and 4000),
  url text not null default '', check((platform='web' and url='') or (platform='windows' and length(url)<=2048 and url ~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[^[:space:]]*)?$')),
  withdrawn boolean not null default false, created_at timestamptz not null default now(), unique(platform,version)
);
create table if not exists home3d_ops.coverage (id boolean primary key check(id), since timestamptz not null default now());
create table if not exists home3d_ops.ai_daily (
  day date not null, kind text not null, status text not null, n bigint not null, primary key(day,kind,status)
);

create or replace function public.home3d_ops_roles() returns text[]
language sql stable security definer set search_path='' as $$
  select coalesce(array_agg(r.role),'{}') from home3d_ops.roles r join auth.users u on u.id=r.user_id
  where u.id=auth.uid() and u.email_confirmed_at is not null
$$;
create or replace function home3d_ops.allowed(p_role text) returns boolean language sql stable set search_path='' as $$
  select public.home3d_ops_roles() && array['admin',p_role]
$$;
create or replace function home3d_ops.require_role(p_role text) returns void language plpgsql set search_path='' as $$
begin
  if not home3d_ops.allowed(p_role) then raise insufficient_privilege using message='此账号没有该岗位权限'; end if;
end $$;
create or replace function home3d_ops.log(p_action text,p_target uuid,p_detail text default '') returns void language sql set search_path='' as $$
  insert into home3d_ops.audit(actor,action,target,detail) values(auth.uid(),p_action,p_target,p_detail)
$$;
drop policy if exists home3d_models_moderated on public.home3d_models;
create policy home3d_models_moderated on public.home3d_models as restrictive for select to authenticated
  using(review_status='published' or owner_id=(select auth.uid()) or (select public.home3d_ops_roles()) && array['admin','review']);

create or replace function public.home3d_ops_grant(p_email text,p_role text,p_enable boolean) returns void
language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
  lock table home3d_ops.roles in share row exclusive mode;
  perform home3d_ops.require_role('admin');
  select id into strict target from auth.users where lower(email)=lower(trim(p_email)) and email_confirmed_at is not null;
  if p_enable then
    insert into home3d_ops.roles values(target,p_role) on conflict do nothing;
  else
    if p_role='admin' and not exists(select from home3d_ops.roles where role='admin' and user_id<>target)
      then raise exception '至少保留一位管理员'; end if;
    delete from home3d_ops.roles where user_id=target and role=p_role;
  end if;
  if found then perform home3d_ops.log(case when p_enable then 'role.grant' else 'role.revoke' end,target,p_role); end if;
end $$;

create or replace function public.home3d_ops_review(p_id uuid,p_revision bigint,p_state text,p_reason text default '') returns void
language plpgsql security definer set search_path='' as $$
declare m public.home3d_models;
begin
  select * into strict m from public.home3d_models where id=p_id for update;
  if p_state='pending' and auth.uid()=m.owner_id then null; else perform home3d_ops.require_role('review'); end if;
  if p_revision is distinct from m.review_revision then raise exception '审核状态已变化，请刷新'; end if;
  if not ((m.review_status='pending' and p_state in ('published','rejected')) or
    (m.review_status='published' and p_state='offline') or (m.review_status in ('rejected','offline') and p_state='pending'))
    then raise exception '当前状态不支持此操作'; end if;
  if length(coalesce(trim(p_reason),''))>500 or (p_state in ('offline','rejected') and coalesce(trim(p_reason),'')='')
    then raise exception '请填写原因（最多 500 字）'; end if;
  update public.home3d_models set review_status=p_state,review_reason=coalesce(trim(p_reason),''),review_revision=review_revision+1 where id=p_id;
  perform home3d_ops.log('model.'||p_state,p_id,m.review_status||' → '||p_state||' '||coalesce(trim(p_reason),''));
end $$;
create or replace function home3d_ops.model_submitted() returns trigger language plpgsql security definer set search_path='' as $$
begin perform home3d_ops.log('model.submit',new.id); return new; end $$;
drop trigger if exists ops_model_submitted on public.home3d_models;
create trigger ops_model_submitted after insert on public.home3d_models for each row execute function home3d_ops.model_submitted();

-- A terminal transition is counted once, before the worker removes its short-lived job.
lock table public.home3d_ai_jobs, public.home3d_models in share row exclusive mode;
do $$ begin
  insert into home3d_ops.coverage(id) values(true) on conflict do nothing;
  if found then
    insert into home3d_ops.ai_daily select (created_at at time zone 'Asia/Shanghai')::date,kind,status,count(*)
      from public.home3d_ai_jobs where status in ('succeeded','failed','cancelled') group by 1,2,3;
    insert into home3d_ops.audit(at,actor,action,target) select created_at,owner_id,'model.submit',id from public.home3d_models;
  end if;
end $$;
create or replace function home3d_ops.count_ai() returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into home3d_ops.ai_daily values((new.created_at at time zone 'Asia/Shanghai')::date,new.kind,new.status,1)
  on conflict(day,kind,status) do update set n=home3d_ops.ai_daily.n+1;
  return new;
end $$;
drop trigger if exists ops_count_ai on public.home3d_ai_jobs;
create trigger ops_count_ai after update of status on public.home3d_ai_jobs for each row
  when(old.status not in ('succeeded','failed','cancelled') and new.status in ('succeeded','failed','cancelled'))
  execute function home3d_ops.count_ai();

create or replace function public.home3d_ops_release(p_version text,p_platform text,p_notes text,p_url text) returns uuid
language plpgsql security definer set search_path='' as $$
declare result uuid;
begin
  perform home3d_ops.require_role('release');
  insert into home3d_ops.releases(version,platform,notes,url) values(trim(p_version),p_platform,trim(p_notes),trim(p_url)) returning id into result;
  perform home3d_ops.log('release.publish',result,p_platform||' '||p_version); return result;
end $$;
create or replace function public.home3d_ops_withdraw(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
begin
  perform home3d_ops.require_role('release');
  update home3d_ops.releases set withdrawn=true where id=p_id and not withdrawn;
  if found then perform home3d_ops.log('release.withdraw',p_id); end if;
end $$;
create or replace function public.home3d_versions(p_platform text,p_page integer default 0)
returns table(id uuid,version text,platform text,notes text,url text,withdrawn boolean,created_at timestamptz)
language sql stable security definer set search_path='' as $$
  select * from home3d_ops.releases where platform=p_platform and not withdrawn
    order by string_to_array(version,'.')::int[] desc limit 20 offset greatest(0,p_page)::bigint*20
$$;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values('home3d-feedback','home3d-feedback',false,5242880,array['image/jpeg','image/png','image/webp'])
  on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
create or replace function public.home3d_ticket_file(p_path text,p_action text) returns boolean
language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and case p_action
    when 'insert' then p_path ~ ('^'||auth.uid()::text||'/[0-9a-f-]{36}/[0-2][.](jpeg|png|webp)$')
    when 'delete' then split_part(p_path,'/',1)=auth.uid()::text and not exists(select from home3d_ops.messages where files @> array[p_path])
    when 'read' then (split_part(p_path,'/',1)=auth.uid()::text and not exists(select from home3d_ops.messages where files @> array[p_path]))
      or exists(select from home3d_ops.messages m join home3d_ops.tickets t on t.id=m.ticket
      where m.files @> array[p_path] and (t.owner_id=auth.uid() or home3d_ops.allowed('support')))
    else false end
$$;
-- Restrictive guards also apply when a project already has broader Storage policies.
drop policy if exists ops_no_signed_downloads on storage.objects;
create policy ops_no_signed_downloads on storage.objects as restrictive for select to public
  using(bucket_id not in ('home3d-feedback','home3d-models') or
    not storage.allow_any_operation(array['object.sign','object.sign_many']));
do $$ declare command text; verb text; clause text; begin
  foreach command in array array['select','insert','delete','update'] loop
    verb:=case command when 'select' then 'read' else command end;
    clause:=case command when 'insert' then 'with check' else 'using' end;
    execute format('drop policy if exists %I on storage.objects','ops_feedback_'||command);
    execute format('drop policy if exists %I on storage.objects','ops_feedback_guard_'||command);
    execute format('create policy %I on storage.objects as restrictive for %s to public %s (bucket_id<>%L or public.home3d_ticket_file(name,%L))',
      'ops_feedback_guard_'||command,command,clause,'home3d-feedback',verb);
    if command<>'update' then
      execute format('create policy %I on storage.objects for %s to authenticated %s (bucket_id=%L and public.home3d_ticket_file(name,%L))',
        'ops_feedback_'||command,command,clause,'home3d-feedback',verb);
    end if;
  end loop;
end $$;
create or replace function public.home3d_ticket_message(p_ticket uuid,p_id uuid,p_title text,p_body text,p_files text[]) returns void
language plpgsql security definer set search_path='' as $$
declare caller uuid:=auth.uid(); t home3d_ops.tickets; m home3d_ops.messages; path text; is_staff boolean;
begin
  if caller is null or not exists(select from auth.users where id=caller and email_confirmed_at is not null) then raise insufficient_privilege; end if;
  if p_title is not null then
    insert into home3d_ops.tickets(id,owner_id,title) values(p_ticket,caller,trim(p_title)) on conflict(id) do nothing;
  end if;
  select * into strict t from home3d_ops.tickets where id=p_ticket for update;
  is_staff:=caller<>t.owner_id;
  if is_staff then perform home3d_ops.require_role('support'); end if;
  select * into m from home3d_ops.messages where id=p_id;
  if found then
    if m.author=caller and m.ticket=p_ticket and m.body=trim(p_body) and m.files=p_files then return; end if;
    raise exception '消息标识已被使用';
  end if;
  if t.state='closed' then raise exception '此工单已关闭'; end if;
  if is_staff and t.assignee is distinct from caller then raise exception '请先认领工单'; end if;
  if cardinality(p_files)>3 or cardinality(p_files)<>(select count(distinct f) from unnest(p_files) f) then raise exception '截图数量无效'; end if;
  foreach path in array p_files loop
    if path !~ ('^'||caller::text||'/'||p_id::text||'/[0-2][.](png|jpeg|webp)$') then raise insufficient_privilege; end if;
    perform 1 from storage.objects where bucket_id='home3d-feedback' and name=path and (metadata->>'size')::bigint between 1 and 5242880 for update;
    if not found then raise exception '截图尚未上传完成'; end if;
  end loop;
  insert into home3d_ops.messages values(p_id,p_ticket,caller,is_staff,trim(p_body),p_files,now());
  update home3d_ops.tickets set updated_at=now() where id=p_ticket;
  if is_staff then perform home3d_ops.log('ticket.reply',p_ticket); end if;
end $$;
create or replace function public.home3d_ops_ticket(p_id uuid,p_action text) returns void language plpgsql security definer set search_path='' as $$
begin
  perform home3d_ops.require_role('support');
  if p_action='claim' then
    update home3d_ops.tickets set assignee=auth.uid(),state='working',updated_at=now() where id=p_id and state='open';
  elsif p_action='close' then
    update home3d_ops.tickets set state='closed',updated_at=now() where id=p_id and state='working' and (assignee=auth.uid() or home3d_ops.allowed('admin'));
  else raise invalid_parameter_value; end if;
  if not found then raise exception '工单状态或负责人已变化，请刷新'; end if;
  perform home3d_ops.log('ticket.'||p_action,p_id);
end $$;

create or replace function public.home3d_ticket_list(p_staff boolean,p_page integer)
returns table(id uuid,owner_id uuid,title text,state text,assignee uuid,created_at timestamptz,updated_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_staff then perform home3d_ops.require_role('support'); end if;
  return query select t.* from home3d_ops.tickets t where p_staff or t.owner_id=auth.uid()
    order by t.updated_at desc,t.id limit 20 offset greatest(0,p_page)::bigint*20;
end $$;
create or replace function public.home3d_ticket_read(p_id uuid,p_page integer default 0)
returns table(id uuid,ticket uuid,author uuid,staff boolean,body text,files text[],created_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  if not exists(select from home3d_ops.tickets t where t.id=p_id and (t.owner_id=auth.uid() or home3d_ops.allowed('support'))) then raise insufficient_privilege; end if;
  return query select m.* from home3d_ops.messages m where m.ticket=p_id order by m.created_at desc,m.id limit 20 offset greatest(0,p_page)::bigint*20;
end $$;

create or replace function public.home3d_ops_list(p_view text,p_page int default 0,p_filter jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb; skip bigint:=greatest(0,p_page)::bigint*20;
begin
  case p_view
    when 'roles' then
      perform home3d_ops.require_role('admin');
      select jsonb_agg(to_jsonb(x)) into result from (select u.email,r.user_id,array_agg(r.role order by r.role) roles from home3d_ops.roles r
        join auth.users u on u.id=r.user_id group by u.email,r.user_id order by u.email limit 20 offset skip) x;
    when 'models' then
      perform home3d_ops.require_role('review');
      select jsonb_agg(to_jsonb(x)) into result from (select id,name,thumbnail,category,byte_size,review_status,review_reason,review_revision,created_at
        from public.home3d_models where review_status=p_filter->>'state' order by created_at desc,id limit 20 offset skip) x;
    when 'releases' then
      perform home3d_ops.require_role('release');
      select jsonb_agg(to_jsonb(x)) into result from (select * from home3d_ops.releases order by created_at desc,id limit 20 offset skip) x;
    when 'audit' then
      perform home3d_ops.require_role('audit');
      select jsonb_agg(to_jsonb(x)) into result from (select a.*,u.email from home3d_ops.audit a left join auth.users u on u.id=a.actor
        where (nullif(p_filter->>'actor','') is null or lower(u.email)=lower(trim(p_filter->>'actor')) or a.actor::text=p_filter->>'actor')
        and (nullif(p_filter->>'action','') is null or action=p_filter->>'action')
        and (nullif(p_filter->>'from','') is null or at>=((p_filter->>'from')::date::timestamp at time zone 'Asia/Shanghai'))
        and (nullif(p_filter->>'to','') is null or at<(((p_filter->>'to')::date+1)::timestamp at time zone 'Asia/Shanghai'))
        order by at desc,a.id desc limit 20 offset skip) x;
    else raise invalid_parameter_value;
  end case;
  return coalesce(result,'[]'::jsonb);
end $$;
create or replace function public.home3d_ops_stats(p_days integer) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare start_day date; start_at timestamptz; daily jsonb;
begin
  perform home3d_ops.require_role('audit');
  if p_days not in (7,30) then raise invalid_parameter_value; end if;
  start_day:=(now() at time zone 'Asia/Shanghai')::date-(p_days-1);
  start_at:=start_day::timestamp at time zone 'Asia/Shanghai';
  with days as (select start_day + i as day from generate_series(0,p_days-1) i),
  accounts as (select (created_at at time zone 'Asia/Shanghai')::date as day,count(*) n
    from auth.users where created_at>=start_at group by 1),
  models as (select (at at time zone 'Asia/Shanghai')::date as day,count(*) n
    from home3d_ops.audit where action in ('model.submit','model.pending') and at>=start_at group by 1),
  tickets as (select (created_at at time zone 'Asia/Shanghai')::date as day,count(*) n
    from home3d_ops.tickets where created_at>=start_at group by 1)
  select jsonb_agg(jsonb_build_object('day',days.day,'accounts',coalesce(accounts.n,0),
    'models',coalesce(models.n,0),'tickets',coalesce(tickets.n,0)) order by days.day) into daily
    from days left join accounts using(day) left join models using(day) left join tickets using(day);
  return jsonb_build_object(
    'daily',daily,
    'since',(select since from home3d_ops.coverage where id),
    'accounts',(select count(*) from auth.users where created_at>=start_at),
    'models',(select count(*) from home3d_ops.audit where action in ('model.submit','model.pending') and at>=start_at),
    'approved',(select count(*) from home3d_ops.audit where action='model.published' and at>=start_at),
    'rejected',(select count(*) from home3d_ops.audit where action='model.rejected' and at>=start_at),
    'offline',(select count(*) from home3d_ops.audit where action='model.offline' and at>=start_at),
    'pending',(select count(*) from public.home3d_models where review_status='pending'),
    'open',(select count(*) from home3d_ops.tickets where state='open'),
    'tickets',(select count(*) from home3d_ops.tickets where created_at>=start_at),
    'closed',(select count(*) from home3d_ops.audit where action='ticket.close' and at>=start_at),
    'ai',(select coalesce(jsonb_object_agg(k,n),'{}') from (select kind||'_'||status k,sum(n) n from home3d_ops.ai_daily
      where day>=start_day group by kind,status) counts));
end $$;

-- Functions in an exposed schema receive explicit grants, including on re-installation.
do $$ declare fn regprocedure; begin
  for fn in select p.oid::regprocedure from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and (left(p.proname,11)='home3d_ops_' or left(p.proname,14)='home3d_ticket_' or p.proname='home3d_versions')
  loop
    execute format('revoke all on function %s from public,anon,authenticated',fn);
    execute format('grant execute on function %s to authenticated',fn);
  end loop;
end $$;
grant execute on function public.home3d_versions(text,integer),public.home3d_ticket_file(text,text) to anon;
revoke all on all tables in schema home3d_ops from public,anon,authenticated;
revoke all on all functions in schema home3d_ops from public,anon,authenticated;
commit;
