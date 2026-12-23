import Foundation

/// Accessory events may arrive far more often than useful cloud progress changes.
/// Reserve each request before awaiting I/O, including on failed requests.
public struct CloudRequestGate:Sendable {
    public enum Kind:Hashable,Sendable {case status,checkpoint}
    private struct Attempt:Sendable {var at:Date;var failures:Int}
    private var attempts:[Kind:Attempt]=[:]
    public init() {}
    public mutating func requestRefresh(){attempts.removeAll()}
    public mutating func begin(_ kind:Kind,at now:Date,inBackground:Bool,hasWork:Bool)->Bool {
        let interval:TimeInterval = inBackground ? (hasWork ? 60:300):15
        if let previous=attempts[kind] {
            let backoff=previous.failures==0 ? 0:min(900,30*pow(2,Double(min(previous.failures-1,5))))
            guard now.timeIntervalSince(previous.at)>=max(interval,backoff) else{return false}
        }
        attempts[kind]=Attempt(at:now,failures:attempts[kind]?.failures ?? 0)
        return true
    }
    public mutating func completed(_ kind:Kind,success:Bool) {
        guard var attempt=attempts[kind] else{return}
        attempt.failures=success ? 0:min(10,attempt.failures+1);attempts[kind]=attempt
    }
}
public enum UploadTransport:Equatable,Sendable {case immediate,background,none}
public enum CollectorEnergy {
    /// A file has one transport. Never race the same bytes against the OS queue.
    public static func transport(backgroundFallback:Bool,hasBackground:Bool,hasImmediate:Bool,immediateCount:Int,handoffPending:Bool=false,thermalLimited:Bool=false)->UploadTransport {
        guard !thermalLimited,!handoffPending,!hasBackground,!hasImmediate else{return .none}
        if backgroundFallback {return .background}
        return immediateCount<2 ? .immediate:.none
    }
    public static func flushDelay(inBackground:Bool)->TimeInterval {inBackground ? 30:10}
    public static func tailDelay(inBackground:Bool)->TimeInterval {inBackground ? 30:5}
    public static func batchPages(inBackground:Bool,backlog:UInt64)->Int {inBackground || backlog>96 ? 96:8}
}

/// Drain callbacks are not presentation events. Accessory work continues while
/// backgrounded without waking the view graph for every saved or duplicate page.
public struct CollectorFeedbackGate:Sendable {
    private var publishedAt:Date?
    public init() {}
    public mutating func permits(at now:Date,inBackground:Bool,force:Bool=false)->Bool {
        guard !inBackground else{return false}
        guard force || publishedAt.map({now.timeIntervalSince($0)>=1}) ?? true else{return false}
        publishedAt=now;return true
    }
}
