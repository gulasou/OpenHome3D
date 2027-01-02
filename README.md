<div align="center">
  <img src="public/brand/logo-static.png" alt="OpenHome3D logo" width="72" />
  <h1>OpenHome3D</h1>
  <p><strong>Design a playful 3D home in the browser — then let local Codex AI understand or repaint it.</strong></p>
  <p>
    <a href="https://yuyou-dev.github.io/OpenHome3D/"><strong>▶ Try the browser demo</strong></a>
    · <a href="#install-with-codex-recommended">Install with Codex</a>
    · <a href="#community--pull-requests">Contribute</a>
    · <a href="#中文使用指南">中文</a>
  </p>
  <p><sub>Open source · MIT · No account required · Optional shared email accounts via Supabase Auth</sub></p>
</div>

---

## 二次开发总览与系统架构

本仓库基于开源 3D 家居编辑器底座进行 **云端全栈、运营后台与 Windows 桌面化二次开发**，核心新增能力包括：

- **Supabase / PostgreSQL 云端化**：跨端邮箱账号与验证恢复、云端工程保存、共享 3D 模型与贴图库（启用 `RLS` 行级安全与私有 Storage 路径鉴权），详见 [在线邮箱账号](docs/email-account.md) 与 [云端工程](docs/cloud-projects.md)。
- **RBAC 独立运营后台（`ops.html`）**：基于 `home3d_ops` 独立 Schema 实现可组合权限（审核/工单/发布/审计）、3D 素材上下架审核、带私有截图附件的客服工单及全链路操作审计，详见 [运营后台说明](docs/operations.md)。
- **异步 Remote AI 队列与执行端**：设计 `home3d_ai_jobs` 状态机队列与心跳租约，通过 Node.js `remote-ai-worker.mjs` 隔离托管密钥，集成 DeepSeek 户型门窗识别与阿里百炼万相渲染，详见 [远程 AI 文档](docs/remote-ai.md)。
- **Electron 桌面安全改造与自动化测试**：`127.0.0.1` + 窗口专属会话隔离服务、`safeStorage` 凭证加密（离线 `scrypt` 兜底）；依托 **PGlite + Node test + Puppeteer** 构建覆盖 SQL 权限、AI 与桌面端的烟雾测试，详见 [Windows 使用说明](docs/windows-desktop.md)。

```mermaid
flowchart TB
    subgraph Clients["多端客户端层"]
        Web["Web 3D 编辑器 (React 19 / Three.js)"]
        Desktop["Windows 桌面版 (Electron / safeStorage)"]
        OpsUI["运营审核后台 (ops.html / RBAC)"]
    end

    subgraph Cloud["Supabase 云端数据与权限层"]
        Auth["Supabase Auth (邮箱验证 / 会话续期)"]
        PG["PostgreSQL (RLS 行级安全 / home3d_ops)"]
        Storage["Private Storage (模型 / 贴图 / 工单截图)"]
        Queue["AI 任务状态机队列 (home3d_ai_jobs / 租约)"]
    end

    subgraph Worker["远程 AI 执行层"]
        AIWorker["Node.js 执行端 (remote-ai-worker.mjs)"]
        DeepSeek["DeepSeek (户型门窗识别)"]
        Wan["阿里百炼万相 (写实与风格渲染)"]
    end

    Web --> Auth
    Web --> PG
    Web --> Storage
    Desktop --> Auth
    Desktop --> PG
    Desktop --> Storage
    OpsUI --> PG
    OpsUI --> Storage
    Web --> Queue
    Desktop --> Queue
    Queue --> AIWorker
    AIWorker --> Storage
    AIWorker --> DeepSeek
    AIWorker --> Wan
```

## 运行界面预览

| 3D 室内编辑主界面 | AI 写实风格重绘对比 |
| :---: | :---: |
| ![Editable cartoon room in OpenHome3D](docs/screenshot-main.png) | ![Photorealistic AI repaint of the same room](docs/ai-repaint-photoreal.webp) |
| **3D 模型与家具库** | **房间布局与家具交互** |
| ![OpenHome3D model browser](docs/screenshot-browser.png) | ![OpenHome3D furniture selection](docs/screenshot-select.png) |

---

OpenHome3D is the open-source edition of **家居生成器 Cartoon (Home Generator Cartoon)**. Start from a studio, one-bedroom, or two-bedroom home; let the seeded layout engine furnish it; then edit rooms, openings, structure, and furniture in a cel-shaded 3D diorama.

