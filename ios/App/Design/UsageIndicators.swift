import SwiftUI
import CrewKit

extension Palette {
    static func usage(_ severity: UsageSeverity, normal: Color) -> Color {
        switch severity {
        case .normal: return normal
        case .warning: return waitText
        case .critical: return urgentText
        }
    }
}

enum UsageGlyph {
    static func symbol(_ meterId: String) -> String {
        switch meterId {
        case UsageMeter.claude: return "sparkle"
        case UsageMeter.elevenlabs: return "waveform"
        default: return "gauge.medium"
        }
    }
}

enum UsageFit {
    case regular
    case close
    case small
    case percents

    var gap: CGFloat { self == .regular ? 4 : 2 }

    var inset: CGFloat {
        switch self {
        case .regular: return 4
        case .close: return 2
        case .small, .percents: return 1
        }
    }

    var spacing: CGFloat { self == .regular ? 3 : 2 }

    var role: TextRole { self == .small ? .meta : .caption }
}

struct UsageIndicators: View {
    var width: CGFloat? = nil
    @Environment(CrewModel.self) private var model
    @State private var showing: Bool = false

    var body: some View {
        let meters: [UsageMeter] = model.state.usage
        if !meters.isEmpty {
            TimelineView(.everyMinute) { context in
                if let width {
                    WidthLimit(width: width) {
                        ViewThatFits(in: .horizontal) {
                            row(meters, fit: .regular, now: context.date)
                            row(meters, fit: .close, now: context.date)
                            row(meters, fit: .small, now: context.date)
                            row(meters, fit: .percents, now: context.date)
                        }
                    }
                    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                } else {
                    row(meters, fit: .regular, now: context.date)
                }
            }
            .popover(isPresented: $showing, arrowEdge: .top) {
                UsagePopover()
                    .environment(model)
                    .presentationCompactAdaptation(.popover)
            }
        }
    }

    private func row(_ meters: [UsageMeter], fit: UsageFit, now: Date) -> some View {
        HStack(spacing: fit.gap) {
            ForEach(meters) { (meter: UsageMeter) in
                Button {
                    showing = true
                } label: {
                    UsageIndicator(meter: meter, fit: fit)
                        .padding(.horizontal, fit.inset)
                        .padding(.vertical, 4)
                        .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                }
                .buttonStyle(DimOnPress())
                .modifier(UsageHover(help: UsageText.tooltip(meter, now: now, calendar: Calendar.current)))
                .accessibilityLabel(UsageText.accessibilityLabel(meter, calendar: Calendar.current))
                .accessibilityHint(UsageText.hint)
            }
        }
    }
}

struct UsageIndicator: View {
    let meter: UsageMeter
    let fit: UsageFit

    var body: some View {
        let tone: Color = Palette.usage(meter.severity, normal: Palette.text2)
        HStack(spacing: fit.spacing) {
            Image(systemName: UsageGlyph.symbol(meter.id))
                .font(.crew(.meta).weight(.semibold))
                .foregroundStyle(tone)
            Text(UsageText.percent(meter))
                .font(.crew(fit.role).weight(.medium))
                .monospacedDigit()
                .foregroundStyle(tone)
            if fit != .percents, let delta = UsageText.delta(meter) {
                Text(delta)
                    .font(.crew(fit.role))
                    .monospacedDigit()
                    .foregroundStyle(meter.pace ? Palette.waitText : Palette.text3)
            }
        }
        .lineLimit(1)
        .fixedSize()
        .opacity(meter.error == nil ? 1 : 0.5)
    }
}

private struct UsageHover: ViewModifier {
    let help: String

    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content
            .hoverEffect(.highlight)
            .help(help)
        #else
        content
        #endif
    }
}

struct UsagePopover: View {
    @Environment(CrewModel.self) private var model
    @ScaledMetric(relativeTo: .body) private var width: CGFloat = 280

    var body: some View {
        TimelineView(.everyMinute) { context in
            content(model.state.usage.map { (meter: UsageMeter) -> UsageDetails in
                UsageText.details(meter, now: context.date, calendar: Calendar.current)
            })
        }
        .onAppear {
            model.refreshUsage()
        }
    }

    private func content(_ list: [UsageDetails]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(list) { (details: UsageDetails) in
                if details.id != list.first?.id {
                    Rectangle()
                        .fill(Palette.separator)
                        .frame(height: 0.5)
                }
                UsageDetailsBlock(details: details)
            }
        }
        .padding(16)
        .frame(width: min(width, 400), alignment: .leading)
    }
}

struct UsageDetailsBlock: View {
    let details: UsageDetails

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: UsageGlyph.symbol(details.id))
                    .font(.crew(.footnote).weight(.semibold))
                    .foregroundStyle(Palette.text2)
                    .accessibilityHidden(true)
                Text(details.name)
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.text)
                Spacer(minLength: 8)
                Text(details.left)
                    .font(.crew(.subheadline).weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(Palette.usage(details.severity, normal: Palette.text))
            }
            .accessibilityElement(children: .combine)
            ForEach(details.limits) { (limit: UsageLimitLine) in
                VStack(alignment: .leading, spacing: 1) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(limit.label)
                            .foregroundStyle(Palette.text)
                        Spacer(minLength: 8)
                        Text(limit.used)
                            .monospacedDigit()
                            .foregroundStyle(Palette.usage(limit.severity, normal: Palette.text2))
                    }
                    .font(.crew(.footnote))
                    if let resets = limit.resets {
                        Text(resets)
                            .font(.crew(.caption))
                            .foregroundStyle(Palette.text3)
                    }
                }
                .accessibilityElement(children: .combine)
            }
            Text(details.spent)
                .font(.crew(.footnote))
                .foregroundStyle(Palette.text2)
            if let pace = details.pace {
                Text(pace)
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.waitText)
            }
            if let detail = details.detail {
                Text(detail)
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text2)
            }
            if let error = details.error {
                Text(error)
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.urgentText)
            }
            if let checked = details.checked {
                Text(checked)
                    .font(.crew(.caption))
                    .foregroundStyle(Palette.text3)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
