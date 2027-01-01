import CrewKit
import SwiftUI

enum MeetingStyle {
    static let ground = Color.hex(0x17181B)
    static let tile = Color.hex(0x303134)
    static let button = Color.hex(0x3C4043)
    static let blue = Color.hex(0xA8C7FA)
    static let gold = Color.hex(0xFFDE92)
    static let secondary = Color.hex(0xCBD0D8)
}

struct MeetingButton: View {
    let icon: String
    let label: String
    var width: CGFloat = 44
    var height: CGFloat = 44
    var selected: Bool = false
    var fill: Color? = nil
    var ink: Color? = nil
    var disabled: Bool = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 19, weight: .medium))
                .foregroundStyle(ink ?? (selected ? MeetingStyle.ground : .white))
                .frame(width: width, height: height)
                .background(fill ?? (selected ? MeetingStyle.blue : MeetingStyle.button), in: Capsule())
                .contentShape(Rectangle())
                .opacity(disabled ? 0.45 : 1)
        }
        .buttonStyle(PressScale(scale: 0.94))
        .disabled(disabled)
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .help(label)
    }
}

struct MeetingControls: View {
    let geometry: MeetingGeometry
    let session: CallSession
    let layout: MeetingLayout
    @Binding var captions: Bool
    @Binding var people: Bool
    @Environment(CrewModel.self) private var model

    var body: some View {
        let calls = model.calls
        let size = CGFloat(geometry.control)
        let raised = layout.others.filter { $0.tile.hand }.count
        let gap = CGFloat(geometry.gap)
        let stack = geometry.verticalControls ? AnyLayout(VStackLayout(spacing: gap)) : AnyLayout(HStackLayout(spacing: gap))
        stack {
            MeetingButton(icon: session.muted ? "mic.slash.fill" : "mic.fill",
                          label: session.muted ? "Unmute microphone" : "Mute microphone",
                          width: size, height: size, selected: session.muted,
                          fill: session.muted ? Color.hex(0xF9DEDC) : nil, disabled: session.mic == .error) {
                CallHaptics.toggle()
                calls.toggleMute()
            }
            MeetingButton(icon: "captions.bubble", label: captions ? "Hide captions" : "Show captions",
                          width: size, height: size, selected: captions) {
                captions.toggle()
            }
            MeetingButton(icon: "person.2.fill", label: people ? "Close people" : "People",
                          width: size, height: size, selected: people) {
                people.toggle()
            }
            .accessibilityValue("\(layout.birds.count) in the room" + (raised > 0 ? ", \(raised) with raised hands" : ""))
            .overlay(alignment: .topTrailing) {
                if raised > 0 {
                    Image(systemName: "hand.raised.fill")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(MeetingStyle.ground)
                        .frame(width: 19, height: 19)
                        .background(MeetingStyle.gold, in: Circle())
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            MeetingButton(icon: "message", label: "Open \(model.callAgentName(session.agentId)) chat",
                          width: size, height: size) {
                calls.typeInChat()
            }
            MeetingButton(icon: "phone.down.fill", label: "End call",
                          width: CGFloat(geometry.endWidth), height: size, fill: Color.hex(0xD93025)) {
                calls.end()
            }
        }
        .frame(maxWidth: geometry.verticalControls ? nil : .infinity)
        .padding(.vertical, geometry.control == 44 ? 6 : 12)
        .fixedSize(horizontal: geometry.verticalControls, vertical: true)
        .accessibilityElement(children: .contain)
    }
}

struct MeetingCaptions: View {
    let lines: [CallCaption]
    let singleLine: Bool

    var body: some View {
        if let latest = lines.last {
            ViewThatFits(in: .vertical) {
                VStack(alignment: .leading, spacing: 5) {
                    if lines.count > 1 {
                        line(lines[0], limit: 1).opacity(0.8)
                    }
                    line(latest, limit: 3)
                }
                .fixedSize(horizontal: false, vertical: true)
                line(latest, limit: singleLine ? 1 : 2)
            }
            .frame(maxWidth: 820, alignment: .leading)
            .padding(.horizontal, 8)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(latest.who), \(latest.text)")
            .accessibilityAddTraits(.updatesFrequently)
        }
    }

    private func line(_ value: CallCaption, limit: Int) -> some View {
        (Text(value.who + "  ").fontWeight(.semibold).foregroundColor(MeetingStyle.blue) + Text(value.text))
            .font(.body)
            .foregroundStyle(Color.white)
            .lineLimit(limit)
            .truncationMode(.tail)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
