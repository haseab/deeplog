import SwiftUI
import UniformTypeIdentifiers
#if SWIFT_PACKAGE
import CollectorCore
#endif

struct PendantRecordingLagView:View {
    let model:CollectorModel
    var body:some View {
        SwiftUI.TimelineView(.periodic(from:.now,by:15)){context in
            let lag=CollectionFeedback.recordingLag(confirmedThrough:model.processingConfirmedThrough,
                oldestPending:ArchiveTime.date(model.serverProgress?.diagnostics?.oldestUnprocessedAudioAt),now:context.date)
            let backlog=(model.progress.pagesToDownload ?? 0)>0 || model.localAudioWaiting || (model.serverProgress?.pending ?? 0)>0
            let observed=lag?.isPendingStart==true ? model.serverContact:model.checkpointObservedAt
            let stale=CollectionFeedback.stale(observed,now:context.date)
            DeepCard {
                VStack(alignment:.leading,spacing:10) {
                    Text("Recording catch-up").font(.subheadline.weight(.medium)).foregroundStyle(DeepTheme.muted)
                    if let lag {
                        Text(AudioTime.text(lag.seconds)+(backlog ? " behind":" since last confirmed audio"))
                            .font(.largeTitle.weight(.bold)).monospacedDigit()
                        Text((lag.isPendingStart ? "Oldest known unprocessed recording: ":"Processing confirmed through: ")+lag.since.formatted(date:.abbreviated,time:.shortened))
                            .font(.subheadline)
                        Text("Elapsed recording time, not summed audio duration or an estimate of time to finish. Gaps or silence may be included.")
                            .font(.caption).foregroundStyle(DeepTheme.muted)
                        if !backlog {Text("No backlog is currently reported. Time since the last recording does not prove audio is missing.").font(.caption).foregroundStyle(DeepTheme.muted)}
                        if stale {Label("Last known observation. Waiting for fresh progress.",systemImage:"clock.badge.exclamationmark").font(.caption).foregroundStyle(DeepTheme.warning)}
                        if lag.isPendingStart,(model.progress.pagesToDownload ?? 0)>0 || model.localAudioWaiting {
                            Text("Earlier audio may still be waiting on the Pendant or phone; its recording time is unverified.")
                                .font(.caption).foregroundStyle(DeepTheme.warning)
                        }
                    }else{
                        Text("Catch-up time unverified").font(.title3.weight(.semibold))
                        Text("Waiting for a recording timestamp tied to unfinished audio or the contiguous processed checkpoint.")
                            .font(.caption).foregroundStyle(DeepTheme.muted)
                    }
                }
            }
        }
    }
}

