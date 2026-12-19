import Foundation
import WebRTC

@MainActor
final class MediaSession: NSObject {
    private static let factory: RTCPeerConnectionFactory = {
        RTCInitializeSSL()
        return RTCPeerConnectionFactory(encoderFactory: RTCDefaultVideoEncoderFactory(),
                                        decoderFactory: RTCDefaultVideoDecoderFactory())
    }()
    private let connection: RTCPeerConnection
    private let control: RTCDataChannel
    private var closed = false
    private var answered = false
    private var delivered = false
    private var disconnectTimer: Task<Void, Never>?
    private var lastSample: (time: TimeInterval, bytes: Double, frames: Double?, decoding: Double?)?
    var didConnect: ((RTCVideoTrack) -> Void)?
    var didFail: (() -> Void)?
    var diagnostics: ((String) -> Void)?

    init(servers: [RTCIceServer]) throws {
        let config = RTCConfiguration()
        config.sdpSemantics = .unifiedPlan
        config.iceTransportPolicy = .all
        config.iceServers = servers
        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        guard let pc = Self.factory.peerConnection(with: config, constraints: constraints, delegate: nil) else { throw ClientError.rtc }
        let video = RTCRtpTransceiverInit()
        video.direction = .recvOnly
        guard pc.addTransceiver(of: .video, init: video) != nil,
              let dc = pc.dataChannel(forLabel: "control-v1", configuration: RTCDataChannelConfiguration()) else {
            pc.close()
            throw ClientError.rtc
        }
        connection = pc
        control = dc
        super.init()
        pc.delegate = self
        dc.delegate = self
    }

