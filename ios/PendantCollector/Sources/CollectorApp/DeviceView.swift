import SwiftUI
import UIKit

struct PendantDeviceView: View {
    @ObservedObject var model: CollectorModel
    @ObservedObject var session: CollectorSession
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
                            HStack(alignment: .top, spacing: 12) {
                                stage("1", title:"Pendant", value:transferLabel, unit:"transfer remaining",
                                      active:model.isConnected && (model.progress.pagesToDownload ?? 0)>0)
                                Spacer()
                                stage("2", title:"Upload", value:model.pendingUploads==0 ? "Up to date":model.pendingAudioSeconds.map(duration) ?? "Queued",
                                      unit:"recorded audio",active:model.pendingUploads>0 && model.networkName != "Offline")
                                Spacer()
                                stage("3", title:"Transcribe", value:model.serverProgress.map{ $0.pending==0 ? ($0.needsReview>0 ? "Review":"Up to date"):$0.pendingSeconds.map(duration) ?? "Processing" } ?? "Checking",
                                      unit:"recordings",active:(model.serverProgress?.processing ?? 0)>0)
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
            .alert("Finish background recovery",isPresented:$model.setupNeedsRelaunch) {
                Button("OK",role:.cancel){}
            } message:{Text("Close Pendant from the app switcher, then reopen it and tap Enable background recovery. Your recordings and pairing stay intact.")}
            .onChange(of: cellular) { _, _ in model.cellularPolicyChanged() }
        }
    }
    private var transferLabel:String {
        guard let remaining=model.progress.pagesToDownload else{return "Checking"}
        if remaining==0 {return "Up to date"}
        return model.downloadEstimate.map(duration) ?? (model.isConnected ? "Estimating":"Waiting")
    }
    private func duration(_ seconds:Double)->String {
        let value=max(1,Int(ceil(seconds)))
        if value<60 {return "\(value)s"}
        if value<3600 {return "\(Int(ceil(seconds/60)))m"}
        return "\(value/3600)h \((value%3600+59)/60)m"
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
    private func stage(_ number: String, title: String, value: String, unit: String, active: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 5) {
                if active { ProgressView().controlSize(.mini) }
                else { Text(number).font(.caption2).frame(width: 15, height: 15).background(DeepTheme.ink.opacity(0.08), in: Circle()) }
                Text(title).font(.caption.weight(.medium))
            }.foregroundStyle(.secondary)
            Text(value).font(.title3.weight(.semibold)).monospacedDigit()
            Text(unit).font(.caption2).foregroundStyle(.secondary)
        }
    }
}
