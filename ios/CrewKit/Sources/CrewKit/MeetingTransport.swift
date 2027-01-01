import Foundation
import Observation

@MainActor
@Observable
final class MeetingTransport {
    let socket: URL
    let connection: CrewConnection
    private(set) var outbox: [OutboxItem] = []
    private(set) var controls = Set<ClientFrame>()
    @ObservationIgnored var onEvent: ((CrewEvent) -> Void)?
    @ObservationIgnored var onDrained: (() -> Void)?
    @ObservationIgnored private var reader: Task<Void, Never>?
    @ObservationIgnored private var writer: Task<Void, Never>?
    @ObservationIgnored private var open = false
    @ObservationIgnored private var sending = Set<ClientFrame>()
    @ObservationIgnored private var lateStarts: [String: Date] = [:]
    @ObservationIgnored private var expiry: Task<Void, Never>?
    @ObservationIgnored private var retired = false
    @ObservationIgnored private var queued = 0

    private typealias Write = @MainActor @Sendable (CrewConnection) async -> Void
    @ObservationIgnored private let writes: AsyncStream<Write>.Continuation

    init(socket: URL, factory: CrewConnection.TransportFactory?) {
        self.socket = socket
        let connection = CrewConnection(url: socket, factory: factory)
        self.connection = connection
        let (stream, sink) = AsyncStream.makeStream(of: Write.self)
        writes = sink
        writer = Task { [weak self] in
            for await write in stream {
                await write(connection)
                guard let self else { return }
                self.queued -= 1
                self.checkDrained()
            }
        }
        reader = Task { [weak self] in
            for await event in connection.events {
                guard let self else { return }
                if case .changed(let snapshot) = event {
                    if self.outbox != snapshot.outbox { self.outbox = snapshot.outbox }
                    let opened = !self.open && snapshot.state.connection == .open
                    self.open = snapshot.state.connection == .open
                    if opened { self.flushControls() }
                    self.checkDrained()
                }
                if case .frame(.ack(let clientId, let id, let error)) = event,
                   let deadline = self.lateStarts.removeValue(forKey: clientId) {
                    if deadline > Date(), error == nil, let id, !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        self.send(.callEnd(callId: id))
                    }
                    self.checkDrained()
                }
                self.onEvent?(event)
            }
        }
    }

    deinit {
        writes.finish()
        reader?.cancel()
        writer?.cancel()
        expiry?.cancel()
        let connection = connection
        Task { await connection.stop() }
    }

    private func enqueue(_ write: @escaping Write) {
        queued += 1
        writes.yield(write)
    }

    func start() {
        enqueue { await $0.start() }
    }

    func send(_ frame: ClientFrame, binary: Data? = nil) {
        switch frame {
        case .callEnd, .callDecline:
            controls.insert(frame)
            flushControls()
        default:
            enqueue { _ = await $0.sendCallFrame(frame, binary: binary) }
        }
    }

    private func flushControls() {
        guard open else { return }
        for frame in controls where sending.insert(frame).inserted {
            enqueue { [weak self] connection in
                let sent = await connection.sendFinalCallFrame(frame)
                guard let self else { return }
                self.sending.remove(frame)
                if sent { self.controls.remove(frame) }
                else if self.open { self.flushControls() }
            }
        }
    }

    func text(agentId: String, text: String) {
        enqueue { _ = await $0.sendText(agentId: agentId, text: text) }
    }

    func voice(agentId: String, mime: String, data: Data, questionId: String?, replyTo: Int?) {
        enqueue { _ = await $0.sendVoice(agentId: agentId, mime: mime, data: data, questionId: questionId, replyTo: replyTo) }
    }

    func retry(_ clientId: String) {
        enqueue { await $0.retry(clientId: clientId) }
    }

    func discard(_ clientId: String) {
        enqueue { await $0.discard(clientId: clientId) }
    }

    func awaitAbandonedStarts(_ starts: [String: Date]) {
        lateStarts = starts.filter { $0.value > Date() }
        guard let last = lateStarts.values.max() else { return }
        expiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(0, last.timeIntervalSinceNow)))
            guard !Task.isCancelled else { return }
            self?.lateStarts.removeAll()
            self?.checkDrained()
        }
    }

    func retire() {
        onEvent = nil
        retired = true
        enqueue { connection in
            await connection.resume()
            await connection.drainCallWrites()
        }
    }

    private func checkDrained() {
        guard retired, queued == 0, controls.isEmpty, lateStarts.isEmpty, outbox.isEmpty else { return }
        Task { [weak self] in
            guard let self, await self.connection.outbox.items.isEmpty,
                  self.queued == 0, self.controls.isEmpty, self.retired else { return }
            self.retired = false
            self.onDrained?()
        }
    }
}
