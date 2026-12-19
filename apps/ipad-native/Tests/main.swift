// macOS only: xcrun swiftc Sources/Wire.swift Tests/main.swift -o .build/WireCheck
import Foundation
import CryptoKit

struct Vector: Decodable {
    let host, client, sid, token, proof, code, sdp, bytes, answer, room: String
}
let f = try JSONDecoder().decode(Vector.self, from: Data(contentsOf: URL(fileURLWithPath: "Tests/fixture.json")))
let proof = try Wire.proof(host: f.host, client: f.client, token: f.token)
precondition(proof.0 == f.proof && proof.1 == f.code)
let pub = try P256.Signing.PublicKey(derRepresentation: Data(url64:f.host))
let data = try Wire.json(["campusdesk-v1","answer",f.host,f.client,f.sid,f.sdp])
precondition(data.base64URL == f.bytes)
let signature = try P256.Signing.ECDSASignature(rawRepresentation: Data(url64:f.answer))
precondition(pub.isValidSignature(signature, for:data))
precondition(!pub.isValidSignature(signature, for:data + Data([0])))
let qr = try JSONSerialization.data(withJSONObject:["v":1,"name":"宿舍电脑","pub":f.host,"token":f.token])
let invite = try Wire.decode(Wire.prefix + qr.base64URL)
precondition(invite.pub == f.host)
precondition((try? Wire.decode("https://other.invalid/#pair=" + qr.base64URL)) == nil)
let device = Binding(host:f.host, name:invite.name, secret:P256.Signing.PrivateKey().rawRepresentation, confirmed:false)
let room = try device.room
precondition(room == f.room)
let request = try device.request()
precondition(request.value(forHTTPHeaderField:"Origin") == Wire.origin)
precondition(request.url?.scheme == "wss")
let offer = try device.signOffer(f.sid, f.sdp)
let offerBytes = try device.bytes("offer", f.sid, f.sdp)
let localKey = try device.key.publicKey
let offerSignature = try P256.Signing.ECDSASignature(rawRepresentation:Data(url64:offer))
precondition(localKey.isValidSignature(offerSignature, for:offerBytes))
print("PASS CryptoKit + protocol vectors")
