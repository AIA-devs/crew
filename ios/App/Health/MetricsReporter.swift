import Foundation
import MetricKit
import CrewKit

final class MetricsReporter: NSObject, MXMetricManagerSubscriber, @unchecked Sendable {
    static let shared: MetricsReporter = MetricsReporter()
    private var started: Bool = false

    func start() {
        guard !started else { return }
        started = true
        MXMetricManager.shared.add(self)
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads.prefix(5) {
            let window: String = "\(payload.timeStampBegin.formatted(.iso8601)) – \(payload.timeStampEnd.formatted(.iso8601))"
            for crash in (payload.crashDiagnostics ?? []).prefix(3) {
                AppHealth.shared.log("metrickit-crash", crashText(crash, window: window))
            }
            for hang in (payload.hangDiagnostics ?? []).prefix(3) {
                AppHealth.shared.log("metrickit-hang", hangText(hang, window: window))
            }
            var others: [String] = []
            if let count = payload.cpuExceptionDiagnostics?.count, count > 0 { others.append("\(count) cpu exception(s)") }
            if let count = payload.diskWriteExceptionDiagnostics?.count, count > 0 { others.append("\(count) disk write exception(s)") }
            if let count = payload.appLaunchDiagnostics?.count, count > 0 { others.append("\(count) slow launch(es)") }
            if !others.isEmpty {
                AppHealth.shared.log("metrickit", "\(others.joined(separator: ", ")) · \(window)")
            }
        }
    }

    private func meta(_ data: MXMetaData) -> String {
        "build \(data.applicationBuildVersion) · \(data.osVersion) · \(data.platformArchitecture)"
    }

    private func crashText(_ crash: MXCrashDiagnostic, window: String) -> String {
        var head: [String] = ["crash"]
        if let signal = crash.signal { head.append(CrashMark.name(signal.int32Value)) }
        if let type = crash.exceptionType { head.append("exception type \(type)") }
        if let code = crash.exceptionCode { head.append("code \(code)") }
        if let reason = crash.terminationReason, !reason.isEmpty { head.append(reason) }
        head.append(meta(crash.metaData))
        head.append(window)
        var lines: [String] = [head.joined(separator: " · ")]
        if let reason = crash.exceptionReason {
            lines.append("exception: \(reason.exceptionName) \(reason.className): \(String(reason.composedMessage.prefix(400)))")
        }
        if let region = crash.virtualMemoryRegionInfo, !region.isEmpty {
            lines.append("memory: \(String(region.prefix(300)))")
        }
        lines.append(contentsOf: MetricStack.frames(json: crash.callStackTree.jsonRepresentation()))
        return lines.joined(separator: "\n")
    }

    private func hangText(_ hang: MXHangDiagnostic, window: String) -> String {
        let seconds: Double = hang.hangDuration.converted(to: .seconds).value
        var lines: [String] = ["hang of \(AppDiagText.duration(seconds)) · \(meta(hang.metaData)) · \(window)"]
        lines.append(contentsOf: MetricStack.frames(json: hang.callStackTree.jsonRepresentation()))
        return lines.joined(separator: "\n")
    }
}
