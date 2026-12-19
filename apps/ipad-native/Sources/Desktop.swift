import Foundation
import SwiftUI
import WebRTC
import CryptoKit

// Reject HTTP redirects even if the redirect target is HTTPS.
private final class FixedOrigin: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor
final class Desktop: ObservableObject {
    enum Phase: Equatable {
        case empty, checking, pairing, offline, online, connecting, streaming, problem
    }
    @Published private(set) var phase: Phase = .empty
    @Published private(set) var message = "在 Windows 宿主端生成配对码，再用本应用扫描。"
    @Published private(set) var name = ""
    @Published private(set) var code = ""
    @Published private(set) var track: RTCVideoTrack?
    @Published private(set) var summary = "正在测量链路…"
    @Published private(set) var hasRecord = false

    private let session = URLSession(configuration: .ephemeral, delegate: FixedOrigin(), delegateQueue: nil)
    private var socket: URLSessionWebSocketTask?
    private var record: Binding?
    private var pending: (proof: String, code: String)?
    private var peer: MediaSession?
    private var sid: String?
    private var reader: Task<Void, Never>?
    private var watchdog: Task<Void, Never>?
    private var retry: Task<Void, Never>?
    private var deadline: Task<Void, Never>?
    private var attempt = 0, resumeCount = 0
    private var wantsDesktop = false
    private var previousSession = ""
    private var recoveryUntil: Date?
    private var connectAt: TimeInterval?
    private var firstFrameText = ""
    private func markInterruption() {
        if wantsDesktop, recoveryUntil == nil { recoveryUntil = Date().addingTimeInterval(90) }
    }
    private var backgrounded = false
    private var lastReceipt = Date()
    private var started = false

    func foreground() {
        guard !started || backgrounded else { return }
        started = true
        backgrounded = false
        reload()
    }
    func background() {
        backgrounded = true
        markInterruption()
        teardown()
        pending = nil
        code = ""
        phase = hasRecord ? .checking : .empty
    }
    func releaseKeys() { peer?.send(["t": "reset"]) }
    func input(_ data: [String: Any]) { if phase == .streaming { peer?.send(data) } }

    private func set(_ new: Phase, _ detail: String) {
        phase = new
        message = detail
    }
    private func reload() {
        teardown()
        do {
            let saved = try DeviceStore.read()
            hasRecord = saved != nil
            record = saved
            name = saved?.name ?? ""
            if saved == nil {
                wantsDesktop = false
                set(.empty, "在 Windows 宿主端生成配对码，再用本应用扫描。")
            } else { open() }
        } catch {
            hasRecord = true
            problem((error as? ClientError)?.localizedDescription ?? "读取绑定失败，请解锁后重试。")
        }
    }
    func refresh() {
        attempt = 0; wantsDesktop = false
        reload()
    }
    func pair(_ link: String) {
        guard !hasRecord, !backgrounded else { return }
        do {
            let invite = try Wire.decode(link)
            let entry = Binding(host: invite.pub, name: invite.name,
                                secret: P256.Signing.PrivateKey().rawRepresentation, confirmed: false)
            let proof = try Wire.proof(host: invite.pub, client: entry.client, token: invite.token)
            // Write before sending proof. If iPad suspends after Windows approves, the
            // same key can authenticate even when the final 'bound' packet was lost.
            try DeviceStore.write(entry)
            record = entry; name = entry.name; hasRecord = true
            pending = proof; attempt = 0
            open()
        } catch {
            problem((error as? ClientError)?.localizedDescription ?? ClientError.invite.localizedDescription)
        }
    }
    func forget() {
        wantsDesktop = false; teardown()
        pending = nil; code = ""
        do {
            try DeviceStore.remove()
            record = nil; hasRecord = false; name = ""
            set(.empty, "已移除本机记录。如需撤销权限，请同时在电脑解除绑定。")
        } catch { problem(error.localizedDescription) }
    }
    func connect() {
        guard phase == .online, let socket, let record else { return }
        do {
            let recovering = wantsDesktop
            if !recovering { previousSession = ""; resumeCount = 0; recoveryUntil = nil }
            wantsDesktop = true
            connectAt = ProcessInfo.processInfo.systemUptime
            firstFrameText = ""
            set(.connecting, "正在验证电脑身份并建立视频通道…")
            arm(socket, seconds: 23)
            var request = ["kind": "connect", "pub": try record.client]
            if recovering { request["resumeFrom"] = previousSession }
            try send(request, on: socket)
        } catch { problem(ClientError.identity.localizedDescription) }
    }
    func disconnect() {
        wantsDesktop = false
        resumeCount = 0
        releaseKeys()
        // Closing the signaling socket also clears pending challenges at the host;
        // a new socket keeps an old answer from being applied to a later session.
        reload()
    }