    func offer() async throws -> String {
        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        let description: RTCSessionDescription = try await withCheckedThrowingContinuation { continuation in
            connection.offer(for: constraints) { description, error in
                if let description { continuation.resume(returning: description) }
                else { continuation.resume(throwing: error ?? ClientError.rtc) }
            }
        }
        guard !closed else { throw CancellationError() }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            connection.setLocalDescription(description) { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
        // v1 signs a single complete SDP. Candidates are not sent out of band.
        for _ in 0..<80 {
            if closed { throw CancellationError() }
            if connection.iceGatheringState == .complete { break }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        guard !closed, let sdp = connection.localDescription?.sdp, sdp.contains("a=candidate:") else { throw ClientError.rtc }
        return sdp
    }

    func answer(_ sdp: String) async throws {
        guard !closed, !answered else { throw CancellationError() }
        let description = RTCSessionDescription(type: .answer, sdp: sdp)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            connection.setRemoteDescription(description) { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
        answered = true
        deliverIfReady()
    }

    private func deliverIfReady() {
        guard !closed, !delivered, answered, control.readyState == .open,
              let track = connection.transceivers.first(where: { $0.mediaType == .video })?.receiver.track as? RTCVideoTrack else { return }
        delivered = true
        didConnect?(track)
    }

    func send(_ action: [String: Any]) {
        guard !closed, control.readyState == .open else { return }
        if control.bufferedAmount > 32_768, action["t"] as? String == "move" { return }
        guard let data = try? JSONSerialization.data(withJSONObject: action), data.count <= 512 else { return }
        if !control.sendData(RTCDataBuffer(data: data, isBinary: false)) {
            Task { @MainActor [weak self] in self?.fail() }
        }
    }
    func close() {
        guard !closed else { return }
        send(["t": "reset"])
        closed = true
        disconnectTimer?.cancel()
        didConnect = nil; didFail = nil; diagnostics = nil
        control.delegate = nil; connection.delegate = nil
        control.close()
        connection.close()
    }
    private func fail() { if !closed { didFail?() } }
    private func iceChanged(_ state: RTCIceConnectionState) {
        guard !closed else { return }
        disconnectTimer?.cancel()
        switch state {
        case .failed, .closed: fail()
        case .disconnected:
            send(["t": "reset"])
            disconnectTimer = Task { @MainActor [weak self] in
                do { try await Task.sleep(nanoseconds: 3_000_000_000) } catch { return }
                self?.fail()
            }
        default: break
        }
    }

    func sample() {
        guard !closed else { return }
        connection.statistics { [weak self] report in
            let all = report.statistics
            let transport = all.values.first { $0.type == "transport" && $0.values["selectedCandidatePairId"] != nil }
            let pair = (transport?.values["selectedCandidatePairId"] as? String).flatMap { all[$0] }
            func candidate(_ name: String) -> String? {
                guard let id = pair?.values[name] as? String else { return nil }
                return all[id]?.values["candidateType"] as? String
            }
            let local = candidate("localCandidateId"), remote = candidate("remoteCandidateId")
            let path = (local == "relay" || remote == "relay") ? "中继" : ((local != nil && remote != nil) ? "直连" : "链路未知")
            var parts = [path]
            var received: Double?, frames: Double?, decoding: Double?
            if let seconds = pair?.values["currentRoundTripTime"] as? NSNumber {
                parts.append("RTT \(Int((seconds.doubleValue * 1000).rounded())) ms")
            }
            if let inbound = all.values.first(where: { $0.type == "inbound-rtp" && $0.values["kind"] as? String == "video" }) {
                let v = inbound.values
                received = (v["bytesReceived"] as? NSNumber)?.doubleValue
                frames = (v["framesDecoded"] as? NSNumber)?.doubleValue
                decoding = (v["totalDecodeTime"] as? NSNumber)?.doubleValue
                if let width = v["frameWidth"] as? NSNumber, let height = v["frameHeight"] as? NSNumber {
                    parts.append("\(width)×\(height)")
                }
                if let fps = v["framesPerSecond"] as? NSNumber { parts.append("\(fps.intValue) fps") }
                if let drops = v["framesDropped"] as? NSNumber { parts.append("累计丢帧 \(drops)") }
                if let codecID = v["codecId"] as? String, let type = all[codecID]?.values["mimeType"] as? String {
                    parts.append(type.replacingOccurrences(of: "video/", with: ""))
                }
            }
            let now = ProcessInfo.processInfo.systemUptime
            Task { @MainActor [weak self, parts, received, frames, decoding] in
                guard let self, !self.closed else { return }
                var details = parts
                if let received {
                    if let before = self.lastSample, now > before.time, received >= before.bytes {
                        let rate = 8 * (received - before.bytes) / (now - before.time) / 1_000_000
                        details.append(String(format: "%.1f Mbps", rate))
                        if let frames, let oldFrames = before.frames, frames > oldFrames,
                           let decoding, let oldTime = before.decoding, decoding >= oldTime {
                            let ms = (decoding - oldTime) * 1000 / (frames - oldFrames)
                            details.append(String(format: "解码 %.1f ms", ms))
                        }
                    }
                    self.lastSample = (now, received, frames, decoding)
                }
                self.diagnostics?(details.joined(separator: "  ·  "))
            }
        }
    }
}

extension MediaSession: RTCPeerConnectionDelegate, RTCDataChannelDelegate {
    nonisolated func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {
        let state = dataChannel.readyState
        Task { @MainActor [weak self] in
            if state == .closed { self?.fail() }
            if state == .open { self?.deliverIfReady() }
        }
    }
    nonisolated func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {}
    nonisolated func peerConnection(_ pc: RTCPeerConnection, didChange newState: RTCIceConnectionState) {
        Task { @MainActor [weak self] in self?.iceChanged(newState) }
    }
    nonisolated func peerConnection(_ pc: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    nonisolated func peerConnection(_ pc: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    nonisolated func peerConnection(_ pc: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    nonisolated func peerConnectionShouldNegotiate(_ pc: RTCPeerConnection) {}
    nonisolated func peerConnection(_ pc: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}
    nonisolated func peerConnection(_ pc: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {}
    nonisolated func peerConnection(_ pc: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    nonisolated func peerConnection(_ pc: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) { dataChannel.close() }
}
