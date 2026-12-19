import SwiftUI
import VisionKit
import AVFoundation
import Vision

@main
struct CampusDeskApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var desktop = Desktop()
    var body: some Scene {
        WindowGroup {
            Home(desktop: desktop)
                .onAppear { desktop.foreground() }
                .onChange(of: scenePhase) { _, value in
                    switch value {
                    case .active: desktop.foreground()
                    case .inactive: desktop.releaseKeys()
                    case .background: desktop.background()
                    @unknown default: break
                    }
                }
        }
    }
}

struct Home: View {
    @ObservedObject var desktop: Desktop
    @State private var scanning = false
    @State private var removing = false
    @State private var cameraError = false
    @State private var showStats = true
    private let accent = Color(red:0.02, green:0.34, blue:0.29)

    var body: some View {
        Group {
            if desktop.phase == .streaming, let track = desktop.track {
                ZStack(alignment:.topTrailing) {
                    Color.black.ignoresSafeArea()
                    DesktopSurface(desktop:desktop, track:track).ignoresSafeArea()
                    HStack(spacing:16) {
                        if showStats {
                            Text(desktop.summary).font(.footnote.monospacedDigit()).lineLimit(2)
                        }
                        Button { showStats.toggle() } label: {
                            Image(systemName:"chart.bar").frame(width:36,height:36)
                        }.accessibilityLabel("显示或收起连接信息")
                        Button("断开",role:.destructive) { desktop.disconnect() }
                            .buttonStyle(.borderedProminent).tint(.red)
                    }
                    .padding(10).foregroundStyle(.white).background(.black.opacity(0.76),in:Capsule())
                    .padding()
                }
                .persistentSystemOverlays(.hidden)
                .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
                .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
            } else {
                NavigationStack {
                    ScrollView {
                        VStack(alignment:.leading,spacing:24) {
                            Label("CampusDesk",systemImage:"rectangle.connected.to.line.below")
                                .font(.title3.bold()).foregroundStyle(accent)
                            VStack(alignment:.leading,spacing:20) {
                                HStack(alignment:.center) {
                                    Image(systemName:"desktopcomputer")
                                        .font(.system(size:52,weight:.medium)).foregroundStyle(accent)
                                        .padding(20).background(accent.opacity(0.08),in:RoundedRectangle(cornerRadius:22))
                                    Spacer()
                                    HStack {
                                        Circle().fill(desktop.phase == .online ? Color.green : .secondary).frame(width:8,height:8)
                                        Text(status).font(.subheadline.weight(.medium))
                                    }.padding(.horizontal,14).padding(.vertical,9).background(.thinMaterial,in:Capsule())
                                }
                                Text(desktop.name.isEmpty ? "添加你的电脑" : desktop.name).font(.largeTitle.bold())
                                Text(desktop.message).font(.body).foregroundStyle(.secondary)
                                if !desktop.code.isEmpty {
                                    Text(desktop.code).font(.system(size:46,weight:.bold,design:.monospaced))
                                        .tracking(6).foregroundStyle(accent)
                                }
                                controls
                            }
                            .padding(32)
                            .background(Color(uiColor:.secondarySystemGroupedBackground),in:RoundedRectangle(cornerRadius:28))
                            Text("仅在第一次绑定时扫码。断开不会清除授权；移除本机记录也不会撤销 Windows 上的授权。")
                                .foregroundStyle(.secondary).font(.callout)
                        }.frame(maxWidth:680,alignment:.leading).padding(32).frame(maxWidth:.infinity)
                    }
                    .background(Color(uiColor:.systemGroupedBackground))
                    .navigationTitle("我的设备")
                    .toolbar {
                        if desktop.hasRecord {
                            Menu {
                                Button("移除本机记录",role:.destructive) { removing = true }
                            } label: { Image(systemName:"ellipsis.circle") }
                        }
                    }
                }.tint(accent)
            }
        }
        .sheet(isPresented:$scanning) {
            NavigationStack {
                Scanner { value in
                    scanning = false
                    if let value { desktop.pair(value) } else { cameraError = true }
                }
                .navigationTitle("扫描 Windows 配对码")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("取消") { scanning = false } }
            }
        }
        .alert("相机不可用",isPresented:$cameraError) {
            Button("知道了",role:.cancel) {}
        } message: { Text("请在系统设置中允许使用相机。若此 iPad 不支持实时扫描，也可用粘贴按钮读取配对链接。") }
        .alert("移除这台 iPad 的记录？",isPresented:$removing) {
            Button("移除",role:.destructive) { desktop.forget() }
            Button("取消",role:.cancel) {}
        } message: { Text("要彻底撤销访问权限，请同时在 Windows 宿主端解除绑定。下次需要重新扫码。") }
    }

    private var status: String {
        switch desktop.phase {
        case .empty: return "尚未绑定"
        case .checking: return "正在查询"
        case .pairing: return "等待电脑确认"
        case .offline: return "离线"
        case .online: return "在线"
        case .connecting: return "连接中"
        case .streaming: return "已连接"
        case .problem: return "需要处理"
        }
    }
    @ViewBuilder private var controls: some View {
        if !desktop.hasRecord {
            HStack(spacing:16) {
                Button {
                    Task { @MainActor in
                        guard DataScannerViewController.isSupported,
                              await AVCaptureDevice.requestAccess(for:.video),
                              DataScannerViewController.isAvailable else { cameraError = true; return }
                        scanning = true
                    }
                } label: { Label("扫描配对码",systemImage:"qrcode.viewfinder") }
                .buttonStyle(.borderedProminent)
                PasteButton(payloadType:String.self) { values in
                    if let value = values.first { desktop.pair(value.trimmingCharacters(in:.whitespacesAndNewlines)) }
                }.accessibilityLabel("粘贴配对链接")
            }.controlSize(.large)
        } else {
            switch desktop.phase {
            case .online:
                Button { desktop.connect() } label: {
                    Label("连接桌面",systemImage:"arrow.up.right.square").frame(maxWidth:.infinity)
                }.buttonStyle(.borderedProminent).controlSize(.large)
            case .connecting, .checking:
                HStack { ProgressView(); Button("取消连接") { desktop.disconnect() } }
            case .pairing:
                Button("取消绑定",role:.destructive) { desktop.forget() }
            default:
                Button("刷新设备状态") { desktop.refresh() }.buttonStyle(.bordered).controlSize(.large)
            }
        }
    }
}

