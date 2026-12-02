import SwiftUI

struct SectionCard<Content: View>: View {
    var title: String?
    var detail: String?
    var footer: String?
    var background: Color
    let content: Content

    init(title: String? = nil, detail: String? = nil, footer: String? = nil, background: Color = Palette.cell, @ViewBuilder content: () -> Content) {
        self.title = title
        self.detail = detail
        self.footer = footer
        self.background = background
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let title {
                header(title)
                    .padding(.horizontal, Spacing.gutter)
                    .padding(.bottom, 7)
                    .accessibilityAddTraits(.isHeader)
            }
            VStack(alignment: .leading, spacing: 0) {
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(background, in: RoundedRectangle(cornerRadius: Radius.section, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: Radius.section, style: .continuous))
            if let footer {
                Text(footer)
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, Spacing.gutter)
                    .padding(.top, 7)
            }
        }
    }

    private func header(_ title: String) -> some View {
        HStack(spacing: 0) {
            Text(title)
                .fontWeight(.semibold)
            if let detail {
                Text(" · " + detail)
            }
        }
        .textRole(.sectionHeader)
        .foregroundStyle(Palette.text2)
    }
}

struct SectionDivider: View {
    var inset: CGFloat = Spacing.gutter

    var body: some View {
        Rectangle()
            .fill(Palette.separator)
            .frame(height: 0.5)
            .padding(.leading, inset)
    }
}

struct SectionRow<Content: View>: View {
    var minHeight: CGFloat
    let content: Content

    init(minHeight: CGFloat = Metrics.groupedRowMinHeight, @ViewBuilder content: () -> Content) {
        self.minHeight = minHeight
        self.content = content()
    }

    var body: some View {
        HStack(spacing: Spacing.m) {
            content
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .leading)
        .contentShape(Rectangle())
    }
}
