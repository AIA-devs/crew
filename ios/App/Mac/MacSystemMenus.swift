#if targetEnvironment(macCatalyst)
import UIKit

@MainActor
enum MacSystemMenus {
    enum Way: String {
        case together
        case alone
        case removed
        case untouched

        var texts: Bool { self == .together || self == .alone }
        var removesFind: Bool { self == .together || self == .removed }
    }

    static let way: Way = {
        #if DEBUG
        if let way = Way(rawValue: UserDefaults.standard.string(forKey: "crewFindMenu") ?? "") { return way }
        #endif
        return .together
    }()

    static func install() {
        guard way.removesFind, #available(iOS 26, *) else { return }
        let configuration: UIMainMenuSystem.Configuration = UIMainMenuSystem.Configuration()
        configuration.findingPreference = .removed
        UIMainMenuSystem.shared.setBuildConfiguration(configuration)
    }
}
#endif
