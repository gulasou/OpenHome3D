import { app, BrowserWindow, dialog, Menu, safeStorage, shell } from 'electron'
import { spawn } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startDesktopServer } from './server.mjs'

app.setPath('userData', process.env.HOME3D_DESKTOP_DATA_DIR || join(app.getPath('appData'), 'OpenHome3D'))
const locked = app.requestSingleInstanceLock()
let window
let local
let quitting = false
if (!locked) app.quit()
else {
  app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.focus() })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', event => {
    if (!local || quitting) return
    event.preventDefault()
    quitting = true
    void local.close().finally(() => app.quit())
  })
  void app.whenReady().then(async () => {
    const appRoot = dirname(dirname(fileURLToPath(import.meta.url)))
    const publicRoot = join(appRoot, app.isPackaged ? 'dist' : 'dist-desktop')
    const encryptor = safeStorage.isEncryptionAvailable() ? {
      encrypt: value => safeStorage.encryptString(value).toString('base64'),
      decrypt: value => safeStorage.decryptString(Buffer.from(value, 'base64')),
    } : null
    local = await startDesktopServer({ root: publicRoot, dataDir: app.getPath('userData'), encryptor,
      cloudSdkFile: join(appRoot, app.isPackaged ? 'desktop/cloud-auth-sdk.mjs' : '.local/cloud-auth/cloud-auth-sdk.mjs') })
    window = new BrowserWindow({ title: 'OpenHome3D', width: 1440, height: 960, minWidth: 900, minHeight: 600,
      show: false, backgroundColor: '#fbf3e4', icon: join(publicRoot, 'brand/icon-512.png'),
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true } })
    const [name, value] = local.cookie.split('=')
    await window.webContents.session.cookies.set({ url: local.origin, name, value, httpOnly: true, sameSite: 'strict' })
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    window.webContents.session.setPermissionCheckHandler(() => false)
    const external = url => { if (/^https:\/\//i.test(url)) void shell.openExternal(url) }
    window.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: 'deny' } })
    window.webContents.on('will-navigate', (event, url) => {
      if (new URL(url).origin !== local.origin) { event.preventDefault(); external(url) }
    })
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: '文件', submenu: [{ label: '打开数据目录', click: () => void shell.openPath(app.getPath('userData')) }, { type: 'separator' }, { role: 'quit', label: '退出' }] },
      { label: 'AI 设置', submenu: [{ label: '编辑 API 密钥配置', click: () => {
        const editor = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe'), [local.configFile], { windowsHide: false, stdio: 'ignore' })
        editor.on('error', () => dialog.showErrorBox('无法打开配置', `请手动编辑：${local.configFile}`))
      } }, { label: '使用说明', click: () => void dialog.showMessageBox(window, { type: 'info', title: 'AI 配置',
        message: 'DeepSeek 与百炼：在“编辑 API 密钥配置”中填写各自的 Key，保存后重新打开 AI 面板。\n\nCodex：需在本机安装并登录 Codex CLI。桌面版不附带账号或额度。\n\n浏览器版与桌面版的数据独立，可用“保存工程 / 打开”迁移 .home3d 文件。' }) }] },
      { label: '编辑', submenu: [{ role: 'undo', label: '撤销文本' }, { role: 'redo', label: '重做文本' }, { type: 'separator' }, { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }] },
      { label: '视图', submenu: [{ role: 'togglefullscreen', label: '全屏' }] },
    ]))
    window.once('ready-to-show', () => window.show())
    await window.loadURL(local.origin)
  }).catch(error => {
    dialog.showErrorBox('OpenHome3D 启动失败', error.code === 'EADDRINUSE'
      ? '桌面版保存的端口正被其他程序占用。请关闭占用程序后重试；不会自动换端口，以保护本机工程数据。'
      : error.message)
    app.quit()
  })
}
