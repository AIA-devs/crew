#if !targetEnvironment(macCatalyst)
import GameController

enum HardwareKeyboard {
    static var connected: Bool {
        GCKeyboard.coalesced != nil
    }

    static var newLineHeld: Bool {
        guard let input = GCKeyboard.coalesced?.keyboardInput else { return false }
        let keys: [GCKeyCode] = [.leftShift, .rightShift, .leftAlt, .rightAlt]
        return keys.contains { (code: GCKeyCode) -> Bool in
            input.button(forKeyCode: code)?.isPressed ?? false
        }
    }
}
#endif
