import Foundation
#if canImport(Darwin)
import Darwin
#endif

public struct UploadBundle: Codable, Sendable {
    public let pendantId: String
    public let streamId: String
    public let firstPage: UInt64
    public let pages: [String]
    public let precedingGap: CollectionGap?
}
public struct PendingUpload: Codable, Sendable {
    public let id: String
    public let file: URL
    public let pendant: String
    public let stream: String
    public let first: UInt64
    public let last: UInt64
    public var durationSeconds:Double?=nil
    public var uploaded: Bool
}
public struct CollectorStream: Codable, Sendable {
    public let pendant: String
    public let id: String
    public let first: UInt64
    public var acknowledged: UInt64?
    public var chunks: [PendingUpload]
    public let precedingGap: CollectionGap?
    public var reportedAcknowledged: UInt64? = nil
    public var resetFrom: String? = nil
}
public struct DeviceCounterEvidence: Sendable {
    public let highest: UInt64
    public let first: UInt64
    public let acknowledged: UInt64?
}
public struct PendingAcknowledgement: Sendable {
    public let pendant: String
    public let stream: String
    public let through: UInt64
}
public enum CustodyError: Error {
    case conflictingPage, missingPage, checkpointBeyondLocalCopy, unknownStream, invalidPage
}
public struct PageSaveResult: Sendable {
    public let inserted:Bool
    public let bundled:Bool
    /// Time inside the store actor, excluding the wait to enter it.
    public let serviceMilliseconds:Double
}

