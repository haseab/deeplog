import SwiftUI
import UIKit

struct PendantDeviceView:View {
    let model:CollectorModel
    @ObservedObject var session:CollectorSession
    @State private var reviewing=false
    @State private var reviewMessage=""
    var body:some View {
        NavigationStack {
            ScrollView {
                VStack(alignment:.leading,spacing:16) {
                    PendantIdentityView(model:model)
                    if let warning=model.storageWarning {
                        NavigationLink(destination:details){Label(warning,systemImage:"exclamationmark.triangle").foregroundStyle(DeepTheme.warning)}
                    }
                    PendantTransferActivityView(model:model)
                    DeepCard {
                        VStack(alignment:.leading,spacing:16) {
                            DeepSectionTitle(title:"Sync",icon:"arrow.triangle.2.circlepath")
                            SwiftUI.TimelineView(.periodic(from:.now,by:3)){_ in
                                let now=Date()
                                VStack(spacing:14) {
                                    stage("Phone → cloud",value:uploadLabel,active:BackgroundUploads.shared.isActivelySending(at:now))
                                    Divider()
                                    stage("Transcription",value:processingLabel(now:now),active:model.isServerWorking(at:now))
                                }
                            }
                            if !model.issue.isEmpty || model.serverStatusError != nil {
                                NavigationLink(destination:details){Label("Sync needs attention",systemImage:"exclamationmark.triangle").foregroundStyle(DeepTheme.warning)}
                            }
                            if model.priorGap {
                                NavigationLink(destination:details){Label("Earlier recording gap",systemImage:"exclamationmark.circle").foregroundStyle(DeepTheme.warning)}
                            }
                            if model.needsAccessorySetup {
                                Button("Enable background recovery"){model.setupAccessory()}.buttonStyle(DeepButtonStyle(.secondary))
                            }
                            Button("Sync now"){model.refresh();model.retryUploads()}.buttonStyle(DeepButtonStyle(.secondary))
                        }
                    }
                    PendantActivityView(model:model)
                    NavigationLink(destination:details){Label("Details & diagnostics",systemImage:"info.circle")}
                        .font(.subheadline).frame(maxWidth:.infinity).padding(.vertical,8)
                }.padding(16)
            }
            .modifier(DeepNavigationStyle()).navigationTitle("Pendant").navigationBarTitleDisplayMode(.inline)
            .refreshable{model.refresh();await model.sync()}
        }
    }
    private var details:some View {
        ScrollView {
            VStack(spacing:16) {
                PendantRecordingLagView(model:model)
                PendantFeedbackView(model:model)
                PendantDiagnosticsView(model:model)
                if let cloud=model.serverProgress,cloud.needsReview>0 {
                    DeepCard {
                        VStack(alignment:.leading,spacing:12) {
                            Text("\(cloud.needsReview) recordings need speech review").font(.subheadline)
                            Button(reviewing ? "Queuing…":"Recheck missed speech") {
                                reviewing=true
                                Task {
                                    do {_ = try await session.post("api/archive/status",body:["action":"recheck"]);reviewMessage="Recheck queued";model.serverContact=nil;await model.sync()}
                                    catch {reviewMessage="Could not queue recheck. Try again."}
                                    reviewing=false
                                }
                            }.buttonStyle(DeepButtonStyle(.secondary)).disabled(reviewing)
                            if !reviewMessage.isEmpty {Text(reviewMessage).font(.caption).foregroundStyle(DeepTheme.muted)}
                        }
                    }
                }
            }.padding(16)
        }.modifier(DeepNavigationStyle()).navigationTitle("Details").navigationBarTitleDisplayMode(.inline)
    }
    private var uploadLabel:String {
        guard model.pendingAudioKnown else{return "Checking"}
        guard model.localAudioWaiting else{return idleQueueLabel(now:Date())}
        return model.pendingAudioSeconds.map{AudioTime.text($0)+" waiting"} ?? "Measuring"
    }
    private func processingLabel(now:Date)->String {
        guard let cloud=model.serverProgress else{return "Checking"}
        if cloud.diagnostics?.errorCode != nil {return "Retrying"}
        if CollectionFeedback.stale(model.serverContact,now:now){return "Status out of date"}
        if cloud.pending==0 {return idleQueueLabel(now:now,phoneWaiting:model.localAudioWaiting || model.pendingUploads>0 || model.savingPages>0)}
        let lag=CollectionFeedback.recordingLag(confirmedThrough:model.processingConfirmedThrough,
            oldestPending:ArchiveTime.date(cloud.diagnostics?.oldestUnprocessedAudioAt),now:now)
        return lag.map{AudioTime.text($0.seconds)+" behind"} ?? cloud.pendingSeconds.map{AudioTime.text($0)+" queued"} ?? "Time unknown"
    }
    private func idleQueueLabel(now:Date,phoneWaiting:Bool=false)->String {
        CollectionFeedback.idleQueueLabel(pendantPages:model.missingPageCount,
            pendantFresh:!CollectionFeedback.stale(model.storageObservedAt,now:now),phoneWaiting:phoneWaiting)
    }
    private func stage(_ title:String,value:String,active:Bool)->some View {
        HStack(spacing:10) {
            if active {ProgressView().controlSize(.mini)}
            Text(title).foregroundStyle(DeepTheme.muted)
            Spacer(minLength:8)
            Text(value).monospacedDigit().multilineTextAlignment(.trailing)
        }.font(.subheadline)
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
                PendantBatteryView(model: model)
            }
        }
    }
}

struct PendantBatteryView: View {
    let model: CollectorModel
    var body: some View {
        if let battery = model.battery {
            TimelineView(.periodic(from: .now, by: 30)) { context in
                let fresh = model.isConnected && !CollectionFeedback.stale(model.batteryObservedAt, now: context.date, after: 180)
                let charging = fresh && battery.charging
                VStack(alignment: .trailing, spacing: 2) {
                    HStack(spacing: 3) {
                        if charging {
                            Image(systemName: "bolt.fill").foregroundStyle(DeepTheme.success).accessibilityHidden(true)
                        }
                        Text("\(battery.percent)%").font(.subheadline.weight(.semibold)).monospacedDigit()
                    }
                    Text(fresh ? battery.chargeStatus.rawValue : "Last seen")
                        .font(.caption2).foregroundStyle(charging ? DeepTheme.success : DeepTheme.muted)
                        .multilineTextAlignment(.trailing)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}
