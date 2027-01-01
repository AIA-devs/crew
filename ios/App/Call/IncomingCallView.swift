import CrewKit
import SwiftUI
import UIKit

struct IncomingCallView: View {
    let call: CallView
    let origin: URL
    @Environment(CrewModel.self) private var model
    @State private var replying: Bool = false
    @ScaledMetric(relativeTo: .subheadline) private var markHeight: CGFloat = 11

    private var name: String { model.callAgentName(call.agentId) }

    var body: some View {
        ZStack {
            CallStageBackground()
            VStack(spacing: 0) {
                header
                CallFigureView(agentId: call.agentId, name: name, phase: .connecting, variant: .ring, look: model.calls.line.state.agent(call.agentId)?.look)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .padding(.vertical, 12)
                    .accessibilityHidden(true)
                buttons
                    .padding(.horizontal, 24)
                    .padding(.bottom, 24)
            }
        }
        .environment(\.colorScheme, .dark)
        .ignoresSafeArea(.keyboard)
        .onAppear {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        .accessibilityElement(children: .contain)
        #if !targetEnvironment(macCatalyst)
        .accessibilityAddTraits(.isModal)
        #endif
        .sheet(isPresented: $replying) {
            CallQuickReplySheet(name: name) { text in
                replying = false
                CallHaptics.end()
                model.calls.replyWithMessage(call, text: text, on: origin)
            }
            .presentationDetents([.medium, .large])
            .sheetSize(.compact)
        }
    }

    private var header: some View {
        VStack(spacing: 6) {
            HStack(spacing: 8) {
                CrewLogoView(height: markHeight)
                Text("call")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Palette.text2)
            }
            Text(name)
                .textRole(.largeTitle)
                .foregroundStyle(Palette.text)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                .accessibilityAddTraits(.isHeader)
            Text(CallReason.of(call))
                .font(.body)
                .foregroundStyle(Palette.text2)
                .multilineTextAlignment(.center)
                .lineLimit(4)
                .padding(.horizontal, 16)
        }
        .padding(.horizontal, 24)
        .padding(.top, 52)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(name) is calling. \(CallReason.of(call))")
    }

    private var buttons: some View {
        HStack(alignment: .top, spacing: 0) {
            CallSolidButton(systemImage: "phone.down.fill", label: "Decline", fill: CallStyle.end, spoken: "Decline call") {
                CallHaptics.end()
                model.calls.decline(call, on: origin)
            }
            Spacer(minLength: 12)
            CallRoundButton(systemImage: "text.bubble", label: "Message", hint: "Decline and reply in the chat") {
                replying = true
            }
            Spacer(minLength: 12)
            CallSolidButton(systemImage: "phone.fill", label: "Accept", fill: CallStyle.answer, ink: CallStyle.onAnswer, spoken: "Accept call") {
                CallHaptics.accept()
                model.calls.accept(call, on: origin)
            }
        }
        .frame(maxWidth: 360)
    }
}

struct CallQuickReplySheet: View {
    let name: String
    let onSend: (String) -> Void
    @State private var text: String = ""
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    private let presets: [String] = ["Can’t talk now, write to me.", "Call me in 10 minutes.", "Send it in the chat, I’ll answer."]

    private var trimmed: String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    SectionCard(title: "Quick replies") {
                        presetRows
                    }
                    composer
                }
                .padding(.horizontal, Spacing.gutter)
                .padding(.top, 8)
                .padding(.bottom, 16)
            }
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

    private var presetRows: some View {
        VStack(spacing: 0) {
            ForEach(Array(presets.enumerated()), id: \.offset) { pair in
                if pair.offset > 0 {
                    SectionDivider()
                }
                Button {
                    onSend(pair.element)
                } label: {
                    Text(pair.element)
                        .font(.body)
                        .foregroundStyle(Palette.text)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, minHeight: Metrics.groupedRowMinHeight, alignment: .leading)
                        .padding(.horizontal, Spacing.gutter)
                        .contentShape(Rectangle())
                }
                .buttonStyle(DimOnPress())
                .accessibilityHint("Declines the call and sends this")
            }
        }
    }

    private var composer: some View {
        HStack(alignment: .bottom, spacing: 10) {
            TextField("Message to \(name)", text: $text, prompt: Text("Message to \(name)").foregroundStyle(Palette.text3), axis: .vertical)
                .font(.body)
                .foregroundStyle(Palette.text)
                .lineLimit(1...4)
                .focused($focused)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .frame(minHeight: Metrics.composerHeight)
                .background(Palette.surface, in: RoundedRectangle(cornerRadius: Metrics.composerHeight / 2, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Metrics.composerHeight / 2, style: .continuous).strokeBorder(Palette.separator, lineWidth: 0.5))
            Button {
                onSend(text)
            } label: {
                Image(systemName: "arrow.up")
                    .font(.system(size: 18, weight: .bold))
                    .foregroundStyle(Palette.onAccent)
                    .frame(width: 38, height: 38)
                    .background(Palette.accent, in: Circle())
                    .padding(4)
                    .contentShape(Circle())
            }
            .buttonStyle(PressScale(scale: 0.92))
            .disabled(trimmed.isEmpty)
            .opacity(trimmed.isEmpty ? 0.45 : 1)
            .accessibilityLabel("Send and decline")
        }
    }
}