public actor PageStore {
    public nonisolated let autoDiscardRequested:Bool
    public nonisolated let initialUnreadableGap:UnreadableGap
    private var unreadableGapRevision:UInt64
    public nonisolated let transferProbeRequested:Bool
    public nonisolated let initialGapRecovery:GapRecovery
    private var gapRecoveryRevision:UInt64
    private var probeBytes=0
    private var probePackets=0
    private var probeRevision:UInt64=0
    private var cursorObservedAt=Date.distantPast
    public nonisolated let initialTransferActivity:TransferActivity
    private var transferActivityRevision:UInt64
    private let root: URL
    private var active: [String:String]
    private var diagnosticHistory:[DiagnosticEvent]?
    // This actor owns all manifest mutations. Cache only validated, durable state;
    // publishing a new value must follow the successful synchronized write.
    private var streams:[String:CollectorStream]=[:]
    private var observedHigh: [String:UInt64] = [:]
    private var rawCoverage:[String:PageCoverage]=[:]
    private var packagedCoverage:[String:PageCoverage]=[:]
    private var discoveredStreams=false
    private struct PageDuration {let seconds:Double?}
    private var rawDurations:[String:[UInt64:PageDuration]]=[:]
    // Operation counts make repeated filesystem work a regression-testable cost.
    struct IOStatistics:Equatable {var directoryScans=0;var unbundledAudioReads=0;var cleanupDeletionAttempts=0}
    private(set) var ioStatistics=IOStatistics()
    public init(root: URL) throws {
        let automaticFile=root.appendingPathComponent("auto-discard-policy-request.json")
        var automatic=false
        if let bytes=try? Data(contentsOf:automaticFile),bytes.count<2048,
           let value=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any],
           value["kind"] as? String == "unreadable-gaps",value["limit"] as? Int == 499,
           let expires=value["expiresAtMs"] as? Double,expires>Date().timeIntervalSince1970*1000,
           expires<Date().addingTimeInterval(1800).timeIntervalSince1970*1000 {
            do{try FileManager.default.removeItem(at:automaticFile);automatic=true}catch{}
        }
        self.autoDiscardRequested=automatic
        let unreadable=(try? Data(contentsOf:root.appendingPathComponent("unreadable-gap.json")))
            .flatMap{try? JSONDecoder().decode(UnreadableGap.self,from:$0)} ?? UnreadableGap()
        self.initialUnreadableGap=unreadable;self.unreadableGapRevision=unreadable.revision
        let request=root.appendingPathComponent("transfer-probe-request.json")
        var requested=false
        if let bytes=try? Data(contentsOf:request),bytes.count<2048,
           let object=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any],
           object["kind"] as? String == "batch-live",
           let expires=object["expiresAtMs"] as? Double,
           expires>Date().timeIntervalSince1970*1000,expires<Date().addingTimeInterval(300).timeIntervalSince1970*1000 {
            do {try FileManager.default.removeItem(at:request);requested=true}catch{}
        }
        self.transferProbeRequested=requested
        let gap=(try? Data(contentsOf:root.appendingPathComponent("gap-recovery.json")))
            .flatMap{try? JSONDecoder().decode(GapRecovery.self,from:$0)} ?? GapRecovery()
        self.initialGapRecovery=gap;self.gapRecoveryRevision=gap.revision
        let history=(try? Data(contentsOf:root.appendingPathComponent("transfer-history.json")))
            .flatMap{try? JSONDecoder().decode(TransferActivity.self,from:$0)}
        let initial=history.flatMap{$0.valid ? $0:nil} ?? TransferActivity()
        self.initialTransferActivity=initial;self.transferActivityRevision=initial.revision
        self.root = root
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let file = root.appendingPathComponent("active.json")
        self.active = FileManager.default.fileExists(atPath:file.path) ? try JSONDecoder().decode([String:String].self, from:Data(contentsOf:file)) : [:]
    }
    public func manualCleanupStep(pendant:String,stream:String,oldest:UInt64,automaticEnabled:Bool=false,at now:Date=Date()) throws -> ManualCleanup.Step? {
        let requestFile=root.appendingPathComponent("manual-cleanup-request.json")
        guard let bytes=try? Data(contentsOf:requestFile),bytes.count<4096,
              let request=try? JSONDecoder().decode(ManualCleanup.self,from:bytes),request.valid else{return nil}
        guard request.automatic != true || automaticEnabled else{return nil}
        let auditFile=root.appendingPathComponent("manual-cleanup-result.json")
        var cleanup=request
        if let audit=try? Data(contentsOf:auditFile),let prior=try? JSONDecoder().decode(ManualCleanup.self,from:audit),prior.id==request.id {cleanup=prior}
        // Completed authorizations cannot act on a later stream or be replayed.
        if cleanup.outcome != nil {return nil}
        guard request.pendant==pendant,request.stream==stream,active[pendant]==stream else{return nil}
        let state=try read(pendant,stream)
        guard (state.acknowledged.map{$0+1} ?? state.first)==request.first else{throw CustodyError.conflictingPage}
        let raw=try rawPages(state),covered=packaged(state)
        let range=request.first...request.last
        let saved=raw.ranges.contains{$0.overlaps(range)} || covered.ranges.contains{$0.overlaps(range)}
        let result=cleanup.step(oldest:oldest,at:now,savedAuthorizedPages:saved)
        // Record the exact command before sending it. Original page files and
        // all server custody claims remain unchanged.
        try save(cleanup,to:auditFile)
        return result
    }
    public func saveUnreadableGap(_ evidence:UnreadableGap) throws {
        guard evidence.revision>=unreadableGapRevision else{return}
        try save(evidence,to:root.appendingPathComponent("unreadable-gap.json"))
        unreadableGapRevision=evidence.revision
    }
    public func authorizeAutomaticDiscard(_ evidence:UnreadableGap,pendant:String,stream:String,oldest:UInt64,lastComplete:UInt64,at now:Date=Date()) throws -> Bool {
        guard evidence.eligible,evidence.pendant==pendant,evidence.stream==stream,
              let range=evidence.bounds,range.lowerBound==oldest,range.upperBound<lastComplete,
              active[pendant]==stream else{return false}
        let state=try read(pendant,stream)
        guard (state.acknowledged.map{$0+1} ?? state.first)==oldest,
              state.chunks.allSatisfy({$0.uploaded}),try nextUnbundled(state)==nil else{return false}
        let missing=try missingPages(pendant:pendant,stream:stream,oldest:oldest,lastComplete:lastComplete)
        guard missing.first==oldest,missing.leadingGap==evidence.count else{return false}
        let requestFile=root.appendingPathComponent("manual-cleanup-request.json")
        if let bytes=try? Data(contentsOf:requestFile),let pending=try? JSONDecoder().decode(ManualCleanup.self,from:bytes),pending.valid,
           pending.expiresAtMs>now.timeIntervalSince1970*1000 {
            let audit=(try? Data(contentsOf:root.appendingPathComponent("manual-cleanup-result.json")))
                .flatMap{try? JSONDecoder().decode(ManualCleanup.self,from:$0)}
            if audit?.id != pending.id || audit?.outcome==nil {return false}
        }
        let request=ManualCleanup(id:UUID().uuidString.lowercased(),pendant:pendant,stream:stream,
            first:range.lowerBound,last:range.upperBound,expiresAtMs:now.addingTimeInterval(900).timeIntervalSince1970*1000,automatic:true)
        let ledgerFile=root.appendingPathComponent("automatic-discard-log.json")
        var ledger=FileManager.default.fileExists(atPath:ledgerFile.path)
            ? try JSONDecoder().decode([AutomaticDiscardRecord].self,from:Data(contentsOf:ledgerFile)):[]
        guard !ledger.contains(where:{$0.request.pendant==pendant && $0.request.stream==stream && $0.request.first==range.lowerBound && $0.request.last==range.upperBound}) else{return false}
        ledger.append(AutomaticDiscardRecord(authorizedAt:now,request:request,evidence:evidence))
        // The evidence and authorization must survive a crash before any delete.
        try save(ledger,to:ledgerFile);try save(request,to:requestFile)
        return true
    }
    public func saveTransferActivity(_ activity:TransferActivity) throws {
        guard activity.valid,activity.revision>=transferActivityRevision else{return}
        try save(activity,to:root.appendingPathComponent("transfer-history.json"))
        transferActivityRevision=activity.revision
    }
    public func saveGapRecovery(_ recovery:GapRecovery) throws {
        guard recovery.revision>=gapRecoveryRevision else{return}
        try save(recovery,to:root.appendingPathComponent("gap-recovery.json"))
        gapRecoveryRevision=recovery.revision
    }
    public func saveTransferProbe(_ probe:TransferModeProbe,revision:UInt64) throws {
        guard revision>=probeRevision else{return}
        try save(probe,to:root.appendingPathComponent("transfer-mode-probe.json"));probeRevision=revision
    }
    public func saveTransferCursors(_ snapshot:TransferCursorSnapshot) throws {
        guard snapshot.observedAt>=cursorObservedAt else{return}
        try save(snapshot,to:root.appendingPathComponent("transfer-cursors.json"));cursorObservedAt=snapshot.observedAt
    }
    public func saveLiveProbePacket(_ payload:Data,run:String) throws {
        guard UUID(uuidString:run) != nil,probePackets<4096,probeBytes+payload.count<=16*1024*1024 else {throw CustodyError.invalidPage}
        let file=root.appendingPathComponent("transfer-probe/"+run+"/"+String(probePackets)+".bin")
        try FileManager.default.createDirectory(at:file.deletingLastPathComponent(),withIntermediateDirectories:true)
        try durable(payload,to:file);probePackets += 1;probeBytes += payload.count
    }
    private func directory(_ pendant: String, _ stream: String) -> URL {
        root.appendingPathComponent(pendant, isDirectory:true).appendingPathComponent(stream, isDirectory:true)
    }
    private func save<T:Encodable>(_ value:T, to file:URL) throws {
        try FileManager.default.createDirectory(at:file.deletingLastPathComponent(), withIntermediateDirectories:true)
        let data=try JSONEncoder().encode(value);try durable(data,to:file)
    }
    private func observation<T:Encodable>(_ value:T,to file:URL) throws {
        try snapshot(JSONEncoder().encode(value),to:file)
    }
    private func snapshot(_ bytes:Data,to file:URL) throws {
        #if os(iOS)
        try bytes.write(to:file,options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
        #else
        try bytes.write(to:file,options:.atomic)
        #endif
    }
    private func durable(_ bytes:Data,to file:URL) throws {
        #if os(iOS)
        try bytes.write(to:file, options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
        #else
        try bytes.write(to:file, options:.atomic)
        #endif
        let handle=try FileHandle(forWritingTo:file);try handle.synchronize();try handle.close()
        #if canImport(Darwin)
        let fd=open(file.deletingLastPathComponent().path,O_RDONLY)
        if fd>=0 { defer {close(fd)};if fsync(fd) != 0 {throw CocoaError(.fileWriteUnknown)} }
        #endif
    }
    private func read(_ pendant:String,_ stream:String) throws -> CollectorStream {
        guard pendant.range(of:"^[a-zA-Z0-9_-]{1,200}$",options:.regularExpression) != nil,
              UUID(uuidString:stream) != nil else {throw CustodyError.unknownStream}
        if let cached=streams[stream] {
            guard cached.pendant==pendant else{throw CustodyError.unknownStream}
            return cached
        }
        let state=try JSONDecoder().decode(CollectorStream.self,from:Data(contentsOf:directory(pendant,stream).appendingPathComponent("stream.json")))
        guard state.pendant==pendant,state.id==stream,state.first<UInt32.max else {throw CustodyError.unknownStream}
        let chunks=try state.chunks.map { chunk -> PendingUpload in
            guard UUID(uuidString:chunk.id) != nil,chunk.pendant==pendant,chunk.stream==stream,
                  chunk.first>=state.first,chunk.last>=chunk.first,chunk.last<UInt32.max else {throw CustodyError.conflictingPage}
            // iOS can relocate the data container during an application update.
            let file=directory(pendant,stream).appendingPathComponent(chunk.id+".upload.json")
            return PendingUpload(id:chunk.id,file:file,pendant:pendant,stream:stream,first:chunk.first,last:chunk.last,durationSeconds:chunk.durationSeconds,uploaded:chunk.uploaded)
        }
        let validated=CollectorStream(pendant:pendant,id:stream,first:state.first,acknowledged:state.acknowledged,chunks:chunks,precedingGap:state.precedingGap,reportedAcknowledged:state.reportedAcknowledged,resetFrom:state.resetFrom)
        streams[stream]=validated
        return validated
    }
    private func write(_ stream:CollectorStream) throws {
        try save(stream,to:directory(stream.pendant,stream.id).appendingPathComponent("stream.json"))
        streams[stream.id]=stream
        packagedCoverage[stream.id]=nil
    }
    public func prepare(pendant:String,first:UInt64,allowGapRecovery:Bool=true) throws -> CollectorStream {
        guard first<UInt32.max else {throw CustodyError.conflictingPage}
        if let id=active[pendant] {
            let state=try read(pendant,id)
            if allowGapRecovery,let next=gapStart(state,deviceOldest:first) {
                return try recoverGap(state,missingFrom:next,deviceOldest:first)
            }
            return state
        }
        let stream=CollectorStream(pendant:pendant,id:UUID().uuidString.lowercased(),first:first,acknowledged:nil,chunks:[],precedingGap:nil)
        try write(stream)
        active[pendant]=stream.id;try save(active,to:root.appendingPathComponent("active.json"))
        return stream
    }
    private func gapStart(_ state:CollectorStream,deviceOldest:UInt64) -> UInt64? {
        let next=packaged(state).missing(in:state.first...UInt64(UInt32.max-1)).first?.lowerBound ?? UInt64(UInt32.max)
        guard deviceOldest>next,state.chunks.allSatisfy({$0.uploaded}),
              !FileManager.default.fileExists(atPath:directory(state.pendant,state.id).appendingPathComponent(String(next)+".bin").path) else {return nil}
        return next
    }
    public func hasStream(pendant:String) -> Bool {active[pendant] != nil}
    /// Counter evidence survives acknowledgements and application restarts.
    public func counterBoundary(pendant:String) throws -> UInt64? {try counterEvidence(pendant:pendant)?.highest}
    public func counterEvidence(pendant:String) throws -> DeviceCounterEvidence? {
        guard let id=active[pendant] else{return nil}
        let state=try read(pendant,id)
        if observedHigh[id]==nil {
            let indices=try FileManager.default.contentsOfDirectory(at:directory(pendant,id),includingPropertiesForKeys:nil)
                .filter{$0.pathExtension=="bin"}.compactMap{UInt64($0.deletingPathExtension().lastPathComponent)}
            observedHigh[id]=indices.max() ?? state.first
        }
        let highest=max(state.first,state.acknowledged ?? state.first,state.chunks.map(\.last).max() ?? state.first,observedHigh[id] ?? state.first)
        return DeviceCounterEvidence(highest:highest,first:state.first,acknowledged:state.acknowledged)
    }
    public func beginResetStream(pendant:String,first:UInt64,newest:UInt64) throws -> CollectorStream {
        guard first<=newest,newest<UInt32.max else{throw CustodyError.conflictingPage}
        guard let oldID=active[pendant] else{return try beginStream(pendant:pendant,first:first)}
        let old=try read(pendant,oldID)
        struct Transition:Codable {
            let pendant:String
            let previousStream:String
            let stream:String
            let first:UInt64
            let newest:UInt64
            let observedAt:String
        }
        let ledger=root.appendingPathComponent("device-resets.json")
        var history=FileManager.default.fileExists(atPath:ledger.path) ? try JSONDecoder().decode([Transition].self,from:Data(contentsOf:ledger)):[]
        let transition:Transition
        if let pending=history.last(where:{$0.pendant==pendant && $0.previousStream==old.id && $0.first==first}) {
            transition=pending
        }else{
            transition=Transition(pendant:pendant,previousStream:old.id,stream:UUID().uuidString.lowercased(),
                first:first,newest:newest,observedAt:ISO8601DateFormatter().string(from:Date()))
            history.append(transition)
            try save(history,to:ledger)
        }
        let file=directory(pendant,transition.stream).appendingPathComponent("stream.json")
        let state:CollectorStream
        if FileManager.default.fileExists(atPath:file.path) {state=try read(pendant,transition.stream)}
        else{
            state=CollectorStream(pendant:pendant,id:transition.stream,first:transition.first,acknowledged:nil,chunks:[],precedingGap:nil,resetFrom:old.id)
            try write(state)
        }
        let previous=active
        active[pendant]=state.id
        do{try save(active,to:root.appendingPathComponent("active.json"))}
        catch{active=previous;throw error}
        return state
    }
    public func needsGapRecovery(pendant:String,deviceOldest:UInt64) throws -> Bool {
        guard let id=active[pendant] else{return false}
        return gapStart(try read(pendant,id),deviceOldest:deviceOldest) != nil
    }
    public func observeDevice(_ storage:Wire.Storage) throws {
        struct Observation:Encodable {let observedAt:String;let storage:Wire.Storage}
        try observation(Observation(observedAt:ISO8601DateFormatter().string(from:Date()),storage:storage),to:root.appendingPathComponent("device-state.json"))
    }
    public func observeConnection(radio:String,authorization:String,collecting:Bool,connected:Bool,lastContact:Date?,backgroundRecovery:Bool=false,setupNeeded:Bool=false,audioReceivedAt:Date?=nil,diagnostics:CollectionDiagnostics?=nil) throws {
        struct Observation:Encodable {
            let observedAt:String
            let radio:String
            let authorization:String
            let collecting:Bool
            let connected:Bool
            let lastDeviceContact:String?
            let lastAudioReceived:String?
            let backgroundRecoveryEnabled:Bool
            let accessorySetupNeeded:Bool
            let diagnostics:CollectionDiagnostics?
        }
        let formatter=ISO8601DateFormatter()
        try observation(Observation(observedAt:formatter.string(from:Date()),radio:radio,authorization:authorization,
            collecting:collecting,connected:connected,lastDeviceContact:lastContact.map{formatter.string(from:$0)},lastAudioReceived:audioReceivedAt.map{formatter.string(from:$0)},
            backgroundRecoveryEnabled:backgroundRecovery,accessorySetupNeeded:setupNeeded,diagnostics:diagnostics),
            to:root.appendingPathComponent("connection-state.json"))
        let historyURL=root.appendingPathComponent("diagnostic-events.json")
        if diagnosticHistory==nil {diagnosticHistory=(try? JSONDecoder().decode([DiagnosticEvent].self,from:Data(contentsOf:historyURL))) ?? []}
        let event=DiagnosticEvent(at:formatter.string(from:Date()),radio:radio,connected:connected,collecting:collecting,diagnostics:diagnostics)
        let last=diagnosticHistory?.last
        // Keep transitions, not periodic copies of unchanged timestamps.
        if last?.radio != radio || last?.connected != connected || last?.collecting != collecting || last?.diagnostics != diagnostics {
            diagnosticHistory=Array(((diagnosticHistory ?? [])+[event]).suffix(128))
            try observation(diagnosticHistory,to:historyURL)
        }
    }
    public func diagnosticExport() throws -> Data {
        var result:[String:Any]=["formatVersion":1,"exportedAt":ISO8601DateFormatter().string(from:Date())]
        func metadata(_ object:[String:Any])->[String:Any] {
            var safe=object
            if let storage=object["storage"] as? [String:Any] {
                safe["storage"]=storage.filter{["oldest","newest","free","total","recordingState","battery"].contains($0.key)}
            }
            if let diagnostic=object["diagnostics"] as? [String:Any] {
                safe["diagnostics"]=diagnostic.filter{["captureFaultCode","captureFaultAt","latestCapturedAudioAt","manuallyPaused","transferActive","pendingUploads","pendingAudioSeconds","activeUploads","scheduledUploads","nextUploadRetryAt","collectionRetryAt","uploadProblem","issue","saveFailure","savingPages","peakSavingPages","lastPageSaveMilliseconds","lastPageStoreMilliseconds","lastPageQueueMilliseconds","duplicatePages","uploadHandoffs","missingPages","firstMissingPage","firstMissingRangePages","automaticDiscardLimit","unreadableCompletePasses","unreadableReconnectSeen"].contains($0.key)}
            }
            return safe
        }
        for (name,keys) in [
            ("connection-state",["observedAt","radio","authorization","collecting","connected","lastDeviceContact","lastAudioReceived","backgroundRecoveryEnabled","accessorySetupNeeded","diagnostics"]),
            ("device-state",["observedAt","storage"])
        ] {
            if let data=try? Data(contentsOf:root.appendingPathComponent(name+".json")),
               let object=try? JSONSerialization.jsonObject(with:data) as? [String:Any] {
                result[name]=metadata(object.filter{keys.contains($0.key)})
            }
        }
        for (name,keys) in [
            ("transfer-events",["observedAt","cellular","httpStatus","stored","transport","inBackground"]),
            ("diagnostic-events",["at","radio","connected","collecting","diagnostics"])
        ] {
            if let data=try? Data(contentsOf:root.appendingPathComponent(name+".json")),
               let events=try? JSONSerialization.jsonObject(with:data) as? [[String:Any]] {
                result[name]=events.suffix(128).map{event in metadata(event.filter{keys.contains($0.key)})}
            }
        }
        return try JSONSerialization.data(withJSONObject:result,options:[.prettyPrinted,.sortedKeys])
    }
    public func observeUpload(cellular:Bool?,httpStatus:Int?,stored:Bool,transport:String?=nil,inBackground:Bool?=nil,chunkID:String?=nil) throws {
        struct Observation:Codable {
            let observedAt:String
            let cellular:Bool?
            let httpStatus:Int?
            let stored:Bool
            let transport:String?
            let inBackground:Bool?
            let chunkID:String?
        }
        let event=Observation(observedAt:ISO8601DateFormatter().string(from:Date()),cellular:cellular,httpStatus:httpStatus,stored:stored,
            transport:transport,inBackground:inBackground,chunkID:chunkID)
        try observation(event,to:root.appendingPathComponent("last-upload-status.json"))
        let file=root.appendingPathComponent("transfer-events.json")
        var history=(try? JSONDecoder().decode([Observation].self,from:Data(contentsOf:file))) ?? []
        history.append(event)
        try observation(Array(history.suffix(128)),to:file)
    }
    private func recoverGap(_ old:CollectorStream,missingFrom:UInt64,deviceOldest:UInt64) throws -> CollectorStream {
        let folder=directory(old.pendant,old.id)
        let files=try FileManager.default.contentsOfDirectory(at:folder,includingPropertiesForKeys:nil)
        let indices=files.filter{$0.pathExtension=="bin"}.compactMap{UInt64($0.deletingPathExtension().lastPathComponent)}.filter{$0>=missingFrom}.sorted()
        let origin=min(indices.first ?? deviceOldest,deviceOldest)
        guard origin>missingFrom else {throw CustodyError.conflictingPage}
        let ledgerFile=root.appendingPathComponent("gaps.json")
        var gaps=FileManager.default.fileExists(atPath:ledgerFile.path) ? try JSONDecoder().decode([SavedCollectionGap].self,from:Data(contentsOf:ledgerFile)) : []
        let saved:SavedCollectionGap
        if let prior=gaps.first(where:{$0.gap.previousStreamId==old.id && $0.gap.firstMissingPage==missingFrom && $0.firstPage==origin}) {
            saved=prior
        }else{
            let formatter=ISO8601DateFormatter();formatter.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
            let gap=CollectionGap(previousStreamId:old.id,firstMissingPage:missingFrom,lastMissingPage:origin-1,observedAt:formatter.string(from:Date()))
            saved=SavedCollectionGap(streamId:UUID().uuidString.lowercased(),firstPage:origin,gap:gap)
            gaps.append(saved)
            // Persist the transition identity before copying, so an interrupted
            // transition retries the same stream without discarding the source.
            try save(gaps,to:ledgerFile)
        }
        guard UUID(uuidString:saved.streamId) != nil else {throw CustodyError.unknownStream}
        let state=CollectorStream(pendant:old.pendant,id:saved.streamId,first:origin,acknowledged:nil,chunks:[],precedingGap:saved.gap)
        let destination=directory(old.pendant,state.id)
        for index in indices where index>=origin {
            let bytes=try Data(contentsOf:folder.appendingPathComponent(String(index)+".bin"))
            let file=destination.appendingPathComponent(String(index)+".bin")
            if FileManager.default.fileExists(atPath:file.path) {
                guard try Data(contentsOf:file)==bytes else {throw CustodyError.conflictingPage}
            }else{try durableCopy(bytes,to:file)}
        }
        try write(state)
        let previous=active
        active[old.pendant]=state.id
        do{try save(active,to:root.appendingPathComponent("active.json"))}
        catch{active=previous;throw error}
        // The previous stream and every original page remain intact. Its server
        // checkpoint is never advanced across the observed missing range.
        return state
    }
    private func durableCopy(_ bytes:Data,to file:URL) throws {
        try FileManager.default.createDirectory(at:file.deletingLastPathComponent(),withIntermediateDirectories:true)
        try durable(bytes,to:file)
    }
    public func beginStream(pendant:String,first:UInt64) throws -> CollectorStream {
        guard first<UInt32.max else {throw CustodyError.conflictingPage}
        let state=CollectorStream(pendant:pendant,id:UUID().uuidString.lowercased(),first:first,acknowledged:nil,chunks:[],precedingGap:nil)
        try write(state)
        let previous=active
        active[pendant]=state.id
        do{try save(active,to:root.appendingPathComponent("active.json"))}
        catch{active=previous;throw error}
        return state
    }
    private func savedStreams() throws -> [CollectorStream] {
        if discoveredStreams {return streams.values.filter{active[$0.pendant] != nil}}
        var states=[CollectorStream]()
        for pendant in active.keys {
            let parent=root.appendingPathComponent(pendant,isDirectory:true)
            ioStatistics.directoryScans+=1
            for folder in try FileManager.default.contentsOfDirectory(at:parent,includingPropertiesForKeys:nil) {
                let id=folder.lastPathComponent
                guard UUID(uuidString:id) != nil,
                      FileManager.default.fileExists(atPath:folder.appendingPathComponent("stream.json").path) else {continue}
                states.append(try read(pendant,id))
            }
        }
        discoveredStreams=true
        return states
    }
    private func rawPages(_ state:CollectorStream) throws -> PageCoverage {
        if let cached=rawCoverage[state.id] {return cached}
        ioStatistics.directoryScans+=1
        let names=try FileManager.default.contentsOfDirectory(atPath:directory(state.pendant,state.id).path)
        let coverage=PageCoverage(indices:names.filter{$0.hasSuffix(".bin")}.compactMap{UInt64(String($0.dropLast(4)))})
        rawCoverage[state.id]=coverage;return coverage
    }
    private func packaged(_ state:CollectorStream)->PageCoverage {
        if let cached=packagedCoverage[state.id] {return cached}
        var coverage=PageCoverage()
        for chunk in state.chunks {coverage.insert(chunk.first...chunk.last)}
        if let ack=state.acknowledged,ack>=state.first {coverage.insert(state.first...ack)}
        packagedCoverage[state.id]=coverage;return coverage
    }
    private func nextUnbundled(_ state:CollectorStream,minimumPages:Int=1) throws -> ClosedRange<UInt64>? {
        let stored=try rawPages(state),covered=packaged(state)
        if state.first==0,state.acknowledged==nil,state.chunks.isEmpty,!stored.ranges.contains(where:{$0.contains(0)}) {return nil}
        let prefix=covered.missing(in:state.first...UInt64(UInt32.max-1)).first?.lowerBound
        let activeStream=active[state.pendant]==state.id
        for range in stored.ranges where range.upperBound>=state.first {
            if let first=covered.missing(in:max(state.first,range.lowerBound)...range.upperBound).first(where:{
                (activeStream || $0.lowerBound==prefix) && $0.upperBound-$0.lowerBound+1>=UInt64(max(1,minimumPages))
            }) {return first}
        }
        return nil
    }
    public func missingPages(pendant:String,stream:String,oldest:UInt64,lastComplete:UInt64) throws -> MissingPages {
        guard lastComplete>=oldest,lastComplete<UInt32.max else{return MissingPages(count:0,saved:0,first:nil,leadingGap:0,ranges:[])}
        let state=try read(pendant,stream)
        var stored=try rawPages(state)
        if let ack=state.acknowledged,ack>=oldest {stored.insert(oldest...ack)}
        let ranges=stored.missing(in:oldest...lastComplete)
        let missing=ranges.reduce(UInt64(0)){$0+$1.upperBound-$1.lowerBound+1}
        return MissingPages(count:missing,saved:lastComplete-oldest+1-missing,first:ranges.first?.lowerBound,
            leadingGap:ranges.first.map{$0.upperBound-$0.lowerBound+1} ?? 0,ranges:ranges)
    }
    public func append(_ payload:Data,index:UInt64,pendant:String,stream:String) throws -> Bool {
        if case .rejected = Wire.storageReceipt(payload) {throw CustodyError.invalidPage}
        let state=try read(pendant,stream)
        if let ack=state.acknowledged,index<=ack {return false}
        guard index>=state.first else {throw CustodyError.conflictingPage}
        let file=directory(pendant,stream).appendingPathComponent(String(index)+".bin")
        if FileManager.default.fileExists(atPath:file.path) {
            let previous=try Data(contentsOf:file)
            guard previous==payload || Wire.sameStoragePage(previous,payload) else {
                var diagnostic=Wire.pageComparison(previous,payload)
                diagnostic["pageIndex"]=String(index)
                try? save(diagnostic,to:root.appendingPathComponent("page-conflict.json"))
                throw CustodyError.conflictingPage
            }
            return false
        }
        try durable(payload,to:file)
        if rawCoverage[stream] != nil {rawCoverage[stream]!.insert(index...index)}
        observedHigh[stream] = max(observedHigh[stream] ?? index,index)
        return true
    }
    /// Hand off complete batches while arrivals continue. Waiting for the app's
    /// entire save queue to drain can starve uploads indefinitely under load.
    /// Both the raw page and bundle manifest are durable before returning.
    public func appendForCollection(_ payload:Data,index:UInt64,pendant:String,stream:String,minimumPages:Int=96) throws -> PageSaveResult {
        let started=Date()
        let inserted=try append(payload,index:index,pendant:pendant,stream:stream)
        let threshold=max(1,min(96,minimumPages))
        let state=try read(pendant,stream)
        let ready=try nextUnbundled(state,minimumPages:threshold) != nil
        let bundled=ready ? try bundle(pendant:pendant,stream:stream,minimumPages:threshold) != nil:false
        return PageSaveResult(inserted:inserted,bundled:bundled,serviceMilliseconds:Date().timeIntervalSince(started)*1000)
    }
    public func bundle(pendant:String,stream:String,minimumPages:Int=1) throws -> PendingUpload? {
        var state=try read(pendant,stream)
        guard let available=try nextUnbundled(state,minimumPages:minimumPages) else{return nil}
        let start=available.lowerBound
        let folder=directory(pendant,stream)
        var pages=[String]();var last=start;var seconds:Double?=0
        for index in start...min(available.upperBound,start+95) {
            let file=folder.appendingPathComponent(String(index)+".bin")
            guard FileManager.default.fileExists(atPath:file.path) else {break}
            let bytes=try Data(contentsOf:file)
            let encoded=bytes.base64EncodedString()
            // Leave room for JSON metadata under the server's 2 MB object limit.
            if !pages.isEmpty && pages.reduce(0,{$0+$1.utf8.count})+encoded.utf8.count>1_900_000 {break}
            if let duration=Wire.audioDuration(bytes),let prior=seconds {seconds=prior+duration}else{seconds=nil}
            pages.append(encoded);last=index
        }
        guard !pages.isEmpty,(pages.count>=minimumPages || pages.reduce(0,{$0+$1.utf8.count})>1_800_000) else {return nil}
        let id=UUID().uuidString.lowercased(),file=folder.appendingPathComponent(id+".upload.json")
        try save(UploadBundle(pendantId:pendant,streamId:stream,firstPage:state.first,pages:pages,precedingGap:state.precedingGap),to:file)
        let upload=PendingUpload(id:id,file:file,pendant:pendant,stream:stream,first:start,last:last,durationSeconds:seconds,uploaded:false)
        var coverage=packaged(state)
        state.chunks.append(upload);try write(state)
        coverage.insert(start...last);packagedCoverage[state.id]=coverage
        if var durations=rawDurations[state.id] {
            for index in start...last {durations[index]=nil}
            rawDurations[state.id]=durations
        }
        return upload
    }
    public func resolveInitialOrigin(pendant:String,stream:String,readThrough:UInt64) throws -> CollectorStream {
        let state=try read(pendant,stream)
        // Freshly reset devices can report zero before emitting their first page
        // at one. Resolve only an unused origin after a complete, durable read.
        guard state.first==0,state.acknowledged==nil,state.chunks.isEmpty,
              readThrough>=1,readThrough<UInt32.max else{return state}
        let folder=directory(pendant,stream)
        let indices=try FileManager.default.contentsOfDirectory(at:folder,includingPropertiesForKeys:nil)
            .filter{$0.pathExtension=="bin"}.compactMap{UInt64($0.deletingPathExtension().lastPathComponent)}.sorted()
        guard indices.first==1,indices.last.map({$0>=readThrough})==true else{return state}
        let prefix=indices.prefix(while:{$0<=readThrough})
        guard UInt64(prefix.count)==readThrough,
              prefix.enumerated().allSatisfy({UInt64($0.offset)+1==$0.element}) else{return state}
        struct OriginObservation:Codable {
            let previous:CollectorStream
            let firstReceived:UInt64
            let completedReadThrough:UInt64
            let observedAt:String
        }
        // Retain the provisional origin explicitly. No page zero is certified.
        let observation=OriginObservation(previous:state,firstReceived:1,completedReadThrough:readThrough,
            observedAt:ISO8601DateFormatter().string(from:Date()))
        try save(observation,to:folder.appendingPathComponent("initial-origin.json"))
        let resolved=CollectorStream(pendant:state.pendant,id:state.id,first:1,acknowledged:nil,chunks:[],precedingGap:state.precedingGap)
        try write(resolved)
        return resolved
    }
    public func localPageCount() throws -> Int {
        var count=0
        for (pendant,id) in active {
            let state=try read(pendant,id)
            count+=try rawPages(state).ranges.reduce(0){$0+Int($1.upperBound-$1.lowerBound+1)}
        }
        return count
    }
    public func saveActivityStatus(_ data:Data) throws {
        try snapshot(data,to:root.appendingPathComponent("activity-status.json"))
    }
    public func activityStatus() throws -> Data? {
        let file=root.appendingPathComponent("activity-status.json")
        return FileManager.default.fileExists(atPath:file.path) ? try Data(contentsOf:file):nil
    }
    private func hasDurableRecoveryCopy(_ bytes:Data,index:UInt64,source:CollectorStream,destinations:[CollectorStream])->Bool {
        for destination in destinations where destination.pendant==source.pendant && index>=destination.first {
            if destination.chunks.contains(where:{$0.first<=index && $0.last>=index && $0.uploaded}) {return true}
            let raw=directory(destination.pendant,destination.id).appendingPathComponent(String(index)+".bin")
            if let copy=try? Data(contentsOf:raw),copy==bytes {return true}
            for chunk in destination.chunks where chunk.first<=index && chunk.last>=index {
                if let data=try? Data(contentsOf:chunk.file),
                   let bundle=try? JSONDecoder().decode(UploadBundle.self,from:data) {
                    let offset=Int(index-chunk.first)
                    if bundle.pages.indices.contains(offset),let copy=Data(base64Encoded:bundle.pages[offset]),copy==bytes {return true}
                }
            }
        }
        return false
    }
    /// Includes newly saved audio before bundle creation, excludes every uploaded range.
    public func pendingAudio() throws -> PendingAudio {
        var total=0.0,known=true,hasRecordings=false
        let states=try savedStreams()
        var recoveries=[String:[CollectorStream]]()
        for state in states {
            if let previous=state.precedingGap?.previousStreamId {recoveries[previous,default:[]].append(state)}
        }
        for state in states {
            let ranges=state.chunks.sorted{$0.first<$1.first}
            for chunk in ranges where !chunk.uploaded {
                hasRecordings=true
                if let seconds=chunk.durationSeconds {total+=seconds}
                else if let data=try? Data(contentsOf:chunk.file),
                        let bundle=try? JSONDecoder().decode(UploadBundle.self,from:data) {
                    for raw in bundle.pages {
                        if let bytes=Data(base64Encoded:raw),let seconds=Wire.audioDuration(bytes){total+=seconds}
                        else{known=false}
                    }
                }else{known=false}
            }
            let folder=directory(state.pendant,state.id),covered=packaged(state)
            let destinations=recoveries[state.id] ?? []
            for raw in try rawPages(state).ranges {
                for unbundled in covered.missing(in:raw) {
                    for index in unbundled {
                        if destinations.contains(where:{$0.pendant==state.pendant && index>=$0.first && $0.chunks.contains(where:{$0.uploaded && $0.first<=index && $0.last>=index})}) {continue}
                        let duration:PageDuration
                        if destinations.isEmpty,let cached=rawDurations[state.id]?[index] {duration=cached}
                        else {
                            ioStatistics.unbundledAudioReads+=1
                            let bytes=try Data(contentsOf:folder.appendingPathComponent(String(index)+".bin"))
                            if hasDurableRecoveryCopy(bytes,index:index,source:state,destinations:destinations) {continue}
                            duration=PageDuration(seconds:Wire.audioDuration(bytes))
                            if destinations.isEmpty {rawDurations[state.id,default:[:]][index]=duration}
                        }
                        hasRecordings=true
                        if let seconds=duration.seconds {total+=seconds}else{known=false}
                    }
                }
            }
        }
        return PendingAudio(seconds:known ? total:nil,hasRecordings:hasRecordings)
    }
    public func pending() throws -> [PendingUpload] {
        var uploads=[PendingUpload]()
        for state in try savedStreams() {uploads += state.chunks.filter{!$0.uploaded}}
        return uploads.sorted{$0.first<$1.first}
    }
    /// Rebuild interrupted handoffs from durable pages in every retained stream.
    public func recoverBundles() throws {
        for state in try savedStreams() {
            for chunk in state.chunks where !chunk.uploaded && !FileManager.default.fileExists(atPath:chunk.file.path) {
                var pages=[String]()
                for index in chunk.first...chunk.last {
                    let raw=directory(state.pendant,state.id).appendingPathComponent(String(index)+".bin")
                    guard FileManager.default.fileExists(atPath:raw.path) else {throw CustodyError.missingPage}
                    pages.append(try Data(contentsOf:raw).base64EncodedString())
                }
                try save(UploadBundle(pendantId:state.pendant,streamId:state.id,firstPage:state.first,pages:pages,precedingGap:state.precedingGap),to:chunk.file)
            }
            while try bundle(pendant:state.pendant,stream:state.id) != nil {}
        }
    }
    public func savedThrough(pendant:String,stream:String) throws -> UInt64? {
        let state=try read(pendant,stream)
        var next=state.acknowledged.map{$0+1} ?? state.first
        for chunk in state.chunks.sorted(by:{$0.first<$1.first}) {
            if chunk.last<next {continue}
            guard chunk.first<=next else {break}
            next=chunk.last+1
        }
        // Merge durable intervals rather than stat every retained file on every tick.
        var coverage=packaged(state)
        for range in try rawPages(state).ranges {coverage.insert(range)}
        for range in coverage.ranges {
            if range.upperBound<next {continue}
            guard range.lowerBound<=next else{break}
            next=range.upperBound+1
        }
        return next>state.first ? next-1:nil
    }
    public func markUploaded(id:String) throws {
        for saved in try savedStreams() {
            var state=saved
            if let index=state.chunks.firstIndex(where:{$0.id==id}) {
                state.chunks[index].uploaded=true;try write(state);return
            }
        }
        throw CustodyError.unknownStream
    }
    /// Durable outbox: a failed cloud report must not hold the Bluetooth ACK latch.
    public func pendingAcknowledgements() throws -> [PendingAcknowledgement] {
        try savedStreams().compactMap { state in
            guard let through=state.acknowledged,
                  state.reportedAcknowledged.map({$0<through}) ?? true else{return nil}
            return PendingAcknowledgement(pendant:state.pendant,stream:state.id,through:through)
        }
    }
    public func markAcknowledgementReported(pendant:String,stream:String,through:UInt64) throws {
        var state=try read(pendant,stream)
        guard let acknowledged=state.acknowledged,through<=acknowledged else{throw CustodyError.checkpointBeyondLocalCopy}
        if state.reportedAcknowledged.map({$0>=through})==true{return}
        state.reportedAcknowledged=through
        try write(state)
    }
    public func maximumAcknowledgement(pendant:String,stream:String,transcribed:UInt64) throws -> UInt64? {
        let state=try read(pendant,stream)
        var next=state.acknowledged.map{$0+1} ?? state.first
        for chunk in state.chunks.sorted(by:{$0.first<$1.first}) {
            if chunk.last<next {continue}
            guard chunk.first<=next,chunk.uploaded,chunk.last<=transcribed else {break}
            next=chunk.last+1
        }
        guard next>state.first else {return nil}
        if let ack=state.acknowledged,next-1<=ack {return nil}
        return next-1
    }
    public func confirmAcknowledgement(pendant:String,stream:String,through:UInt64,verifiedThrough:UInt64) throws {
        var state=try read(pendant,stream)
        guard let safe=try maximumAcknowledgement(pendant:pendant,stream:stream,transcribed:verifiedThrough),through<=verifiedThrough,safe>=through else {
            if let ack=state.acknowledged,through<=ack {return}
            throw CustodyError.checkpointBeyondLocalCopy
        }
        state.acknowledged=through;try write(state)
        cleanupConfirmedFiles(state)
        // A failed deletion remains visible when this index is rebuilt once.
        rawCoverage[state.id]=nil;rawDurations[state.id]=nil
    }
    private func cleanupConfirmedFiles(_ state:CollectorStream) {
        guard let through=state.acknowledged else{return}
        let folder=directory(state.pendant,state.id)
        // Manifests retain their history. The directory contains only the small
        // outstanding tail. Never issue a remove for every historical manifest.
        ioStatistics.directoryScans+=1
        guard let names=try? FileManager.default.contentsOfDirectory(atPath:folder.path) else{return}
        let confirmed=Set(state.chunks.lazy.filter{$0.uploaded && $0.last<=through}.map(\.id))
        // Keep app-owned writes separate from imported recovery files.
        // An imported directory can be readable but deny moves into it.
        let cache=root.appendingPathComponent("RecentReleases",isDirectory:true)
        var changed=false
        for name in names {
            let raw=name.hasSuffix(".bin") ? UInt64(String(name.dropLast(4))):nil
            let upload=name.hasSuffix(".upload.json") ? String(name.dropLast(12)):nil
            guard raw.map({$0>=state.first && $0<=through})==true || upload.map({confirmed.contains($0)})==true else{continue}
            let file=folder.appendingPathComponent(name)
            ioStatistics.cleanupDeletionAttempts+=1
            if upload != nil {
                // Retain a bounded recovery window outside the upload queue.
                // An older page counter can reappear after a confirmed release.
                do {
                    try FileManager.default.createDirectory(at:cache,withIntermediateDirectories:true)
                    var destination=cache.appendingPathComponent(name)
                    try FileManager.default.moveItem(at:file,to:destination)
                    changed=true
                    var flags=URLResourceValues()
                    flags.isExcludedFromBackup=true
                    try? destination.setResourceValues(flags)
                    continue
                } catch {
                    // The original server copy is already confirmed. Cache
                    // availability must never block normal cleanup.
                }
            }
            #if canImport(Darwin)
            // These are owned regular files. unlink avoids Foundation's recursive
            // tree-walk setup and cannot recursively remove an unexpected folder.
            _=unlink(file.path)
            #else
            try? FileManager.default.removeItem(at:file)
            #endif
        }
        if changed {trimReleaseCache(cache)}
    }

    private func trimReleaseCache(_ folder:URL) {
        let keys:Set<URLResourceKey>=[.contentModificationDateKey,.fileSizeKey,.isRegularFileKey]
        guard let files=try? FileManager.default.contentsOfDirectory(at:folder,includingPropertiesForKeys:Array(keys)) else{return}
        let entries=files.compactMap { url -> (URL,Date,Int)? in
            guard url.lastPathComponent.hasSuffix(".upload.json"),
                  UUID(uuidString:String(url.lastPathComponent.dropLast(12))) != nil,
                  let info=try? url.resourceValues(forKeys:keys),info.isRegularFile==true,
                  let date=info.contentModificationDate,let size=info.fileSize else{return nil}
            return (url,date,size)
        }.sorted{$0.1>$1.1}
        var remaining=32*1024*1024
        for (url,_,size) in entries {
            if size>remaining {try? FileManager.default.removeItem(at:url)}
            else {remaining-=size}
        }
    }
}

extension PageStore {
    /// A counter rollback can create several streams while the same flash
    /// pages remain on the device. Never identify a recording by index alone.
    /// Restore only original bytes, never upload flags or checkpoint values.
    func restoreResetPrefix(pendant:String,stream:String,oldest:UInt64,lastComplete:UInt64) throws -> Int {
        let current=try read(pendant,stream)
        guard active[pendant]==stream,current.resetFrom != nil,current.first==oldest,
              current.acknowledged==nil,lastComplete<UInt32.max,lastComplete>oldest,
              let firstSaved=try rawPages(current).ranges.first,
              firstSaved.lowerBound>oldest,firstSaved.lowerBound-oldest<=4096,
              min(firstSaved.upperBound,lastComplete)>=firstSaved.lowerBound+15,
              !current.chunks.contains(where:{$0.first<firstSaved.lowerBound}) else{return 0}
        let boundary=firstSaved.lowerBound
        let end=boundary+15
        var parent=current.resetFrom
        var seen:Set<String>=[stream]
        while let id=parent,seen.count<=8,seen.insert(id).inserted {
            let source=try read(pendant,id)
            parent=source.resetFrom
            guard source.first<=oldest,source.chunks.contains(where:{$0.first<=oldest && $0.last>=oldest}),
                  (source.acknowledged.map{$0+1} ?? source.first)>=oldest else{continue}
            var pages=[Data]()
            var next=oldest
            for chunk in source.chunks.sorted(by:{$0.first<$1.first}) where chunk.last>=oldest && chunk.first<=end {
                let recent=root.appendingPathComponent("RecentReleases").appendingPathComponent(chunk.file.lastPathComponent)
                let imported=root.appendingPathComponent("ReleaseCache").appendingPathComponent(chunk.file.lastPathComponent)
                let released=source.acknowledged.map{chunk.last<=$0} ?? false
                guard chunk.uploaded,max(chunk.first,oldest)==next,chunk.last-chunk.first<96,
                      let data=(try? Data(contentsOf:chunk.file)) ?? (released ? ((try? Data(contentsOf:recent)) ?? (try? Data(contentsOf:imported))) : nil),
                      let bundle=try? JSONDecoder().decode(UploadBundle.self,from:data),
                      bundle.pendantId==pendant,bundle.streamId==id,bundle.firstPage==source.first,
                      bundle.pages.count==Int(chunk.last-chunk.first+1) else{return 0}
                for index in max(oldest,chunk.first)...min(chunk.last,end) {
                    guard let bytes=Data(base64Encoded:bundle.pages[Int(index-chunk.first)]),
                          Wire.storageReceipt(bytes) == .page(index) else{return 0}
                    let original=directory(pendant,id).appendingPathComponent("\(index).bin")
                    if FileManager.default.fileExists(atPath:original.path) {
                        guard try Data(contentsOf:original)==bytes else{return 0}
                    } else if !(source.acknowledged.map{index<=$0} ?? false) {return 0}
                    if index>=boundary {
                        guard let copy=try? Data(contentsOf:directory(pendant,stream).appendingPathComponent("\(index).bin")),
                              Wire.pageRecordedMs(bytes) != nil,Wire.sameStoragePage(bytes,copy) else{return 0}
                    } else {pages.append(bytes)}
                    next=index+1
                }
            }
            guard next>end else{continue}
            // Write backwards so an interrupted repair still has an anchored suffix.
            for offset in pages.indices.reversed() {
                _=try append(pages[offset],index:oldest+UInt64(offset),pendant:pendant,stream:stream)
            }
            while try bundle(pendant:pendant,stream:stream) != nil {}
            return pages.count
        }
        return 0
    }
}
