#if DEBUG
import Foundation

enum HealthTestHooks {
    static func arm() {
        let defaults: UserDefaults = UserDefaults.standard
        let after: Double = defaults.double(forKey: "crewDiagAfter")
        let delay: Double = after > 0 ? after : 4
        let hang: Double = defaults.double(forKey: "crewDiagHang")
        if hang > 0 {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                crewDiagTestSpin(hang)
            }
        }
        if defaults.bool(forKey: "crewDiagCrash") {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                crewDiagTestCrash()
            }
        }
        if defaults.bool(forKey: "crewDiagException") {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                crewDiagTestException()
            }
        }
    }
}

@inline(never)
func crewDiagTestSpin(_ seconds: Double) {
    let end: Double = ProcessInfo.processInfo.systemUptime + seconds
    var value: UInt64 = 1
    while ProcessInfo.processInfo.systemUptime < end {
        value = value &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
    }
    if value == 42 {
        NSLog("crew diag spin %llu", value)
    }
}

@inline(never)
func crewDiagTestCrash() {
    fatalError("crew diag test crash")
}

@inline(never)
func crewDiagTestException() {
    NSException(name: .invalidArgumentException, reason: "crew diag test exception", userInfo: nil).raise()
}
#endif
