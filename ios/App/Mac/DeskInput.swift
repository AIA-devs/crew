#if targetEnvironment(macCatalyst)
import Foundation
import UIKit
import UIKit.UIGestureRecognizerSubclass

@MainActor
final class DeskInput: NSObject, UIGestureRecognizerDelegate {
    private let used: () -> Void
    private let windows: NSHashTable<UIWindow> = NSHashTable<UIWindow>.weakObjects()
    private var observers: [NSObjectProtocol] = []
    private var pointer: CGPoint?

    init(used: @escaping () -> Void) {
        self.used = used
        super.init()
    }

    func start() {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIWindow.didBecomeKeyNotification, object: nil, queue: .main) { [weak self] note in
            MainActor.assumeIsolated {
                guard let self, let window = note.object as? UIWindow else { return }
                self.attach(window)
                self.used()
            }
        })
        for name in [UITextView.textDidChangeNotification, UITextField.textDidChangeNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.used()
                }
            })
        }
        for scene in UIApplication.shared.connectedScenes {
            guard let scene = scene as? UIWindowScene else { continue }
            for window in scene.windows {
                attach(window)
            }
        }
    }

    private func attach(_ window: UIWindow) {
        guard !windows.contains(window) else { return }
        windows.add(window)
        let touch = DeskTouchWatcher { [weak self] in
            self?.used()
        }
        let hover = UIHoverGestureRecognizer(target: self, action: #selector(hovered(_:)))
        let scroll = UIPanGestureRecognizer(target: self, action: #selector(scrolled(_:)))
        scroll.allowedScrollTypesMask = .all
        for recognizer in [touch, hover, scroll] as [UIGestureRecognizer] {
            recognizer.cancelsTouchesInView = false
            recognizer.delaysTouchesBegan = false
            recognizer.delaysTouchesEnded = false
            recognizer.delegate = self
            window.addGestureRecognizer(recognizer)
        }
    }

    @objc private func hovered(_ recognizer: UIHoverGestureRecognizer) {
        let point: CGPoint = recognizer.location(in: nil)
        guard point != pointer else { return }
        pointer = point
        used()
    }

    @objc private func scrolled(_ recognizer: UIPanGestureRecognizer) {
        used()
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        true
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        !(gestureRecognizer is UIPanGestureRecognizer)
    }
}

final class DeskTouchWatcher: UIGestureRecognizer {
    private let touched: () -> Void

    init(touched: @escaping () -> Void) {
        self.touched = touched
        super.init(target: nil, action: nil)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        touched()
        state = .failed
    }
}
#endif
