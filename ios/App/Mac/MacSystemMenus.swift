#if targetEnvironment(macCatalyst)
import ObjectiveC
import UIKit

@MainActor
enum MacSystemMenus {
    enum Way: String {
        case included
        case removed
        case answered
    }

    static weak var router: MacRouter?

    static let way: Way = {
        #if DEBUG
        if let way = Way(rawValue: UserDefaults.standard.string(forKey: "crewFindMenu") ?? "") { return way }
        #endif
        return .included
    }()

    static func install() {
        if way == .answered {
            answer()
            return
        }
        guard #available(iOS 26, *) else { return }
        let configuration: UIMainMenuSystem.Configuration = UIMainMenuSystem.Configuration()
        configuration.findingPreference = .removed
        if way == .included {
            configuration.textFormattingPreference = .included
        }
        UIMainMenuSystem.shared.setBuildConfiguration(configuration)
    }

    private static func answer() {
        add("find:") { $0.find() }
        add("findNext:") { $0.perform(.findNext) }
        add("findPrevious:") { $0.perform(.findPrevious) }
        let selector: Selector = NSSelectorFromString("validateCommand:")
        typealias Validate = @convention(c) (AnyObject, Selector, UICommand) -> Void
        let original: IMP? = class_getMethodImplementation(UIResponder.self, selector)
        let validate: @convention(block) (AnyObject, UICommand) -> Void = { (app: AnyObject, command: UICommand) in
            if let original {
                unsafeBitCast(original, to: Validate.self)(app, selector, command)
            }
            let steps: Bool = ["findNext:", "findPrevious:"].contains(NSStringFromSelector(command.action))
            if steps, MacSystemMenus.router?.canFindNext != true {
                command.attributes.insert(.disabled)
            }
        }
        let added: Bool = class_addMethod(UIApplication.self, selector, imp_implementationWithBlock(validate), "v@:@")
        NSLog("crew find menu: validate %@", added ? "added" : "taken")
    }

    private static func add(_ name: String, _ perform: @escaping (MacRouter) -> Void) {
        let block: @convention(block) (AnyObject, AnyObject?) -> Void = { (_: AnyObject, _: AnyObject?) in
            if let router = MacSystemMenus.router {
                perform(router)
            }
        }
        let added: Bool = class_addMethod(UIApplication.self, NSSelectorFromString(name), imp_implementationWithBlock(block), "v@:@")
        NSLog("crew find menu: %@ %@", name, added ? "added" : "taken")
    }
}
#endif
