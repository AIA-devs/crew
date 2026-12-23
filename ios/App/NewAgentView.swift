import SwiftUI
import UIKit
import CrewKit

struct NewAgentSheet: View {
    let onCreated: (String) -> Void
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var draft: NewAgentDraft = NewAgentDraft()
    @State private var creating: Bool = false
    @State private var error: String? = nil
    @State private var restoring: Set<String> = []
    @State private var toast: String? = nil
    @FocusState private var nameFocused: Bool

    private var info: NewAgentInfo? {
        model.state.newAgent
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { (proxy: ScrollViewProxy) in
                form
                    .onChange(of: error) { _, value in
                        if value != nil {
                            withAnimation(.snappy) {
                                proxy.scrollTo(NewAgentSheet.errorRow, anchor: .center)
                            }
                        }
                    }
            }
            .navigationTitle(NewAgentText.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                toolbarContent
            }
        }
        .overlay(alignment: .bottom) {
            if let toast {
                ToastLabel(text: toast)
                    .padding(.bottom, 24)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                    .allowsHitTesting(false)
            }
        }
        .modifier(SheetTheme())
        .interactiveDismissDisabled(creating)
        .onAppear {
            if draft.look == nil {
                draft.look = info?.looks.random()
            }
            #if targetEnvironment(macCatalyst)
            nameFocused = true
            #endif
        }
        .onChange(of: info?.looks) { _, catalog in
            if let catalog, let look = draft.look, !catalog.contains(look) {
                draft.look = catalog.random()
            } else if draft.look == nil {
                draft.look = catalog?.random()
            }
        }
        .onChange(of: model.calls.coversScreen) { _, covers in
            if covers {
                dismiss()
            }
        }
    }

    static let errorRow: String = "new-agent-error"

    private var form: some View {
        Form {
            Section {
                LookStage(look: draft.look, catalog: info?.looks, disabled: creating) {
                    shuffle()
                }
            }
            .listRowBackground(Color.clear)
            if info?.voiceChats == true {
                Section {
                    Toggle("Voice chat", isOn: $draft.voiceChat)
                        .tint(Palette.switchOn)
                    if draft.voiceChat {
                        TextField("Paste a T3 Code thread link (optional)", text: $draft.threadUrl)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .accessibilityLabel("T3 Code thread link")
                    }
                } footer: {
                    if draft.voiceChat {
                        Text("Use Copy Thread in T3 Code on the same server. Crew opens a separate copy for the conversation.")
                    }
                }
            }
            Section {
                TextField(NewAgentText.namePlaceholder, text: $draft.name)
                    .textInputAutocapitalization(.words)
                    .autocorrectionDisabled()
                    .submitLabel(.next)
                    .focused($nameFocused)
                    .accessibilityLabel("Name")
            } header: {
                CrewSectionHeader(title: "Name")
            } footer: {
                if draft.sourceThreadUrl == nil {
                    FolderLineView(line: draft.folder(projectsDir: info?.projectsDir ?? ""))
                }
            }
            if let catalog = info?.looks {
                Section {
                    LookControls(look: $draft.look, catalog: catalog)
                } header: {
                    CrewSectionHeader(title: "Look")
                }
            }
            Section {
                TextField(NewAgentText.areaPlaceholder, text: $draft.area, axis: .vertical)
                    .lineLimit(4...10)
                    .accessibilityLabel("What it does")
            } header: {
                CrewSectionHeader(title: "What it does", detail: draft.voiceChat ? "optional" : nil)
            } footer: {
                CounterLine(text: NewAgentText.counter(draft.area, limit: NewAgentText.areaLimit), full: draft.area.utf16.count >= NewAgentText.areaLimit)
            }
            Section {
                TextField(NewAgentText.personaPlaceholder, text: $draft.persona, axis: .vertical)
                    .lineLimit(3...8)
                    .accessibilityLabel("Character, optional")
            } header: {
                CrewSectionHeader(title: "Character", detail: "optional")
            } footer: {
                CounterLine(text: NewAgentText.counter(draft.persona, limit: NewAgentText.personaLimit), full: draft.persona.utf16.count >= NewAgentText.personaLimit)
            }
            if let error {
                Section {
                    Label {
                        Text(error)
                            .font(.crew(.subheadline))
                            .foregroundStyle(Palette.urgentText)
                            .fixedSize(horizontal: false, vertical: true)
                    } icon: {
                        Image(systemName: "exclamationmark.circle.fill")
                            .foregroundStyle(Palette.urgentText)
                    }
                    .id(NewAgentSheet.errorRow)
                    .accessibilityElement(children: .combine)
                }
                .listRowBackground(Palette.urgentSoft)
            }
            if !model.state.archived.isEmpty {
                archivedSection
            }
        }
        .scrollContentBackground(.hidden)
        .background(Palette.canvas.ignoresSafeArea())
        .scrollDismissesKeyboard(.interactively)
        .disabled(creating)
        .onChange(of: draft) {
            draft.cap()
        }
        .onChange(of: draft.name) {
            error = nil
        }
        .onChange(of: draft.area) {
            error = nil
        }
        .onChange(of: draft.voiceChat) { error = nil }
        .onChange(of: draft.threadUrl) { error = nil }
    }

    private func show(toast text: String) {
        withAnimation(.easeOut(duration: 0.2)) {
            toast = text
        }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_400_000_000)
            if toast == text {
                withAnimation(.easeOut(duration: 0.2)) {
                    toast = nil
                }
            }
        }
    }

    private var archivedSection: some View {
        Section {
            ForEach(model.state.archived) { (agent: ArchivedAgent) in
                ArchivedAgentRow(agent: agent, busy: restoring.contains(agent.id)) {
                    restore(agent)
                }
            }
        } header: {
            CrewSectionHeader(title: NewAgentText.archivedTitle, detail: "\(model.state.archived.count)")
        }
        .listRowBackground(Palette.cell)
    }

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") {
                dismiss()
            }
            .disabled(creating)
        }
        ToolbarItem(placement: .confirmationAction) {
            if creating {
                HStack(spacing: 6) {
                    ProgressView()
                        .controlSize(.small)
                    Text(NewAgentText.creating)
                        .foregroundStyle(Palette.text2)
                }
                .accessibilityElement(children: .combine)
            } else {
                ConfirmButton("Create") {
                    create()
                }
                .fontWeight(.semibold)
                .disabled(!draft.canCreate(creating: creating))
            }
        }
    }

    private func shuffle() {
        guard let catalog = info?.looks else { return }
        CrewHaptics.light()
        withAnimation(.snappy) {
            draft.look = catalog.shuffled(from: draft.look)
        }
    }

    private func create() {
        guard !creating, !draft.voiceChat || info?.voiceChats == true, let request = draft.request else { return }
        error = nil
        creating = true
        Task { @MainActor in
            let result: AgentResult = await model.createAgent(request)
            creating = false
            if result.isOK {
                CrewHaptics.success()
                if let agentId = result.agentId {
                    onCreated(agentId)
                } else {
                    dismiss()
                }
                return
            }
            CrewHaptics.warning()
            error = result.error
        }
    }

    private func restore(_ agent: ArchivedAgent) {
        guard !restoring.contains(agent.id) else { return }
        restoring.insert(agent.id)
        Task { @MainActor in
            let result: AgentResult = await model.restoreAgent(agentId: agent.id)
            restoring.remove(agent.id)
            if result.isOK {
                CrewHaptics.success()
                show(toast: NewAgentText.restored(agent.name))
            } else {
                CrewHaptics.warning()
                show(toast: result.error ?? AgentResult.refused)
            }
        }
    }
}

