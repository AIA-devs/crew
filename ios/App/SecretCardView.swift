import SwiftUI
import UIKit
import CrewKit

struct SecretCardView: View {
    let message: Message
    let secret: SecretCard
    let agentName: String
    @Environment(CrewModel.self) private var model
    @Environment(\.openURL) private var openURL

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
    }

    private var pending: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            Text(secret.label)
                .font(.crew(.cardTitle))
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 9)
            if !secret.reason.isEmpty {
                Text(RichText.linkified(secret.reason))
                    .font(.crew(.subheadline))
                    .foregroundStyle(Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 5)
            }
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "lock.fill")
                    .font(.system(size: 11, weight: .semibold))
                Text(secret.deliveryText)
                    .font(.crew(.caption))
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(Palette.text3)
            .padding(.top, 10)
            buttons
                .padding(.top, 12)
            Text("Secrets are typed on Crew’s web page or in T3, never in the chat.")
                .font(.crew(.caption))
                .foregroundStyle(Palette.text3)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 10)
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 14)
    }

    private var header: some View {
        HStack(spacing: 8) {
            Text("Secret")
                .textRole(.tag)
                .foregroundStyle(Palette.accentText)
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(Palette.accentSoft, in: RoundedRectangle(cornerRadius: Radius.tag, style: .continuous))
            Text(secret.fromTitle ?? agentName)
                .font(.crew(.footnote).weight(.medium))
                .foregroundStyle(Palette.text2)
                .lineLimit(1)
            Spacer(minLength: 4)
            Text(TimeText.clock(message.createdDate))
                .font(.crew(.caption))
                .foregroundStyle(Palette.text3)
        }
    }

    private var buttons: some View {
        let web: URL? = model.webURL
        let page: URL? = AgentPanelModel.safeURL(secret.url)
        let thread: URL? = AgentPanelModel.safeURL(secret.link)
        return VStack(spacing: 8) {
            if let web {
                Button {
                    openURL(web)
                } label: {
                    Text("Answer on the web")
                        .font(.crew(.headline))
                        .foregroundStyle(Palette.onAccent)
                        .frame(maxWidth: .infinity)
                        .frame(height: Metrics.yesButtonHeight)
                        .background(Palette.accent, in: Capsule())
                }
                .buttonStyle(PressScale())
            }
            HStack(spacing: 8) {
                if let page {
                    secondary(title: "Open \(page.host ?? "page")", systemImage: "safari") {
                        openURL(page)
                    }
                }
                if let thread {
                    secondary(title: "Open in T3", systemImage: "arrow.up.right.square") {
                        openURL(thread)
                    }
                }
            }
        }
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
            .background(Palette.muted, in: Capsule())
        }
        .buttonStyle(PressScale())
    }

    private var folded: some View {
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: secret.status == .saved ? "lock.fill" : "lock.slash")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(secret.status == .saved ? Palette.work : Palette.text3)
                .frame(width: 26, height: 26)
                .background(secret.status == .saved ? Palette.workSoft : Palette.muted, in: Circle())
            Text("\(Text(verbatim: secret.label).fontWeight(.semibold)) · \(Text(verbatim: secret.statusText))")
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(TimeText.clock(message.createdDate))
                .font(.crew(.caption))
                .foregroundStyle(Palette.text3)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
    }
}