struct Scanner: UIViewControllerRepresentable {
    let finish: (String?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(finish) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes:[.barcode(symbologies:[.qr])],
                                                qualityLevel:.balanced, recognizesMultipleItems:false,
                                                isGuidanceEnabled:true, isHighlightingEnabled:true)
        scanner.delegate = context.coordinator
        let receiver = context.coordinator
        DispatchQueue.main.async {
            do { try scanner.startScanning() } catch { receiver.complete(nil) }
        }
        return scanner
    }
    func updateUIViewController(_ controller: DataScannerViewController, context:Context) {}
    static func dismantleUIViewController(_ vc:DataScannerViewController, coordinator:Coordinator) {
        coordinator.finished = true
        vc.stopScanning()
    }
    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let finish: (String?) -> Void
        var finished = false
        init(_ finish:@escaping (String?) -> Void) { self.finish = finish }
        func complete(_ value:String?) {
            guard !finished else { return }
            finished = true
            finish(value)
        }
        func dataScanner(_ scanner:DataScannerViewController, didAdd addedItems:[RecognizedItem], allItems:[RecognizedItem]) {
            for item in addedItems {
                if case let .barcode(barcode) = item, let value = barcode.payloadStringValue {
                    scanner.stopScanning()
                    complete(value)
                    break
                }
            }
        }
        func dataScanner(_ scanner:DataScannerViewController, becameUnavailableWithError error:DataScannerViewController.ScanningUnavailable) {
            complete(nil)
        }
    }
}
