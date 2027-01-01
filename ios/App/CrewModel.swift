import Foundation
import Observation
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import CrewKit

@MainActor
@Observable
final class CrewModel {
    static let urlKey = "crew.serverURL"
    static let deviceKey = "crew.deviceId"
    static let environmentsKey = "crew.environments"

    private(set) var state: CrewState = CrewState()
    private var browsingOutbox: [OutboxItem] = []
    var outbox: [OutboxItem] {
        state.visibleOutbox(chat: browsingOutbox, calls: calls.line.outbox(on: serverURL))
    }
    private(set) var serverURL: URL?
    private(set) var environments: [EnvironmentChoice] = []
    private(set) var openAgentId: String?
    private(set) var isForeground: Bool = true
    private var requestingCallPermission = false
    private(set) var replyTargets: ReplyTargets = ReplyTargets()
    var questionRequest: CardLink?
    var composeOnOpen: String?
    private(set) var sharedFiles: [SharedFile] = []

    let connection: CrewConnection
    let calls: CallController
    let uploads: AttachmentUploads = AttachmentUploads(uploader: CrewModel.uploader(), socketURL: {
        ServerAddress.parse(UserDefaults.standard.string(forKey: CrewModel.urlKey) ?? "")
    })
    @ObservationIgnored private var eventsTask: Task<Void, Never>?
    @ObservationIgnored private var started: Bool = false
    @ObservationIgnored private var drafts: ComposerDrafts = ComposerDrafts()
    @ObservationIgnored private let draftStore: DraftStore?
    @ObservationIgnored private var savedDrafts: SavedDrafts = SavedDrafts()
    @ObservationIgnored private var sending: [PendingSend] = []
    @ObservationIgnored private var draftTask: Task<Void, Never>?
    @ObservationIgnored private var terminateObserver: NSObjectProtocol?
    @ObservationIgnored private var seenOutbox: SeenOutbox = SeenOutbox()
    @ObservationIgnored private var cachedState: CrewState?
    @ObservationIgnored private var saveTask: Task<Void, Never>?
    @ObservationIgnored private var environmentsTask: Task<Void, Never>?
    @ObservationIgnored private var callChat: ChatRequest?
    @ObservationIgnored private var serverChanges = 0
    @ObservationIgnored private var serverTask: Task<Void, Never>?
    @ObservationIgnored private var lifecycle: SocketLifecycle = SocketLifecycle()
    @ObservationIgnored private var parkTask: Task<Void, Never>?
    @ObservationIgnored private var cardSweep: CardSweep = CardSweep()
    @ObservationIgnored var onCardsIdle: (() -> Void)?
    private let snapshots: SnapshotStore?
    #if targetEnvironment(macCatalyst)
    let desk: DeskSession = DeskSession()
    #else
    let shares: ShareOutbox = ShareOutbox()
    @ObservationIgnored private var shareContext: ShareContext?
    #endif

