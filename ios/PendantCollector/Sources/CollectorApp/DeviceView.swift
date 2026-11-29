import SwiftUI
import UIKit

struct PendantDeviceView: View {
    let model: CollectorModel
    @ObservedObject var session: CollectorSession
    @Bindable private var state:CollectorModel
    init(model:CollectorModel,session:CollectorSession){self.model=model;self.session=session;self.state=model}
    @AppStorage("collector.cellular") private var cellular = true
    @State private var reviewing = false
    @State private var reviewMessage = ""
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    DeepCard {
                        HStack(spacing: 20) {
                            ZStack {
                                Circle().stroke(DeepTheme.ink.opacity(0.08), lineWidth: 6)
                                Circle().trim(from: 0, to: Double(model.battery?.percent ?? 0) / 100)
                                    .stroke(DeepTheme.ink, style: StrokeStyle(lineWidth: 6, lineCap: .round))
                                    .rotationEffect(.degrees(-90))
                                Image(systemName: model.battery?.charging == true ? "bolt.fill" : "waveform")
                                    .font(.system(size: 26, weight: .light)).foregroundStyle(DeepTheme.ink)
                            }.frame(width: 72, height: 72)
                            VStack(alignment: .leading, spacing: 7) {
                                Text("Your Pendant").font(.title3.weight(.semibold))
                                Text(model.battery.map { "\($0.percent)% battery" } ?? "Battery not yet reported")
                                    .font(.subheadline).monospacedDigit()
                                Text(model.isConnected ? "Connected" : "Waiting to connect")
                                    .font(.caption).foregroundStyle(model.isConnected ? .green : .secondary)
                            }
                            Spacer(minLength: 0)
                        }
                    }
                    PendantActivityView(model:model)
                    if model.needsAccessorySetup {
                        DeepCard {
                            VStack(alignment: .leading, spacing: 14) {
                                Label("Background recovery", systemImage: "arrow.triangle.2.circlepath").font(.headline)
                                Text("Authorize your existing Pendant so iOS can restore its connection in more situations. Your pairing and stored recordings are kept.")
                                    .font(.subheadline).foregroundStyle(.secondary)
                                Button("Enable background recovery") { model.setupAccessory() }.buttonStyle(.borderedProminent)
                            }
                        }
                    }
                    DeepCard {
                        VStack(alignment: .leading, spacing: 16) {
                            Text("Recording & sync").font(.headline)
                            Text(model.status).font(.subheadline).foregroundStyle(.secondary)
                            VStack(spacing:14) {
                                pipeline("1",title:"From Pendant",value:transferLabel,
                                    active:model.isConnected && (model.progress.pagesToDownload ?? 0)>0)
                                Divider()
                                pipeline("2",title:"Waiting to upload",value:uploadLabel,
                                    active:model.localAudioWaiting && model.networkName != "Offline")
                                Divider()
                                pipeline("3",title:"Waiting to process",value:processingLabel,
                                    active:(model.serverProgress?.processing ?? 0)>0)
                            }
                            if let cloud=model.serverProgress,cloud.pending>0,cloud.workerAvailable==false {
                                Label("Recordings are saved. The server processor is not responding yet.",systemImage:"exclamationmark.circle")
                                    .font(.caption).foregroundStyle(.orange)
                            }
                            if model.networkName == "Offline" {
                                Label("Offline. Saved recordings will upload when a connection returns.", systemImage: "wifi.slash")
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            HStack {
                                Button(model.enabled ? "Pause syncing" : "Start syncing") {
                                    if model.enabled { model.pause() } else { model.start() }
                                }.buttonStyle(.borderedProminent)
                                Button("Sync now") { model.refresh(); model.retryUploads() }.buttonStyle(.bordered)
                            }
                        }
                    }
                    DeepCard {
                        VStack(alignment: .leading, spacing: 14) {
                            Text("Connection").font(.headline)
                            row("Network", value: model.networkName)
                            Toggle("Use mobile data", isOn: $cellular).font(.subheadline)
                            Text(cellular ? "Recordings can upload over Wi-Fi or mobile data." : "Uploads wait for an unmetered Wi-Fi connection.")
                                .font(.caption).foregroundStyle(.secondary)
                            Divider()
                            row("Background recovery", value: model.backgroundRecoveryEnabled ? "Enabled" : "Setup required")
                            row("Background refresh", value: UIApplication.shared.backgroundRefreshStatus == .available ? "Available" : "Restricted by iOS")
                            if let at = model.lastDeviceContact { datedRow("Last Pendant contact", at: at) }
                            if let at = model.lastUpload { datedRow("Last upload", at: at) }
                            if let at = ArchiveTime.date(model.serverProgress?.lastCompletedAt) { datedRow("Last transcription", at: at) }
                            Button("Reconnect Pendant") { model.reconnect() }.font(.subheadline)
                        }
                    }
                    if let cloud = model.serverProgress, cloud.needsReview > 0 || cloud.retry > 0 || cloud.failed > 0 {
                        DeepCard {
                            VStack(alignment: .leading, spacing: 14) {
                                Label("Recordings need attention", systemImage: "waveform.badge.exclamationmark").font(.headline)
                                if cloud.retry > 0 { Text("Saved recordings are waiting for transcription to retry.").font(.subheadline) }
                                if cloud.failed > 0 { Text("\(cloud.failed) processing jobs need recovery. Their source recordings are retained.").font(.subheadline) }
                                if cloud.needsReview > 0 {
                                    Text("\(cloud.needsReview) recordings returned no recognized speech. You can recheck them without losing their original results.")
                                        .font(.subheadline).foregroundStyle(.secondary)
                                    Button(reviewing ? "Queuing recheck…" : "Recheck missed speech") {
                                        reviewing = true
                                        Task {
                                            do {
                                                _ = try await session.post("api/archive/status", body: ["action": "recheck"])
                                                reviewMessage = "Recheck queued. Processing continues on the server."
                                                model.serverContact = nil
                                                await model.sync()
                                            } catch { reviewMessage = "Could not queue the recheck. Please try again." }
                                            reviewing = false
                                        }
                                    }.buttonStyle(.bordered).disabled(reviewing)
                                }
                                if !reviewMessage.isEmpty { Text(reviewMessage).font(.caption).foregroundStyle(.secondary) }
                            }
                        }
                    }
                    if !model.issue.isEmpty {
                        Label(model.issue, systemImage: "exclamationmark.circle").font(.callout).foregroundStyle(.orange)
                    }
                    if model.priorGap {
                        Text("An earlier gap is recorded in your archive. New recordings continue to sync.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Text("Original recordings stay on the Pendant until the transcript is saved on the server. The server keeps a recovery copy.")
                        .font(.caption).foregroundStyle(.secondary).padding(.horizontal,4)
                    Text("Away from your phone, the Pendant records offline. When it reconnects, syncing resumes automatically. iOS schedules background work; Bluetooth must remain on.")
                        .font(.caption).foregroundStyle(.secondary).padding(.horizontal, 4)
                    if let url = try? session.base().appendingPathComponent("pendant") {
                        Link(destination: url) { Label("Open web archive", systemImage: "arrow.up.right.square") }
                            .font(.subheadline).padding(.vertical, 4)
                    }
                }.padding(20)
            }
            .background(DeepTheme.background).navigationTitle("Pendant")
            .refreshable { model.refresh(); await model.sync() }
            .alert("Finish background recovery",isPresented:$state.setupNeedsRelaunch) {
                Button("OK",role:.cancel){}
            } message:{Text("Close Pendant from the app switcher, then reopen it and tap Enable background recovery. Your recordings and pairing stay intact.")}
            .onChange(of: cellular) { _, _ in model.cellularPolicyChanged() }
        }
    }
    private var transferLabel:String {
        guard let remaining=model.progress.pagesToDownload else{return "Checking"}
        if remaining==0 {return "Up to date"}
        return model.isConnected ? "Transferring":"Waiting for connection"
    }
    private var uploadLabel:String {
        guard model.pendingAudioKnown else{return "Checking"}
        guard model.localAudioWaiting else{return "Up to date"}
        guard let seconds=model.pendingAudioSeconds else{return "Measuring"}
        return seconds>0 ? AudioTime.text(seconds):"Syncing"
    }
    private var processingLabel:String {
        guard let cloud=model.serverProgress else{return "Checking"}
        if cloud.pending==0 {return "Up to date"}
        return cloud.pendingSeconds.map(AudioTime.text) ?? "Measuring"
    }
    private func pipeline(_ number:String,title:String,value:String,active:Bool)->some View {
        HStack(spacing:10) {
            Group {
                if active {ProgressView().controlSize(.mini)}
                else{Text(number).font(.caption2)}
            }.frame(width:20,height:20).background(DeepTheme.ink.opacity(0.06),in:Circle())
            Text(title).foregroundStyle(.secondary)
            Spacer(minLength:8)
            Text(value).monospacedDigit().multilineTextAlignment(.trailing)
        }.font(.subheadline)
    }
    private func row(_ title: String, value: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title).foregroundStyle(.secondary); Spacer(); Text(value).multilineTextAlignment(.trailing).monospacedDigit()
        }.font(.subheadline)
    }
    private func datedRow(_ title: String, at: Date) -> some View {
        HStack {
            Text(title).foregroundStyle(.secondary)
            Spacer()
            Text(at, style: .relative).monospacedDigit().accessibilityLabel(at.formatted())
        }.font(.caption)
    }
}
