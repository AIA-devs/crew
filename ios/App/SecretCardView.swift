import SwiftUI
import UIKit
import CrewKit

struct SecretCardView: View {
    let message: Message
    let secret: SecretCard
    let agentName: String
    @Environment(CrewModel.self) private var model
    @Environment(\.openURL) private var openURL
    @State private var value: String = ""
    @State private var busy: SecretBusy?
    @State private var error: String?
    @FocusState private var focused: Bool

    enum SecretBusy: Equatable {
        case save
        case decline
    }

    var body: some View {
        Group {
            if secret.isPending {
                pending
            } else {
                folded
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .cardShadow()
        .accessibilityElement(children: .contain)
        .onChange(of: secret.status) { _, _ in
            value = ""
            error = nil
            busy = nil
        }
        .onDisappear {
            value = ""
            focused = false
        }
    }

    private var online: Bool {
        model.state.connection == .open
    }

    private var canSave: Bool {
        busy == nil && online && SecretCard.canSave(value)
    }

    private var canDecline: Bool {
        busy == nil && online
    }

    private var pending: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            FoundText(text: AttributedString(secret.title))
                .font(.crew(.cardTitle))
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 9)
            if !secret.reason.isEmpty {
                FoundText(text: RichText.linkified(secret.reason))
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 5)
            }
            if let page = AgentPanelModel.safeURL(secret.url) {
                secondary(title: "Open \(secret.host ?? "page")", systemImage: "safari") {
                    openURL(page)
                }
                .padding(.top, 12)
            }
            field
                .padding(.top, 12)
            if let error {
                Text(verbatim: error)
                    .font(.crew(.caption))
                    .foregroundStyle(Palette.urgentText)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 8)
            } else if !online && busy == nil {
                Text("No connection to Crew. You can save it when the connection is back.")
                    .font(.crew(.caption))
                    .foregroundStyle(Palette.text3)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 8)
            }
            buttons
                .padding(.top, 10)
            delivery
                .padding(.top, 12)
            if let thread = AgentPanelModel.safeURL(secret.link) {
                Button {
                    openURL(thread)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.up.right.square")
                            .font(.system(size: 13, weight: .medium))
                        Text("Open in T3")
                            .font(.crew(.footnote).weight(.medium))
                    }
                    .foregroundStyle(Palette.accentText)
                    .padding(.vertical, 4)
                    .contentShape(Rectangle())
                }
                .buttonStyle(DimOnPress())
                .padding(.top, 8)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 14)
    }

    private var header: some View {
        HStack(spacing: 8) {
            HStack(spacing: 4) {
                Image(systemName: "lock.fill")
                    .font(.system(size: 9, weight: .bold))
                Text("Secret")
                    .textRole(.tag)
            }
            .foregroundStyle(Palette.onTag)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Palette.tag, in: RoundedRectangle(cornerRadius: Radius.tag, style: .continuous))
            Text(secret.fromLine ?? agentName)
                .font(.crew(.footnote).weight(.medium))
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
            Spacer(minLength: 4)
            Text(TimeText.clock(message.createdDate))
                .font(.crew(.caption))
                .foregroundStyle(Palette.text3)
        }
    }

    private var field: some View {
        let stroke: Color = error == nil ? Color.clear : Palette.urgent
        return SecureField(secret.title, text: $value, prompt: Text(secret.placeholderText).foregroundStyle(Palette.text3))
            .font(.crew(.body))
            .foregroundStyle(Palette.text)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .privacySensitive()
            .submitLabel(.done)
            .focused($focused)
            .onSubmit {
                send(save: true)
            }
            .disabled(busy != nil)
            .padding(.horizontal, 16)
            .frame(height: Metrics.sheetRowHeight)
            .background(Palette.muted, in: RoundedRectangle(cornerRadius: Metrics.sheetRowHeight / 2, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: Metrics.sheetRowHeight / 2, style: .continuous)
                    .strokeBorder(stroke, lineWidth: 1)
            }
            .onChange(of: value) { _, _ in
                if error != nil {
                    error = nil
                }
            }
            .accessibilityLabel(secret.title)
    }

    private var buttons: some View {
        let saveOpacity: Double = canSave || busy == .save ? 1 : 0.5
        let declineOpacity: Double = canDecline || busy == .decline ? 1 : 0.5
        return HStack(spacing: 8) {
            Button {
                send(save: true)
            } label: {
                HStack(spacing: 8) {
                    if busy == .save {
                        ProgressView()
                            .tint(Palette.onAccent)
                    }
                    Text(busy == .save ? "Saving…" : "Save securely")
                        .font(.crew(.headline))
                        .lineLimit(1)
                }
                .foregroundStyle(Palette.onAccent)
                .frame(maxWidth: .infinity)
                .frame(height: Metrics.yesButtonHeight)
                .background(Palette.accent, in: RoundedRectangle(cornerRadius: Radius.button, style: .continuous))
            }
            .buttonStyle(PressScale())
            .disabled(!canSave)
            .opacity(saveOpacity)
            Button {
                send(save: false)
            } label: {
                HStack(spacing: 6) {
                    if busy == .decline {
                        ProgressView()
                            .tint(Palette.text2)
                    }
                    Text("Decline")
                        .font(.crew(.subheadline).weight(.semibold))
                        .lineLimit(1)
                }
                .foregroundStyle(Palette.text)
                .padding(.horizontal, 18)
                .frame(height: Metrics.yesButtonHeight)
                .background(Palette.muted, in: RoundedRectangle(cornerRadius: Radius.button, style: .continuous))
            }
            .buttonStyle(PressScale())
            .disabled(!canDecline)
            .opacity(declineOpacity)
        }
    }

    private var delivery: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "lock.fill")
                .font(.system(size: 11, weight: .semibold))
            Text(secret.deliveryText)
                .font(.crew(.caption))
                .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(Palette.text3)
    }

    private func secondary(title: String, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: systemImage)
                    .font(.system(size: 14, weight: .medium))
                Text(title)
                    .font(.crew(.subheadline).weight(.medium))
                    .lineLimit(1)
            }
            .foregroundStyle(Palette.text)
            .frame(maxWidth: .infinity)
            .frame(height: 40)
            .background(Palette.muted, in: RoundedRectangle(cornerRadius: Radius.button, style: .continuous))
        }
        .buttonStyle(PressScale())
    }

    private var folded: some View {
        let saved: Bool = secret.status == .saved
        let time: Date? = CrewDate.parse(secret.answeredAt ?? "") ?? message.createdDate
        return HStack(alignment: .center, spacing: 10) {
            Image(systemName: saved ? "lock.fill" : "lock.slash")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(saved ? Palette.workText : Palette.text3)
                .frame(width: 26, height: 26)
                .background(saved ? Palette.workSoft : Palette.muted, in: Circle())
            FoundText(text: RichText.piece(secret.title, font: Font.crew(.footnote).weight(.semibold)) + AttributedString(" · " + secret.statusText), within: NSRange(location: 0, length: (secret.title as NSString).length))
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(TimeText.clock(time))
                .font(.crew(.caption))
                .foregroundStyle(Palette.text3)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
    }

    private func send(save: Bool) {
        guard busy == nil, online, secret.isPending else { return }
        if save && !SecretCard.canSave(value) { return }
        error = nil
        busy = save ? .save : .decline
        focused = false
        let model: CrewModel = self.model
        let agentId: String = message.agentId
        let messageId: Int = message.id
        let typed: String = save ? value : ""
        Task { @MainActor in
            let result: SecretResult = await model.answerSecret(agentId: agentId, messageId: messageId, save: save, secret: typed)
            finish(result)
        }
    }

    private func finish(_ result: SecretResult) {
        guard result.isOK else {
            busy = nil
            error = result.error ?? SecretResult.notSaved
            CrewHaptics.warning()
            return
        }
        value = ""
        CrewHaptics.success()
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            busy = nil
        }
    }
}
