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
                VStack(alignment: .leading, spacing: 16) {
                    PendantIdentityView(model: model)
                    PendantRecordingLagView(model:model)
                    PendantFeedbackView(model:model)
                    PendantActivityView(model:model)
                    if model.needsAccessorySetup {
                        DeepCard {
                            VStack(alignment: .leading, spacing: 14) {
                                Label("Background recovery", systemImage: "arrow.triangle.2.circlepath").font(.headline)
                                Text("Authorize your existing Pendant so iOS can restore its connection in more situations. Your pairing and stored recordings are kept.")
                                    .font(.subheadline).foregroundStyle(DeepTheme.muted)
                                Button("Enable background recovery") { model.setupAccessory() }.buttonStyle(DeepButtonStyle())
                            }
                        }
                    }
                    DeepCard {
                        VStack(alignment: .leading, spacing: 16) {
                            DeepSectionTitle(title: "Recording & sync", icon: "arrow.triangle.2.circlepath")
                            Text(model.isConnected ? "Bluetooth connected. Each stage below reports its own progress.":model.status)
                                .font(.subheadline).foregroundStyle(DeepTheme.muted)
                            SwiftUI.TimelineView(.periodic(from:.now,by:3)){context in
                                let uploads=BackgroundUploads.shared
                                VStack(alignment:.leading,spacing:14) {
                                    pipeline("1",title:"From Pendant",value:transferLabel(at:context.date),
                                        active:model.isDeviceTransferActive(at:context.date))
                                    Divider()
                                    pipeline("2",title:"Audio to upload",value:uploadLabel,
                                        active:uploads.isActivelySending(at:context.date))
                                    Divider()
                                    pipeline("3",title:"Audio to process",value:processingLabel,
                                        active:model.isServerWorking(at:context.date))
                                    if let pages=model.progress.pagesToDownload,pages>0 {
                                        Text("Last observed: \(pages.formatted()) complete device pages await phone saving. Their audio duration is not yet known.")
                                            .font(.caption).foregroundStyle(DeepTheme.warning)
                                    }
                                    Text("Times show audio remaining, not a transfer countdown. An empty upload queue does not mean the Pendant is caught up.")
                                        .font(.caption).foregroundStyle(DeepTheme.muted)
                                    if !model.enabled {
                                        Text("Collection is paused. Saved audio still uploads and processes.")
                                            .font(.caption).foregroundStyle(DeepTheme.muted)
                                    }
                                    if let problem=uploads.lastProblem {
                                        Text(problem).font(.caption).foregroundStyle(DeepTheme.warning)
                                    }else if model.localAudioWaiting && !uploads.isActivelySending(at:context.date) {
                                        Text(model.pendingUploads==0 ? "Preparing audio for upload.":"Uploads queued. Attempting transfer.")
                                            .font(.caption).foregroundStyle(DeepTheme.muted)
                                    }
                                    if let retry=uploads.nextRetryAt,retry>context.date {
                                        HStack(spacing:3){Text("Automatic retry in");Text(retry,style:.relative)}
                                            .font(.caption).foregroundStyle(DeepTheme.muted)
                                    }
                                    if let retry=model.collectionRetryAt,retry>context.date {
                                        HStack(spacing:3){Text("Pendant transfer retries in");Text(retry,style:.relative)}
                                            .font(.caption).foregroundStyle(DeepTheme.warning)
                                    }
                                    if model.serverContact.map({context.date.timeIntervalSince($0)>45}) ?? true {
                                        Text(model.serverStatusError ?? "Server status is unverified. Waiting for a fresh response…").font(.caption).foregroundStyle(DeepTheme.muted)
                                    }
                                }
                            }
                            if let cloud=model.serverProgress,cloud.pending>0,cloud.workerAvailable==false {
                                Label("Recordings are saved. The server processor is not responding yet.",systemImage:"exclamationmark.circle")
                                    .font(.caption).foregroundStyle(DeepTheme.warning)
                            }
                            if model.networkName == "Offline" {
                                Label("Offline. Saved recordings will upload when a connection returns.", systemImage: "wifi.slash")
                                    .font(.caption).foregroundStyle(DeepTheme.muted)
                            }
                            ViewThatFits(in: .horizontal) {
                                HStack {
                                    collectionButton
                                    syncButton
                                }.fixedSize(horizontal: true, vertical: false)
                                VStack(alignment: .leading, spacing: 8) { collectionButton; syncButton }
                            }
                        }
                    }
                    DeepCard {
                        VStack(alignment: .leading, spacing: 14) {
                            DeepSectionTitle(title: "Connection", icon: "antenna.radiowaves.left.and.right")
                            if !session.signedIn {
                                Label("Audio continues saving on this iPhone. Sign in on Timeline to resume cloud uploads.",systemImage:"person.crop.circle.badge.exclamationmark")
                                    .font(.subheadline).foregroundStyle(DeepTheme.warning)
                            }
                            if let message=model.recoveryMessage {
                                Text(message).font(.subheadline).foregroundStyle(DeepTheme.warning)
                            }
                            if let warning=model.storageWarning {
                                Label(warning,systemImage:"externaldrive.badge.exclamationmark")
                                    .font(.subheadline).foregroundStyle(DeepTheme.warning)
                            }
                            row("Network", value: model.networkName)
                            Toggle("Use mobile data", isOn: $cellular).font(.subheadline)
                            Text(cellular ? "Recordings can upload over Wi-Fi or mobile data." : "Uploads wait for an unmetered Wi-Fi connection.")
                                .font(.caption).foregroundStyle(DeepTheme.muted)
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
                                        .font(.subheadline).foregroundStyle(DeepTheme.muted)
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
                                    }.buttonStyle(DeepButtonStyle(.secondary)).disabled(reviewing)
                                }
                                if !reviewMessage.isEmpty { Text(reviewMessage).font(.caption).foregroundStyle(DeepTheme.muted) }
                            }
                        }
                    }
                    PendantDiagnosticsView(model:model)
                    if !model.issue.isEmpty {
                        Label(model.issue, systemImage: "exclamationmark.circle").font(.callout).foregroundStyle(DeepTheme.warning)
                    }
                    if model.priorGap {
                        Text("An earlier gap is recorded in your archive. New recordings continue to sync.")
                            .font(.caption).foregroundStyle(DeepTheme.muted)
                    }
                    DeepCard {
                        DisclosureGroup("How syncing works") {
                            VStack(alignment: .leading, spacing: 12) {
                                Text("Original recordings stay on the Pendant until the transcript is saved on the server. The server keeps a recovery copy.")
                                Text("Away from your phone, the Pendant records offline. When it reconnects, syncing resumes automatically. iOS schedules background work; Bluetooth must remain on.")
                            }.font(.caption).foregroundStyle(DeepTheme.muted).padding(.top, 12)
                        }.font(.subheadline.weight(.medium))
                    }
                    if let url = try? session.base().appendingPathComponent("pendant") {
                        Link(destination: url) {
                            Label("Open web archive", systemImage: "arrow.up.right.square").frame(maxWidth: .infinity)
                        }.buttonStyle(DeepButtonStyle(.secondary))
                    }
                }.padding(16)
            }
            .modifier(DeepNavigationStyle()).navigationTitle("Pendant").navigationBarTitleDisplayMode(.inline)
            .refreshable { model.refresh(); await model.sync() }
            .alert("Finish background recovery",isPresented:$state.setupNeedsRelaunch) {
                Button("OK",role:.cancel){}
            } message:{Text("Close Pendant from the app switcher, then reopen it and tap Enable background recovery. Your recordings and pairing stay intact.")}
            .onChange(of: cellular) { _, _ in model.cellularPolicyChanged() }
        }
    }
    private var collectionButton: some View {
        Button(model.enabled ? "Pause collection" : "Resume collection") {
            if model.enabled { model.pause() } else { model.start() }
        }.buttonStyle(DeepButtonStyle())
    }
    private var syncButton: some View {
        Button("Sync now") { model.refresh(); model.retryUploads() }
            .buttonStyle(DeepButtonStyle(.secondary))
    }
    private func transferLabel(at now:Date)->String {
        if !model.enabled {return "Paused"}
        if let retry=model.collectionRetryAt,retry>now{return "Retrying"}
        if !model.isConnected {return "Waiting for Bluetooth"}
        if CollectionFeedback.stale(model.storageObservedAt,now:now) {return "Device status out of date"}
        guard let remaining=model.progress.pagesToDownload else{return "Checking"}
        if remaining==0 {return "No complete pages waiting"}
        if model.savingPages>0 {return "Saving \(model.savingPages) pages"}
        return model.isDeviceTransferActive(at:now) ? "Receiving pages":"Connected · transfer waiting"
    }
    private var uploadLabel:String {
        guard model.pendingAudioKnown else{return "Checking"}
        guard model.localAudioWaiting else{return "Phone queue empty"}
        guard let seconds=model.pendingAudioSeconds else{return "Measuring"}
        return seconds>0 ? AudioTime.text(seconds)+" audio":"Preparing"
    }
    private var processingLabel:String {
        guard let cloud=model.serverProgress else{return "Checking"}
        if cloud.diagnostics?.errorCode != nil {return "Processor retry needed"}
        if cloud.pending==0 {return CollectionFeedback.stale(model.serverContact,now:Date()) ? "Last known: queue empty":"Server queue empty"}
        return cloud.pendingSeconds.map{AudioTime.text($0)+" audio"} ?? "Measuring"
    }
    private func pipeline(_ number:String,title:String,value:String,active:Bool)->some View {
        HStack(spacing:10) {
            Group {
                if active {ProgressView().controlSize(.mini)}
                else{Text(number).font(.caption2)}
            }.frame(width:20,height:20).background(DeepTheme.elevated,in:RoundedRectangle(cornerRadius:5))
            Text(title).foregroundStyle(DeepTheme.muted)
            Spacer(minLength:8)
            Text(value).monospacedDigit().multilineTextAlignment(.trailing)
        }.font(.subheadline)
    }
    private func row(_ title: String, value: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title).foregroundStyle(DeepTheme.muted); Spacer(); Text(value).multilineTextAlignment(.trailing).monospacedDigit()
        }.font(.subheadline)
    }
    private func datedRow(_ title: String, at: Date) -> some View {
        HStack {
            Text(title).foregroundStyle(DeepTheme.muted)
            Spacer()
            Text(at, style: .relative).monospacedDigit().accessibilityLabel(at.formatted())
        }.font(.caption)
    }
}