The [online demo](https://yuyou-dev.github.io/OpenHome3D/) runs entirely in the browser. Install the project locally to unlock the new Codex AI workflow.

Windows 桌面安装版：`npm run dist:win` 生成 `release/` 下的安装程序，双击安装后无需运行 npm。AI 配置和浏览器工程迁移见 [Windows 使用说明](docs/windows-desktop.md)。网页版和桌面版可配置共用的 [在线邮箱账号](docs/email-account.md)；未配置时桌面版保留 [仅本机账号](docs/local-email-account.md)。

运营人员使用独立网页 `ops.html` 审核共享模型、分配岗位、查看审计与统计、发布版本及处理反馈。首次启用见[运营后台配置与使用说明](docs/operations.md)。

## ✨ AI milestone: floor plan in, finished room out

The latest milestone adds a real AI layer to OpenHome3D, not just another editor control. Your own local [Codex CLI](https://github.com/openai/codex) gives the app two optional superpowers:

1. **Understand a floor plan** — import a PNG or JPEG; Codex traces room polygons, walls, doors, windows, balconies, stairs and voids. Recognition opens a source/geometry comparison automatically; optionally choose **Edit furniture**, place furniture plan symbols, then **Generate 3D** to build the matching scene. Your current home changes only after explicit confirmation.
2. **Repaint the 3D scene** — turn the current cartoon composition into a photorealistic, cinematic, anime, cyberpunk, watercolor, clay, or cel-style image, while keeping the room layout and camera framing as the guide.

| Editable OpenHome3D scene | Example local AI repaint |
| --- | --- |
| ![Editable cartoon room in OpenHome3D](docs/screenshot-main.png) | ![Photorealistic AI repaint of the same room](docs/ai-repaint-photoreal.webp) |

The image on the right is an example repaint from the scene on the left. Generative images can reinterpret small details; the editable 3D scene always remains your source of truth.

### Why local Codex?

- OpenHome3D never asks for an API key or reads your Codex credential files.
- Codex manages its own ChatGPT login and runs only when you request floor-plan understanding or a repaint.
- The static GitHub Pages demo stays backend-free. AI buttons explain that local installation is required instead of silently failing.

## What you can make

- **A furnished whole home in one click** — 8 room types and 3 home templates; the same seed recreates the same layout.
- **An editable floor plan in 3D** — drag and resize template rooms, or import precise polygons and independent walls. Imported structures offer scale calibration, wall dimensions and hosted opening edits; stairs, voids and bay ledges retain distinct geometry.
- **A room that feels like yours** — browse 337 bundled CC0 models, tune 18 parametric pieces, upload your own model, then move, rotate, duplicate, resize, or swap furniture.
- **A stylized presentation** — flat cel-shaded colors, ink outlines, soft shadows, isometric and perspective cameras, plus exportable project files.
- **Edits that survive regeneration** — hand-added, edited, locked and legacy furniture stays through Shuffle; density only rebuilds unprotected automatic decorations. Room resizing clamps existing positions, and changed wall connections are repaired with a notice when an opening must be removed.
- **Recovery and fast discovery** — 50-step session undo/redo, Chinese/English model search, and whole-home camera fitting on first load, reset and projection changes.
- **An AI-assisted concept image** — import a plan or repaint the designed room locally through Codex.

## Use OpenHome3D

**邮箱账号 / Email accounts**：网页版与 Windows 桌面版支持可选的在线邮箱注册、验证码验证、密码登录及找回密码。需先配置同一 Supabase 项目与正式发信服务，见 [配置和使用说明](docs/email-account.md)。未配置时网页提示服务未配置，桌面仍可使用旧本机账号；登录不会同步工程或 AI 密钥。

**云端工程 / Cloud projects**：登录后可手动保存完整工程、跨设备打开、重命名和删除，保留上传模型、贴图与全部装修方案。需先在 Supabase SQL Editor 执行 [初始化 SQL](docs/cloud-projects.sql)，详见 [使用说明](docs/cloud-projects.md)。文件私有且按账号隔离，单个工程上限 50 MB；本地保存继续可用，AI 密钥和渲染历史不上传。

**共享云端模型库 / Cloud models** 支持所有登录用户浏览和下载，已验证邮箱的用户可发布本机模型并删除自己的发布记录。入口在“添加家具 → 云端模型库”，下载后沿用本机摆放和完整工程保存。使用前执行 [模型库初始化 SQL](docs/cloud-models.sql)，操作和测试见 [模型库说明](docs/cloud-models.md)。

**云端贴图库**　在“显示 Display”选择整套或房间，在墙面、地板或天花板下选择本机图片，再打开“云端贴图库”上传当前贴图。审核通过后，其他已登录用户可从“共享贴图”应用到自己的工程。应用时带入保存的平铺宽度，图片随完整 `.home3d` 工程保存。已配置运营后台的项目还需在 Supabase SQL Editor 执行一次[贴图库初始化 SQL](docs/cloud-textures.sql)。

**远程 AI 客户端 / Remote AI**：`npm run dist:win:client` 构建安装后登录即可提交任务的专用客户端。管理员运行 `npm run ai:worker`，通过 Supabase 私有队列接收 Codex 识图，以及 Codex 和阿里百炼渲染任务，不需开放本机端口。初始化、执行端登录、用量限制和验证见 [远程 AI 说明](docs/remote-ai.md)。

### Try it now — no installation

Open the [live browser demo](https://yuyou-dev.github.io/OpenHome3D/). It includes the complete manual designer; local AI features are intentionally unavailable on the static site.

### Install with Codex (recommended)

These are instructions **for the Codex desktop app**, not terminal commands:

1. Open Codex Desktop and create a new task.
2. Copy only the sentence inside the code block for the outcome you want.
3. Paste it into the Codex chat box and send it. Codex will follow the linked runbook, preserve existing work, verify the result, and ask before destructive or system-level actions.

#### App + GitHub/Community Companion

Best for most contributors: installs the designer and the guided community/PR tools.

```text
Read and complete https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/INSTALL.md to set up and run OpenHome3D, set up its Companion, verify both, and open the app in the built-in browser.
```

#### OpenHome3D app only

```text
Read https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/INSTALL.md and set up, verify, run, and open only the OpenHome3D app; skip the Companion.
```

#### Update an existing installation

```text
Read https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/UPGRADE.md and safely update my existing OpenHome3D app, preserve local work, verify it, restart it, and open it.
```

#### Remove the app

```text
Read https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/UNINSTALL.md and prepare to remove only the OpenHome3D app; preview the exact files and preserve my work before asking me to confirm removal.
```

#### Set up the Companion only

```text
Read https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/plugins/openhome3d-companion/LIFECYCLE.md and set up and verify the OpenHome3D Companion only, then explain how to activate it in a new Codex task.
```

#### Update the Companion only

```text
Read https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/plugins/openhome3d-companion/LIFECYCLE.md and safely update and verify only my OpenHome3D Companion, then explain how to reload it in Codex.
```

#### Remove the Companion only

```text
Read https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/plugins/openhome3d-companion/LIFECYCLE.md and prepare to remove only the OpenHome3D Companion; show me what will change and ask before removing its marketplace.
```

The app and Companion are independent; removing one never removes the other.

After installing or updating the Companion, fully restart Codex Desktop, create a new task, then attach **OpenHome3D Companion** from **Sources → Use plugins**. Ordinary prompt text alone does not attach a plugin.

### Install manually

Requires [Node.js](https://nodejs.org/) `^20.19.0 || >=22.12.0`, matching the installed Vite version.

```bash
git clone https://github.com/yuyou-dev/OpenHome3D.git
cd OpenHome3D
npm ci
npm run dev
```

Open the local URL printed by the terminal. The random port (40000–65000) is cached in `.port`; strict port mode fails if it is occupied. Stop the old service or remove `.port` before restarting to select another port. Built-in models ship with the repository; ordinary startup does not download assets.

To use Codex recognition and AI rendering, also install and sign in to Codex CLI, then run the project check:

```bash
npm i -g @openai/codex@latest
codex login
npm run doctor
```

`npm run doctor` checks Node compatibility, the Codex CLI version, and `codex login status`. The version check requires CLI **0.153.1 or newer**. For GPT-6.2 Astra floor-plan recognition, use a recent CLI that lists the model. Version 0.169.1 was verified to list it. Upgrade with `npm i -g @openai/codex@latest`. [Codex changelog](https://learn.chatgpt.com/docs/changelog)

On Windows, npm's `codex.cmd` / `codex.ps1` launchers are resolved to the installed Codex JavaScript entry point and run with Node. `HOME3D_CODEX_BIN` also accepts a native `codex.exe` or that JavaScript entry point. Restart the dev server after changing this environment variable.

### DeepSeek 户型识别

在项目根目录将 `.env.example` 复制为 `.env.local`（已有文件则直接编辑），填写你自己的 [DeepSeek API Key](https://platform.deepseek.com/api_keys)：

```dotenv
DEEPSEEK_API_KEY=你的密钥
DEEPSEEK_MODEL=deepseek-flash
```

重启 `npm run dev`，在「整宅 Home → 识别模型」选择 **DeepSeek**，再点击「导入户型图」。沿用原有流程：识别 → 核对户型 → 编辑家具 → 生成 3D；跳过家具编辑时仍可直接导入。模型通过 [DeepSeek 官方图片接口](https://api-docs.deepseek.com/guides/vision/) 识别原图，需使用支持图片输入的模型；不是所有 DeepSeek 文本模型都支持看图。此识别方式无需安装或登录 Codex；AI 渲染可独立选择 Codex 或百炼。

DeepSeek 识别在同一次请求内附带四张 62% 重叠局部图，整图最多保留 2400 像素长边，局部图明确标注在整图中的范围。模型描出门窗洞口两端，程序沿所属墙计算中心和宽度；明显偏离宿主墙或超出原图坐标基准的数据会拒绝导入，不自动换到最近墙上。提示词要求按墙体中心线描墙、房间多边形贴墙内皮，并按门洞缺口而非门扇/开启弧线取两端；门宽超出常见范围会在核对页提示，卧室/卫生间门扇若开向走廊会按相邻房间侧自动翻转到室内并标注。多个一致的尺寸标注会用于校正统一比例，冲突时维持原比例并保留警告。识别前可在「补充识别说明」填入已确认的阳台、飘窗、无门通道等信息；两种识别模型均接受说明。局部瓦片增加输入图片用量，但不额外发起第二次识别；仍需在核对页确认实际位置，不能保证仅凭图片达到测绘精度。

密钥只供电脑服务端读取，不发到浏览器、不写入工程或日志，`.env.local` 不参与 Git 存档。户型图会发送到 DeepSeek，使用你的 API 账户额度。识别使用低强度思考、80,000 token 总输出预算及紧凑 JSON，避免默认高强度思考耗尽较小预算；实际用量按模型返回计费。支持取消、断开后中止、排队及 600 秒超时；缺密钥、余额不足、限流、返回数据不完整均会提示，失败不会覆盖当前工程，也不会自动切换模型重试。识别的尺寸和墙体仍须核对。离线回归：`npm run smoke:ai`、`npm run smoke:ai-flow`。

### 阿里百炼 AI 渲染（北京）

在项目根目录 `.env.local` 追加自己的北京地域百炼密钥（与 DeepSeek 密钥分别配置）：

```dotenv
DASHSCOPE_API_KEY=你的北京地域百炼密钥
```

重启 `npm run dev`，打开「AI 渲染」，将「模型」切换为 **阿里百炼 · wan2.7-image-pro**，再生成效果图。此方式直接调用 [万相图像编辑接口](https://help.aliyun.com/zh/model-studio/wan-image-generation-and-editing-api-reference)，无需 Codex 登录；当前接入北京地域，不能混用新加坡密钥。一次生成 1 张、图像编辑最高 2K，继续支持取景、比例、材质预设、参考照片、后台等待、结果对比、下载和历史记录。「保留贴图写实」预设可以要求保留截图中的墙纸与地板纹理，但图生图不能保证构图和细节完全不变。

输入图片由浏览器铺白、适配模型尺寸要求，截图作为主要编辑对象，参考照片仅用于材质。提示词与预设合计需少于约 4800 字符，超限时在调用前报错。结果图片由电脑服务端下载并校验为 PNG，再以图片内容写入现有 IndexedDB 历史，避免依赖 24 小时有效的云端链接；下载不向图片服务器转发 API Key。密钥不会返回浏览器或进入工程与 Git。

取消、刷新或关闭页面只停止本程序等待和结果接收，**百炼云端可能继续生成并计费**；600 秒超时同样不能保证云端任务已停止。有结果记录时优先使用「重新获取本次结果」，不要反复点击生成新图。失败不自动重新生成，不覆盖上一次完整效果图。常规检查使用模拟响应，不消耗真实百炼额度：`npm run smoke:ai`、`npm run smoke:ai-flow`。

程序直接从返回 JSON 的 `output.choices[].message.content[].image` 提取图片，也兼容 `output.results[].url`；若返回 `task_id`，会查询该任务直到完成。下载前将服务端结果 JSON 保存至 Git 忽略且禁止网页直接访问的 `.local/wan-results/`，不保存 API Key。下载失败时，面板显示「重新获取本次结果（不生成新图）」：只查询或下载同一次任务，不重新发起生图，原截图、提示词和参考图仍与本次结果绑定。关闭再打开面板可继续；刷新页面会丢失前端输入快照，但本机结果 JSON 仍保留，临时图片链接通常在 24 小时后过期。更早版本未保存的任务无法凭空找回；不需要到控制台找图片链接。

## A five-minute first project

1. Choose **Home** and start with Studio, 1BR, or 2BR — or import a floor-plan image locally using Codex or DeepSeek.
2. For templates, open **Room** to change type, dimensions or partition height. For imported architectural plans, use the structure panel to inspect levels, calibrate scale and edit walls/openings.
3. Press **Shuffle** until the seeded furnishing feels close, then drag and edit individual pieces.
4. Use the top toolbar to switch view, projection, pan mode, cutaway walls, windows, floor slab, and furniture visibility.
5. Use **Save** to download a portable `.home3d` project; **Open** restores it and **Layout** exports the compatible lightweight JSON. When local AI is available, open **AI Render** to make and compare a concept image.

**墙体颜色**：打开顶栏「显示 Display」，点击色块选择整宅墙色，或「恢复默认墙色」。实时生效、支持撤销，并随浏览器状态、工程及布局文件保存；旧工程默认保持奶油色。普通墙、隔墙和识别户型墙体使用同一颜色，门窗框、地板和天花板保持原配色。自由漫游直接显示新墙色，已生成的全景需重新生成。卡通光照和阴影会影响画面中看到的色泽。

Helpful controls: arrow keys nudge the selected item; `A` / `E` rotate it; `Alt` temporarily disables grid snap; right-drag or `Shift` + left-drag pans the camera.

## Editing recovery and project files


Undo/redo uses Ctrl/⌘ Z, Ctrl/⌘ Shift Z or Ctrl Y. A drag, continuous arrow-key edit or slider gesture counts as one step; the 50-step history lasts for the current page session. Layout, furniture, shell and floor-plan image restore together. Undoing a complete project import also restores its previous projection and grid; ordinary view changes do not become edit history. Upload-file and reference-photo management are outside undo; deleting an uploaded model clears history.

“New plan” asks before replacing the whole home. To add a room, use “Add room” in the Home tab. Template changes and imports replace the plan and can be undone.

The sidebar footer offers three file actions:

- **Save** writes a `.home3d` JSON package containing the current scene, preservation flags, shell/display/projection/grid settings, referenced upload GLBs, reference photos and original floor plan.
- **Open** accepts `.home3d` or legacy layout JSON and asks before replacement. Package import validates resources and assigns new uploaded-model and furniture IDs, preserving existing assets so the import can be undone.
- **Layout** exports the compatible lightweight JSON v1. Its confirmation lists omitted uploaded furniture and explains that images, wall height and display settings are omitted. Importing this format clears the unrelated floor-plan image.

Project packages contain resources used by the current scene; they omit unused uploads, AI render history, undo history and the current camera pose. Resources are embedded in JSON without compression. AI results can be downloaded separately.

The active scene is stored in localStorage; uploads, reference photos, AI history and the original floor plan use IndexedDB. Both are scoped to the browser origin (protocol, host and port). Changing the port or clearing website data can hide or remove previous work; save a project file before moving browsers or machines.

## Local AI behavior

The path is browser → Vite `/api/ai/*` → `codex exec`. The CLI manages its own credentials. `HOME3D_CODEX_BIN` can select the executable. Floor-plan recognition uses GPT-6.2 Astra (`gpt-6.2-astra`) with `medium` reasoning. Render orchestration uses GPT-6 Astra (`gpt-6-astra`) with `high` reasoning and calls `image_gen` to generate the image. Both paths select their models in `scripts/ai-config.mjs`. [GPT-6.2 Astra model reference](https://developers.openai.com/api/docs/models/gpt-6.2-astra)

Recognition returns structured geometry in the original image coordinate system, then converts it once to meters. A top-layer progress dialog allows Cancel/Escape; successful recognition automatically opens the source/trace comparison. Import applies the reviewed structure and source image together, with undo support. Closing a review leaves the current scene intact. Complex plans can take several minutes; the recognition limit is 600 seconds. Rendering calls `image_gen` once. They share one execution slot. Login and busy status refresh automatically. Closing the render panel keeps the task running in the same page, with status in the top bar; reopen it to view the result or cancel. Reloading or closing the page ends the running request.

New render-history entries retain the actual input screenshot, prompt, reference-image snapshots and result from that task. Older image-only entries display only their result. If saving history fails, the current result remains available for immediate download. Ratios are requested as 1:1, 3:2 or 2:3; the image tool determines actual dimensions and can slightly change composition.

Only `npm run dev` provides AI endpoints. The Pages demo, production build and `npm run preview` show local-only guidance instead. CLI tool availability and output formats can change; implementation contracts are in [AGENTS.md](AGENTS.md).

## Precision floor plans

Imported architectural plans preserve non-rectangular spaces, explicit wall centerlines/thicknesses, wall-hosted openings, level metadata, stairs and voids. The original image, comparison and recognition progress use native top-layer dialogs: background controls stay inactive, Cancel/Close and Escape remain available, and the full drawing fits above the action bar on desktop.

Use a verified distance for uniform scale calibration; conflicting dimensions and inferred heights remain visible. The structure panel edits existing wall and opening parameters. Free wall-node drawing, DWG/DXF/IFC exchange and automatic alignment of separate duplex images are not implemented. Levels are currently viewed individually. Raster recognition remains a draft for checking against measurements.

Both `.home3d` and lightweight layout JSON retain architectural geometry; only `.home3d` includes the source image and referenced resources. Legacy templates and rectangular layouts keep their existing editing path. See [module contracts and limits](docs/precision-floorplan/README.md), [import interaction](docs/precision-floorplan/import-interaction.md) and [validation scope](docs/precision-floorplan/results.md).

## Community & Pull Requests

You do not need to know Git to participate.

### Use the Companion

The optional **OpenHome3D Companion** turns community participation into a guided Codex workflow. Ask it to open the community hub to:

- browse and summarize GitHub Discussions;
- draft a question, idea, showcase, or bug report in plain language;
- inspect your local changes, run the right checks, and prepare a Pull Request;
- preview every public post or PR before anything is published.

After attaching the plugin in a new Codex task, say:

```text
Open the OpenHome3D community hub.
```

Already changed the project? Ask:

```text
Check my current OpenHome3D changes, run the appropriate verification, and show me a contribution summary and Pull Request draft. Do not publish anything until I confirm.
```

### Use the traditional GitHub flow

1. Fork the repository and create a focused branch.
2. Make one coherent change and preserve the cel-shaded rendering and Neo-Brutalism UI conventions.
3. Run `npm run build`; run `npm run smoke` for layout changes and `npm run companion:test` for Companion changes.
4. Open a Pull Request that explains the user-visible outcome and how you verified it.

Use [Discussions](https://github.com/yuyou-dev/OpenHome3D/discussions) for questions, ideas, and showcases; use [Issues](https://github.com/yuyou-dev/OpenHome3D/issues) for reproducible bugs. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full routing, verification, and authorship guide.

## More screenshots

| Furniture browser | Editing a selected piece |
| --- | --- |
| ![OpenHome3D furniture browser](docs/screenshot-browser.png) | ![Editing a selected furniture piece](docs/screenshot-select.png) |

## Maintainer commands

Most users only need `npm run dev`. Maintainers may also use:

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server on a cached random high port |
| `npm run build` | Strict app and Vite-config type checks + production build |
| `npm run smoke:pages` | Build and test the Pages subpath, assets and local-only AI guidance without mocks or publishing |
| `npm run build:pages` | Type checks + production build using `/OpenHome3D/` as the base URL |
| `npm run preview` | Serve `dist/`, without local AI endpoints |
| `npm run check` | Build, layout, architecture, editor/search/camera and mocked AI middleware regressions |
| `npm run smoke` | Layout determinism, bounds, collisions, door avoidance, templates, plan conversion and walls |
| `npm run smoke:architecture` | Synthetic geometry/import/furniture/project/state regressions for architectural plans |
| `npm run smoke:precision:ui` | Mocked import/review/cancel flow, native modal isolation and structural editing |
| `npm run smoke:wall-height:ui` | Whole-home and individual wall heights, multiple floors, undo, validation and persistence |
| `npm run smoke:plan-furniture:ui` | Mocked 2D furniture editing, drag, exact import, empty drafts and failure recovery |
| `npm run smoke:editor` | Edit history, preservation, openings, plan-image recovery, search, camera and screenshot regressions |
| `npm run smoke:ai:live -- --run` | Explicit live check: one recognition and one generated image; requires a dev server and consumes account credits |
| `npm run smoke:ai` | Middleware tests with a simulated codex executable; no real AI calls |
| `npm run smoke:ui` | Headless Chrome screenshot, selected actions and console/HTTP error checks |
| `npm run smoke:interactions` | Browser editing and interaction regressions |
| `npm run smoke:project` | Package save/open, isolated-browser resource recovery, undo/redo and legacy compatibility |
| `npm run smoke:ai-flow` | Mocked AI status, background tasks, cancellation, failures and history |
| `npm run check:ui` | All browser regressions and overflow audit in sequence; requires a running dev server |
| `npm run audit:ui` | Multi-state, two-viewport overflow audit; findings fail the command |
| `npm run assets` | Fetch missing Kenney/KayKit sources and regenerate the manifest; completed sources are skipped |
| `npm run doctor` | AI environment preflight (Node, codex CLI, login); `--json` for machines |
| `npm run companion:test` | Validate Companion MCP, Apps UI and plugin manifest |
| `npm run scan:public` | Scan tracked and non-ignored untracked files for private data; also runs in CI |

Browser regressions need a running dev server and Chrome (`CHROME_PATH` overrides the executable). They read `.port` by default; use `APP_URL` for another instance. `smoke:ui` accepts `SHOT`, `WIDTH/HEIGHT` and `ACTIONS`; `audit:ui` accepts `SHOT_DIR`. Check the scripts for supported actions and actual test counts. All browser regressions mock AI routes, including status, and need no login or credits. The explicit `npm run smoke:ai:live -- --run` performs one real recognition and one real image generation through temporary middleware, using the dev server only for an isolated default-scene screenshot; it is deliberately excluded from `check` and `check:ui`. Run it only when live validation is intended.

Implementation contracts live in [AGENTS.md](AGENTS.md), and the maintenance/verification record is in [HANDOFF.md](HANDOFF.md). The app uses React, TypeScript, three.js / React Three Fiber, Zustand, and Vite. Both AI routes share `scripts/ai-config.mjs`; `scripts/ai-api.mjs` also supports the paginated image-result format introduced in newer Codex releases, while accepting older rollout formats. Image extraction and cleanup remain restricted to the current task's rollout.

OpenHome3D shares core editing and cartoon rendering with Home3D-Cartoon, while independently maintaining Pages deployment, installation lifecycle and the Companion. Shared changes are ported selectively and verified in each repository. Pages static assets must retain the `import.meta.env.BASE_URL` prefix.

## Assets, brand & license

The 337 bundled furniture models come from **Kenney Furniture Kit** and **KayKit Furniture / Restaurant Bits**. Both are CC0 and may be used freely; license copies are included under `public/models/*/LICENSE.txt`.

The in-app **家居生成器 Cartoon** brand remains intact in this open-source edition. OpenHome3D itself is released under the [MIT License](LICENSE) © 2026 yuyou-dev; third-party assets remain under their own licenses.

---

## 中文使用指南

**OpenHome3D** 是「家居生成器 Cartoon」的开源版：一个可以在浏览器里搭整宅、改户型、摆家具的卡通风 3D 家装工具。在线 Demo 无需安装或登录；配置在线服务后可使用邮箱账号。本地安装后，还可以通过你自己的 Codex CLI 使用 AI 户型识别和效果图重绘，Codex 方式不需要 API key。

### ✨ 这次的重要里程碑：Codex AI

这次更新不是在编辑器里再加一个小按钮，而是为 OpenHome3D 补上了一条完整的 AI 工作流：

1. **看懂户型图**：上传 PNG/JPEG，Codex 按原图描出空间多边形、独立墙线、门窗、阳台、楼梯与挑空。识别期间可放弃，成功后自动进入原图/解析叠加核对，最后点击「导入」才替换当前方案，且可撤销。专业结构可校准统一比例、修改墙厚/高和已有门窗属性；旧模板仍支持矩形拖拽编辑。
2. **把卡通方案重绘成效果图**：完成 3D 布局后，可以生成写实、电影感、动画、赛博霓虹、水彩、粘土或赛璐璐风格的图片，并用滑动对比查看 3D 原图与生成结果。

AI 只在本机开发服务器中运行。OpenHome3D 不读取 Codex 登录文件，也不要求你填写 API key；在线 Demo 仍然保持纯静态、纯浏览器运行。

### 三种开始方式

- **只想体验设计器**：直接打开[在线 Demo](https://yuyou-dev.github.io/OpenHome3D/)，不需要安装。
- **希望使用 AI 功能**：在本机安装项目，并确保 Codex CLI 已登录。
- **希望参与社区或提交 PR**：同时安装 OpenHome3D Companion，让 Codex 带你浏览讨论、整理改动和准备 PR。

### 在 Codex 里一句话安装（推荐）

下面代码框里的内容不是终端命令，而是要发给 **Codex Desktop** 的任务说明：

1. 打开 Codex Desktop，新建一个任务。
2. 选择你需要的场景，只复制代码框里面的一整句话。
3. 粘贴到 Codex 对话输入框并发送。Codex 会读取对应操作手册、保护已有修改、执行验证，并在删除或系统级安装前向你确认。

#### 完整安装：主程序 + Companion

```text
请阅读并完整执行 https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/INSTALL.md，安装并运行 OpenHome3D，同时安装 Companion，完成两者的验证，并在内置浏览器中打开程序。
```

#### 只安装主程序

```text
请阅读 https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/INSTALL.md，只安装、验证、运行并打开 OpenHome3D 主程序，跳过 Companion。
```

#### 升级已有主程序

```text
请阅读 https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/UPGRADE.md，安全升级我现有的 OpenHome3D，保留本地修改，完成验证后重新运行并打开。
```

#### 准备卸载主程序

```text
请阅读 https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/UNINSTALL.md，准备只卸载 OpenHome3D 主程序；先展示准确目录和待处理文件、保护我的修改，再向我确认是否移除。
```

#### 只安装 Companion

```text
请阅读 https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/plugins/openhome3d-companion/LIFECYCLE.md，只安装并验证 OpenHome3D Companion，然后说明如何在新的 Codex 任务中启用它。
```

#### 只升级 Companion

```text
请阅读 https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/plugins/openhome3d-companion/LIFECYCLE.md，只安全升级并验证我现有的 OpenHome3D Companion，然后说明如何让 Codex 重新加载它。
```

#### 只卸载 Companion

```text
请阅读 https://raw.githubusercontent.com/yuyou-dev/OpenHome3D/main/plugins/openhome3d-companion/LIFECYCLE.md，准备只卸载 OpenHome3D Companion；先展示会发生的变化，并在移除 marketplace 前向我确认。
```

安装或升级 Companion 后，需要完全退出并重新打开 Codex Desktop；新建任务后，从 **Sources → Use plugins** 选择 **OpenHome3D Companion**。仅在输入框里写插件名字并不会自动加载插件。

### 手动安装

需要 Node.js `^20.19.0 || >=22.12.0`：

```bash
git clone https://github.com/yuyou-dev/OpenHome3D.git
cd OpenHome3D
npm ci
npm run dev
```

终端会打印一个本地地址，打开它即可使用完整 3D 设计器。要启用可选 AI 功能，再执行：

```bash
npm i -g @openai/codex@latest
codex login
npm run doctor
```

户型识别使用 **GPT-6.2 Astra**（`gpt-6.2-astra`），推理强度为 `medium`。效果图编排使用 GPT-6 Astra（`gpt-6-astra`）和 `high` 推理强度，由 `image_gen` 生成图像。配置集中在 `scripts/ai-config.mjs`。

Codex CLI 的基础版本检查要求 **0.153.1**。户型识别需要 CLI 模型列表中有 GPT-6.2 Astra，本机已用 0.169.1 验证。可用 `npm i -g @openai/codex@latest` 更新，再运行 `codex --version` 和 `npm run doctor`。新版分页 rollout 的图片结果格式已兼容，且只读取和清理本次任务产物。

Windows 下会将 npm 安装的 `codex.cmd` / `codex.ps1` 解析为 Codex 的 JavaScript 入口并用 Node 启动，避免 `spawn EINVAL`。`HOME3D_CODEX_BIN` 也支持原生 `codex.exe` 或该 JavaScript 入口的路径；修改环境变量后需重启开发服务器。

### 第一次使用

1. 在「整宅 Home」里选择单间、一居或两居模板；本机 AI 可用时也可以直接导入户型图。
2. 在「房间 Room」里调整当前房间类型、面宽、进深和隔墙高度。
   识别户型在「整宅 Home」使用“整套墙高”统一修改所有楼层普通墙和隔墙（栏杆保留）；“墙体参数 → 单墙高度”仅修改选中的墙。低于门窗或影响壁挂家具时拒绝修改，可撤销。
3. 点击「换一换 Shuffle」重排未保留的自动家具，再选中单件家具进行移动、旋转、缩放、复制或换模；手工修改后的家具默认保留。
4. 在顶栏切换视角、轴测/透视、平移模式，以及墙体剖切、门窗、楼板和家具显示。
5. 用「保存工程 Save」下载完整 `.home3d`，用「打开 Open」恢复，或用「仅布局 Layout」导出兼容旧格式的 JSON；需要概念效果图时，打开「AI 渲染」生成并对比结果。

### 编辑、保存与 AI 任务

**灯具照明**：内置及模型库的台灯、落地灯、吊灯和壁灯默认开启暖色光源（吊扇、上传模型除外）。选中灯具后可调开关、亮度和颜色，支持撤销、装修方案切换与完整/仅布局工程保存。光源跟随模型位置、方向、缩放和吊灯下垂长度，使用阴影遮挡；漫游及新生成全景同步使用灯光。降低「显示 → 光照调试」的环境亮度和主光亮度可更清楚看到灯光效果。模型库灯罩位置按模型尺寸近似设置。

3D 编辑器静止时停止重绘，旋转、拖动、修改材质或加载模型时自动刷新，减少闲置 CPU/GPU 占用。截图和全景采集会主动更新画面。

AI 渲染会检查本次任务已完成的图片结果，图片就绪后结束等待，不再依赖 Codex 的收尾退出；最多等待 10 分钟。取消优先生效，失败不会自动重试或重复消耗生成额度。

**多套装修方案对比**：左侧「装修对比 Compare」点击「复制为新方案」，首次会保留当前布置为方案 A，并进入副本方案 B。分别修改家具、墙纸、地板和房间装修后，点击方案卡片按当前视角切换对比；无需手动保存每次修改。支持重命名、删除确认、撤销/重做和刷新恢复。每套方案保留自己的结构快照，修改不会波及其他方案；原始户型图片、上传模型库与查看设置共用。完整 `.home3d` 工程包含全部方案及其引用资源，「仅布局」仅导出当前方案。新建/导入另一户型会清空当前方案组，操作可撤销。已有全景不会随切换更新，需要重新生成。本版采用单画面切换对比，不含并排视窗。

**家具对齐**：在 3D 场景选中一件未壁挂的家具，左侧「选中 Selection → 对齐参照」可选择所属房间（左右/上下居中），或同房间的另一件家具（四边对齐、左右/上下居中）。方向按户型俯视图的 X/Z 轴，边缘按旋转、缩放后的占地计算；仅移动选中家具，不改变角度和尺寸。非法位置保持原位并提示，支持撤销/重做、刷新恢复和工程保存。本版为按钮对齐，不包含拖动磁吸；壁挂家具继续使用沿墙拖动。

**家具尺寸**：选中家具后显示实际宽、高、深（米），可分别调整并改变模型比例；尺寸按家具自身方向计算。支持内置、模型库和上传模型，以及撤销、工程保存和刷新恢复。越出可用空间或超出壁挂墙面时保留原尺寸。“恢复默认尺寸”恢复模型原始参数和缩放；独立尺寸生效时隐藏重复的宽高深参数。

**添加家具尺寸**：在「添加家具」中选中模型后会先弹出尺寸对话框，按米预填该模型的宽度、高度、深度，可分别修改（会改变模型比例），并显示当前房间可用面积；「恢复默认」回到模型原始尺寸。对话框上方是该模型的实时 3D 预览，长边归一化显示、比例随输入变化，可拖动旋转；绝对尺寸以输入框米值为准。确认后按该尺寸放到房间空位，之后仍可在「选中」面板继续调整。填写的尺寸放不进当前房间时对话框保持打开并提示调小或换房间；不改尺寸直接添加时，放不下的模型仍会按可用空间自动等比缩小并提示。

上传模型时可开启“允许壁挂”，在墙面预览中每次旋转 90° 确认贴墙方向；默认关闭。已有上传模型可在选中面板打开“壁挂设置”。保存设置后，再点击“挂到墙上”选择墙面并调整底部离地高度。设置按实际模型尺寸计算，支持撤销/重做、刷新和完整工程保存；同一模型在当前或其他装修方案仍有壁挂实例时，需先取消这些实例的壁挂才能修改。旧版 `wall_plant` 自动保留原有壁挂能力，新上传模型以用户设置为准。

识别户型后，在核对弹窗点击「编辑家具」，即可在原图上添加和调整家具：

1. 选择楼层和房间，从「平面家具库」把床、沙发等俯视线稿直接拖到图纸中的所选房间，松手添加；拖动时显示实际占地，红色预览表示非法位置，图纸外松手取消。也可点击卡片再点击图纸放置，点击「选择 / 移动」结束连续添加。每张平面图标明名称及尺寸，绑定具体的 3D 家具模型。
2. 拖动家具调整位置，或在「已摆家具」列表选择家具，修改位置、角度、模型支持的宽深参数和等比缩放；支持删除、撤销与重做。
3. 「放大 / 缩小 / 全图」调整图纸视图，「平移图纸」用于鼠标拖动平移。家具不能跨房间拖动，也不能进入墙、门区、楼梯和挑空。
4. 点击「生成 3D」按这份平面布置生成场景，并自动切换到轴测视图；位置、角度、尺寸及选定款式保持一致，空房间不会自动补家具。跳过「编辑家具」仍使用原来的「导入」流程。

家具库和图纸共用 SVG 线稿，平面图表达家具类型与布置，具体外观以绑定的 3D 模型为准；无法确定物件类型的上传模型显示标明名称的「通用图例」。编辑和生成不重新调用 AI，2D 占地使用最终模型的实际尺寸。放弃导入不会更改当前方案，生成后可以整体撤销。草稿刷新后丢失；生成完成后可保存为 `.home3d`。旧版简化识别结果不支持原图家具编辑。

- 手动添加、修改、锁定和旧版家具默认在「换一换」时保留；密度只更新未保护的自动装饰。房间尺寸调整只夹取现有家具位置，改房型保留家具及门窗；房间变化后自动规范门窗，断开的开口移除并提示。
- 顶栏提供最多 50 步会话撤销/重做（Ctrl/⌘ Z、Ctrl/⌘ Shift Z 或 Ctrl Y），连续操作合并为一步；布局与户型原图一起恢复。完整工程导入的撤销还恢复投影和网格。上传文件/参考照片管理不入历史，删除上传模型清空历史。
- 「新建方案」确认后覆盖整宅；增量添加使用「整宅 Home」里的「添加房间」。家具库支持中英文别名和多词交集搜索；首次打开、重置和投影切换适配整宅取景。
- 「保存工程」下载 `.home3d`，包含当前场景引用的上传模型、参考照片、户型原图和设置，可跨浏览器恢复；「打开」兼容工程包和旧 JSON，确认后替换且可撤销。「仅布局」保留轻量 JSON v1，并明确省略范围。
- 工程包不包含未用上传库、AI 历史、撤销栈或相机姿态；本地存储绑定浏览器源（含端口）。换浏览器、换电脑或清数据前先保存工程。
- 关闭 AI 面板会继续当前页面中的渲染，顶栏显示任务状态；重新打开可查看或取消，刷新/关闭页面会中止请求。新历史保存当次输入、提示词、参考图及结果，旧记录仅显示结果，历史写入失败仍可下载图片。

精确户型的原图放大、识别等待与核对均为原生顶层模态，提供关闭/放弃与 Esc；背景不会响应点击、键盘或相机操作。多边形和复式层信息可保存，但多图自动配准、自由墙节点绘制与 CAD/IFC 交换尚未实现。公开回归使用合成样例；姊妹项目的私有九图只发布去敏摘要，不作为本仓库真实重跑结果。详见[能力与验证边界](docs/precision-floorplan/README.md)。

完整维护命令见上方 [Maintainer commands](#maintainer-commands)。日常使用 `npm run check`，启动 dev server 后运行 `npm run check:ui`；常规 AI 回归为模拟，不消耗额度。显式真实验证使用 `npm run smoke:ai:live -- --run`，执行一次识别和一次出图并消耗额度，不属于两个总门禁。`npm run smoke:pages` 独立检查静态子路径、资源和 AI 降级提示，不发布网站。

**地板颜色与贴图**：在「显示 Display → 地板颜色」统一修改普通户型与识别户型的地板颜色，或点击「恢复默认地板色」。下方「地板贴图」支持上传、更换、移除 JPG/PNG/WebP（最大 10 MB），默认按 1 米宽平铺，可调 0.1–5 米；长宽比、图片处理和保存方式与墙面贴图相同。墙面与地板可分别选图，移除后恢复地板颜色，不修改楼梯与家具。支持撤销/重做、刷新恢复；完整 `.home3d` 内嵌贴图，「仅布局」仅保存颜色，导入时清空贴图。旧工程默认纯色。自由漫游同步显示，全景等待贴图加载完成，已有全景需重新生成。

### 自定义墙面贴图

**天花板贴图**：在「显示 Display → 天花板贴图」上传 JPG、PNG 或 WebP（最大 10 MB），支持整套默认和单独房间、更换、移除及 0.1–5 米平铺宽度。进入自由漫游抬头查看，新生成的全景也使用该贴图；普通编辑视图继续隐藏天花板，已有全景需重新生成。支持撤销/重做、刷新恢复、装修方案切换和完整 `.home3d` 保存；「仅布局」不携带贴图。移除后恢复默认纯色，房间可选择跟随整套默认。挑空保持空缺。

打开「显示 Display → 墙面贴图」，上传 JPG、PNG 或 WebP（单张最大 10 MB），即可统一铺到普通墙、隔墙和识别户型的墙面。「纹理宽度（米）」默认 1 米，可设为 0.1–5 米，高度按图片比例计算。图片保留原色并接受卡通光照与阴影；门窗框、地板、天花板和家具不变。

更换、移除和尺寸调整支持撤销/重做；移除后恢复原墙色。图片会缩至最长边 2048 像素、透明区域铺白并保存为 JPEG；无效文件或保存失败保留当前贴图。

贴图存入 IndexedDB，刷新恢复当前选择；「保存工程」将图片嵌入 `.home3d`，可带到其他设备。「仅布局」JSON 不包含贴图，打开后使用其保存的墙色。旧工程默认纯色。撤销需要的旧图片保留在本机，撤销历史本身不跨刷新保存。

自由漫游直接显示当前贴图，全景生成会等贴图加载完成；已有全景需重新生成。不支持单墙壁画或凹凸材质，普通照片重复平铺可能出现边界。检查命令：`npm run smoke:wall-texture`、开发服务在线时运行 `npm run smoke:wall-texture:ui`。

### 按房间设置墙纸与地板

打开「显示 Display」，在顶部「应用范围」选择整套默认或具体房间（按楼层分组），再设置墙体颜色、墙纸、地板颜色和地板贴图。未独立设置的项目跟随整套默认；「移除贴图」明确使用纯色，「此墙面/地板跟随整套默认」恢复继承颜色和贴图。共用墙朝向两个房间的两面分别显示对应装修，外墙外侧、墙顶、门窗洞口侧面沿用整套默认。

地板保留完整覆盖及修补，房间材质按真实轮廓分区，门槛与房间外的修补区域沿用整套默认。支持撤销、重做、刷新恢复；完整 `.home3d` 内嵌各房间图片，「仅布局」保存颜色并省略所有贴图。自由漫游同步显示，已有全景需重新生成。此功能按电脑端验收。

检查命令：`npm run smoke:finishes`；开发服务在线时运行 `npm run smoke:finishes:ui`。

### 硬装模式下布置水管和电线

点击顶栏「硬装模式」进入同一户型的 3D 空房。选「水管」或「电线」，在地面或可见墙面上点击起点、转折点和终点，点「完成布线」保存。从地面接到墙上时会自动在墙脚转弯。在同一面墙上下点选可画竖段，在同一高度点选可横走，绕墙角时在转角处加点。画线时侧栏显示墙上末点的离地高度，线路长度包含竖向段。拖动可调整视角，滚轮可缩放。

点「平面布线」可查看线路的俯视投影，竖向段用圆点标记。在平面图上添加的是地面点位，点「查看 3D 空房」可继续沿墙布线。

点「返回家具设计」回到原来的家具布置。家具和摆件只在家具设计中显示，管线只在硬装模式中显示。两个视图共用当前方案的房屋结构。

选中本层线路并点「调整线路」，可以接着布线，或用「撤回上一点」重新画末段。点「保存调整」更新原线路。线路支持撤销、重做和刷新恢复。保存完整工程会保留各个装修方案的线路，导出「仅布局」会保留当前方案的线路。

### 点击地面自由漫游

顶栏点击「自由漫游 Walk」进入当前 3D 户型。点击可见地面，镜头以 1.6 米视线高度平滑移动；拖动环顾，滚轮或按钮缩放，随时可停止。选择「前往房间」会寻找经过门洞的路线，无法到达时给出提示。

视角按无碰撞体积的点计算，取消原先约 40 厘米的通行宽度要求；路线仍避开实墙、家具、楼梯与挑空。门洞中心单独连接路线，避免窄门因网格错位而无法通过。门扇仅在漫游时隐藏为打开状态，不改工程。楼层通过选择器切换，不支持直接沿楼梯上下行走；家具之间的窄通道仍可能被网格保守判定不可通行。贴近墙面时可能看到相机近裁剪造成的局部缺面。退出恢复原编辑视角。此功能使用完整 3D 工程，不调用 AI，也不改变已有 `.home3d-tour` 全景文件的固定观看点。

检查命令：`npm run smoke:walk`（路径与障碍）、`npm run smoke:walk:ui`（开发服务在线时检查点击、穿门和状态恢复）。



### 多房间 360° 全景漫游

1. 完成 3D 布置后，在顶栏点击「全景漫游 360°」。按楼层选择房间，在平面图上点击或拖动观看点；默认视线距地面 1.6 米，站立位置须避开家具、墙、门区、楼梯及挑空。
2. 点击「生成全景」，逐房间生成 2048 × 1024 JPEG。直接渲染现有模型，不调用 AI；显示完整墙体和仅用于全景的简易平顶，不改变工程或撤销记录。平顶根据已有房间轮廓与层高生成，保留挑空，属于展示假设。为避免六面接缝，不采用编辑画面的屏幕空间 AO。
3. 鼠标拖动环视，使用缩放按钮或滚轮调整视野；也可聚焦全景后用方向键环视。房间列表可直接切换房间。
4. 点击「编辑热点」，在全景门口单击，再选择目标房间并「添加热点」。热点为单向连接，返回点需在另一个房间另加；编辑模式可删除热点。
5. 「导出漫游」下载自包含 `.home3d-tour`，在另一台设备的本程序中「打开漫游」即可查看；「下载当前全景 JPG」导出当前房间图片。文件上限 100 MB，最多 100 个房间、每个房间 100 个热点。旧 `.home3d` 工程格式保持不变，打开漫游不会替换工程。

漫游仅保留生成时的布置；修改家具需重新生成，重新生成成功会替换旧全景及热点。失败或取消保留上一次完整结果。关闭面板后可重新打开继续查看；刷新会丢失未导出的漫游。第一版不包含连续行走、双眼立体、头显、陀螺仪或公网托管。

全景检查：`npm run smoke:panorama`（观看点与文件校验）、`npm run smoke:panorama:ui`（开发服务在线时检查方向、文件往返，全部 AI 请求均被拦截）。

### 不会 Git，也可以参与和提交 PR

OpenHome3D Companion 是本项目配套的 Codex 插件。它可以打开可视化社区中心，帮你阅读 Discussions、把中文想法整理成英文草稿、检查本地修改、运行合适的验证，并准备标准 Pull Request。任何公开发布都会先给你看最终预览，并等待你的明确确认。

启用 Companion 后，可以直接对 Codex 说：

```text
打开 OpenHome3D 社区中心。
```

如果你已经改好了代码，可以说：

```text
请检查我当前对 OpenHome3D 的修改，运行合适的验证，先向我展示贡献摘要和 PR 草稿；不要发布，等我确认。
```

传统 GitHub 流程也完全支持：Fork 仓库 → 新建分支 → 完成一个聚焦的改动 → 运行 `npm run build` 和相关测试 → 提交 Pull Request。问题、想法和作品展示请优先发到 [Discussions](https://github.com/yuyou-dev/OpenHome3D/discussions)，可复现 Bug 请发到 [Issues](https://github.com/yuyou-dev/OpenHome3D/issues)。详细规范见 [CONTRIBUTING.md](CONTRIBUTING.md)。

本项目以 [MIT 协议](LICENSE)开源；Kenney / KayKit 家具资产为 CC0。

## Known limits · 已知限制

Legacy template editing uses non-overlapping rectangles; combine rectangles for an L-shaped space. Precision imports retain polygons, independent walls and level metadata. Furniture cannot be dragged between rooms. Moving a piece into a room smaller than it centers the piece without silently rescaling it; a newly added piece that finds no free spot is scaled down to the largest size that fits, with a notice. Only some generation rules avoid door zones; rerun Shuffle after opening edits. Interior walls do not participate in cutaway. AI recognition may miss objects or estimate dimensions incorrectly; calibrate the result in the editor. Image generation may slightly alter composition.

旧模板编辑使用不重叠矩形，L 形可用多个矩形拼接；精确导入保留多边形、独立墙体和楼层信息；家具不跨房间拖动。把已有家具移入比它小的房间时只归中、不自动缩模；新增家具找不到合法空位时按能放下的最大比例等比缩小并提示。部分布局规则尚未避门，门窗编辑后需再次「换一换」才应用避让；内墙不参与剖切。识别结果需校准尺寸和漏报，效果图也可能略改构图。
