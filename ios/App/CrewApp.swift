import SwiftUI
import CrewKit

@main
struct CrewApp: App {
    @State private var model: CrewModel = CrewModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
        }
    }
}

struct RootView: View {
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
            .onChange(of: scenePhase) { _, phase in
                model.scenePhaseChanged(active: phase == .active)
            }
    }
}
