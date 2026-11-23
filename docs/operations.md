# 运营后台

后台和编辑器使用同一个 Supabase 项目及已验证邮箱账号。后台入口是编辑器网址同目录下的 `ops.html`。Windows 客户端通过应用内“反馈 / 我的工单”和“版本记录”访问用户功能。

## 首次上线

1. 在 Supabase SQL Editor 确认现有 [云端模型库](cloud-models.sql) 和 [远程 AI](remote-ai.sql) 已初始化。全新项目依次执行这两个文件，再执行 [运营迁移](operations.sql)。已有这两项功能的项目只需执行完整的 `operations.sql`。成功后再部署新版网页，避免客户端先于数据库更新。迁移保留原来已共享的模型，再执行不会重置审核状态或重复累计数据。
2. 在 Authentication → Users 找到你本人已验证的账号，复制 User UID。下面的 SQL **仅需项目所有者在 SQL Editor 执行一次**，将示例 UUID 替换为真实 UID。执行成功会返回该管理员的 UID；返回零行时请核对账号是否已经验证或已有管理员。
   
   ```sql
   begin;
   lock table home3d_ops.roles in share row exclusive mode;
   with added as (
     insert into home3d_ops.roles(user_id,role)
     select id,'admin' from auth.users
     where id='00000000-0000-0000-0000-000000000000'::uuid
       and email_confirmed_at is not null
       and not exists (select from home3d_ops.roles where role='admin')
     returning user_id
   )
   insert into home3d_ops.audit(actor,action,target,detail)
     select user_id,'role.grant',user_id,'admin · SQL 初始化' from added returning target;
   commit;
   ```
3. 按 [邮箱账号配置](email-account.md) 设置 `VITE_SUPABASE_URL` 和 `VITE_SUPABASE_PUBLISHABLE_KEY`。本机运行 `npm run dev`，把终端显示的网址后加上 `ops.html`。线上使用 `npm run build` 构建，将整个 `dist` 目录部署在 HTTPS 静态站点。GitHub Pages 工作流使用同名 Repository Variables 读取这两项公开配置，站点入口为 `/仓库名/ops.html`。
4. 管理员登录后，在“角色授权”输入同事已验证的完整邮箱，逐项授予岗位。岗位可组合；管理员包含所有岗位。模型审核、工单、版本发布和审计统计分别控制，撤权后下一次服务请求重新检查权限。
5. 验收时用两个不同账号提交和审核模型，核对上架及下架后的可见性，并提交一张测试截图，检查普通用户只能读取自己的工单。Windows 用户首次使用这些功能时需手动安装包含新客户端代码的版本。

## 日常操作

启用贴图共享时，在运营迁移完成后运行 [cloud-textures.sql](cloud-textures.sql)。审核员进入“素材审核”，将“素材类型”切换到“贴图”，点击“查看贴图”核对原图和平铺宽度，再通过或填写原因驳回。已上架贴图可以下架，用户已应用到工程的本机副本继续可用。贴图操作可在“操作审计”中筛选。

- **素材审核**中按状态筛选，点击“查看模型”旋转检查真实 3D 预览。通过后其他登录用户可用。驳回或下架需写原因；作者可查看并重新送审，文件有修改时重新上传修正版。下架立即阻止应用发起新的跨账号下载，先前保存的本机副本和工程仍可打开。
- **反馈工单**中认领、回复和关闭。用户在原工单中查看文字和截图或追加回复。单条消息最多 3 张，每张最多 5 MB。截图读取走私有 Storage；没有发送回复邮件的步骤。
- **版本发布**中分别选择 Windows 或网页，填写三段数字版本号和更新说明。Windows 还需填写已经上传好的 HTTPS 安装包地址。预览后确认发布。客户端在启动时检查，也可在“版本记录”手动检查；发布后台不会构建、托管或自动执行安装包。撤回后后续检查不再返回该公告。
- **运营概览**展示近 7 或 30 个北京时间自然日的业务量，以及当前待审模型和待处理工单。AI 任务按创建日期归类，成功率为成功数除以成功与失败之和，取消单列。完整记录从启用统计时开始，更早的任务只能回填当时仍保留的部分。
- **操作审计**可按完整邮箱或 UID、动作和北京时间日期筛选。审核变更、授权、版本和客服操作随业务变更一起写入。日志不记录密码、令牌、工单正文或截图。

## 本地验证

应用按当前账号权限下载模型和截图。迁移同时禁止为这两个桶新建签名下载链接。如果曾在其他工具中手工签发链接，已有链接可能继续有效至到期。[Supabase 私有文件与签名链接说明](https://supabase.com/docs/guides/storage/serving/downloads)

`npm run build` 构建独立后台和编辑器，`npm run smoke:cloud-models` 使用本地 PostgreSQL 检查权限、迁移及运营流程，`npm run smoke:cloud-models:ui` 用无头浏览器检查两端界面。Windows 可将 `CHROME_PATH` 设置为已安装的 Edge 或 Chrome 可执行文件路径。测试使用模拟账号和服务。
