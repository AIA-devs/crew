import UIKit

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate {
    private(set) lazy var model: CrewModel = CrewModel()
    private(set) lazy var push: PushCenter = PushCenter(model: self.model)

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        push.install()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        push.registered(deviceToken: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        push.registrationFailed(error)
    }
}
