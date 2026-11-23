import assert from 'node:assert/strict'

const dialog = 'dialog[aria-label="云端贴图库"]'
const name = '青白格墙纸'

export async function checkTextureEditor({ page, click, mode }) {
  await page.click('button[title="显示 Display"]')
  for (const surface of ['wall', 'floor', 'ceiling']) {
    assert.ok(await page.$eval('[data-surface='+surface+']', el => el.textContent.includes('云端贴图库')))
  }
  const room = await page.$eval('[aria-label="装修应用范围"]', el => el.options[1].value)
  if (mode === 'development') {
    await page.$eval('[data-surface=wall] input[type=file]', async input => {
      const canvas = document.createElement('canvas')
      canvas.width = 48; canvas.height = 16
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'teal'; ctx.fillRect(0, 0, 24, 16)
      const file = await new Promise(done => canvas.toBlob(blob => done(new File([blob], 'pattern.png', {type:'image/png'}))))
      const files = new DataTransfer(); files.items.add(file); input.files = files.files
      input.dispatchEvent(new Event('change', {bubbles:true}))
    })
    const width = await page.waitForSelector('[data-surface=wall] input[type=number]')
    await width.click({clickCount:3}); await width.type('2.5'); await width.press('Enter')
    await page.waitForFunction(() => window.__store.getState().wallTexture?.widthM === 2.5)
  } else await page.select('[aria-label="装修应用范围"]', room)
  await click('云端贴图库', '[data-surface=wall] button')
  if (mode === 'development') {
    await page.type(dialog+' [aria-label="贴图名称"]', name)
    await page.waitForFunction(s => [...document.querySelectorAll(s+' button')].some(b => b.textContent==='上传当前贴图' && !b.disabled), {}, dialog)
    await click('上传当前贴图', dialog+' button')
    await page.waitForFunction((s,n) => [...document.querySelectorAll(s+' article')].some(el=>el.textContent.includes(n)&&el.textContent.includes('待审核')), {}, dialog, name)
    await click('关闭 Close', dialog+' button')
  } else {
    await page.waitForFunction((s,n) => [...document.querySelectorAll(s+' article')].some(el=>el.textContent.includes(n)), {}, dialog, name)
    await click('应用贴图', dialog+' article button')
    await page.waitForSelector(dialog, {hidden:true})
    const copied = await page.evaluate(async room => {
      const state = window.__store.getState()
      const {exportCompleteProject} = await import('/src/lib/projectPackage.ts')
      const packed = JSON.parse(await exportCompleteProject())
      const applied = packed.roomFinishes[room].wallTexture
      state.undo()
      const undone = !window.__store.getState().roomFinishes[room]?.wallTexture
      state.redo()
      return {width:applied.widthM, jpeg:applied.image.startsWith('data:image/jpeg;base64,'), undone, localOnly:!state.wallTexture}
    }, room)
    assert.deepEqual(copied, {width:2.5, jpeg:true, undone:true, localOnly:true})
  }
  await page.click('button[title="显示 Display"]')
}

export async function approveTexture(page, click) {
  await page.select('main select', 'texture')
  await click('查看贴图')
  await page.waitForFunction(() => document.querySelector('img[alt="送审贴图原图"]')?.naturalWidth === 48)
  page.once('dialog',dialog=>dialog.accept())
  await click('全部通过')
  await page.waitForFunction(() => document.body.innerText.includes('已通过并上架 1 个贴图'))
  await page.waitForFunction(() => document.body.innerText.includes('当前状态暂无贴图'))
}
