import SwiftUI
import UIKit

enum CollectorBuild {
    static var label:String {
        let version=Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? "Unknown"
        let build=Bundle.main.object(forInfoDictionaryKey:"CFBundleVersion") as? String ?? "Unknown"
        return "\(version) (\(build))"
    }
}

struct PendantSettingsView:View {
    let model:CollectorModel
    @ObservedObject var session:CollectorSession
    @AppStorage("collector.cellular") private var cellular=true
    @Environment(\.openURL) private var openURL
    var body:some View {
        NavigationStack {
            ScrollView {
                VStack(alignment:.leading,spacing:16) {
                    DeepCard {
                        VStack(alignment:.leading,spacing:10) {
                            DeepSectionTitle(title:"Pendant",icon:"waveform")
                            LabeledContent("Version",value:CollectorBuild.label)
                                .monospacedDigit().textSelection(.enabled)
                                .accessibilityIdentifier("app.version")
                        }
                    }
                    DeepCard {
                        VStack(alignment:.leading,spacing:14) {
                            DeepSectionTitle(title:"Collection",icon:"arrow.triangle.2.circlepath")
                            Toggle("Sync with Pendant",isOn:Binding(get:{model.enabled},set:{enabled in
                                if enabled {model.start()}else{model.pause()}
                            })).accessibilityIdentifier("settings.collection")
                            Text("Off pauses transfer to this phone. The Pendant may keep recording offline. Saved audio continues uploading and processing.")
                                .font(.caption).foregroundStyle(DeepTheme.muted)
                            Text("Use the Pendant’s own controls for recording and power.")
                                .font(.caption).foregroundStyle(DeepTheme.muted)
                            Divider()
                            Toggle("Use mobile data for uploads",isOn:$cellular)
                                .accessibilityIdentifier("settings.cellular")
                            Text(cellular ? "Uploads can use Wi-Fi or mobile data.":"Uploads wait for unmetered Wi-Fi.")
                                .font(.caption).foregroundStyle(DeepTheme.muted)
                        }
                    }
                    DeepCard {
                        VStack(alignment:.leading,spacing:14) {
                            DeepSectionTitle(title:"Connection & recovery",icon:"antenna.radiowaves.left.and.right")
                            LabeledContent("Bluetooth",value:model.isConnected ? "Connected":"Not connected")
                            LabeledContent("Background recovery",value:model.backgroundRecoveryEnabled ? "Enabled":"Setup required")
                            if model.needsAccessorySetup {
                                Button("Enable background recovery"){model.setupAccessory()}
                                    .buttonStyle(DeepButtonStyle(.secondary))
                            }
                            Toggle("Discard small unreadable gaps",isOn:Binding(get:{model.autoDiscardUnreadable},set:{model.autoDiscardUnreadable=$0}))
                                .accessibilityIdentifier("settings.autoDiscardUnreadable")
                            Text("Under 500 pages · 3 failed attempts, including a reconnect.")
                                .font(.caption).foregroundStyle(DeepTheme.muted)
                            Button("Sync saved audio now"){model.refresh();model.retryUploads()}
                                .buttonStyle(DeepButtonStyle(.secondary))
                            Button("Reconnect Pendant"){model.reconnect()}
                                .buttonStyle(DeepButtonStyle(.secondary)).disabled(!model.enabled)
                            Button("Open iPhone permissions"){
                                if let url=URL(string:UIApplication.openSettingsURLString){openURL(url)}
                            }.buttonStyle(DeepButtonStyle(.secondary))
                        }
                    }
                    PendantAlertSettings(alerts: model.captureAlerts)
                    DeepCard {
                        VStack(alignment:.leading,spacing:14) {
                            DeepSectionTitle(title:"Archive & support",icon:"questionmark.circle")
                            LabeledContent("Account",value:session.signedIn ? "Signed in":"Sign-in needed")
                            if let url=try? session.base().appendingPathComponent("pendant") {
                                Link("Open web archive",destination:url)
                            }
                            NavigationLink("Recording diagnostics") {
                                ScrollView {PendantDiagnosticsView(model:model).padding(16)}
                                    .modifier(DeepNavigationStyle()).navigationTitle("Diagnostics")
                                    .navigationBarTitleDisplayMode(.inline)
                            }
                        }
                    }
                }.padding(16).font(.subheadline)
            }
            .modifier(DeepNavigationStyle()).navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}

private struct PendantAlertSettings: View {
    let alerts: CaptureAlerts
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL

    var body: some View {
        DeepCard {
            VStack(alignment: .leading, spacing: 14) {
                DeepSectionTitle(title: "Pendant alerts", icon: "bell")
                LabeledContent("Notifications", value: alerts.label)
                ForEach(PendantAlert.allCases, id: \.self) { alert in
                    Toggle(isOn: Binding(get: { alerts.enabled(alert) },
                                         set: { alerts.setEnabled($0, for: alert) })) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(alert.title)
                            Text(detail(alert)).font(.caption).foregroundStyle(DeepTheme.muted)
                        }
                    }
                }
                if alerts.label == "Enabled" {
                    Button("Test notification") { Task { await alerts.test() } }
                        .buttonStyle(DeepButtonStyle(.secondary))
                } else {
                    Button("Enable notifications") { Task { await alerts.request() } }
                        .buttonStyle(DeepButtonStyle(.secondary))
                    Button("Open iPhone settings") {
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                    }
                }
            }
        }
        .task { await alerts.refresh() }
        .onChange(of: phase) { _, value in
            if value == .active { Task { await alerts.refresh() } }
        }
    }

    private func detail(_ alert: PendantAlert) -> String {
        switch alert {
        case .stalledImport: return "30 minutes without new audio while recording with a backlog."
        case .capture: return "A microphone error or confirmed stop. Silence alone won’t trigger this."
        case .storage: return "At 90%, 98% and full."
        case .battery: return "At 20% and 5% while off charge."
        case .upload: return "An hour without upload progress, only while the Pendant has more to import."
        }
    }
}
