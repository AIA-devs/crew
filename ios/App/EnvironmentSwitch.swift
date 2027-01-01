import SwiftUI
import CrewKit

struct EnvironmentSwitch: View {
    @Environment(CrewModel.self) private var model

    #if targetEnvironment(macCatalyst)
    @Environment(MacRouter.self) private var router
    #endif

    var body: some View {
        let choices: [EnvironmentChoice] = model.environments
        if choices.count >= 2 {
            // A segmented row stays readable for a few names; past that it becomes a menu.
            if choices.count <= Self.segmentedLimit {
                picker(choices).pickerStyle(.segmented)
            } else {
                picker(choices).pickerStyle(.menu)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private static let segmentedLimit = 3

    private func picker(_ choices: [EnvironmentChoice]) -> some View {
        Picker("Environment", selection: selection(choices)) {
            ForEach(choices) { (choice: EnvironmentChoice) in
                Text(choice.name).tag(choice.id)
            }
        }
        .labelsHidden()
        .accessibilityLabel("Environment")
    }

    private func selection(_ choices: [EnvironmentChoice]) -> Binding<String> {
        Binding(get: {
            model.currentEnvironment?.id ?? ""
        }, set: { (id: String) in
            guard let choice = choices.first(where: { $0.id == id }) else { return }
            CrewHaptics.light()
            #if targetEnvironment(macCatalyst)
            router.beforeServerChange { model.switchEnvironment(choice) }
            #else
            model.switchEnvironment(choice)
            #endif
        })
    }
}
