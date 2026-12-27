import CrewKit
import UIKit

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate {
    private(set) lazy var model: CrewModel = CrewModel()
    private(set) lazy var push: PushCenter = PushCenter(model: self.model)
    #if !targetEnvironment(macCatalyst)
    private(set) lazy var cards: CardCenter = CardCenter(model: self.model, push: self.push)
    private(set) lazy var callKit: CallKitCenter = CallKitCenter(model: self.model)
    #endif

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        AppHealth.shared.start(connection: model.connection)
        push.install()
        UINavigationBar.appearance().largeTitleTextAttributes = TitleFont.navigation
        #if !targetEnvironment(macCatalyst)
        cards.install()
        callKit.install()
        BackgroundFileUploader.shared.start()
        model.shares.handOver = { [weak self] (package: SharePackage, files: [Attachment]) async -> Bool in
            await self?.push.deliver(package, files: files) ?? false
        }
        model.shares.start()
        #endif
        return true
    }

    #if !targetEnvironment(macCatalyst)
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        if model.shares.handleEvents(identifier: identifier, completion: completionHandler) { return }
        BackgroundFileUploader.shared.handleEvents(identifier: identifier, completion: completionHandler)
    }
    #endif

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        push.registered(deviceToken: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        push.registrationFailed(error)
    }
}