struct ArchivedAgentRow: View {
    let agent: ArchivedAgent
    let busy: Bool
    let restore: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            AgentAvatar(agentId: agent.id, name: agent.name, size: AvatarSize.sheet)
            VStack(alignment: .leading, spacing: 2) {
                Text(agent.name)
                    .font(.crew(.headline))
                    .foregroundStyle(Palette.text)
                    .lineLimit(1)
                Text(NewAgentText.archived(agent.archivedAt, now: Date(), calendar: Calendar.current))
                    .font(.crew(.footnote))
                    .foregroundStyle(Palette.text2)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            Button(busy ? "Restoring…" : NewAgentText.restore, action: restore)
                .buttonStyle(.borderless)
                .font(.crew(.body).weight(.semibold))
                .foregroundStyle(busy ? Palette.text3 : Palette.accentText)
                .disabled(busy)
                .accessibilityLabel("Restore \(agent.name)")
        }
        .padding(.vertical, 2)
    }
}

struct LookPickerSheet: View {
    let agentId: String
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var look: Look? = nil
    @State private var saving: Bool = false
    @State private var error: String? = nil

    private var agent: AgentView? {
        model.state.agent(agentId)
    }

    var body: some View {
        NavigationStack {
            form
                .navigationTitle("Look")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    toolbarContent
                }
        }
        .modifier(SheetTheme())
        .interactiveDismissDisabled(saving)
        .onAppear {
            if look == nil {
                look = model.state.lookStart(agentId: agentId)
            }
        }
        .onChange(of: model.calls.coversScreen) { _, covers in
            if covers && !saving {
                dismiss()
            }
        }
    }

    private var form: some View {
        Form {
            Section {
                LookStage(look: look, catalog: model.state.newAgent?.looks, disabled: saving) {
                    shuffle()
                }
            }
            .listRowBackground(Color.clear)
            if let catalog = model.state.newAgent?.looks {
                Section {
                    LookControls(look: $look, catalog: catalog)
                } footer: {
                    if let error {
                        Text(error)
                            .font(.crew(.footnote))
                            .foregroundStyle(Palette.urgentText)
                    }
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Palette.canvas.ignoresSafeArea())
        .disabled(saving)
        .onChange(of: look) {
            error = nil
        }
    }

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") {
                dismiss()
            }
        }
        ToolbarItem(placement: .confirmationAction) {
            if saving {
                HStack(spacing: 6) {
                    ProgressView()
                        .controlSize(.small)
                    Text("Saving…")
                        .foregroundStyle(Palette.text2)
                }
                .accessibilityElement(children: .combine)
            } else {
                ConfirmButton("Save") {
                    save()
                }
                .fontWeight(.semibold)
                .disabled(look == nil || agent == nil)
            }
        }
    }

    private func shuffle() {
        guard let catalog = model.state.newAgent?.looks else { return }
        CrewHaptics.light()
        withAnimation(.snappy) {
            look = catalog.shuffled(from: look)
        }
    }

    private func save() {
        guard !saving, let agent else { return }
        switch LookChoice.save(current: agent.look, picked: look) {
        case .close:
            dismiss()
        case .send(let next):
            error = nil
            saving = true
            Task { @MainActor in
                let result: AgentResult = await model.setLook(agentId: agent.id, look: next)
                saving = false
                if result.isOK {
                    CrewHaptics.success()
                    dismiss()
                } else {
                    CrewHaptics.warning()
                    error = result.error
                }
            }
        }
    }
}

