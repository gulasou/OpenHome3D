# 远程 AI 首版：用户安装登录，电脑执行任务

远程客户端预置同一 Supabase 的公开配置。注册、验证邮箱并登录后，直接使用“导入户型图”和“AI 渲染”；无需填写服务地址、API Key 或安装 Codex。Supabase 中转私有任务和图片，执行端主动取任务，因此无需公网 IP、端口转发或开放 Vite。

远程模式支持 Codex 识图，以及 Codex、阿里百炼 wan2.7-image-pro 渲染。用户可在“AI 渲染”的模型选项中选择，执行端分别上报两种模型的可用状态。Codex 出图能力和限额取决于执行端实际可用的工具及账号，百炼使用执行端配置的北京地域 API 账户额度。

## 管理员初始化一次

1. 在 Supabase **SQL Editor** 执行 [remote-ai.sql](remote-ai.sql) 全文。它不删除既有账号或云端工程。可以在项目目录用 `Get-Content -Raw .\docs\remote-ai.sql | Set-Clipboard` 复制全文，粘贴后运行；不是复制文件卡片文字。
2. 在项目根目录的 **`.env.worker.local`** 填写 Supabase 服务端配置。百炼可在该文件填写 `DASHSCOPE_API_KEY`，未填写时读取执行电脑现有 `.env.local` 的同名配置。文件已被 Git 忽略，Vite 禁止访问，也不会进入安装包。服务端密钥在 Supabase 项目的 API Keys 页面获取，只填在执行电脑的文件中。

```dotenv
SUPABASE_URL=https://你的项目.supabase.co
SUPABASE_SERVICE_ROLE_KEY=你的服务端Secret或旧版service_role密钥
DASHSCOPE_API_KEY=你的北京地域百炼密钥
```

3. 执行端使用专用 Codex 配置目录，避免加载个人插件、MCP、记忆及 Shell 工具。在项目目录的 PowerShell 中运行：

```powershell
$env:CODEX_HOME = Join-Path (Get-Location) '.local\ai-worker-codex'
codex login
```

4. 在同一项目目录运行：

```powershell
npm run ai:worker
```

只检查数据库权限、Codex 状态与百炼配置时，运行 `npm run ai:worker -- --check`，该命令不接任务。执行端至少有一个模型可用即可启动。要启用 Codex 时完成第 3 步的专用目录登录，原个人配置目录的登录不一定会自动用于专用目录。升级已有执行端时重新执行本页的 SQL 全文，新增百炼可用状态字段，再重启执行端。

执行端生成受控的专用配置，禁用 Shell、执行工具、应用插件和多代理。停止按 Ctrl+C。电脑关机、休眠、离线或所有模型均不可用时，客户端无法新建任务。退出窗口也会停止服务，本版没有开机自启。

若由后台方式启动，可在任务管理器中结束该执行端的 `node.exe`；本次后台进程 ID 记录在 `.local/ai-worker.pid`，日志在 `.local/ai-worker.log` 和 `.local/ai-worker.err.log`。结束前先确认命令行指向本项目的 `scripts/remote-ai-worker.mjs`，不要结束其他 Node 进程。停止后重新启动可能需要等待最多 45 秒让旧租约过期。

此进程拥有服务端密钥，能读取本项目云端数据。首版用于少量受信任用户试用；向不受信任用户公开前，应把执行端放到单独 Windows 账号或虚拟机，并限制其对个人文件的访问。工具开关不等于操作系统隔离。给多人提供长期服务应采用合适的 API/团队授权，不分发个人 Codex 登录文件。

## 生成发给用户的安装包

构建机已有 `VITE_SUPABASE_URL` 和 `VITE_SUPABASE_PUBLISHABLE_KEY` 时，执行：

```powershell
npm run dist:win:client -- --config.directories.output=.local/remote-ai-installer --config.win.artifactName=OpenHome3D-RemoteAI-Windows-x64-Setup.exe
```

该命令只对这次构建启用 `VITE_REMOTE_AI=true`，不改原来的本机版配置。安装包只包含公开配置及客户端，不包含执行端密钥、执行端程序或 Codex 登录凭据。用户安装后在侧栏注册、验证邮箱和登录，然后使用 AI。未登录仍可本机编辑、保存工程，远程 AI 必须登录。

浏览器也可构建远程模式：在构建环境设置 `VITE_REMOTE_AI=true` 后运行 `npm run build`。本机开发版不设置该变量则继续使用本机 AI。

## 首版规则

- 一个执行端、同时一个任务，按入队时间处理。重复执行端不能抢占在线实例；旧实例失去心跳后不能发布结果。
- 每个账号只允许一个未结束任务；滚动 24 小时最多提交 10 个，全站最多 50 个；队列最多 20 个。取消和失败也计入提交次数，避免反复请求耗尽额度。额度按账号限制并不防止批量注册，本版不适合无审核开放运营。
- 输入 JSON（含原图和参考图）最多 16 MiB，结果最多 32 MiB；只接受 PNG/JPEG，远程渲染最多收集五张参考图，识图最多四张局部图。
- 图片经 Supabase 私有存储中转，再由执行端提交给模型服务。任务和输入/输出最长保留约 24 小时；执行端在线时清理到期数据，离线期间不会自动清理。Supabase 的存储和流量仍按项目额度计算。
- 用户只可读自己的任务及文件，不能上传结果、修改状态或取消别人的任务。执行端密钥不能提供给客户端。取消只针对当前账号。
- 三分钟未完成上传或二十分钟未执行的任务，会在执行端取任务时标记失败。执行端更换实例后将遗留运行任务标记失败，**不自动重试**，避免重复扣额度。
- 状态显示上传、排队、处理中；支持主动取消。关闭面板继续等候；刷新、关闭程序或网络中断后，远程任务可能继续，可再次打开并使用“取消我的任务”。不会自动把迟到结果导入场景。
- 识图成功仍进入原图核对，确认导入才替换工程。AI 渲染继续沿用当前截图、参考图、提示词、历史和下载流程。

执行端运行中若与 Supabase 短暂断开，终端会显示失败步骤和可用的状态码。连接会在 46 秒后重新尝试，让旧租约过期。已领取且结果未确认的任务不会重新执行，恢复后可处理后续任务。两种模型均不可用时，执行端暂停领取任务并继续检查。

## 验证

```powershell
npm run smoke:remote-ai
npm run smoke:auth
npm run smoke:cloud-projects
npm run smoke:desktop
npm run smoke:ai
npm run build
```

自动化使用本机 PostgreSQL/RLS、模拟 Supabase、Codex 和百炼。真实识图和渲染会消耗账号额度，需另行安排。首次真实验收可在另一台电脑登录，检查执行端离线、在线排队、识图核对、两种模型渲染、取消，以及不同账号的数据隔离。