struct PendantFeedbackView:View {
    let model:CollectorModel
    var body:some View {
        SwiftUI.TimelineView(.periodic(from:.now,by:5)){context in
            let fresh = !CollectionFeedback.stale(model.serverContact,now:context.date)
            let error=model.serverProgress?.diagnostics?.errorCode
            DeepCard {
                VStack(alignment:.leading,spacing:12) {
                    Label(CollectionFeedback.summary(connected:model.isConnected,paused:model.manuallyPaused,
                        saving:model.savingPages,devicePages:model.progress.pagesToDownload,serverError:error != nil,serverFresh:fresh,
                        processingEnabled:model.serverProgress?.processingEnabled,workerAvailable:model.serverProgress?.workerAvailable),
                        systemImage:"waveform.path.ecg").font(.headline)
                    if model.captureHealth.needsAttention {
                        Label("The Pendant reported an internal audio capture failure. Newer saved microphone audio has not confirmed recovery.",systemImage:"mic.slash")
                            .foregroundStyle(DeepTheme.warning)
                        if let at=model.captureHealth.faultAt {
                            Text("Device error recorded: "+at.formatted(date:.abbreviated,time:.standard))
                        }
                        Text("Hold the Pendant side button for about two seconds to stop, release, then hold it again to start. Speak nearby and check that the latest saved audio time advances.")
                    }
                    if let pages=model.progress.pagesToDownload,pages>0 {
                        Text("Last observed range beyond the saved checkpoint: \(pages.formatted()) pages.")
                            .foregroundStyle(DeepTheme.warning)
                    }
                    if CollectionFeedback.stale(model.storageObservedAt,now:context.date) {Text("Device storage status needs a fresh observation.").foregroundStyle(DeepTheme.warning)}
                    if model.savingPages>0 {Text("\(model.savingPages.formatted()) page saves in progress. Peak this session: \(model.saveQueuePeak.formatted()).")}
                    if model.serverProgress?.processingEnabled==false {
                        Label((fresh ? "":"Last reported state: ")+"Server transcription is paused. New uploads remain queued until it is enabled.",systemImage:"pause.circle")
                            .foregroundStyle(DeepTheme.warning)
                    } else if fresh,model.serverProgress?.workerAvailable==false {
                        Label("The server processor has no recent heartbeat. Uploaded audio is retained, but retries need a running processor.",systemImage:"exclamationmark.triangle")
                            .foregroundStyle(DeepTheme.warning)
                    }
                    if let error,model.serverProgress?.processingEnabled != false {
                        Label((fresh ? "":"Last reported problem: ")+CollectionFeedback.processingProblem(error),systemImage:"exclamationmark.triangle")
                            .foregroundStyle(DeepTheme.warning)
                        if let retry=ArchiveTime.date(model.serverProgress?.diagnostics?.retryAt) {
                            Text(retry>context.date ? "Server retry scheduled for "+retry.formatted(date:.omitted,time:.standard):
                                model.serverProgress?.workerAvailable==false ? "Retry time has passed; the server processor is unavailable.":"Retry time has passed. Checking for fresh processing progress.")
                        }
                    }
                    if let seconds=model.serverProgress?.diagnostics?.processedAudioSecondsLast15Minutes {
                        Text("Audio processed in last 15 min: "+AudioTime.text(seconds)+String(format:" (%.1f× real time)",seconds/900))
                        Text("Counts newly covered audio, excluding shared overlap. Recording gaps can make catch-up progress different.")
                            .font(.caption).foregroundStyle(DeepTheme.muted)
                    }
                    if !model.issue.isEmpty {Text(model.issue).foregroundStyle(DeepTheme.warning)}
                    if let problem=model.serverStatusError {Text(problem).foregroundStyle(DeepTheme.warning)}
                    else if !fresh {Text("Server status is unverified or out of date.").foregroundStyle(DeepTheme.warning)}
                    Text("A recent receipt does not prove continuous recording. Missing coverage has not been verified.")
                        .foregroundStyle(DeepTheme.muted)
                    if model.priorGap {Label("An earlier recording gap is recorded in the archive.",systemImage:"exclamationmark.circle").foregroundStyle(DeepTheme.warning)}
                }.font(.subheadline)
            }
        }
    }
}