private struct PendantIdentityView: View {
    let model: CollectorModel
    var body: some View {
        DeepCard {
            HStack(spacing: 16) {
                Image(systemName: "waveform")
                    .font(.system(size: 24, weight: .medium))
                    .foregroundStyle(DeepTheme.accent)
                    .frame(width: 56, height: 56)
                    .background(DeepTheme.accent.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
                VStack(alignment: .leading, spacing: 6) {
                    Text("Your Pendant").font(.headline)
                    HStack(spacing: 6) {
                        Circle().fill(model.isConnected ? DeepTheme.success : DeepTheme.warning)
                            .frame(width: 6, height: 6).accessibilityHidden(true)
                        Text(model.isConnected ? "Connected" : "Waiting to connect")
                            .font(.caption).foregroundStyle(DeepTheme.muted)
                    }
                }
                Spacer(minLength: 4)
                if let battery = model.battery {
                    VStack(alignment: .trailing, spacing: 6) {
                        Text("\(battery.percent)%").font(.title3.weight(.semibold)).monospacedDigit()
                        Label(battery.charging ? "Charging" : "Battery",
                            systemImage: battery.charging ? "bolt.fill" : "battery.75percent")
                            .font(.caption2).foregroundStyle(DeepTheme.muted)
                    }
                }
            }
        }
    }
}
