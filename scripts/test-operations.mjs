import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { cloudModelService } from './fixtures/cloud-model-service.mjs'

test('operations migration, roles, moderation, private tickets, releases, durable metrics and audit',async()=>{
  const svc=await cloudModelService(),db=svc.db,admin=randomUUID(),user=randomUUID(),other=randomUUID(),staff=randomUUID()
  const sql=async(q,args=[])=> (await db.query(q,args)).rows
  const as=async(id,role='authenticated')=>{await db.exec('reset role; set role '+role);await sql("select set_config('request.jwt.claim.sub',$1,false)",[id])}
  const scalar=async(q,args=[])=>Object.values((await sql(q,args))[0])[0]
  const migration=await readFile(new URL('../docs/operations.sql',import.meta.url),'utf8')
  try {
    for(const [id,email] of [[admin,'admin'],[user,'owner'],[other,'other'],[staff,'operator']]) await sql('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[id,email+'@example.com'])
    await sql("insert into home3d_ops.roles values($1,'admin')",[admin])
    await as(user)
    await assert.rejects(sql("select home3d_ops_grant('owner@example.com','admin',true)"),{code:'42501'})
    await assert.rejects(sql('select home3d_ops_stats(7)'),{code:'42501'})
    await assert.rejects(sql('select * from home3d_ops.audit'),{code:'42501'})
    await as(admin)
    await assert.rejects(sql("select home3d_ops_grant('admin@example.com','admin',false)"),/至少保留/)
    for(const role of ['review','support','audit','release']) await sql("select home3d_ops_grant('operator@example.com',$1,true)",[role])
    const assignments=await scalar("select home3d_ops_list('roles')")
    assert.deepEqual(assignments.find(row=>row.user_id===staff).roles,['audit','release','review','support'])
    await as(staff)
    assert.equal((await scalar('select home3d_ops_roles()')).length,4)
    await assert.rejects(sql("select home3d_ops_list('roles')"),{code:'42501'})

    const id=randomUUID(),path=user+'/'+id+'.json'
    await as(user)
    await sql("insert into storage.objects(bucket_id,name,metadata) values('home3d-models',$1,'{\"size\":10}')",[path])
    await sql("select publish_home3d_model($1,'椅子','SEATING','data:image/png;base64,YQ==',10)",[id])
    const visible=()=>scalar('select count(*)::int from home3d_models where id=$1',[id])
    const fileVisible=(name)=>scalar('select count(*)::int from storage.objects where name=$1',[name])
    await as(other);assert.equal(await visible(),0);assert.equal(await fileVisible(path),0)
    await as(staff);assert.equal(await fileVisible(path),1)
    await sql("select home3d_ops_review($1,0,'rejected','缺少纹理')",[id])
    await as(user);await sql("select home3d_ops_review($1,1,'pending','')",[id])
    await as(staff);await sql("select home3d_ops_review($1,2,'published','')",[id])
    await assert.rejects(sql("select home3d_ops_review($1,2,'offline','过期')",[id]),/已变化/)
    await as(other);assert.equal(await visible(),1);assert.equal(await fileVisible(path),1)
    await sql("select set_config('test.storage_operation','object.sign_many',false)")
    assert.equal(await fileVisible(path),0)
    await sql("select set_config('test.storage_operation','object.get_authenticated',false)")
    await as(staff);await assert.rejects(sql("select home3d_ops_review($1,3,'offline','')",[id]),/原因/)
    await sql("select home3d_ops_review($1,3,'offline','版权到期')",[id])
    await as(other);assert.equal(await fileVisible(path),0);assert.equal(await visible(),0)

    const ticket=randomUUID(),message=randomUUID(),screenshot=user+'/'+message+'/0.png'
    await as(user);await sql("insert into storage.objects(bucket_id,name,metadata) values('home3d-feedback',$1,'{\"size\":128}')",[screenshot])
    const write=()=>sql('select home3d_ticket_message($1,$2,$3,$4,$5)',[ticket,message,'上传问题','工单私密正文',[screenshot]])
    await write();await write()
    assert.equal((await sql('select * from home3d_ticket_read($1)',[ticket])).length,1)
    assert.equal((await sql('delete from storage.objects where name=$1 returning id',[screenshot])).length,0)
    await as(other);assert.equal(await fileVisible(screenshot),0)
    await assert.rejects(sql('select * from home3d_ticket_read($1)',[ticket]),{code:'42501'})
    assert.equal((await sql('select * from home3d_ticket_list(false,0)')).length,0)
    await as(staff);assert.equal(await fileVisible(screenshot),1)
    await sql("select home3d_ops_ticket($1,'claim')",[ticket])
    await sql("select home3d_ticket_message($1,$2,null,'客服私密正文','{}')",[ticket,randomUUID()])
    await sql("select home3d_ops_ticket($1,'close')",[ticket])
    await as(user);assert.equal((await sql('select * from home3d_ticket_read($1)',[ticket])).length,2)
    await assert.rejects(sql("select home3d_ticket_message($1,$2,null,'修改','{}')",[ticket,randomUUID()]),/关闭/)

    await as(staff)
    const release=await scalar("select home3d_ops_release('0.10.0','windows','修复','https://downloads.example.com/app.exe')")
    await assert.rejects(sql("select home3d_ops_release('0.11.0','windows','错误','file:///a')"),{code:'23514'})
    await as('','anon')
    assert.equal((await sql("select * from home3d_versions('windows')"))[0].id,release)
    assert.equal(await fileVisible(screenshot),0)
    await assert.rejects(sql("select home3d_ops_list('audit')"),{code:'42501'})
    await as(staff);await sql('select home3d_ops_withdraw($1)',[release])
    assert.equal((await sql("select * from home3d_versions('windows')")).length,0)
    await db.exec('reset role')
    const job=randomUUID()
    await sql("insert into home3d_ai_jobs(id,owner_id,kind,input_path) values($1,$2,'render',$3)",[job,user,user+'/'+job+'/input.json'])
    await sql("update home3d_ai_jobs set status='succeeded' where id=$1",[job])
    await sql("update home3d_ai_jobs set status='succeeded' where id=$1",[job])
    await sql('delete from home3d_ai_jobs where id=$1',[job]);await db.exec(migration)
    await sql("update auth.users set created_at=(((now() at time zone 'Asia/Shanghai')::date-6)::timestamp at time zone 'Asia/Shanghai')-interval '1 second' where id=$1",[admin])
    await as(staff)
    const stats=await scalar('select home3d_ops_stats(7)')
    assert.equal(stats.ai.render_succeeded,1);assert.equal(stats.closed,1);assert.equal(stats.models,2)
    for (const days of [7,30]) {
      const totals=await scalar('select home3d_ops_stats($1)',[days])
      assert.equal(totals.daily.length,days)
      for(const metric of ['accounts','models','tickets']) {
        assert.equal(totals.daily.reduce((sum,d)=>sum+d[metric],0),totals[metric])
      }
      assert.equal(totals.daily.at(-1).models,2)
      assert.equal(totals.daily[0].models,0)
      assert.equal(totals.accounts,days===7?3:4)
    }
    const audit=await scalar("select home3d_ops_list('audit',0,$1)",[{actor:'operator@example.com',action:'ticket.reply'}])
    assert.equal(audit.length,1);assert.ok(!JSON.stringify(audit).includes('私密正文'))
    await as(admin);await sql("select home3d_ops_grant('operator@example.com','audit',false)")
    await as(staff);await assert.rejects(sql('select home3d_ops_stats(7)'),{code:'42501'})
  }finally{await svc.close()}
})

