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
                            LabeledContent("Audio capture alerts",value:model.captureAlerts.label)
                            Button("Enable audio capture alerts"){Task{await model.captureAlerts.request()}}
                                .buttonStyle(DeepButtonStyle(.secondary))
                            if model.captureAlerts.label=="Enabled" {
                                Button("Test audio capture alert"){Task{await model.captureAlerts.test()}}
                                    .buttonStyle(DeepButtonStyle(.secondary))
                            }
                            Text("Notifies you when the Pendant reports a recent microphone or audio-processing failure. Detection requires the phone to receive device logs. Silence alone does not trigger an alert.")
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
