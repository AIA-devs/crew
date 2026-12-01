import CrewKit
import SwiftUI

struct IncomingCallView: View {
    let call: CallView
    @Environment(CrewModel.self) private var model
    @State private var replying: Bool = false

    private var name: String { model.agentName(call.agentId) }

    private var reason: String {
        let text = (call.reason ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? "Wants to talk" : text
    }

    var body: some View {
        ZStack {
            CallStyle.background
            VStack(spacing: 0) {
                Text("Crew call")
                    .font(.subheadline)
                    .foregroundStyle(Color.white.opacity(0.6))
                    .padding(.top, 40)
                Text(name)
                    .font(.system(size: 34, weight: .bold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .padding(.top, 6)
                Text(reason)
                    .font(.body)
                    .foregroundStyle(Color.white.opacity(0.75))
                    .multilineTextAlignment(.center)
                    .lineLimit(4)
                    .padding(.horizontal, 32)
                    .padding(.top, 6)
                CallFigure(agentId: call.agentId, name: name, phase: .connecting, size: 112)
                    .padding(.top, 24)
                Spacer(minLength: 16)
                HStack {
                    Spacer()
                    CallRoundButton(systemImage: "message", label: "Message") {
                        replying = true
                    }
                    .padding(.trailing, 24)
                }
                .padding(.bottom, 28)
                HStack {
                    CallEndButton(size: 76, label: "Decline") {
                        model.calls.decline(call)
                    }
                    Spacer()
                    Button {
                        model.calls.accept(call)
                    } label: {
                        VStack(spacing: 8) {
                            Image(systemName: "phone.fill")
                                .font(.system(size: 28, weight: .semibold))
                                .foregroundStyle(.white)
                                .frame(width: 76, height: 76)
                                .background(CallStyle.green, in: Circle())
                            Text("Accept")
                                .font(.footnote)
                                .foregroundStyle(Color.white.opacity(0.85))
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Accept call")
                }
                .padding(.horizontal, 44)
                .padding(.bottom, 36)
            }
        }
        .environment(\.colorScheme, .dark)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(name) is calling")
        .sheet(isPresented: $replying) {
            CallQuickReplySheet(name: name) { text in
                replying = false
                model.calls.replyWithMessage(call, text: text)
            }
            .presentationDetents([.medium])
        }
    }
}

struct CallQuickReplySheet: View {
    let name: String
    let onSend: (String) -> Void
    @State private var text: String = ""
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    private let presets: [String] = ["Can’t talk now, write to me.", "Call me in 10 minutes.", "Send it in the chat, I’ll answer."]

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(presets, id: \.self) { preset in
                    Button(preset) {
                        onSend(preset)
                    }
                    .buttonStyle(.bordered)
                }
                HStack(alignment: .bottom, spacing: 8) {
                    TextField("Message to \(name)", text: $text, axis: .vertical)
                        .lineLimit(1...4)
                        .focused($focused)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    Button {
                        onSend(text)
                    } label: {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 32))
                    }
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityLabel("Send and decline")
                }
                Spacer()
            }
            .padding(16)
            .navigationTitle("Reply with a message")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
    }
}
