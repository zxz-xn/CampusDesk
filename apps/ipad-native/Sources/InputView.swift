import UIKit
import SwiftUI
import WebRTC

enum HID {
    // USB HID Keyboard/Keypad page -> DOM physical codes understood by win-input.
    static func code(_ id: Int) -> String? {
        switch id {
        case 4...29: return "Key" + String(UnicodeScalar(65 + id - 4)!)
        case 30...39: return "Digit" + String((id - 29) % 10)
        case 58...69: return "F" + String(id - 57)
        case 89...98: return "Numpad" + String((id - 88) % 10)
        default: return [
            40:"Enter",41:"Escape",42:"Backspace",43:"Tab",44:"Space",45:"Minus",46:"Equal",
            47:"BracketLeft",48:"BracketRight",49:"Backslash",51:"Semicolon",52:"Quote",
            53:"Backquote",54:"Comma",55:"Period",56:"Slash",57:"CapsLock",
            73:"Insert",74:"Home",75:"PageUp",76:"Delete",77:"End",78:"PageDown",
            79:"ArrowRight",80:"ArrowLeft",81:"ArrowDown",82:"ArrowUp",83:"NumLock",
            84:"NumpadDivide",85:"NumpadMultiply",86:"NumpadSubtract",87:"NumpadAdd",
            88:"NumpadEnter",99:"NumpadDecimal",101:"ContextMenu",
            224:"ControlLeft",225:"ShiftLeft",226:"AltLeft",227:"MetaLeft",
            228:"ControlRight",229:"ShiftRight",230:"AltRight",231:"MetaRight"
        ][id]
        }
    }
}

struct DesktopSurface: UIViewRepresentable {
    let desktop: Desktop
    let track: RTCVideoTrack
    func makeUIView(context: Context) -> InputView {
        let view = InputView(frame: .zero)
        view.desktop = desktop
        view.attach(track)
        return view
    }
    func updateUIView(_ view: InputView, context: Context) { view.attach(track) }
    static func dismantleUIView(_ view: InputView, coordinator: ()) { view.detach() }
}

final class InputView: UIView, RTCVideoViewDelegate {
    weak var desktop: Desktop?
    private var track: RTCVideoTrack?
    private let display = RTCMTLVideoView(frame: .zero)
    private var size = CGSize.zero
    private var heldButton: Int?
    private var heldPoint = CGPoint.zero
    private var heldKeys = Set<String>()
    override var canBecomeFirstResponder: Bool { true }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .black
        display.videoContentMode = .scaleAspectFit
        display.isUserInteractionEnabled = false
        display.delegate = self
        addSubview(display)
        addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hover(_:))))
        let scroll = UIPanGestureRecognizer(target: self, action: #selector(wheel(_:)))
        scroll.allowedScrollTypesMask = .all
        scroll.allowedTouchTypes = []
        scroll.cancelsTouchesInView = false
        addGestureRecognizer(scroll)
    }
    required init?(coder: NSCoder) { return nil }
    override func layoutSubviews() { super.layoutSubviews(); display.frame = bounds }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { _ = becomeFirstResponder() } else { reset() }
    }
    func attach(_ value: RTCVideoTrack) {
        guard track !== value else { return }
        detach()
        track = value
        value.add(display)
    }
    func detach() {
        if let track { reset(); track.remove(display) }
        track = nil; size = .zero
    }
    nonisolated func videoView(_ videoView: RTCVideoRenderer, didChangeVideoSize newSize: CGSize) {
        Task { @MainActor [weak self] in
            guard let self, let track = self.track, newSize.width > 0, newSize.height > 0 else { return }
            self.size = newSize
            self.desktop?.firstFrame(of: track)
        }
    }
    private func point(_ p: CGPoint, dragging: Bool = false) -> CGPoint? {
        guard size.width > 0, size.height > 0, bounds.width > 0, bounds.height > 0 else { return nil }
        let scale = min(bounds.width / size.width, bounds.height / size.height)
        let w = size.width * scale, h = size.height * scale
        let x = (p.x - (bounds.width - w) / 2) / w, y = (p.y - (bounds.height - h) / 2) / h
        guard dragging || ((0...1).contains(x) && (0...1).contains(y)) else { return nil }
        return CGPoint(x: min(1,max(0,x)), y: min(1,max(0,y)))
    }
    private func move(_ p: CGPoint) {
        heldPoint = p
        desktop?.input(["t":"move","x":Double(p.x),"y":Double(p.y)])
    }
    private func button(_ b: Int, _ p: CGPoint, down: Bool) {
        desktop?.input(["t":"button","b":b,"down":down,"x":Double(p.x),"y":Double(p.y)])
    }
    @objc private func hover(_ g: UIHoverGestureRecognizer) {
        if heldButton == nil, let p = point(g.location(in: self)) { move(p) }
    }
    @objc private func wheel(_ g: UIPanGestureRecognizer) {
        let dy = g.translation(in: self).y
        g.setTranslation(.zero, in: self)
        guard dy.isFinite, dy != 0, let p = point(g.location(in: self)) else { return }
        move(p)
        desktop?.input(["t":"wheel", "dy":Int(min(4096,max(-4096,-dy)).rounded())])
    }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        _ = becomeFirstResponder()
        guard heldButton == nil, let touch = touches.first, let p = point(touch.location(in: self)) else { return }
        let mask = event?.buttonMask.rawValue ?? 0
        let b = (mask & 2) != 0 ? 2 : (mask & 4) != 0 ? 1 : 0
        heldButton = b; heldPoint = p
        button(b,p,down:true)
    }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard heldButton != nil, let t = touches.first, let p = point(t.location(in: self), dragging:true) else { return }
        move(p)
    }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let b = heldButton else { return }
        let p = touches.first.flatMap { point($0.location(in: self), dragging:true) } ?? heldPoint
        button(b,p,down:false)
        heldButton = nil
    }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { reset() }

    private func dispatch(_ presses: Set<UIPress>, down: Bool) -> Set<UIPress> {
        var remaining = Set<UIPress>()
        for press in presses {
            guard let key = press.key, let name = HID.code(Int(key.keyCode.rawValue)) else {
                remaining.insert(press); continue
            }
            if down { heldKeys.insert(name) } else if heldKeys.remove(name) == nil { continue }
            desktop?.input(["t":"key","code":name,"down":down])
        }
        return remaining
    }
    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let rest = dispatch(presses, down:true)
        if !rest.isEmpty { super.pressesBegan(rest, with:event) }
    }
    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let rest = dispatch(presses, down:false)
        if !rest.isEmpty { super.pressesEnded(rest, with:event) }
    }
    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) { reset() }
    private func reset() {
        heldButton = nil; heldKeys.removeAll()
        desktop?.releaseKeys()
    }
    override func resignFirstResponder() -> Bool { reset(); return super.resignFirstResponder() }
}