struct LookStage: View {
    let look: Look?
    let catalog: LookCatalog?
    var disabled: Bool = false
    let shuffle: () -> Void
    @Environment(\.colorScheme) private var scheme

    #if targetEnvironment(macCatalyst)
    private let bird: CGFloat = 132
    #else
    private let bird: CGFloat = 148
    #endif

    var body: some View {
        VStack(spacing: 8) {
            ZStack {
                glow
                if let look {
                    CallFigureView(agentId: "", name: "", phase: .connecting, variant: .picker, look: look)
                        .frame(width: bird, height: bird)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .frame(width: bird + 24, height: bird + 24)
            .accessibilityElement()
            .accessibilityLabel(look.flatMap { catalog?.label($0) } ?? "")
            Button(action: shuffle) {
                Label("Shuffle", systemImage: "dice")
                    .font(.crew(.subheadline).weight(.semibold))
                    .foregroundStyle(Palette.text)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 7)
                    .background(Palette.muted, in: RoundedRectangle(cornerRadius: Radius.smallButton, style: .continuous))
                    .contentShape(RoundedRectangle(cornerRadius: Radius.smallButton, style: .continuous))
            }
            .buttonStyle(PressScale())
            .disabled(look == nil || disabled)
            .accessibilityLabel("Shuffle: a random look")
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 4)
        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 4, trailing: 0))
    }

    private var glow: some View {
        let color: LookColor? = look.flatMap { catalog?.color($0.color) }
        let dark: Bool = scheme == .dark
        let tint: Color = dark ? Color.hex(color?.baseRGB ?? 0x8E8E93, 0.34) : Color.hex(color?.softRGB ?? 0xE5E5EA, 0.85)
        return Circle()
            .fill(RadialGradient(colors: [tint, tint.opacity(0.6), tint.opacity(0)], center: .center, startRadius: 0, endRadius: (bird + 24) / 2))
            .frame(width: bird + 24, height: bird + 24)
            .animation(.easeInOut(duration: 0.3), value: look?.color)
    }
}

struct FolderLineView: View {
    let line: FolderLine

    var body: some View {
        Text(line.text)
            .font(.crew(.footnote).monospaced())
            .foregroundStyle(color)
            .lineLimit(2)
            .truncationMode(.middle)
    }

    private var color: Color {
        switch line.tone {
        case .example: return Palette.text3
        case .normal: return Palette.text2
        case .warning: return Palette.urgentText
        }
    }
}

struct CounterLine: View {
    let text: String?
    let full: Bool

    var body: some View {
        if let text {
            Text(text)
                .font(.crew(.footnote))
                .monospacedDigit()
                .foregroundStyle(full ? Palette.urgentText : Palette.text2)
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }
}

struct LookControls: View {
    @Binding var look: Look?
    let catalog: LookCatalog
    @Environment(CrewModel.self) private var model

