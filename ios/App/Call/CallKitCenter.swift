#if !targetEnvironment(macCatalyst)
import AVFoundation
@preconcurrency import CallKit
import CrewKit
import Foundation
@preconcurrency import PushKit
import UIKit

@MainActor
final class CallKitCenter: NSObject, CallSystem, PKPushRegistryDelegate, CXProviderDelegate {
    private let model: CrewModel
    private let provider: CXProvider
    private let controller: CXCallController = CXCallController(queue: .main)
    private var registry: PKPushRegistry?
    private var book: SystemCallBook = SystemCallBook()
    private var audioActive: Bool = false
    private var holding: Bool = false
    private var holdTask: Task<Void, Never>?
    private var releaseTask: Task<Void, Never>?
    private var timer: Task<Void, Never>?
    private var assertion: BackgroundAssertion?

    init(model: CrewModel) {
        self.model = model
        provider = CXProvider(configuration: CallKitCenter.configuration())
        super.init()
    }

    static func configuration() -> CXProviderConfiguration {
        let configuration = CXProviderConfiguration()
        configuration.supportsVideo = false
        configuration.maximumCallGroups = 2
        configuration.maximumCallsPerCallGroup = 1
        configuration.supportedHandleTypes = [.generic]
        configuration.includesCallsInRecents = false
        return configuration
    }

    func install() {
        provider.setDelegate(self, queue: nil)
        model.calls.system = self
        let registry = PKPushRegistry(queue: .main)
        registry.delegate = self
        registry.desiredPushTypes = [.voIP]
        self.registry = registry
    }

