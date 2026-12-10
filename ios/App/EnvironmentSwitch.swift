import SwiftUI
import CrewKit

struct EnvironmentSwitch: View {
    @Environment(CrewModel.self) private var model

    var body: some View {
        let choices: [EnvironmentChoice] = model.environments
        if choices.count >= 2 {
            Picker("Environment", selection: selection(choices)) {
                ForEach(choices) { (choice: EnvironmentChoice) in
                    Text(choice.name).tag(choice.id)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .accessibilityLabel("Environment")
        }
    }

    private func selection(_ choices: [EnvironmentChoice]) -> Binding<String> {
        Binding(get: {
            model.currentEnvironment?.id ?? ""
        }, set: { (id: String) in
            guard let choice = choices.first(where: { $0.id == id }) else { return }
            CrewHaptics.light()
            model.switchEnvironment(choice)
        })
    }
}
