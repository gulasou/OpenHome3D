# 手机桌面应用（同一 Wi-Fi）

电脑运行 OpenHome3D 和 Codex，手机用 HTTPS 连接。支持安卓 Chrome 和 iPhone Safari 添加到主屏幕；电脑必须保持开机、联网且服务运行。这里只用于可信家庭网络，不配置公网端口转发。

## 1. 首次配置电脑

在项目目录打开 PowerShell。安装 [mkcert 官方发布版](https://github.com/FiloSottile/mkcert/releases)，将适合电脑架构的 Windows 程序重命名为 `mkcert.exe` 放到 `.local/tools/`，或使用已安装在 PATH 上的 mkcert。

运行 `ipconfig`，找到 **WLAN / Wi-Fi 的 IPv4 地址**，不要选 VPN 或虚拟网卡。以下 `192.168.1.20` 是示例，替换为你的地址：

```powershell
npm run mobile:setup -- 192.168.1.20
```

此命令安装本机根证书、生成 HTTPS 证书，并在 `.local/mobile/` 保存配置。若系统提示安装证书，确认这是你刚运行的 mkcert 后允许。配置缺失、IP 已改变或证书过期时，手机启动命令会停止并提示重新配置，不降级 HTTP。

建议在路由器中为电脑设置 DHCP 地址保留。改变 IP 后重新运行上述命令，并重新添加手机桌面入口。只更换 IP 时使用同一 mkcert 根证书，手机通常无需重复安装根证书。

## 2. 放行 Windows 专用网络防火墙

确认当前家庭 Wi-Fi 在 Windows 中设置为“专用网络”。以管理员身份打开 PowerShell，进入项目目录，执行：

```powershell
$mobilePort = [int](Get-Content .port)
$mobileIp = (Get-Content .local/mobile/config.json | ConvertFrom-Json).ip
New-NetFirewallRule -Name OpenHome3D-Mobile -DisplayName 'OpenHome3D Mobile (private LAN)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $mobilePort -LocalAddress $mobileIp -RemoteAddress LocalSubnet -Profile Private -Program (Get-Command node.exe).Source
```

仅放行 Node 的指定地址、端口、专用网络和本地子网，不关闭防火墙。若同名规则已存在且配置未变，无需重建。IP 或端口改变后，只删除本项目规则 `Remove-NetFirewallRule -Name OpenHome3D-Mobile`，再运行上述命令。停止使用时也可用这条命令移除规则。

## 3. 手机信任证书

通过 USB、文件传输或你信任的方式，将 **`.local/mobile/phone-rootCA.crt`** 复制到手机。该文件是公开根证书；**不要传递 `key.pem` 或 mkcert 的 `rootCA-key.pem`**，不要将 `.local/` 上传到仓库。

- **安卓**：在设置中搜索“安装证书”，选择“CA 证书”并安装该文件。不同品牌菜单名称不同，可能需要锁屏密码。重启 Chrome 后访问项目地址。
- **iPhone**：打开证书文件，进入“设置 → 通用 → VPN 与设备管理”安装描述文件；再到“通用 → 关于本机 → 证书信任设置”，为刚安装的根证书启用完全信任。重启 Safari。

仅信任本次从你自己电脑生成的证书。若仍有证书警告，检查访问 IP 是否与配置一致、手机时间是否正确、证书是否信任；不要靠忽略警告继续安装。删除应用不会自动撤销证书信任，停止使用时可在上述设置中移除证书。

## 4. 启动和添加到主屏幕

```powershell
npm run dev:mobile
```

终端会显示 `https://电脑IP:端口/` 和随机访问码。保持窗口打开，**不要将带访问码的终端输出重定向到共享日志**。手机与电脑连接同一 Wi-Fi，打开完整 HTTPS 地址，输入访问码。

- **安卓 Chrome**：菜单 →“添加到主屏幕”或“安装应用”。
- **iPhone Safari**：分享 →“添加到主屏幕”，如有“作为网页 App 打开”选项则启用。

从桌面启动时，系统可能使用独立存储，需要再次输入访问码。验证 Cookie 有效期 30 天，过期后刷新重新输入。访问码保存在 `.local/mobile/access-code.txt`，不会写入网页存储或 HTTP 日志；重启仍有效。需要撤销所有手机授权时，停止手机服务，删除此文件后重新启动，旧 Cookie 随即失效。

原来的 `npm run dev` 仍只监听电脑本地 HTTP 地址。手机模式绑定指定 Wi-Fi IP，两者使用同一 `.port`，通常可同时运行。若出现地址占用，停止占用该地址的旧实例，不修改端口绕过。

## 数据与能力边界

- 手机和电脑的方案分别保存在各自浏览器，HTTP 与 HTTPS 地址也属于不同存储空间。用现有工程导出、导入转移，不会自动同步。
- 不提供离线运行、后台识别保证或公网访问。电脑休眠、断网、手机切换网络、系统挂起页面都可能中断识别；识别时保持页面前台。
- 图片识别使用电脑的 Codex 登录。先在电脑上解决 CLI 登录或识别错误，再排查手机连接。
- 安装根证书只建立 HTTPS 信任，不会自动开放网络。连不上时依次检查相同 Wi-Fi、家庭网络的设备隔离、专用网络防火墙、IP 和服务窗口。

## 验收

自动化：`npm run smoke:mobile`、`npm run build`，以及已有模拟户型导入 UI 回归。测试不调用真实 AI。

手机服务启动后，设置 `CHROME_PATH` 为本机 Chrome 或 Edge 可执行文件的完整路径，再运行 `npm run smoke:mobile:ui`。它先用公开根证书验证 HTTPS 证书链，再用隔离浏览器检查登录、Cookie、桌面安装清单和横竖屏布局。浏览器模拟允许本地证书，不能证明 Windows 或手机系统已经信任该证书。截图保存在 `.local/mobile-pwa-check/`。

安卓和 iPhone 各需手工确认：HTTPS 无警告；可添加到主屏幕；独立窗口启动；访问码正确/错误提示；竖横屏抽屉和按钮可用；从相册选图；导入进度、取消、核对及保存工程。桌面浏览器模拟不能代替手机证书信任和桌面安装验收。