    nonisolated func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        guard type == .voIP else { return }
        let token: String = PushToken.hex(pushCredentials.token)
        Task { @MainActor in
            let connection = self.model.connection
            await connection.setVoIPToken(token)
        }
    }

    nonisolated func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        Task { @MainActor in
            self.diag("voip-token-invalidated", "type=\(type.rawValue)")
        }
    }

    nonisolated func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
        let parsed: VoIPPayload? = VoIPPayload(dictionary: payload.dictionaryPayload)
        MainActor.assumeIsolated {
            self.incoming(parsed, completion: completion)
        }
    }

    private func incoming(_ payload: VoIPPayload?, completion: @escaping () -> Void) {
        let update = CXCallUpdate()
        update.hasVideo = false
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        guard let payload else {
            let uuid = UUID()
            update.localizedCallerName = "Crew"
            diag("voip-push", "no callId app=\(AudioDiag.appState)")
            provider.reportNewIncomingCall(with: uuid, update: update) { _ in
                Task { @MainActor in
                    self.provider.reportCall(with: uuid, endedAt: nil, reason: .failed)
                    completion()
                }
            }
            return
        }
        update.remoteHandle = CXHandle(type: .generic, value: payload.agentId.isEmpty ? payload.callId : payload.agentId)
        update.localizedCallerName = payload.agentName
        let known: SystemCall? = book.call(payload.callId)
        if known == nil, let skipped = handledInApp(payload.callId) {
            let uuid = UUID()
            diag("voip-push", "call=\(payload.callId) app=\(AudioDiag.appState) skipped=\(skipped)", agentId: payload.agentId)
            provider.reportNewIncomingCall(with: uuid, update: update) { _ in
                Task { @MainActor in
                    self.provider.reportCall(with: uuid, endedAt: nil, reason: skipped == "this call" ? .answeredElsewhere : .remoteEnded)
                    completion()
                }
            }
            return
        }
        let call: SystemCall = book.report(callId: payload.callId, agentId: payload.agentId, uuid: known?.uuid ?? UUID(), now: Date())
        diag("voip-push", "call=\(payload.callId) app=\(AudioDiag.appState) again=\(known != nil)", agentId: payload.agentId)
        hold()
        provider.reportNewIncomingCall(with: call.uuid, update: update) { error in
            let code: Int? = (error as NSError?)?.code
            Task { @MainActor in
                self.reported(call, code: code)
                completion()
            }
        }
        model.calls.systemChanged()
    }

    private func handledInApp(_ callId: String) -> String? {
        if model.calls.isDeclined(callId) { return "declined" }
        guard let session = model.calls.session else { return nil }
        if session.callId == callId { return "this call" }
        return book.call(of: session)?.answered == true ? nil : "in-app call"
    }

    private func reported(_ call: SystemCall, code: Int?) {
        guard let code else {
            callsChanged()
            return
        }
        guard code != CXErrorCodeIncomingCallError.Code.callUUIDAlreadyExists.rawValue else { return }
        if book.call(call.callId)?.uuid == call.uuid {
            book.remove(uuid: call.uuid)
        }
        diag("callkit-report-failed", "call=\(call.callId) code=\(code) \(CallKitCenter.reportError(code))", agentId: call.agentId)
        model.calls.systemChanged()
        callsChanged()
    }

    static func reportError(_ code: Int) -> String {
        switch code {
        case CXErrorCodeIncomingCallError.Code.unentitled.rawValue: return "unentitled"
        case CXErrorCodeIncomingCallError.Code.filteredByDoNotDisturb.rawValue: return "do-not-disturb"
        case CXErrorCodeIncomingCallError.Code.filteredByBlockList.rawValue: return "block-list"
        default: return "unknown"
        }
    }

    nonisolated func providerDidReset(_ provider: CXProvider) {
        MainActor.assumeIsolated {
            self.audioActive = false
            for call in self.book.removeAll() where call.answered {
                self.model.calls.systemEnded(callId: call.callId)
            }
            self.diag("callkit-reset", "")
            self.callsChanged()
        }
    }

    nonisolated func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        MainActor.assumeIsolated {
            self.answer(action)
        }
    }

    nonisolated func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        MainActor.assumeIsolated {
            self.end(action)
        }
    }

    nonisolated func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        MainActor.assumeIsolated {
            guard let call = self.book.call(uuid: action.callUUID), call.answered else {
                action.fail()
                return
            }
            self.model.calls.systemMuted(action.isMuted)
            action.fulfill()
        }
    }

    nonisolated func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        MainActor.assumeIsolated {
            self.audioActive = true
            self.model.calls.systemAudioActivated()
        }
    }

    nonisolated func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        MainActor.assumeIsolated {
            self.audioActive = false
        }
    }

    private func answer(_ action: CXAnswerCallAction) {
        guard let call = book.answer(uuid: action.callUUID) else {
            action.fail()
            return
        }
        let note: String? = AudioSession.prepareCall()
        diag("callkit-answer", "call=\(call.callId) app=\(AudioDiag.appState)\(note.map { " category \($0)" } ?? "")", agentId: call.agentId)
        action.fulfill()
        model.calls.systemAnswered(callId: call.callId, agentId: call.agentId)
        callsChanged()
    }

    private func end(_ action: CXEndCallAction) {
        guard let call = book.remove(uuid: action.callUUID) else {
            action.fulfill()
            return
        }
        diag("callkit-end", "call=\(call.callId) answered=\(call.answered)", agentId: call.agentId)
        if call.answered {
            model.calls.systemEnded(callId: call.callId)
        } else {
            model.calls.systemDeclined(callId: call.callId)
        }
        action.fulfill()
        callsChanged()
    }

    func rings(_ callId: String) -> Bool {
        book.rings(callId)
    }

    func requestAnswer(_ callId: String) -> Bool {
        guard let call = book.call(callId), !call.answered else { return false }
        request(CXAnswerCallAction(call: call.uuid), name: "answer") { [weak self] in
            guard let self, self.book.call(callId)?.answered == false, let removed = self.book.remove(uuid: call.uuid) else { return }
            self.provider.reportCall(with: removed.uuid, endedAt: nil, reason: .answeredElsewhere)
            self.model.calls.systemAnswered(callId: removed.callId, agentId: removed.agentId)
        }
        return true
    }

    func requestEnd(_ callId: String) -> Bool {
        guard let call = book.call(callId) else { return false }
        request(CXEndCallAction(call: call.uuid), name: "end") { [weak self] in
            guard let self, let removed = self.book.remove(uuid: call.uuid) else { return }
            self.provider.reportCall(with: removed.uuid, endedAt: nil, reason: .remoteEnded)
            if removed.answered {
                self.model.calls.systemEnded(callId: removed.callId)
            } else {
                self.model.calls.systemDeclined(callId: removed.callId)
            }
            self.callsChanged()
        }
        return true
    }

    func requestMute(_ callId: String, muted: Bool) -> Bool {
        guard let call = book.call(callId), call.answered else { return false }
        request(CXSetMutedCallAction(call: call.uuid, muted: muted), name: "mute") { [weak self] in
            self?.model.calls.systemMuted(muted)
        }
        return true
    }

    func audioReady(for callId: String) -> Bool {
        guard let call = book.call(callId), call.answered else { return true }
        return audioActive
    }

    func callsChanged() {
        guard !book.isEmpty || holding else { return }
        if let moved = book.follow(model.calls.session) {
            renamed(moved)
        }
        let ended = book.sync(known: model.calls.knownCalls, session: model.calls.session, now: Date())
        for entry in ended {
            provider.reportCall(with: entry.call.uuid, endedAt: nil, reason: CallKitCenter.reason(entry.end))
            diag("callkit-ended", "call=\(entry.call.callId) reason=\(entry.end.rawValue) answered=\(entry.call.answered)", agentId: entry.call.agentId)
        }
        if book.isEmpty {
            releaseWhenIdle()
        }
    }

    private func renamed(_ call: SystemCall) {
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: call.agentId.isEmpty ? call.callId : call.agentId)
        update.localizedCallerName = model.calls.session.map { model.callName($0) } ?? model.agentName(call.agentId)
        provider.reportCall(with: call.uuid, updated: update)
        diag("callkit-moved", "call=\(call.callId)", agentId: call.agentId)
    }

    static func reason(_ end: SystemCallEnd) -> CXCallEndedReason {
        switch end {
        case .failed: return .failed
        case .remoteEnded: return .remoteEnded
        case .unanswered: return .unanswered
        case .answeredElsewhere: return .answeredElsewhere
        case .declinedElsewhere: return .declinedElsewhere
        }
    }

    private func request(_ action: CXAction, name: String, fallback: @escaping @MainActor () -> Void) {
        controller.request(CXTransaction(action: action)) { error in
            guard let error else { return }
            let code: Int = (error as NSError).code
            Task { @MainActor in
                self.diag("callkit-request-failed", "\(name) code=\(code)")
                fallback()
            }
        }
    }

    private func hold() {
        releaseTask?.cancel()
        releaseTask = nil
        startTimer()
        guard !holding else { return }
        holding = true
        assertion = BackgroundAssertion(name: "crew-ring")
        let model = self.model
        model.start(visible: UIApplication.shared.applicationState == .active)
        holdTask = Task {
            await model.beginNotificationWork()
            await model.connection.reconnectNow()
        }
    }

    private func releaseWhenIdle() {
        stopTimer()
        guard holding, releaseTask == nil else { return }
        releaseTask = Task { [weak self] in
            for _ in 0..<15 {
                guard let self, !Task.isCancelled, self.model.calls.hasPendingDeclines else { break }
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            guard let self, !Task.isCancelled, self.book.isEmpty else { return }
            await self.holdTask?.value
            guard !Task.isCancelled, self.book.isEmpty else { return }
            self.holding = false
            self.holdTask = nil
            self.releaseTask = nil
            self.model.endNotificationWork(inBackground: UIApplication.shared.applicationState == .background)
            self.assertion?.end()
            self.assertion = nil
        }
    }

    private func startTimer() {
        guard timer == nil else { return }
        timer = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard let self, !Task.isCancelled else { return }
                self.callsChanged()
            }
        }
    }

    private func stopTimer() {
        timer?.cancel()
        timer = nil
    }

    private func diag(_ event: String, _ detail: String, agentId: String? = nil) {
        let connection = model.connection
        Task { await connection.diag(event: event, detail: detail, agentId: agentId) }
    }
}
#endif
