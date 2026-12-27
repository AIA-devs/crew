import CrewKit
import Foundation

enum CallVoiceModel {
    static func load() -> (([Float]) -> Double)? {
        guard let url = Bundle.main.url(forResource: "SileroVAD", withExtension: "bin"), let data = try? Data(contentsOf: url), let model = SileroModel(data) else { return nil }
        return model.process
    }
}
