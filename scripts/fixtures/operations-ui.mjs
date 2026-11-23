import assert from 'node:assert/strict'
import { approveTexture } from './cloud-texture-ui.mjs'

export async function checkOperationsPage({page,click:clickNow,service,accounts,model,origin}) {
  const click=async(text,selector='button')=>{
    await page.waitForFunction((s,t)=>[...document.querySelectorAll(s)].some(el=>!el.disabled && el.textContent.includes(t)),{},selector,text)
    await clickNow(text,selector)
  }
  const [{user},{account:other,user:reporter}]=accounts
  await other.ops.roles()
  await service.sql("insert into home3d_ops.roles values($1,'admin') on conflict do nothing",[user.id])
  const ticket=crypto.randomUUID()
  await other.ops.message({ticket,id:crypto.randomUUID(),title:'上传问题',body:'预览为空',user:reporter.id,images:[]})
  await page.goto(new URL('ops.html',origin).href,{waitUntil:'networkidle0'})
  const waitText=text=>page.waitForFunction(v=>document.body.innerText.includes(v),{},text)
  await waitText('运营概览')
  assert.equal(await page.$('canvas'),null,'operations page does not start the editor')
  await click('素材审核','nav button')
  await click('查看模型')
  await page.waitForSelector('canvas[aria-label="模型预览 Model preview"]')
  await click('通过并上架');await waitText('当前状态暂无模型')
  assert.equal((await other.models.download({userId:reporter.id,id:model.id})).model.review_status,'published')
  await approveTexture(page,click)
  await service.sql(`insert into public.home3d_models(id,owner_id,name,category,thumbnail,object_path,byte_size)
    select seed.id,m.owner_id,'批量测试 '||seed.id,m.category,m.thumbnail,m.owner_id||'/'||seed.id||'.json',m.byte_size
    from public.home3d_models m cross join (select gen_random_uuid() id from generate_series(1,21)) seed where m.id=$1`,[model.id])
  await page.select('main select','model')
  let confirmation
  page.once('dialog',async dialog=>{confirmation=dialog.message();await dialog.dismiss()})
  await click('全部通过')
  await page.waitForFunction(()=>[...document.querySelectorAll('.ops-actions button')].some(button=>button.textContent==='全部通过'&&!button.disabled))
  assert.match(confirmation,/全部 21 个待审模型/)
  const pending=await service.sql("select count(*)::int as count from public.home3d_models where name like '批量测试 %' and review_status='pending'")
  assert.equal(pending.rows[0].count,21)
  page.once('dialog',async dialog=>{confirmation=dialog.message();await dialog.accept()})
  await click('全部通过')
  await waitText('已通过并上架 21 个模型')
  assert.match(confirmation,/全部 21 个待审模型/)
  await waitText('当前状态暂无模型')
  assert.equal(await page.$eval('.ops-actions button.ops-approve',button=>button.disabled),true)
  const published=await service.sql("select count(*)::int as count from public.home3d_models where name like '批量测试 %' and review_status='published'")
  assert.equal(published.rows[0].count,21)
  await service.sql("delete from public.home3d_models where name like '批量测试 %'")
  await click('反馈工单','nav button');await waitText('上传问题');await click('上传问题')
  await click('认领工单');await page.waitForSelector('textarea')
  await page.type('textarea','已复核');await click('发送回复');await waitText('已复核')
  await click('关闭工单');await waitText('已关闭')
  assert.ok((await other.ops.messages({id:ticket})).some(m=>m.body==='已复核'))
  await click('版本发布','nav button')
  await page.type('input[placeholder]','0.12.0');await page.type('input[type=url]','https://downloads.example.com/app.exe')
  await page.type('textarea','新增模型审核');await click('预览公告');await click('确认发布');await waitText('已发布')
  assert.equal((await other.ops.versions({platform:'windows'}))[0].version,'0.12.0')
  await click('角色授权','nav button')
  await page.type('input[type=email]',reporter.email);await page.select('main select','support');await click('授予权限');await waitText(reporter.email)
  assert.deepEqual(await other.ops.roles(),['support'])
  await click('操作审计','nav button');await waitText('认领工单')
  await page.select('main select','role.grant');await click('查询');await waitText(reporter.id)
  await click('运营概览','nav button');await waitText('远程 AI 任务')
  await page.select('.ops-trend select','models')
  await page.waitForSelector('svg[aria-label="素材送审每日折线图"]')
  await page.select('main > .ops-actions select','30')
  const slider=await page.waitForSelector('.ops-trend input[max="29"]')
  await slider.evaluate(el=>el.closest('section').scrollIntoView({block:'center'}))
  const dateSelection=()=>slider.evaluate(el=>({
    value:el.value,day:el.getAttribute('aria-valuetext'),detail:el.closest('section').querySelector('output').textContent,
  }))
  const initial=await dateSelection()
  const box=await slider.boundingBox(),y=box.y+box.height/2
  await page.mouse.move(box.x+box.width-16,y)
  await page.mouse.down()
  await page.mouse.move(box.x+box.width/2,y,{steps:8})
  await page.mouse.up()
  const dragged=await dateSelection()
  assert.notEqual(dragged.value,initial.value)
  assert.notEqual(dragged.day,initial.day)
  assert.ok(dragged.detail.includes(dragged.day))
  const points=await page.$eval('.ops-trend polyline',line=>
    [0,line.points.numberOfItems-1].map(i=>{
      const {x,y}=line.points.getItem(i).matrixTransform(line.getScreenCTM())
      return {x,y}
    }))
  const {daily}=await accounts[0].account.ops.stats(30)
  const tooltip='.ops-trend [role="tooltip"]'
  const expectTooltip=async day=>{
    await page.waitForFunction((selector,date)=>document.querySelector(selector)?.textContent.includes(date),{},tooltip,day.day)
    const text=await page.$eval(tooltip,node=>node.textContent)
    assert.match(text,new RegExp('素材送审[^0-9]*'+day.models+'(?![0-9])'))
  }
  await page.mouse.move(points[0].x,points[0].y)
  await expectTooltip(daily[0])
  assert.deepEqual(await dateSelection(),dragged,'hovering a different day keeps the slider date')
  await page.mouse.click(points[1].x,points[1].y)
  await expectTooltip(daily.at(-1))
  assert.deepEqual(await dateSelection(),dragged,'clicking a different day keeps the slider date')
  await page.mouse.move(box.x+box.width/2,y)
  await page.waitForSelector(tooltip,{hidden:true})
  const viewport=page.viewport()
  for (const width of [390,779,1440]) {
    await page.setViewport({...viewport,width})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overview fits '+width+' px')
  }
  await page.screenshot({path:'.local/cloud-models-ui/overview.png',fullPage:true})
  await page.setViewport(viewport)
  assert.equal(await page.$('canvas'),null)
  console.log('Operations browser: real model preview, single and cross-page approval, ticket reply/close, release, role grant, audit and metrics passed')
}

