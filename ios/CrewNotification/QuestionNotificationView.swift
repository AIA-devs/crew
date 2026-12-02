import SwiftUI
import CrewKit

struct QuestionNotificationView: View {
    let agentId: String
    let agentName: String
    let tagLine: String
    let question: String
    let recommendation: String
    let time: String

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 11) {
                AgentAvatar(agentId: agentId, name: agentName, size: AvatarSize.notification)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(alignment: .firstTextBaseline, spacing: Spacing.s) {
                        Text(verbatim: agentName)
                            .font(.crew(.headline))
                            .foregroundStyle(Palette.text)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(verbatim: time)
                            .font(.crew(.footnote))
                            .foregroundStyle(Palette.text2)
                    }
                    if !tagLine.isEmpty {
                        Text(verbatim: tagLine)
                            .font(.crew(.subheadline))
                            .foregroundStyle(Palette.text2)
                            .lineLimit(1)
                    }
                }
            }
            if !question.isEmpty {
                Text(verbatim: question)
                    .font(.crew(.cardTitle))
                    .foregroundStyle(Palette.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Spacing.m)
            }
            if !recommendation.isEmpty {
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text("Recommended")
                        .textRole(.tag)
                        .foregroundStyle(Palette.accentText)
                    Text(verbatim: recommendation)
                        .font(.crew(.callout))
                        .foregroundStyle(Palette.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, Spacing.m)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.accentSoft, in: RoundedRectangle(cornerRadius: Radius.recommendation, style: .continuous))
                .padding(.top, Spacing.m)
            }
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.top, 15)
        .padding(.bottom, Spacing.gutter)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
