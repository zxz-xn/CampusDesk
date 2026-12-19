# 没有 Mac，如何使用 CampusDesk？

日常远程请用 **随连版 1.0 网页**。按 [首次部署与配对](../README.md) 打开自己部署的正式 HTTPS 首页。想用主屏幕图标时，在首次配对前添加到主屏幕，再从图标进入。原来可以连接就保留原入口，不必每次扫码。

下文仅用于选择验证实验性原生客户端的开发者。按 README 准备好 Windows 环境后，在项目根目录的 CMD 依次执行：

    call scripts\env.cmd
    powershell.exe -NoProfile -File scripts\package-ipad.ps1
    node scripts\ipad-ci.mjs

它们在本地生成原生源码压缩包和可选的工作流文件，不会自动上传，也不改变已部署的网页。

## 仅供原生 0.2.0 项目使用：在云端验证未签名的编译结果

手头只要 Windows 浏览器。不安装工具、不用 Apple 密码、不需要注册付费开发者，也不需要重新部署 Cloudflare。本步骤在你选择的 GitHub 私有仓库里委托云端 Mac 编译；不是 iPad 安装程序。现在使用的 Safari 绑定不要删。

## 只上传两个文件

打开本机项目目录中的 `dist/releases`。**只使用这两个文件**，不要上传整个项目、个人配置、.tools、.wrangler、签名资料或真实配对码。源码会由你选的第三方平台存储和处理；不希望上传的话，先停在这里。

1. 用你自己的 GitHub 账号创建仓库，名字例如 CampusDesk-iPad，选择 **Private（私有）**，勾选添加 README。不要公开。先看账号 Actions 配额及预算；没有剩余额度时先不要运行。无需开通付费套餐来创建仓库。
2. 在仓库 Code 页点 **Add file → Upload files**。把 `CampusDesk-iPad-source-0.2.0.zip` 原样上传到根目录，不要解压、改名，点 Commit changes 提交到默认分支。这个压缩包只包含白名单中的 iPad 工程、图标、说明及测试，不含用户密钥和 Windows 宿主。
3. 电脑用记事本打开本机 `verify-ipad.yml`，全选复制。回到那个私有仓库，点 **Add file → Create new file**，文件名完整输入下行（包括前面的点和斜杠）：

   `.github/workflows/verify-ipad.yml`

   将复制的内容粘贴到编辑区，不要加 Markdown 代码框。Commit changes 提交到默认分支。不要把 yml 作为普通附件上传到仓库根目录。
4. 点 **Actions → CampusDesk iPad verify → Run workflow**，保持默认分支，点确认运行一次。工作流仅允许在私有仓库默认分支手动运行，最长 15 分钟。不会推送代码、上传 App、创建签名、发布网页或动你的电脑绑定。
5. 展开本次记录，**只有看见 PASS: unsigned arm64 iPad build** 才表示编译与架构校验通过。灰色 Skipped 不是成功，请检查是否私有和是否默认分支。如果报错，提供第一行 `error:` 及其前后几行即可；不要发送配对码、账号、密码或完整日志。

## 怎样装到 iPad

- 验证通过之前不用购买开发者会员。无签名编译只能确认工程能构建，不能把 ZIP 改后缀安装，也不会自动出现 TestFlight 邀请。
- 自己长期维护可以选择 Apple Developer Program + App Store Connect 的内部 TestFlight。用自己管理的 Apple 账号完成会员注册；保持正式的 Bundle ID 及团队一致，在可信的 macOS 构建服务中单独配置受保护的签名和上传流程。不得把证书、私钥、API 密钥、开发者密码或验证码写入仓库或发给他人。此处只提供无签名构建工作流，不含付费或发布操作。
- 首次签名构建处理完成后，在 App Store Connect 选择内部测试，按本人测试账号的邀请在 iPad 的 TestFlight 安装。单个构建最长可测 90 天，之后需新构建；并非每次打开 App 都要重新配对。
- 现有 Safari 版先继续使用。确认新 App 真能打开后，回到电脑旁，在 Windows 点「更换入口」，再从原生 App 扫一次新配对码。电脑确认前原入口仍有效。切换客户端不共享旧私钥。
- 若不接受会员费用，继续使用原来配对的 Safari 入口，不必购买 Mac。不要因为试用另一个客户端而远程删除唯一的授权。

## 维护

来源工程文件变化时在 D 盘项目根目录运行 PowerShell 的 `& .\scripts\package-ipad.ps1`，再运行 `node scripts/ipad-ci.mjs`。两份文件同步替换到私有仓库；工作流将 SHA-256 与压缩包精确绑定，重新打包后不要复用旧的 yml。

参考：[GitHub 托管的运行器](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)、[手动运行工作流](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)、[Actions 用量](https://docs.github.com/en/actions/concepts/billing-and-usage)、[Apple 会员注册](https://developer.apple.com/cn/help/account/membership/program-enrollment/)、[TestFlight 概述](https://developer.apple.com/cn/help/app-store-connect/test-a-beta-version/testflight-overview/)。