    private func teardown() {
        deadline?.cancel(); retry?.cancel(); watchdog?.cancel(); reader?.cancel()
        let old = socket; socket = nil
        peer?.close(); peer = nil; track = nil
        if let sid, let old { try? send(["kind": "bye", "sid": sid], on: old) }
        if let sid { previousSession = sid }
        sid = nil
        old?.cancel(with: .normalClosure, reason: nil)
    }
    private func problem(_ detail: String) {
        wantsDesktop = false
        teardown()
        code = ""; pending = nil
        set(.problem, detail)
    }
    private func lost(_ ws: URLSessionWebSocketTask) {
        guard ws === socket else { return }
        if pending != nil {
            problem("配对中断。若已在电脑确认，请刷新状态；否则移除待确认记录后再扫码。")
            return
        }
        let active = phase == .connecting || phase == .streaming
        markInterruption()
        teardown()
        guard !backgrounded, record != nil else { return }
        if active && wantsDesktop {
            resumeCount += 1
            if resumeCount > 3 { problem("连接未恢复，请检查网络后重试。绑定仍保留。"); return }
        }
        let seconds = min(16, 1 << min(attempt, 4))
        attempt += 1
        set(.offline, "连接中断，\(seconds) 秒后重试。绑定仍保留。")
        retry = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: UInt64(seconds) * 1_000_000_000) } catch { return }
            self?.open()
        }
    }
    private func arm(_ ws: URLSessionWebSocketTask, seconds: UInt64) {
        deadline?.cancel()
        deadline = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: seconds * 1_000_000_000) } catch { return }
            guard let self, self.socket === ws else { return }
            self.lost(ws)
        }
    }
    private func open() {
        guard !backgrounded, let record, socket == nil else { return }
        let ws: URLSessionWebSocketTask
        do { ws = session.webSocketTask(with: try record.request()) }
        catch { problem(ClientError.identity.localizedDescription); return }
        set(.checking, "正在查询电脑状态…")
        ws.maximumMessageSize = 96 * 1024
        socket = ws
        ws.resume()
        lastReceipt = .now
        arm(ws, seconds: 15)
        reader = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                do {
                    let message = try await ws.receive()
                    guard let self, self.socket === ws else { return }
                    guard case .string(let text) = message,
                          let object = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else {
                        self.problem("配对服务返回了无法识别的消息。"); return
                    }
                    if let event = object["type"] as? String, event == "ready" || event == "pong" {
                        self.lastReceipt = .now
                    }
                    try await self.receive(object, on: ws)
                } catch {
                    guard let self, self.socket === ws else { return }
                    if let client = error as? ClientError {
                        self.problem(client.localizedDescription)
                    } else if error is URLError || (error as NSError).domain == NSPOSIXErrorDomain {
                        self.lost(ws)
                    } else { self.problem("设备校验或媒体协商失败，请重试。") }
                    return
                }
            }
        }
        watchdog = Task { @MainActor [weak self] in
            var ticks = 0
            while !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: 2_000_000_000) } catch { return }
                guard let self, self.socket === ws else { return }
                ticks += 1
                if self.lastReceipt.timeIntervalSinceNow < -30 { self.lost(ws); return }
                if ticks % 6 == 0 {
                    do { try await ws.send(.string(#"{"type":"ping"}"#)) }
                    catch { self.lost(ws); return }
                }
                self.peer?.sample()
            }
        }
    }

    private func send(_ payload: [String: Any], on ws: URLSessionWebSocketTask) throws {
        let data = try JSONSerialization.data(withJSONObject: ["type": "send", "data": payload])
        guard data.count <= 96 * 1024 else { throw ClientError.transport }
        ws.send(.string(String(decoding: data, as: UTF8.self))) { [weak self, weak ws] error in
            guard error != nil else { return }
            Task { @MainActor in if let ws { self?.lost(ws) } }
        }
    }
    private func confirm(_ entry: Binding) throws {
        var value = entry
        value.confirmed = true
        try DeviceStore.write(value)
        record = value
        code = ""; pending = nil
    }
    private func receive(_ object: [String: Any], on ws: URLSessionWebSocketTask) async throws {
        guard let type = object["type"] as? String, let record, socket === ws else { return }
        if type == "ready" || type == "presence" {
            if type == "ready" { deadline?.cancel(); attempt = 0 }
            if object["online"] as? Bool != true {
                if pending != nil { problem("电脑不在线。请检查宿主是否开启，移除待确认记录后重试。"); return }
                if peer != nil || phase == .connecting { lost(ws); return }
                set(.offline, "电脑尚未上线。它恢复在线后将自动更新。")
                return
            }
            if let pending {
                guard phase != .pairing else { return }
                code = pending.code
                set(.pairing, "核对两端六位数字，完全一致才在 Windows 端确认。")
                arm(ws, seconds: 125)
                try send(["kind": "pair", "pub": try record.client, "proof": pending.proof], on: ws)
            } else if peer == nil, phase != .connecting {
                set(.online, record.confirmed ? "设备已绑定，点一次即可连接。" : "上次确认可能被中断。若电脑端已确认，请点连接以恢复绑定。")
                if let recoveryUntil, recoveryUntil <= Date() { wantsDesktop = false }
                if wantsDesktop { connect() }
            }
            return
        }
        guard type == "message", let data = object["data"] as? [String: Any], let kind = data["kind"] as? String else { return }
        if kind == "error" {
            switch data["reason"] as? String {
            case "busy" where wantsDesktop && resumeCount < 3: lost(ws)
            case "interrupted", "paused": if wantsDesktop { lost(ws) }
            case "replaced": problem("已在另一窗口连接。需要切回时请刷新状态，再主动连接。")
            case "stopped": problem("电脑端已停止本次会话。绑定仍保留。")
            case "expired": problem("配对邀请已过期，请移除待确认记录并重新扫码。")
            case "denied": problem("电脑未授权此设备。请检查绑定状态，不要重复使用旧码。")
            case "busy": problem("电脑已有活动会话，请稍候再试。")
            default: problem("电脑未能启动桌面采集，请检查宿主。")
            }
            return
        }
        guard let signature = data["sig"] as? String else { throw ClientError.signature }
        if kind == "bound", let pending, phase == .pairing {
            try record.verify("bound", signature, pending.proof, record.name)
            try confirm(record); deadline?.cancel()
            set(.online, "绑定成功。今后无需再次扫码。")
            return
        }
        guard phase == .connecting, let id = data["sid"] as? String, id.utf8.count == 43 else { return }
        if kind == "challenge", peer == nil {
            _ = try Data(url64: id, count: 32)
            try record.verify("challenge", signature, id)
            sid = id
            let media = try MediaSession(servers: [RTCIceServer(urlStrings: ["stun:stun.cloudflare.com:3478"])])
            peer = media
            media.didConnect = { [weak self, weak media] track in
                guard let self, let media, self.peer === media, self.socket === ws, self.sid == id else { return }
                self.track = track
                self.summary = "正在等待首帧…"
                self.set(.streaming, "")
            }
            media.didFail = { [weak self] in self?.lost(ws) }
            media.diagnostics = { [weak self, weak media] text in
                guard let self, let media, self.peer === media, self.sid == id else { return }
                self.summary = text + self.firstFrameText
            }
            let sdp = try await media.offer()
            guard socket === ws, sid == id, peer === media else { return }
            try send(["kind": "offer", "sid": id, "sdp": sdp, "sig": try record.signOffer(id, sdp)], on: ws)
        } else if kind == "answer", let media = peer, id == sid, let sdp = data["sdp"] as? String {
            try record.verify("answer", signature, id, sdp)
            if !record.confirmed { try confirm(record) }
            try await media.answer(sdp)
        }
    }
    func firstFrame(of current: RTCVideoTrack) {
        guard phase == .streaming, track === current else { return }
        if let connectAt {
            let ms = Int(((ProcessInfo.processInfo.systemUptime - connectAt) * 1000).rounded())
            firstFrameText = "  ·  首帧就绪 \(ms) ms"
            self.connectAt = nil
            summary = "首帧就绪 \(ms) ms"
        }
        resumeCount = 0
        recoveryUntil = nil
        deadline?.cancel()
    }
}
