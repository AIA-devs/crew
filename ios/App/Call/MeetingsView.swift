import CrewKit
import SwiftUI
import UIKit

struct MeetingsEntry: View {
    @Environment(CrewModel.self) private var model
    @State private var show = false

    var body: some View {
        let calls = model.calls
        let live = calls.session != nil
        let waiting = calls.line.preparing
        Button {
            if live { calls.maximize() }
            else if waiting { calls.line.cancelMeeting() }
            else { show = true }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: live ? "waveform" : "person.3")
                Text("Meetings")
                    .font(.crew(.headline))
                Spacer(minLength: 4)
                if waiting {
                    ProgressView().controlSize(.small)
                    Text("Cancel")
                } else if live {
                    Text("Return to call")
                        .font(.crew(.subheadline))
                }
            }
            .foregroundStyle(live ? Palette.workText : Palette.tint)
            .frame(minHeight: 40)
            .contentShape(Rectangle())
        }
        .buttonStyle(DimOnPress())
        .disabled(model.serverURL == nil)
        .accessibilityLabel(waiting ? "Cancel meeting connection" : live ? "Meetings, return to call" : "Meetings")
        .sheet(isPresented: $show) {
            MeetingsView()
                .environment(model)
                .sheetSize()
        }
    }
}

private struct MeetingsView: View {
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var directory: MeetingDirectory?
    @State private var selected: [MeetingContact] = []
    @State private var editing = false
    @State private var loading = false
    @State private var problem: String?
    @State private var request: Task<Void, Never>?

    private var recent: [RecentMeeting] {
        let servers = directory?.servers ?? model.environments
        let local = model.serverURL.flatMap { FileEndpoint.httpBase(socket: $0) }
        return model.calls.line.history.recent.filter {
            $0.host == local || Environments.current(servers, socket: $0.host) != nil
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if let problem {
                    Section {
                        Text(problem)
                            .foregroundStyle(Palette.urgentText)
                        Button("Try again") { refresh() }
                    }
                }
                if loading { ProgressView("Checking birds…") }
                if let directory, !directory.unavailable.isEmpty {
                    Text("Unavailable · \(directory.unavailable.joined(separator: ", "))")
                        .foregroundStyle(Palette.text2)
                }
                if editing || recent.isEmpty {
                    picker
                } else {
                    Button("New meeting", systemImage: "plus") {
                        selected = []
                        editing = true
                    }
                    Section("Recent meetings") {
                        ForEach(recent) { meeting in
                            recentRow(meeting)
                        }
                    }
                }
            }
            .disabled(loading)
            .navigationTitle(editing ? "Choose birds" : "Meetings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(editing && !recent.isEmpty ? "Back" : "Close") {
                        if editing && !recent.isEmpty {
                            request?.cancel()
                            loading = false
                            editing = false
                        } else { dismiss() }
                    }
                }
                if editing || recent.isEmpty {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Start meeting") { dial(selected) }
                            .disabled(loading || directory?.plan(selected) == nil)
                    }
                }
            }
        }
        .onAppear { refresh() }
        .onDisappear { request?.cancel() }
        .onChange(of: model.calls.session != nil || model.calls.incoming != nil) { _, busy in
            if busy { dismiss() }
        }
    }

    private func recentRow(_ meeting: RecentMeeting) -> some View {
        let available = directory?.plan(meeting.birds) != nil
        return VStack(alignment: .leading, spacing: 8) {
            Text(meeting.birds.map(\.label).joined(separator: ", "))
                .font(.crew(.body))
            Text(meeting.date, format: .dateTime.month().day().hour().minute())
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text2)
            if !available && directory != nil {
                Text("Edit to remove unavailable birds.")
                    .font(.crew(.footnote))
            }
            HStack(spacing: 24) {
                Button("Call again", systemImage: "phone") { dial(meeting.birds) }
                    .disabled(!available)
                Button("Edit", systemImage: "pencil") {
                    selected = meeting.birds
                    editing = true
                }
            }
            .buttonStyle(.borderless)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var picker: some View {
        if let directory {
            Section {
                Text("Choose 2–\(RoomSeat.maxSeats) birds. The first bird hosts.")
                    .font(.crew(.subheadline))
                if let first = selected.first {
                    Text("\(selected.count) selected · Host: \(first.label)")
                }
            }
            let missing = selected.filter { !directory.contains($0) }
            if !missing.isEmpty {
                Section("Unavailable") {
                    ForEach(missing) { contact in
                        Button("Remove \(contact.label)", systemImage: "minus.circle") {
                            selected.removeAll { $0.id == contact.id }
                        }
                    }
                }
            }
            ForEach(directory.servers) { server in
                let contacts = directory.contacts.filter { $0.server == server.name && !missing.map(\.id).contains($0.id) }
                if !contacts.isEmpty {
                    Section(server.name) {
                        ForEach(contacts) { contact in
                            choice(contact, busy: directory.busy.contains(contact.id))
                        }
                    }
                }
            }
        }
    }

    private func choice(_ contact: MeetingContact, busy: Bool) -> some View {
        let checked = selected.contains { $0.id == contact.id }
        return Button {
            if checked { selected.removeAll { $0.id == contact.id } }
            else { selected.append(contact) }
        } label: {
            HStack {
                VStack(alignment: .leading) {
                    Text(contact.name)
                    Text(contact.id.agentId)
                        .font(.crew(.footnote))
                        .foregroundStyle(Palette.text2)
                }
                Spacer()
                if busy { Text("In a call") }
                Image(systemName: checked ? "checkmark.circle.fill" : "circle")
            }
            .contentShape(Rectangle())
        }
        .disabled(!checked && (busy || selected.count >= RoomSeat.maxSeats))
        .accessibilityLabel(contact.label + (busy ? ", in a call" : ""))
        .accessibilityAddTraits(checked ? .isSelected : [])
    }

    private func load(_ socket: URL) async throws -> MeetingDirectory {
        guard let origin = FileEndpoint.httpBase(socket: socket) else { throw URLError(.badURL) }
        let url = origin.appending(path: "api/meetings")
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.url == url else {
            throw URLError(.badServerResponse)
        }
        return try MeetingDirectory(data: data, socket: socket)
    }

    private func refresh() {
        guard let socket = model.serverURL else { return }
        loading = true
        problem = nil
        request = Task {
            do {
                let fresh = try await load(socket)
                guard !Task.isCancelled, socket == model.serverURL else { return }
                directory = fresh
            } catch {
                if !Task.isCancelled { problem = "Couldn’t load meeting contacts." }
            }
            if !Task.isCancelled { loading = false }
        }
    }

    private func dial(_ group: [MeetingContact]) {
        guard !loading, let directory, let plan = directory.plan(group) else { return }
        loading = true
        problem = nil
        request = Task {
            defer { if !Task.isCancelled { loading = false } }
            do {
                if MicPermission.current == .undetermined {
                    _ = await MicPermission.request()
                    guard !Task.isCancelled, model.serverURL == directory.home,
                          UIApplication.shared.applicationState != .background else { return }
                }
                let fresh = try await load(plan.socket)
                guard !Task.isCancelled, model.serverURL == directory.home else { return }
                guard let confirmed = fresh.plan(group), confirmed.socket == plan.socket,
                      model.calls.line.startMeeting(confirmed) else {
                    if fresh.home == directory.home { self.directory = fresh }
                    problem = "The group is unavailable. Check the selection and try again."
                    return
                }
                dismiss()
            } catch {
                if !Task.isCancelled { problem = "Couldn’t reach the meeting server." }
            }
        }
    }
}
