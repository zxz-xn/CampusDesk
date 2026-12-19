import Foundation
import CryptoKit
import Security

enum ClientError: LocalizedError {
    case invite, identity, signature, transport, rtc, keychain(OSStatus)
    var errorDescription: String? {
        switch self {
        case .invite: return "请用此 App 扫描宿主新生成的配对码，不是网页检测码。"
        case .identity: return "本地设备记录无效。请先在 Windows 撤销旧授权，再移除本机记录。"
        case .signature: return "电脑身份或会话签名无法验证，已停止连接。"
        case .transport: return "连接服务未响应。"
        case .rtc: return "未能建立桌面通道，请检查电脑、网络和本地网络权限。"
        case .keychain(let code): return "无法访问钥匙串（\(code)）。请解锁 iPad 后重试。"
        }
    }
}

extension Data {
    var base64URL: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
    init(url64 text: String, count: Int? = nil) throws {
        guard (1...2048).contains(text.utf8.count) else { throw ClientError.invite }
        let raw = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        guard let decoded = Data(base64Encoded: raw + String(repeating: "=", count: (4 - raw.utf8.count % 4) % 4)),
              decoded.base64URL == text, count == nil || decoded.count == count else { throw ClientError.invite }
        self = decoded
    }
}

enum Wire {
    // One trusted deployment; the QR never chooses a server or provides redirects.
    static let origin = "https://desktop.example.invalid"
    static let prefix = origin + "/#pair="
    struct Invite: Decodable {
        let v: Int
        let name, pub, token: String
    }
    static func decode(_ raw: String) throws -> Invite {
        guard raw.hasPrefix(prefix), raw.utf8.count < 2500 else { throw ClientError.invite }
        let bytes = try Data(url64: String(raw.dropFirst(prefix.count)))
        let invite = try JSONDecoder().decode(Invite.self, from: bytes)
        guard invite.v == 1, (1...64).contains(invite.name.utf16.count),
              !invite.name.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else {
            throw ClientError.invite
        }
        _ = try P256.Signing.PublicKey(derRepresentation: Data(url64: invite.pub, count: 91))
        _ = try Data(url64: invite.token, count: 32)
        return invite
    }
    static func json(_ values: [String]) throws -> Data {
        // Matches JS JSON.stringify including '/' inside SDP. No whitespace.
        try JSONSerialization.data(withJSONObject: values, options: [.withoutEscapingSlashes])
    }
    static func proof(host: String, client: String, token: String) throws -> (String, String) {
        let key = SymmetricKey(data: try Data(url64: token, count: 32))
        let mac = Data(HMAC<SHA256>.authenticationCode(for: try json(["pair-v1", host, client]), using: key))
        let digits = mac.prefix(4).reduce(UInt32(0)) { ($0 << 8) | UInt32($1) } % 1_000_000
        return (mac.base64URL, String(format: "%06u", digits))
    }
}

struct Binding: Codable {
    let host: String
    let name: String
    let secret: Data
    var confirmed: Bool
    var key: P256.Signing.PrivateKey { get throws { try P256.Signing.PrivateKey(rawRepresentation: secret) } }
    var client: String { get throws { try key.publicKey.derRepresentation.base64URL } }
    var room: String { get throws { Data(SHA256.hash(data: try Data(url64: host, count: 91))).base64URL } }

    func bytes(_ kind: String, _ sid: String, _ value: String = "") throws -> Data {
        try Wire.json(["campusdesk-v1", kind, host, client, sid, value])
    }
    func signOffer(_ sid: String, _ sdp: String) throws -> String {
        try key.signature(for: bytes("offer", sid, sdp)).rawRepresentation.base64URL
    }
    func verify(_ kind: String, _ sig: String, _ sid: String, _ value: String = "") throws {
        let pub = try P256.Signing.PublicKey(derRepresentation: Data(url64: host, count: 91))
        let signature = try P256.Signing.ECDSASignature(rawRepresentation: Data(url64: sig, count: 64))
        guard pub.isValidSignature(signature, for: try bytes(kind, sid, value)) else { throw ClientError.signature }
    }
    func request() throws -> URLRequest {
        let address = "wss://" + String(Wire.origin.dropFirst("https://".count)) + "/v1/ws/" + (try room) + "?role=client"
        guard let url = URL(string: String(address)) else { throw ClientError.transport }
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.setValue(Wire.origin, forHTTPHeaderField: "Origin")
        return request
    }
}

// A single atomic, device-local record. Never store QR tokens, SDP or TURN secrets.
enum DeviceStore {
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "CampusDesk.v1",
         kSecAttrAccount as String: Wire.origin, kSecAttrSynchronizable as String: false]
    }
    static func read() throws -> Binding? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw ClientError.keychain(status) }
        guard let data = result as? Data, let entry = try? JSONDecoder().decode(Binding.self, from: data),
              (try? entry.key) != nil,
              (try? P256.Signing.PublicKey(derRepresentation: Data(url64: entry.host, count: 91))) != nil
        else { throw ClientError.identity }
        return entry
    }
    static func write(_ entry: Binding) throws {
        let attrs: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(entry),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var status = SecItemUpdate(query as CFDictionary, attrs as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(attrs) { _, b in b } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw ClientError.keychain(status) }
    }
    static func remove() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw ClientError.keychain(status) }
    }
}
