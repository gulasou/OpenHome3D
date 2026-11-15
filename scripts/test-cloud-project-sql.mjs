import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('PostgreSQL: private files, owner-only metadata/RPCs, revision conflicts and safe deletion', async () => {
  const db = new PGlite()
  const a = '11111111-1111-4111-8111-111111111111', b = '22222222-2222-4222-8222-222222222222'
  const project = '33333333-3333-4333-8333-333333333333'
  const path = `${a}/${project}/44444444-4444-4444-8444-444444444444.home3d`
  const next = `${a}/${project}/55555555-5555-4555-8555-555555555555.home3d`
  try {
    await db.exec(`create role anon; create role authenticated;
      create schema auth; create table auth.users(id uuid primary key);
      insert into auth.users values ('${a}'), ('${b}');
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create schema storage;
      create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text, metadata jsonb);
      create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'),1)-1] $$;
      alter table storage.objects enable row level security;
      grant usage on schema public,auth,storage to anon,authenticated;
      grant select,insert,update,delete on storage.objects to anon,authenticated;`)
    const migration = await readFile(new URL('../docs/cloud-projects.sql', import.meta.url), 'utf8')
    await db.exec(migration)
    await db.exec(migration) // Setup is safe to re-run without clearing projects.
    await db.exec(`create policy unrelated_broad_storage_rule on storage.objects for all to public using (true) with check (true);
      create policy unrelated_broad_project_read on public.home3d_projects for select to authenticated using (true);`)
    const as = async (id, role = 'authenticated') => {
      await db.exec(`reset role; set role ${role};`)
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id])
    }
    const upload = path => db.query("insert into storage.objects(bucket_id,name,metadata) values ('home3d-projects',$1,'{\"size\":100}')", [path])
    const publish = (path, revision) => db.query('select public.publish_home3d_project($1,$2,$3,$4,$5) as result', [project, '我的工程', path, 100, revision])
    await as(a)
    await upload(path)
    const saved = (await publish(path, null)).rows[0].result.project
    assert.equal(saved.owner_id, a); assert.equal(saved.revision, 1)
    assert.equal((await db.query('select * from public.home3d_projects')).rows.length, 1)
    assert.equal((await db.query('delete from storage.objects where name=$1 returning *', [path])).rows.length, 0, 'active blob cannot be deleted')
    assert.equal((await db.query("update storage.objects set metadata='{}' where name=$1 returning *", [path])).rows.length, 0, 'objects are immutable')
    await assert.rejects(db.query('delete from public.home3d_projects'), { code: '42501' })
    await as(b)
    assert.equal((await db.query('select * from public.home3d_projects')).rows.length, 0)
    assert.equal((await db.query('select * from storage.objects')).rows.length, 0)
    await assert.rejects(upload(path), { code: '42501' })
    await assert.rejects(publish(path, 1))
    await assert.rejects(db.query('select public.rename_home3d_project($1,$2,1)', [project, '越权修改']), { code: '40001' })
    await assert.rejects(db.query('select public.delete_home3d_project($1,1)', [project]), { code: '40001' })
    assert.equal((await db.query('delete from storage.objects where name=$1 returning *', [path])).rows.length, 0)
    await as('', 'anon')
    await assert.rejects(db.query('select * from public.home3d_projects'), { code: '42501' })
    await assert.rejects(publish(path, null), { code: '42501' })
    assert.equal((await db.query('select * from storage.objects')).rows.length, 0)
    await as(a)
    const renamed = (await db.query('select public.rename_home3d_project($1,$2,1) as result', [project, '新名称'])).rows[0].result
    assert.equal(renamed.revision, 2)
    await upload(next)
    await assert.rejects(publish(next, 1), { code: '40001' })
    assert.equal((await db.query('select object_path from public.home3d_projects')).rows[0].object_path, path)
    const updated = (await publish(next, 2)).rows[0].result
    assert.equal(updated.previous_path, path); assert.equal(updated.project.revision, 3)
    assert.equal((await db.query('delete from storage.objects where name=$1 returning *', [path])).rows.length, 1)
    assert.equal((await db.query('delete from storage.objects where name=$1 returning *', [next])).rows.length, 0)
    await assert.rejects(db.query('select public.delete_home3d_project($1,2)', [project]), { code: '40001' })
    await db.query('select public.delete_home3d_project($1,3)', [project])
    assert.equal((await db.query('delete from storage.objects where name=$1 returning *', [next])).rows.length, 1)
  } finally { await db.close() }
})
