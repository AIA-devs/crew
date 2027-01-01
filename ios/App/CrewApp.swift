import SwiftUI
import UIKit
import CrewKit

@main
struct CrewApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    #if targetEnvironment(macCatalyst)
    @State private var router: MacRouter = MacRouter()
    #endif

    var body: some Scene {
        WindowGroup {
            RootView(push: delegate.push)
                .environment(delegate.model)
                #if targetEnvironment(macCatalyst)
                .environment(router)
                .modifier(MacZoomed())
                .modifier(MacWindow())
                #endif
        }
        #if targetEnvironment(macCatalyst)
        .commands {
            CrewCommands(model: delegate.model, router: router)
        }
        #endif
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
            #if !targetEnvironment(macCatalyst)
            .safeAreaInset(edge: .top, spacing: 0) { CallBar() }
            .accessibilityHidden(model.calls.coversScreen)
            .overlay {
                CallOverlay()
            }
            #endif
            .preferredColorScheme(scheme)
            .task {
                model.start()
                #if CREW_PERF
                SwitchProbe.shared.start(model: model)
                #endif
            }
            .onChange(of: scenePhase, initial: true) { _, phase in
                model.scenePhaseChanged(phase)
            }
            .onOpenURL { (url: URL) in
                if let link = CardLink(url: url) {
                    guard model.state.agent(link.agentId) != nil else { return }
                    #if CREW_PERF
                    SwitchProbe.shared.begin(link.agentId, via: "url")
                    #endif
                    model.calls.chatRequest = ChatRequest(agentId: link.agentId, questionId: link.questionId)
                    return
                }
                model.receiveShared(url)
            }
            .onChange(of: model.state.connection, initial: true) { _, status in
                AppHealth.shared.crumb("socket \(status)")
                if status == .open {
                    push.connected()
                }
            }
    }

    private var scheme: ColorScheme? {
        #if !targetEnvironment(macCatalyst)
        if model.calls.coversScreen { return .dark }
        #endif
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
