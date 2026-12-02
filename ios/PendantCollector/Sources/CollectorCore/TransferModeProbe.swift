import Foundation

public struct TransferProbeSample: Codable, Sendable {
    public let mode: String
    public var writtenAt: Date?
    public var pages = 0
    public var firstPage: UInt64?
    public var highestPage: UInt64?
    public var latestRecordedMs: UInt64?
    public var recentAudioPages = 0
    public var livePacketsSaved = 0
    public var liveBytesSaved = 0
    public var saveErrors = 0
}

/// Opt-in, single-run transport test. Reports are metadata only. Nothing here
/// alters page custody, stream origins, recording state, or storage ACKs.
public struct TransferModeProbe: Codable, Sendable {
    public private(set) var startedAt: Date?
    public private(set) var endedAt: Date?
    public private(set) var restoredBatch = false
    public private(set) var outcome: String?
    public private(set) var samples = [TransferProbeSample(mode:"baseline"),TransferProbeSample(mode:"dual"),TransferProbeSample(mode:"restored")]
    public private(set) var current = 0
    public init() {}
    public var running: Bool {endedAt == nil}
    public func desired(at now: Date) -> Int {
        guard let startedAt else {return 0}
        let elapsed=now.timeIntervalSince(startedAt)
        if elapsed<30 {return 0};if elapsed<90 {return 1};return 2
    }
    public mutating func written(mode: Int, at now: Date) {
        guard running,(0...2).contains(mode) else{return}
        if startedAt == nil {startedAt=now}
        current=mode
        samples[mode].writtenAt=samples[mode].writtenAt ?? now
        if mode==2 {restoredBatch=true}
    }
    public mutating func page(index:UInt64,recordedMs:UInt64?,audio:Bool,at now:Date) {
        guard running,startedAt != nil else{return}
        samples[current].pages += 1
        samples[current].firstPage=samples[current].firstPage ?? index
        samples[current].highestPage=max(samples[current].highestPage ?? index,index)
        if let recordedMs {
            samples[current].latestRecordedMs=max(samples[current].latestRecordedMs ?? recordedMs,recordedMs)
            let age=now.timeIntervalSince1970-Double(recordedMs)/1000
            if audio,age>=0,age<=120 {samples[current].recentAudioPages += 1}
        }
    }
    public mutating func liveSaved(bytes:Int) {
        guard running else{return}
        samples[current].livePacketsSaved += 1;samples[current].liveBytesSaved += bytes
    }
    public mutating func saveFailed(){if running {samples[current].saveErrors += 1}}
    public mutating func completeIfReady(at now:Date) {
        guard let startedAt,now.timeIntervalSince(startedAt)>=120,restoredBatch else{return}
        endedAt=now;outcome="complete"
    }
    public mutating func interrupted(at now:Date) {endedAt=now;outcome="interrupted"}
}