    init() {
        AttachmentStaging.clear()
        let store: SnapshotStore? = SnapshotStore.applicationSupport()
        snapshots = store
        let stored: String? = UserDefaults.standard.string(forKey: CrewModel.urlKey)
        let url: URL? = ServerAddress.resolve(stored: stored, cachedServer: store?.lastServer())
        if let url, ServerAddress.parse(stored ?? "") == nil {
            UserDefaults.standard.set(url.absoluteString, forKey: CrewModel.urlKey)
        }
        serverURL = url
        let initialServers = Environments.stored(UserDefaults.standard.data(forKey: CrewModel.environmentsKey))
        environments = initialServers
        let draftStore: DraftStore? = DraftStore.applicationSupport()
        self.draftStore = draftStore
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "crewDraftsReset") {
            draftStore?.save(SavedDrafts())
        }
        #endif
        let saved: SavedDrafts = draftStore?.load() ?? SavedDrafts()
        let restored: ServerDrafts = url.map { saved.drafts(for: $0.absoluteString).restorable(now: Date()) } ?? ServerDrafts()
        savedDrafts = saved
        let connection = CrewConnection(url: url ?? ServerAddress.unset, pending: restored.pending)
        self.connection = connection
        let historyKey = "crew.recentMeetings.v1"
        let history = UserDefaults.standard.data(forKey: historyKey).flatMap { try? JSONDecoder().decode(MeetingHistory.self, from: $0) }
        let line = MeetingLine(socket: url ?? ServerAddress.unset, servers: initialServers, history: history ?? MeetingHistory())
        line.onHistory = { history in
            UserDefaults.standard.set(try? JSONEncoder().encode(history), forKey: historyKey)
        }
        calls = CallController(line: line)
        if let url, let cached = store?.load(server: url.absoluteString) {
            state = cached
            cachedState = cached
            LookArt.shared.setURLs(cached.artURLs(socket: url))
        }
        restoreDrafts(restored)
        uploads.onChange = { [weak self] in
            self?.noteDraftChange()
        }
        terminateObserver = NotificationCenter.default.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] (_: Notification) in
            MainActor.assumeIsolated {
                self?.saveDrafts(wait: true)
            }
        }
        #if targetEnvironment(macCatalyst)
        lifecycle = SocketLifecycle(keepsSocket: true)
        desk.model = self
        #endif
    }

    func start(visible: Bool = true) {
        guard !started else { return }
        started = true
        if !visible { isForeground = false }
        let foreground: Bool = isForeground
        let connection = self.connection
        eventsTask = Task { [weak self] in
            for await event in connection.events {
                guard let self else { return }
                self.handle(event)
            }
        }
        #if targetEnvironment(macCatalyst)
        desk.begin(visible: foreground)
        #else
        let registration = CrewModel.deviceRegistration()
        #endif
        let cached: CrewState? = cachedState
        let hasServer: Bool = serverURL != nil
        let callConnection = calls.line.connection
        refreshEnvironments()
        Task {
            if let cached {
                await connection.restore(cached)
            }
            #if !targetEnvironment(macCatalyst)
            await connection.register(registration)
            await connection.setPresence(visible: foreground, agentId: nil)
            #endif
            if hasServer {
                await connection.start()
                await callConnection.start()
            }
        }
    }

    private func handle(_ event: CrewEvent) {
        if case .server = event { serverChanges -= 1 }
        guard serverChanges == 0 else { return }
        #if targetEnvironment(macCatalyst)
        desk.handle(event)
        #endif
        if lifecycle.inBackground {
            parkIfIdle()
        }
        switch event {
        case .changed(let snapshot):
            #if !targetEnvironment(macCatalyst)
            let opened: Bool = state.connection != .open && snapshot.state.connection == .open
            shares.note(snapshot.state)
            #endif
            state = snapshot.state
            if let request = callChat, request.socket == serverURL, state.isLive {
                callChat = nil
                if state.agent(request.agentId) != nil { calls.chatRequest = request }
            }
            let outboxChanged: Bool = snapshot.outbox != browsingOutbox
            browsingOutbox = snapshot.outbox
            LookArt.shared.setURLs(snapshot.state.artURLs(socket: serverURL))
            noteOutbox(snapshot.outbox)
            if outboxChanged {
                settleSending()
                noteDraftChange()
            }
            scheduleSave()
            #if !targetEnvironment(macCatalyst)
            if opened {
                shares.refresh()
            }
            #endif
            if cardSweep.shouldEnd(snapshot.state) {
                onCardsIdle?()
            }
        case .frame(let frame):
            cardSweep.note(frame)
            if case .message(let message) = frame, message.agentId == openAgentId, isForeground, message.role != .andrei {
                markRead(message.agentId)
            }
        case .audio, .stopAudio, .moved, .server:
            break
        }
    }

    func agentName(_ agentId: String) -> String {
        state.agent(agentId)?.name ?? agentId
    }

    func callName(_ session: CallSession) -> String {
        if let transfer = session.transfer, transfer.agentId == session.agentId, session.moving || calls.line.state.agent(session.agentId) == nil {
            return transfer.to
        }
        return callAgentName(session.agentId)
    }

    func callAgentName(_ agentId: String) -> String {
        calls.line.state.agent(agentId)?.name ?? agentId
    }

    func openChat(_ agentId: String) {
        AppHealth.shared.crumb("chat \(agentId)")
        openAgentId = agentId
        markRead(agentId)
        sendPresence()
    }

    func closeChat(_ agentId: String) {
        guard openAgentId == agentId else { return }
        openAgentId = nil
        sendPresence()
    }

    func scenePhaseChanged(_ phase: ScenePhase) {
        #if targetEnvironment(macCatalyst)
        deskPhaseChanged(phase)
        #else
        let active: Bool = phase == .active
        let background: Bool = phase == .background
        isForeground = active
        lifecycle.phaseChanged(active: active, background: background)
        if active {
            returnToForeground()
            return
        }
        saveDrafts(wait: true)
        saveSnapshot()
        if background, parkIfIdle() {
            return
        }
        sendPresence()
        #endif
    }

    func beginNotificationWork() async {
        lifecycle.notificationBegan()
        parkTask?.cancel()
        parkTask = nil
        await connection.resume()
        await calls.line.resume()
    }

    func endNotificationWork(inBackground: Bool) {
        lifecycle.notificationEnded(inBackground: inBackground)
        parkIfIdle()
    }

    private func returnToForeground() {
        parkTask?.cancel()
        parkTask = nil
        let connection = self.connection
        let agentId: String? = openAgentId
        Task {
            await connection.setPresence(visible: true, agentId: agentId)
            await connection.resume()
            await connection.reconnectNow()
            await calls.line.resume()
            await calls.line.connection.reconnectNow()
        }
        if let agentId {
            markRead(agentId)
        }
        #if !targetEnvironment(macCatalyst)
        shares.refresh()
        #endif
    }

    @discardableResult
    private func parkIfIdle() -> Bool {
        let callActive: Bool = calls.session != nil || calls.line.preparing
        let ringing: Bool = !calls.ringing.isEmpty
        guard lifecycle.shouldPark(callActive: callActive, ringing: ringing) else { return false }
        parkTask?.cancel()
        let connection = self.connection
        let assertion = BackgroundAssertion(name: "crew-park")
        parkTask = Task {
            _ = await connection.suspend(timeout: 3)
            await calls.line.suspend()
            try? await Task.sleep(nanoseconds: 500_000_000)
            assertion.end()
        }
        return true
    }

    #if targetEnvironment(macCatalyst)
    private func deskPhaseChanged(_ phase: ScenePhase) {
        isForeground = phase == .active
        desk.sceneChanged(phase)
        if phase != .active {
            saveDrafts(wait: true)
        }
        if phase == .active {
            let connection = self.connection
            Task {
                await connection.reconnectNow()
                await calls.line.connection.reconnectNow()
            }
            if let agentId = openAgentId {
                markRead(agentId)
            }
        } else if phase == .background {
            saveSnapshot()
        }
    }
    #endif

    private func sendPresence() {
        #if targetEnvironment(macCatalyst)
        desk.sendPresence()
        #else
        let connection = self.connection
        let visible: Bool = isForeground
        let agentId: String? = isForeground ? openAgentId : nil
        Task { await connection.setPresence(visible: visible, agentId: agentId) }
        #endif
    }

    func markRead(_ agentId: String) {
        let connection = self.connection
        Task { await connection.markRead(agentId: agentId) }
    }

    func send(text: String, to agentId: String, attachments: [Attachment] = []) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !attachments.isEmpty else { return }
        let reply: ReplyRef? = replyTargets.reply(for: agentId)
        let replyTo: Int? = reply?.id
        let clientId: String = ClientID.make()
        sending.append(PendingSend(clientId: clientId, agentId: agentId, text: trimmed, replyToId: replyTo, reply: reply, attachments: attachments, createdAt: Date()))
        clearReply(agentId: agentId)
        drafts.set("", for: agentId)
        saveDrafts(wait: true)
        let connection = self.connection
        Task { _ = await connection.sendText(agentId: agentId, text: trimmed, replyTo: replyTo, attachments: attachments, clientId: clientId) }
    }

    func sendVoice(agentId: String, data: Data, mime: String, questionId: String? = nil, replyTo: Int? = nil, attachments: [Attachment] = []) {
        let connection = self.connection
        Task { _ = await connection.sendVoice(agentId: agentId, mime: mime, data: data, questionId: questionId, replyTo: replyTo, attachments: attachments) }
    }

    func receiveShared(_ url: URL) {
        guard url.isFileURL else { return }
        let name: String = url.lastPathComponent
        let scoped: Bool = url.startAccessingSecurityScopedResource()
        let type: UTType? = (try? url.resourceValues(forKeys: [.contentTypeKey]))?.contentType
        let mime: String = AttachmentPreparer.mime(for: type, name: name)
        Task { @MainActor in
            let staged: URL? = await Task.detached(priority: .userInitiated) { () -> URL? in
                defer {
                    if scoped { url.stopAccessingSecurityScopedResource() }
                }
                return AttachmentStaging.take(url, name: name)
            }.value
            guard let staged else { return }
            let file = SharedFile(id: UUID().uuidString, url: staged, name: name, mime: mime, size: AttachmentUploads.fileSize(staged))
            sharedFiles.append(file)
        }
    }

    func sendShared(to agentId: String) {
        let files: [SharedFile] = sharedFiles
        sharedFiles = []
        for file in files {
            guard let id = uploads.begin(agentId: agentId, name: file.name, mime: file.mime) else {
                AttachmentStaging.remove(file.url)
                continue
            }
            if VideoFiles.isVideo(mime: file.mime, name: file.name) {
                VideoIntake.attach(id: id, staged: file.url, name: file.name, mime: file.mime, uploads: uploads)
                continue
            }
            uploads.prepared(id, file: file.url, name: file.name, mime: file.mime)
        }
    }

    func cancelShared() {
        let files: [SharedFile] = sharedFiles
        guard !files.isEmpty else { return }
        sharedFiles = []
        for file in files {
            AttachmentStaging.remove(file.url)
        }
    }

    #if !targetEnvironment(macCatalyst)
    func keepShare(_ package: SharePackage, files: [Attachment]) {
        sending.append(PendingSend(clientId: package.id, agentId: package.agentId, text: package.text, attachments: files, createdAt: package.createdAt))
        saveDrafts(wait: true)
    }

    private func saveShareContext() {
        guard let store = SharedGroup.store, let serverURL else { return }
        let theme: String = UserDefaults.standard.string(forKey: CrewTheme.key) ?? CrewTheme.system.rawValue
        guard let next = ShareContext(state: state, server: serverURL, theme: theme), next != shareContext else { return }
        shareContext = next
        Task.detached(priority: .utility) {
            store.setContext(next)
        }
    }
    #endif

    var chatOutbox: [OutboxItem] {
        #if targetEnvironment(macCatalyst)
        outbox
        #else
        shares.pending(server: serverURL) + outbox
        #endif
    }

    func shareStatus(_ clientId: String) -> String? {
        #if targetEnvironment(macCatalyst)
        nil
        #else
        shares.status(clientId, online: state.connection == .open)
        #endif
    }

    func fileURL(_ fileId: String) -> URL? {
        if ShareFileID.parse(fileId) != nil {
            #if targetEnvironment(macCatalyst)
            return nil
            #else
            return shares.fileURL(fileId)
            #endif
        }
        guard let serverURL else { return nil }
        return FileEndpoint.download(socket: serverURL, fileId: fileId)
    }

    func posterURL(_ fileId: String) -> URL? {
        guard let serverURL, ShareFileID.parse(fileId) == nil else { return nil }
        return FileEndpoint.poster(socket: serverURL, fileId: fileId)
    }

    nonisolated static func uploader() -> any FileUploading {
        #if targetEnvironment(macCatalyst)
        URLSessionFileUploader()
        #else
        BackgroundFileUploader.shared
        #endif
    }

    var webURL: URL? {
        serverURL.flatMap { FileEndpoint.httpBase(socket: $0) }
    }

    func answer(agentId: String, questionId: String, value: String) {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let connection = self.connection
        Task { _ = await connection.answer(agentId: agentId, questionId: questionId, value: trimmed) }
    }

    func answerSecret(agentId: String, messageId: Int, save: Bool, secret: String) async -> SecretResult {
        await connection.answerSecret(agentId: agentId, messageId: messageId, save: save, secret: secret)
    }

    func setReply(_ message: Message) {
        var next = replyTargets
        guard next.set(message) else { return }
        replyTargets = next
        noteDraftChange()
    }

    func clearReply(agentId: String) {
        guard replyTargets.reply(for: agentId) != nil else { return }
        var next = replyTargets
        next.clear(agentId: agentId)
        replyTargets = next
        noteDraftChange()
    }

    func draft(for agentId: String) -> String {
        drafts.text(for: agentId)
    }

    func setDraft(_ text: String, for agentId: String) {
        guard drafts.text(for: agentId) != text else { return }
        drafts.set(text, for: agentId)
        noteDraftChange()
    }

    private func restoreDrafts(_ restored: ServerDrafts) {
        drafts = ComposerDrafts(restored.chats)
        var targets: ReplyTargets = replyTargets
        targets.clearAll()
        for (agentId, chat) in restored.chats {
            if let reply = chat.reply {
                targets.restore(reply, agentId: agentId)
            }
        }
        replyTargets = targets
        uploads.removeAll()
        uploads.restore(restored.chats)
        sending = []
        var pending: Outbox = Outbox()
        pending.restore(restored.pending)
        browsingOutbox = pending.items
        _ = seenOutbox.fresh(pending.items)
    }

    private func noteDraftChange() {
        guard draftTask == nil, draftStore != nil else { return }
        draftTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 500_000_000)
            guard let self, !Task.isCancelled else { return }
            self.draftTask = nil
            self.saveDrafts(wait: false)
        }
    }

    private func saveDrafts(wait: Bool) {
        draftTask?.cancel()
        draftTask = nil
        guard let draftStore, let server = serverURL?.absoluteString else { return }
        let current: ServerDrafts = ServerDrafts.collect(texts: drafts, replies: replyTargets, uploads: uploads.drafts, outbox: browsingOutbox, sending: sending)
        if current == savedDrafts.drafts(for: server) && !wait { return }
        savedDrafts.set(current, for: server)
        if wait {
            draftStore.save(savedDrafts)
        } else {
            draftStore.saveLater(savedDrafts)
        }
    }

    private func settleSending() {
        guard !sending.isEmpty else { return }
        let known: Set<String> = Set(browsingOutbox.map(\.clientId))
        sending.removeAll { (send: PendingSend) -> Bool in
            known.contains(send.clientId) || state.messages(for: send.agentId).contains { $0.clientId == send.clientId }
        }
    }

    private func noteOutbox(_ items: [OutboxItem]) {
        let fresh: [OutboxItem] = seenOutbox.fresh(items)
        guard !fresh.isEmpty else { return }
        var next = replyTargets
        next.clearSent(fresh)
        if next != replyTargets {
            replyTargets = next
        }
    }

    private func scheduleSave() {
        guard saveTask == nil, snapshots != nil, state.ready else { return }
        saveTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            guard let self, !Task.isCancelled else { return }
            self.saveTask = nil
            self.saveSnapshot()
        }
    }

    private func saveSnapshot() {
        saveTask?.cancel()
        saveTask = nil
        guard let store = snapshots, state.ready, let server = serverURL?.absoluteString else { return }
        let current: CrewState = state
        Task.detached(priority: .utility) {
            try? store.save(current, server: server)
        }
        #if !targetEnvironment(macCatalyst)
        saveShareContext()
        #endif
    }

    func retry(_ clientId: String) {
        #if !targetEnvironment(macCatalyst)
        if shares.holds(clientId) {
            shares.retry(clientId)
            return
        }
        #endif
        if calls.line.retry(clientId: clientId, on: serverURL) { return }
        let connection = self.connection
        Task { await connection.retry(clientId: clientId) }
    }

    func discard(_ clientId: String) {
        #if !targetEnvironment(macCatalyst)
        if shares.holds(clientId) {
            shares.delete(clientId)
            return
        }
        #endif
        if calls.line.discard(clientId: clientId, on: serverURL) { return }
        let connection = self.connection
        Task { await connection.discard(clientId: clientId) }
    }

    func setSpeechRate(_ rate: Double) async -> Bool {
        await connection.setSpeechRate(rate)
    }

    func setVoice(_ voiceId: String, agentId: String) async -> Bool {
        await connection.setVoice(agentId: agentId, voiceId: voiceId)
    }

    func setPinned(_ pinned: Bool, agentId: String) {
        let connection = self.connection
        Task { await connection.setPinned(agentId: agentId, pinned: pinned) }
    }

    func setProfile(agentId: String, alias: String?, persona: String?) {
        let connection = self.connection
        Task { await connection.setProfile(agentId: agentId, alias: alias, persona: persona) }
    }

    func removeAgendaItem(agentId: String, itemId: String) {
        let connection = self.connection
        Task { await connection.removeAgendaItem(agentId: agentId, itemId: itemId) }
    }

    func cancelSchedule(agentId: String, itemId: String) {
        let connection = self.connection
        Task { await connection.cancelSchedule(agentId: agentId, itemId: itemId) }
    }

    func setSleep(_ on: Bool) {
        let connection = self.connection
        Task { await connection.setSleep(on) }
    }

    func addTodo(_ title: String) async -> Bool {
        await connection.addTodo(title: title)
    }

    func setTodo(id: String, done: Bool? = nil, title: String? = nil) {
        let connection = self.connection
        Task { await connection.setTodo(id: id, done: done, title: title) }
    }

    func removeTodo(id: String) {
        let connection = self.connection
        Task { await connection.removeTodo(id: id) }
    }

    func call(agentId: String) {
        guard canCall(agentId: agentId) else { return }
        if let session = calls.session, session.agentId == agentId {
            calls.maximize()
            return
        }
        if let live = calls.liveCall(agentId: agentId) {
            if live.status == .ringing && live.direction == .outgoing {
                calls.accept(live, on: calls.line.socket)
                return
            }
            if live.status == .active {
                calls.rejoin(live)
                return
            }
        }
        guard MicPermission.current == .undetermined else {
            calls.start(agentId: agentId)
            return
        }
        let origin = serverURL
        let chat = openAgentId
        requestingCallPermission = true
        Task { [weak self] in
            _ = await MicPermission.request()
            guard let self else { return }
            self.requestingCallPermission = false
            guard !Task.isCancelled, self.serverURL == origin, self.openAgentId == chat || self.openAgentId == agentId,
                  UIApplication.shared.applicationState != .background, self.canCall(agentId: agentId),
                  self.calls.session == nil, self.calls.incoming == nil, self.calls.liveCall(agentId: agentId) == nil else { return }
            self.calls.start(agentId: agentId)
        }
    }

    func canCall(agentId: String) -> Bool {
        guard !requestingCallPermission, calls.line.socket == serverURL, !calls.line.preparing else { return false }
        guard let session = calls.session else { return true }
        return session.agentId == agentId
    }

    func watchMemory(_ agentId: String?) {
        let connection = self.connection
        Task { await connection.watchMemory(agentId: agentId) }
    }

    func watchTree(_ on: Bool) {
        let connection = self.connection
        Task { await connection.watchTree(on) }
    }

    func refreshInbox() {
        let connection = self.connection
        Task { await connection.refreshInbox() }
    }

    func refreshUsage() {
        let connection = self.connection
        Task { await connection.refreshUsage() }
    }

    func refreshMemory() {
        let connection = self.connection
        Task { await connection.refreshMemory() }
    }

    func fixMemory(agentId: String, itemId: String, action: MemoryFixAction, text: String? = nil) {
        let connection = self.connection
        Task { _ = await connection.fixMemory(agentId: agentId, itemId: itemId, action: action, text: text) }
    }

    func artURL(_ look: Look) -> URL? {
        guard let serverURL, let catalog = state.newAgent?.looks else { return nil }
        return ArtEndpoint.avatar(socket: serverURL, catalog: catalog, look: look)
    }

    func createAgent(_ request: NewAgentRequest) async -> AgentResult {
        await connection.createAgent(request)
    }

    func setLook(agentId: String, look: Look) async -> AgentResult {
        await connection.setLook(agentId: agentId, look: look)
    }

    func archiveAgent(agentId: String) async -> AgentResult {
        await connection.archiveAgent(agentId: agentId)
    }

    func restoreAgent(agentId: String) async -> AgentResult {
        await connection.restoreAgent(agentId: agentId)
    }

    func moveServer(to url: URL) {
        UserDefaults.standard.set(url.absoluteString, forKey: CrewModel.urlKey)
        guard url != serverURL else { return }
        saveDrafts(wait: true)
        serverURL = url
        serverChanges += 1
        state = CrewState()
        openAgentId = nil
        callChat = nil
        questionRequest = nil
        composeOnOpen = nil
        if currentEnvironment == nil { environments = [] }
        calls.browse(url, servers: environments)
        saveTask?.cancel()
        saveTask = nil
        cachedState = nil
        snapshots?.clear()
        #if !targetEnvironment(macCatalyst)
        shareContext = nil
        SharedGroup.store?.setContext(nil)
        #endif
        let restored: ServerDrafts = savedDrafts.drafts(for: url.absoluteString).restorable(now: Date())
        restoreDrafts(restored)
        let connection = self.connection
        let begin: Bool = started
        let previous = serverTask
        serverTask = Task {
            await previous?.value
            await connection.setURL(url, pending: restored.pending, forCall: true)
            if begin {
                await connection.start()
            }
        }
        refreshEnvironments()
    }

    var currentEnvironment: EnvironmentChoice? {
        Environments.current(environments, socket: serverURL)
    }

    func openCallChat(_ request: ChatRequest) {
        guard let socket = request.socket else { return }
        moveServer(to: socket)
        callChat = request
    }

    func switchEnvironment(_ choice: EnvironmentChoice) {
        guard choice.id != currentEnvironment?.id else { return }
        calls.minimize()
        moveServer(to: choice.socket)
    }

    func refreshEnvironments() {
        environmentsTask?.cancel()
        guard let serverURL, let endpoint = Environments.endpoint(socket: serverURL) else { return }
        environmentsTask = Task { [weak self] in
            var request = URLRequest(url: endpoint)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.timeoutInterval = 15
            guard let result = try? await URLSession.shared.data(for: request), !Task.isCancelled else { return }
            guard (result.1 as? HTTPURLResponse)?.statusCode == 200, let choices = Environments.decode(result.0) else { return }
            guard let self, self.serverURL == serverURL, choices != self.environments else { return }
            self.environments = choices
            self.calls.browse(serverURL, servers: choices)
            UserDefaults.standard.set(Environments.store(choices), forKey: CrewModel.environmentsKey)
        }
    }

    static func deviceRegistration() -> DeviceRegistration {
        let defaults = UserDefaults.standard
        let deviceId: String
        if let stored = defaults.string(forKey: deviceKey) {
            deviceId = stored
        } else {
            deviceId = UUID().uuidString
            defaults.set(deviceId, forKey: deviceKey)
        }
        #if DEBUG
        let env = "sandbox"
        #else
        let env = "production"
        #endif
        let bundleId: String = Bundle.main.bundleIdentifier ?? "dev.aiadevs.crew"
        let version: String? = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        return DeviceRegistration(deviceId: deviceId, env: env, bundleId: bundleId, appVersion: version)
    }
}
