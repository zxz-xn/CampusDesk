# CampusDesk · iPad 原生客户端

这是 SwiftUI、UIKit 和原生 libwebrtc 的 iPad 工程，不是 Safari 快捷方式。最低 iPadOS 17，应用只接收视频并发送键鼠操作；不采集麦克风或摄像头视频流。相机只在扫码时由 VisionKit 使用。Windows 端已有的网页授权不能自动转入 App。

> 此工程是独立的 0.2 实验客户端，不含网页 1.0 控制台。请先将 `Sources/Wire.swift` 的 `origin` 改为你自己部署的 HTTPS 根地址（不带尾斜杠），在 Xcode 选自己的 Team 与 Bundle ID。示例域名不提供服务。

## 从 Windows 交给 Mac

1. 解压 Windows 生成的 `CampusDesk-iPad-source-0.2.0.zip`，或仅复制整个 `apps/ipad-native` 文件夹（排除 .backups、.build），不要打包 Windows 的 .tools、登录日志或设备资料。使用能支持你这台 iPad 系统版本的 Xcode 开发环境。
2. 在 Mac 终端进入这个目录，运行 `sh verify-mac.sh`。它先用 CryptoKit 验证 v1 消息，再以无签名方式编译 iOS 目标。首次解析会下载固定版本 159.0.0 的 WebRTC XCFramework；不要在校验失败时关闭校验。此脚本不生成可直接安装的签名 IPA。
3. 打开 `CampusDesk.xcodeproj`，选择 CampusDesk target → Signing & Capabilities，勾选自动管理签名并选择自己的 Team。若默认 Bundle Identifier 已占用，改成你独有的标识，此后保持 Team 与标识不变以保持钥匙串访问。
4. 连接并信任 iPad，按系统提示在 iPad 开启开发者模式。选真实 iPad 作为运行目的地，按 ⌘R。免费个人团队的开发描述文件有效期为 7 天，过期需用 Xcode 重建和安装；长期分发需自行选择合规签名方式，如开发者会员通过 TestFlight 测试。不要把 Apple 账号密码、密钥、配对码交给他人。
5. 当前只在 Windows 做过工程结构、签名测试向量的 JS 侧验证。未在 Xcode 编译、未签名、未安装到真实 iPad，也不代表 1440p60、实际键鼠或跨网已通过。若要面向公众分发，仍需审查 SDK 许可、隐私清单、应用签名与 App Store 要求。

## 第一次绑定与日常使用

- 宿主端与 App 限定同一个已验证 Pages 根地址，见 `Sources/Wire.swift` 的 `Wire.origin`。不是旧的 Worker 域名或检测码。如需改成自己管理的服务，修改此常量、更新 `Tests/check.ts` 的来源断言并重建，绝不跟随陌生二维码改站。
- 当前宿主一次只批准一台客户端。**先确认原生 App 已能安装、打开，且电脑就在身旁**，再在电脑撤销旧网页绑定。在宿主开启远程并生成新的配对二维码，用 App 内“扫描配对码”扫描，核对双方六位数字后只在 Windows 确认。不要用系统相机直接打开网页，也不要向别人发送邀请链接。若设备不支持实时扫描，可在可信环境使用显式粘贴按钮。
- 此后在 App 点“连接桌面”。断开只结束会话，不移除绑定；系统切后台会释放输入、关闭网络和视频。回前台会重查绑定和电脑状态，若之前正在串流，在 90 秒窗口内尝试恢复；强制退出或重启后点一次已绑定设备即可。没有后台常驻，也不会绕过 Windows 登录、锁屏、睡眠或远程开关。
- 若确认时网络中断，App 可能保留待确认的密钥。电脑显示已授权时先刷新并尝试连接；仅当未确认且无法恢复时，在 App 右上角移除本机记录后重新扫码。**撤销访问权限需要在 Windows 指定解除绑定**；单独删除 App 或清空本机记录不能替代撤销。
- 所有控制输入仅在视频会话打开时发送，包含触摸、鼠标指针、左右键、滚动、硬件键盘物理键。部分系统保留快捷键、输入法组合、相对锁鼠和游戏控制器不在首轮保证范围。链路统计按已协商候选对显示，未知指标不填零；RTT 是往返时间；首帧就绪是本次请求连接到视频视图获得有效画面尺寸的时间，两者都不是鼠标到屏幕的总延迟。当前客户端用 STUN 探测直连，若宿主另行配置受控 TURN 可协商中继，不在 App 固化中继账号。

## 验证顺序

- Windows 仓库根目录：`node node_modules/tsx/dist/cli.mjs apps/ipad-native/Tests/check.ts`，校验公钥房间 ID、HMAC、配对码、H.264 SDP 中的 CRLF 与斜杠、无效签名、工程引用。夹具只含合成公钥及测试数据，不含用户身份。
- Mac：`sh verify-mac.sh`。验证通过后再进行上述真机签名、扫描与连接。
- iPad 实测：首次配对 → 在普通记事本键入与拖选 → 断开重连 5 次 → 切后台 30 秒后返回 → 强制退出 App 再点设备 → 电脑重启并登录 → 在允许互通的宿舍/图书馆网络分别记录首帧、帧率、丢帧、链路与 RTT → 电脑端撤销后验证不能再连。只记统计值，不记录配对链接或 SDP。

依赖与签名参考：[WebRTC 159.0.0 固定清单](https://github.com/stasel/WebRTC/blob/159.0.0/Package.swift)、[Apple 个人团队条件](https://developer.apple.com/support/compare-memberships/)、[Xcode 真机运行](https://developer.apple.com/documentation/xcode/running-your-app-in-simulator-or-on-a-device)。
