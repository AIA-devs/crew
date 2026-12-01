import SwiftUI
import UIKit
import CrewKit

struct SettingsView: View {
    @Environment(CrewModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var urlText: String = ""
    @State private var invalid: Bool = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("wss://host:port/ws", text: $urlText)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.callout.monospaced())
                    if invalid {
                        Text("Enter a ws:// or wss:// address.")
                            .font(.footnote)
                            .foregroundStyle(Color.red)
                    }
                    Button("Use default") {
                        urlText = model.defaultURL.absoluteString
                        invalid = false
                    }
                } header: {
                    Text("Server")
                } footer: {
                    Text("Crew is reached over Tailscale. Keep Tailscale on.")
                }
                Section("Status") {
                    LabeledContent("Connection", value: statusText)
                    LabeledContent("Version", value: versionText)
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        dismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        if model.setServerURL(urlText) {
                            dismiss()
                        } else {
                            invalid = true
                        }
                    }
                }
            }
            .onAppear {
                urlText = model.serverURL.absoluteString
            }
        }
    }

    private var statusText: String {
        switch model.state.connection {
        case .open: return "Connected"
        case .connecting: return "Connecting…"
        case .offline: return "No connection"
        }
    }

    private var versionText: String {
        let version: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let build: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        return "\(version) (\(build))"
    }
}