struct PendantDiagnosticsView:View {
    let model:CollectorModel
    @State private var document:DiagnosticDocument?
    @State private var exporting=false
    @State private var preparing=false
    @State private var exportError:String?
    var body:some View {
        DeepCard {
            VStack(alignment:.leading,spacing:14) {
                DeepSectionTitle(title:"Recording coverage & diagnostics",icon:"checklist")
                Text("Duplicates are repeat receipts of pages already saved. Missing counts exclude saved pages beyond gaps. Uploads can continue around a gap; storage release still requires contiguous confirmed coverage.")
                    .font(.caption).foregroundStyle(DeepTheme.muted)
                timestamp("Current stream processed through",model.processingConfirmedThrough)
                timestamp("Oldest known server audio pending",ArchiveTime.date(model.serverProgress?.diagnostics?.oldestUnprocessedAudioAt))
                timestamp("Latest uploaded audio ends",ArchiveTime.date(model.serverProgress?.diagnostics?.latestUploadedAudioAt))
                timestamp("Latest fully processed source ends",ArchiveTime.date(model.serverProgress?.diagnostics?.latestProcessedAudioAt))
                timestamp("Latest saved microphone audio recorded",model.captureHealth.audioAt)
                timestamp("Audio last received on phone",model.lastAudioReceived)
                timestamp("Last upload confirmed",model.lastUpload)
                timestamp("Last transcription completed",ArchiveTime.date(model.serverProgress?.lastCompletedAt))
                timestamp("Server status fetched",model.serverContact)
                if model.serverProgress?.diagnostics==nil {
                    Text("Detailed server recording times and processor errors are unavailable. The server may need an update.")
                        .font(.caption).foregroundStyle(DeepTheme.warning)
                }
                DisclosureGroup("Storage, queues & recovery") {
                    if let cursors=model.transferCursors {
                        fact("Live page",cursors.liveThrough.map{String($0)} ?? "Not received yet")
                        timestamp("Live page saved",cursors.lastLiveAt)
                        fact("Backfill",cursors.backfillActive ? "Reading older pages":"Waiting / caught up")
                        if let cursor=cursors.backfill {
                            fact("Backfill observed","\(cursor.observedCount) / \(cursor.goal-cursor.first+1) pages")
                            fact("Next replay page",cursor.nextPage.map{String($0)} ?? "Range observed")
                        }
                    }
                    fact("Unsuccessful replay passes",String(model.gapRecovery.unsuccessfulPasses))
                    timestamp("Next recovery retry",model.gapRecovery.retryAt)
                    if let pass=model.gapRecovery.active ?? model.gapRecovery.last {
                        fact("Replay result",pass.outcome ?? "In progress")
                        fact("Missing range",String(pass.firstMissing)+" · "+String(pass.missingCount)+" pages")
                        fact("First / highest received",(pass.firstReceived.map{String($0)} ?? "—")+" / "+(pass.highestReceived.map{String($0)} ?? "—"))
                        fact("Firmware / rejected / save errors","\(pass.firmwareErrors) / \(pass.rejected) / \(pass.saveErrors)")
                    }
                    if model.gapRecoverySaveFailed {Text("Recovery log could not be saved.").foregroundStyle(DeepTheme.warning)}
                    VStack(alignment:.leading,spacing:12) {
                        fact("Bluetooth",model.isConnected ? "Connected":"Not connected")
                        fact("Collection intent",model.manuallyPaused ? "Paused by you":"Collect automatically")
                        fact("Device recording state",model.recordingState.map{String($0)+" (device code)"} ?? "Unverified")
                        fact("Retained on Pendant",model.progress.retainedPages.map{$0.formatted()+" pages"} ?? "Unverified")
                        fact("Missing pages on phone",model.missingPageCount.map{$0.formatted()} ?? "Unverified")
                        fact("First missing page",page(model.missingPage))
                        fact("First gap size",model.missingGapPages.formatted()+" pages")
                        timestamp("Device storage observed",model.storageObservedAt)
                        fact("Page saves outstanding",model.savingPages.formatted())
                        fact("Peak saves this session",model.saveQueuePeak.formatted())
                        fact("Last page handling including queue wait",model.lastPageSaveMilliseconds.map{String(format:"%.0f ms",$0)} ?? "Not measured")
                        fact("Last page store operation",model.lastPageStoreMilliseconds.map{String(format:"%.0f ms",$0)} ?? "Not measured")
                        fact("Last page queue wait",model.lastPageQueueMilliseconds.map{String(format:"%.0f ms",$0)} ?? "Not measured")
                        fact("Duplicate pages this session",model.duplicatePages.formatted())
                        fact("Upload batches handed off this session",model.uploadHandoffs.formatted())
                        fact("Durable phone page",page(model.lastDurablePage))
                        fact("Durable server page",page(model.uploadedThrough))
                        fact("Transcribed server page",page(model.transcribedThrough))
                        fact("Release reported to server",page(model.releasedThrough))
                        timestamp("Page checkpoints fetched",model.checkpointObservedAt)
                        Text("Page numbers apply to the current recording stream. A later recording time does not certify missing earlier pages.")
                            .font(.caption).foregroundStyle(DeepTheme.muted)
                        timestamp("Phone queue observed",model.localQueueObservedAt)
                        fact("Phone upload bundles",model.pendingAudioKnown ? model.pendingUploads.formatted():"Checking")
                        fact("Uploads sending",BackgroundUploads.shared.activeTransfers.formatted())
                        fact("Uploads scheduled by iOS",BackgroundUploads.shared.scheduledTransfers.formatted())
                        timestamp("Next upload retry",BackgroundUploads.shared.nextRetryAt)
                        timestamp("Next device retry",model.collectionRetryAt)
                        if let server=model.serverProgress {
                            fact("Server jobs","\(server.queued) queued · \(server.processing) processing · \(server.retry) retry · \(server.failed) failed")
                            fact("No recognized speech",server.needsReview.formatted()+" recordings")
                            fact("Transcription",server.processingEnabled==false ? "Paused":server.processingEnabled==true ? "Enabled":"Unverified")
                            fact("Worker",server.workerAvailable==true ? "Recently seen":server.workerAvailable==false ? "Not recently seen":"Unverified")
                            if let code=server.diagnostics?.errorCode {fact("Processor error code",code)}
                            if let attempts=server.diagnostics?.attempts {fact("Processor retry attempts",attempts.formatted())}
                            if let pipeline=server.diagnostics?.pipeline {
                                fact("Recognition concurrency limit",pipeline.concurrency.map{String($0)} ?? "Unverified")
                                timestamp("Last completed window snapshot",ArchiveTime.date(server.diagnostics?.lastWindowCompletedAt))
                                fact("Download / validation / decode",milliseconds(pipeline.downloadMs)+" / "+milliseconds(pipeline.validationMs)+" / "+milliseconds(pipeline.decodeMs))
                                fact("Provider time across requests",milliseconds(pipeline.providerMs)+" · "+(pipeline.providerRequests.map{String($0)} ?? "?")+" requests")
                                fact("Reused sources / recognitions",(pipeline.decodeCacheHit.map{String($0)} ?? "?")+" / "+(pipeline.recognitionCacheHits.map{String($0)} ?? "?"))
                                Text("Cumulative batch snapshot through this window. Provider durations are summed and can overlap in wall time.")
                                    .font(.caption).foregroundStyle(DeepTheme.muted)
                            }
                            timestamp("Worker heartbeat",ArchiveTime.date(server.workerSeenAt))
                            timestamp("Oldest pending upload created",ArchiveTime.date(server.oldestPendingAt))
                        }
                        if let failure=model.saveFailure {fact("Last save error",failure)}
                        if !model.issue.isEmpty {Text(model.issue).foregroundStyle(DeepTheme.warning)}
                        if let problem=BackgroundUploads.shared.lastProblem {Text(problem).foregroundStyle(DeepTheme.warning)}
                    }.padding(.top,12)
                }.font(.subheadline)
                Button(preparing ? "Preparing diagnostics…":"Export diagnostics") {
                    preparing=true;exportError=nil
                    Task {
                        do {
                            let data=try await model.store.diagnosticExport()
                            var object=(try JSONSerialization.jsonObject(with:data) as? [String:Any]) ?? [:]
                            var recovery=try JSONSerialization.jsonObject(with:JSONEncoder().encode(model.gapRecovery)) as? [String:Any] ?? [:]
                            recovery.removeValue(forKey:"stream")
                            object["gapRecovery"]=recovery
                            if let cursors=model.transferCursors {object["transferCursors"]=try JSONSerialization.jsonObject(with:JSONEncoder().encode(cursors))}
                            object["phoneTransferHistory"]=try JSONSerialization.jsonObject(with:JSONEncoder().encode(model.transferActivity))
                            object["appVersion"]=Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? "Unknown"
                            object["build"]=Bundle.main.object(forInfoDictionaryKey:"CFBundleVersion") as? String ?? "Unknown"
                            object["phoneSavedThrough"]=model.lastDurablePage
                            object["serverUploadedThrough"]=model.uploadedThrough
                            object["serverTranscribedThrough"]=model.transcribedThrough
                            object["processingConfirmedThrough"]=model.processingConfirmedThrough.map{ISO8601DateFormatter().string(from:$0)}
                            object["checkpointObservedAt"]=model.checkpointObservedAt.map{ISO8601DateFormatter().string(from:$0)}
                            object["serverStatusFetchedAt"]=model.serverContact.map{ISO8601DateFormatter().string(from:$0)}
                            if let diagnostics=model.serverProgress?.diagnostics {
                                object["serverDiagnostics"]=try JSONSerialization.jsonObject(with:JSONEncoder().encode(diagnostics))
                            }
                            document=DiagnosticDocument(data:try JSONSerialization.data(withJSONObject:object,options:[.prettyPrinted,.sortedKeys]))
                            exporting=true
                        }catch{exportError="Could not prepare diagnostics. Your recordings were not changed."}
                        preparing=false
                    }
                }.buttonStyle(DeepButtonStyle(.secondary)).disabled(preparing)
                Text("Includes recent connection changes, save queues, transfer results and server checkpoints. Excludes audio, transcripts, account tokens and device identifiers.")
                    .font(.caption).foregroundStyle(DeepTheme.muted)
                if let exportError {Text(exportError).font(.caption).foregroundStyle(DeepTheme.warning)}
            }
        }
        .fileExporter(isPresented:$exporting,document:document,contentType:.json,defaultFilename:"pendant-diagnostics") {result in
            if case .failure = result {exportError="Diagnostics were not exported. You can try again."}
        }
    }
    private func milliseconds(_ value:Double?)->String {value.map{String(format:"%.0f ms",$0)} ?? "Unverified"}
    private func page(_ value:UInt64?)->String {value.map{$0.formatted()} ?? "Unverified"}
    private func fact(_ title:String,_ value:String)->some View {
        VStack(alignment:.leading,spacing:3) {
            Text(title).font(.caption).foregroundStyle(DeepTheme.muted)
            Text(value).font(.subheadline).monospacedDigit().textSelection(.enabled)
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
    private func timestamp(_ title:String,_ value:Date?)->some View {
        fact(title,value?.formatted(date:.abbreviated,time:.standard) ?? "Unverified")
    }
}

struct DiagnosticDocument:FileDocument {
    static var readableContentTypes:[UTType] {[.json]}
    var data:Data
    init(data:Data){self.data=data}
    init(configuration:ReadConfiguration)throws {data=configuration.file.regularFileContents ?? Data()}
    func fileWrapper(configuration:WriteConfiguration)throws->FileWrapper {FileWrapper(regularFileWithContents:data)}
}
