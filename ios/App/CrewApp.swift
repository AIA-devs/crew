import SwiftUI
import UIKit
import CrewKit

@main
struct CrewApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    var body: some Scene {
        WindowGroup {
            RootView(push: delegate.push)
                .environment(delegate.model)
        }
    }
}

struct RootView: View {
    let push: PushCenter
    @Environment(CrewModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(CrewTheme.key) private var theme: String = CrewTheme.system.rawValue

    var body: some View {
        AgentListView()
            .font(.body)
            .foregroundStyle(Palette.text)
            .tint(Palette.accent)
            .overlay {
                CallOverlay()
            }
            .fullScreenCover(item: recapBinding) { (playback: RecapPlayback) in
                RecapViewer(playback: playback)
                    .environment(model)
            }
            .preferredColorScheme(scheme)
            .task {
                model.start()
            }
            .onChange(of: scenePhase, initial: true) { _, phase in
                model.scenePhaseChanged(phase)
            }
            .onOpenURL { (url: URL) in
                if let link = CardLink(url: url) {
                    guard model.state.agent(link.agentId) != nil else { return }
                    model.calls.chatRequest = ChatRequest(agentId: link.agentId, questionId: link.questionId)
                    return
                }
                model.receiveShared(url)
            }
            .onChange(of: model.state.connection, initial: true) { _, status in
                if status == .open {
                    push.connected()
                }
            }
    }

    private var recapBinding: Binding<RecapPlayback?> {
        Binding(get: {
            model.recap
        }, set: { (next: RecapPlayback?) in
            if next == nil {
                model.closeRecap()
            }
        })
    }

    private var scheme: ColorScheme? {
        if model.calls.coversScreen { return .dark }
        return (CrewTheme(rawValue: theme) ?? .system).scheme
    }
}

struct SwipeBackEnabler: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> SwipeBackController {
        SwipeBackController()
    }

    func updateUIViewController(_ controller: SwipeBackController, context: Context) {
        controller.attach()
    }
}

final class SwipeBackController: UIViewController, UIGestureRecognizerDelegate {
    override func didMove(toParent parent: UIViewController?) {
        super.didMove(toParent: parent)
        attach()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        attach()
    }

    func attach() {
        guard let pop = navigationController?.interactivePopGestureRecognizer else { return }
        if pop.delegate !== self {
            pop.delegate = self
        }
        pop.isEnabled = true
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        (navigationController?.viewControllers.count ?? 0) > 1
    }
}
