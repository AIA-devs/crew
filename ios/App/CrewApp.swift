import SwiftUI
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

    var body: some View {
        AgentListView()
            .safeAreaInset(edge: .top, spacing: 0) {
                CallBar()
            }
            .overlay {
                CallOverlay()
            }
            .task {
                model.start()
            }
            .onChange(of: scenePhase, initial: true) { _, phase in
                model.scenePhaseChanged(active: phase == .active)
            }
            .onChange(of: model.state.connection, initial: true) { _, status in
                if status == .open {
                    push.connected()
                }
            }
    }
}
