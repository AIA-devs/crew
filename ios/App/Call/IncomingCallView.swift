import CrewKit
import SwiftUI
import UIKit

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
                    .padding(.top, 56)
                Text(name)
                    .font(.largeTitle.weight(.semibold))
                    .tracking(-0.76)
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .padding(.horizontal, 24)
                    .padding(.top, 6)
                Text(reason)
                    .font(.callout)
                    .foregroundStyle(Color.white.opacity(0.72))
                    .multilineTextAlignment(.center)
                    .lineLimit(4)
                    .padding(.horizontal, 40)
                    .padding(.top, 8)
                CallFigure(agentId: call.agentId, name: name, phase: .connecting, size: 220, ringing: true)
                    .padding(.top, 40)
                Spacer(minLength: 16)
                HStack {
                    Spacer()
                    CallRoundButton(systemImage: "bubble.left", label: "Message", size: 50, iconSize: 20) {
                        replying = true
                    }
                }
                .padding(.trailing, 46)
                .padding(.bottom, 30)
                HStack {
                    CallEndButton(size: 76, label: "Decline", labelFont: .subheadline) {
                        model.calls.decline(call)
                    }
                    Spacer()
                    Button {
                        model.calls.accept(call)
                    } label: {
                        VStack(spacing: 8) {
                            Image(systemName: "phone.fill")
                                .font(.system(size: 28, weight: .regular))
                                .foregroundStyle(.white)
                                .frame(width: 76, height: 76)
                                .background(CallStyle.green, in: Circle())
                            Text("Accept")
                                .font(.subheadline)
                                .foregroundStyle(Color.white.opacity(0.75))
                        }
                    }
                    .buttonStyle(PressScale(scale: 0.94))
                    .accessibilityLabel("Accept call")
                }
                .padding(.horizontal, 46)
                .padding(.bottom, 40)
            }
        }
        .ignoresSafeArea(.keyboard)
        .onAppear {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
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
            VStack(alignment: .leading, spacing: 10) {
                ForEach(presets, id: \.self) { preset in
                    Button {
                        onSend(preset)
                    } label: {
                        Text(preset)
                            .font(.subheadline)
                            .foregroundStyle(Palette.text)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Palette.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(PressScale(scale: 0.98))
                }
                HStack(alignment: .bottom, spacing: 10) {
                    TextField("Message to \(name)", text: $text, prompt: Text("Message to \(name)").foregroundStyle(Palette.text3), axis: .vertical)
                        .font(.body)
                        .foregroundStyle(Palette.text)
                        .lineLimit(1...4)
                        .focused($focused)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 7)
                        .frame(minHeight: 38)
                        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 19, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 19, style: .continuous).strokeBorder(Palette.separator, lineWidth: 1))
                    RoundIconButton(systemImage: "arrow.up", size: 38, iconSize: 17, weight: .bold, foreground: Color.white, background: Palette.accent, label: "Send and decline") {
                        onSend(text)
                    }
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .opacity(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0.45 : 1)
                }
                .padding(.top, 6)
                Spacer()
            }
            .padding(16)
            .background(Palette.canvas.ignoresSafeArea())
            .navigationTitle("Reply with a message")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .tint(Palette.accent)
    }
}