    #if targetEnvironment(macCatalyst)
    private let perRow: Int = 8
    #else
    private let perRow: Int = 4
    #endif

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            LookRowTitle(title: "Body", value: nil)
            Picker("Body", selection: shapeBinding) {
                ForEach(catalog.shapes) { (option: LookOption) in
                    Text(option.label).tag(option.id)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
        }
        .padding(.vertical, 4)
        VStack(alignment: .leading, spacing: 10) {
            LookRowTitle(title: "Colour", value: look.flatMap { catalog.color($0.color)?.label })
            swatches
        }
        .padding(.vertical, 4)
        VStack(alignment: .leading, spacing: 10) {
            LookRowTitle(title: "Crest", value: look.flatMap { catalog.crest($0.crest)?.label })
            crests
        }
        .padding(.vertical, 4)
    }

    private var shapeBinding: Binding<String> {
        Binding(get: {
            look?.shape ?? catalog.shapes.first?.id ?? ""
        }, set: { (value: String) in
            pick { $0.shape = value }
        })
    }

    private var swatches: some View {
        HStack(spacing: 0) {
            ForEach(catalog.colors) { (color: LookColor) in
                let selected: Bool = look?.color == color.id
                Button {
                    pick { $0.color = color.id }
                } label: {
                    LookSwatch(color: color, selected: selected)
                        .frame(maxWidth: .infinity)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(color.label)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
    }

    private var crests: some View {
        let rows: [[LookOption]] = stride(from: 0, to: catalog.crests.count, by: perRow).map { (start: Int) -> [LookOption] in
            Array(catalog.crests[start..<min(start + perRow, catalog.crests.count)])
        }
        return VStack(spacing: 8) {
            ForEach(rows.indices, id: \.self) { (index: Int) in
                HStack(spacing: 8) {
                    ForEach(rows[index]) { (crest: LookOption) in
                        crestTile(crest)
                    }
                    ForEach(0..<(perRow - rows[index].count), id: \.self) { (_: Int) in
                        Color.clear
                            .frame(maxWidth: .infinity)
                    }
                }
            }
        }
    }

    private func crestTile(_ crest: LookOption) -> some View {
        let selected: Bool = look?.crest == crest.id
        let base: Look = look ?? Look(shape: catalog.shapes.first?.id ?? "", color: catalog.colors.first?.id ?? "", crest: crest.id)
        let tile: Look = Look(shape: base.shape, color: base.color, crest: crest.id)
        let soft: UInt32 = catalog.color(tile.color)?.softRGB ?? 0xE5E5EA
        return Button {
            pick { $0.crest = crest.id }
        } label: {
            LookCrestTile(url: model.artURL(tile), soft: Color.hex(soft), selected: selected)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(crest.label)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func pick(_ change: (inout Look) -> Void) {
        var next: Look = look ?? Look(shape: catalog.shapes.first?.id ?? "", color: catalog.colors.first?.id ?? "", crest: catalog.crests.first?.id ?? "")
        change(&next)
        guard next != look else { return }
        CrewHaptics.light()
        withAnimation(.snappy) {
            look = next
        }
    }
}

struct LookRowTitle: View {
    let title: String
    let value: String?

    var body: some View {
        line
            .font(.crew(.subheadline))
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var line: Text {
        let head: Text = Text(title).fontWeight(.semibold).foregroundStyle(Palette.text)
        guard let value else { return head }
        let tail: Text = Text(verbatim: " · " + value).foregroundStyle(Palette.text2)
        return Text("\(head)\(tail)")
    }
}

struct LookSwatch: View {
    let color: LookColor
    let selected: Bool
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 28

    var body: some View {
        Circle()
            .fill(Color.hex(color.baseRGB ?? 0x8E8E93))
            .frame(width: min(size, 36), height: min(size, 36))
            .padding(3)
            .overlay {
                Circle()
                    .strokeBorder(selected ? Palette.text : Color.clear, lineWidth: 2)
            }
            .animation(.snappy, value: selected)
    }
}

struct LookCrestTile: View {
    let url: URL?
    let soft: Color
    let selected: Bool

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        ZStack {
            shape
                .fill(selected ? Palette.accentSoft : Palette.muted)
            if let url, let image = LookArt.shared.image(url) {
                Image(uiImage: image)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFit()
                    .padding(6)
                    .transition(.opacity)
            } else {
                Circle()
                    .fill(soft)
                    .padding(10)
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .overlay {
            shape
                .strokeBorder(selected ? Palette.accent : Color.clear, lineWidth: 2)
        }
        .contentShape(shape)
        .animation(.snappy, value: selected)
    }
}

struct AgentLookRow: View {
    let agent: AgentView
    let label: String

    var body: some View {
        HStack(spacing: 12) {
            AgentAvatar(agentId: agent.id, name: agent.name, size: AvatarSize.notification)
            Text(label.replacingOccurrences(of: " · ", with: "\u{00A0}· "))
                .font(.crew(.body))
                .foregroundStyle(Palette.text)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text("Change")
                .font(.crew(.body))
                .foregroundStyle(Palette.accentText)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }
}
